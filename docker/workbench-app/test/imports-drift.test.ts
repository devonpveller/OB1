// The Imports fake (e2e/imports-fake.mjs) must not drift from the real server (the docs-list tester caught that class of
// bug): this reads the server's own source and checks the constants and refusal texts the screen depends on. It runs
// in the repo checkout, where the server source is beside the app; inside the app's image build (whose context holds
// only the app) the server files are absent and these cases are skipped, the forwarder's case reads the copy the image
// carries at lib/shared.
import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ACTIVE, CANCELLABLE, KINDS, MAX_ATTEMPTS as FAKE_MAX, RETRIED_ALREADY } from "../e2e/imports-fake.mjs";
import { FILE_LIMIT_BYTES, JOBS_LIMIT, MAX_ATTEMPTS, UPLOAD_LIMIT_BYTES, UPLOAD_TUNING } from "../src/screens/imports/imports-data";
import { MB, NO_SUCH_UPLOAD, UPLOAD_LIMITS } from "../e2e/imports-fake.mjs";
import { SINGLE_REQUEST_LIMIT } from "../src/lib/uploads";

const SERVER = resolve(__dirname, "../../workbench/src/intake");
const have = existsSync(resolve(SERVER, "repo.ts"));
const src = (f: string) => readFileSync(resolve(SERVER, f), "utf8");
const setOf = (text: string, name: string) => {
  const m = text.match(new RegExp(`const ${name} = new Set\\(\\[([^\\]]*)\\]\\)`));
  return m ? [...m[1].matchAll(/"([a-z]+)"/g)].map((x) => x[1]) : null;
};

