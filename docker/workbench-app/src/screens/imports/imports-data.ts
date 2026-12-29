// What the Imports screen reads and writes (rwr-imports), all through lib/api.ts (the one door) for the subject the
// server resolves: no user is named by this code, a body never carries one, and nothing read here is written to
// storage, a cache or the console.
//
// The back end is today's intake routes (workbench/src/intake/routes.ts, repo.ts):
//   GET  /workbench/intake/jobs?kinds=import,add&limit=N      the caller's own jobs (another person's is never listed)
//   POST /workbench/intake/jobs/:kind/:id/retry | /cancel     404 for a job that is not the caller's (same as a missing one)
//   POST /workbench/intake/add                                JSON {url, path | refinery_id} or multipart (file): one item for the person alone, in a document or idea
//   POST /workbench/intake/batch | /batch/files               everything else: who sees it (who_sees) and where it lands (path | refinery_id | neither) are two fields
// A job's `detail` carries what the screen shows; `detail.actions` says what the server would allow now.
import { api, apiForm, ApiError, serverNow } from "../../lib/api";
import { isLost, readBack } from "../../lib/lost-answer";
import { stateEpoch } from "../../lib/state";
import { signedState } from "../document-editor/editor-data";
import { IN_LIBRARY, lineOf, MAYBE_SAVED, saidFor, saidOf, WITHDRAWN, withoutRetry, type LittleKind, type Said } from "./imports-words";
import { uploadInPieces, SINGLE_REQUEST_LIMIT, UploadLocalError, UploadRefused } from "../../lib/uploads";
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
export async function readInlets(signal?: AbortSignal): Promise<Inlet[]> {
  const { data } = await api("GET", "/workbench/contract/inlets/connections", undefined, { signal });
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
  decision: Decision | null; // what came of the check an item sent for Everyone goes through (null: none was made, or not yet)
  sent: { lines: number; skipped: number; leftOut: number } | null; // every line or file that was sent with it, also those that made no job
  littleText: number | null; // a finished item of which little text could be read: how many characters (the server's limit, intake/little_text.ts)
};
export type Decision = { outcome: string; code: string; score: number | null; floor: number | null };
export type JobsRead = { jobs: Job[]; capped: boolean };

const str = (x: unknown): string => (x == null ? "" : String(x));
const num = (x: unknown): number | null => (typeof x === "number" && Number.isFinite(x) ? x : null);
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
    decision: d.decision && typeof d.decision === "object" ? { outcome: str(d.decision.outcome), code: str(d.decision.reason_code), score: num(d.decision.score), floor: num(d.decision.floor) } : null,
    sent: d.batch_totals && Number.isInteger(d.batch_totals.lines) ? { lines: d.batch_totals.lines, skipped: Number(d.batch_totals.skipped) || 0, leftOut: Number(d.batch_totals.left_out) || 0 } : null,
    littleText: Number.isInteger(d.little_text_chars) && d.little_text_chars >= 0 ? d.little_text_chars : null,
  };
}

export async function readJobs(signal?: AbortSignal): Promise<JobsRead> {
  const { data } = await api("GET", `/workbench/intake/jobs?kinds=import,add&limit=${JOBS_LIMIT}`, undefined, { signal });
  if (!data || !Array.isArray(data.jobs)) throw new Error("unexpected answer: no jobs");
  const jobs = data.jobs.map(shape).sort((a: Job, b: Job) => time(b.created) - time(a.created));
  // the server lists up to JOBS_LIMIT of EACH kind: a full kind means older jobs were not read
  const capped = (["import", "add"] as const).some((k) => jobs.filter((j: Job) => j.kind === k).length >= JOBS_LIMIT);
  return { jobs, capped };
}

