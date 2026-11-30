// deno test -A src/uploads/inflight_fix1_test.ts - rw-upload-inflight-cap fix round 1 (tester attempt 1):
//   D1 a piece sent WITHOUT a length (chunked) is buffered by middleware/body_limit.ts before piece() takes its slot: it now has the
//      read deadline (a stalled one is a 400, its memory freed) and at most UPLOAD_MAX_CHUNKED_PIECES are buffered at once in the
//      whole workbench (the extra one is a 409 at once)
//   D2 a t-* file left by a process that stopped is removed at start (never valid after a restart), p-* files and assembled stay
import { assert, assertEquals } from "jsr:@std/assert@1";
import { Hono } from "hono";
import { bodyLimit } from "../middleware/body_limit.ts";
import type { Identity } from "../middleware/identity.ts";
import { uploadLimits } from "./limits.ts";
import { uploadSessions } from "./sessions.ts";
import { uploadStore } from "./store.ts";

const opts = { sanitizeOps: false, sanitizeResources: false };
const who: Identity = { sub: "bob", actor: "bob", name: "bob", key: "k-bob", kind: "user", admin: false, impersonating: null };
const ID = "5e1d0c00-0000-4000-8000-000000000001";
const PIECE = `http://x/workbench/contract/uploads/${ID}/pieces?offset=0`;
const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

function app() {
  const a = new Hono();
  a.use("*", async (c, next) => { c.set("identity" as never, { ...who, sub: c.req.header("x-test-sub") ?? "bob" } as never); await next(); });
  a.use("/workbench/*", bodyLimit());
  a.all("/workbench/*", async (c) => c.json({ bytes: (await c.req.arrayBuffer()).byteLength }));
  return a;
}
// a chunked piece the test feeds by hand
function chunked() {
  let c!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start(x) { c = x; } });
  return {
    push: (n: number) => c.enqueue(new Uint8Array(n)), end: () => c.close(),
    req: (sub = "bob") => new Request(PIECE, { method: "PUT", headers: { "content-type": "application/octet-stream", "transfer-encoding": "chunked", "x-test-sub": sub }, body, duplex: "half" } as RequestInit),
  };
}
async function withEnv(env: Record<string, string>, f: () => Promise<void>) {
  const old: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(env)) { old[k] = Deno.env.get(k); Deno.env.set(k, v); }
  try { await f(); } finally { for (const [k, v] of Object.entries(old)) { if (v === undefined) Deno.env.delete(k); else Deno.env.set(k, v); } }
}

Deno.test("D1: a stalled chunked piece is cut at the read deadline with a 400, and its slot is free after", opts, async () => {
  await withEnv({ UPLOAD_PIECE_READ_MS: "200", UPLOAD_MAX_CHUNKED_PIECES: "1" }, async () => {
    const a = app();
    const s = chunked();
    const t0 = performance.now();
    const p = a.fetch(s.req());
    s.push(1000);
    const r = await Promise.race([p, tick(3000).then(() => null)]);
    assert(r, "a stalled chunked piece was not cut off");
    assertEquals(r.status, 400);
    assert((await r.json()).error.includes("did not arrive within"));
    assert(performance.now() - t0 < 2000);
    const ok = chunked(); ok.push(500); ok.end(); // the one slot was released
    assertEquals((await a.fetch(ok.req())).status, 200);
  });
});

Deno.test("D1: chunked pieces beyond the whole-workbench limit are refused 409 at once, and a slot ending frees one", opts, async () => {
  await withEnv({ UPLOAD_PIECE_READ_MS: "5000", UPLOAD_MAX_CHUNKED_PIECES: "2" }, async () => {
    const a = app();
    const held = [chunked(), chunked()];
    const ps = held.map((h) => { const p = a.fetch(h.req()); h.push(100); return p; });
    await tick(50);
    const extra = chunked(); extra.push(100); extra.end();
    const r = await a.fetch(extra.req());
    assertEquals(r.status, 409);
    assert((await r.json()).error.includes("a piece is arriving already"));
    held[0].end(); assertEquals((await ps[0]).status, 200);
    const again = chunked(); again.push(100); again.end();
    assertEquals((await a.fetch(again.req())).status, 200);
    held[1].end(); await ps[1];
  });
});

Deno.test("D1: a piece with a content-length is untouched by the chunked limit", opts, async () => {
  await withEnv({ UPLOAD_MAX_CHUNKED_PIECES: "1" }, async () => {
    const r = await app().request(PIECE, { method: "PUT", headers: { "content-type": "application/octet-stream" }, body: new Uint8Array(2000) });
    assertEquals(r.status, 200);
  });
});

Deno.test("B1 (review): one person's chunked pieces are held to the per-person limit; another person's piece is NOT refused meanwhile", opts, async () => {
  await withEnv({ UPLOAD_PIECE_READ_MS: "5000", UPLOAD_MAX_CHUNKED_PIECES: "16", UPLOAD_MAX_INFLIGHT_PERSON: "2" }, async () => {
    const a = app();
    const held = [chunked(), chunked()];
    const ps = held.map((h) => { const p = a.fetch(h.req("ann")); h.push(100); return p; });
    await tick(50);
    const third = chunked(); third.push(100); third.end();
    const r3 = await a.fetch(third.req("ann"));
    assertEquals(r3.status, 409);
    const body = await r3.json();
    assertEquals(body.detail, { inflight: true });
    const other = chunked(); other.push(100); other.end();
    assertEquals((await a.fetch(other.req("bea"))).status, 200, "another person's piece was refused while ann held her slots");
    held.forEach((h) => h.end()); await Promise.all(ps);
  });
});

