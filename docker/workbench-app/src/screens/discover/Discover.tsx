// The Discover tab (rwr-lib-discover): the library as a map of topics. Neighbourhoods are bubbles (size = how much material); click one
// to step inside (its pages, drawn and listed); click a page to make it the centre, with how its claims connect to it and to other
// sources; breadcrumbs and Step back return to the EXACT earlier view (the same neighbourhood, centre and zoom).
//
// What is drawn as a connection has a type the contract sent (a claim's edge_type) - nothing is guessed. A page link has no type in the
// contract, so no page link is ever drawn. The neighbourhoods are the library's topics as the server counts them. Sends nothing to any model; reads only (the one write is
// "Use in a document...", a cite added to a document's To place list, the Library's own call).
//
// Everything below belongs to ONE person: a different person gets a new tree (key = subject), so the view, the centre, the picker and
// the result of the last person are gone with the old tree. Nothing is stored in the browser, put in the page title or the address.
import { memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Link } from "../../shell/Link";
import { ItemPicker, type PickerItem } from "../../components/picker";
import { getLockedDocument, stateEpoch, subscribeState } from "../../lib/state";
import { titles } from "../../lib/recent";
import { startResearchBuilt, discussionBuilt } from "../../lib/features";
import { OUTCOME_WHY, STATE_TEXT, addToPlace, chipLabel, itemUrl, searchMyDocuments, type ChipState } from "../library/library-data";
import {
  WORLD_H, WORLD_W, bubbles, connectionsOf, edgeWord, fit, isActive, memberLayout, panBy, zoomAt,
  type Bubble, type ClaimRow, type Hood, type Placed, type PNode, type Vp,
} from "./discover-model";
import {
  JOINED, readClaimsOf, readHood, readJoined, readLibrary, readPagesNear, readRecentWeek, readTopicsOf, readWaiting, sourceIdOf, whyFailed,
  type Library, type RecentWeek, type Topic, type TopicPage, type Waiting,
} from "./discover-data";
import { dayOfInstant, inRange, type Range } from "../../lib/timeline";
import { FocusView, type ChipKind } from "./Focus";
import { claimNeighbours, drawnOf, reportNeighbours, sourceNeighbours, topicNeighbours, type FocusNbr, type Names } from "./focus-model";
import { readReportsOf, reportDate, reportTitle, type LinkedReports } from "./report-data";
import { ReportPanel } from "./ReportPanel";
import "./discover.css";

type Ref =
  | { kind: "source"; id: string; title: string; lifecycle: string | null }
  | { kind: "claim"; claim: ClaimRow; sourceId: string }
  | { kind: "topic"; slug: string; title: string };
type Snap = { level: "map" } | { level: "hood"; hood: string } | { level: "centre"; ref: Ref; hood: string | null };
type Crumb = { snap: Snap; vp: Vp; label: string };
type Load<T> = { s: "loading" } | { s: "failed" } | { s: "ready"; v: T };
type TopicsLoad = { s: "loading" } | { s: "failed"; why: string } | { s: "ready"; v: Topic[] };

const refKey = (r: Ref) => (r.kind === "source" ? `source:${r.id}` : r.kind === "claim" ? `claim:${r.claim.id}` : `topic:${r.slug}`);
const lifecycleState = (lc: string | null): ChipState => (lc === "suppressed" || lc === "unlinked" || lc === "erased" ? lc : "active");

// What a page is called on screen: its title when it is active material, its STATE (never its title) when it is not.
export function labelOf(n: { cls: string; id: string; title: string; lifecycle: string | null }): string {
  if (n.cls !== "source") return n.title.trim() || "a topic page";
  const id = sourceIdOf(n.id) ?? n.id;
  if (isActive(n)) return n.title.trim() || `Source ${id.slice(0, 8)}`;
  return chipLabel({ kind: "source", id }, lifecycleState(n.lifecycle));
}

export type DiscoverProps = { subject: string | null; whoAnswered: boolean; range?: Range | null; onHidden?: (n: number) => void };
export function Discover(props: DiscoverProps) {
  if (!props.subject) {
    return props.whoAnswered
      ? <p className="card meta" data-testid="dv-nobody">Could not tell who you are, so nothing is shown.</p>
      : <p className="card meta" role="status" data-testid="dv-waiting">Checking who you are...</p>;
  }
  return <DiscoverFor key={props.subject} range={props.range ?? null} onHidden={props.onHidden} />;
}

