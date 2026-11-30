// deno test -A src/documents/changes_test.ts - rwr-doc-changes-api, no database and no server: a REAL git vault in a temp
// directory and an in-memory stand-in for the two tables (and the listing, holder and to-place tables the merge reads). Every
// statement the module sends is dispatched on its text, and the stand-in honours the owner filter ONLY if the statement carries it
// (a mutation that drops `owner_sub = ...` from a query shows as a leak here).
//
// Covers: create (split into parts; refusals), decide per part and all, merge (exactly the accepted parts and a new version; every
// part decided or commented; a part that no longer fits is flagged and nothing is written; a removed cite lands in the to-place queue;
// a full queue refuses before any write), discard (kept, state discarded), overlap between open changes, origin class, and the
// two-identity rules (another user's change, part and document answer like missing ones, byte for byte).
import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1";

const vault = await Deno.makeTempDir({ prefix: "changes-vault-" });
Deno.env.set("WIKI_GIT_DIR", vault);
const git = async (...a: string[]) => {
  const r = await new Deno.Command("git", { args: ["-C", vault, ...a], stdout: "piped", stderr: "piped" }).output();
  if (!r.success) throw new Error(new TextDecoder().decode(r.stderr));
  return new TextDecoder().decode(r.stdout);
};
await git("init", "-q");
await git("config", "user.email", "t@lab.local");
await git("config", "user.name", "lab");
const c = await import("./changes.ts");
const vlt = { ...(await import("../util/vault.ts")), ...(await import("../util/vault_versions.ts")) };
const { DocError, sha256 } = await import("./repo.ts");
const { versionsOf } = await import("./versions.ts");

const A = { sub: "user-a", actor: "user-a", name: "Alice", key: "user-a" };
const B = { sub: "user-b", actor: "user-b", name: "Bob", key: "user-b" };

