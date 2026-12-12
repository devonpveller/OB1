// Library > Insights (rwr-ins-ui-a): my attention, my interests and what is tracked, and one question before anything is counted.
//   first run     the opt-in card (what is counted, never kept, how it is used, private): nothing is tracked and nothing is shown until
//                 "Switch on"; "Keep off" records the answer (state off, asked) and stays off.
//   on            Attention by week (heatmap) and Your interests (same topics, names and order), twinned by a click; the time strip's range
//                 re-ranks the interests, dims the weeks outside it and says "Ranked for <range>"; What's tracked; Library in numbers.
//   paused / off  the tab says so and shows no learning (the server sends none either).
// Everything shown is the caller's own (the server's seam, no id in any path). Nothing is stored in the browser; the whole tree is keyed by the
// signed-in person, so another person arriving takes every note, panel and highlight of the last one with it.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link } from "../../shell/Link";
import { settingsHref } from "../../components/failure";
import { isoToDay, rangeLabel, type Range } from "../../lib/timeline";
import {
  KIND_WORD, dontTrack, failureLines, nameOf, openHref, points, readHeatmap, readInterests, readLibrary, readNames, readNotice, readTracked,
  setAttention, trackAgain, whatYouDid, TREND, weekInRange, shadePct,
  type HeatView, type InterestsView, type LibraryView, type Notice, type TrackedView,
} from "./insights-data";
import { Failed, useSlot } from "./slot";
import { MiddleColumn, RightColumn, useSuggestions } from "./InsightsMore";
import { radioHref, checkPerson, whoNow, type Who } from "./insights-b-data";
import "./insights.css";

const SETTINGS = settingsHref({ pane: "user-attention-tracking", from: "library" });
// What the tab tells the Library: whether the person has answered the question (the strip reads their days only after that) and whether
// a ranking is on screen (the strip says "Ranked for ..." only then). null = not known yet.
export type InsightsStatus = { asked: boolean | null; ranking: boolean };
export function Insights({ subject, range, onChanged, onStatus }: { subject: string | null; range: Range | null; onChanged?: () => void; onStatus?: (s: InsightsStatus) => void }) {
  if (subject === null) return <p className="card meta" role="status" data-testid="ins-waiting">Checking who you are...</p>;
  return <InsightsFor key={subject} subject={subject} range={range} onChanged={onChanged} onStatus={onStatus} />;
}

