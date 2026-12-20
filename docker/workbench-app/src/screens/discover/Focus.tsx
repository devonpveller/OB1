// The Discover centre as a picture (rwr-discover-focus): the picked item in the middle, its real neighbours evenly round it from 12 o'clock
// (focusLayout), a line to each styled by what the connection is, the relation word under each name, a ring on the one you came from, the
// "Highlight:" kind chips and a legend. Click (or Enter / Space) on a neighbour makes it the centre. Canvas v95 project/Library.dc.html
// :226-229 (Highlight), :250-257 (markup), :887-903, :1007-1019 (layout). Neighbours outside the time range, and kinds switched off by a chip,
// are dimmed, as the canvas does. Everything shown is named by the caller's Names (a hidden item by its state, never its title); this file
// reads and stores nothing.
import { memo } from "react";
import { FOCUS_GEOM, FOCUS_GEOM_NARROW, focusLayout, type EdgeClass, type FocusKind, type FocusNbr } from "./focus-model";

// half-sizes of the canvas's nodes (look(): source 16 px, claim 13 px, topic 30 px across) and of the centre (at least 22 px, topic 30)
const KIND_R: Record<FocusKind, number> = { source: 8, claim: 6.5, topic: 15 };
const CENTRE_R: Record<FocusKind, number> = { source: 11, claim: 11, topic: 15 };
export const DIM = 0.15; // canvas :1015 (a kind switched off) - and the range's dimMode 0.12
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

// canvas :256 legend, in the canvas's order and words
export const LEGEND: { cls: EdgeClass; text: string }[] = [
  { cls: "supports", text: "supports" },
  { cls: "contradicts", text: "contradicts" },
  { cls: "same", text: "same claim" },
  { cls: "gap", text: "gap" },
  { cls: "link", text: "cites, belongs to or links (a link between pages has no type)" },
];
// canvas :990-993: the focus state's five kind chips
export type ChipKind = FocusKind | "gap" | "report";
export const KIND_CHIPS: { kind: ChipKind; name: string }[] = [
  { kind: "source", name: "Sources" }, { kind: "claim", name: "Claims" }, { kind: "gap", name: "Gaps" }, { kind: "topic", name: "Topics" }, { kind: "report", name: "Reports" },
];

function Shape({ kind, x, y, r, cls, off }: { kind: FocusKind; x: number; y: number; r: number; cls: string; off?: boolean }) {
  const c = `dv-fshape dv-fk-${kind}${off ? " dv-off" : ""} ${cls}`;
  if (kind === "source" || kind === "topic") return <circle cx={x} cy={y} r={r} className={c} />; // a topic is a 30 px circle on the canvas
  return <rect x={x - r} y={y - r} width={r * 2} height={r * 2} rx={2} className={c} transform={`rotate(45 ${x} ${y})`} />; // the claim's diamond
}

export type FocusProps = {
  centre: { key: string; kind: FocusKind; name: string; state: string };
  nbrs: FocusNbr[];
  from: string | null;                 // the key of the node you came from: it gets the ring
  onPick: (n: FocusNbr) => void;
  note?: string | null;                // what is not drawn (a read still going, an untyped edge left out)
  narrow?: boolean;                    // a phone-width main: a narrower board with larger type
  off: ReadonlySet<ChipKind>;          // kinds switched off by a Highlight chip: dimmed
  onToggle: (k: ChipKind) => void;
  outside?: ReadonlySet<string>;       // keys of neighbours that joined outside the time range: dimmed
};

