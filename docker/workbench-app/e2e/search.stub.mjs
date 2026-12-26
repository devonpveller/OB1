// Stub workbench for the Ctrl+K search e2e lab (rwr-search), the Saved stub (rwr-saved) with the own-thoughts search, the locked document's holdings and topics added: the shell's reads and the two shared fakes the vitest suite
// (test/library.test.tsx) drives - the documents back end (docs-fake.mjs) and the Library's own routes (library-fake.mjs:
// the account's UI keys, source-states, search, the to-place queue) - so the two cannot drift.
//   POST /__mode/<alice|bob>              who the next requests belong to
//   POST /__reset                         the planted data again, empty accounts, empty log
//   POST /__lifecycle/<source id>/<state> change a shared source's state (active, suppressed, unlinked) or erase it ("erased")
//   POST /__rename/<source id>            body {title}: the shared source's title (a long one, to try the layout)
//   POST /__plant/<person>/<key>          body {value}: set one of that person's account keys, as another browser would
//   GET  /__log                           every request seen (method, url, mode, whether the door key was present)
//   GET  /__saved                         every saved row (all owners), for the driver's checks
//   POST /__held                          body {sources:[ids], claims:[ids]}: what the locked document already cites / has waiting (alice)
//   POST /__topics                        body {topics:[names]}: the locked document's topics
//   GET  /__thoughts                      every thought (all owners)
//   GET  /__kept/<alice|bob>              that person's stored kept-query rows (rwr-search-fid: Ctrl K keeps its last query on the server)
//   GET  /__db                            the to-place rows (all owners), both accounts, and the planted ids
import http from "node:http";
import { createFake, PEOPLE } from "./docs-fake.mjs";
import { createSavedFake } from "./saved-fake.mjs";
import { createThoughtsFake } from "./thoughts-fake.mjs";
import { createLibraryFake, SRC, SRC_HIDDEN, SRC_CUT, SRC_GONE, SRC_HELD_A, CLAIM_SHARED, CLAIM_PRIVATE_A, PRIVATE_MARKER } from "./library-fake.mjs";

const KEY = process.env.LAB_KEY || "";
const docs = createFake();
const lib = createLibraryFake({ docs });
const saved = createSavedFake();
const thoughts = createThoughtsFake();
let held = { sources: [], claims: [] };
let topics = [];
const plantThoughts = () => {
  thoughts.reset();
  thoughts.plant(PEOPLE.alice.sub, "THOUGHT-ALICE compost tea on the beans\nsecond line", "Claude");
  // a long unbroken label with markup (the fake caps it at 60 like the route does): shown as text, wrapped at 400 px
  thoughts.plant(PEOPLE.alice.sub, "THOUGHT-ALICE-TWO a second private note about hardware", "<b>" + "W".repeat(100));
  // an unterminated right-to-left override on the label: the server removes it; the row must keep 'private to you' last either way
  thoughts.plant(PEOPLE.alice.sub, "THOUGHT-RLO a note whose label ends in a bidi override", "Claude\u202e");
  thoughts.plant(PEOPLE.bob.sub, "THOUGHT-BOB tomato feed notes", "Bob-Only-App");
};
plantThoughts();
let mode = "alice";
let log = [];
// the kept-query settings (ui.kept_query.<box>, slot 808), one store per person: versioned PUT and the registry's own caps as 400s - the same rules
// as test/kept-fake.ts (the vitest suite's), so the two cannot drift
const kept = { alice: new Map(), bob: new Map() };
const BAD = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/;
const CRED = /(^|[^A-Za-z0-9])(sk-|sk_|ghp_|gho_|github_pat_|xox[abpr]-|AKIA|AIza|ya29\.|eyJ)|(^|[^a-z0-9])bearer\s/i;
const KEPT_KEYS = ["ctrl_k", "library", "documents", "podcasts", "imports", "shifting", "runs", "find"].map((b) => `ui.kept_query.${b}`);
function keptProblem(v) {
  if (!v || typeof v !== "object" || Array.isArray(v) || Object.keys(v).some((k) => k !== "slots") || !v.slots || typeof v.slots !== "object" || Array.isArray(v.slots)) return "must be {slots}";
  const ids = Object.keys(v.slots);
  if (ids.length > 4) return "at most 4 slots";
  for (const id of ids) {
    const x = v.slots[id];
    if (id !== "general" && (!id.startsWith("documents/") || id.length > 200 || BAD.test(id) || id.includes("\\"))) return "slot id";
    if (!x || typeof x !== "object" || Object.keys(x).some((k) => k !== "q" && k !== "recent" && k !== "s") || typeof x.q !== "string" || !Array.isArray(x.recent)) return "slot shape";
    // rwr-search-scope: an optional s, one of the three scope words (kept_query_problem() in init-kept-queries.sql)
    if ("s" in x && (typeof x.s !== "string" || !["document", "library", "library+mine"].includes(x.s))) return "slot scope";
    if (x.recent.length > 5) return "at most 5 recent";
    for (const t of [x.q, ...x.recent]) if (typeof t !== "string" || t.length > 80 || BAD.test(t) || CRED.test(t)) return "query";
  }
  return null;
}

