// The side drawer a citation [n] opens (rwr-doc-editor), until the Source screen lands in phase 2: the cited passage
// of the PINNED revision. The reference record pins a revision and the exact words; the drawer shows those words
// first (they are the pinned text), then the pinned passage with its neighbours (read from the source as it is now)
// and says when the source has a newer revision. Not modal: the document stays usable behind it. Esc or Close.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ApiError } from "../../lib/api";
import { readCited, type Cited } from "./editor-data";
import { FlagForCleanup } from "../../components/flag/FlagForCleanup";
import { stateEpoch, subscribeState } from "../../lib/state";
import { SaveButtons } from "../../components/saved/SaveButtons";

export const PRIVATE_LABEL = "Private source";
export type DrawerTarget = { kind: "reference" | "source"; id: string; n: number };
type View = { s: "loading" } | { s: "missing" } | { s: "failed" } | { s: "ready"; c: Cited; epoch: number; subject: string | null | undefined };

// `docPath` (the open document's vault path) and `subject` (who is signed in) are what "Flag for cleanup" needs: the flag
// records the document it was made from. Without them nothing is offered.
export function SourceDrawer({ target, onClose, docPath, subject }: { target: DrawerTarget; onClose: () => void; docPath?: string; subject?: string | null }) {
  const [view, setView] = useState<View>({ s: "loading" });
  const head = useRef<HTMLHeadingElement>(null);
  const [tries, setTries] = useState(0);
  // one person, one read (rw-flag-private-src): a read is for the person and state epoch it was asked under. When the person changes
  // WITHOUT a reload (the shell resets the state: a new epoch) or `subject` changes without one, the effect re-runs and drops the earlier
  // view, and an answer that arrives late (the privacy read is a second request) is checked against both before it is shown.
  const epoch = useSyncExternalStore(subscribeState, stateEpoch);
  const who = useRef(subject);
  who.current = subject;

  useEffect(() => {
    let live = true;
    const asked = { epoch: stateEpoch(), subject };
    // `same()` (effect time) and the render-time `stale` check below are deliberately redundant: same() stops a late answer from being
    // stored, stale stops the one render between a person change and the effect that drops the stored view. Keep both.
    const same = () => live && stateEpoch() === asked.epoch && who.current === asked.subject;
    setView({ s: "loading" });
    readCited(target.id).then(
      (c) => { if (same()) setView({ s: "ready", c, epoch: asked.epoch, subject: asked.subject }); },
      (e) => { if (same()) setView(e instanceof ApiError && e.status === 404 ? { s: "missing" } : { s: "failed" }); },
    );
    return () => { live = false; };
  }, [target.id, tries, subject, epoch]);
  useEffect(() => { head.current?.focus(); }, []);

  // the render that follows a person change, before the effect has dropped the view: a view read for another person is not shown
  const stale = view.s === "ready" && (view.epoch !== epoch || view.subject !== subject);
  // a source the reader says is private to the person shows a label, never the title (the server's title is not shown for it)
  const privateSrc = view.s === "ready" && !stale && view.c.priv === true;
  const label = target.n > 0 ? `Source [${target.n}]` : "Source";
  return (
    <section className="drawer" aria-label={label} data-testid="source-drawer"
      onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } }}>
      <div className="drawer-head">
        <h2 tabIndex={-1} ref={head} data-testid="drawer-title">{view.s === "ready" && !stale ? (privateSrc ? PRIVATE_LABEL : view.c.title) : label}</h2>
        <button type="button" className="btn sm" data-testid="drawer-close" onClick={onClose}>Close</button>
      </div>
      {(view.s === "loading" || stale) && <p className="meta" role="status">Loading the source...</p>}
      {view.s === "missing" && <p data-testid="drawer-missing">This source is not available any more.</p>}
      {view.s === "failed" && <p data-testid="drawer-failed">The source could not be opened. <button type="button" onClick={() => setTries((n) => n + 1)}>Try again</button></p>}
      {view.s === "ready" && !stale && (
        <div className="drawer-body" data-testid="drawer-body">
          <p className="meta" data-testid="drawer-pin">
            {target.n > 0 ? `Cited as [${target.n}] · ` : ""}Pinned at revision {view.c.pinned}
            {view.c.current !== null && view.c.current > view.c.pinned ? `. A newer revision (${view.c.current}) exists; this document still cites revision ${view.c.pinned}.` : "."}
          </p>
          {view.c.quote && <blockquote className="drawer-quote" data-testid="drawer-quote">{view.c.quote}</blockquote>}
          {view.c.passage.length > 0 && (
            <>
              <h3 className="sec">The cited section</h3>
              <div data-testid="drawer-passage">
                {view.c.passage.map((p) => (
                  <p key={p.idx} className={p.target ? "drawer-hit" : "meta"} data-target={p.target ? "true" : undefined}>{p.text}</p>
                ))}
              </div>
            </>
          )}
          {subject && !view.c.held && (
            <div className="drawer-saves" data-testid="drawer-saves">
              {target.kind === "reference" && view.c.referenceId && (
                <div><span className="meta">This reference</span><SaveButtons item={{ kind: "reference", id: view.c.referenceId }} subject={subject} what="this reference" /></div>
              )}
              {/* a private source is not offered for saving here (the Library's rule): hidden, not disabled */}
              {view.c.sourceId && !privateSrc && (
                <div><span className="meta">This source</span><SaveButtons item={{ kind: "source", id: view.c.sourceId }} subject={subject} what="this source" /></div>
              )}
            </div>
          )}
          {docPath && subject && !view.c.held && (target.kind === "reference" || (!!view.c.sourceId && view.c.priv === false)) && (
            <div className="drawer-flags" data-testid="drawer-flags">
              {target.kind === "reference" && (
                <FlagForCleanup item={{ kind: "reference", id: view.c.referenceId }} from={{ kind: "document", ref: docPath }}
                  subject={subject} what="this reference" label="Flag this reference" />
              )}
              {/* never for a private source, nor one whose privacy is not known (the Library's rule): hidden, not disabled */}
              {view.c.sourceId && view.c.priv === false && (
                <FlagForCleanup item={{ kind: "source", id: view.c.sourceId }} from={{ kind: "document", ref: docPath }}
                  subject={subject} what="this source" label="Flag this source" />
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
