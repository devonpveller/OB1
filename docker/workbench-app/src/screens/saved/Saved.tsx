// The Saved tab of the Library (rwr-saved): the person's reading list (with the unread count) and their favourites grouped by topic.
// Both lists are the person's own and private to them: the server answers for the signed-in subject alone, and this page is keyed by
// that subject, so when another person arrives on the page (no reload) every list, confirmation and message of the previous person
// is gone with the old tree (the "Who can see it" chip too: it goes back to Everyone). A saved item never drops off: nothing here trims a list, and a source that was later hidden, cut loose or
// erased stays listed and shows its STATE and the reason, never its (stale) title. Titles live on the page only: never in the page
// title, the address or the browser's storage. Sends nothing to any model.
import { Fragment, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Link } from "../../shell/Link";
import { useToast } from "../../shell/Toast";
import { ApiError } from "../../lib/api";
import { PrivateTab } from "../library/PrivateTab";
import { isSamePerson, signedState } from "../document-editor/editor-data";
import { stateEpoch, subscribeState } from "../../lib/state";
import { titles } from "../../lib/recent";
import { dayOfInstant, inRange, type Range } from "../../lib/timeline";
import {
  entryLabel, isActive, KIND_WORD, markRead, openHref, readFavourites, readSaved, saveItem, STATE_WORD, unsaveItem, type SavedEntry, type SavedList, type TopicGroup,
} from "./saved-data";
import "./saved.css";

type View = { s: "loading" } | { s: "failed"; status: number | null } | { s: "ready"; reading: SavedList; favs: { groups: TopicGroup[]; total: number } };

// `range` is the Library time strip's selection (rwr-lib-timeline): only what was saved on those days is listed; `onDates` hands the strip
// the day each saved row was made (one instant per row, reading list and favourites together), so its bars show saves per day.
// `onlyMe` opens with the "Only me" chip on (the old /library/private address); `whoAnswered` is for the private material under it.
type Who = "everyone" | "me";
export function Saved({ subject, whoAnswered = true, onlyMe = false, range = null, onDates }: {
  subject: string | null; whoAnswered?: boolean; onlyMe?: boolean; range?: Range | null; onDates?: (instants: string[] | null) => void;
}) {
  const epoch = useSyncExternalStore(subscribeState, stateEpoch);
  // one person, one page: a different person (or a new state epoch) remounts, dropping the lists, the confirmation and any answer in flight
  return <SavedFor key={`${epoch}|${subject ?? "(not known yet)"}`} subject={subject} whoAnswered={whoAnswered} onlyMe={onlyMe} range={range} onDates={onDates} />;
}

