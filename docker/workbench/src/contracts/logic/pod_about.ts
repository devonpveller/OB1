// rwr-pod-about-api: what a person may choose when they make an episode from one thing - the scope, the claims ticked, a focus line
// and a length - and the pure rules that turn the choice into the material a request holds. PURE: no database, no network.
//
// THE INVARIANT this file serves: the list the owner is shown (the preview) and the material the request records are produced by the SAME
// function from the SAME candidates (`compose`), and an item the person did not choose is never in either. A chosen id is accepted only
// when it is one of the OWNER-CHECKED candidates (repo/episode_inputs.ts resolves them by the identity seam's subject), so another
// person's claim, a made-up id and an id of another thing all answer one NotFound with one sentence and name nothing.
//
// Every refusal here is a fixed sentence: none carries an id, a passage, a focus or any text the caller sent.
import { BadRequest } from "./scope.ts";
import { type DisclosureItem } from "./episode_inputs.ts";

export const FOCUS_MAX = 300;          // characters, one line
export const PASSAGE_MAX = 4000;       // characters of a highlight
export const CHOSEN_MAX = 249;         // ids in one request: every item a thing can list (CLAIMS_LISTED_MAX 199 claims + SOURCES_LISTED_MAX 50 sources), so ticking everything is allowed
export const LENGTH_MIN = 3;           // minutes
export const LENGTH_MAX = 60;
export const LENGTH_PRESETS = [5, 10, 15, 25] as const;
export const CHOSEN_TYPES = ["claim", "source"] as const; // what a person can tick: a claim, or an active shared source of the thing

/** The scopes each kind offers, the first being the default (what a request with no options has always meant). */
export const SCOPES: Record<string, readonly string[]> = {
  idea: ["all", "this", "chosen"],
  report: ["all", "this", "chosen"],
  run: ["all", "this", "chosen"],
  document: ["whole", "highlight", "section"],
  topic: ["whole"],
};
export const defaultScope = (kind: string): string => SCOPES[kind]?.[0] ?? "whole";
export const scopesOf = (kind: string): readonly string[] => SCOPES[kind] ?? [];

export interface Options {
  scope?: string;
  passage?: string;                       // a highlight's words, or a section's heading
  chosen?: { type: string; id: string }[];
  focus?: string;
  length_minutes?: number;
}

// control characters, the Unicode FORMAT characters (zero-width space, bidirectional marks, overrides and isolates, the byte-order mark, tag characters) and the line separators
const CONTROL = /[\x00-\x1F\x7F-\x9F\u00AD\u061C\u180E\u200B\u200E\u200F\u2028-\u202E\u2060-\u206F\uFEFF\uFFF9-\uFFFB]|[\u{E0000}-\u{E007F}]/u;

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
} as const;

