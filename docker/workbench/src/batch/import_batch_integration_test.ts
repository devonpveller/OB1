// deno test src/batch/import_batch_integration_test.ts - import batches (rwr-import-batch-api, slot 794) over a REAL workbench and database,
// two identities (the identity header) and a service key, with the stub search gate, the stub target site, the stub research service
// (the D15 scorer: a URL holding "score=high" clears the floor, any other does not) and the stub extractor.
//
// SKIPPED unless IBX_TEST_BASE is set. contract-test/run-import-batch-tests.ps1 sets it to the :wt workbench on its DISPOSABLE internal
// network (the real initdb chain with slot 794, fixtures.sql). Never point it at a live stack: it writes batches, jobs and sources.
//
// Environment: IBX_TEST_BASE, IBX_TEST_KEY (the door key), IBX_TEST_SERVICE_KEY, IBX_TEST_TARGET (the stub target site, base URL),
// IBX_TEST_GATE (the stub gate, base URL), DOCS_TEST_SUB_HEADER (default X-Test-Sub), CONTRACT_TEST_DB_HOST/_USER/_PASSWORD (superuser).
//   B1  7 lines with one non-link and one repeat make 5 jobs, report 1 left out and 1 skipped; the 5 land in the Library only
//   B2  "only me": a planted marker is in the owner's own batch and in NO shared surface (contract search, the library reads, the wiki
//       search, every shared table), and user B can read none of it
//   B3  a batch lists its items and its totals, to its owner only; a foreign batch answers exactly as a missing one
//   B4  every link reached the target through the stub gate (its log), and the workbench never contacted the target itself
//   B5  "everyone": a link the admission gate clears lands in the shared library; one it would refuse is refused with its reason; a
//       tombstoned address is refused (everyone: the gate's reopen rules; only me: the held rule)
//   B6  files: a disallowed type is refused per file with a reason and the rest are not failed; a file for "everyone" meets the gate
//   B7  two identities: B never sees A's per-user data, counts, totals or error text; B's own paste of A's only-me link is a new job
//   B8  a failed batch job's retry runs the BATCH pipeline (not the refinery add), once
//   B9  a service key has no batches (403); who_sees is asked; caps; the intake job carries the batch and who sees it
//   B10 slot 794's rules in the database: the add-target rule, the item shapes, privileges and RLS
import { assert, assertEquals, assertNotEquals } from "jsr:@std/assert@1";
import { Pool } from "postgres";

const BASE = (Deno.env.get("IBX_TEST_BASE") ?? "").replace(/\/+$/, "");
const KEY = Deno.env.get("IBX_TEST_KEY") ?? "";
const SVC_KEY = Deno.env.get("IBX_TEST_SERVICE_KEY") ?? "";
const TARGET = (Deno.env.get("IBX_TEST_TARGET") ?? "").replace(/\/+$/, "");
const GATE = (Deno.env.get("IBX_TEST_GATE") ?? "").replace(/\/+$/, "");
const SUB = Deno.env.get("DOCS_TEST_SUB_HEADER") ?? "X-Test-Sub";
const HOST = Deno.env.get("CONTRACT_TEST_DB_HOST");
const ignore = !BASE || !HOST || !TARGET || !GATE;
const rnd = () => crypto.randomUUID().replace(/-/g, "").slice(0, 10);
const A = `bat-ann-${rnd()}`;
const B = `bat-bob-${rnd()}`;
const opts = { sanitizeOps: false, sanitizeResources: false, ignore };

async function sql<T = Record<string, any>>(text: string, args: unknown[] = []): Promise<T[]> {
  const pool = new Pool({ hostname: HOST!, port: 5432, database: "openbrain", user: Deno.env.get("CONTRACT_TEST_DB_USER") ?? "postgres", password: Deno.env.get("CONTRACT_TEST_DB_PASSWORD") ?? "" }, 1, true);
  const c = await pool.connect();
  try {
    return (await c.queryObject<T>(text, args)).rows;
  } finally {
    c.release();
    await pool.end();
  }
}