function DiscoverFor({ range, onHidden }: { range: Range | null; onHidden?: (n: number) => void }) {
  const filters = filtersOf(window.location.search); // read each render: removing the chip (a link to /library) clears it
  const [lib, setLib] = useState<Load<Library>>({ s: "loading" });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    const epoch = stateEpoch();
    setLib({ s: "loading" });
    readLibrary().then(
      (v) => { if (live && epoch === stateEpoch()) setLib({ s: "ready", v }); },
      () => { if (live && epoch === stateEpoch()) setLib({ s: "failed" }); },
    );
    return () => { live = false; };
  }, [tick]);

  const hoods = useMemo(() => (lib.s === "ready" ? lib.v.hoods : []), [lib]);
  const layout = useMemo(() => bubbles(hoods), [hoods]);
  const hoodCache = useRef(new Map<string, { members: PNode[]; truncated: boolean }>()); // what stepping in read, so a breadcrumb back shows the same pages
  const pendingFit = useRef(false); // a fresh step into a neighbourhood is fitted when its pages arrive; a breadcrumb back is restored exactly

  const [cur, setCur] = useState<Snap>({ level: "map" });
  const [trail, setTrail] = useState<Crumb[]>([]);
  const [vp, setVp] = useState<Vp>({ x: WORLD_W / 2, y: WORLD_H / 2, k: 1 });
  const live = useRef<Vp>(vp);
  const hoodOf = (key: string | null) => hoods.find((h) => h.key === key) ?? null;
  const fitMembers = (placed: Placed[]) => fit(placed.map((p) => ({ x: p.x, y: p.y, r: 9 })));
  const homeVp = (s: Snap): Vp => {
    if (s.level === "map") return fit(layout.shown.map((b) => ({ x: b.x, y: b.y, r: b.r })));
    if (s.level === "hood") {
      const got = hoodCache.current.get(s.hood);
      if (got) return fitMembers(memberLayout(got.members));
      pendingFit.current = true;
    }
    return live.current;
  };
  const setView = (v: Vp) => { live.current = v; setVp(v); };
  // the first draw of the map: fitted to what was read
  useEffect(() => { if (lib.s === "ready") setView(fit(layout.shown.map((b) => ({ x: b.x, y: b.y, r: b.r })))); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [layout]);

  const labelOfSnap = (s: Snap): string => {
    if (s.level === "map") return "Library map";
    if (s.level === "hood") return hoodOf(s.hood)?.title ?? "A neighbourhood";
    return s.ref.kind === "source" ? labelOf({ cls: "source", id: `content/source/${s.ref.id}`, title: s.ref.title, lifecycle: s.ref.lifecycle })
      : s.ref.kind === "claim" ? "A claim" : s.ref.title || "A topic page";
  };
  const go = (next: Snap) => {
    const crumb: Crumb = { snap: cur, vp: live.current, label: labelOfSnap(cur) }; // taken NOW: the updater below runs after the view is replaced
    setTrail((t) => [...t, crumb]);
    setCur(next);
    setView(homeVp(next));
  };
  // a topic bubble opens the topic's focus picture straight away (rwr-discover-bubble); the same step from the map list
  const openTopic = (h: Hood) => go({ level: "centre", hood: h.key, ref: { kind: "topic", slug: h.key, title: h.title } });
  // "Show all pages": the picture is REPLACED by the overview of the topic's pages (no second crumb for the same topic); Step back then goes to the map
  const showAll = (next: Snap) => { setCur(next); setView(homeVp(next)); };
  const back = (to: number) => { // to = how many earlier views stay on the trail; the view at that index is restored exactly
    const c = trail[to];
    if (!c) return;
    pendingFit.current = false;
    setTrail(trail.slice(0, to));
    setCur(c.snap);
    setView(c.vp);
  };

  return (
    <section className="discover" aria-labelledby="h-discover" data-testid="discover">
      <h2 id="h-discover">Discover</h2>
      <p className="meta">The shared library as a map of topics. A bigger bubble holds more material. Click one to step inside.</p>
      {(filters.added || filters.backing) && (
        <div className="dv-filters" data-testid="dv-filters">
          {filters.added && <AddedWeek />}
          {filters.backing && <BackedByOne />}
        </div>
      )}
      {lib.s === "loading" && <p className="meta" role="status" data-testid="dv-loading">Reading the library.</p>}
      {lib.s === "failed" && (
        <p className="err" role="alert" data-testid="dv-error">
          The library could not be read just now. Nothing is shown rather than an empty map.{" "}
          <button type="button" onClick={() => setTick((n) => n + 1)} data-testid="dv-retry">Try again</button>
        </p>
      )}
      {lib.s === "ready" && lib.v.hoods.length === 0 && <p className="empty" data-testid="dv-empty">Nothing in the library to map yet.</p>}
      {lib.s === "ready" && lib.v.hoods.length > 0 && (
        <>
          {lib.v.total > layout.shown.length && (
            <p className="note" role="status" data-testid="dv-truncated">Showing the {layout.shown.length} topics with the most sources, of {lib.v.total.toLocaleString("en-US")} topics in the library.</p>
          )}
          <nav aria-label="Where you are" className="dv-trail" data-testid="dv-trail">
            <ol className="dv-crumbs">
              {trail.map((c, i) => (
                <li key={i}><button type="button" className="dv-crumb" data-testid="dv-crumb" onClick={() => back(i)}>{c.label}</button></li>
              ))}
              <li><span aria-current="location" data-testid="dv-here">{labelOfSnap(cur)}</span></li>
            </ol>
            {trail.length > 0 && <button type="button" data-testid="dv-back" onClick={() => back(trail.length - 1)}>Step back</button>}
          </nav>

          {cur.level === "map" && range && <p className="note" role="status" data-testid="dv-range-note">The time filter works inside a neighbourhood. The bubbles count everything the library holds.</p>}
          {cur.level === "map" && (
            <Canvas key="map" vp={vp} live={live} setView={setView} level="map" label={`Map of ${layout.shown.length} neighbourhoods`}>
              <BubbleLayer shown={layout.shown} onPick={openTopic} />
            </Canvas>
          )}
          {cur.level === "map" && <HoodList hoods={hoods} onPick={openTopic} />}

          {cur.level === "hood" && hoodOf(cur.hood) && (
            <HoodView hood={hoodOf(cur.hood)!} cache={hoodCache.current} range={range} onHidden={onHidden} vp={vp} live={live} setView={setView}
              onLoaded={(placed) => { if (pendingFit.current) { pendingFit.current = false; setView(fitMembers(placed)); } }}
              onPick={(n) => go({ level: "centre", hood: cur.hood, ref: refOfNode(n) })} />
          )}
          {cur.level === "hood" && !hoodOf(cur.hood) && <p className="err" data-testid="dv-lost">That neighbourhood is not in what was read now. Step back.</p>}

          {cur.level === "centre" && (
            <Centre key={refKey(cur.ref)} refx={cur.ref} from={cameFrom(trail)} range={range} onGo={(ref) => go({ level: "centre", hood: cur.hood, ref })}
              onAll={cur.ref.kind === "topic" && hoodOf(cur.ref.slug) ? () => showAll({ level: "hood", hood: (cur.ref as { slug: string }).slug }) : undefined} />
          )}
        </>
      )}
    </section>
  );
}

// the key (as a neighbour's key) of the view you came from: the previous centre, or the topic whose neighbourhood you stepped in from
const cameFrom = (trail: Crumb[]): string | null => {
  const s = trail[trail.length - 1]?.snap;
  return !s || s.level === "map" ? null : s.level === "hood" ? `topic:${s.hood}` : refKey(s.ref);
};

// a report never becomes the centre (its card opens instead), so it has no Ref
const refOfPayload = (p: Exclude<FocusNbr["payload"], { kind: "report" }>, sourceId: string): Ref =>
  p.kind === "source" ? { kind: "source", id: p.id, title: p.title, lifecycle: p.lifecycle }
    : p.kind === "claim" ? { kind: "claim", claim: p.claim, sourceId } : { kind: "topic", slug: p.slug, title: p.title };

const refOfNode = (n: PNode): Ref =>
  n.cls === "source"
    ? { kind: "source", id: sourceIdOf(n.id) ?? n.id, title: n.title, lifecycle: n.lifecycle }
    : { kind: "topic", slug: n.id, title: n.title };

