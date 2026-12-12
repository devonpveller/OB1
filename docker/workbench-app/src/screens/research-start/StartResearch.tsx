// The Start research dialog (rwr-start-research, screen 4): opened from every "+ Start research" and from "Research
// this" on a document (/research/start, or /research/start?document=<opaque id>). The person writes the question, chooses
// what it attaches to (nothing, or one of their own documents - never an idea) and how deep, and SEES what would leave
// the workbench before pressing Start.
//
// The rules this screen keeps (each has a test):
//  - the preview is the back end's own (POST /workbench/research/preview), debounced as the question changes;
//  - Start is available only for a preview that matches what is on screen right now, and it sends the SAME body plus
//    approved_question = the text the preview showed (the server refuses with 409 rather than send a different one);
//  - it calls only the workbench's routes (lib/api.ts); nothing is stored (no storage, no URL beyond the document's
//    opaque id, no cache); a toast never carries a title; a different person on the page empties the dialog;
//  - a document that is not the person's own is the same one sentence as a missing one (the title is never learned).
import { attentionSubject, topicId, track } from "../../lib/attention";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { navigate } from "../../lib/router";
import { ApiError } from "../../lib/api";
import { resolveDocument } from "../../lib/state";
import { docHref, resolveRef } from "../documents/docs-data";
import { ForDocumentBar } from "../../shell/ForDocumentBar";
import { useToast } from "../../shell/Toast";
import { Link } from "../../shell/Link";
import { syncKeptSubject, useKeptQuery } from "../../lib/kept-query";
import { KeptField } from "../../components/kept/KeptBox";
import { Failure, type Fix } from "../research/Failure";
import { literalDetails, refusalDetails, statusDetails, type Details } from "../research/details";
import {
  DEPTHS, MAX_QUESTION, SOURCES, bodyOf, documentFromSearch, limitsText, needsAsk, previewResearch, readMyDocuments, readSourcesOptions,
  questionFromSource, readSourceForQuestion, readStartDefaults, refusalWords, sameBody, sourceFromSearch, sourcesText, startResearch, type Sources, type SourcesOptions,
  type DocChoice, type Depth, type PreviewOut, type StartBody,
} from "./start-data";
import "./start.css";

export { startResearchHref } from "./start-data";
export const PREVIEW_DEBOUNCE_MS = 400;

// Drawn for ONE known subject: under a key made of that subject and the address's query, so a different person on
// the page (the shell's periodic whoami read) or a different document in the address starts the dialog afresh -
// the question, the document and the preview of the previous person are dropped, with every request in flight.
export function StartResearch({ subject, whoAnswered, debounceMs = PREVIEW_DEBOUNCE_MS }: { subject: string | null; whoAnswered: boolean; debounceMs?: number }) {
  const last = useRef<string | null>(null);
  if (subject) last.current = subject;
  const known = subject ?? last.current;
  if (!known) {
    return (
      <div className="screen startres" data-testid="start-research-screen">
        <h1 className="sr-only">Start research</h1>
        {whoAnswered
          ? <p className="meta" data-testid="start-failed">Could not tell who you are, so nothing is shown. <button type="button" onClick={() => window.location.reload()}>Try again</button></p>
          : <p className="meta" role="status" data-testid="start-waiting">Checking who you are...</p>}
      </div>
    );
  }
  syncKeptSubject(known);
  const search = window.location.search;
  return <Dialog key={known + "|" + search} search={search} debounceMs={debounceMs} />;
}

type Prev = { body: StartBody; res: PreviewOut | null; failed: boolean; gone: boolean; status?: number } | null;
type DocState = "none" | "checking" | "gone" | "error";
type Note = { what: string; fix: Fix | null; next?: string; details: Details; retry?: () => void };

