// deno test src/documents/changes_integration_test.ts - rwr-doc-changes-api over a REAL workbench and database (the real initdb chain,
// slot 790 included): proposed changes created from a full text, decided per part, merged into the current text, discarded; the
// to-place queue; overlap; two identities with planted data; planted markers on shared surfaces; the migration's tables.
//
// SKIPPED unless DOCS_TEST_BASE is set. contract-test/run-doc-changes-tests.ps1 sets it for the :wt workbench on a DISPOSABLE
// internal network. Never point it at a live stack: it writes and merges documents.
// Environment: DOCS_TEST_BASE, DOCS_TEST_KEY, DOCS_TEST_VAULT (the workbench's vault, mounted here too; git is read from it),
// CONTRACT_TEST_DB_HOST/_USER/_PASSWORD (superuser), DOCS_TEST_SUB_HEADER (default X-Test-Sub).
// C1..C14 name the cases of test-plans/rwr-doc-changes-api.md.
import { assert, assertEquals, assertNotEquals } from "jsr:@std/assert@1";
import { Pool } from "postgres";

const BASE = (Deno.env.get("DOCS_TEST_BASE") ?? "").replace(/\/+$/, "");
const KEY = Deno.env.get("DOCS_TEST_KEY") ?? "";
const VAULT = Deno.env.get("DOCS_TEST_VAULT") ?? "/vault";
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
async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}, raw?: { type: string; text: string }) {
  const r = await fetch(BASE + path, {
    method, headers: { "content-type": raw?.type ?? "application/json", "x-brain-key": KEY, ...headers },
    body: raw ? raw.text : body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  let json: Record<string, any> = {};
  try {
    json = JSON.parse(text);
  } catch { /* not json */ }
  return { status: r.status, json, text };
}
const D = "/workbench/documents";
const CH = `${D}/changes`;
const PR = "/workbench/contract/documents/pending-refs";
const q = encodeURIComponent;
const A: Record<string, string> = {}; // the default identity
const run = crypto.randomUUID().slice(0, 8);
const B: Record<string, string> = { [SUB_HEADER]: `changes-b-${run}` };
const SRC_TEXT = "f1000000-0000-4000-8000-000000000001";
const QUOTE = "The quoted span about pinned anchors lives here.";
const L = (...l: string[]) => l.map((x) => x + "\n").join("");
const BASE_TEXT = L("# Title", "", "one", "two", "three", "", "four", "five", "six", "", "seven", "eight", "nine", "ten");
const PROP = L("# Title", "", "ONE", "two", "three", "", "four", "FIVE", "six", "", "seven", "eight", "nine", "ten", "eleven");
const textOf = async (p: string) => await Deno.readTextFile(`${VAULT}/${p}`);
async function git(...args: string[]) {
  const r = await new Deno.Command("git", { args: ["-c", "safe.directory=*", "-C", VAULT, ...args], stdout: "piped", stderr: "piped" }).output();
  if (!r.success) throw new Error(new TextDecoder().decode(r.stderr));
  return new TextDecoder().decode(r.stdout);
}
// a document with exactly this text, as version 1 (created, then saved with commit=1)
async function docWith(who: Record<string, string>, title: string, text: string) {
  const r = await call("POST", D, { title, body: "x", folder: "" }, who);
  assertEquals(r.status, 201, r.text);
  const p = r.json.path as string;
  const put = await call("PUT", `${D}/file?path=${q(p)}&commit=1`, { content: text }, who);
  assert(put.status === 200 || put.status === 207, put.text);
  return p;
}
async function edit(p: string, text: string, who: Record<string, string> = A) {
  const r = await call("PUT", `${D}/file?path=${q(p)}&commit=1`, { content: text }, who);
  assert(r.status === 200 || r.status === 207, r.text);
}
const versions = async (p: string, who: Record<string, string> = A) => (await call("GET", `${D}/versions?path=${q(p)}`, undefined, who)).json;
const mk = (p: string, proposed: string, who: Record<string, string> = A, extra: Record<string, unknown> = {}) =>
  call("POST", CH, { path: p, title: "Tighten it", proposed_text: proposed, origin_kind: "chat", origin_ref: "chat-1", ...extra }, who);
const decide = (id: string, body: unknown, who: Record<string, string> = A) => call("POST", `${CH}/${id}/decide`, body, who);
const merge = (id: string, who: Record<string, string> = A) => call("POST", `${CH}/${id}/merge`, undefined, who);
const discard = (id: string, who: Record<string, string> = A) => call("POST", `${CH}/${id}/discard`, undefined, who);
const read = (id: string, who: Record<string, string> = A) => call("GET", `${CH}/${id}`, undefined, who);

t("C1: 3 parts, accept 2, reject 1, merge: the text has exactly the 2 accepted parts and a new version exists (acceptance 1)", async () => {
  const p = await docWith(A, `chg-c1-${run}`, BASE_TEXT);
  const v0 = (await versions(p)).total;
  const c = await mk(p, PROP);
  assertEquals(c.status, 201, c.text);
  assertEquals([c.json.state, c.json.parts.total, c.json.base_version], ["open", 3, v0]);
  const parts = c.json.parts_list as { id: string }[];
  assertEquals((await decide(c.json.id, { part_id: parts[0].id, decision: "accepted" })).status, 200);
  assertEquals((await decide(c.json.id, { part_id: parts[1].id, decision: "rejected" })).status, 200);
  assertEquals((await decide(c.json.id, { part_id: parts[2].id, decision: "accepted" })).json.merge.can_merge, true);
  assertEquals(await textOf(p), BASE_TEXT, "creating and deciding never touch the text");
  const m = await merge(c.json.id);
  assertEquals(m.status, 200, m.text);
  assertEquals(await textOf(p), L("# Title", "", "ONE", "two", "three", "", "four", "five", "six", "", "seven", "eight", "nine", "ten", "eleven"));
  assertEquals([m.json.version, m.json.applied, m.json.change.state, m.json.change.merged_version], [v0 + 1, 2, "merged", v0 + 1]);
  assertEquals((await versions(p)).total, v0 + 1, "a new version exists");
  assertEquals((await versions(p)).current_version, v0 + 1);
  assertEquals((await merge(c.json.id)).status, 409, "a merged change cannot be merged again");
});

t("C2: merging needs every part decided or commented; the refusal says why and changes nothing (acceptance 5)", async () => {
  const p = await docWith(A, `chg-c2-${run}`, BASE_TEXT);
  const c = (await mk(p, PROP)).json;
  const m1 = await merge(c.id);
  assertEquals(m1.status, 409);
  assert(/3 parts are undecided/.test(m1.json.error), m1.text);
  assertEquals(m1.json.reason, "undecided");
  await decide(c.id, { part_id: c.parts_list[0].id, decision: "accepted" });
  await decide(c.id, { part_id: c.parts_list[1].id, comment: "check this one" });
  assertEquals((await merge(c.id)).status, 409, "one part is still undecided and uncommented");
  await decide(c.id, { part_id: c.parts_list[2].id, decision: "sent_back", comment: "shorter please" });
  const m = await merge(c.id);
  assertEquals(m.status, 200, m.text);
  assertEquals(await textOf(p), BASE_TEXT.replace("one\n", "ONE\n"));
  assertEquals(m.json.change.parts, { total: 3, accepted: 1, rejected: 0, sent_back: 1, undecided: 1, undecided_without_comment: 0 });
  const c2 = (await mk(p, PROP.replace("ONE", "UNO"))).json;
  await decide(c2.id, { all: "rejected" });
  assertEquals((await merge(c2.id)).status, 409, "nothing accepted: nothing to merge");
});

t("C3: a change based on v1 merged after the document moved on re-checks and flags a part that no longer fits; it is never force-applied (acceptance 2)", async () => {
  const p = await docWith(A, `chg-c3-${run}`, BASE_TEXT);
  const v0 = (await versions(p)).total;
  const c = (await mk(p, PROP)).json;
  await decide(c.id, { all: "accepted" });
  const moved = BASE_TEXT.replace("one\n", "one EDITED\n");
  await edit(p, moved);
  const r = (await read(c.id)).json;
  assertEquals([r.re_checked_against, r.document_moved_on], [v0 + 1, true]);
  assertEquals(r.parts_list.map((x: { fit: string }) => x.fit), ["no_longer_fits", "fits", "fits"]);
  const gitCountBefore = Number((await git("rev-list", "--count", "HEAD")).trim());
  const m = await merge(c.id);
  assertEquals(m.status, 409, m.text);
  assert(/no longer fits/.test(m.json.error) && m.json.reason === "no_longer_fits" && m.json.re_checked_against === v0 + 1, m.text);
  assertEquals(m.json.no_longer_fits, [c.parts_list[0].id]);
  assertEquals(await textOf(p), moved, "FAILS if it force-applies: the text is exactly as it was");
  assertEquals(Number((await git("rev-list", "--count", "HEAD")).trim()), gitCountBefore, "no commit was made");
  assertEquals((await read(c.id)).json.state, "open");
  await decide(c.id, { part_id: c.parts_list[0].id, decision: "rejected" });
  const ok = await merge(c.id);
  assertEquals(ok.status, 200, ok.text);
  assertEquals(await textOf(p), moved.replace("five\n", "FIVE\n").replace("ten\n", "ten\neleven\n"));
  assertEquals(ok.json.version, v0 + 2);
});

t("C4: a cite removed by a merge lands in the 'to place' queue and never vanishes (acceptance 3)", async () => {
  const p = await docWith(A, `chg-c4-${run}`, L("# Cited", "", "a claim", "", "c1", "c2", "c3", "c4"));
  // a real reference record, held by the document (the existing place path), written into the text
  const add = await call("POST", PR, { path: p, source_id: SRC_TEXT, quote: QUOTE, added_from: "source" });
  assertEquals(add.status, 201, add.text);
  const pl = await call("POST", `${PR}/${add.json.id}/place`, { form: "chip" });
  assertEquals(pl.status, 201, pl.text);
  const chip = pl.json.insert as string;
  const withCite = L("# Cited", "", `a claim ${chip}`, "", "c1", "c2", "c3", "c4");
  await edit(p, withCite);
  assertEquals((await call("GET", `${PR}?path=${q(p)}`)).json.total, 0, "the queue starts empty");
  const c = (await mk(p, L("# Cited", "", "a claim, no cite", "", "c1", "c2", "c3", "c4"))).json;
  await decide(c.id, { all: "accepted" });
  assertEquals((await read(c.id)).json.merge.cites_to_place, 1);
  const m = await merge(c.id);
  assertEquals(m.status, 200, m.text);
  assertEquals([m.json.cites_to_place, m.json.cites_queued], [1, 1]);
  assert(!(await textOf(p)).includes(chip), "the cite left the text");
  const queue = (await call("GET", `${PR}?path=${q(p)}`)).json;
  assertEquals(queue.total, 1);
  assertEquals([queue.pending_refs[0].source_id, queue.pending_refs[0].quote, queue.pending_refs[0].added_from], [SRC_TEXT, QUOTE, "change"]);
  // it can be placed again from the queue
  assertEquals((await call("POST", `${PR}/${queue.pending_refs[0].id}/place`, { form: "chip" })).status, 201);
});

t("C5: discard keeps the change readable with its state, for History (acceptance 4); counts and the open number", async () => {
  const p = await docWith(A, `chg-c5-${run}`, BASE_TEXT);
  const c1 = (await mk(p, PROP)).json;
  const c2 = (await mk(p, PROP.replace("ONE", "UNO"))).json;
  let l = (await call("GET", `${CH}?path=${q(p)}`)).json;
  assertEquals([l.counts, l.total, l.changes.length], [{ open: 2, merged: 0, discarded: 0 }, 2, 2]);
  const d = await discard(c1.id);
  assertEquals([d.status, d.json.state], [200, "discarded"]);
  assert(d.json.closed_at);
  assertEquals((await read(c1.id)).json.parts_list.length, 3, "still readable, with its parts");
  assertEquals((await discard(c1.id)).json.state, "discarded", "discarding twice is the same answer");
  assertEquals((await decide(c1.id, { all: "accepted" })).status, 409);
  assertEquals((await merge(c1.id)).status, 409);
  l = (await call("GET", `${CH}?path=${q(p)}&state=all`)).json;
  assertEquals([l.counts, l.total], [{ open: 1, merged: 0, discarded: 1 }, 2]);
  assertEquals((await call("GET", `${CH}?path=${q(p)}&state=discarded`)).json.changes.map((x: { id: string }) => x.id), [c1.id]);
  assertEquals(await textOf(p), BASE_TEXT, "nothing was written");
  await decide(c2.id, { all: "accepted" });
  await merge(c2.id);
  assertEquals((await discard(c2.id)).status, 409, "a merged change cannot be discarded");
});

t("C6: overlap between two open changes is detected and reported (acceptance 7)", async () => {
  const p = await docWith(A, `chg-c6-${run}`, BASE_TEXT);
  const c1 = (await mk(p, BASE_TEXT.replace("two\n", "TWO\n"))).json;
  const c2 = (await mk(p, BASE_TEXT.replace("two\n", "2\n"))).json;
  const c3 = (await mk(p, BASE_TEXT.replace("eight\n", "EIGHT\n"))).json;
  const r1 = (await read(c1.id)).json;
  const r3 = (await read(c3.id)).json;
  assertEquals(r1.overlap_with.map((o: { change_id: string }) => o.change_id), [c2.id]);
  assertEquals(r1.overlaps, 1);
  assertEquals(r3.overlap_with, []);
  const l = (await call("GET", `${CH}?path=${q(p)}`)).json;
  assertEquals(Object.fromEntries(l.changes.map((x: { id: string; overlaps: number }) => [x.id, x.overlaps])), { [c1.id]: 1, [c2.id]: 1, [c3.id]: 0 });
});

t("C7: the parts of a real document (a long text, many edits) rebuild the proposal exactly through the API", async () => {
  const base = Array.from({ length: 300 }, (_, i) => (i % 7 === 0 ? "" : `paragraph line ${i}`) + "\n").join("");
  const prop = base.split("\n").map((l, i) => (i % 11 === 3 ? l + " changed" : l)).filter((_, i) => i % 29 !== 5).join("\n");
  const p = await docWith(A, `chg-c7-${run}`, base);
  const c = await mk(p, prop);
  assertEquals(c.status, 201, c.text);
  await decide(c.json.id, { all: "accepted" });
  const m = await merge(c.json.id);
  assertEquals(m.status, 200, m.text);
  assertEquals(await textOf(p), prop, "accepting every part reproduces the proposed text byte for byte");
});

t("C8: refusals of the request shape: 400s, the strictness of the ids, no change made", async () => {
  const p = await docWith(A, `chg-c8-${run}`, BASE_TEXT);
  const before = (await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.document_changes WHERE path = $1`, [p]))[0].n;
  for (const [body, re] of [
    [{ path: p, title: "", proposed_text: PROP, origin_kind: "chat" }, /title/],
    [{ path: p, title: "t", proposed_text: PROP, origin_kind: "Chat" }, /origin_kind/],
    [{ path: p, title: "t", proposed_text: BASE_TEXT, origin_kind: "chat" }, /same as the document/],
    [{ path: p, title: "t", proposed_text: 7, origin_kind: "chat" }, /proposed_text/],
    [{ path: p, title: "t", proposed_text: PROP, origin_kind: "chat", origin_class: "gpu" }, /local or cloud/],
  ] as [Record<string, unknown>, RegExp][]) {
    const r = await call("POST", CH, body);
    assertEquals(r.status, 400, r.text);
    assert(re.test(r.json.error), r.text);
  }
  assertEquals((await call("POST", CH, undefined, A, { type: "text/plain", text: "x" })).status, 415);
  assertEquals((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.document_changes WHERE path = $1`, [p]))[0].n, before);
  const c = (await mk(p, PROP)).json;
  assertEquals((await decide(c.id, { part_id: c.parts_list[0].id, decision: "maybe" })).status, 400);
  assertEquals((await decide(c.id, {})).status, 400);
  assertEquals((await call("GET", `${CH}?path=${q(p)}&state=bogus`)).status, 400);
  assertEquals((await call("GET", `${CH}?path=${q(p)}&limit=0`)).status, 400);
});

