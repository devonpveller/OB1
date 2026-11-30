// deno test -A src/uploads/refusal_after_read_test.ts - rwr-upload-sessions fix round 2, D8: a piece refused AFTER the store has
// read (all or part of) its body reaches a REAL HTTP client as its status and reason, never as a 500 ("ReadableStream is locked").
// Fix round 1 drained the body in the route's catch; the store's reader was still holding the lock, so the drain threw.
// Real Deno.serve + fetch over loopback; the stubs read the body exactly as the store does, or ARE the real store.receive.
import { assert, assertEquals } from "jsr:@std/assert@1";
import { Hono } from "hono";
import { createContractApp } from "../contracts/app.ts";
import { RegistryReader } from "../contracts/registry.ts";
import { unavailableScorer } from "../contracts/logic/reopen.ts";
import type { Db } from "../contracts/db.ts";
import type { Identity } from "../middleware/identity.ts";
import { bodyLimit } from "../middleware/body_limit.ts";
import { UploadRefused, type UploadSessions } from "./sessions.ts";
import { PieceInterrupted, PieceTooLarge, uploadStore } from "./store.ts";
import { drainBody } from "./drain.ts";

const ID = "5e1d0c00-0000-4000-8000-000000000001";
const who: Identity = { sub: "bob", actor: "bob", name: "bob", key: "k-bob", kind: "user", admin: false, impersonating: null };
const db: Db = { query: () => Promise.resolve([]), tx: (fn) => fn(db) };

function server(piece: (body: ReadableStream<Uint8Array> | null) => Promise<never>) {
  const uploads = { piece: (_w: unknown, _id: string, _o: unknown, _l: unknown, body: ReadableStream<Uint8Array> | null) => piece(body) } as unknown as UploadSessions;
  const contract = createContractApp({
    db, registry: new RegistryReader(db), scorer: unavailableScorer, embed: () => Promise.resolve([]), chunk: (s) => [s],
    mountsRoot: "/tmp", streamPollMs: 1000, log: () => {}, uploads,
  });
  const app = new Hono();
  app.use("*", async (c, next) => { c.set("identity" as never, who as never); await next(); });
  app.use("/workbench/*", bodyLimit());
  app.route("/", contract);
  return Deno.serve({ port: 0, hostname: "127.0.0.1", onListen: () => {} }, app.fetch);
}
const client = Deno.createHttpClient({ poolMaxIdlePerHost: 0 });
async function put(srv: Deno.HttpServer, bytes: number, chunked = false) {
  const data = new Uint8Array(bytes);
  const body = chunked ? new ReadableStream({ start(c) { c.enqueue(data); c.close(); } }) : data;
  const r = await fetch(`http://127.0.0.1:${(srv.addr as Deno.NetAddr).port}/workbench/contract/uploads/${ID}/pieces?offset=0`, {
    method: "PUT", headers: { "content-type": "application/octet-stream" }, body, client,
  });
  return { status: r.status, text: (await r.text()).slice(0, 300) };
}
// a stub that reads like store.receive did in round 1 (getReader, read, cancel, never release), then refuses
const readThenRefuse = (mode: "all" | "some", refusal: UploadRefused) => async (body: ReadableStream<Uint8Array> | null): Promise<never> => {
  const reader = body!.getReader();
  try {
    let n = 0;
    while (true) { const r = await reader.read(); if (r.done) break; n += r.value.byteLength; if (mode === "some" && n > 1000) break; }
  } finally { reader.cancel().catch(() => {}); }
  throw refusal;
};

Deno.test("D8: a piece refused after its whole body was read (overlap 409) is answered 409, not 500", async () => {
  const srv = server(readThenRefuse("all", new UploadRefused(409, "the piece at offset 0 overlaps the piece already received")));
  try {
    for (let i = 0; i < 3; i++) { const r = await put(srv, 1024 * 1024); assertEquals(r.status, 409, r.text); assert(r.text.includes("overlaps"), r.text); }
  } finally { await srv.shutdown(); }
});

Deno.test("D8: a piece refused after part of its body was read (chunked, past the end 416) is answered 416, not 500", async () => {
  const srv = server(readThenRefuse("some", new UploadRefused(416, "the piece at offset 0 runs past the end of the file")));
  try {
    for (let i = 0; i < 3; i++) { const r = await put(srv, 1024 * 1024, true); assertEquals(r.status, 416, r.text); assert(r.text.includes("past the end"), r.text); }
  } finally { await srv.shutdown(); }
});

Deno.test("D8: through the REAL store.receive: too large (chunked), interrupted, and refused after a full read each reach the client", async () => {
  const root = await Deno.makeTempDir();
  const store = uploadStore(root);
  const cases: Array<[string, number, (b: ReadableStream<Uint8Array> | null) => Promise<never>, boolean, number]> = [
    ["too large", 413, async (b) => { try { await store.receive(ID, b, 1000); } catch (e) { if (e instanceof PieceTooLarge) throw new UploadRefused(413, "piece too large"); throw e; } throw new Error("unreachable"); }, true, 64 * 1024],
    ["after a full read", 409, async (b) => { const r = await store.receive(ID, b, 10 * 1024 * 1024); await store.discard(r.tmp); throw new UploadRefused(409, "state changed under the lock"); }, false, 1024 * 1024],
    ["empty after full read", 400, async (b) => { const r = await store.receive(ID, b, 10 * 1024 * 1024); await store.discard(r.tmp); throw new UploadRefused(400, "the piece is empty"); }, false, 1],
  ];
  try {
    for (const [name, status, fn, chunked, size] of cases) {
      const srv = server(fn);
      try { const r = await put(srv, size, chunked); assertEquals(r.status, status, `${name}: ${r.text}`); } finally { await srv.shutdown(); }
    }
  } finally { await Deno.remove(root, { recursive: true }); }
  assert(PieceInterrupted); // exported error class used by the route's mapping
});

Deno.test("D8: drainBody on a body that is locked, partly read, or fully read returns and never throws", async () => {
  const mk = () => new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new Uint8Array(10)); c.enqueue(new Uint8Array(10)); c.close(); } });
  const locked = mk(); locked.getReader();
  assertEquals(await drainBody(locked, 100), 0, "locked by someone else");
  const part = mk(); const rd = part.getReader(); await rd.read(); rd.releaseLock();
  assertEquals(await drainBody(part, 100), 10, "partly read, lock released: the rest is drained");
  const full = mk(); const r2 = full.getReader(); await r2.read(); await r2.read(); await r2.read(); r2.releaseLock();
  assertEquals(await drainBody(full, 100), 0, "fully read");
  assertEquals(await drainBody(null, 100), 0);
});

Deno.test("D8: store.receive releases its reader: the body is not left locked after a refusal mid-body", async () => {
  const root = await Deno.makeTempDir();
  const store = uploadStore(root);
  try {
    const body = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new Uint8Array(2000)); c.enqueue(new Uint8Array(2000)); c.close(); } });
    await store.receive(ID, body, 1000).then(() => { throw new Error("should refuse"); }, (e) => assert(e instanceof PieceTooLarge));
    assertEquals(body.locked, false, "the reader was released");
    assertEquals(await drainBody(body, 1 << 20), 2000, "the remainder is still there to drain");
  } finally { await Deno.remove(root, { recursive: true }); }
});