function SavedFor({ subject, whoAnswered, onlyMe, range, onDates }: { subject: string | null; whoAnswered: boolean; onlyMe: boolean; range: Range | null; onDates?: (instants: string[] | null) => void }) {
  const toast = useToast();
  const [who, setWho] = useState<Who>(onlyMe ? "me" : "everyone");
  const [showDetails, setShowDetails] = useState(false);
  const [view, setView] = useState<View>({ s: "loading" });
  const [tries, setTries] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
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
      const seen = new Map<string, string>();
      for (const e of [...reading.items, ...favs.groups.flatMap((g) => g.items)]) seen.set(e.id, e.createdAt);
      onDates?.([...seen.values()]);
    } catch (err) {
      if (mine()) setView((v) => (quiet && v.s === "ready" ? v : { s: "failed", status: err instanceof ApiError ? err.status : null })); // a failed refresh keeps what the page showed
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
  // Take off Saved: removes at once (the item itself is not changed) and a toast offers Undo; no confirmation is asked. Undo saves the
  // same item again, the same way (a new save: it is dated now), and marks it read again when it had been read.
  const putBack = async (e: SavedEntry) => {
    // the person who took it off is the only one it is put back for: checked against the server's own answer before the save, and again
    // before the follow-up write, so a person who changed in between (with or without a state reset) gets nothing written
    if (epoch.current !== stateEpoch()) return;
    const st = await signedState(subject ?? "");
    if (epoch.current !== stateEpoch()) return;
    if (st === "out") { toast({ message: "You are signed out, so nothing was undone." }); return; } // signed out since the take-off: say so, write nothing
    if (!subject || st !== "same") return;
    const o = await saveItem(e.item, e.kind);
    if (epoch.current !== stateEpoch()) return;
    if (o.kind === "saved") {
      if (e.kind === "reading" && e.read) { if (!(await isSamePerson(subject))) return; await markRead(o.id, true); }
    } else {
      const why = "It could not be put back" + (o.kind === "gone" ? ": it is not available to save any more." : o.kind === "full" ? ": your Saved list is full." : " just now. Save it again from the item.");
      if (live.current) setNote(why); else toast({ message: why });
    }
    if (mine()) await load(true);
  };
  const takeOff = async (e: SavedEntry) => {
    if (busy) return;
    setBusy(e.id); setNote(null);
    if (!subject || !(await isSamePerson(subject))) { if (mine()) { setBusy(null); setNote("The person signed in changed, so nothing was sent."); } return; }
    const r = await unsaveItem(e.id);
    if (!mine()) return;
    setBusy(null);
    if (r === "failed") setNote("It could not be taken off just now. It is still saved, and nothing was changed. Press Take off Saved to try again.");
    else if (r === "removed") toast({ message: "Taken off Saved.", undoLabel: "Undo", onUndo: () => void putBack(e) });
    await load(true);
  };

  const mineOnly = who === "me";
  // Who can see it: a chip filter above the lists (R1). Everyone = all of what was saved; Only me = what is private to this person.
  // The chips and the private material under "Only me" do not wait for the Saved list: a failed Saved read never hides them.
  const chips = (
    <div key="who" className="sv-who" role="group" aria-label="Who can see it" data-testid="saved-who">
      <span className="meta">Who can see it:</span>
      <button type="button" className="sv-chip" aria-pressed={!mineOnly} data-testid="saved-who-everyone" onClick={() => setWho("everyone")}>Everyone</button>
      <button type="button" className="sv-chip" aria-pressed={mineOnly} data-testid="saved-who-me" onClick={() => setWho("me")}>Only me</button>
    </div>
  );
  // Only me also holds the person's private material (private claims, moved email and podcast sources): it is not "saved", so the time strip does not filter it
  // keyed, so the private material is the SAME element while the Saved list loads, fails or is ready (never read twice)
  const material = mineOnly ? (
    <Fragment key="material">
      <p className="meta" data-testid="saved-private-material-note">Your private material is below. The time strip above does not filter it.</p>
      {subject
        ? <PrivateTab key={subject} />
        : whoAnswered
          ? <p className="card meta" data-testid="private-nobody">Could not tell who you are, so nothing is shown.</p>
          : <p className="card meta" role="status" data-testid="private-waiting">Checking who you are...</p>}
    </Fragment>
  ) : null;
  if (view.s === "loading") return <section className="saved" data-testid="saved" data-ready="false">{chips}<p className="card meta" role="status">Reading your Saved list.</p>{material}</section>;
  if (view.s === "failed") {
    return (
      <section className="saved" data-testid="saved" data-ready="false">
        {chips}
        <div className="card">
          <p className="err" role="alert" data-testid="saved-error">
            Your Saved list could not be read just now. Nothing is lost: what you saved is still saved. This is not a setting you can change, so try again in a moment.{" "}
            <button type="button" className="btn sm" onClick={() => setTries((n) => n + 1)} data-testid="saved-retry">Retry</button>{" "}
            <button type="button" className="btn sm" aria-expanded={showDetails} onClick={() => setShowDetails((v) => !v)} data-testid="saved-details-btn">Show details</button>
          </p>
          {showDetails && <p className="meta" data-testid="saved-details">{view.status !== null ? `The server answered ${view.status}.` : "The server could not be reached."}</p>}
        </div>
        {material}
      </section>
    );
  }
  const { reading, favs } = view;
  // the time strip's range: a row made on a day outside it is not listed (it is counted by the strip as hidden)
  const keep = (e: SavedEntry) => inRange(dayOfInstant(e.createdAt), range) && (!mineOnly || e.view.private);
  const allRows = [...reading.items, ...favs.groups.flatMap((g) => g.items)];
  const noneMine = mineOnly && !allRows.some((e) => e.view.private);
  const readingShown = reading.items.filter(keep);
  const groupsShown = favs.groups.map((g) => ({ ...g, items: g.items.filter(keep) })).filter((g) => g.items.length > 0);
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
          <button type="button" className="btn sm" disabled={busy !== null} data-testid="saved-remove"
            onClick={() => void takeOff(e)}>Take off Saved</button>
        </div>
      </li>
    );
  };

  return (
    <section className="saved" data-testid="saved" data-ready="true" aria-label="Saved">
      <p className="meta">Only you can see what you save here. Saving does not change a source or a claim, and nothing you save is sent to a model. To take an item off, press Take off Saved: a short Undo appears, and the item itself is not changed.</p>
      {chips}
      {note && <p className="note" role="status" data-testid="saved-note">{note}</p>}

      {noneMine ? (
        <p className="empty" data-testid="saved-private-none">Nothing you saved is private to you.</p>
      ) : (
        <>
          <section className="card" aria-labelledby="h-reading" data-testid="saved-reading">
            <div className="sv-head">
              <h2 id="h-reading">Reading list</h2>
              <span className="meta" data-testid="saved-unread">{mineOnly ? `${reading.items.filter((e) => e.view.private).length} private` : `${reading.unread} unread of ${reading.total}`}</span>
            </div>
            {reading.items.length === 0
              ? <p className="empty" data-testid="saved-reading-empty">Nothing waiting. Use Save for reading on a source or a claim to keep it here.</p>
              : readingShown.length === 0
                ? <p className="empty" data-testid="saved-reading-none-in-range">{mineOnly ? "None of your private reading list was saved in this time range." : "Nothing on your reading list was saved in this time range."}</p>
                : <ul className="sv-list" data-testid="saved-reading-list">{readingShown.map(row)}</ul>}
            {!mineOnly && reading.total > reading.items.length && <p className="meta" data-testid="saved-more">Showing {reading.items.length} of {reading.total}.</p>}
          </section>

          <section className="card" aria-labelledby="h-favs" data-testid="saved-favs">
            <div className="sv-head">
              <h2 id="h-favs">Favourites</h2>
              <span className="meta" data-testid="saved-favs-count">{mineOnly ? `${allRows.filter((e) => e.kind === "favourite" && e.view.private).length} private` : `${favs.total} ${favs.total === 1 ? "favourite" : "favourites"}`}</span>
            </div>
            {favs.groups.length === 0
              ? <p className="empty" data-testid="saved-favs-empty">No favourites yet. Use the star on a source or a claim to keep it close.</p>
              : groupsShown.length === 0
                ? <p className="empty" data-testid="saved-favs-none-in-range">{mineOnly ? "None of your private favourites were saved in this time range." : "None of your favourites were saved in this time range."}</p>
                : groupsShown.map((g) => (
                <div key={g.topic ?? "(none)"} className="sv-group" data-testid="saved-group" data-topic={g.topic ?? ""}>
                  <h3>{g.topic ?? "No topic"}</h3>
                  <ul className="sv-list">{g.items.map(row)}</ul>
                </div>
              ))}
            {!mineOnly && favs.total > new Set(favs.groups.flatMap((g) => g.items.map((i) => i.id))).size && <p className="meta" data-testid="saved-favs-more">Showing the newest favourites.</p>}
          </section>
        </>
      )}

      {material}
    </section>
  );
}
