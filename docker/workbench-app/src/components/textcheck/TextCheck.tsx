// The step between a person's own text and an internet search (rw-research-text-check). Three buttons share it (Research this,
// Research the ticked gaps, Use this: steer): useTextCheck().go(texts) asks the server's check; nothing found starts at once,
// anything found - or a check that did not work - opens the window, and only its Start button starts.
//   - what the window's boxes hold is exactly what is sent (edit.ts); the page keeps none of it after it closes
//   - one start at a time, from the first click; a change of person, document or chat in between starts nothing and closes it
//   - a start without a clear answer is remembered (known.ts) until the same words are known to run: until then nothing here says that
//     nothing has started. Pressing again makes no second run: the server knows the research by its words
// The words are in words.ts.
import { type KeyboardEvent, type ReactNode, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { pageSubject } from "../../lib/page-subject";
import { stateEpoch, subscribeState } from "../../lib/state";
import { focusIfFree } from "../../lib/focus";
import { signedState } from "../../screens/document-editor/editor-data";
import { ASK_MS, askCheck, MAX_SHOWN, RESEARCH_CAP, type Review, START_MS, within } from "./check-data";
import { cutText, type Draft, draftOf, type Part, pieces, sameWords, toggle, typed } from "./edit";
import { isNothing, needsLook, notSent, outcomeOf, type Past, type Refused, type Repeated, Starts } from "./known";
import { failedCheck, gapLine, heading, KEEPS, maybe, NOTE, notNoted, notSureWho, type Place, refused, rowText, SENT_ALREADY, summary, WORKING } from "./words";
import "./textcheck.css";

export type TextCheckOptions = {
  place: Place;
  scope: string;                                                       // what the texts belong to (a document, a chat): when it changes, all of this ends
  // throws when a start could not work: asked before anything is looked at, and again right before a start is sent
  before?: () => Promise<void>;
  // sends it AT ONCE (anything to be read first belongs in `before`, where Cancel still stops it); throws what the server answered
  start: (words: string[], review: Review, signal: AbortSignal) => Promise<Repeated | undefined>;
  started: (o: { cut: boolean; repeated?: Repeated }) => void;         // it runs (repeated: it did before this click): say so, tidy up
  explain: (r: Refused) => string;                                     // the button's own words for a refusal; it says nothing of other starts
  say: (message: string) => void;                                      // where the button shows a problem ("" clears it)
  notSame?: string;                                                    // the screen's own sentence for "not sure who is signed in", beside the button
  fallback?: () => HTMLElement | null;                                 // where the focus goes when the button itself cannot take it
};
type Open = { drafts: Draft[]; failed: boolean };
/** What a start is remembered by here: its words as they go out (a checked selection is cut by the server). */
const keyOf = (words: string[], state: "checked" | "shown", place: Place) => JSON.stringify(state === "checked" && place === "document" ? words.map((w) => cutText(w, RESEARCH_CAP).trim()) : words);

export function useTextCheck(o: TextCheckOptions) {
  const opts = useRef(o);
  opts.current = o;
  const [open, setOpen] = useState<Open | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const alive = useRef(true);
  const turn = useRef(0);              // the click being served; anything older is dropped
  const working = useRef(false);
  const starts = useRef(new Starts());
  const [phase, setPhase] = useState<keyof typeof WORKING | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const refocus = useRef(false);
  const sent = useRef(false);          // the click being served has sent its start: from then on Cancel cannot stop it

  const end = useCallback(() => { turn.current++; working.current = false; sent.current = false; setBusy(false); setPhase(null); setOpen(null); setProblem(""); }, []);
  useEffect(() => { alive.current = true; return () => { alive.current = false; turn.current++; }; }, []);
  // another person, or signed out: the window, its text and any answer on its way are theirs no longer
  useEffect(() => { const epoch = stateEpoch(); return subscribeState(() => { if (stateEpoch() !== epoch) { end(); starts.current.forget(); } }); }, [end, open, busy]);
  useEffect(() => () => { end(); starts.current.forget(); }, [o.scope, end]);

  // the focus goes back to the button once it can take it (it is off while a start is out)
  useEffect(() => {
    if (!refocus.current || busy || open) return;
    refocus.current = false;
    const at = document.activeElement;
    if (at && at !== document.body && at !== opener.current) return; // the person has moved on
    const b = opener.current;
    const target = b && document.contains(b) && !(b as HTMLButtonElement).disabled ? b : opts.current.fallback?.() ?? null;
    target?.focus();
  }, [busy, open]);

  // Every request that carries the text (the check too) goes out only for the person this page is for: the shell notices a change of
  // person late, and until then a request would leave under the next person's sign-in. True = go on.
  const samePerson = async (current: () => boolean, tell: (m: string) => void, inWindow: boolean): Promise<boolean> => {
    const subject = pageSubject();
    const who = subject === null ? "unknown" : await within(ASK_MS, () => signedState(subject)).catch(() => "unknown" as const);
    if (!current()) return false;
    if (who === "same") return true;
    const past = starts.current.past();
    const words = !inWindow && isNothing(past) && opts.current.notSame ? opts.current.notSame : notSureWho(past);
    if (who === "other") { end(); starts.current.forget(); opts.current.say(words); } else { tell(words); working.current = false; setBusy(false); }
    return false;
  };
  const send = async (words: string[], state: "checked" | "shown", cut: boolean, mine: number, epoch: number, inWindow: boolean): Promise<void> => {
    const current = () => alive.current && mine === turn.current && epoch === stateEpoch();
    const tell = (m: string) => { if (inWindow) setProblem(m); else opts.current.say(m); };
    if (!(await samePerson(current, tell, inWindow))) return;
    setPhase("start");
    if (opts.current.before) {
      try { await within(ASK_MS, opts.current.before); } catch (e) {
        if (!current()) return;
        tell(refused(starts.current.past(), opts.current.explain(notSent(e))));
        working.current = false; setBusy(false); setPhase(null);
        return;
      }
    }
    if (!current()) return; // cancelled, another person, another chat: nothing has been sent, and nothing will be
    const ended = starts.current.begin(keyOf(words, state, opts.current.place));
    let repeated: Repeated | undefined;
    sent.current = true;
    try {
      repeated = await within(START_MS, (signal) => opts.current.start(words, { state }, signal));
    } catch (e) {
      ended(outcomeOf(e)); // remembered whoever is still looking
      if (!current()) return;
      sent.current = false;
      if (needsLook(e) && !inWindow) { await look(words, mine, epoch, "refused", e); return; } // the server found what the first look did not
      const o = outcomeOf(e);
      tell(o.kind === "unknown" ? maybe(o) : o.kind === "started" ? notNoted(o, inWindow) : refused(starts.current.past(), opts.current.explain(o)));
      working.current = false; setBusy(false); setPhase(null);
      return;
    }
    ended("runs");
    if (!current()) return;
    refocus.current = true;
    end();
    opts.current.started({ cut, repeated });
  };

  // first: the button; refused: the server would not start what the first look passed; retry: "Try again" in the window
  const look = async (texts: string[], mine: number, epoch: number, why: "first" | "refused" | "retry" = "first", refusal?: unknown): Promise<void> => {
    const place = opts.current.place;
    const current = () => alive.current && mine === turn.current && epoch === stateEpoch();
    if (!(await samePerson(current, (m) => { if (why === "retry") setProblem(m); else opts.current.say(m); }, why === "retry"))) return;
    if (why === "first" && opts.current.before) {
      try { await within(ASK_MS, opts.current.before); } catch (e) {
        if (!current()) return;
        opts.current.say(refused(starts.current.past(), opts.current.explain(notSent(e))));
        working.current = false;
        setBusy(false); setPhase(null);
        return;
      }
      if (!current()) return;
    }
    setPhase("check");
    // in the window the whole text goes, however long the person made it: it is read whole ("chat" is the place without a cut)
    const found = await askCheck(why === "retry" && place === "document" ? "chat" : place, texts);
    if (!current()) return;
    const cap = place === "document" && why !== "retry" ? RESEARCH_CAP : undefined;
    const drafts = texts.map((t, i) => draftOf(t, found?.[i] ?? ([] as Part[]), cap));
    if (found && drafts.every((d) => !d.rows.length)) {
      // the server reads past the cut too, so it gets the text as it was looked at and cuts it itself
      if (why === "first") return await send(texts, "checked", cap !== undefined && texts[0].length > cap, mine, epoch, false);
      // the window shows exactly these words, and the check has now passed them: the same as a click that finds nothing
      if (why === "retry") return await send(drafts.map((d) => sameWords(d.text)), "shown", false, mine, epoch, true);
      // what the server read is not what this page holds (a gap reworded elsewhere): say so, there is nothing to show
      opts.current.say(refused(starts.current.past(), opts.current.explain(notSent(refusal))));
      working.current = false;
      setBusy(false); setPhase(null);
      return;
    }
    working.current = false;
    setBusy(false); setPhase(null);
    setOpen({ drafts, failed: !found });
  };

  /** The button was pressed with these texts. */
  const go = (raw: string[], from: HTMLElement | null) => {
    const texts = raw.map(sameWords);
    if (working.current || open || !texts.length || texts.some((t) => !t)) return;
    working.current = true;
    opener.current = from ?? (document.activeElement as HTMLElement | null);
    refocus.current = true;
    opts.current.say(""); setProblem(""); setBusy(true);
    void look(texts, ++turn.current, stateEpoch());
  };
  const start = () => {
    if (working.current || !open) return;
    const words = open.drafts.map((d) => sameWords(d.text));
    if (words.some((w) => !w)) return;
    working.current = true;
    setProblem(""); setBusy(true);
    void send(words, "shown", false, ++turn.current, stateEpoch(), true);
  };
  const cancel = () => {
    const late = sent.current; // its answer finds nobody here
    refocus.current = true; end();
    if (late) opts.current.say(SENT_ALREADY);
  };
  const retry = () => {
    if (working.current || !open) return;
    working.current = true;
    setProblem(""); setBusy(true);
    void look(open.drafts.map((d) => d.text), ++turn.current, stateEpoch(), "retry");
  };
  const change = (i: number, f: (d: Draft) => Draft) => setOpen((w) => (w ? { ...w, drafts: w.drafts.map((d, k) => (k === i ? f(d) : d)) } : w));

  const dialog: ReactNode = open
    ? createPortal(<Window place={o.place} open={open} past={starts.current.past()} busy={busy} working={<Working phase={busy ? phase : null} inWindow />} problem={problem} change={change} onStart={start} onCancel={cancel} onRetry={retry} />, document.body)
    : null;
  // `working`: a line for the button's place, while the window is shut; it speaks only when the wait is longer than a moment
  return { go, busy: busy || open !== null, dialog, working: <Working phase={busy && !open ? phase : null} /> };
}

function Working({ phase, inWindow }: { phase: keyof typeof WORKING | null; inWindow?: boolean }) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!phase) { setShown(false); return; }
    const t = setTimeout(() => setShown(true), 400);
    return () => clearTimeout(t);
  }, [phase]);
  const text = shown && phase ? ` ${WORKING[phase]}` : "";
  // in the window it stands behind the buttons, and takes no room among them while it is empty
  return <span role="status" data-testid="tc-working" className={!inWindow ? undefined : text ? "tc-meta tc-wait" : "tc-idle"}>{text}</span>;
}