function Dialog({ search, debounceMs }: { search: string; debounceMs: number }) {
  const toast = useToast();
  const uid = useId();
  const fromRef = useMemo(() => documentFromSearch(search), [search]); // the document's opaque id, never its path
  const asked = useRef(fromRef); // a document named in the address: the dialog was opened for it
  const [attach, setAttach] = useState<"none" | "doc">(fromRef ? "doc" : "none");
  const [doc, setDoc] = useState<DocChoice | null>(null);
  const [docState, setDocState] = useState<DocState>(fromRef ? "checking" : "none");
  const [question, setQuestion] = useState("");
  // "Find a second source" (rwr-source): ?source=<id> prefills the question from an ACTIVE shared source's title, once, and never over
  // words the person has already typed. A source that cannot be read gives nothing and the note says so.
  const srcId = useMemo(() => sourceFromSearch(search), [search]);
  const [srcNote, setSrcNote] = useState<"none" | "checking" | "used" | "gone">(srcId ? "checking" : "none");
  const typed = useRef(false);
  const [depth, setDepth] = useState<Depth>("standard");
  const [askOver, setAskOver] = useState<number | null>(null); // the person's "ask me before a run reads more than this many pages"
  const depthTouched = useRef(false); // a depth the person chose is never replaced by the default that arrives late
  // rwr-research-sources: preset from the person's own default, per mount (never kept in the browser)
  const [sources, setSources] = useState<Sources>("credible");
  const [srcOpts, setSrcOpts] = useState<SourcesOptions | null>(null);
  const srcTouched = useRef(false);
  const [prev, setPrev] = useState<Prev>(null);
  const [starting, setStarting] = useState(false);
  const [note, setNote] = useState<Note | null>(null); // the last start's outcome, in words (what happened, whether the person can fix it, what next)
  const live = useRef(true);
  const qRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  useEffect(() => { qRef.current?.focus(); }, []);
  useEffect(() => {
    let on = true;
    readSourcesOptions().then((o) => { if (!on) return; setSrcOpts(o); if (!srcTouched.current || !o.community_allowed) setSources(o.sources_default); });
    return () => { on = false; };
  }, []);

  // the person's own defaults (this dialog is drawn for one subject: a different person remounts it, so a late answer for
  // the earlier one cannot land here)
  useEffect(() => {
    let on = true;
    readStartDefaults().then(
      (d) => { if (!on) return; if (d.depth && !depthTouched.current) setDepth(d.depth); setAskOver(d.askOver); },
      () => { /* no defaults: the dialog is as it always was */ },
    );
    return () => { on = false; };
  }, []);

  useEffect(() => {
    if (!srcId) return;
    let on = true;
    readSourceForQuestion(srcId).then(
      (title) => {
        if (!on) return;
        if (title && !typed.current) { setQuestion(questionFromSource(title)); setSrcNote("used"); } else setSrcNote(title ? "used" : "gone");
      },
      () => { if (on) setSrcNote("gone"); },
    );
    return () => { on = false; };
  }, [srcId]);

  // the prefilled document: read through the owner-scoped state and file routes. Not the person's own, trashed
  // and missing are one answer; the title is shown only when it is theirs and live.
  useEffect(() => {
    if (!fromRef) return;
    let on = true;
    // the id answers only for the person's own document (another person's, a deleted one and a made-up one are one 404)
    const find = async () => {
      try { return await resolveDocument((await resolveRef(fromRef)).path); }
      catch (e) { if (e instanceof ApiError && (e.status === 404 || e.status === 410)) return null; throw e; }
    };
    find().then(
      (d) => { if (!on) return; if (d) { setDoc({ path: d.id, title: d.title, ref: d.ref ?? fromRef }); setDocState("none"); } else { setAttach("none"); setDocState("gone"); } },
      () => { if (!on) return; setAttach("none"); setDocState("error"); },
    );
    return () => { on = false; };
  }, [fromRef]);

  const body = useMemo<StartBody | null>(() => {
    if (question.trim() === "") return null;
    if (attach === "doc") return doc ? bodyOf({ kind: "document", path: doc.path }, question, depth, sources) : null;
    return bodyOf({ kind: "none" }, question, depth, sources);
  }, [question, attach, doc, depth, sources]);
  const bodyKey = body ? JSON.stringify(body) : "";

  // the preview: after the person stops changing things (any change restarts the wait), one read; a late answer to
  // an earlier body is dropped
  useEffect(() => {
    setNote(null);
    if (!body) { setPrev(null); return; }
    let on = true;
    setPrev({ body, res: null, failed: false, gone: false });
    const h = setTimeout(() => {
      previewResearch(body).then(
        (res) => { if (on) setPrev({ body, res, failed: false, gone: false }); },
        (e) => { const status = (e as { status?: number })?.status; if (on) setPrev({ body, res: null, failed: true, gone: status === 404, status }); },
      );
    }, debounceMs);
    return () => { on = false; clearTimeout(h); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bodyKey, debounceMs]);

  const current = prev && body && sameBody(prev.body, body) ? prev : null;
  const ready = !!current?.res?.ok;
  const asks = ready && needsAsk(askOver, current?.res?.depth ?? null);
  const goBack = () => navigate(asked.current ? docHref(asked.current) : "/");

  async function refresh(b: StartBody) {
    try { const res = await previewResearch(b); if (live.current) setPrev({ body: b, res, failed: false, gone: false }); }
    catch { if (live.current) setPrev({ body: b, res: null, failed: true, gone: false }); }
  }

  const start = async () => {
    if (!body || !current?.res?.ok || !current.res.question || starting) return;
    setStarting(true); setNote(null);
    const as = attentionSubject();
    const out = await startResearch(body, current.res.question);
    if (out.kind === "started") track(topicId("run", out.jobId), "research", 1, as); // attention: the run's opaque id, never the question
    if (!live.current) return; // the page moved on (a different person, or left): nothing more happens
    setStarting(false);
    if (out.kind === "started") {
      toast({ message: "Research started." }); // never a title or the question: a toast outlives a change of person
      navigate("/research?run=" + encodeURIComponent(out.jobId));
    } else if (out.kind === "refused") {
      setPrev({ body, res: { ok: false, ...out.shown }, failed: false, gone: false });
    } else if (out.kind === "changed") {
      setNote({ what: "What would leave changed while you were looking. Nothing was started.", fix: { text: "Check the text below and press Start again." }, details: literalDetails("The server answered 409: the text it was asked to send is not the text the preview showed.") });
      setPrev({ body, res: null, failed: false, gone: false });
      void refresh(body);
    } else if (out.kind === "gone") setNote({ what: "That document is not available. Nothing was started.", fix: { text: "Choose another document, or research without one." }, details: literalDetails("The server answered 404.") });
    else if (out.kind === "unavailable") setNote({ what: "Research is not available right now. Nothing was started.", fix: null, next: "It usually passes: try again in a moment.", details: literalDetails("The server answered 503."), retry: () => void start() });
    else if (out.kind === "community_off") {
      setSources("credible"); setSrcOpts((o) => (o ? { ...o, community_allowed: false, reason: out.reason } : o));
      setNote({ what: out.reason + " Nothing was started.", fix: { text: "Credible only is chosen for you: press Start to carry on. An admin can switch community sources back on.", link: { to: "/settings?key=research.community_allowed", label: "Open the setting" } }, details: literalDetails("The server answered 403: community sources are switched off (research.community_allowed).") });
    }
    else setNote({ what: "Could not start the research. Nothing was started.", fix: null, next: "Try again; if it keeps failing, the details tell whoever looks after the workbench what happened.", details: literalDetails("The server did not accept the start."), retry: () => void start() });
  };

  return (
    <div className="screen startres" data-testid="start-research-screen" onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); goBack(); } }}>
      <div className="dlg" role="dialog" aria-labelledby={uid + "t"} data-testid="start-dialog">
        <div className="dlg-head">
          <h1 id={uid + "t"}>Start research</h1>
          <button type="button" className="dlg-x" aria-label="Close" onClick={goBack} data-testid="start-close">&times;</button>
        </div>

        {attach === "doc" && doc && (
          <ForDocumentBar title={doc.title} backTo={docHref(doc.ref)}>
            <span className="fordoc-note">The report and its sources will be attached to it.</span>
          </ForDocumentBar>
        )}
        {srcNote === "checking" && <p className="meta" role="status" data-testid="start-from-source">Opening the source...</p>}
        {srcNote === "used" && <p className="meta" role="status" data-testid="start-from-source">Started from the source you were reading. Change the question as you like: nothing is sent until you have seen what would leave.</p>}
        {srcNote === "gone" && <p className="note" role="status" data-testid="start-from-source">That source is not available, so nothing was prefilled.</p>}
        {docState === "checking" && <p className="meta" role="status" data-testid="doc-checking">Opening the document...</p>}
        {docState === "gone" && <p className="note" role="status" data-testid="doc-gone">That document is not available.</p>}
        {docState === "error" && <p className="note" role="alert" data-testid="doc-error">Could not open that document right now. You can still research without one.</p>}

        <div className="fld">
          <label className="lab" htmlFor={uid + "q"}>Your question</label>
          <textarea id={uid + "q"} ref={qRef} rows={3} maxLength={MAX_QUESTION} value={question} onChange={(e) => { typed.current = true; setQuestion(e.target.value); }}
            placeholder="What do you want to find out?" data-testid="start-question" />
        </div>

        <div className="fld" role="group" aria-labelledby={uid + "a"}>
          <span className="lab" id={uid + "a"}>Attach the results to</span>
          <div className="seg">
            <button type="button" className={"opt" + (attach === "none" ? " sel" : "")} aria-pressed={attach === "none"} data-testid="attach-none"
              onClick={() => setAttach("none")}><span>Nothing</span><span className="meta">a new report, in Research</span></button>
            <button type="button" className={"opt" + (attach === "doc" ? " sel" : "")} aria-pressed={attach === "doc"} data-testid="attach-doc"
              onClick={() => setAttach("doc")}><span>A document</span><span className="meta">{doc ? "one of your documents, chosen" : "choose one of yours"}</span></button>
          </div>
          <p className="meta" data-testid="idea-hint">To research an idea, open the idea and choose Work this idea.</p>
          {attach === "doc" && <DocFinder chosen={doc} onChoose={(d) => { setDoc(d); setDocState("none"); }} />}
        </div>

        <div className="fld" role="group" aria-labelledby={uid + "d"}>
          <span className="lab" id={uid + "d"}>How deep</span>
          <div className="seg">
            {DEPTHS.map((d) => (
              <button key={d.id} type="button" className={"opt" + (depth === d.id ? " sel" : "")} aria-pressed={depth === d.id} data-testid={"depth-" + d.id}
                onClick={() => { depthTouched.current = true; setDepth(d.id); }}><span>{d.label}</span><span className="meta">{d.blurb}</span></button>
            ))}
          </div>
        </div>

        <div className="fld" role="group" aria-labelledby={uid + "s"}>
          <span className="lab" id={uid + "s"}>Sources</span>
          <div className="seg">
            {SOURCES.map((s) => {
              const off = s.id === "community" && !(srcOpts?.community_allowed ?? false);
              return (
                <button key={s.id} type="button" className={"opt" + (sources === s.id ? " sel" : "")} aria-pressed={sources === s.id}
                  disabled={off} aria-describedby={off ? uid + "sr" : undefined} data-testid={"sources-" + s.id}
                  onClick={() => { srcTouched.current = true; setSources(s.id); }}><span>{s.label}</span><span className="meta">{s.blurb}</span></button>
              );
            })}
          </div>
          {srcOpts && !srcOpts.community_allowed && <p className="meta" id={uid + "sr"} data-testid="sources-off-reason">{srcOpts.reason}</p>}
        </div>

        <div className="leaves" data-testid="leaves" aria-live="polite">
          <span className="lab">What leaves the workbench</span>
          <Leaves body={body} current={current} onRetry={() => { if (body) { setPrev({ body, res: null, failed: false, gone: false }); void refresh(body); } }} />
          <span className="meta">Research gets only a cleaned question: the topic, the question and public links. Your document text, names and personal ids stay here. The report becomes shared knowledge; the link back to you stays private.</span>
        </div>

        {asks && current?.res?.depth && (
          <p className="note" role="status" data-testid="ask-first">
            This run may read up to {current.res.depth.max_fetch} pages, more than the {askOver} you asked to be asked about. Press Start anyway to go ahead.
          </p>
        )}
        {note && <Failure testid="start-note" what={note.what} fix={note.fix} next={note.next} onRetry={note.retry} details={note.details} />}
        <div className="dlg-foot">
          <span className="meta" data-testid="estimate">{DEPTHS.find((d) => d.id === depth)!.estimate}</span>
          <span className="dlg-actions">
            <button type="button" className="btn" onClick={goBack} data-testid="start-cancel">Cancel</button>
            <button type="button" className="btn pri" disabled={!ready || starting} onClick={() => void start()} data-testid="start-go">{starting ? "Starting..." : asks ? "Start anyway" : "Start"}</button>
          </span>
        </div>
      </div>
    </div>
  );
}

