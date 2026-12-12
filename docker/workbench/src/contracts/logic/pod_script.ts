// rwr-pod-script-api: the pure side of an episode's TIMED SCRIPT - what a player shows while it plays: the lines with their
// speaker and start time, the segments and the chapter strip that matches them, and per segment the "Drawn from" list.
// No database, no file system, no network: repo/pod_script.ts reads the archive and resolves the references; this file shapes.
//
// WHERE THE DATA COMES FROM (findings/rwr-pod-script-api.md F1): openbrain-podcast archives two parts beside every episode's audio
//   transcript.json  { title, turns: [{ presenterId, text }], segments?: [{ title, start_turn, drawn_from?: [{ type, id }] }] }
//   render.json      { team, turns: [{ index, presenterId, presenter, seconds, ... }], stats }   one entry per spoken turn
// No start time is stored. The renderer joins the voiced turns in order with a fixed pause (renderer.ts, pauseMs 350), so a line
// starts where the turns before it end plus one pause for each: the time is DERIVED from render.json's per-turn seconds, no
// render-service change. When render.json is absent, unreadable or does not match the transcript turn for turn, the script is
// served UNTIMED and says so (never an error). `segments` is optional: no producer writes it yet (the material kinds script a
// whole episode as one piece), so today an episode is one segment; a producer that writes it gets chapters with no change here.
//
// THE PRIVACY RULE (the heart of the item): a drawn-from reference is named only when the VIEWER can read the thing it points
// at. Whatever the viewer cannot read is ONE generic line - no title, id, kind, count or position - appended after the readable
// ones. The universe of references is the request row's recorded `source.items` (type and id only: the stored labels are never
// used); the viewer's own owner-checked read decides which of them it may name, and gives the name.
export const PAUSE_SECONDS = 0.35; // recipes/daily-digest/src/podcast/renderer.ts: silence(o.pauseMs ?? 350)
export const GENERIC_LINE = "Something you can't open";
export const UNTIMED_NOTE = "This episode has no line times, so you can read the script but not jump to a line.";
export const NO_SCRIPT_NOTE = "No script is stored for this episode.";
export const PART_MAX = 2 * 1024 * 1024; // a script part is a few kB to a few hundred kB; a bigger one is not the writer's
export const LINES_MAX = 5000;
export const SEGMENTS_MAX = 200;
export const REFS_MAX = 400;
const TITLE_MAX = 200;
const SPEAKER_MAX = 80;

export interface Ref {
  type: string;
  id: string;
}
export const keyOf = (r: Ref): string => `${r.type}\u0000${r.id}`;

export interface Turn {
  presenterId: string;
  text: string;
}
export interface StoredSegment {
  title: string;
  start_turn: number;
  drawn_from: Ref[] | null; // null = every recorded reference of the episode
}
export interface ParsedTranscript {
  turns: Turn[];
  segments: unknown; // checked by segmentsOf (a cut that does not hold is not trusted)
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) : s);
const r3 = (x: number) => Math.round(x * 1000) / 1000;

/** transcript.json as turns, or null when it is not a transcript. */
export function parseTranscript(raw: unknown): ParsedTranscript | null {
  if (!isObj(raw) || !Array.isArray(raw.turns) || raw.turns.length < 1 || raw.turns.length > LINES_MAX) return null;
  const turns: Turn[] = [];
  for (const t of raw.turns) {
    if (!isObj(t) || typeof t.text !== "string") return null;
    turns.push({ presenterId: typeof t.presenterId === "string" ? t.presenterId : "", text: t.text });
  }
  return { turns, segments: raw.segments };
}

export interface LineTime {
  start: number;
  end: number;
}
/** The time of each line, or null when the times cannot be trusted. Every turn must have a finite, positive length and the
 *  render's turn count must be the transcript's: anything else is no times at all (an untimed transcript), never a guess. */