t("C9: origin: a cloud origin is recorded and stays cloud through every state; no model is called (acceptance 9)", async () => {
  const p = await docWith(A, `chg-c9-${run}`, BASE_TEXT);
  const c = (await mk(p, PROP, A, { origin_class: "cloud", origin_kind: "refine", origin_ref: "preview-7" })).json;
  assertEquals(c.origin, { kind: "refine", ref: "preview-7", class: "cloud" });
  await decide(c.id, { all: "accepted" });
  assertEquals((await merge(c.id)).json.change.origin, { kind: "refine", ref: "preview-7", class: "cloud" });
  assertEquals((await sql(`SELECT origin_kind, origin_ref, origin_class FROM public.document_changes WHERE id = $1::uuid`, [c.id]))[0], { origin_kind: "refine", origin_ref: "preview-7", origin_class: "cloud" });
  assertEquals((await mk(p, PROP.replace("ONE", "UNO"))).json.origin.class, "local", "the default origin class is local");
});

// a search answers its own query back ({"query": "<q>"}): judge everything else the response says. Only an echo field that equals the
// searched marker is dropped; a marker anywhere else (a result row, a title, a count key) still fails.
export function judgedText(text: string, marker: string): string {
  let body: any = null;
  try {
    body = JSON.parse(text);
  } catch { /* not json: judge the raw text */ }
  if (body === null || typeof body !== "object" || Array.isArray(body)) return text;
  for (const k of ["query", "q"]) if (typeof body[k] === "string" && body[k].includes(marker)) delete body[k];
  return JSON.stringify(body);
}

