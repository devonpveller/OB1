// The fake back end of the Podcasts screen (rwr-podcasts): ONE module the vitest suite (test/podcasts.test.tsx) and the headless-Chromium
// lab (e2e/podcasts.stub.mjs) both use, so the two never disagree about the server. It copies the real server's behaviour, with the
// code it copies named (test/podcasts-drift.test.ts reads that code and fails on a difference):
//   GET  /podcasts             repo/podcasts.ts podcasts(): origin 'render' and (owner or shared), newest first; team_id only for the owner
//   GET  /podcasts/requests    repo/podcasts.ts requests(): the requester's own, newest first
//   POST /podcasts/requests    repo/podcasts.ts createRequest(): one of transcript | from; the team is the caller's own (else 404 "no such team");
//                              kind `discussion` is registered, not usable (409); another person's source, a missing one and an id that cannot
//                              exist are one 404 "no such input"; the request is queued, and the episode it makes starts private
//   POST /podcasts/requests/{id}/retry   repo/podcasts.ts retryRequest(): failed -> queued for the requester; another person's and a missing one are the
//                              one 404 "no such request" (a non-uuid too); the requester's own request in another state is a 409
//   GET  /podcasts/{id}/audio  routes/podcasts.ts + logic/audio.ts: the owner's, or a shared one for any signed-in user; else the one 404
//                              "no such episode"; one byte range answers 206 with Content-Range, a range past the end 416; private, no-store
//   (rwr-pod-progress-api) a request in progress carries stage / stage_step / stage_of / progress / ready_in_min / kind_line: logic/pod_progress.ts stageView(), copied below
//   GET  /podcast-pins         routes/pod_pins.ts + repo/pod_pins.ts allPins(): the caller's OWN pins (owner_sub = the pinner) on an episode the caller can open now
//                              (own or shared), newest first, with the episode's title and length, and the caller's own total
//   POST /podcasts/{id}/pins, GET /podcasts/{id}/pins, PATCH /podcast-pins/{id}, DELETE /podcast-pins/{id}   (rwr-pod-pins-api, rwr-pod-pins-ui) routes/pod_pins.ts + repo/pod_pins.ts +
//                              logic/pod_pins.ts: the pinner's own only (owner_sub = the caller) on an episode the caller can open now (own, or shared now); a position is whole
//                              milliseconds and refused past the end (400 PAST_END_MESSAGE; an episode of unknown length takes up to a day); 500 pins per person per episode (409);
//                              not yours / not there / not openable / not an id are ONE 404 {error:"not found"}; the note is trimmed, 500 characters at most; private, no-store
//   GET  /settings, PUT /settings/ui.podcasts_tab   (rwr-pod-listen, slot 814) the per-person versioned store of settings/store.ts for the one enum key
//   GET  /podcasts/{id}/script (rwr-pod-script-api) routes/podcasts.ts + logic/pod_script.ts buildScript() + repo/pod_script.ts: the same door as the audio; line times derived
//                              from per-turn seconds plus one 0.35 s pause; each segment's drawn_from names ONLY what the CALLER may read (a thing of the caller's own, or a shared
//                              one), then ONE generic line when any was left out; the owner reads as the owner, a viewer as the viewer; private, no-store
//   (rwr-pod-failed) a FAILED request also carries `failure` {class, fixable, fix, step, next}: logic/pod_failure.ts failureView(), copied below; null otherwise
// The shell's own reads (whoami, auth/me, the menu counts) answer here too, for the e2e lab. Test hooks (never on the real server): hook().

export const NO_SUCH_EPISODE = "no such episode";
export const NO_SUCH_REQUEST = "no such request";
export const NO_SUCH_TEAM = "no such team";
export const NO_INPUT = "no such input";
export const KINDS = ["run", "report", "document", "idea", "topic", "discussion"];
export const AVAILABLE = ["run", "report", "document", "idea", "topic"];
export const AUDIO_CACHE_CONTROL = "private, no-store";
export const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

