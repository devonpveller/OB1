// The Details tab of the document screen (rwr-doc-details-export): facts about this document at a glance, every row a way to the tab
// that holds the thing. Every number comes from a read that already exists (details-data.ts), so it is the number the linked tab shows:
//   - Sources: the References tab's rows (cited in the text, and attached without being cited);
//   - Gaps: the Coverage tab's own list (open, being researched, covered);
//   - Versions: the History tab's list (and whether the box holds text that is not a version yet);
//   - Words and Sections: the text in the box now.
// A number that could not be read is not shown (the row says so); a read that failed never shows a zero in its place. Nothing is kept in
// the browser; the tab is keyed by the person and the document, so another person starts from nothing.
import { useCallback, useEffect, useRef, useState } from "react";
import { folderOf, readFacts, sectionCount, wordCount, type Facts } from "./details-data";
import { stateEpoch } from "../../lib/state";
import type { CoverageState } from "./CoverageTab";
import type { TabId } from "./InThisDoc";
import "./details-export.css";

export type DetailsProps = {
  path: string;
  subject: string;
  getBody: () => string;          // the text in the box now
  cov: CoverageState;             // the Coverage tab's state (its counts are the gaps shown here)
  pending?: number | null;        // the open changes waiting in History (null: not known)
  go: (tab: TabId) => void;
};

export function DetailsTab(props: DetailsProps) {
  return <DetailsBody key={props.subject + "|" + props.path} {...props} />;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function Row({ id, label, value, detail, to, link, go }: { id: string; label: string; value: string | null; detail?: string; to?: TabId; link?: string; go: (t: TabId) => void }) {
  return (
    <li className="dtl-row" data-testid={`dtl-${id}`}>
      <span className="dtl-what">
        <span>{label}</span>
        {detail && <span className="meta">{detail}</span>}
      </span>
      <span className="dtl-what" style={{ alignItems: "flex-end" }}>
        <span className="dtl-num" data-testid={`dtl-${id}-n`}>{value ?? "not known"}</span>
        {to && link && <button type="button" className="btn sm link" data-testid={`dtl-${id}-go`} onClick={() => go(to)}>{link}</button>}
      </span>
    </li>
  );
}

function DetailsBody({ path, getBody, cov, pending = null, go }: DetailsProps) {
  const [facts, setFacts] = useState<Facts | "loading" | "failed">("loading");
  const [text, setText] = useState(() => getBody());
  const alive = useRef(true);
  const gen = useRef(0);
  const epoch0 = useRef(stateEpoch()); // a change of person bumps it: what is read for the previous person is dropped, not shown
  const load = useCallback(async () => {
    const mine = ++gen.current;
    setText(getBody());
    try {
      const f = await readFacts(path);
      if (alive.current && mine === gen.current && epoch0.current === stateEpoch()) setFacts(f.sources || f.versions ? f : "failed");
    } catch {
      if (alive.current && mine === gen.current) setFacts("failed");
    }
  }, [path, getBody]);
  useEffect(() => { alive.current = true; void load(); return () => { alive.current = false; gen.current++; }; }, [load]);

  const f = typeof facts === "object" ? facts : null;
  const list = cov.read.s === "ready" && !cov.read.stale ? cov.read.list : null;
  const folder = folderOf(path);
  return (
    <div className="dtl" data-testid="details">
      {facts === "failed" && (
        <p className="docs-err" role="alert" data-testid="dtl-failed">Could not read the details of this document. <button type="button" className="btn sm" onClick={() => void load()}>Try again</button></p>
      )}
      <ul className="dtl-list">
        <Row go={go} id="sources" label="Sources" value={f?.sources ? String(f.sources.total) : null} to="references" link="Open References"
          detail={f?.sources ? `${f.sources.cited} cited in the text, ${f.sources.attached} attached` : facts === "loading" ? "Reading..." : "The sources could not be read."} />
        <Row go={go} id="gaps" label="Open gaps" value={list ? String(list.counts.open) : null} to="coverage" link="Open Coverage"
          detail={list ? `${list.counts.researching} being researched, ${list.counts.covered} covered` : cov.read.s === "loading" ? "Reading..." : "The gaps could not be read."} />
        <Row go={go} id="changes" label="Changes waiting" value={pending == null ? null : String(pending)} to="history" link="Open History"
          detail={pending == null ? "Not known." : pending ? "Proposed changes you have not decided on." : "Nothing is waiting."} />
        <Row go={go} id="versions" label="Versions" value={f?.versions ? String(f.versions.total) : null} to="history" link="Open History"
          detail={f?.versions ? (f.versions.unsaved ? "The newest text is not saved as a version yet." : f.versions.current ? `The newest is v${f.versions.current}.` : "None saved yet.") : facts === "loading" ? "Reading..." : "The versions could not be read."} />
        <Row go={go} id="words" label="Words" value={String(wordCount(text))} detail="In the text, without the headings' marks or the citations." />
        <Row go={go} id="sections" label="Sections" value={String(sectionCount(text))} detail={plural(sectionCount(text), "heading", "headings")} />
        <Row go={go} id="folder" label="Folder" value={folder || "none"} />
      </ul>
      <p><button type="button" className="btn sm" data-testid="dtl-refresh" onClick={() => void load()}>Read again</button></p>
    </div>
  );
}
