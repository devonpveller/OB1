// The For my document tab (rwr-lib-fordoc): the library around the document the person has locked, one or two steps out. The topics its
// references fall into and what it cites are step 1 (cited items in amber); the pages next to those topics are step 2 (only at 2 steps);
// the pairs of topics its own research runs found thinly connected are the gaps (an amber dashed line between two topics, and a list).
// A gap opens its detail: what each side holds, "Add to my document's Coverage" (the Coverage tab's own write, de-duplicated first
// against the person's list, with the server's 409 as the backstop) and "Research this gap" (a link to the Start research dialog, which
// shows what would leave the workbench before anything is sent; this tab sends nothing to any model).
//
// Everything below belongs to ONE person and ONE locked document: the tab is keyed by the subject and, inside it, by the document, so when
// another person arrives on the page (no reload) or the lock moves, the picture, the chosen gap and every note are gone with the old tree.
// A read that comes back after that is dropped (generation + stateEpoch), and the one write first re-asks who is signed in. How far out it
// opens is the setting library.how_far_out, read ONCE when the tab opens: changing it elsewhere changes the next open, never this view.
// Nothing is kept in the browser, put in the page title or the address; a failure says one fixed sentence, never the server's words.
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Link } from "../../shell/Link";
import { startResearchBuilt } from "../../lib/features";
import { getAccountError, getLockedDocument, isAccountLoaded, isLoadingState, stateEpoch, subscribeState, type DocRef } from "../../lib/state";
import { addGap, chars, cleanText, GAP_MAX, normalizeGapText, readGaps, type Gap } from "../document-editor/coverage-data";
import { isSamePerson } from "../document-editor/editor-data";
import { existingOf, type Hub } from "../document-editor/topics-data";
import { startResearchHref } from "../research-start/start-data";
import { itemUrl } from "./library-data";
import { CLOUD_RGB, GEOM_NARROW, GEOM_WIDE, MAX_STEPS, NARROW_BELOW, TOPICS_DRAWN, type GapDef, claimLines, cutLabel, distinctLinks, mapOf, neighboursOf, pairOf, topicNamed, type Near, type Node, type ViaMap } from "./fordoc-model";
import type { ClaimRow } from "../discover/discover-model";
import { gapProblem, readBetween, readClaimsOf, readContext, readNear, readProblem, readSteps, type Between } from "./fordoc-data";
import "./fordoc.css";

// the canvas's look(): a source is a dot, a claim a diamond, a topic page a square, a report a leaf; a topic is a larger dot inside its cloud
function Shape({ n }: { n: Node }) {
  const { x, y, r } = n;
  const cls = `fd-shape fd-sh-${n.kind === "topic" ? "topic" : n.shape ?? "dot"}`;
  if (n.kind === "topic") return <circle className={cls} cx={x} cy={y} r={r} />;
  if (n.shape === "square") return <rect className={cls} x={x - r} y={y - r} width={r * 2} height={r * 2} rx="3" />;
  if (n.shape === "diamond") { const h = r / Math.SQRT2; return <rect className={cls} x={x - h} y={y - h} width={h * 2} height={h * 2} rx="2" transform={`rotate(45 ${x} ${y})`} />; }
  if (n.shape === "leaf") { const x0 = x - r, x1 = x + r, y0 = y - r, y1 = y + r; return <path className={cls} d={`M${x0 + 3} ${y0}H${x1 - 11}A11 11 0 0 1 ${x1} ${y0 + 11}V${y1 - 3}A3 3 0 0 1 ${x1 - 3} ${y1}H${x0 + 11}A11 11 0 0 1 ${x0} ${y1 - 11}V${y0 + 3}A3 3 0 0 1 ${x0 + 3} ${y0}Z`} />; }
  return <circle className={cls} cx={x} cy={y} r={r} />;
}

// the trail shows the last few nodes (the earlier ones fold into an ellipsis; a crumb still steps back to any shown one): it stays on its one reserved row
const TRAIL_SHOWN = 2;
const NOT_SAME = "Not sent: this page could not confirm that you are still the person who opened this tab. Nothing was sent.";

