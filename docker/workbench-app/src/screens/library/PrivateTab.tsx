// The Library's "Only me" tab (rwr-lib-private): "Who can see it: only me". The signed-in person's OWN private material, read through the
// owner-scoped routes /workbench/contract/private/* (private-data.ts): their private claims, the shared claims that carry their private
// link, and the email and podcast sources moved out of the shared library (listed page by page, and searchable here).
//
// The rules this tab keeps (each has a test):
//  - it shows only what the server answers for THIS person; for anyone else (another person, an admin who is not the owner) the server
//    answers empty, and the tab shows the same plain "nothing here" it shows an owner with nothing: no count, total or badge anywhere;
//  - claims are read page after page on `next` until it is null (every row, each once), and the screen says when it could not read to the end;
//  - nothing private is kept in the browser (no storage, no cache, no module state), put in the page title or the address (the address
//    holds the filter word only, never a text), or sent anywhere but the route; no model is called (the search is TEXT search, never semantic);
//  - a private row offers no cite, add, save or share: the only action is opening a source in the one-source screen (which refuses to cite
//    a private source too);
//  - everything below belongs to ONE person: the Library keys this tab by the signed-in subject, and an answer that arrives after another
//    person is on the page, or after the filter changed, is dropped.
import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { Link } from "../../shell/Link";
import { stateEpoch, subscribeState } from "../../lib/state";
import { MAX_LEN, useKeptQuery } from "../../lib/kept-query";
import { KeptClear, KeptLine } from "../../components/kept/KeptBox";
import {
  day, readAllClaims, searchSources, snippetParts, sourceHref, sourceKind, sourcesPage, MIN_QUERY, HITS_MAX,
  type PrivClaim, type PrivListed, type SourceMatch, type SourceSearch,
} from "./private-data";
import "./private.css";

type Kind = "all" | "private" | "mixed";
const KINDS: { id: Kind; label: string; help: string }[] = [
  { id: "all", label: "All of mine", help: "Every private claim and every claim with my private link." },
  { id: "private", label: "Private claims", help: "Claims that are mine alone." },
  { id: "mixed", label: "Shared claims with my private link", help: "A claim others can see, with a source only I can see beside its shared grounding." },
];
type SKind = "all" | "email" | "podcast";
const SKINDS: { id: SKind; label: string }[] = [{ id: "all", label: "Email and podcasts" }, { id: "email", label: "Email" }, { id: "podcast", label: "Podcasts" }];

export function PrivateTab() {
  // another person on the page (the shell resets the page's state): every filter, word typed, result and answer on the way is dropped
  // with the old tree, and the new person's own rows are read from the start
  const person = useSyncExternalStore(subscribeState, stateEpoch);
  return <PrivateTabFor key={person} />;
}

function PrivateTabFor() {
  return (
    <section className="priv" data-testid="private-tab" aria-label="Only me">
      <div className="card priv-intro">
        <h2 className="priv-h" data-testid="priv-title">Who can see it: only me</h2>
        <p>Your own private material. Nobody else can see it, count it or open it, it is not part of the shared library, and nothing here is cited, saved or shared.</p>
        <p className="meta">Your private research jobs are in <Link to="/research">Research</Link>.</p>
      </div>
      <ClaimsSection />
      <SourcesSection />
    </section>
  );
}

// ── private claims ─────────────────────────────────────────────────────────────────────────
type Claims = { state: "loading" | "failed" | "ok"; rows: PrivClaim[]; complete: boolean; signIn: boolean };
const NONE: Claims = { state: "loading", rows: [], complete: false, signIn: false };