export const FocusView = memo(function FocusView({ centre, nbrs, from, onPick, note, narrow, off, onToggle, outside }: FocusProps) {
  const g = narrow ? FOCUS_GEOM_NARROW : FOCUS_GEOM;
  const l = focusLayout(centre, nbrs, g, from);
  const c = l.centre;
  const CR = CENTRE_R[centre.kind];
  const centreOff = centre.state !== "active";
  const dimOf = (n: FocusNbr) => (outside?.has(n.key) ? "range" : off.has(n.kind) ? "kind" : null);
  const nOut = l.items.filter((it) => outside?.has(it.nbr.key)).length;
  return (
    <div className="dv-focus-box" data-testid="dv-focus-box">
      <div className="dv-kinds" role="group" aria-label="Highlight by kind" data-testid="dv-kinds">
        <span className="meta">Highlight:</span>
        {KIND_CHIPS.map((k) => (
          <button key={k.kind} type="button" className={`dv-kchip${off.has(k.kind) ? " dv-kchip-off" : ""}`} aria-pressed={!off.has(k.kind)} data-testid="dv-kchip" data-kind={k.kind}
            onClick={() => onToggle(k.kind)}><span className={`dv-ksw dv-ksw-${k.kind}`} aria-hidden="true" />{k.name}</button>
        ))}
      </div>
      <svg className="dv-svg dv-focus" viewBox={`0 0 ${g.w} ${g.h}`} style={{ aspectRatio: `${g.w} / ${g.h}` }} role="group" aria-label={`${centre.name} and the ${l.total} ${l.total === 1 ? "item" : "items"} connected to it`}
        data-testid="dv-focus" data-total={l.total} data-shown={l.items.length} data-more={l.more} data-board={narrow ? "narrow" : "wide"} data-w={g.w} data-h={g.h}>
        <g aria-hidden="true">
          {l.items.map((it) => {
            const d = dimOf(it.nbr);
            return <line key={it.nbr.key} x1={c.x} y1={c.y} x2={it.x} y2={it.y} className={`dv-fedge dv-fe-${it.nbr.edge}`} opacity={d === "range" ? DIM : 1} data-testid="dv-fedge" data-key={it.nbr.key} data-edge={it.nbr.edge} data-rel={it.nbr.rel} data-dim={d ?? ""} />;
          })}
        </g>
        <g data-testid="dv-fcentre" data-key={centre.key} data-kind={centre.kind} aria-label={`${centre.name}, in the centre`} role="img">
          <circle cx={c.x} cy={c.y} r={CR + 5} className="dv-fcentre-ring" />
          <Shape kind={centre.kind} x={c.x} y={c.y} r={CR} cls="dv-fcentre-shape" off={centreOff} />
          <text x={c.x} y={c.y + CR + 6 + g.name} textAnchor="middle" className="dv-flabel dv-flabel-c" style={{ fontSize: g.name }}>{clip(centre.name, g.clip + 8)}</text>
          <text x={c.x} y={c.y + CR + 8 + g.name + g.rel} textAnchor="middle" className="dv-frel" style={{ fontSize: g.rel }}>in the centre</text>
        </g>
        {l.items.map((it) => {
          const n = it.nbr;
          const came = n.key === from;
          const r = KIND_R[n.kind];
          const d = dimOf(n);
          // no aria-label: the button's name is its own visible text (WCAG 2.5.3, label in name), so it can never differ from what is drawn
          return (
            <g key={n.key} className="dv-fnode" role="button" tabIndex={0} opacity={d ? DIM : 1} data-testid="dv-fnode" data-key={n.key} data-kind={n.kind} data-edge={n.edge} data-rel={n.rel}
              data-state={n.state} data-from={came ? "true" : "false"} data-dim={d ?? ""} data-angle={((it.angle * 180) / Math.PI).toFixed(1)}
              onClick={() => onPick(n)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onPick(n); } }}>
              {came && <circle cx={it.x} cy={it.y} r={r + 5} className="dv-fring" data-testid="dv-fring" />}
              <Shape kind={n.kind} x={it.x} y={it.y} r={r} cls={`dv-fn-${n.edge}`} off={n.state !== "active"} />
              <text x={it.x} y={it.y + r + 3 + g.name} textAnchor="middle" className="dv-flabel" style={{ fontSize: g.name }}>{clip(n.name, g.clip)}</text>
              <text x={it.x} y={it.y + r + 5 + g.name + g.rel} textAnchor="middle" className="dv-frel" style={{ fontSize: g.rel }}>{clip(came ? `${n.rel} · you came from here` : n.rel, g.clip + 14)}</text>
            </g>
          );
        })}
      </svg>
      {l.more > 0 && <p className="note" role="status" data-testid="dv-fmore">+{l.more} more {l.more === 1 ? "connection" : "connections"}: the first {l.items.length} are drawn; all of them are listed beside it.</p>}
      {l.total === 0 && <p className="meta" data-testid="dv-fnone">Nothing is connected to this to draw.</p>}
      {nOut > 0 && <p className="meta" data-testid="dv-frange">{nOut} of the {l.items.length} drawn joined outside the time range, so {nOut === 1 ? "it is" : "they are"} dimmed.</p>}
      {note && <p className="meta" data-testid="dv-fnote">{note}</p>}
      <ul className="dv-legend" aria-label="What the lines mean" data-testid="dv-legend">
        {LEGEND.map((e) => (
          <li key={e.cls} data-edge={e.cls}><span className={`dv-lg dv-lg-${e.cls}`} aria-hidden="true" /><span>{e.text}</span></li>
        ))}
      </ul>
      <p className="meta dv-hint">Click anything to make it the centre and see what it connects to. Use Step back or the trail above to return.</p>
    </div>
  );
});