// ── what a job means on the screen ───────────────────────────────────────────────────────────────────────────
export type Tone = "ok" | "run" | "wait" | "fail" | "skip";
const STATUS: Record<string, [string, Tone]> = {
  queued: ["Waiting", "wait"], fetching: ["Fetching", "run"], extracting: ["Reading", "run"], embedding: ["Storing", "run"],
  linking: ["Linking", "run"], holding: ["Saving", "run"], held: ["Done", "ok"], done: ["Done", "ok"], failed: ["Failed", "fail"], cancelled: ["Cancelled", "skip"],
};
export const statusOf = (j: Job): { label: string; tone: Tone } => {
  const [label, tone] = STATUS[j.status] ?? [j.status || "Unknown", "wait" as Tone];
  return { label, tone };
};
export const isActive = (j: Job) => ["queued", "fetching", "extracting", "embedding", "linking", "holding"].includes(j.status);
export const needsLook = (j: Job) => j.status === "failed";
export const isFinished = (j: Job) => j.status === "held" || j.status === "done";

// Who sees it, as the job's own facts say it. Made for the person alone (who_sees only_me, or a single add into a document or idea): private. Sent
// for Everyone: shared once it is finished and passed, private when the check kept it; until it is finished nobody else sees it, and the row says
// only what was asked for.
export const keptAlone = (j: Job) => j.decision?.outcome === "kept_private";
// A failure that leaves something behind: shared, but not (or perhaps not) added to the document or idea it was also meant for.
export const sharedAnyway = (j: Job) => j.status === "failed" && (IN_LIBRARY as readonly string[]).includes(j.error);
export const perhapsAdded = (j: Job) => j.status === "failed" && j.error === IN_LIBRARY[2];
export const sharedOnce = (j: Job) => j.status === "failed" && j.error === WITHDRAWN; // it was, and is not any more
export const perhapsSaved = (j: Job) => j.status === "failed" && j.error === MAYBE_SAVED;
export const isPrivate = (j: Job) => (j.whoSees ? j.whoSees === "only_me" : j.kind === "add") || keptAlone(j);
export const whoSees = (j: Job): { short: string; long: string; tone: "priv" | "shared" | "skip" } =>
  keptAlone(j) ? { short: "Private to you", long: "Only you. You sent it for Everyone, and it was not shared.", tone: "priv" }
  : sharedOnce(j) ? { short: "Nobody now", long: "Nobody now. It was shared with everyone, and it has been removed from the shared library since.", tone: "skip" }
  : isPrivate(j) ? { short: "Private to you", long: "Only you.", tone: "priv" }
  : isFinished(j) || sharedAnyway(j) ? { short: "Shared", long: "Everyone on the workbench.", tone: "shared" }
  : { short: "For Everyone", long: isActive(j) ? "Everyone on the workbench, once it is read and passes the check. Until then nobody but you." : perhapsSaved(j) ? "You sent it for Everyone. Whether it was shared is not known." : "You sent it for Everyone. It was not shared.", tone: "skip" };