function ClaimsSection() {
  const [kind, setKind] = useState<Kind>("all");
  const [draft, setDraft] = useState("");
  const [q, setQ] = useState("");
  const [tick, setTick] = useState(0);
  const [got, setGot] = useState<Claims>(NONE);
  const token = useRef(0);
  const alive = useRef(true);
  const inputId = useId();

  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {
    const t = ++token.current;
    const epoch = stateEpoch();
    const live = () => alive.current && t === token.current && epoch === stateEpoch();
    setGot(NONE); // the rows of the last filter are gone at once: they are never shown under this one
    readAllClaims({ q, kind }, (rows, signIn) => { if (live()) setGot({ state: "loading", rows, complete: false, signIn }); }, live).then(
      (r) => { if (live()) setGot({ state: "ok", rows: r.rows, complete: r.complete, signIn: r.signIn }); },
      () => { if (live()) setGot((g) => ({ state: "failed", rows: g.rows, complete: false, signIn: g.signIn })); },
    );
  }, [kind, q, tick]);

  const busy = got.state === "loading";
  return (
    <section className="card priv-sec" aria-labelledby="priv-h-claims" data-testid="priv-claims" data-state={got.state}>
      <h3 id="priv-h-claims" className="priv-h2">My private claims</h3>
      <div className="priv-filter">
        <div role="radiogroup" aria-label="Which claims" className="priv-radios" data-testid="priv-kind">
          {KINDS.map((k) => (
            <label key={k.id} className={"priv-radio" + (kind === k.id ? " on" : "")} title={k.help}>
              <input type="radio" name="priv-kind" value={k.id} checked={kind === k.id} onChange={() => setKind(k.id)} data-testid={"priv-kind-" + k.id} />
              <span>{k.label}</span>
            </label>
          ))}
        </div>
        <form className="priv-find" onSubmit={(e) => { e.preventDefault(); setQ(draft.trim()); }} role="search" aria-label="Search my claims">
          <label htmlFor={inputId} className="sr-only">Words in the claim</label>
          <input id={inputId} type="search" value={draft} onChange={(e) => setDraft(e.target.value)} maxLength={200} placeholder="Words in the claim" data-testid="priv-claim-q" autoComplete="off" />
          <button type="submit" data-testid="priv-claim-go">Search</button>
          {q !== "" && <button type="button" data-testid="priv-claim-clear" onClick={() => { setDraft(""); setQ(""); }}>Clear</button>}
        </form>
      </div>

      {got.signIn && <p className="meta" role="status" data-testid="priv-signin">Sign in to see your private material.</p>}
      {got.state === "failed" && (
        <p className="err" role="alert" data-testid="priv-claims-failed">Your private claims could not be read. <button type="button" onClick={() => setTick((n) => n + 1)}>Try again</button></p>
      )}
      {busy && <p className="meta" role="status" data-testid="priv-claims-loading">Reading your private claims...</p>}
      {got.state === "ok" && got.rows.length === 0 && !got.signIn && (
        <p className="empty" data-testid="priv-claims-empty">{q !== "" ? "No private claim of yours has those words." : "Nothing here."}</p>
      )}
      {got.state === "ok" && !got.complete && got.rows.length > 0 && (
        <p className="note" role="status" data-testid="priv-claims-partial">These were not read to the end, so more may exist. <button type="button" onClick={() => setTick((n) => n + 1)}>Read again</button></p>
      )}
      <ul className="priv-rows" aria-busy={busy} data-testid="priv-claim-list">
        {got.rows.map((c) => <ClaimRow key={c.id} c={c} />)}
      </ul>
    </section>
  );
}

