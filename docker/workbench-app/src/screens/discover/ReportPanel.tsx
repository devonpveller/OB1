// The card of a report picked in the Discover picture (rwr-report-nodes; canvas Library.dc.html, the report panel): the run's question (the
// server sends it only for the caller's own run or private report), the date and counts, what it started from, and "Open the report". The
// report page is not built (rwr-report-page needs the server read rw-report-reads), so that button is disabled and says so.
// A report the server answers 404 for is not this person's to see any more: the card says nothing about it and tells the screen (onGone).
import { useEffect, useRef, useState } from "react";
import { stateEpoch } from "../../lib/state";
import { whyFailed } from "./discover-data";
import { countWords, readReportCard, reportDate, reportTitle, startedWords, type ReportCard, type ReportRef } from "./report-data";

type Got = { s: "loading" } | { s: "failed"; why: string } | { s: "ready"; v: ReportCard };

export const OPEN_WHY = "Reading a report here is not built yet. It comes with the report page (rwr-report-page), which needs the server read rw-report-reads.";

export function ReportPanel({ report, onClose, onGone }: { report: ReportRef; onClose: () => void; onGone: (id: string) => void }) {
  const [got, setGot] = useState<Got>({ s: "loading" });
  const [tick, setTick] = useState(0);
  const [open, setOpen] = useState(false);
  const head = useRef<HTMLHeadingElement>(null);
  const gone = useRef(onGone);
  gone.current = onGone;
  useEffect(() => { head.current?.focus(); }, []); // the card opens below the picture: go to it
  useEffect(() => {
    const ctl = new AbortController();
    const epoch = stateEpoch();
    const still = () => !ctl.signal.aborted && epoch === stateEpoch();
    setGot({ s: "loading" });
    readReportCard(report.id, ctl.signal).then(
      (v) => { if (!still()) return; if (v) setGot({ s: "ready", v }); else gone.current(report.id); },
      (e) => { if (still()) setGot({ s: "failed", why: whyFailed(e, "the report") }); },
    );
    return () => ctl.abort();
  }, [report.id, tick]);
  const card = got.s === "ready" ? got.v : null;
  return (
    <section className="dv-rcard" aria-labelledby="h-dv-report" data-testid="dv-report" data-id={report.id} onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); onClose(); } }}>
      <span className="dv-rlab">Report</span>
      <h4 id="h-dv-report" className="dv-rtitle" tabIndex={-1} ref={head} data-testid="dv-report-title">{reportTitle(card ? card.title : report.title)}</h4>
      {got.s === "loading" && <p className="meta" role="status" data-testid="dv-report-wait">Reading the report.</p>}
      {got.s === "failed" && (
        <div className="err" role="alert" data-testid="dv-report-error">
          <p>This report's card could not be read just now. Nothing was changed, and you can try again.{" "}
            {/* Retry leaves the alert: the card's heading takes the focus, so it is not lost */}
            <button type="button" data-testid="dv-report-retry" onClick={() => { head.current?.focus(); setTick((n) => n + 1); }}>Retry</button>{" "}
            <button type="button" aria-expanded={open} data-testid="dv-report-details" onClick={() => setOpen((o) => !o)}>{open ? "Hide details" : "Show details"}</button>
          </p>
          {open && <p className="meta" data-testid="dv-report-why">{got.why}</p>}
        </div>
      )}
      {card && (
        <div className="dv-rbox" data-testid="dv-report-box">
          {card.question && <><span className="meta">Run question</span><p className="dv-rq" data-testid="dv-report-question">{card.question}</p></>}
          <span className="meta" data-testid="dv-report-counts">{reportDate(card.date)} · {countWords(card.sources, card.claims)}</span>
          {card.startedFrom && <span className="meta" data-testid="dv-report-started">{startedWords(card.startedFrom)}</span>}
          <button type="button" className="btn sm" disabled aria-describedby="dv-report-openwhy" data-testid="dv-report-open">Open the report</button>
          <p className="meta" id="dv-report-openwhy" data-testid="dv-report-openwhy">{OPEN_WHY}</p>
        </div>
      )}
      <button type="button" className="dv-rclose" data-testid="dv-report-close" onClick={onClose}>Close the card</button>
    </section>
  );
}