// logic/pod_failure.ts, as the server has it: the class is read from the stored error by WHOLE-LINE shapes; the text itself is never in the view
export const FAILURE_NEXT = {
  team: "Nothing happens until you check that the team has the presenters the script names. Then Retry queues it again.",
  team_gone: "Retry would fail the same way, because a request keeps its team. Make the episode again with one of your teams.",
  sections: "Nothing happens until you choose fewer sections. Then make the episode again.",
  server: "Nothing is retried on its own yet. Retry queues it again; if it fails again, tell an administrator.",
};
const ID = String.raw`[^\s"]{1,80}`;
const TEAM_GONE = [new RegExp(`^Error: team ${ID} is not the requester's$`)];
const TEAM = [
  new RegExp(String.raw`^Error: presenter ${ID} is not in team "[^"\n]{1,200}"$`),
  new RegExp(String.raw`^Error: the script has [A-Z0-9 ]{1,40} but team "[^"\n]{1,200}" has \d{1,3} presenter\(s\)$`),
];
const SECTIONS = [/^Error: too many sections( \(\d{1,5} of at most \d{1,5}\))?$/];
const STAGE_STEP = { script: 1, voices: 2, mixing: 3 };
export function failureView(row) {
  if (row.state !== "failed") return null;
  const line = typeof row.error === "string" ? row.error : "";
  const step = Object.prototype.hasOwnProperty.call(STAGE_STEP, row.stage) ? STAGE_STEP[row.stage] : null;
  if (TEAM_GONE.some((re) => re.test(line))) return { class: "team_gone", fixable: false, fix: null, step, next: FAILURE_NEXT.team_gone };
  if (TEAM.some((re) => re.test(line))) return { class: "team", fixable: true, fix: "cast", step, next: FAILURE_NEXT.team };
  if (SECTIONS.some((re) => re.test(line))) return { class: "sections", fixable: true, fix: "fewer-sections", step, next: FAILURE_NEXT.sections };
  return { class: "server", fixable: false, fix: null, step, next: FAILURE_NEXT.server };
}

// logic/pod_progress.ts, as the server has it (the estimate's median arithmetic is the server's own; the fake takes a seeded ready_in_min)
export const STAGES = [
  { key: "script", step: 1, label: "Writing the script - step 1 of 3" },
  { key: "voices", step: 2, label: "Recording voices - step 2 of 3" },
  { key: "mixing", step: 3, label: "Mixing the audio - step 3 of 3" },
];
export const GENERIC_STAGE = "Working on it";
const NO_STAGE = { stage: null, stage_step: null, stage_of: null, progress: null, ready_in_min: null };
export function stageView(row) {
  if (row.state !== "rendering") return NO_STAGE;
  const known = STAGES.find((s) => s.key === row.stage);
  if (!known) return row.stage == null ? NO_STAGE : { ...NO_STAGE, stage: GENERIC_STAGE };
  const within = Math.min(1, Math.max(0, typeof row.stage_progress === "number" ? row.stage_progress : 0));
  const progress = Math.round(((known.step - 1 + within) / STAGES.length) * 1000) / 1000;
  return { stage: known.label, stage_step: known.step, stage_of: STAGES.length, progress, ready_in_min: Number.isInteger(row.ready_in_min) && row.ready_in_min >= 1 ? row.ready_in_min : null };
}
// logic/pod_script.ts, as the server has it
export const PAUSE_SECONDS = 0.35;
export const GENERIC_LINE = "Something you can't open";
export const UNTIMED_NOTE = "This episode has no line times, so you can read the script but not jump to a line.";
export const NO_SCRIPT_NOTE = "No script is stored for this episode.";
// logic/pod_pins.ts, as the server has it
export const NOTE_MAX = 500;
export const PINS_PER_EPISODE_MAX = 500;
export const POSITION_CAP_SECONDS = 86_400;
export const PAST_END_MESSAGE = "That moment is after the end of this episode.";
export const TOO_MANY_MESSAGE = "This episode already has as many pins as one person can keep. Remove one first.";
export const NOT_FOUND_BODY = { error: "not found" };
export const TAB_KEY = "ui.podcasts_tab";
export const TABS = ["all", "radios", "episodes", "progress", "failed", "pinned"];
export const NO_SUCH_PIN_ROUTE = "not found";