describe.skipIf(!have)("the fake matches the server's intake source", () => {
  it("the active and cancellable import states, and the queues the panel shows", () => {
    const repo = src("repo.ts");
    expect(setOf(repo, "ACTIVE_IMPORT")).toEqual(ACTIVE);
    expect(setOf(repo, "CANCELLABLE_IMPORT")).toEqual(CANCELLABLE);
    expect(repo.match(/INTAKE_KINDS = \[([^\]]*)\]/)![1].match(/"([a-z]+)"/g)!.map((s) => s.slice(1, -1))).toEqual(KINDS);
  });
  it("a job starts at attempts 1 and a retry adds one (so MAX_ATTEMPTS = 2 means Try again once)", () => {
    expect(readFileSync(resolve(__dirname, "../../init-intake-queue.sql"), "utf8")).toMatch(/attempts\s+INT NOT NULL DEFAULT 1/);
    // the retry's one write lives in repo.ts (RETRY_MOVE_SQL, bounded on attempts < MAX_ATTEMPTS); the route runs that statement
    expect(src("repo.ts")).toMatch(/RETRY_MOVE_SQL = `UPDATE public\.import_jobs SET status = 'queued', error = NULL, attempts = attempts \+ 1/);
    expect(src("repo.ts")).toMatch(/export const MAX_ATTEMPTS = 2;/);
    expect(src("routes.ts")).toContain("db.query(repo.RETRY_MOVE_SQL, [job.id, repo.MAX_ATTEMPTS])");
    expect(MAX_ATTEMPTS).toBe(2);
  });
  it("the list's per-kind limit is 200 and its default is 50 (parseLimit)", () => {
    expect(src("routes.ts")).toMatch(/parseLimit\(c\.req\.query\("limit"\), 50, 200\)/);
    expect(JOBS_LIMIT).toBe(200);
  });
  it("every refusal text the fake answers with is in the server's source", () => {
    const routes = src("routes.ts"), repo = src("repo.ts");
    for (const t of [
      "no such job", "a link or a file is required", "a link or a file, not both", "the link must be an http or https address", "a refinery or a document, not both",
      "choose the refinery it joins (a user add lands only in an existing idea refinery)", "no such refinery (an add joins one of your existing refineries)",
      "a file add is a PDF or a saved web page (a YouTube transcript is added by its link)", "the job moved on before it could be retried", "not a queue the panel shows",
    ]) expect(routes, t).toContain(t);
    expect(routes).toContain("a ${job.status} ${job.kind} job cannot be retried");
    expect(repo).toContain("a ${job.status} ${job.kind} job cannot be cancelled");
    expect(repo).toContain("cancelled by the user");
    expect(readFileSync(resolve(__dirname, "../../workbench/src/documents/repo.ts"), "utf8")).toContain('new DocError("no such document", 404)');
  });
  it("a foreign job and a missing one are the same 404 answer (getJob is owner-scoped, the route says one text)", () => {
    const routes = src("routes.ts");
    expect((routes.match(/c\.json\(\{ error: "no such job" \}, 404\)/g) ?? []).length).toBeGreaterThanOrEqual(3);
    expect(src("repo.ts")).toMatch(/MINE\("j", "\$2", "\$3"\)/);
  });
  it("the detail fields the screen reads are the ones the import read selects", () => {
    const repo = src("repo.ts");
    for (const f of ["origin", "error", "url", "filename", "content_type", "refinery_id", "doc_path", "held_source_id", "source_id", "attempts"]) expect(repo, f).toContain(`'${f}'`);
    expect(repo).toMatch(/phase: r\.status, actions: a\.actions|phase: r\.status/);
  });
});

describe.skipIf(!have)("the file limit, the retry cap and the own-inlets route are the server's", () => {
  it("the screen's up-front file limit is the intake route's own (25 MB), read from its source", () => {
    // the route's default is INTAKE_MAX_FILE_BYTES (middleware/body_limit.ts, since rw-body-size-stall)
    expect(src("routes.ts")).toMatch(/deps\.maxFileBytes \?\? INTAKE_MAX_FILE_BYTES/);
    const m = readFileSync(resolve(SERVER, "../middleware/body_limit.ts"), "utf8").match(/export const INTAKE_MAX_FILE_BYTES = (\d+) \* 1024 \* 1024/);
    expect(m).toBeTruthy();
    expect(FILE_LIMIT_BYTES).toBe(Number(m![1]) * 1024 * 1024);
    expect(src("routes.ts")).toContain("the file is larger than ${maxFile} bytes");
  });
  it("the retry cap and its reason match intake/repo.ts and the route's 409", () => {
    const repo = src("repo.ts");
    expect(Number(repo.match(/MAX_ATTEMPTS = (\d+)/)![1])).toBe(FAKE_MAX);
    expect(repo).toContain(`RETRIED_ALREADY = "${RETRIED_ALREADY}"`);
    expect(src("routes.ts")).toMatch(/attempts \?\? 1\) >= repo\.MAX_ATTEMPTS\) return c\.json\(\{ error: repo\.RETRIED_ALREADY \}, 409\)/);
  });
  it("the own-inlets route answers kind and the two stamps, as the fake does", () => {
    const base = resolve(__dirname, "../../workbench/src/contracts");
    const schema = readFileSync(resolve(base, "schemas/inlets.ts"), "utf8");
    for (const f of ["kind", "created_at", "updated_at"]) expect(schema).toContain(`${f}:`);
    expect(readFileSync(resolve(base, "routes/inlets.ts"), "utf8")).toContain("/inlets/connections");
  });
});

// rw-upload-sessions-imports: the screen's up-front limit for a file in pieces is the upload session's own, read from its source
// (workbench/src/uploads/limits.ts), not a second copy; the fake's limits and texts are the server's.
const UPLOADS = resolve(__dirname, "../../workbench/src/uploads");
const haveUploads = existsSync(resolve(UPLOADS, "limits.ts"));
describe.skipIf(!haveUploads)("the upload limit, quota and refusals are the upload session's own", () => {
  const limits = () => readFileSync(resolve(UPLOADS, "limits.ts"), "utf8");
  const sessions = () => readFileSync(resolve(UPLOADS, "sessions.ts"), "utf8");
  it("the screen's up-front limit (500 MB) is UPLOAD_MAX_FILE_BYTES's default, and the single-request limit is still the intake route's", () => {
    const m = limits().match(/maxFileBytes: num\(env\("UPLOAD_MAX_FILE_BYTES"\), (\d+) \* MB, 1\)/);
    expect(m).toBeTruthy();
    expect(UPLOAD_LIMIT_BYTES).toBe(Number(m![1]) * MB);
    expect(UPLOAD_LIMITS.max_file_bytes).toBe(UPLOAD_LIMIT_BYTES);
    const q = limits().match(/maxUnfinishedBytes: num\(env\("UPLOAD_MAX_UNFINISHED_BYTES"\), (\d+) \* MB, 1\)/);
    expect(UPLOAD_LIMITS.max_unfinished_bytes).toBe(Number(q![1]) * MB);
    expect(SINGLE_REQUEST_LIMIT).toBe(FILE_LIMIT_BYTES);
    expect(MB).toBe(1024 * 1024);
  });
  it("src/lib/sha256.ts is the server's own sha256.ts (the same algorithm, byte for byte after its three header lines)", () => {
    const ours = readFileSync(resolve(__dirname, "../src/lib/sha256.ts"), "utf8").replace(/\r\n/g, "\n");
    const theirs = readFileSync(resolve(UPLOADS, "sha256.ts"), "utf8").replace(/\r\n/g, "\n");
    expect(ours.split("\n").slice(3).join("\n")).toBe(theirs);
  });
  it("the texts the fake answers with are in the upload session's source", () => {
    const s = sessions();
    expect(s).toContain(`NO_SUCH_UPLOAD = "${NO_SUCH_UPLOAD}"`);
    for (const t of ["the file is ${size} bytes; one upload is at most ${limits.maxFileBytes} bytes", "your unfinished uploads already come to ${used} bytes; with this one they would pass your limit of ${limits.maxUnfinishedBytes} bytes: finish or cancel one first",
      "the file is not complete: ", "a piece is arriving already: wait for it to finish, then send this one again", "the piece is empty", "overlaps the piece already received at offset", "this upload is being finished already", "this upload is being finished; it can be cancelled once that ends", "this upload is finished: it is an add job now (cancel that from the queue)", "s SHA-256 as 64 hexadecimal characters", "this upload is ${r.state}: it takes no more pieces", "the joined file's sha256 is ${joined.sha256}, not the ${r.sha256} declared: a piece was not the file's; start the upload again"]) expect(s, t).toContain(t);
  });
});

// rw-upload-imports-polish FU-1: a piece may take up to the server's piece window to arrive, and the server stamps updated_at only
// after it landed: the screen's "someone is sending" window must be longer, or a healthy slow upload reads 'paused' in a second tab.
describe.skipIf(!haveUploads)("the activity window is above the server's piece window", () => {
  it("UPLOAD_TUNING.activeMs is greater than UPLOAD_PIECE_READ_MS's default", () => {
    const m = readFileSync(resolve(UPLOADS, "limits.ts"), "utf8").match(/pieceReadMs: num\(env\("UPLOAD_PIECE_READ_MS"\), ([\d_]+), \d+\)/);
    expect(m).toBeTruthy();
    expect(UPLOAD_TUNING.activeMs).toBeGreaterThan(Number(m![1].replace(/_/g, "")));
  });
});

// rwr-imports-fid: the batch routes the screen sends to, and the sentences the fake answers with, are the server's own
import { MAX_BATCH_FILES as FAKE_FILES, MAX_BATCH_LINES as FAKE_LINES, NOT_A_LINK, WHO_SEES_ASK } from "../e2e/imports-fake.mjs";
import { BATCH_TOTAL_LIMIT_BYTES, MAX_BATCH_FILES, MAX_BATCH_LINES } from "../src/screens/imports/imports-data";
const BATCH = resolve(__dirname, "../../workbench/src/batch");
describe.skipIf(!existsSync(resolve(BATCH, "service.ts")))("the fake and the screen match the server's batch source", () => {
  const read = (f: string) => readFileSync(resolve(BATCH, f), "utf8");
  it("the line and file limits, who_sees' own question, and the not-a-link reason", () => {
    expect(read("lines.ts")).toMatch(new RegExp(`MAX_BATCH_LINES = ${MAX_BATCH_LINES};`));
    expect(read("service.ts")).toMatch(new RegExp(`MAX_BATCH_FILES = ${MAX_BATCH_FILES};`));
    expect([FAKE_LINES, FAKE_FILES]).toEqual([MAX_BATCH_LINES, MAX_BATCH_FILES]);
    expect(read("repo.ts")).toContain(`WHO_SEES_ASK = "${WHO_SEES_ASK}"`);
    expect(read("lines.ts")).toContain(`notALink: "${NOT_A_LINK}"`);
  });
  it("the routes the screen posts to exist, the files route takes who_sees and `files` parts", () => {
    const route = readFileSync(resolve(__dirname, "../../workbench/src/contracts/routes/import_batch.ts"), "utf8");
    expect(route).toContain('path: `${P}/batch`');
    expect(route).toContain('path: `${P}/batch/files`');
    expect(route).toContain('path: `${P}/batch/check`');
    const fake = readFileSync(resolve(__dirname, "../e2e/imports-fake.mjs"), "utf8");
    const schema = readFileSync(resolve(__dirname, "../../workbench/src/contracts/schemas/import_batch.ts"), "utf8");
    for (const k of ["position", "outcome", "reason", "repeats", "known"]) { expect(schema).toMatch(new RegExp(`ImportBatchCheck = [\\s\\S]*?\\b${k}: z\\.`)); expect(fake).toMatch(new RegExp(`\\b${k}: `)); }
    expect(schema).toContain("skip_known: z.boolean().optional()");
    expect(route).toContain('const P = "/workbench/intake"');
    expect(route).toMatch(/form\.fields\["who_sees"\]/);
  });
  it("a job's detail carries batch_id, who_sees, the decision and the little-text count (what a row says)", () => {
    const repo = readFileSync(resolve(SERVER, "repo.ts"), "utf8");
    for (const k of ["'batch_id', COALESCE(j.batch_id, bb.id)", "'who_sees', COALESCE(bb.who_sees", "'batch_totals'", "'landed_shared', (bi.landed_kind = 'shared') IS TRUE"]) expect(repo).toContain(k);
    expect(repo).toContain("jsonb_build_object('outcome', bi.decision, 'reason_code', bi.reason_code, 'score', bi.score_value, 'floor', bi.score_floor)");
    expect(repo).toContain("'little_text_chars'");
  });
  it("many at once and an upload's finish take where it lands as refinery_id or path, with the refusals the fake gives", () => {
    const route = readFileSync(resolve(__dirname, "../../workbench/src/contracts/routes/import_batch.ts"), "utf8");
    expect(route).toContain('refinery_id: form.fields["refinery_id"], path: form.fields["path"]');
    expect(readFileSync(resolve(__dirname, "../../workbench/src/contracts/schemas/uploads.ts"), "utf8")).toMatch(/who_sees: z\.string\(\)\.optional\(\)/);
    expect(read("plan.ts")).toContain("already earlier in this paste");
    expect(readFileSync(resolve(__dirname, "../../workbench/src/documents/refinery.ts"), "utf8")).toMatch(/isTrashed\(rel\) \|\| isArchived\(rel\)[^\n]*"no such document", 404/);
  });
  it("the size of all files sent together is the server's request limit for them", () => {
    expect(readFileSync(resolve(SERVER, "../middleware/body_limit.ts"), "utf8")).toMatch(/32 \* 1024 \* 1024/);
    expect(BATCH_TOTAL_LIMIT_BYTES).toBe(32 * 1024 * 1024);
  });
});
