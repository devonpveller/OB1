// deno test -A src/uploads/inflight_test.ts - rw-upload-inflight-cap: a piece still arriving is bounded (how many, how long, how
// many bytes), over the REAL store on a temp directory and a small in-memory stand-in for the two tables (no Postgres, no network).
//   I1 pieces beyond the per-session / per-person limit are refused 409 BEFORE a temp file exists
//   I2 a stalled piece is cut off at the read deadline, its temp file is gone and its slot is free
//   I3 bytes arriving count with the stored ones: stored + arriving never passes the quota plus one piece cap
//   I4 an aborted request (the body errors) leaves no temp file and no held slot; so does a refused one
//   I5 a normal resumable upload is unchanged: sequential pieces, a resend, a 409 overlap
import { assert, assertEquals } from "jsr:@std/assert@1";
import type { Db } from "../contracts/db.ts";
import type { Identity } from "../middleware/identity.ts";
import { uploadLimits } from "./limits.ts";
import { UploadRefused, uploadSessions } from "./sessions.ts";
import { uploadStore } from "./store.ts";

const MB = 1024 * 1024;
const opts = { sanitizeOps: false, sanitizeResources: false };
const who = (sub: string): Identity => ({ sub, actor: sub, name: sub, key: sub });

type Sessions = Record<string, { owner: string; size: number; state?: string }>;

// the two tables, as far as piece() reads them
function fakeDb(sessions: Sessions, storedOverride?: () => number) {
  const pieces: { session: string; offset: number; length: number }[] = [];
  const rowOf = (id: string) => ({
    id, filename: "f.pdf", size: String(sessions[id].size), sha256: "0".repeat(64), state: sessions[id].state ?? "open", reason: null, job_id: null,
    created_at: new Date(), updated_at: new Date(),
  });
  const db: Db = {
    query: (sql: string, p: unknown[] = []) => {
      const s = sql.replace(/\s+/g, " ");
      if (s.includes("sum(p.piece_length)")) {
        const onlyLive = s.includes("s.state IN ('open', 'finishing')");
        const mine = pieces.filter((x) => sessions[x.session].owner === p[0] && (!onlyLive || ["open", "finishing"].includes(sessions[x.session].state ?? "open"))).reduce((a, x) => a + x.length, 0);
        return Promise.resolve([{ n: String(storedOverride ? storedOverride() : mine) }]) as never;
      }
      if (s.includes("FROM public.upload_sessions s WHERE s.id")) {
        const id = String(p[0]);
        return Promise.resolve(sessions[id] && sessions[id].owner === p[1] ? [rowOf(id)] : []) as never;
      }
      if (s.includes("FROM public.upload_session_pieces WHERE")) {
        return Promise.resolve(pieces.filter((x) => x.session === p[0]).map((x) => ({ o: String(x.offset), l: String(x.length) }))) as never;
      }
      if (s.startsWith("INSERT INTO public.upload_session_pieces")) {
        pieces.push({ session: String(p[0]), offset: Number(p[1]), length: Number(p[2]) });
        return Promise.resolve([]) as never;
      }
      if (s.startsWith("UPDATE public.upload_sessions s SET updated_at")) return Promise.resolve([rowOf(String(p[0]))]) as never;
      return Promise.resolve([]) as never;
    },
    tx: (fn) => fn(db),
  };
  return { db, pieces };
}
async function rig(sessions: Sessions, env: Record<string, string> = {}, storedOverride?: () => number) {
  const dir = await Deno.makeTempDir();
  const limits = uploadLimits((k) => env[k] ?? (k === "UPLOAD_DIR" ? dir : undefined));
  const f = fakeDb(sessions, storedOverride);
  const store = uploadStore(dir);
  const s = uploadSessions({
    db: f.db, store, limits,
    intake: {
      target: () => Promise.resolve({ refineryId: null, docPath: null }), fileType: () => ({ type: "pdf" }),
      insertJob: () => Promise.resolve({ id: "j", status: "queued" }), run: () => {},
    },
  });
  const tmpFiles = async (): Promise<string[]> => {
    const out: string[] = [];
    try {
      for await (const e of Deno.readDir(dir)) {
        if (e.isDirectory) for await (const g of Deno.readDir(`${dir}/${e.name}`)) if (g.name.startsWith("t-")) out.push(`${e.name}/${g.name}`);
      }
    } catch { /* none */ }
    return out;
  };
  return { s, dir, store, pieces: f.pieces, db: f.db, tmpFiles, close: () => Deno.remove(dir, { recursive: true }).catch(() => {}) };
}
// a body the test feeds by hand: push bytes, end it, or make it fail
function gate() {
  let c!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({ start(x) { c = x; } });
  return { stream, push: (n: number) => c.enqueue(new Uint8Array(n)), end: () => c.close(), fail: () => c.error(new Error("connection reset")) };
}
const whole = (n: number) => new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new Uint8Array(n)); c.close(); } });
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
const SA = "5e1d0c00-0000-4000-8000-00000000000a", SB = "5e1d0c00-0000-4000-8000-00000000000b", SC = "5e1d0c00-0000-4000-8000-00000000000c";
const refusal = async (p: Promise<unknown>) => {
  try { await p; } catch (e) { return e as UploadRefused; }
  throw new Error("expected a refusal");
};