// logic/audio.ts parseRange, as the server has it
export function parseRange(header, size) {
  if (!header) return { kind: "full" };
  const m = /^\s*bytes\s*=\s*(\d*)\s*-\s*(\d*)\s*$/i.exec(header);
  if (!m || (m[1] === "" && m[2] === "")) return { kind: "full" };
  if (m[1] === "") {
    const n = Number(m[2]);
    if (!Number.isSafeInteger(n)) return { kind: "full" };
    if (n === 0 || size === 0) return { kind: "unsatisfiable" };
    return { kind: "partial", start: Math.max(0, size - n), end: size - 1 };
  }
  const start = Number(m[1]);
  const end = m[2] === "" ? size - 1 : Number(m[2]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) return { kind: "full" };
  if (m[2] !== "" && end < start) return { kind: "full" };
  if (start >= size) return { kind: "unsatisfiable" };
  return { kind: "partial", start, end: Math.min(end, size - 1) };
}

export function createFake({ now = () => Date.now() } = {}) {
  let tick = 0;
  const iso = () => new Date(now() + ++tick * 1000).toISOString();
  const people = {
    alice: { sub: "u-alice", name: "Alice Lab" },
    bob: { sub: "u-bob", name: "Bob Builder" },
    nobody: { sub: "u-nobody", name: "Nina Nobody" },
  };
  let seq = 0;
  const uid = (p) => `${p}000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`;
  const t = { scripts: new Map(), things: new Map(), pins: new Map(), settings: new Map(), teams: new Map(), episodes: new Map(), requests: new Map(), runs: new Map(), ideas: new Map(), documents: new Map(), pages: new Map(), reports: new Map() };
  const log = [];
  const state = { mode: "alice", failPins: false, failList: false, failRequests: false, retryFail: false, failScript: false, failAudio: false, failPinWrite: false, audioBytes: 4096, handedOff: [] };
  const mine = (m, sub, key = "owner_sub") => [...m.values()].filter((r) => r[key] === sub);

  const seed = {
    team: (sub, x = {}) => { const r = { id: uid("a1"), owner_sub: sub, name: "Team", ...x }; t.teams.set(r.id, r); return r.id; },
    // an episode: `private` is what the render makes (shared = false); a shared one is a row the owner chose to share
    episode: (sub, x = {}) => {
      const r = { id: uid("e7"), owner_sub: sub, title: "Episode", team_id: null, audio_format: "mp3", seconds: 12.5, shared: false, origin: "render", created_at: iso(), ...x };
      t.episodes.set(r.id, r); return r.id;
    },
    request: (sub, x = {}) => {
      const r = { id: uid("e8"), requester_sub: sub, team_id: "", title: "Request", state: "queued", episode_id: null, error: null, stage: null, from: null, created_at: iso(), updated_at: iso(), ...x };
      t.requests.set(r.id, r); return r.id;
    },
    run: (sub, x = {}) => { const r = { id: uid("a2"), owner_sub: sub, question: "A question", status: "done", group: "done", created_at: iso(), archived: false, ...x }; t.runs.set(r.id, r); return r.id; },
    idea: (sub, x = {}) => { const r = { id: uid("b1"), owner_sub: sub, title: "An idea", status: "researched", summary: "", ...x }; t.ideas.set(r.id, r); return r.id; },
    document: (sub, x = {}) => { const r = { id: uid("d1"), owner_sub: sub, path: "documents/k-1/Note.md", title: "A note", ...x }; t.documents.set(r.id, r); return r.id; },
    page: (slug, title) => { t.pages.set(slug, { slug, title }); return slug; },
    // a pin: owner = the pinner (never the episode's owner); position in seconds
    pin: (sub, x = {}) => { const r = { id: uid("7a"), owner_sub: sub, episode_id: "", position: 1.5, note: "", created_at: iso(), updated_at: iso(), ...x }; t.pins.set(r.id, r); return r.id; },
    // rwr-pod-script-api: an episode's stored script. `lines` = [{ speaker, text, seconds }] (render.json's per-turn seconds); `untimed` = no render.json;
    // `segments` = [{ title, start_turn, drawn_from?: [{type,id}] }] (optional, as the producer writes none today); `refs` = [{type,id}] the request recorded.
    script: (episodeId, x = {}) => { t.scripts.set(episodeId, { lines: [], untimed: false, segments: undefined, refs: [], ...x }); return episodeId; },
    // a thing a reference can point at: readable by its owner and, when `shared`, by any signed-in person (the viewer's own owner-checked read)
    thing: (type, id, x = {}) => { t.things.set(type + "\u0000" + id, { type, id, owner_sub: null, shared: false, title: "A thing", ...x }); return id; },
    report: (sub, x = {}) => { const r = { id: uid("c1"), owner_sub: sub, ...x }; t.reports.set(r.id, r); return r.id; },
  };

  const err = (status, error) => ({ status, body: { error } });

  const episodeView = (e, sub) => ({
    id: e.id, title: e.title, team_id: e.owner_sub === sub ? e.team_id : null, audio_format: e.audio_format, seconds: e.seconds, shared: e.shared, mine: e.owner_sub === sub, created_at: e.created_at,
  });
  const requestView = (r) => ({
    id: r.id, team_id: r.team_id, title: r.title, state: r.state, episode_id: r.episode_id, error: r.error, turns: 0, ...stageView(r),
    kind_line: r.state === "queued" || r.state === "rendering" ? (typeof r.kind_line === "string" ? r.kind_line : "New episode") : null, failure: failureView(r), created_at: r.created_at, updated_at: r.updated_at,
  });
  // repo/pod_pins.ts allPins(): the caller's own pins on an episode the caller can open NOW (own, or shared), newest first, the total of the caller's own
  const pinView = (p) => { const e = t.episodes.get(p.episode_id); return { id: p.id, episode_id: p.episode_id, episode_title: e.title, episode_seconds: e.seconds, position: p.position, note: p.note, created_at: p.created_at, updated_at: p.updated_at }; };
  const openable = (p, sub) => { const e = t.episodes.get(p.episode_id); return !!e && e.origin === "render" && (e.owner_sub === sub || e.shared); };
  const limitOf = (q) => Math.min(Math.max(parseInt(q.get("limit") ?? "50", 10) || 50, 1), 200);

  // the thing a `from` names, as the caller's own (repo/episode_inputs.ts: every resolver filters by the subject)
  function resolves(sub, from) {
    if (from.kind === "run") return UUID_RE.test(from.id) && t.runs.get(from.id)?.owner_sub === sub && t.runs.get(from.id).status === "done";
    if (from.kind === "idea") return UUID_RE.test(from.id) && t.ideas.get(from.id)?.owner_sub === sub;
    if (from.kind === "report") return UUID_RE.test(from.id) && t.reports.get(from.id)?.owner_sub === sub;
    if (from.kind === "document") return [...t.documents.values()].some((d) => d.owner_sub === sub && d.path === from.id);
    if (from.kind === "topic") return t.pages.has(from.id);
    return false;
  }


  // logic/pod_script.ts timesOf / segmentsOf / drawnFromOf / buildScript, repo/pod_script.ts (the viewer's own read decides what is named)
  const r3 = (x) => Math.round(x * 1000) / 1000;
  function scriptOf(e, sub) {
    const sc = t.scripts.get(e.id);
    const head = { episode_id: e.id, title: e.title, seconds: e.seconds };
    if (!sc || sc.lines.length < 1) return { ...head, line_seeking: false, note: NO_SCRIPT_NOTE, lines: [], segments: [], chapters: [] };
    const n = sc.lines.length;
    let times = null;
    if (!sc.untimed && sc.lines.every((l) => typeof l.seconds === "number" && Number.isFinite(l.seconds) && l.seconds > 0)) {
      times = []; let at = 0;
      for (const l of sc.lines) { times.push({ start: r3(at), end: r3(at + l.seconds) }); at = at + l.seconds + PAUSE_SECONDS; }
    }
    const letters = new Map();
    const speakers = sc.lines.map((l) => { if (l.speaker && l.speaker.trim()) return l.speaker.trim().slice(0, 80); const k = l.presenterId ?? ""; if (!letters.has(k)) letters.set(k, letters.size); return `Host ${String.fromCharCode(65 + letters.get(k))}`; });
    const whole = () => [{ index: 0, title: e.title.slice(0, 200), first_line: 0, last_line: n - 1, start: times ? times[0].start : null, end: times ? times[n - 1].end : null, refs: null }];
    let segs = whole();
    const st = sc.segments;
    if (Array.isArray(st) && st.length >= 1 && st.length <= 200 && st.every((x) => x && typeof x.title === "string" && x.title.trim() && Number.isInteger(x.start_turn)) && st[0].start_turn === 0
      && st.every((x, i) => i === 0 || (x.start_turn > st[i - 1].start_turn && x.start_turn < n))) {
      segs = st.map((x, i) => { const last = i + 1 < st.length ? st[i + 1].start_turn - 1 : n - 1; return { index: i, title: x.title.trim().slice(0, 200), first_line: x.start_turn, last_line: last, start: times ? times[x.start_turn].start : null, end: times ? times[last].end : null, refs: x.drawn_from === undefined ? null : x.drawn_from }; });
    }
    // what the CALLER may name: its own read of each recorded reference (owner, or shared); the name is the title that read returns NOW
    const key = (r) => r.type + "\u0000" + r.id;
    const visible = new Map();
    for (const r of sc.refs) { const th = t.things.get(key(r)); if (th && (th.owner_sub === sub || th.shared)) visible.set(key(r), th.title); }
    const drawn = (refs) => {
      const seen = new Set(); const out = []; let hidden = false;
      for (const r of refs) { const k = key(r); if (seen.has(k)) continue; seen.add(k); const nm = visible.get(k); if (nm === undefined) hidden = true; else out.push({ readable: true, type: r.type, id: r.id, label: nm }); }
      if (hidden) out.push({ readable: false, type: null, id: null, label: GENERIC_LINE });
      return out;
    };
    const segmentOf = (line) => segs.findIndex((s) => line >= s.first_line && line <= s.last_line);
    return {
      ...head, line_seeking: times !== null, note: times ? null : UNTIMED_NOTE,
      lines: sc.lines.map((l, i) => ({ index: i, speaker: speakers[i], text: l.text, start: times ? times[i].start : null, end: times ? times[i].end : null, segment: segmentOf(i) })),
      segments: segs.map((s) => ({ index: s.index, title: s.title, first_line: s.first_line, last_line: s.last_line, start: s.start, end: s.end, drawn_from: drawn(s.refs ?? sc.refs) })),
      chapters: segs.map((s) => ({ index: s.index, title: s.title, start: s.start, end: s.end })),
    };
  }


  // routes/pod_pins.ts + repo/pod_pins.ts: the pinner's own pins, on an episode the pinner can open now
  const NO_STORE = { "cache-control": AUDIO_CACHE_CONTROL };
  const pinMissing = () => ({ status: 404, body: NOT_FOUND_BODY, headers: NO_STORE });
  const cleanNote = (n) => (n ?? "").replace(/\u0000/g, "").trim();
  const msOf = (sec) => Math.round(sec * 1000);
  const pinEpisode = (id, sub) => { const e = UUID_RE.test(id) ? t.episodes.get(id) : null; return e && e.origin === "render" && (e.owner_sub === sub || e.shared) ? e : null; };
  const strictBody = (b, allowed, required) => b && typeof b === "object" && !Array.isArray(b) && Object.keys(b).every((k) => allowed.includes(k)) && required.every((k) => k in b);
  function pinsApi(method, path, body, sub) {
    let m = path.match(/^\/workbench\/contract\/podcasts\/([^/]+)\/pins$/);
    if (m && method === "POST") {
      const id = decodeURIComponent(m[1]);
      if (!UUID_RE.test(id)) return pinMissing();
      if (state.failPinWrite) return { status: 500, body: { error: "internal" }, headers: NO_STORE };
      if (!strictBody(body, ["position", "note"], ["position"]) || typeof body.position !== "number" || !(body.position >= 0) || (body.note !== undefined && (typeof body.note !== "string" || body.note.length > NOTE_MAX))) return { status: 400, body: { error: "invalid request" }, headers: NO_STORE };
      const e = pinEpisode(id, sub);
      if (!e) return pinMissing();
      const limitMs = e.seconds === null || !Number.isFinite(e.seconds) ? POSITION_CAP_SECONDS * 1000 : msOf(e.seconds);
      if (msOf(body.position) > limitMs) return { status: 400, body: { error: PAST_END_MESSAGE }, headers: NO_STORE };
      if ([...t.pins.values()].filter((p) => p.owner_sub === sub && p.episode_id === id).length >= PINS_PER_EPISODE_MAX) return { status: 409, body: { error: TOO_MANY_MESSAGE }, headers: NO_STORE };
      const pid = seed.pin(sub, { episode_id: id, position: msOf(body.position) / 1000, note: cleanNote(body.note) });
      return { status: 201, body: pinView(t.pins.get(pid)), headers: NO_STORE };
    }
    if (m && method === "GET") {
      const id = decodeURIComponent(m[1]);
      if (!pinEpisode(id, sub)) return pinMissing();
      const mineHere = [...t.pins.values()].filter((p) => p.owner_sub === sub && p.episode_id === id).sort((a, b) => a.position - b.position || a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
      return { status: 200, body: { pins: mineHere.map(pinView), total: mineHere.length }, headers: NO_STORE };
    }
    m = path.match(/^\/workbench\/contract\/podcast-pins\/([^/]+)$/);
    if (m && (method === "PATCH" || method === "DELETE")) {
      const id = decodeURIComponent(m[1]);
      const p = UUID_RE.test(id) ? t.pins.get(id) : null;
      if (method === "PATCH" && state.failPinWrite) return { status: 500, body: { error: "internal" }, headers: NO_STORE };
      if (method === "PATCH" && (!strictBody(body, ["note"], ["note"]) || typeof body.note !== "string" || body.note.length > NOTE_MAX)) return { status: 400, body: { error: "invalid request" }, headers: NO_STORE };
      if (!p || p.owner_sub !== sub || !openable(p, sub)) return pinMissing();
      if (method === "DELETE") { t.pins.delete(id); return { status: 200, body: { id }, headers: NO_STORE }; }
      p.note = cleanNote(body.note); p.updated_at = iso();
      return { status: 200, body: pinView(p), headers: NO_STORE };
    }
    return null;
  }

  function createRequest(sub, b) {
    if (!b || typeof b !== "object" || typeof b.team_id !== "string" || !b.team_id || typeof b.title !== "string" || !b.title || b.title.length > 200) return err(400, "invalid request");
    if ((b.transcript === undefined) === (b.from === undefined)) return err(400, "send either a transcript or from, not both and not neither");
    if (t.teams.get(b.team_id)?.owner_sub !== sub) return err(404, NO_SUCH_TEAM);
    if (b.from !== undefined) {
      const f = b.from;
      if (!f || typeof f.kind !== "string" || typeof f.id !== "string" || !f.id.trim() || f.id.length > 512) return err(400, "from is {kind, id}");
      if (!KINDS.includes(f.kind)) return err(400, `from.kind is one of ${KINDS.join(", ")}`);
      if (!AVAILABLE.includes(f.kind)) return err(409, "episodes from this kind are not available yet");
      if (!resolves(sub, f)) return err(404, NO_INPUT);
    }
    const id = seed.request(sub, { team_id: b.team_id, title: b.title, from: b.from ?? null });
    state.handedOff.push(id);
    return { status: 202, body: requestView(t.requests.get(id)) };
  }

  function retry(sub, id) {
    if (!UUID_RE.test(id)) return err(404, NO_SUCH_REQUEST);
    const r = t.requests.get(id);
    if (!r || r.requester_sub !== sub) return err(404, NO_SUCH_REQUEST);
    if (r.state !== "failed") return { status: 409, body: { error: `only a failed request can be retried: this one is ${r.state}`, detail: { state: r.state } } };
    if (state.retryFail) return err(500, "internal");
    r.state = "queued"; r.error = null; r.stage = null; r.updated_at = iso();
    state.handedOff.push(r.id);
    return { status: 200, body: requestView(r) };
  }

  // handle(method, url, body, mode, headers) -> {status, body} or {status, audio: {bytes, type}, headers}
  function handle(method, url, body, mode, headers = {}) {
    const who = people[mode];
    const sub = who.sub;
    const [path, qs = ""] = url.split("?");
    const q = new URLSearchParams(qs);
    log.push({ method, url, who: mode });
    if (path === "/workbench/workspace/whoami") return { status: 200, body: { subject_sub: sub, name: who.name, kind: "user" } };
    if (path === "/workbench/auth/me") return { status: 200, body: { kind: "user", name: who.name } };
    if (path === "/workbench/contract/sessions") return { status: 200, body: { sessions: [] } };
    if (path === "/workbench/intake/jobs") return { status: 200, body: { jobs: [] } };
    if (path === "/workbench/contract/cleanup/sources") return { status: 200, body: { total: 0, sources: [] } };
    if (path === "/workbench/contract/cleanup/reopen-candidates") return { status: 200, body: { candidates: [] } };
    if (path === "/workbench/settings") {
      const k = t.settings.get(sub + "|" + TAB_KEY);
      return { status: 200, body: { settings: [{ key: TAB_KEY, type: "enum", value: k ? k.value : null, is_default: !k, version: k ? k.version : 0 }], admin: false } };
    }
    if (method === "PUT" && path === "/workbench/settings/" + TAB_KEY) {
      if (!body || !TABS.includes(body.value)) return err(400, `must be one of ${JSON.stringify(TABS).replace(/,/g, ", ")}`);
      const cur = t.settings.get(sub + "|" + TAB_KEY);
      const have = cur ? cur.version : 0;
      if (body.version !== undefined && body.version !== have) return { status: 409, body: { error: `this setting changed since it was read (it is at version ${have}, not ${body.version})` } };
      t.settings.set(sub + "|" + TAB_KEY, { value: body.value, version: have + 1 });
      return { status: 200, body: { key: TAB_KEY, value: body.value, version: have + 1, tag: "only_you" } };
    }
    { const pa = pinsApi(method, path, body, sub); if (pa) return pa; }
    if (method === "GET" && path === "/workbench/contract/podcast-pins") {
      if (state.failPins) return err(500, "internal");
      const off = Math.max(0, parseInt(q.get("offset") ?? "0", 10) || 0);
      const mineAll = [...t.pins.values()].filter((p) => p.owner_sub === sub && openable(p, sub)).sort((a, b) => b.created_at.localeCompare(a.created_at));
      return { status: 200, body: { pins: mineAll.slice(off, off + Math.min(Math.max(parseInt(q.get("limit") ?? "200", 10) || 200, 1), 500)).map(pinView), total: mineAll.length } };
    }
    if (method === "GET" && path === "/workbench/contract/teams") {
      return { status: 200, body: { teams: mine(t.teams, sub).sort((a, b) => a.name.localeCompare(b.name)).map((x) => ({ id: x.id, name: x.name, description: "", origin: "operator", presenters: [], formats: [] })) } };
    }
    // the pickers' own reads: each scoped to the caller, as the real routes are
    if (method === "GET" && path === "/workbench/contract/research/runs") {
      const rows = mine(t.runs, sub).map((r) => ({ id: r.id, question: r.question, topic: null, document: null, status: r.status, group: r.group, branches: 1, created_at: r.created_at, finished_at: r.created_at, archived: r.archived, archived_at: null }));
      return { status: 200, body: { runs: rows, counts: { running: 0, queued: 0, done: rows.length, stopped: 0, archived: 0, total: rows.length } } };
    }
    if (method === "GET" && path === "/workbench/contract/ideas") {
      return { status: 200, body: { ideas: mine(t.ideas, sub).map((i) => ({ id: i.id, title: i.title, status: i.status, summary: i.summary, current_revision: 1, updated_at: iso(), last_session_at: "" })) } };
    }
    if (method === "GET" && path === "/workbench/contract/documents") {
      return { status: 200, body: { documents: mine(t.documents, sub).map((d) => ({ id: d.id, title: d.title, path: d.path, updated: iso(), outbound_links: [] })) } };
    }
    if (method === "GET" && path === "/workbench/contract/search") {
      const needle = (q.get("q") ?? "").toLowerCase();
      return { status: 200, body: { results: [...t.pages.values()].filter((p) => p.title.toLowerCase().includes(needle)).map((p) => ({ kind: "page", id: p.slug, title: p.title, snippet: "", state: "current", lifecycle: null, page_class: "entity" })) } };
    }

    if (path === "/workbench/contract/podcasts" && method === "GET") {
      if (state.failList) return err(500, "internal");
      const rows = [...t.episodes.values()].filter((e) => e.origin === "render" && (e.owner_sub === sub || e.shared)).sort((a, b) => b.created_at.localeCompare(a.created_at));
      return { status: 200, body: { podcasts: rows.slice(0, limitOf(q)).map((e) => episodeView(e, sub)) } };
    }
    if (path === "/workbench/contract/podcasts/requests") {
      if (method === "GET") {
        if (state.failRequests) return err(500, "internal");
        const rows = mine(t.requests, sub, "requester_sub").sort((a, b) => b.created_at.localeCompare(a.created_at));
        return { status: 200, body: { requests: rows.slice(0, limitOf(q)).map(requestView) } };
      }
      if (method === "POST") return createRequest(sub, body);
    }
    let m = path.match(/^\/workbench\/contract\/podcasts\/requests\/([^/]+)\/retry$/);
    if (m && method === "POST") return retry(sub, decodeURIComponent(m[1]));
    m = path.match(/^\/workbench\/contract\/podcasts\/([^/]+)\/script$/);
    if (m && method === "GET") {
      const noStore = { "cache-control": AUDIO_CACHE_CONTROL };
      const id = decodeURIComponent(m[1]);
      const e = UUID_RE.test(id) ? t.episodes.get(id) : null;
      if (state.failScript) return { status: 500, body: { error: "internal" }, headers: noStore };
      if (!e || e.origin !== "render" || !(e.owner_sub === sub || e.shared)) return { status: 404, body: { error: NO_SUCH_EPISODE }, headers: noStore };
      return { status: 200, body: scriptOf(e, sub), headers: noStore };
    }
    m = path.match(/^\/workbench\/contract\/podcasts\/([^/]+)\/audio$/);
    if (m && (method === "GET" || method === "HEAD")) {
      const id = decodeURIComponent(m[1]);
      if (!UUID_RE.test(id)) return err(404, NO_SUCH_EPISODE);
      const e = t.episodes.get(id);
      if (!e || e.origin !== "render" || !(e.owner_sub === sub || e.shared) || state.failAudio) return err(404, NO_SUCH_EPISODE); // failAudio: the file is gone (a test hook)
      const size = state.audioBytes;
      const r = parseRange(headers.range, size);
      const base = { "content-type": "audio/mpeg", "accept-ranges": "bytes", "cache-control": AUDIO_CACHE_CONTROL, "x-content-type-options": "nosniff", "content-disposition": "inline" };
      if (r.kind === "unsatisfiable") return { status: 416, body: { error: "the range selects no byte of this episode" }, headers: { "content-range": `bytes */${size}`, "cache-control": AUDIO_CACHE_CONTROL } };
      const [start, end, status] = r.kind === "partial" ? [r.start, r.end, 206] : [0, size - 1, 200];
      return { status, audio: { start, end, size }, headers: { ...base, "content-length": String(end - start + 1), ...(status === 206 ? { "content-range": `bytes ${start}-${end}/${size}` } : {}) } };
    }
    return err(404, "no such route in the fake: " + method + " " + path);
  }

  function hook(name, arg = {}) {
    if (name === "fail-list") { state.failList = !!arg.on; return { failList: state.failList }; }
    if (name === "fail-requests") { state.failRequests = !!arg.on; return { failRequests: state.failRequests }; }
    if (name === "retry-fail") { state.retryFail = !!arg.on; return { retryFail: state.retryFail }; }
    // the renderer's side: a queued request becomes rendering, then done with an episode (private), or failed
    if (name === "render") {
      const r = t.requests.get(arg.id);
      if (!r) throw new Error("no such request");
      if (arg.to === "rendering") r.state = "rendering";
      else if (arg.to === "failed") { r.state = "failed"; r.error = arg.error ?? "the voice engine stopped"; if (arg.stage !== undefined) r.stage = arg.stage; }
      else if (arg.to === "done") { const e = seed.episode(r.requester_sub, { title: r.title, team_id: r.team_id, shared: false }); r.state = "done"; r.episode_id = e; }
      r.updated_at = iso();
      return { state: r.state };
    }
    if (name === "fail-pin-write") { state.failPinWrite = !!arg.on; return { failPinWrite: state.failPinWrite }; }
    if (name === "fail-audio") { state.failAudio = !!arg.on; return { failAudio: state.failAudio }; }
    if (name === "fail-script") { state.failScript = !!arg.on; return { failScript: state.failScript }; }
    if (name === "fail-pins") { state.failPins = !!arg.on; return { failPins: state.failPins }; }
    if (name === "unshare-all") { for (const e of t.episodes.values()) e.shared = false; return { ok: true }; }
    if (name === "stage") { const r = t.requests.get(arg.id); Object.assign(r, arg.set ?? {}); return { ok: true }; }
    if (name === "share") { const e = t.episodes.get(arg.id); e.shared = !!arg.on; return { shared: e.shared }; }
    throw new Error("no such hook " + name);
  }

  return { people, state, log, seed, handle, hook, iso, t, requestView, episodeView };
}
