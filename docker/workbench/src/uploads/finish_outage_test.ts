// deno test -A src/uploads/finish_outage_test.ts - rw-upload-pool-reconnect: a finish cut by an outage does not leave its session 'finishing' for good.
// Over a scripted in-memory Db (a small state machine of ONE upload_sessions row) and a fake store. The lab (contract-test/upload-lab-phase.ps1, U6) does the same on a
// real database.
//   F1  the join fails and the database is away: the write that reopens the session is OWED and lands once the database is back; the person can finish again
//   F2  the add cannot be made and the database is away: the write that fails the session lands later, and the file is removed then
//   F3  a repair never touches a session that moved on (another state, or a job): it is guarded like the write it replaces
//   F4  nothing is written twice and nothing is tried beyond the give-up time
import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1";
import type { Db } from "../contracts/db.ts";
import type { Identity } from "../middleware/identity.ts";
import { uploadLimits } from "./limits.ts";
import { Sha256 } from "./sha256.ts";
import { UploadRefused, uploadSessions } from "./sessions.ts";

const opts = { sanitizeOps: false, sanitizeResources: false };
const who: Identity = { sub: "bob", actor: "bob", name: "bob", key: "k-bob", kind: "user", admin: false, impersonating: null };
const ID = "5e1d0c00-0000-4000-8000-000000000001";
const DATA = new Uint8Array(100).fill(7);
const SHA = new Sha256().update(DATA).hex();

function rig(over: { assembleFails?: boolean; insertFails?: boolean; giveUpMs?: number } = {}) {
  const st = { state: "open", job_id: null as string | null, reason: null as string | null, down: false, writes: [] as string[], removed: 0, tries: 0, assembled: false, assembleFails: over.assembleFails ?? false };
  const row = () => ({ id: ID, filename: "f.pdf", size: "100", sha256: SHA, state: st.state, reason: st.reason, job_id: st.job_id, created_at: new Date(), updated_at: new Date() });
  const away = () => new Error("database pool: connect did not answer within 10000 ms");
  const q = async (sql: string, _args: unknown[] = []): Promise<unknown[]> => {
    st.tries++;
    if (st.down) throw away();
    if (sql.includes("FROM public.upload_session_pieces")) return [{ o: "0", l: "100" }];
    if (sql.includes("FROM public.upload_sessions s WHERE s.id")) return [row()];
    if (sql.includes("SET state = 'finishing'")) { st.state = "finishing"; st.writes.push("claim"); return [{ id: ID }]; }
    if (sql.includes("SET state = 'open'")) {
      st.writes.push("reopen");
      // the statement's own guard decides, as the database would: only a statement that carries `state = 'finishing'` and `job_id IS NULL` is held back from a session that moved on
      const guarded = sql.includes("AND state = 'finishing'") && sql.includes("job_id IS NULL");
      if (!guarded || (st.state === "finishing" && !st.job_id)) st.state = "open";
      return [];
    }
    if (sql.includes("SET state = 'failed'")) {
      st.writes.push("fail");
      if (sql.includes("state = 'finishing'") && st.state !== "finishing") return [];
      st.state = "failed"; st.reason = String(_args[1]); return [{ id: ID }];
    }
    if (sql.includes("SET state = 'done'")) { st.state = "done"; st.job_id = "11111111-1111-4111-8111-111111111111"; st.writes.push("done"); return [row()]; }
    return [];
  };
  const db: Db = { query: q as Db["query"], tx: async (fn) => await fn(db) };
  const store = {
    head: async () => DATA.slice(0, 20),
    assemble: async () => {
      if (st.assembleFails) { st.down = true; throw new Error("the join failed: the database went away"); } // the outage starts while the file is joined
      st.assembled = true;
      return { bytes: 100, sha256: SHA, damaged: null };
    },
    remove: async () => { st.removed++; return 0; },
  };
  const ran: string[] = [];
  const s = uploadSessions({
    db, store: store as never, limits: uploadLimits(() => undefined), repairEveryMs: 5, repairGiveUpMs: over.giveUpMs ?? 5000,
    intake: {
      target: () => Promise.resolve({ refineryId: null, docPath: null }),
      fileType: () => ({ type: "pdf" }),
      insertJob: async () => {
        if (over.insertFails) { st.down = true; throw away(); } // the outage starts while the add is written
        return { id: "11111111-1111-4111-8111-111111111111", status: "queued" };
      },
      run: (id) => { ran.push(id); },
    },
  });
  return { s, st, ran };
}