type Res = { status: number; json: Record<string, any>; text: string };
async function call(method: string, path: string, o: { as?: string | null; body?: unknown; form?: FormData; key?: string } = {}): Promise<Res> {
  const headers: Record<string, string> = { "x-brain-key": o.key ?? KEY };
  if (o.as) headers[SUB] = o.as;
  let body: BodyInit | undefined;
  if (o.form) body = o.form;
  else if (o.body !== undefined) { headers["content-type"] = "application/json"; body = JSON.stringify(o.body); }
  const r = await fetch(BASE + path, { method, headers, body });
  const text = await r.text();
  let json: Record<string, any> = {};
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: r.status, json, text };
}
const link = (x: string, q = "") => `${TARGET}/page/${x}${q}`;
const batchOf = (as: string, text: string, who_sees: string) => call("POST", "/workbench/intake/batch", { as, body: { text, who_sees } });
const getBatch = (as: string, id: string) => call("GET", `/workbench/intake/batches/${id}`, { as });
async function settle(as: string, id: string, secs = 90): Promise<Record<string, any>> {
  for (let i = 0; i < secs * 2; i++) {
    const r = await getBatch(as, id);
    assertEquals(r.status, 200, r.text);
    const t = r.json.totals;
    if (t.queued + t.running === 0) return r.json;
    await new Promise((ok) => setTimeout(ok, 500));
  }
  throw new Error(`batch ${id} did not settle`);
}
const filesForm = (who_sees: string, files: [string, string][]) => {
  const fd = new FormData();
  fd.append("who_sees", who_sees);
  for (const [name, content] of files) fd.append("files", new File([content], name));
  return fd;
};
const pdf = (tag: string) => `%PDF-1.4\n${tag}\n`;
const html = (tag: string) => `<!doctype html><html><head><title>${tag}</title></head><body><p>${tag}</p></body></html>`;

const state: { a1?: Record<string, any>; markerA?: string; markerUrl?: string; erased?: string } = {};

Deno.test({ name: "B1: 7 lines with one non-link and one repeat make 5 jobs and report 1 left out and 1 skipped; all 5 land in the Library only", ...opts, fn: async () => {
  const tag = rnd();
  const text = [link(`b1-${tag}-1`), link(`b1-${tag}-2`), "this is not a link", link(`b1-${tag}-3`), link(`b1-${tag}-1`) + "/", "", link(`b1-${tag}-4`), link(`b1-${tag}-5`)].join("\n");
  const r = await batchOf(A, text, "only_me");
  assertEquals(r.status, 202, r.text);
  assertEquals(r.json.kind, "links");
  assertEquals(r.json.who_sees, "only_me");
  assertEquals({ lines: r.json.totals.lines, jobs: r.json.totals.jobs, left_out: r.json.totals.left_out, skipped: r.json.totals.skipped }, { lines: 7, jobs: 5, left_out: 1, skipped: 1 });
  assertEquals(r.json.items.map((i: any) => i.outcome), ["job", "job", "left_out", "job", "skipped", "job", "job"]);
  assertEquals(r.json.items[4].existing.kind, "batch_item");
  const done = await settle(A, r.json.id);
  assertEquals(done.totals.landed, 5, JSON.stringify(done.totals));
  for (const i of done.items.filter((x: any) => x.outcome === "job")) assertEquals(i.landed?.kind, "own_private", JSON.stringify(i));
  // no refinery, no document, no shared source: the Library alone
  const jobs = await sql(`SELECT refinery_id, doc_path, source_id, status, mode, owner_sub FROM public.import_jobs WHERE batch_id = $1::uuid`, [r.json.id]);
  assertEquals(jobs.length, 5);
  for (const j of jobs) assertEquals([j.refinery_id, j.doc_path, j.source_id, j.status, j.mode, j.owner_sub], [null, null, null, "done", "add", A]);
  assertEquals((await sql(`SELECT count(*)::int AS n FROM public.library_private_items WHERE batch_id = $1::uuid AND owner_sub = $2`, [r.json.id, A]))[0].n, 5);
  assertEquals((await sql(`SELECT count(*)::int AS n FROM public.held_sources WHERE url LIKE $1`, [`%b1-${tag}-%`]))[0].n, 0, "held in no refinery");
  state.a1 = done;
}});

