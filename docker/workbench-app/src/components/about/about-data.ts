// The shared About dialog's reads and writes (rwr-pod-about): "Discuss it as a podcast". Every call goes through lib/api.ts (the one door); nothing
// is kept in the browser and nothing here names a person. What the server decides and this file only shows:
//   POST /podcasts/inputs-preview   what a request with these options would hold, BEFORE it is made (rwr-pod-about-api): the thing, every claim and
//                                   source that could be ticked, which are included, per-type counts, the cut flags, the limits
//   POST /podcasts/requests         the request, with `options` {scope, passage, chosen, focus, length_minutes}; what the preview showed is what is sent
// The words the dialog shows for a refusal are FIXED sentences chosen by the status (400 / 404 / 409 and "anything else"); a server body is never
// shown, not even a part of it (it can carry another person's text, or nothing the person can act on).
import { api, ApiError } from "../../lib/api";

export type AboutKind = "idea" | "run" | "report" | "document" | "topic";
export type Marker = "private" | "cloud" | "unreachable";
export type Tickable = "claim" | "source";
export type Chosen = { type: Tickable; id: string };
export type PreviewItem = { type: string; id: string; label: string; marker: Marker; included: boolean };
export type Limits = { focusChars: number; passageChars: number; chosenMax: number; lengthMin: number; lengthMax: number; lengthPresets: number[] };
/** exactly what the read was asked: the request is made from THIS, never from what the screen holds now */
export type Asked = { scope: string; passage: string | null; chosen: Chosen[] };
export type Preview = {
  kind: string; id: string; scope: string; scopes: string[]; items: PreviewItem[]; counts: Record<string, number>; candidates: Record<string, number>;
  cut: boolean; limit: number; textClipped: boolean; leftOut: number; sourcesLimit: number; textChars: number; limits: Limits; asked: Asked;
};

const BASE = "/workbench/contract/podcasts";
export const TITLE_MAX = 200;
export const TICK_TYPES: Tickable[] = ["claim", "source"];
const DEFAULT_LIMITS: Limits = { focusChars: 300, passageChars: 4000, chosenMax: 200, lengthMin: 3, lengthMax: 60, lengthPresets: [5, 10, 15, 25] };

// ---- the scopes each kind offers (the API's own; 'connections', 'with-sources' and a document's 'chosen' are deferred and never offered)
export type ScopeDef = { key: string; label: string; note: string };
export const SCOPES: Record<AboutKind, ScopeDef[]> = {
  idea: [
    { key: "this", label: "This idea", note: "The idea as worded now, and nothing else. Tick a claim or a source below to add it." },
    { key: "chosen", label: "Chosen claims and sources", note: "The idea, and only the claims and sources you tick below." },
  ],
  run: [
    { key: "all", label: "Everything in it", note: "The run and its claims. Untick anything you do not want spoken about." },
    { key: "this", label: "Only the run", note: "The run's question and answer, with none of its claims. Tick a claim or a source below to add it." },
    { key: "chosen", label: "Chosen claims and sources", note: "The run, and only the claims and sources you tick below." },
  ],
  report: [
    { key: "all", label: "Everything in it", note: "The report and its claims. Untick anything you do not want spoken about." },
    { key: "this", label: "Only the report", note: "The report with none of its claims. Tick a claim or a source below to add it." },
    { key: "chosen", label: "Chosen claims and sources", note: "The report, and only the claims and sources you tick below." },
  ],
  document: [
    { key: "highlight", label: "The highlight", note: "Only the text you highlighted." },
    { key: "section", label: "This section", note: "The section you are reading, under its heading." },
    { key: "whole", label: "Whole document", note: "Everything in the document as it is now." },
  ],
  topic: [{ key: "whole", label: "The whole topic", note: "The topic page as it is now." }],
};
export const KIND_WORDS: Record<AboutKind, string> = { idea: "idea", run: "research run", report: "report", document: "document", topic: "topic" };
/** the kinds whose scope 'chosen' exists (so a tick can be made) */
export const canChoose = (kind: AboutKind) => SCOPES[kind].some((s) => s.key === "chosen");
export const needsPassage = (scope: string) => scope === "highlight" || scope === "section";

