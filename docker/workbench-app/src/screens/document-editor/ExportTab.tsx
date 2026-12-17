// The Export tab of the document screen (rwr-doc-details-export): export this document as PDF, Word or Markdown with the citation check,
// and the past exports of it, each remembering the VERSION it came from.
//   - an export with a broken citation is REFUSED with the reason in words and no file (the server's gate; this tab only shows the
//     refusal and never offers a file for it); only a 422 body is shown, any other failure is one fixed sentence;
//   - "Export" first saves the text in the box as a version (the writing surface's own save), so the file is of what the person sees and
//     the run can say which version that is; a failed save sends nothing;
//   - a past export has "Download" (the file as it was made) and "Export vN again": the document's version N, from its own text, never the
//     current text; an export with no recorded version has no "again";
//   - the person is checked (the state epoch AND who is signed in, `same()`) before EACH step that leaves or shows something: before the first
//     request, again before the export request that follows the save of the box, and again after the answer, before a file is downloaded or a
//     refusal is shown (as History does). A person who changed meanwhile gets nothing of it. The tab is keyed by the person and the document,
//     so another person starts from nothing: no list, no message, no file. Nothing is kept in the browser.
import { useCallback, useEffect, useRef, useState } from "react";
import { ago } from "../documents/docs-data";
import { stateEpoch } from "../../lib/state";
import { FORMATS, fetchRunFile, makeExport, readRuns, readStyles, type Made, type Run, type Style } from "./export-data";
import "./details-export.css";

export type ExportProps = {
  path: string;
  subject: string;
  settle: () => Promise<boolean>;     // the writing surface's own save as a version (true = nothing is left unsaved)
  release?: () => void;               // the write is over: saves the box held back may go
  ifSamePerson: <T>(write: () => Promise<T> | T) => Promise<{ ran: true; value: T } | { ran: false }>;
};

const NOT_SAME = "Not sent: this page could not confirm that you are still the person who opened this document. Nothing was sent.";
const label = (k: string) => FORMATS.find((f) => f.key === k)?.label ?? k.toUpperCase();

export function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function ExportTab(props: ExportProps) {
  return <ExportBody key={props.subject + "|" + props.path} {...props} />;
}

type Runs = { s: "loading" } | { s: "failed" } | { s: "ready"; rows: Run[] };

