// rwr-upload-sessions: a file larger than one request takes goes up in pieces (the server: workbench
// src/uploads/sessions.ts, /workbench/contract/uploads). Start with the file's name, size and SHA-256; send each piece
// at its offset; after a dropped connection read the status and continue from its next_offset; finish with where the file
// lands (as POST /workbench/intake/add takes it). The server verifies size and SHA-256 and makes ONE add job.
// The Imports screen sends a file above SINGLE_REQUEST_LIMIT through here.
import { api, ApiError, putBytes } from "./api";
import { Sha256 } from "./sha256";

// the intake add route's own file limit (workbench src/intake/routes.ts maxFileBytes, 25 MB): a file at most this size goes
// in one request; above it, in pieces
export const SINGLE_REQUEST_LIMIT = 25 * 1024 * 1024;
export const needsPieces = (f: { size: number }) => f.size > SINGLE_REQUEST_LIMIT;

const BASE = "/workbench/contract/uploads";
const stopped = (signal?: AbortSignal) => {
  if (signal?.aborted) throw new DOMException("the upload was stopped", "AbortError");
};

export interface UploadTarget {
  refinery_id?: string;
  path?: string;
  content_type?: string;
  who_sees?: string; // rw-imports-any-place: only_me | everyone; with it the target is optional (none = the library)
}
export interface UploadOptions extends UploadTarget {
  onProgress?: (bytesReceived: number, size: number) => void;
  signal?: AbortSignal;
  retries?: number; // consecutive failed attempts tolerated before giving up (default 5)
  retryDelayMs?: number; // the first wait before a retry; doubles each time (default 1000)
  onStart?: (id: string) => void; // the upload's id once the server has it (so a caller can resume it after a drop)
  resumeId?: string; // an upload started earlier (this page reloaded): continue it instead of starting again
  before?: () => Promise<void>; // asked immediately before the two writes that make something (the start, the finish); a throw ends the upload there
  adopt?: boolean; // no id known (the answer to the start was lost): before starting, continue an open upload of the same name, size and sha256
}

// A failure on THIS machine (the file cannot be read, the hash cannot be made): nothing was sent, so it is never a dropped connection
// and Resume would not help. The screen shows its message and offers no Resume.
export class UploadLocalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UploadLocalError";
  }
}

// The server ended this upload and said why (state "failed", for example the other window's sha256 refusal): not a dropped
// connection, so Resume would not help. The screen shows its message and offers no Resume.
export class UploadRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UploadRefused";
  }
}

const HASH_CHUNK = 8 * 1024 * 1024;
const hex = (bytes: Uint8Array) => Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
// WebCrypto takes the whole file in one buffer; it exists only in a secure context (https, or localhost). The LAN door is plain http, so
// there the same digest is made by the bundled pure-JS SHA-256 a chunk at a time (the page stays alive between chunks).
export async function sha256Hex(file: Blob, signal?: AbortSignal): Promise<string> {
  try {
    if (typeof crypto !== "undefined" && crypto.subtle && typeof crypto.subtle.digest === "function") {
      return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", await file.arrayBuffer())));
    }
    const h = new Sha256();
    for (let at = 0; at < file.size; at += HASH_CHUNK) {
      if (signal?.aborted) throw new DOMException("the upload was stopped", "AbortError");
      h.update(new Uint8Array(await file.slice(at, Math.min(file.size, at + HASH_CHUNK)).arrayBuffer()));
    }
    return h.hex();
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") throw e;
    throw new UploadLocalError("This file could not be read here, so it was not sent. Choose it again.");
  }
}

// a refusal the server explained (4xx) ends the upload; a dropped connection or a 5xx is retried from the status
// rw-upload-inflight-cap (FU-e): two refusals say "try again in a moment" and are retried like a dropped connection: 409 "a piece is
// arriving already" (detail.inflight) and 400 "the piece did not arrive within N s" (detail.timeout_ms)
const retryLater = (e: unknown) => {
  if (!(e instanceof ApiError)) return false;
  const d = e.body?.detail as { inflight?: boolean; timeout_ms?: number } | undefined;
  return (e.status === 409 && d?.inflight === true) || (e.status === 400 && typeof d?.timeout_ms === "number");
};
const retryable = (e: unknown) => !(e instanceof ApiError) || e.status === 0 || e.status >= 500 || retryLater(e);

// D6: a finish sent again while the first is still joining the pieces is answered 409 "being finished already" (state
// "finishing"): that is progress, not a failure. Wait on the status until it ends: done (the job) or failed (the reason).
const beingFinished = (e: unknown) =>
  e instanceof ApiError && e.status === 409 && (e.body?.detail as { state?: string } | undefined)?.state === "finishing";