Deno.test({ name: "F1: the join fails and the database is away: the session is reopened once the database is back, and the person can finish it again", ...opts, fn: async () => {
  const r = rig({ assembleFails: true });
  await assertRejects(() => r.s.finish(who, ID, {}), Error, "the join failed");
  assertEquals(r.st.state, "finishing", "the write that reopens it could not be made while the database was away");
  await new Promise((res) => setTimeout(res, 40)); // still away: the write is tried again and fails again
  assertEquals(r.st.state, "finishing");
  r.st.down = false; // the database is back
  r.st.assembleFails = false;
  await r.s.repairsDone();
  assertEquals(r.st.state, "open", "the owed write landed");
  assertEquals(r.st.writes.filter((w) => w === "reopen").length, 1, "written once");
  // and the person's next finish is not refused as "being finished already"
  const again = await r.s.finish(who, ID, {});
  assertEquals(again.created, true);
  assertEquals(r.st.state, "done");
  assertEquals(r.ran.length, 1, "one add job");
} });

Deno.test({ name: "F2: the add cannot be made and the database is away: the session is failed once the database is back, and its file removed then", ...opts, fn: async () => {
  const r = rig({ insertFails: true });
  const e = await assertRejects(() => r.s.finish(who, ID, {}), Error, "database pool");
  assert(!(e instanceof UploadRefused));
  assertEquals(r.st.state, "finishing");
  assertEquals(r.st.removed, 0);
  r.st.down = false;
  await r.s.repairsDone();
  assertEquals(r.st.state, "failed");
  assert(String(r.st.reason).includes("could not be added"), String(r.st.reason));
  assertEquals(r.st.removed, 1, "the joined file was removed when the session was failed");
  assertEquals(r.st.writes.filter((w) => w === "fail").length >= 1, true);
} });

Deno.test({ name: "F3: an owed write never touches a session that moved on", ...opts, fn: async () => {
  const r = rig({ assembleFails: true });
  await assertRejects(() => r.s.finish(who, ID, {}), Error);
  r.st.state = "open"; // something else (a restart's recovery) already reopened it ...
  r.st.job_id = null;
  r.st.down = false;
  await r.s.repairsDone();
  assertEquals(r.st.state, "open");
  const r1 = rig({ assembleFails: true });
  await assertRejects(() => r1.s.finish(who, ID, {}), Error);
  r1.st.state = "done"; r1.st.job_id = "33333333-3333-4333-8333-333333333333"; // it finished by another way meanwhile: a repair must not reopen it
  r1.st.down = false;
  await r1.s.repairsDone();
  assertEquals(r1.st.state, "done", "a finished session is not reopened");
  const r2 = rig({ insertFails: true });
  await assertRejects(() => r2.s.finish(who, ID, {}), Error);
  r2.st.state = "done"; r2.st.job_id = "22222222-2222-4222-8222-222222222222"; // ... or it finished
  r2.st.down = false;
  await r2.s.repairsDone();
  assertEquals(r2.st.state, "done", "a finished session is not failed");
  assertEquals(r2.st.removed, 0, "and its file is not removed");
} });

Deno.test({ name: "F4: an owed write is not tried beyond the give-up time, and a request that never failed owes nothing", ...opts, fn: async () => {
  const r = rig({ assembleFails: true, giveUpMs: 60 });
  await assertRejects(() => r.s.finish(who, ID, {}), Error);
  const before = r.st.tries;
  await r.s.repairsDone(); // the database never comes back: it gives up after ~60 ms
  assert(r.st.tries > before, "it was tried again");
  const at = r.st.tries;
  await new Promise((res) => setTimeout(res, 60));
  assertEquals(r.st.tries, at, "and stopped trying");
  assertEquals(r.st.state, "finishing", "a restart or the sweep clears it then");
  const ok = rig();
  await ok.s.finish(who, ID, {});
  await ok.s.repairsDone();
  assertEquals(ok.st.writes, ["claim", "done"], "a finish that works writes only its own two writes");
} });
