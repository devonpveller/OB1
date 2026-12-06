// deno test src/contracts/hidden_test.ts - rw-hidden-source-reads: who is an admin for the hidden-source read, and the one reduction.
import { assert, assertEquals } from "jsr:@std/assert@1";
import {
  HIDDEN_LIFECYCLES_SQL, isHiddenLifecycle, reducedStateDetail, reduceReference, reduceTombstone, seesHiddenSources, reduceContext, reduceTrailContext, sourceLeafId, orderHiddenLast,
} from "./logic/hidden.ts";
import { hiddenLast } from "./repo/ideas.ts";
import { maskRunSources } from "./repo/research_runs.ts";
import { sourceStateDetail } from "./repo/sources.ts";
import { maySourceAct, singleUserOwner } from "./repo/source_authority.ts";

const user = (over: Record<string, unknown> = {}) => ({ sub: "u1", actor: "u1", name: "u", key: "u1", kind: "user", admin: false, impersonating: null, ...over });

Deno.test("seesHiddenSources: only an admin signed in as themselves is an admin", () => {
  assertEquals(seesHiddenSources(user({ admin: true })), true);
  assertEquals(seesHiddenSources(user()), false, "a signed-in person who is not an admin");
  assertEquals(seesHiddenSources(user({ admin: true, sub: "b", impersonating: { reason: "r", since: "x" } })), false, "an admin impersonating a person");
  assertEquals(seesHiddenSources(user({ admin: true, impersonating: { reason: "r", since: "x" } })), false, "an impersonation marker alone (subject equals actor) is enough");
  assertEquals(seesHiddenSources(user({ admin: true, sub: "b", actor: "admin" })), false, "subject and actor differ");
  assertEquals(seesHiddenSources({ ...user({ admin: true }), kind: "service" }), false, "a service");
  assertEquals(seesHiddenSources({ ...user({ admin: true }), kind: "on-behalf" }), false, "the mcp lane");
  assertEquals(seesHiddenSources({ ...user({ admin: true }), kind: "anonymous" }), false, "an anonymous caller");
  assertEquals(seesHiddenSources({ ...user({ admin: true }), kind: "header" }), false, "a header identity");
  assertEquals(seesHiddenSources(undefined), false);
  assertEquals(seesHiddenSources({ sub: "x", key: "x" }), false, "no kind: a bare viewer");
});

Deno.test("seesHiddenSources: the single-user default identity is NOT an admin, with sign-in off or on", () => {
  const d = { sub: "owner-1", actor: "owner-1", name: "Owner", key: "owner-1", kind: "default", admin: false, impersonating: null };
  assertEquals(seesHiddenSources(d), false);
  assertEquals(seesHiddenSources({ ...d, admin: true }), false, "an admin flag on a default identity does not make it one");
});

Deno.test("the hidden states are suppressed, unlinked and erased; active, held and a staged redaction are not", () => {
  for (const l of ["suppressed", "unlinked", "erased"]) assert(isHiddenLifecycle(l), l);
  for (const l of ["active", "held", "redaction", null, undefined, ""]) assert(!isHiddenLifecycle(l), String(l));
  assertEquals(HIDDEN_LIFECYCLES_SQL, "('suppressed', 'unlinked', 'erased')");
});

Deno.test("reducedStateDetail keeps the reason and drops the context", () => {
  assertEquals(reducedStateDetail({ reason: "r", context: { title: "T", url: "U" } }, "suppressed"), { reason: "r" });
  assertEquals(reducedStateDetail({ reason_type: "debunked", note: "n", url: "U" }, "erased"), { reason_type: "debunked", note: "n" });
  assertEquals(reducedStateDetail(undefined, "unlinked"), {});
});

Deno.test("reduceContext is a keep-list: only the named keys survive, at any depth; a key nobody named is dropped", () => {
  assertEquals(
    reduceContext({ title: "T", url: "U", suppressed_by: "x", notebooks: 2, brand_new_key: "leak", score_at_removal: { value: 0.5, version: "v1" }, nested: { url: "U2", n: 1 } }),
    { suppressed_by: "x", notebooks: 2 }, // D2: the removal-time score is not kept
  );
  assertEquals(reduceContext([{ kind: "chunk", ref: "r", title: "T" }]), [{ kind: "chunk", ref: "r" }]);
});

