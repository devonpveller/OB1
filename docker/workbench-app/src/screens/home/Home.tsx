// Screen 1, Home (rwr-home): the ask box, then what you were doing and what is new. Every card is drawn only
// from the signed-in subject's own documents, sessions, episodes and ideas and the shared library, read through
// lib/api.ts; the title of each card opens its screen. Nothing here is stored in the browser.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "../../shell/Link";
import { PickerResults } from "../../components/picker";
import { SaveButtons } from "../../components/saved/SaveButtons";
import { GuardedFailure } from "../../components/failure/GuardedFailure";
import { words, type Words } from "../../components/failure";
import { titles } from "../../lib/recent";
import { itemUrl } from "../library/library-data";
import {
  ago, ASK_LIMIT, readClaimsWaiting, readDocuments, readIdeas, readNewInLibrary, readPodcasts, readSessions, SESSIONS_LIMIT, SHOW, useCard,
  type CardState,
} from "./home-data";

type Empty = { text: string; to: string; action: string } | null;

// What each card says when its read fails: its own literal sentence (the cause is the shared kind table, components/failure/read-failure.ts).
const FAILED: Record<string, Words> = {
  docs: words("Your documents could not be read."),
  research: words("Your research could not be read."),
  podcasts: words("Your podcast episodes could not be read."),
  ideas: words("Your ideas could not be read."),
  library: words("What is new in the library could not be read."),
  claims: words("The claims that wait for a second source could not be read."),
};

