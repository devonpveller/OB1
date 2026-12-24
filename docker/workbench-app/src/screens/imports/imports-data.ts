// What the Imports screen reads and writes (rwr-imports), all through lib/api.ts (the one door) for the subject the
// server resolves: no user is named by this code, a body never carries one, and nothing read here is written to
// storage, a cache or the console.
//
// The back end is today's intake routes (workbench/src/intake/routes.ts, repo.ts):
//   GET  /workbench/intake/jobs?kinds=import,add&limit=N      the caller's own jobs (another person's is never listed)
//   POST /workbench/intake/jobs/:kind/:id/retry | /cancel     404 for a job that is not the caller's (same as a missing one)
//   POST /workbench/intake/add                                JSON {url, path | refinery_id} or multipart (file): the upload path itself
// A job's `detail` carries what the screen shows; `detail.actions` says what the server would allow now.
import { api, apiForm, ApiError, serverNow } from "../../lib/api";
import { ownWords } from "../../lib/failure-text";
import { needsPieces, uploadInPieces, SINGLE_REQUEST_LIMIT, UploadLocalError, UploadRefused } from "../../lib/uploads";
export { hrefOfPath } from "../documents/docs-data";

export const JOBS_LIMIT = 200; // the server's per-kind maximum (parseLimit(.., 50, 200))
export const WEEK_MS = 7 * 24 * 3600 * 1000;
// The intake route's own file limit (workbench/src/intake/routes.ts: `deps.maxFileBytes ?? 25 * 1024 * 1024`), checked
// up front so a person is not made to wait for a refusal. test/imports-drift.test.ts reads the route's source. The
// forwarder already passes intake/add as an upload path (rwr-intake-upload-cap, wiki-viewer/lib/workbench-proxy.mjs), so
// the route's own 25 MB check is the real limit; any refusal is shown as the server says it (ApiError body.error).
export const FILE_LIMIT_BYTES = 25 * 1024 * 1024;
// rw-upload-sessions-imports: above FILE_LIMIT_BYTES a file goes up in pieces (lib/uploads.ts, upload sessions) and the limit is the
// upload session's own: one file at most 500 MB (workbench/src/uploads/limits.ts maxFileBytes). test/imports-drift.test.ts reads it.
export const UPLOAD_LIMIT_BYTES = 500 * 1024 * 1024;
export { SINGLE_REQUEST_LIMIT };

export type Inlet = { kind: string; since: string };
export async function readInlets(): Promise<Inlet[]> {
  const { data } = await api("GET", "/workbench/contract/inlets/connections");
  if (!data || !Array.isArray(data.connections)) throw new Error("unexpected answer: no connections");
  return data.connections.map((c: any) => {
    if (!c || typeof c.kind !== "string") throw new Error("unexpected answer: a connection");
    return { kind: c.kind, since: str(c.created_at) };
  });
}
const INLET_NAME: Record<string, string> = { gmail: "Gmail", vault: "Vault (notes)" };
export const inletName = (kind: string) => INLET_NAME[kind] ?? kind;

export type JobKind = "import" | "add";
export type Job = {
  id: string; kind: JobKind; status: string; created: string; updated: string;
  origin: string; url: string; filename: string; contentType: string;
  refineryId: string; docPath: string; sourceId: string; error: string; attempts: number; actions: string[];
  batchId: string; whoSees: "only_me" | "everyone" | ""; // from a batch (rwr-import-batch-api): the job detail carries batch_id and the batch's who_sees
};
export type JobsRead = { jobs: Job[]; capped: boolean };

const str = (x: unknown): string => (x == null ? "" : String(x));
const time = (s: unknown) => { const t = Date.parse(String(s ?? "")); return Number.isFinite(t) ? t : 0; };

