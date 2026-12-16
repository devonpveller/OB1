// THE item picker (rwr-picker): the one searchable, filterable, single- or multi-select list for choosing library
// items, reused by every screen that picks things. There is no other: test/picker-single.test.ts fails if a second
// picker or list-search component appears. It asks the shared search hook (search.ts, the Ctrl+K overlay's) and
// filters its answer with the shared model (model.ts).
//
// Privacy: nothing the picker shows is written anywhere - no storage, no URL, no module-level cache. A private row
// carries a "private" tag; the selected tray holds items in component state only.
// Keyboard: the search box is a combobox over the result list - Up/Down move, Enter picks, Ctrl+Enter confirms,
// Esc cancels; every filter, sort, tray and footer control is a button in the tab order.
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import {
  NO_FILTERS, anyFilter, applyFilters, bucketCount, countBy, inScope, keyOf, kindLabel, missingFacets, snippetParts, sortAvailable, sortItems,
  type DateBucket, type Filters, type PickerItem, type PickerScope, type QualityFloor, type SortKey, type Visibility,
} from "./model";
import { MIN_QUERY, useLibrarySearch, type MineSearch, type SearchCache } from "./search";
import "./picker.css";

export type ItemPickerProps = {
  mode: "single" | "multi";
  title?: string;
  /** what the screen is choosing for; shown under the title */
  subtitle?: string;
  /** the initial scope: the locked document's topics, the whole library, or the library and my thoughts */
  scope?: PickerScope;
  /** quick scopes offered as chips (the first is used when `scope` is not given) */
  scopes?: PickerScope[];
  onScopeChange?: (s: PickerScope) => void;
  initialQuery?: string;
  /** offer only items of these kinds (e.g. ["document"] when the screen is choosing a document): the same search, the same
   *  filters, the same tray - the rows of any other kind are dropped before anything is counted or shown */
  onlyKinds?: string[];
  defaultSelected?: PickerItem[];
  /** keys ("kind:id") the caller already holds; offered as "hide what is already linked" and marked on rows */
  alreadyLinked?: ReadonlySet<string>;
  /** the own-thoughts search (rwr-own-thoughts-search-api): asked only in the "library and my thoughts" scope */
  mineSearch?: MineSearch;
  /** the person's own other things (their documents), asked in EVERY scope (rwr-search) */
  ownSearch?: MineSearch;
  // ---- the Ctrl+K overlay's use of the picker (rwr-search): the same list, the same filters, the same tray ----
  /** given = Enter OPENS the active row (Ctrl+Enter still confirms the ticked ones), a double click opens a row, and Space ticks the
   *  row the arrow keys moved to (a space typed into the box is still a space until an arrow key is pressed) */
  onOpen?: (item: PickerItem) => void;
  /** the picker sits inside a dialog that is already named (the overlay): it adds no second dialog of its own */
  embedded?: boolean;
  /** what a row already held by the caller is called ("already in your document"); with `linkedHiddenByDefault` those rows start hidden,
   *  said in one line with a control that shows them */
  linkedWord?: string;
  linkedHiddenByDefault?: boolean;
  /** the words for a private row ("private to you") */
  privateLabel?: string;
  /** extra controls beside the confirm button, given what is ticked */
  footerExtra?: (chosen: PickerItem[]) => ReactNode;
  /** a line of its own under the footer controls (the screen's result words) */
  keysHint?: string;
  onQueryChange?: (q: string) => void;
  // ---- the Ctrl+K overlay's artboard words (rwr-search-fid, Search.dc.html): every one optional, every other screen draws what it always drew ----
  /** the word before the scope chips ("Looking in"; default "Start from") */
  scopeWord?: string;
  /** the chip's words per scope kind (the artboard's "Here: my document's topics"); a kind not named keeps scopeLabel's */
  scopeNames?: Partial<Record<PickerScope["kind"], string>>;
  /** one line beside the chips saying what the chosen scope looks in */
  scopeHints?: Partial<Record<PickerScope["kind"], string>>;
  /** a note under the chips for the chosen scope (what a thought is) */
  scopeHelp?: Partial<Record<PickerScope["kind"], ReactNode>>;
  /** drawn under the search row, before the scope chips (the kept-query line) */
  belowSearch?: ReactNode;
  /** drawn at the end of the search row (the x that clears the kept query, the Esc key) */
  searchExtra?: ReactNode;
  /** the line shown instead of the result list while the box holds no query */
  emptyQueryNote?: ReactNode;
  /** a label and a line above the results ("Results": what ticking does) */
  resultsNote?: { label: string; text: string };
  /** kind words start with a capital (Source, Claim, Topic page, Thought) */
  capKinds?: boolean;
  /** the confirm button is off, and this says why */
  confirmOff?: string;
  /** no title line: the dialog around the picker is already named and says what it is for */
  bare?: boolean;
  /** results held in memory for a query and scope (the caller's, dropped with the person): shown at once, then asked again */
  resultCache?: SearchCache;
  onChange?: (selected: PickerItem[]) => void;
  onConfirm: (selected: PickerItem[]) => void;
  onCancel?: () => void;
  confirmLabel?: (n: number) => string;
  /** test seam: the clock for the date filter */
  now?: number;
  debounceMs?: number;
};

