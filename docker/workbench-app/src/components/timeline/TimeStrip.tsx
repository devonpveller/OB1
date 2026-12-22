// The Library time strip (rwr-lib-timeline): ONE strip above the lists of Discover, For my document, Saved and Insights. A slim row
// (no card): what it measures, thin relative-activity bars with a "now" line, and the controls - This week / This month / Custom...
// and Hide. Pointer events select a range on the bars (drag, click a bar for its period, drag a handle to resize, drag the band to
// move it, double-click or the x to clear); the arrow keys do the same from the keyboard. Custom opens a calendar range. The span is
// remembered by the account (lib/timeline-span.ts); the selected range is not stored anywhere.
//
// The strip draws what its FEED hands it (per-day counts); where the days come from is the tab's business (the adapter in
// lib/timeline-feeds.ts), so a tab that has no dates yet says so here instead of drawing bars that mean nothing.
import { useEffect, useRef, useState } from "react";
import type { SpanStore } from "../../lib/timeline-span";
import type { FeedView } from "../../lib/timeline-feeds";
import {
  QUICK_PICKS, axisLabels, axisOf, barHeights, bucketAt, bucketCounts, bucketOf, dShort, moveRange, monthGrid, monthOf, rangeLabel,
  rangeOfBuckets, shiftMonth, spanName, tipText, todayNum, type Day, type Range, type Remembered,
} from "../../lib/timeline";
import "./timeline.css";

export type StripProps = {
  meaning: string; // "When it joined" / "When you saved it" / "Attention in this period"
  verb: string; // the filter chip's first word: Joined / Saved / Attention
  feed: FeedView;
  store: SpanStore;
  range: Range | null;
  onRange: (r: Range | null) => void;
  hiddenCount: number; // items the range hides in the list below (0 when the tab has no list to hide from)
  pills?: boolean; // What's shifting (rwr-shift-lanes): the canvas draws the span choices as separate 24 px pills; Library keeps the joined control (default)
  ranked?: string; // Insights (rwr-ins-ui-a): what the interests are ranked for, said in the strip as "Ranked for 3-9 Dec"
};

type Drag = { mode: "new" | "left" | "right" | "move"; anchor: number; start: Range | null; startBucket: number; moved: boolean };

