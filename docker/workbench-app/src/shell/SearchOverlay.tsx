// The Ctrl+K overlay (rwr-search): search over any screen, built on the ONE shared picker (components/picker - its list, filters,
// tray and keys; this file draws no list of its own). What it adds is the frame and the three things a Ctrl+K search does:
//   - scope chips: the locked document's topics (the default when a document is locked), the whole library, the library and my
//     thoughts. A thought is searched for, shown and counted ONLY in the last (the model's inScope drops it everywhere else, at every
//     moment, even while an earlier answer is still on screen);
//   - what the locked document already holds is hidden, said in one line with a control that shows it;
//   - tick several, then "Add all to references" (the locked document's to-place list), "Save for reading" (Saved), or Enter on a row to
//     open it on its own screen.
// Search is retrieval only: no model is called, nothing is cached or stored in the browser, and the dialog is closed (and its
// results dropped) when a different person is on the page.
// It is a modal dialog: focus moves into it, Tab stays inside it, Esc or Close (or a click on the backdrop) closes it, and focus AND scroll
// return to what they were: the page behind is inert while it is open (App) and nothing here scrolls it. The keys are handled at the
// DOCUMENT while it is open (a click on its own text drops focus to <body>, and a handler on the dialog would never hear Esc then).
import { attentionSubject, topicId, track } from "../lib/attention";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ItemPicker, type PickerItem, type PickerScope, type SearchCache } from "../components/picker";
import { getLockedDocument, stateEpoch, subscribeState } from "../lib/state";
import { navigate } from "../lib/router";
import { currentSlot, isKeptLoaded, keptOf, keptScopeOf, peekCached, rememberCached, useKeptQuery } from "../lib/kept-query";
import { KeptClear, KeptLine } from "../components/kept/KeptBox";
import { titles } from "../lib/recent";
import { searchMyDocuments } from "../screens/library/library-data";
import {
  addAllToReferences, isCitable, openTargetOf, readDocumentTopics, readHeld, saveAllForReading, searchMyThoughts,
  type AddSummary, type SaveSummary,
} from "./search-data";

const KEYS = "Up/Down move · Enter opens · Space ticks · Ctrl+Enter adds the ticked · Esc closes. Opens over whatever screen you are on, and closes back to it";
// the words of Search.dc.html (canvas v95): the scope chips, what each one looks in, and what a thought is
const SCOPE_NAMES = { document: "Here: my document’s topics", library: "Whole library", "library+mine": "Library and my thoughts" } as const;
const SCOPE_HINTS = {
  document: "Default on this screen: the topics your locked document touches",
  library: "Every shared source, claim and topic page, plus your private sources",
  "library+mine": "Adds your thoughts (only yours)",
} as const;
const THOUGHTS_HELP = (
  <><b>What are thoughts?</b> Thoughts are the short notes you’ve saved to your memory (Open Brain) from your assistants: Open WebUI chats, Claude and other connected AI apps. Only yours; never shown to anyone else.</>
);
const NO_DOC_ADD = "With no document locked, Add to references is disabled: lock a document first.";
// the last results for a query are held in MEMORY for this person and slot (dropped with the person, never written anywhere): reopening Ctrl K
// shows the same results at once, refreshed in the background. The last SCOPE is kept on the server with the slot's query (rwr-search-scope,
// ui.kept_query.ctrl_k, "s"), so it survives a reload and shows in a second browser.
const resultCache: SearchCache = {
  get: (key) => peekCached<PickerItem[]>("ctrl_k", "r:" + key),
  set: (key, items) => rememberCached("ctrl_k", "r:" + key, items),
};
const FOCUSABLE = "button:not([disabled]), input:not([disabled]), a[href]";
const LIB: PickerScope = { kind: "library" };
const MINE: PickerScope = { kind: "library+mine" };

type Said = { kind: "add"; s: AddSummary; title: string } | { kind: "save"; s: SaveSummary } | { kind: "note"; text: string } | null;

