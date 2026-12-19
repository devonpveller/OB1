// What Podcasts > Now playing reads (rwr-pod-player): the episode's TIMED SCRIPT, GET /workbench/contract/podcasts/{id}/script
// (rwr-pod-script-api; schema PodcastScript), and the pure helpers the transcript, the chapter strip and "Drawn from, at this moment" use.
//
// Who may see what is the server's rule, and this file never widens it: the script is read for the episode the PLAYER holds (an episode the person
// can open: their own, or a shared one), another person's unshared episode and a missing one are the one 404, and each segment's drawn_from is
// already resolved FOR THE CALLER (what they may not open is ONE generic line, no title, kind, id, count or position). This file keeps that line
// exactly one line: its words are the app's own, whatever the server's label says. No sentence of the server's (`note`) is printed either: the
// app has two sentences of its own, picked by what the answer holds.
import { api } from "../../lib/api";
import { beingMade, failed, lengthText, ownerLabel } from "./podcasts-data";
import type { Episode, RenderRequest, Tab } from "./podcasts-data";

const enc = encodeURIComponent;
/** Podcasts > Now playing: the same screen as the list, in its other view (the mini player's title and the player card open it). */
export const NOW_HREF = "/podcasts?view=now";
export type Line = { index: number; speaker: string; text: string; start: number | null; end: number | null; segment: number };
export type Segment = { index: number; title: string; firstLine: number; lastLine: number; start: number | null; end: number | null; drawn: Drawn[] };
export type Chapter = { index: number; title: string; start: number | null; end: number | null };
export type Drawn = { readable: true; type: DrawnKind; id: string; label: string } | { readable: false };
export type Script = { episodeId: string; title: string; seconds: number | null; lineSeeking: boolean; lines: Line[]; segments: Segment[]; chapters: Chapter[] };

export const DRAWN_KINDS = ["idea", "claim", "report", "run", "document", "topic", "source"] as const;
export type DrawnKind = (typeof DRAWN_KINDS)[number];
export const KIND_WORD: Record<DrawnKind, string> = { idea: "Idea", claim: "Claim", report: "Report", run: "Research run", document: "Document", topic: "Topic", source: "Source" };
export const HIDDEN_LINE = "Something you can't open"; // the app's own words for the one line (logic/pod_script.ts GENERIC_LINE; test/podcasts-drift.test.ts holds them equal)
export const UNTIMED_NOTE = "This episode has no line times, so you can read the script but not jump to a line.";
export const NO_SCRIPT_NOTE = "No script is stored for this episode.";
const TEXT_MAX = 20000;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const str = (x: unknown, max = 400) => (typeof x === "string" ? x.slice(0, max) : "");
const num = (x: unknown): number | null => (typeof x === "number" && Number.isFinite(x) && x >= 0 ? x : null);
const int = (x: unknown): number | null => (typeof x === "number" && Number.isInteger(x) && x >= 0 ? x : null);

/** Where a drawn-from item opens (an address of this app), or null when the kind is not one the app knows. The id is encoded; it is never a path. */
export function drawnHref(type: DrawnKind, id: string): string {
  switch (type) {
    case "idea": return "/ideas?idea=" + enc(id);
    case "run": case "report": return "/research?run=" + enc(id);
    case "claim": return "/library?claim=" + enc(id);
    case "source": return "/library?source=" + enc(id);
    case "topic": return "/library?topic=" + enc(id);
    case "document": return "/documents/" + enc(id);
  }
}

function mapDrawn(d: unknown): Drawn | null {
  if (!isObj(d)) return null;
  if (d.readable !== true) return { readable: false };
  const type = DRAWN_KINDS.find((k) => k === d.type);
  const id = str(d.id, 512);
  if (!type || !id) return { readable: false }; // a kind or id the app cannot open is shown as the one generic line, never as a half item
  return { readable: true, type, id, label: str(d.label, 200).trim() || KIND_WORD[type] };
}
/** A segment's list, as the server sent it but with AT MOST ONE generic line, last. */
export function mapDrawnList(v: unknown): Drawn[] {
  const out: Drawn[] = [];
  let hidden = false;
  if (Array.isArray(v)) for (const d of v.slice(0, 200)) { const m = mapDrawn(d); if (!m) continue; if (m.readable) out.push(m); else hidden = true; }
  if (hidden) out.push({ readable: false });
  return out;
}

/** A 200 that is not the route's JSON (a sign-in page, a wrong shape) is a FAILED read, never an empty script. */
export function mapScript(data: unknown): Script {
  if (!isObj(data) || !Array.isArray(data.lines) || !Array.isArray(data.segments) || !Array.isArray(data.chapters)) throw new Error("unexpected answer: not a script");
  const lines: Line[] = data.lines.slice(0, 5000).map((l, i) => {
    const o = isObj(l) ? l : {};
    return { index: i, speaker: str(o.speaker, 80).trim() || "Speaker", text: str(o.text, TEXT_MAX), start: num(o.start), end: num(o.end), segment: int(o.segment) ?? 0 };
  });
  const segments: Segment[] = data.segments.slice(0, 200).map((s, i) => {
    const o = isObj(s) ? s : {};
    return { index: i, title: str(o.title, 200), firstLine: int(o.first_line) ?? 0, lastLine: int(o.last_line) ?? 0, start: num(o.start), end: num(o.end), drawn: mapDrawnList(o.drawn_from) };
  });
  const chapters: Chapter[] = data.chapters.slice(0, 200).map((c, i) => { const o = isObj(c) ? c : {}; return { index: i, title: str(o.title, 200), start: num(o.start), end: num(o.end) }; });
  // line-seeking is true only when EVERY line really has a time (never believe the flag over the lines)
  const lineSeeking = data.line_seeking === true && lines.length > 0 && lines.every((l) => l.start !== null);
  return { episodeId: str(data.episode_id, 80), title: str(data.title, 200), seconds: num(data.seconds), lineSeeking, lines, segments, chapters };
}

