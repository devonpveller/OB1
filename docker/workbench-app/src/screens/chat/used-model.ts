// The rows of "Used in this chat" (rwr-chat-used-panel): what a chat's answers relied on, as a list a person ticks. Pure: no reads, no
// writes, no storage. The panel is made from the open chat's own entries (the sources each answer cited) and from the claims placed in
// the cited passages (read once per source by used-data.ts), so the counts and the lists are always the real set, deduplicated:
//   - a SOURCE is one row however many answers cite it, in the answer it first came up in ("came up in answer 2 . [1]");
//   - a CLAIM is one row however many sources or answers carry it, in the first answer and cite that brought it;
//   - a private or held source and a thought are named by STATE ("Your private source"): their title is never asked for, never shown, and
//     the row has no tick (nothing of it can be added to a document, saved or flagged from here);
//   - the chat's own subject (the document text, a choice's passages) is not "used": it is what the chat is about.
// A row's key is its item, never its position: a tick follows the item when an answer is added, a list is re-ordered or a filter is set.
import type { Cite, Entry } from "./chat-data";
import { chipLabel, STATE_TEXT, type ChipState } from "../library/library-data";

export type RowKind = "source" | "claim";
export type UsedRow = {
  key: string;            // "source:<id>" / "claim:<id>" (ids lower-cased) / "private:<kind>:<id>": the identity of a tick
  kind: RowKind;
  id: string;
  title: string;
  answer: number;         // 1-based: the first answer this row came up in
  n: number | null;       // the citation number in that answer
  sourceId: string;       // the source the row is (a source) or was drawn from (a claim)
  priv: boolean;          // named by state (private, or hidden / cut loose / erased); not tickable
  note: string | null;    // why it has no tick, in the app's words
  noTick: string | null;  // the short true reason it cannot be ticked (a label), null when it can
  text: string;           // the item's FULL text as the server holds it (a claim's words; what Coverage is sent), never the shortened title
};
// the lifecycle of each cited shared source by lower-cased id, as the source-states route answered it
export type StateOf = Readonly<Record<string, ChipState | undefined>>;
export const HIDDEN_STATES: readonly ChipState[] = ["suppressed", "unlinked", "erased", "unavailable"];
export const isHiddenState = (s: ChipState | undefined): boolean => !!s && HIDDEN_STATES.includes(s);
const PRIVATE_NOTE = "Only you can see this. It cannot be added, saved or flagged here.";
const NO_TICK: Record<string, string> = { suppressed: "this source is hidden", unlinked: "this source was cut loose from the library", erased: "this source was erased", unavailable: "this source is no longer available to you" };
export const CLAIM_TITLE_MAX = 300;
export const FALLBACK_TITLE = "A source in the library";

const lc = (s: string) => s.toLowerCase();
export const sourceKey = (id: string) => "source:" + lc(id);
export const claimKey = (id: string) => "claim:" + lc(id);

// a cite that is a shared source (the only kind a row can be made of and the only kind whose title or claims are ever asked for)
export const isSharedCite = (c: Cite) => (c.kind === "source" || c.kind === "reference") && !c.private && !c.held && c.sourceId !== "";
// the chat's own subject is what the chat is about, not something it used
const isSubjectCite = (c: Cite) => c.kind === "document" || c.kind === "choice";

export function stateName(c: Cite): string {
  if (c.held) return "Your held source";
  switch (c.kind) {
    case "thought": return "Your thought";
    case "private_source": return "Your private source";
    default: return "Your private source";
  }
}

// the assistant entries in order, each with its 1-based answer number
export const answers = (entries: readonly Entry[]) => entries.filter((e) => e.kind === "assistant").map((e, i) => ({ e, answer: i + 1 }));

export function sharedSourceIds(entries: readonly Entry[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const { e } of answers(entries)) for (const c of e.cites) if (isSharedCite(c) && !seen.has(lc(c.sourceId))) { seen.add(lc(c.sourceId)); out.push(c.sourceId); }
  return out;
}

