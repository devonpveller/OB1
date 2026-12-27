// The Find sources tool of the open document (rwr-doc-find-tool, canvas Document.dc.html tool "search"): the box "Search this document's topics" holding
// its last query, the button "Open in the Library (For my document)", then the results that are "not cited yet", each with Add to references, a star
// and Save. It is its own tool (it was the bottom section of References).
//
//   * A search starts on Search or Enter, and once for a restored kept query; every sentence about the list speaks of the words that were SENT, and says so when
//     the box has changed since. "No source matches" only when the typed search returned nothing (at its cap of 25 it says there may be more).
//   * Another person signed in (the page may not know yet): the server is asked before the words leave; the box, the pending keep and the list are dropped.
//   * The query is kept for me, per OPEN document, on the server (lib/kept-query.ts, the box "find", key ui.kept_query.find): the box shows it when the
//     tool opens and the search runs again. Results are never kept. When the database has no such key yet the write is answered 404: the query is used
//     and not kept, and nothing is shown about it.
//   * The search is aimed at the document's topic names (find-data.ts says how, and which route is missing). A source the document cites is never
//     listed; one that already waits in To place is left out and counted; one added from this list leaves it, and a line under the box says where it went.
//   * Add to references writes once, and only for the person who opened the document: it reads what the document cites and what waits, asks who is signed
//     in (signedState: same, other, out, unknown, each with its own words), checks the page's state epoch again, and only then sends. The button
//     row locks from the first click until the answer. An answer that never came is not a refusal: the queue is read back before anything is said (lib/lost-answer.ts).
//   * Every failure is the shared FailureCard (what happened, can you fix it, what happens next, Retry where a retry is safe, Show details).
//   * The star and Save are the shared SaveButtons (compact), one pair per row.
// Nothing is kept in the browser, put in the page title or the address.
import { useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { ApiError } from "../../lib/api";
import { MAX_LEN, markUsed, resetKept, syncKeptSubject, useKeptQuery, whoIsThere } from "../../lib/kept-query";
import { outcomeOf, readBack, untilKnown, withLimit, WRITE_LIMIT } from "../../lib/lost-answer";
import { getLockedDocument, stateEpoch, subscribeState } from "../../lib/state";
import { FailureCard, words } from "../../components/failure";
import { SaveButtons } from "../../components/saved/SaveButtons";
import { Link } from "../../shell/Link";
import type { DrawerTarget } from "./SourceDrawer";
import { signedState } from "./editor-data";
import { ToolHeadSlot } from "./InThisDoc";
import { addPendingRow, conflictKind, readHolders, readPending } from "./refs-data";
import { CANDIDATE_CAP, FIND_READ_MS, FindFailed, MIN_LETTERS, runFind, visibleRows, type Found, type FoundRow, type Gone } from "./find-data";
import "./find.css";

export const GUARD_MS = { ms: 8000 }; // who is signed in: asked at most this long (its request is aborted)

type Fail = "other" | "out" | "who" | "unchecked" | "full" | "gone" | "refused" | "notTaken" | "unsure";
type Said = { n: number; how: "added" | "waiting" | "cited" | "lost"; title: string; earlier: boolean };
type Search = { busy: boolean; failed: null | "cited" | "search" | "who"; found: Found | null };
const NOTHING: Search = { busy: false, failed: null, found: null };

// what each failure of Add says. The card's sentences are literals right here (words("...")): a title or a server's text never goes in them.
type CardProps = { details?: string[]; onRetry: () => Promise<unknown>; testid: string };
// earlier: an Add of this row before this one got no answer and may still have landed. The cause stays; no sentence says the source was not added.
function RowFailure({ kind, earlier, details, onRetry, testid }: CardProps & { kind: Fail; earlier: boolean }) {
  const d = details && details.length ? details : undefined;
  switch (kind) {
    case "other": return <FailureCard what={words(earlier ? "This try did not add it: this page could not confirm that you are still the person who opened this document." : "Not added: this page could not confirm that you are still the person who opened this document.")} fixable={false} noFixLine={words("No. Reopen the document as yourself, then add it again.")} next={words(earlier ? "An earlier try got no answer, so it may already have been added: look in To place under References." : "Nothing was added or changed.")} details={d} testid={testid} />;
    case "out": return <FailureCard what={words(earlier ? "This try did not add it: you are signed out." : "Not added: you are signed out.")} fixable={false} noFixLine={words("Yes: sign in again, then add it again from this list.")} next={words(earlier ? "An earlier try got no answer, so it may already have been added: look in To place under References." : "Nothing was added or changed.")} details={d} testid={testid} />;
    case "who": return <FailureCard what={words(earlier ? "This try did not add it: this page could not check who is signed in." : "Not added: this page could not check who is signed in.")} fixable={false} noFixLine={words("Not by you: this is on the server. Trying again in a moment may work.")} next={words(earlier ? "An earlier try got no answer, so it may already have been added: look in To place under References. Retry asks again." : "Nothing was added or changed. Retry asks again.")} details={d} onRetry={onRetry} testid={testid} />;
    case "unchecked": return <FailureCard what={words(earlier ? "This try did not add it: what this document already cites could not be read, so it could not be checked that it is not cited." : "Not added: what this document already cites could not be read, so it could not be checked that it is not cited.")} fixable={false} noFixLine={words("Not by you: this is on the server. Trying again in a moment may work.")} next={words(earlier ? "An earlier try got no answer, so it may already have been added: look in To place under References. Retry reads it again." : "Nothing was added or changed. Retry reads it again.")} details={d} onRetry={onRetry} testid={testid} />;
    case "full": return <FailureCard what={words(earlier ? "This try did not add it: the To place list of this document is full." : "Not added: the To place list of this document is full.")} fixable={false} noFixLine={words("Yes: place or remove some cites in References, then add it again.")} next={words(earlier ? "An earlier try got no answer, so it may already have been added: look in To place under References. The source stays in this list." : "Nothing was added. The source stays in this list.")} details={d} testid={testid} />;
    case "gone": return <FailureCard what={words(earlier ? "This try did not add it: that source is not available any more." : "Not added: that source is not available any more.")} fixable={false} noFixLine={words("No. The source was removed or hidden.")} next={words(earlier ? "An earlier try got no answer, so it may already have been added: look in To place under References. Search again to refresh the list." : "Nothing was added. Search again to refresh the list.")} details={d} testid={testid} />;
    case "refused": return <FailureCard what={words(earlier ? "This try did not add it: the server did not accept it." : "Not added: the server did not accept it.")} fixable={false} noFixLine={words("No. This is on the server, not in your settings.")} next={words(earlier ? "An earlier try got no answer, so it may already have been added: look in To place under References. Retry asks once more." : "Nothing was added or changed. Retry asks once more.")} details={d} onRetry={onRetry} testid={testid} />;
    case "notTaken": return <FailureCard what={words("The answer did not come back, and the To place list does not show it yet, so this may or may not have been added.")} fixable={false} noFixLine={words("Not by you: this is on the server. Trying again may work.")} next={words("It may still arrive. Retry reads the list again first, so it is never added twice.")} details={d} onRetry={onRetry} testid={testid} />;
    case "unsure": return <FailureCard what={words("An answer did not come back and it could not be checked since, so this may or may not have been added.")} fixable={false} noFixLine={words("Not by you: this is on the server.")} next={words("Open References and look in To place. Retry reads the list again first, so it is never added twice.")} details={d} onRetry={onRetry} testid={testid} />;
  }
}
function SearchFailure({ why, onRetry }: { why: "cited" | "search" | "who"; onRetry: () => Promise<unknown> }) {
  const nf = words("Not by you: this is on the server. Trying again in a moment may work.");
  if (why === "who") return <FailureCard what={words("The search was not made: this page could not check who is signed in.")} next={words("Your words were not sent. Retry asks again.")} fixable={false} noFixLine={nf} onRetry={onRetry} testid="find-failure-card" />;
  return why === "cited"
    ? <FailureCard what={words("The search was not shown: what this document already cites could not be read, so a result could be a source it already cites.")} next={words("Nothing was changed. Your words are kept. Retry searches again.")} fixable={false} noFixLine={nf} onRetry={onRetry} testid="find-failure-card" />
    : <FailureCard what={words("The search did not answer.")} next={words("Nothing was changed. Your words are kept. Retry searches again.")} fixable={false} noFixLine={nf} onRetry={onRetry} testid="find-failure-card" />;
}
// the clock-and-phrase line the card's Show details allows (components/failure/failure-data.ts); never the server's own text
const clock = () => new Date().toTimeString().slice(0, 8);
function detailsOf(e: unknown): string[] {
  if (e instanceof ApiError && e.status >= 400 && e.status < 600) return [`${clock()}  the server answered with status ${e.status}`];
  if (e instanceof ApiError && e.status === 0) return [`${clock()}  the connection dropped`];
  if (e instanceof Error && e.name === "AbortError") return [`${clock()}  no answer after ${Math.round(WRITE_LIMIT.ms / 1000)} s`];
  return [];
}
const kindWord = (r: FoundRow) => (r.kind === "report" ? "research report" : "source");

// Why the list is empty, only as far as it is known. "No source matches" needs a typed search that returned nothing; at the search's cap, uncited matches may exist.
function noneLine(f: Found, s: { waiting: number; cited: number }): string {
  const q = `“${f.term}”`;
  const went = s.waiting === 0 ? "cited in this document already" : s.cited === 0 ? "waiting in To place already" : "cited in this document or waiting in To place already";
  if (f.capped) return `The first ${CANDIDATE_CAP} matches for ${q} are all ${went}, and the search shows no more than those. Use more precise words.`;
  const n = s.waiting + s.cited;
  if (n === 0) return `No source matches ${q}.`;
  if (n === 1) return `The one source that matches ${q} is ${s.waiting ? "waiting in To place" : "already cited in this document"}.`;
  return `All ${n} sources that match ${q} are ${went}.`;
}

export type FindSourcesProps = {
  path: string;                       // the open document: its path is the slot the query is kept in
  subject: string;                    // who opened it
  openSource: (t: DrawerTarget) => void;
  onQueued?: (total: number) => void; // the queue's real size, for the number on the References tool
};

export function FindSources({ path, subject, openSource, onQueued }: FindSourcesProps) {
  syncKeptSubject(subject); // whose words the box holds: asked of the server again before any of them is sent
  const kept = useKeptQuery("find", { slot: path });
  const lockedHere = useSyncExternalStore(subscribeState, getLockedDocument)?.id === path;
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const onQueuedRef = useRef(onQueued);
  onQueuedRef.current = onQueued;

  const [asked, setAsked] = useState<{ q: string; n: number } | null>(null);
  const [hint, setHint] = useState("");
  const [search, setSearch] = useState<Search>(NOTHING);
  const [gone, setGone] = useState<ReadonlyMap<string, Gone>>(new Map());
  const [said, setSaid] = useState<Said | null>(null);
  const [fails, setFails] = useState<Record<string, { kind: Fail; earlier: boolean; details: string[] }>>({});
  const [adding, setAdding] = useState<string | null>(null);
  const lock = useRef(false);   // set in the click itself: a second click never starts a second write
  const run = useRef(0);        // the search whose answer may still be used
  const maybe = useRef(new Set<string>()); // sources whose write was sent and not answered: until the list shows one, it may or may not have been added
  const saidRef = useRef<HTMLParagraphElement | null>(null);
  const slot = useContext(ToolHeadSlot);
  const cancel = useRef<AbortController | null>(null); // the search in flight: a newer one, or closing the tool, aborts it
  useEffect(() => () => { cancel.current?.abort(); }, []);

  // A search starts on Search or Enter, and ONCE when the tool opens on a kept query: never from a typing pause (the pause only keeps the words).
  const restored = useRef(false); // the kept query has had its one chance (restored, or the person typed first)
  useEffect(() => {
    if (restored.current || !kept.ready) return;
    restored.current = true;
    const q = kept.query.trim();
    if (q !== "") void markUsed("find", path); // a restored query is a use of this document's slot
    if (Array.from(q).length >= MIN_LETTERS) setAsked({ q, n: 0 });
  }, [kept.ready, kept.query, path]);
  // every kept copy was dropped (another person, sign-out): what this tool holds of the old words goes with it, before anything else is sent
  const born = useRef(kept.generation);
  useEffect(() => {
    if (born.current === kept.generation) return;
    born.current = kept.generation;
    restored.current = true;
    run.current++;
    cancel.current?.abort();
    setAsked(null); setSearch(NOTHING); setSaid(null); setFails({}); setGone(new Map()); setHint("");
  }, [kept.generation]);

  const doSearch = useCallback(async (term: string): Promise<void> => {
    const mine = ++run.current;
    cancel.current?.abort();
    const ctl = (cancel.current = new AbortController());
    const epoch = stateEpoch();
    setSearch((s) => ({ ...s, busy: true, failed: null }));
    try {
      const found = await runFind(path, term, ctl.signal, () => whoIsThere(subject));
      if (mine !== run.current || !live.current || epoch !== stateEpoch()) return;
      setSearch({ busy: false, failed: null, found });
    } catch (e) {
      if (mine !== run.current || !live.current || epoch !== stateEpoch()) return;
      // a missing answer never overwrites what is known: the last list that did answer stays
      // (except when what the document cites cannot be read: then the old list could hold a source cited since, so it is held back)
      const why = e instanceof FindFailed ? e.why : "search";
      if (why === "person") { resetKept(); return; } // another person: the box, the pending keep and the list are dropped (the effect on the generation)
      setSearch((s) => ({ busy: false, failed: why, found: why === "cited" ? null : s.found }));
    }
  }, [path, subject]);
  useEffect(() => { if (asked) void doSearch(asked.q); }, [asked, doSearch]);

  const submit = () => {
    restored.current = true;
    const term = kept.text.trim();
    kept.submit();
    if (Array.from(term).length < MIN_LETTERS) { setHint("Type at least two letters to look for sources."); return; }
    setHint("");
    setAsked((a) => ({ q: term, n: (a?.n ?? 0) + 1 }));
  };

  const tell = (n: Said["how"], title: string, earlier: boolean) => setSaid((s) => ({ n: (s?.n ?? 0) + 1, how: n, title, earlier }));
  useEffect(() => { if (said) saidRef.current?.focus(); }, [said]);
  const refreshCount = async () => {
    const r = await readBack((s) => readPending(path, s), FIND_READ_MS.ms);
    if (r.ok && live.current) onQueuedRef.current?.(r.value.total);
  };
  const leave = (row: FoundRow, how: Said["how"]) => {
    const earlier = maybe.current.delete(row.id); // true: an Add of this row before now got no answer
    setGone((g) => new Map(g).set(row.id.toLowerCase(), how === "cited" ? "cited" : "waiting"));
    setFails((f) => { const { [row.id]: _x, ...rest } = f; return rest; });
    tell(how, row.title, earlier);
    void refreshCount();
  };
  // after an unanswered write no later failure may say "nothing was added": that write can still arrive (RowFailure's `earlier`)
  const fail = (row: FoundRow, kind: Fail, e?: unknown) => {
    const earlier = maybe.current.has(row.id);
    setFails((f) => ({ ...f, [row.id]: { kind, earlier, details: detailsOf(e) } }));
  };

  // Add to references. Every await is followed by the same two checks (the page is still the one that began, the person is still the person).
  const add = async (row: FoundRow): Promise<void> => {
    if (lock.current) return;
    lock.current = true;
    setAdding(row.id);
    setFails((f) => { const { [row.id]: _x, ...rest } = f; return rest; });
    const epoch = stateEpoch();
    const key = row.id.toLowerCase();
    const same = () => live.current && epoch === stateEpoch();
    try {
      // what the document cites and what waits, NOW: another browser may have changed either since the list was read
      const [holders, pending] = await Promise.all([readBack((s) => readHolders(path, s), FIND_READ_MS.ms), readBack((s) => readPending(path, s), FIND_READ_MS.ms)]);
      if (!same()) return;
      if (!holders.ok) { fail(row, "unchecked"); return; }
      if (holders.value.some((h) => h.source_id.toLowerCase() === key)) { leave(row, "cited"); return; }
      if (pending.ok && pending.value.rows.some((r) => r.source_id?.toLowerCase() === key)) { leave(row, "waiting"); return; }
      // who is signed in, asked last: the write follows at once
      const who = await readBack((s) => signedState(subject, s), GUARD_MS.ms);
      if (!same()) return;
      const st = who.ok ? who.value : "unknown";
      if (st !== "same") { fail(row, st === "other" ? "other" : st === "out" ? "out" : "who"); return; }
      try {
        await withLimit((s) => addPendingRow(path, { source_id: row.id, claim_id: null, section: "", quote: "" }, "find", s));
        if (!same()) return;
        leave(row, "added");
      } catch (e) {
        if (!same()) return;
        if (outcomeOf(e) === "refused") {
          const c = conflictKind(e);
          if (c === "waiting") leave(row, "waiting");
          else if (c === "full") fail(row, "full", e);
          else if (e instanceof ApiError && e.status === 404) fail(row, "gone", e);
          else fail(row, "refused", e);
          return;
        }
        maybe.current.add(row.id);
        // the write may have landed: the queue says (read again up to three times), and only a read that never answers leaves it unknown
        const seen = await untilKnown(async (): Promise<{ kind: "queued" | "absent" | "unknown" }> => {
          const r = await readBack((s) => readPending(path, s), FIND_READ_MS.ms);
          if (!r.ok) return { kind: "unknown" };
          if (r.value.rows.some((x) => x.source_id?.toLowerCase() === key)) return { kind: "queued" };
          return r.value.total > r.value.rows.length ? { kind: "unknown" } : { kind: "absent" };
        });
        if (!same()) return;
        if (seen.kind === "queued") leave(row, "lost");
        else fail(row, seen.kind === "absent" ? "notTaken" : "unsure", e);
      }
    } finally {
      lock.current = false;
      if (live.current) setAdding(null);
    }
  };

  const found = search.found;
  const shown = found ? visibleRows(found, gone) : null;
  const staleTerm = found && asked && found.term !== asked.q.trim();
  // the box no longer holds the words this list belongs to
  const moved = !!found && kept.text.trim() !== found.term;
  const sayText = (s: Said) => {
    const t = `“${s.title}”`;
    if (s.how === "added") return `Added ${t} to References. It waits in To place until you place it where it belongs.`;
    if (s.how === "lost") return `Added ${t} to References: the answer did not come back, but To place lists it. It waits there until you place it.`;
    if (s.how === "waiting") return `${t} was already waiting in To place, so nothing was added again.`;
    return `${t} is already cited in this document, so ${s.earlier ? "it was not added this time" : "nothing was added"}.`;
  };

  const controls = (
    <div className="fs fs-ctl">
      <form className="fs-form" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <input type="text" className="fs-q" data-testid="find-q" aria-label="Search this document’s topics" placeholder="Search this document’s topics" value={kept.text}
          maxLength={MAX_LEN} autoComplete="off" spellCheck={false} onChange={(e) => { restored.current = true; setHint(""); kept.setText(e.target.value); }} />
        <button type="submit" className="btn sm ambs" data-testid="find-go">Search</button>
      </form>
      <div className="fs-acts">
        {lockedHere
          ? <Link className="btn sm amb" to="/library/for-document" data-testid="find-library">Open in the Library (For my document)</Link>
          : <p className="meta fs-line" data-testid="find-library-lock">Lock this document (top right) to open it in the Library: For my document follows the document you have locked.</p>}
      </div>
    </div>
  );

  return (
    <div className="fs" data-testid="find-tab">
      {slot === undefined ? controls : slot ? createPortal(controls, slot) : null}
      {hint && <p className="meta fs-line" role="status" data-testid="find-hint">{hint}</p>}
      {said && <p className="meta fs-line" role="status" tabIndex={-1} ref={saidRef} data-testid="find-said">{sayText(said)}</p>}
      {search.busy && <p className="meta fs-line" role="status" data-testid="find-busy">Searching...</p>}
      {search.failed && (
        <div data-testid="find-failed">
          <SearchFailure why={search.failed} onRetry={() => doSearch(asked?.q ?? "")} />
          {found && staleTerm && <p className="meta fs-line" data-testid="find-stale">The list below is from your last search that answered: “{found.term}”.</p>}
        </div>
      )}
      {!asked && !found && !search.busy && <p className="meta fs-line" data-testid="find-idle">Nothing has been searched here yet. Type what you are looking for and press Search.</p>}
      {found && moved && !(search.failed && staleTerm) && <p className="meta fs-line" role="status" data-testid="find-for">These results are for “{found.term}”, not for what is in the box now. Press Search to look for that.</p>}
      {found && found.topics === "unread" && <p className="meta fs-line" data-testid="find-aim">This document’s topics could not be read, so only your words were searched.</p>}
      {found && found.unanswered > 0 && <p className="meta fs-line" role="status" data-testid="find-partial">{found.unanswered} of {found.searches} topic searches did not answer, so a source or its topic may be missing. Search again to try them again.</p>}
      {found && shown && (
        <>
          <div className="fs-head">
            <h3 className="fs-lab" data-testid="find-count">{shown.rows.length} {shown.rows.length === 1 ? "result" : "results"}</h3>
            <span className="meta">not cited yet</span>
          </div>
          {shown.rows.length > 0 && shown.waiting > 0 && <p className="meta fs-line" data-testid="find-waiting">{shown.waiting} more {shown.waiting === 1 ? "source" : "sources"} already {shown.waiting === 1 ? "waits" : "wait"} in To place, so {shown.waiting === 1 ? "it is" : "they are"} left out.</p>}
          {shown.rows.length > 0 && found.capped && <p className="meta fs-line" data-testid="find-capped">The search returns at most {CANDIDATE_CAP} matches, so there may be more. More precise words narrow it.</p>}
          {shown.rows.length === 0 && <p className="meta fs-line" data-testid="find-none">{noneLine(found, shown)}</p>}
                    {shown.rows.length > 0 && (
            <div className="fs-scroll" data-testid="find-scroll" tabIndex={0} role="region" aria-label="Results">
              <ul className="fs-list" data-testid="find-results">
                {shown.rows.map((r) => (
                  <li key={r.id} className="fs-row" data-testid="find-row" data-source={r.id}>
                    <span className="fs-who" data-testid={`find-row-${r.id}`}>
                      <button type="button" className="fs-title" data-testid={`find-title-${r.id}`} onClick={() => openSource({ kind: "source", id: r.id, n: 0 })}>{r.title || "Untitled source"}</button>
                      <span className="meta" data-testid={`find-meta-${r.id}`}>{r.topics.length ? `${kindWord(r)} · ${r.topics.join(", ")}` : kindWord(r)}</span>
                      {r.tags.length > 0 && <span className="meta" data-testid={`find-tags-${r.id}`}>{r.tags.join(" · ")}</span>}
                    </span>
                    <span className="fs-btns">
                      <button type="button" className="btn xs ambs" data-testid={`find-add-${r.id}`} disabled={adding !== null} aria-busy={adding === r.id} onClick={() => void add(r)}>Add to references</button>
                      <SaveButtons item={{ kind: "source", id: r.id }} subject={subject} what="this source" compact />
                    </span>
                    {fails[r.id] && (
                      <div className="fs-fail" data-testid={`find-fail-${r.id}`}>
                        <RowFailure kind={fails[r.id].kind} earlier={fails[r.id].earlier} details={fails[r.id].details} onRetry={() => add(r)} testid="find-row-card" />
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </div>
  );
}