Deno.test("reduceTrailContext keeps session_id of a reopen_attempt event (T7 masked it to null when the run is another person's), and of no other kind", () => {
  // V6 landing fix 1: the hidden reduction runs AFTER T7's session mask; dropping the key turned T7's masked null into undefined and also
  // took the caller's OWN attempt's session id away, so "exactly the other person's attempt is masked" could not hold
  assertEquals(reduceTrailContext("reopen_attempt", { session_id: "s-own", path: "query", outcome: "note_appended", title: "T", url: "U" }),
    { session_id: "s-own", path: "query", outcome: "note_appended" });
  assertEquals(reduceTrailContext("reopen_attempt", { session_id: null, path: "query" }), { session_id: null, path: "query" }, "the masked key stays, as null");
  assertEquals(Object.hasOwn(reduceTrailContext("reopen_attempt", { path: "query" }) as object, "session_id"), false, "no key is invented");
  // any other kind: the plain keep-list (session_id is not in it)
  assertEquals(reduceTrailContext("suppressed", { session_id: "s", suppressed_by: "x", title: "T" }), { suppressed_by: "x" });
  assertEquals(reduceTrailContext("unlinked", { blocking: 0, session_id: "s" }), { blocking: 0 });
  // only the top-level key: a nested session_id is still dropped
  assertEquals(reduceTrailContext("reopen_attempt", { session_id: "s", nested: { session_id: "x" }, claims: [{ session_id: "y" }] }), { session_id: "s", claims: [{}] });
});

Deno.test("sourceLeafId reads a vault path as a source leaf whatever its form or letter case", () => {
  const id = "0123abcd-4567-89ab-cdef-0123456789ab";
  for (const p of [`content/source/${id}.md`, `source/${id}.md`, `./content//source/${id}.md`, "content\\source\\" + id + ".md", `Content/SOURCE/${id.toUpperCase()}.md`, `/content/source/${id}.md`]) {
    assertEquals(sourceLeafId(p), id, p);
  }
  for (const p of [`content/source/${id}.txt`, `content/sources/${id}.md`, `notes/${id}.md`, `content/source/${id}/x.md`, `content/source/nope.md`, `source.md`, ""]) {
    assertEquals(sourceLeafId(p), null, p);
  }
});

Deno.test("reduceReference: a hidden source loses source, context and quote; an active one is returned as it was", () => {
  const hidden: Record<string, unknown> = {
    id: "1", state: "suppressed", lifecycle: "suppressed", state_detail: { reason: "r", context: { title: "T" } },
    source: { title: "T", url: "U", excerpt: "E" }, tombstone: null, held: null, record: { id: "r1", selectors: { quote: { exact: "Q" } } },
  };
  const out = reduceReference(hidden)!;
  assertEquals(out.source, null);
  assertEquals(out.state_detail, { reason: "r" });
  assertEquals((out.record as { selectors: unknown }).selectors, null);
  const active = { ...hidden, state: "active", lifecycle: "active", state_detail: {} };
  assertEquals(reduceReference(active), active);
  const erased: Record<string, unknown> = { ...hidden, state: "erased", lifecycle: "erased", source: null, state_detail: { reason_type: "d", note: null, url: "U" }, tombstone: { title: "T", url: "U", reason_type: "d" } };
  const e = reduceReference(erased)!;
  assertEquals(e.state_detail, { reason_type: "d", note: null });
  assertEquals(e.tombstone, { title: null, url: null, reason_type: "d" });
});

Deno.test("reduceTombstone nulls the title and link and keeps the reason", () => {
  assertEquals(reduceTombstone({ title: "T", url: "U", reason_type: "d", erased_at: "x" }), { title: null, url: null, reason_type: "d", erased_at: "x" });
});