// A 200 that is not the expected shape is a FAILED read, never an empty list.
function shape(j: any): Job {
  if (!j || typeof j !== "object" || typeof j.id !== "string" || typeof j.status !== "string" || !j.detail || typeof j.detail !== "object") throw new Error("unexpected answer: a job");
  if (j.kind !== "import" && j.kind !== "add") throw new Error("unexpected answer: a job kind");
  const d = j.detail;
  return {
    id: j.id, kind: j.kind, status: j.status, created: str(j.created_at), updated: str(j.updated_at),
    origin: str(d.origin), url: str(d.url), filename: str(d.filename), contentType: str(d.content_type),
    refineryId: str(d.refinery_id), docPath: str(d.doc_path), sourceId: str(d.held_source_id || d.source_id),
    error: str(d.error), attempts: Number.isInteger(d.attempts) ? d.attempts : 1,
    actions: Array.isArray(d.actions) ? d.actions.filter((a: unknown) => a === "retry" || a === "cancel") : [],
    batchId: str(d.batch_id), whoSees: d.who_sees === "everyone" ? "everyone" : d.who_sees === "only_me" ? "only_me" : "",
  };
}

export async function readJobs(): Promise<JobsRead> {
  const { data } = await api("GET", `/workbench/intake/jobs?kinds=import,add&limit=${JOBS_LIMIT}`);
  if (!data || !Array.isArray(data.jobs)) throw new Error("unexpected answer: no jobs");
  const jobs = data.jobs.map(shape).sort((a: Job, b: Job) => time(b.created) - time(a.created));
  // the server lists up to JOBS_LIMIT of EACH kind: a full kind means older jobs were not read
  const capped = (["import", "add"] as const).some((k) => jobs.filter((j: Job) => j.kind === k).length >= JOBS_LIMIT);
  return { jobs, capped };
}

// ── what a job means on the screen ───────────────────────────────────────────────────────────────────────────
export type Tone = "ok" | "run" | "wait" | "fail" | "skip";
const STATUS: Record<string, [string, Tone]> = {
  queued: ["Waiting", "wait"], fetching: ["Fetching", "run"], extracting: ["Reading", "run"], embedding: ["Embedding", "run"],
  linking: ["Linking", "run"], holding: ["Holding", "run"], held: ["Held", "ok"], done: ["Done", "ok"], failed: ["Failed", "fail"], cancelled: ["Cancelled", "skip"],
};
export const statusOf = (j: Job): { label: string; tone: Tone } => {
  const [label, tone] = STATUS[j.status] ?? [j.status || "Unknown", "wait" as Tone];
  return { label, tone };
};
export const isActive = (j: Job) => ["queued", "fetching", "extracting", "embedding", "linking", "holding"].includes(j.status);
export const needsLook = (j: Job) => j.status === "failed";

// Who sees it. An add is HELD in the person's refinery; a held source is PRIVATE to that user's idea until it is
// admitted (rw-held-owner-scope; init-research-contract.sql, "held sources"), so "Only you" is the stated rule. An
// import (the older file / link import) lands in the shared library directly. This is the job's own fact, not a guess.
// A job made by a batch carries the batch's own who_sees (the server's word); an add outside a batch is held for the person.
export const isPrivate = (j: Job) => (j.whoSees ? j.whoSees === "only_me" : j.kind === "add");
export const whoSees = (j: Job): { short: string; long: string } =>
  isPrivate(j)
    ? { short: "Only me", long: "Only me. Held private to you until it is admitted." }
    : { short: "Everyone", long: "Everyone on the workbench: it joins the shared library once it passes the same admission gate as research." };

export const fromOf = (j: Job): string =>
  j.origin === "owui" ? "Open WebUI chat" : j.kind === "add" || j.url || j.filename ? (j.url ? "Link" : "File") : "Import";
export const titleOf = (j: Job): string => j.filename || j.url || "(no name)";

const stem = (p: string) => (p.split("/").pop() ?? p).replace(/\.md$/i, "").replace(/[-_]+/g, " ");
// A document's link is never built from its path (that would put the owner's folder key and the file name in the
// address): the screen asks the Documents screen's own builder (hrefOfPath -> docHref, /documents/d/<id>) for it.
export const landedIn = (j: Job): { text: string; href: string | null } =>
  j.docPath ? { text: "Document: " + stem(j.docPath), href: null }
  : j.refineryId ? { text: "One of your ideas' refineries", href: null }
  : { text: "The shared library", href: null };