Deno.test({ name: "B2: only me - a planted marker is in the owner's batch and in no shared surface; user B reads none of it", ...opts, fn: async () => {
  const marker = `ONLYMEMARKER${rnd()}`;
  state.markerA = marker;
  const url = link(marker);
  state.markerUrl = url;
  const r = await batchOf(A, url, "only_me");
  assertEquals(r.status, 202, r.text);
  const done = await settle(A, r.json.id);
  assertEquals(done.totals.landed, 1);
  const own = (await sql(`SELECT content, title FROM public.library_private_items WHERE owner_sub = $1 AND url = $2`, [A, url]))[0];
  assert(own && String(own.content).includes(marker), "the page text is kept for its owner");
  // every shared table: not one row names the marker
  const tables: [string, string][] = [["sources", "content"], ["sources", "title"], ["sources", "url"], ["source_chunks", "content"], ["held_sources", "content"], ["held_sources", "url"],
    ["thoughts", "content"], ["claims", "text"], ["wiki_pages", "body"], ["wiki_pages", "title"], ["import_job_payloads", "filename"]];
  for (const [t, c] of tables) {
    const has = await sql(`SELECT to_regclass('public.${t}') IS NOT NULL AS ok`);
    if (!has[0].ok) continue;
    assertEquals((await sql(`SELECT count(*)::int AS n FROM public.${t} WHERE ${c}::text ILIKE $1`, [`%${marker}%`]))[0].n, 0, `${t}.${c} names the marker`);
  }
  // the shared reads, as a third person and as B, and A's own shared reads: none returns it
  const shared = [`/workbench/contract/search?q=${marker}`, `/workbench/contract/search?q=${marker}&kinds=source`, `/workbench/contract/library/recent?days=7&limit=50`,
    `/workbench/search?q=${marker}`, `/workbench/sources`, `/workbench/contract/own-thoughts/search?q=${marker}`];
  for (const as of [A, B, `bat-eve-${rnd()}`]) {
    for (const p of shared) {
      const g = await call("GET", p, { as });
      // a search answer may echo the caller's own query back: that is the input, not a result
      let body = g.text;
      try { const j = JSON.parse(g.text); for (const k of ["query", "q", "search"]) delete j[k]; body = JSON.stringify(j); } catch { /* not json */ }
      assert(!body.includes(marker), `${p} as ${as === A ? "A" : "another person"} returned the marker`);
    }
  }
  // B cannot reach A's batch, items or jobs, by any read
  assertEquals((await getBatch(B, r.json.id)).status, 404);
  assert(!(await call("GET", "/workbench/intake/jobs?kinds=add,import&limit=200", { as: B })).text.includes(marker));
  assert(!(await call("GET", "/workbench/jobs", { as: B })).text.includes(marker));
  for (const j of done.items) if (j.job) {
    assertEquals((await call("GET", `/workbench/intake/jobs/add/${j.job.id}`, { as: B })).status, 404);
    assertEquals((await call("GET", `/workbench/jobs/${j.job.id}`, { as: B })).status, 404);
  }
}});

Deno.test({ name: "B3: a batch lists its items and its totals to its owner only; a foreign batch answers as a missing one", ...opts, fn: async () => {
  const a1 = state.a1!;
  const mine = await getBatch(A, a1.id);
  assertEquals(mine.status, 200);
  assertEquals(mine.json.totals.lines, 7);
  assertEquals(mine.json.items.length, 7);
  assertEquals(mine.json.items.map((i: any) => i.position), [1, 2, 3, 4, 5, 6, 7]);
  const list = await call("GET", "/workbench/intake/batches", { as: A });
  assertEquals(list.status, 200);
  assert(list.json.batches.some((b: any) => b.id === a1.id && b.totals.jobs === 5));
  // B: the list holds nothing of A's, and a foreign id is the same 404 as one that never existed
  const bl = await call("GET", "/workbench/intake/batches", { as: B });
  assertEquals(bl.status, 200);
  assert(!bl.json.batches.some((b: any) => b.id === a1.id), "B lists A's batch");
  const foreign = await getBatch(B, a1.id);
  const missing = await getBatch(B, crypto.randomUUID());
  const notId = await getBatch(B, "nope");
  assertEquals([foreign.status, missing.status, notId.status], [404, 404, 404]);
  assertEquals(foreign.text, missing.text, "a refusal for another person's batch looks the same as a missing one");
  assertEquals(foreign.text, notId.text);
  assert(!foreign.text.includes(a1.id), "the answer does not echo the id");
}});

