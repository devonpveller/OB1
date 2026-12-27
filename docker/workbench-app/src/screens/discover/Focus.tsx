// The Discover centre as a picture (rwr-discover-focus): the picked item in the middle, its real neighbours evenly round it from 12 o'clock
// (focusLayout), a line to each styled by what the connection is, the relation word under each name, a ring on the one you came from, the
// "Highlight:" kind chips and a legend. Click (or Enter / Space) on a neighbour makes it the centre. Canvas v95 project/Library.dc.html
// :226-229 (Highlight), :250-257 (markup), :887-903, :1007-1019 (layout). Neighbours outside the time range, and kinds switched off by a chip,
// are dimmed, as the canvas does. Everything shown is named by the caller's Names (a hidden item by its state, never its title); this file
// reads and stores nothing.
import { memo } from "react";
import { FOCUS_GEOM, FOCUS_GEOM_NARROW, focusLayout, type EdgeClass, type FocusKind, type FocusNbr } from "./focus-model";

// half-sizes of the canvas's nodes (look(): source 16 px, claim 13 px, topic 30 px across) and of the centre (at least 22 px, topic 30)
const KIND_R: Record<FocusKind, number> = { source: 8, claim: 6.5, topic: 15, report: 8.5 };
const CENTRE_R: Record<FocusKind, number> = { source: 11, claim: 11, topic: 15, report: 11 };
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
export type ChipKind = FocusKind | "gap";
export const KIND_CHIPS: { kind: ChipKind; name: string }[] = [
  { kind: "source", name: "Sources" }, { kind: "claim", name: "Claims" }, { kind: "gap", name: "Gaps" }, { kind: "topic", name: "Topics" }, { kind: "report", name: "Reports" },
];

// the canvas's report node: a 17 px box with border-radius 4px 14px 4px 14px (top-left first), which CSS scales by 17/18
export function leaf(x: number, y: number, r: number): string {
  const s = (2 * r) / 18, a = 4 * s, b = 14 * s, l = x - r, t = y - r, R = x + r, B = y + r;
  const n = (v: number) => v.toFixed(2);
  return `M${n(l + a)} ${n(t)}H${n(R - b)}A${n(b)} ${n(b)} 0 0 1 ${n(R)} ${n(t + b)}V${n(B - a)}A${n(a)} ${n(a)} 0 0 1 ${n(R - a)} ${n(B)}H${n(l + b)}A${n(b)} ${n(b)} 0 0 1 ${n(l)} ${n(B - b)}V${n(t + a)}A${n(a)} ${n(a)} 0 0 1 ${n(l + a)} ${n(t)}Z`;
}

function Shape({ kind, x, y, r, cls, off }: { kind: FocusKind; x: number; y: number; r: number; cls: string; off?: boolean }) {
  const c = `dv-fshape dv-fk-${kind}${off ? " dv-off" : ""} ${cls}`;
  if (kind === "source" || kind === "topic") return <circle cx={x} cy={y} r={r} className={c} />; // a topic is a 30 px circle on the canvas
  if (kind === "report") return <path d={leaf(x, y, r)} className={c} />;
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
  reportsTotal?: number;               // every report linked to the centre that the caller sees (the server lists at most 20 of them)
  picked?: string | null;              // the key of the report whose card is open
  complete?: boolean;                  // every read behind the neighbours has answered: only then "nothing is connected" may be said
};