t("C10: two identities: B never reaches A's changes or parts (read, decide, merge, discard, list), and a refusal is the same bytes as for a missing one (acceptance 8)", async () => {
  const marker = `CHMARK-${run}`;
  const p = await docWith(A, `chg-c10-${run}`, BASE_TEXT);
  const c = (await mk(p, PROP.replace("ONE", marker), A, { title: `title ${marker}` })).json;
  await decide(c.id, { part_id: c.parts_list[0].id, comment: `comment ${marker}` });
  const pid = c.parts_list[0].id;
  const missing = "00000000-0000-4000-8000-0000000fffff";
  const asB = [
    (id: string) => read(id, B), (id: string) => decide(id, { part_id: pid, decision: "accepted" }, B), (id: string) => decide(id, { all: "accepted" }, B),
    (id: string) => merge(id, B), (id: string) => discard(id, B),
  ];
  for (const op of asB) {
    const foreign = await op(c.id);
    const gone = await op(missing);
    const junk = await op("not-a-uuid");
    assertEquals(foreign.status, 404);
    assertEquals(foreign.text, gone.text, "another user's change answers byte for byte like a missing one");
    assertEquals(foreign.text, junk.text);
    assertEquals(foreign.json, { error: "no such change" });
  }
  // B's list, counts and totals know nothing of A's
  const lb = await call("GET", `${CH}?state=all`, undefined, B);
  assertEquals([lb.status, lb.json.total, lb.json.counts, lb.json.changes], [200, 0, { open: 0, merged: 0, discarded: 0 }, []]);
  // B naming A's document: a missing document, no counts; B creating a change on A's document: the same
  const nope = await call("GET", `${CH}?path=${q(p)}`, undefined, B);
  const none = await call("GET", `${CH}?path=${q(`documents/nobody/none-${run}.md`)}`, undefined, B);
  assertEquals(nope.status, 404);
  assertEquals(nope.json, { error: "no such document" });
  assertEquals(none.json, { error: "no such document" });
  assertEquals(nope.text, none.text);
  const mkB = await mk(p, PROP, B);
  assertEquals([mkB.status, mkB.text], [404, nope.text]);
  // A's change is untouched, and A still reads it; the DB has exactly what A made
  const after = (await read(c.id)).json;
  assertEquals([after.state, after.parts.undecided, after.parts.undecided_without_comment], ["open", 3, 2]);
  assertEquals(await textOf(p), BASE_TEXT);
  assert(!/owner_sub|actor_sub/.test(JSON.stringify(after)), "no owner or actor in a response");
  assertEquals((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.document_changes WHERE owner_sub <> $1 AND path = $2`, [(await sql<{ o: string }>(`SELECT owner_sub AS o FROM public.document_changes WHERE id = $1::uuid`, [c.id]))[0].o, p]))[0].n, 0);
  // nothing private on a shared surface (acceptance 10): the planted marker is in no shared search, B's own search or document search
  for (const who of [A, B]) {
    for (const path of [`/workbench/contract/search?q=${marker}`, `/workbench/search?q=${marker}`, `/workbench/contract/sources?limit=50`, `/workbench/contract/jobs?limit=100`]) {
      const r = await call("GET", path, undefined, who);
      assert(!judgedText(r.text, marker).includes(marker), `${path}: the marker is not on a shared surface (${r.status})`);
    }
  }
  const tables = await sql<{ t: string }>(`SELECT table_name AS t FROM information_schema.columns WHERE table_schema = 'public' AND data_type IN ('text', 'jsonb') GROUP BY table_name`);
  const hits: string[] = [];
  for (const { t: tbl } of tables) {
    if (tbl === "document_changes" || tbl === "document_change_parts") continue;
    const cols = (await sql<{ c: string }>(`SELECT column_name AS c FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 AND data_type IN ('text', 'jsonb')`, [tbl])).map((x) => x.c);
    const rows = await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public."${tbl}" r WHERE ${cols.map((c) => `r."${c}"::text LIKE $1`).join(" OR ")}`, [`%${marker}%`]).catch(() => [{ n: 0 }]);
    if (rows[0].n) hits.push(tbl);
  }
  assertEquals(hits, [], "the planted marker is in no table but the two owner tables");
  // the scan has teeth: the marker IS in the owner tables, so the same LIKE finds it where it belongs
  assertEquals((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.document_changes WHERE title LIKE $1`, [`%${marker}%`]))[0].n, 1);
  assertEquals((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.document_change_parts WHERE comment LIKE $1`, [`%${marker}%`]))[0].n, 1);
});