const isVideo = (j: Job) => j.contentType === "youtube_transcript" || /^https?:\/\/([a-z0-9-]+\.)*(youtube\.com|youtu\.be)\//i.test(j.url);
export const littleKind = (j: Job): LittleKind => (j.contentType === "pdf" || /\.pdf$/i.test(j.filename) || /\.pdf(?:[?#]|$)/i.test(j.url) ? "pdf" : isVideo(j) ? "video" : "page");
export const kindOf = (j: Job): string => (j.filename ? "file upload" : isVideo(j) ? "video link" : j.url ? "link" : "import");
export const fromOf = (j: Job): string => (j.origin === "owui" ? "Open WebUI chat" : j.url && !j.filename ? "You \u00b7 link" : "You \u00b7 file");
export const titleOf = (j: Job): string => j.filename || j.url || "(no name)";

const stem = (p: string) => (p.split("/").pop() ?? p).replace(/\.md$/i, "").replace(/[-_]+/g, " ");
// A document's link is never built from its path (that would put the owner's folder key and the file name in the
// address): the screen asks the Documents screen's own builder (hrefOfPath -> docHref, /documents/d/<id>) for it.
export const meantFor = (j: Job): string => (j.docPath ? "the document " + stem(j.docPath) : j.refineryId ? "one of your ideas" : "the library");
export const landedIn = (j: Job): string => {
  const place = j.docPath ? "For document: " + stem(j.docPath) : j.refineryId ? "One of your ideas" : "";
  const shared = !isPrivate(j) && isFinished(j);
  if (place) return shared ? `${place}, and the shared library` : place;
  return isPrivate(j) ? "The library, for you only" : "The shared library";
};

// The steps a job goes through, in order (intake/pipeline.ts; routes/import.ts). Which one a FAILED or CANCELLED job
// stopped at is not recorded, so those show no ticks: only the reason.
const PATHS: Record<string, string[]> = {
  "add-url": ["queued", "fetching", "extracting", "holding", "held"],
  "add-file": ["queued", "extracting", "holding", "held"],
  "import-url": ["queued", "embedding", "done"],
  "import-file": ["queued", "extracting", "embedding", "linking", "done"],
};
const STEP_LABEL: Record<string, string> = {
  queued: "waited its turn", fetching: "fetched from the site", extracting: "read", check: "checked for sharing", embedding: "stored",
  linking: "linked", holding: "saved", held: "saved", done: "done",
};
export type Step = { label: string; state: "done" | "now" | "next" };
export function stepsOf(j: Job): Step[] | null {
  if (j.status === "failed" || j.status === "cancelled") return null;
  const finished = isFinished(j);
  const path = [...PATHS[`${j.kind}-${j.url ? "url" : "file"}`]];
  // an item for Everyone is checked between reading and saving; one that was in the library already is not checked again
  if (j.kind === "add" && j.whoSees === "everyone" && (!finished || j.decision)) path.splice(path.indexOf("holding"), 0, "check");
  const at = path.indexOf(j.status);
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

// Several sent together are one row that opens to its items. The row speaks of all of them (`all`), also when a filter shows only some (`jobs`),
// and of the lines that made no item: skipped, or left out.
export type Row = { key: string; jobs: Job[]; all: Job[]; group: boolean };
export const sentTogether = (all: Job[]): number => Math.max(all.length, all[0]?.sent?.lines ?? 0);
export function rowsOf(shown: Job[], list: Job[] = shown): Row[] {
  const of = new Map<string, Job[]>();
  for (const j of list) if (j.batchId) of.set(j.batchId, [...(of.get(j.batchId) ?? []), j]);
  const out: Row[] = [], at = new Map<string, Row>();
  for (const j of shown) {
    const all = of.get(j.batchId) ?? [j];
    if (!j.batchId || sentTogether(all) === 1) { out.push({ key: j.id, jobs: [j], all: [j], group: false }); continue; }
    const r = at.get(j.batchId);
    if (r) r.jobs.push(j);
    else { const made = { key: "g:" + j.batchId, jobs: [j], all, group: true }; at.set(j.batchId, made); out.push(made); }
  }
  return out;
}
export const unitOf = (jobs: Job[]): string => (jobs.every((j) => j.filename) ? "files" : "links");
export const groupTitle = (jobs: Job[]): string => `${sentTogether(jobs)} ${unitOf(jobs)} imported together`;
const countsOf = (jobs: Job[]) => {
  const done = jobs.filter(isFinished).length, failed = jobs.filter(needsLook).length, off = jobs.filter((j) => j.status === "cancelled").length;
  return { done, failed, off, run: jobs.length - done - failed - off, skipped: jobs[0]?.sent?.skipped ?? 0, left: jobs[0]?.sent?.leftOut ?? 0 };
};
// what was done with the lines, as one sentence for the details
export function groupSteps(jobs: Job[]): string {
  const c = countsOf(jobs), part = (n: number, w: string) => (n ? [`${n} ${w}`] : []);
  return [`${sentTogether(jobs)} ${jobs.every((j) => j.filename) ? "files" : "lines"} checked`, ...part(c.skipped, "there already (skipped)"), ...part(c.left, "left out"), ...part(c.done, "read and added"),
    ...part(c.run, "still on the way"), ...part(c.failed, "failed"), ...part(c.off, "cancelled")].join("; ") + ".";
}
export function groupStatus(jobs: Job[]): { label: string; tone: Tone } {
  const part = (n: number, w: string) => (n ? [`${n} ${w}`] : []);
  const { done, failed, off, run, skipped, left } = countsOf(jobs);
  const label = [...part(run, "in progress"), ...part(done, "done"), ...part(skipped, "skipped"), ...part(failed, "failed"), ...part(left, "left out"), ...part(off, "cancelled")].join(" \u00b7 ");
  return { label: done === jobs.length && !skipped && !left ? "Done" : label, tone: run ? "run" : failed === jobs.length ? "fail" : failed || off ? "wait" : "ok" };
}
export function groupWho(jobs: Job[]): { short: string; tone: "priv" | "shared" | "skip" } {
  const all = new Set(jobs.map((j) => whoSees(j).short));
  return all.size === 1 ? whoSees(jobs[0]) : { short: "Not all the same", tone: "skip" };
}

// ── the writes ───────────────────────────────────────────────────────────────────────────────────────────────
// What a refusal says. The server's text is never printed: it is looked up whole (imports-words.ts) and the app's own sentence is shown; an
// answer with no such row (a 403, a body that is not the workbench's) is `fallback`. A lost answer is not a refusal: the callers ask isLost first.
export const NOT_DONE = "That did not work, and nothing was changed. Try again in a moment.";
export const reasonOf = (e: unknown, fallback: string = NOT_DONE): string => {
  const said = e instanceof ApiError && typeof e.body?.error === "string" ? saidOf(e.body.error) : null;
  return said ? lineOf(said) : fallback;
};

// Asked immediately before EVERY write of this screen: is the person signed in now still the one the screen was opened for (the server's own
// answer), and is the page still on them (stateEpoch, reset when the person changes)? Anything else sends nothing and says why.
export class NotSent extends Error {
  constructor(message: string, public again: boolean) { super(message); this.name = "NotSent"; }
}
export async function mayWrite(subject: string, epoch: number): Promise<NotSent | null> {
  const r = await readBack(() => signedState(subject));
  const st = r.ok ? r.value : "unknown";
  if (st === "out") return new NotSent("You are signed out, so nothing was sent. Sign in, then try again.", false);
  if (st === "unknown") return new NotSent("It could not be checked who is signed in, so nothing was sent. Try again in a moment.", true);
  if (st !== "same" || stateEpoch() !== epoch) return new NotSent("Someone else is signed in now, so nothing was sent. Reload the page.", false);
  return null;
}
// A write that has not answered by its limit is given up (aborted) and counts as a lost answer. Files need longer than a link.
export const SEND_LIMIT = { ms: 30_000, fileMs: 300_000 };
export async function within<T>(send: (signal: AbortSignal) => Promise<T>, ms: number): Promise<T> {
  const ctl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([send(ctl.signal), new Promise<never>((_, no) => { timer = setTimeout(() => { ctl.abort(); no(new Error("no answer in time")); }, ms); })]);
  } finally { clearTimeout(timer); }
}

const jobPath = (j: Job, verb: "retry" | "cancel") => `/workbench/intake/jobs/${j.kind}/${encodeURIComponent(j.id)}/${verb}`;
export const retryJob = (j: Job, signal?: AbortSignal) => api("POST", jobPath(j, "retry"), undefined, { signal });
export const cancelJob = (j: Job, signal?: AbortSignal) => api("POST", jobPath(j, "cancel"), undefined, { signal });

// WHERE it lands (the library, one document, one idea) and WHO sees it are two independent choices
export type Landing = { kind: "library" } | { kind: "doc"; path: string } | { kind: "idea"; id: string };
export const LIBRARY: Landing = { kind: "library" };
const placeOf = (l: Landing): Record<string, string> => (l.kind === "doc" ? { path: l.path } : l.kind === "idea" ? { refinery_id: l.id } : {});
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
export type AddOptions = { onProgress?: (received: number, size: number) => void; signal?: AbortSignal; resumeId?: string; adopt?: boolean; onStart?: (id: string) => void; before?: () => Promise<void> };
// One link or file kept for the person alone in a document or an idea: the single add (what the live app has always sent for it).
export async function addOne(input: AddInput, landing: Landing, signal?: AbortSignal): Promise<{ jobId: string }> {
  if ("file" in input) {
    const form = new FormData();
    form.append("file", input.file);
    for (const [k, v] of Object.entries(placeOf(landing))) form.append(k, v);
    return { jobId: madeOf((await apiForm("/workbench/intake/add", form, { signal })).data) };
  }
  return { jobId: madeOf((await api("POST", "/workbench/intake/add", { url: input.link, ...placeOf(landing) }, { signal })).data) };
}
const madeOf = (d: any): string => { if (!d || typeof d.job_id !== "string" || !d.job_id) throw new Error("unexpected answer: an add"); return d.job_id; };
// A file over one request's limit goes up in pieces: ONE upload session, which becomes ONE job on finish, with both choices.
export async function addInPieces(file: File, landing: Landing, who: WhoSees, opts: AddOptions = {}): Promise<{ jobId: string }> {
  const done = await uploadInPieces(file, { retries: UPLOAD_TUNING.retries, retryDelayMs: UPLOAD_TUNING.retryDelayMs, who_sees: who, ...placeOf(landing), ...opts });
  return { jobId: str(done.job_id) };
}
// What an upload that ended says: this machine's own message, else the sentence for the server's reason
export const uploadProblem = (e: unknown): string =>
  e instanceof UploadLocalError || e instanceof NotSent ? e.message : e instanceof UploadRefused ? lineOf(saidFor(e.message.replace(/^the upload is [a-z]+: /, ""))) : reasonOf(e);

// ── uploads in pieces (the caller's own upload sessions: GET /workbench/contract/uploads) ─────────────────────
export type UploadRow = { id: string; filename: string; size: number; received: number; state: string; reason: string; updated: number };
export async function readUploads(signal?: AbortSignal): Promise<UploadRow[]> {
  const { data } = await api("GET", "/workbench/contract/uploads", undefined, { signal });
  if (!data || !Array.isArray(data.uploads)) throw new Error("unexpected answer: no uploads");
  return data.uploads.map((u: any) => ({ id: str(u?.id), filename: str(u?.filename), size: Number(u?.size) || 0, received: Number(u?.received) || 0, state: str(u?.state), reason: str(u?.reason), updated: time(u?.updated_at) }));
}
export const cancelUpload = (id: string, signal?: AbortSignal) => api("DELETE", `/workbench/contract/uploads/${encodeURIComponent(id)}`, undefined, { signal });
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
  if (e instanceof NotSent) return e.again;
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
  return u && (u.protocol === "http:" || u.protocol === "https:") ? null : "That is not a web link. A link starts with http:// or https://.";
}
export const FILE_TYPES = /\.(pdf|html?|xhtml)$/i;
export function fileProblem(f: File): string | null {
  if (!FILE_TYPES.test(f.name)) return "A file is a PDF or a saved web page. Other kinds cannot be read yet.";
  if (f.size > UPLOAD_LIMIT_BYTES) return `This file is over ${UPLOAD_LIMIT_BYTES / 1024 / 1024} MB, which is the most that can be added here. Add its link instead if it has one.`;
  return null;
}

// Where it can land besides the library: the caller's own documents and ideas. Each list is read on its own: one that fails says so and takes
// neither the other nor the library away. The limits are the two routes' own.
export type LandingOption = { key: string; label: string; landing: Landing };
export type Landings = { docs: LandingOption[] | null; ideas: LandingOption[] | null; more: boolean }; // null: that read failed
export const DOCS_LIMIT = 500, IDEAS_LIMIT = 200;
const listOf = (data: any, key: string): any[] => {
  if (!data || typeof data !== "object" || !Array.isArray(data[key])) throw new Error("unexpected answer: no " + key);
  return data[key];
};
export async function readDocOptions(signal?: AbortSignal): Promise<{ rows: LandingOption[]; more: boolean }> {
  const all = listOf((await api("GET", `/workbench/contract/documents?limit=${DOCS_LIMIT}`, undefined, { signal })).data, "documents");
  return { more: all.length >= DOCS_LIMIT, rows: all.map((x) => ({ title: str(x?.title), path: str(x?.path) }))
    .filter((x) => x.path && !/(^|\/)\.(trash|archive)\//.test(x.path))
    .map((x) => ({ key: "doc:" + x.path, label: x.title || stem(x.path), landing: { kind: "doc", path: x.path } as Landing })) };
}
export async function readIdeaOptions(signal?: AbortSignal): Promise<{ rows: LandingOption[]; more: boolean }> {
  const all = listOf((await api("GET", `/workbench/contract/ideas?limit=${IDEAS_LIMIT}`, undefined, { signal })).data, "ideas");
  return { more: all.length >= IDEAS_LIMIT, rows: all.filter((x) => x && x.id && x.status !== "archived")
    .map((x) => ({ key: "idea:" + x.id, label: str(x.title) || "(untitled idea)", landing: { kind: "idea", id: str(x.id) } as Landing })) };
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
export const BATCH_FILE_LIMIT_BYTES = FILE_LIMIT_BYTES; // files sent together are read in one request: 25 MB each
export const BATCH_TOTAL_LIMIT_BYTES = 32 * 1024 * 1024; // ... and all of them in one request (middleware/body_limit.ts)
export type BatchTotals = { lines: number; jobs: number; leftOut: number; skipped: number };
export type BatchMade = { id: string; totals: BatchTotals; firstLeftOut: Said | null; firstSkipped: Said | null };
const batchOf = (data: any): BatchMade => {
  const t = data?.totals;
  if (!data || typeof data.id !== "string" || !t || typeof t.lines !== "number") throw new Error("unexpected answer: a batch");
  const first = (o: string): Said | null => { const i = Array.isArray(data.items) ? data.items.find((x: any) => x && x.outcome === o && typeof x.reason === "string") : null; return i ? saidFor(i.reason) : null; };
  return { id: data.id, totals: { lines: t.lines, jobs: Number(t.jobs) || 0, leftOut: Number(t.left_out) || 0, skipped: Number(t.skipped) || 0 }, firstLeftOut: first("left_out"), firstSkipped: first("skipped") };
};
const linksBody = (text: string, who: WhoSees, landing: Landing, skip: boolean) => ({ who_sees: who, text, ...placeOf(landing), ...(skip ? {} : { skip_known: false }) });
export async function startLinks(text: string, who: WhoSees, landing: Landing, signal?: AbortSignal, skip = true): Promise<BatchMade> {
  return batchOf((await api("POST", "/workbench/intake/batch", linksBody(text, who, landing, skip), { signal })).data);
}
// The same paste looked at before it is sent: which lines are there already, and what would become of each. The server writes nothing for it, and
// answers from the shared library and the person's own items only.
export type LineLook = { will: "import" | "skip" | "leave"; repeats: number; known: "shared" | "own" | "held" | "" };
export async function lookAtLinks(text: string, who: WhoSees, landing: Landing, skip: boolean, signal?: AbortSignal): Promise<LineLook[]> {
  const { data } = await api("POST", "/workbench/intake/batch/check", linksBody(text, who, landing, skip), { signal });
  if (!data || !Array.isArray(data.lines)) throw new Error("unexpected answer: a look at a paste");
  return data.lines.map((l: any): LineLook => {
    if (!l || !["job", "skipped", "left_out"].includes(l.outcome)) throw new Error("unexpected answer: a line");
    return { will: l.outcome === "job" ? "import" : l.outcome === "skipped" ? "skip" : "leave", repeats: Number(l.repeats) || 0, known: l.known === "shared" || l.known === "own" || l.known === "held" ? l.known : "" };
  });
}
// what one pasted line says beside itself; `here`: with a document or an idea chosen, "there already" means a source of that one
export function lineMark(l: PasteLine, look: LineLook | undefined, here: boolean): { label: string; tone: Tone; counts: "import" | "wrong" | "repeat" | "known" } {
  if (!l.ok || look?.will === "leave") return { label: l.ok ? "Not a usable link" : "Not a link", tone: "fail", counts: "wrong" };
  const repeats = l.repeats || look?.repeats || 0;
  if (repeats) return { label: `Repeat of line ${repeats}`, tone: "skip", counts: "repeat" };
  if (look?.known) {
    const where = here ? "Already there" : look.known === "held" ? "In one of your ideas" : "In the Library";
    return look.will === "skip" ? { label: `${where}: skipped`, tone: "skip", counts: "known" } : { label: `${where}: ${here ? "added again" : "new copy"}`, tone: "wait", counts: "import" };
  }
  return { label: "Ready", tone: "ok", counts: "import" };
}
// The lines of one group that made no item (skipped, left out): read when its row is opened.
export type LineRest = { n: number; text: string; skipped: boolean; why: string };
export async function readRest(batchId: string, signal?: AbortSignal): Promise<LineRest[]> {
  const { data } = await api("GET", `/workbench/intake/batches/${encodeURIComponent(batchId)}`, undefined, { signal });
  if (!data || !Array.isArray(data.items)) throw new Error("unexpected answer: a group");
  return data.items.filter((i: any) => i && (i.outcome === "skipped" || i.outcome === "left_out")).map((i: any) => ({ n: Number(i.position) || 0, text: str(i.input), skipped: i.outcome === "skipped", why: saidFor(str(i.reason)).what }));
}
export async function startFiles(files: File[], who: WhoSees, landing: Landing, signal?: AbortSignal): Promise<BatchMade> {
  const form = new FormData();
  form.append("who_sees", who);
  for (const [k, v] of Object.entries(placeOf(landing))) form.append(k, v);
  for (const f of files) form.append("files", f);
  return batchOf((await apiForm("/workbench/intake/batch/files", form, { signal })).data);
}
// The answer to a send was lost: did it land? The items of the list that were not there before the click and carry one of the links or names sent.
const sameLink = (a: string, b: string) => { try { return new URL(a).href === new URL(b).href; } catch { return a === b; } };
export const landedSince = (now: Job[], before: ReadonlySet<string>, sent: { links: string[]; names: string[] }): number =>
  now.filter((j) => !before.has(j.id) && (j.filename ? sent.names.includes(j.filename) : sent.links.some((l) => sameLink(l, j.url)))).length;
// the lines of a paste, the way the screen can judge them before sending (the server judges again, and says why a line is left out)
export type PasteLine = { n: number; text: string; ok: boolean; repeats: number }; // repeats: the earlier line it repeats, 0 for none
export function pasteLines(text: string): PasteLine[] {
  const first = new Map<string, number>();
  return text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l, i) => {
    if (linkProblem(l) !== null) return { n: i + 1, text: l, ok: false, repeats: 0 };
    const key = new URL(l).href, seen = first.get(key) ?? 0;
    if (!seen) first.set(key, i + 1);
    return { n: i + 1, text: l, ok: true, repeats: seen };
  });
}

// A failed import in the app's own words: the server's text is looked up whole (imports-words.ts); `retry` false leaves out what speaks of Retry.
export const failureSaid = (j: Job, retry: boolean): Said => { const s = saidFor(j.error); return retry ? s : withoutRetry(s); };
export { isLost };

// ── what an import turned into and what it connected to (rwr-import-joinup) ──────────────────────────────────────
//   GET /workbench/intake/outcomes/jobs/{id} and /outcomes/batches/{id}: the person's own, every figure a count of rows at the moment of
//   the read (the server stores and caches none). A null figure means the pipeline writes no such row for that kind of item.
// A 200 that is not the expected shape is a FAILED read. No server or runtime message is ever printed: every
// failure is one of the fixed sentences below.
export type OutcomeLanded = "shared" | "own_private" | "held" | "withdrawn" | "none";
export type OutcomeConnections = {
  gaps: { id: string; text: string; state: string }[];
  sources: { kind: "shared" | "own_private" | "held"; id: string; title: string }[];
  topics: OutcomeTopic[];
};
export type OutcomeTopic = { name: string; links: number };
export type OutcomeQuality = { outcome: string; code: string; score: number | null; floor: number | null };
export type Outcome = {
  jobId: string; landed: { kind: OutcomeLanded; title: string }; reading: string;
  passages: number | null; claims: number | null; topics: number | null; names: number | null; matched: number | null; links: number | null; duplicates: number;
  quality: OutcomeQuality | null; connections: OutcomeConnections; whoSees: "only_me" | "everyone" | "";
};
export type OutcomeTotals = {
  lines: number; shared: number; keptPrivate: number; skipped: number; leftOut: number;
  passages: number | null; claims: number | null; topics: number | null; names: number | null; matched: number | null; links: number | null; duplicates: number;
  found: { topics: OutcomeTopic[]; passed: number; notPassed: number; items: number }; // added up from its items
};
export const OUTCOME_FAILED = "What this import turned into could not be read just now. Try again in a moment.";
export const OUTCOME_GONE = "This item is no longer there, so there is nothing to count.";
export const OUTCOME_FORBIDDEN = "You cannot see what this import turned into.";
export function outcomeProblem(e: unknown): string {
  if (!(e instanceof ApiError)) return OUTCOME_FAILED;
  if (e.status === 403) return OUTCOME_FORBIDDEN;
  if (e.status === 404) return OUTCOME_GONE;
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
  if (!Array.isArray(c.gaps) || !Array.isArray(c.sources) || !Array.isArray(c.topics)) return bad("connections");
  const q = d.quality;
  return {
    jobId: d.job_id, landed: { kind: d.landed.kind, title: str(d.landed.title) }, reading: str(d.reading),
    passages: countOrNull(d.passages, "passages"), claims: countOrNull(d.claims, "claims"), topics: countOrNull(d.topics, "topics"),
    names: countOrNull(d.names, "names"), matched: countOrNull(d.matched, "matched"), links: countOrNull(d.links, "links"), duplicates: countOf(d.duplicates, "duplicates"),
    whoSees: d.who_sees === "everyone" ? "everyone" : d.who_sees === "only_me" ? "only_me" : "",
    quality: q && typeof q === "object" && typeof q.reason_code === "string"
      ? { outcome: str(q.outcome), code: q.reason_code, score: typeof q.score === "number" ? q.score : null, floor: typeof q.floor === "number" ? q.floor : null } : null,
    connections: {
      gaps: c.gaps.map((g: any) => (g && typeof g.id === "string" && typeof g.text === "string" ? { id: g.id, text: g.text, state: str(g.state) } : bad("a gap"))),
      sources: c.sources.map((s: any) => (s && typeof s.id === "string" && SOURCE_KINDS.has(s.kind) && typeof s.title === "string" ? { kind: s.kind, id: s.id, title: s.title } : bad("a connected source"))),
      topics: c.topics.map((t: any) => (t && typeof t.name === "string" ? { name: t.name, links: countOf(t.links, "a topic") } : bad("a topic"))),
    },
  };
}
export function outcomeTotalsOf(d: any): OutcomeTotals {
  const t = d?.totals;
  if (!d || typeof d.id !== "string" || !t || typeof t !== "object" || !Array.isArray(d.items)) return bad("a batch outcome");
  const items: Outcome[] = d.items.filter((i: any) => i?.result).map((i: any) => outcomeOf(i.result)), topics = new Map<string, number>();
  for (const i of items) for (const x of i.connections.topics) topics.set(x.name, (topics.get(x.name) ?? 0) + x.links);
  return {
    lines: countOf(t.lines, "lines"), shared: countOf(t.shared, "shared"), keptPrivate: countOf(t.kept_private, "kept_private"), skipped: countOf(t.skipped, "skipped"),
    leftOut: countOf(t.left_out, "left_out"), passages: countOrNull(t.passages, "passages"), claims: countOrNull(t.claims, "claims"), topics: countOrNull(t.topics, "topics"),
    names: countOrNull(t.names, "names"), matched: countOrNull(t.matched, "matched"), links: countOrNull(t.links, "links"), duplicates: countOf(t.duplicates, "duplicates"),
    found: {
      topics: [...topics].map(([name, links]) => ({ name, links })).sort((a, b) => b.links - a.links || a.name.localeCompare(b.name)).slice(0, 8),
      passed: items.filter((i) => i.quality?.outcome === "shared").length, notPassed: items.filter((i) => i.quality && i.quality.outcome !== "shared").length,
      items: items.filter((i) => i.quality).length,
    },
  };
}
export const readOutcome = async (jobId: string, signal?: AbortSignal): Promise<Outcome> => outcomeOf((await api("GET", `/workbench/intake/outcomes/jobs/${encodeURIComponent(jobId)}`, undefined, { signal })).data);
export const readBatchOutcome = async (batchId: string, signal?: AbortSignal): Promise<OutcomeTotals> => outcomeTotalsOf((await api("GET", `/workbench/intake/outcomes/batches/${encodeURIComponent(batchId)}`, undefined, { signal })).data);