function Leaves({ body, current, onRetry }: { body: StartBody | null; current: Prev; onRetry: () => void }) {
  if (!body) return <span className="meta" data-testid="leaves-idle">Write a question to see exactly what would be sent.</span>;
  if (!current || (!current.res && !current.failed)) return <span className="meta" data-testid="leaves-loading">Checking what would be sent...</span>;
  if (current.failed) {
    return current.gone
      ? <Failure testid="leaves-failed" what="That document is not available. Nothing can be sent for it." fix={{ text: "Choose another document, or research without one." }} details={statusDetails(404)} />
      : <Failure testid="leaves-failed" what="Could not check what would be sent, so Start is off." fix={null} next="Start stays off until the check works. It usually passes: try again in a moment." onRetry={onRetry} details={statusDetails(current.status)} />;
  }
  const r = current.res!;
  if (!r.ok) {
    const w = refusalWords(r.refusal);
    return <Failure testid="leaves-refused" what={"Nothing was prepared to send. " + w.what} fix={{ text: w.fix }} onRetry={onRetry} details={refusalDetails(r.refusal)} />;
  }
  return (
    <span className="leaves-body" data-testid="leaves-ok">
      <span className="leaves-q" data-testid="leaves-question">&ldquo;{r.question}&rdquo;</span>
      {r.topic && <span className="meta" data-testid="leaves-topic">Topic: {r.topic}</span>}
      {r.links.length > 0 && (
        <span className="meta" data-testid="leaves-links">Public pages it will read: {r.links.map((l, i) => <code key={i} className="leaves-link">{l}</code>)}</span>
      )}
      {r.depth && <span className="meta" data-testid="leaves-limits">{limitsText(r.depth)}</span>}
      {r.sources && <span className="meta" data-testid="leaves-sources">{sourcesText(r.sources)}</span>}
    </span>
  );
}