// ── the in-memory tables ─────────────────────────────────────────────────────────────────────
interface Ch { id: string; owner_sub: string; actor_sub: string; path: string; title: string; origin_kind: string; origin_ref: string; origin_class: string; state: string; base_version: number | null; base_hash: string; part_count: number; created_at: string; closed_at: string | null; merged_version: number | null; merged_hash: string | null }
interface Pt { id: string; change_id: string; owner_sub: string; idx: number; base_start: number; old_text: string; new_text: string; ctx_before: string; ctx_after: string; decision: string; comment: string; decided_at: string | null }
interface Pend { owner_sub: string; path: string; source_id: string; quote: string; added_from: string }
const changes: Ch[] = [];
const parts: Pt[] = [];
const pending: Pend[] = [];
const holders: { holder_ref: string; reference_id: string; source_id: string; quote: string; seq: number }[] = [];
const listing = new Map<string, string>(); // path -> owner_sub
const log: string[] = [];
let seq = 0;
let failPendingInsert = false;
const uid = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`;
const iso = () => new Date(Date.UTC(2026, 10, 30, 0, 0, seq)).toISOString();
const view = (r: Ch) => ({ ...r }); // the SELECT list is the row

// deno-lint-ignore no-explicit-any
const db: any = {
  query: (sql: string, a: unknown[] = []) => {
    const s = sql.replace(/\s+/g, " ").trim();
    log.push(s);
    const owner = (r: { owner_sub: string }, i: number) => !new RegExp(`owner_sub = \\$${i}\\b`).test(s) || r.owner_sub === a[i - 1];
    if (/FROM public\.user_document_listings WHERE path = \$1 AND owner_sub = \$2/.test(s)) return Promise.resolve([{ ok: listing.get(a[0] as string) === a[1] }]);
    if (/FROM public\.user_document_listings WHERE path = \$1$/.test(s)) {
      return Promise.resolve(listing.has(a[0] as string) ? [{ id: "x", path: a[0], title: "t", updated_at: "", refinery_id: null, owner_sub: listing.get(a[0] as string) }] : []);
    }
    if (/pg_advisory_xact_lock/.test(s)) return Promise.resolve([]);
    if (/SELECT count\(\*\)::int AS n FROM public\.document_changes WHERE owner_sub = \$1 AND path = \$2 AND state = 'open'/.test(s)) {
      return Promise.resolve([{ n: changes.filter((x) => x.owner_sub === a[0] && x.path === a[1] && x.state === "open").length }]);
    }
    if (/INSERT INTO public\.document_changes/.test(s)) {
      const row: Ch = {
        id: uid(), owner_sub: a[0] as string, actor_sub: a[1] as string, path: a[2] as string, title: a[3] as string, origin_kind: a[4] as string,
        origin_ref: a[5] as string, origin_class: a[6] as string, state: "open", base_version: a[7] as number | null, base_hash: a[8] as string,
        part_count: a[9] as number, created_at: iso(), closed_at: null, merged_version: null, merged_hash: null,
      };
      changes.push(row);
      return Promise.resolve([{ id: row.id }]);
    }
    if (/INSERT INTO public\.document_change_parts/.test(s)) {
      const [cid, o, idx, start, old, neu, b, af] = a as [string, string, number[], number[], string[], string[], string[], string[]];
      idx.forEach((i, k) => parts.push({ id: uid(), change_id: cid, owner_sub: o, idx: i, base_start: start[k], old_text: old[k], new_text: neu[k], ctx_before: b[k], ctx_after: af[k], decision: "undecided", comment: "", decided_at: null }));
      return Promise.resolve([]);
    }
    if (/FROM public\.document_changes WHERE id = \$1 AND owner_sub = \$2/.test(s)) {
      return Promise.resolve(changes.filter((x) => x.id === a[0] && owner(x, 2)).map(view));
    }
    if (/FROM public\.document_changes WHERE owner_sub = \$1 AND path = \$2 AND state = 'open' ORDER BY/.test(s)) {
      return Promise.resolve(changes.filter((x) => x.owner_sub === a[0] && x.path === a[1] && x.state === "open").map(view));
    }
    if (/SELECT state, count\(\*\)::int AS n FROM public\.document_changes WHERE/.test(s)) {
      const rows = changes.filter((x) => x.owner_sub === a[0] && (!/path = \$2/.test(s) || x.path === a[1]));
      const out: { state: string; n: number }[] = [];
      for (const st of ["open", "merged", "discarded"]) { const n = rows.filter((x) => x.state === st).length; if (n) out.push({ state: st, n }); }
      return Promise.resolve(out);
    }
    if (/FROM public\.document_changes WHERE owner_sub = \$1.* ORDER BY created_at DESC/.test(s)) {
      let rows = changes.filter((x) => x.owner_sub === a[0]);
      let i = 1;
      if (/path = \$2/.test(s)) { const want = a[i++]; rows = rows.filter((x) => x.path === want); }
      if (/state = \$\d/.test(s)) { const want = a[i++]; rows = rows.filter((x) => x.state === want); }
      return Promise.resolve(rows.slice().reverse().slice(0, a[a.length - 1] as number).map(view));
    }
    if (/FROM public\.document_change_parts\s*WHERE owner_sub = \$1 AND change_id = ANY/.test(s) || /FROM public\.document_change_parts WHERE owner_sub = \$1 AND change_id = ANY/.test(s)) {
      return Promise.resolve(parts.filter((p) => p.owner_sub === a[0] && (a[1] as string[]).includes(p.change_id)).sort((x, y) => x.idx - y.idx));
    }
    if (/FROM public\.document_change_parts WHERE change_id = \$1 AND owner_sub = \$2 ORDER BY idx/.test(s)) {
      return Promise.resolve(parts.filter((p) => p.change_id === a[0] && owner(p, 2)).sort((x, y) => x.idx - y.idx));
    }
    if (/UPDATE public\.document_change_parts SET decision = \$3, decided_at = now\(\) WHERE change_id = \$1 AND owner_sub = \$2 AND decision = 'undecided'/.test(s)) {
      for (const p of parts) if (p.change_id === a[0] && owner(p, 2) && p.decision === "undecided") { p.decision = a[2] as string; p.decided_at = iso(); }
      return Promise.resolve([]);
    }
    if (/UPDATE public\.document_change_parts SET decision = COALESCE/.test(s)) {
      const p = parts.find((x) => x.id === a[0] && x.change_id === a[1] && owner(x, 3));
      if (!p) return Promise.resolve([]);
      if (a[3] != null) { p.decision = a[3] as string; p.decided_at = iso(); }
      if (a[4] != null) p.comment = a[4] as string;
      return Promise.resolve([{ id: p.id }]);
    }
    if (/UPDATE public\.document_changes SET state = 'discarded'/.test(s)) {
      const x = changes.find((r) => r.id === a[0] && owner(r, 2));
      if (x) { x.state = "discarded"; x.closed_at = iso(); }
      return Promise.resolve([]);
    }
    if (/UPDATE public\.document_changes SET state = 'merged'/.test(s)) {
      const x = changes.find((r) => r.id === a[0] && owner(r, 2));
      if (x) { x.state = "merged"; x.closed_at = iso(); x.merged_version = a[2] as number; x.merged_hash = a[3] as string; }
      return Promise.resolve([]);
    }
    if (/FROM public\.reference_holders h JOIN public\.reference_records r/.test(s)) {
      const ids = a[2] as string[];
      return Promise.resolve(holders.filter((h) => h.holder_ref === a[1] && ids.includes(h.reference_id)).sort((x, y) => x.seq - y.seq));
    }
    if (/SELECT count\(\*\)::int AS n FROM public\.document_pending_refs WHERE owner_sub = \$1 AND path = \$2/.test(s)) {
      return Promise.resolve([{ n: pending.filter((p) => p.owner_sub === a[0] && p.path === a[1]).length }]);
    }
    if (/INSERT INTO public\.document_pending_refs/.test(s)) {
      if (failPendingInsert) return Promise.reject(new Error("pending insert failed"));
      const dup = pending.some((p) => p.owner_sub === a[0] && p.path === a[2] && p.source_id === a[3] && p.quote === a[4]);
      if (dup) return Promise.resolve([]);
      pending.push({ owner_sub: a[0] as string, path: a[2] as string, source_id: a[3] as string, quote: a[4] as string, added_from: "change" });
      return Promise.resolve([{ id: uid() }]);
    }
    return Promise.resolve([]); // legacy-owner lookups, the listing sync after a write, notifications: nothing to say
  },
  // a transaction that fails rolls the stand-in back (copy on entry, restore on a throw)
  tx: async (fn: (d: unknown) => Promise<unknown>) => {
    const snap = JSON.stringify([changes, parts, pending]);
    try {
      return await fn(db);
    } catch (e) {
      const [c1, p1, q1] = JSON.parse(snap);
      changes.length = 0; changes.push(...c1); parts.length = 0; parts.push(...p1); pending.length = 0; pending.push(...q1);
      throw e;
    }
  },
};
const deps = { db, reg: {} as never };

let doc = 0;
async function newDoc(text: string, who = A) {
  const p = `documents/${who.key}/doc-${++doc}.md`;
  await vlt.vaultWrite(p, text);
  await vlt.vaultCommitPath(p, `documents: create ${p}`, who.name);
  listing.set(p, who.sub);
  return p;
}
async function edit(p: string, text: string, commit = true) {
  await vlt.vaultWrite(p, text);
  if (commit) await vlt.vaultCommitPath(p, `documents: edit ${p}`, A.name);
}
const L = (...l: string[]) => l.map((x) => x + "\n").join("");
const BASE = L("# Title", "", "one", "two", "three", "", "four", "five", "six", "", "seven", "eight", "nine", "ten");
const PROP = L("# Title", "", "ONE", "two", "three", "", "four", "FIVE", "six", "", "seven", "eight", "nine", "ten", "eleven"); // 3 parts
const mk = (p: string, proposed = PROP, extra: Record<string, unknown> = {}, who = A) =>
  c.createChange(deps, { path: p, title: "Tighten it", proposed_text: proposed, origin_kind: "chat", origin_ref: "chat-1", ...extra }, who);
const text = (p: string) => Deno.readTextFile(`${vault}/${p}`);
const refuse = async (fn: () => Promise<unknown>, status: number, re: RegExp) => {
  const e = await assertRejects(fn, DocError);
  assertEquals(e.status, status);
  assert(re.test(e.message), `message "${e.message}" should match ${re}`);
  return e;
};

Deno.test("create: the proposed text is split into parts against the document; the change is open and based on the current version", async () => {
  const p = await newDoc(BASE);
  const ch = await mk(p);
  assertEquals(ch.state, "open");
  assertEquals(ch.parts.total, 3);
  assertEquals(ch.parts.undecided, 3);
  assertEquals(ch.base_version, 1);
  assertEquals(ch.origin, { kind: "chat", ref: "chat-1", class: "local" });
  assertEquals(ch.parts_list.map((x) => x.fit), ["fits", "fits", "fits"]);
  assertEquals(ch.merge.can_merge, false);
  assert(ch.merge.blockers.some((b: string) => /undecided/.test(b)));
  assertEquals(ch.re_checked_against, null);
  // the document itself did not move
  assertEquals(await text(p), BASE);
});

Deno.test("create: refusals (same text, bad shape, another user's or an unknown document) and the 404 bytes are the same", async () => {
  const p = await newDoc(BASE);
  await refuse(() => mk(p, BASE), 400, /same as the document/);
  await refuse(() => c.createChange(deps, { path: p, title: "", proposed_text: PROP, origin_kind: "chat" }, A), 400, /title/);
  await refuse(() => c.createChange(deps, { path: p, title: "t", proposed_text: PROP, origin_kind: "Chat!" }, A), 400, /origin_kind/);
  await refuse(() => c.createChange(deps, { path: p, title: "t", proposed_text: 5, origin_kind: "chat" }, A), 400, /proposed_text/);
  await refuse(() => c.createChange(deps, { path: p, title: "t", proposed_text: "a\u0000b", origin_kind: "chat" }, A), 400, /NUL/);
  await refuse(() => c.createChange(deps, { path: p, title: "t\u0007", proposed_text: PROP, origin_kind: "chat" }, A), 400, /title/);
  await refuse(() => mk(p, PROP, { origin_class: "gpu" }), 400, /local or cloud/);
  const other = await newDoc(BASE, B);
  const foreign = await assertRejects(() => mk(other), DocError);
  const missing = await assertRejects(() => mk(`documents/${A.key}/nothing.md`), DocError);
  assertEquals([foreign.status, foreign.message], [404, "no such document"]);
  assertEquals([missing.status, missing.message], [404, "no such document"]);
  assertEquals(JSON.stringify({ error: foreign.message, ...foreign.detail }), JSON.stringify({ error: missing.message, ...missing.detail }));
  assertEquals(changes.filter((x) => x.path === other).length, 0, "nothing was written for a refused create");
});

Deno.test("acceptance 1: 3 parts, accept 2 and reject 1, merge: exactly the 2 accepted parts are in the text and there is a new version", async () => {
  const p = await newDoc(BASE);
  const ch = await mk(p);
  const [p0, p1, p2] = ch.parts_list;
  await c.decideParts(deps, A, ch.id, { part_id: p0.id, decision: "accepted" });
  await c.decideParts(deps, A, ch.id, { part_id: p1.id, decision: "rejected" });
  const d = await c.decideParts(deps, A, ch.id, { part_id: p2.id, decision: "accepted" });
  assertEquals(d.merge.can_merge, true);
  const before = (await versionsOf(p)).length;
  const m = await c.mergeChange(deps, A, ch.id);
  assertEquals(await text(p), L("# Title", "", "ONE", "two", "three", "", "four", "five", "six", "", "seven", "eight", "nine", "ten", "eleven"));
  assertEquals(m.applied, 2);
  assertEquals(m.version, before + 1);
  assertEquals((await versionsOf(p)).length, before + 1, "a new version exists");
  assertEquals(m.change.state, "merged");
  assertEquals(m.change.merged_version, before + 1);
  assertEquals(m.change.parts.accepted, 2);
  assertEquals(m.change.parts.rejected, 1);
  await refuse(() => c.mergeChange(deps, A, ch.id), 409, /already merged/);
});

Deno.test("acceptance 5: merging needs every part decided or commented; a commented undecided part is enough; nothing accepted is refused", async () => {
  const p = await newDoc(BASE);
  const ch = await mk(p);
  const [p0, p1, p2] = ch.parts_list;
  const e = await refuse(() => c.mergeChange(deps, A, ch.id), 409, /3 parts are undecided/);
  assertEquals(e.detail.reason, "undecided");
  await c.decideParts(deps, A, ch.id, { part_id: p0.id, decision: "accepted" });
  await c.decideParts(deps, A, ch.id, { part_id: p1.id, comment: "not sure about this one" });
  await refuse(() => c.mergeChange(deps, A, ch.id), 409, /1 part is undecided/);
  await c.decideParts(deps, A, ch.id, { part_id: p2.id, decision: "sent_back", comment: "make it shorter" });
  const m = await c.mergeChange(deps, A, ch.id); // p0 accepted, p1 commented only, p2 sent back
  assertEquals(m.applied, 1);
  assertEquals(await text(p), BASE.replace("one\n", "ONE\n"));
  assertEquals(m.change.parts, { total: 3, accepted: 1, rejected: 0, sent_back: 1, undecided: 1, undecided_without_comment: 0 });
  // nothing accepted
  const ch2 = await mk(p, L("# Title", "", "ONE", "two", "3", "", "four", "five", "six", "", "seven", "eight", "nine", "ten"));
  await c.decideParts(deps, A, ch2.id, { all: "rejected" });
  await refuse(() => c.mergeChange(deps, A, ch2.id), 409, /nothing to merge/);
  assertEquals((await c.readChange(deps, A, ch2.id)).state, "open");
});

Deno.test("decide: 'all' touches only the undecided parts; bad input is refused; a part of another change is a missing part", async () => {
  const p = await newDoc(BASE);
  const ch = await mk(p);
  const [p0] = ch.parts_list;
  await c.decideParts(deps, A, ch.id, { part_id: p0.id, decision: "rejected" });
  const d = await c.decideParts(deps, A, ch.id, { all: "accepted" });
  assertEquals(d.parts_list.map((x: { decision: string }) => x.decision), ["rejected", "accepted", "accepted"]);
  await refuse(() => c.decideParts(deps, A, ch.id, {}), 400, /name one part/);
  await refuse(() => c.decideParts(deps, A, ch.id, { part_id: p0.id, all: "accepted" }), 400, /not both/);
  await refuse(() => c.decideParts(deps, A, ch.id, { part_id: p0.id }), 400, /decision, a comment/);
  await refuse(() => c.decideParts(deps, A, ch.id, { part_id: p0.id, decision: "maybe" }), 400, /decision is one of/);
  await refuse(() => c.decideParts(deps, A, ch.id, { all: "sent_back" }), 400, /accepted or rejected/);
  await refuse(() => c.decideParts(deps, A, ch.id, { part_id: p0.id, comment: "x".repeat(2001) }), 400, /comment/);
  await refuse(() => c.decideParts(deps, A, ch.id, { part_id: "not-an-id", decision: "accepted" }), 404, /no such part/);
  const ch2 = await mk(p, PROP.replace("ONE", "UNO"));
  await refuse(() => c.decideParts(deps, A, ch.id, { part_id: ch2.parts_list[0].id, decision: "accepted" }), 404, /no such part/);
});

Deno.test("acceptance 2: a change based on v1 merged after the document moved on re-checks, flags the part that no longer fits and writes NOTHING", async () => {
  const p = await newDoc(BASE);
  const ch = await mk(p);
  await c.decideParts(deps, A, ch.id, { all: "accepted" });
  // v2: someone edited the line the first part rewrites ("one"); the others are untouched
  const v2 = BASE.replace("one\n", "one EDITED\n");
  await edit(p, v2);
  const view2 = await c.readChange(deps, A, ch.id);
  assertEquals(view2.re_checked_against, 2);
  assertEquals(view2.document_moved_on, true);
  assertEquals(view2.parts_list.map((x) => x.fit), ["no_longer_fits", "fits", "fits"]);
  assert(view2.merge.blockers.some((b: string) => /no longer fits/.test(b)));
  assertEquals(view2.merge.can_merge, false);
  const e = await refuse(() => c.mergeChange(deps, A, ch.id), 409, /no longer fits the document as it is now \(re-checked against v2\): nothing was merged/);
  assertEquals(e.detail.reason, "no_longer_fits");
  assertEquals((e.detail.no_longer_fits as string[]).length, 1);
  assertEquals(e.detail.re_checked_against, 2);
  assertEquals(await text(p), v2, "FAILS if it force-applies: the text is exactly as it was");
  assertEquals((await versionsOf(p)).length, 2, "no version was made");
  assertEquals((await c.readChange(deps, A, ch.id)).state, "open");
  // reject that part: the other two merge into the text as it is now
  await c.decideParts(deps, A, ch.id, { part_id: ch.parts_list[0].id, decision: "rejected" });
  const m = await c.mergeChange(deps, A, ch.id);
  assertEquals(m.applied, 2);
  assertEquals(await text(p), v2.replace("five\n", "FIVE\n").replace("ten\n", "ten\neleven\n"));
  assertEquals(m.version, 3);
});

Deno.test("merge writes into the CURRENT text: unsaved edits are made a version first and are kept", async () => {
  const p = await newDoc(BASE);
  const ch = await mk(p);
  await c.decideParts(deps, A, ch.id, { part_id: ch.parts_list[1].id, decision: "accepted" });
  await c.decideParts(deps, A, ch.id, { all: "rejected" });
  await edit(p, L("added at top", ...BASE.split("\n").slice(0, -1)), false); // saved to the file, not committed
  const m = await c.mergeChange(deps, A, ch.id);
  assertEquals((await versionsOf(p)).length, 3, "the unsaved text became a version, then the merge is the next");
  assertEquals(m.version, 3);
  const t = await text(p);
  assert(t.startsWith("added at top\n") && t.includes("FIVE\n") && !t.includes("ONE"));
});

Deno.test("acceptance 3: a cite removed by a merge goes to the 'to place' queue and never vanishes", async () => {
  const REF1 = "f2000000-0000-4000-8000-0000000000c1";
  const REF2 = "f2000000-0000-4000-8000-0000000000c2";
  const KEEP = "f2000000-0000-4000-8000-0000000000c3";
  const withCites = L("# T", "", `A claim [@ref:${REF1}] stated.`, `Quoted {{ref:${REF2}}}exact words{{/ref}} here.`, `Kept [@ref:${KEEP}].`, "", "tail one", "tail two", "tail three");
  const p = await newDoc(withCites);
  holders.push(
    { holder_ref: p, reference_id: REF1, source_id: "5e000000-0000-4000-8000-000000000001", quote: "", seq: 0 },
    { holder_ref: p, reference_id: REF2, source_id: "5e000000-0000-4000-8000-000000000002", quote: "exact words", seq: 1 },
    { holder_ref: p, reference_id: KEEP, source_id: "5e000000-0000-4000-8000-000000000003", quote: "", seq: 2 },
  );
  // the quote column the merge reads is selectors.quote.exact: the stand-in returns the field it is asked for
  const origQuery = db.query;
  db.query = (sql: string, a: unknown[]) => origQuery(sql, a);
  const proposed = L("# T", "", "A claim stated without its cite.", `Kept [@ref:${KEEP}].`, "", "tail one", "tail two", "tail three");
  const ch = await mk(p, proposed);
  await c.decideParts(deps, A, ch.id, { all: "accepted" });
  const prev = await c.readChange(deps, A, ch.id);
  assertEquals(prev.merge.cites_to_place, 2, "the merge block says how many cites would move");
  const m = await c.mergeChange(deps, A, ch.id);
  assertEquals(m.cites_to_place, 2);
  assertEquals(m.cites_queued, 2);
  assertEquals(pending.filter((x) => x.path === p).map((x) => [x.owner_sub, x.source_id, x.added_from]), [
    [A.sub, "5e000000-0000-4000-8000-000000000001", "change"], [A.sub, "5e000000-0000-4000-8000-000000000002", "change"],
  ]);
  assertEquals(pending.find((x) => x.source_id.endsWith("2"))!.quote, "exact words");
  assert((await text(p)).includes(`[@ref:${KEEP}]`) && !(await text(p)).includes(REF1));
});

Deno.test("a merge whose cites would overflow the to-place queue is refused before anything is written; a failed queue write rolls back and restores the file", async () => {
  const REF = "f2000000-0000-4000-8000-0000000000d1";
  const p = await newDoc(L("# T", "", `Cited [@ref:${REF}].`, "", "x1", "x2", "x3", "x4"));
  holders.push({ holder_ref: p, reference_id: REF, source_id: "5e000000-0000-4000-8000-0000000000d1", quote: "", seq: 0 });
  const ch = await mk(p, L("# T", "", "Cited no more.", "", "x1", "x2", "x3", "x4"));
  await c.decideParts(deps, A, ch.id, { all: "accepted" });
  const before = await text(p);
  for (let i = 0; i < c.QUEUE_MAX; i++) pending.push({ owner_sub: A.sub, path: p, source_id: uid(), quote: "", added_from: "source" });
  await refuse(() => c.mergeChange(deps, A, ch.id), 409, /no room/);
  assertEquals(await text(p), before);
  assertEquals((await c.readChange(deps, A, ch.id)).state, "open");
  pending.length = 0;
  failPendingInsert = true;
  try {
    await assertRejects(() => c.mergeChange(deps, A, ch.id), Error, "pending insert failed");
  } finally {
    failPendingInsert = false;
  }
  assertEquals(await text(p), before, "the file was never written");
  assertEquals((await c.readChange(deps, A, ch.id)).state, "open");
  assertEquals(pending.length, 0);
});

Deno.test("acceptance 4: discard closes the change and keeps it readable; a merged one cannot be discarded; discard twice is the same answer", async () => {
  const p = await newDoc(BASE);
  const ch = await mk(p);
  const d = await c.discardChange(deps, A, ch.id);
  assertEquals(d.state, "discarded");
  assert(d.closed_at);
  assertEquals((await c.readChange(deps, A, ch.id)).parts_list.length, 3, "still readable, with its parts");
  assertEquals((await c.discardChange(deps, A, ch.id)).state, "discarded");
  await refuse(() => c.decideParts(deps, A, ch.id, { all: "accepted" }), 409, /already discarded/);
  await refuse(() => c.mergeChange(deps, A, ch.id), 409, /already discarded/);
  assertEquals(await text(p), BASE);
  const l = await c.listChanges(deps, A, { path: p, state: "all" });
  assertEquals(l.counts, { open: 0, merged: 0, discarded: 1 });
  assertEquals(l.changes.length, 1);
  const ch2 = await mk(p);
  await c.decideParts(deps, A, ch2.id, { all: "accepted" });
  await c.mergeChange(deps, A, ch2.id);
  await refuse(() => c.discardChange(deps, A, ch2.id), 409, /already merged/);
});

Deno.test("list: counts and the 'N proposed changes' number; the state filter; re-checked-against on an open change after the document moved", async () => {
  const p = await newDoc(BASE);
  await mk(p);
  const other = await mk(p, PROP.replace("ONE", "UNO"));
  await c.discardChange(deps, A, other.id);
  let l = await c.listChanges(deps, A, { path: p });
  assertEquals([l.counts.open, l.total, l.changes.length, l.changes[0].state], [1, 1, 1, "open"]);
  assertEquals(l.changes[0].re_checked_against, null);
  await edit(p, BASE.replace("six\n", "six more\n"));
  l = await c.listChanges(deps, A, { path: p });
  assertEquals(l.changes[0].re_checked_against, 2);
  assertEquals((await c.listChanges(deps, A, { path: p, state: "discarded" })).changes.length, 1);
  assertEquals((await c.listChanges(deps, A, { path: p, state: "all" })).total, 2);
  await refuse(() => c.listChanges(deps, A, { path: p, state: "bogus" }), 400, /state is/);
  // no path: everything of the caller's
  assertEquals((await c.listChanges(deps, A, { state: "all" })).changes.every((x: { path: string }) => x.path.startsWith(`documents/${A.key}/`)), true);
});

Deno.test("acceptance 7: overlap between two open changes is detected and reported on both", async () => {
  const p = await newDoc(BASE);
  const c1 = await mk(p, BASE.replace("two\n", "TWO\n"));
  const c2 = await mk(p, BASE.replace("two\n", "2\n"));
  const c3 = await mk(p, BASE.replace("eight\n", "EIGHT\n"));
  const v1 = await c.readChange(deps, A, c1.id);
  const v2 = await c.readChange(deps, A, c2.id);
  const v3 = await c.readChange(deps, A, c3.id);
  assertEquals(v1.overlap_with.map((o: { change_id: string }) => o.change_id), [c2.id]);
  assertEquals(v2.overlap_with.map((o: { change_id: string }) => o.change_id), [c1.id]);
  assertEquals(v1.overlap_with[0].part_ids, [v1.parts_list[0].id]);
  assertEquals(v1.overlap_with[0].other_part_ids, [v2.parts_list[0].id]);
  assertEquals(v3.overlap_with, [], "a change on another line does not overlap");
  assertEquals(v1.overlaps, 1);
  const l = await c.listChanges(deps, A, { path: p });
  assertEquals(Object.fromEntries(l.changes.map((x: { id: string; overlaps: number }) => [x.id, x.overlaps])), { [c1.id]: 1, [c2.id]: 1, [c3.id]: 0 });
  // once c1 is discarded the overlap is gone
  await c.discardChange(deps, A, c1.id);
  assertEquals((await c.readChange(deps, A, c2.id)).overlap_with, []);
});

Deno.test("acceptance 9: the origin is recorded as given; a cloud origin stays cloud through every state", async () => {
  const p = await newDoc(BASE);
  const ch = await mk(p, PROP, { origin_class: "cloud", origin_kind: "refine", origin_ref: "preview-7" });
  assertEquals(ch.origin, { kind: "refine", ref: "preview-7", class: "cloud" });
  await c.decideParts(deps, A, ch.id, { all: "accepted" });
  const m = await c.mergeChange(deps, A, ch.id);
  assertEquals(m.change.origin, { kind: "refine", ref: "preview-7", class: "cloud" });
  assertEquals(changes.find((x) => x.id === ch.id)!.origin_class, "cloud");
});

Deno.test("acceptance 8: another user never reaches a change or a part: read, decide, merge, discard and list all answer as for a missing one", async () => {
  const p = await newDoc(BASE);
  const secret = "PLANTED-MARKER-a1b2c3";
  const ch = await mk(p, PROP.replace("ONE", secret));
  const pid = ch.parts_list[0].id;
  const missing = "00000000-0000-4000-8000-0000000fffff";
  const ops: [string, (id: string) => Promise<unknown>][] = [
    ["read", (id) => c.readChange(deps, B, id)],
    ["decide", (id) => c.decideParts(deps, B, id, { part_id: pid, decision: "accepted" })],
    ["decide all", (id) => c.decideParts(deps, B, id, { all: "accepted" })],
    ["merge", (id) => c.mergeChange(deps, B, id)],
    ["discard", (id) => c.discardChange(deps, B, id)],
  ];
  for (const [name, op] of ops) {
    const foreign = await assertRejects(() => op(ch.id), DocError);
    const gone = await assertRejects(() => op(missing), DocError);
    const junk = await assertRejects(() => op("not-a-uuid"), DocError);
    const bytes = (e: InstanceType<typeof DocError>) => JSON.stringify([e.status, e.message, e.detail]);
    assertEquals(bytes(foreign), bytes(gone), `${name}: another user's change answers like a missing one`);
    assertEquals(bytes(foreign), bytes(junk), `${name}: and like a malformed id`);
    assertEquals(foreign.status, 404);
    assertEquals(foreign.message, "no such change");
    assert(!bytes(foreign).includes(secret), `${name}: no text in the refusal`);
  }
  // B's own list and counts know nothing of A's
  const lb = await c.listChanges(deps, B, { state: "all" });
  assertEquals([lb.total, lb.counts, lb.changes.length], [0, { open: 0, merged: 0, discarded: 0 }, 0]);
  assert(!JSON.stringify(lb).includes(secret));
  // B naming A's document is a missing document, with no count
  const e = await assertRejects(() => c.listChanges(deps, B, { path: p }), DocError);
  assertEquals([e.status, e.message], [404, "no such document"]);
  // and nothing of A's changed
  const after = await c.readChange(deps, A, ch.id);
  assertEquals([after.state, after.parts.undecided], ["open", 3]);
  assertEquals(await text(p), BASE);
  // every statement the module sent about changes or parts for B carried B's own owner filter
  const bad = log.filter((s) => /document_change(s|_parts)/.test(s) && !/owner_sub|INSERT/.test(s));
  assertEquals(bad, [], "a changes / parts statement without an owner filter");
  // the response never carries an owner or actor
  assert(!/owner_sub|actor_sub/.test(JSON.stringify(after)));
});