function Window({ place, open, past, busy, working, problem, change, onStart, onCancel, onRetry }: {
  place: Place; open: Open; past: Past; busy: boolean; working: ReactNode; problem: string; change: (i: number, f: (d: Draft) => Draft) => void; onStart: () => void; onCancel: () => void; onRetry: () => void;
}) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const n = open.drafts.length, many = n > 1;
  const rows = open.drafts.flatMap((d) => d.rows);
  const holding = open.drafts.filter((d) => d.rows.length).length;
  const empty = open.drafts.some((d) => !d.text.trim());
  const failed = open.failed;
  // The window is modal (role dialog, aria-modal, Tab kept inside): the page behind it is inert while it is open, as it is behind the search dialog (App). The window is
  // portaled out of the page, so it is not inert itself. Nothing behind it can take the focus, and a scrolling list there (the chat's) is not left as a region with nothing to focus.
  useLayoutEffect(() => {
    const page = document.querySelector(".frame > .page");
    if (!page || page.hasAttribute("inert")) return;
    page.setAttribute("inert", "");
    return () => page.removeAttribute("inert");
  }, []);
  useLayoutEffect(() => { document.getElementById(id + "h")?.focus(); }, [id]); // before anything else can take the focus
  // "Try again" worked (or the check failed): the heading says something new, and takes the keyboard only if the person has not gone to a box or a button meanwhile
  const wasFailed = useRef(failed);
  useLayoutEffect(() => { if (wasFailed.current === failed) return; wasFailed.current = failed; focusIfFree(document.getElementById(id + "h")); }, [id, failed]);

  const onKeyDown = (e: KeyboardEvent) => {
    e.stopPropagation(); // the page behind has keys of its own
    if (e.key === "Escape") { e.preventDefault(); onCancel(); return; }
    if (e.key !== "Tab" || !root.current) return;
    const f = [...root.current.querySelectorAll<HTMLElement>("button:not([disabled]), textarea")];
    const first = f[0], last = f[f.length - 1], at = document.activeElement;
    if (e.shiftKey && (at === first || at?.id === id + "h")) { e.preventDefault(); last?.focus(); }
    else if (!e.shiftKey && at === last) { e.preventDefault(); first?.focus(); }
  };
  const list = (d: Draft, i: number) => d.rows.length > 0 && (
    <ul className="tc-list" aria-label={many ? `Details found in gap ${i + 1}` : "Details that were found"}>
      {d.rows.map((r) => (
        <li key={r.id} data-testid="tc-row" data-state={r.state}>
          <span className="tc-grow"><b>{r.original}</b> <span className="tc-meta">{rowText(r)}</span></span>
          {r.state !== "changed" && (
            <button type="button" className="btn sm" data-testid="tc-toggle" aria-label={`${r.state === "out" ? "Put back" : "Take out"} ${r.original}`} onClick={() => change(i, (x) => toggle(x, r.id))}>
              {r.state === "out" ? "Put back" : "Take out"}
            </button>
          )}
        </li>
      ))}
    </ul>
  );
  const box = (d: Draft, i: number, label: string) => (
    <Box draft={d} labelledby={label} max={place === "document" ? MAX_SHOWN : undefined} onType={(t, caret) => change(i, (x) => typed(x, t, caret))} />
  );
  return (
    <div className="tc" data-testid="text-check" ref={root} onKeyDown={onKeyDown}>
      <div className="tc-back">
        <section className="tc-win" role="dialog" aria-modal="true" aria-labelledby={id + "h"} aria-describedby={id + "s"} data-testid="tc-window">
          <h2 id={id + "h"} tabIndex={-1}>{heading(place, n, failed)}</h2>
          <p id={id + "s"} role="status" data-testid="tc-summary">{failed ? failedCheck(past) : summary(rows, n, holding)}</p>
          {many ? (
            <>
              <div className="tc-top"><h3>The text that will be used</h3><span className="tc-meta">{KEEPS[place]}</span></div>
              {open.drafts.map((d, i) => (
                <div className="tc-field" key={i} data-testid="tc-field">
                  <span className="tc-meta" id={id + "g" + i}>{gapLine(i, n, d.rows.length, d.rows.filter((r) => r.state === "out").length, failed)}</span>
                  {box(d, i, id + "g" + i)}
                  {list(d, i)}
                </div>
              ))}
            </>
          ) : (
            <>
              <div className="tc-field" data-testid="tc-field">
                <div className="tc-top"><h3 id={id + "t"}>The text that will be used</h3><span className="tc-meta">{KEEPS[place]}</span></div>
                {box(open.drafts[0], 0, id + "t")}
              </div>
              {list(open.drafts[0], 0)}
            </>
          )}
          <p className="tc-note" data-testid="tc-note">{NOTE}</p>
          {problem && <p className="tc-problem" role="alert" data-testid="tc-problem">{problem}</p>}
          <div className="tc-foot">
            <button type="button" className="btn pri" data-testid="tc-start" aria-disabled={busy || empty} onClick={() => { if (!busy && !empty) onStart(); }}>Start research</button>
            {failed && <button type="button" className="btn" data-testid="tc-retry" aria-disabled={busy} onClick={onRetry}>Try again</button>}
            <button type="button" className="btn" data-testid="tc-cancel" onClick={onCancel}>Cancel</button>
            {working}
          </div>
        </section>
      </div>
    </div>
  );
}

