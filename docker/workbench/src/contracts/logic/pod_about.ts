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
export const CHOSEN_MAX = 200;         // ids in one request (the most a thing lists is CLAIMS_LISTED_MAX = 199)
export const LENGTH_MIN = 3;           // minutes
export const LENGTH_MAX = 60;
export const LENGTH_PRESETS = [5, 10, 15, 25] as const;
export const CHOSEN_TYPES = ["claim"] as const; // the only item a person can tick today: no kind's material carries a source item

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

const CONTROL = /[\x00-\x1F\x7F-\x9F]|\u2028|\u2029/;

export const SENTENCES = {
  shape: "options is an object with scope, passage, chosen, focus and length_minutes",
  scope: "that scope is not available for this kind of thing",
  chosen: "chosen is a list of {type, id}: claims only, at most 200, each once",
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

/** A claim the owner may tick: its item for the list and its words for the script. */
export interface Candidate { item: DisclosureItem; text: string }

/** What a kind resolves to BEFORE a scope is applied (repo/episode_inputs.ts fills it from the owner-checked reads). */
export interface Parts {
  title: string;
  head: DisclosureItem[];        // the thing itself (always in)
  pre: string[];                 // blocks of text before the claims
  candidates: Candidate[];       // the claims the owner could tick (at most CLAIMS_LISTED_MAX)
  claimsTotal: number;           // how many there are before the cut
  claimsInText: boolean;         // does a claim's text go into the script when ALL are in? (a report lists its claims but its text is its own)
  claimBlock: (text: string) => string;
  post: string[];                // blocks after the claims
  document?: string;             // a document's whole text (for highlight and section)
}

export interface Composed { text: string; items: DisclosureItem[]; included: Set<string> }

const wsKey = (s: string) => s.replace(/\s+/g, " ").trim();

/** The passage found in the document as it is WRITTEN there (any run of white space matches any other), or null. */
export function findPassage(doc: string, passage: string): string | null {
  const words = passage.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return null;
  const rx = new RegExp(words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+"));
  const m = rx.exec(doc);
  return m ? m[0] : null;
}

/** The text under the heading `name` (case and spacing ignored) up to the next heading of the same or a higher level, or null. */
export function findSection(doc: string, name: string): string | null {
  const lines = doc.split(/\r?\n/);
  const want = wsKey(name).replace(/^#+\s*/, "").toLowerCase();
  for (let i = 0; i < lines.length; i++) {
    const m = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(lines[i]);
    if (!m || wsKey(m[2]).toLowerCase() !== want) continue;
    let end = lines.length;
    for (let j = i + 1; j < lines.length; j++) {
      const h = /^(#{1,6})\s+\S/.exec(lines[j]);
      if (h && h[1].length <= m[1].length) { end = j; break; }
    }
    const body = lines.slice(i, end).join("\n").trim();
    return body || null;
  }
  return null;
}

const cKey = (c: { type: string; id: string }) => `${c.type}:${c.id}`;

/**
 * The material for these options, from these candidates. Throws BadRequest with a fixed sentence for a passage or section that is not in
 * the document, and returns `unknown` (a list of keys not among the candidates) for the CALLER to turn into one NotFound: a chosen id that
 * is not a candidate of THIS owner's thing reads as missing, never as a different error.
 */
export function compose(p: Parts, kind: string, o: Options): { m: Composed | null; unknown: string[] } {
  const scope = o.scope ?? defaultScope(kind);
  const all = p.candidates;
  let picked: Candidate[];
  const unknown: string[] = [];
  if (scope === "chosen") {
    const have = new Map(all.map((c) => [cKey({ type: c.item.type, id: c.item.id }), c]));
    picked = [];
    for (const c of o.chosen ?? []) {
      const hit = have.get(cKey(c));
      if (hit) picked.push(hit); else unknown.push(cKey(c));
    }
    // in the order the thing lists them, never the order the caller named them
    const order = new Map(all.map((c, i) => [cKey({ type: c.item.type, id: c.item.id }), i]));
    picked.sort((a, b) => order.get(cKey({ type: a.item.type, id: a.item.id }))! - order.get(cKey({ type: b.item.type, id: b.item.id }))!);
  } else if (scope === "this") {
    picked = [];
  } else {
    picked = all;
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
  const textual = scope === "chosen" || p.claimsInText ? picked : [];
  const text = [...pre, ...textual.map((c) => p.claimBlock(c.text)), ...p.post].filter(Boolean).join("\n\n");
  const items = [...p.head, ...picked.map((c) => c.item)];
  return { m: { text, items, included: new Set(picked.map((c) => cKey({ type: c.item.type, id: c.item.id }))) }, unknown: [] };
}