const LIB: PickerScope = { kind: "library" };
const scopeKeyOf = (s: PickerScope) => s.kind;
export const scopeLabel = (s: PickerScope) =>
  s.kind === "library" ? "Whole library" : s.kind === "document" ? `From ${s.label}` : "Library and my thoughts";

const cap = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
// "12 Nov" (with the year when it is not this one): a date a person reads, not an ISO string
export function shortDate(iso: string | null | undefined, now: number = Date.now()): string {
  const t = iso ? Date.parse(iso) : NaN;
  if (Number.isNaN(t)) return "";
  const d = new Date(t);
  const base = d.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
  return d.getUTCFullYear() === new Date(now).getUTCFullYear() ? base : `${base} ${d.getUTCFullYear()}`;
}

const DATE_OPTS: [DateBucket, string][] = [["any", "Any time"], ["d30", "Last 30 days"], ["year", "This year"], ["older", "Before this year"]];
const QUALITY_OPTS: [QualityFloor, string][] = [["any", "Any"], ["medium", "Medium or better"], ["high", "High only"]];
const VIS_OPTS: [Visibility, string][] = [["all", "Everything I can see"], ["shared", "Shared"], ["private", "Private to me"]];
const SORT_OPTS: [SortKey, string][] = [["match", "Best match"], ["title", "Title A to Z"], ["newest", "Newest"], ["cited", "Most cited"]];

function toggle<T>(list: T[], v: T): T[] {
  return list.includes(v) ? list.filter((x) => x !== v) : [...list, v];
}

function FilterGroup({ name, children }: { name: string; children: ReactNode }) {
  return (
  <div className="ip-group" role="group" aria-label={name}>
    <div className="ip-gh">{name}</div>
    {children}
  </div>
  );
}
function Opt({ on, label: l, count, onClick }: { on: boolean; label: string; count?: number; onClick: () => void }) {
  return (
  <button type="button" className={"ip-opt" + (on ? " on" : "")} aria-pressed={on} onClick={onClick}>
    <span>{l}</span>
    {count !== undefined && <span className="ip-n">{count}</span>}
  </button>
  );
}

// THE private marker: every view the picker exports (ItemPicker's rows and tray, PickerResults' rows) renders a private
// item through this one component, so no view can show a private result unmarked (acceptance 3).
export function PrivateTag({ item, testId, label = "private" }: { item: Pick<PickerItem, "private">; testId?: string; label?: string }) {
  return item.private ? <span className="ip-tag priv" data-testid={testId}>{label}</span> : null;
}

