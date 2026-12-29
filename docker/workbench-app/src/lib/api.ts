// The app's ONE door to the back end: same-origin /workbench/* only (the server in front of it,
// serve.mjs, injects the door key; the browser never holds one). Every screen fetches through here,
// so a test can read exactly what the app asked for (requestLog), and a URL that is not a same-origin
// /workbench/* path is refused before any request is made.
import { pageSubject } from "./page-subject";
export type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

let fetcher: Fetcher = (u, i) => fetch(u, i);
const log: { method: string; url: string }[] = [];

export function setFetcher(f: Fetcher) {
  fetcher = f;
}
export function requestLog() {
  return log;
}
export function clearRequestLog() {
  log.length = 0;
}

// rw-upload-imports-polish (FU-2): the server's clock minus this page's, from the `Date` header of the latest answer. A screen that judges
// how old something the server stamped is (an upload's last piece) reads serverNow(), never Date.now() alone: a page whose clock is
// an hour off would call a running upload quiet. No header (or one that does not parse) leaves the last known difference.
let clockSkew = 0;
export const serverNow = () => Date.now() + clockSkew;
export const resetServerClock = () => { clockSkew = 0; };
function noteServerDate(r: Response) {
  const t = Date.parse(r.headers?.get?.("date") ?? "");
  if (Number.isFinite(t)) clockSkew = t - Date.now();
}

export class ApiError extends Error {
  constructor(public status: number, public body: Record<string, unknown>) {
    super(String(body?.error ?? `HTTP ${status}`));
  }
}

