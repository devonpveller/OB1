// A fake of the workbench's intake routes for the Imports screen's tests (rwr-imports): the SAME logic runs behind the
// vitest fetcher and the e2e stub, so the two cannot drift from each other, and it copies the REAL server's answers
// (workbench/src/intake/routes.ts, repo.ts, pipeline.ts; documents/repo.ts owned()): same JSON shapes, same status
// codes, same refusal texts, and 404 {"error":"no such job"} for another person's job exactly as for a missing one.
// test/imports-drift.test.ts reads the server's source and fails when a constant or a message here stops matching it.
// WHO is the identity seam's subject (a string); a request body never names one.

import { uid } from "./docs-fake.mjs";

export const ACTIVE = ["queued", "fetching", "extracting", "embedding", "linking", "holding"];
export const CANCELLABLE = ["queued", "fetching", "extracting"];
export const KINDS = ["import", "add", "chunk", "extract", "entity"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// rwr-imports-server-api: a job is retried ONCE (intake/repo.ts MAX_ATTEMPTS, RETRIED_ALREADY)
export const MAX_ATTEMPTS = 2;
export const RETRIED_ALREADY = "this job was already retried once, so it cannot be retried again: add the link or file again as a new item";

export function actionsOf(status) {
  if (CANCELLABLE.includes(status)) return { actions: ["cancel"], primary: "cancel" };
  if (ACTIVE.includes(status)) return { actions: [], primary: "wait" };
  if (status === "failed" || status === "cancelled") return { actions: ["retry"], primary: "retry" };
  return { actions: [], primary: "open" };
}

// rw-upload-sessions-imports: the upload-session routes (workbench/src/uploads/sessions.ts, contracts/routes/uploads.ts) as far as the
// Imports screen meets them: the caller's own sessions (another person's is the same 404 as a missing one), the 500 MB file limit,
// the 1 GB unfinished quota, the type rule at the first piece, the finish that makes ONE add job.
export const MB = 1024 * 1024;
export const UPLOAD_LIMITS = { max_file_bytes: 500 * MB, max_unfinished_bytes: 1024 * MB, max_piece_bytes: 16 * MB, piece_bytes: 8 * MB, abandon_hours: 24 };
export const NO_SUCH_UPLOAD = "no such upload";
// rwr-import-batch-api (workbench/src/batch/*, contracts/routes/import_batch.ts): the batch routes as far as the Imports screen meets them.
export const WHO_SEES_ASK = "choose who sees what you add: who_sees is only_me or everyone";
export const NOT_A_LINK = "not a web link: a link starts with http:// or https://";
export const MAX_BATCH_LINES = 100;
export const MAX_BATCH_FILES = 20;
export const NO_SUCH_IMPORT = "no such import"; // rwr-import-joinup: the outcome routes' one 404 (another person's, a missing one, a malformed id)
const UP = "/workbench/contract/uploads";

export function createFake() {
  let n = 0;
  const uploads = new Map(); // id -> { owner, filename, size, sha256, state, reason, job_id, pieces: Map<offset,{length,head}>, created }
  const jobs = new Map();
  const batches = new Map(); // id -> { id, owner, kind, who_sees }
  const outcomes = new Map(); // job id -> the outcome body the real route would answer (rwr-import-joinup); the test sets it
  const batchOutcomes = new Map(); // batch id -> the batch outcome body
  const attention = new Map(); // owner -> "on" | "paused" | "off" (absent = off: the caller's switch is off until they turn it on)
  const docs = []; // { owner, path, title, refinery: bool }
  const ideas = []; // { owner, id, title, status }
  const inlets = []; // { owner, kind, created } - the caller's own connections (slot 600's inlet_connections_of)
  const log = []; // every call the fake answered: { who, method, path }
  const id = () => "00000000-0000-4000-8000-" + String(++n).padStart(12, "0");
  const iso = (ms) => new Date(ms).toISOString();
  const str = (v) => (v == null ? "" : String(v));

  const seed = (owner, f = {}) => {
    const now = Date.now();
    const j = { id: id(), owner, mode: "add", origin: "workspace", status: "held", url: null, filename: null, content_type: null, refinery_id: null, doc_path: null,
      source_id: null, held_source_id: null, error: null, attempts: 1, created: now, updated: now, ...f };
    if (typeof j.created === "string") j.created = Date.parse(j.created);
    if (typeof j.updated === "string") j.updated = Date.parse(j.updated);
    jobs.set(j.id, j);
    return j;
  };
  const shape = (j) => ({
    kind: j.mode, id: j.id, status: j.status, state: ACTIVE.includes(j.status) ? "loading" : "current", created_at: iso(j.created), updated_at: iso(j.updated),
    detail: { mode: j.mode, origin: j.origin, source_id: j.source_id, target_notebook: null, error: j.error, staged: false, committed: false, duplicate: false,
      url: j.url, filename: j.filename, content_type: j.content_type, refinery_id: j.refinery_id, doc_path: j.doc_path, held_source_id: j.held_source_id, attempts: j.attempts,
      phase: j.status, batch_id: j.batch_id ?? null, who_sees: j.batch_id ? batches.get(j.batch_id)?.who_sees ?? null : null,
      // rw-imports-any-place: what came of the check an item for Everyone goes through, and how little text could be read (null: enough, or not finished)
      decision: j.batch_id ? j.decision ?? null : null, little_text_chars: j.status === "done" || j.status === "held" ? j.little_text_chars ?? null : null,
      // every line sent with it; and whether its item is in the shared library already (then there is nothing to cancel)
      batch_totals: totalsOf(j.batch_id), landed_shared: !!j.landed_shared, ...(j.landed_shared && ACTIVE.includes(j.status) ? { actions: [], primary: "wait" } : actionsOf(j.status)) },
  });
  const totalsOf = (batchId) => {
    const items = batches.get(batchId)?.items;
    return items ? { lines: items.length, skipped: items.filter((i) => i.outcome === "skipped").length, left_out: items.filter((i) => i.outcome === "left_out").length } : null;
  };
  const mine = (who, kind, jid) => {
    const j = UUID.test(jid) ? jobs.get(String(jid).toLowerCase()) : null;
    return j && j.owner === who && j.mode === kind ? j : null;
  };
  const touch = (j, f) => Object.assign(j, f, { updated: Date.now() });
  // the test's own control of the pipeline (the real one runs in the server): move a job along
  const set = (jid, status, error = null) => touch(jobs.get(jid), { status, error });

  // ... and land it, as the runner does: `decision` = "shared" | "kept_private" | "kept_checks" (an item for Everyone), `little` = characters read when little
  const land = (jid, { decision = null, little = null, score = 0.81, floor = 0.6 } = {}) => {
    const j = jobs.get(jid);
    const code = decision === "shared" ? "cleared" : decision;
    return touch(j, { status: j.refinery_id || j.doc_path ? "held" : "done", error: null, little_text_chars: little,
      decision: decision ? { outcome: decision === "shared" ? "shared" : "kept_private", reason_code: code, score: decision === "kept_checks" ? null : score, floor: decision === "kept_checks" ? null : floor } : null });
  };
  // WHERE an item lands (intake/routes.ts targetOf, documents/refinery.ts importDocument): an idea that is not archived, or a live document of the
  // person's own - prepared for sources or not (the import prepares it). Archived, removed, missing and another person's are one answer.
  const placed = (who, refineryId, dpath) => {
    if (refineryId && dpath) return { status: 400, body: { error: "a refinery or a document, not both" } };
    if (refineryId) return ideas.some((i) => i.owner === who && i.status !== "archived" && i.id === refineryId.toLowerCase()) ? { refinery_id: refineryId.toLowerCase(), doc_path: null }
      : { status: 404, body: { error: "no such refinery (an add joins one of your existing refineries)" } };
    const d = docs.find((x) => x.path === dpath && x.owner === who);
    return d && !/(^|\/)\.(trash|archive)\//.test(dpath) ? { refinery_id: null, doc_path: dpath } : { status: 404, body: { error: "no such document" } };
  };
  const known = new Map(); // a link that is there already -> the reason the batch gives when it skips it (the test sets it)
  const knownKind = (reason) => (/shared library/.test(reason) ? "shared" : /your ideas/.test(reason) ? "held" : "own");
  // the paste, line by line (workbench/src/batch/plan.ts): the import and the look before it use the same rule. With skip_known false only a page
  // that Everyone would find twice is still skipped.
  const linePlan = (text, whoSees, skipKnown) => {
    const seen = new Map();
    return text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l, i) => {
      let u = null;
      try { u = new URL(l); } catch { /* below */ }
      if (!u || (u.protocol !== "http:" && u.protocol !== "https:")) return { input: l, left_out: NOT_A_LINK };
      const had = known.get(u.href), at = { input: l, known: had ? knownKind(had) : null };
      if (seen.has(u.href)) return { ...at, skipped: "already earlier in this paste", repeats: seen.get(u.href) };
      if (had && (skipKnown || (whoSees === "everyone" && at.known === "shared"))) return { ...at, skipped: had };
      seen.set(u.href, i + 1);
      return { ...at, url: l };
    });
  };
  const received = (u) => [...u.pieces.values()].reduce((a, p) => a + p.length, 0);
  const nextOffset = (u) => { let at = 0; const offs = new Map([...u.pieces.entries()].map(([o, p]) => [Number(o), p.length])); while (offs.has(at)) at += offs.get(at); return Math.min(at, u.size); };
  const uview = (u) => ({ id: u.id, filename: u.filename, size: u.size, sha256: u.sha256, state: u.state, received: received(u), next_offset: nextOffset(u), missing: [], missing_ranges: 0,
    pieces: u.pieces.size, reason: u.reason, job_id: u.job_id, created_at: iso(u.created), updated_at: iso(u.updated), expires_at: iso(u.updated + 24 * 3600 * 1000) });
  // the server counts open and finishing uploads AND finished ones whose add job has not held its source (sessions.ts `unfinished`)
  const counts = (u) => u.state === "open" || u.state === "finishing" || (u.state === "done" && !["held", "done"].includes(jobs.get(u.job_id)?.status));
  const unfinished = (who) => [...uploads.values()].filter((u) => u.owner === who && counts(u)).reduce((a, u) => a + u.size, 0);
  // finish the upload: make the ONE add job (the finish route's last step); null when the add refuses
  const complete = (who, u, target) => {
    const first = u.pieces.get(0);
    if (target.who_sees) { // with who_sees the target may be neither (the library), and the one item belongs to a batch
      const r = handle({ who, method: "POST", path: "/workbench/intake/batch/files", form: { files: { name: u.filename, head: first?.head ?? "" }, who_sees: target.who_sees, ...(target.path ? { path: target.path } : {}), ...(target.refinery_id ? { refinery_id: target.refinery_id } : {}) } });
      if (r.status !== 202) return r;
      u.state = "done"; u.job_id = r.body.items[0].job.id; u.pieces.clear(); u.updated = Date.now();
      return null;
    }
    const r = handle({ who, method: "POST", path: "/workbench/intake/add", form: { file: { name: u.filename, head: first?.head ?? "" }, ...(target.path ? { path: target.path } : {}), ...(target.refinery_id ? { refinery_id: target.refinery_id } : {}) } });
    if (r.status !== 202) return r;
    u.state = "done"; u.job_id = r.body.job_id; u.pieces.clear(); u.updated = Date.now();
    return null;
  };
  // the test's own control: another finish is joining this upload's pieces (the next `polls` status reads still say finishing)
  const startFinishing = (uid, polls, target = {}) => { const u = uploads.get(uid); u.state = "finishing"; u.polls = polls; u.target = target; u.updated = Date.now(); };
  const busy = []; // { offset, times }: the next PUTs at this offset are refused as "a piece is arriving already" (the in-flight cap)
  const myUpload = (who, uid) => { const u = UUID.test(uid) ? uploads.get(String(uid).toLowerCase()) : null; return u && u.owner === who ? u : null; };

  function handleUpload({ who, method, path, query, json, bytes }) {
    let m;
    if (path === UP && method === "GET") {
      return { status: 200, body: { uploads: [...uploads.values()].filter((u) => u.owner === who).sort((a, b) => b.created - a.created).map(uview), unfinished_bytes: unfinished(who), limits: UPLOAD_LIMITS } };
    }
    if (path === UP && method === "POST") {
      const size = json.size, filename = str(json.filename).trim();
      if (!filename) return { status: 400, body: { error: "the file name is required: one name of at most 255 characters, no folder and no control character" } };
      if (!Number.isSafeInteger(size) || size <= 0) return { status: 400, body: { error: "size is the file's length in bytes (a whole number above 0)" } };
      if (size > UPLOAD_LIMITS.max_file_bytes) return { status: 413, body: { error: `the file is ${size} bytes; one upload is at most ${UPLOAD_LIMITS.max_file_bytes} bytes`, detail: { limit: UPLOAD_LIMITS.max_file_bytes } } };
      const used = unfinished(who);
      if (used + size > UPLOAD_LIMITS.max_unfinished_bytes) {
        return { status: 409, body: { error: `your unfinished uploads already come to ${used} bytes; with this one they would pass your limit of ${UPLOAD_LIMITS.max_unfinished_bytes} bytes: finish or cancel one first`, detail: { unfinished_bytes: used, limit: UPLOAD_LIMITS.max_unfinished_bytes } } };
      }
      if (!/^[0-9a-f]{64}$/i.test(str(json.sha256).trim())) return { status: 400, body: { error: "sha256 is the file's SHA-256 as 64 hexadecimal characters" } };
      const u = { id: id(), owner: who, filename, size, sha256: str(json.sha256).trim().toLowerCase(), state: "open", reason: null, job_id: null, pieces: new Map(), created: Date.now(), updated: Date.now() };
      uploads.set(u.id, u);
      return { status: 201, body: uview(u) };
    }
    if ((m = path.match(/^\/workbench\/contract\/uploads\/([^/]+)(\/pieces|\/finish)?$/))) {
      const u = myUpload(who, decodeURIComponent(m[1]));
      if (!u) return { status: 404, body: { error: NO_SUCH_UPLOAD } };
      if (!m[2] && method === "GET") {
        if (u.state === "finishing" && u.polls-- <= 0) complete(who, u, u.target ?? {}); // the other finish has joined the pieces
        return { status: 200, body: uview(u) };
      }
      if (!m[2] && method === "DELETE") {
        if (u.state === "finishing") return { status: 409, body: { error: "this upload is being finished; it can be cancelled once that ends", detail: { state: u.state } } };
        if (u.state === "done") return { status: 409, body: { error: "this upload is finished: it is an add job now (cancel that from the queue)", detail: { state: u.state, job_id: u.job_id } } };
        uploads.delete(u.id); return { status: 200, body: { id: u.id, cancelled: true } };
      }
      if (m[2] === "/pieces" && method === "PUT") {
        if (u.state !== "open") return { status: 409, body: { error: `this upload is ${u.state}: it takes no more pieces${u.reason ? ` (${u.reason})` : ""}`, detail: { state: u.state } } };
        const off = Number(query.offset);
        if (!Number.isInteger(off) || off < 0) return { status: 400, body: { error: "offset is the piece's first byte in the file (a whole number from 0)" } };
        if (off >= u.size) return { status: 416, body: { error: `offset ${off} is outside the file (it is ${u.size} bytes)`, detail: { size: u.size } } };
        const b = busy.find((x) => x.offset === off && x.times > 0);
        if (b) { b.times--; return { status: 409, body: { error: "a piece is arriving already: wait for it to finish, then send this one again", detail: { inflight: true } } }; }
        const len = bytes?.length ?? 0;
        if (len > UPLOAD_LIMITS.max_piece_bytes) return { status: 413, body: { error: `a piece is at most ${UPLOAD_LIMITS.max_piece_bytes} bytes`, detail: { limit: UPLOAD_LIMITS.max_piece_bytes } } };
        if (len === 0) return { status: 400, body: { error: "the piece is empty" } };
        if (off + len > u.size) return { status: 416, body: { error: `the piece at offset ${off} (${len} bytes) runs past the end of the file (it is ${u.size} bytes)`, detail: { size: u.size } } };
        for (const [o, p] of u.pieces) { // a piece that overlaps another is refused; the same offset and length again replaces it
          if (Number(o) === off && p.length === len) continue;
          if (off < Number(o) + p.length && Number(o) < off + len) return { status: 409, body: { error: `the piece at offset ${off} (${len} bytes) overlaps the piece already received at offset ${o} (${p.length} bytes)`, detail: { overlaps: { offset: Number(o), length: p.length } } } };
        }
        if (off === 0) { // the intake's type rule over the first bytes
          const head = str(bytes?.head).trimStart().toLowerCase(), name = u.filename.toLowerCase();
          const ok = head.startsWith("%pdf-") || (/\.(html?|xhtml)$/.test(name) && head.startsWith("<"));
          if (!ok) { u.state = "failed"; u.reason = "a file add is a PDF or a saved web page (a YouTube transcript is added by its link)"; u.pieces.clear(); return { status: 415, body: { error: u.reason, detail: { content_types: ["web_article", "pdf", "youtube_transcript"] } } }; }
        }
        u.pieces.set(off, { length: len, head: str(bytes?.head) });
        u.updated = Date.now();
        return { status: 200, body: uview(u) };
      }
      if (m[2] === "/finish" && method === "POST") {
        if (u.state === "done") return { status: 202, body: { upload: uview(u), job_id: u.job_id } };
        if (u.state === "finishing") return { status: 409, body: { error: "this upload is being finished already", detail: { state: u.state } } };
        if (u.state !== "open") return { status: 409, body: { error: `this upload ${u.state}: ${u.reason ?? "it cannot be finished"}`, detail: { state: u.state } } };
        if (received(u) < u.size) return { status: 409, body: { error: `the file is not complete: ${u.size - received(u)} of its ${u.size} bytes have not arrived; send them, then finish again` } };
        if (u.corrupt) { u.state = "failed"; u.reason = `the joined file's sha256 is ${"0".repeat(64)}, not the ${u.sha256} declared: a piece was not the file's; start the upload again`; u.pieces.clear(); return { status: 422, body: { error: u.reason } }; }
        const refused = complete(who, u, json);
        if (refused) return { status: refused.status, body: refused.body };
        return { status: 202, body: { upload: uview(u), job_id: u.job_id } };
      }
    }
    return null;
  }

  function handle({ who, method, path, query = {}, json = {}, form = null, bytes = null }) {
    log.push({ who, method, path });
    let m;
    if (path === UP || path.startsWith(UP + "/")) return handleUpload({ who, method, path, query, json, bytes });
    if (method === "GET" && path === "/workbench/intake/jobs") {
      const kinds = str(query.kinds).split(",").map((k) => k.trim()).filter(Boolean);
      const bad = kinds.filter((k) => !KINDS.includes(k));
      if (bad.length) return { status: 400, body: { error: `not a queue the panel shows: ${bad.join(", ")}`, kinds: KINDS } };
      const lim = Math.min(Math.max(parseInt(query.limit ?? "", 10) || 50, 1), 200);
      const out = [];
      for (const k of ["import", "add"]) {
        if (kinds.length && !kinds.includes(k)) continue;
        out.push(...[...jobs.values()].filter((j) => j.owner === who && j.mode === k && (!query.state || j.status === query.state))
          .sort((a, b) => b.created - a.created).slice(0, lim).map(shape));
      }
      out.sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at));
      return { status: 200, body: { jobs: out } };
    }
    if (method === "POST" && (m = path.match(/^\/workbench\/intake\/jobs\/([a-z]+)\/([^/]+)\/(retry|cancel)$/))) {
      const [, kind, jid, verb] = m;
      const j = KINDS.includes(kind) ? mine(who, kind, decodeURIComponent(jid)) : null;
      if (!j) return { status: 404, body: { error: "no such job" } };
      if (verb === "cancel") {
        if (!actionsOf(j.status).actions.includes("cancel")) return { status: 409, body: { error: `a ${j.status} ${j.mode} job cannot be cancelled` } };
        touch(j, { status: "cancelled", error: "cancelled by the user" });
        return { status: 200, body: { job: shape(j) } };
      }
      if (!actionsOf(j.status).actions.includes("retry")) return { status: 409, body: { error: `a ${j.status} ${j.mode} job cannot be retried` } };
      if (j.attempts >= MAX_ATTEMPTS) return { status: 409, body: { error: RETRIED_ALREADY } };
      touch(j, { status: "queued", error: null, attempts: j.attempts + 1 });
      return { status: 202, body: { job: shape(j) } };
    }
    if (method === "POST" && path === "/workbench/intake/add") {
      const b = form ?? json;
      const url = str(b.url).trim(), refineryId = str(b.refinery_id).trim(), dpath = str(b.path).trim();
      const file = form && b.file && typeof b.file === "object" ? b.file : null;
      if (!url && !file) return { status: 400, body: { error: "a link or a file is required" } };
      if (url && file) return { status: 400, body: { error: "a link or a file, not both" } };
      if (url) {
        let u = null;
        try { u = new URL(url); } catch { /* below */ }
        if (!u || (u.protocol !== "http:" && u.protocol !== "https:")) return { status: 400, body: { error: "the link must be an http or https address" } };
      }
      const my = ideas.filter((i) => i.owner === who && i.status !== "archived").map((i) => ({ id: i.id, title: i.title }));
      if (!refineryId && !dpath) return { status: 400, body: { error: "choose the refinery it joins (a user add lands only in an existing idea refinery)", needs: "refinery_id", refineries: my } };
      const at = placed(who, refineryId, dpath);
      if (at.status) return at;
      if (file) {
        const name = str(file.name).toLowerCase();
        const head = str(file.head).trimStart().toLowerCase();
        const type = head.startsWith("%pdf-") ? "pdf" : /\.(html?|xhtml)$/.test(name) && head.startsWith("<") ? "web_article" : null;
        if (!type) return { status: 415, body: { error: "a file add is a PDF or a saved web page (a YouTube transcript is added by its link)", content_types: ["web_article", "pdf", "youtube_transcript"] } };
      }
      const j = seed(who, { mode: "add", status: "queued", url: url || null, filename: file ? file.name : null, ...at });
      return { status: 202, body: { job_id: j.id, kind: "add", status: "queued", origin: "workspace" } };
    }
    if (method === "GET" && path === "/workbench/contract/attention") {
      return { status: 200, body: { state: attention.get(who) ?? "off", asked: attention.has(who), rows: 0, untracked: [], notice: {} } };
    }
    if (method === "POST" && (path === "/workbench/intake/batch" || path === "/workbench/intake/batch/files" || path === "/workbench/intake/batch/check")) {
      const files = path.endsWith("/files");
      const b = form ?? json;
      if (b.who_sees !== "only_me" && b.who_sees !== "everyone") return { status: 400, body: { error: WHO_SEES_ASK } };
      const refineryId = str(b.refinery_id).trim(), dpath = str(b.path).trim();
      const list = Array.isArray(b.files) ? b.files : b.files ? [b.files] : [], text = str(b.text);
      const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      if (files && !list.length) return { status: 400, body: { error: "choose at least one file" } };
      if (files && list.length > MAX_BATCH_FILES) return { status: 400, body: { error: `at most ${MAX_BATCH_FILES} files to a batch: this has ${list.length}; split it` } };
      if (!files && !lines.length) return { status: 400, body: { error: "paste at least one link" } };
      if (!files && lines.length > MAX_BATCH_LINES) return { status: 400, body: { error: `at most ${MAX_BATCH_LINES} links to a batch: this paste has ${lines.length}; split it` } };
      const at = refineryId || dpath ? placed(who, refineryId, dpath) : { refinery_id: null, doc_path: null };
      if (at.status) return at;
      if (path.endsWith("/check")) {
        return { status: 200, body: { lines: linePlan(text, b.who_sees, b.skip_known !== false).map((l, i) => ({ position: i + 1, outcome: l.left_out ? "left_out" : l.skipped ? "skipped" : "job",
          reason: l.left_out ?? l.skipped ?? null, repeats: l.repeats ?? null, known: l.known ?? null })) } };
      }
      const batch = { id: id(), owner: who, kind: files ? "files" : "links", who_sees: b.who_sees };
      let items = [];
      if (files) {
        items = list.map((f) => {
          const name = str(f.name).toLowerCase(), head = str(f.head).trimStart().toLowerCase();
          const ok = head.startsWith("%pdf-") || (/\.(html?|xhtml)$/.test(name) && head.startsWith("<"));
          return ok ? { input: f.name, file: f.name } : { input: f.name, left_out: "a file add is a PDF or a saved web page: this file is neither" };
        });
      } else {
        items = linePlan(text, b.who_sees, b.skip_known !== false);
      }
      batches.set(batch.id, batch);
      const out = items.map((it, i) => {
        if (it.url || it.file) {
          const j = seed(who, { mode: "add", status: "queued", url: it.url ?? null, filename: it.file ?? null, batch_id: batch.id, ...at });
          return { position: i + 1, input: it.input, outcome: "job", reason: null, job: { id: j.id, status: "queued", error: null }, existing: null, landed: null, decision: null };
        }
        return { position: i + 1, input: it.input, outcome: it.left_out ? "left_out" : "skipped", reason: it.left_out ?? it.skipped, job: null, existing: null, landed: null, decision: null };
      });
      batch.items = out;
      const n = (o) => out.filter((x) => x.outcome === o).length;
      return { status: 202, body: { id: batch.id, kind: batch.kind, who_sees: batch.who_sees, created_at: iso(Date.now()),
        totals: { lines: out.length, jobs: n("job"), left_out: n("left_out"), skipped: n("skipped"), queued: n("job"), running: 0, landed: 0, failed: 0, cancelled: 0 }, items: out } };
    }
    const bm = /^\/workbench\/intake\/batches\/([^/]+)$/.exec(path);
    if (method === "GET" && bm) {
      const b = UUID.test(bm[1]) ? batches.get(bm[1].toLowerCase()) : null;
      return b && b.owner === who && b.items ? { status: 200, body: { id: b.id, kind: b.kind, who_sees: b.who_sees, created_at: iso(Date.now()), totals: totalsOf(b.id), items: b.items } } : { status: 404, body: { error: "no such batch" } };
    }
    const om = /^\/workbench\/intake\/outcomes\/(jobs|batches)\/([^/]+)$/.exec(path);
    if (method === "GET" && om) {
      // the person's own only: another person's, a missing one and a malformed id are one and the same 404 (workbench/src/outcome/repo.ts)
      const miss = { status: 404, body: { error: NO_SUCH_IMPORT } };
      const key = UUID.test(om[2]) ? om[2].toLowerCase() : null;
      if (!key) return miss;
      if (om[1] === "jobs") {
        const j = jobs.get(key);
        if (!j || j.owner !== who) return miss;
        const o = outcomes.get(key);
        return o ? { status: 200, body: o } : { status: 500, body: { error: "internal" } };
      }
      const b = batches.get(key);
      if (!b || b.owner !== who) return miss;
      const bo = batchOutcomes.get(key);
      return bo ? { status: 200, body: bo } : { status: 500, body: { error: "internal" } };
    }
    if (method === "GET" && path === "/workbench/contract/inlets/connections") {
      // kind and stamps only, the caller's rows only (slot 600); a person with none gets an empty list
      return { status: 200, body: { connections: inlets.filter((i) => i.owner === who).sort((a, b) => a.created - b.created).map((i) => ({ kind: i.kind, created_at: iso(i.created), updated_at: iso(i.created) })) } };
    }
    if (method === "GET" && path === "/workbench/documents/state") {
      // as the documents route: the caller's own listed document answers with its opaque id; another person's is the same 404 as a missing one
      const d = docs.find((x) => x.owner === who && x.path === query.path);
      return d ? { status: 200, body: { id: uid(d.path), path: d.path, listed: true, trashed: /(^|\/)\.trash\//.test(d.path), archived: /(^|\/)\.archive\//.test(d.path), carries_idea: false, refinery: null, tags: [] } } : { status: 404, body: { error: "no such document" } };
    }
    if (method === "GET" && path === "/workbench/contract/documents") {
      return { status: 200, body: { documents: docs.filter((d) => d.owner === who).map((d) => ({ title: d.title, path: d.path, updated: iso(Date.now()), outbound_links: [] })) } };
    }
    if (method === "GET" && path === "/workbench/contract/ideas") {
      return { status: 200, body: { ideas: ideas.filter((i) => i.owner === who).map((i) => ({ id: i.id, title: i.title, status: i.status, updated_at: iso(Date.now()) })) } };
    }
    return null;
  }
  return { handle, seed, set, land, known, jobs, batches, outcomes, batchOutcomes, attention, docs, ideas, inlets, log, shape, uploads, busy, startFinishing };
}
