// Screen 10, the Library (rwr-lib-shell): four tabs (Discover / For my document / Saved / Insights), the Recently viewed strip and a
// source or claim opening as its own tab. Only the SHELL is built here. Each tab's content is another item's, so each says plainly that
// it is not built yet and offers nothing to press: it must never look like it works.
//
// The strip (rwr-lib-strip-pin) is ONE slim row: the chips (each with a pin and an x), the count and ONE menu "Recently viewed" that holds
// Add all / Save all / the closes / Unpin all. It is the person's own list kept in the ACCOUNT (state.ts, key library.recent): the last N
// chips (N is their setting library.recent_size: 5, 8, 10 or 15) plus any pinned ones, in any browser. "Lock" is the word for a DOCUMENT;
// a chip is pinned (stored as the registry's `locked` field). A chip holds {kind, id[, locked]} and nothing else; titles live in memory for the person on the page (lib/recent.ts) and are
// never stored, logged or put in the page title. A chip whose item cannot be read (hidden, cut loose, erased, no longer available) shows
// that STATE and not the title. Everything below is keyed by the signed-in subject, so when another person arrives on the page (no reload)
// every dialog, confirmation, result and draft of the previous person is gone with the old tree.
//
// Sends nothing to any model. Its reads: the account, the shared sources' states, the caller's own documents (for the picker); its one
// write besides the account: a cite added to a document's to-place list.
import { attentionSubject, topicId, track } from "../../lib/attention";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ScreenProps } from "../../routes";
import { Link } from "../../shell/Link";
import { navigate } from "../../lib/router";
import { ItemPicker, type PickerItem } from "../../components/picker";
import {
  getAccountError, getLockedDocument, getRecent, getStripSize, isAccountLoaded, isLoadingState, loadAccountState, recentItemProblem,
  refreshStripPrefs, updateRecentSaved, stateEpoch, subscribeState, type RecentItem,
} from "../../lib/state";
import { closeKeys, closeOne, closeSet, keyOf, openIn, pinIn, titles, unpinAll, type CloseScope } from "../../lib/recent";
import { TimeStrip } from "../../components/timeline/TimeStrip";
import { useRememberedSpan } from "../../lib/timeline-span";
import { ITEMS, POINTS, feedOfInstants, loadingFeed, noFeed, useInsightsFeed, useJoinedFeed, type FeedView } from "../../lib/timeline-feeds";
import { axisOf, dayOfInstant, inRange, rangeLabel, todayNum, type Range } from "../../lib/timeline";
import { SourceView, type CiteItem, type Seen } from "../source/SourceView";
import { openedFromOf } from "../source/source-model";
import {
  OUTCOME_WHY, STATE_TEXT, addToPlace, chipLabel, isOpenable, itemUrl, readSourceStates, searchMyDocuments, stateOf, whyNotCitable,
  type AddOutcome, type ChipState,
} from "./library-data";
import { Saved } from "../saved/Saved";
import { Insights, type InsightsStatus } from "../insights/Insights";
import { Discover } from "../discover/Discover";
import { ForDocument } from "./ForDocument";
import { saveItem } from "../saved/saved-data";
import { SaveButtons } from "../../components/saved/SaveButtons";
import { AddToReferences } from "../../components/references/AddToReferences";
import { FlagForCleanup } from "../../components/flag/FlagForCleanup";
import { syncKeptSubject } from "../../lib/kept-query";
import "./library.css";

type TabId = "discover" | "fordoc" | "saved" | "insights";
const TABS: { id: TabId; path: string; label: string; phase: number; will: string }[] = [
  { id: "discover", path: "/library", label: "Discover", phase: 2, will: "Browse the shared library as a map of topics: step inside, see how items connect." },
  { id: "fordoc", path: "/library/for-document", label: "For my document", phase: 2, will: "Sources and claims chosen for the document you have locked." },
  { id: "saved", path: "/library/saved", label: "Saved", phase: 2, will: "Your reading list and favourites." },
  { id: "insights", path: "/library/insights", label: "Insights", phase: 8, will: "What the library has learned across your documents." },
];

