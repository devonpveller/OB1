// Podcasts > Now playing (rwr-pod-player), canvas Podcasts.dc.html state 'Now playing': the transcript is the main column (large serif type, the
// speaker's name, a heading at each chapter, Follow playback, click a line to seek, Prev / Next line); a rail with the controls, the chapter strip
// and "Drawn from, at this moment" that follows the playhead; and a narrow timeline strip of the chosen tab that can be hidden.
//
// The audio is the shell's one element (lib/player.ts), so leaving this screen does not stop it. This view only reads the player and the episode's
// script (the timed script route); it writes nothing. The script is read for the episode the PLAYER holds: it is dropped when the episode changes,
// when the player closes, and when the per-person state is reset, and an answer that arrives late is ignored (id, state epoch and live checked).
//
// Follow playback keeps the current line in view inside the transcript's own box (the page is never scrolled). A hand scroll (wheel, touch, or
// the page keys) turns it off and shows "Back to now"; the button turns it on again. Lines are the script's own text, drawn as text, never as markup.
import { memo, useCallback, useEffect, useRef, useState } from "react";
import { FailureCard, words } from "../../components/failure";
import { Link } from "../../shell/Link";
import { closePlayer, playEpisode, togglePlay, usePlayer } from "../../lib/player";
import {
  chapterWidths, drawnAtText, drawnHref, HIDDEN_LINE, KIND_WORD, lineAt, NO_SCRIPT_NOTE, readScript, scrollIntoBox, segmentOfLine, STRIP_NOTE, stepLine,
  TAB_WORD, UNTIMED_NOTE, type Script, type StripRow,
} from "./now-data";
import { AudioFailed } from "./PlayerCard";
import { PinProblemCard } from "./PinProblem";
import { EpisodePins, PinThisButton, usePins } from "./PinsPanel";
import { lengthText, type Tab } from "./podcasts-data";

type Read = { id: string; session: number; state: "loading" | "failed" } | { id: string; session: number; state: "ok"; script: Script };

// One read of the script of the episode the player holds. Late answers are dropped: another episode, a closed player, a reset of the state.
// It is read again for every fresh load of the player (`session`: the same episode played again by the next person is a new read). A reset of the per-person
// state and a different person on the page both CLOSE the player (lib/player.ts), which moves `session`, so one flag is the whole guard: the effect that asked
// is cleaned up the moment the session, the episode or a retry changes, and only an answer to the live effect is kept.
function useScript(id: string | null, session: number): [Read | null, () => void] {
  const [r, setR] = useState<Read | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!id) { setR(null); return; }
    let live = true;
    const fresh = () => live;
    setR({ id, session, state: "loading" });
    readScript(id).then(
      (script) => { if (fresh()) setR({ id, session, state: "ok", script }); },
      () => { if (fresh()) setR({ id, session, state: "failed" }); },
    );
    return () => { live = false; };
  }, [id, session, tick]);
  return [r, () => setTick((n) => n + 1)];
}

const Lines = memo(function Lines({ script, cur, follow, onPick, refs }: { script: Script; cur: number | null; follow: boolean; onPick: (i: number) => void; refs: React.MutableRefObject<Map<number, HTMLElement>> }) {
  const out: React.ReactNode[] = [];
  let lastSeg = -1;
  script.lines.forEach((l, i) => {
    if (l.segment !== lastSeg) {
      lastSeg = l.segment;
      const seg = script.segments[l.segment];
      out.push(<li key={"h" + i} className="np-chead" data-testid="np-chead">{(l.start !== null ? lengthText(l.start) + " · " : "") + (seg?.title || "")}</li>);
    }
    const on = cur === i;
    const body = (
      <>
        <span className="np-who"><span className="np-name" data-testid="np-speaker">{l.speaker}</span>{l.start !== null && <span className="meta np-at">{lengthText(l.start)}</span>}</span>
        <span className="np-text" data-testid="np-text">{l.text}</span>
      </>
    );
    out.push(
      <li key={"l" + i} ref={(el) => { if (el) refs.current.set(i, el); else refs.current.delete(i); }} className={"np-li" + (on ? " on" : "")}>
        {script.lineSeeking
          ? <button type="button" className={"np-line" + (on ? " on" : "")} data-testid="np-line" data-index={i} aria-current={on ? "true" : undefined} onClick={() => onPick(i)}>{body}</button>
          : <div className="np-line plain-line" data-testid="np-line" data-index={i}>{body}</div>}
      </li>,
    );
  });
  return <ol className={"plain np-lines" + (follow && cur !== null ? " follow" : "")} data-testid="np-lines">{out}</ol>;
});