export function sourceRows(entries: readonly Entry[], titleOf: Readonly<Record<string, string | null>>, stateOf: StateOf = {}): UsedRow[] {
  const seen = new Set<string>();
  const out: UsedRow[] = [];
  for (const { e, answer } of answers(entries)) {
    for (const c of e.cites) {
      if (isSubjectCite(c)) continue;
      if (isSharedCite(c)) {
        const key = sourceKey(c.sourceId);
        if (seen.has(key)) continue;
        seen.add(key);
        const st = stateOf[lc(c.sourceId)];
        // a hidden, cut-loose, erased or unavailable source is named by its state INSTEAD of its title, and cannot be ticked; a state that could not
        // be read is "unknown": named so, never by a remembered title
        if (isHiddenState(st)) out.push({ key, kind: "source", id: c.sourceId, title: chipLabel({ kind: "source", id: c.sourceId }, st!), answer, n: c.n, sourceId: c.sourceId, priv: true, note: STATE_TEXT[st!] ?? null, noTick: NO_TICK[st!] ?? "this source cannot be used here", text: "" });
        else if (st === "unknown") out.push({ key, kind: "source", id: c.sourceId, title: chipLabel({ kind: "source", id: c.sourceId }, "unknown"), answer, n: c.n, sourceId: c.sourceId, priv: false, note: null, noTick: null, text: "" });
        else out.push({ key, kind: "source", id: c.sourceId, title: titleOf[c.sourceId] || FALLBACK_TITLE, answer, n: c.n, sourceId: c.sourceId, priv: false, note: null, noTick: null, text: "" });
      } else if (c.sourceId !== "") {
        const key = `private:${c.kind}:${lc(c.sourceId)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ key, kind: "source", id: c.sourceId, title: stateName(c), answer, n: c.n, sourceId: c.sourceId, priv: true, note: PRIVATE_NOTE, noTick: "only you can see this", text: "" });
      }
    }
  }
  return out;
}

// what reading one source's claims said: the claims by the passage (chunk) they are placed in, or why there are none
export type ClaimsRead = { state: "ok"; byChunk: ReadonlyMap<number, readonly { id: string; text: string }[]> } | { state: "gone" } | { state: "failed" };

// a display title: cut by CHARACTERS (code points), never in the middle of one, and never left ending in a joiner or a variation selector
const clip = (s: string) => {
  const t = s.replace(/\s+/g, " ").trim();
  const cps = Array.from(t);
  if (cps.length <= CLAIM_TITLE_MAX) return t;
  return cps.slice(0, CLAIM_TITLE_MAX - 1).join("").replace(/[‍︎️]+$/, "").trimEnd() + "…";
};

export function claimRows(entries: readonly Entry[], reads: ReadonlyMap<string, ClaimsRead>): UsedRow[] {
  const seen = new Set<string>();
  const out: UsedRow[] = [];
  for (const { e, answer } of answers(entries)) {
    for (const c of e.cites) {
      if (!isSharedCite(c)) continue;
      const r = reads.get(lc(c.sourceId));
      if (!r || r.state !== "ok") continue;
      for (const cl of r.byChunk.get(c.chunk) ?? []) {
        const key = claimKey(cl.id);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ key, kind: "claim", id: cl.id, title: clip(cl.text) || "A claim", answer, n: c.n, sourceId: c.sourceId, priv: false, note: null, noTick: null, text: cl.text });
      }
    }
  }
  return out;
}

export const came = (r: UsedRow) => `answer ${r.answer}` + (r.n ? ` · [${r.n}]` : "");

// a tick set after rows changed: only keys that are still rows survive (a tick never lands on another item)
export const keepTicks = (ticked: ReadonlySet<string>, rows: readonly UsedRow[]): Set<string> => {
  const live = new Set(rows.filter((r) => !r.priv).map((r) => r.key));
  return new Set([...ticked].filter((k) => live.has(k)));
};