// What each tab's time means (the label at the strip's left) and the first word of its filter chip. Discover is wired (rwr-lib-discover-fid: the
// library's join dates); For my document wires to the strip as it lands: until then the strip says it has no dates for it.
const TIME_MEANING: Record<TabId, { meaning: string; verb: string }> = {
  discover: { meaning: "When it joined", verb: "Joined" },
  fordoc: { meaning: "When it joined", verb: "Joined" },
  saved: { meaning: "When you saved it", verb: "Saved" },
  insights: { meaning: "Attention in this period", verb: "Attention" },
};
// The old "Only me" tab (rwr-lib-private) is the "Who can see it: Only me" chip on Saved now (rwr-lib-saved-fid, D6): its address still
// opens Saved with that chip on, so a bookmark or a link from Your data keeps working.
const PRIVATE_PATH = "/library/private";

// `section` / `quote` are what a cite from the source screen carries (the part cited); `from` says where the cite was gathered
type Item = { kind: "source" | "claim"; id: string; section?: string; quote?: string; from?: string };
const parseItem = (search: string): Item | "bad" | null => {
  const q = new URLSearchParams(search);
  for (const kind of ["source", "claim"] as const) {
    if (!q.has(kind)) continue;
    const id = q.get(kind) ?? "";
    return recentItemProblem({ kind, id }) === null ? { kind, id } : "bad";
  }
  return null;
};

// ── the states of the strip's sources: ONE request for all of them, again when the list changes or the page regains focus ──
function useSourceStates(ids: string[], enabled: boolean) {
  const key = ids.join(",");
  const [got, setGot] = useState<{ key: string; map: Map<string, ChipState> | null; failed: boolean }>({ key: "", map: null, failed: false });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const on = () => setTick((n) => n + 1);
    window.addEventListener("focus", on);
    return () => window.removeEventListener("focus", on);
  }, []);
  useEffect(() => {
    if (!enabled || ids.length === 0) return;
    let live = true;
    const epoch = stateEpoch();
    readSourceStates(ids).then(
      (map) => { if (live && epoch === stateEpoch()) setGot({ key, map, failed: false }); },
      () => { if (live && epoch === stateEpoch()) setGot((g) => ({ key, map: g.map, failed: true })); }, // the last answer stands
    );
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, enabled, tick]);
  // the last answer stands while a changed list is re-checked (a state, never a title); a source it does not hold yet is "checking"
  return got;
}

export function Library(props: ScreenProps) {
  // everything below belongs to ONE person: a different person gets a new tree, with no dialog, result or draft of the last
  syncKeptSubject(props.subject);
  return <LibraryFor key={props.subject ?? "(not known yet)"} {...props} />;
}

type Skipped = { label: string; why: string }[];
type Result = { title: string; added: number; already: number; notAdded: Skipped; stopped: string | null };
// the exact chips a confirmation named, frozen when it was asked: "yes" closes these and nothing else
type Confirm = { scope: CloseScope; target: string; keys: string[]; n: number };

