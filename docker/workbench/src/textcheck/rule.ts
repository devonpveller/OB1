// THE RULE AT THE DOORS (rw-research-text-check): a person's own text becomes internet searches only as a `Reviewed`, and a
// Reviewed is made only here. A request says how its text was looked at:
//   checked  the check found nothing. Not taken on trust: the server looks again and refuses what it finds
//   shown    the person read exactly these words in the window and started: they go as they are, and nothing else does
//   typed    a steer the person typed by hand (that door alone; it has a quiet line, no check)
// Anything else is refused and starts nothing. Every Reviewed carries a reference made here from WHAT is started: the person, the
// door with its document or run, and the words as they go out (`sameWords`). It holds nothing of how the person got there, so the
// same research asked for again - after a lost answer, a refusal, a reload, from a second tab - has the same reference, and the
// research service (start-ref.ts there) answers with the run it already has.
// Nothing here logs, stores or answers a word of the text.
import { find, heat, type Kind, type Part, TooSlow } from "./find.ts";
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
/** Looking at one text takes a few milliseconds, some 50 at worst (textcheck_test.ts, "speed"). This limit is for a real fault only:
 *  a pattern that runs away, a host that stands still. Building the patterns is NOT in it (`ready`). */
export const BUDGET_MS = 2000;
/** All the looks of one request together: below what the page waits (CHECK_MS there). */
export const TOTAL_MS = 5000;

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

/** Building the patterns takes about a second. main.ts has it done at the start; it is asked for again before every look, because an
 *  engine may forget them, and it is never counted as a slow text. It lets others in every 50 ms; when all is built it takes well
 *  under a millisecond. */
export async function ready(): Promise<void> {
  words();
  let since = performance.now();
  for (const _ of heat()) if (performance.now() - since > 50) { await breathe(); since = performance.now(); }
}

/** Every text's private details. One name is looked for in all of them (the ticked gaps are one question). `cut`: the text
 *  goes out only up to there, so it is read whole AND as it would go, and only what touches the part that goes counts.
 *  Too long, too many, too slow or an error = { ok: false }, never an empty list. */
export async function check(texts: readonly string[], o: { ownName?: string; cut?: number; now?: () => number } = {}): Promise<Checked> {
  if (!texts.length || texts.length > MAX_TEXTS || texts.some((t) => typeof t !== "string" || t.length > MAX_TEXT)) return { ok: false };
  const now = o.now ?? (() => performance.now());
  let used = 0;
  const look = async (t: string, also: readonly string[], found: string[]) => {
    await breathe();
    await ready();
    const from = now(), until = from + Math.min(BUDGET_MS, TOTAL_MS - used);
    const parts = find(t, { ownName: o.ownName, also, found, late: () => now() > until });
    used += now() - from;
    return parts;
  };
  try {
    const one = async (t: string, also: readonly string[], found: string[]): Promise<Part[]> => {
      const whole = await look(t, also, found);
      if (o.cut === undefined || t.length <= o.cut) return whole;
      const parts = whole.filter((p) => p.start < o.cut!);
      for (const p of await look(cutText(t, o.cut), also, found)) if (!parts.some((q) => p.start < q.end && p.end > q.start)) parts.push(p);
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

/** One way to write a text everywhere: line ends as \n, nothing around it. The page does the same (edit.ts sameWords) before it asks,
 *  so a text sent as it was selected and the same text confirmed in the window are one text. */
export const sameWords = (t: string): string => t.replace(/\r\n?/g, "\n").trim();

export type State = "checked" | "shown" | "typed";
export interface Review { state: State }

/** The request's word on its text, or the refusal. `typed` is taken only where the caller says so. */
export function reviewOf(v: unknown, o: { typed?: boolean } = {}): Review {
  const r = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const ok = r.state === "checked" || r.state === "shown" || (r.state === "typed" && o.typed === true);
  if (!ok) throw new RuleRefused(409, "text_not_reviewed", NOT_REVIEWED);
  return { state: r.state as State };
}

/** Text that may leave: made by the functions below and nowhere else (the constructor asks for this module's own mark). */
const MADE_HERE = Symbol("reviewed");
export class Reviewed {
  constructor(mark: symbol, readonly text: string, readonly requestRef: string) {
    if (mark !== MADE_HERE) throw new Error("a Reviewed is made by textcheck/rule.ts only");
  }
}

const hex = async (s: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, "0")).join("");
/** `target`: the door and what it was pressed on ("document:<path>", "gaps:<path>", "steer:<run>"). */
async function reviewed(who: { sub: string }, target: string, text: string): Promise<Reviewed> {
  return new Reviewed(MADE_HERE, text, (await hex(JSON.stringify(["start", who.sub, target, text]))).slice(0, 48));
}

type Who = { sub: string; name?: string };

/** One text (Research this, a steer). `cut`: the door sends only the first RESEARCH_CAP characters. */
export async function reviewText(who: Who, review: Review, target: string, raw: string, o: { cut?: boolean } = {}): Promise<Reviewed> {
  const text = sameWords(raw);
  if (!text) throw new RuleRefused(400, "text_refused", "Nothing was started. The text is empty.");
  if (review.state !== "checked") {
    if (o.cut && text.length > MAX_SHOWN) throw new RuleRefused(400, "text_refused", `Nothing was started. The text is longer than ${MAX_SHOWN} characters.`);
    return await reviewed(who, target, text);
  }
  await looksClean(await check([text], { ownName: who.name, cut: o.cut ? RESEARCH_CAP : undefined }));
  return await reviewed(who, target, o.cut ? cutText(text).trim() : text);
}

/** Throws unless the check ran and found nothing. */
export function looksClean(c: Checked): void {
  if (!c.ok) throw new RuleRefused(409, "text_not_checked", NOT_CHECKED);
  if (c.items.some((x) => x.length)) throw new RuleRefused(409, "text_needs_look", NEEDS_LOOK);
}

/** The ticked gaps' one question, from words that were checked or confirmed one by one (contracts/repo/gaps.ts). */
export const reviewQuestion = (who: Who, target: string, question: string) => reviewed(who, target, question);

/** The confirmed words of every ticked gap, exactly those, or the refusal. */
export function shownTexts(ids: readonly string[], v: unknown, max: number): Map<string, string> {
  const out = new Map<string, string>();
  for (const x of Array.isArray(v) ? v : []) {
    const id = String((x as Record<string, unknown>)?.id ?? "").toLowerCase(), t = (x as Record<string, unknown>)?.text;
    if (typeof t !== "string" || !t.trim() || Array.from(t).length > max || out.has(id) || !ids.includes(id)) { out.clear(); break; }
    out.set(id, sameWords(t));
  }
  if (out.size !== ids.length) throw new RuleRefused(400, "text_refused", "Nothing was started. Every ticked gap needs its confirmed text.");
  return out;
}

