// The Saved tab of the Library (rwr-saved): the person's reading list (with the unread count) and their favourites grouped by topic.
// Both lists are the person's own and private to them: the server answers for the signed-in subject alone, and this page is keyed by
// that subject, so when another person arrives on the page (no reload) every list, confirmation and message of the previous person
// is gone with the old tree. A saved item never drops off: nothing here trims a list, and a source that was later hidden, cut loose or
// erased stays listed and shows its STATE and the reason, never its (stale) title. Titles live on the page only: never in the page
// title, the address or the browser's storage. Sends nothing to any model.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Link } from "../../shell/Link";
import { stateEpoch, subscribeState } from "../../lib/state";
import { titles } from "../../lib/recent";
import {
  entryLabel, isActive, KIND_WORD, markRead, openHref, readFavourites, readSaved, STATE_WORD, unsaveItem, type SavedEntry, type SavedList, type TopicGroup,
} from "./saved-data";
import "./saved.css";

type View = { s: "loading" } | { s: "failed" } | { s: "ready"; reading: SavedList; favs: { groups: TopicGroup[]; total: number } };

export function Saved({ subject }: { subject: string | null }) {
  const epoch = useSyncExternalStore(subscribeState, stateEpoch);
  // one person, one page: a different person (or a new state epoch) remounts, dropping the lists, the confirmation and any answer in flight
  return <SavedFor key={`${epoch}|${subject ?? "(not known yet)"}`} />;
}