function InsightsFor({ subject, range, onChanged, onStatus }: { subject: string; range: Range | null; onChanged?: () => void; onStatus?: (s: InsightsStatus) => void }) {
  const [version, setVersion] = useState(0); // bumps after a switch or a don't-track change: everything is read again
  const [tracked, retryTracked] = useSlot<TrackedView>(readTracked, [version]);
  const [notice] = useSlot<Notice>(() => readNotice().then((s) => s.notice), [version]);
  const [tab, setTab] = useState<"you" | "lib">("you");
  const [hl, setHl] = useState<string | null>(null);
  const [panel, setPanel] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [fail, setFail] = useState<string[] | null>(null);
  const [failWho, setFailWho] = useState(false); // the failure is 'could not confirm who is signed in' (nothing was sent)
  const [nameTick, setNameTick] = useState(0);
  useEffect(() => { void readNames().then(() => setNameTick((n) => n + 1)); }, []);

  const on = tracked.state === "ready" && tracked.data.state === "on";
  const rkey = range ? `${range.from}-${range.to}` : "all";
  const [interests, retryInterests] = useSlot<InterestsView>(() => readInterests(range), [rkey, version], on);
  const [heat, retryHeat] = useSlot<HeatView>(() => readHeatmap(range), [rkey, version], on);
  const [lib, retryLib] = useSlot<LibraryView>(readLibrary, [version], tab === "lib");
  // Settings > Library "Show suggestions": read only once tracking is on; until it is known (or if it cannot be read) no suggestion is drawn or read
  const [sug, retrySug] = useSuggestions(on && tab === "you", version);
  const suggestions = sug.state === "ready" ? sug.data : null;

  // the last write that was tried: the failure card's Retry repeats exactly it (it does not just dismiss the card)
  const lastTry = useRef<{ run: () => Promise<unknown>; said: string; who: Who } | null>(null);
  const change = async (run: () => Promise<unknown>, said: string, who: Who = whoNow(subject)) => {
    if (busy) return;
    lastTry.current = { run, said, who };
    setBusy(true); setNote(null); setFail(null); setFailWho(false);
    const c = await checkPerson(who).catch(() => "unknown" as const);
    if (c === "other") { setBusy(false); return; } // another person is on the page: nothing is written for the last one, and that tree is gone
    if (c === "unknown") { setFail(failureLines(new Error("whoami"))); setFailWho(true); setBusy(false); return; } // R4: nothing was sent, say so, Retry
    try { await run(); setNote(said); setVersion((n) => n + 1); onChanged?.(); } catch (e) { setFail(failureLines(e)); }
    setBusy(false);
  };
  const retryChange = async () => { const l = lastTry.current; if (l) await change(l.run, l.said, l.who); else setFail(null); };
  const name = useMemo(() => (t: string) => nameOf(t), [nameTick]); // eslint-disable-line react-hooks/exhaustive-deps

  const asked = tracked.state === "ready" ? tracked.data.asked : null;
  const ranking = tracked.state === "ready" && tracked.data.state === "on" && tab === "you" && interests.state === "ready" && interests.data.learning;
  useEffect(() => { onStatus?.({ asked, ranking }); }, [asked, ranking]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => onStatus?.({ asked: null, ranking: false }), []); // eslint-disable-line react-hooks/exhaustive-deps

  if (tracked.state === "loading") return <p className="card meta" role="status" data-testid="ins-loading">Reading your Insights.</p>;
  if (tracked.state === "failed") return <Failed id="ins-failed" which="tracked" lines={tracked.lines} onRetry={retryTracked} />;
  const t = tracked.data;

  // ── first run: asked once, before any counting ──
  if (!t.asked && t.state === "off") {
    const n = notice.state === "ready" ? notice.data : null;
    return (
      <div className="ins">
        <section className="card ins-first" aria-labelledby="ins-first-h" data-testid="ins-optin">
          <h2 id="ins-first-h">Switch on attention tracking?</h2>
          <p className="meta">It stays off until you switch it on, and you are asked once.</p>
          <p><strong>Counted:</strong> {n?.counted || "Per topic, what you open and for how long, what you cite, search for, research, discuss and save. Counts and minutes only."}</p>
          <p><strong>Never kept:</strong> {n?.never_kept || "The text of your private sources, what you type, anything other people do, and topics you mark \"don't track\"."}</p>
          <p><strong>How it is used:</strong> {n?.used_for || "For this tab and the explorations it suggests."} {n?.private || "It is private to you, stays on this server and is never sent to any model."}</p>
          <div className="ins-acts">
            <button type="button" className="pri" data-testid="ins-switch-on" disabled={busy} onClick={() => void change(() => setAttention("on"), "Attention tracking is on.")}>Switch on</button>
            <button type="button" data-testid="ins-keep-off" disabled={busy} onClick={() => void change(() => setAttention("off"), "Attention tracking stays off.")}>Keep off</button>
          </div>
          <p className="meta">You can change this any time in <Link to={SETTINGS}>Settings &gt; Attention</Link>.</p>
          {fail && <Failed id="ins-change-failed" which={failWho ? "who" : "optin"} lines={fail} onRetry={retryChange} />}
        </section>
      </div>
    );
  }

  const stateWord = t.state === "on" ? "on" : t.state === "paused" ? "paused" : "off";
  return (
    <div className="ins" data-testid="ins" data-state={t.state}>
      <div className="ins-head">
        <div className="ins-tabs" role="group" aria-label="Insights view">
          <button type="button" aria-pressed={tab === "you"} data-testid="ins-tab-you" onClick={() => setTab("you")}>Your interests</button>
          <button type="button" aria-pressed={tab === "lib"} data-testid="ins-tab-lib" onClick={() => setTab("lib")}>The library in numbers</button>
        </div>
        <span className="pill private ins-private">only you see this &middot; worked out on this server</span>
        <span className="meta ins-line" data-testid="ins-line">
          {t.state === "on" ? <>Tracking is on &middot; <Link to={SETTINGS} data-testid="ins-pause-link">Pause</Link></> : t.state === "paused" ? <>Tracking is paused &middot; <Link to={SETTINGS}>Settings &gt; Attention</Link></> : <>Tracking is off &middot; <Link to={SETTINGS}>Settings &gt; Attention</Link></>}
        </span>
        <button type="button" aria-expanded={panel} data-testid="ins-tracked-btn" onClick={() => setPanel((v) => !v)}>What's tracked</button>
        {t.state === "on" && <button type="button" data-testid="ins-head-pause" disabled={busy} onClick={() => void change(() => setAttention("paused"), "Attention tracking is paused.")}>Pause</button>}
        {t.state === "paused" && <button type="button" data-testid="ins-head-resume" disabled={busy} onClick={() => void change(() => setAttention("on"), "Attention tracking is on.")}>Resume</button>}
      </div>

      {panel && <TrackedPanel t={t} busy={busy} change={change} name={name} close={() => setPanel(false)} />}
      {note && <p className="note" role="status" data-testid="ins-note">{note}</p>}
      {fail && <Failed id="ins-change-failed" which={failWho ? "who" : "change"} lines={fail} onRetry={retryChange} />}

      {tab === "lib" && (
        lib.state === "loading" ? <p className="meta" role="status">Reading the numbers.</p>
          : lib.state === "failed" ? <Failed id="ins-lib-failed" which="lib" lines={lib.lines} onRetry={retryLib} />
            : <LibraryNumbers v={lib.data} />
      )}

      {tab === "you" && t.state !== "on" && (
        <section className="card ins-off" data-testid="ins-off" data-state={t.state}>
          <h2>{t.state === "paused" ? "Attention tracking is paused" : "Attention tracking is off"}</h2>
          <p className="meta">{t.state === "paused"
            ? "Nothing new is counted while it is paused, and no interests are shown until you resume. What was counted before is kept."
            : "Nothing is counted, and no interests are shown. What was counted before is kept until you clear it in Settings > Attention."}</p>
          <div className="ins-acts">
            <button type="button" className="pri" data-testid="ins-resume" disabled={busy} onClick={() => void change(() => setAttention("on"), "Attention tracking is on.")}>{t.state === "paused" ? "Resume" : "Switch on"}</button>
          </div>
          <p className="meta" data-testid="ins-inlets-off">Your inlets are not compared with your interests while tracking is {t.state === "paused" ? "paused" : "off"}. <Link to={SETTINGS}>Settings &gt; Attention</Link></p>
        </section>
      )}

      {tab === "you" && t.state === "on" && (
        interests.state === "failed" || heat.state === "failed" ? (
          <Failed id="ins-read-failed" which="read" lines={interests.state === "failed" ? interests.lines : heat.state === "failed" ? heat.lines : []}
            onRetry={async () => { await Promise.all([retryInterests(), retryHeat()]); }} />
        ) : interests.state === "loading" || heat.state === "loading" ? <p className="meta" role="status" data-testid="ins-reading">Reading your interests.</p>
          : !interests.data.learning ? (
            <section className="card ins-off" data-testid="ins-off" data-state="off"><h2>Attention tracking is off</h2><p className="meta">No interests are shown.</p></section>
          ) : (
            <Learned iv={interests.data} hv={heat.data} range={range} hl={hl} setHl={setHl} name={name} busy={busy} change={change}
              others={<>
                <MiddleColumn range={range} version={version} suggestions={suggestions} name={name} refreshNames={() => setNameTick((n) => n + 1)} />
                <RightColumn subject={subject} version={version} suggestions={suggestions} suggestionsFailed={sug.state === "failed" ? sug.lines : null} retrySuggestions={retrySug} name={name} refreshNames={() => setNameTick((n) => n + 1)} />
              </>} />
          )
      )}
      <span hidden data-testid="ins-state-word">{stateWord}</span>
    </div>
  );
}

