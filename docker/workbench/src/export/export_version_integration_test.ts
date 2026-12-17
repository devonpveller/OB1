// deno test src/export/export_version_integration_test.ts - rwr-doc-details-export over a REAL workbench and database (the real initdb
// chain, slot 819 included), the real pandoc, Typst and verification gate: an export records the version of the document it came from; a
// past export is exported again from THAT version's own text; two identities with planted data; planted markers on shared surfaces.
//
// SKIPPED unless DOCS_TEST_BASE is set. contract-test/run-doc-details-export-tests.ps1 sets it for the :wt workbench on a DISPOSABLE
// internal network. Never point it at a live stack: it writes documents and export runs.
// Environment: DOCS_TEST_BASE, DOCS_TEST_KEY, DOCS_TEST_VAULT, CONTRACT_TEST_DB_HOST/_USER/_PASSWORD (superuser), DOCS_TEST_SUB_HEADER.
import { assert, assertEquals, assertNotEquals } from "jsr:@std/assert@1";
import { Pool } from "postgres";

const BASE = (Deno.env.get("DOCS_TEST_BASE") ?? "").replace(/\/+$/, "");
const KEY = Deno.env.get("DOCS_TEST_KEY") ?? "";
const HOST = Deno.env.get("CONTRACT_TEST_DB_HOST");
const ignore = !BASE || !HOST;
const pool = !ignore
  ? new Pool({
    hostname: HOST!, port: Number(Deno.env.get("CONTRACT_TEST_DB_PORT") ?? 5432), database: "openbrain",
    user: Deno.env.get("CONTRACT_TEST_DB_USER") ?? "postgres", password: Deno.env.get("CONTRACT_TEST_DB_PASSWORD") ?? "",
  }, 3, true)
  : null;