function SavedFor() {
  const [view, setView] = useState<View>({ s: "loading" });
  const [tries, setTries] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null); // the ONE saved id whose "take it off" is being asked
  const [note, setNote] = useState<string | null>(null);
  const live = useRef(true);
  const epoch = useRef(stateEpoch());
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const mine = () => live.current && epoch.current === stateEpoch();

  const load = async (quiet = false) => {
    if (!quiet) setView({ s: "loading" });
    try {
      const [reading, favs] = await Promise.all([readSaved("reading"), readFavourites()]);
      if (!mine()) return;
      for (const e of [...reading.items, ...favs.groups.flatMap((g) => g.items)]) {
        // the page may open an item it just listed: its title is remembered in memory for this person only
        if (isActive(e) && e.view.title && (e.item.kind === "source" || e.item.kind === "claim")) titles.remember(e.item.kind, e.item.id, e.view.title);
      }
      setView({ s: "ready", reading, favs });
    } catch {
      if (mine()) setView((v) => (quiet && v.s === "ready" ? v : { s: "failed" })); // a failed refresh keeps what the page showed
    }
  };
  useEffect(() => { void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [tries]);

  const toggleRead = async (e: SavedEntry) => {
    if (busy) return;
    setBusy(e.id); setNote(null);
    const r = await markRead(e.id, !e.read);
    if (!mine()) return;
    setBusy(null);
    if (r === "failed") setNote("That change was not saved. Try again.");
    else if (r === "gone") setNote("That saved item is not there any more.");
    await load(true);
  };
  const takeOff = async (e: SavedEntry) => {
    if (busy) return;
    setBusy(e.id); setNote(null); setConfirm(null);
    const r = await unsaveItem(e.id);
    if (!mine()) return;
    setBusy(null);
    if (r === "failed") setNote("It could not be taken off just now. It is still saved.");
    await load(true);
  };

  if (view.s === "loading") return <section className="saved card" data-testid="saved" data-ready="false"><p className="meta" role="status">Reading your Saved list.</p></section>;
  if (view.s === "failed") {
    return (
      <section className="saved card" data-testid="saved" data-ready="false">
        <p className="err" role="alert" data-testid="saved-error">Your Saved list could not be read. <button type="button" onClick={() => setTries((n) => n + 1)} data-testid="saved-retry">Try again</button></p>
      </section>
    );
  }
  const { reading, favs } = view;
  const row = (e: SavedEntry) => {
    const label = entryLabel(e);
    const href = openHref(e);
    const hidden = !isActive(e);
    return (
      <li key={e.id} className="sv-row" data-testid="saved-row" data-saved-id={e.id} data-kind={e.kind} data-item-kind={e.item.kind} data-state={e.view.state} data-read={e.kind === "reading" ? String(e.read) : undefined}>
        <div className="sv-main">
          {href ? <Link to={href} className="sv-title" data-testid="saved-open">{label}</Link> : <span className="sv-title" data-testid="saved-open">{label}</span>}
          <span className="pill">{KIND_WORD[e.item.kind] ?? e.item.kind}</span>
          {e.view.private && <span className="pill priv" data-testid="saved-private">private to you</span>}
          {e.kind === "reading" && <span className="meta" data-testid="saved-readmark">{e.read ? "read" : "unread"}</span>}
        </div>
        {hidden && (
          <p className="meta sv-why" data-testid="saved-state">
            This {(KIND_WORD[e.item.kind] ?? "item").toLowerCase()} is {STATE_WORD[e.view.state] ?? e.view.state}.{e.view.reason ? ` Reason: ${e.view.reason}.` : ""} It stays on your list.
          </p>
        )}
        {!hidden && e.view.snippet && <p className="meta sv-snippet">{e.view.snippet}</p>}
        <div className="sv-actions">
          {e.kind === "reading" && (
            <button type="button" className="btn sm" disabled={busy !== null} data-testid="saved-mark" onClick={() => void toggleRead(e)}>{e.read ? "Mark unread" : "Mark read"}</button>
          )}
          <button type="button" className="btn sm" disabled={busy !== null || confirm !== null} data-testid="saved-remove" aria-expanded={confirm === e.id}
            onClick={() => setConfirm(e.id)}>Take off Saved</button>
        </div>
        {confirm === e.id && (
          <div key={e.id} className="sv-confirm" role="group" aria-label="Confirm taking off Saved" data-testid="saved-confirm" data-target={e.id}>
            <p>Take this off your {e.kind === "reading" ? "reading list" : "favourites"}? The {(KIND_WORD[e.item.kind] ?? "item").toLowerCase()} itself is not changed.</p>
            <div className="sv-actions">
              <button type="button" className="btn sm danger" data-testid="saved-confirm-yes" onClick={() => void takeOff(e)}>Take it off</button>
              <button type="button" className="btn sm" data-testid="saved-confirm-no" autoFocus onClick={() => setConfirm(null)}>Cancel</button>
            </div>
          </div>
        )}
      </li>
    );
  };

  return (
    <section className="saved" data-testid="saved" data-ready="true" aria-label="Saved">
      <p className="meta">Only you can see what you save here. Saving does not change a source or a claim, and nothing you save is sent to a model.</p>
      {note && <p className="note" role="status" data-testid="saved-note">{note}</p>}

      <section className="card" aria-labelledby="h-reading" data-testid="saved-reading">
        <div className="sv-head">
          <h2 id="h-reading">Reading list</h2>
          <span className="meta" data-testid="saved-unread">{reading.unread} unread of {reading.total}</span>
        </div>
        {reading.items.length === 0
          ? <p className="empty" data-testid="saved-reading-empty">Nothing waiting. Use Save for reading on a source or a claim to keep it here.</p>
          : <ul className="sv-list" data-testid="saved-reading-list">{reading.items.map(row)}</ul>}
        {reading.total > reading.items.length && <p className="meta" data-testid="saved-more">Showing {reading.items.length} of {reading.total}.</p>}
      </section>

      <section className="card" aria-labelledby="h-favs" data-testid="saved-favs">
        <div className="sv-head">
          <h2 id="h-favs">Favourites</h2>
          <span className="meta" data-testid="saved-favs-count">{favs.total} {favs.total === 1 ? "favourite" : "favourites"}</span>
        </div>
        {favs.groups.length === 0
          ? <p className="empty" data-testid="saved-favs-empty">No favourites yet. Use the star on a source or a claim to keep it close.</p>
          : favs.groups.map((g) => (
            <div key={g.topic ?? "(none)"} className="sv-group" data-testid="saved-group" data-topic={g.topic ?? ""}>
              <h3>{g.topic ?? "No topic"}</h3>
              <ul className="sv-list">{g.items.map(row)}</ul>
            </div>
          ))}
        {favs.total > new Set(favs.groups.flatMap((g) => g.items.map((i) => i.id))).size && <p className="meta" data-testid="saved-favs-more">Showing the newest favourites.</p>}
      </section>
    </section>
  );
}