/** The caller's options, checked for SHAPE and bounds only (the lookup of the chosen ids is the owner-checked resolver's). */
export function parseOptions(raw: unknown, kind: string): Options {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== "object" || Array.isArray(raw)) throw new BadRequest(SENTENCES.shape);
  const o = raw as Record<string, unknown>;
  const known = new Set(["scope", "passage", "chosen", "focus", "length_minutes"]);
  if (Object.keys(o).some((k) => !known.has(k))) throw new BadRequest(SENTENCES.shape);
  const out: Options = {};
  if (o.scope !== undefined) {
    if (typeof o.scope !== "string" || !scopesOf(kind).includes(o.scope)) throw new BadRequest(SENTENCES.scope);
    out.scope = o.scope;
  }
  const scope = out.scope ?? defaultScope(kind);
  if (o.chosen !== undefined) {
    if (!Array.isArray(o.chosen) || o.chosen.length > CHOSEN_MAX) throw new BadRequest(SENTENCES.chosen);
    const seen = new Set<string>();
    const list: { type: string; id: string }[] = [];
    for (const c of o.chosen) {
      const x = c as { type?: unknown; id?: unknown } | null;
      if (!x || typeof x !== "object" || typeof x.type !== "string" || typeof x.id !== "string" || !(CHOSEN_TYPES as readonly string[]).includes(x.type)
        || !x.id || x.id.length > 600 || CONTROL.test(x.id) || Object.keys(x).some((k) => k !== "type" && k !== "id")) throw new BadRequest(SENTENCES.chosen);
      const k = `${x.type}:${x.id}`;
      if (seen.has(k)) throw new BadRequest(SENTENCES.chosen);
      seen.add(k);
      list.push({ type: x.type, id: x.id });
    }
    if (list.length && scope !== "chosen") throw new BadRequest(SENTENCES.chosenScope);
    out.chosen = list;
  }
  if (o.passage !== undefined) {
    if (typeof o.passage !== "string" || !o.passage.trim() || o.passage.length > PASSAGE_MAX) throw new BadRequest(SENTENCES.passage);
    if (scope !== "highlight" && scope !== "section") throw new BadRequest(SENTENCES.passageScope);
    out.passage = o.passage;
  } else if (scope === "highlight" || scope === "section") {
    throw new BadRequest(SENTENCES.passage);
  }
  if (o.focus !== undefined) {
    if (typeof o.focus !== "string" || o.focus.length > FOCUS_MAX || CONTROL.test(o.focus)) throw new BadRequest(SENTENCES.focus);
    const f = o.focus.trim();
    if (f) out.focus = f;
  }
  if (o.length_minutes !== undefined) {
    const n = o.length_minutes;
    if (typeof n !== "number" || !Number.isInteger(n) || n < LENGTH_MIN || n > LENGTH_MAX) throw new BadRequest(SENTENCES.length);
    out.length_minutes = n;
  }
  if (out.scope === undefined && (out.chosen || out.passage)) out.scope = scope;
  return out;
}

/** An item the owner may tick: its item for the list and the block of text it adds to the script when it is in. */
export interface Candidate { item: DisclosureItem; block: string }

/** The most text one request holds (the script writer reads at most this; the renderer cuts again to its own prompt size). */
export const TEXT_MAX = 60000;
/** The sources a thing lists to be ticked, at most; and how much of a source's own text a ticked one gives the script. */
export const SOURCES_LISTED_MAX = 50;
export const SOURCE_EXCERPT_MAX = 3000;

/** A text cut to at most `max` UTF-16 units, never in the middle of a surrogate pair. */
export function clipText(s: string, max = TEXT_MAX): string {
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
}

/** What a kind resolves to BEFORE a scope is applied (repo/episode_inputs.ts fills it from the owner-checked reads). */
export interface Parts {
  title: string;
  head: DisclosureItem[];        // the thing itself (always in)
  pre: string[];                 // blocks of text before the ticked items
  candidates: Candidate[];       // the claims the owner could tick (at most CLAIMS_LISTED_MAX)
  claimsTotal: number;           // how many there are before the cut
  sources: Candidate[];          // the sources the owner could tick: active shared sources of the thing, at most SOURCES_LISTED_MAX
  sourcesTotal: number;
  claimsInText: boolean;         // does a claim's text go into the script when ALL are in? (a report lists its claims but its text is its own)
  post: string[];                // blocks after the ticked items
  document?: string;             // a document's text, already cut to TEXT_MAX (for highlight and section)
}

export interface Composed {
  text: string;
  items: DisclosureItem[];
  included: Set<string>;
  /** the text was cut to TEXT_MAX, or items that did not fit whole were left out of it (and so out of the items) */
  cut: boolean;
  leftOut: number;
}

const wsKey = (s: string) => s.replace(/\s+/g, " ").trim();

/**
 * The passage found in the document as it is WRITTEN there (any run of white space matches any other), or null. LINEAR in the document and the
 * passage (words compared with the Knuth-Morris-Pratt table), never a regular expression built from the caller's words: a large document and
 * a long passage that does not match cannot hold the process.
 */