// The steps a job goes through, in order (intake/pipeline.ts; routes/import.ts). Which one a FAILED or CANCELLED job
// stopped at is not recorded, so those show no ticks: only the reason.
const PATHS: Record<string, string[]> = {
  "add-url": ["queued", "fetching", "extracting", "holding", "held"],
  "add-file": ["queued", "extracting", "holding", "held"],
  "import-url": ["queued", "embedding", "done"],
  "import-file": ["queued", "extracting", "embedding", "linking", "done"],
};
const STEP_LABEL: Record<string, string> = {
  queued: "Waiting its turn", fetching: "Fetched through the private search gateway", extracting: "Read", embedding: "Stored and embedded",
  linking: "Linked", holding: "Held in your refinery", held: "Held in your refinery", done: "Done",
};
export type Step = { label: string; state: "done" | "now" | "next" };
export function stepsOf(j: Job): Step[] | null {
  if (j.status === "failed" || j.status === "cancelled") return null;
  const path = PATHS[`${j.kind}-${j.url ? "url" : "file"}`];
  const at = path.indexOf(j.status);
  const finished = j.status === "held" || j.status === "done";
  return path.filter((s) => !(s === "holding" && finished)).map((s) => {
    const i = path.indexOf(s);
    return { label: STEP_LABEL[s], state: finished || i < at ? "done" : i === at ? "now" : "next" } as Step;
  });
}

// Try again is offered ONCE: the job's `attempts` starts at 1 and a retry makes it 2 (intake/routes.ts). The server
// itself refuses a third retry with a 409; the screen does not offer it either (and says why).
export const MAX_ATTEMPTS = 2;
export const canRetry = (j: Job) => j.actions.includes("retry") && j.attempts < MAX_ATTEMPTS;
export const retriedAlready = (j: Job) => (j.status === "failed" || j.status === "cancelled") && j.actions.includes("retry") && j.attempts >= MAX_ATTEMPTS;
export const canCancel = (j: Job) => j.actions.includes("cancel");

// "This week" is counted from the jobs read (a job's own created_at), so every number is the caller's.
export type Week = { came: number; landed: number; running: number; failed: number; cancelled: number };
export function weekOf(jobs: Job[], now = Date.now()): Week {
  const w = jobs.filter((j) => now - time(j.created) < WEEK_MS);
  return {
    came: w.length, landed: w.filter((j) => j.status === "held" || j.status === "done").length,
    running: w.filter(isActive).length, failed: w.filter(needsLook).length, cancelled: w.filter((j) => j.status === "cancelled").length,
  };
}

export type Filter = "all" | "run" | "fail" | "mine";
export const FILTERS: [Filter, string][] = [["all", "All"], ["run", "In progress"], ["fail", "Needs a look"], ["mine", "Private to me"]];
export const passes = (f: Filter, j: Job) => f === "all" || (f === "run" && isActive(j)) || (f === "fail" && needsLook(j)) || (f === "mine" && isPrivate(j));

// ── the writes ───────────────────────────────────────────────────────────────────────────────────────────────
// the server's own words only for the refusals the app expects (lib/failure-text.ts ownWords, plus 413 too large, 415 unsupported type, 422 refused piece); a 403 or a 5xx body is never shown
export const reasonOf = (e: unknown, fallback: string): string =>
  e instanceof ApiError && (ownWords(e) || [413, 415, 422].includes(e.status)) && typeof e.body?.error === "string" && e.body.error ? e.body.error : fallback;

const jobPath = (j: Job, verb: "retry" | "cancel") => `/workbench/intake/jobs/${j.kind}/${encodeURIComponent(j.id)}/${verb}`;
export const retryJob = (j: Job) => api("POST", jobPath(j, "retry"));
export const cancelJob = (j: Job) => api("POST", jobPath(j, "cancel"));

