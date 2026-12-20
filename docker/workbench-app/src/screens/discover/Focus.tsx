// The Discover centre as a picture (rwr-discover-focus): the picked item in the middle, its real neighbours evenly round it from 12 o'clock
// (focusLayout), a line to each styled by what the connection is, the relation word under each name, a ring on the one you came from, and a
// legend. Click (or Enter / Space) on a neighbour makes it the centre. Canvas v95 project/Library.dc.html :250-257 (markup), :887-903, :1007-1019.
// Everything shown is named by the caller's Names (a hidden item by its state, never its title); this file reads and stores nothing.
import { memo } from "react";
import { focusLayout, type EdgeClass, type FocusKind, type FocusNbr } from "./focus-model";
import { WORLD_H, WORLD_W } from "./discover-model";

// half-sizes of the canvas's nodes (look(): src 16, clm 13, topic 30 px across), in this 1000-wide world
const KIND_R: Record<FocusKind, number> = { source: 8, claim: 8, topic: 15 };
const CR = 15; // the centre is drawn at least 22 px across with a dark ring (canvas :1010)
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

// canvas :256 legend, in the canvas's order and words
export const LEGEND: { cls: EdgeClass; text: string }[] = [
  { cls: "supports", text: "supports" },
  { cls: "contradicts", text: "contradicts" },
  { cls: "same", text: "same claim" },
  { cls: "gap", text: "gap" },
  { cls: "link", text: "cites, belongs to or links (a link between pages has no type)" },
];

function Shape({ kind, x, y, r, cls, off }: { kind: FocusKind; x: number; y: number; r: number; cls: string; off?: boolean }) {
  const c = `dv-fshape dv-fk-${kind}${off ? " dv-off" : ""} ${cls}`;
  if (kind === "source") return <circle cx={x} cy={y} r={r} className={c} />;
  if (kind === "claim") return <rect x={x - r * 0.8} y={y - r * 0.8} width={r * 1.6} height={r * 1.6} className={c} transform={`rotate(45 ${x} ${y})`} />;
  return <rect x={x - r} y={y - r} width={r * 2} height={r * 2} rx={r * 0.55} className={c} />;
}

export type FocusProps = {
  centre: { key: string; kind: FocusKind; name: string; state: string };
  nbrs: FocusNbr[];
  from: string | null;                 // the key of the node you came from: it gets the ring
  onPick: (n: FocusNbr) => void;
  note?: string | null;                // what is not drawn (a read still going, an untyped edge left out)
};

export const FocusView = memo(function FocusView({ centre, nbrs, from, onPick, note }: FocusProps) {
  const l = focusLayout(centre, nbrs, undefined, from);
  const c = l.centre;
  const centreOff = centre.state !== "active";
  return (
    <div className="dv-focus-box" data-testid="dv-focus-box">
      <svg className="dv-svg dv-focus" viewBox={`0 0 ${WORLD_W} ${WORLD_H}`} role="group" aria-label={`${centre.name} and the ${l.total} ${l.total === 1 ? "item" : "items"} connected to it`}
        data-testid="dv-focus" data-total={l.total} data-shown={l.items.length} data-more={l.more}>
        <g aria-hidden="true">
          {l.items.map((it) => (
            <line key={it.nbr.key} x1={c.x} y1={c.y} x2={it.x} y2={it.y} className={`dv-fedge dv-fe-${it.nbr.edge}`} data-testid="dv-fedge" data-key={it.nbr.key} data-edge={it.nbr.edge} data-rel={it.nbr.rel} />
          ))}
        </g>
        <g data-testid="dv-fcentre" data-key={centre.key} data-kind={centre.kind} aria-label={`${centre.name}, in the centre`} role="img">
          <circle cx={c.x} cy={c.y} r={CR + 5} className="dv-fcentre-ring" />
          <Shape kind={centre.kind} x={c.x} y={c.y} r={CR} cls="dv-fcentre-shape" off={centreOff} />
          <text x={c.x} y={c.y + CR + 20} textAnchor="middle" className="dv-flabel dv-flabel-c">{clip(centre.name, 34)}</text>
          <text x={c.x} y={c.y + CR + 34} textAnchor="middle" className="dv-frel">in the centre</text>
        </g>
        {l.items.map((it) => {
          const n = it.nbr;
          const came = n.key === from;
          const r = KIND_R[n.kind]; // canvas look(): source 16 px, claim 13 px (diamond), topic 30 px across
          const text = `${n.name}: ${n.rel}${came ? ", you came from here" : ""}. Make it the centre`;
          return (
            <g key={n.key} className="dv-fnode" role="button" tabIndex={0} aria-label={text} data-testid="dv-fnode" data-key={n.key} data-kind={n.kind} data-edge={n.edge} data-rel={n.rel}
              data-state={n.state} data-from={came ? "true" : "false"} data-angle={((it.angle * 180) / Math.PI).toFixed(1)}
              onClick={() => onPick(n)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onPick(n); } }}>
              {came && <circle cx={it.x} cy={it.y} r={r + 5} className="dv-fring" data-testid="dv-fring" />}
              <Shape kind={n.kind} x={it.x} y={it.y} r={r} cls={`dv-fn-${n.edge}`} off={n.state !== "active"} />
              <text x={it.x} y={it.y + r + 15} textAnchor="middle" className="dv-flabel" aria-hidden="true">{clip(n.name, 26)}</text>
              <text x={it.x} y={it.y + r + 29} textAnchor="middle" className="dv-frel" aria-hidden="true">{clip(came ? `${n.rel} · you came from here` : n.rel, 40)}</text>
            </g>
          );
        })}
      </svg>
      {l.more > 0 && <p className="note" role="status" data-testid="dv-fmore">+{l.more} more {l.more === 1 ? "connection" : "connections"}: the first {l.items.length} are drawn; all of them are listed below.</p>}
      {l.total === 0 && <p className="meta" data-testid="dv-fnone">Nothing is connected to this to draw.</p>}
      {note && <p className="meta" data-testid="dv-fnote">{note}</p>}
      <ul className="dv-legend" aria-label="What the lines mean" data-testid="dv-legend">
        {LEGEND.map((g) => (
          <li key={g.cls} data-edge={g.cls}><span className={`dv-lg dv-lg-${g.cls}`} aria-hidden="true" /><span>{g.text}</span></li>
        ))}
      </ul>
      <p className="meta dv-hint">Click anything to make it the centre and see what it connects to. Use Step back or the trail above to return.</p>
    </div>
  );
});