// ── the canvas: a pan and a zoom over an SVG; the layer inside is memoised, so panning only moves one transform ──
function Canvas(p: { vp: Vp; live: { current: Vp }; setView: (v: Vp) => void; level: "map" | "hood"; label: string; children: React.ReactNode; hoodKey?: string }) {
  const svg = useRef<SVGSVGElement>(null);
  const g = useRef<SVGGElement>(null);
  const drag = useRef<{ x: number; y: number; vp0: Vp; moved: boolean } | null>(null);
  const moved = useRef(false);
  const raf = useRef(0);
  const setLive = (v: Vp) => {
    p.live.current = v;
    g.current?.setAttribute("transform", `translate(${v.x} ${v.y}) scale(${v.k})`);
    if (svg.current) { svg.current.setAttribute("data-zoom", v.k.toFixed(3)); svg.current.setAttribute("data-x", v.x.toFixed(1)); svg.current.setAttribute("data-y", v.y.toFixed(1)); }
  };
  const commit = () => { cancelAnimationFrame(raf.current); raf.current = requestAnimationFrame(() => p.setView(p.live.current)); };
  const scale = () => { const r = svg.current?.getBoundingClientRect(); return r && r.width ? WORLD_W / r.width : 1; };
  const at = (cx: number, cy: number) => { const r = svg.current?.getBoundingClientRect(); return r && r.width ? { x: (cx - r.left) * (WORLD_W / r.width), y: (cy - r.top) * (WORLD_H / r.height) } : { x: WORLD_W / 2, y: WORLD_H / 2 }; };
  useEffect(() => () => cancelAnimationFrame(raf.current), []);
  // a wheel zoom needs preventDefault (the page must not scroll under the map), which React's own wheel listener cannot do (passive)
  useEffect(() => {
    const el = svg.current;
    if (!el) return;
    const on = (e: WheelEvent) => { e.preventDefault(); const c = at(e.clientX, e.clientY); setLive(zoomAt(p.live.current, c.x, c.y, e.deltaY < 0 ? 1.15 : 1 / 1.15)); commit(); };
    el.addEventListener("wheel", on, { passive: false });
    return () => el.removeEventListener("wheel", on);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const zoom = (f: number) => { const v = zoomAt(p.live.current, WORLD_W / 2, WORLD_H / 2, f); p.setView(v); };
  return (
    <div className="dv-canvas">
      <div className="dv-tools" role="group" aria-label="Zoom the map">
        <button type="button" data-testid="dv-zoom-in" onClick={() => zoom(1.25)}>Zoom in</button>
        <button type="button" data-testid="dv-zoom-out" onClick={() => zoom(0.8)}>Zoom out</button>
        <span className="meta" data-testid="dv-zoom-level">{Math.round(p.vp.k * 100)}%</span>
      </div>
      <svg ref={svg} className="dv-svg" viewBox={`0 0 ${WORLD_W} ${WORLD_H}`} role="group" aria-label={p.label} data-testid="dv-map" data-level={p.level}
        data-zoom={p.vp.k.toFixed(3)} data-x={p.vp.x.toFixed(1)} data-y={p.vp.y.toFixed(1)}
        onPointerDown={(e) => { if (e.button !== 0) return; drag.current = { x: e.clientX, y: e.clientY, vp0: p.live.current, moved: false }; moved.current = false; }}
        onPointerMove={(e) => {
          const d = drag.current; if (!d) return;
          const dx = e.clientX - d.x, dy = e.clientY - d.y;
          if (!d.moved && Math.hypot(dx, dy) < 4) return;
          if (!d.moved) { d.moved = true; moved.current = true; try { svg.current?.setPointerCapture?.(e.pointerId); } catch { /* not every environment can */ } }
          const s = scale();
          setLive(panBy(d.vp0, dx * s, dy * s));
        }}
        onPointerUp={() => { if (drag.current?.moved) { commit(); setTimeout(() => { moved.current = false; }, 60); } drag.current = null; }} // the click that ends a drag comes at once; after that a click is a click
        onPointerCancel={() => { drag.current = null; moved.current = false; }}
        onClickCapture={(e) => { if (moved.current) { e.stopPropagation(); e.preventDefault(); moved.current = false; } }}>
        <g ref={g} transform={`translate(${p.vp.x} ${p.vp.y}) scale(${p.vp.k})`}>{p.children}</g>
      </svg>
      <p className="meta dv-hint">Drag to pan, scroll or use the buttons to zoom. The lists below do the same without the map.</p>
    </div>
  );
}

const BubbleLayer = memo(function BubbleLayer({ shown, onPick }: { shown: Bubble[]; onPick: (h: Hood) => void }) {
  return (
    <>
      {shown.map((b) => {
        const h = b.hood;
        const text = `${h.title}: ${h.material} ${h.material === 1 ? "source" : "sources"}${h.notActive ? `, ${h.notActive} hidden or cut loose` : ""}. Step inside`;
        return (
          <g key={h.key} className="dv-bubble" role="button" tabIndex={0} aria-label={text} data-testid="dv-bubble" data-key={h.key} data-material={h.material} data-notactive={h.notActive} data-r={b.r.toFixed(1)}
            onClick={() => onPick(h)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onPick(h); } }}>
            <circle cx={b.x} cy={b.y} r={b.r} className="dv-bubble-ring" />
            {b.dots.map((d, i) => <circle key={i} cx={d.x} cy={d.y} r={2.2} className="dv-dot" aria-hidden="true" />)}
            <text x={b.x} y={b.y + b.r + 14} textAnchor="middle" className="dv-bubble-label" aria-hidden="true">{h.title.length > 28 ? h.title.slice(0, 27) + "…" : h.title}</text>
          </g>
        );
      })}
    </>
  );
});

function HoodList({ hoods, onPick }: { hoods: Hood[]; onPick: (h: Hood) => void }) {
  return (
    <ul className="dv-hoods" aria-label="Neighbourhoods" data-testid="dv-hoods">
      {hoods.map((h) => (
        <li key={h.key} className="dv-row">
          <button type="button" data-testid="dv-hood-open" data-key={h.key} onClick={() => onPick(h)}><span className="dv-text">{h.title}</span></button>
          <span className="meta">{h.material} {h.material === 1 ? "source" : "sources"}{h.notActive ? `, ${h.notActive} hidden or cut loose` : ""}</span>
        </li>
      ))}
    </ul>
  );
}