/** The scope a dialog opens on: a document opens on the highlight it was given, else the section, else the whole; the others on their first scope. */
export function firstScope(kind: AboutKind, o: { highlight?: string | null; section?: string | null }): string {
  if (kind === "document") return o.highlight ? "highlight" : o.section ? "section" : "whole";
  if (kind === "idea") return "this";
  return SCOPES[kind][0].key;
}

// ---- keys and the tick list
export const keyOf = (c: { type: string; id: string }) => `${c.type}:${c.id}`;
export const isTickable = (i: { type: string }): i is { type: Tickable } => i.type === "claim" || i.type === "source";
const num = (x: unknown, d: number) => (typeof x === "number" && Number.isFinite(x) ? x : d);
const str = (x: unknown) => (typeof x === "string" ? x : "");
const MARKERS: Marker[] = ["private", "cloud", "unreachable"];

/** the ids ticked in a scope-chosen request, in the order the thing lists them, never more than the server's limit */
export function chosenFrom(items: PreviewItem[], ticked: ReadonlySet<string>): Chosen[] {
  return items.filter((i) => isTickable(i) && ticked.has(keyOf(i))).map((i) => ({ type: i.type as Tickable, id: i.id }));
}
/** what is in the material now, as a set of keys (used to start a choice from the scope the person was on) */
export function includedKeys(p: Preview): Set<string> {
  return new Set(p.items.filter((i) => isTickable(i) && i.included).map(keyOf));
}

// ---- the read
export function optionsOf(a: Asked): Record<string, unknown> {
  const o: Record<string, unknown> = { scope: a.scope };
  if (needsPassage(a.scope) && a.passage !== null) o.passage = a.passage;
  if (a.scope === "chosen") o.chosen = a.chosen.map((c) => ({ type: c.type, id: c.id }));
  return o;
}

/** A 200 that is not the route's JSON, or does not answer THIS question (another scope, another thing), is a failed read: never a list shown as if it were right. */
export function mapPreview(data: any, kind: AboutKind, id: string, asked: Asked): Preview {
  const bad = () => new Error("unexpected answer");
  if (!data || typeof data !== "object" || !Array.isArray(data.items) || !Array.isArray(data.scopes) || typeof data.scope !== "string") throw bad();
  if (data.kind !== kind || data.id !== id || data.scope !== asked.scope) throw bad();
  const items: PreviewItem[] = data.items.map((i: any) => ({
    type: str(i?.type), id: str(i?.id), label: str(i?.label), marker: (MARKERS as string[]).includes(i?.marker) ? (i.marker as Marker) : "private", included: i?.included === true,
  }));
  if (items.some((i) => !i.type || !i.id)) throw bad();
  const rec = (r: any): Record<string, number> => { const o: Record<string, number> = {}; if (r && typeof r === "object") for (const [k, v] of Object.entries(r)) if (typeof v === "number" && Number.isFinite(v)) o[k] = v; return o; };
  const l = data.limits ?? {};
  const presets = Array.isArray(l.length_presets) ? l.length_presets.filter((n: unknown) => Number.isInteger(n) && (n as number) > 0) as number[] : DEFAULT_LIMITS.lengthPresets;
  return {
    kind, id, scope: data.scope, scopes: data.scopes.filter((s: unknown): s is string => typeof s === "string"), items, counts: rec(data.counts), candidates: rec(data.candidates),
    cut: data.cut === true, limit: num(data.limit, 199), textClipped: data.text_clipped === true, leftOut: Math.max(0, num(data.left_out, 0)), sourcesLimit: num(data.sources_limit, 50),
    textChars: Math.max(0, num(data.text_chars, 0)),
    limits: { focusChars: num(l.focus_chars, DEFAULT_LIMITS.focusChars), passageChars: num(l.passage_chars, DEFAULT_LIMITS.passageChars), chosenMax: num(l.chosen_max, DEFAULT_LIMITS.chosenMax),
      lengthMin: num(l.length_min, DEFAULT_LIMITS.lengthMin), lengthMax: num(l.length_max, DEFAULT_LIMITS.lengthMax), lengthPresets: presets.length ? presets : DEFAULT_LIMITS.lengthPresets },
    asked,
  };
}