Deno.test("I1: pieces beyond the per-session limit are refused 409 before any temp file is written", opts, async () => {
  const r = await rig({ [SA]: { owner: "bob", size: 100 * MB } }, { UPLOAD_MAX_INFLIGHT_SESSION: "2", UPLOAD_MAX_INFLIGHT_PERSON: "9" });
  try {
    const a = gate(), b = gate();
    const pa = r.s.piece(who("bob"), SA, "0", undefined, a.stream), pb = r.s.piece(who("bob"), SA, String(16 * MB), undefined, b.stream);
    a.push(10); b.push(10); await tick();
    assertEquals((await r.tmpFiles()).length, 2);
    const e = await refusal(r.s.piece(who("bob"), SA, String(32 * MB), undefined, whole(1000)));
    assertEquals(e.status, 409);
    assert(e.message.includes("a piece is arriving already"), e.message);
    assertEquals((await r.tmpFiles()).length, 2, "the refused piece wrote nothing");
    a.end(); b.end(); await pa; await pb;
    assertEquals((await r.tmpFiles()).length, 0);
    await r.s.piece(who("bob"), SA, String(32 * MB), undefined, whole(1000)); // the slots are free again
  } finally { await r.close(); }
});

Deno.test("I1: the per-person limit counts across sessions; another person is not affected", opts, async () => {
  const r = await rig({ [SA]: { owner: "bob", size: 100 * MB }, [SB]: { owner: "bob", size: 100 * MB }, [SC]: { owner: "eve", size: 100 * MB } },
    { UPLOAD_MAX_INFLIGHT_SESSION: "2", UPLOAD_MAX_INFLIGHT_PERSON: "3" });
  try {
    const g = [gate(), gate(), gate()];
    const ps = [
      r.s.piece(who("bob"), SA, "0", undefined, g[0].stream), r.s.piece(who("bob"), SA, String(16 * MB), undefined, g[1].stream),
      r.s.piece(who("bob"), SB, "0", undefined, g[2].stream),
    ];
    g.forEach((x) => x.push(5)); await tick();
    const e = await refusal(r.s.piece(who("bob"), SB, String(16 * MB), undefined, whole(1000)));
    assertEquals(e.status, 409);
    assertEquals((await r.tmpFiles()).length, 3);
    const eve = gate(); const pe = r.s.piece(who("eve"), SC, "0", undefined, eve.stream);
    eve.push(5); await tick(); assertEquals((await r.tmpFiles()).length, 4);
    g.forEach((x) => x.end()); eve.end(); await Promise.all([...ps, pe]);
    assertEquals((await r.tmpFiles()).length, 0);
  } finally { await r.close(); }
});

Deno.test("I2: a stalled piece is cut off at the deadline; its temp file is gone and its slot is free", opts, async () => {
  const r = await rig({ [SA]: { owner: "bob", size: 100 * MB } }, { UPLOAD_PIECE_READ_MS: "150", UPLOAD_MAX_INFLIGHT_SESSION: "1", UPLOAD_MAX_INFLIGHT_PERSON: "1" });
  try {
    const stalled = gate();
    const p = r.s.piece(who("bob"), SA, "0", undefined, stalled.stream);
    stalled.push(1000); await tick(50);
    assertEquals((await r.tmpFiles()).length, 1);
    const t0 = performance.now();
    const e = await refusal(Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error("the stalled piece was not cut off")), 3000))]));
    assert(performance.now() - t0 < 2000, "cut off near the deadline");
    assertEquals(e.status, 400);
    assert(e.message.includes("did not arrive within"), e.message);
    assertEquals(await r.tmpFiles(), []);
    await r.s.piece(who("bob"), SA, "0", undefined, whole(2000)); // the one slot was released
  } finally { await r.close(); }
});

