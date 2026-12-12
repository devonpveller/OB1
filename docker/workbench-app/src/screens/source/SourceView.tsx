// The one-source screen (rwr-source): what the Library's source tab shows. A source is read from the saved copy, with its claims
// underlined where their own words are found; the person cites exactly the part they mean (a section's opening sentence, a selected
// part, or a claim's own words); and sees where the source is used, what sits next to it and which topics it belongs to.
//
// Who may see what (the server decides; this page only reads what it is given):
//  - the reader answers ONE 404 for a source that is missing, erased, held, or another person's private one, so the page says one
//    thing for all of them (the Library's "not available to you" sentence, or "erased" when the shared states say so).
//  - a PRIVATE source (the owner's own) is read by the reader alone: nothing else is asked about it, and the page offers nothing that
//    would take it elsewhere - no cite, no second-source search, no share.
//  - a hidden or cut-loose source shows its state and the reason, never its text, title or claims.
//  - "used in" is the caller's own documents, as the server answers it.
// Nothing here is stored in the browser, put in the page title, or sent to a model. Everything is keyed by the person (the Library is
// drawn per subject) and a late answer for an earlier person or source is dropped.
import { topicId } from "../../lib/attention";
import { useTrackMinutes, useTrackOpen } from "../../lib/use-attention";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link } from "../../shell/Link";
import { stateEpoch } from "../../lib/state";
import { readQuality } from "../document-editor/refs-data";
import {
  readHead, readNear, readReader, readSourceText, readUsedIn, USED_IN_SHOWN,
  type Head, type Near, type Reader, type UsedIn,
} from "./source-data";
import {
  credibilityOf, currencyOf, edgeWords, occurrences, overlapLen, pieces, sectionCites, selectionCite, validSpan,
  type ReaderChunk, type ReaderClaim,
} from "./source-model";
import { startResearchBuilt } from "../../lib/features";
import "./source.css";

export type CiteItem = { kind: "source"; id: string; section?: string; quote?: string };
export type Seen = { title: string; isPrivate: boolean; state: string } | null;
type Load<T> = { s: "loading" } | { s: "failed" } | { s: "ready"; v: T };
type Quality = { value: number | null; family: string; reason: string };

const SHOWN = new Set(["active", "current", "redaction"]); // the states whose text is shown
const STATE_LINE: Record<string, string> = {
  suppressed: "This source is hidden. Its title and text are not shown here.",
  unlinked: "This source was cut loose from the library. Its title and text are not shown here.",
};
const webUrl = (u: string | null): string | null => (u && /^https?:\/\/[^\s]+$/i.test(u) ? u : null);
const host = (u: string | null): string | null => { try { return u ? new URL(u).host : null; } catch { return null; } };
const clip = (t: string, n = 140) => (t.length > n ? t.slice(0, n - 1) + "…" : t);

// a hook for one independent read: its own loading / failed / ready, a Try again, and an answer for an earlier person or an
// earlier source is dropped
function useRead<T>(key: string, enabled: boolean, read: () => Promise<T>) {
  const [st, setSt] = useState<Load<T>>({ s: "loading" });
  const [tries, setTries] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    const epoch = stateEpoch();
    setSt({ s: "loading" });
    read().then(
      (v) => { if (live && epoch === stateEpoch()) setSt({ s: "ready", v }); },
      () => { if (live && epoch === stateEpoch()) setSt({ s: "failed" }); },
    );
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, enabled, tries]);
  return [st, () => setTries((n) => n + 1)] as const;
}

type Props = {
  id: string;
  opened: { key: string; label: string };
  missingText: string; // what the Library says when the source is not there for this person
  citeNote: string | null; // the outcome of the last cite, in words (the Library runs the add)
  adding: boolean;
  actions: ReactNode; // the Library's own buttons (Add to references, Close this tab)
  onCite: (items: CiteItem[]) => void;
  onSeen: (seen: Seen) => void;
};

