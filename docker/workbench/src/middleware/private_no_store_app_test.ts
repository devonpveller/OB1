// deno test --allow-read src/middleware/private_no_store_app_test.ts - rw-private-sources-list: app.ts mounts privateNoStore() BEFORE requireKey
// (app.ts cannot be imported in a unit test: it wires the database), so this is a source tripwire: the middleware is mounted, and ahead of the key gate.
import { assert } from "jsr:@std/assert@1";

Deno.test("app.ts mounts privateNoStore() on /workbench/* before requireKey and the identity seam", async () => {
  const src = await Deno.readTextFile(new URL("../app.ts", import.meta.url));
  const a = src.indexOf('app.use("/workbench/*", privateNoStore());');
  const b = src.indexOf('app.use("/workbench/*", requireKey(seam.ring));');
  const c = src.indexOf('app.use("/workbench/*", identitySeam(seam));');
  assert(a > 0 && b > 0 && c > 0, "the three mounts exist");
  assert(a < b && b < c, "no-store first, then the key gate, then the seam");
});