export function SearchOverlay({ onClose }: { onClose: () => void; subject?: string | null }) {
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const epoch = useSyncExternalStore(subscribeState, stateEpoch);
  const born = useRef(epoch);
  // the person on the page changed without a reload: this dialog and everything it holds is theirs no longer
  useEffect(() => { if (epoch !== born.current) close.current(); }, [epoch]);

  // the document locked when the overlay opened decides the default scope; Add goes to the one locked when the button is pressed
  const [doc] = useState(() => getLockedDocument());
  const [topics, setTopics] = useState<string[]>([]);
  const [held, setHeld] = useState<Set<string> | null>(null);
  // the scope this slot last used (kept on the server), else today's default; "document" with no document locked is the whole library
  const scopeOf = (was: PickerScope["kind"] | null): PickerScope["kind"] => (was === "document" && !doc ? "library" : was ?? (doc ? "document" : "library"));
  const [scopeNow, setScopeNow] = useState<PickerScope["kind"]>(() => scopeOf(keptScopeOf("ctrl_k", currentSlot())));
  const chose = useRef(false); // the person picked a chip since the overlay opened: the account's answer never takes it back
  // the box keeps its last query and recent ones for me on the server (rwr-r3-memory): the locked document's, else the general one
  const kept = useKeptQuery("ctrl_k");
  const [query, setQuery] = useState(() => keptOf("ctrl_k", currentSlot()).q);
  const seeded = useRef(isKeptLoaded("ctrl_k"));
  const [round, setRound] = useState(0); // a remount of the picker (after an add): the ticks are cleared, the query and scope stay
  const [said, setSaid] = useState<Said>(null);
  const [busy, setBusy] = useState(false);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  // the account answered after the overlay opened: show the kept query now, unless the person has already typed
  useEffect(() => {
    if (seeded.current || !kept.ready) return;
    seeded.current = true;
    const sc = chose.current ? null : kept.scope;
    const seedQuery = query === "" && kept.query !== "";
    if (sc && scopeOf(sc) !== scopeNow) setScopeNow(scopeOf(sc));
    if (seedQuery) setQuery(kept.query);
    if (seedQuery || (sc && scopeOf(sc) !== scopeNow)) setRound((n) => n + 1);
  }, [kept.ready, kept.query, kept.scope, query]);

  useEffect(() => {
    if (!doc) return;
    let on = true;
    void readDocumentTopics(doc.id).then((t) => { if (on && live.current) setTopics(t); });
    void readHeld(doc.id).then((h) => { if (on && live.current) setHeld(h); });
    return () => { on = false; };
  }, [doc]);

  // where the person was when the overlay opened: taken while the first render runs, BEFORE the picker's own input takes focus
  const [was] = useState(() => {
    const main = document.getElementById("main");
    return { el: document.activeElement as HTMLElement | null, x: window.scrollX, y: window.scrollY, top: main?.scrollTop ?? 0, left: main?.scrollLeft ?? 0 };
  });
  // focus and scroll come back to where they were
  useEffect(() => {
    const before = was.el;
    const at = was;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.stopPropagation(); close.current(); return; }
      if (e.key !== "Tab") return;
      const f = box.current?.querySelectorAll<HTMLElement>(FOCUSABLE);
      if (!f || f.length === 0) return;
      const first = f[0], lastEl = f[f.length - 1];
      const here = document.activeElement;
      const inside = !!here && box.current!.contains(here);
      if (!inside) { e.preventDefault(); (e.shiftKey ? lastEl : first).focus({ preventScroll: true }); }
      else if (e.shiftKey && here === first) { e.preventDefault(); lastEl.focus({ preventScroll: true }); }
      else if (!e.shiftKey && here === lastEl) { e.preventDefault(); first.focus({ preventScroll: true }); }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      before?.focus?.({ preventScroll: true });
      const m = document.getElementById("main");
      window.scrollTo(at.x, at.y);
      if (m) { m.scrollTop = at.top; m.scrollLeft = at.left; }
    };
  }, []);

  const scopes = useMemo<PickerScope[]>(() => [
    ...(doc ? [{ kind: "document", label: doc.title, topics } as PickerScope] : []), LIB, MINE,
  ], [doc, topics]);
  const start: PickerScope = scopeNow === "document" && doc ? scopes[0] : scopeNow === "library+mine" ? MINE : LIB;

  // attention: a search counts once per query the person ACTS on (opens a result, adds or saves from it), never per keystroke; the topic is
  // the scope's id (scope:library, scope:library-mine, scope:document), never the query
  const searched = useRef<string | null>(null);
  const bornAs = useRef(attentionSubject());
  const countSearch = (kind: PickerScope["kind"]) => {
    const q = query.trim();
    if (q === "" || searched.current === q) return;
    searched.current = q;
    const scopeId = kind === "library+mine" ? "library-mine" : kind;
    track(topicId("scope", scopeId), "search", 1, bornAs.current);
  };

  const same = useCallback((e: number) => live.current && e === stateEpoch(), []);

  const add = async (chosen: PickerItem[]) => {
    if (busy) return;
    const target = getLockedDocument();
    if (!target) { setSaid({ kind: "note", text: "No document is locked. Lock one (Documents, then Lock) and Add all to references will put the ticked sources and claims in its to-place list." }); return; }
    const e = stateEpoch();
    countSearch(scopeNow);
    setBusy(true); setSaid(null);
    const s = await addAllToReferences(target.id, chosen, () => same(e));
    if (!same(e)) return; // another person is on the page: this result is not theirs
    setBusy(false);
    setSaid({ kind: "add", s, title: target.title });
    if (target.id === doc?.id && s.heldKeys.length) setHeld((h) => new Set([...(h ?? []), ...s.heldKeys]));
    setRound((n) => n + 1);
  };
  const save = async (chosen: PickerItem[]) => {
    if (busy) return;
    const e = stateEpoch();
    countSearch(scopeNow);
    setBusy(true); setSaid(null);
    const s = await saveAllForReading(chosen, () => same(e));
    if (!same(e)) return;
    setBusy(false);
    setSaid({ kind: "save", s });
  };
  const open = async (item: PickerItem) => {
    const e = stateEpoch();
    countSearch(scopeNow);
    const to = await openTargetOf(item);
    if (!same(e)) return;
    if (to === null) { setSaid({ kind: "note", text: "A thought has no screen of its own: it is private to you and stays here." }); return; }
    if (item.kind === "source" || item.kind === "claim") titles.remember(item.kind, item.id, item.title);
    navigate(to);
    close.current();
  };

  const citable = (chosen: PickerItem[]) => chosen.filter(isCitable).length;
  return (
    <div className="overlay-back" data-testid="search-overlay-back" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={box} className="overlay wide" role="dialog" aria-modal="true" aria-label="Search" data-testid="search-overlay"
        onMouseDown={(e) => { /* a click on its own text keeps focus in it */ if (!box.current?.contains(document.activeElement) && !(e.target as HTMLElement).closest("input, button, a")) box.current?.querySelector<HTMLElement>("input")?.focus({ preventScroll: true }); }}>
        <div className="overlay-top">
          <span className="meta" data-testid="search-for">{doc ? `Locked document: ${doc.title}` : "No document is locked"}</span>
          <button type="button" className="btn" onClick={onClose} data-testid="search-close">Close</button>
        </div>
        <ItemPicker
          key={round}
          embedded
          bare
          capKinds
          mode="multi"
          title="Search"
          resultCache={resultCache}
          scopeWord="Looking in"
          scopeNames={SCOPE_NAMES}
          scopeHints={SCOPE_HINTS}
          scopeHelp={{ "library+mine": THOUGHTS_HELP }}
          searchExtra={<>
            <KeptClear kept={kept} testid="search-kept" onClear={() => { setQuery(""); setRound((n) => n + 1); }} />
            <span className="kbd" aria-hidden="true">Esc</span>
          </>}
          belowSearch={<div className="kq-row kq-overlay" data-testid="search-kept-bar">
            <KeptLine kept={kept} testid="search-kept" onPick={(q) => { setQuery(q); setRound((n) => n + 1); }} />
          </div>}
          emptyQueryNote={kept.recent.length > 0
            ? `Type to search. Your recent searches ${doc ? "for this document " : ""}stay above; pick one to bring back its results.`
            : "Type to search."}
          resultsNote={{ label: "Results", text: "Tick results, then act on them in the bar below. Favourite lives on the source itself." }}
          confirmOff={doc ? undefined : NO_DOC_ADD}
          scope={start}
          scopes={scopes}
          onScopeChange={(s) => { chose.current = true; setScopeNow(s.kind); kept.setScope(s.kind); }}
          initialQuery={query}
          onQueryChange={(q) => { setQuery(q); kept.setText(q); }}
          alreadyLinked={doc ? held ?? undefined : undefined}
          linkedWord="already in your document"
          linkedHiddenByDefault
          privateLabel="private to you"
          mineSearch={searchMyThoughts}
          ownSearch={searchMyDocuments}
          onOpen={(i) => void open(i)}
          keysHint={KEYS}
          confirmLabel={(n) => (n > 1 ? `Add all ${n} to references` : "Add to references")}
          onConfirm={(chosen) => void add(chosen)}
          footerExtra={(chosen) => (
            <button type="button" className="ip-btn" data-testid="search-save" disabled={busy || citable(chosen) === 0} onClick={() => void save(chosen)}>
              {citable(chosen) > 1 ? `Save ${citable(chosen)} for reading` : "Save for reading"}
            </button>
          )}
        />
        {!doc && <p className="meta" data-testid="search-nodoc">{NO_DOC_ADD} Open and Save for reading work without one.</p>}
        <div className="overlay-said" role="status" aria-live="polite" data-testid="search-said">
          {said?.kind === "note" && <p>{said.text}</p>}
          {said?.kind === "add" && <AddLine s={said.s} title={said.title} />}
          {said?.kind === "save" && <p>{saveLine(said.s)}</p>}
        </div>
      </div>
    </div>
  );
}

function AddLine({ s, title }: { s: AddSummary; title: string }) {
  const bits: string[] = [];
  if (s.added) bits.push(`Added ${s.added} to ${title}'s to-place list.`);
  if (s.already) bits.push(`${s.already} ${s.already === 1 ? "was" : "were"} already there.`);
  if (!s.added && !s.already && s.notAdded.length === 0) bits.push("Nothing was added.");
  return (
    <>
      <p data-testid="add-said">{bits.join(" ")}{s.stopped && " It stopped there."}</p>
      {s.notAdded.length > 0 && (
        <ul className="overlay-bad" data-testid="add-notadded">
          {s.notAdded.map((n, i) => <li key={i}>Not added: {n.title}: {n.why}.</li>)}
        </ul>
      )}
    </>
  );
}

function saveLine(s: SaveSummary): string {
  const t = [`Saved ${s.saved} for reading.`];
  if (s.notSaved) t.push(`${s.notSaved} could not be saved.`);
  if (s.skipped) t.push(`${s.skipped} ${s.skipped === 1 ? "is" : "are"} not a source or a claim, so was left out.`);
  if (s.stopped) t.push("It stopped there.");
  return t.join(" ");
}