const t = (name: string, fn: () => Promise<void>) => Deno.test({ name, ignore, fn, sanitizeOps: false, sanitizeResources: false });
async function sql<T = Record<string, any>>(text: string, args: unknown[] = []): Promise<T[]> {
  const c = await pool!.connect();
  try {
    return (await c.queryObject<T>(text, args)).rows;
  } finally {
    c.release();
  }
}
const SUB_HEADER = Deno.env.get("DOCS_TEST_SUB_HEADER") ?? "X-Test-Sub";
async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const r = await fetch(BASE + path, {
    method, headers: { "content-type": "application/json", "x-brain-key": KEY, ...headers }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const buf = new Uint8Array(await r.arrayBuffer());
  const text = new TextDecoder().decode(buf);
  let json: Record<string, any> = {};
  try {
    json = JSON.parse(text);
  } catch { /* not json */ }
  return { status: r.status, json, text, bytes: buf, headers: r.headers };
}
const D = "/workbench/documents";
const X = "/workbench/export";
const XS = "/workbench/exports";
const q = encodeURIComponent;
const A: Record<string, string> = {};
const run = crypto.randomUUID().slice(0, 8);
const B: Record<string, string> = { [SUB_HEADER]: `expv-b-${run}` };
const body = (marker: string) => `---\ntitle: "x"\n---\n\n# Heading\n\nThe text of this version says ${marker}.\n`;

async function newDoc(who: Record<string, string>, title: string, text: string) {
  const r = await call("POST", D, { title, body: text, folder: "" }, who);
  assertEquals(r.status, 201, r.text);
  return r.json.path as string;
}
async function edit(path: string, text: string, who: Record<string, string> = A, commit = true) {
  const r = await call("PUT", `${D}/file?path=${q(path)}${commit ? "&commit=1" : ""}`, { content: text }, who);
  assert(r.status === 200 || r.status === 207, r.text);
}
async function versions(path: string, who: Record<string, string> = A) {
  const r = await call("GET", `${D}/versions?path=${q(path)}`, undefined, who);
  assertEquals(r.status, 200, r.text);
  return r.json as { total: number; current_version: number | null; unsaved_changes: boolean; versions: { version: number; commit: string }[] };
}
const exportPdf = (p: string, who: Record<string, string> = A, extra = "") => call("GET", `${X}?path=${q(p)}&format=pdf${extra}`, undefined, who);
const exportMd = (p: string, who: Record<string, string> = A, extra = "") => call("GET", `${X}?path=${q(p)}&format=md${extra}`, undefined, who);
const runsOf = async (p: string, who: Record<string, string> = A) => {
  const r = await call("GET", `${XS}?path=${q(p)}`, undefined, who);
  assertEquals(r.status, 200, r.text);
  return r.json.exports as { id: string; version: number | null; status: string; path: string }[];
};
// a document with versions 1..n, each carrying its own marker
async function docWith(who: Record<string, string>, title: string, n: number) {
  const p = await newDoc(who, title, body(`EXPV-V1-${run}`));
  for (let i = 2; i <= n; i++) await edit(p, body(`EXPV-V${i}-${run}`), who);
  return p;
}

t("E1: a PDF export records the version it came from; the run's list says it; the commit and blob stay server-side", async () => {
  const p = await docWith(A, `expv-e1-${run}`, 3);
  const r = await exportPdf(p);
  assertEquals(r.status, 200, r.text.slice(0, 300));
  assertEquals([r.headers.get("x-export-version"), r.headers.get("x-export-gate")], ["3", "passed"]);
  const id = r.headers.get("x-export-id")!;
  const runs = await runsOf(p);
  assertEquals(runs.length, 1);
  assertEquals([runs[0].id, runs[0].version, runs[0].status], [id, 3, "passed"]);
  const vs = await versions(p);
  const row = (await sql<{ doc_version: number; doc_commit: string; doc_blob: string }>(`SELECT doc_version, doc_commit, doc_blob FROM public.export_runs WHERE id = $1::uuid`, [id]))[0];
  assertEquals([row.doc_version, row.doc_commit], [3, vs.versions.find((v) => v.version === 3)!.commit]);
  assert(/^[0-9a-f]{40}$/.test(row.doc_blob));
  const one = await call("GET", `${XS}/${id}`);
  assertEquals(one.json.version, 3);
  assert(!("doc_commit" in one.json) && !("doc_blob" in one.json) && !one.text.includes(row.doc_commit), "no commit or blob id leaves the server");
  assertEquals(r.headers.get("cache-control")?.includes("no-store"), true);
});

t("E2: version=N exports THAT version's text, never the current one (md shows the text; the PDF's run records N)", async () => {
  const p = await docWith(A, `expv-e2-${run}`, 4);
  const old = await exportMd(p, A, "&version=2");
  assertEquals(old.status, 200, old.text.slice(0, 300));
  assert(old.text.includes(`EXPV-V2-${run}`), "version 2's text");
  assert(!old.text.includes(`EXPV-V4-${run}`) && !old.text.includes(`EXPV-V1-${run}`), "neither the current text nor another version's");
  assertEquals(old.headers.get("x-export-version"), "2");
  const cur = await exportMd(p);
  assert(cur.text.includes(`EXPV-V4-${run}`) && !cur.text.includes(`EXPV-V2-${run}`), "no version = the current text");
  const pdf = await exportPdf(p, A, "&version=2");
  assertEquals(pdf.status, 200, pdf.text.slice(0, 300));
  assertEquals(pdf.headers.get("x-export-version"), "2");
  assertEquals((await runsOf(p))[0].version, 2, "the run says version 2 although the document is at 4");
  // a restore makes the document's text version 2's again, as a NEW version 5: exporting 2 still gives version 2's text under number 2
  const rs = await call("POST", `${D}/restore-version`, { path: p, version: 1 });
  assertEquals(rs.status, 200, rs.text);
  const again = await exportMd(p, A, "&version=2");
  assert(again.text.includes(`EXPV-V2-${run}`) && !again.text.includes(`EXPV-V1-${run}`));
});

t("E3: text saved but not yet a version is exported as it is with NO recorded version, and the export makes NO commit (a GET never writes); once saved as a version, the run names it", async () => {
  const p = await docWith(A, `expv-e3-${run}`, 2);
  await edit(p, body(`EXPV-UNSAVED-${run}`), A, false);
  const before = await versions(p);
  assertEquals([before.total, before.unsaved_changes], [2, true]);
  const log0 = (await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.export_runs WHERE path = $1`, [p]))[0].n;
  const r = await exportPdf(p);
  assertEquals(r.status, 200, r.text.slice(0, 300));
  assertEquals(r.headers.get("x-export-version"), null, "no version is named for text that is not one");
  const after = await versions(p);
  assertEquals([after.total, after.unsaved_changes], [2, true], "the export wrote nothing: no version was made");
  const runs = await runsOf(p);
  assertEquals([runs.length - log0, runs[0].version], [1, null], "the run reads 'version not recorded'");
  const row = (await sql<{ doc_version: number | null; doc_commit: string | null }>(`SELECT doc_version, doc_commit FROM public.export_runs WHERE id = $1::uuid`, [r.headers.get("x-export-id")]))[0];
  assertEquals([row.doc_version, row.doc_commit], [null, null]);
  const md = await exportMd(p);
  assert(md.text.includes(`EXPV-UNSAVED-${run}`), "the text exported is the saved text");
  assertEquals((await versions(p)).total, 2, "an md export writes nothing either");
  // the app saves the box as a version first (the POST door); then the run names it
  await edit(p, body(`EXPV-UNSAVED-${run}`), A, true);
  const saved = await exportPdf(p);
  assertEquals(saved.headers.get("x-export-version"), "3");
  assertEquals((await runsOf(p))[0].version, 3);
});

t("E4: bad versions are 400 with one sentence; a version that is not there is the one 404 of a missing document", async () => {
  const p = await docWith(A, `expv-e4-${run}`, 2);
  for (const v of ["0", "1.5", "abc", "01", "99999999"]) {
    const r = await exportMd(p, A, `&version=${v}`);
    assertEquals([r.status, r.json.error], [400, "version must be a whole number from 1"], v);
  }
  const far = await exportMd(p, A, "&version=9");
  assertEquals(far.status, 404, far.text);
  const gone = await exportMd(p.replace(/[^/]+$/, `nothing-${run}.md`), A, "&version=1");
  assertEquals(gone.status, 404);
  assertEquals(far.json, gone.json, "a missing version and a missing document read the same");
  const note = await call("GET", `${X}?path=${q("content/tool/tool-fixture.md")}&format=md&version=1`);
  assertEquals([note.status, note.json.error], [400, "only a document has versions"]);
});

t("E5: a broken citation is refused with the reason and no file at the version asked for; a good one passes", async () => {
  const dead = crypto.randomUUID();
  const p = await newDoc(A, `expv-e5-${run}`, body(`EXPV-OK-${run}`));
  await edit(p, `---\ntitle: "x"\n---\n\n# H\n\nA cited claim [[source:${dead}|a source]] EXPV-BROKEN-${run}.\n`);
  const bad = await exportPdf(p);
  assertEquals(bad.status, 422, bad.text.slice(0, 300));
  assert(/export (refused|blocked)/.test(bad.json.error ?? ""), bad.text.slice(0, 300));
  assert(!bad.headers.get("content-type")?.includes("pdf"), "no file");
  assertEquals((await runsOf(p)).filter((r) => r.status === "passed").length, 0);
  // version 1 has no citation: it exports, although the current text does not
  const ok = await exportPdf(p, A, "&version=1");
  assertEquals(ok.status, 200, ok.text.slice(0, 300));
  assertEquals(ok.headers.get("x-export-version"), "1");
  assert(ok.headers.get("content-type")?.includes("pdf"));
  assert(ok.bytes.length > 1000);
});

t("E6: a past version that cites a source now hidden is refused, naming no title or id; hidden stays hidden in the export", async () => {
  const sid = crypto.randomUUID();
  await sql(`INSERT INTO public.sources (id, url, title, content, content_type, domain) VALUES ($1::uuid, $2, $3, 'x', 'web_article', 'example.org')`,
    [sid, `https://example.org/expv/${run}`, `EXPV-SRCTITLE-${run}`]);
  const p = await newDoc(A, `expv-e6-${run}`, `---\ntitle: "x"\n---\n\n# H\n\nCites [[source:${sid}|s]].\n`);
  await edit(p, body(`EXPV-AFTER-${run}`)); // v2 no longer cites it
  const pre = await exportPdf(p, A, "&version=1");
  assertEquals(pre.status, 200, pre.text.slice(0, 300)); // visible: the old version exports
  await sql(`UPDATE public.sources SET retraction_committed_at = now(), unlinked_at = now() WHERE id = $1::uuid`, [sid]);
  const hid = await exportPdf(p, A, "&version=1");
  assertEquals(hid.status, 422, hid.text.slice(0, 300));
  assert(!hid.text.includes(`EXPV-SRCTITLE-${run}`) && !hid.text.includes(sid), "the refusal names neither the title nor the id of a hidden source");
  assertEquals((await runsOf(p)).filter((r) => r.status === "passed").length, 1, "only the export made while it was visible has a file");
  const cur = await exportPdf(p); // the current text cites nothing
  assertEquals(cur.status, 200);
  await sql(`UPDATE public.sources SET retraction_committed_at = NULL, unlinked_at = NULL WHERE id = $1::uuid`, [sid]);
});

t("E7: two identities. B never sees A's runs, counts, files or versions; a refusal for A's row is byte-identical to a missing one", async () => {
  const pa = await docWith(A, `expv-a-${run}`, 2);
  const pb = await docWith(B, `expv-b-${run}`, 2);
  const ra = await exportPdf(pa);
  assertEquals(ra.status, 200);
  const ida = ra.headers.get("x-export-id")!;
  const rb = await exportPdf(pb, B);
  assertEquals(rb.status, 200);
  const idb = rb.headers.get("x-export-id")!;
  // B's lists
  const bAll = await call("GET", XS, undefined, B);
  assert(bAll.json.exports.every((e: { id: string }) => e.id !== ida), "A's run is not in B's list");
  assert(!bAll.text.includes(ida));
  assertEquals((await call("GET", `${XS}?limit=200`, undefined, B)).json.exports.length, bAll.json.exports.length);
  const same = await call("GET", `${XS}?path=${q(pa)}`, undefined, B);
  const nothing = await call("GET", `${XS}?path=${q(pa.replace(/[^/]+$/, `nothing-${run}.md`))}`, undefined, B);
  assertEquals([same.status, same.text], [nothing.status, nothing.text], "A's path and a missing path in A's folder read the same to B");
  // B reads A's run by id, and the file: the answer of an id that does not exist
  const nope = crypto.randomUUID();
  for (const suffix of ["", "/file"]) {
    const a = await call("GET", `${XS}/${ida}${suffix}`, undefined, B);
    const m = await call("GET", `${XS}/${nope}${suffix}`, undefined, B);
    assertEquals([a.status, a.text], [m.status, m.text], `A's run${suffix} reads as a missing one to B`);
  }
  // B exports A's document, at a version and without: the same answer as a document that is not there
  for (const extra of ["", "&version=1", "&version=2", "&version=9"]) {
    const a = await exportPdf(pa, B, extra);
    const m = await exportPdf(pa.replace(/[^/]+$/, `nothing-${run}.md`), B, extra);
    assertEquals([a.status, a.text], [m.status, m.text], `B exporting A's document${extra}`);
    assert(a.status === 404 || a.status === 400, String(a.status));
    assertEquals(a.headers.get("cache-control")?.includes("no-store"), true, "refusals are no-store");
    const am = await exportMd(pa, B, extra);
    assert(!am.text.includes(`EXPV-V1-${run}`) && !am.text.includes(`EXPV-V2-${run}`), "no text of A's");
  }
  // A still sees only A's, and A's own file is A's bytes
  assertEquals((await runsOf(pa)).map((r) => r.id), [ida]);
  assertEquals((await call("GET", `${XS}/${ida}/file`)).status, 200);
  assertEquals((await call("GET", `${XS}/${idb}/file`)).status, 404);
  // the rows in the database carry their owners (the only way a list can keep them apart)
  const owners = await sql<{ owner_sub: string }>(`SELECT DISTINCT owner_sub FROM public.export_runs WHERE id IN ($1::uuid, $2::uuid) ORDER BY 1`, [ida, idb]);
  assertEquals(owners.length, 2);
});

t("E8: nothing private from this item reaches a shared surface: a planted marker is in A's own export only", async () => {
  const marker = `EXPV-PLANT-${run}`;
  const p = await newDoc(A, `expv-plant-${run}`, body(marker));
  assertEquals((await exportPdf(p)).status, 200);
  const shared = await call("GET", `/workbench/search?q=${q(marker)}`, undefined, B).catch(() => null);
  if (shared) {
    const j = JSON.parse(shared.text || "{}");
    for (const k of ["q", "query"]) delete j[k]; // the search echoes the question, not an answer
    assert(!JSON.stringify(j).includes(marker), "B's search");
  }
  const cols = await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.export_runs WHERE checks::text LIKE $1 OR blocking_findings::text LIKE $1 OR warnings::text LIKE $1 OR filename LIKE $1 OR path LIKE $1`, [`%${marker}%`]);
  assertEquals(cols[0].n, 0, "no stored finding, check or warning carries the document's text");
  const others = await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.thoughts WHERE content LIKE $1`, [`%${marker}%`]).catch(() => [{ n: 0 }]);
  assertEquals(others[0].n, 0, "the ops corpus (thoughts)");
});

t("E9: re-exporting the recorded version later gives that version's text; the run list shows both", async () => {
  const p = await docWith(A, `expv-e9-${run}`, 2);
  const first = await exportPdf(p);
  assertEquals(first.headers.get("x-export-version"), "2");
  await edit(p, body(`EXPV-V3-${run}`));
  await edit(p, body(`EXPV-V4-${run}`));
  const rec = (await runsOf(p))[0];
  assertEquals(rec.version, 2);
  const again = await exportPdf(p, A, `&version=${rec.version}`);
  assertEquals(again.status, 200);
  assertEquals(again.headers.get("x-export-version"), "2");
  const md = await exportMd(p, A, `&version=${rec.version}`);
  assert(md.text.includes(`EXPV-V2-${run}`) && !md.text.includes(`EXPV-V4-${run}`));
  const runs = await runsOf(p);
  assertEquals(runs.map((r) => r.version), [2, 2]);
  assertNotEquals(runs[0].id, runs[1].id);
});