Deno.test({ name: "B4: every link reached the target through the gate, and the workbench never contacted the target itself", ...opts, fn: async () => {
  const gateLog: { from: string; auth_ok: boolean; body: { url: string } }[] = await (await fetch(`${GATE}/__log`)).json();
  const targetLog: { path: string; from: string }[] = await (await fetch(`${TARGET}/__log`)).json();
  const ours = gateLog.filter((g) => g.body?.url?.includes("/page/b1-") || g.body?.url?.includes(state.markerA ?? "@@"));
  assert(ours.length >= 6, `the gate was asked for the batch's links (${ours.length})`);
  for (const g of ours) assertEquals(g.auth_ok, true, "with the workbench's own gate key");
  const wbAddrs = new Set(gateLog.map((g) => g.from));
  assertEquals(wbAddrs.size, 1, "one caller of the gate: the workbench");
  const hits = targetLog.filter((t) => t.path.startsWith("/page/b1-") || t.path.includes(state.markerA ?? "@@"));
  assert(hits.length >= 6, "the target was reached");
  for (const h of hits) assert(!wbAddrs.has(h.from), `the workbench (${[...wbAddrs]}) fetched ${h.path} itself`);
}});

Deno.test({ name: "B5: everyone - the admission gate decides: a clear link lands shared, a refused one is refused, a tombstoned address is refused", ...opts, fn: async () => {
  const tag = rnd();
  const good = link(`b5good-${tag}`, "?score=high");
  const bad = link(`b5bad-${tag}`);
  const r = await batchOf(A, `${good}\n${bad}`, "everyone");
  assertEquals(r.status, 202, r.text);
  const done = await settle(A, r.json.id);
  const [g, b] = done.items;
  assertEquals(g.job.status, "done", JSON.stringify(g));
  assertEquals(g.landed.kind, "shared");
  assertEquals((await sql(`SELECT count(*)::int AS n FROM public.sources WHERE id = $1::uuid AND url = $2`, [g.landed.id, good]))[0].n, 1, "the cleared link is a shared source");
  assertEquals(b.job.status, "failed", JSON.stringify(b));
  assert(String(b.job.error).startsWith("refused by the admission gate: scored 0.2 against a floor of 0.5"), b.job.error);
  assertEquals(b.landed, null);
  assertEquals((await sql(`SELECT count(*)::int AS n FROM public.sources WHERE url = $1`, [bad]))[0].n, 0, "the refused link left no source");
  assertEquals((await sql(`SELECT count(*)::int AS n FROM public.library_private_items WHERE url = $1`, [bad]))[0].n, 0, "nor a private copy");
  assertEquals((await sql(`SELECT refinery_id, doc_path FROM public.import_jobs WHERE id = $1::uuid`, [g.job.id]))[0].refinery_id, null);
  // B pasting the page A shared is skipped with the shared copy linked (a shared page is anyone's)
  const rb = await batchOf(B, good, "only_me");
  assertEquals(rb.json.items[0].outcome, "skipped");
  assertEquals(rb.json.items[0].existing, { kind: "shared", id: g.landed.id });
  // tombstone it: unlink the shared source as the lab's superuser (the cleanup flow's stage), then A erases it through the API
  // ("deliberate": the reopen path is note_only, which admits nothing), then paste the address again
  await sql(`DELETE FROM public.source_chunks WHERE source_id = $1::uuid`, [g.landed.id]);
  await sql(`UPDATE public.sources SET retraction_committed_at = now(), unlinked_at = now() WHERE id = $1::uuid`, [g.landed.id]);
  const er = await call("POST", `/workbench/contract/sources/${g.landed.id}/erase`, { as: A, body: { reason_type: "deliberate", note: "lab", eraser: { kind: "user" } } });
  if (er.status === 200) {
    state.erased = good;
    const again = await batchOf(A, good, "everyone");
    assertEquals(again.json.items[0].outcome, "job", "an erased page is not 'already imported'");
    const d2 = await settle(A, again.json.id);
    assertEquals(d2.items[0].job.status, "failed", JSON.stringify(d2.items[0]));
    assert(String(d2.items[0].job.error).startsWith("refused by the admission gate: deliberate erasure"), d2.items[0].job.error);
    const om = await batchOf(A, good, "only_me");
    const d3 = await settle(A, om.json.id);
    assertEquals(d3.items[0].job.status, "failed");
    assert(String(d3.items[0].job.error).includes("removed from the library"), d3.items[0].job.error);
  } else {
    throw new Error(`B5: the lab could not erase the shared source (${er.status}): ${er.text.slice(0, 300)}`);
  }
}});