function TrackedPanel({ t, busy, change, name, close }: { t: TrackedView; busy: boolean; change: (r: () => Promise<unknown>, s: string) => Promise<void>; name: (t: string) => string; close: () => void }) {
  return (
    <section className="card ins-panel" aria-label="What's tracked" data-testid="ins-tracked">
      <h2>What's tracked, and what isn't</h2>
      <p><strong>Tracked, per topic:</strong> what you open and for how long, what you cite, search for, research, discuss and save. Counts and minutes only.</p>
      <p><strong>Not tracked:</strong> the text of your private sources, what you type, anything other people do, and topics you mark "don't track".</p>
      <p><strong>Where it lives:</strong> on this server, in your own space. It is never sent to a cloud model, never shared, and never used for anyone else's suggestions.</p>
      <p className="meta" data-testid="ins-held">{t.rows} {t.rows === 1 ? "event is" : "events are"} held{t.oldestAt ? ` since ${t.oldestAt.slice(0, 10)}` : ""}.</p>
      <div className="ins-acts">
        {t.state === "on" && <button type="button" data-testid="ins-pause" disabled={busy} onClick={() => void change(() => setAttention("paused"), "Attention tracking is paused.")}>Pause</button>}
        {t.state === "paused" && <button type="button" data-testid="ins-resume-panel" disabled={busy} onClick={() => void change(() => setAttention("on"), "Attention tracking is on.")}>Resume</button>}
        {t.state !== "off" && <button type="button" className="danger-line" data-testid="ins-switch-off" disabled={busy} onClick={() => void change(() => setAttention("off"), "Attention tracking is off. What was counted is kept until you clear it in Settings > Attention.")}>Switch tracking off</button>}
        <button type="button" data-testid="ins-tracked-close" onClick={close}>Close</button>
        {t.state === "off" && <button type="button" data-testid="ins-switch-on-panel" disabled={busy} onClick={() => void change(() => setAttention("on"), "Attention tracking is on.")}>Switch on</button>}
      </div>
      <h3>Topics you marked "don't track"</h3>
      {t.untracked.length === 0 ? <p className="meta" data-testid="ins-untracked-empty">None. Mark one from Your interests.</p> : (
        <ul className="ins-untracked" data-testid="ins-untracked">
          {t.untracked.map((u) => (
            <li key={u}><span>{name(u)}</span>
              <button type="button" disabled={busy} data-testid="ins-track-again" aria-label={`Track ${name(u)} again`} onClick={() => void change(() => trackAgain(u), `${name(u)} is tracked again.`)}>Track again</button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const weekLabel = (iso: string) => { const d = isoToDay(iso); return d === null ? iso : new Date(d * 86_400_000).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }); };

function Learned({ iv, hv, range, hl: hlIn, setHl, name, busy, change, others }: {
  iv: InterestsView; hv: HeatView; range: Range | null; hl: string | null; setHl: (t: string | null) => void; name: (t: string) => string;
  busy: boolean; change: (r: () => Promise<unknown>, s: string) => Promise<void>; others: ReactNode;
}) {
  const order = iv.interests; // the heatmap draws the same topics in the same order (the server gives both from one ranking)
  // a highlight on a topic that is no longer listed (the range changed and dropped it) is no highlight: nothing dims, and the state is cleared
  const hl = hlIn !== null && order.some((i) => i.topic === hlIn) ? hlIn : null;
  useEffect(() => { if (hlIn !== null && hl === null) setHl(null); }, [hlIn, hl, setHl]);
  const pick = (t: string) => setHl(hl === t ? null : t);
  const rows = order.map((i) => hv.rows.find((r) => r.topic === i.topic) ?? { rank: i.rank, topic: i.topic, tracked: i.tracked, cells: hv.weeks.map(() => null) });
  const cols = hv.weeks.length;
  return (
    <div className="ins-grid">
      <section className="card ins-card ins-main" aria-labelledby="ins-heat-h" data-testid="ins-heat">
        <h2 id="ins-heat-h" className="lab">Attention by week</h2>
        <p className="meta">The same topics as Your interests below, in the same order and with the same names. Darker = more of your time that week, last 8 weeks. Click a row to find that topic in the list.</p>
        {rows.length === 0 ? <p className="meta" data-testid="ins-heat-empty">Nothing yet. Topics show up here as you work.</p> : (
          <div className="ins-heatgrid" style={{ gridTemplateColumns: `minmax(0, 200px) repeat(${cols}, minmax(0, 1fr))` }} role="group" aria-label="Attention by week">
            <span />
            {hv.weeks.map((w) => <span key={w} className="meta ins-week" data-testid="ins-week" data-out={String(!weekInRange(w, range))}>{weekLabel(w)}</span>)}
            {rows.map((r, n) => {
              const on = hl === r.topic, dim = hl !== null && !on;
              return (
                <HeatRowView key={r.topic} r={r} n={n + 1} label={name(r.topic)} weeks={hv.weeks} max={hv.max} range={range} on={on} dim={dim} pick={() => pick(r.topic)} />
              );
            })}
          </div>
        )}
        <hr className="ins-rule" />
        <h2 className="lab">Your interests</h2>
        <p className="meta"><strong className="ins-ranked" data-testid="ins-ranked">{range ? `Ranked for ${rangeLabel(range)}.` : "Ranked for the whole span shown."}</strong> Topics that already exist in your library, ranked by what you do with them: opens, minutes read, cites, searches, research, discussion and saves. Click one to highlight its heatmap row above.</p>
        <div className="ins-cols meta" aria-hidden="true"><span className="ins-num">#</span><span className="ins-topic">Topic and what you did</span><span className="ins-act">Trend · actions</span></div>
        {order.length === 0 && <p className="meta" data-testid="ins-empty">No interests yet. They appear as you open, cite and search.</p>}
        <ul className="ins-list">
          {order.map((i, n) => {
            const on = hl === i.topic, dim = hl !== null && !on;
            const label = name(i.topic);
            const href = openHref(i.topic);
            const tr = TREND[i.direction] ?? { text: i.direction || "steady", tone: "" as const };
            return (
              <li key={i.topic} className="ins-row" data-testid="ins-row" data-topic-kind={i.kind} data-hl={String(on)} data-dim={String(dim)}>
                <span className="ins-num">{n + 1}</span>
                <button type="button" className="ins-topic" aria-pressed={on} data-testid="ins-pick" onClick={() => pick(i.topic)}>
                  <strong>{label}</strong>
                  <span className="meta">{i.tracked ? whatYouDid(i.byKind) : "not tracked: nothing new is recorded for this topic, and it is left out of suggestions"}{range && i.tracked ? ` · in this range: ${points(i.points)}` : ""}</span>
                </button>
                <div className="ins-act">
                  <span className={"pill " + (i.tracked ? tr.tone : "")} data-testid="ins-trend">{i.tracked ? tr.text : "not tracked"}</span>
                  <div className="ins-btns">
                    {href && <Link to={href} className="btn sm" data-testid="ins-open">Open topic</Link>}
                    {i.tracked && <Link to={radioHref(i.topic)} className="btn sm" data-testid="ins-radio" title="Start a standing series about this interest: opens Podcasts, Studio, a new radio on it">Make a radio</Link>}
                    <button type="button" disabled={busy} data-testid="ins-dont-track" aria-label={`${i.tracked ? "Don't track this" : "Track again"}: ${label}`}
                      title={i.tracked ? "Stop counting this topic and leave it out of suggestions" : "Start counting this topic again"}
                      onClick={() => void change(() => (i.tracked ? dontTrack(i.topic) : trackAgain(i.topic)), i.tracked ? `Not tracking ${label}. What was already counted is kept, and is no longer shown here.` : `${label} is tracked again.`)}>{i.tracked ? "Don't track this" : "Track again"}</button>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
        {iv.total > order.length && <p className="meta" data-testid="ins-more">Showing the top {order.length} of {iv.total}.</p>}
      </section>
      {others}
    </div>
  );
}

function HeatRowView({ r, n, label, weeks, max, range, on, dim, pick }: {
  r: { topic: string; tracked: boolean; cells: (number | null)[] }; n: number; label: string; weeks: string[]; max: number; range: Range | null; on: boolean; dim: boolean; pick: () => void;
}) {
  return (
    <>
      <button type="button" className="ins-heatlab" aria-pressed={on} data-testid="ins-heat-label" data-hl={String(on)} data-dim={String(dim)} title={label} onClick={pick}>{n}. {label}</button>
      {weeks.map((w, j) => {
        const v = r.cells[j] ?? null;
        const out = !weekInRange(w, range);
        const pct = shadePct(v, max);
        return (
          <span key={w} role="img" className="ins-cell" data-testid="ins-cell" data-out={String(out)} data-dim={String(dim)} data-hl={String(on)} data-null={String(v === null)} data-v={v ?? ""} data-shade={pct ?? ""}
            aria-label={`${label}, week of ${weekLabel(w)}: ${v === null ? "not tracked" : points(v)}`} title={`${weekLabel(w)}: ${v === null ? "not tracked" : points(v)}`}
            style={pct !== null ? { background: `color-mix(in srgb, var(--accent) ${pct}%, transparent)` } : undefined} />
        );
      })}
    </>
  );
}

// The canvas draws "Sources per topic" bars, "Cited most by your documents" and claims resting on one source PER TOPIC; the library route (rwr-ins-api-a)
// returns totals only, so those three are not drawn (findings: differences). What it does return is laid out the way the canvas lays out its right column.
function LibraryNumbers({ v }: { v: LibraryView }) {
  const row = (k: string, n: number, id: string) => <div className="ins-nrow" key={id}><span>{k}</span><span className="ins-n" data-testid={id}>{n}</span></div>;
  return (
    <div className="ins-libs" data-testid="ins-library">
      <section className="card ins-card"><h2 className="lab">In the shared library</h2>
        {row("Sources", v.shared.sources, "n-sources")}{row("Claims", v.shared.claims, "n-claims")}
        <p className="meta">The same for everyone. These counts do not depend on attention tracking.</p>
      </section>
      <div className="ins-side">
        <section className="card ins-card"><h2 className="lab">Claims resting on one source</h2>
          {row("In the whole library", v.shared.claimsOnOneSource, "n-one-source")}
          <Link to="/research/start" className="btn sm" data-testid="n-research-weakest">Research the weakest</Link>
        </section>
        <section className="card ins-card"><h2 className="lab">Your reading</h2>
          {row("Saved, unread", v.mine.readingUnread, "n-unread")}{row("Favourites", v.mine.favourites, "n-favourites")}
        </section>
        <section className="card ins-card"><h2 className="lab">Yours</h2>
          {row("Documents", v.mine.documents, "n-documents")}{row("Ideas", v.mine.ideas, "n-ideas")}{row("Research runs", v.mine.runs, "n-runs")}
        </section>
      </div>
    </div>
  );
}

export { KIND_WORD };
