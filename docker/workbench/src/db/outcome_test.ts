// deno test --allow-read src/db/outcome_test.ts - rw-db-query-timeout, review 1: callers that undo their other half must not do it when the database's answer is
// UNKNOWN (a time-out, a dropped connection). O1 the one helper; O2 the note save (B1); O3 the seed (B2); O4 the export job and the repeated send (follow-up 1);
// O5 the places that must ask the helper (source text, so a new caller that undoes on any error is seen).
import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1";
import { PostgresError } from "postgres";
import { DbTimeoutError } from "./errors.ts";
import { isOutcomeUnknown, OUTCOME_UNKNOWN_TEXT } from "./outcome.ts";
import { StructuredNoteRefused, writeGuardedStructuredNote } from "../util/structured-note-check.ts";
import { DocError } from "../documents/repo.ts";
import { settleFailedSeed } from "../documents/seed.ts";
import { twice } from "../textcheck/start.ts";

const pgError = (severity: string, code: string, message = "x") => new PostgresError({ severity, code, message } as never);

Deno.test("O1: what is unknown and what is certain", () => {
  assert(isOutcomeUnknown(new DbTimeoutError(10_000, null)), "a time-out");
  assert(isOutcomeUnknown(pgError("FATAL", "57P01")), "the server closed the session (admin shutdown)");
  assert(isOutcomeUnknown(pgError("PANIC", "57P02")), "the server crashed");
  assert(isOutcomeUnknown(new Deno.errors.ConnectionReset("x")), "a reset socket");
  assert(isOutcomeUnknown(new Deno.errors.BrokenPipe("x")), "a broken pipe");
  assert(isOutcomeUnknown(new Deno.errors.UnexpectedEof("x")), "the stream ended in the middle of the answer");
  assert(isOutcomeUnknown(Object.assign(new Error("Connection terminated"), { name: "ConnectionError" })), "the driver's own connection error");
  // answered: certain
  assert(!isOutcomeUnknown(pgError("ERROR", "42501")), "the guard's refusal is an answer");
  assert(!isOutcomeUnknown(pgError("ERROR", "57014")), "the SERVER ended it: rolled back for certain");
  assert(!isOutcomeUnknown(pgError("ERROR", "23505")), "a unique violation");
  // not the driver's: certain
  assert(!isOutcomeUnknown(new TypeError("x")));
  assert(!isOutcomeUnknown(new Error("connection reset")), "a plain error is not a lost connection (the name decides, not the words)");
  assert(!isOutcomeUnknown(null) && !isOutcomeUnknown(undefined) && !isOutcomeUnknown("DbTimeoutError"));
});

// A scripted store: the vault file and the row, as the guarded sequence leaves them
function harness(rowErr: unknown, before: string | null = null) {
  const st = { file: before, row: false, calls: [] as string[] };
  return {
    st,
    run: () =>
      writeGuardedStructuredNote({
        views: [{ slug: "s", title: "t", body: "b" }],
        ask: () => Promise.resolve(false), askAtWrite: () => Promise.resolve(false),
        writeFile: () => { st.calls.push("file"); st.file = "NEW"; return Promise.resolve(); },
        writeRow: () => { st.calls.push("row"); return rowErr ? Promise.reject(rowErr) : Promise.resolve(); },
        undoFile: () => { st.calls.push("undo"); st.file = before; return Promise.resolve(); },
      }),
  };
}

Deno.test("O2 (B1): a row write the database did not answer KEEPS the file and says the outcome is unknown; an answered refusal still takes it out", async () => {
  for (const err of [new DbTimeoutError(10_000, null), new Deno.errors.ConnectionReset("x"), pgError("FATAL", "57P01")]) {
    const h = harness(err, "OLD");
    const e = await assertRejects(() => h.run(), StructuredNoteRefused);
    assertEquals([e.status, e.message], [503, OUTCOME_UNKNOWN_TEXT]);
    assertEquals([h.st.file, h.st.calls], ["NEW", ["file", "row"]], "the new text stays, nothing is undone");
    assert(!/nothing was saved/i.test(e.message));
  }
  for (const err of [pgError("ERROR", "42501", "new row violates row-level security policy"), pgError("ERROR", "57014"), new Error("boom")]) {
    const h = harness(err, "OLD");
    const e = await assertRejects(() => h.run(), StructuredNoteRefused);
    assertEquals(h.st.file, "OLD", "an answered failure puts the previous text back");
    assertEquals(h.st.calls, ["file", "row", "undo"]);
    assert([422, 503].includes(e.status));
  }
  const ok = harness(null);
  await ok.run();
  assertEquals(ok.st.file, "NEW");
});

Deno.test("O3 (B2): a failed seed whose transaction was not answered keeps its document; an answered failure takes it out", async () => {
  const log: string[] = [];
  const steps = { del: (p: string) => { log.push("del " + p); return Promise.resolve(); }, commit: (p: string) => { log.push("commit " + p); return Promise.resolve(); } };
  const e = await assertRejects(() => settleFailedSeed(new DbTimeoutError(10_000, "lock"), { path: "documents/a/x.md" }, "n", steps), DocError);
  assertEquals([(e as DocError).status, e.message, log], [503, OUTCOME_UNKNOWN_TEXT, []]);
  const boom = new Error("boom");
  const e2 = await assertRejects(() => settleFailedSeed(boom, { path: "documents/a/x.md" }, "n", steps));
  assertEquals([e2, log], [boom, ["del documents/a/x.md", "commit documents/a/x.md"]]);
  log.length = 0;
  await assertRejects(() => settleFailedSeed(boom, {}, "n", steps)); // no file was made yet: nothing to take out
  assertEquals(log, []);
});

Deno.test("O4: a write whose outcome is unknown is not sent a second time; an answered failure is", async () => {
  let n = 0;
  await assertRejects(() => twice(() => { n++; return Promise.reject(new DbTimeoutError(10_000, null)); }), DbTimeoutError);
  await assertRejects(() => twice(() => { n++; return Promise.reject(new Deno.errors.BrokenPipe("x")); }), Deno.errors.BrokenPipe);
  assertEquals(n, 2, "one send each");
  n = 0;
  assertEquals(await twice(() => (++n === 1 ? Promise.reject(new Error("boom")) : Promise.resolve("ok"))), "ok");
  assertEquals(n, 2);
});

const read = async (rel: string) => (await Deno.readTextFile(new URL(rel, import.meta.url))).replace(/\r\n/g, "\n");

Deno.test("O5: the guards that keep a landed job landed, and the callers that ask the helper", async () => {
  const jobs = await read("../data_export/jobs.ts");
  assert(/SET state = 'failed', problem = \$3 WHERE id = \$1 AND owner_sub = \$2 AND state <> 'ready'/.test(jobs), "an export that became ready is never set failed (the sweep looks for ready)");
  assert(/UPDATE public\.import_jobs SET status = 'failed', error = \$2 WHERE id = \$1::uuid AND status NOT IN \('cancelled', 'done'\)/.test(await read("../batch/runner.ts")));
  assert((await read("../repositories/import.ts")).includes("status NOT IN ('cancelled', 'done', 'held')"));
  const intake = await read("../intake/pipeline.ts");
  assertEquals((intake.match(/status NOT IN \('cancelled', 'done', 'held'\)/g) ?? []).length, 2);
  for (const f of ["../batch/runner.ts", "../documents/seed.ts", "../util/structured-note-check.ts", "../intake/pipeline.ts", "../routes/import.ts", "../routes/sources.ts", "../textcheck/start.ts"]) {
    assert((await read(f)).includes("isOutcomeUnknown("), `${f} asks the helper`);
  }
});