export function ItemPicker(props: ItemPickerProps) {
  const { mode, scopes, alreadyLinked, mineSearch, onChange, onConfirm, onCancel } = props;
  const uid = useId();
  const [query, setQuery] = useState(props.initialQuery ?? "");
  const [scopeState, setScopeState] = useState<PickerScope>(props.scope ?? scopes?.[0] ?? LIB);
  const scope = scopeState; // `props.scope` is the INITIAL scope (remount with a key to reset it)
  const startFilters: Filters = props.linkedHiddenByDefault ? { ...NO_FILTERS, hideLinked: true } : NO_FILTERS;
  const [filters, setFilters] = useState<Filters>(startFilters);
  const [sort, setSort] = useState<SortKey>("match");
  const [sel, setSel] = useState<Map<string, PickerItem>>(() => new Map((props.defaultSelected ?? []).map((i) => [keyOf(i), i])));
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const trayRef = useRef<HTMLUListElement>(null);
  const trayHeadRef = useRef<HTMLElement>(null);
  const arrowed = useRef(false); // an arrow key moved the row since the last character typed: Space then ticks (overlay mode)
  const focusAfter = useRef<number | null>(null); // tray index to focus after a keyboard removal (-1 = the heading)

  // the screen may learn the document's topics after the picker is up (the overlay reads them): the chosen document scope takes them
  const docScope = scopes?.find((x) => x.kind === "document");
  const docTopicsKey = docScope && docScope.kind === "document" ? docScope.label + "\u0000" + docScope.topics.join("\u0000") : "";
  useEffect(() => {
    if (docScope && docScope.kind === "document") setScopeState((cur) => (cur.kind === "document" && cur.label === docScope.label ? docScope : cur));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docTopicsKey]);
  const found = useLibrarySearch(query, scope, { mineSearch, ownSearch: props.ownSearch, debounceMs: props.debounceMs, cache: props.resultCache });
  const ctx = useMemo(() => ({ now: props.now ?? Date.now(), linked: alreadyLinked }), [props.now, alreadyLinked]);
  const onlyKinds = props.onlyKinds;
  const pool = useMemo(() => found.items.filter((i) => inScope(i, scope) && (!onlyKinds || onlyKinds.includes(i.kind))), [found.items, scope, onlyKinds]);
  const shown = useMemo(() => sortItems(applyFilters(pool, filters, ctx), sort), [pool, filters, ctx, sort]);
  const missing = useMemo(() => missingFacets(pool), [pool]);

  const kindOpts = useMemo(() => countBy(pool, filters, ctx, "kinds", (i) => [i.kind]), [pool, filters, ctx]);
  const typeOpts = useMemo(() => countBy(pool, filters, ctx, "types", (i) => (i.type ? [i.type] : [])), [pool, filters, ctx]);
  const stateOpts = useMemo(() => countBy(pool, filters, ctx, "states", (i) => (i.lifecycle ? [i.lifecycle] : [])), [pool, filters, ctx]);
  const topicOpts = useMemo(() => countBy(pool, filters, ctx, "topics", (i) => i.topics ?? []), [pool, filters, ctx]);
  const hasPrivate = pool.some((i) => i.private);
  const linkedHere = alreadyLinked ? pool.filter((i) => alreadyLinked.has(keyOf(i))).length : 0;
  const linkedWord = props.linkedWord ?? "already linked";
  const privWord = props.privateLabel ?? "private";
  const kl = (k: string) => (props.capKinds ? cap(kindLabel(k)) : kindLabel(k));
  const hasDate = !missing.includes("date") && pool.length > 0;
  const hasQuality = !missing.includes("quality") && pool.length > 0;

  const setF = (patch: Partial<Filters>) => { setFilters((f) => ({ ...f, ...patch })); setActive(0); };
  const setSelection = (m: Map<string, PickerItem>) => { setSel(m); onChange?.([...m.values()]); };
  const pick = (i: PickerItem) => {
    const k = keyOf(i);
    if (mode === "single") return setSelection(new Map([[k, i]]));
    const m = new Map(sel);
    if (m.has(k)) m.delete(k); else m.set(k, i);
    setSelection(m);
  };
  const remove = (k: string) => {
    const at = [...sel.keys()].indexOf(k);
    focusAfter.current = sel.size <= 1 ? -1 : Math.min(at, sel.size - 2); // the item that takes its place, else the one before
    const m = new Map(sel); m.delete(k); setSelection(m);
  };
  const clearSel = () => { focusAfter.current = -1; setSelection(new Map()); };
  // the removed button is gone: put keyboard focus on the next tray item (or the tray heading), never on <body>
  useEffect(() => {
    const at = focusAfter.current;
    if (at === null) return;
    focusAfter.current = null;
    const btns = trayRef.current?.querySelectorAll<HTMLElement>("button");
    (at >= 0 && btns && btns[at] ? btns[at] : trayHeadRef.current)?.focus();
  }, [sel]);
  const chosen = [...sel.values()];
  const confirm = () => { if (chosen.length && !props.confirmOff) onConfirm(chosen); };

  const listId = `${uid}-list`;
  const optId = (n: number) => `${uid}-opt-${n}`;
  const at = Math.min(active, Math.max(shown.length - 1, 0));
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown") { e.preventDefault(); arrowed.current = true; setActive(Math.min(at + 1, shown.length - 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); arrowed.current = true; setActive(Math.max(at - 1, 0)); }
    else if (e.key === " " && props.onOpen && arrowed.current && shown[at]) { e.preventDefault(); pick(shown[at]); }
    else if (e.key === "Home" && e.ctrlKey) { e.preventDefault(); setActive(0); }
    else if (e.key === "End" && e.ctrlKey) { e.preventDefault(); setActive(Math.max(shown.length - 1, 0)); }
    else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); confirm(); }
    else if (e.key === "Enter") { e.preventDefault(); if (shown[at]) { if (props.onOpen) props.onOpen(shown[at]); else pick(shown[at]); } }
    else if (e.key === "Escape") { e.preventDefault(); onCancel?.(); }
  };

  const privCount = chosen.filter((i) => i.private).length;
  const n = chosen.length;
  const label = props.confirmLabel ? props.confirmLabel(n) : mode === "single" ? "Use this" : `Use these ${n}`;
  const q = found.query;
  const tooShort = q.length < MIN_QUERY;

  return (
    <section className="ip" role={props.embedded ? "region" : "dialog"} aria-label={props.title ?? "Find items"} data-testid="picker" data-mode={mode} onKeyDown={(e) => { if (e.key === "Escape" && e.target !== inputRef.current) onCancel?.(); }}>
      {!props.bare && (
        <header className="ip-head">
          <h2>{props.title ?? "Find items"}</h2>
          {props.subtitle && <span className="ip-meta">{props.subtitle}</span>}
          {onCancel && <button type="button" className="ip-btn" onClick={onCancel}>Cancel</button>}
        </header>
      )}

      <div className={"ip-search" + (props.searchExtra ? " has-x" : "")}>
        <input
          ref={inputRef}
          autoFocus
          type="search"
          role="combobox"
          aria-expanded={shown.length > 0}
          aria-controls={listId}
          aria-activedescendant={shown.length ? optId(at) : undefined}
          aria-autocomplete="list"
          aria-label="Search the library"
          placeholder="Search titles, claims and topics"
          value={query}
          onChange={(e) => { arrowed.current = false; setQuery(e.target.value); setActive(0); props.onQueryChange?.(e.target.value); }}
          onKeyDown={onKey}
          data-testid="picker-q"
        />
        {props.searchExtra}
      </div>
      {props.belowSearch}

      {(scopes && scopes.length > 0) && (
        <div className="ip-scopes" role="group" aria-label={props.scopeWord ?? "Start from"}>
          <span className="ip-meta">{props.scopeWord ?? "Start from"}</span>
          {scopes.map((s) => {
            const on = scopeKeyOf(s) === scopeKeyOf(scope) && (s.kind !== "document" || (scope.kind === "document" && scope.label === s.label));
            return (
              <button key={scopeKeyOf(s) + (s.kind === "document" ? s.label : "")} type="button" className={"ip-pill" + (on ? " on" : "") + (s.kind === "document" ? " here" : "")} aria-pressed={on}
                onClick={() => { setScopeState(s); props.onScopeChange?.(s); setActive(0); }}>{props.scopeNames?.[s.kind] ?? scopeLabel(s)}</button>
            );
          })}
          {props.scopeHints?.[scope.kind] && <span className="ip-meta ip-hint" data-testid="picker-scope-hint">{props.scopeHints[scope.kind]}</span>}
        </div>
      )}
      {props.scopeHelp?.[scope.kind] && <div className="ip-help" data-testid="picker-scope-help">{props.scopeHelp[scope.kind]}</div>}
      {scope.kind === "document" && scope.topics.length > 0 && (
        <p className="ip-note" data-testid="picker-scope-note">
          Topics: {scope.topics.join(", ")}.{missing.includes("topic") && pool.length > 0 ? " The search does not return topics yet, so this shows the whole library." : ""}
        </p>
      )}
      {scope.kind === "document" && scope.topics.length === 0 && (
        <p className="ip-note" data-testid="picker-scope-note">This document has no topics to narrow by yet, so this shows the whole library.</p>
      )}
      {found.mineUnavailable && <p className="ip-note" data-testid="picker-mine-note">Your own thoughts are not searchable here yet; showing the library only.</p>}
      {found.ownUnavailable && <p className="ip-note" data-testid="picker-own-note">Your documents could not be searched just now; showing the rest.</p>}

      <div className="ip-body">
        <div className="ip-filters" role="group" aria-label="Filters">
          <FilterGroup name="Kind">
            {kindOpts.length === 0 && <span className="ip-meta">Search first.</span>}
            {kindOpts.map((o) => <Opt key={o.value} on={filters.kinds.includes(o.value)} label={kl(o.value)} count={o.count} onClick={() => setF({ kinds: toggle(filters.kinds, o.value) })} />)}
          </FilterGroup>
          {typeOpts.length > 0 && (
            <FilterGroup name="Type">
              {typeOpts.map((o) => <Opt key={o.value} on={filters.types.includes(o.value)} label={o.label} count={o.count} onClick={() => setF({ types: toggle(filters.types, o.value) })} />)}
            </FilterGroup>
          )}
          {stateOpts.length > 1 && (
            <FilterGroup name="State">
              {stateOpts.map((o) => <Opt key={o.value} on={filters.states.includes(o.value)} label={o.label} count={o.count} onClick={() => setF({ states: toggle(filters.states, o.value) })} />)}
            </FilterGroup>
          )}
          {topicOpts.length > 0 && (
            <FilterGroup name="Topics (any of)">
              {topicOpts.map((o) => <Opt key={o.value} on={filters.topics.includes(o.value)} label={o.label} count={o.count} onClick={() => setF({ topics: toggle(filters.topics, o.value) })} />)}
            </FilterGroup>
          )}
          {hasDate && (
            <FilterGroup name="When">
              {DATE_OPTS.map(([v, l]) => <Opt key={v} on={filters.date === v} label={l} count={bucketCount(pool, filters, ctx, "date", v)} onClick={() => setF({ date: v })} />)}
            </FilterGroup>
          )}
          {hasQuality && (
            <FilterGroup name="Quality">
              {QUALITY_OPTS.map(([v, l]) => <Opt key={v} on={filters.quality === v} label={l} count={bucketCount(pool, filters, ctx, "quality", v)} onClick={() => setF({ quality: v })} />)}
            </FilterGroup>
          )}
          {hasPrivate && (
            <FilterGroup name="Who can see it">
              {VIS_OPTS.map(([v, l]) => <Opt key={v} on={filters.visibility === v} label={l} count={bucketCount(pool, filters, ctx, "visibility", v)} onClick={() => setF({ visibility: v })} />)}
            </FilterGroup>
          )}
          {alreadyLinked && props.linkedWord === undefined && (
            <FilterGroup name="Already linked">
              <label className="ip-switch">
                <input type="checkbox" checked={filters.hideLinked} onChange={(e) => setF({ hideLinked: e.target.checked })} />
                <span>{filters.hideLinked ? "Hidden" : "Shown, and marked"}</span>
              </label>
            </FilterGroup>
          )}
          {alreadyLinked && props.linkedWord !== undefined && (
            <FilterGroup name={linkedWord}>
              <p className="ip-linked" data-testid="linked-line">
                <span data-testid="linked-state">{filters.hideLinked ? `${linkedWord}: hidden${linkedHere ? ` (${linkedHere})` : ""}` : `${linkedWord}: shown and marked`}</span>{" "}
                <button type="button" className="ip-btn" aria-pressed={!filters.hideLinked} data-testid="linked-toggle" onClick={() => setF({ hideLinked: !filters.hideLinked })}>{filters.hideLinked ? "show" : "hide"}</button>
              </p>
            </FilterGroup>
          )}
          {missing.length > 0 && <p className="ip-note" data-testid="picker-missing">Filters by {missing.join(", ")} appear when the search returns them.</p>}
          <button type="button" className="ip-btn" onClick={() => { setFilters(startFilters); setSort("match"); setActive(0); }} disabled={!anyFilter(filters, startFilters) && sort === "match"}>Clear all filters</button>
        </div>

        <div className="ip-results">
          {props.resultsNote && !tooShort && (
            <div className="ip-rn"><span className="ip-lab">{props.resultsNote.label}</span><span className="ip-meta">{props.resultsNote.text}</span></div>
          )}
          {props.emptyQueryNote && q === "" && <div className="ip-note ip-eq" data-testid="picker-empty-query">{props.emptyQueryNote}</div>}
          <div className="ip-bar">
            <strong aria-live="polite" data-testid="picker-count">{tooShort ? "Type at least two letters" : found.loading ? "Searching" : `${shown.length} ${shown.length === 1 ? "match" : "matches"}`}</strong>
            {!tooShort && !found.loading && pool.length !== shown.length && <span className="ip-meta">of {pool.length} found</span>}
            <span className="ip-meta ip-sortl">Sort</span>
            <div className="ip-seg" role="group" aria-label="Sort">
              {SORT_OPTS.map(([v, l]) => {
                const ok = sortAvailable(pool, v);
                return <button key={v} type="button" className={"ip-sg" + (sort === v ? " on" : "")} aria-pressed={sort === v} disabled={!ok} title={ok ? undefined : "The search does not return this yet"} onClick={() => setSort(v)}>{l}</button>;
              })}
            </div>
          </div>
          {found.error && <p className="ip-note ip-err" role="alert">The search did not answer ({found.error}). Try again.</p>}
          <ul id={listId} role="listbox" aria-label="Results" aria-multiselectable={mode === "multi"} className="ip-list" data-testid="picker-list">
            {shown.map((i, idx) => {
              const k = keyOf(i);
              const on = sel.has(k);
              const linked = alreadyLinked?.has(k);
              return (
                <li key={k} id={optId(idx)} role="option" aria-selected={on} className={"ip-row" + (on ? " sel" : "") + (idx === at ? " act" : "")} data-key={k} onClick={() => { pick(i); setActive(idx); inputRef.current?.focus(); }}
                  onDoubleClick={props.onOpen ? () => props.onOpen!(i) : undefined}>
                  <span className={"ip-cb" + (mode === "single" ? " radio" : "")} aria-hidden="true">{on ? "✓" : ""}</span>
                  <span className="ip-main">
                    <span className="ip-line">
                      <span className="ip-title">{i.title}</span>
                      <span className="ip-tag ip-kind">{kl(i.kind)}</span>
                      {i.type && <span className="ip-meta">{i.type}</span>}
                      {i.kind !== "thought" && <PrivateTag item={i} testId="private-tag" label={privWord} />}
                      {linked && <span className="ip-tag linked">{linkedWord}</span>}
                    </span>
                    {i.kind === "thought"
                      ? <span className="ip-meta ip-blk ip-tl" data-testid="thought-line">{"captured"}{i.source ? <>{" from "}<bdi>{i.source}</bdi></> : null}{`${i.date ? " \u00b7 " + shortDate(i.date, ctx.now) : ""} \u00b7 `}<PrivateTag item={i} testId="private-tag" label={privWord} /></span>
                      : (i.author || i.date) && <span className="ip-meta ip-blk">{[i.author, i.date?.slice(0, 10)].filter(Boolean).join(" · ")}</span>}
                    {i.topics && i.topics.length > 0 && <span className="ip-chips">{i.topics.map((t) => <span className="ip-chip" key={t}>{t}</span>)}</span>}
                    {i.snippet && <span className="ip-snip">{snippetParts(i.snippet).map((p, n) => (p.hl ? <mark key={n}>{p.text}</mark> : <span key={n}>{p.text}</span>))}</span>}
                  </span>
                  <span className="ip-side">
                    {i.quality && <span className={"ip-tag q-" + i.quality.toLowerCase()}>{i.quality}</span>}
                    {i.citedBy != null && <span className="ip-meta">{i.citedBy ? `in ${i.citedBy} of your documents` : "not in your documents"}</span>}
                  </span>
                </li>
              );
            })}
          </ul>
          {!tooShort && !found.loading && !found.error && shown.length === 0 && <p className="ip-note" data-testid="picker-empty">Nothing matches. Loosen a filter or change the search.</p>}
        </div>

        <div className="ip-tray" role="group" aria-label="Selected">
          <div className="ip-trayh">
            <strong data-testid="picker-nsel" ref={trayHeadRef} tabIndex={-1}>Selected ({n})</strong>
            {n > 0 && <button type="button" className="ip-btn" onClick={clearSel}>Clear</button>}
          </div>
          <span className="ip-meta">{n ? (mode === "single" ? "Picking another one replaces it." : "Review before using; × takes one out.") : mode === "single" ? "Pick one." : "Pick as many as you like. They stay here while you search and filter."}</span>
          <ul className="ip-tl" data-testid="picker-tray" ref={trayRef}>
            {chosen.map((i) => (
              <li key={keyOf(i)} className="ip-ti" data-key={keyOf(i)}>
                <span className="ip-main">
                  <span className="ip-title">{i.title}</span>
                  <span className="ip-meta ip-blk">{kindLabel(i.kind)}{i.private && " "}<PrivateTag item={i} label={privWord} /></span>
                </span>
                <button type="button" className="ip-btn" aria-label={`Remove ${i.title}`} onClick={() => remove(keyOf(i))}>{"×"}</button>
              </li>
            ))}
          </ul>
          {privCount > 0 && <p className="ip-note"><span className="ip-tag priv">private</span> {privCount} private item{privCount === 1 ? "" : "s"}: they work for you, but anything built from them is not shareable until they are removed.</p>}
        </div>
      </div>

      <footer className="ip-foot">
        <span className="ip-meta ip-kbd" data-testid="picker-keys">{props.keysHint ?? "Up/Down move \u00b7 Enter picks \u00b7 Ctrl+Enter confirms \u00b7 Esc cancels"}</span>
        {onCancel && <button type="button" className="ip-btn" onClick={onCancel}>Cancel</button>}
        {props.footerExtra?.(chosen)}
        <button type="button" className="ip-btn pri" disabled={n === 0 || !!props.confirmOff} title={props.confirmOff} onClick={confirm} data-testid="picker-ok">{label}</button>
      </footer>
    </section>
  );
}

