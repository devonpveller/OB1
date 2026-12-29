// deno test --allow-read src/db/outcome_test.ts - rw-db-query-timeout, review 1: callers that undo their other half must not do it when the database's answer is
// UNKNOWN (a time-out, a dropped connection). O1 the one helper; O2 the note save (B1); O3 the seed (B2); O4 the export job and the repeated send (follow-up 1);
// O5 the places that must ask the helper (source text, so a new caller that undoes on any error is seen).
import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1";
import { PostgresError } from "postgres";
import { DbTimeoutError } from "./errors.ts";
import { isOutcomeUnknown, OUTCOME_UNKNOWN_TEXT } from "./outcome.ts";
import {
  StructuredNoteRefused,
  writeGuardedStructuredNote,
} from "../util/structured-note-check.ts";
import { DocError } from "../documents/repo.ts";
import { settleFailedSeed } from "../documents/seed.ts";
import { twice } from "../textcheck/start.ts";
import { Hono } from "hono";
import { internalError } from "../middleware/errors.ts";
import { publicError } from "../util/public-error.ts";

const pgError = (severity: string, code: string, message = "x") =>
  new PostgresError({ severity, code, message } as never);

Deno.test("O1: what is unknown and what is certain", () => {
  assert(isOutcomeUnknown(new DbTimeoutError(10_000, null)), "a time-out");
  assert(
    isOutcomeUnknown(pgError("FATAL", "57P01")),
    "the server closed the session (admin shutdown)",
  );
  assert(isOutcomeUnknown(pgError("PANIC", "57P02")), "the server crashed");
  assert(isOutcomeUnknown(new Deno.errors.ConnectionReset("x")), "a reset socket");
  assert(isOutcomeUnknown(new Deno.errors.BrokenPipe("x")), "a broken pipe");
  assert(
    isOutcomeUnknown(new Deno.errors.UnexpectedEof("x")),
    "the stream ended in the middle of the answer",
  );
  assert(
    isOutcomeUnknown(
      Object.assign(new Error("Connection terminated"), { name: "ConnectionError" }),
    ),
    "the driver's own connection error",
  );
  // answered: certain
  assert(!isOutcomeUnknown(pgError("ERROR", "42501")), "the guard's refusal is an answer");
  assert(
    !isOutcomeUnknown(pgError("ERROR", "57014")),
    "the SERVER ended it: rolled back for certain",
  );
  assert(!isOutcomeUnknown(pgError("ERROR", "23505")), "a unique violation");
  // not the driver's: certain
  assert(!isOutcomeUnknown(new TypeError("x")));
  assert(
    !isOutcomeUnknown(new Error("connection reset")),
    "a plain error is not a lost connection (the name decides, not the words)",
  );
  assert(
    !isOutcomeUnknown(null) && !isOutcomeUnknown(undefined) && !isOutcomeUnknown("DbTimeoutError"),
  );
});

// The words themselves (review 2, tester's Y11): every other test compares with the constant, so a change of the constant alone would pass. The operator approved exactly these;
// workbench-app/src/lib/lost-answer.ts LOST_UNSURE holds the same words for the page.
Deno.test("O1b: the sentence is the approved one, word for word", () => {
  assertEquals(
    OUTCOME_UNKNOWN_TEXT,
    "The answer did not come back, so this may or may not have been saved. Reload the page to see what is saved.",
  );
});

// A scripted store: the vault file and the row, as the guarded sequence leaves them
function harness(rowErr: unknown, before: string | null = null) {
  const st = { file: before, row: false, calls: [] as string[] };
  return {
    st,
    run: () =>
      writeGuardedStructuredNote({
        views: [{ slug: "s", title: "t", body: "b" }],
        ask: () => Promise.resolve(false),
        askAtWrite: () => Promise.resolve(false),
        writeFile: () => {
          st.calls.push("file");
          st.file = "NEW";
          return Promise.resolve();
        },
        writeRow: () => {
          st.calls.push("row");
          return rowErr ? Promise.reject(rowErr) : Promise.resolve();
        },
        undoFile: () => {
          st.calls.push("undo");
          st.file = before;
          return Promise.resolve();
        },
      }),
  };
}