// The text box: a real textarea (keyboard, screen reader, spelling as everywhere) whose own letters are see-through, over the
// same text drawn with its marks. Both wrap alike, so the caret stands where the drawn letters are. The drawing sets the height.
function Box({ draft, labelledby, max, onType }: { draft: Draft; labelledby: string; max?: number; onType: (text: string, caret: number) => void }) {
  const area = useRef<HTMLTextAreaElement>(null);
  const caret = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (caret.current !== null && area.current && document.activeElement === area.current && area.current.selectionStart !== caret.current) area.current.setSelectionRange(caret.current, caret.current);
    caret.current = null;
  }, [draft.text]);
  return (
    <div className="tc-box" data-testid="tc-box">
      <div className="tc-stack">
        <div className="tc-draw" aria-hidden="true" data-testid="tc-draw">
          {pieces(draft).map((p, i) => (p.row ? <span key={i} className={p.row.state === "out" ? "tc-out" : "tc-in"} data-testid="tc-mark">{p.text}</span> : p.text))}{"​"}
        </div>
        <textarea ref={area} className="tc-type" data-testid="tc-text" rows={1} aria-labelledby={labelledby} value={draft.text} maxLength={max} spellCheck={false} autoComplete="off"
          onChange={(e) => { caret.current = e.target.selectionStart; onType(e.target.value, e.target.selectionStart ?? e.target.value.length); }} />
      </div>
    </div>
  );
}

/** The words of a selection as the server's check wants them: the part that goes and a little more, so a detail across the cut is seen whole. */
export const withContext = (text: string, past: number): string => cutText(text, RESEARCH_CAP + past);
