// The star and "Save for reading" (rwr-saved): the one pair of buttons that keeps a source, a claim or a reference on the person's own
// Saved list, from wherever they are reading it (a source or claim in the Library, a reference in a document's drawer, a search result).
// A screen mounts <SaveButtons item subject/> and nothing else.
//
// The rules this keeps (each has a test):
//  - the buttons are the person's own: the answer is read and written for the subject the server resolves, and the component belongs to
//    ONE person and ONE item: when the person on the page changes without a reload (a new state epoch), or a different item is named,
//    everything is dropped (the remount), and an answer that arrives later changes nothing;
//  - a request is sent only when the person who mounted the buttons is still the one signed in;
//  - the state (on or off) comes from the server's answer for this item, never a guess; a failed read says so and offers nothing that
//    could be wrong;
//  - the words shown are the app's own: the server's text, a title and an id are never shown back; nothing is kept in the browser;
//  - both buttons are real buttons with a pressed state, in the tab order; no drop-down list.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { isSamePerson } from "../../screens/document-editor/editor-data";
import { stateEpoch, subscribeState } from "../../lib/state";
import { Link } from "../../shell/Link";
import { useToast } from "../../shell/Toast";
import { readOfItem, saveItem, unsaveItem, type SavedKind, type SavedRef } from "../../screens/saved/saved-data";
import "./saved-buttons.css";

export type SaveButtonsProps = {
  item: SavedRef;
  subject: string | null; // who is signed in (null until the shell knows: nothing is offered)
  /** words for messages, never a title: "this source", "this claim", "this reference" */
  what?: string;
  /** a row of a list (rwr-doc-find-tool, the canvas's Find sources rows): the star alone and "Save", one line high. The buttons keep their full accessible names. */
  compact?: boolean;
};

const MSG = {
  gone: "That item is not available to save.",
  full: "Your Saved list is full. Nothing was removed to make room.",
  failed: "That could not be saved just now. Try again.",
  takeFailed: "It could not be taken off just now. It is still saved.",
  changed: "The person signed in changed, so nothing was sent.",
  read: "Your Saved list could not be checked just now.",
} as const;

export function SaveButtons(p: SaveButtonsProps) {
  const epoch = useSyncExternalStore(subscribeState, stateEpoch);
  if (!p.subject) return null;
  return <Buttons key={[epoch, p.subject, p.item.kind, p.item.id].join("|")} {...p} subject={p.subject} />;
}

type Saved = { reading: string | null; favourite: string | null };

function Buttons({ item, subject, compact }: SaveButtonsProps & { subject: string }) {
  const toast = useToast();
  const [saved, setSaved] = useState<Saved | null>(null);
  const [failed, setFailed] = useState(false);
  const [tries, setTries] = useState(0);
  const [busy, setBusy] = useState<SavedKind | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);

  useEffect(() => {
    let on = true;
    setFailed(false);
    readOfItem(item).then(
      (s) => { if (on && live.current) setSaved(s); },
      () => { if (on && live.current) setFailed(true); },
    );
    return () => { on = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tries]);

  const press = async (how: SavedKind) => {
    if (!saved || busy) return;
    setBusy(how); setProblem(null); setSaid(null);
    const began = stateEpoch(); // the page's state epoch: a person who arrived (or left) while who-am-I was asked gets nothing written
    const same = await isSamePerson(subject);
    if (began !== stateEpoch()) return;
    if (!same) { if (live.current) { setBusy(null); setProblem(MSG.changed); } return; }
    const have = saved[how];
    if (have) {
      const r = await unsaveItem(have);
      if (!live.current) return;
      setBusy(null);
      if (r === "failed") setProblem(MSG.takeFailed);
      else {
        setSaved({ ...saved, [how]: null });
        // no confirmation: it is taken off at once and a toast offers Undo (a new save of the same item, the same way)
        const epoch = stateEpoch();
        toast({ message: "Taken off Saved.", undoLabel: "Undo", onUndo: () => {
          if (epoch !== stateEpoch()) return; // another person is on the page: nothing goes out under them
          // and the server's own answer must still be this person's (a change of person with no state reset)
          void isSamePerson(subject).then((same) => (same && epoch === stateEpoch() ? saveItem(item, how) : null)).then((o) => {
            if (!o) return;
            if (epoch !== stateEpoch()) return;
            if (o.kind === "saved") { if (live.current) setSaved((cur) => (cur ? { ...cur, [how]: o.id } : cur)); }
            else if (live.current) setProblem("It could not be put back just now. Save it again.");
            else toast({ message: "It could not be put back just now. Save it again." });
          });
        } });
      }
      return;
    }
    const r = await saveItem(item, how);
    if (!live.current) return;
    setBusy(null);
    if (r.kind === "saved") { setSaved({ ...saved, [how]: r.id }); setSaid(how === "reading" ? "Saved for reading." : "Added to your favourites."); }
    else setProblem(MSG[r.kind]);
  };

  if (failed) {
    return (
      <div className="svb" data-testid="save-buttons" data-ready="false">
        <p className="svb-problem" role="alert" data-testid="save-read-failed">{MSG.read} <button type="button" className="btn sm" onClick={() => setTries((n) => n + 1)} data-testid="save-retry">Try again</button></p>
      </div>
    );
  }
  const ready = saved !== null;
  return (
    <div className="svb" data-testid="save-buttons" data-ready={ready ? "true" : "false"} data-item-kind={item.kind}>
      <button type="button" className={"btn sm" + (compact ? " svb-c" : "")} data-testid="save-fav" aria-pressed={saved?.favourite ? true : false} disabled={!ready || busy !== null}
        aria-label={compact ? "Favourite" : undefined} onClick={() => void press("favourite")}>{compact ? (saved?.favourite ? "★" : "☆") : saved?.favourite ? "★ Favourite" : "☆ Favourite"}</button>
      <button type="button" className={"btn sm" + (compact ? " svb-c" : "")} data-testid="save-reading" data-saved={saved?.reading ? "true" : "false"} disabled={!ready || busy !== null}
        aria-label={compact ? (saved?.reading ? "Take off Saved" : "Save for reading") : undefined}
        onClick={() => void press("reading")}>{compact ? (saved?.reading ? "Saved" : "Save") : saved?.reading ? "Take off Saved" : "Save for reading"}</button>
      {(saved?.reading || saved?.favourite) && <Link to="/library/saved" data-testid="save-see">See Saved</Link>}
      {said && <p className="meta svb-line" role="status" data-testid="save-said">{said}</p>}
      {problem && <p className="svb-problem" role="alert" data-testid="save-problem">{problem}</p>}
    </div>
  );
}