function ExportBody({ path, settle, release, ifSamePerson }: ExportProps) {
  const [format, setFormat] = useState("pdf");
  const [styles, setStyles] = useState<Style[]>([]);
  const [style, setStyle] = useState("");
  const [runs, setRuns] = useState<Runs>({ s: "loading" });
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState("");
  const [refused, setRefused] = useState<{ message: string; reasons: string[] } | null>(null);
  const [err, setErr] = useState("");
  const [now] = useState(() => Date.now());
  const alive = useRef(true);
  const working = useRef(false);
  const epoch0 = useRef(stateEpoch()); // the state epoch this tab was opened in: a change of person bumps it
  // still the person who opened this tab: the epoch is unchanged AND whoami still names them (either alone is not enough: the epoch moves
  // only when the shell has noticed, whoami answers for the session as it is NOW)
  const same = useCallback(async (): Promise<boolean> => epoch0.current === stateEpoch() && (await ifSamePerson(() => true)).ran, [ifSamePerson]);

  const loadRuns = useCallback(async () => {
    try {
      const rows = await readRuns(path);
      if (alive.current && epoch0.current === stateEpoch()) setRuns({ s: "ready", rows });
    } catch {
      if (alive.current) setRuns((r) => (r.s === "ready" ? r : { s: "failed" }));
    }
  }, [path]);
  useEffect(() => {
    alive.current = true;
    void loadRuns();
    readStyles().then((s) => { if (alive.current && epoch0.current === stateEpoch()) { setStyles(s); setStyle((c) => c || (s.find((x) => x.default) ?? s[0])?.key || ""); } }, () => {});
    return () => { alive.current = false; };
  }, [loadRuns]);

  // one export or download at a time, for the person who opened the document only. `f` gets `same` to ask again between its own steps and
  // answers null when it stopped because the person changed.
  const act = async (f: (still: () => Promise<boolean>) => Promise<Made | null>, then: (m: Extract<Made, { ok: true }>) => string) => {
    if (working.current) return;
    working.current = true; setBusy(true); setDone(""); setErr(""); setRefused(null);
    try {
      if (!(await same())) { if (alive.current) setErr(NOT_SAME); return; }
      const m = await f(same);
      if (m === null) { if (alive.current) setErr(NOT_SAME); return; }
      // the answer is shown, and a file is handed to the browser, only to the person who asked: after a change of person nothing is
      if (!(await same())) return;
      if (m.ok) { download(m.blob, m.filename); setDone(then(m)); }
      else if (m.refused) setRefused({ message: m.message, reasons: m.reasons });
      else setErr(m.message);
    } finally {
      working.current = false;
      if (alive.current) setBusy(false);
      await loadRuns();
    }
  };

  const exportNow = () => void act(async (still) => {
    let saved = false;
    try { saved = await settle(); } finally { release?.(); }
    if (!saved) return { ok: false, refused: false, message: "Your text could not be saved first. Nothing was exported.", reasons: [] };
    // the save took a while: the export request (it makes a version and records a run) goes only if it is still the same person
    if (!(await still())) return null;
    return await makeExport(path, format, style || "ieee", null);
  }, (m) => `Exported as ${label(format)}${m.version ? ` from v${m.version}` : ""}. It passed the citation check.`);

  const again = (r: Run) => void act(async () => await makeExport(path, r.format, r.style, r.version),
    (m) => `Exported v${m.version ?? r.version} again as ${label(r.format)}, from that version's own text. It passed the citation check.`);
  const fetchFile = (r: Run) => void act(async () => await fetchRunFile(r.id), () => "Downloaded as it was made.");

  return (
    <div className="exp" data-testid="export">
      <div className="exp-sec">
        <fieldset data-testid="exp-format">
          <legend>Format</legend>
          {FORMATS.map((f) => (
            <label key={f.key}><input type="radio" name="exp-format" value={f.key} checked={format === f.key} onChange={() => setFormat(f.key)} />{f.label}</label>
          ))}
        </fieldset>
        {styles.length > 0 && (
          <fieldset data-testid="exp-style">
            <legend>Citation style</legend>
            {styles.map((s) => (
              <label key={s.key}><input type="radio" name="exp-style" value={s.key} checked={style === s.key} onChange={() => setStyle(s.key)} />{s.title}</label>
            ))}
          </fieldset>
        )}
        <div className="exp-acts">
          <button type="button" className="btn sm pri" data-testid="exp-go" disabled={busy} onClick={exportNow}>{busy ? "Exporting..." : "Export"}</button>
        </div>
        <p className="meta">Every citation is checked first. An export with a broken citation is refused, with the reason, and no file is made.</p>
      </div>
      {done && <p className="meta" role="status" data-testid="exp-done">{done}</p>}
      {err && <p className="docs-err" role="alert" data-testid="exp-err">{err}</p>}
      {refused && (
        <div className="exp-refused" role="alert" data-testid="exp-refused">
          <strong>{refused.message}</strong>
          {refused.reasons.length > 0 && <ul>{refused.reasons.map((x, i) => <li key={i}>{x}</li>)}</ul>}
          <span>Fix the citations in the text, then export again.</span>
        </div>
      )}
      <div className="exp-sec">
        <h3 className="exp-h">Past exports</h3>
        {runs.s === "loading" && <p className="meta" data-testid="exp-loading">Reading your past exports...</p>}
        {runs.s === "failed" && <p className="docs-err" role="alert" data-testid="exp-runs-failed">Could not read your past exports. <button type="button" className="btn sm" onClick={() => void loadRuns()}>Try again</button></p>}
        {runs.s === "ready" && runs.rows.length === 0 && <p className="meta" data-testid="exp-none">You have not exported this document yet.</p>}
        {runs.s === "ready" && runs.rows.length > 0 && (
          <ul className="exp-list" data-testid="exp-runs">
            {runs.rows.map((r) => (
              <li key={r.id} className="exp-row" data-testid={`exp-run-${r.id}`}>
                <span className="exp-line">
                  <strong>{label(r.format)}</strong>
                  <span data-testid="exp-run-version">{r.version ? `from v${r.version}` : "version not recorded"}</span>
                  <span className="meta">{ago(r.created_at, now)}</span>
                  <span className="meta">{r.status === "passed" ? "Passed the citation check" : "Refused"}</span>
                </span>
                {r.status === "passed" && (
                  <span className="exp-acts">
                    <button type="button" className="btn sm" data-testid="exp-run-file" disabled={busy} onClick={() => fetchFile(r)}>Download</button>
                    {r.version && <button type="button" className="btn sm" data-testid="exp-run-again" disabled={busy} onClick={() => again(r)}>Export v{r.version} again</button>}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