export function TimeStrip({ meaning, verb, feed, store, range, onRange, hiddenCount, ranked, pills }: StripProps) {
  const { remembered, set } = store;
  const today = todayNum();
  const axis = axisOf(remembered.span, today);
  const counts = bucketCounts(axis, feed.perDay);
  const heights = barHeights(counts);
  const sum = counts.reduce((a, b) => a + b, 0);
  const noun = feed.noun;
  const barsRef = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const [hover, setHover] = useState(-1);
  const [showDetails, setShowDetails] = useState(false);
  const [cal, setCal] = useState<{ open: boolean; a: Day | null; b: Day | null; month: { year: number; month: number } }>({ open: false, a: null, b: null, month: monthOf(today) });

  // a span that moved the axis drops a selection that is no longer on it (a custom apply sets its own range right after)
  const lo = range ? bucketOf(axis, range.from) : -1;
  const hi = range ? bucketOf(axis, range.to) : -1;
  const bandOn = range !== null && hi >= 0 && lo < axis.n;
  const bandLo = Math.max(0, lo), bandHi = Math.min(axis.n - 1, hi);

  const where = (e: { clientX: number }) => {
    const r = barsRef.current?.getBoundingClientRect();
    return r ? bucketAt(axis, e.clientX - r.left, r.width) : 0;
  };
  const down = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest?.("[data-clear]")) return;
    const k = where(e);
    const h = (e.target as HTMLElement).dataset?.handle;
    try { barsRef.current?.setPointerCapture?.(e.pointerId); } catch { /* a browser without capture still gets the moves over the bars */ }
    if (range && bandOn && h === "left") drag.current = { mode: "left", anchor: bandHi, start: range, startBucket: k, moved: false };
    else if (range && bandOn && h === "right") drag.current = { mode: "right", anchor: bandLo, start: range, startBucket: k, moved: false };
    else if (range && bandOn && k >= bandLo && k <= bandHi && bandHi > bandLo) drag.current = { mode: "move", anchor: k, start: range, startBucket: k, moved: false };
    else drag.current = { mode: "new", anchor: k, start: range, startBucket: k, moved: false };
    if (drag.current.mode === "new") onRange(rangeOfBuckets(axis, k, k)); // a click on a bar picks its period at once
  };
  const move = (e: React.PointerEvent) => {
    const k = where(e);
    setHover(k);
    const d = drag.current;
    if (!d) return;
    if (k !== d.startBucket) d.moved = true;
    if (d.mode === "new" || d.mode === "left" || d.mode === "right") onRange(rangeOfBuckets(axis, d.anchor, k));
    else if (d.start) onRange(moveRange(axis, d.start, k - d.startBucket));
  };
  const up = (e: React.PointerEvent) => {
    try { barsRef.current?.releasePointerCapture?.(e.pointerId); } catch { /* not captured */ }
    drag.current = null;
  };
  const key = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") { onRange(null); return; }
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const dir = e.key === "ArrowLeft" ? -1 : 1;
    if (!range || !bandOn) { onRange(rangeOfBuckets(axis, axis.n - 1, axis.n - 1)); return; }
    if (e.shiftKey) onRange(rangeOfBuckets(axis, bandLo, Math.max(bandLo, Math.min(axis.n - 1, bandHi + dir))));
    else onRange(moveRange(axis, range, dir));
  };

  const pick = (next: Remembered) => { set(next); onRange(null); setCal((c) => ({ ...c, open: false })); };
  const choose = (kind: "week" | "month") => pick({ span: { kind }, hidden: false });
  const openCal = () => setCal((c) => (c.open ? { ...c, open: false } : { open: true, a: null, b: null, month: monthOf(remembered.span.kind === "custom" ? remembered.span.to : today) }));
  const applyCustom = (a: Day, b: Day) => {
    const r = { from: Math.min(a, b), to: Math.max(a, b) };
    set({ span: { kind: "custom", ...r }, hidden: false });
    onRange(r);
    setCal((c) => ({ ...c, open: false }));
  };
  const cellPick = (d: Day) => setCal((c) => (c.a === null || c.b !== null ? { ...c, a: d, b: null } : { ...c, b: d }));
  const calLo = cal.a === null ? null : cal.b === null ? cal.a : Math.min(cal.a, cal.b);
  const calHi = cal.a === null ? null : cal.b === null ? cal.a : Math.max(cal.a, cal.b);
  const grid = monthGrid(cal.month.year, cal.month.month, today);
  const calRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (cal.open) calRef.current?.querySelector<HTMLElement>("button")?.focus(); }, [cal.open]);

  const setHidden = (hidden: boolean) => set({ span: remembered.span, hidden });

  // ── hidden: one line ──
  if (remembered.hidden) {
    return (
      <div className="tl tl-collapsed" data-testid="timeline" data-hidden="true" data-span={spanName(remembered.span)}>
        <button type="button" className="tl-btn" data-testid="tl-show" aria-label="Show the timeline" onClick={() => setHidden(false)}>
          {spanName(remembered.span)} {"·"} {feed.state === "ready" ? `${sum} ${sum === 1 ? noun.one : noun.many}` : feed.state === "loading" ? "reading" : "no dates yet"} {"·"} Show timeline
        </button>
        {store.saveNote && <p className="tl-err" role="status" data-testid="tl-save-note">{store.saveNote}</p>}
      </div>
    );
  }

  const countLine = feed.state === "none" ? "No dates here yet"
    : feed.state === "loading" ? "Reading the dates"
    : feed.state === "failed" ? "Could not be read"
    : feed.state === "off" ? "Attention tracking is off"
    : range ? `${sumIn(feed.perDay, range)} of ${feed.total} ${feed.total === 1 ? noun.one : noun.many}` : `${sum} ${sum === 1 ? noun.one : noun.many} in ${spanName(remembered.span).toLowerCase()}`;
  const labels = axisLabels(axis);
  const tipLeft = hover >= 0 && hover < axis.n ? `${((hover + 0.5) / axis.n) * 100}%` : "0";

  return (
    <div className="tl" data-testid="timeline" data-hidden="false" data-span={spanName(remembered.span)} data-feed={feed.state} aria-label="Timeline" role="group">
      <div className="tl-what">
        <strong data-testid="tl-meaning" title="The span you choose is saved to your account on the server, not in the browser.">{meaning}</strong>
        <span className="meta" data-testid="tl-count">{countLine}</span>
        {ranked && <span className="meta tl-ranked" data-testid="tl-ranked">{ranked}</span>}
      </div>

      <div className="tl-mid">
        <div
          ref={barsRef} className="tl-bars" data-testid="tl-bars" role="application" tabIndex={0}
          aria-label="Time bars. Drag to select a range, or use the arrow keys. Escape clears."
          title="Drag to select a range. Click a bar to pick that period. Double-click to clear."
          onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onPointerLeave={() => { setHover(-1); }}
          onDoubleClick={() => onRange(null)} onKeyDown={key}
        >
          {bandOn && <div className="tl-bandbg" aria-hidden="true" style={{ left: `${(bandLo / axis.n) * 100}%`, width: `${((bandHi - bandLo + 1) / axis.n) * 100}%` }} />}
          <div className="tl-cols" aria-hidden="true">
            {counts.map((n, k) => (
              <span key={k} className="tl-col" data-testid="tl-col" data-n={n} data-in={String(!bandOn || (k >= bandLo && k <= bandHi))} data-empty={String(n === 0)} style={{ height: `${feed.state === "ready" ? heights[k] : 2}px` }} />
            ))}
          </div>
          {bandOn && (
            <div className="tl-band" data-testid="tl-band" style={{ left: `${(bandLo / axis.n) * 100}%`, width: `${((bandHi - bandLo + 1) / axis.n) * 100}%` }}>
              <span className="tl-handle" data-handle="left" data-testid="tl-handle-left" />
              <span className="tl-handle" data-handle="right" data-testid="tl-handle-right" />
              <button type="button" className="tl-x" data-clear="true" data-testid="tl-band-clear" aria-label="Clear the range" onPointerDown={(e) => e.stopPropagation()} onClick={() => onRange(null)}>{"×"}</button>
            </div>
          )}
          <div className="tl-now" aria-hidden="true" />
          {hover >= 0 && hover < axis.n && feed.state === "ready" && (
            <span className="tl-tip" data-testid="tl-tip" style={{ left: tipLeft }}>{tipText(axis, hover, counts[hover], noun)}</span>
          )}
        </div>
        <div className="tl-axis" aria-hidden="true"><span>{labels.left}</span><span>{labels.mid}</span><span>{labels.right}</span></div>
      </div>

      <div className="tl-side">
        <div className="tl-row">
          <div className={"tl-seg" + (pills ? " tl-pills" : "")} role="radiogroup" aria-label="Timeline span" data-testid="tl-span" title="Your last chosen span is saved per user on the server and is the default next time.">
            <button type="button" role="radio" aria-checked={remembered.span.kind === "week" && !cal.open} data-testid="tl-week" onClick={() => choose("week")}>This week</button>
            <button type="button" role="radio" aria-checked={remembered.span.kind === "month" && !cal.open} data-testid="tl-month" onClick={() => choose("month")}>This month</button>
            <button type="button" role="radio" aria-checked={remembered.span.kind === "custom" || cal.open} aria-haspopup="dialog" data-testid="tl-custom" onClick={openCal}>
              {remembered.span.kind === "custom" ? `Custom: ${rangeLabel(remembered.span)}` : "Custom…"}
            </button>
          </div>
          <button type="button" className={"tl-btn tl-hide" + (pills ? " tl-pills" : "")} data-testid="tl-hide" aria-label="Hide the timeline" onClick={() => setHidden(true)}>Hide</button>
        </div>

        <div className="tl-note" data-testid="tl-line" aria-live="polite">
          {range && (
            <span className="tl-filter" data-testid="tl-filter">{verb} {rangeLabel(range)}<button type="button" aria-label="Clear the time filter" data-testid="tl-filter-clear" onClick={() => onRange(null)}>{"×"}</button></span>
          )}
          {range && hiddenCount > 0 && (
            <span data-testid="tl-hidden">{hiddenCount} hidden by the time filter {"·"} <button type="button" className="tl-link" data-testid="tl-show-all" onClick={() => onRange(null)}>show all</button></span>
          )}
          {!range && <span data-testid="tl-remembered">Your last span is remembered (saved per user on the server)</span>}
        </div>

        {cal.open && (
          <div ref={calRef} className="tl-cal" role="dialog" aria-label="Custom date range" data-testid="tl-cal" onKeyDown={(e) => { if (e.key === "Escape") setCal((c) => ({ ...c, open: false })); }}>
            <div className="tl-fields">
              <div className="tl-field"><span className="meta">From</span><strong data-testid="tl-cal-from">{calLo === null ? "—" : dShort(calLo)}</strong></div>
              <div className="tl-field"><span className="meta">To</span><strong data-testid="tl-cal-to">{calHi === null || cal.b === null ? "—" : dShort(calHi)}</strong></div>
            </div>
            <div className="tl-month">
              <button type="button" className="tl-btn sm" aria-label="Previous month" data-testid="tl-cal-prev" onClick={() => setCal((c) => ({ ...c, month: shiftMonth(c.month, -1) }))}>{"‹"}</button>
              <strong data-testid="tl-cal-title">{grid.title}</strong>
              <button type="button" className="tl-btn sm" aria-label="Next month" data-testid="tl-cal-next" onClick={() => setCal((c) => ({ ...c, month: shiftMonth(c.month, 1) }))}>{"›"}</button>
            </div>
            <div className="tl-grid" aria-hidden="true">{["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"].map((d) => <span key={d}>{d}</span>)}</div>
            <div className="tl-grid" role="group" aria-label={grid.title}>
              {grid.cells.map((c, i) => c === null ? <span key={"b" + i} /> : (
                <button
                  key={c.day} type="button" className="tl-cell" data-testid="tl-cell" data-day={c.day} disabled={c.future}
                  data-edge={String(c.day === cal.a || c.day === cal.b)} data-mid={String(calLo !== null && calHi !== null && c.day >= calLo && c.day <= calHi)}
                  aria-label={`${dShort(c.day)} ${new Date(c.day * 86_400_000).getUTCFullYear()}`} aria-pressed={c.day === cal.a || c.day === cal.b} onClick={() => cellPick(c.day)}
                >{c.label}</button>
              ))}
            </div>
            <div className="tl-quick">
              <span className="meta">Quick picks</span>
              {QUICK_PICKS.map((q) => <button key={q.label} type="button" className="tl-btn sm" data-testid="tl-quick" onClick={() => applyCustom(today - (q.days - 1), today)}>{q.label}</button>)}
            </div>
            <div className="tl-foot">
              <span className="meta" data-testid="tl-cal-hint">{cal.a === null ? "Click a first day" : cal.b === null ? "Now click a last day, or Apply for this one day" : ""}</span>
              <button type="button" className="tl-btn sm" data-testid="tl-cal-cancel" onClick={() => setCal((c) => ({ ...c, open: false }))}>Cancel</button>
              <button type="button" className="tl-btn sm pri" data-testid="tl-cal-apply" disabled={cal.a === null} onClick={() => cal.a !== null && applyCustom(cal.a, cal.b ?? cal.a)}>Apply</button>
            </div>
          </div>
        )}
      </div>

      <div className="tl-chip-line">
        {feed.state === "none" && feed.note && <span className="meta" data-testid="tl-none">{feed.note}</span>}
        {feed.state === "off" && <span className="meta" data-testid="tl-off">Attention tracking is off, so there is nothing to draw. You can switch it on in Settings.</span>}
        {store.phase === "unsupported" && <span className="meta" data-testid="tl-unsupported">This server cannot keep your span yet, so it is forgotten when you leave this page.</span>}
        {store.saveNote && <p className="tl-err" role="status" data-testid="tl-save-note">{store.saveNote}</p>}
        {store.failure && (
          <p className="tl-err" role="alert" data-testid="tl-span-error">
            Your remembered span could not be read: {store.failure.what}. This week is shown meanwhile.{" "}
            <button type="button" className="tl-btn sm" data-testid="tl-span-retry" onClick={store.retry}>Retry</button>{" "}
            <button type="button" className="tl-btn sm" data-testid="tl-span-details-btn" aria-expanded={showDetails} onClick={() => setShowDetails((v) => !v)}>Show details</button>
          </p>
        )}
        {feed.state === "failed" && feed.failure && (
          <p className="tl-err" role="alert" data-testid="tl-feed-error">
            The dates for this tab could not be read: {feed.failure.what}.{" "}
            <button type="button" className="tl-btn sm" data-testid="tl-feed-retry" onClick={feed.retry}>Retry</button>{" "}
            <button type="button" className="tl-btn sm" data-testid="tl-feed-details-btn" aria-expanded={showDetails} onClick={() => setShowDetails((v) => !v)}>Show details</button>
          </p>
        )}
        {showDetails && (store.failure || feed.failure) && <p className="tl-details" data-testid="tl-details">{[store.failure?.detail, feed.failure?.detail].filter(Boolean).join(" / ")}</p>}
      </div>
    </div>
  );
}

function sumIn(perDay: ReadonlyMap<Day, number>, r: Range): number {
  let n = 0;
  for (const [d, c] of perDay) if (d >= r.from && d <= r.to) n += c;
  return n;
}