export type Landing = { kind: "doc"; path: string } | { kind: "idea"; id: string };
export type AddInput = { link: string } | { file: File };
// how long a dropped connection is retried on its own before the upload shows 'paused' (the tests set the delay to 0)
// ... and how recent a session's last piece must be for it to count as "being sent right now" by another window. The server stamps a
// piece only AFTER it has fully landed, and one piece may take up to UPLOAD_PIECE_READ_MS = 120 s on a slow uplink: so the window must
// be longer than that (test/imports-drift.test.ts reads the server's default), or a healthy upload reads 'paused' and Remove is offered.
export const UPLOAD_TUNING = { retries: 5, retryDelayMs: 1000, activeMs: 150_000 };
// How often the screen re-reads while something is moving (a job, a transfer of this window, a session another window is sending), and
// how rarely while the only open sessions are quiet ones (an abandoned upload lives up to 24 h; it must not keep the screen polling).
export const POLL_MS = 4000;
export const POLL_IDLE_MS = 60_000;
export type AddOptions = { onProgress?: (received: number, size: number) => void; signal?: AbortSignal; resumeId?: string; adopt?: boolean; onStart?: (id: string) => void };
export async function addOne(input: AddInput, landing: Landing, opts: AddOptions = {}): Promise<{ jobId: string }> {
  const where = landing.kind === "doc" ? { path: landing.path } : { refinery_id: landing.id };
  if ("file" in input) {
    // a file over one request's limit goes up in pieces: ONE upload session, which becomes ONE add job on finish
    if (needsPieces(input.file)) {
      const done = await uploadInPieces(input.file, { retries: UPLOAD_TUNING.retries, retryDelayMs: UPLOAD_TUNING.retryDelayMs, ...where, ...opts });
      return { jobId: str(done.job_id) };
    }
    const form = new FormData();
    form.append("file", input.file);
    for (const [k, v] of Object.entries(where)) form.append(k, v);
    const { data } = await apiForm("/workbench/intake/add", form);
    return { jobId: str(data?.job_id) };
  }
  const { data } = await api("POST", "/workbench/intake/add", { url: input.link, ...where });
  return { jobId: str(data?.job_id) };
}

// ── uploads in pieces (the caller's own upload sessions: GET /workbench/contract/uploads) ─────────────────────
export type UploadRow = { id: string; filename: string; size: number; received: number; state: string; reason: string; updated: number };
export async function readUploads(): Promise<UploadRow[]> {
  const { data } = await api("GET", "/workbench/contract/uploads");
  if (!data || !Array.isArray(data.uploads)) throw new Error("unexpected answer: no uploads");
  return data.uploads.map((u: any) => ({ id: str(u?.id), filename: str(u?.filename), size: Number(u?.size) || 0, received: Number(u?.received) || 0, state: str(u?.state), reason: str(u?.reason), updated: time(u?.updated_at) }));
}
export const cancelUpload = (id: string) => api("DELETE", `/workbench/contract/uploads/${encodeURIComponent(id)}`);
export const percentOf = (received: number, size: number) => (size > 0 ? Math.min(100, Math.floor((received / size) * 100)) : 0);
// An open upload whose last piece arrived a moment ago is being sent by ANOTHER window right now: it is not "paused", and sending its
// pieces from here too would send each twice (and make the first window's finish fail). Judged by the server's own stamp AGAINST THE
// SERVER'S CLOCK (serverNow: the Date header of its answers), so a page whose clock is off by an hour judges the same as one that is right.
export const beingSent = (r: { state: string; updated: number }, now = serverNow()) => r.state === "finishing" || (r.state === "open" && now - r.updated < UPLOAD_TUNING.activeMs);
// an upload of this name and size that is already open (here or in another window): a second one is not started
export const sameUpload = (rows: { filename: string; size: number }[], f: { name: string; size: number }) => rows.some((r) => r.filename === f.name && r.size === f.size);
// a refusal the server explained (4xx other than "try again in a moment") ends the upload: nothing to resume
// ... and neither does a failure on this machine (the file could not be read or hashed: nothing was sent)
export const resumable = (e: unknown): boolean => {
  if (e instanceof UploadLocalError || e instanceof UploadRefused) return false;
  if (!(e instanceof ApiError)) return !(e instanceof DOMException && e.name === "AbortError");
  const d = e.body?.detail as { inflight?: boolean; timeout_ms?: number } | undefined;
  return e.status === 0 || e.status >= 500 || (e.status === 409 && d?.inflight === true) || (e.status === 400 && typeof d?.timeout_ms === "number");
};

