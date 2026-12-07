// Your data (rwr-data-export): ask for everything that is yours as a zip, watch it being made, download it, and see when it is deleted.
// An export is the person's own and private to them: the server answers for the signed-in subject alone and only its owner can download it,
// and this page is keyed by that subject, so when another person arrives on the page (no reload) every list, choice and message of the
// previous person is gone with the old tree. Nothing about an export - no name, no count, no address - is kept in the page title or the
// browser's storage. Sends nothing to any model.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { stateEpoch, subscribeState } from "../../lib/state";
import {
  day, FORMAT_WORD, FORMATS, fileUrl, INCLUDED, makeExport, pending, readExports, SCOPE_WORD, SCOPES, size, STATE_WORD, type ExportEntry, type ExportFormat, type ExportScope,
} from "./your-data-data";
import "./your-data.css";

type View = { s: "loading" } | { s: "failed" } | { s: "ready"; list: ExportEntry[] };
const POLL_MS = 2000;

export function YourData({ subject }: { subject: string | null }) {
  const epoch = useSyncExternalStore(subscribeState, stateEpoch);
  // one person, one page: a different person (or a new state epoch) remounts, dropping the list, the choices and any answer in flight
  return <YourDataFor key={`${epoch}|${subject ?? "(not known yet)"}`} />;
}

function YourDataFor() {
  const [view, setView] = useState<View>({ s: "loading" });
  const [tries, setTries] = useState(0);
  const [scope, setScope] = useState<ExportScope>("all");
  const [format, setFormat] = useState<ExportFormat>("markdown_json");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const live = useRef(true);
  const epoch = useRef(stateEpoch());
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const mine = () => live.current && epoch.current === stateEpoch();

  const load = async (quiet = false) => {
    if (!quiet) setView({ s: "loading" });
    try {
      const list = await readExports();
      if (mine()) setView({ s: "ready", list });
    } catch {
      if (mine()) setView((v) => (quiet && v.s === "ready" ? v : { s: "failed" })); // a failed refresh keeps what the page showed
    }
  };
  useEffect(() => { void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [tries]);

  // while an export is being made, look again every few seconds; stop when none is
  const waiting = view.s === "ready" && view.list.some(pending);
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(() => { void load(true); }, POLL_MS);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting]);

  const make = async () => {
    if (busy) return;
    setBusy(true); setNote(null);
    const r = await makeExport(scope, format);
    if (!mine()) return;
    setBusy(false);
    if (r.kind === "busy") setNote("An export of yours is already being made. It will appear below when it is ready.");
    else if (r.kind === "failed") setNote("The export could not be started just now. Try again.");
    await load(true);
  };

  if (view.s === "loading") return <section className="yourdata card" data-testid="yourdata" data-ready="false"><p className="meta" role="status">Reading your exports.</p></section>;
  if (view.s === "failed") {
    return (
      <section className="yourdata card" data-testid="yourdata" data-ready="false">
        <p className="err" role="alert" data-testid="yourdata-error">Your exports could not be read. <button type="button" onClick={() => setTries((n) => n + 1)} data-testid="yourdata-retry">Try again</button></p>
      </section>
    );
  }
  const row = (e: ExportEntry) => (
    <li key={e.id} className="yd-row" data-testid="export-row" data-export-id={e.id} data-state={e.state}>
      <div className="yd-main">
        <span className="yd-what">{SCOPE_WORD[e.scope] ?? e.scope}, {FORMAT_WORD[e.format] ?? e.format}</span>
        <span className="pill" data-testid="export-state">{STATE_WORD[e.state] ?? e.state}</span>
      </div>
      <p className="meta yd-when">Asked {day(e.createdAt)}{e.state === "ready" && e.expiresAt ? `. Kept until ${day(e.expiresAt)}, then deleted.` : ""}</p>
      {e.state === "failed" && e.problem && <p className="err" data-testid="export-problem">{e.problem}</p>}
      {e.state === "ready" && (
        <div className="yd-actions">
          <a className="btn sm" href={fileUrl(e.id)} download data-testid="export-download">Download ({size(e.sizeBytes)})</a>
        </div>
      )}
    </li>
  );

  return (
    <section className="yourdata" data-testid="yourdata" data-ready="true" aria-label="Your data">
      <p className="meta">An export is a zip of your own data. Only you can download it, it is deleted after a few days, and you get a notification when it is ready. Nothing in it is sent to a model.</p>
      {note && <p className="note" role="status" data-testid="yourdata-note">{note}</p>}
      <section className="card" aria-labelledby="h-incl" data-testid="yourdata-includes">
        <h2 id="h-incl">What an export includes</h2>
        <ul className="yd-incl">{INCLUDED.map((x) => <li key={x}>{x}</li>)}</ul>
        <p className="meta" data-testid="yourdata-more">This is not everything of yours yet. More kinds of your data (such as personal thoughts, podcasts, research runs, flags and upload history) will be added in a later update; until then an export does not hold them.</p>
      </section>

      <section className="card" aria-labelledby="h-make" data-testid="yourdata-make">
        <h2 id="h-make">Make an export</h2>
        <fieldset className="yd-group" data-testid="yourdata-scope">
          <legend>What to include</legend>
          {SCOPES.map((s) => (
            <label key={s.key} className="yd-choice">
              <input type="radio" name="scope" value={s.key} checked={scope === s.key} onChange={() => setScope(s.key)} disabled={busy} />
              <span><strong>{s.label}</strong><span className="meta yd-help">{s.help}</span></span>
            </label>
          ))}
        </fieldset>
        <fieldset className="yd-group" data-testid="yourdata-format">
          <legend>What it is made of</legend>
          {FORMATS.map((f) => (
            <label key={f.key} className="yd-choice">
              <input type="radio" name="format" value={f.key} checked={format === f.key} onChange={() => setFormat(f.key)} disabled={busy} />
              <span><strong>{f.label}</strong><span className="meta yd-help">{f.help}</span></span>
            </label>
          ))}
        </fieldset>
        <div className="yd-actions">
          <button type="button" className="btn" disabled={busy || waiting} data-testid="yourdata-make-btn" onClick={() => void make()}>Make my export</button>
          {waiting && <span className="meta" role="status" data-testid="yourdata-waiting">An export is being made.</span>}
        </div>
      </section>

      <section className="card" aria-labelledby="h-list" data-testid="yourdata-list">
        <h2 id="h-list">Your exports</h2>
        {view.list.length === 0
          ? <p className="empty" data-testid="yourdata-empty">You have not made an export yet.</p>
          : <ul className="yd-list">{view.list.map(row)}</ul>}
      </section>
    </section>
  );
}
