// rwr-fordoc-distinct: a hub lists each cited item once. A claim grounded in two sources of one topic was listed twice
// (seedsOf adds it per source; hubContext concatenated per seed), which inflated the "For this document" counts.
import { assertEquals } from "jsr:@std/assert@1";
import type { Db } from "../contracts/db.ts";
import { hubContext } from "./hub.ts";

// A fake db answering the five queries hubContext makes. `grounds`: claim -> sources; `nbr`: seed slug -> neighbour slugs (all one centre by default).
function fake(grounds: { claim_id: string; source_id: string }[], nbr: Record<string, string> ): Db {
  return {
    query: (sql: string, params?: unknown[]) => {
      const q = String(sql);
      if (q.includes("FROM public.claim_sources cs JOIN public.claims c ON c.id = cs.claim_id\n        WHERE cs.claim_id")) {
        const ids = (params?.[0] ?? []) as string[];
        return Promise.resolve(grounds.filter((g) => ids.includes(g.claim_id)));
      }
      if (q.includes("WITH s AS (SELECT unnest($1::text[]) AS seed)")) {
        return Promise.resolve(((params?.[0] ?? []) as string[]).map((seed) => ({ seed, slug: nbr[seed] ?? "topic/x", title: "T " + (nbr[seed] ?? "topic/x"), page_class: null, in_degree: 1 })));
      }
      if (q.includes("AS lifecycle")) return Promise.resolve([]);
      if (q.includes("count(DISTINCT x.slug)")) return Promise.resolve([{ n: 5 }]);
      if (q.includes("c.contradicted")) return Promise.resolve([]);
      throw new Error("unexpected query: " + q.slice(0, 80));
    },
  } as unknown as Db;
}
const S = "content/source/";
const keys = (h: { links: { kind: string; id: string }[] }) => h.links.map((l) => l.kind + ":" + l.id);

Deno.test("a claim grounded in two sources of ONE topic is listed once in the hub; the seeds stay one per source", async () => {
  const db = fake([{ claim_id: "c1", source_id: "s1" }, { claim_id: "c1", source_id: "s2" }], {});
  const { hubs } = await hubContext(db, "doc", [{ kind: "claim", id: "c1" }] as never, null);
  assertEquals(hubs.length, 1);
  assertEquals(keys(hubs[0]), ["claim:c1"]);
  assertEquals(hubs[0].seeds, [S + "s1", S + "s2"]);
});

Deno.test("a claim grounded in two sources of TWO topics is still listed once in each topic", async () => {
  const db = fake([{ claim_id: "c1", source_id: "s1" }, { claim_id: "c1", source_id: "s2" }], { [S + "s1"]: "topic/a", [S + "s2"]: "topic/b" });
  const { hubs } = await hubContext(db, "doc", [{ kind: "claim", id: "c1" }] as never, null);
  assertEquals(hubs.map(keys), [["claim:c1"], ["claim:c1"]]);
});

Deno.test("distinct is by kind AND id: a source and a claim with equal ids are both kept; first order is kept", async () => {
  const db = fake([{ claim_id: "7", source_id: "7" }, { claim_id: "7", source_id: "8" }], {});
  const { hubs } = await hubContext(db, "doc", [{ kind: "source", id: "7" }, { kind: "claim", id: "7" }] as never, null);
  assertEquals(keys(hubs[0]), ["source:7", "claim:7"]);
});
