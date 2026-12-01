// deno test src/contracts/hidden_test.ts - rw-hidden-source-reads: who is an admin for the hidden-source read, and the one reduction.
import { assert, assertEquals } from "jsr:@std/assert@1";
import {
  HIDDEN_LIFECYCLES_SQL, isHiddenLifecycle, reducedStateDetail, reduceReference, reduceTombstone, seesHiddenSources, stripNaming,
} from "./logic/hidden.ts";

const cfgOff = { defaultSub: "owner-1", defaultName: "Owner", header: "", nameHeader: "", signIn: false };
const cfgOn = { ...cfgOff, signIn: true };
const user = (over: Record<string, unknown> = {}) => ({ sub: "u1", actor: "u1", name: "u", key: "u1", kind: "user", admin: false, impersonating: null, ...over });

Deno.test("seesHiddenSources: only an admin signed in as themselves (and the single-user default identity) is an admin", () => {
  assertEquals(seesHiddenSources(user({ admin: true }), cfgOn), true);
  assertEquals(seesHiddenSources(user(), cfgOn), false, "a signed-in person who is not an admin");
  assertEquals(seesHiddenSources(user({ admin: true, sub: "b", impersonating: { reason: "r", since: "x" } }), cfgOn), false, "an admin impersonating a person");
  assertEquals(seesHiddenSources(user({ admin: true, impersonating: { reason: "r", since: "x" } }), cfgOn), false, "an impersonation marker alone (subject equals actor) is enough");
  assertEquals(seesHiddenSources(user({ admin: true, sub: "b", actor: "admin" }), cfgOn), false, "subject and actor differ");
  assertEquals(seesHiddenSources({ ...user({ admin: true }), kind: "service" }, cfgOn), false, "a service");
  assertEquals(seesHiddenSources({ ...user({ admin: true }), kind: "on-behalf" }, cfgOn), false, "the mcp lane");
  assertEquals(seesHiddenSources({ ...user({ admin: true }), kind: "anonymous" }, cfgOn), false, "an anonymous caller");
  assertEquals(seesHiddenSources({ ...user({ admin: true }), kind: "header" }, cfgOff), false, "a header identity");
  assertEquals(seesHiddenSources(undefined, cfgOn), false);
  assertEquals(seesHiddenSources({ sub: "x", key: "x" }, cfgOn), false, "no kind: a bare viewer");
});

Deno.test("seesHiddenSources: the default identity is the admin of single-user mode only", () => {
  const d = { sub: "owner-1", actor: "owner-1", name: "Owner", key: "owner-1", kind: "default", admin: false, impersonating: null };
  assertEquals(seesHiddenSources(d, cfgOff), true);
  assertEquals(seesHiddenSources(d, cfgOn), false, "sign-in on: a default identity is nobody's admin");
  assertEquals(seesHiddenSources({ ...d, sub: "operator", actor: "operator" }, cfgOff), false, "not the default subject");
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