function ClaimRow({ c }: { c: PrivClaim }) {
  const mixed = c.kind === "mixed";
  return (
    <li className="priv-row" data-testid="priv-claim" data-id={c.id} data-kind={c.kind}>
      <div className="priv-row-head">
        <span className={"pill priv-badge" + (mixed ? " mixed" : "")} data-testid="priv-marker" title={mixed ? "A shared claim that carries a source only you can see" : "Only you can see this claim"}>
          {mixed ? "Mixed: my private link" : "Private: only me"}
        </span>
        <span className="meta">{[c.status !== "active" ? c.status : "", c.contradicted ? "contradicted" : "", day(c.created_at)].filter(Boolean).join(" · ")}</span>
      </div>
      <p className="priv-text" data-testid="priv-claim-text">{c.text}</p>
      {c.private_sources.length > 0 && (
        <div className="priv-sub">
          <span className="meta">My private {c.private_sources.length === 1 ? "source" : "sources"}</span>
          <ul className="priv-links">
            {c.private_sources.map((s) => (
              <li key={s.id}><Link to={sourceHref(s.id)} data-testid="priv-open-source">{s.title || "Untitled source"}</Link> <span className="meta">{sourceKind(s.kind)}</span></li>
            ))}
          </ul>
        </div>
      )}
      {c.private_parents.length > 0 && (
        <div className="priv-sub">
          <span className="meta">Drawn from my private claims</span>
          <ul className="priv-links">{c.private_parents.map((p) => <li key={p.id} data-testid="priv-parent">{p.text}</li>)}</ul>
        </div>
      )}
      {c.shared_sources.length > 0 && (
        <div className="priv-sub">
          <span className="meta">Shared grounding (anyone can see it)</span>
          <ul className="priv-links">
            {c.shared_sources.map((s) => <li key={s.id} data-testid="priv-shared"><Link to={`/library?source=${encodeURIComponent(s.id)}&from=private`}>{s.title || "Untitled source"}</Link></li>)}
          </ul>
        </div>
      )}
    </li>
  );
}

// ── moved sources: listed page by page (newest first) and searched ─────────────────────────────
// The list needs no search: the first page loads with the tab and "Load more" asks for the next, until the server's cursor is null. The
// screen never says how many there are (the server gives no count): only what is loaded is shown. The search box finds a part inside them
// (text search, at most 50 places) and replaces the list while it is used; "Back to my list" returns to it.
type Found = { state: "idle" } | { state: "loading" } | { state: "failed"; why: "unavailable" | "failed" } | { state: "ok"; r: SourceSearch; q: string };
type Listed = { state: "loading" | "failed" | "ok"; rows: PrivListed[]; next: string | null; stuck: boolean; signIn: boolean; more: "idle" | "loading" | "failed" };
const LIST_NONE: Listed = { state: "loading", rows: [], next: null, stuck: false, signIn: false, more: "idle" };