async function waitForFinish(url: string, delay0: number, signal?: AbortSignal): Promise<string> {
  for (let wait = Math.max(0, delay0); ; wait = Math.min(wait * 2 || 250, 5000)) {
    stopped(signal);
    await new Promise((r) => setTimeout(r, wait));
    stopped(signal); // after every await, before the next request
    const st = (await api("GET", url)).data;
    if (st.state === "done" && st.job_id) return String(st.job_id);
    if (st.state === "failed") throw new UploadRefused(String(st.reason || "the upload failed"));
    if (st.state !== "finishing") throw new UploadRefused(`the upload is ${st.state}: ${st.reason ?? "it cannot be finished"}`);
  }
}

export async function uploadInPieces(file: File, opts: UploadOptions = {}): Promise<{ upload_id: string; job_id: string }> {
  const retries = opts.retries ?? 5;
  const delay0 = opts.retryDelayMs ?? 1000;
  stopped(opts.signal); // a screen that is gone (another person is on the page) starts nothing
  const listed = (await api("GET", BASE)).data;
  stopped(opts.signal);
  const limits = listed.limits as { piece_bytes: number };
  const piece = Math.max(1, Number(limits?.piece_bytes) || 8 * 1024 * 1024);
  let id = opts.resumeId ?? "";
  if (!id) {
    const sha = await sha256Hex(file, opts.signal);
    stopped(opts.signal);
    if (opts.adopt) {
      // the answer to an earlier start was lost: that upload exists on the server, so continue it rather than make a second one
      const mine = (Array.isArray(listed.uploads) ? listed.uploads : []).find((u: any) => u?.state === "open" && u.filename === file.name && Number(u.size) === file.size && String(u.sha256).toLowerCase() === sha);
      if (mine) id = String(mine.id);
    }
    if (!id) {
      await opts.before?.();
      stopped(opts.signal);
      const started = await api("POST", BASE, { filename: file.name, size: file.size, sha256: sha });
      id = String(started.data.id);
      opts.onStart?.(id); // told BEFORE any further request, so a stop right after still leaves the id with the caller
      stopped(opts.signal);
    }
  }
  opts.onStart?.(id);
  const url = `${BASE}/${encodeURIComponent(id)}`;
  let failures = 0;
  let next = 0;
  let resync = true;
  while (true) {
    stopped(opts.signal);
    try {
      if (resync) {
        const st = (await api("GET", url)).data;
        stopped(opts.signal); // after the status read, before the piece: a person switch in between must send nothing
        next = Number(st.next_offset);
        opts.onProgress?.(Number(st.received), file.size);
        resync = false;
      }
      if (next >= file.size) break;
      const st = (await putBytes(`${url}/pieces?offset=${next}`, file.slice(next, Math.min(file.size, next + piece)))).data;
      stopped(opts.signal);
      next = Number(st.next_offset);
      opts.onProgress?.(Number(st.received), file.size);
      failures = 0;
    } catch (e) {
      if (opts.signal?.aborted) throw new DOMException("the upload was stopped", "AbortError"); // a stop is never retried
      // another window finished (or is finishing) this very upload while this one was still sending: no piece is wanted any more, and it is
      // not a failure; the finish below answers its job, or (409 finishing) waits on the status for the job or the server's reason
      if (e instanceof ApiError && e.status === 409) {
        const st = (e.body?.detail as { state?: string } | undefined)?.state;
        if (st === "done" || st === "finishing") break;
      }
      if (!retryable(e) || ++failures > retries) throw e;
      await new Promise((r) => setTimeout(r, delay0 * 2 ** (failures - 1)));
      stopped(opts.signal);
      resync = true; // what arrived is what the server says arrived
    }
  }
  const target: UploadTarget = {};
  if (opts.refinery_id) target.refinery_id = opts.refinery_id;
  if (opts.path) target.path = opts.path;
  if (opts.content_type) target.content_type = opts.content_type;
  if (opts.who_sees) target.who_sees = opts.who_sees;
  failures = 0;
  while (true) {
    stopped(opts.signal);
    await opts.before?.();
    stopped(opts.signal);
    try {
      const done = await api("POST", `${url}/finish`, target);
      return { upload_id: id, job_id: String(done.data.job_id) };
    } catch (e) {
      // a finish resent after a dropped answer gets the same job back (the server is idempotent there); one resent while the
      // first is still joining waits for it
      if (opts.signal?.aborted) throw new DOMException("the upload was stopped", "AbortError");
      if (beingFinished(e)) return { upload_id: id, job_id: await waitForFinish(url, delay0, opts.signal) };
      if (!retryable(e) || ++failures > retries) throw e;
      await new Promise((r) => setTimeout(r, delay0 * 2 ** (failures - 1)));
    }
  }
}