Deno.test("O2 (B1): a row write the database did not answer KEEPS the file and says the outcome is unknown; an answered refusal still takes it out", async () => {
  for (
    const err of [
      new DbTimeoutError(10_000, null),
      new Deno.errors.ConnectionReset("x"),
      pgError("FATAL", "57P01"),
    ]
  ) {
    const h = harness(err, "OLD");
    const e = await assertRejects(() => h.run(), StructuredNoteRefused);
    assertEquals([e.status, e.message], [503, OUTCOME_UNKNOWN_TEXT]);
    assertEquals(
      [h.st.file, h.st.calls],
      ["NEW", ["file", "row"]],
      "the new text stays, nothing is undone",
    );
    assert(!/nothing was saved/i.test(e.message));
  }
  for (
    const err of [
      pgError("ERROR", "42501", "new row violates row-level security policy"),
      pgError("ERROR", "57014"),
      new Error("boom"),
    ]
  ) {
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
  const steps = {
    del: (p: string) => {
      log.push("del " + p);
      return Promise.resolve();
    },
    commit: (p: string) => {
      log.push("commit " + p);
      return Promise.resolve();
    },
  };
  const e = await assertRejects(
    () =>
      settleFailedSeed(
        new DbTimeoutError(10_000, "lock"),
        { path: "documents/a/x.md" },
        "n",
        steps,
      ),
    DocError,
  );
  assertEquals([(e as DocError).status, e.message, log], [503, OUTCOME_UNKNOWN_TEXT, []]);
  const boom = new Error("boom");
  const e2 = await assertRejects(() =>
    settleFailedSeed(boom, { path: "documents/a/x.md" }, "n", steps)
  );
  assertEquals([e2, log], [boom, ["del documents/a/x.md", "commit documents/a/x.md"]]);
  log.length = 0;
  await assertRejects(() => settleFailedSeed(boom, {}, "n", steps)); // no file was made yet: nothing to take out
  assertEquals(log, []);
});

// twice() is the "a write that must follow an accepted start" (documents/refinery.ts queueResearch x2, contracts/repo/gaps.ts researchGaps): each of the three writes is the same when
// done again (INSERT ... ON CONFLICT (job_id) DO NOTHING; UPDATE research_jobs SET refinery_id ... AND refinery_id IS NULL; UPDATE document_gaps SET job_id ... AND job_id IS NULL).
// So a LOST CONNECTION (a database restart: the first send never reached it) is recovered by the second send; only a DbTimeoutError (the hold) is not sent again, as before round 7 (review 1 test 5, D1).
Deno.test("O4: a DbTimeoutError is not sent a second time; a lost connection (a database restart) and an answered failure are", async () => {
  let n = 0;
  await assertRejects(() =>
    twice(() => {
      n++;
      return Promise.reject(new DbTimeoutError(10_000, null));
    }), DbTimeoutError);
  assertEquals(n, 1, "no second send after a time-out");
  n = 0;
  for (
    const lost of [
      new Deno.errors.BrokenPipe("x"),
      Object.assign(new Error("Connection terminated"), { name: "ConnectionError" }),
      pgError("FATAL", "57P01"),
    ]
  ) {
    n = 0;
    assertEquals(
      await twice(() => (++n === 1 ? Promise.reject(lost) : Promise.resolve("recovered"))),
      "recovered",
    );
    assertEquals(n, 2, "the second send recovers after a lost connection");
  }
  n = 0;
  assertEquals(
    await twice(() => (++n === 1 ? Promise.reject(new Error("boom")) : Promise.resolve("ok"))),
    "ok",
  );
  assertEquals(n, 2);
});

const read = async (rel: string) =>
  (await Deno.readTextFile(new URL(rel, import.meta.url))).replace(/\r\n/g, "\n");

Deno.test("O5: the guards that keep a landed job landed, and the callers that ask the helper", async () => {
  const jobs = await read("../data_export/jobs.ts");
  assert(
    /SET state = 'failed', problem = \$3 WHERE id = \$1 AND owner_sub = \$2 AND state <> 'ready'/
      .test(jobs),
    "an export that became ready is never set failed (the sweep looks for ready)",
  );
  assert(
    /UPDATE public\.import_jobs SET status = 'failed', error = CASE WHEN .* THEN \$3 ELSE \$2 END WHERE id = \$1::uuid AND status NOT IN \('cancelled', 'done', 'held'\)/
      .test(await read("../batch/runner.ts")),
  );
  assert(
    (await read("../repositories/import.ts")).includes(
      "status NOT IN ('cancelled', 'done', 'held')",
    ),
  );
  const intake = await read("../intake/pipeline.ts");
  assertEquals((intake.match(/status NOT IN \('cancelled', 'done', 'held'\)/g) ?? []).length, 2);
  for (
    const f of [
      "../batch/runner.ts",
      "../documents/seed.ts",
      "../util/structured-note-check.ts",
      "../intake/pipeline.ts",
      "../routes/import.ts",
      "../util/public-error.ts",
      "../middleware/errors.ts",
    ]
  ) {
    assert((await read(f)).includes("isOutcomeUnknown("), `${f} asks the helper`);
  }
});

// O6 (review 1, test 5 D2): the class is closed in ONE place. A route that WRITES hands its method to publicError; an unknown outcome is rethrown to the app's handler
// (middleware/errors.ts), which answers 503 with the approved sentence. A GET/HEAD, and a caller that gives no method (export/exporter.ts), keeps the route's own text.
function miniApp(err: unknown) {
  const app = new Hono();
  const route = (c: import("hono").Context) =>
    c.json({ error: publicError(err, "the thing could not be done", "t", c.req.method) }, 400);
  const throwing = () => {
    throw err;
  };
  app.post("/caught", async (c) => {
    try {
      await Promise.reject(err);
      return c.json({});
    } catch {
      return route(c);
    }
  });
  app.put("/caught", async (c) => {
    try {
      await Promise.reject(err);
      return c.json({});
    } catch {
      return route(c);
    }
  });
  app.delete("/caught", async (c) => {
    try {
      await Promise.reject(err);
      return c.json({});
    } catch {
      return route(c);
    }
  });
  app.get("/caught", async (c) => {
    try {
      await Promise.reject(err);
      return c.json({});
    } catch {
      return route(c);
    }
  });
  app.post("/uncaught", () => throwing());
  app.get("/uncaught", () => throwing());
  app.onError(internalError);
  return app;
}
const call = async (app: Hono, method: string, path: string) => {
  const keep = console.error;
  console.error = () => {};
  try {
    const r = await app.request(path, { method });
    return [r.status, (await r.json()).error as string] as const;
  } finally {
    console.error = keep;
  }
};

Deno.test("O6: a write's unknown outcome is 503 with the sentence, whatever the verb; a GET keeps the route's text", async () => {
  for (
    const err of [
      new DbTimeoutError(10_000, null),
      new Deno.errors.ConnectionReset("x"),
      pgError("FATAL", "57P01"),
    ]
  ) {
    const app = miniApp(err);
    for (const m of ["POST", "PUT", "DELETE"]) {
      assertEquals(
        await call(app, m, "/caught"),
        [503, OUTCOME_UNKNOWN_TEXT],
        `${m} caught by a route's publicError`,
      );
    }
    assertEquals(
      await call(app, "GET", "/caught"),
      [400, "the thing could not be done"],
      "a GET never says 'may or may not have been saved'",
    );
    assertEquals(
      await call(app, "POST", "/uncaught"),
      [503, OUTCOME_UNKNOWN_TEXT],
      "a write nobody caught: the handler",
    );
    assertEquals(
      await call(app, "GET", "/uncaught"),
      [500, "internal"],
      "a GET nobody caught: as before",
    );
    // HEAD is a read too (review 2, tester's Y3): publicError gives the route's text, the handler answers 500; a HEAD answer has no body to compare
    const keepLog = console.error;
    console.error = () => {};
    try {
      assertEquals(publicError(err, "the thing could not be done", "t", "HEAD"), "the thing could not be done");
      assertEquals((await app.request("/uncaught", { method: "HEAD" })).status, 500, "a HEAD nobody caught");
    } finally {
      console.error = keepLog;
    }
  }
  // an answered failure is as before, on every verb
  const certain = miniApp(new Error("boom"));
  for (const m of ["POST", "PUT", "DELETE", "GET"]) {
    assertEquals(await call(certain, m, "/caught"), [400, "the thing could not be done"]);
  }
  assertEquals(await call(certain, "POST", "/uncaught"), [500, "internal"]);
  // the export's own caller gives no method: the fixed text, never a throw out of its own json()
  const keep = console.error;
  console.error = () => {};
  try {
    assertEquals(
      publicError(new DbTimeoutError(10_000, null), "not a valid note path", "export"),
      "not a valid note path",
    );
  } finally {
    console.error = keep;
  }
});

Deno.test("O6: every mutating route catch that uses publicError hands over its method (sources refetch and replace-from-upload, the notes routes)", async () => {
  const dir = new URL("../routes/", import.meta.url);
  const CR = String.fromCharCode(13), LF = String.fromCharCode(10);
  const norm = (s: string) => s.split(CR + LF).join(LF);
  let seen = 0;
  for await (const f of Deno.readDir(dir)) {
    if (!f.name.endsWith(".ts") || f.name.endsWith("_test.ts")) continue;
    const text = norm(await Deno.readTextFile(new URL(f.name, dir)));
    for (const line of text.split(LF)) {
      const at = line.indexOf("publicError(e, ");
      if (at < 0) continue;
      seen++;
      assert(
        line.includes(", c.req.method)"),
        `routes/${f.name}: ${line.trim()} does not hand over c.req.method`,
      );
    }
  }
  assert(seen >= 20, `the scan found ${seen} publicError calls`);
  const s = norm(await Deno.readTextFile(new URL("../routes/sources.ts", import.meta.url)));
  assert(s.includes('"the source could not be re-fetched", "sources", c.req.method)'));
  assert(s.includes('"the upload could not be extracted or saved", "sources", c.req.method)'));
  assert(!s.includes("isOutcomeUnknown"), "no route-level special case: the central line does it");
});