function SourcesSection() {
  const [kind, setKind] = useState<SKind>("all");
  // the box's last query and recent ones are kept for me on the server, not in the browser (rwr-r3-memory); the words stay the person's own
  const kept = useKeptQuery("library");
  const draft = kept.text;
  const setDraft = kept.setText;
  const [asked, setAsked] = useState<{ q: string; n: number } | null>(null);
  const [found, setFound] = useState<Found>({ state: "idle" });
  const [list, setList] = useState<Listed>(LIST_NONE);
  const [listTick, setListTick] = useState(0);
  const token = useRef(0);
  const listToken = useRef(0);
  const alive = useRef(true);
  const inputId = useId();
  const short = draft.trim().length > 0 && draft.trim().length < MIN_QUERY;

  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  // the kept query comes back with its results: once the account has answered, a kept query is searched again (the list's own read refreshes it)
  const seeded = useRef(false);
  useEffect(() => {
    if (seeded.current || !kept.ready) return;
    seeded.current = true;
    const w = kept.query.trim();
    if (w.length >= MIN_QUERY) setAsked((a) => a ?? { q: w, n: 1 });
  }, [kept.ready, kept.query]);
  // the list: the first page of this kind (a new kind, or "Try again", starts over; the rows of the old kind are gone at once)
  useEffect(() => {
    const t = ++listToken.current;
    const epoch = stateEpoch();
    const live = () => alive.current && t === listToken.current && epoch === stateEpoch();
    setList(LIST_NONE);
    sourcesPage(kind, null).then(
      (pg) => { if (live()) setList({ state: "ok", rows: dedupe(pg.rows), next: typeof pg.next === "string" ? pg.next : null, stuck: pg.next === undefined, signIn: pg.signIn, more: "idle" }); },
      () => { if (live()) setList({ ...LIST_NONE, state: "failed" }); },
    );
  }, [kind, listTick]);
  const loadMore = () => {
    if (list.state !== "ok" || list.more === "loading" || list.next === null) return;
    const t = listToken.current;
    const epoch = stateEpoch();
    const live = () => alive.current && t === listToken.current && epoch === stateEpoch();
    const from = list.next;
    setList((l) => ({ ...l, more: "loading" }));
    sourcesPage(kind, from).then(
      (pg) => {
        if (!live()) return;
        // a cursor the server hands back unchanged ends the read (so a stuck cursor cannot loop); a missing `next` is said, not taken as the end
        const again = pg.next === from;
        setList((l) => ({ ...l, rows: dedupe([...l.rows, ...pg.rows]), next: typeof pg.next === "string" && !again ? pg.next : null, stuck: l.stuck || again || pg.next === undefined, more: "idle" }));
      },
      () => { if (live()) setList((l) => ({ ...l, more: "failed" })); },
    );
  };
  useEffect(() => {
    if (!asked) { setFound({ state: "idle" }); return; }
    const t = ++token.current;
    const epoch = stateEpoch();
    const live = () => alive.current && t === token.current && epoch === stateEpoch();
    setFound({ state: "loading" });
    searchSources(asked.q, kind).then(
      (r) => { if (live()) setFound({ state: "ok", r, q: asked.q }); },
      (e) => { if (live()) setFound({ state: "failed", why: (e as { status?: number })?.status === 503 ? "unavailable" : "failed" }); },
    );
  }, [asked, kind]);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const w = draft.trim();
    if (w.length < MIN_QUERY) return;
    setAsked((a) => ({ q: w, n: (a?.n ?? 0) + 1 }));
    kept.submit();
  };
  const searching = asked !== null;

  return (
    <section className="card priv-sec" aria-labelledby="priv-h-src" data-testid="priv-sources" data-state={searching ? found.state : list.state}>
      <h3 id="priv-h-src" className="priv-h2">My email and podcast sources</h3>
      <p className="meta">These were moved out of the shared library and are yours alone. They are listed here, newest first; search to find the words inside them.</p>
      <form className="priv-find" onSubmit={submit} role="search" aria-label="Search my moved sources">
        <label htmlFor={inputId} className="sr-only">Words in my emails and podcasts</label>
        <input id={inputId} type="search" value={draft} onChange={(e) => setDraft(e.target.value)} maxLength={MAX_LEN} placeholder="Words in my emails and podcasts" data-testid="priv-src-q" autoComplete="off" />
        <KeptClear kept={kept} testid="priv-kept" onClear={() => setAsked(null)} />
        <button type="submit" disabled={draft.trim().length < MIN_QUERY} data-testid="priv-src-go">Search</button>
        {searching && <button type="button" data-testid="priv-src-clear" onClick={() => { kept.clear(); setAsked(null); }}>Back to my list</button>}
      </form>
      <KeptLine kept={kept} testid="priv-kept" onPick={(q) => setAsked((a) => ({ q, n: (a?.n ?? 0) + 1 }))} />
      <div role="radiogroup" aria-label="Which sources" className="priv-radios" data-testid="priv-src-kind">
        {SKINDS.map((k) => (
          <label key={k.id} className={"priv-radio" + (kind === k.id ? " on" : "")}>
            <input type="radio" name="priv-src-kind" value={k.id} checked={kind === k.id} onChange={() => setKind(k.id)} data-testid={"priv-src-kind-" + k.id} />
            <span>{k.label}</span>
          </label>
        ))}
      </div>
      {short && <p className="meta" data-testid="priv-src-short">Type at least {MIN_QUERY} characters.</p>}

      {!searching && (
        <>
          {list.signIn && <p className="meta" role="status" data-testid="priv-signin-src">Sign in to see your private material.</p>}
          {list.state === "loading" && <p className="meta" role="status" data-testid="priv-src-loading">Reading your emails and podcasts...</p>}
          {list.state === "failed" && (
            <p className="err" role="alert" data-testid="priv-src-failed">Your emails and podcasts could not be read. <button type="button" onClick={() => setListTick((n) => n + 1)}>Try again</button></p>
          )}
          {list.state === "ok" && list.rows.length === 0 && !list.signIn && <p className="empty" data-testid="priv-src-empty">Nothing here.</p>}
          {list.rows.length > 0 && (
            <ul className="priv-rows" aria-busy={list.more === "loading"} data-testid="priv-src-list">
              {list.rows.map((m) => <ListedRow key={m.id} m={m} />)}
            </ul>
          )}
          {list.more === "failed" && (
            <p className="err" role="alert" data-testid="priv-src-more-failed">The next ones could not be read. <button type="button" onClick={loadMore}>Try again</button></p>
          )}
          {list.state === "ok" && list.stuck && list.rows.length > 0 && (
            <p className="note" role="status" data-testid="priv-src-partial">The list may be longer than shown. <button type="button" onClick={() => setListTick((n) => n + 1)}>Read again</button></p>
          )}
          {list.state === "ok" && list.next !== null && (
            <button type="button" className="priv-more" data-testid="priv-src-more" disabled={list.more === "loading"} onClick={loadMore}>
              {list.more === "loading" ? "Loading..." : "Load more"}
            </button>
          )}
        </>
      )}

      {searching && found.state === "loading" && <p className="meta" role="status" data-testid="priv-src-loading">Searching...</p>}
      {searching && found.state === "failed" && (
        <p className="err" role="alert" data-testid="priv-src-failed">
          {found.why === "unavailable" ? "Search is not available right now." : "The search could not be done."}{" "}
          <button type="button" onClick={() => setAsked((a) => (a ? { ...a, n: a.n + 1 } : a))}>Try again</button>
        </p>
      )}
      {searching && found.state === "ok" && found.r.signIn && <p className="meta" role="status" data-testid="priv-signin-src">Sign in to see your private material.</p>}
      {searching && found.state === "ok" && found.r.matches.length === 0 && !found.r.signIn && <p className="empty" data-testid="priv-src-empty">Nothing matches those words.</p>}
      {searching && found.state === "ok" && found.r.atCap && (
        <p className="note" role="status" data-testid="priv-src-cap">Only the best matches are shown (at most {HITS_MAX} places in your sources). Search for more specific words to narrow them.</p>
      )}
      {searching && found.state === "ok" && found.r.matches.length > 0 && (
        <ul className="priv-rows" data-testid="priv-src-list">
          {found.r.matches.map((m) => <SourceRow key={m.id} m={m} />)}
        </ul>
      )}
    </section>
  );
}