http.createServer((req, res) => {
  const json = (o, s = 200, h = {}) => { res.writeHead(s, { "content-type": "application/json", "cache-control": "no-store", ...h }); res.end(JSON.stringify(o)); };
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    const u = new URL(req.url, "http://x");
    const p = u.pathname;
    let body = {};
    try { body = raw ? JSON.parse(raw) : {}; } catch { return json({ error: "bad json" }, 400); }
    if (p === "/__log") return json(log);
    if (p === "/__db") {
      return json({ pending: lib.pendingRows(), accounts: { alice: lib.account("alice"), bob: lib.account("bob") },
        ids: { SRC: Array.from({ length: 12 }, (_, i) => SRC(i + 1)), SRC_HIDDEN, SRC_CUT, SRC_GONE, SRC_HELD_A, CLAIM_SHARED, CLAIM_PRIVATE_A, PRIVATE_MARKER } });
    }
    { const km = /^\/__kept\/(\w+)$/.exec(p); if (km && kept[km[1]]) return json(Object.fromEntries(kept[km[1]])); }
    if (p === "/__saved") return json(saved.rows());
    if (p === "/__thoughts") return json(thoughts.rows());
    if (p === "/__held") { held = { sources: body.sources ?? [], claims: body.claims ?? [] }; return json({ ok: true }); }
    if (p === "/__topics") { topics = body.topics ?? []; return json({ ok: true }); }
    if (p === "/__reset") { kept.alice.clear(); kept.bob.clear(); docs.reset(); lib.reset(); saved.reset(); plantThoughts(); held = { sources: [], claims: [] }; topics = []; log = []; mode = "alice"; return json({ ok: true }); }
    let m = /^\/__mode\/(\w+)$/.exec(p);
    if (m && PEOPLE[m[1]]) { mode = m[1]; return json({ mode }); }
    m = /^\/__lifecycle\/([^/]+)\/(\w+)$/.exec(p);
    if (m) { if (m[2] === "erased") { lib.erase(m[1]); saved.erase(m[1]); } else { lib.setLifecycle(m[1], m[2]); if (m[2] !== "active") saved.hide(m[1], "wrong source"); } return json({ ok: true }); }
    m = /^\/__rename\/([^/]+)$/.exec(p);
    if (m) { lib.rename(m[1], String(body.title ?? "")); return json({ ok: true }); }
    m = /^\/__plant\/(\w+)\/(.+)$/.exec(p);
    if (m && PEOPLE[m[1]]) { lib.plantAccount(m[1], decodeURIComponent(m[2]), body.value); return json({ ok: true }); }
    log.push({ method: req.method, url: req.url, mode, keyOk: req.headers["x-brain-key"] === KEY });
    const me = PEOPLE[mode];
    if (p === "/workbench/workspace/whoami") return json({ subject_sub: me.sub, actor_sub: me.sub, name: me.name });
    if (p === "/workbench/contract/attention" && req.method === "GET") return json({ state: "off", asked: false, rows: 0, untracked: [], notice: { counted: "", never_kept: "", used_for: "", private: "", retention: "", untracked: "" } }); // rwr-attention-emitters: the shell reads the person's own switch once; off = never answered
    if (p === "/workbench/auth/me") return json({ mode: "forward-auth", signed_in: true, kind: "user", subject_sub: me.sub, name: me.name });
    if (p === "/workbench/contract/sessions") return json({ sessions: [] });
    if (p === "/workbench/intake/jobs") return json({ jobs: [] });
    if (p === "/workbench/contract/cleanup/sources") return json({ sources: [], total: 0 });
    if (p === "/workbench/contract/cleanup/reopen-candidates") return json({ candidates: [] });
    if (p === "/workbench/contract/library/recent") return json({ sources: [], total: 0 });
    if (p === "/workbench/contract/library/waiting-claims") return json({ claims: [], total: 0 });
    if (p === "/workbench/contract/documents/coverage") return json({ hubs: topics.map((t) => ({ centre: { slug: "wiki/" + t, title: t }, thin: false, contested: false, sources: 1, why: [], links: [], seeds: [] })), sessions: [] });
    if (p === "/workbench/documents/references") return json({ references: held.sources.map((id, i) => ({ origin: "o", seq: i, reference_id: "r" + i, source_id: id, pinned_revision: 1, scope: "source", title: "t" })) });
    if (p === "/workbench/contract/documents/pending-refs" && req.method === "GET") {
      const mine = lib.pendingRows().filter((x) => x.owner === me.sub);
      return json({ path: u.searchParams.get("path"), pending_refs: [...held.claims.map((id, i) => ({ id: "p" + i, source_id: null, claim_id: id, section: "", quote: "", added_from: "x", created_at: "" })),
        ...mine.map((x) => ({ id: x.id, source_id: x.source_id, claim_id: x.claim_id, section: "", quote: "", added_from: x.added_from, created_at: x.created_at }))], total: 0 });
    }
    const mineKept = kept[mode];
    if (p === "/workbench/settings" && req.method === "GET") {
      const base = lib.handle(mode, req.method, req.url, body);
      return json({ ...base.body, settings: [...base.body.settings, ...KEPT_KEYS.map((k) => ({ key: k, value: mineKept.get(k)?.value ?? null, version: mineKept.get(k)?.version ?? 0 }))] });
    }
    { const sm = /^\/workbench\/settings\/(ui\.kept_query\.[a-z_]+)$/.exec(p);
      if (sm && req.method === "PUT") {
        const why = KEPT_KEYS.includes(sm[1]) ? keptProblem(body?.value) : "not a kept-query key";
        if (why) return json({ error: `${sm[1]}: ${why}` }, 400);
        const cur = mineKept.get(sm[1])?.version ?? 0;
        if (body.version !== undefined && body.version !== cur) return json({ error: `the setting changed since it was read (version ${cur}, not ${body.version})` }, 409);
        mineKept.set(sm[1], { value: body.value, version: cur + 1 });
        return json({ key: sm[1], value: body.value, version: cur + 1 });
      } }
    const r = thoughts.handle(me, req.method, req.url) ?? lib.handle(mode, req.method, req.url, body) ?? saved.handle(PEOPLE[mode], req.method, req.url, body) ?? docs.handle(mode, req.method, req.url, body);
    if (r) return json(r.body, r.status, r.headers);
    json({ error: "not found" }, 404);
  });
}).listen(9000, () => console.log("stub up"));
