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
//   (rwr-pod-about) POST /podcasts/inputs-preview and `options` on POST /podcasts/requests: logic/pod_about.ts parseOptions() / compose() and
//                              repo/podcasts.ts inputsPreview(), copied below. The preview and the request come out of ONE function (composeFor), as on the
//                              server; a chosen id that is not one of the caller's own candidates for THIS thing is the one 404 "no such input"
// The shell's own reads (whoami, auth/me, the menu counts) answer here too, for the e2e lab. Test hooks (never on the real server): hook().

export const NO_SUCH_EPISODE = "no such episode";
export const NO_SUCH_REQUEST = "no such request";
export const NO_SUCH_TEAM = "no such team";
export const NO_INPUT = "no such input";
export const KINDS = ["run", "report", "document", "idea", "topic", "discussion"];
export const AVAILABLE = ["run", "report", "document", "idea", "topic"];
export const AUDIO_CACHE_CONTROL = "private, no-store";
export const CLAIMS_LISTED_MAX = 199;
export const SOURCES_LISTED_MAX = 50;
export const CHOSEN_MAX = 249;
export const FOCUS_MAX = 300;
export const PASSAGE_MAX = 4000;
export const LENGTH_MIN = 3;
export const LENGTH_MAX = 60;
export const LENGTH_PRESETS = [5, 10, 15, 25];
export const TEXT_MAX = 60000;
// logic/pod_about.ts: the scopes each kind offers (the first is the default) and the fixed sentences of a refusal
export const SCOPES = { idea: ["all", "this", "chosen"], report: ["all", "this", "chosen"], run: ["all", "this", "chosen"], document: ["whole", "highlight", "section"], topic: ["whole"] };
export const SENTENCES = {
  shape: "options is an object with scope, passage, chosen, focus and length_minutes",
  scope: "that scope is not available for this kind of thing",
  chosen: "chosen is a list of {type, id}: claims or sources, at most 249, each once",
  chosenScope: "chosen items go with the scope chosen, and only with it",
  passage: "passage is the highlighted words or the section's heading: one non-empty text within the limit",
  passageScope: "passage goes with the highlight and section scopes, and only with them",
  focus: "focus is one line of plain text within the limit",
  length: "length_minutes is a whole number of minutes within the limit",
  notFoundPassage: "the highlighted words are not in the document",
  notFoundSection: "that section is not in the document",
};
const CONTROL = /[\x00-\x1F\x7F-\x9F\u00AD\u061C\u180E\u200B\u200E\u200F\u2028-\u202E\u2060-\u206F\uFEFF\uFFF9-\uFFFB]|[\u{E0000}-\u{E007F}]/u;
class Bad extends Error {}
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

const wsKey = (x) => x.replace(/\s+/g, " ").trim();
// the server's own passage and section rules (logic/pod_about.ts findPassage, headingOf, findSection), copied as they are: the drift test runs both over the same documents
export function findPassage(doc, passage) {
  const want = passage.trim().split(/\s+/).filter(Boolean);
  if (!want.length) return null;
  const words = [];
  const rx = /\S+/g;
  for (let m = rx.exec(doc); m; m = rx.exec(doc)) words.push({ w: m[0], from: m.index, to: m.index + m[0].length });
  if (words.length < want.length) return null;
  const fail = new Array(want.length).fill(0);
  for (let i = 1, k = 0; i < want.length; i++) {
    while (k > 0 && want[i] !== want[k]) k = fail[k - 1];
    if (want[i] === want[k]) k++;
    fail[i] = k;
  }
  for (let i = 0, k = 0; i < words.length; i++) {
    while (k > 0 && words[i].w !== want[k]) k = fail[k - 1];
    if (words[i].w === want[k]) k++;
    if (k === want.length) return doc.slice(words[i - want.length + 1].from, words[i].to);
  }
  return null;
}

function headingOf(line) {
  let level = 0;
  while (level < line.length && line.charCodeAt(level) === 35) level++; // '#'
  if (level < 1 || level > 6 || level >= line.length || !/\s/.test(line[level])) return null;
  let end = line.length;
  while (end > level && /\s/.test(line[end - 1])) end--;
  let e2 = end;
  while (e2 > level && line.charCodeAt(e2 - 1) === 35) e2--; // a closing run of hashes
  if (e2 < end && e2 > level && /\s/.test(line[e2 - 1])) end = e2; // only when it stands apart from the text (as the old rule: "title ##")
  else if (e2 < end && e2 === level) end = e2;
  while (end > level && /\s/.test(line[end - 1])) end--;
  return { level, title: line.slice(level, end) };
}