// Choosing one of the person's own live documents: "Find a document" over their listing (the server scopes it to them), a capped list that
// scrolls, as buttons. No <select>: the one picker component is for the library. The finder keeps its last query for the person, on the
// server (the Documents box: the same words find the same documents), and nothing in the browser (R3).
function DocFinder({ chosen, onChoose }: { chosen: DocChoice | null; onChoose: (d: DocChoice) => void }) {
  const kept = useKeptQuery("documents");
  const label = useId();
  const [list, setList] = useState<DocChoice[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [n, setN] = useState(0);
  useEffect(() => {
    let on = true;
    setList(null); setFailed(false);
    readMyDocuments().then((l) => { if (on) setList(l); }, () => { if (on) setFailed(true); });
    return () => { on = false; };
  }, [n]);
  if (failed) {
    return <Failure testid="docs-failed" what="Could not read your documents." fix={null} next="Nothing was changed. It usually passes: try again in a moment." onRetry={() => setN(n + 1)} details={literalDetails("The list of your documents did not get an answer this screen could read.")} />;
  }
  if (list === null) return <p className="meta" role="status" data-testid="docs-loading">Reading your documents...</p>;
  if (list.length === 0) return <p className="meta" data-testid="docs-empty">You have no documents yet. <Link to="/documents">Go to Documents</Link></p>;
  const needle = kept.text.trim().toLowerCase();
  const shown = needle === "" ? list : list.filter((d) => d.title.toLowerCase().includes(needle));
  return (
    <div className="docfind">
      <span className="meta" id={label} aria-hidden="true">Find a document (type to search your documents)</span>
      <KeptField kept={kept} ariaLabel="Find a document (type to search your documents)" placeholder="Find a document" className="kq-field-docs" testid="docs-find" />
      {shown.length === 0 && <p className="meta" data-testid="docs-none">No document has that in it.</p>}
      {shown.length > 0 && (
        <ul className="docpick" data-testid="doc-chooser" aria-label="Your documents">
          {shown.map((d) => (
            <li key={d.path}>
              <button type="button" className={"docpick-row" + (chosen?.path === d.path ? " sel" : "")} aria-pressed={chosen?.path === d.path} data-testid="doc-choice"
                onClick={() => onChoose(d)}>{d.title}</button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