// ── inside a neighbourhood ──
const SHOW_FIRST = 60;
function HoodView(p: { hood: Hood; range: Range | null; onHidden?: (n: number) => void; cache: Map<string, { members: PNode[]; truncated: boolean }>; vp: Vp; live: { current: Vp }; setView: (v: Vp) => void; onPick: (n: PNode) => void; onLoaded: (placed: Placed[]) => void }) {
  const [all, setAll] = useState(false);
  const [got, setGot] = useState<Load<{ members: PNode[]; truncated: boolean }>>(() => { const c = p.cache.get(p.hood.key); return c ? { s: "ready", v: c } : { s: "loading" }; });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const cached = p.cache.get(p.hood.key);
    if (cached) return;
    let liveF = true;
    const epoch = stateEpoch();
    setGot({ s: "loading" });
    readHood(p.hood.key).then((v) => {
      if (!liveF || epoch !== stateEpoch()) return;
      p.cache.set(p.hood.key, v);
      p.onLoaded(memberLayout(v.members));
      setGot({ s: "ready", v });
    }, () => { if (liveF && epoch === stateEpoch()) setGot({ s: "failed" }); });
    return () => { liveF = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.hood.key, tick]);
  const everyone = got.s === "ready" ? got.v.members : [];
  // the time filter (rwr-lib-discover-fid): a SOURCE page is dated by the library's join date and drawn only when that day is in the range; a
  // topic page is structure, not an item that joined, and stays. Until the dates arrive a source is not drawn; if they cannot be read the
  // filter cannot be applied, and the page says so (it never shows a half-filtered list as if it were filtered).
  const dates = useJoinedDates(everyone, p.range !== null && got.s === "ready");
  const members = useMemo(() => (p.range === null || dates.s === "failed"
    ? everyone
    : everyone.filter((m) => {
      if (m.cls !== "source") return true;
      if (dates.s !== "ready") return false;
      const iso = dates.v.get((sourceIdOf(m.id) ?? m.id).toLowerCase());
      return iso !== undefined && inRange(dayOfInstant(iso), p.range);
    })), [everyone, p.range, dates]);
  const hiddenN = p.range !== null && dates.s === "ready" ? everyone.length - members.length : 0;
  const { onHidden } = p;
  useEffect(() => { onHidden?.(hiddenN); return () => onHidden?.(0); }, [hiddenN, onHidden]);
  const placed = useMemo(() => memberLayout(members), [members]);
  const byId = useMemo(() => new Map(members.map((m) => [m.id, m])), [members]);
  const pick = useCallback((id: string) => { const n = byId.get(id); if (n) p.onPick(n); }, [byId, p.onPick]); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = all ? members : members.slice(0, SHOW_FIRST);
  const shownSources = everyone.filter((m) => m.cls === "source" && isActive(m)).length;
  const shownOff = everyone.filter((m) => m.cls === "source" && !isActive(m)).length;
  const capped = got.s === "ready" && (shownSources < p.hood.material || shownOff < p.hood.notActive);
  return (
    <div className="dv-hood" data-testid="dv-hood" data-key={p.hood.key}>
      <h3 className="dv-h">{p.hood.title}</h3>
      <p className="meta" data-testid="dv-hood-count">{p.hood.material.toLocaleString("en-US")} {p.hood.material === 1 ? "source" : "sources"}{p.hood.notActive ? `, ${p.hood.notActive.toLocaleString("en-US")} hidden or cut loose (shown by their state)` : ""}.</p>
      {got.s === "loading" && <p className="meta" role="status" data-testid="dv-hood-wait">Reading what is in it.</p>}
      {p.range !== null && dates.s === "loading" && <p className="meta" role="status" data-testid="dv-dates-wait">Reading when these joined.</p>}
      {p.range !== null && dates.s === "failed" && (
        <p className="err" role="alert" data-testid="dv-dates-error">When these joined could not be read just now, so the time filter is not applied here.{" "}
          <button type="button" onClick={dates.retry} data-testid="dv-dates-retry">Try again</button></p>
      )}
      {got.s === "failed" && (
        <p className="err" role="alert" data-testid="dv-hood-error">What is in it could not be read just now. <button type="button" onClick={() => setTick((n) => n + 1)} data-testid="dv-hood-retry">Try again</button></p>
      )}
      {capped && p.range === null && (
        <p className="note" role="status" data-testid="dv-hood-cap">Showing {shownSources.toLocaleString("en-US")} of {p.hood.material.toLocaleString("en-US")} sources{p.hood.notActive ? ` and ${shownOff.toLocaleString("en-US")} of ${p.hood.notActive.toLocaleString("en-US")} hidden or cut loose` : ""}: the library gives at most 200 pages next to a page, and which 200 is not ordered.</p>
      )}
      {got.s === "ready" && (
        <>
          <Canvas key={"hood:" + p.hood.key} vp={p.vp} live={p.live} setView={p.setView} level="hood" label={`${members.length} pages in ${p.hood.title}`}>
            <NodeLayer placed={placed} onPick={pick} />
          </Canvas>
          <ul className="dv-members" aria-label={`Pages in ${p.hood.title}`} data-testid="dv-members">
            {shown.map((m) => (
              <li key={m.id} className="dv-row">
                <button type="button" data-testid="dv-member" data-id={m.id} data-state={m.lifecycle ?? "active"} data-cls={m.cls} onClick={() => p.onPick(m)}>
                  <span className="dv-text">{labelOf(m)}</span>
                </button>
                <span className="meta">{m.cls === "source" ? (isActive(m) ? "source" : "source, not active") : "topic"}{m.contested ? ", contested" : ""}</span>
              </li>
            ))}
          </ul>
          {p.range !== null && dates.s === "ready" && members.filter((m) => m.cls === "source").length === 0 && <p className="meta" data-testid="dv-range-none">Nothing in this neighbourhood joined in that range.</p>}
          {!all && members.length > SHOW_FIRST && (
            <button type="button" data-testid="dv-show-all" onClick={() => setAll(true)}>Show all {members.length} pages</button>
          )}
        </>
      )}
    </div>
  );
}

// What a Home link asks for (rwr-home-fid): `?added=week` (the sources first added in the last 7 days) and `?backing=one-source` (the claims backed
// by exactly one active source). Any other value asks for nothing.
export const filtersOf = (search: string) => {
  const q = new URLSearchParams(search);
  return { added: q.get("added") === "week", backing: q.get("backing") === "one-source" };
};

type Dates = { s: "loading" } | { s: "failed"; retry: () => void } | { s: "ready"; v: Map<string, string> };
// The join dates of a neighbourhood's source pages, read in batches of 200 (the route's limit), one batch after the other. Each write, and
// each next batch, is checked against the person (stateEpoch) and against this neighbourhood still being on screen: a read that finishes
// after the person changed is dropped.
function useJoinedDates(members: PNode[], enabled: boolean): Dates {
  const ids = useMemo(() => members.filter((m) => m.cls === "source").map((m) => (sourceIdOf(m.id) ?? "").toLowerCase()).filter(Boolean), [members]);
  const [got, setGot] = useState<Dates>({ s: "loading" });
  const [tick, setTick] = useState(0);
  const retry = useCallback(() => setTick((n) => n + 1), []);
  useEffect(() => {
    if (!enabled) return;
    let liveF = true;
    const epoch = stateEpoch();
    const still = () => liveF && epoch === stateEpoch();
    setGot({ s: "loading" });
    (async () => {
      const all = new Map<string, string>();
      for (let i = 0; i < ids.length; i += JOINED.batch) {
        if (!still()) return;
        const part = await readJoined(ids.slice(i, i + JOINED.batch));
        if (!still()) return;
        for (const [k, v] of part) all.set(k, v);
      }
      if (still()) setGot({ s: "ready", v: all });
    })().catch(() => { if (still()) setGot({ s: "failed", retry }); });
    return () => { liveF = false; };
  }, [ids, enabled, tick, retry]);
  return got.s === "failed" ? { s: "failed", retry } : got;
}

