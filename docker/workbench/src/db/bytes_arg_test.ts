// deno test --no-check --allow-env --allow-read src/db/bytes_arg_test.ts - rw-db-query-timeout, test 2 (S2): a byte argument is turned into its bytea text in ONE fast pass in src/db
// (bytes_arg.ts), before the driver sees it, so that a 32 MiB export insert does not hold the event loop for 10 s.
//   B1  the text is exactly the driver's encodeBytes: 0 bytes, all 256 values, 1 MiB at random, a view with a byteOffset, a Buffer
//   B2  32 MiB: decoded back, the bytes are identical
//   B3  fast: a fraction of the driver's own encoder (a RATIO, not a time: it holds on a slow host)
//   B4  every call form of the pool's clients: (text, args[]), ({ text, args }) and a template literal; other arguments are untouched; no byte argument = the same array back
//   B5  through the pool's instrumented client: the driver (a fake here) sees a string, never the Uint8Array
//   B6  an array argument holding bytes is left to the driver (which refuses it); no site in src passes one
import { assert, assertEquals } from "jsr:@std/assert@1";
import { encodeArgument } from "https://deno.land/x/postgres@v0.19.3/query/encode.ts";
import { byteaText, encodeByteArgs } from "./bytes_arg.ts";
import { ResilientPool } from "./resilient_pool.ts";

// a Buffer (node:buffer) is a Uint8Array subclass; importing node:buffer would add @types/node to deno.lock, so the subclass is built here
class Buf extends Uint8Array {}
const BS = String.fromCharCode(92); // one backslash: the bytea text starts with it
const random = (n: number) => { const b = new Uint8Array(n); let x = 12345; for (let i = 0; i < n; i++) { x = (x * 1103515245 + 12345) & 0x7fffffff; b[i] = x >> 16; } return b; };

Deno.test("B1: the text is exactly the driver's encodeBytes for 0 bytes, all 256 values, 1 MiB, a view with a byteOffset and a Uint8Array subclass (what a Buffer is)", () => {
  assertEquals(byteaText(new Uint8Array(0)), encodeArgument(new Uint8Array(0)));
  const all = Uint8Array.from({ length: 256 }, (_, i) => i);
  assertEquals(byteaText(all), encodeArgument(all));
  const mib = random(1 << 20);
  assertEquals(byteaText(mib), encodeArgument(mib));
  const view = mib.subarray(1000, 5000); // a view: byteOffset 1000, length 4000, over a larger buffer
  assertEquals(view.byteOffset, 1000);
  assertEquals(byteaText(view), encodeArgument(view));
  const buf = new Buf(all);
  assertEquals(byteaText(buf), encodeArgument(buf));
  const bufView = new Buf(mib.buffer, 77, 999);
  assertEquals(byteaText(bufView), encodeArgument(bufView));
  assertEquals(byteaText(Uint8Array.of(0, 15, 16, 255)), BS + "x000f10ff");
});

Deno.test("B2: 32 MiB: the text decodes back to the same bytes", () => {
  const b = random(32 << 20);
  const t = byteaText(b);
  assertEquals(t.length, 2 + 2 * b.length);
  assertEquals(t.slice(0, 2), BS + "x");
  const val = (c: number) => c <= 57 ? c - 48 : c - 87;
  let diff = 0;
  for (let i = 0; i < b.length; i++) if (((val(t.charCodeAt(2 + 2 * i)) << 4) | val(t.charCodeAt(3 + 2 * i))) !== b[i]) diff++;
  assertEquals(diff, 0);
});

Deno.test("B3: a big byte argument is a fraction of the driver's own encoding time (a ratio, judged on the same host in the same run)", () => {
  const b = random(4 << 20);
  byteaText(random(1 << 16)); // warm
  const t0 = performance.now();
  byteaText(b);
  const ours = performance.now() - t0;
  const t1 = performance.now();
  encodeArgument(b);
  const drv = performance.now() - t1;
  assert(ours * 8 < drv, `ours ${ours.toFixed(0)} ms, the driver's ${drv.toFixed(0)} ms: not at least 8 times faster`);
});

Deno.test("B4: the three call forms are converted, nothing else is, and a call without bytes is returned as it is", () => {
  const b = Uint8Array.of(1, 2, 255);
  const text = BS + "x0102ff";
  assertEquals(encodeByteArgs(["INSERT ...", ["a", 1, b, null]]), ["INSERT ...", ["a", 1, text, null]]);
  assertEquals(encodeByteArgs([{ text: "INSERT ...", args: [b, "x"], camelCase: true }]), [{ text: "INSERT ...", args: [text, "x"], camelCase: true }]);
  const strings = Object.assign(["INSERT ", " , ", ""], { raw: ["INSERT ", " , ", ""] });
  assertEquals(encodeByteArgs([strings, b, "y"]), [strings, text, "y"]);
  const plain = ["SELECT $1", ["a", 2]];
  assert(encodeByteArgs(plain) === plain, "no byte argument: the same array back (no copy)");
  const noargs = ["SELECT 1"];
  assert(encodeByteArgs(noargs) === noargs);
  const orig = [b, 1];
  encodeByteArgs(["x", orig]);
  assert(orig[0] === b, "the caller's own array is not changed");
});

Deno.test("B5: through the pool's instrumented client the driver gets a string, never the Uint8Array", async () => {
  const seen: unknown[][] = [];
  const mk = () => ({
    queryObject: (...a: unknown[]) => { seen.push(a); return Promise.resolve({ rows: [] }); },
    queryArray: (...a: unknown[]) => { seen.push(a); return Promise.resolve({ rows: [] }); },
    end: () => Promise.resolve(),
    release: () => {},
  });
  const pool = new ResilientPool(() => ({ connect: () => Promise.resolve(mk() as unknown as import("postgres").PoolClient) }), 2);
  const c = await pool.connect();
  const b = Uint8Array.of(9, 8, 7);
  await c.queryObject("INSERT INTO t VALUES ($1, $2)", ["k", b]);
  await c.queryArray({ text: "INSERT INTO t VALUES ($1)", args: [b] });
  c.release();
  const sent = seen.filter((a) => typeof a[0] === "string" ? a[0].startsWith("INSERT") : (a[0] as { text?: string }).text?.startsWith("INSERT"));
  assertEquals(sent.length, 2);
  assert(!sent.some((a) => JSON.stringify(a).includes('"0":9')), "a Uint8Array reached the driver");
  assertEquals(sent[0][1], ["k", BS + "x090807"]);
  assertEquals((sent[1][0] as { args: unknown[] }).args, [BS + "x090807"]);
});

Deno.test("B6: bytes inside an array argument are left to the driver, which refuses them (no site in src does it)", () => {
  const nested = [new Uint8Array(2)];
  const a = ["x", [nested]];
  assert(encodeByteArgs(a) === a, "an array holding bytes is not converted");
  let threw = false;
  try {
    encodeArgument(nested);
  } catch {
    threw = true;
  }
  assert(threw, "the driver itself refuses an array of buffers");
});