Deno.test("I3: stored plus arriving bytes never pass the quota plus one piece cap", opts, async () => {
  // the quota is 20 MB and 20 MB are stored; one 16 MB piece may arrive (cap 36), a second may not
  const r = await rig({ [SA]: { owner: "bob", size: 100 * MB } },
    { UPLOAD_MAX_UNFINISHED_BYTES: String(20 * MB), UPLOAD_MAX_PIECE_BYTES: String(16 * MB), UPLOAD_MAX_INFLIGHT_SESSION: "4", UPLOAD_MAX_INFLIGHT_PERSON: "4" },
    () => 20 * MB);
  try {
    const a = gate();
    const pa = r.s.piece(who("bob"), SA, String(60 * MB), undefined, a.stream);
    a.push(1000); await tick();
    const e = await refusal(r.s.piece(who("bob"), SA, String(80 * MB), undefined, whole(1000)));
    assertEquals(e.status, 409);
    assertEquals((await r.tmpFiles()).length, 1);
    a.end(); await pa;
  } finally { await r.close(); }
});

Deno.test("I4: an aborted request leaves no temp file and holds no slot", opts, async () => {
  const r = await rig({ [SA]: { owner: "bob", size: 100 * MB } }, { UPLOAD_MAX_INFLIGHT_SESSION: "1", UPLOAD_MAX_INFLIGHT_PERSON: "1" });
  try {
    for (let i = 0; i < 3; i++) { // three aborts in a row: a leaked slot would refuse the second
      const g = gate();
      const p = r.s.piece(who("bob"), SA, "0", undefined, g.stream);
      g.push(500); await tick(); g.fail();
      const e = await refusal(p);
      assertEquals(e.status, 400);
      assertEquals(await r.tmpFiles(), []);
    }
    const e = await refusal(r.s.piece(who("bob"), SA, "0", undefined, whole(0))); // an empty piece: refused AFTER the read
    assertEquals(e.status, 400);
    const big = await refusal(r.s.piece(who("bob"), SA, "0", undefined, new ReadableStream({ pull(c) { c.enqueue(new Uint8Array(MB)); } }))); // too large
    assertEquals(big.status, 413);
    assertEquals(await r.tmpFiles(), []);
    await r.s.piece(who("bob"), SA, "0", undefined, whole(2000));
  } finally { await r.close(); }
});

Deno.test("I5: a normal resumable upload is unchanged (sequential pieces, a resend, an overlap 409)", opts, async () => {
  const r = await rig({ [SA]: { owner: "bob", size: 3 * MB } });
  try {
    const a = await r.s.piece(who("bob"), SA, "0", String(MB), whole(MB));
    assertEquals(a.received, MB);
    const b = await r.s.piece(who("bob"), SA, String(MB), String(MB), whole(MB));
    assertEquals(b.received, 2 * MB);
    const again = await r.s.piece(who("bob"), SA, "0", String(MB), whole(MB)); // the same piece: a resend
    assertEquals(again.received, 2 * MB);
    const e = await refusal(r.s.piece(who("bob"), SA, String(MB / 2), String(MB), whole(MB)));
    assertEquals(e.status, 409);
    assert(e.message.includes("overlaps"), e.message);
    assertEquals(await r.tmpFiles(), []);
    assertEquals(r.pieces.length, 2);
  } finally { await r.close(); }
});

Deno.test("I6 (review B2): the piece rows of a FAILED upload do not count against the in-flight quota check", opts, async () => {
  // the quota is 20 MB; bob has a failed 400 MB upload whose piece rows are still there (the files are gone); a new upload's piece must pass
  const FAILED = "5e1d0c00-0000-4000-8000-0000000000f1";
  const r = await rig({ [SA]: { owner: "bob", size: 100 * MB }, [FAILED]: { owner: "bob", size: 400 * MB, state: "failed" } },
    { UPLOAD_MAX_UNFINISHED_BYTES: String(20 * MB), UPLOAD_MAX_PIECE_BYTES: String(16 * MB) });
  try {
    for (let k = 0; k < 25; k++) r.pieces.push({ session: FAILED, offset: k * 16 * MB, length: 16 * MB });
    const v = await r.s.piece(who("bob"), SA, "0", String(MB), whole(MB));
    assertEquals(v.received, MB);
    // and a LIVE upload's rows still count: 20 MB stored in an open session leaves room for one more piece only
    const r2 = await rig({ [SA]: { owner: "bob", size: 100 * MB }, [SB]: { owner: "bob", size: 100 * MB } },
      { UPLOAD_MAX_UNFINISHED_BYTES: String(20 * MB), UPLOAD_MAX_PIECE_BYTES: String(16 * MB), UPLOAD_MAX_INFLIGHT_SESSION: "4", UPLOAD_MAX_INFLIGHT_PERSON: "4" });
    try {
      r2.pieces.push({ session: SB, offset: 0, length: 20 * MB });
      const g = gate();
      const p1 = r2.s.piece(who("bob"), SA, "0", undefined, g.stream);
      g.push(100); await tick();
      const e = await refusal(r2.s.piece(who("bob"), SA, String(16 * MB), undefined, whole(100)));
      assertEquals(e.status, 409);
      g.end(); await p1;
    } finally { await r2.close(); }
  } finally { await r.close(); }
});
