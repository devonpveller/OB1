// deno test src/contracts/hidden_test.ts - rw-hidden-source-reads: who is an admin for the hidden-source read, and the one reduction.
import { assert, assertEquals } from "jsr:@std/assert@1";
import {
  HIDDEN_LIFECYCLES_SQL, isHiddenLifecycle, reducedStateDetail, reduceReference, reduceTombstone, seesHiddenSources, stripNaming,
} from "./logic/hidden.ts";
import { hiddenLast } from "./repo/ideas.ts";
import { maskRunSources } from "./repo/research_runs.ts";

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

Deno.test("stripNaming removes title, url, excerpt, text and domain at any depth and keeps the rest", () => {
  assertEquals(
    stripNaming({ title: "T", url: "U", suppressed_by: "x", notebooks: 2, nested: { url: "U2", n: 1, list: [{ title: "T2", k: 1 }] } }),
    { suppressed_by: "x", notebooks: 2, nested: { n: 1, list: [{ k: 1 }] } },
  );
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