// The URL that will actually leave, or null. fetch() strips ASCII tab / CR / LF from a URL BEFORE it
// resolves dot-segments, so a guard that reads the raw string can be walked past ("/workbench/.<TAB>./admin"
// is /admin on the wire). So: any control character (C0, DEL) or backslash is refused outright, raw or
// percent-encoded, in any decoding; a dot-segment is refused outright, in any decoding; and what is judged
// and logged is the RESOLVED URL: same origin, pathname under /workbench/. A space is NOT a hazard: ids and
// note paths hold them (sent as %20), and a literal "%" is sent as %25 - so a later decode pass that meets
// such a bare "%" ends the decoding instead of refusing (only the FIRST decode must succeed). A raw
// (unencoded) space in the URL is still refused: callers encode. Returns pathname + search of the resolved URL.
const BAD_CHAR = /[\u0000-\u001f\u007f\\]/;
const RAW_BAD = /[\u0000-\u0020\u007f\\]/;
const dotSegment = (p: string) => p.split("/").some((s) => s === ".." || s === ".");
export function resolveWorkbenchUrl(url: string): string | null {
  if (typeof url !== "string" || !url.startsWith("/workbench/") || url.startsWith("//") || RAW_BAD.test(url)) return null;
  const [pathPart] = url.split(/[?#]/);
  let p = pathPart;
  let settled = false;
  for (let i = 0; i < 6; i++) {
    if (BAD_CHAR.test(p) || !p.startsWith("/workbench/") || dotSegment(p)) return null;
    let d: string;
    try {
      d = decodeURIComponent(p);
    } catch {
      if (i === 0) return null;
      // a later pass met a literal "%": decode the well-formed %XX escapes one by one, so a traversal behind it is still seen
      d = p.replace(/%[0-9a-f]{2}/gi, (m) => String.fromCharCode(parseInt(m.slice(1), 16)));
    }
    if (d === p) { settled = true; break; }
    p = d;
  }
  if (!settled) return null; // still changing after the passes: too deeply encoded, refused like the forwarder does
  let u: URL;
  try { u = new URL(url, location.origin); } catch { return null; }
  if (u.origin !== location.origin || !u.pathname.startsWith("/workbench/")) return null;
  return u.pathname + u.search;
}
export function isWorkbenchUrl(url: string): boolean {
  return resolveWorkbenchUrl(url) !== null;
}

function guard(url: string): string {
  const r = resolveWorkbenchUrl(url);
  if (r === null) throw new ApiError(0, { error: `refused: ${JSON.stringify(url)} is not a same-origin /workbench/* path` });
  return r;
}

// rwr-settings-subject: a settings request can say WHO the page is for: the opaque subject id whoami answered (subject_sub), percent-encoded,
// in this header and nothing else (no name, no title). The server refuses the request (412, code subject_changed, a body that names nobody)
// when the session now carries someone else, before it reads or writes anything. api() adds it to EVERY /workbench/settings request itself (below).
export const EXPECT_SUBJECT_HEADER = "x-ob-expect-subject";
export const SUBJECT_CHANGED_STATUS = 412;
export const SUBJECT_CHANGED_CODE = "subject_changed";
export const isSubjectChanged = (e: unknown): boolean =>
  e instanceof ApiError && e.status === SUBJECT_CHANGED_STATUS && e.body?.code === SUBJECT_CHANGED_CODE;
// The path as the server will route it: fully percent-decoded (until stable; a bare "%" ends the decoding as in resolveWorkbenchUrl) and with duplicate
// slashes collapsed, so "/workbench/%73ettings", "/workbench//settings" and a double-encoded form are still judged as settings.
function routedPath(target: string): string {
  let p = target.split(/[?#]/)[0];
  for (let i = 0; i < 8; i++) {
    let d: string;
    try { d = decodeURIComponent(p); } catch { break; } // a bare "%" (sent as %25 by callers) ends the decoding: what is left is judged
    if (d === p) break;
    p = d;
  }
  return p.replace(/\/{2,}/g, "/");
}
export const isSettingsPath = (target: string): boolean => /^\/workbench\/settings(?:\/|$)/.test(routedPath(target));
// signal: abort the request (rwr-doc-details-fid: a read that has not answered by its deadline is given up, not left holding one of the browser's few connections to this server). Every other caller sends none, as before.
export type ApiOptions = { expectSubject?: string | null; signal?: AbortSignal };

// THE ONE DOOR (rwr-callers-subject): every helper below (api, apiForm, putBytes, raw, blob, apiStream) sends through this function, so the guard, the log and the
// subject header are applied in ONE place and a helper cannot skip them. Every request under /workbench/settings carries the subject: an explicit string wins (a
// captured subject: timeline-span's `mine`, a guarded write's click); otherwise the page's subject; none when nobody is signed in (null or "").
function send(method: string, url: string, init: { headers?: Record<string, string>; body?: BodyInit; signal?: AbortSignal } = {}, expectSubject?: string | null): Promise<Response> {
  const target = guard(url);
  log.push({ method, url: target });
  const headers: Record<string, string> = { ...(init.headers ?? {}) };
  const expect = typeof expectSubject === "string" && expectSubject !== "" ? expectSubject : isSettingsPath(target) ? pageSubject() : null;
  if (typeof expect === "string") headers[EXPECT_SUBJECT_HEADER] = encodeURIComponent(expect);
  return fetcher(target, {
    method,
    ...(init.headers !== undefined || Object.keys(headers).length ? { headers } : {}),
    body: init.body,
    credentials: "same-origin",
    cache: "no-store", // the answers are one person's data: the browser must not keep them in its HTTP cache
    ...(init.signal ? { signal: init.signal } : {}),
  });
}

export async function api<T = any>(method: string, url: string, body?: unknown, opts: ApiOptions = {}): Promise<{ status: number; data: T }> {
  const r = await send(method, url, { headers: body === undefined ? {} : { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body), ...(opts.signal ? { signal: opts.signal } : {}) }, opts.expectSubject);
  noteServerDate(r);
  const text = await r.text();
  let data: any = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { text };
  }
  if (!r.ok && r.status !== 207) throw new ApiError(r.status, data);
  return { status: r.status, data };
}

// A multipart POST (a file upload): the same door, the same guard and the same log; the browser sets the
// multipart boundary itself, so no content-type header is given. Errors are ApiErrors, as in api().
export async function apiForm<T = any>(url: string, form: FormData, opts: { signal?: AbortSignal } = {}): Promise<{ status: number; data: T }> {
  const r = await send("POST", url, { body: form, ...(opts.signal ? { signal: opts.signal } : {}) });
  const text = await r.text();
  let data: any = {};
  try { data = text ? JSON.parse(text) : {}; } catch { data = { text }; }
  if (!r.ok) throw new ApiError(r.status, data);
  return { status: r.status, data };
}

// rwr-upload-sessions: a PUT whose body is a file's raw bytes (one piece of an upload), through the same door and log.
export async function putBytes<T = any>(url: string, bytes: Blob): Promise<{ status: number; data: T }> {
  const r = await send("PUT", url, { headers: { "content-type": "application/octet-stream" }, body: bytes });
  const text = await r.text();
  let data: any = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { text };
  }
  if (!r.ok) throw new ApiError(r.status, data);
  return { status: r.status, data };
}

// A GET whose answer may be a FILE: the raw response, through the same door and the same log.
export async function raw(url: string): Promise<Response> {
  return await send("GET", url);
}

// A request whose good answer is a FILE (audio): the bytes as a Blob with their content type, through the same door, guard
// and log. A refusal is an ApiError (its JSON body when it has one), as in api().
export async function blob(method: "GET" | "POST", url: string): Promise<{ blob: Blob; type: string }> {
  const r = await send(method, url);
  if (!r.ok) {
    let data: any = {};
    try { data = JSON.parse(await r.text()); } catch { data = {}; }
    throw new ApiError(r.status, data);
  }
  return { blob: await r.blob(), type: r.headers.get("content-type") ?? "" };
}

// A GET whose answer is a server-sent event stream (rwr-research-runs): the same door, guard and log as every other call.
// Calls `onEvent(name, data)` for each event until the stream ends, the signal aborts or an error ends it; resolves with
// the HTTP status (0 when the request itself failed). Nothing is kept; a parse failure of one event is skipped.
export async function apiStream(url: string, onEvent: (name: string, data: string) => void, signal: AbortSignal): Promise<number> {
  guard(url); // a refused url throws here (as before), not as a failed request
  let r: Response;
  try {
    r = await send("GET", url, { headers: { accept: "text/event-stream" }, signal });
  } catch {
    return 0;
  }
  if (!r.ok || !r.body) { try { await r.body?.cancel(); } catch { /* nothing */ } return r.status; }
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i: number;
      while ((i = buf.search(/\r?\n\r?\n/)) >= 0) {
        const block = buf.slice(0, i);
        buf = buf.slice(i).replace(/^\r?\n\r?\n/, "");
        let name = "message";
        const data: string[] = [];
        for (const line of block.split(/\r?\n/)) {
          if (line.startsWith("event:")) name = line.slice(6).trim();
          else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
        }
        if (data.length) onEvent(name, data.join("\n"));
      }
    }
  } catch { /* aborted or the connection dropped: the caller decides whether to reconnect */ }
  return r.status;
}