// The link, checked the way the server checks it (intake/routes.ts: "the link must be an http or https address").
export function linkProblem(s: string): string | null {
  const t = s.trim();
  if (!t) return "Paste a link first.";
  let u: URL | null = null;
  try { u = new URL(t); } catch { /* below */ }
  return u && (u.protocol === "http:" || u.protocol === "https:") ? null : "The link must be an http or https address.";
}
export const FILE_TYPES = /\.(pdf|html?|xhtml)$/i;
export function fileProblem(f: File): string | null {
  if (!FILE_TYPES.test(f.name)) return "A file is a PDF or a saved web page. Other kinds can't be read yet.";
  if (f.size > UPLOAD_LIMIT_BYTES) return `This file is over ${UPLOAD_LIMIT_BYTES / 1024 / 1024} MB, which is the most that can be added here. Add its link instead if it has one.`;
  return null;
}

// Where it can land: the caller's own documents and ideas (the add accepts exactly one document or one idea's refinery).
export type LandingOption = { key: string; label: string; landing: Landing };
const listOf = (data: any, key: string): any[] => {
  if (!data || typeof data !== "object" || !Array.isArray(data[key])) throw new Error("unexpected answer: no " + key);
  return data[key];
};
export async function readLandings(): Promise<{ docs: LandingOption[]; ideas: LandingOption[] }> {
  const [d, i] = await Promise.all([api("GET", "/workbench/contract/documents?limit=100"), api("GET", "/workbench/contract/ideas?limit=100")]);
  const docs = listOf(d.data, "documents")
    .map((x) => ({ title: str(x.title), path: str(x.path) }))
    .filter((x) => x.path && !/(^|\/)\.(trash|archive)\//.test(x.path))
    .map((x) => ({ key: "doc:" + x.path, label: x.title || stem(x.path), landing: { kind: "doc", path: x.path } as Landing }));
  const ideas = listOf(i.data, "ideas")
    .filter((x) => x && x.id && x.status !== "archived")
    .map((x) => ({ key: "idea:" + x.id, label: str(x.title) || "(untitled idea)", landing: { kind: "idea", id: str(x.id) } as Landing }));
  return { docs, ideas };
}

// ── what THIS app aborted (rw-upload-imports-polish FU-5) ─────────────────────────────────────────────────────
// Leaving the screen (after the person agreed) aborts the transfers of this window. The next time the screen is drawn those sessions
// would look like another window's (their last piece is recent): so the ids this app aborted are remembered here, IN MEMORY ONLY (never
// storage, a URL or the console), for the same person. A different person drops the whole set. A remembered session reads 'paused'
// until the server shows it moved (a piece that landed after the first time it was listed here means another window is sending it).
const aborted: { subject: string; ids: Map<string, number | null> } = { subject: "", ids: new Map() };
const abortedOf = (subject: string) => {
  if (aborted.subject !== subject) { aborted.subject = subject; aborted.ids = new Map(); }
  return aborted.ids;
};
export const rememberAborted = (subject: string, id: string) => { abortedOf(subject).set(id, null); };
export const forgetAborted = (subject: string, id: string) => { abortedOf(subject).delete(id); };
export const isAbortedHere = (subject: string, id: string) => abortedOf(subject).has(id);
// called with each fresh read of the list: the first read of a remembered id notes its stamp; a later, different stamp (or a session that
// is gone) means someone else moved it, so it is judged like any other
export function reconcileAborted(subject: string, rows: UploadRow[]) {
  const ids = abortedOf(subject);
  for (const [id, seen] of [...ids]) {
    const r = rows.find((x) => x.id === id);
    if (!r) ids.delete(id);
    else if (seen === null) ids.set(id, r.updated);
    else if (seen !== r.updated) ids.delete(id);
  }
}


// ── many at once (rwr-import-batch-api): POST /workbench/intake/batch (links) and /batch/files (multipart). who_sees is required by the
// server and never defaulted THERE; the screen's default is Only me. Both answer 202 with the batch: totals say what was made, left out, skipped.
export type WhoSees = "only_me" | "everyone";
export const MAX_BATCH_LINES = 100; // workbench/src/batch/lines.ts (test/imports-drift.test.ts reads it)
export const MAX_BATCH_FILES = 20; // workbench/src/batch/service.ts
export const BATCH_FILE_LIMIT_BYTES = FILE_LIMIT_BYTES; // a batch file is read in one request: the intake's 25 MB
export type BatchTotals = { lines: number; jobs: number; leftOut: number; skipped: number };
export type BatchMade = { id: string; totals: BatchTotals; firstLeftOut: string };
const batchOf = (data: any): BatchMade => {
  const t = data?.totals;
  if (!data || typeof data.id !== "string" || !t || typeof t.lines !== "number") throw new Error("unexpected answer: a batch");
  const out = Array.isArray(data.items) ? data.items.find((i: any) => i && i.outcome === "left_out" && typeof i.reason === "string") : null;
  return { id: data.id, totals: { lines: t.lines, jobs: Number(t.jobs) || 0, leftOut: Number(t.left_out) || 0, skipped: Number(t.skipped) || 0 }, firstLeftOut: out ? out.reason : "" };
};
export async function startLinks(text: string, who: WhoSees): Promise<BatchMade> {
  return batchOf((await api("POST", "/workbench/intake/batch", { who_sees: who, text })).data);
}
export async function startFiles(files: File[], who: WhoSees): Promise<BatchMade> {
  const form = new FormData();
  form.append("who_sees", who);
  for (const f of files) form.append("files", f);
  return batchOf((await apiForm("/workbench/intake/batch/files", form)).data);
}
// the lines of a paste, the way the screen can judge them before sending (the server judges again, and says why a line is left out)
export function pasteLines(text: string): { n: number; text: string; ok: boolean }[] {
  return text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l, i) => ({ n: i + 1, text: l, ok: linkProblem(l) === null }));
}

