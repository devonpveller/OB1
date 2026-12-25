// rw-db-query-timeout (test 2, S2): the ONE place in src/db where a byte argument becomes text for the driver.
//
// Why: deno-postgres v0.19.3 (query/encode.ts encodeBytes) turns a Uint8Array argument into "\x<hex>" with Array.from(value).map(toString(16)).join(""): on the request
// thread, 0.7 s for 2 MiB, 2.6 s for 8 MiB, 10.7 s for 32 MiB (measured by the tester). While it runs the event loop does not read any socket, so another person's read
// of 2 MB, which the server is still sending, is cancelled by the SERVER at its own limit (57014): our own thread's silence looked like the database's. The same bytes
// through the lookup table below take about a fortieth of that (a 32 MiB export: about 0.3 s).
//
// Equivalence with the driver, on paper: the driver sends a STRING argument as it is (encodeArgument: `String(value)`, then the bytes of its UTF-8), and sends a
// Uint8Array as encodeBytes' string "\x" + two lowercase hex digits per byte. So the string we hand over is the string the driver would have made: the same bytes on
// the wire, for any parameter type, bytea or not (a parameter typed text would have received the same "\x..." text). Tests: bytes_arg_test.ts compares the two
// for 0 bytes, all 256 values, 1 MiB at random, a view with a byteOffset and a Buffer, and decodes 32 MiB back.
// NOT converted: a Uint8Array inside an array argument (the driver refuses it itself: "Can't encode array of buffers"; no site in src does it), a DataView or an ArrayBuffer.
const HEX = new Uint16Array(256); // two ASCII bytes per value, first digit in the low byte (little endian)
const LITTLE = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
for (let i = 0; i < 256; i++) {
  const hi = "0123456789abcdef".charCodeAt(i >> 4), lo = "0123456789abcdef".charCodeAt(i & 15);
  HEX[i] = LITTLE ? hi | (lo << 8) : (hi << 8) | lo;
}
const ASCII = new TextDecoder("utf-8");

// the bytea text form of `b`: "\x" + lowercase hex, exactly what the driver's encodeBytes returns
export function byteaText(b: Uint8Array): string {
  const out = new Uint8Array(b.length * 2);
  const o16 = new Uint16Array(out.buffer);
  for (let i = 0; i < b.length; i++) o16[i] = HEX[b[i]];
  return "\\x" + ASCII.decode(out);
}

const hasBytes = (l: unknown[]) => l.some((v) => v instanceof Uint8Array);
const conv = (l: unknown[]) => l.map((v) => v instanceof Uint8Array ? byteaText(v) : v);

// the arguments of one queryObject / queryArray call: (text, args[]), ({ text, args }) or a template literal (strings, ...values). The same array when no byte argument is in it.
export function encodeByteArgs(a: unknown[]): unknown[] {
  const q = a[0];
  if (Array.isArray(a[1]) && hasBytes(a[1])) return [q, conv(a[1]), ...a.slice(2)];
  if (q !== null && typeof q === "object" && !Array.isArray(q) && Array.isArray((q as { args?: unknown }).args) && hasBytes((q as { args: unknown[] }).args)) {
    return [{ ...(q as object), args: conv((q as { args: unknown[] }).args) }, ...a.slice(1)];
  }
  if (Array.isArray(q) && hasBytes(a.slice(1))) return [q, ...conv(a.slice(1))];
  return a;
}