export function SourceView(p: Props) {
  const { id, onSeen } = p;
  const [rd, retry] = useRead<Reader | null>(id, true, () => readReader(id));
  const reader = rd.s === "ready" ? rd.v : null;
  const shown = !!reader && SHOWN.has(reader.state);
  const isPrivate = !!reader?.isPrivate;
  const settled = rd.s !== "loading";

  // the Library remembers the title (in memory only) for a source that is shown, and learns whether it is private. Only from an ANSWER
  // (V6 landing fix 2, integration review F1): while the reader loads, or after it failed, nothing is reported, so the Library cannot take
  // "not reported yet" for "not private" (it offers the Save buttons only once it has heard)
  useEffect(() => {
    if (rd.s !== "ready") return;
    if (!reader) onSeen(null);
    else if (shown) onSeen({ title: reader.title, isPrivate: reader.isPrivate, state: reader.state });
    else onSeen(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reader, shown, rd.s]);

  const [head] = useRead<Head | null>(id, shown && !isPrivate, () => readHead(id));
  const [qual] = useRead<Quality | null>(id, shown && !isPrivate, () => readQuality(id).catch((e) => { if ((e as { status?: number })?.status === 404) return null; throw e; }));
  const [text, retryText] = useRead<string | null>(id, shown && !isPrivate, () => readSourceText(id));
  const [used, retryUsed] = useRead<{ total: number; docs: UsedIn[] }>(id, shown && !isPrivate, () => readUsedIn(id));
  const [near, retryNear] = useRead<Near>(id, shown && !isPrivate, () => readNear(id));

  const [claimId, setClaimId] = useState<string | null>(null);
  useEffect(() => { setClaimId(null); }, [id]);

  const chunks = reader?.chunks ?? [];
  const allClaims = useMemo(() => (reader ? [...reader.chunks.flatMap((c) => c.claims), ...reader.unplaced] : []), [reader]);
  const open = allClaims.find((c) => c.claimId === claimId) ?? null;
  const openChunk = open ? chunks.find((c) => c.claims.some((x) => x.claimId === open.claimId)) ?? null : null;
  const cite = !isPrivate && shown;
  // attention (opaque ids only): the source counts as opened once it is shown, minutes while it stays open and visible; a claim opened in it too
  const sourceTopic = shown ? topicId("source", id) : null;
  useTrackOpen(sourceTopic);
  useTrackMinutes(sourceTopic);
  useTrackOpen(open ? topicId("claim", open.claimId) : null); // a private source is not cited in a document; a hidden one is not shown

  return (
    <div className="source" data-testid="source" data-ready={settled ? "true" : "false"} data-state={reader ? reader.state : rd.s === "ready" ? "missing" : rd.s} aria-busy={!settled}>
      {rd.s === "loading" && <p className="meta" role="status">Reading the source.</p>}
      {rd.s === "failed" && (
        <p className="err" role="alert" data-testid="source-failed">The source could not be read. <button type="button" onClick={retry}>Try again</button></p>
      )}
      {settled && rd.s === "ready" && !reader && <p data-testid="source-missing">{p.missingText}</p>}

      {reader && !shown && (
        <div className="state-box" role="status" data-testid="source-state" data-state={reader.state}>
          <p>{STATE_LINE[reader.state] ?? `This source is in a state this page does not know (${reader.state}). Its text is not shown.`}</p>
          <p className="reason" data-testid="source-reason">{reader.reason ? `Reason: ${reader.reason}` : "No reason was recorded."}</p>
        </div>
      )}

      {reader && shown && (
        <>
          {(() => {
            const cred = credibilityOf(qual.s === "ready" ? qual.v : null, { isPrivate, loading: qual.s === "loading", failed: qual.s === "failed" });
            const cur = currencyOf(reader.state, reader.reason);
            return (
              <div className="badges-box">
                <div className="badges" data-testid="source-badges">
                  <span className="pill" data-testid="badge-credibility" title={cred.why}>Credibility: {cred.label}</span>
                  <span className="pill" data-testid="badge-currency" title={cur.why}>Currency: {cur.label}</span>
                  
                </div>
                <p className="meta" data-testid="badges-note">
                  Credibility is about the source ({cred.why.replace(/\.$/, "")}). Currency is whether what it says still stands: {cur.label}. {cur.why} A newer finding never lowers credibility.
                </p>
              </div>
            );
          })()}
          <dl className="head" data-testid="source-head">
            <div><dt>Kind</dt><dd data-testid="head-kind">{isPrivate ? "Source (private: yours alone)" : "Source"}</dd></div>
            <div><dt>Type</dt><dd data-testid="head-type">{isPrivate ? "Not recorded" : head.s === "ready" && head.v ? [head.v.type, head.v.family].filter(Boolean).join(", ") || "Not recorded" : head.s === "failed" ? "Could not be read" : "Reading"}</dd></div>
            <div><dt>Byline</dt><dd data-testid="head-byline">{isPrivate ? host(reader.url) ?? "Not recorded" : head.s === "ready" && head.v?.domain ? head.v.domain : "Not recorded"}</dd></div>
            <div><dt>Origin</dt><dd data-testid="head-origin">{host(reader.url) ?? (head.s === "ready" && head.v?.domain) ?? "Not recorded"}{head.s === "ready" && head.v?.added ? `, added ${head.v.added.slice(0, 10)}` : ""}</dd></div>
            <div><dt>Opened from</dt><dd data-testid="head-opened">{p.opened.label}</dd></div>
          </dl>
          {reader.state === "redaction" && (
            <p className="note" role="status" data-testid="source-state" data-state="redaction">
              A retraction is staged for this source: it is removed at the next compile. Its text is shown until then.{reader.reason ? ` ${reader.reason}.` : ""}
            </p>
          )}
          {isPrivate && (
            <p className="meta" data-testid="private-note">
              <span className="pill priv-marker" data-testid="source-private-marker">Private: only me</span>{" "}
              This source is yours alone. It is not in the shared library, so it is not cited, shared or connected to anything, and nobody else can open it.
            </p>
          )}
        </>
      )}

      <div className="item-actions" data-testid="source-actions">
        {p.actions}
        {reader && shown && (webUrl(reader.url)
          ? <a className="btn" href={webUrl(reader.url)!} target="_blank" rel="noopener noreferrer" data-testid="act-original">Open the original</a>
          : <span className="meta" data-testid="no-original">{reader.url ? "The original's address is not a web address, so it is not offered as a link." : "No original address is recorded."}</span>)}
        {cite && startResearchBuilt && (
          <Link to={`/research/start?source=${encodeURIComponent(id)}`} className="btn" data-testid="act-second">Find a second source</Link>
        )}
      </div>
      {p.citeNote && <p className="note" role="status" data-testid="source-cite-note">{p.citeNote}</p>}

      {reader && shown && (
        <div className="body">
          <section className="reader-col" aria-label="The text" data-testid="reader">
            <h3 className="sec">The text</h3>
            {chunks.length === 0 && <p className="meta" data-testid="reader-empty">This source has no saved text to read.</p>}
            <p className="meta underline-legend" data-testid="underline-legend"><span className="sr-claim sr-sample" aria-hidden="true">dotted underline</span> = a claim the library pulled out of this text; click it.</p>
            <ClaimsNote reader={reader} />
            {chunks.map((c, i) => (
              <Chunk key={c.idx} chunk={c} ov={i > 0 ? overlapLen(chunks[i - 1].content, c.content) : 0} onOpen={setClaimId} />
            ))}
            {reader.unplaced.length > 0 && (
              <div className="unplaced" data-testid="unplaced">
                <h4>Claims not found in this text</h4>
                <ul>
                  {reader.unplaced.map((c) => (
                    <li key={c.claimId}><button type="button" className="linkish" data-testid="unplaced-claim" data-claim-id={c.claimId} onClick={() => setClaimId(c.claimId)}>{clip(c.text)}</button></li>
                  ))}
                </ul>
              </div>
            )}
          </section>

          <div className="side" role="group" aria-label="Around the source">
            {cite && <CitePanel reader={reader} text={text} retryText={retryText} adding={p.adding} onCite={p.onCite} />}
            {open && <ClaimView claim={open} chunk={openChunk} reader={reader} text={text} cite={cite} adding={p.adding} onCite={p.onCite} onClose={() => setClaimId(null)} />}
            {!isPrivate && (
              <>
                <Panel title="Used in" testid="used-in" st={used} retry={retryUsed}>
                  {(v) => (
                    <>
                      <p className="meta" data-testid="used-in-count">{v.total === 0 ? "None of your documents use this source yet." : `${v.total} of your ${v.total === 1 ? "document uses" : "documents use"} this source.`}</p>
                      <ul>{v.docs.map((d) => (
                        <li key={d.path}>{d.href ? <Link to={d.href}>{d.title || "Untitled document"}</Link> : <span>{d.title || "Untitled document"}</span>}</li>
                      ))}</ul>
                      {v.total > USED_IN_SHOWN && <p className="meta">and {v.total - USED_IN_SHOWN} more</p>}
                    </>
                  )}
                </Panel>
                <Panel title="Connections" testid="connections" st={near} retry={retryNear}>
                  {(v) => (
                    <>
                      <p className="meta" data-testid="connections-count">{v.sources.length === 0 ? "No other source is connected to this one." : `${v.sources.length}${v.truncated ? "+" : ""} ${v.sources.length === 1 ? "connection" : "connections"}`}</p>
                      <ul>{v.sources.map((n) => (
                        <li key={n.id} data-testid="connection" data-state={n.state}>
                          <Link to={`/library?source=${encodeURIComponent(n.id)}&from=source`}>{connLabel(n)}</Link>
                        </li>
                      ))}</ul>
                    </>
                  )}
                </Panel>
                <Panel title="Topics" testid="topics" st={near} retry={retryNear}>
                  {(v) => (v.topics.length === 0 ? <p className="meta">No topic found for this source.</p> : <ul>{v.topics.map((t) => <li key={t} data-testid="topic">{t}</li>)}</ul>)}
                </Panel>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

const connLabel = (n: { id: string; title: string | null; state: string }) =>
  n.title ?? (n.state === "suppressed" ? "Hidden source" : n.state === "unlinked" ? "Cut-loose source" : "A source that is no longer available") + ` (${n.id.slice(0, 8)})`;

function Panel<T>({ title, testid, st, retry, children }: { title: string; testid: string; st: Load<T>; retry: () => void; children: (v: T) => ReactNode }) {
  return (
    <section className="panel" data-testid={testid} data-ready={st.s === "loading" ? "false" : "true"} aria-label={title}>
      <h3 className="sec">{title}</h3>
      {st.s === "loading" && <p className="meta" role="status">Reading.</p>}
      {st.s === "failed" && <p className="err" role="alert">Could not be read. <button type="button" onClick={retry}>Try again</button></p>}
      {st.s === "ready" && children(st.v)}
    </section>
  );
}

// how the claims were placed: said in words, so a person knows what an underline means here
function ClaimsNote({ reader }: { reader: Reader }) {
  const placed = reader.chunks.flatMap((c) => c.claims.map((x) => ({ x, len: c.content.length })));
  const spans = placed.filter((c) => validSpan(c.x.span, c.len)).length;
  const marks = placed.length - spans;
  const total = placed.length + reader.unplaced.length;
  return (
    <>
      <p className="meta" data-testid="claims-count">{total} {total === 1 ? "claim" : "claims"} drawn from this source.</p>
      <p className="meta" data-testid="underline-note">
        {total === 0 ? "No claim is drawn from this source." : `${spans} underlined where its own words are found in the text, ${marks} marked on the part it belongs to (its words are not found word for word), ${reader.unplaced.length} not found in the text.`}
      </p>
    </>
  );
}

function Chunk({ chunk, ov, onOpen }: { chunk: ReaderChunk; ov: number; onOpen: (id: string) => void }) {
  const ps = useMemo(() => pieces(chunk.content, chunk.claims, ov), [chunk, ov]);
  const mark = chunk.claims.filter((c) => !validSpan(c.span, chunk.content.length)); // no clean span: marked on the chunk instead
  return (
    <div className="chunk" data-testid="chunk" data-idx={chunk.idx} data-section={chunk.section ?? ""}>
      <p className="meta chunk-head">Part {chunk.idx + 1}{chunk.section ? `: ${chunk.section}` : ""}</p>
      <p className="sr-text" data-chunk-text data-idx={chunk.idx}>
        {ps.map((x, i) => {
          const cls = x.dim ? "sr-dim" : undefined;
          if (x.claims.length === 0) return <span key={i} className={cls}>{x.text}</span>;
          return (
            <mark key={i} className={"sr-claim" + (x.dim ? " sr-dim" : "")} data-testid="underline" data-claims={x.claims.join(" ")} role="button" tabIndex={0}
              aria-label={`Open the claim: ${clip(chunk.claims.find((c) => c.claimId === x.claims[0])?.text ?? "", 100)}`}
              onClick={() => onOpen(x.claims[0])} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onOpen(x.claims[0]); } }}>{x.text}</mark>
          );
        })}
      </p>
      {ov > 0 && <p className="meta sr-shared">The dim words at the start repeat the end of the part above.</p>}
      {mark.length > 0 && (
        <ul className="chunk-claims">
          {mark.map((c) => (
            <li key={c.claimId}><button type="button" className="linkish" data-testid="chunk-mark" data-claim-id={c.claimId} onClick={() => onOpen(c.claimId)}>Claim in this part: {clip(c.text, 120)}</button></li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ── sections, and a selected part ──
type Sel = { k: "none" } | { k: "ok"; quote: string; idx: number } | { k: "across" } | { k: "bad"; why: string };

function CitePanel({ reader, text, retryText, adding, onCite }: { reader: Reader; text: Load<string | null>; retryText: () => void; adding: boolean; onCite: (items: CiteItem[]) => void }) {
  const [sel, setSel] = useState<Sel>({ k: "none" });
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const on = () => {
      const s = window.getSelection();
      if (!s || s.rangeCount === 0 || s.isCollapsed) { setSel({ k: "none" }); return; }
      const hostOf = (n: Node | null) => ((n && (n.nodeType === 3 ? n.parentElement : (n as Element))) as Element | null)?.closest?.("[data-chunk-text]") ?? null;
      const a = hostOf(s.anchorNode), f = hostOf(s.focusNode);
      if (!a && !f) { setSel({ k: "none" }); return; } // a selection somewhere else on the page is not ours
      if (!a || !f || a !== f) { setSel({ k: "across" }); return; }
      const r = selectionCite(s.toString());
      setSel(r.ok ? { k: "ok", quote: r.quote, idx: Number(a.getAttribute("data-idx")) } : { k: "bad", why: r.why });
    };
    document.addEventListener("selectionchange", on);
    return () => document.removeEventListener("selectionchange", on);
  }, []);
  const sections = reader.sections;
  const src = text.s === "ready" ? text.v : null;
  // every cite is cut from the source's own text and sections are told apart by POSITION (two sections can share a name)
  const secCites = useMemo(() => (src === null ? null : sectionCites(src, sections)), [src, sections]);
  const selOcc = sel.k === "ok" && src !== null ? occurrences(src, sel.quote) : null;
  const citeSel = () => {
    if (sel.k !== "ok") return;
    const chunk = reader.chunks.find((c) => c.idx === sel.idx);
    onCite([{ kind: "source", id: reader.id, section: chunk?.section ?? "", quote: sel.quote }]);
    setSel({ k: "none" });
    window.getSelection()?.removeAllRanges();
  };
  return (
    <section className="panel" aria-label="Cite exactly the part you mean" data-testid="cite-panel">
      <h3 className="sec">Cite exactly the part you mean</h3>
      <div ref={bar} className="selbar" data-testid="sel-bar" aria-live="polite">
        {sel.k === "ok" && (
          <div data-testid="sel-cite">
            <p className="meta">Cite the selected part:</p>
            <blockquote className="quote" data-testid="sel-words">{sel.quote}</blockquote>
            {src === null && text.s === "loading" && <p className="meta" role="status" data-testid="sel-wait">Reading the source's text to check these words.</p>}
            {text.s === "failed" && <p className="err" role="alert" data-testid="sel-wait">The source's text could not be read, so these words cannot be checked. <button type="button" onClick={retryText}>Try again</button></p>}
            {text.s === "ready" && src === null && <p className="note" data-testid="sel-note">The source's text is not available, so nothing can be cited from it.</p>}
            {selOcc === 0 && <p className="note" data-testid="sel-note">These words are not found word for word in the source's text (a paragraph break or a line break may lie inside them), so they cannot be cited. Select a shorter part.</p>}
            {selOcc !== null && selOcc > 1 && <p className="note" data-testid="sel-dup">These words occur {selOcc} times in the source. The document pins the first one, which may not be the one you mean.</p>}
            {selOcc !== null && selOcc > 0 && <button type="button" data-testid="sel-cite-go" disabled={adding} onMouseDown={(e) => e.preventDefault()} onClick={citeSel}>Cite the selected part</button>}
          </div>
        )}
        {sel.k === "across" && <p className="note" data-testid="sel-note">That selection runs across more than one part of the text. Select within one part.</p>}
        {sel.k === "bad" && <p className="note" data-testid="sel-note">{sel.why}</p>}
        {sel.k === "none" && <p className="meta" data-testid="sel-help">Select words inside one part of the text to cite exactly those words. A selection across a paragraph break may be refused when it is placed.</p>}
      </div>
      {sections.length > 0 ? (
        <ul className="sections" data-testid="sections">
          {sections.map((s, i) => {
            const c = secCites ? secCites[i] : null;
            const occ = c && src !== null ? occurrences(src, c.quote) : 0;
            return (
              <li key={i} data-testid="section" data-section={s.name} data-level={Math.min(6, Math.max(1, s.level))}>
                <span className="sec-name">{s.name}</span>
                {c ? (
                  <>
                    <span className="meta sec-quote" data-testid="section-quote">Cites: {"“"}{c.quote}{"”"}</span>
                    {occ > 1 && <span className="meta" data-testid="section-dup">These words occur {occ} times in the source. The document pins the first one, which may not be this section.</span>}
                    <button type="button" data-testid="cite-section" disabled={adding} onClick={() => onCite([{ kind: "source", id: reader.id, section: c.section, quote: c.quote }])}>Cite this section</button>
                  </>
                ) : text.s === "loading" ? <span className="meta" data-testid="section-wait">Reading the text to cite from.</span>
                  : text.s === "failed" ? <span className="err" data-testid="section-wait">The text could not be read. <button type="button" onClick={retryText}>Try again</button></span>
                  : <span className="meta" data-testid="section-nocite">Select its words in the text to cite them.</span>}
              </li>
            );
          })}
        </ul>
      ) : <p className="meta" data-testid="no-sections">This text has no headings, so there are no sections. Select any part of it to cite.</p>}
    </section>
  );
}

// ── the claim view: "in its sources' own words" ──
function ClaimView({ claim, chunk, reader, text, cite, adding, onCite, onClose }: {
  claim: ReaderClaim; chunk: ReaderChunk | null; reader: Reader; text: Load<string | null>; cite: boolean; adding: boolean; onCite: (items: CiteItem[]) => void; onClose: () => void;
}) {
  const words = chunk && validSpan(claim.span, chunk.content.length) ? chunk.content.slice(claim.span.start, claim.span.end) : null;
  const checked = words ? selectionCite(words) : null;
  // the claim's words are cited as words only when they are found in the source's own text (a chunk's text is not always it)
  const occ = checked?.ok && text.s === "ready" && text.v !== null ? occurrences(text.v, checked.quote) : 0;
  const valid = occ > 0 && checked?.ok ? checked : null;
  const head = useRef<HTMLHeadingElement>(null);
  useEffect(() => { head.current?.focus(); }, [claim.claimId]);
  return (
    <section className="panel claim-view" aria-label="The claim" data-testid="claim-view" data-claim-id={claim.claimId}>
      <div className="claim-head">
        <h3 className="sec" tabIndex={-1} ref={head}>In its sources{"’"} own words</h3>
        <button type="button" data-testid="claim-close" onClick={onClose}>Close</button>
      </div>
      <p data-testid="claim-text">{claim.text}</p>
      <p className="meta" data-testid="claim-edge">{edgeWords(claim.edges)}{claim.tag ? `. ${claim.tag}` : ""}{claim.status && claim.status !== "active" ? `, ${claim.status}` : ""}.</p>
      <div data-testid="claim-words-box">
        {words !== null ? <blockquote className="quote" data-testid="claim-words">{words}</blockquote>
          : chunk ? <p className="meta" data-testid="claim-words">Its words are not found word for word in this text{claim.overlap !== null ? `: about ${Math.round(claim.overlap * 100)}% of them are in part ${chunk.idx + 1}` : ""}. That part is marked.</p>
          : <p className="meta" data-testid="claim-words">This claim could not be placed in the text, so no part of it is shown.</p>}
      </div>
      {cite && (
        <div className="claim-actions">
          {occ > 1 && <p className="note" data-testid="claim-dup">These words occur {occ} times in the source. The document pins the first one, which may not be the one you mean.</p>}
          {valid?.ok && <button type="button" data-testid="cite-claim-words" disabled={adding} onClick={() => onCite([{ kind: "source", id: reader.id, section: chunk?.section ?? "", quote: valid.quote }])}>Cite these words</button>}
          {!valid?.ok && <button type="button" data-testid="cite-claim-source" disabled={adding} onClick={() => onCite([{ kind: "source", id: reader.id }])}>Cite this source for it</button>}
        </div>
      )}
    </section>
  );
}