export function timesOf(lines: number, render: unknown): LineTime[] | null {
  const turns = isObj(render) ? render.turns : undefined;
  if (!Array.isArray(turns) || lines < 1 || turns.length !== lines) return null;
  const out: LineTime[] = [];
  let at = 0;
  for (const t of turns) {
    const s = isObj(t) ? t.seconds : undefined;
    if (typeof s !== "number" || !Number.isFinite(s) || s <= 0) return null;
    out.push({ start: r3(at), end: r3(at + s) });
    at = at + s + PAUSE_SECONDS;
  }
  return out;
}

/** The speaker of each line: the presenter's name as the render recorded it; "Host A", "Host B" ... by first appearance otherwise. */
export function speakersOf(turns: Turn[], render: unknown): string[] {
  const rt = isObj(render) && Array.isArray(render.turns) && render.turns.length === turns.length ? render.turns : null;
  const letters = new Map<string, number>();
  return turns.map((t, i) => {
    const named = rt && isObj(rt[i]) && typeof (rt[i] as Record<string, unknown>).presenter === "string" ? ((rt[i] as Record<string, unknown>).presenter as string).trim() : "";
    if (named) return clip(named, SPEAKER_MAX);
    if (!letters.has(t.presenterId)) letters.set(t.presenterId, letters.size);
    const n = letters.get(t.presenterId)!;
    return n < 26 ? `Host ${String.fromCharCode(65 + n)}` : "Host";
  });
}

export interface Segment {
  index: number;
  title: string;
  first_line: number;
  last_line: number;
  start: number | null;
  end: number | null;
  refs: Ref[] | null;
}

function refsOf(v: unknown): Ref[] | null {
  if (!Array.isArray(v)) return null;
  const out: Ref[] = [];
  for (const r of v.slice(0, REFS_MAX)) if (isObj(r) && typeof r.type === "string" && typeof r.id === "string") out.push({ type: r.type, id: r.id });
  return out;
}

/** The segments: the stored cut when it holds (first at line 0, strictly increasing, inside the lines, each titled), else ONE
 *  segment for the whole episode. The chapter strip is derived from this list, so they cannot disagree. */
export function segmentsOf(lines: number, stored: unknown, times: LineTime[] | null, episodeTitle: string): Segment[] {
  const whole = (): Segment[] => [{
    index: 0, title: clip(episodeTitle, TITLE_MAX), first_line: 0, last_line: lines - 1,
    start: times ? times[0].start : null, end: times ? times[lines - 1].end : null, refs: null,
  }];
  if (lines < 1) return [];
  if (!Array.isArray(stored) || stored.length < 1 || stored.length > SEGMENTS_MAX) return whole();
  const cut: StoredSegment[] = [];
  for (const s of stored) {
    if (!isObj(s) || typeof s.title !== "string" || !s.title.trim() || !Number.isInteger(s.start_turn)) return whole();
    cut.push({ title: clip(s.title.trim(), TITLE_MAX), start_turn: s.start_turn as number, drawn_from: s.drawn_from === undefined ? null : refsOf(s.drawn_from) });
  }
  if (cut[0].start_turn !== 0) return whole();
  for (let i = 1; i < cut.length; i++) if (cut[i].start_turn <= cut[i - 1].start_turn || cut[i].start_turn >= lines) return whole();
  return cut.map((s, i) => {
    const last = i + 1 < cut.length ? cut[i + 1].start_turn - 1 : lines - 1;
    return {
      index: i, title: s.title, first_line: s.start_turn, last_line: last,
      start: times ? times[s.start_turn].start : null, end: times ? times[last].end : null, refs: s.drawn_from,
    };
  });
}

/** The references an episode records (type and id only), in the order recorded, without repeats. */
export function recordedRefs(input: unknown): Ref[] {
  const src = isObj(input) && isObj(input.source) ? input.source : null;
  const items = src && Array.isArray(src.items) ? src.items : [];
  const seen = new Set<string>();
  const out: Ref[] = [];
  for (const it of items) {
    if (!isObj(it) || typeof it.type !== "string" || typeof it.id !== "string") continue;
    const r = { type: it.type, id: it.id };
    if (seen.has(keyOf(r))) continue;
    seen.add(keyOf(r));
    out.push(r);
    if (out.length >= REFS_MAX) break;
  }
  return out;
}