// A failed import in the app's own words (rwr-fix-link's FailureCard takes only fixed sentences). The server's text is one of a fixed set
// (intake/pipeline.ts FAILURE_TEXT); each is matched WHOLE, and anything else is the generic "server" case. Server text is never printed.
export type FailureKind = "bad-link" | "bad-file" | "slow" | "server" | "gone" | "unchecked";
const FAILURE_KIND: Record<string, FailureKind> = {
  "the link was refused: not a public web address": "bad-link", "not a web page, PDF or YouTube video": "bad-link",
  "the link is not the content type chosen for it": "bad-link", "the link redirects too many times": "bad-link", "the page answered with an error": "bad-link",
  "the video has no transcript that can be read": "bad-link", "the page or file is too large": "bad-file", "no readable text in it": "bad-file",
  "the file could not be read": "bad-file", "the file is gone; add it again": "gone",
  "the page could not be reached": "slow", "the page did not answer in time": "slow", "the page could not be fetched": "slow",
  // rw-link-lookup-repair: the service that checks where a link leads did not answer - the link itself was not judged
  "the link could not be checked: the address lookup did not answer": "unchecked",
  "the research service is not answering": "server", "the research service could not fetch it": "server", "it could not be held in the refinery": "server",
};
export const failureKind = (j: Job): FailureKind => FAILURE_KIND[j.error] ?? "server";

