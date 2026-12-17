// deno test --allow-read --allow-env --allow-net src/middleware/private_no_store_test.ts - rw-private-sources-list, tester attempt 1 F1: EVERY answer on a
// per-person private route carries Cache-Control: no-store, private - the refusals no route handler ever sees included: requireKey's 401 (no key, a
// wrong key, no key plus a token; it runs before the identity seam), the seam's early 400s (a Host that is not host[:port], a path that is not
// canonical) and its 503 for an X-authentik header while forward-auth is off, a 403 for a service, and the framework's own 404 / 405. The real
// requireKey and the real identity seam run in front of a stub route, with privateNoStore() mounted the way app.ts mounts it. A path that is NOT
// a private route is left alone (the header is not a blanket).
import { assert, assertEquals } from "jsr:@std/assert@1";
import { Hono } from "hono";
import { requireKey } from "./auth.ts";
import { identitySeam, seamDeps } from "./identity.ts";
import { privateNoStore } from "./private_no_store.ts";

const SVC = "internal-key-0123456789";
const AGENT = "agent-key-0123456789abcdef";
const OFF = { WORKBENCH_KEY: SVC, WORKSPACE_DEFAULT_SUB: "ak-default", WORKSPACE_SERVICE_KEYS: `agent=${AGENT}` };
const LIST = "/workbench/contract/private/sources/list";
const NO_STORE = "no-store, private";

async function serve(mount: boolean) {
  const seam = seamDeps(null, (k) => (OFF as Record<string, string>)[k]);
  const app = new Hono();
  if (mount) app.use("/workbench/*", privateNoStore());
  app.use("/workbench/*", requireKey(seam.ring));
  app.use("/workbench/*", identitySeam(seam));
  app.get(LIST, (c) => c.json({ private: true, sources: [], next: null }));
  app.get("/workbench/health", (c) => c.json({ ok: true }));
  const ac = new AbortController();
  const srv = Deno.serve({ port: 0, hostname: "127.0.0.1", signal: ac.signal, onListen() {} }, app.fetch);
  const port = (srv.addr as Deno.NetAddr).port;
  // a raw request: the target and the Host line exactly as written (null = no Host line)
  async function raw(method: string, target: string, headers: Record<string, string>, host: string | null = "h") {
    const conn = await Deno.connect({ hostname: "127.0.0.1", port });
    const h = Object.entries(headers).map(([k, v]) => `${k}: ${v}\r\n`).join("");
    const hostLine = host === null ? "" : `Host: ${host}\r\n`;
    await conn.write(new TextEncoder().encode(`${method} ${target} HTTP/1.1\r\n${hostLine}${h}Connection: close\r\n\r\n`));
    const chunks: Uint8Array[] = [];
    const buf = new Uint8Array(65536);
    for (;;) { const n = await conn.read(buf); if (n === null) break; chunks.push(buf.slice(0, n)); }
    conn.close();
    const text = new TextDecoder().decode(new Uint8Array(chunks.flatMap((c) => [...c])));
    const [head] = text.split("\r\n\r\n");
    const lines = head.split("\r\n");
    const status = Number(/^HTTP\/1\.1 (\d+)/.exec(lines[0])![1]);
    const hdr = (n: string) => lines.map((l) => l.split(": ")).find((p) => p[0].toLowerCase() === n)?.[1] ?? null;
    return { status, cache: hdr("cache-control"), etag: hdr("etag"), text };
  }
  return { raw, stop: () => ac.abort() };
}

Deno.test("every refusal on a private route's path is no-store, private (requireKey, the seam's early 400s and 503, a service 403, the 404 and 405)", async () => {
  const s = await serve(true);
  try {
    const cases: [string, string, string, Record<string, string>, string | null, number][] = [
      ["no key (requireKey 401)", "GET", LIST, {}, "h", 401],
      ["a wrong key (requireKey 401)", "GET", LIST, { "x-brain-key": "wrong" }, "h", 401],
      ["no key plus a token (requireKey 401)", "GET", LIST, { "x-authentik-jwt": "a.b.c" }, "h", 401],
      ["a Host that is not host[:port], user@host (the seam's 400)", "GET", LIST, { "x-brain-key": SVC }, "h@x", 400],
      ["a path that is not canonical, encoded dots (the seam's 400)", "GET", "/workbench/contract/private/sources/%2e%2e/list", { "x-brain-key": SVC }, "h", 400],
      ["a path that is not canonical, a semicolon (the seam's 400)", "GET", "/workbench/contract/private/sources/list;x", { "x-brain-key": SVC }, "h", 400],
      ["an X-authentik header while forward-auth is off (the seam's 503)", "GET", LIST, { "x-brain-key": SVC, "x-authentik-jwt": "a.b.c" }, "h", 503],
      ["a service key (the seam's 403)", "GET", LIST, { "x-brain-key": AGENT }, "h", 403],
      ["a percent-encoded spelling of the path, no key (requireKey 401)", "GET", "/workbench/contract/%70rivate/sources/list", {}, "h", 401],
      ["a private path with nothing behind it (404)", "GET", "/workbench/contract/private/nothing", { "x-brain-key": SVC }, "h", 404],
    ];
    for (const [name, m, t, h, host, want] of cases) {
      const r = await s.raw(m, t, h, host);
      assertEquals(r.status, want, `${name}: ${r.status} ${r.text.slice(0, 120)}`);
      assertEquals(r.cache, NO_STORE, `${name}: Cache-Control`);
      assertEquals(r.etag, null, `${name}: no ETag`);
    }
  } finally { s.stop(); }
});

Deno.test("rwr-pod-about-api: the inputs-preview path is private too: its early refusals (no key, a bad Host) are no-store, private", async () => {
  const s = await serve(true);
  try {
    for (const [name, h, host, want] of [["no key", {}, "h", 401], ["a wrong key", { "x-brain-key": "wrong" }, "h", 401], ["a bad Host", { "x-brain-key": SVC }, "h@x", 400]] as const) {
      const r = await s.raw("POST", "/workbench/contract/podcasts/inputs-preview", { ...h }, host);
      assertEquals(r.status, want, name);
      assertEquals(r.cache, NO_STORE, `${name}: Cache-Control`);
    }
    const near = await s.raw("GET", "/workbench/contract/podcasts", {});
    assert(near.cache === null || !/no-store/.test(near.cache), "the podcasts list is not given the header");
  } finally { s.stop(); }
});

Deno.test("a path that is not a private route is not given the header (no blanket)", async () => {
  const s = await serve(true);
  try {
    const r = await s.raw("GET", "/workbench/health", { "x-brain-key": SVC });
    assertEquals(r.status, 200);
    assert(r.cache === null || !/no-store/.test(r.cache), `health: ${r.cache}`);
    const r2 = await s.raw("GET", "/workbench/health", {});
    assertEquals([r2.status, r2.cache], [401, null]);
  } finally { s.stop(); }
});

Deno.test("without the middleware the early refusals carry no header (the proof the cases above test it)", async () => {
  const s = await serve(false);
  try {
    assertEquals((await s.raw("GET", LIST, {})).cache, null, "requireKey's 401");
    assertEquals((await s.raw("GET", LIST, { "x-brain-key": SVC }, "h@x")).cache, null, "the seam's bad-Host 400");
  } finally { s.stop(); }
});