/** The thing the request was made from (the one a resolver is asked for), or null for a room transcript. */
export function primaryOf(input: unknown): { kind: string; id: string } | null {
  const src = isObj(input) && isObj(input.source) ? input.source : null;
  return src && typeof src.kind === "string" && typeof src.id === "string" && src.id ? { kind: src.kind, id: src.id } : null;
}

export interface DrawnFrom {
  readable: boolean;
  type: string | null;
  id: string | null;
  label: string;
}

/** One segment's list. `visible` maps a reference to its name AS THE VIEWER READS IT now; a reference not in it (not readable by the
 *  viewer, gone, never recorded for this episode) is hidden. The hidden ones are NOT listed: one generic line follows the readable
 *  ones whenever at least one is hidden, so neither how many nor where they stood shows. */
export function drawnFromOf(refs: Ref[], visible: Map<string, string>): DrawnFrom[] {
  const seen = new Set<string>();
  const out: DrawnFrom[] = [];
  let hidden = false;
  for (const r of refs) {
    const k = keyOf(r);
    if (seen.has(k)) continue;
    seen.add(k);
    const name = visible.get(k);
    if (name === undefined) hidden = true;
    else out.push({ readable: true, type: r.type, id: r.id, label: name });
  }
  if (hidden) out.push({ readable: false, type: null, id: null, label: GENERIC_LINE });
  return out;
}

export interface PodScript {
  episode_id: string;
  title: string;
  seconds: number | null;
  line_seeking: boolean;
  note: string | null;
  lines: { index: number; speaker: string; text: string; start: number | null; end: number | null; segment: number }[];
  segments: { index: number; title: string; first_line: number; last_line: number; start: number | null; end: number | null; drawn_from: DrawnFrom[] }[];
  chapters: { index: number; title: string; start: number | null; end: number | null }[];
}

export interface ScriptInputs {
  episodeId: string;
  title: string;
  seconds: number | null;
  transcript: ParsedTranscript | null;
  render: unknown;
  universe: Ref[]; // what the episode recorded it was drawn from
  visible: Map<string, string>; // of those, what THE VIEWER may name, and the name the viewer's own read gave
}

export function buildScript(i: ScriptInputs): PodScript {
  const head = { episode_id: i.episodeId, title: i.title, seconds: i.seconds };
  if (!i.transcript) return { ...head, line_seeking: false, note: NO_SCRIPT_NOTE, lines: [], segments: [], chapters: [] };
  const turns = i.transcript.turns;
  const times = timesOf(turns.length, i.render);
  const segs = segmentsOf(turns.length, i.transcript.segments, times, i.title);
  const speakers = speakersOf(turns, i.render);
  const segmentOf = (line: number) => segs.findIndex((s) => line >= s.first_line && line <= s.last_line);
  // only a reference the episode recorded can be named (a segment that points elsewhere names nothing it was not made from)
  const visible = new Map([...i.visible].filter(([k]) => i.universe.some((r) => keyOf(r) === k)));
  return {
    ...head,
    line_seeking: times !== null,
    note: times ? null : UNTIMED_NOTE,
    lines: turns.map((t, n) => ({ index: n, speaker: speakers[n], text: t.text, start: times ? times[n].start : null, end: times ? times[n].end : null, segment: segmentOf(n) })),
    segments: segs.map((s) => ({
      index: s.index, title: s.title, first_line: s.first_line, last_line: s.last_line, start: s.start, end: s.end,
      drawn_from: drawnFromOf(s.refs ?? i.universe, visible),
    })),
    chapters: segs.map((s) => ({ index: s.index, title: s.title, start: s.start, end: s.end })),
  };
}