Deno.test("B1 (review): the whole-workbench backstop still holds when many people each hold one", opts, async () => {
  await withEnv({ UPLOAD_PIECE_READ_MS: "5000", UPLOAD_MAX_CHUNKED_PIECES: "2", UPLOAD_MAX_INFLIGHT_PERSON: "4" }, async () => {
    const a = app();
    const held = [chunked(), chunked()];
    const ps = held.map((h, i) => { const p = a.fetch(h.req(`p${i}`)); h.push(100); return p; });
    await tick(50);
    const x = chunked(); x.push(100); x.end();
    assertEquals((await a.fetch(x.req("p9"))).status, 409);
    held.forEach((h) => h.end()); await Promise.all(ps);
  });
});

Deno.test("FU-a (review): a body that cannot be read (already locked) does not leak a chunked slot", opts, async () => {
  await withEnv({ UPLOAD_PIECE_READ_MS: "5000", UPLOAD_MAX_CHUNKED_PIECES: "2", UPLOAD_MAX_INFLIGHT_PERSON: "1" }, async () => {
    const a = app();
    for (let i = 0; i < 3; i++) {
      const s = chunked(); const req = s.req("cat");
      req.body!.getReader(); // locked: getReader() inside the middleware throws
      s.push(10);
      const r = await Promise.resolve(a.fetch(req)).catch(() => null);
      assert(r === null || r.status >= 400);
    }
    const ok = chunked(); ok.push(10); ok.end();
    assertEquals((await a.fetch(ok.req("cat"))).status, 200, "the slot leaked");
  });
});

Deno.test("D2: t-* files left by a stopped process are removed at start; pieces and the assembled file stay", opts, async () => {
  const dir = await Deno.makeTempDir();
  try {
    const A = "5e1d0c00-0000-4000-8000-00000000000a", B = "5e1d0c00-0000-4000-8000-00000000000b";
    for (const id of [A, B]) await Deno.mkdir(`${dir}/${id}`, { recursive: true });
    await Deno.writeFile(`${dir}/${A}/t-1`, new Uint8Array(1000));
    await Deno.writeFile(`${dir}/${A}/t-2`, new Uint8Array(2000));
    await Deno.writeFile(`${dir}/${B}/t-3`, new Uint8Array(3000));
    await Deno.writeFile(`${dir}/${A}/p-0`, new Uint8Array(500));
    await Deno.writeFile(`${dir}/${B}/assembled`, new Uint8Array(400));
    await Deno.writeFile(`${dir}/not-a-session`, new Uint8Array(10));
    const store = uploadStore(dir);
    const s = uploadSessions({
      db: { query: () => Promise.resolve([]) as never, tx: (fn: (d: unknown) => unknown) => fn({}) } as never, store, limits: uploadLimits((k) => (k === "UPLOAD_DIR" ? dir : undefined)),
      intake: { target: () => Promise.resolve({ refineryId: null, docPath: null }), fileType: () => ({ type: "pdf" }), insertJob: () => Promise.resolve({ id: "j", status: "queued" }), run: () => {} },
    });
    await s.recoverOnStart();
    const left = async (id: string) => { const n: string[] = []; for await (const e of Deno.readDir(`${dir}/${id}`)) n.push(e.name); return n.sort(); };
    assertEquals(await left(A), ["p-0"]);
    assertEquals(await left(B), ["assembled"]);
    assertEquals((await Deno.stat(`${dir}/not-a-session`)).size, 10);
    assertEquals(await store.dropTemps(), { files: 0, bytes: 0 }, "a second start finds nothing");
  } finally { await Deno.remove(dir, { recursive: true }).catch(() => {}); }
});

Deno.test("FU-c (review, tester attempt 3 M5): a database that refuses at start does not leave the t-* files", opts, async () => {
  const dir = await Deno.makeTempDir();
  try {
    const A = "5e1d0c00-0000-4000-8000-00000000000a";
    await Deno.mkdir(`${dir}/${A}`, { recursive: true });
    await Deno.writeFile(`${dir}/${A}/t-1`, new Uint8Array(1000));
    await Deno.writeFile(`${dir}/${A}/p-0`, new Uint8Array(500));
    const s = uploadSessions({
      db: { query: () => Promise.reject(new Error("connection refused")), tx: () => Promise.reject(new Error("connection refused")) } as never,
      store: uploadStore(dir), limits: uploadLimits((k) => (k === "UPLOAD_DIR" ? dir : undefined)),
      intake: { target: () => Promise.resolve({ refineryId: null, docPath: null }), fileType: () => ({ type: "pdf" }), insertJob: () => Promise.resolve({ id: "j", status: "queued" }), run: () => {} },
    });
    let refused = false;
    try { await s.recoverOnStart(); } catch { refused = true; } // main.ts logs "start-up recovery failed" and goes on
    assert(refused, "the stand-in database must refuse");
    const left: string[] = [];
    for await (const e of Deno.readDir(`${dir}/${A}`)) left.push(e.name);
    assertEquals(left.sort(), ["p-0"], "the t-* file survived a failing database at start");
  } finally { await Deno.remove(dir, { recursive: true }).catch(() => {}); }
});