export function findPassage(doc: string, passage: string): string | null {
  const want = passage.trim().split(/\s+/).filter(Boolean);
  if (!want.length) return null;
  const words: { w: string; from: number; to: number }[] = [];
  const rx = /\S+/g;
  for (let m = rx.exec(doc); m; m = rx.exec(doc)) words.push({ w: m[0], from: m.index, to: m.index + m[0].length });
  if (words.length < want.length) return null;
  const fail = new Array<number>(want.length).fill(0);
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

/**
 * The text under the heading `name` (case and spacing ignored) up to the next heading of the same or a higher level, or null.
 * NO BACKTRACKING: a heading is read with a short anchored prefix test and the rest of the line is trimmed by hand, because a regular expression
 * with a lazy group between white-space runs and an optional closing run of hashes backtracks cubically on one long line of alternating
 * spaces and tabs (2000 characters took seconds, 4000 about a minute) and the workbench is one process.
 */
function headingOf(line: string): { level: number; title: string } | null {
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

export function findSection(doc: string, name: string): string | null {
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

const cKey = (c: { type: string; id: string }) => `${c.type}:${c.id}`;
const keyOf = (c: Candidate) => cKey({ type: c.item.type, id: c.item.id });

/**
 * The material for these options, from these candidates. Throws BadRequest with a fixed sentence for a passage or section that is not in
 * the document, and returns `unknown` (a list of keys not among the candidates) for the CALLER to turn into one NotFound: a chosen id that
 * is not a candidate of THIS owner's thing reads as missing, never as a different error.
 *
 * THE TEXT LIMIT is applied HERE, so the preview and the request (which both call this) agree: the text is at most TEXT_MAX; a ticked item
 * whose block does not fit WHOLE is left out of the text and out of the items, in the thing's order (the first that does not fit ends the
 * list), and `cut` / `leftOut` say so. The owner is never shown an item that is not in the material.
 */
export function compose(p: Parts, kind: string, o: Options): { m: Composed | null; unknown: string[] } {
  const scope = o.scope ?? defaultScope(kind);
  const all = [...p.candidates, ...p.sources];
  let picked: Candidate[];
  const unknown: string[] = [];
  if (scope === "chosen") {
    const have = new Map(all.map((c) => [keyOf(c), c]));
    const got = new Map<string, Candidate>();
    for (const c of o.chosen ?? []) {
      const hit = have.get(cKey(c));
      if (hit) got.set(keyOf(hit), hit); else unknown.push(cKey(c));
    }
    // in the order the thing lists them, never the order the caller named them
    picked = all.filter((c) => got.has(keyOf(c)));
  } else if (scope === "this") {
    picked = [];
  } else {
    picked = p.candidates; // what a request has always held: the thing and its claims (never a source)
  }
  if (unknown.length) return { m: null, unknown };
  let pre = p.pre;
  if (p.document !== undefined) {
    if (scope === "highlight") {
      const found = findPassage(p.document, o.passage ?? "");
      if (found === null) throw new BadRequest(SENTENCES.notFoundPassage);
      pre = [found];
    } else if (scope === "section") {
      const found = findSection(p.document, o.passage ?? "");
      if (found === null) throw new BadRequest(SENTENCES.notFoundSection);
      pre = [found];
    }
  }
  const SEP = "\n\n";
  let text = pre.filter(Boolean).join(SEP);
  let cut = false;
  if (text.length > TEXT_MAX) { text = clipText(text); cut = true; }
  const kept: Candidate[] = [];
  let leftOut = 0;
  let full = cut;
  for (const c of picked) {
    const inText = scope === "chosen" || p.claimsInText || c.item.type === "source";
    if (!inText) { kept.push(c); continue; }
    if (full) { leftOut++; continue; }
    const add = (text ? SEP : "") + c.block;
    if (text.length + add.length > TEXT_MAX) { full = true; leftOut++; continue; }
    text += add;
    kept.push(c);
  }
  for (const b of p.post.filter(Boolean)) {
    const add = (text ? SEP : "") + b;
    if (!full && text.length + add.length <= TEXT_MAX) text += add; else cut = true;
  }
  if (leftOut) cut = true;
  const items = [...p.head, ...kept.map((c) => c.item)];
  return { m: { text, items, included: new Set(kept.map(keyOf)), cut, leftOut }, unknown: [] };
}
