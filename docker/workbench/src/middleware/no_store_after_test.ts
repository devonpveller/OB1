// deno test src/middleware/no_store_after_test.ts - rwr-doc-details-export: noStoreAfter() makes every answer of the export routes no-store, private:
// a JSON refusal, the framework's own 404 and a file served as a bare Response.
import { assertEquals } from "jsr:@std/assert@1";
import { Hono } from "hono";
import { noStoreAfter } from "./private_no_store.ts";

const app = new Hono();
app.use("/x/*", noStoreAfter());
app.get("/x/json", (c) => c.json({ error: "no such document" }, 404));
app.get("/x/file", () => new Response("%PDF", { headers: { "content-type": "application/pdf" } }));

Deno.test("noStoreAfter: a refusal, a bare file and an unmatched path under the prefix are all no-store, private", async () => {
  for (const p of ["/x/json", "/x/file", "/x/nothing"]) {
    const r = await app.request(p);
    assertEquals(r.headers.get("cache-control"), "no-store, private", p);
    await r.body?.cancel();
  }
  const other = await app.request("/elsewhere");
  assertEquals(other.headers.get("cache-control"), null);
  await other.body?.cancel();
});