/** One read of one episode's script. A throw is a failed read (the caller shows the R4 card and a Retry); no text of the answer is kept. */
export async function readScript(id: string): Promise<Script> {
  const { data } = await api("GET", `/workbench/contract/podcasts/${enc(id)}/script`);
  return mapScript(data);
}

/** The line being spoken at time t: the last line that started at or before t (null before the first line, or when the script has no times). */
export function lineAt(lines: Line[], t: number): number | null {
  if (!lines.length || lines[0].start === null || !Number.isFinite(t)) return null;
  let lo = 0, hi = lines.length - 1, at = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const s = lines[mid].start;
    if (s !== null && s <= t + 1e-6) { at = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return at < 0 ? null : at;
}
/** The segment (chapter) a line belongs to, as its index in `segments`; the first one when the line says none. */
export function segmentOfLine(s: Script, line: number | null): number {
  const l = line === null ? null : s.lines[line];
  if (!l) return 0;
  const k = s.segments.findIndex((x) => l.index >= x.firstLine && l.index <= x.lastLine);
  return k >= 0 ? k : 0;
}
/** The chapter containing time t (by its start), for a script whose chapters carry times. */
export function chapterAt(chapters: Chapter[], t: number): number {
  let at = 0;
  chapters.forEach((c, i) => { if (c.start !== null && c.start <= t + 1e-6) at = i; });
  return at;
}
/** The line a Prev / Next step goes to: Prev goes to the start of this line, or the one before when the playhead is already within 2 s of it. */
export function stepLine(lines: Line[], t: number, dir: -1 | 1): number | null {
  const cur = lineAt(lines, t);
  if (cur === null) return dir === 1 && lines.length ? 0 : null;
  if (dir === 1) return cur + 1 < lines.length ? cur + 1 : null;
  const s = lines[cur].start ?? 0;
  return t - s > 2 ? cur : cur > 0 ? cur - 1 : cur;
}
/** The fractions of the strip's width, by chapter length (a chapter without times shares what is left equally). */
export function chapterWidths(chapters: Chapter[], total: number | null): number[] {
  const len = chapters.map((c) => (c.start !== null && c.end !== null && c.end > c.start ? c.end - c.start : 0));
  const sum = len.reduce((a, b) => a + b, 0) || (total ?? 0);
  if (!(sum > 0)) return chapters.map(() => 1);
  return len.map((l) => Math.max(l / sum, 0.04));
}
/** "at 2:41 · Power draw" - the line above "Drawn from, at this moment". */
export const drawnAtText = (t: number, chapter: string) => `at ${lengthText(t) || "0:00"}${chapter ? " · " + chapter : ""}`;

/** Keep the element inside its scroll box: scrolls the BOX (never the page), centring the element. Returns the new scrollTop. */
export function scrollIntoBox(box: HTMLElement, el: HTMLElement): number {
  const b = box.getBoundingClientRect(), r = el.getBoundingClientRect();
  const top = box.scrollTop + (r.top - b.top) - (box.clientHeight - r.height) / 2;
  box.scrollTop = Math.max(0, top);
  return box.scrollTop;
}

// ---- the narrow timeline strip of Now playing: the rows of the tab the person chose, one line each (canvas "Timeline" column)
export type StripRow = { key: string; title: string; line: string; episodeId: string | null; pins: number; seconds: number | null };
/** What the strip says under its banner, by tab (the canvas words, with "tab above" made true: the tabs are on the list view). */
export const STRIP_NOTE: Record<Tab, string> = {
  all: "Every episode. Change the tab on the list to narrow it.",
  radios: "Episodes made by your radios.",
  episodes: "One-off episodes you made.",
  progress: "Not playable yet. Open the list to see each stage.",
  failed: "Open the list to fix and retry.",
  pinned: "Episodes with pins in them.",
};
export const TAB_WORD: Record<Tab, string> = { all: "All", radios: "Radios", episodes: "Episodes", progress: "In progress", failed: "Failed", pinned: "Pinned" };
export function stripRows(tab: Tab, episodes: Episode[], requests: RenderRequest[], pinsBy: Map<string, number>): StripRow[] {
  const ep = (e: Episode): StripRow => ({ key: "e" + e.id, title: e.title, line: [ownerLabel(e), lengthText(e.seconds)].filter(Boolean).join(" · "), episodeId: e.id, pins: pinsBy.get(e.id) ?? 0, seconds: e.seconds });
  if (tab === "radios") return [];
  if (tab === "progress") return beingMade(requests).map((r) => ({ key: "m" + r.id, title: r.title, line: "In progress", episodeId: null, pins: 0, seconds: null }));
  if (tab === "failed") return failed(requests).map((r) => ({ key: "f" + r.id, title: r.title, line: "Failed", episodeId: null, pins: 0, seconds: null }));
  if (tab === "pinned") return episodes.filter((e) => (pinsBy.get(e.id) ?? 0) > 0).map(ep);
  return episodes.map(ep);
}
