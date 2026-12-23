// THE RULE AT THE DOORS (rw-research-text-check): a person's own text becomes internet searches only as a `Reviewed`, and a
// Reviewed is made only here. A request says how its text was looked at:
//   checked  the check found nothing. Not taken on trust: the server looks again and refuses what it finds
//   shown    the person read exactly these words in the window and started: they go as they are, and nothing else does
//   typed    a steer the person typed by hand (that door alone; it has a quiet line, no check)
// Anything else is refused and starts nothing. `ref` is the page's id for this one start: with the person and the words it
// makes the reference the research service knows a repeated request by, so a lost answer never starts the same research twice.
// Nothing here logs, stores or answers a word of the text.
import { find, type Kind, type Part, TooSlow } from "./find.ts";
import { COVERED } from "./contract.ts";
import { words } from "./words.ts";

/** Research this sends at most this many characters of the selection ... */
export const RESEARCH_CAP = 1000;
/** ... and the page sends this many more, so that a detail across the cut is seen whole. */
export const PAST_THE_CUT = 300;
/** The longest single text a door sends: a chat answer (rooms/chat.ts MAX_ANSWER 8,000) with room to spare. */
export const MAX_TEXT = 10_000;
export const MAX_TEXTS = 50;      // the ticked gaps of one run
/** The words a person may confirm for Research this: longer than the cut, as a neutral word can be longer than the detail. */
export const MAX_SHOWN = 2000;
/** One text holds the thread for a few milliseconds (textcheck_test.ts, "speed"); past this it counts as "could not be checked". */
export const BUDGET_MS = 150;

export type RuleCode = "text_not_reviewed" | "text_needs_look" | "text_not_checked" | "text_refused";
export class RuleRefused extends Error {
  constructor(readonly status: 400 | 409, readonly code: RuleCode, message: string) { super(message); }
  get body() { return { error: this.message, code: this.code }; }
}
const NOT_REVIEWED = "Nothing was started. This page is out of date: reload it, then try again.";
const NEEDS_LOOK = "Nothing was started. This text holds something that looks private, so look at it first.";
const NOT_CHECKED = "Nothing was started. This text could not be checked for private details.";

export interface Found extends Part { word: string }
export type Checked = { ok: true; items: Found[][] } | { ok: false };

const breathe = () => new Promise<void>((r) => setTimeout(r, 0));

/** Every text's private details. One name is looked for in all of them (the ticked gaps are one question). `cut`: the text
 *  goes out only up to there, so it is read whole AND as it would go, and only what touches the part that goes counts.
 *  Too long, too many, too slow or an error = { ok: false }, never an empty list. */
export async function check(texts: readonly string[], o: { ownName?: string; cut?: number; now?: () => number } = {}): Promise<Checked> {
  if (!texts.length || texts.length > MAX_TEXTS || texts.some((t) => typeof t !== "string" || t.length > MAX_TEXT)) return { ok: false };
  warm();
  const now = o.now ?? (() => performance.now());
  const look = (t: string, also: readonly string[], found: string[]) => {
    const until = now() + BUDGET_MS;
    return find(t, { ownName: o.ownName, also, found, late: () => now() > until });
  };
  try {
    const one = async (t: string, also: readonly string[], found: string[]): Promise<Part[]> => {
      await breathe();
      const whole = look(t, also, found);
      if (o.cut === undefined || t.length <= o.cut) return whole;
      const parts = whole.filter((p) => p.start < o.cut!);
      await breathe();
      for (const p of look(cutText(t, o.cut), also, found)) if (!parts.some((q) => p.start < q.end && p.end > q.start)) parts.push(p);
      return parts.sort((a, b) => a.start - b.start);
    };
    const names: string[] = [];
    let items: Part[][] = [];
    for (const t of texts) items.push(await one(t, [], names));
    if (texts.length > 1 && names.length) {
      const all = [...new Set(names)];
      items = [];
      for (const t of texts) items.push(await one(t, all, []));
    }
    return { ok: true, items: items.map((ps) => ps.map((p) => ({ ...p, word: COVERED[p.kind as Kind].word }))) };
  } catch (e) {
    // the error's class only: its text may quote the person's
    if (!(e instanceof TooSlow)) console.error(`[text-check] failed (${(e as Error)?.name ?? "error"})`);
    return { ok: false };
  }
}