export function ForDocument({ subject, whoAnswered }: { subject: string | null; whoAnswered: boolean }) {
  if (!subject) {
    return whoAnswered
      ? <p className="card meta" data-testid="fd-nobody">Could not tell who you are, so nothing is shown.</p>
      : <p className="card meta" role="status" data-testid="fd-waiting">Checking who you are...</p>;
  }
  return <ForDocumentFor key={subject} subject={subject} />;
}

function ForDocumentFor({ subject }: { subject: string }) {
  const locked = useSyncExternalStore(subscribeState, getLockedDocument);
  const loaded = useSyncExternalStore(subscribeState, isAccountLoaded);
  const loading = useSyncExternalStore(subscribeState, isLoadingState);
  const accountError = useSyncExternalStore(subscribeState, getAccountError);
  if (!loaded) {
    return accountError && !loading
      ? <p className="card meta" role="alert" data-testid="fd-account-err">Could not read which document you have locked, so nothing is shown. Nothing was changed.</p>
      : <p className="card meta" role="status" data-testid="fd-checking">Checking which document you have locked...</p>;
  }
  if (!locked) {
    return (
      <section className="card fordoc fd-lock" data-testid="fd-lock" aria-labelledby="fd-lock-h">
        <h2 id="fd-lock-h">No document locked</h2>
        <p>This tab explores outwards from one document. Lock one to see its topics, what it cites, its gaps, and what sits a step or two away. Discover stays open for wandering the whole library.</p>
        <p><Link to="/documents" className="btn">Pick a document to lock</Link></p>
      </section>
    );
  }
  return <Around key={locked.id} subject={subject} doc={locked} />;
}

type Sel = { kind: "gap"; key: string } | { kind: "node"; key: string } | null;
type Ready = { runs: string[]; hubs: Hub[]; via: ViaMap; between: Between[]; betweenFailed: boolean; mine: Gap[] | null };
type Typed = { s: "loading" } | { s: "failed" } | { s: "ready"; claims: ClaimRow[] }; // the claims read for a focused item; its lines are worked out against what is drawn NOW
// what the key at the foot of the picture says (the canvas's legend, :256), in the canvas's words
const KEYS: { cls: string; text: string }[] = [
  { cls: "cites", text: "cited by your document" }, { cls: "supports", text: "supports" }, { cls: "contradicts", text: "contradicts" },
  { cls: "same", text: "same claim" }, { cls: "gap", text: "gap between two topics" }, { cls: "link", text: "belongs to or links (a link between pages has no type)" },
];
type Read = { s: "loading" } | { s: "failed"; why: string } | { s: "ready"; v: Ready };
type NearRead = { s: "idle" } | { s: "loading" } | { s: "ready"; near: Near[]; unread: number };