export class AboutError extends Error {
  /** set by the dialog on a preview refusal: the editor held unsaved text when THIS request was sent, for a scope that reads it */
  saveFirst = false;
  constructor(public status: number) { super("about " + status); }
}
/** the only statuses whose meaning the dialog tells; everything else (403, 5xx, a network failure) is one "could not" with no body */
export const meaningOf = (status: number): 400 | 404 | 409 | 0 => (status === 400 || status === 404 || status === 409 ? status : 0);

export async function readPreview(kind: AboutKind, id: string, asked: Asked): Promise<Preview> {
  try {
    const { data } = await api("POST", `${BASE}/inputs-preview`, { from: { kind, id }, options: optionsOf(asked) });
    return mapPreview(data, kind, id, asked);
  } catch (e) {
    if (e instanceof ApiError) throw new AboutError(e.status);
    throw new AboutError(0);
  }
}

// ---- the request: built from what the preview showed
export type MakeBody = { team_id: string; title: string; from: { kind: AboutKind; id: string }; options: Record<string, unknown> };
/** The request body. The scope, the passage and the ticked ids are the ones the preview was READ with and answered for; a ticked id the preview did not list is not sent. */
export function makeBody(p: Preview, teamId: string, title: string, focus: string, minutes: number | null): MakeBody {
  const listed = new Set(p.items.filter(isTickable).map(keyOf));
  const asked: Asked = { ...p.asked, chosen: p.asked.chosen.filter((c) => listed.has(keyOf(c))) };
  const options = optionsOf(asked);
  const f = focus.trim();
  if (f) options.focus = f;
  if (minutes !== null) options.length_minutes = minutes;
  return { team_id: teamId, title: title.trim().slice(0, TITLE_MAX) || "A new episode", from: { kind: p.kind as AboutKind, id: p.id }, options };
}

export type MadeOutcome = { ok: true } | { ok: false; status: 400 | 404 | 409 | 0 };
export async function makePodcast(body: MakeBody): Promise<MadeOutcome> {
  try {
    const { status, data } = await api("POST", `${BASE}/requests`, body);
    if (status === 202 && typeof (data as any)?.id === "string") return { ok: true };
    return { ok: false, status: 0 };
  } catch (e) {
    return { ok: false, status: e instanceof ApiError ? meaningOf(e.status) : 0 };
  }
}

// ---- the fixed sentences (never a server body)
export const SENTENCE = {
  400: "These choices cannot be used as they are. Change the scope, the focus or the length, then try again.",
  404: "Something you chose is not available any more. Close this and open it again from where it is.",
  409: "An episode from that kind of thing is not available yet.",
  0: "",
} as const;
export const PREVIEW_SENTENCE = {
  400: "That scope cannot be used with this text. Choose another scope.",
  404: "This is not available any more. Close this and open it again from where it is.",
  409: "An episode from that kind of thing is not available yet.",
  0: "",
} as const;
/** a highlight or section refused while the editor holds text the server has not been given: the cause is the save, not the scope */
export const PREVIEW_UNSAVED = "Save the document first, then choose this scope again.";
export const UNCONFIRMED = "We could not confirm who is signed in, so nothing was sent.";
export const UNCHECKED = "We could not check Podcasts › In progress, so nothing was asked again. Look there first, then try again.";

// ---- lengths
export type Len = { kind: "preset"; minutes: number } | { kind: "custom"; text: string };
/** the minutes a length choice means, or null when a custom text is not a whole number within the limits */
export function minutesOf(len: Len, lim: Limits): number | null {
  if (len.kind === "preset") return len.minutes;
  const t = len.text.trim();
  if (!/^\d{1,3}$/.test(t)) return null;
  const n = Number(t);
  return n >= lim.lengthMin && n <= lim.lengthMax ? n : null;
}

// ---- the focus line: one line, plain text
// the server's own refusal set (logic/pod_about.ts CONTROL): control, format and separator characters. Taken out as typed, so a pasted line is never refused for them.
const CONTROL = /[\x00-\x1F\x7F-\x9F\u00AD\u061C\u180E\u200B\u200E\u200F\u2028-\u202E\u2060-\u206F\uFEFF\uFFF9-\uFFFB]|[\u{E0000}-\u{E007F}]/gu;
/** One line of plain text, cut to at most `max` UTF-16 units (the server counts them so) but never through an emoji or any surrogate pair: the cut falls between code points. */
export function oneLine(s: string, max: number): string {
  let out = "";
  for (const ch of s.replace(/[\r\n\t]+/g, " ").replace(CONTROL, "")) {
    if (out.length + ch.length > max) break;
    out += ch;
  }
  return out;
}

