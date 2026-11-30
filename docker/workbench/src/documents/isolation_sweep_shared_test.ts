import { assert, assertEquals } from "jsr:@std/assert@1";
import { citedByOf, sharedReadsDiffer } from "./isolation_sweep_shared.ts";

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