Deno.test("hiddenLast: hidden rows go last in a neutral order (their id), so a blank title's place gives its alphabetical rank away to no one", () => {
  const rows = [
    { id: "9", title: "Apple", hidden: false }, { id: "3", title: "", hidden: true }, { id: "7", title: "Cherry", hidden: false },
    { id: "1", title: "", hidden: true }, { id: "5", title: "Zebra", hidden: false },
  ];
  assertEquals(hiddenLast(rows, (r) => r.hidden, (r) => r.id).map((r) => r.id), ["9", "7", "5", "1", "3"]);
  // the visible rows keep their order; two lists that differ only in a hidden title's rank come out the same
  const other = [{ id: "3", title: "", hidden: true }, { id: "9", title: "Apple", hidden: false }, { id: "1", title: "", hidden: true }, { id: "7", title: "Cherry", hidden: false }, { id: "5", title: "Zebra", hidden: false }];
  assertEquals(hiddenLast(other, (r) => r.hidden, (r) => r.id).map((r) => r.id), hiddenLast(rows, (r) => r.hidden, (r) => r.id).map((r) => r.id));
});

Deno.test("reduceReference: a hidden source's revision numbers and its record's pin, chunk and selectors are masked (nothing source-side is left)", () => {
  const hidden: Record<string, unknown> = {
    id: "1", kind: "reference", state: "suppressed", lifecycle: "suppressed", state_detail: { reason: "r" }, version: 4, requested_version: 2,
    source: { title: "T" }, tombstone: null, held: null,
    record: { id: "r1", source_id: "s1", scope: "span", provenance: "user", pinned_revision: 2, chunk_idx: 3, state: "pinned", selectors: { quote: { exact: "Q" } }, created_by: null, created_at: "x" },
  };
  const out = reduceReference(hidden)!;
  assertEquals([out.version, out.requested_version], [null, null]);
  const rec = out.record as Record<string, unknown>;
  assertEquals([rec.selectors, rec.pinned_revision, rec.chunk_idx], [null, null, null]);
  assertEquals([rec.id, rec.source_id], ["r1", "s1"], "the record's ids stay");
  // an active source is left as it was
  const active = { ...hidden, state: "active", lifecycle: "active", state_detail: {} };
  assertEquals(reduceReference(active), active);
});

Deno.test("maskRunSources: a research run's source whose link is a hidden source's keeps its stages and loses its link and title", () => {
  const rows: { url: string; title: string | null; stages: string[] }[] = [
    { url: "https://hidden.example/a", title: "Secret title", stages: ["lead", "admitted"] },
    { url: "https://open.example/b", title: "Open title", stages: ["lead"] },
  ];
  const out = maskRunSources(rows, new Set(["https://hidden.example/a"]));
  assertEquals(out[0], { url: "", title: null, stages: ["lead", "admitted"] });
  assertEquals(out[1], rows[1], "a visible source is left as it was");
});

// review 1, finding 10: the cloud-scope e2e step N4 no longer reaches the metadata-filter allow-list of a suppressed source's context (a service
// is not an admin, so no door asks an unreduced answer under a filter); this keeps the allow-list tested where it still applies.
Deno.test("sourceStateDetail under a metadata filter keeps only the source's own context keys (an allow-list: a key a later snapshot gains is dropped)", () => {
  const s = {
    lifecycle: "suppressed", suppression_reason: "r", retracted_by: "x", retraction_committed_at: null, metadata: {}, staged_retract: false,
    suppression_context: { title: "T", url: "U", suppressed_by: "op", suppressed_at: "t", notebooks: 3, citing_pages: 2, score_at_removal: { value: 1 }, brand_new_key: "x" },
  } as unknown as Parameters<typeof sourceStateDetail>[0];
  assertEquals(sourceStateDetail(s, { share: "cloud" }), { reason: "r", context: { title: "T", url: "U", suppressed_by: "op", suppressed_at: "t" } });
  assertEquals((sourceStateDetail(s, null).context as Record<string, unknown>).notebooks, 3);
});

