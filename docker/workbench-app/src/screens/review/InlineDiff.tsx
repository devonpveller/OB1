// One part of a change as prose (rwr-review-inline-diff): the sentence before, then each changed group as the old text struck through
// (<del>) and the new text inserted (<ins>), the canvas's "Inline diff" (Review.dc.html). Everything here is TEXT: the document's words
// reach the page only as React text nodes, never as HTML.
// Told apart without colour: <del> is struck through with a "-" and the spoken label "Removed:"; <ins> is underlined with a "+" and
// "Added:". The labels, the sign and the markers for invisible characters carry data-aux, so a test (or a person copying) can rebuild the
// old and the new text from the data-seg elements alone: same + del = the old text, same + ins = the new text.
import type { PartView, Piece, Row, Seg } from "./inline-diff";
import { isBlank, pieces } from "./inline-diff";

// `lead`: ONE plain space followed by a letter, standing between two sentences on a line, takes no room (it stays in the text), so the first letter
// lines up with the one above. Never an indentation, a tab, two spaces or a line's first space (the row says so): whitespace that means something is drawn.
function Text({ t, spaces, lead = false, last = false }: { t: string; spaces: boolean; lead?: boolean; last?: boolean }) {
  // the line breaks that end a block take no room (else an empty line is drawn under it); they stay in the text
  const eol = last && !spaces ? /\n+$/.exec(t) : null;
  if (eol && eol[0].length < t.length) return <><Text t={t.slice(0, t.length - eol[0].length)} spaces={spaces} lead={lead} /><span className="rev-eol">{eol[0]}</span></>;
  if (lead && !spaces && /^ (?=\S)/.test(t)) return <><span className="rev-lead"> </span><Text t={t.slice(1)} spaces={spaces} /></>;
  const ps: Piece[] = pieces(t, spaces);
  return <>{ps.map((x, i) => (x.mark ? <span key={i} className="rev-vis" data-show={x.mark.show} title={x.mark.name} data-vis={x.mark.name}>{x.t}</span> : x.t))}</>;
}

function Segs({ segs, emph, lead }: { segs: Seg[]; emph: boolean; lead: boolean }) {
  return (
    <>
      {segs.map((s, i) => {
        // a plain space or line break is drawn only where it IS the difference: a changed text of nothing else
        const spaces = s.diff && isBlank(s.t);
        const inner = <Text t={s.t} spaces={spaces} lead={lead && i === 0} last={i === segs.length - 1} />;
        return s.diff && emph ? <span key={i} className="rev-hot" data-hot="">{inner}</span> : <span key={i}>{inner}</span>;
      })}
    </>
  );
}

function Del({ segs, emph, lead }: { segs: Seg[]; emph: boolean; lead: boolean }) {
  return (
    <del className="rev-idel" data-seg="del" data-testid="rev-del">
      <span className="rev-sr" data-aux="">Removed: </span><span className="rev-sign" aria-hidden="true" data-aux="">{"−"}</span>
      <Segs segs={segs} emph={emph} lead={lead} />
    </del>
  );
}
function Ins({ segs, emph, lead }: { segs: Seg[]; emph: boolean; lead: boolean }) {
  return (
    <ins className="rev-iins" data-seg="ins" data-testid="rev-ins">
      <span className="rev-sr" data-aux="">Added: </span><span className="rev-sign" aria-hidden="true" data-aux="">+</span>
      <Segs segs={segs} emph={emph} lead={lead} />
    </ins>
  );
}

function RowView({ r }: { r: Row }) {
  if (r.k === "same") return <span className="rev-isame" data-seg="same" data-blank={isBlank(r.t) ? "" : undefined}><Text t={r.t} spaces={false} lead={r.lead} /></span>;
  return (
    <>
      {r.del && <Del segs={r.del} emph={r.emph} lead={r.leadDel} />}
      {r.ins && <Ins segs={r.ins} emph={r.emph} lead={r.leadIns} />}
    </>
  );
}

export function InlineDiff({ v, n }: { v: PartView; n: number }) {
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