function LibraryFor({ route, subject, whoAnswered }: ScreenProps) {
  const recent = useSyncExternalStore(subscribeState, getRecent);
  const loaded = useSyncExternalStore(subscribeState, isAccountLoaded);
  const loading = useSyncExternalStore(subscribeState, isLoadingState);
  const accountError = useSyncExternalStore(subscribeState, getAccountError);
  const locked = useSyncExternalStore(subscribeState, getLockedDocument);
  const size = useSyncExternalStore(subscribeState, getStripSize);

  const tab = TABS.find((t) => t.path === (route.path === PRIVATE_PATH ? "/library/saved" : route.path)) ?? TABS[0];
  const item = parseItem(window.location.search);
  // rwr-imports-fid: arriving from Imports ("See the N items this import added"): Discover carries the import as a removable chip and a way back.
  // Only the opaque id of the import is read, and only a well-formed one; the chip names no file or link.
  const fromImport = (() => { const v = new URLSearchParams(window.location.search).get("import") ?? ""; return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v) ? v : null; })();
  const openItem = item && item !== "bad" ? item : null;

  const sourceIds = useMemo(() => {
    const ids = recent.filter((r) => r.kind === "source").map((r) => r.id);
    if (openItem?.kind === "source" && !ids.includes(openItem.id)) ids.push(openItem.id);
    return ids;
  }, [recent, openItem?.kind, openItem?.id]);
  const checked = useSourceStates(sourceIds, loaded);
  const stateFor = (x: { kind: string; id: string }): ChipState => stateOf(x, checked.map, checked.failed);

  // the time strip (rwr-lib-timeline): one remembered span for every tab, the selected range, and each tab's feed of per-day counts
  const spanStore = useRememberedSpan(subject !== null);
  const [range, setRange] = useState<Range | null>(null);
  const [savedDates, setSavedDates] = useState<string[] | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [menu, setMenu] = useState(false);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [picking, setPicking] = useState<{ items: Item[]; skipped: Skipped } | null>(null);
  const [adding, setAdding] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [pinNote, setPinNote] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveMsg, setSaveMsg] = useState<string | null>(null);
  const inflight = useRef(0);
  const head = useRef<HTMLHeadingElement>(null);
  const cancelBtn = useRef<HTMLButtonElement>(null);
  const menuBtn = useRef<HTMLButtonElement>(null);

  // the account's list is changed only through here: a refusal (another browser wrote first, or the write failed) is said, not hidden
  // `fn` is a CHANGE, applied to the latest list the server holds when the write runs (never to this page's old copy)
  const commit = async (fn: (list: RecentItem[]) => RecentItem[]) => {
    if (inflight.current === 0) setNote(null); // a new burst of changes starts clean; what a change in it says is kept until the next burst
    inflight.current++;
    const r = await updateRecentSaved(fn);
    inflight.current--;
    if (r === "merged") setNote("Your Recently viewed list had been changed in another browser. Your change was applied on top of that.");
    else if (r === "merged-unchanged") setNote("Your Recently viewed list had been changed in another browser. On its list there was nothing left for your change to do, so nothing was written.");
    else if (r === "failed") setNote(getAccountError() ? "That change was not saved. Try again." : "Your Recently viewed list changed in another browser, so it was reloaded. Do that again if you still want it.");
    return r !== "failed";
  };

  // opening an item (its address is the tab): recorded once the list is known, and only for an item this page can vouch for. A source
  // must exist in the shared library (an unknown or held id is "not available" and is not recorded); a claim must have been read here.
  const recorded = useRef<string>("");
  const itemKey = openItem ? keyOf(openItem) : "";
  // what the source screen learned from the reader (rwr-source): the person's OWN private source is not in the shared states at all, so
  // the shared states alone would call it "no longer available"; the reader is the one that knows. Memory only, per opened item.
  const [seen, setSeen] = useState<{ key: string; seen: Seen } | null>(null);
  const privateSeen = openItem?.kind === "source" && seen?.key === itemKey && seen.seen?.isPrivate === true;
  const itemState = openItem ? (privateSeen ? "active" : stateFor(openItem)) : "checking";
  const itemSettled = !privateSeen && openItem?.kind === "source" ? (itemState === "active" || itemState === "suppressed" || itemState === "unlinked" || itemState === "erased") : openItem?.kind === "claim" ? itemState === "active" : false;
  useEffect(() => {
    if (!openItem || !loaded || !itemSettled || recorded.current === itemKey) return;
    recorded.current = itemKey;
    const now = getRecent();
    if (now.some((x) => keyOf(x) === itemKey)) return;
    // the size is the person's setting AS IT IS NOW (the Settings screen may have changed it since this page read it); a different
    // person arriving while it is read gets nothing written under them
    const ep = stateEpoch();
    void refreshStripPrefs().then(() => {
      if (ep !== stateEpoch()) return;
      const n = getStripSize();
      return commit((l) => openIn(l, openItem, n)).then(() => {
        if (!getRecent().some((x) => keyOf(x) === itemKey)) setNote(`It was not kept in Recently viewed: ${getRecent().length} chips are held and the list is full. Unpin one.`);
      });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemKey, loaded, itemSettled]);

  const showStrip = !openItem && item !== "bad";
  const stripAxis = axisOf(spanStore.remembered.span, todayNum());
  const [insNonce, setInsNonce] = useState(0); // the Insights tab changed the switch or a don't-track topic: the strip reads its days again
  const [insStatus, setInsStatus] = useState<InsightsStatus>({ asked: null, ranking: false }); // what the tab says: answered the question? a ranking on screen?
  // the strip reads the person's days only AFTER they have answered the first-run question (nothing is read before the answer)
  const insightsFeed = useInsightsFeed(stripAxis.first, stripAxis.last, showStrip && subject !== null && tab.id === "insights" && insStatus.asked === true, insNonce);
  const joinedFeed = useJoinedFeed(stripAxis.first, stripAxis.last, showStrip && subject !== null && tab.id === "discover");
  const [discoverHidden, setDiscoverHidden] = useState(0); // what Discover's own list hides under the range (it knows what it draws)
  const feed: FeedView = useMemo(() => (
    tab.id === "saved" ? (savedDates ? feedOfInstants(savedDates, ITEMS) : loadingFeed())
      : tab.id === "insights" ? (insStatus.asked === true ? insightsFeed : insStatus.asked === false ? noFeed("Tracking has not been switched on, so there is nothing to draw. Answer the question below.") : loadingFeed(POINTS))
        : tab.id === "discover" ? joinedFeed
        : noFeed(`${tab.label} does not report when things joined yet, so there is nothing to draw. It will use this strip when it does.`)
  ), [tab.id, tab.label, savedDates, insightsFeed, insStatus.asked, joinedFeed]);
  const hiddenByTime = tab.id === "saved" && range && savedDates ? savedDates.filter((i) => !inRange(dayOfInstant(i), range)).length : tab.id === "discover" && range ? discoverHidden : 0;

  const pinnedCount = recent.filter((r) => r.locked).length;
  const unpinnedCount = recent.length - pinnedCount;
  const busy = confirm !== null;

  const lockedTitle = locked?.title ?? null;
  const citable = recent.filter((r) => whyNotCitable(r, stateFor(r)) === null);
  const waiting = recent.some((r) => r.kind === "source" && stateFor(r) === "checking");

  // ── add: to the locked document, or to the one the person picks ──
  const startAdd = (items: Item[], skipped: Skipped = []) => {
    setResult(null);
    if (locked) void runAdd(items, skipped, locked.id, locked.title);
    else setPicking({ items, skipped });
  };
  const runAdd = async (items: Item[], skipped: Skipped, path: string, title: string) => {
    if (adding) return;
    const epoch = stateEpoch();
    const as = attentionSubject();
    setAdding(true); setPicking(null);
    const out: Result = { title, added: 0, already: 0, notAdded: [...skipped], stopped: null };
    for (const it of items) {
      if (epoch !== stateEpoch()) return; // another person is on the page: nothing more goes out under them
      const o: AddOutcome = await addToPlace(path, it, it.from ?? "library");
      if (epoch !== stateEpoch()) return; // and this result is not theirs
      if (o === "added") { out.added++; track(topicId(it.kind, it.id), "cite", 1, as); } // attention: the cited item's opaque id
      else if (o === "already") out.already++;
      else if (o === "no-document") { out.stopped = OUTCOME_WHY["no-document"]; break; }
      else out.notAdded.push({ label: chipLabel(it, stateFor(it)), why: OUTCOME_WHY[o] });
    }
    setAdding(false);
    setResult(out);
  };
  const addAll = () => {
    setMenu(false);
    const rows: Item[] = [];
    const skipped: Skipped = [];
    for (const r of recent) {
      const why = whyNotCitable(r, stateFor(r));
      if (why === null && (r.kind === "source" || r.kind === "claim")) rows.push({ kind: r.kind, id: r.id });
      else skipped.push({ label: chipLabel(r, stateFor(r)), why: why ?? "only sources and claims can be cited" });
    }
    startAdd(rows, skipped);
  };

  // ── closes ──
  // left / right / others are judged from the chip that is OPEN (the one whose tab is showing)
  const openKey = openItem ? keyOf(openItem) : "";
  const ask = (scope: CloseScope, target: string) => {
    setMenu(false);
    const keys = closeSet(recent, scope, scope === "all" ? undefined : target).map(keyOf);
    if (keys.length === 0) return;
    setConfirm({ scope, target, keys, n: keys.length });
    setTimeout(() => cancelBtn.current?.focus(), 0);
  };
  const doClose = async (keys: string[]) => {
    const ok = await commit((l) => closeKeys(l, keys));
    if (ok && openKey && keys.includes(openKey) && !getRecent().some((x) => keyOf(x) === openKey)) navigate("/library");
  };
  // the x on one chip: it goes, pinned or not
  const closeChip = async (key: string) => {
    const ok = await commit((l) => closeOne(l, key));
    if (ok && openKey === key && !getRecent().some((x) => keyOf(x) === key)) navigate("/library");
  };
  const confirmYes = async () => {
    if (!confirm) return;
    const c = confirm;
    setConfirm(null);
    await doClose(c.keys);
    head.current?.focus();
  };

  const togglePin = (key: string) => {
    const was = recent.find((x) => keyOf(x) === key);
    // the rule is judged on the list the write is made against (the server's latest), not only on this page's copy: the last time the
    // change is applied decides whether it was refused
    let refused: string | undefined;
    setPinNote(null);
    const done = commit((l) => { const r = pinIn(l, key, !was?.locked, size); refused = r.refused; return r.list; });
    if (refused) setPinNote(refused); // the page's own copy already refuses it
    void done.then(() => setPinNote(refused ?? null)); // and the last time it was applied (to the server's list) decides
  };
  const doUnpinAll = () => { setMenu(false); setPinNote(null); void commit((l) => unpinAll(l)); };

  // ── Save all: every source and claim in the strip goes to the reading list (one save each; a refusal is counted, not shown) ──
  const savable = recent.filter((r) => r.kind === "source" || r.kind === "claim");
  const saveAll = async () => {
    if (saving || savable.length === 0) return;
    const epoch = stateEpoch();
    setMenu(false);
    setSaving(true); setSaveMsg(null);
    let ok = 0, no = 0;
    for (const r of savable) {
      const o = await saveItem({ kind: r.kind as "source" | "claim", id: r.id }, "reading");
      if (epoch !== stateEpoch()) return; // another person is on the page: nothing more goes out under them, and this result is not theirs
      if (o.kind === "saved") ok++; else no++;
    }
    setSaving(false);
    setSaveMsg(`Saved ${ok} for reading.${no ? ` ${no} could not be saved.` : ""}`);
  };

  // the outcome of the last add, in words, for the source screen to show beside the part that was cited
  const citeNote = result
    ? result.stopped ? `Nothing was added: ${result.stopped}.`
      : `Added ${result.added} to ${result.title}.${result.already ? ` ${result.already} already waiting.` : ""}${result.notAdded.length ? ` ${result.notAdded.length} not added: ${result.notAdded.map((n) => n.why).join("; ")}.` : ""}`
    : null;
  const label = (x: RecentItem) => chipLabel(x, stateFor(x));
  const itemLabel = openItem ? chipLabel(openItem, itemState) : "";
  const addDisabledWhy = citable.length === 0
    ? (waiting ? "Checking the sources in Recently viewed." : "Nothing in Recently viewed can be cited yet. Open a source to put it here.")
    : null;

  return (
    <section className="screen library" data-testid="library">
      <h1>Library</h1>

      <nav aria-label="Library tabs" data-testid="library-tabs">
        <ul className="tabs">
          {TABS.map((t) => (
            <li key={t.id}>
              <Link to={t.path} data-testid={"tab-" + t.id} aria-current={!openItem && item !== "bad" && tab.id === t.id ? "page" : undefined}>{t.label}</Link>
            </li>
          ))}
          {openItem && (
            <li>
              <Link to={itemUrl(openItem.kind, openItem.id)} data-testid="tab-item" aria-current="page" className="tab-item">{itemLabel}</Link>
            </li>
          )}
        </ul>
      </nav>

      {/* ── the time strip: above every list of the four tabs (R1), under the tabs ── */}
      {showStrip && (
        <TimeStrip meaning={TIME_MEANING[tab.id].meaning} verb={TIME_MEANING[tab.id].verb} feed={feed} store={spanStore} range={range} onRange={setRange} hiddenCount={hiddenByTime}
          ranked={tab.id === "insights" && insStatus.ranking ? (range ? `Ranked for ${rangeLabel(range)}` : "Ranked for the whole span shown") : undefined} />
      )}

      {/* ── Recently viewed: on every tab. ONE slim row (the canvas's trail): label, chips, count, ONE menu. ── */}
      <section className="strip card" aria-labelledby="h-strip" data-testid="strip" data-ready={loaded ? "true" : "false"}>
        <div className="trail">
          <h2 id="h-strip" className="trail-lab" ref={head} tabIndex={-1} title="The last things you looked at. Temporary: nothing here is saved or added to a document until you choose to.">Recently viewed</h2>
          <ul className="strip-chips" aria-labelledby="h-strip">
            {recent.map((r) => {
              const key = keyOf(r);
              const st = stateFor(r);
              const text = label(r);
              const isPinned = r.locked === true;
              const pinWhy = isPinned ? "Pinned in Recently viewed: click to let it drop off" : "Pin in Recently viewed so it does not drop off";
              return (
                <li key={key} className={"rv-chip" + (openItem && keyOf(openItem) === key ? " cur" : "")} data-testid="chip" data-key={key} data-state={st} data-pinned={isPinned ? "true" : "false"}>
                  {isOpenable(r.kind)
                    ? <Link to={itemUrl(r.kind, r.id)} className="rv-open" data-testid="chip-open" title={text}>{text}</Link>
                    : <span className="rv-open" data-testid="chip-open" title={text}>{text}</span>}
                  <button type="button" className="rv-ico" data-testid="chip-pin" aria-pressed={isPinned} aria-label={(isPinned ? "Unpin " : "Pin ") + text} title={pinWhy}
                    disabled={busy} onClick={() => togglePin(key)}>
                    <svg width="12" height="12" viewBox="0 0 24 24" fill={isPinned ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M12 17v5M8 3h8l-1.5 6.5L17 13H7l2.5-3.5z" /></svg>
                  </button>
                  <button type="button" className="rv-ico" data-testid="chip-close" aria-label={`Remove ${text} from Recently viewed`} title="Remove from Recently viewed"
                    disabled={busy} onClick={() => void closeChip(key)}>{"×"}</button>
                </li>
              );
            })}
          </ul>
          {loaded && recent.length === 0 && <span className="meta trail-empty" data-testid="strip-empty">Empty. Anything you open lands here for a while, so you can jump back.</span>}
          <span className="meta trail-count" data-testid="strip-count">{unpinnedCount} of {size} · {pinnedCount} pinned</span>
          <button type="button" className="trail-btn" ref={menuBtn} data-testid="strip-menu" aria-haspopup="true" aria-expanded={menu} aria-label="Recently viewed actions"
            disabled={busy} onClick={() => setMenu(!menu)}>Recently viewed {"▾"}</button>
          {menu && (
            <div className="trail-menu" role="group" aria-label="Recently viewed actions" data-testid="strip-menu-panel"
              onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); setMenu(false); menuBtn.current?.focus(); } }}>
              <p className="meta">Your last {size} looks, gathered on their own. Temporary and non-committal: it is not your Saved list. Pin a chip to keep it while new things push older ones off. It follows you to any browser you sign in on.</p>
              <button type="button" className="mi" data-testid="add-all" disabled={busy || adding || addDisabledWhy !== null} aria-describedby={addDisabledWhy ? "why-add" : undefined} onClick={addAll}>
                {adding ? "Adding" : lockedTitle ? `Add all to ${lockedTitle}` : "Add all to a document"}
              </button>
              <button type="button" className="mi" data-testid="save-all" disabled={busy || saving || savable.length === 0} aria-describedby={savable.length === 0 ? "why-save" : undefined} onClick={() => void saveAll()}>{saving ? "Saving" : "Save all for reading"}</button>
              <button type="button" className="mi" data-testid="act-close-left" disabled={busy || !openKey || closeSet(recent, "left", openKey).length === 0} title={!openKey ? "Open a chip first" : closeSet(recent, "left", openKey).length === 0 ? "Nothing to close to the left" : undefined} onClick={() => ask("left", openKey)}>Close to the left of the open one</button>
              <button type="button" className="mi" data-testid="act-close-right" disabled={busy || !openKey || closeSet(recent, "right", openKey).length === 0} title={!openKey ? "Open a chip first" : closeSet(recent, "right", openKey).length === 0 ? "Nothing to close to the right" : undefined} onClick={() => ask("right", openKey)}>Close to the right of the open one</button>
              <button type="button" className="mi" data-testid="act-close-others" disabled={busy || !openKey || closeSet(recent, "others", openKey).length === 0} title={!openKey ? "Open a chip first" : closeSet(recent, "others", openKey).length === 0 ? "Nothing else to close" : undefined} onClick={() => ask("others", openKey)}>Close others (pinned ones stay)</button>
              <button type="button" className="mi" data-testid="close-all" disabled={busy || closeSet(recent, "all").length === 0} onClick={() => ask("all", "all")}>Close all (pinned ones stay)</button>
              <button type="button" className="mi" data-testid="unpin-all" disabled={busy || pinnedCount === 0} onClick={doUnpinAll}>Unpin all</button>
              {addDisabledWhy && <p className="meta" id="why-add" data-testid="add-all-why">{addDisabledWhy}</p>}
              {savable.length === 0 && <p className="meta" id="why-save" data-testid="save-all-why">Nothing in Recently viewed can be saved yet. Open a source or a claim to put it here.</p>}
              {!lockedTitle && !addDisabledWhy && <p className="meta">No document is locked, so Add all asks which one.</p>}
            </div>
          )}
        </div>
        {!loaded && !loading && accountError && (
          <p className="err" role="alert" data-testid="strip-error">
            Your Recently viewed list could not be read. Nothing will be written over it.{" "}
            <button type="button" onClick={() => void loadAccountState()} data-testid="strip-retry">Try again</button>
          </p>
        )}
        {!loaded && !accountError && <p className="meta" role="status">Reading your Recently viewed list.</p>}
        {note && <p className="note" role="status" data-testid="strip-note">{note}</p>}
        {pinNote && <p className="note" role="status" data-testid="strip-pin-note">{pinNote}</p>}
        <div role="status" aria-live="polite" data-testid="save-all-status">{saveMsg && <p className="meta">{saveMsg} <Link to="/library/saved">See Saved</Link></p>}</div>

        {confirm && (
          <div key={confirm.scope + ":" + confirm.target} className="confirm" role="group" aria-label="Confirm closing" data-testid="confirm-close" data-action={confirm.scope} data-target={confirm.target}>
            <p>Close {confirm.n} {confirm.n === 1 ? "chip" : "chips"}? Pinned chips stay.</p>
            <div className="confirm-actions">
              <button type="button" className="danger" data-testid="confirm-yes" onClick={() => void confirmYes()}>Close {confirm.n} {confirm.n === 1 ? "chip" : "chips"}</button>
              <button type="button" ref={cancelBtn} data-testid="confirm-no" onClick={() => { setConfirm(null); head.current?.focus(); }}>Cancel</button>
            </div>
          </div>
        )}

        <div role="status" aria-live="polite" data-testid="add-status">
          {result && <ResultView r={result} />}
        </div>

        {picking && (
          <ItemPicker mode="single" title="Which document?" subtitle="The cites go to that document's To place list. Nothing is locked or changed."
            scope={{ kind: "library+mine" }} onlyKinds={["document"]} mineSearch={searchMyDocuments} confirmLabel={() => "Add here"}
            onCancel={() => setPicking(null)}
            onConfirm={(sel: PickerItem[]) => { const d = sel[0]; if (d) void runAdd(picking.items, picking.skipped, d.id, d.title); }} />
        )}
      </section>

      {fromImport && tab.id === "discover" && !openItem && item !== "bad" && (
        <div className="card" data-testid="import-chip-bar">
          <span className="meta">Showing what one import added: </span>
          <span className="rv-chip" data-testid="import-chip">From an import <Link to="/library" data-testid="import-chip-remove" aria-label="Remove the import filter">x</Link></span>{" "}
          <Link to="/imports" data-testid="import-back">Back to Imports</Link>
        </div>
      )}

      {/* ── the tab ── */}
      {item === "bad" && (
        <div className="card" data-testid="item-bad"><p>That address does not name a source or a claim, so there is nothing to open.</p></div>
      )}
      {openItem && (
        <section className="item card" aria-labelledby="h-item" data-testid="item" data-kind={openItem.kind} data-id={openItem.id}>
          <h2 id="h-item" data-testid="item-title">{itemLabel}</h2>
          <p className="meta" data-testid="item-state">{privateSeen ? "This is your own private source. Only you can open it." : STATE_TEXT[itemState] ?? (openItem.kind === "source" ? "This source is in the shared library." : "This claim was read in this page.")}</p>
          {openItem.kind === "claim" && <p>The reading screen for a claim is coming in phase 2. Until then this tab keeps it in Recently viewed and can add it to a document's To place list.</p>}
          {(() => {
            const why = privateSeen ? "it is private to you, and a private source is not cited in a document" : whyNotCitable(openItem, itemState);
            const buttons = (
              <>
                <AddToReferences lockedTitle={lockedTitle} disabled={adding || why !== null} whyId={why ? "why-item" : undefined}
                  onPress={() => startAdd([{ ...openItem, from: openItem.kind === "source" ? "source" : "library" }])} />
                {/* Pin: the chip's own pin in Recently viewed (the account's list), so this item does not drop off; it waits for the chip to exist */}
                {(() => {
                  const chipNow = recent.find((x) => keyOf(x) === itemKey);
                  return <button type="button" data-testid="item-pin" aria-pressed={chipNow?.locked === true} disabled={busy || !chipNow}
                    title="Pin in Recently viewed so it does not drop off" onClick={() => togglePin(itemKey)}>{chipNow?.locked ? "Unpin" : "Pin"}</button>;
                })()}
                {/* V6 landing fix 2 (review F1): a source's Save buttons wait for the reader's answer (seen for THIS item) and never show for a private one */}
                {(openItem.kind !== "source" || (seen?.key === itemKey && !privateSeen)) && <SaveButtons item={{ kind: openItem.kind, id: openItem.id }} subject={subject} />}
                {/* Flag it: a source only (a flag names where it was made from, and a claim has no screen of its own yet); never for a private one */}
                {openItem.kind === "source" && seen?.key === itemKey && !privateSeen && seen.seen !== null && (
                  <FlagForCleanup item={{ kind: "source", id: openItem.id }} from={{ kind: "source", ref: openItem.id }} subject={subject} what="this source" label="Flag it" />
                )}
                <button type="button" data-testid="item-close" disabled={busy}
                  onClick={() => { void closeChip(itemKey); navigate("/library"); }}>Close this tab</button>
              </>
            );
            return (
              <>
                {openItem.kind === "source"
                  ? (
                    <SourceView key={itemKey} id={openItem.id} opened={openedFromOf(window.location.search)} missingText={STATE_TEXT[itemState] ?? STATE_TEXT.unavailable!}
                      citeNote={citeNote} adding={adding} actions={buttons}
                      onCite={(items: CiteItem[]) => startAdd(items.map((i) => ({ ...i, from: "source" })))}
                      onSeen={(s) => {
                        if (s) titles.remember("source", openItem.id, s.title);
                        setSeen((cur) => (cur?.key === itemKey && cur.seen?.isPrivate === s?.isPrivate && cur.seen?.title === s?.title ? cur : { key: itemKey, seen: s }));
                      }} />
                  )
                  : <div className="item-actions">{buttons}</div>}
                {why && <p className="meta" id="why-item" data-testid="item-add-why">It cannot be added because {why}.</p>}
              </>
            );
          })()}
        </section>
      )}
      {!openItem && item !== "bad" && tab.id === "saved" && <Saved subject={subject} whoAnswered={whoAnswered} onlyMe={route.path === PRIVATE_PATH} range={range} onDates={setSavedDates} />}
      {!openItem && item !== "bad" && tab.id === "discover" && <Discover subject={subject} whoAnswered={whoAnswered === true} range={range} onHidden={setDiscoverHidden} />}
      {!openItem && item !== "bad" && tab.id === "insights" && <Insights subject={subject} range={range} onChanged={() => setInsNonce((n) => n + 1)} onStatus={setInsStatus} />}
      {!openItem && item !== "bad" && tab.id === "fordoc" && <ForDocument subject={subject} whoAnswered={whoAnswered === true} />}
      {!openItem && item !== "bad" && tab.id !== "saved" && tab.id !== "insights" && tab.id !== "discover" && tab.id !== "fordoc" && (
        <div className="card soon" data-testid="panel-coming" data-tab={tab.id}>
          <p className="soon-line">{tab.label} is not built yet. It is coming in phase {tab.phase}, so nothing here works yet.</p>
          <p>{tab.will}</p>
        </div>
      )}
    </section>
  );
}

function ResultView({ r }: { r: Result }) {
  return (
    <div className="result" data-testid="add-result">
      {r.stopped ? <p>Nothing was added: {r.stopped}.</p> : (
        <p>
          Added {r.added} to {r.title}.{r.already ? ` ${r.already} already waiting.` : ""}{r.notAdded.length ? ` ${r.notAdded.length} not added:` : ""}
        </p>
      )}
      {r.notAdded.length > 0 && !r.stopped && (
        <ul data-testid="add-not-added">{r.notAdded.map((n, i) => <li key={i}>{n.label}: {n.why}</li>)}</ul>
      )}
    </div>
  );
}