function Around({ subject, doc }: { subject: string; doc: DocRef }) {
  const path = doc.id;
  const [read, setRead] = useState<Read>({ s: "loading" });
  const [steps, setSteps] = useState<1 | 2 | null>(null); // this view's own; the setting only picks where it starts
  const [nearRead, setNearRead] = useState<NearRead>({ s: "idle" });
  const [sel, setSel] = useState<Sel>(null);
  const [trail, setTrail] = useState<string[]>([]);              // the nodes clicked, in order: the path back to the whole document
  const [typed, setTyped] = useState<Record<string, Typed>>({}); // per focused node: the typed claim lines to the other drawn items (read once per node per load)
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [added, setAdded] = useState<Record<string, true>>({});
  const [busy, setBusy] = useState(false);
  const [betweenBusy, setBetweenBusy] = useState(false); // the gaps-between-topics read is being retried
  const alive = useRef(true);
  const gen = useRef(0);
  const betweenSeq = useRef(0); // the newest Try again of the gaps-between-topics read: an older answer is dropped
  const working = useRef(false);
  const epoch = useRef(stateEpoch());

  const live = (mine: number) => alive.current && mine === gen.current && epoch.current === stateEpoch();

  const load = useCallback(async () => {
    const mine = ++gen.current;
    betweenSeq.current++; setBetweenBusy(false); // a retry still on its way belongs to the old read
    setRead({ s: "loading" }); setNearRead({ s: "idle" }); setTyped({});
    try {
      const [ctx, start] = await Promise.all([readContext(path), readSteps()]);
      if (!live(mine)) return;
      const [between, list] = await Promise.all([
        readBetween(ctx.runs).then((b) => ({ b, failed: false }), () => ({ b: [] as Between[], failed: true })),
        readGaps(path).then((l) => l.gaps, () => null),
      ]);
      if (!live(mine)) return;
      // the setting is read once per open: a later load (Try again) keeps the view the person already chose
      setSteps((s) => s ?? start);
      setRead({ s: "ready", v: { runs: ctx.runs, hubs: ctx.hubs, via: ctx.via, between: between.b, betweenFailed: between.failed, mine: list } });
    } catch (e) {
      if (live(mine)) setRead({ s: "failed", why: readProblem(e) });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path]);

  useEffect(() => {
    alive.current = true;
    void load();
    return () => { alive.current = false; gen.current++; };
  }, [load]);

  // step 2 is asked for only when it is shown, once per read
  const hubs = read.s === "ready" ? read.v.hubs : null;
  useEffect(() => {
    if (steps !== 2 || !hubs || nearRead.s !== "idle") return;
    const mine = gen.current;
    setNearRead({ s: "loading" });
    readNear(hubs).then(
      (r) => { if (live(mine)) setNearRead({ s: "ready", near: r.near, unread: r.unread }); },
      () => { if (live(mine)) setNearRead({ s: "ready", near: [], unread: hubs.length }); },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [steps, hubs, nearRead.s]);

  const near = nearRead.s === "ready" ? nearRead.near : [];
  // the picture's board: the canvas's own 820 x 660 at 1:1, or (the map column under NARROW_BELOW px) a narrower, taller one with larger type
  const [narrow, setNarrow] = useState(false);
  const ro = useRef<ResizeObserver | null>(null);
  const mapRef = useCallback((el: HTMLDivElement | null) => {
    ro.current?.disconnect(); ro.current = null;
    if (!el) return;
    const measure = () => { const w = el.getBoundingClientRect().width; if (w > 0) setNarrow(w < NARROW_BELOW); };
    measure();
    if (typeof ResizeObserver !== "undefined") { ro.current = new ResizeObserver(measure); ro.current.observe(el); }
  }, []);
  const g = narrow ? GEOM_NARROW : GEOM_WIDE;
  const DOC = { x: g.w / 2, y: g.h / 2 };
  const gapDefs = useMemo((): GapDef[] => {
    if (read.s !== "ready") return [];
    const ts = read.v.hubs.slice(0, TOPICS_DRAWN).map((h) => ({ slug: h.slug, title: h.title }));
    return read.v.between.flatMap((b) => { const p = pairOf(b.text); const a = p ? topicNamed(p[0], ts) : null, z = p ? topicNamed(p[1], ts) : null; return p && a && z && a !== z ? [{ key: b.key, a, z, text: `unclear: ${p[0]} / ${p[1]}` }] : []; });
  }, [read]);
  const pic = useMemo(() => (read.s === "ready" && steps ? mapOf(read.v.hubs, read.v.via, near, steps, g, gapDefs) : null), [read, steps, nearRead, g, gapDefs]);

  const retryBetween = async () => {
    if (read.s !== "ready") return;
    const mine = gen.current;
    const runs = read.v.runs;
    const seq = ++betweenSeq.current;
    setBetweenBusy(true);
    const b = await readBetween(runs).then((x) => ({ x, failed: false }), () => ({ x: [] as Between[], failed: true }));
    if (seq !== betweenSeq.current) return; // a newer press (or a fresh load) owns the answer now: this older one, however slow, is not drawn
    if (alive.current) setBetweenBusy(false);
    if (live(mine)) setRead((r) => (r.s === "ready" ? { s: "ready", v: { ...r.v, between: b.x, betweenFailed: b.failed } } : r));
  };

  // a click on a node re-focuses on it: the picture dims what is not connected to it, the panel lists what is, and (for an item the library can open)
  // the typed lines on its claims are read once. The read changes nothing; its answer is dropped when the person, the document or the load moved on.
  const focus = (key: string, source?: string) => {
    setSel({ kind: "node", key });
    setTrail((t) => { const at = t.indexOf(key); return at >= 0 ? t.slice(0, at + 1) : [...t, key]; });
    if (!source || (typed[key] && typed[key].s !== "failed")) return;
    const mine = gen.current;
    setTyped((m) => ({ ...m, [key]: { s: "loading" } }));
    readClaimsOf(source).then(
      (claims) => { if (live(mine)) setTyped((m) => ({ ...m, [key]: { s: "ready", claims } })); },
      () => { if (live(mine)) setTyped((m) => ({ ...m, [key]: { s: "failed" } })); },
    );
  };

  const say = (key: string, m: string) => setNotes((n) => ({ ...n, [key]: m }));
  const onList = (text: string): Gap | undefined => {
    if (read.s !== "ready" || !read.v.mine) return undefined;
    const k = normalizeGapText(text);
    return read.v.mine.find((g) => (g.state === "open" || g.state === "researching" || g.state === "covered") && normalizeGapText(g.text) === k);
  };

  const refreshList = async () => {
    const mine = gen.current;
    const list = await readGaps(path).then((l) => l.gaps, () => null);
    if (live(mine) && list) setRead((r) => (r.s === "ready" ? { s: "ready", v: { ...r.v, mine: list } } : r));
  };

  const add = async (key: string, raw: string) => {
    if (working.current) return;
    const text = cleanText(raw);
    if (!text) return;
    if (chars(text) > GAP_MAX) { say(key, `That is longer than ${GAP_MAX} characters, so it cannot be a gap.`); return; }
    const there = onList(text);
    if (there) { say(key, there.state === "covered" ? `Already covered: ${there.text}` : `Already a gap: ${there.text}`); return; }
    const mine = gen.current;
    working.current = true; setBusy(true); say(key, "");
    try {
      // who is signed in is asked again just before the write, and the answer is dropped if the person changed meanwhile
      if (!(await isSamePerson(subject))) { if (live(mine)) say(key, NOT_SAME); return; }
      if (!live(mine)) return;
      await addGap(path, text, "topic");
      if (live(mine)) { setAdded((a) => ({ ...a, [key]: true })); say(key, ""); }
    } catch (e) {
      const ex = existingOf(e);
      if (live(mine)) say(key, ex ? (ex.dismissed ? `You dismissed this gap earlier, so it is not on your list: ${ex.text}` : `Already a gap: ${ex.text}`) : gapProblem(e, "add"));
    } finally {
      working.current = false;
      if (alive.current) setBusy(false);
    }
    if (live(mine)) void refreshList();
  };

  if (read.s === "loading" || (read.s === "ready" && !steps)) return <p className="card meta" role="status" data-testid="fd-reading">Reading what your document connects to...</p>;
  if (read.s === "failed") {
    return (
      <p className="card fd-err" role="alert" data-testid="fd-err">{read.why} <button type="button" onClick={() => void load()}>Try again</button></p>
    );
  }
  const v = read.v;
  const view = pic!;
  const topics = view.topics;
  const gapRows = v.between.map((b) => {
    const p = pairOf(b.text);
    return { b, a: p ? topicNamed(p[0], topics) : null, z: p ? topicNamed(p[1], topics) : null, names: p };
  });
  const node = (key: string): Node | undefined => view.nodes.find((n) => n.key === key);
  const chosenGap = sel?.kind === "gap" ? gapRows.find((g) => g.b.key === sel.key) : undefined;
  const chosenNode = sel?.kind === "node" ? node(sel.key) : undefined;
  const cited = view.nodes.filter((n) => n.kind === "cited");
  const nearNodes = view.nodes.filter((n) => n.kind === "near");
  const doneSteps = steps!;
  // what the focused node is connected to: its drawn lines, the gap lines between topics, and the typed lines its claims give it to other drawn items
  const focusKey = chosenNode?.key ?? null;
  const typedNow = focusKey ? typed[focusKey] : undefined;
  const typedLines = chosenNode?.source && typedNow?.s === "ready"
    ? claimLines(chosenNode.source, typedNow.claims.map((c) => ({ id: c.id, edges: c.edges.map((e) => ({ type: e.type, sourceId: e.sourceId })) })), view.nodes.filter((n) => n.key !== focusKey))
    : [];
  const gapPairs = gapRows.filter((g) => g.a && g.z && g.a !== g.z).map((g) => ["topic:" + g.a, "topic:" + g.z] as [string, string]);
  const nbrs = focusKey ? [...typedLines.map((l) => ({ key: l.key, rel: l.rel, cls: l.cls })), ...neighboursOf(focusKey, view.edges, gapPairs).filter((n) => !typedLines.some((l) => l.key === n.key))] : [];
  const nbrKeys = new Set(nbrs.map((n) => n.key));
  const dimmed = (k: string) => focusKey !== null && k !== focusKey && !nbrKeys.has(k);
  const trailNodes = trail.map(node).filter((n): n is Node => !!n);
  const kindWord = (n: Node) => (n.kind === "topic" ? "Topic" : n.cited ? "Cited" : "Page");

  // a named group, not a region: a labelled <section> is a landmark, and the Detail <aside> would then sit in a landmark other than main (axe landmark-complementary-is-top-level)
  return (
    <div className="fordoc" data-testid="fd" data-ready="true" data-steps={doneSteps} role="group" aria-label="The library around your document">
      <div className="fd-bar">
        <h2 className="fd-h">Around <span className="fd-doc-name" data-testid="fd-doc-name">{doc.title}</span></h2>
        <div className="fd-hops" role="group" aria-label="How far out">
          <span className="meta">How far out:</span>
          <button type="button" data-testid="fd-hop-1" aria-pressed={doneSteps === 1} onClick={() => setSteps(1)}>1 step</button>
          <button type="button" data-testid="fd-hop-2" aria-pressed={doneSteps === 2} onClick={() => setSteps(2)}>2 steps</button>
        </div>
      </div>

      {topics.length === 0 ? (
        <p className="card meta" data-testid="fd-empty">Nothing in this document points at a source yet, so it touches no topics and there is nothing to draw. Cite a source and its topic shows here.</p>
      ) : (
        <div className="fd-body">
          <div className="fd-map" ref={mapRef}>
            <div className="fd-trail-slot">
            {trailNodes.length > 0 && (
              <div className="fd-trail" role="group" aria-label="Where you are" data-testid="fd-trail">
                <button type="button" data-testid="fd-trail-home" onClick={() => { setSel(null); setTrail([]); }}>Your document</button>
                {trailNodes.length > TRAIL_SHOWN && <span aria-hidden="true"> › … </span>}
                {trailNodes.slice(-TRAIL_SHOWN).map((n, i0) => { const i = i0 + Math.max(0, trailNodes.length - TRAIL_SHOWN); return (
                  <span key={n.key}><span aria-hidden="true"> › </span><button type="button" data-testid="fd-trail-step" aria-current={i === trailNodes.length - 1 && sel?.kind === "node" && sel.key === n.key ? "true" : undefined}
                    onClick={() => { setTrail(trailNodes.slice(0, i + 1).map((x) => x.key)); setSel({ kind: "node", key: n.key }); }}>{kindWord(n)}: {cutLabel(n.label, 24)}</button></span>
                ); })}
              </div>
            )}
            </div>
            <svg className="fd-svg" viewBox={`0 0 ${g.w} ${g.h}`} style={{ maxWidth: g.w, aspectRatio: `${g.w} / ${g.h}` }} data-board={narrow ? "narrow" : "wide"} data-name-size={g.name} role="group" aria-label="The picture: your document, its topics and what it cites" data-testid="fd-graph">
              <defs>
                {CLOUD_RGB.map((c, i) => (
                  <radialGradient key={i} id={`fd-cloud-${i}`}><stop offset="0" stopColor={`rgb(${c})`} stopOpacity="0.22" /><stop offset="0.5" stopColor={`rgb(${c})`} stopOpacity="0.09" /><stop offset="0.71" stopColor={`rgb(${c})`} stopOpacity="0" /></radialGradient>
                ))}
              </defs>
              <g aria-hidden="true" pointerEvents="none">
                {view.nodes.filter((n) => n.kind === "topic").map((n) => (
                  <circle key={n.key} className="fd-cloud" data-testid="fd-cloud" data-key={n.key} cx={n.x} cy={n.y} r={n.cloud} fill={`url(#fd-cloud-${n.hue})`} opacity={dimmed(n.key) ? 0.3 : 1} />
                ))}
              </g>
              {view.edges.map((e, i) => {
                const to = node(e.to); const from = e.from === "doc" ? DOC : node(e.from);
                const off = focusKey !== null && e.from !== focusKey && e.to !== focusKey;
                return to && from ? <line key={i} className={`fd-e fd-e-${e.cls}${off ? " fd-dim" : ""}`} data-testid="fd-edge" data-edge={e.cls} data-kind={e.kind} data-from={e.from} data-to={e.to} x1={from.x} y1={from.y} x2={to.x} y2={to.y} /> : null;
              })}
              {chosenNode && typedLines.map((l) => {
                const to = node(l.key);
                return to ? <line key={"typed:" + l.key} className={`fd-e fd-e-${l.cls}`} data-testid="fd-edge" data-edge={l.cls} data-kind="claim" data-from={chosenNode.key} data-to={l.key} data-rel={l.rel} x1={chosenNode.x} y1={chosenNode.y} x2={to.x} y2={to.y} /> : null;
              })}
              {gapRows.map((gr) => {
                const a = gr.a && node("topic:" + gr.a), z = gr.z && node("topic:" + gr.z);
                if (!(a && z && a.key !== z.key)) return null;
                const on = sel?.kind === "gap" && sel.key === gr.b.key;
                const dim = focusKey !== null && a.key !== focusKey && z.key !== focusKey;
                const chip = view.chips.find((c) => c.key === gr.b.key);
                return (
                  <g key={gr.b.key}>
                    <line className={"fd-gap-line" + (on ? " on" : "") + (dim ? " fd-dim" : "")} data-testid="fd-gap-line" x1={a.x} y1={a.y} x2={z.x} y2={z.y} />
                    {chip && <g className={"fd-chip" + (on ? " on" : "") + (dim ? " fd-dim" : "")} data-testid="fd-gap-chip" role="button" tabIndex={0} aria-label={`${chip.text}. ${gr.b.text}`} aria-pressed={on}
                      onClick={() => setSel({ kind: "gap", key: gr.b.key })} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setSel({ kind: "gap", key: gr.b.key }); } }}>
                      <rect x={chip.x - chip.w / 2} y={chip.y - chip.h / 2} width={chip.w} height={chip.h} rx={chip.h / 2} />
                      <text x={chip.x} y={chip.y + g.name / 2 - 2} textAnchor="middle" className="fd-chip-t" style={{ fontSize: g.name }} aria-hidden="true">{chip.text}</text>
                    </g>}
                  </g>
                );
              })}
              <g data-testid="fd-doc"><rect className="fd-doc" x={DOC.x - 58} y={DOC.y - 12} width="116" height="24" rx="6" /><text className="fd-doc-t" x={DOC.x} y={DOC.y + 4} textAnchor="middle">Your document</text></g>
              {view.nodes.map((n) => (
                <g key={n.key} className={`fd-node fd-${n.kind}${sel?.kind === "node" && sel.key === n.key ? " on" : ""}${dimmed(n.key) ? " fd-dim" : ""}`} data-testid="fd-node" data-key={n.key} data-dim={dimmed(n.key) ? "true" : "false"} data-kind={n.kind} data-hop={n.hop} data-cited={n.cited ? "true" : "false"}
                  role="button" tabIndex={0} aria-label={`${n.label} (${n.kind === "topic" ? "a topic your document touches" : n.cited ? "cited by your document" : "next to a topic"})`}
                  onClick={() => focus(n.key, n.source)}
                  onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); focus(n.key, n.source); } }}>
                  <Shape n={n} />
                  {n.kind === "topic" && n.lab && <text x={n.lab.x} y={n.lab.y} textAnchor={n.lab.anchor} className="fd-label" data-testid="fd-label" style={{ fontSize: g.name }} aria-hidden="true">{n.lab.text}</text>}
                </g>
              ))}
            </svg>
            <p className="meta fd-legend" data-testid="fd-count">
              {topics.length} {topics.length === 1 ? "topic" : "topics"}{view.moreTopics ? ` (${view.moreTopics} more not drawn)` : ""} · {cited.length} cited {cited.length === 1 ? "item" : "items"}
              {doneSteps === 2 ? ` · ${nearNodes.length} ${nearNodes.length === 1 ? "page" : "pages"} next to its topics` : ""} · {gapRows.length} {gapRows.length === 1 ? "gap" : "gaps"}.
              {" "}Amber ring = cited by your document · amber line = what it cites · thin lines = how the rest connect · amber dashed = gaps between its topics.
            </p>
            <ul className="fd-keys" aria-label="What the lines mean" data-testid="fd-keys">
              {KEYS.map((k) => <li key={k.cls} data-edge={k.cls}><span className={`fd-lg fd-lg-${k.cls}`} aria-hidden="true" /><span>{k.text}</span></li>)}
            </ul>
            {nearRead.s === "loading" && <p className="meta" role="status" data-testid="fd-near-loading">Reading the pages next to its topics...</p>}
            {nearRead.s === "ready" && nearRead.unread > 0 && <p className="meta" role="status" data-testid="fd-near-partial">{nearRead.unread === 1 ? "One topic" : `${nearRead.unread} topics`} could not be checked for neighbours, so step 2 may be incomplete. <button type="button" data-testid="fd-near-retry" onClick={() => setNearRead({ s: "idle" })}>Try again</button></p>}
            <p className="meta">This tab never goes further than {MAX_STEPS} steps from your document; Discover has no limit. <Link to="/library" className="btn sm" data-testid="fd-further">Go further in Discover</Link></p>
          </div>

          <aside className="fd-side card" aria-label="Detail" data-testid="fd-side">
            {chosenGap ? (
              <GapDetail g={chosenGap} topics={topics} hubs={v.hubs} nodes={view.nodes} pick={(key) => focus(key, node(key)?.source)} note={notes[chosenGap.b.key]} done={!!added[chosenGap.b.key]} there={onList(chosenGap.b.text)} busy={busy}
                add={() => void add(chosenGap.b.key, chosenGap.b.text)} docRef={doc.ref ?? null} />
            ) : chosenNode ? (
              <div data-testid="fd-detail">
                <p className="lab">{chosenNode.kind === "topic" ? "A topic your document touches" : chosenNode.cited ? "Cited by your document" : "A page next to one of its topics"}</p>
                <p className="fd-title">{chosenNode.label}</p>
                {chosenNode.kind !== "topic" && <p className="meta">Next to {topics.find((t) => t.slug === chosenNode.topic)?.title ?? "a topic"}.</p>}
                {chosenNode.kind === "topic" && <p className="meta">{chosenNode.thin ? "Thin: few sources. " : ""}{chosenNode.contested ? "Contested. " : ""}{topics.find((t) => t.slug === chosenNode.topic)?.cited ?? 0} of your references lead here.</p>}
                {chosenNode.source && <p><Link to={itemUrl("source", chosenNode.source)} className="btn sm" data-testid="fd-open">Open in a tab</Link></p>}
                <p className="lab">Connected · within {doneSteps === 1 ? "1 step" : "2 steps"}</p>
                {typedNow?.s === "loading" && <p className="meta" role="status" data-testid="fd-typed-loading">Reading its claims...</p>}
                {typedNow?.s === "failed" && <p className="meta" role="status" data-testid="fd-typed-err">Could not read the claims on this item, so its typed connections are not drawn. Nothing was changed. <button type="button" data-testid="fd-typed-retry" onClick={() => focus(chosenNode.key, chosenNode.source)}>Try again</button></p>}
                {nbrs.length === 0 ? <p className="meta" data-testid="fd-nbrs-none">Nothing else drawn is connected to this.</p> : (
                  <ul className="fd-list" data-testid="fd-nbrs">
                    {nbrs.map((b) => { const t = node(b.key); return t ? (
                      <li key={b.key}><button type="button" data-testid="fd-nbr" data-edge={b.cls} onClick={() => focus(b.key, t.source)}><span>{t.label}</span> <span className={`fd-pill fd-pill-${b.cls}`}>{b.rel}</span></button></li>
                    ) : null; })}
                  </ul>
                )}
              </div>
            ) : <p className="meta" data-testid="fd-pick">Pick a dot, a topic or a gap to see what it is and what it connects to.</p>}

            <h3 className="fd-sub">Gaps between its topics <span className="meta">{gapRows.length}</span></h3>
            {v.betweenFailed && <p className="fd-err" role="alert" data-testid="fd-between-err">Could not read what your research runs found between topics. Nothing was changed. <button type="button" data-testid="fd-between-retry" disabled={betweenBusy} onClick={() => void retryBetween()}>Try again</button></p>}
            {!v.betweenFailed && gapRows.length === 0 && <p className="meta" data-testid="fd-gaps-none">No open gaps between topics from your research runs on this document.</p>}
            {gapRows.length > 0 && (
              <ul className="fd-list" data-testid="fd-gaps">
                {gapRows.map((g) => (
                  <li key={g.b.key}><button type="button" data-testid="fd-gap" aria-pressed={sel?.kind === "gap" && sel.key === g.b.key} onClick={() => setSel({ kind: "gap", key: g.b.key })}>{g.b.text}</button></li>
                ))}
              </ul>
            )}

            <h3 className="fd-sub">What it cites <span className="meta">{cited.length}</span></h3>
            <ul className="fd-list" data-testid="fd-cited">
              {cited.map((n) => <li key={n.key}><button type="button" onClick={() => focus(n.key, n.source)}>{n.label}</button></li>)}
            </ul>
            {view.cappedCited > 0 && <p className="meta">{view.cappedCited} more cited {view.cappedCited === 1 ? "item" : "items"} not drawn.</p>}
            {doneSteps === 2 && nearNodes.length > 0 && (
              <>
                <h3 className="fd-sub">Next to its topics <span className="meta">{nearNodes.length}</span></h3>
                <ul className="fd-list" data-testid="fd-nearby">
                  {nearNodes.map((n) => <li key={n.key}><button type="button" onClick={() => focus(n.key, n.source)}>{n.label}</button></li>)}
                </ul>
              </>
            )}
          </aside>
        </div>
      )}
    </div>
  );
}