// ── what an import turned into and what it connected to (rwr-import-joinup) ──────────────────────────────────────
//   GET /workbench/intake/outcomes/jobs/{id} and /outcomes/batches/{id}: the person's own, every figure a count of rows at the moment of
//   the read (the server stores and caches none). A null figure means the pipeline writes no such row for that kind of item.
// A 200 that is not the expected shape is a FAILED read. No server or runtime message is ever printed: only a 400, 404 or 409 body (a short
// fixed sentence of the server's) passes through; a 403, a 5xx and anything else is one of the fixed sentences below.
export type OutcomeLanded = "shared" | "own_private" | "held" | "withdrawn" | "none";
export type OutcomeConnections = {
  gaps: { id: string; text: string; state: string }[];
  sources: { kind: "shared" | "own_private" | "held"; id: string; title: string }[];
};
export type OutcomeQuality = { outcome: string; reason: string; score: number | null; floor: number | null };
export type Outcome = {
  jobId: string; landed: { kind: OutcomeLanded; title: string }; reading: string;
  passages: number | null; claims: number | null; topics: number | null; names: number | null; matched: number | null; duplicates: number;
  quality: OutcomeQuality | null; connections: OutcomeConnections; whoSees: "only_me" | "everyone" | "";
};
export type OutcomeTotals = {
  lines: number; shared: number; keptPrivate: number; skipped: number; leftOut: number;
  passages: number | null; claims: number | null; topics: number | null; names: number | null; matched: number | null; duplicates: number;
};
export const OUTCOME_FAILED = "What this import turned into could not be read just now. Try again in a moment.";
export const OUTCOME_FORBIDDEN = "You cannot see what this import turned into.";
export function outcomeProblem(e: unknown): string {
  if (!(e instanceof ApiError)) return OUTCOME_FAILED;
  if (e.status === 403) return OUTCOME_FORBIDDEN;
  if ((e.status === 400 || e.status === 404 || e.status === 409) && typeof e.body?.error === "string" && e.body.error && e.body.error.length <= 300) return e.body.error;
  return OUTCOME_FAILED;
}
const LANDED = new Set(["shared", "own_private", "held", "withdrawn", "none"]);
const SOURCE_KINDS = new Set(["shared", "own_private", "held"]);
const bad = (what: string): never => { throw new Error(`unexpected answer: ${what}`); };
const countOrNull = (v: unknown, what: string): number | null => (v === null ? null : Number.isInteger(v) && (v as number) >= 0 ? (v as number) : bad(what));
const countOf = (v: unknown, what: string): number => (Number.isInteger(v) && (v as number) >= 0 ? (v as number) : bad(what));
export function outcomeOf(d: any): Outcome {
  if (!d || typeof d !== "object" || typeof d.job_id !== "string" || !d.landed || !LANDED.has(d.landed.kind) || !d.connections) return bad("an outcome");
  const c = d.connections;
  if (!Array.isArray(c.gaps) || !Array.isArray(c.sources)) return bad("connections");
  const q = d.quality;
  return {
    jobId: d.job_id, landed: { kind: d.landed.kind, title: str(d.landed.title) }, reading: str(d.reading),
    passages: countOrNull(d.passages, "passages"), claims: countOrNull(d.claims, "claims"), topics: countOrNull(d.topics, "topics"),
    names: countOrNull(d.names, "names"), matched: countOrNull(d.matched, "matched"), duplicates: countOf(d.duplicates, "duplicates"),
    whoSees: d.who_sees === "everyone" ? "everyone" : d.who_sees === "only_me" ? "only_me" : "",
    quality: q && typeof q === "object" && typeof q.reason === "string"
      ? { outcome: str(q.outcome), reason: q.reason, score: typeof q.score === "number" ? q.score : null, floor: typeof q.floor === "number" ? q.floor : null } : null,
    connections: {
      gaps: c.gaps.map((g: any) => (g && typeof g.id === "string" && typeof g.text === "string" ? { id: g.id, text: g.text, state: str(g.state) } : bad("a gap"))),
      sources: c.sources.map((s: any) => (s && typeof s.id === "string" && SOURCE_KINDS.has(s.kind) && typeof s.title === "string" ? { kind: s.kind, id: s.id, title: s.title } : bad("a connected source"))),
    },
  };
}
export function outcomeTotalsOf(d: any): OutcomeTotals {
  const t = d?.totals;
  if (!d || typeof d.id !== "string" || !t || typeof t !== "object") return bad("a batch outcome");
  return {
    lines: countOf(t.lines, "lines"), shared: countOf(t.shared, "shared"), keptPrivate: countOf(t.kept_private, "kept_private"), skipped: countOf(t.skipped, "skipped"),
    leftOut: countOf(t.left_out, "left_out"), passages: countOrNull(t.passages, "passages"), claims: countOrNull(t.claims, "claims"), topics: countOrNull(t.topics, "topics"),
    names: countOrNull(t.names, "names"), matched: countOrNull(t.matched, "matched"), duplicates: countOf(t.duplicates, "duplicates"),
  };
}
export const readOutcome = async (jobId: string): Promise<Outcome> => outcomeOf((await api("GET", `/workbench/intake/outcomes/jobs/${encodeURIComponent(jobId)}`)).data);
export const readBatchOutcome = async (batchId: string): Promise<OutcomeTotals> => outcomeTotalsOf((await api("GET", `/workbench/intake/outcomes/batches/${encodeURIComponent(batchId)}`)).data);