export function NowPlaying({ tab, rows, subject }: { tab: Tab; rows: StripRow[]; subject: string | null }) {
  const p = usePlayer();
  const [read, reload] = useScript(p.id, p.session);
  const [pinsRead, reloadPins] = usePins(p.id, p.session);
  const script = read && read.id === p.id && read.session === p.session && read.state === "ok" ? read.script : null;
  const failedRead = !!read && read.id === p.id && read.session === p.session && read.state === "failed";
  const [follow, setFollow] = useState(true);
  const [stripOpen, setStripOpen] = useState(true);
  const box = useRef<HTMLDivElement>(null);
  const lineEls = useRef(new Map<number, HTMLElement>());

  const timed = !!script && script.lineSeeking;
  const cur = timed ? lineAt(script!.lines, p.time) : null;
  const seg = script ? segmentOfLine(script, cur) : 0;

  useEffect(() => { setFollow(true); }, [p.id]); // a new episode starts following
  useEffect(() => {
    if (!follow || cur === null) return;
    const b = box.current, el = lineEls.current.get(cur);
    if (b && el) scrollIntoBox(b, el);
  }, [follow, cur, script]);

  const err = p.status === "error";
  const playing = p.status === "playing";
  const handOff = () => setFollow(false); // a hand scroll: the person is reading somewhere else
  const pick = (i: number) => {
    const l = script?.lines[i];
    if (!l || l.start === null || !p.id) return;
    setFollow(true);
    playEpisode(p.id, p.title, { at: l.start, seconds: script?.episodeId === p.id ? script.seconds : null });
  };
  const pickRef = useRef(pick);
  pickRef.current = pick;
  const stablePick = useCallback((i: number) => pickRef.current(i), []); // the memoised line list is redrawn only when the current line changes
  if (!p.id) {
    return (
      <section className="card np-empty" data-testid="np-empty" aria-label="Now playing">
        <p className="empty">Nothing is playing. Pick an episode on the list and press Play; it shows here with its script.</p>
        <p><Link to="/podcasts" className="btn sm" data-testid="np-to-list">Back to the list</Link></p>
      </section>
    );
  }

  const step = (dir: -1 | 1) => {
    if (!script || !timed) return;
    const i = stepLine(script.lines, p.time, dir);
    if (i === null) return;
    pick(i);
  };
  const total = p.duration ?? script?.seconds ?? null;
  const chapterIdx = timed ? seg : 0; // the chapters are the segments' own cut, so the current line's segment is the current chapter
  const chapter = script?.chapters[chapterIdx]?.title ?? "";
  const drawn = script?.segments[seg]?.drawn ?? [];
  const speakers = script ? [...new Set(script.lines.map((l) => l.speaker))].slice(0, 6) : [];
  const widths = script ? chapterWidths(script.chapters, total) : [];
  const pinList = pinsRead && pinsRead.id === p.id && pinsRead.session === p.session && pinsRead.state === "ok" ? pinsRead.pins : [];
  const pinMarks = pinList.map((x) => ({ id: x.id, at: lengthText(x.position) || "0:00", left: total && total > 0 ? `${Math.round(Math.max(0, Math.min(100, (x.position / total) * 100)) * 100) / 100}%` : "0%" }));
  const head = total && total > 0 ? Math.max(0, Math.min(100, (p.time / total) * 100)) : 0;

  return (
    <div className="np" data-testid="now">
      <aside className="card np-rail" aria-label="Player" data-testid="np-rail">
        {err && <AudioFailed testid="np-audio-failed" />}
        <div className="np-ctl">
          <button type="button" className="btn" data-testid="np-prev" aria-label="Previous line" disabled={!timed} onClick={() => step(-1)}>{"‹"}</button>
          <button type="button" className="btn pri np-play" data-testid="np-toggle" aria-label={playing ? "Pause" : "Play"} disabled={err} onClick={togglePlay}>
            {playing
              ? <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="5" y="4" width="5" height="16" rx="1" /><rect x="14" y="4" width="5" height="16" rx="1" /></svg>
              : <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 4l13 8-13 8z" /></svg>}
          </button>
          <button type="button" className="btn" data-testid="np-next" aria-label="Next line" disabled={!timed} onClick={() => step(1)}>{"›"}</button>
          <span className="meta np-time" data-testid="np-time">{lengthText(p.time) || "0:00"}{total ? ` / ${lengthText(total)}` : ""}</span>
        </div>
        {script && script.chapters.length > 0 && (
          <>
            <div className="np-strip-bar" role="group" aria-label="Chapters" data-testid="np-chapters">
              <div className="np-chapters">
                {script.chapters.map((c, i) => (
                  <button key={i} type="button" className={"np-chap" + (i === chapterIdx ? " on" : "")} style={{ flex: `${widths[i] ?? 1} 1 0` }} data-testid="np-chapter"
                    aria-label={`Chapter: ${c.title}`} title={c.title} aria-current={i === chapterIdx ? "true" : undefined} disabled={c.start === null} onClick={() => c.start !== null && playEpisode(p.id!, p.title, { at: c.start })} />
                ))}
              </div>
              {pinMarks.map((m) => <span key={m.id} className="np-pin-marker" style={{ left: m.left }} title={`Pin at ${m.at}`} aria-hidden="true" data-testid="np-pin-marker" data-at={m.at} />)}
              {timed && <span className="np-head-mark" style={{ left: head + "%" }} aria-hidden="true" data-testid="np-playhead" />}
            </div>
            <span className="meta" data-testid="np-chapter-line">{chapter}{script.chapters.length > 1 ? ` · section ${chapterIdx + 1} of ${script.chapters.length}` : ""}</span>
          </>
        )}
        <div className="np-pinbox">
          <PinProblemCard subject={subject} />
          <PinThisButton subject={subject} />
        </div>
        <div className="np-drawn" data-testid="np-drawn">
          <span className="np-lab">Drawn from, at this moment</span>
          {script && <span className="meta" data-testid="np-drawn-at">{drawnAtText(timed ? p.time : 0, chapter)}</span>}
          {script && drawn.length === 0 && <span className="meta" data-testid="np-drawn-none">Nothing is recorded for this part.</span>}
          {drawn.map((d, i) => d.readable
            ? <Link key={i} to={drawnHref(d.type, d.id)} className="np-dlink" data-testid="np-drawn-link"><span className="np-kind">{KIND_WORD[d.type]}</span><span className="np-dlabel">{d.label}</span></Link>
            : <p key={i} className="meta np-hidden" data-testid="np-drawn-hidden">{HIDDEN_LINE}</p>)}
          {!script && !failedRead && <span className="meta">Loading the script...</span>}
        </div>
        <EpisodePins read={pinsRead} reload={reloadPins} script={script} title={p.title} />
        <div className="np-foot"><button type="button" className="btn sm" data-testid="np-close" onClick={() => { closePlayer(); }}>Close player</button></div>
      </aside>

      {stripOpen && (
        <aside className="np-strip" aria-label="Timeline" data-testid="np-strip">
          <div className="np-strip-head"><span className="np-lab">Timeline</span><button type="button" className="btn xs" data-testid="np-strip-hide" onClick={() => setStripOpen(false)}>Hide</button></div>
          <div className="np-banner" data-testid="np-strip-banner"><strong>{TAB_WORD[tab]} {"·"} {rows.length}</strong><span className="meta">{STRIP_NOTE[tab]}</span></div>
          <ul className="plain np-strip-list">
            {rows.map((r) => (
              <li key={r.key}>
                {r.episodeId
                  ? <button type="button" className={"np-ep" + (r.episodeId === p.id ? " on" : "")} data-testid="np-strip-ep" aria-pressed={r.episodeId === p.id} onClick={() => playEpisode(r.episodeId!, r.title, { seconds: r.seconds })}>
                    <span className="np-ep-t">{r.title}</span><span className="meta">{r.line}</span>{r.pins > 0 && <span className="pill pc-pins" aria-label={`${r.pins} pinned`}>{r.pins}</span>}
                  </button>
                  : <div className="np-ep static" data-testid="np-strip-ep-static"><span className="np-ep-t">{r.title}</span><span className="meta">{r.line}</span></div>}
              </li>
            ))}
          </ul>
          {rows.length === 0 && <p className="meta" data-testid="np-strip-none">Nothing in this tab.</p>}
        </aside>
      )}

      <section className="card np-main" aria-label="Transcript" data-testid="np-main">
        <div className="np-top">
          {!stripOpen && <button type="button" className="btn xs" data-testid="np-strip-show" onClick={() => setStripOpen(true)}>Timeline</button>}
          <div className="np-title"><span className="np-h" data-testid="np-title">{p.title || script?.title || "An episode"}</span>{speakers.length > 0 && <span className="meta" data-testid="np-speakers">{speakers.join(", ")}</span>}</div>
          {!follow && cur !== null && <button type="button" className="btn sm pri" data-testid="np-back" onClick={() => setFollow(true)}>Back to now</button>}
          <button type="button" className="btn sm" role="switch" aria-checked={follow} data-testid="np-follow" onClick={() => setFollow((f) => !f)}>Follow playback: {follow ? "on" : "off"}</button>
        </div>
        {script && !script.lineSeeking && script.lines.length > 0 && <p className="meta np-note" data-testid="np-note">{UNTIMED_NOTE}</p>}
        {script && script.lines.length === 0 && <p className="empty np-note" data-testid="np-noscript">{NO_SCRIPT_NOTE}</p>}
        {!script && !failedRead && <p className="meta np-note" role="status" data-testid="np-loading">Loading the script...</p>}
        {failedRead && (
          <div className="np-note">
            <FailureCard testid="np-script-failed" what={words("The script for this episode could not be loaded.")} fixable={false}
              next={words("The audio keeps playing. Retry asks for the script again.")} onRetry={async () => { reload(); }} />
          </div>
        )}
        {script && script.lines.length > 0 && (
          <div className="np-box" ref={box} tabIndex={0} aria-label="Script" data-testid="np-transcript" onWheel={handOff} onTouchMove={handOff}
            onKeyDown={(e) => { if (["PageUp", "PageDown", "Home", "End"].includes(e.key)) handOff(); }}>
            <Lines script={script} cur={cur} follow={follow} onPick={stablePick} refs={lineEls} />
          </div>
        )}
      </section>
    </div>
  );
}