// The picker's read-only results view, for a screen that OPENS what it finds instead of picking it (Home's ask box in
// phase 0; rwr-quick-ask later). It is the picker, not a second list search: the same hook (useLibrarySearch), the
// same query shape (searchUrl, with an optional smaller `limit`), the same hit mapping (itemFromHit, snippetParts).
// The screen supplies only the submitted query and the link a row opens; remount it (a `key`) to ask again.
export type PickerResultsProps = {
  /** the submitted query; shorter than MIN_QUERY asks nothing */
  query: string;
  scope?: PickerScope;
  /** at most this many per kind (clamped to the route's ceiling) */
  limit?: number;
  /** the list's accessible name */
  label: string;
  /** wraps a row's content in the screen's own link (the screen decides where a hit goes); the private marker is
   *  drawn by the picker beside it, never handed to the screen */
  open: (item: PickerItem, content: ReactNode) => ReactNode;
  /** an optional control drawn BESIDE a row (the Save buttons): it is given the item and decides for itself whether it applies */
  extra?: (item: PickerItem) => ReactNode;
  /** prefix for the empty / failed lines' test ids: `${testId}-none`, `${testId}-failed` */
  testId?: string;
  debounceMs?: number;
};

export function PickerResults({ query, scope = LIB, limit, label, open, extra, testId = "picker-results", debounceMs = 0 }: PickerResultsProps) {
  const found = useLibrarySearch(query, scope, { limit, debounceMs });
  const q = query.trim();
  if (q.length < MIN_QUERY) return null;
  const done = !found.loading && found.query === q;
  if (found.loading || !done) return <p className="meta">Searching...</p>;
  if (found.error) return <p className="meta" data-testid={testId + "-failed"}>The search did not answer. Try again.</p>;
  const shown = found.items.filter((i) => inScope(i, scope));
  if (shown.length === 0) return <p className="empty" data-testid={testId + "-none"}>Nothing in the library matches "{q}".</p>;
  return (
    <ul className="hits" aria-label={label}>
      {shown.map((i) => {
        const snip = snippetParts(i.snippet).map((p) => p.text).join("");
        return (
          <li key={keyOf(i)} className="ip-rrow">
            {open(i, <>
              <span className="row-main"><span className="row-title">{i.title || "(untitled)"}</span>{snip && <span className="meta">{snip}</span>}</span>
              <span className="pill">{i.kind}</span>
            </>)}
            {/* the picker's own marker, BESIDE what the screen renders: a screen cannot drop it (rwr-picker-r2 F2) */}
            <PrivateTag item={i} testId="private-tag" />
            {extra?.(i)}
          </li>
        );
      })}
    </ul>
  );
}
