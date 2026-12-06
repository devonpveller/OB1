import { assert, assertEquals } from "jsr:@std/assert@1";
import { citedByOf, citedByProblems, hiddenRowsOf, sharedReadsDiffer, withoutHiddenRows } from "./isolation_sweep_shared.ts";

const hit = (o: Record<string, unknown> = {}) => ({ kind: "source", id: "S1", title: "Fixture", quality: 0.5, ...o });
const body = (h: unknown) => JSON.stringify({ results: [h], total: 1 });

Deno.test("a pair differing only in cited_by reads the same", () => {
  assert(!sharedReadsDiffer(body(hit({ cited_by: 0 })), body(hit({ cited_by: 2 }))));
  assert(!sharedReadsDiffer(body(hit({ cited_by: null })), body(hit({ cited_by: 1 }))));
});
Deno.test("a pair differing in title or quality still differs", () => {
  assert(sharedReadsDiffer(body(hit({ cited_by: 0 })), body(hit({ cited_by: 0, title: "Other" }))));
  assert(sharedReadsDiffer(body(hit({ cited_by: 0 })), body(hit({ cited_by: 1, quality: 0.9 }))));
});
Deno.test("a differing row set still differs", () => {
  assert(sharedReadsDiffer(body(hit()), JSON.stringify({ results: [hit(), hit({ id: "S2" })], total: 2 })));
});
Deno.test("citedByOf reads the hit's count", () => {
  assertEquals(citedByOf(JSON.parse(body(hit({ cited_by: 3 }))), "source", "S1"), 3);
  assertEquals(citedByOf(JSON.parse(body(hit())), "source", "S1"), null);
});

const P = { path: "/s", aSub: "a", bSub: "b" };
Deno.test("citedByProblems: exact counts pass", () => {
  assertEquals(citedByProblems({ ...P, ca: 6, cb: 1, dbA: 6, dbB: 1 }), []);
  assertEquals(citedByProblems({ ...P, ca: 0, cb: 2, dbA: 0, dbB: 2 }), []);
});
Deno.test("citedByProblems: A shown B's citation is red even when not-B is larger (the workspace shape: A 6, B 1, not-B 7)", () => {
  const r = citedByProblems({ ...P, ca: 7, cb: 1, dbA: 6, dbB: 1 });
  assertEquals(r.length, 1);
  assert(r[0].includes("A is shown B's citations") && r[0].includes("A reads 7"));
  assertEquals(citedByProblems({ ...P, ca: 1, cb: 1, dbA: 0, dbB: 1 }).length, 1);
});
Deno.test("citedByProblems: a wrong or missing count, a vacuous B, and equal subjects are red", () => {
  assertEquals(citedByProblems({ ...P, ca: 5, cb: 1, dbA: 6, dbB: 1 }).length, 1);
  assertEquals(citedByProblems({ ...P, ca: 6, cb: null, dbA: 6, dbB: 1 }).length, 1);
  assertEquals(citedByProblems({ ...P, ca: 0, cb: 0, dbA: 0, dbB: 0 }).length >= 1, true);
  assertEquals(citedByProblems({ path: "/s", aSub: "b", bSub: "b", ca: 1, cb: 1, dbA: 1, dbB: 1 }).length >= 1, true);
});

Deno.test("withoutHiddenRows: an admin's extra hidden source and leaf page come out (count recomputed); everything else is compared", () => {
  const H = "22222222-2222-4222-8222-222222222222", V = "11111111-1111-4111-8111-111111111111";
  const hidden = new Set([H]);
  const admin = JSON.stringify({ query: "fixture", count: 3, results: [{ kind: "source", id: V, title: "A" }, { kind: "source", id: H.toUpperCase(), title: "Hid" }, { kind: "page", id: `content/source/${H}`, title: "Hid" }] });
  const user = JSON.stringify({ query: "fixture", count: 1, results: [{ kind: "source", id: V, title: "A" }] });
  assert(sharedReadsDiffer(admin, user), "raw: the admin reads more");
  assert(!sharedReadsDiffer(withoutHiddenRows(admin, hidden), user), "once the hidden rows are out the two read alike");
  assertEquals(hiddenRowsOf(admin, hidden), [`source:${H.toUpperCase()}`, `page:content/source/${H}`]);
  assertEquals(hiddenRowsOf(user, hidden), [], "B reads none");
  // a visible row that differs still differs; a page that is not a source leaf is not taken out
  const other = JSON.stringify({ query: "fixture", count: 1, results: [{ kind: "source", id: V, title: "B" }] });
  assert(sharedReadsDiffer(withoutHiddenRows(admin, hidden), other));
  const page = JSON.stringify({ count: 1, results: [{ kind: "page", id: `content/topic/${H}` }] });
  assertEquals(withoutHiddenRows(page, hidden), page);
  assertEquals(withoutHiddenRows("not json", hidden), "not json");
});