/** The first `cap` characters, never half of one written with two code units. */
export function cutText(t: string, cap = RESEARCH_CAP): string {
  if (t.length <= cap) return t;
  const c = t.charCodeAt(cap - 1);
  return t.slice(0, c >= 0xd800 && c <= 0xdbff ? cap - 1 : cap);
}

export type State = "checked" | "shown" | "typed";
export interface Review { state: State; ref: string }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The request's word on its text, or the refusal. `typed` is taken only where the caller says so. */
export function reviewOf(v: unknown, o: { typed?: boolean } = {}): Review {
  const r = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const ok = r.state === "checked" || r.state === "shown" || (r.state === "typed" && o.typed === true);
  if (!ok || typeof r.ref !== "string" || !UUID.test(r.ref)) throw new RuleRefused(409, "text_not_reviewed", NOT_REVIEWED);
  return { state: r.state as State, ref: r.ref.toLowerCase() };
}

/** Text that may leave: made by the functions below and nowhere else (the constructor asks for this module's own mark). */
const MADE_HERE = Symbol("reviewed");
export class Reviewed {
  constructor(mark: symbol, readonly text: string, readonly requestRef: string) {
    if (mark !== MADE_HERE) throw new Error("a Reviewed is made by textcheck/rule.ts only");
  }
}

const hex = async (s: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, "0")).join("");
async function reviewed(who: { sub: string }, review: Review, target: string, text: string): Promise<Reviewed> {
  // the person is part of it (nobody can name another person's start) and so are the words (other words = other research)
  return new Reviewed(MADE_HERE, text, (await hex(JSON.stringify(["start", who.sub, target, review.ref, text]))).slice(0, 48));
}

type Who = { sub: string; name?: string };

/** One text (Research this, a steer). `cut`: the door sends only the first RESEARCH_CAP characters. */
export async function reviewText(who: Who, review: Review, target: string, raw: string, o: { cut?: boolean } = {}): Promise<Reviewed> {
  const text = raw.trim();
  if (!text) throw new RuleRefused(400, "text_refused", "Nothing was started. The text is empty.");
  if (review.state !== "checked") {
    if (o.cut && text.length > MAX_SHOWN) throw new RuleRefused(400, "text_refused", `Nothing was started. The text is longer than ${MAX_SHOWN} characters.`);
    return await reviewed(who, review, target, text);
  }
  await looksClean(await check([text], { ownName: who.name, cut: o.cut ? RESEARCH_CAP : undefined }));
  return await reviewed(who, review, target, o.cut ? cutText(text).trim() : text);
}

/** Throws unless the check ran and found nothing. */
export function looksClean(c: Checked): void {
  if (!c.ok) throw new RuleRefused(409, "text_not_checked", NOT_CHECKED);
  if (c.items.some((x) => x.length)) throw new RuleRefused(409, "text_needs_look", NEEDS_LOOK);
}

/** The ticked gaps' one question, from words that were checked or confirmed one by one (contracts/repo/gaps.ts). */
export const reviewQuestion = (who: Who, review: Review, target: string, question: string) => reviewed(who, review, target, question);

/** The confirmed words of every ticked gap, exactly those, or the refusal. */
export function shownTexts(ids: readonly string[], v: unknown, max: number): Map<string, string> {
  const out = new Map<string, string>();
  for (const x of Array.isArray(v) ? v : []) {
    const id = String((x as Record<string, unknown>)?.id ?? "").toLowerCase(), t = (x as Record<string, unknown>)?.text;
    if (typeof t !== "string" || !t.trim() || Array.from(t).length > max || out.has(id) || !ids.includes(id)) { out.clear(); break; }
    out.set(id, t.trim());
  }
  if (out.size !== ids.length) throw new RuleRefused(400, "text_refused", "Nothing was started. Every ticked gap needs its confirmed text.");
  return out;
}

let warmed = false;
/** The first look builds the word list and the patterns (some 0.3 s). main.ts calls this at start-up, so no person's request
 *  pays for it, and check() makes sure of it, so a cold start never counts as "too slow". */
export function warm(): void {
  if (warmed) return;
  warmed = true;
  words();
  for (let i = 0; i < 3; i++) find("My neighbour Anna Example at 14 Elm Street, Springfield, IL 62704 (anna@example.com, +44 7700 900123), born on 3 May 1987, IBAN DE89 3704 0044 0532 0130 00, https://example.com/a?b=1");
}
