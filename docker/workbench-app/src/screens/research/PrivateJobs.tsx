// The Research screen's "My private research" (rwr-lib-private): the signed-in person's own research jobs that were seeded with their
// private material, with the question they asked (the shared run list keeps a neutral one). Read through the owner-scoped routes
// /workbench/contract/private/jobs (library/private-data.ts), page after page on `next` until it is null, every job once.
//
// Rules (each has a test): only what the server answers for THIS person (for anyone else it answers empty and this shows the same one
// plain sentence an owner with none sees: no count, total or badge); nothing is kept in the browser or put in the page title or the
// address; a job's full text is read only when the person opens it; no model is called; the screen is keyed by the subject (Research
// remounts it when another person arrives) and an answer that arrives after that is dropped.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { stateEpoch, subscribeState } from "../../lib/state";
import { day, readAllJobs, readJobText, type PrivJob, type PrivJobText } from "../library/private-data";

type Jobs = { state: "loading" | "failed" | "ok"; rows: PrivJob[]; complete: boolean; signIn: boolean };
const NONE: Jobs = { state: "loading", rows: [], complete: false, signIn: false };

export function PrivateJobs() {
  // another person on the page (the shell resets the page's state): the list, every opened text and every answer on the way are dropped
  const person = useSyncExternalStore(subscribeState, stateEpoch);
  return <PrivateJobsFor key={person} />;
}

function PrivateJobsFor() {
  const [got, setGot] = useState<Jobs>(NONE);
  const [tick, setTick] = useState(0);
  const token = useRef(0);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {
    const t = ++token.current;
    const epoch = stateEpoch();
    const live = () => alive.current && t === token.current && epoch === stateEpoch();
    setGot(NONE);
    readAllJobs((rows, signIn) => { if (live()) setGot({ state: "loading", rows, complete: false, signIn }); }, live).then(
      (r) => { if (live()) setGot({ state: "ok", rows: r.rows, complete: r.complete, signIn: r.signIn }); },
      () => { if (live()) setGot((g) => ({ state: "failed", rows: g.rows, complete: false, signIn: g.signIn })); },
    );
  }, [tick]);

  return (
    <section className="rs-priv" aria-labelledby="rs-priv-h" data-testid="private-jobs" data-state={got.state}>
      <h2 id="rs-priv-h" className="rs-priv-h">My private research</h2>
      <p className="meta">Research you started from your private material. Only you can see it, and it is never shared.</p>
      {got.signIn && <p className="meta" role="status" data-testid="pj-signin">Sign in to see your private material.</p>}
      {got.state === "failed" && <p className="meta" role="alert" data-testid="pj-failed">Your private research could not be read. <button type="button" onClick={() => setTick((n) => n + 1)}>Try again</button></p>}
      {got.state === "loading" && <p className="meta" role="status" data-testid="pj-loading">Reading your private research...</p>}
      {got.state === "ok" && got.rows.length === 0 && !got.signIn && <p className="empty" data-testid="pj-empty">Nothing here.</p>}
      {got.state === "ok" && !got.complete && got.rows.length > 0 && (
        <p className="meta" role="status" data-testid="pj-partial">These were not read to the end, so more may exist. <button type="button" onClick={() => setTick((n) => n + 1)}>Read again</button></p>
      )}
      <ul className="rs-priv-rows" aria-busy={got.state === "loading"} data-testid="pj-list">
        {got.rows.map((j) => <JobRow key={j.id} j={j} />)}
      </ul>
    </section>
  );
}

type Text = { state: "closed" } | { state: "loading" } | { state: "gone" } | { state: "failed" } | { state: "ok"; t: PrivJobText };

function JobRow({ j }: { j: PrivJob }) {
  const [text, setText] = useState<Text>({ state: "closed" });
  const alive = useRef(true);
  const token = useRef(0);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const open = () => {
    const t = ++token.current;
    const epoch = stateEpoch();
    const live = () => alive.current && t === token.current && epoch === stateEpoch();
    setText({ state: "loading" });
    readJobText(j.id).then((r) => { if (live()) setText(r ? { state: "ok", t: r } : { state: "gone" }); }, () => { if (live()) setText({ state: "failed" }); });
  };
  const close = () => { token.current++; setText({ state: "closed" }); };
  const shown = text.state !== "closed";
  const id = "pj-" + j.id;
  return (
    <li className="rs-priv-row" data-testid="pj-job" data-id={j.id}>
      <div className="rs-priv-head">
        <span className="pill run rs-priv-badge" data-testid="pj-marker">Private: only me</span>
        <span className="pill done" data-testid="pj-state">{j.state || "unknown"}</span>
        <span className="meta">{day(j.created_at)}</span>
      </div>
      <p className="rs-priv-q" data-testid="pj-query">{j.query ?? "(no question text)"}</p>
      <div className="rs-priv-actions">
        <button type="button" aria-expanded={shown} aria-controls={id} onClick={shown ? close : open} data-testid="pj-toggle">{shown ? "Hide its text" : "Show its text"}</button>
      </div>
      <div id={id} className="rs-priv-text" aria-live="polite">
        {text.state === "loading" && <p className="meta" data-testid="pj-text-loading">Reading it...</p>}
        {text.state === "gone" && <p className="meta" data-testid="pj-text-gone">That job is not available.</p>}
        {text.state === "failed" && <p className="meta" role="alert" data-testid="pj-text-failed">Its text could not be read. <button type="button" onClick={open}>Try again</button></p>}
        {text.state === "ok" && (
          <div data-testid="pj-text">
            <p className="meta">Question</p><p className="rs-priv-q">{text.t.query ?? "(none)"}</p>
            {text.t.error && <><p className="meta">Error</p><p className="rs-priv-q" data-testid="pj-error">{text.t.error}</p></>}
            {text.t.result && <><p className="meta">Result</p><pre className="rs-priv-json" data-testid="pj-result">{JSON.stringify(text.t.result, null, 2)}</pre></>}
            {text.t.progress && <><p className="meta">Progress</p><pre className="rs-priv-json" data-testid="pj-progress">{JSON.stringify(text.t.progress, null, 2)}</pre></>}
          </div>
        )}
      </div>
    </li>
  );
}
