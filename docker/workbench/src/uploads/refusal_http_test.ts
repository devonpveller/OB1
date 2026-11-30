// deno test -A src/uploads/refusal_http_test.ts - rwr-upload-sessions fix round 1, D1: a refused piece reaches a REAL HTTP client
// as its status and reason, never as "connection closed" / "broken pipe". The server answers a refused piece (another person's id,
// a bad offset, a declared length over the limit) before the piece's body is read; unless the body is drained the connection is
// dropped while the client is still writing. Real Deno.serve + fetch over loopback, a fresh connection per request, big bodies.
import { assert, assertEquals } from "jsr:@std/assert@1";
import { Hono } from "hono";
import { createContractApp } from "../contracts/app.ts";
import { RegistryReader } from "../contracts/registry.ts";
import { unavailableScorer } from "../contracts/logic/reopen.ts";
import type { Db } from "../contracts/db.ts";
import type { Identity } from "../middleware/identity.ts";
import { bodyLimit } from "../middleware/body_limit.ts";
import { UploadRefused, type UploadSessions } from "./sessions.ts";

const MiB = 1024 * 1024;
const ID = "5e1d0c00-0000-4000-8000-000000000001";
const who: Identity = { sub: "bob", actor: "bob", name: "bob", key: "k-bob", kind: "user", admin: false, impersonating: null };
const db: Db = { query: () => Promise.resolve([]), tx: (fn) => fn(db) };

// a sessions stub that refuses BEFORE it touches the body, as the real piece() does for another person's id
const consumed: boolean[] = []; // per request: was its body read by the time the answer was ready (a drained refusal reads it)
function server(refusal: UploadRefused) {
  const uploads = { piece: () => Promise.reject(refusal) } as unknown as UploadSessions;
  const contract = createContractApp({
    db, registry: new RegistryReader(db), scorer: unavailableScorer, embed: () => Promise.resolve([]), chunk: (s) => [s],
    mountsRoot: "/tmp", streamPollMs: 1000, log: () => {}, uploads,
  });
  const app = new Hono();
  app.use("*", async (c, next) => { c.set("identity" as never, who as never); await next(); consumed.push(c.req.raw.bodyUsed); });
  app.use("/workbench/*", bodyLimit());
  app.route("/", contract);
  const srv = Deno.serve({ port: 0, hostname: "127.0.0.1", onListen: () => {} }, app.fetch);
  return srv;
}
const client = Deno.createHttpClient({ poolMaxIdlePerHost: 0 });
const put = async (srv: Deno.HttpServer, bytes: number, offset = 0) => {
  const r = await fetch(`http://127.0.0.1:${(srv.addr as Deno.NetAddr).port}/workbench/contract/uploads/${ID}/pieces?offset=${offset}`, {
    method: "PUT", headers: { "content-type": "application/octet-stream" }, body: new Uint8Array(bytes), client,
  });
  return { status: r.status, text: await r.text() };
};

// a client that sends its declared body in 256 KiB writes, 10 ms apart (a real upload over a network), and reads the answer;
// a write that fails (the server closed on it) is noted, the response is still read: what a browser's fetch would get
async function rawPut(srv: Deno.HttpServer, bytes: number): Promise<{ status: number; text: string }> {
  const conn = await Deno.connect({ hostname: "127.0.0.1", port: (srv.addr as Deno.NetAddr).port });
  const head = `PUT /workbench/contract/uploads/${ID}/pieces?offset=0 HTTP/1.1
Host: x
content-type: application/octet-stream
content-length: ${bytes}
connection: close

`;
  try {
    await conn.write(new TextEncoder().encode(head));
    const chunk = new Uint8Array(256 * 1024);
    for (let sent = 0; sent < bytes; sent += chunk.length) {
      await conn.write(chunk.subarray(0, Math.min(chunk.length, bytes - sent)));
      await new Promise((r) => setTimeout(r, 10));
    }
  } catch { /* the server closed while we were writing */ }
  const buf = new Uint8Array(64 * 1024);
  let text = "";
  try {
    for (let n = await conn.read(buf); n !== null; n = await conn.read(buf)) text += new TextDecoder().decode(buf.subarray(0, n));
  } catch { /* reset */ }
  try { conn.close(); } catch { /* closed */ }
  return { status: Number(/^HTTP\/1\.1 (\d+)/.exec(text)?.[1] ?? 0), text };
}

Deno.test("D1: a slowly sent piece refused by the route (404, 416, 409) or by the door (413) is read by the client as that status", async () => {
  for (const [status, msg, size] of [[404, "no such upload", 4 * MiB], [416, "outside the file", 4 * MiB], [409, "this upload is failed", 4 * MiB]] as const) {
    const srv = server(new UploadRefused(status, msg));
    try {
      for (let i = 0; i < 3; i++) {
        const r = await rawPut(srv, size);
        assertEquals(r.status, status, `${status} attempt ${i}: ${r.text.slice(0, 200)}`);
        assert(r.text.includes(msg), r.text.slice(0, 200));
      }
    } finally { await srv.shutdown(); }
  }
  const srv = server(new UploadRefused(503, "never reached"));
  try {
    for (let i = 0; i < 8; i++) {
      const r = await rawPut(srv, 16 * MiB + 1);
      assertEquals(r.status, 413, `door attempt ${i}: ${r.text.slice(0, 300)}`);
      assert(r.text.includes("too large"), r.text.slice(0, 200));
    }
  } finally { await srv.shutdown(); }
});

Deno.test("D1: a piece refused by the route (404 for another person's id, 416, 409) is answered with its status, 8 MiB body, 5 times each", async () => {
  for (const [status, msg] of [[404, "no such upload"], [416, "offset 5 is outside the file"], [409, "this upload is failed"]] as const) {
    const srv = server(new UploadRefused(status, msg));
    try {
      for (let i = 0; i < 5; i++) {
        const r = await put(srv, 8 * MiB);
        assertEquals(r.status, status, `${status} attempt ${i}: ${r.text}`);
        assert(r.text.includes(msg), r.text);
      }
    } finally {
      await srv.shutdown();
    }
  }
});

Deno.test("D1: a piece over the door's cap (16 MiB + 1) is answered 413 with the reason, 5 times", async () => {
  const srv = server(new UploadRefused(503, "never reached"));
  try {
    for (let i = 0; i < 5; i++) {
      const r = await put(srv, 16 * MiB + 1);
      assertEquals(r.status, 413, `attempt ${i}: ${r.text}`);
      assert(r.text.includes("too large"), r.text);
    }
  } finally {
    await srv.shutdown();
  }
});

Deno.test("D1: whatever refuses a piece, its body has been read (drained, bounded) before the answer goes out - the connection can then stay up", async () => {
  consumed.length = 0;
  for (const refusal of [new UploadRefused(404, "no such upload"), new UploadRefused(416, "past the end"), new UploadRefused(409, "failed")]) {
    const srv = server(refusal);
    try { await put(srv, 2 * MiB); } finally { await srv.shutdown(); }
  }
  const srv = server(new UploadRefused(503, "never reached"));
  try { await put(srv, 16 * MiB + 1); } finally { await srv.shutdown(); }
  assertEquals(consumed, [true, true, true, true], "every refused piece's body was read before the answer");
});