const dedupe = (rows: PrivListed[]): PrivListed[] => { const seen = new Set<string>(); return rows.filter((r) => (seen.has(r.id) ? false : (seen.add(r.id), true))); };

function ListedRow({ m }: { m: PrivListed }) {
  return (
    <li className="priv-row" data-testid="priv-src" data-id={m.id} data-kind={m.kind}>
      <div className="priv-row-head">
        <span className="pill priv-badge" data-testid="priv-marker" title="Only you can see this source">Private: only me</span>
        <span className="meta">{[sourceKind(m.kind), day(m.created_at)].filter(Boolean).join(" · ")}</span>
      </div>
      <p className="priv-text"><Link to={sourceHref(m.id)} data-testid="priv-open-source">{m.title || "Untitled source"}</Link></p>
      {m.snippet.trim() !== "" && <p className="meta priv-snip-line" data-testid="priv-snippet">{m.snippet}</p>}
    </li>
  );
}

function SourceRow({ m }: { m: SourceMatch }) {
  return (
    <li className="priv-row" data-testid="priv-src" data-id={m.id} data-kind={m.kind}>
      <div className="priv-row-head">
        <span className="pill priv-badge" data-testid="priv-marker" title="Only you can see this source">Private: only me</span>
        <span className="meta">{[sourceKind(m.kind), day(m.created_at)].filter(Boolean).join(" · ")}</span>
      </div>
      <p className="priv-text"><Link to={sourceHref(m.id)} data-testid="priv-open-source">{m.title || "Untitled source"}</Link></p>
      <ul className="priv-links">
        {m.parts.filter((p) => p.snippet.trim() !== "").map((p) => (
          <li key={p.idx} className="priv-snip" data-testid="priv-snippet">
            {snippetParts(p.snippet).map((s, i) => (s.hit ? <mark key={i}>{s.text}</mark> : <span key={i}>{s.text}</span>))}
          </li>
        ))}
      </ul>
    </li>
  );
}