// ---- the grey box at the top (canvas v95): "About: <what exactly>", the thing in words
const cutText = (s: string, n: number) => { const a = Array.from(s.replace(/\s+/g, " ").trim()); return a.length > n ? a.slice(0, n - 1).join("") + "…" : a.join(""); };
export function aboutOf(kind: AboutKind, scope: string, name: string, passage: string | null): { kind: string; thing: string } {
  const n = name || "(untitled)";
  if (scope === "chosen") return { kind: "chosen claims and sources", thing: `the claims and sources you tick below, from ${n}` };
  if (kind === "document") {
    if (scope === "highlight") return { kind: "the highlight", thing: `the highlighted words: “${cutText(passage ?? "", 160)}”` };
    if (scope === "section") return { kind: "this section", thing: `the section “${cutText(passage ?? "", 120)}” in ${n}` };
    return { kind: "the whole document", thing: `${n} (the whole document)` };
  }
  if (kind === "idea") return { kind: "this idea", thing: `${n} (this idea, as worded now)` };
  if (kind === "topic") return { kind: "the whole topic", thing: n };
  const w = KIND_WORDS[kind];
  return scope === "this" ? { kind: `the ${w} only`, thing: n } : { kind: `the whole ${w}`, thing: `${n} (and everything in it)` };
}

// ---- a document's section: the heading above a place in its text (the server finds a section by its heading, logic/pod_about.ts findSection)
// headingOf is the server's own reading of a heading line (logic/pod_about.ts headingOf), so the name this sends is the one the server looks for.
function headingOf(line: string): { level: number; title: string } | null {
  let level = 0;
  while (level < line.length && line.charCodeAt(level) === 35) level++;
  if (level < 1 || level > 6 || level >= line.length || !/\s/.test(line[level])) return null;
  let end = line.length;
  while (end > level && /\s/.test(line[end - 1])) end--;
  let e2 = end;
  while (e2 > level && line.charCodeAt(e2 - 1) === 35) e2--;
  if (e2 < end && e2 > level && /\s/.test(line[e2 - 1])) end = e2;
  else if (e2 < end && e2 === level) end = e2;
  while (end > level && /\s/.test(line[end - 1])) end--;
  return { level, title: line.slice(level, end) };
}
const headKey = (t: string) => t.replace(/\s+/g, " ").trim().toLowerCase();
export function sectionAt(body: string, offset: number): string | null {
  const upTo = body.slice(0, Math.max(0, offset)).split(/\r?\n/);
  for (let i = upTo.length - 1; i >= 0; i--) {
    const m = headingOf(upTo[i]);
    if (m && m.title.trim()) return m.title.trim();
  }
  return null;
}
/** True when more than one heading of the document has this name. The server takes the FIRST heading of a name, so for a repeated name "This section" could
 * mean another section than the one the person is in; the dialog turns it off (the API takes no occurrence yet). */
export function sectionRepeats(body: string, name: string): boolean {
  // the server strips leading hashes from the name it is given (findSection), so a heading whose title starts with # is looked up as another name: it cannot be addressed
  if (/^#/.test(name.trim())) return true;
  const want = headKey(name);
  let n = 0;
  for (const line of body.split(/\r?\n/)) {
    const m = headingOf(line);
    if (m && m.title.trim() !== "" && headKey(m.title) === want && ++n > 1) return true;
  }
  return false;
}

// ---- a highlight the server will accept: the server matches WHOLE whitespace-separated words, punctuation included (logic/pod_about.ts findPassage).
// A selection that starts or stops inside a word is widened to the words it touches, so what is sent is words of the document as they are written there.
/** The selected span [from, to) of `body` widened to whole words, or null when it holds no word. */
export function snapToWords(body: string, from: number, to: number): string | null {
  let a = Math.max(0, Math.min(from, to)), b = Math.min(body.length, Math.max(from, to));
  if (!/\S/.test(body.slice(a, b))) return null;
  while (a > 0 && /\S/.test(body[a - 1])) a--;
  while (b < body.length && /\S/.test(body[b])) b++;
  return body.slice(a, b).trim() || null;
}
