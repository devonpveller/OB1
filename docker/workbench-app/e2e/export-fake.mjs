// A fake of the workbench's data-export back end (rwr-data-export): the vitest suite (test/your-data.test.tsx) and the e2e stub (e2e/your-data.stub.mjs)
// both drive THIS one, so the two cannot drift. It copies the real routes' behaviour as the app sees it
// (OB1/docker/workbench/src/contracts/routes/data_export.ts, schemas/data_export.ts, src/data_export/jobs.ts):
//   - GET  /contract/data-exports?limit=   the caller's own {exports, total}, newest first; a job carries no owner and no content
//   - POST /contract/data-exports          strict {scope, format}; each a registry key (422); an unknown field is 400; one export being made at a time per
//                                          person is 409; the answer is 202 with the queued job
//   - GET  /contract/data-exports/<id>     the caller's own job; another person's or a missing one is the SAME 404 "no such export"
//   - GET  /contract/data-exports/<id>/file  the zip of the caller's own READY job (application/zip bytes); another person's, a missing one, a job that is not ready
//                                          and one that has expired are the SAME 404 "no such export"
// Time is driven by the caller: advance() moves queued -> running -> ready (the real server does it in the background and posts a notification),
// expire(id) is the sweep. Identity comes from the `who` the caller passes (the stub's mode), never from a body. The fake is not the server: the
// server's own isolation is its lab's.
export const SCOPES = ["all", "private", "shared"];
export const FORMATS = ["markdown_json", "csl_json"];
const URLBASE = "/workbench/contract/data-exports";
const UUIDISH = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const NO_SUCH_EXPORT = { error: "no such export" };
const DAY = 86_400_000;
// bytes of the zip a person downloads: a marker of the owner, so a download that crosses people is a string match
export const zipOf = (owner) => `PK-FAKE-ZIP-OF-${owner}`;

export function createExportFake({ now = () => Date.now(), days = 7 } = {}) {
  let jobs, seq;
  const reset = () => { jobs = []; seq = 0; };
  reset();
  const out = (j) => ({
    id: j.id, scope: j.scope, format: j.format, state: j.state, created_at: new Date(j.created).toISOString(),
    ready_at: j.ready ? new Date(j.ready).toISOString() : null, expires_at: j.expires ? new Date(j.expires).toISOString() : null,
    size_bytes: j.state === "ready" ? zipOf(j.owner).length : null, entries: j.state === "ready" ? 12 : null, problem: j.problem ?? null,
  });
  const idOf = (n) => `5b0e0000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const sweep = () => {
    for (const j of jobs) if (j.state === "ready" && j.expires <= now()) j.state = "expired";
  };
  const own = (who, id) => (UUIDISH.test(id) ? jobs.find((j) => j.id === id && j.owner === who.sub) : undefined);
  return {
    reset,
    jobs: () => jobs.map((j) => ({ ...j })),
    // the background: the oldest waiting job starts, a running one is ready (fail = it could not be made)
    advance(id, { fail = false } = {}) {
      for (const j of jobs) {
        if (id && j.id !== id) continue;
        if (j.state === "queued") j.state = "running";
        else if (j.state === "running") {
          if (fail) { j.state = "failed"; j.problem = "the export could not be made; ask for it again"; } else { j.state = "ready"; j.ready = now(); j.expires = now() + days * DAY; }
        }
      }
    },
    expire(id) { const j = jobs.find((x) => x.id === id); if (j) { j.expires = now() - 1; sweep(); } },
    handle(who, method, url, body) {
      const [path, qs] = url.split("?");
      if (path === URLBASE && method === "GET") {
        sweep();
        const mine = jobs.filter((j) => j.owner === who.sub).sort((a, b) => b.created - a.created);
        const lim = Number(new URLSearchParams(qs ?? "").get("limit") ?? 50);
        return { status: 200, body: { exports: mine.slice(0, lim).map(out), total: mine.length } };
      }
      if (path === URLBASE && method === "POST") {
        const b = body ?? {};
        if (typeof b !== "object" || Array.isArray(b) || Object.keys(b).some((k) => k !== "scope" && k !== "format")) return { status: 400, body: { error: "invalid request" } };
        if (!SCOPES.includes(b.scope) || !FORMATS.includes(b.format)) return { status: 422, body: { error: "not a key of its registry" } };
        sweep();
        if (jobs.some((j) => j.owner === who.sub && (j.state === "queued" || j.state === "running"))) return { status: 409, body: { error: "an export of yours is already being made" } };
        const j = { id: idOf(++seq), owner: who.sub, scope: b.scope, format: b.format, state: "queued", created: now() + seq, ready: null, expires: null };
        jobs.push(j);
        return { status: 202, body: out(j) };
      }
      let m = /^\/workbench\/contract\/data-exports\/([^/]+)$/.exec(path);
      if (m && method === "GET") {
        sweep();
        const j = own(who, decodeURIComponent(m[1]));
        return j ? { status: 200, body: out(j) } : { status: 404, body: NO_SUCH_EXPORT };
      }
      m = /^\/workbench\/contract\/data-exports\/([^/]+)\/file$/.exec(path);
      if (m && method === "GET") {
        sweep();
        const j = own(who, decodeURIComponent(m[1]));
        return j && j.state === "ready" ? { status: 200, body: zipOf(j.owner), headers: { "content-type": "application/zip", "cache-control": "private, no-store" } } : { status: 404, body: NO_SUCH_EXPORT };
      }
      return null;
    },
  };
}
