// One part of a change as prose (rwr-review-inline-diff): the sentence before, then each changed group as the old text struck through
// (<del>) and the new text inserted (<ins>), the canvas's "Inline diff" (Review.dc.html). Everything here is TEXT: the document's words
// reach the page only as React text nodes, never as HTML.
// Told apart without colour: <del> is struck through with a "-" and the spoken label "Removed:"; <ins> is underlined with a "+" and
// "Added:". The labels, the sign and the markers for invisible characters carry data-aux, so a test (or a person copying) can rebuild the
// old and the new text from the data-seg elements alone: same + del = the old text, same + ins = the new text.
import { memo } from "react";
import type { PartView, Piece, Row, Seg } from "./inline-diff";
import { isBlank, pieces } from "./inline-diff";

// `lead`: ONE plain space followed by a letter, standing between two sentences on a line, takes no room (it stays in the text), so the first letter
// lines up with the one above. Never an indentation, a tab, two spaces or a line's first space (the row says so): whitespace that means something is drawn.
function Text({ t, spaces, lead = false }: { t: string; spaces: boolean; lead?: boolean }) {
  if (lead && !spaces && /^ (?=\S)/.test(t)) return <><span className="rev-lead"> </span><Text t={t.slice(1)} spaces={spaces} /></>;
  const ps: Piece[] = pieces(t, spaces);
  return <>{ps.map((x, i) => (x.mark ? <span key={i} className="rev-vis" data-show={x.mark.show} title={x.mark.name} data-vis={x.mark.name}>{x.t}</span> : x.t))}</>;
}

// The line breaks that END a block take no room, else an empty line is drawn under it; they stay in the text (`rev-eol`). But only the ones that are
// NOT a difference: under a wholly added or wholly removed block all of them; in a struck/inserted pair only as many as both sides end with. A line break one
// side has more than the other is a difference and is drawn as a mark (a block of nothing but line breaks is drawn whole, as marks).
const trailingBreaks = (segs: Seg[] | null): number => {
  if (!segs) return 0;
  const all = segs.map((s) => s.t).join("");
  const m = /\n+$/.exec(all);
  return m && /\S/.test(all.slice(0, all.length - m[0].length)) ? m[0].length : 0;
};
function cutBreaks(segs: Seg[], n: number): Seg[] {
  const out = segs.map((s) => ({ ...s }));
  let left = n;
  while (left > 0 && out.length) {
    const last = out[out.length - 1];
    const m = /\n+$/.exec(last.t);
    if (!m) break;
    const k = Math.min(left, m[0].length);
    last.t = last.t.slice(0, last.t.length - k);
    left -= k;
    if (last.t === "") out.pop();
  }
  return out;
}

// `hide` line breaks at the end take no room; the next `mark` are drawn as marks (they are the difference)
function Segs({ segs, emph, lead, hide = 0, mark = 0 }: { segs: Seg[]; emph: boolean; lead: boolean; hide?: number; mark?: number }) {
  const shown = hide + mark > 0 ? cutBreaks(segs, hide + mark) : segs;
  return (
    <>
      {shown.map((s, i) => {
        // a plain space or line break is drawn only where it IS the difference: a changed text of nothing else
        const spaces = s.diff && isBlank(s.t);
        const inner = <Text t={s.t} spaces={spaces} lead={lead && i === 0} />;
        return s.diff && emph ? <span key={i} className="rev-hot" data-hot="">{inner}</span> : <span key={i}>{inner}</span>;
      })}
      {mark > 0 && <span className={emph ? "rev-hot" : undefined} data-hot={emph ? "" : undefined}><Text t={"\n".repeat(mark)} spaces={true} /></span>}
      {hide > 0 && <span className="rev-eol">{"\n".repeat(hide)}</span>}
    </>
  );
}

function Del({ segs, emph, lead, hide, mark, paired }: { segs: Seg[]; emph: boolean; lead: boolean; hide: number; mark: number; paired: boolean }) {
  return (
    <del className="rev-idel" data-seg="del" data-pair={paired ? "" : undefined} data-testid="rev-del">
      <span className="rev-sr" data-aux="">Removed: </span><span className="rev-sign" aria-hidden="true" data-aux="">{"−"}</span>
      <Segs segs={segs} emph={emph} lead={lead} hide={hide} mark={mark} />
    </del>
  );
}
function Ins({ segs, emph, lead, hide, mark, paired }: { segs: Seg[]; emph: boolean; lead: boolean; hide: number; mark: number; paired: boolean }) {
  return (
    <ins className="rev-iins" data-seg="ins" data-pair={paired ? "" : undefined} data-testid="rev-ins">
      <span className="rev-sr" data-aux="">Added: </span><span className="rev-sign" aria-hidden="true" data-aux="">+</span>
      <Segs segs={segs} emph={emph} lead={lead} hide={hide} mark={mark} />
    </ins>
  );
}

function RowView({ r }: { r: Row }) {
  if (r.k === "same") return <span className="rev-isame" data-seg="same" data-blank={isBlank(r.t) ? "" : undefined}><Text t={r.t} spaces={false} lead={r.lead} /></span>;
  const td = trailingBreaks(r.del);
  const ti = trailingBreaks(r.ins);
  const both = !!r.del && !!r.ins;
  const h = both ? Math.min(td, ti) : 0;
  const hd = both ? h : td;
  const hi = both ? h : ti;
  return (
    <>
      {r.del && <Del segs={r.del} emph={r.emph} lead={r.leadDel} hide={hd} mark={td - hd} paired={both} />}
      {r.ins && <Ins segs={r.ins} emph={r.emph} lead={r.leadIns} hide={hi} mark={ti - hi} paired={both} />}
    </>
  );
}

// how many times a part has been drawn (a test counts them: a decision must not draw the other parts again)
export const drawn = { n: 0 };
function InlineDiffView({ v, n }: { v: PartView; n: number }) {
  drawn.n++;
  return (
    <div className="rev-ix" data-testid="rev-diff" data-mode={v.mode} role="group" aria-label={`The change in part ${n}`}>
      {v.before && <p className="rev-ictx" data-testid="rev-before"><span className="rev-sr" data-aux="">The sentence before: </span><Text t={v.before} spaces={false} /></p>}
      {v.mode === "raw" ? (
        <>
          <p className="rev-iraw-note" data-testid="rev-raw" role="note"><strong>Shown as raw text.</strong> {v.rawWhy}</p>
          {v.old !== "" && (
            <del className="rev-idel" data-seg="del" data-testid="rev-del">
              <span className="rev-sr" data-aux="">Removed: </span><span className="rev-sign" aria-hidden="true" data-aux="">{"−"}</span>
              <pre className="rev-ipre" role="region" tabIndex={0} aria-label={`The old text of part ${n}, whole`}><Text t={v.old} spaces={false} /></pre>
            </del>
          )}
          {v.neu !== "" && (
            <ins className="rev-iins" data-seg="ins" data-testid="rev-ins">
              <span className="rev-sr" data-aux="">Added: </span><span className="rev-sign" aria-hidden="true" data-aux="">+</span>
              <pre className="rev-ipre" role="region" tabIndex={0} aria-label={`The new text of part ${n}, whole`}><Text t={v.neu} spaces={false} /></pre>
            </ins>
          )}
        </>
      ) : v.rows.map((r, i) => <RowView key={i} r={r} />)}
    </div>
  );
}
export const InlineDiff = memo(InlineDiffView);