export const FocusView = memo(function FocusView({ centre, nbrs, from, onPick, note, narrow, off, onToggle, outside, reportsTotal = 0, picked = null, complete = true }: FocusProps) {
  const g = narrow ? FOCUS_GEOM_NARROW : FOCUS_GEOM;
  const l = focusLayout(centre, nbrs, g, from);
  const c = l.centre;
  const CR = CENTRE_R[centre.kind];
  const centreOff = centre.state !== "active";
  const dimOf = (n: FocusNbr) => (outside?.has(n.key) ? "range" : off.has(n.kind) ? "kind" : null);
  const outItems = l.items.filter((it) => outside?.has(it.nbr.key));
  const nOut = outItems.length;
  const listedReports = nbrs.filter((n) => n.kind === "report").length;
  const drawnReports = l.items.filter((it) => it.nbr.kind === "report").length;
  const unlisted = Math.max(0, reportsTotal - listedReports); // reports past the newest 20: counted by the server, not listed anywhere here
  const total = l.total + unlisted;
  const more = total - l.items.length;
  const produced = l.items.some((it) => it.nbr.rel === "produced by");
  return (
    <div className="dv-focus-box" data-testid="dv-focus-box">
      <div className="dv-kinds" role="group" aria-label="Highlight by kind" data-testid="dv-kinds">
        <span className="meta">Highlight:</span>
        {KIND_CHIPS.map((k) => (
          <button key={k.kind} type="button" className={`dv-kchip${off.has(k.kind) ? " dv-kchip-off" : ""}`} aria-pressed={!off.has(k.kind)} data-testid="dv-kchip" data-kind={k.kind}
            onClick={() => onToggle(k.kind)}><span className={`dv-ksw dv-ksw-${k.kind}`} aria-hidden="true" />{k.name}</button>
        ))}
      </div>
      <svg className="dv-svg dv-focus" viewBox={`0 0 ${g.w} ${g.h}`} style={{ aspectRatio: `${g.w} / ${g.h}` }} role="group" aria-label={`${centre.name} and the ${total} ${total === 1 ? "item" : "items"} connected to it`}
        data-testid="dv-focus" data-total={total} data-shown={l.items.length} data-more={more} data-board={narrow ? "narrow" : "wide"} data-w={g.w} data-h={g.h}>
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
          const rep = n.payload.kind === "report" ? n.payload.report : null;
          const name = rep && narrow ? rep.title.trim() || n.name : n.name; // a phone-width label has no room for "Report: " before the title
          return (
            <g key={n.key} className="dv-fnode" role="button" tabIndex={0} aria-expanded={rep ? picked === n.key : undefined} opacity={d ? DIM : 1} data-testid="dv-fnode" data-key={n.key} data-kind={n.kind} data-edge={n.edge} data-rel={n.rel}
              data-state={n.state} data-from={came ? "true" : "false"} data-dim={d ?? ""} data-angle={((it.angle * 180) / Math.PI).toFixed(1)}
              onClick={() => onPick(n)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onPick(n); } }}>
              {came && <circle cx={it.x} cy={it.y} r={r + 5} className="dv-fring" data-testid="dv-fring" />}
              {picked === n.key && <circle cx={it.x} cy={it.y} r={r + 5} className="dv-fpicked" data-testid="dv-fpicked" />}
              <Shape kind={n.kind} x={it.x} y={it.y} r={r} cls={`dv-fn-${n.edge}`} off={n.state !== "active"} />
              <text x={it.x} y={it.y + r + 3 + g.name} textAnchor="middle" className="dv-flabel" style={{ fontSize: g.name }}>{clip(name, g.clip)}</text>
              <text x={it.x} y={it.y + r + 5 + g.name + g.rel} textAnchor="middle" className="dv-frel" style={{ fontSize: g.rel }}>{clip(came ? `${n.rel} · you came from here` : n.rel, g.clip + 14)}</text>
            </g>
          );
        })}
      </svg>
      {more > 0 && <p className="note" role="status" data-testid="dv-fmore">+{more} more {more === 1 ? "connection" : "connections"}: {listedReports ? "" : "the first "}{l.items.length} are drawn; {unlisted ? `all of them are listed beside it, except that only the newest ${listedReports} reports are.` : "all of them are listed beside it."}</p>}
      {reportsTotal > drawnReports && <p className="note" role="status" data-testid="dv-freports">{centre.kind === "claim" ? "Produced by" : "Cited by"} {reportsTotal.toLocaleString("en-US")} {reportsTotal === 1 ? "report" : "reports"}; {drawnReports} {drawnReports === 1 ? "is" : "are"} drawn.</p>}
      {total === 0 && complete && <p className="meta" data-testid="dv-fnone">Nothing is connected to this to draw.</p>}
      {nOut > 0 && <p className="meta" data-testid="dv-frange">{nOut} of the {l.items.length} drawn {outItems.some((it) => it.nbr.kind === "report") ? "are" : "joined"} outside the time range, so {nOut === 1 ? "it is" : "they are"} dimmed.</p>}
      {note && <p className="meta" data-testid="dv-fnote">{note}</p>}
      <ul className="dv-legend" aria-label="What the lines mean" data-testid="dv-legend">
        {LEGEND.map((e) => (
          <li key={e.cls} data-edge={e.cls}><span className={`dv-lg dv-lg-${e.cls}`} aria-hidden="true" /><span>{e.cls === "link" && produced ? e.text.replace("cites, ", "cites, produced, ") : e.text}</span></li>
        ))}
      </ul>
      <p className="meta dv-hint">Click anything to make it the centre and see what it connects to{drawnReports ? "; a report opens its card instead" : ""}. Use Step back or the trail above to return.</p>
    </div>
  );
});