// A card that failed shows the shared failure card INSIDE itself; the other cards are not touched. Retry reads this card's own read only. When the
// retry works the card's failure is gone with the button the keyboard was on, so the keyboard goes to the title of its card (`back`).
function Failed({ id, subject, state, retry, back = "h2 a" }: { id: string; subject: string; state: Extract<CardState<unknown>, { state: "failed" }>; retry: () => Promise<void>; back?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const want = useRef<HTMLElement | null>(null); // the card's section, set when Retry was pressed with the keyboard on this card
  useEffect(() => () => {
    const sec = want.current;
    want.current = null;
    if (!sec) return;
    const to = sec.querySelector<HTMLElement>(back);
    if (to && (document.activeElement === null || document.activeElement === document.body)) to.focus();
  }, [back]);
  const again = () => { want.current = box.current && (box.current.contains(document.activeElement) || document.activeElement === document.body) ? box.current.closest("section") : null; return retry(); };
  return (
    <div data-testid={"failed-" + id} ref={box}>
      <GuardedFailure subject={subject} what={FAILED[id]} kind={state.kind} details={state.details} read={again} />
    </div>
  );
}

function Card({ id, title, to, more, action, state, retry, subject, empty, children }: {
  id: string; title: string; to: string; more?: ReactNode; action?: ReactNode; state: CardState<unknown>; retry: () => Promise<void>; subject: string; empty?: Empty; children?: ReactNode;
}) {
  return (
    <section className="card home-card" data-testid={"card-" + id} aria-labelledby={"h-" + id}>
      <div className="ch"><h2 id={"h-" + id}><Link to={to} data-testid={"title-" + id}>{title}</Link></h2>{more && <span className="more">{more}</span>}{action}</div>
      {state.state === "loading" && <p className="meta" role="status" data-testid={"loading-" + id}>Loading...</p>}
      {state.state === "failed" && <Failed id={id} subject={subject} state={state} retry={retry} />}
      {state.state === "ok" && empty && (
        <p className="empty" data-testid={"empty-" + id}>{empty.text} <Link to={empty.to}>{empty.action}</Link></p>
      )}
      {state.state === "ok" && !empty && children}
    </section>
  );
}

const Row = ({ to, title, meta, pill, kind = "", id }: { to: string; title: string; meta?: string; pill?: string; kind?: string; id: string }) => (
  <Link to={to} className="row" data-testid={"row-" + id}>
    <span className="row-main"><span className="row-title">{title || "(untitled)"}</span>{meta && <span className="meta">{meta}</span>}</span>
    {pill && <span className={"pill " + kind}>{pill}</span>}
  </Link>
);

const pillOf = (status: string, waiting: string): [string, string] =>
  status === "running" ? (waiting.startsWith("the model") ? ["waiting", "wait"] : ["running", "run"])
  : status === "queued" ? ["queued", "wait"]
  : status === "done" ? ["finished", "done"]
  : status === "cancelled" ? ["cancelled", "done"] : ["failed", "wait"];

// The ask box, in phase 0: a library search (pages, claims and sources; never a user document). Home does not search
// itself: the results are the shared picker's read-only view (one search hook, one query shape, one hit mapping).
function AskBox({ subject }: { subject: string }) {
  const [q, setQ] = useState("");
  const [asked, setAsked] = useState("");
  const [n, setN] = useState(0); // every Ask is a fresh read, even of the same words
  // the "Looks in" scope: today there is one, and Ask refuses to run without it (nothing is searched on a guess). Real, several
  // chips arrive with rwr-quick-ask. Memory only; a different person gets a new box (the key above).
  const [scoped, setScoped] = useState(true);
  const go = (e: React.FormEvent) => {
    e.preventDefault();
    const t = q.trim();
    if (t.length < 2 || !scoped) return;
    setAsked(t); setN((x) => x + 1);
  };
  return (
    <section className="card ask-card" aria-labelledby="h-ask" data-testid="ask">
      <h1 id="h-ask">What do you want to know?</h1>
      <form className="ask" onSubmit={go} role="search">
        <label htmlFor="ask" className="meta">Ask answers from the library (press Enter). Start research looks further and takes longer. No document needed.</label>
        <input id="ask" value={q} onChange={(e) => setQ(e.target.value)} placeholder="e.g. Which LGA2066 CPUs are worth it over a 7820X?" autoComplete="off" data-testid="ask-input" />
        <div className="ask-row">
          <span className="meta">Looks in:</span>
          {scoped
            ? <button type="button" className="pill scope" onClick={() => { setScoped(false); setAsked(""); }} aria-label="Remove the scope: everything I can see" data-testid="ask-scope">Everything I can see <span aria-hidden="true">&times;</span></button>
            : <button type="button" className="pill scope" onClick={() => setScoped(true)} data-testid="ask-scope-restore">Look in everything I can see</button>}
          <span className="meta">Your own documents are not searched here yet.</span>
          <span className="ask-actions">
            <Link to="/research/start" className="btn">Start research</Link>
            <button type="submit" className="btn pri" disabled={q.trim().length < 2 || !scoped} data-testid="ask-go">Ask</button>
          </span>
        </div>
      </form>
      {!scoped && <p className="meta" data-testid="ask-noscope">Choose where to look before you ask. Start research does not need it.</p>}
      <div role="status" aria-live="polite" data-testid="ask-results">
        {asked && (
          <PickerResults key={n} query={asked} limit={ASK_LIMIT} label={"Results for " + asked} testId="ask"
            open={(item, content) => (
              // a SOURCE opens as its own Library tab, carrying the title this search returned (memory only). A claim opens the Library
              // as before: the shared search does not yet keep a claim drawn from someone's private report back, so a claim hit is not
              // vouched for here (rwr-lib-shell findings).
              item.kind === "source"
                ? <Link to={itemUrl("source", item.id)} className="row" data-testid="hit" onClick={() => titles.remember("source", item.id, item.title)}>{content}</Link>
                : <Link to="/library" className="row" data-testid="hit">{content}</Link>
            )}
            // the Save buttons beside a source or claim hit (a held source is a refinery's, not the library's: nothing to save)
            extra={(i) => (i.kind === "source" || i.kind === "claim") && i.lifecycle !== "held"
              ? <SaveButtons item={{ kind: i.kind, id: i.id }} subject={subject} what={"this " + i.kind} />
              : null} />
        )}
      </div>
    </section>
  );
}

// Home is drawn for ONE known subject. The cards live under a key made of the LAST KNOWN subject, so when the shell
// shows a DIFFERENT person (its periodic whoami read) every card, every read in flight and the ask box are dropped
// and read again for the new person; a failed poll (no subject this time) keeps the current Home, and nothing is
// drawn or read until a subject has been known at least once.
export function Home({ subject, whoAnswered, onRetry = () => window.location.reload() }: { subject: string | null; whoAnswered: boolean; onRetry?: () => void }) {
  const last = useRef<string | null>(null);
  if (subject) last.current = subject;
  const known = subject ?? last.current;
  if (!known) {
    return (
      <div className="screen home" data-testid="home">
        <h1 className="sr-only">Home</h1>
        {whoAnswered
          ? <p className="meta" data-testid="home-failed">Could not tell who you are, so nothing is shown. <button type="button" onClick={onRetry}>Try again</button></p>
          : <p className="meta" role="status" data-testid="home-waiting">Checking who you are...</p>}
      </div>
    );
  }
  return <HomeCards key={known} subject={known} />;
}

function HomeCards({ subject }: { subject: string }) {
  const [docs, rDocs] = useCard(readDocuments);
  const [ses, rSes] = useCard(readSessions);
  const [pod, rPod] = useCard(readPodcasts);
  const [ide, rIde] = useCard(readIdeas);
  const [neu, rNeu] = useCard(readNewInLibrary);
  const [cla, rCla] = useCard(readClaimsWaiting);
  const ok = <T,>(s: CardState<T>) => (s.state === "ok" ? s.data : null);
  const d = ok(docs), s = ok(ses), p = ok(pod), i = ok(ide), n = ok(neu), c = ok(cla);

  return (
    <div className="screen home" data-testid="home">
      <AskBox subject={subject} />
      <div className="grid3">
        <Card id="docs" title="Continue writing" to="/documents" more={<Link to="/documents">All documents</Link>} state={docs} retry={rDocs} subject={subject}
          action={<Link to="/documents" className="btn small">+ New document</Link>}
          empty={d && d.length === 0 ? { text: "You have no documents yet.", to: "/documents", action: "New document" } : null}>
          {d?.slice(0, SHOW).map((x) => (
            <Row key={x.path} id="doc" to={x.href} title={x.title}
              meta={["edited " + ago(x.updated), x.refs ? x.refs + (x.refs === 1 ? " reference" : " references") : ""].filter(Boolean).join(" · ")} />
          ))}
        </Card>
        <Card id="research" title="Research" to="/research" more={<Link to="/research">See the tree</Link>} state={ses} retry={rSes} subject={subject}
          empty={s && s.rows.length === 0 && !s.capped ? { text: "No research running or finished lately.", to: "/research/start", action: "Start research" } : null}>
          {s && s.capped && s.rows.length === 0 && <p className="empty" data-testid="capped-research">None of the newest {SESSIONS_LIMIT} sessions is yours. <Link to="/research">Open Research</Link></p>}
          {s?.rows.slice(0, SHOW).map((x) => {
            const [label, kind] = pillOf(x.status, x.waiting);
            const meta = x.status === "done" ? "report ready · " + ago(x.at)
              : (x.waitKind === "branches" ? [x.waiting] : [x.branches ? x.branches + (x.branches === 1 ? " branch" : " branches") : "", x.waiting]).filter(Boolean).join(" · ");
            return <Row key={x.id} id="session" to="/research" title={x.query} meta={meta} pill={label} kind={kind} />;
          })}
        </Card>
        <Card id="podcasts" title="Podcasts" to="/podcasts" more={<Link to="/podcasts">+ New episode</Link>} state={pod} retry={rPod} subject={subject}
          empty={p && p.length === 0 ? { text: "No episodes yet.", to: "/podcasts", action: "New episode" } : null}>
          {p?.slice(0, SHOW).map((x) => (
            <Row key={x.id} id={x.kind} to="/podcasts" title={x.title} meta={[x.detail, ago(x.at)].filter(Boolean).join(" · ")} pill={x.label} kind={x.label === "ready" ? "done" : "wait"} />
          ))}
        </Card>
      </div>
      <div className="grid2">
        <Card id="ideas" title="Ideas" to="/ideas" more={<Link to="/ideas">All ideas</Link>} state={ide} retry={rIde} subject={subject}
          empty={i && i.length === 0 ? { text: "No ideas captured yet.", to: "/ideas", action: "Capture an idea" } : null}>
          {i?.slice(0, SHOW).map((x) => (
            <Row key={x.id} id="idea" to="/ideas" title={x.title} meta={"updated " + ago(x.at)} pill={x.status} />
          ))}
        </Card>
        <section className="card home-card" data-testid="card-library" aria-labelledby="h-library">
          <div className="ch"><h2 id="h-library"><Link to="/library" data-testid="title-library">New in the library this week</Link></h2></div>
          {neu.state === "loading" && <p className="meta" role="status">Loading...</p>}
          {neu.state === "failed" && <Failed id="library" subject={subject} state={neu} retry={rNeu} />}
          {n && n.sourcesTotal === 0 && n.claimsTotal === 0 && <p className="empty" data-testid="empty-library">Nothing new in the library this week. <Link to="/library">Open the library</Link></p>}
          {n && (n.sourcesTotal > 0 || n.claimsTotal > 0) && (
            <div className="row static" data-testid="new-counts">
              <span className="row-main">
                <span className="row-title">{n.sourcesTotal} new {n.sourcesTotal === 1 ? "source" : "sources"}, {n.claimsTotal} new {n.claimsTotal === 1 ? "claim" : "claims"}</span>
                {n.sources.slice(0, 3).map((x) => <span key={x.id} className="meta">{x.title || "(untitled)"}</span>)}
                <span className="meta">open them in the Library to check quality</span>
              </span>
              <Link to="/library?added=week" className="more" data-testid="review-new">Review new sources</Link>
            </div>
          )}
          <div className="ch sub"><h3><Link to="/library" data-testid="title-claims">Claims waiting for a second source</Link></h3></div>
          {cla.state === "loading" && <p className="meta" role="status">Loading...</p>}
          {cla.state === "failed" && <Failed id="claims" subject={subject} state={cla} retry={rCla} back="h3 a" />}
          {c && c.total === 0 && <p className="empty" data-testid="empty-claims">No claim waits for a second source. <Link to="/library">Open the library</Link></p>}
          {c && c.total > 0 && (
            <div className="row static" data-testid="claims-waiting">
              <span className="row-main">
                <span className="row-title">{c.total} {c.total === 1 ? "claim" : "claims"} backed by one source only</span>
                {c.samples.map((x) => <span key={x.id} className="meta">{x.text}</span>)}
              </span>
              <Link to="/library?backing=one-source" className="more" data-testid="review-claims">Review claims with one source</Link>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