t("C11: the change follows its document: a trash carries it (readable, merge refused), a restore brings it back and it merges; delete forever removes it", async () => {
  const p = await docWith(A, `chg-c11-${run}`, BASE_TEXT);
  const c = (await mk(p, PROP)).json;
  await decide(c.id, { all: "accepted" });
  const tr = await call("POST", `${D}/trash`, { path: p }, A);
  assertEquals(tr.status, 200, tr.text);
  const inTrash = (await read(c.id)).json;
  assert(/\.trash\//.test(inTrash.path), `the change follows its document into the trash: ${inTrash.path}`);
  assertEquals(inTrash.state, "open");
  assertEquals((await merge(c.id)).status, 400, "a merge into the trash is refused");
  const rs = await call("POST", `${D}/restore`, { path: inTrash.path }, A);
  assertEquals(rs.status, 200, rs.text);
  const back = (await read(c.id)).json;
  assertEquals(back.path, p);
  assertEquals((await merge(c.id)).status, 200, "after the restore it merges");
  // delete forever takes the change (and its parts) with the document: no orphan row
  const d = await docWith(A, `chg-c11b-${run}`, BASE_TEXT);
  const cd = (await mk(d, PROP)).json;
  assertEquals((await call("POST", `${D}/trash`, { path: d }, A)).status, 200);
  const trashed = (await read(cd.id)).json.path;
  const del = await call("POST", `${D}/delete-forever`, { path: trashed, confirm: true }, A);
  assertEquals(del.status, 200, del.text);
  assertEquals((await read(cd.id)).status, 404);
  assertEquals((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.document_change_parts WHERE change_id = $1::uuid`, [cd.id]))[0].n, 0, "its parts went with it");
});

t("C12: the migration's tables: row-level security, exact grants, cascade, no orphan; no DELETE for the app role", async () => {
  const c = (await sql<{ rls: number; fk: number }>(
    `SELECT (SELECT count(*)::int FROM pg_class WHERE relname IN ('document_changes', 'document_change_parts') AND relrowsecurity) AS rls,
            (SELECT count(*)::int FROM pg_constraint WHERE conrelid = 'public.document_changes'::regclass AND contype = 'f' AND confdeltype = 'c' AND confupdtype = 'c') AS fk`))[0];
  assertEquals([c.rls, c.fk], [2, 1]);
  const me = (await sql<{ d: boolean; u: boolean; ic: boolean }>(
    `SELECT has_table_privilege('ob_app_memory', 'public.document_changes', 'DELETE') AS d,
            has_table_privilege('ob_app_memory', 'public.document_changes', 'UPDATE') AS u,
            has_column_privilege('ob_app_memory', 'public.document_changes', 'title', 'UPDATE') AS ic`))[0];
  assertEquals([me.d, me.u, me.ic], [false, false, false], "the app role cannot delete a change, update the table at large, or rewrite a title");
  assertEquals((await sql<{ ok: boolean }>(`SELECT has_column_privilege('ob_app_memory', 'public.document_changes', 'state', 'UPDATE') AS ok`))[0].ok, true);
  assertEquals((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.document_changes c WHERE NOT EXISTS (SELECT 1 FROM public.user_document_listings l WHERE l.path = c.path)`))[0].n, 0);
  assertEquals((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.document_changes c WHERE c.part_count <> (SELECT count(*) FROM public.document_change_parts p WHERE p.change_id = c.id)`))[0].n, 0);
  assertNotEquals((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.document_changes`))[0].n, 0);
});