Deno.test({ name: "B6: files - a disallowed type is refused per file with a reason and the rest are not failed; everyone meets the gate", ...opts, fn: async () => {
  const tag = rnd();
  const r = await call("POST", "/workbench/intake/batch/files", { as: A, form: filesForm("only_me", [
    [`ok-${tag}.pdf`, pdf(tag)], [`page-${tag}.html`, html(tag)], [`evil-${tag}.exe`, "MZ\u0000\u0000"], [`notes-${tag}.txt`, "plain text"], [`fail-extract-${tag}.pdf`, pdf("x")],
  ]) });
  assertEquals(r.status, 202, r.text);
  assertEquals(r.json.kind, "files");
  assertEquals({ lines: r.json.totals.lines, jobs: r.json.totals.jobs, left_out: r.json.totals.left_out }, { lines: 5, jobs: 3, left_out: 2 });
  const left = r.json.items.filter((i: any) => i.outcome === "left_out");
  assertEquals(left.map((i: any) => i.input), [`evil-${tag}.exe`, `notes-${tag}.txt`]);
  for (const l of left) assert(l.reason.includes("PDF or a saved web page"), l.reason);
  const done = await settle(A, r.json.id);
  const byName = Object.fromEntries(done.items.map((i: any) => [i.input, i]));
  assertEquals(byName[`ok-${tag}.pdf`].job.status, "done");
  assertEquals(byName[`page-${tag}.html`].job.status, "done");
  assertEquals(byName[`fail-extract-${tag}.pdf`].job.status, "failed", "an unreadable file fails alone");
  assertEquals(done.totals.landed, 2);
  assertEquals((await sql(`SELECT count(*)::int AS n FROM public.library_private_items WHERE batch_id = $1::uuid`, [r.json.id]))[0].n, 2);
  assertEquals((await sql(`SELECT count(*)::int AS n FROM public.import_job_payloads p JOIN public.import_jobs j ON j.id = p.job_id WHERE j.batch_id = $1::uuid AND j.status = 'done'`, [r.json.id]))[0].n, 0, "a landed file's bytes are dropped");
  // the file's own extracted text is the owner's: it is in no shared table
  assertEquals((await sql(`SELECT count(*)::int AS n FROM public.sources WHERE content ILIKE $1 OR title ILIKE $1`, [`%ok-${tag}%`]))[0].n, 0);
  // everyone: a file has no address to score, the stub scorer gives it 0.2: refused, and nothing shared
  const e = await call("POST", "/workbench/intake/batch/files", { as: A, form: filesForm("everyone", [[`everyone-${tag}.pdf`, pdf("e" + tag)]]) });
  assertEquals(e.status, 202, e.text);
  const de = await settle(A, e.json.id);
  assertEquals(de.items[0].job.status, "failed");
  assert(String(de.items[0].job.error).startsWith("refused by the admission gate:"), de.items[0].job.error);
  assertEquals((await sql(`SELECT count(*)::int AS n FROM public.sources WHERE title ILIKE $1`, [`%everyone-${tag}%`]))[0].n, 0);
  // too many files, none, and no who_sees
  const many = await call("POST", "/workbench/intake/batch/files", { as: A, form: filesForm("only_me", Array.from({ length: 21 }, (_, i) => [`m${i}.pdf`, pdf(String(i))] as [string, string])) });
  assertEquals(many.status, 400);
  const noWho = await call("POST", "/workbench/intake/batch/files", { as: A, form: filesForm("", [["a.pdf", pdf("a")]]) });
  assertEquals(noWho.status, 400);
  const none = await call("POST", "/workbench/intake/batch/files", { as: A, form: filesForm("only_me", []) });
  assertEquals(none.status, 400);
}});