type FLoad<T> = { s: "loading" } | { s: "failed" } | { s: "ready"; v: T };
function useFilterRead<T>(read: () => Promise<T>): [FLoad<T>, () => void] {
  const [got, setGot] = useState<FLoad<T>>({ s: "loading" });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let liveF = true;
    const epoch = stateEpoch();
    setGot({ s: "loading" });
    read().then((v) => { if (liveF && epoch === stateEpoch()) setGot({ s: "ready", v }); }, () => { if (liveF && epoch === stateEpoch()) setGot({ s: "failed" }); });
    return () => { liveF = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick]);
  return [got, () => setTick((n) => n + 1)];
}
const FilterChip = ({ label, id }: { label: string; id: string }) => (
  <span className="chip dv-chip" data-testid={id}>{label} <Link to="/library" className="dv-chip-x" aria-label={`Show all: remove "${label}"`} data-testid={`${id}-remove`}>x</Link></span>
);

function AddedWeek() {
  const [got, retry] = useFilterRead<RecentWeek>(readRecentWeek);
  return (
    <section className="card dv-filter" aria-label="Joined in the last 7 days" data-testid="dv-filter-added">
      <FilterChip label="Joined in the last 7 days" id="dv-chip-added" />
      {got.s === "loading" && <p className="meta" role="status">Reading what is new.</p>}
      {got.s === "failed" && <p className="err" role="alert" data-testid="dv-filter-added-error">What is new could not be read just now. <button type="button" onClick={retry} data-testid="dv-filter-added-retry">Try again</button></p>}
      {got.s === "ready" && (
        <>
          <p className="meta" data-testid="dv-added-count">{got.v.sourcesTotal.toLocaleString("en-US")} {got.v.sourcesTotal === 1 ? "source" : "sources"} and {got.v.claimsTotal.toLocaleString("en-US")} {got.v.claimsTotal === 1 ? "claim" : "claims"} joined in the last 7 days.</p>
          {got.v.sources.length === 0 && <p className="empty" data-testid="dv-added-none">No source joined in the last 7 days.</p>}
          <ul className="dv-list" data-testid="dv-added-list">
            {got.v.sources.map((s) => (
              <li key={s.id} className="dv-row"><Link to={itemUrl("source", s.id)} data-testid="dv-added-row"><span className="dv-text">{s.title.trim() || `Source ${s.id.slice(0, 8)}`}</span></Link></li>
            ))}
          </ul>
          {got.v.sourcesTotal > got.v.sources.length && <p className="note" data-testid="dv-added-cap">Showing the newest {got.v.sources.length} of {got.v.sourcesTotal.toLocaleString("en-US")} sources.</p>}
        </>
      )}
    </section>
  );
}

function BackedByOne() {
  const [got, retry] = useFilterRead<Waiting>(readWaiting);
  return (
    <section className="card dv-filter" aria-label="Backed by one source" data-testid="dv-filter-backing">
      <FilterChip label="Backed by one source" id="dv-chip-backing" />
      {got.s === "loading" && <p className="meta" role="status">Reading the claims.</p>}
      {got.s === "failed" && <p className="err" role="alert" data-testid="dv-filter-backing-error">The claims could not be read just now. <button type="button" onClick={retry} data-testid="dv-filter-backing-retry">Try again</button></p>}
      {got.s === "ready" && (
        <>
          <p className="meta" data-testid="dv-backing-count">{got.v.total.toLocaleString("en-US")} {got.v.total === 1 ? "claim is" : "claims are"} backed by exactly one source and not contradicted.</p>
          {got.v.claims.length === 0 && <p className="empty" data-testid="dv-backing-none">No claim is waiting for a second source.</p>}
          <ul className="dv-list" data-testid="dv-backing-list">
            {got.v.claims.map((c) => (
              <li key={c.id} className="dv-row"><Link to={itemUrl("claim", c.id)} data-testid="dv-backing-row"><span className="dv-text">{c.text.trim() || "A claim"}</span></Link></li>
            ))}
          </ul>
          {got.v.total > got.v.claims.length && <p className="note" data-testid="dv-backing-cap">Showing the newest {got.v.claims.length} of {got.v.total.toLocaleString("en-US")} claims.</p>}
        </>
      )}
    </section>
  );
}

const NodeLayer = memo(function NodeLayer({ placed, onPick }: { placed: Placed[]; onPick: (id: string) => void }) {
  return (
    <g onClick={(e) => { const t = (e.target as Element).closest("[data-nid]"); if (t) onPick(t.getAttribute("data-nid")!); }}>
      {placed.map(({ node: n, x, y }) => {
        const st = n.lifecycle ?? "active";
        const cls = `dv-node dv-${n.cls}${isActive(n) ? "" : " dv-off"}${n.contested ? " dv-contested" : ""}`;
        return n.cls === "source"
          ? <circle key={n.id} cx={x} cy={y} r={6} className={cls} data-testid="dv-node" data-nid={n.id} data-id={n.id} data-state={st} data-cls={n.cls} />
          : <rect key={n.id} x={x - 8} y={y - 8} width={16} height={16} rx={n.cls === "notebook" ? 2 : 8} className={cls} data-testid="dv-node" data-nid={n.id} data-id={n.id} data-state={st} data-cls={n.cls} />;
      })}
    </g>
  );
});

// R4: what happened, that trying again is fine, Retry, and Show details (a fixed sentence by status class; never the server's text).
function TopicsFailure({ why, onRetry }: { why: string; onRetry: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="err" role="alert" data-testid="dv-topics-error">
      <p>The topics this source sits in could not be read just now. Nothing is wrong with the source, and you can try again.{" "}
        <button type="button" onClick={onRetry} data-testid="dv-topics-retry">Retry</button>{" "}
        <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} data-testid="dv-topics-details-toggle">{open ? "Hide details" : "Show details"}</button>
      </p>
      {open && <p className="meta" data-testid="dv-topics-details">{why}</p>}
    </div>
  );
}

// ── the centre ──
type ReportsLoad = { s: "loading" } | { s: "failed"; why: string } | { s: "ready"; v: LinkedReports };
const NONE: LinkedReports = { total: 0, reports: [] };
const NO_REPORTS: ReportsLoad = { s: "ready", v: NONE };
type CentreData = { claims: ClaimRow[]; pages: TopicPage[]; pagesTruncated: boolean };
// a phone-width main: the picture gets a narrower, taller board with larger type (the canvas's own board is 820 px wide)
function useNarrow(): boolean {
  const q = "(max-width: 700px)";
  const [n, setN] = useState(() => { try { return window.matchMedia?.(q).matches ?? false; } catch { return false; } });
  useEffect(() => {
    let m: MediaQueryList | undefined;
    try { m = window.matchMedia?.(q); } catch { return; }
    if (!m) return;
    const on = () => setN(m!.matches);
    on();
    m.addEventListener?.("change", on);
    return () => m!.removeEventListener?.("change", on);
  }, []);
  return n;
}