Deno.test("limits: the open changes of one document are bounded; a proposal of too many parts is refused", async () => {
  const p = await newDoc(BASE);
  for (let i = 0; i < c.OPEN_MAX; i++) changes.push({ id: uid(), owner_sub: A.sub, actor_sub: A.sub, path: p, title: "t", origin_kind: "chat", origin_ref: "", origin_class: "local", state: "open", base_version: 1, base_hash: "0".repeat(64), part_count: 1, created_at: iso(), closed_at: null, merged_version: null, merged_hash: null });
  await refuse(() => mk(p), 409, /50 open changes/);
  const q = await newDoc(Array.from({ length: 1200 }, (_, i) => `line ${i}\n`).join(""));
  const many = Array.from({ length: 1200 }, (_, i) => i % 2 ? `edited ${i}\n` : `line ${i}\n`).join("");
  await refuse(() => mk(q, many), 400, /more than 500 parts/);
});

Deno.test("a trashed document's changes stay readable, and a merge into it is refused until it is put back", async () => {
  const p = await newDoc(BASE);
  const ch = await mk(p);
  await c.decideParts(deps, A, ch.id, { all: "accepted" });
  const trashed = `documents/${A.key}/.trash/${p.split("/").pop()}`;
  await vlt.gitMv(p, trashed, "documents: trash", A.name);
  for (const x of changes) if (x.path === p) x.path = trashed; // the foreign key's ON UPDATE CASCADE
  listing.delete(p);
  listing.set(trashed, A.sub);
  assertEquals((await c.readChange(deps, A, ch.id)).state, "open");
  assertEquals((await c.listChanges(deps, A, { path: trashed })).counts.open, 1);
  await refuse(() => c.mergeChange(deps, A, ch.id), 400, /put the document back/);
});

Deno.test("the module never calls a model and never logs a change's text", async () => {
  const src = await Deno.readTextFile(new URL("./changes.ts", import.meta.url));
  assert(!/fetch\(|chatComplet|llm|litellm|embed/i.test(src.replace(/\/\/.*$/gm, "")), "no model, network or embedding call");
  assert(!/console\.(log|error|warn|info)/.test(src), "no log line in the module");
  const router = await Deno.readTextFile(new URL("../routes/documents_changes.ts", import.meta.url));
  const logs = router.split("\n").filter((l) => /console\./.test(l));
  assertEquals(logs.length, 1);
  assert(/msg\.slice\(0, 120\)/.test(logs[0]) && !/proposed_text|body|title/.test(logs[0]));
  void sha256;
});