Deno.test({ name: "B7: two identities - B never sees A's per-user data; B's own paste of A's only-me link is a new job of B's own", ...opts, fn: async () => {
  const marker = state.markerA!;
  const url = state.markerUrl!;
  const before = (await sql(`SELECT count(*)::int AS n FROM public.library_private_items WHERE owner_sub = $1`, [A]))[0].n;
  const rb = await batchOf(B, url, "only_me");
  assertEquals(rb.status, 202, rb.text);
  assertEquals(rb.json.items[0].outcome, "job", "A's private item is not B's 'already imported'");
  assertEquals(rb.json.items[0].existing, null);
  const done = await settle(B, rb.json.id);
  assertEquals(done.totals.landed, 1);
  assertEquals((await sql(`SELECT count(*)::int AS n FROM public.library_private_items WHERE owner_sub = $1`, [B]))[0].n, 1);
  assertEquals((await sql(`SELECT count(*)::int AS n FROM public.library_private_items WHERE owner_sub = $1`, [A]))[0].n, before, "A's items are unchanged");
  // B's reads of its own things carry no number or id of A's
  const bl = await call("GET", "/workbench/intake/batches", { as: B });
  assertEquals(bl.json.batches.length, (await sql(`SELECT count(*)::int AS n FROM public.import_batches WHERE owner_sub = $1`, [B]))[0].n, "B's list counts only B's own batches");
  const aIds = (await call("GET", "/workbench/intake/batches", { as: A })).json.batches.map((b: any) => b.id);
  for (const id of aIds) assert(!bl.text.includes(id) && !done.items.some((i: any) => JSON.stringify(i).includes(id)));
  const aJobs = (await sql<{ id: string }>(`SELECT id::text AS id FROM public.import_jobs WHERE owner_sub = $1 AND batch_id IS NOT NULL`, [A])).map((r) => r.id);
  const bJobs = await call("GET", "/workbench/intake/jobs?kinds=add&limit=200", { as: B });
  for (const id of aJobs) assert(!bJobs.text.includes(id), "B's job list holds none of A's batch jobs");
  assertEquals(bJobs.json.jobs.length, 1);
  // B cannot retry or cancel A's batch job (404, as a missing job)
  const some = aJobs[0];
  assertEquals((await call("POST", `/workbench/intake/jobs/add/${some}/retry`, { as: B })).status, 404);
  assertEquals((await call("POST", `/workbench/intake/jobs/add/${some}/cancel`, { as: B })).status, 404);
  assert(!(await getBatch(B, rb.json.id)).text.includes("bat-ann"), "no subject of A's in B's answers");
  void marker;
}});

Deno.test({ name: "B8: a failed batch job's retry runs the batch pipeline (never the refinery add), once", ...opts, fn: async () => {
  const x = `b8-${rnd()}`;
  const r = await batchOf(A, `${TARGET}/error/${x}`, "only_me");
  const done = await settle(A, r.json.id);
  const job = done.items[0].job;
  assertEquals(job.status, "failed");
  assert(String(job.error).startsWith("error: the site answered with an HTTP error status"), job.error);
  const retry = await call("POST", `/workbench/intake/jobs/add/${job.id}/retry`, { as: A });
  assertEquals(retry.status, 202, retry.text);
  const after = await settle(A, r.json.id);
  assertEquals(after.items[0].job.status, "failed");
  assert(String(after.items[0].job.error).startsWith("error: the site answered with an HTTP error status"), `the batch runner ran again: ${after.items[0].job.error}`);
  const second = await call("POST", `/workbench/intake/jobs/add/${job.id}/retry`, { as: A });
  assertEquals(second.status, 409, "one retry only");
  // the intake job carries its batch and who sees it
  const d = await call("GET", `/workbench/intake/jobs/add/${job.id}`, { as: A });
  assertEquals(d.json.job.detail.batch_id, r.json.id);
  assertEquals(d.json.job.detail.who_sees, "only_me");
  assertEquals(d.json.job.detail.attempts, 2);
}});