function Centre({ refx, from, range, onGo, onAll }: { refx: Ref; from: string | null; range: Range | null; onGo: (r: Ref) => void; onAll?: () => void }) {
  const key = refKey(refx);
  const [got, setGot] = useState<Load<CentreData>>({ s: "loading" });
  const [topicsGot, setTopicsGot] = useState<TopicsLoad>({ s: "loading" });
  const [topicsTick, setTopicsTick] = useState(0);
  const locked = useSyncExternalStore(subscribeState, getLockedDocument);
  const [adding, setAdding] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);

  const srcActive = refx.kind === "source" && isActive({ lifecycle: refx.lifecycle });
  useEffect(() => {
    let liveF = true;
    const epoch = stateEpoch();
    const ok = (d: Partial<CentreData>) => { if (liveF && epoch === stateEpoch()) setGot({ s: "ready", v: { claims: [], pages: [], pagesTruncated: false, ...d } }); };
    const no = () => { if (liveF && epoch === stateEpoch()) setGot({ s: "failed" }); };
    setGot({ s: "loading" });
    if (refx.kind === "source") {
      if (!srcActive) ok({});
      else if (refx.title.trim()) titles.remember("source", refx.id, refx.title); // the Library's chip names it now (memory only)
      if (srcActive) readClaimsOf(refx.id).then((claims) => {
        for (const c of claims) if (c.text) titles.remember("claim", c.id, c.text);
        ok({ claims });
      }, no);
    } else if (refx.kind === "topic") {
      readPagesNear(refx.slug).then((r) => ok({ pages: r.pages, pagesTruncated: r.truncated }), no);
    } else ok({});
    return () => { liveF = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  // The topics it sits in are their own read: a failure of it says so, with Retry, and never shows as "no topics" (R4). The claims above do not wait for it.
  useEffect(() => {
    if (!(refx.kind === "source" && srcActive)) { setTopicsGot({ s: "ready", v: [] }); return; }
    let liveF = true;
    const epoch = stateEpoch();
    setTopicsGot({ s: "loading" });
    readTopicsOf(refx.id).then(
      (v) => { if (liveF && epoch === stateEpoch()) setTopicsGot({ s: "ready", v }); },
      (e) => { if (liveF && epoch === stateEpoch()) setTopicsGot({ s: "failed", why: whyFailed(e) }); },
    );
    return () => { liveF = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, topicsTick]);

  const item = refx.kind === "source" && srcActive ? { kind: "source" as const, id: refx.id } : refx.kind === "claim" ? { kind: "claim" as const, id: refx.claim.id } : null;
  const runAdd = async (path: string, title: string) => {
    if (!item || adding) return;
    const epoch = stateEpoch();
    setAdding(true); setPicking(false); setResult(null);
    const o = await addToPlace(path, item, "library");
    if (epoch !== stateEpoch()) return; // another person is on the page: this result is not theirs
    setAdding(false);
    setResult(o === "added" ? `Added 1 to ${title}.` : o === "already" ? `Already waiting in ${title}.` : `Not added: ${OUTCOME_WHY[o]}.`);
  };

  const heading = refx.kind === "source" ? labelOf({ cls: "source", id: `content/source/${refx.id}`, title: refx.title, lifecycle: refx.lifecycle })
    : refx.kind === "claim" ? "Claim" : refx.title || "A topic page";
  const stateText = refx.kind === "source"
    ? (srcActive ? "A source in the shared library." : STATE_TEXT[lifecycleState(refx.lifecycle)] ?? "This source is not available.")
    : refx.kind === "claim" ? (refx.claim.contradicted ? "A claim; something in the library contradicts it." : "A claim.") : "A topic page.";
  const conns = got.s === "ready" && refx.kind === "source" ? connectionsOf(refx.id, got.v.claims) : null;

  // The reports that cite this source or produced this claim (rwr-report-nodes): their own read, so a slow or failed one never holds back the
  // rest. A report the caller may not see is simply not in the answer. Checked against the person like every read here, and given a time limit.
  const reportsFor = item?.id ?? null;
  const [reportsGot, setReportsGot] = useState<ReportsLoad>(() => (reportsFor ? { s: "loading" } : NO_REPORTS));
  const [reportsTick, setReportsTick] = useState(0);
  useEffect(() => {
    if (!reportsFor) { setReportsGot(NO_REPORTS); return; }
    const ctl = new AbortController();
    const epoch = stateEpoch();
    const still = () => !ctl.signal.aborted && epoch === stateEpoch();
    setReportsGot({ s: "loading" });
    readReportsOf(reportsFor, ctl.signal).then(
      (v) => { if (still()) setReportsGot({ s: "ready", v }); },
      (e) => { if (still()) setReportsGot({ s: "failed", why: whyFailed(e, "the reports") }); },
    );
    return () => ctl.abort();
  }, [reportsFor, reportsTick]);
  const reports = reportsGot.s === "ready" ? reportsGot.v : NONE;
  const reportsVerb = refx.kind === "claim" ? "that produced it" : "that cite it";
  const [picked, setPicked] = useState<string | null>(null);
  const [goneNote, setGoneNote] = useState(false);
  const opener = useRef<Element | null>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const pickedReport = picked ? reports.reports.find((r) => r.id === picked) ?? null : null;
  const pick = (id: string) => {
    if (picked === id) { document.getElementById("h-dv-report")?.focus(); return; } // its card is open already
    opener.current = document.activeElement; setGoneNote(false); setPicked(id);
  };
  const closeCard = () => {
    setPicked(null);
    const to = opener.current as (HTMLElement | SVGElement | null);
    if (to && to.isConnected && to !== document.body) to.focus(); else title.current?.focus();
  };
  // the server no longer has that report for this person: it leaves the picture, the list and the number
  const forget = (id: string) => {
    setReportsGot((g) => (g.s === "ready" && g.v.reports.some((r) => r.id === id) ? { s: "ready", v: { total: g.v.total - 1, reports: g.v.reports.filter((r) => r.id !== id) } } : g));
    setPicked(null); setGoneNote(true);
    title.current?.focus();
  };

  // The picture (rwr-discover-focus): the neighbours are only what the reads above already gave, named by their state when not active.
  const names: Names = {
    source: (id, lc, title) => labelOf({ cls: "source", id: `content/source/${id}`, title, lifecycle: lc }),
    claim: (c) => c.text.trim() || "A claim",
    topic: (t) => t.trim() || "a topic page",
  };
  const nbrs: FocusNbr[] | null = got.s !== "ready" ? null
    : refx.kind === "source" ? (srcActive ? [...sourceNeighbours(refx.id, got.v.claims, topicsGot.s === "ready" ? topicsGot.v : [], names), ...reportNeighbours("source", reports.reports)] : [])
    : refx.kind === "claim" ? [...claimNeighbours(refx.claim, names), ...reportNeighbours("claim", reports.reports)]
    : topicNeighbours(got.v.pages, names, (t) => t.trim() || "a topic page");
  // the time range (canvas inR / outOp): a neighbour that joined outside the range is dimmed. Only the drawn ones are asked about, in one read;
  // a source or claim with no join date (a topic, a page that is not active) is not dimmed. Checked against the person like every read here.
  const narrow = useNarrow();
  const [off, setOff] = useState<ReadonlySet<ChipKind>>(new Set());
  const toggle = (k: ChipKind) => setOff((o) => { const n = new Set(o); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const [outside, setOutside] = useState<{ key: string; set: ReadonlySet<string> | "failed" } | null>(null);
  const idsKey = nbrs && range ? drawnOf(nbrs, from).map((n) => n.key).join("|") : "";
  useEffect(() => {
    if (!nbrs || !range) { setOutside(null); return; }
    const drawn = drawnOf(nbrs, from);
    const want = drawn.map((n) => ({ key: n.key, id: (n.payload.kind === "source" ? n.payload.id : n.payload.kind === "claim" ? n.payload.claim.id : "").toLowerCase() })).filter((x) => x.id);
    // a report carries its own date: it needs no read
    const dated = drawn.flatMap((n) => (n.payload.kind === "report" && !inRange(dayOfInstant(n.payload.report.date), range) ? [n.key] : []));
    let liveF = true;
    const epoch = stateEpoch();
    const k = `${key}|${range.from}|${range.to}|${idsKey}`;
    if (!want.length) { setOutside({ key: k, set: new Set(dated) }); return; }
    readJoined(want.map((x) => x.id)).then((m) => {
      if (!liveF || epoch !== stateEpoch()) return;
      setOutside({ key: k, set: new Set([...dated, ...want.filter((x) => { const iso = m.get(x.id); return iso !== undefined && !inRange(dayOfInstant(iso), range); }).map((x) => x.key)]) });
    }, () => { if (liveF && epoch === stateEpoch()) setOutside({ key: k, set: "failed" }); });
    return () => { liveF = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [range?.from, range?.to, idsKey, key]);
  const outsideNow = range && outside && outside.key === `${key}|${range.from}|${range.to}|${idsKey}` ? outside.set : null;
  const rangeNote = outsideNow === "failed" ? "When these joined could not be read just now, so the time range is not applied to the picture." : null;
  const focusNote = refx.kind === "source" && srcActive && topicsGot.s === "loading" ? "Still reading the topics it sits in."
    : refx.kind === "source" && srcActive && topicsGot.s === "failed" ? "The topics it sits in are not drawn: they could not be read."
    : refx.kind === "topic" ? "These lines are links between pages, not typed connections."
    : null;
  const reportsNote = reportsGot.s === "loading" ? `Still reading the reports ${reportsVerb}.`
    : reportsGot.s === "failed" ? `The reports ${reportsVerb} are not drawn: they could not be read.` : null;

  return (
    <section className={`dv-centre${nbrs ? " dv-centre-grid" : ""}`} aria-labelledby="h-dv-centre" data-testid="dv-centre" data-kind={refx.kind} data-id={refx.kind === "source" ? refx.id : refx.kind === "claim" ? refx.claim.id : refx.slug}>
      {nbrs && (
        <div className="dv-fpane">
          <FocusView centre={{ key: refKey(refx), kind: refx.kind === "source" ? "source" : refx.kind === "claim" ? "claim" : "topic", name: refx.kind === "claim" ? (refx.claim.text.trim() || "A claim") : heading, state: refx.kind === "source" && !srcActive ? lifecycleState(refx.lifecycle) : "active" }}
            nbrs={nbrs} from={from} note={[focusNote, reportsNote, rangeNote].filter(Boolean).join(" ") || null}
            reportsTotal={reports.total} picked={picked ? `report:${picked}` : null} complete={reportsGot.s === "ready" && (refx.kind !== "source" || topicsGot.s === "ready")} narrow={narrow} off={off} onToggle={toggle} outside={outsideNow && outsideNow !== "failed" ? outsideNow : undefined}
            onPick={(n) => (n.payload.kind === "report" ? pick(n.payload.report.id) : onGo(refOfPayload(n.payload, refx.kind === "source" ? refx.id : refx.kind === "claim" ? refx.sourceId : "")))} />
        </div>
      )}
      <div className="dv-fside">
      {pickedReport && <ReportPanel key={pickedReport.id} report={pickedReport} onClose={closeCard} onGone={forget} />}
      <div role="status">{goneNote && <p className="note" data-testid="dv-report-gone">That report is not there to open any more, so it has been taken out of the picture.</p>}</div>
      <h3 id="h-dv-centre" className="dv-h dv-text" data-testid="dv-centre-title" tabIndex={-1} ref={title}>{heading}</h3>
      <p className="meta dv-text" data-testid="dv-centre-state">{stateText}</p>
      {refx.kind === "claim" && <p className="dv-text" data-testid="dv-claim-text">{refx.claim.text}</p>}

      <div className="dv-actions" role="group" aria-label="What to do with it">
        {refx.kind !== "topic" && (
          <Link to={itemUrl(refx.kind, refx.kind === "source" ? refx.id : refx.claim.id)} className="btn" data-testid="dv-act-open">Open in a tab</Link>
        )}
        {startResearchBuilt && (srcActive || refx.kind === "topic") && (
          <Link to={srcActive ? `/research/start?source=${encodeURIComponent((refx as { id: string }).id)}` : "/research/start"} className="btn" data-testid="dv-act-research">Research this topic</Link>
        )}
        {refx.kind === "topic" && onAll && <button type="button" data-testid="dv-hood-all" onClick={onAll}>Show all pages</button>}
        {item && (
          <button type="button" data-testid="dv-act-use" disabled={adding}
            onClick={() => { setResult(null); if (locked) void runAdd(locked.id, locked.title); else setPicking(true); }}>
            {adding ? "Adding" : locked ? `Use in ${locked.title}` : "Use in a document..."}
          </button>
        )}
        {discussionBuilt && <button type="button" data-testid="dv-act-discuss">Discuss it</button>}
      </div>
      <div role="status" aria-live="polite">{result && <p className="result dv-text" data-testid="dv-use-result">{result}</p>}</div>
      {picking && (
        <ItemPicker mode="single" title="Which document?" subtitle="It goes to that document's To place list. Nothing is locked or changed."
          scope={{ kind: "library+mine" }} onlyKinds={["document"]} mineSearch={searchMyDocuments} confirmLabel={() => "Use here"}
          onCancel={() => setPicking(false)}
          onConfirm={(sel: PickerItem[]) => { const d = sel[0]; if (d) void runAdd(d.id, d.title); }} />
      )}

      {got.s === "loading" && <p className="meta" role="status" data-testid="dv-centre-wait">Reading how it connects.</p>}
      {got.s === "failed" && <p className="err" role="alert" data-testid="dv-centre-error">How it connects could not be read just now. Step back and try again.</p>}

      {conns && got.s === "ready" && (
        <>
          <h4 className="dv-sub">How its claims connect to it</h4>
          {conns.onSource.length === 0 && <p className="meta" data-testid="dv-no-claims">No claims are recorded on this source yet.</p>}
          <ul className="dv-list">
            {conns.onSource.map((r) => (
              <li key={r.claim.id} className="dv-row dv-conn" data-testid="dv-conn" data-claim={r.claim.id} data-types={r.types.join(",")}>
                <span className="dv-types">{r.types.map((t) => <span key={t} className={"dv-type dv-type-" + (t === "contradicts" ? "no" : "ok")}>{edgeWord(t)}</span>)}</span>
                <span className="dv-text">{r.claim.text}</span>
                <button type="button" data-testid="dv-step-claim" onClick={() => onGo({ kind: "claim", claim: r.claim, sourceId: (refx as { id: string }).id })}>Look at this claim</button>
              </li>
            ))}
          </ul>
          {conns.untyped > 0 && <p className="meta" data-testid="dv-untyped">{conns.untyped} {conns.untyped === 1 ? "connection has" : "connections have"} no type, so {conns.untyped === 1 ? "it is" : "they are"} not shown.</p>}
          {conns.others.length > 0 && (
            <>
              <h4 className="dv-sub">The same claims, in other sources</h4>
              <ul className="dv-list">
                {conns.others.map((o, i) => <OtherRow key={i} o={o} onGo={onGo} />)}
              </ul>
            </>
          )}
          {topicsGot.s === "loading" && <p className="meta" role="status" data-testid="dv-topics-wait">Reading the topics it sits in.</p>}
          {topicsGot.s === "failed" && <TopicsFailure why={topicsGot.why} onRetry={() => setTopicsTick((n) => n + 1)} />}
          {topicsGot.s === "ready" && topicsGot.v.length > 0 && (
            <>
              <h4 className="dv-sub">Topics it sits in</h4>
              <ul className="dv-list">
                {topicsGot.v.map((t) => (
                  <li key={t.id} className="dv-row"><button type="button" data-testid="dv-topic" onClick={() => onGo({ kind: "topic", slug: t.id, title: t.title })}><span className="dv-text">{t.title}</span></button></li>
                ))}
              </ul>
            </>
          )}
        </>
      )}

      {refx.kind === "claim" && (
        <>
          <h4 className="dv-sub">Where it comes from</h4>
          <ul className="dv-list">
            {refx.claim.edges.filter((e) => e.type).map((e, i) => (
              <OtherRow key={i} o={{ claim: refx.claim, source: { id: e.sourceId, lifecycle: e.lifecycle, title: e.title }, type: e.type }} onGo={onGo} />
            ))}
          </ul>
          {refx.claim.edges.some((e) => !e.type) && <p className="meta" data-testid="dv-untyped">{refx.claim.edges.filter((e) => !e.type).length} connection(s) have no type, so they are not shown.</p>}
        </>
      )}

      {reportsGot.s === "failed" && (
        <div className="err" role="alert" data-testid="dv-reports-error">
          <p>The reports {reportsVerb} could not be read just now. Nothing is wrong with {refx.kind === "claim" ? "the claim" : "the source"}, and you can try again.{" "}
            <button type="button" data-testid="dv-reports-retry" onClick={() => { title.current?.focus(); setReportsTick((n) => n + 1); }}>Retry</button></p>
          <p className="meta" data-testid="dv-reports-why">{reportsGot.why}</p>
        </div>
      )}
      {reports.reports.length > 0 && (
        <>
          <h4 className="dv-sub" data-testid="dv-reports-head">{refx.kind === "claim" ? "Produced by reports" : "Cited by reports"}</h4>
          {reports.total > reports.reports.length && <p className="meta" data-testid="dv-reports-cap">Showing the newest {reports.reports.length} of {reports.total.toLocaleString("en-US")} reports.</p>}
          <ul className="dv-list" data-testid="dv-reports">
            {reports.reports.map((r) => (
              <li key={r.id} className="dv-row">
                <button type="button" data-testid="dv-report-row" data-id={r.id} aria-expanded={picked === r.id} onClick={() => pick(r.id)}><span className="dv-text">{reportTitle(r.title)}</span></button>
                <span className="meta">{reportDate(r.date)}</span>
              </li>
            ))}
          </ul>
        </>
      )}

      {refx.kind === "topic" && got.s === "ready" && (
        <>
          <h4 className="dv-sub">Pages next to it</h4>
          <p className="meta">These are links between pages, not typed connections. Open a source to see how its claims connect.</p>
          {got.v.pagesTruncated && <p className="note" role="status">Only the nearest pages are listed.</p>}
          <ul className="dv-list" data-testid="dv-pages">
            {got.v.pages.map((pg) => (
              <li key={pg.id} className="dv-row">
                <button type="button" data-testid="dv-page" data-id={pg.id} data-state={pg.lifecycle ?? "active"}
                  onClick={() => onGo(refOfNode({ id: pg.id, title: pg.title, cls: pg.cls, lifecycle: pg.lifecycle, contested: pg.contested, distance: 1 }))}>
                  <span className="dv-text">{labelOf(pg)}</span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      </div>
    </section>
  );
}

function OtherRow({ o, onGo }: { o: { claim: ClaimRow; source: { id: string; lifecycle: string; title: string }; type: string }; onGo: (r: Ref) => void }) {
  const active = o.source.lifecycle === "active";
  const name = active ? (o.source.title.trim() || `Source ${o.source.id.slice(0, 8)}`) : chipLabel({ kind: "source", id: o.source.id }, lifecycleState(o.source.lifecycle));
  return (
    <li className="dv-row dv-conn" data-testid="dv-other" data-source={o.source.id} data-type={o.type}>
      <span className="dv-types"><span className={"dv-type dv-type-" + (o.type === "contradicts" ? "no" : "ok")}>{edgeWord(o.type)}</span></span>
      <span className="dv-text">{name}</span>
      <span className="meta dv-text">{o.claim.text}</span>
      <button type="button" data-testid="dv-step-source" onClick={() => onGo({ kind: "source", id: o.source.id, title: active ? o.source.title : "", lifecycle: o.source.lifecycle })}>Look at this source</button>
    </li>
  );
}