Deno.test("orderHiddenLast: the ordering is handed the visible items only, and the hidden ones follow in id order (a hidden title gives no rank)", async () => {
  const items = [{ id: "z", title: "Alpha", h: true }, { id: "b", title: "Beta", h: false }, { id: "a", title: "Aardvark", h: true }, { id: "c", title: "Gamma", h: false }];
  let handed: string[] = [];
  const out = await orderHiddenLast(items, (x) => x.h, (x) => x.id, (v) => { handed = v.map((x) => x.id); return Promise.resolve([...v].sort((p, q) => (p.title < q.title ? -1 : 1))); });
  assertEquals(handed, ["b", "c"]);
  assertEquals(out.map((x) => x.id), ["b", "c", "a", "z"]);
});

Deno.test("reduceTombstone (D2): a non-admin reads no fingerprint and no confidence", () => {
  const r = reduceTombstone({ title: "T", url: "U", reason_type: "d", fingerprint: "abc", confidence: 0.4, score_version: "v1", erased_at: "x" }) as Record<string, unknown>;
  assertEquals([r.fingerprint, r.confidence, r.title, r.url], [null, null, null, null]);
  assertEquals([r.reason_type, r.score_version, r.erased_at], ["d", "v1", "x"]);
});

// D3 + D4 (operator 2026-12-02): who may act on a source
const fakeDb = (owner: string | null) => ({ query: () => Promise.resolve(owner === null ? [] : [{ owner_sub: owner }]) }) as unknown as Parameters<typeof maySourceAct>[0];
const CFG = { defaultSub: "op", defaultName: "Op", header: "", nameHeader: "", signIn: false };
const ID = "0123abcd-4567-89ab-cdef-0123456789ab";
Deno.test("maySourceAct: a shared source - restore is an admin's (or the single-user default's), whoever hid it; hide, sever and erase keep their permissions", async () => {
  const shared = fakeDb(null);
  const admin = user({ admin: true }), plain = user({ sub: "u2", actor: "u2" });
  const dflt = { sub: "op", actor: "op", name: "Op", key: "op", kind: "default", admin: false, impersonating: null };
  const header = { ...dflt, kind: "header" };
  assertEquals(await maySourceAct(shared, admin as never, ID, "restore", CFG), true);
  assertEquals(await maySourceAct(shared, plain as never, ID, "restore", CFG), false, "the hider is no admin");
  assertEquals(await maySourceAct(shared, dflt as never, ID, "restore", CFG), true, "D4: sign-in off, the default may restore");
  assertEquals(await maySourceAct(shared, dflt as never, ID, "restore", { ...CFG, signIn: true }), false, "signed in, the default is nobody");
  assertEquals(await maySourceAct(shared, header as never, ID, "restore", CFG), false, "a header identity is a user like any other");
  for (const act of ["hide", "sever", "erase"] as const) assertEquals(await maySourceAct(shared, plain as never, ID, act, CFG), true, act);
  assertEquals(singleUserOwner(dflt as never, CFG), true);
  assertEquals(singleUserOwner({ ...dflt, impersonating: { reason: "r" } } as never, CFG), false);
});

Deno.test("maySourceAct: an owned source (none reaches the lifecycle today) - its owner or an admin, nobody else", async () => {
  const owned = fakeDb("u1");
  const u1 = user({ sub: "u1", actor: "u1" }), u2 = user({ sub: "u2", actor: "u2" });
  for (const act of ["hide", "restore", "sever", "erase"] as const) {
    assertEquals(await maySourceAct(owned, u1 as never, ID, act, CFG), true, `owner ${act}`);
    assertEquals(await maySourceAct(owned, u2 as never, ID, act, CFG), false, `other ${act}`);
    assertEquals(await maySourceAct(owned, user({ admin: true }) as never, ID, act, CFG), true, `admin ${act}`);
  }
  assertEquals(await maySourceAct(owned, user({ sub: "u1", actor: "adm", admin: true, impersonating: { reason: "r" } }) as never, ID, "restore", CFG), false, "an admin impersonating the owner is not the owner or an admin");
});
