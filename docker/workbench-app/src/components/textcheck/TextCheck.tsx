// The step between a person's own text and an internet search (rw-research-text-check). Three buttons share it (Research this,
// Research the ticked gaps, Use this: steer): useTextCheck().go(texts) asks the server's check; nothing found starts at once,
// anything found - or a check that did not work - opens the window, and only its Start button starts.
//   - what the window's boxes hold is exactly what is sent (edit.ts); the page keeps none of it after it closes
//   - one start at a time, from the first click; a change of person, document or chat in between starts nothing and closes it
//   - a start without a clear answer keeps its reference, so pressing again with the same words makes no second run
// The words are in words.ts.
import { type KeyboardEvent, type ReactNode, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { pageSubject } from "../../lib/page-subject";
import { stateEpoch, subscribeState } from "../../lib/state";
import { signedState } from "../../screens/document-editor/editor-data";
import { askCheck, CHECK_MS, MAX_SHOWN, mayHaveStarted, needsLook, refKeeper, RESEARCH_CAP, type Review, START_MS, startsOnce, within } from "./check-data";
import { cutText, type Draft, draftOf, type Part, pieces, toggle, typed } from "./edit";
import { FAILED, FAILED_TRIED, gapLine, heading, KEEPS, maybe, NOT_SURE_WHO, NOTE, type Place, rowText, summary } from "./words";
import "./textcheck.css";

export type TextCheckOptions = {
  place: Place;
  scope: string;                                                       // what the texts belong to (a document, a chat): when it changes, all of this ends
  before?: () => Promise<void>;                                        // throws when a start could not work anyway: said before anything is looked at
  start: (words: string[], review: Review, signal: AbortSignal) => Promise<void>; // send it; throws what the server answered
  started: (o: { cut: boolean }) => void;                              // it started: say so, tidy up
  explain: (e: unknown) => string;                                     // the button's own words for a refusal
  say: (message: string) => void;                                      // where the button shows a problem ("" clears it)
  notSame?: string;                                                    // the screen's own sentence for "not sure who is signed in"
  fallback?: () => HTMLElement | null;                                 // where the focus goes when the button itself cannot take it
};
type Open = { drafts: Draft[]; failed: boolean; tried?: boolean }; // tried: a Start without a clear answer

export function useTextCheck(o: TextCheckOptions) {
  const opts = useRef(o);
  opts.current = o;
  const [open, setOpen] = useState<Open | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const alive = useRef(true);
  const turn = useRef(0);              // the click being served; anything older is dropped
  const working = useRef(false);
  const refs = useRef(refKeeper());
  const opener = useRef<HTMLElement | null>(null);
  const refocus = useRef(false);

  const end = useCallback(() => { turn.current++; working.current = false; setBusy(false); setOpen(null); setProblem(""); }, []);
  useEffect(() => { alive.current = true; return () => { alive.current = false; turn.current++; }; }, []);
  // another person, or signed out: the window, its text and any answer on its way are theirs no longer
  useEffect(() => { const epoch = stateEpoch(); return subscribeState(() => { if (stateEpoch() !== epoch) end(); }); }, [end, open, busy]);
  useEffect(() => () => { end(); refs.current.done(); }, [o.scope, end]);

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
  const samePerson = async (current: () => boolean, tell: (m: string) => void): Promise<boolean> => {
    const subject = pageSubject();
    const who = subject === null ? "unknown" : await within(CHECK_MS, () => signedState(subject)).catch(() => "unknown" as const);
    if (!current()) return false;
    if (who === "same") return true;
    const words = opts.current.notSame ?? NOT_SURE_WHO;
    if (who === "other") { end(); opts.current.say(words); } else { tell(words); working.current = false; setBusy(false); }
    return false;
  };
  const send = async (words: string[], state: "checked" | "shown", cut: boolean, mine: number, epoch: number, inWindow: boolean): Promise<void> => {
    const current = () => alive.current && mine === turn.current && epoch === stateEpoch();
    const tell = (m: string) => { if (inWindow) setProblem(m); else opts.current.say(m); };
    if (!(await samePerson(current, tell))) return;
    const review: Review = { state, ref: refs.current.of(JSON.stringify(words)) };
    try {
      await within(START_MS, (signal) => opts.current.start(words, review, signal));
    } catch (e) {
      if (!current()) return;
      if (needsLook(e) && !inWindow) { await look(words, mine, epoch, "refused", e); return; } // the server found what the first look did not
      if (!mayHaveStarted(e)) refs.current.done();
      if (mayHaveStarted(e)) setOpen((w) => (w ? { ...w, tried: true } : w));
      tell(mayHaveStarted(e) ? maybe(startsOnce(e), inWindow) : opts.current.explain(e));
      working.current = false; setBusy(false);
      return;
    }
    refs.current.done();
    if (!current()) return;
    refocus.current = true;
    end();
    opts.current.started({ cut });
  };

  // first: the button; refused: the server would not start what the first look passed; retry: "Try again" in the window
  const look = async (texts: string[], mine: number, epoch: number, why: "first" | "refused" | "retry" = "first", refusal?: unknown): Promise<void> => {
    const place = opts.current.place;
    const current = () => alive.current && mine === turn.current && epoch === stateEpoch();
    if (!(await samePerson(current, (m) => { if (why === "retry") setProblem(m); else opts.current.say(m); }))) return;
    if (why === "first" && opts.current.before) {
      try { await within(CHECK_MS, opts.current.before); } catch (e) {
        if (!current()) return;
        opts.current.say(opts.current.explain(e));
        working.current = false;
        setBusy(false);
        return;
      }
      if (!current()) return;
    }
    const found = await askCheck(place, texts);
    if (!current()) return;
    const cap = place === "document" ? RESEARCH_CAP : undefined;
    const drafts = texts.map((t, i) => draftOf(t, found?.[i] ?? ([] as Part[]), cap));
    if (found && drafts.every((d) => !d.rows.length)) {
      // the server reads past the cut too, so it gets the text as it was looked at and cuts it itself
      if (why === "first") return await send(texts, "checked", cap !== undefined && texts[0].length > cap, mine, epoch, false);
      // the window shows exactly these words, and the check has now passed them: the same as a click that finds nothing
      if (why === "retry") return await send(drafts.map((d) => d.text.trim()), "shown", false, mine, epoch, true);
      // what the server read is not what this page holds (a gap reworded elsewhere): say so, there is nothing to show
      opts.current.say(opts.current.explain(refusal));
      working.current = false;
      setBusy(false);
      return;
    }
    working.current = false;
    setBusy(false);
    setOpen({ drafts, failed: !found });
  };

  /** The button was pressed with these texts. */
  const go = (texts: string[], from: HTMLElement | null) => {
    if (working.current || open || !texts.length || texts.some((t) => !t.trim())) return;
    working.current = true;
    opener.current = from ?? (document.activeElement as HTMLElement | null);
    refocus.current = true;
    opts.current.say(""); setProblem(""); setBusy(true);
    void look(texts, ++turn.current, stateEpoch());
  };
  const start = () => {
    if (working.current || !open) return;
    const words = open.drafts.map((d) => d.text.trim());
    if (words.some((w) => !w)) return;
    working.current = true;
    setProblem(""); setBusy(true);
    void send(words, "shown", false, ++turn.current, stateEpoch(), true);
  };
  const cancel = () => { refocus.current = true; end(); };
  const retry = () => {
    if (working.current || !open) return;
    working.current = true;
    setProblem(""); setBusy(true);
    void look(open.drafts.map((d) => d.text), ++turn.current, stateEpoch(), "retry");
  };
  const change = (i: number, f: (d: Draft) => Draft) => setOpen((w) => (w ? { ...w, drafts: w.drafts.map((d, k) => (k === i ? f(d) : d)) } : w));

  const dialog: ReactNode = open
    ? createPortal(<Window place={o.place} open={open} busy={busy} problem={problem} change={change} onStart={start} onCancel={cancel} onRetry={retry} />, document.body)
    : null;
  return { go, busy: busy || open !== null, dialog };
}

function Window({ place, open, busy, problem, change, onStart, onCancel, onRetry }: {
  place: Place; open: Open; busy: boolean; problem: string; change: (i: number, f: (d: Draft) => Draft) => void; onStart: () => void; onCancel: () => void; onRetry: () => void;
}) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const n = open.drafts.length, many = n > 1;
  const rows = open.drafts.flatMap((d) => d.rows);
  const holding = open.drafts.filter((d) => d.rows.length).length;
  const empty = open.drafts.some((d) => !d.text.trim());
  const failed = open.failed;
  useLayoutEffect(() => { document.getElementById(id + "h")?.focus(); }, [id, failed]); // before anything else can take the focus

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
          <p id={id + "s"} role="status" data-testid="tc-summary">{failed ? (open.tried ? FAILED_TRIED : FAILED) : summary(rows, n, holding)}</p>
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