export function findSection(doc, name) {
  const lines = doc.split(/\r?\n/);
  const want = wsKey(name).replace(/^#+\s*/, "").toLowerCase();
  for (let i = 0; i < lines.length; i++) {
    const m = headingOf(lines[i]);
    if (!m || m.title.trim() === "" && want !== "" || wsKey(m.title).toLowerCase() !== want) continue;
    let end = lines.length;
    for (let j = i + 1; j < lines.length; j++) {
      const h = headingOf(lines[j]);
      if (h && h.title.trim() !== "" && h.level <= m.level) { end = j; break; }
    }
    const body = lines.slice(i, end).join("\n").trim();
    return body || null;
  }
  return null;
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
  const t = { scripts: new Map(), things: new Map(), pins: new Map(), settings: new Map(), teams: new Map(), episodes: new Map(), requests: new Map(), runs: new Map(), ideas: new Map(), documents: new Map(), pages: new Map(), reports: new Map(), claims: [], sources: [] };
  const log = [];
  const state = { mode: "alice", failPins: false, failPreview: 0, failMake: 0, failList: false, failRequests: false, retryFail: false, failScript: false, failAudio: false, failPinWrite: false, audioBytes: 4096, handedOff: [] };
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
    document: (sub, x = {}) => { const r = { id: uid("d1"), owner_sub: sub, path: "documents/k-1/Note.md", title: "A note", body: "", ...x }; t.documents.set(r.id, r); return r.id; },
    // a claim the owner could tick for one thing (idea, run or report id): owner-checked on read, like repo/episode_inputs.ts
    claim: (thing, sub, x = {}) => { const r = { id: uid("c2"), thing, owner_sub: sub, text: "A claim", marker: "private", ...x }; t.claims.push(r); return r.id; },
    // a source of one thing: an ACTIVE row of the shared library that belongs to it (repo/episode_sources.ts); `hidden` is a suppressed, cut-loose or erased one
    source: (thing, x = {}) => { const r = { id: uid("5c"), thing, title: "A source", marker: "cloud", hidden: false, ...x }; t.sources.push(r); return r.id; },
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


  // ---- rwr-pod-about-api: logic/pod_about.ts parseOptions() + compose(), repo/podcasts.ts inputsPreview() / createRequest(), as the server has them
  function parseOptions(raw, kind) {
    if (raw === undefined || raw === null) return {};
    if (typeof raw !== "object" || Array.isArray(raw)) throw new Bad(SENTENCES.shape);
    const known = new Set(["scope", "passage", "chosen", "focus", "length_minutes"]);
    if (Object.keys(raw).some((k) => !known.has(k))) throw new Bad(SENTENCES.shape);
    const out = {};
    if (raw.scope !== undefined) {
      if (typeof raw.scope !== "string" || !(SCOPES[kind] ?? []).includes(raw.scope)) throw new Bad(SENTENCES.scope);
      out.scope = raw.scope;
    }
    const scope = out.scope ?? (SCOPES[kind]?.[0] ?? "whole");
    if (raw.chosen !== undefined) {
      if (!Array.isArray(raw.chosen) || raw.chosen.length > CHOSEN_MAX) throw new Bad(SENTENCES.chosen);
      const seen = new Set();
      const list = [];
      for (const c of raw.chosen) {
        if (!c || typeof c !== "object" || typeof c.type !== "string" || typeof c.id !== "string" || !["claim", "source"].includes(c.type) || !c.id || c.id.length > 600 || CONTROL.test(c.id) || Object.keys(c).some((k) => k !== "type" && k !== "id")) throw new Bad(SENTENCES.chosen);
        const k = `${c.type}:${c.id}`;
        if (seen.has(k)) throw new Bad(SENTENCES.chosen);
        seen.add(k);
        list.push({ type: c.type, id: c.id });
      }
      if (list.length && scope !== "chosen") throw new Bad(SENTENCES.chosenScope);
      out.chosen = list;
    }
    if (raw.passage !== undefined) {
      if (typeof raw.passage !== "string" || !raw.passage.trim() || raw.passage.length > PASSAGE_MAX) throw new Bad(SENTENCES.passage);
      if (scope !== "highlight" && scope !== "section") throw new Bad(SENTENCES.passageScope);
      out.passage = raw.passage;
    } else if (scope === "highlight" || scope === "section") {
      throw new Bad(SENTENCES.passage);
    }
    if (raw.focus !== undefined) {
      if (typeof raw.focus !== "string" || raw.focus.length > FOCUS_MAX || CONTROL.test(raw.focus)) throw new Bad(SENTENCES.focus);
      const f = raw.focus.trim();
      if (f) out.focus = f;
    }
    if (raw.length_minutes !== undefined) {
      const n = raw.length_minutes;
      if (typeof n !== "number" || !Number.isInteger(n) || n < LENGTH_MIN || n > LENGTH_MAX) throw new Bad(SENTENCES.length);
      out.length_minutes = n;
    }
    if (out.scope === undefined && (out.chosen || out.passage)) out.scope = scope;
    return out;
  }
  // the owner-checked parts of a thing (repo/episode_inputs.ts resolveParts): its head, its claims (the caller's own, at most CLAIMS_LISTED_MAX) and its active sources (at most SOURCES_LISTED_MAX)
  function partsOf(sub, from) {
    if (!resolves(sub, from)) return null;
    const head = (type, id, label) => ({ type, id, label, marker: "private" });
    if (from.kind === "document") {
      const d = [...t.documents.values()].find((x) => x.owner_sub === sub && x.path === from.id);
      return { head: [head("document", from.id, d.title)], candidates: [], claimsTotal: 0, sources: [], sourcesTotal: 0, document: d.body.slice(0, TEXT_MAX), claimsInText: false };
    }
    if (from.kind === "topic") return { head: [head("topic", from.id, t.pages.get(from.id).title)], candidates: [], claimsTotal: 0, sources: [], sourcesTotal: 0, claimsInText: false };
    const row = from.kind === "run" ? t.runs.get(from.id) : from.kind === "idea" ? t.ideas.get(from.id) : t.reports.get(from.id);
    const title = from.kind === "run" ? row.question : from.kind === "idea" ? row.title : row.title ?? "A report";
    const claims = [...t.claims].filter((c) => c.thing === from.id && c.owner_sub === sub).sort((a, b) => (a.text < b.text ? -1 : a.text > b.text ? 1 : a.id < b.id ? -1 : 1));
    const srcs = t.sources.filter((x) => x.thing === from.id && !x.hidden).sort((a, b) => (a.title < b.title ? -1 : a.title > b.title ? 1 : a.id < b.id ? -1 : 1));
    return {
      head: [head(from.kind, from.id, title)],
      candidates: claims.slice(0, CLAIMS_LISTED_MAX).map((c) => ({ item: { type: "claim", id: c.id, label: c.text.slice(0, 120), marker: c.marker }, block: c.text })), claimsTotal: claims.length,
      sources: srcs.slice(0, SOURCES_LISTED_MAX).map((x) => ({ item: { type: "source", id: x.id, label: x.title.slice(0, 120), marker: x.marker }, block: x.title })), sourcesTotal: srcs.length,
      claimsInText: from.kind !== "report",
    };
  }
  // compose(): ONE function for the preview and the request. A chosen id that is not a candidate of THIS owner's thing is `unknown`.
  function compose(p, kind, o) {
    const scope = o.scope ?? (SCOPES[kind]?.[0] ?? "whole");
    const all = [...p.candidates, ...p.sources];
    let picked;
    const unknown = [];
    const keyOf = (c) => `${c.item.type}:${c.item.id}`;
    if (scope === "chosen") {
      const have = new Map(all.map((c) => [keyOf(c), c]));
      const got = new Map();
      for (const c of o.chosen ?? []) { const hit = have.get(`${c.type}:${c.id}`); if (hit) got.set(keyOf(hit), hit); else unknown.push(`${c.type}:${c.id}`); }
      picked = all.filter((c) => got.has(keyOf(c)));
    } else if (scope === "this") picked = [];
    else picked = p.candidates;
    if (unknown.length) return { m: null, unknown };
    let pre = [];
    if (p.document !== undefined) {
      if (scope === "highlight") {
        const found = findPassage(p.document, o.passage ?? "");
        if (found === null) throw new Bad(SENTENCES.notFoundPassage);
        pre = [found];
      } else if (scope === "section") {
        const found = findSection(p.document, o.passage ?? "");
        if (found === null) throw new Bad(SENTENCES.notFoundSection);
        pre = [found];
      } else pre = [p.document];
    }
    const kept = picked;
    const text = [...pre, ...kept.map((c) => c.block)].join("\n\n");
    return { m: { text, items: [...p.head, ...kept.map((c) => c.item)], included: new Set(kept.map(keyOf)), cut: false, leftOut: 0 }, unknown: [] };
  }
  function previewOf(sub, b) {
    if (!b || typeof b !== "object" || !b.from || typeof b.from.kind !== "string" || typeof b.from.id !== "string" || !b.from.id.trim() || b.from.id.length > 512) return err(400, "from is {kind, id}");
    const from = b.from;
    if (!KINDS.includes(from.kind)) return err(400, `from.kind is one of ${KINDS.join(", ")}`);
    if (!AVAILABLE.includes(from.kind)) return err(409, "episodes from this kind are not available yet");
    let opts;
    try { opts = parseOptions(b.options, from.kind); } catch (e) { if (e instanceof Bad) return err(400, e.message); throw e; }
    const parts = partsOf(sub, from);
    if (!parts) return err(404, NO_INPUT);
    let c;
    try { c = compose(parts, from.kind, opts); } catch (e) { if (e instanceof Bad) return err(400, e.message); throw e; }
    if (c.unknown.length || !c.m) return err(404, NO_INPUT);
    const all = [...parts.head, ...parts.candidates.map((x) => x.item), ...parts.sources.map((x) => x.item)];
    const key = (i) => `${i.type}:${i.id}`;
    const items = all.map((i, n) => ({ ...i, included: n < parts.head.length || c.m.included.has(key(i)) }));
    const tally = (xs) => xs.reduce((o, x) => ((o[x.type] = (o[x.type] ?? 0) + 1), o), {});
    const candidates = tally(all);
    if (parts.claimsTotal > parts.candidates.length) candidates.claim = parts.claimsTotal;
    if (parts.sourcesTotal > parts.sources.length) candidates.source = parts.sourcesTotal;
    return {
      status: 200,
      headers: { "cache-control": "private, no-store" },
      body: {
        kind: from.kind, id: from.id, scope: opts.scope ?? (SCOPES[from.kind]?.[0] ?? "whole"), scopes: [...(SCOPES[from.kind] ?? [])], items,
        counts: tally(items.filter((i) => i.included)), candidates, cut: parts.claimsTotal > parts.candidates.length || parts.sourcesTotal > parts.sources.length, limit: CLAIMS_LISTED_MAX,
        text_chars: Array.from(c.m.text).length, text_clipped: c.m.cut, left_out: c.m.leftOut, sources_limit: SOURCES_LISTED_MAX,
        limits: { focus_chars: FOCUS_MAX, passage_chars: PASSAGE_MAX, chosen_max: CHOSEN_MAX, length_min: LENGTH_MIN, length_max: LENGTH_MAX, length_presets: [...LENGTH_PRESETS] },
      },
    };
  }

  function createRequest(sub, b) {
    if (state.failMake) return err(state.failMake, "internal");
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
    let input = null;
    if (b.options !== undefined && b.from !== undefined) {
      let opts, c;
      try {
        opts = parseOptions(b.options, b.from.kind);
        c = compose(partsOf(sub, b.from), b.from.kind, opts);
      } catch (e) { if (e instanceof Bad) return err(400, e.message); throw e; }
      if (c.unknown.length || !c.m) return err(404, NO_INPUT);
      input = { scope: opts.scope ?? null, focus: opts.focus ?? null, length_minutes: opts.length_minutes ?? null, items: c.m.items.map((i) => ({ type: i.type, id: i.id })), text: c.m.text };
    }
    const id = seed.request(sub, { team_id: b.team_id, title: b.title, from: b.from ?? null, options: b.options ?? null, input });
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
    if (method === "POST" && path === "/workbench/contract/podcasts/inputs-preview") {
      if (state.failPreview) return err(state.failPreview, "internal");
      return previewOf(sub, body);
    }
    if (method === "GET" && path === "/workbench/contract/podcast-pins") {
      if (state.failPins) return err(500, "internal");
      const off = Math.max(0, parseInt(q.get("offset") ?? "0", 10) || 0);
      const mineAll = [...t.pins.values()].filter((p) => p.owner_sub === sub && openable(p, sub)).sort((a, b) => b.created_at.localeCompare(a.created_at));
      return { status: 200, body: { pins: mineAll.slice(off, off + Math.min(Math.max(parseInt(q.get("limit") ?? "200", 10) || 200, 1), 500)).map(pinView), total: mineAll.length } };
    }
    if (method === "GET" && path === "/workbench/contract/teams") {
      return { status: 200, body: { teams: mine(t.teams, sub).sort((a, b) => a.name.localeCompare(b.name)).map((x) => ({ id: x.id, name: x.name, description: "", origin: "operator", presenters: (x.presenters ?? []).map((n, i) => ({ position: i, presenter_id: "p" + i, name: n })), formats: [] })) } };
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
    if (name === "fail-preview") { state.failPreview = arg.status ?? 0; return { failPreview: state.failPreview }; }
    if (name === "fail-make") { state.failMake = arg.status ?? 0; return { failMake: state.failMake }; }
    if (name === "fail-pins") { state.failPins = !!arg.on; return { failPins: state.failPins }; }
    if (name === "unshare-all") { for (const e of t.episodes.values()) e.shared = false; return { ok: true }; }
    if (name === "stage") { const r = t.requests.get(arg.id); Object.assign(r, arg.set ?? {}); return { ok: true }; }
    if (name === "share") { const e = t.episodes.get(arg.id); e.shared = !!arg.on; return { shared: e.shared }; }
    throw new Error("no such hook " + name);
  }

  return { people, state, log, seed, handle, hook, iso, t, requestView, episodeView };
}