type Row = { b: Between; a: string | null; z: string | null; names: [string, string] | null };
function GapDetail({ g, topics, hubs, nodes, pick, note, done, there, busy, add, docRef }: {
  g: Row; topics: { slug: string; title: string; cited: number }[]; hubs: Hub[]; nodes: Node[]; pick: (key: string) => void; note: string | undefined; done: boolean; there: Gap | undefined; busy: boolean; add: () => void; docRef: string | null;
}) {
  const side = (slug: string | null, name: string | null, id: string) => {
    const t = slug ? topics.find((x) => x.slug === slug) : null;
    if (!t) return <p className="meta" data-testid={id}>{name ? `${name}: not a topic your document touches` : "Not named in the question"}</p>;
    const h = hubs.find((x) => x.slug === slug);
    // the items your document cites that lead to this topic (each is drawn once, so one shared by two topics is listed under both)
    const mine = distinctLinks(h?.links ?? []);
    const rows = mine.map((l) => nodes.find((n) => n.key === "cited:" + l.kind + ":" + l.id)).filter((n): n is Node => !!n);
    // only the items drawn can be listed (at most CITED_PER_TOPIC per topic): say how many are not, text only, no new read
    const more = Math.max(0, mine.length - rows.length);
    return (
      <div data-testid={id}>
        <p className="meta">{t.title}: {t.cited} {t.cited === 1 ? "reference" : "references"} of yours lead there</p>
        {rows.length > 0 && <ul className="fd-list">{rows.map((n) => <li key={n.key}><button type="button" data-testid="fd-side-row" onClick={() => pick(n.key)}>{n.label}</button></li>)}</ul>}
        {more > 0 && <p className="meta" data-testid="fd-side-more">{more} more {more === 1 ? "reference" : "references"} not listed here.</p>}
      </div>
    );
  };
  return (
    <div data-testid="fd-detail">
      <p className="lab">Gap between topics</p>
      <p className="fd-title">{g.b.text}</p>
      <p className="meta">Found by one of your research runs on this document: these two topics are thinly connected.</p>
      <ul className="fd-list">
        <li><span className="lab">Sources on one side</span> {side(g.a, g.names?.[0] ?? null, "fd-side-a")}</li>
        <li><span className="lab">Sources on the other</span> {side(g.z, g.names?.[1] ?? null, "fd-side-b")}</li>
      </ul>
      <div className="fd-actions">
        {/* first, so it stays where it is when the Add button is replaced by "On your list" (a double click must not land on it) */}
        {startResearchBuilt && <Link to={startResearchHref(docRef)} className="btn sm" data-testid="fd-research">Research this gap</Link>}
        {done || there ? (
          <span className="meta" data-testid="fd-on-list">{done ? "On your list" : there?.state === "covered" ? "Already covered" : "Already on your list"}</span>
        ) : (
          <button type="button" className="btn sm" data-testid="fd-add" disabled={busy} onClick={add}>Add to my document's Coverage</button>
        )}
      </div>
      {note && <p className="meta" role="status" data-testid="fd-note">{note}</p>}
    </div>
  );
}