Deno.test({ name: "B9: a service key has no batches; who_sees is asked; caps; an empty paste", ...opts, fn: async () => {
  for (const [m, p] of [["POST", "/workbench/intake/batch"], ["GET", "/workbench/intake/batches"], ["GET", `/workbench/intake/batches/${crypto.randomUUID()}`], ["POST", "/workbench/intake/batch/files"]]) {
    const r = await call(m, p, { key: SVC_KEY, body: m === "POST" && !p.endsWith("files") ? { text: link("x"), who_sees: "only_me" } : undefined });
    assertEquals(r.status, 403, `${m} ${p} as a service`);
  }
  assertEquals((await call("POST", "/workbench/intake/batch", { as: A, body: { text: link("nowho") } })).status, 400, "who_sees missing");
  assertEquals((await call("POST", "/workbench/intake/batch", { as: A, body: { text: link("nowho"), who_sees: "me" } })).status, 400);
  assertEquals((await call("POST", "/workbench/intake/batch", { as: A, body: { text: "", who_sees: "only_me" } })).status, 400);
  assertEquals((await call("POST", "/workbench/intake/batch", { as: A, body: { text: "  \n \n", who_sees: "only_me" } })).status, 400);
  const many = Array.from({ length: 101 }, (_, i) => link(`cap-${i}`)).join("\n");
  const cap = await call("POST", "/workbench/intake/batch", { as: A, body: { text: many, who_sees: "only_me" } });
  assertEquals(cap.status, 400);
  assert(cap.json.error.includes("at most 100"));
  assertEquals((await sql(`SELECT count(*)::int AS n FROM public.import_jobs WHERE url LIKE $1`, [`%/page/cap-%`]))[0].n, 0, "a refused batch made no job");
  // a link the gate itself refuses fails alone, with the gate's own reason
  const r = await batchOf(A, `http://127.0.0.1/secret\n${link("fine-" + rnd())}`, "only_me");
  const done = await settle(A, r.json.id);
  assertEquals(done.items[0].job.status, "failed");
  assert(String(done.items[0].job.error).startsWith("refused:"), done.items[0].job.error);
  assertEquals(done.items[1].job.status, "done");
}});

Deno.test({ name: "B10: slot 794's rules in the database: the add-target rule, the item shapes, privileges and RLS", ...opts, fn: async () => {
  const reject = async (q: string, args: unknown[], why: string) => {
    let err = "";
    try { await sql(q, args); } catch (e) { err = String((e as Error).message); }
    assert(/violates check constraint|violates foreign key|violates not-null/.test(err), `${why}: ${err || "accepted"}`);
  };
  const bid = state.a1!.id;
  // a batch job names neither a refinery nor a document; a plain add still names exactly one
  await reject(`INSERT INTO public.import_jobs (status, mode, owner_sub, url, batch_id, refinery_id) VALUES ('queued', 'add', 'x', 'http://x/', $1::uuid, gen_random_uuid())`, [bid], "a batch job with a refinery");
  await reject(`INSERT INTO public.import_jobs (status, mode, owner_sub, url) VALUES ('queued', 'add', 'x', 'http://x/')`, [], "a plain add with no target");
  await reject(`INSERT INTO public.import_jobs (status, mode, owner_sub, url, batch_id) VALUES ('queued', 'import', 'x', 'http://x/', $1::uuid)`, [bid], "a batch job that is not an add");
  await reject(`INSERT INTO public.import_batch_items (batch_id, position, outcome, input) VALUES ($1::uuid, 99, 'job', 'x')`, [bid], "a job item with no job");
  await reject(`INSERT INTO public.import_batch_items (batch_id, position, outcome, input, reason) VALUES ($1::uuid, 99, 'skipped', 'x', 'r')`, [bid], "a skipped item with no existing copy");
  await reject(`INSERT INTO public.import_batch_items (batch_id, position, outcome, input) VALUES ($1::uuid, 99, 'left_out', 'x')`, [bid], "a left-out item with no reason");
  await reject(`INSERT INTO public.import_batches (owner_sub, actor_sub, kind, who_sees) VALUES ('x', 'x', 'links', 'anyone')`, [], "who_sees is only_me or everyone");
  await reject(`INSERT INTO public.import_batches (owner_sub, actor_sub, kind, who_sees) VALUES ('', 'x', 'links', 'only_me')`, [], "an empty owner");
  // no role but ob_workbench reads the three tables
  const roles = await sql<{ r: string; t: string; can: boolean }>(
    `SELECT r.rolname AS r, t AS t, has_table_privilege(r.rolname, 'public.' || t, 'SELECT') AS can
       FROM pg_roles r, unnest(ARRAY['import_batches', 'import_batch_items', 'library_private_items']) t
      WHERE r.rolname IN ('service_role', 'anon', 'ob_app_memory', 'authenticator')`);
  for (const x of roles) assertEquals(x.can, false, `${x.r} can read ${x.t}`);
  const check = await sql<{ v: string }>(`SELECT 'ok' AS v`);
  assertEquals(check[0].v, "ok");
  assertNotEquals((await sql(`SELECT count(*)::int AS n FROM pg_policy WHERE polrelid = 'public.library_private_items'::regclass`))[0].n, 0);
}});