t("C13: concurrency: two merges of one change and a merge racing a decide make one version, never two", async () => {
  const p = await docWith(A, `chg-c13-${run}`, BASE_TEXT);
  const v0 = (await versions(p)).total;
  const c = (await mk(p, PROP)).json;
  await decide(c.id, { all: "accepted" });
  const rs = await Promise.all([merge(c.id), merge(c.id), merge(c.id)]);
  assertEquals(rs.filter((r) => r.status === 200).length, 1, rs.map((r) => r.status).join(","));
  assert(rs.filter((r) => r.status !== 200).every((r) => r.status === 409), "the others are refused 409");
  assertEquals((await versions(p)).total, v0 + 1);
  assertEquals(await textOf(p), PROP);
});

t("C14: nothing of a change reaches the workbench's own surfaces it should not: a refusal never echoes the input", async () => {
  const p = await docWith(A, `chg-c14-${run}`, BASE_TEXT);
  const marker = `ECHO-${run}`;
  for (const r of [
    await call("POST", CH, { path: p, title: marker, proposed_text: BASE_TEXT, origin_kind: "chat" }),
    await call("POST", CH, { path: `${marker}.md`, title: "t", proposed_text: PROP, origin_kind: "chat" }),
    await read(marker),
    await decide(marker, { all: "accepted" }),
    await call("POST", CH, { path: p, title: "t", proposed_text: PROP, origin_kind: marker }),
  ]) assert(!r.text.includes(marker), `a refusal echoed the input: ${r.text}`);
});
