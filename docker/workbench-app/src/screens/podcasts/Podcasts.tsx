// Podcasts, Listen (rwr-podcasts, rwr-pod-listen): ONE timeline of everything the signed-in person can hear or is waiting for, newest first, with
// date separators; tabs All / Radios / Episodes / In progress / Failed / Pinned (the chosen one kept on the server, ui.podcasts_tab); the player
// and the status cards (Live now, In progress, Failed) sit above it. Mine / Shared is a label on each row. "Make an episode" is the dialog the
// Studio switch and Open Studio open until Studio has its own screen. "Live now" stays empty until the discussion items land (rwr-disc-ui);
// the Radios tab is a plain empty state until radios exist.
//
// Everything is for ONE known subject: the screen lives under a key made of the last known subject (and the address), so a different
// person on the page drops the lists, the open player, the open dialog and its draft. An episode's or request's title is shown here
// and nowhere else: not in the page title, the address, a toast or the browser storage (the screen keeps nothing there at all).
// Who may see what is the server's rule (one 404 for another person's unshared episode and for a missing one); this screen never asks
// for anyone else's row, and a refusal never says whose it was. No model is called from here.
import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "../../shell/Link";
import { MAX_LEN, peekCached, rememberCached, syncKeptSubject, useKeptQuery } from "../../lib/kept-query";
import { KeptClear, KeptLine } from "../../components/kept/KeptBox";
import { ItemPicker, type PickerItem } from "../../components/picker";
import { ApiError } from "../../lib/api";
import { forgetSettingsRead } from "../../lib/settings-read";
import { stateEpoch } from "../../lib/state";
import {
  aboutSearch, audioUrl, beingMade, failed, fromSearch, KINDS, lengthText, makeBody, makeEpisode, makeRequested, ownerLabel, pinCounts, readEpisodes, readPins, readRequests, readSources, readTab, readTeams,
  retryRequest, TABS, tabCounts, TAB_UNCONFIRMED, timeline, TITLE_MAX, UNCONFIRMED, when, whoIsSignedIn, writeTab, type Episode, type Kind, type Pin, type RenderRequest, type Source, type Tab, type Team,
} from "./podcasts-data";
import { FailedCard } from "./FailedCard";
import { PodAbout } from "../../components/about";
import "./podcasts.css";

type Load<T> = { state: "loading" } | { state: "failed" } | { state: "ok"; data: T };
export const POLL_MS = 10_000;

export function Podcasts({ subject, whoAnswered, onRetry = () => window.location.reload() }: { subject: string | null; whoAnswered: boolean; onRetry?: () => void }) {
  const last = useRef<string | null>(null);
  if (subject) last.current = subject;
  const known = subject ?? last.current;
  if (!known) {
    return (
      <div className="screen podcasts" data-testid="podcasts">
        <h1 className="sr-only">Podcasts</h1>
        {whoAnswered
          ? <p className="meta" data-testid="podcasts-failed-who">Could not tell who you are, so nothing is shown. <button type="button" onClick={onRetry}>Try again</button></p>
          : <p className="meta" role="status" data-testid="podcasts-waiting">Checking who you are...</p>}
      </div>
    );
  }
  syncKeptSubject(known);
  const search = window.location.search;
  // ?about= opens the About dialog and is taken out of the address when it closes: it is not part of the screen's identity, so closing it never remounts the screen
  const q = new URLSearchParams(search);
  q.delete("about");
  return <PodcastsScreen key={known + "|" + q.toString()} search={search} subject={known} />;
}

// One list: loads on mount and on reload(); a failed RE-read keeps what is on screen (never an empty list).
// `cached` names a list kept in memory for the box (rwr-r3-memory): shown at once on the next open, then read again.
function useList<T>(read: () => Promise<T>, cached?: string): [Load<T>, () => void] {
  const [s, setS] = useState<Load<T>>(() => { const c = cached ? peekCached<T>("podcasts", cached) : undefined; return c !== undefined ? { state: "ok", data: c } : { state: "loading" }; });
  const live = useRef(true);
  const go = useCallback(() => {
    read().then(
      (data) => { if (live.current) { if (cached) rememberCached("podcasts", cached, data); setS({ state: "ok", data }); } },
      () => { if (live.current) setS((x) => (x.state === "ok" ? x : { state: "failed" })); },
    );
  }, [read, cached]);
  useEffect(() => { live.current = true; go(); return () => { live.current = false; }; }, [go]);
  return [s, go];
}

function PodcastsScreen({ search, subject }: { search: string; subject: string }) {
  const [eps, reloadEps] = useList(readEpisodes, "episodes");
  const [reqs, reloadReqs] = useList(readRequests);
  const [pins, reloadPins] = useList(readPins);
  const [tab, setTab, tabProblem] = useTab(subject);
  const kept = useKeptQuery("podcasts"); // the title search: its last query and recent ones are kept for me on the server (rwr-r3-memory)
  const q = kept.text;
  const [playing, setPlaying] = useState<string | null>(null);
  const [making, setMaking] = useState(() => fromSearch(search) !== null || makeRequested(search));
  const [about, setAbout] = useState(() => aboutSearch(search)); // the shared About dialog, opened by ?about=<kind>:<id>
  // closing the dialog (or a different person arriving) takes ?about= out of the address, so a reload or the next person does not open it again
  const closeAbout = useCallback(() => {
    setAbout(null);
    const u = new URL(window.location.href);
    if (u.searchParams.has("about")) { u.searchParams.delete("about"); window.history.replaceState(window.history.state, "", u.pathname + u.search + u.hash); }
  }, []);
  const [note, setNote] = useState<string | null>(null);
  const [retryMsg, setRetryMsg] = useState<{ id: string; text: string } | null>(null);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);

  const episodes = eps.state === "ok" ? eps.data : [];
  const requests = reqs.state === "ok" ? reqs.data : [];
  const pinList = pins.state === "ok" ? pins.data : [];
  const making_ = beingMade(requests);
  const bad = failed(requests);
  const reloadAll = useCallback(() => { reloadEps(); reloadReqs(); }, [reloadEps, reloadReqs]);

  // while something is being made, look again now and then: a finished render turns into an episode
  const busyCount = making_.length;
  useEffect(() => {
    if (busyCount === 0) return;
    const t = setInterval(reloadAll, POLL_MS);
    return () => clearInterval(t);
  }, [busyCount, reloadAll]);

  const counts = tabCounts(episodes, requests, pinList);
  const pinsBy = pinCounts(pinList);
  const items = timeline(tab, episodes, requests, pinList, q);
  const playingEp = playing ? episodes.find((e) => e.id === playing) ?? null : null;
  const playingTitle = playingEp?.title ?? pinList.find((p) => p.episodeId === playing)?.episodeTitle ?? null;

  // The card locks its own Retry until this settles; a failed retry says so in the screen's words, under that row only. The write follows an
  // await, so the click's epoch and subject are captured first and BOTH are checked again just before the write: a different person on the
  // page (with or without the shell's reset) gets no retry of this person's request.
  async function tryAgain(r: RenderRequest) {
    const epoch = stateEpoch();
    setRetryMsg(null);
    const who = await whoIsSignedIn(subject);
    if (epoch !== stateEpoch() || !live.current) return;
    if (who === "other") return; // a different person is signed in now: nothing is sent, and nothing is said to them about this one
    if (who === "unknown") { setRetryMsg({ id: r.id, text: UNCONFIRMED }); return; } // the check failed: nothing is sent, and the person is told (never the server's words)
    const out = await retryRequest(r.id);
    if (!live.current || epoch !== stateEpoch()) return;
    if (!out.ok) setRetryMsg({ id: r.id, text: out.message });
    reloadReqs();
  }

  const empty = (() => {
    if (q.trim()) return "No episode has that in its title.";
    return ({
      all: "There is nothing to listen to yet. Episodes you make, and the ones shared with you, show here.",
      radios: "You have no radios yet. Radios are standing series that make a new episode on a schedule; they are set up in Studio once it opens.",
      episodes: "There are no episodes yet.",
      progress: "Nothing is being made right now.",
      failed: "Nothing has failed.",
      pinned: "Nothing pinned yet. While you listen, press Pin this moment and it will be listed here.",
    } as Record<Tab, string>)[tab];
  })();
  const listFailed = (tab === "all" || tab === "episodes") && eps.state === "failed" ? "eps" : (tab === "all" || tab === "progress" || tab === "failed") && reqs.state === "failed" ? "reqs" : tab === "pinned" && pins.state === "failed" ? "pins" : null;
  const listLoading = (tab === "all" ? (eps.state === "loading" || reqs.state === "loading") : tab === "episodes" ? eps.state === "loading" : tab === "pinned" ? pins.state === "loading" : tab === "radios" ? false : reqs.state === "loading");

  return (
    <div className="screen podcasts" data-testid="podcasts">
      <div className="pc-head">
        <h1>Podcasts</h1>
        <nav className="pc-switch" aria-label="Listen or Studio" data-testid="listen-studio">
          <span className="pc-switch-on" aria-current="page" data-testid="switch-listen">Listen</span>
          <Link to="/podcasts?make=1" className="pc-switch-link" data-testid="switch-studio">Studio</Link>
        </nav>
        <span className="meta pc-note" data-testid="pc-hint">Radios are standing series that make a new episode on a schedule. Episodes are one-off podcasts you made. Private until you share. Episodes made earlier in Open Notebook stay in the Notebook archive.</span>
      </div>

      <div role="tablist" aria-label="Filter the timeline" className="pc-tabs" data-testid="tabs">
        {TABS.map((t) => (
          <button key={t.key} type="button" role="tab" id={"tab-" + t.key} aria-selected={tab === t.key} aria-controls="pc-panel" data-testid={"tab-" + t.key}
            className={"pc-tab" + (tab === t.key ? " on" : "")} onClick={() => setTab(t.key)}>
            {t.label}{(t.key === "pinned" ? pins.state === "ok" : t.key === "all" || t.key === "episodes" ? eps.state === "ok" && reqs.state === "ok" : t.key === "radios" || reqs.state === "ok") ? ` ${counts[t.key]}` : ""}
          </button>
        ))}
      </div>
      <span className="meta pc-saved" data-testid="tab-saved-note">Your chosen tab is kept in your account, the same on every device.</span>
      {tabProblem && <span className="meta pc-saved" role="status" data-testid="tab-problem">{tabProblem}</span>}
      <div className="pc-search">
        <label htmlFor="pc-q" className="pc-label">Search the titles</label>
        <div className="kq-row">
          <input id="pc-q" type="text" data-testid="search" value={q} maxLength={MAX_LEN} autoComplete="off" onChange={(e) => kept.setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); kept.submit(); } }} onBlur={kept.submit} />
          <KeptClear kept={kept} testid="pc-kept" />
        </div>
        <KeptLine kept={kept} testid="pc-kept" />
      </div>

      {note && <p className="meta" role="status" data-testid="make-note">{note}</p>}
      {about && <PodAbout kind={about.kind} id={about.id} label="" subject={subject} onClose={closeAbout} onMade={reloadReqs} />}
      {making && (
        <MakeDialog search={search} onClose={() => setMaking(false)}
          onMade={(title) => { setMaking(false); setNote(`Asked for "${title}". It is listed under In progress until it is ready.`); reloadReqs(); }} />
      )}

      <div className="pc-body">
        <aside className="card pc-side" aria-labelledby="pc-side-h" data-testid="side-panel">
          <h2 id="pc-side-h">Studio</h2>
          <p className="meta">New episodes and radios are made in Studio, where you choose the subject, who speaks and how long.</p>
          <button type="button" className="btn pri sm pc-make" data-testid="open-studio" aria-expanded={making} aria-controls="pc-make" disabled={making} onClick={() => { setNote(null); setMaking(true); }}>Open Studio</button>
          <p className="meta">Pick any episode in the list to play it.</p>
        </aside>

        <div className="pc-main">
          {playing && <Player key={playing} title={playingTitle} id={playing} onGone={() => { setPlaying(null); reloadEps(); }} />}

          <div className="pc-cards" data-testid="status-cards">
            <section className="card pc-card pc-live" aria-labelledby="pc-live-h" data-testid="live-now">
              <h2 id="pc-live-h">Live now</h2>
              <p className="empty" data-testid="live-empty">No live discussions are running. They will show here once discussions are available.</p>
            </section>
            <section className="card pc-card" aria-labelledby="pc-making-h" data-testid="being-made">
              <h2 id="pc-making-h">In progress{reqs.state === "ok" ? ` (${making_.length})` : ""}</h2>
              {reqs.state === "loading" && <p className="meta" role="status" data-testid="podcasts-loading">Loading...</p>}
              {reqs.state === "failed" && <p className="meta" data-testid="reqs-failed">Could not load what is being made. <button type="button" onClick={reloadReqs}>Try again</button></p>}
              {reqs.state === "ok" && making_.length === 0 && <p className="empty" data-testid="making-empty">Nothing is being made right now.</p>}
              {making_.length > 0 && <p className="meta">{making_.length === 1 ? "One episode is" : `${making_.length} episodes are`} being made. <button type="button" data-testid="cards-show-progress" onClick={() => setTab("progress")}>Show them</button></p>}
            </section>
            <section className="card pc-card" aria-labelledby="pc-failed-h" data-testid="failed">
              <h2 id="pc-failed-h">Failed{reqs.state === "ok" ? ` (${bad.length})` : ""}</h2>
              {reqs.state === "ok" && bad.length === 0 && <p className="empty" data-testid="failed-empty">Nothing has failed.</p>}
              {bad.length > 0 && <p className="meta">{bad.length === 1 ? "One episode did not finish." : `${bad.length} episodes did not finish.`} <button type="button" data-testid="cards-show-failed" onClick={() => setTab("failed")}>Show them</button></p>}
            </section>
          </div>

          <section className="card pc-timeline" aria-label="Timeline" data-testid="episodes">
            <div id="pc-panel" role="tabpanel" aria-labelledby={"tab-" + tab}>
              {listLoading && <p className="meta" role="status">Loading...</p>}
              {listFailed === "eps" && <p className="meta" data-testid="eps-failed">Could not load the episodes. <button type="button" onClick={reloadEps}>Try again</button></p>}
              {listFailed === "reqs" && <p className="meta" data-testid="reqs-failed-list">Could not load what is being made. <button type="button" onClick={reloadReqs}>Try again</button></p>}
              {listFailed === "pins" && <p className="meta" data-testid="pins-failed">Could not load your pins. <button type="button" onClick={reloadPins}>Try again</button></p>}
              {!listLoading && !listFailed && items.length === 0 && <p className="empty" data-testid="eps-empty">{empty}</p>}
              <ul className="plain pc-list" data-testid="timeline">
                {items.map((it, i) => {
                  if (it.kind === "sep") return <li key={"s" + i + it.day} className="pc-dsep" data-testid="day-sep">{it.label}</li>;
                  if (it.kind === "episode") return <EpisodeRow key={"e" + it.e.id} e={it.e} pins={pinsBy.get(it.e.id) ?? 0} on={it.e.id === playing} onPlay={() => setPlaying(it.e.id)} />;
                  if (it.kind === "making") return <MakingRow key={"m" + it.r.id} r={it.r} />;
                  if (it.kind === "failed") {
                    return (
                      <li key={"f" + it.r.id} className="pc-row pc-failed" data-testid="failed-row" data-id={it.r.id}>
                        <span className="pc-title">{it.r.title}</span>
                        <span className="pill fail">failed</span>
                        <span className="pc-owner" data-testid="owner-label">Mine</span>
                        <FailedCard r={it.r} onRetry={() => tryAgain(it.r)} />
                        {retryMsg?.id === it.r.id && <span className="note-err" role="alert" data-testid="retry-msg">{retryMsg.text}</span>}
                      </li>
                    );
                  }
                  return <PinRow key={"p" + it.p.id} p={it.p} on={it.p.episodeId === playing} onPlay={() => setPlaying(it.p.episodeId)} />;
                })}
              </ul>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}

// The chosen tab, kept for the person on the server (ui.podcasts_tab). It shows All until the read answers; a click before that wins over the
// stored one. Every write follows an await (the version read, the whoami check), so the click's epoch and subject are captured at the click
// and BOTH are checked again before each write: a different person on the page (with or without the shell's reset) gets none of it.
function useTab(subject: string): [Tab, (t: Tab) => void, string | null] {
  const [tab, setTabState] = useState<Tab>("all");
  const [problem, setProblem] = useState<string | null>(null);
  const touched = useRef(false);
  const live = useRef(true);
  const version = useRef<number | null>(null);
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  useEffect(() => {
    live.current = true;
    const epoch = stateEpoch();
    readTab().then((r) => {
      if (!live.current || epoch !== stateEpoch()) return;
      version.current = r.version;
      if (r.tab && !touched.current) setTabState(r.tab);
    }, () => { /* no stored tab: All */ });
    return () => { live.current = false; };
  }, []);
  const set = useCallback((t: Tab) => {
    touched.current = true;
    setTabState(t);
    const epoch = stateEpoch();
    setProblem(null);
    // "other" stops silently; "unknown" (the whoami check failed) writes nothing and says so in a literal sentence
    const same = async () => {
      if (!live.current || epoch !== stateEpoch()) return false;
      const who = await whoIsSignedIn(subject);
      if (!live.current || epoch !== stateEpoch()) return false;
      if (who === "unknown") { setProblem(TAB_UNCONFIRMED); return false; }
      return who === "same";
    };
    chain.current = chain.current.then(async () => {
      try {
        if (!(await same())) return;
        if (version.current === null) { forgetSettingsRead(); const r = await readTab(); if (!(await same())) return; version.current = r.version; }
        try { version.current = await writeTab(t, version.current); }
        catch (e) {
          if (!(e instanceof ApiError && e.status === 409)) return;
          forgetSettingsRead();
          const r = await readTab(); // someone else wrote first: read the version again, once, and write once more
          if (!(await same())) return;
          version.current = await writeTab(t, r.version);
        }
      } catch { /* the tab is only a convenience: the next open shows the last one that was kept */ }
    });
  }, [subject]);
  return [tab, set, problem];
}

function Owner({ label }: { label: string }) {
  return <span className="pc-owner" data-testid="owner-label">{label}</span>;
}
function PinIcon() {
  return <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 17v5" /><path d="M9 3h6l-1 7 3 3H7l3-3z" /></svg>;
}

function EpisodeRow({ e, pins, on, onPlay }: { e: Episode; pins: number; on: boolean; onPlay: () => void }) {
  const len = lengthText(e.seconds);
  return (
    <li className="pc-row" data-testid="episode" data-id={e.id}>
      <span className="pc-tile" aria-hidden="true">{len || "audio"}</span>
      <span className="pc-title">{e.title}</span>
      <Owner label={ownerLabel(e)} />
      <span className="meta">
        {e.mine && !e.shared ? "private to you" : "shared with everyone"}
        {len ? ` · ${len}` : ""}{when(e.createdAt) ? ` · ${when(e.createdAt)}` : ""}
      </span>
      {pins > 0 && <span className="pill pc-pins" data-testid="pin-count" role="img" aria-label={`${pins} pinned`} title={`${pins} pinned`}><PinIcon />{pins}</span>}
      <button type="button" className="btn sm" data-testid="play" aria-pressed={on} onClick={onPlay}>{on ? "Playing" : "Play"}</button>
    </li>
  );
}

// An episode in progress: what it is for, the step, a bar and "ready in about N min" - every word is from the server's fixed sentences (never a service's text)
function MakingRow({ r }: { r: RenderRequest }) {
  const p = r.prog;
  const pct = p.progress === null ? null : Math.round(p.progress * 100);
  return (
    <li className="pc-row pc-making" data-testid="making-row" data-id={r.id}>
      <span className="pc-title">{r.title}</span>
      <Owner label="Mine" />
      <span className="pill wait" data-testid="making-stage">{r.state === "queued" ? "Waiting its turn" : p.stage ?? "Rendering"}</span>
      {p.kindLine && <span className="meta pc-kind" data-testid="making-kind">{p.kindLine}</span>}
      {pct !== null && (
        <div className="pc-bar-line">
          <div role="progressbar" aria-label="Progress" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} className="pc-bar" data-testid="making-bar"><span style={{ width: pct + "%" }} /></div>
          <span className="meta pc-eta" data-testid="making-eta">{p.readyInMin !== null ? `Ready in about ${p.readyInMin} min` : "No estimate yet"}</span>
        </div>
      )}
    </li>
  );
}

function PinRow({ p, on, onPlay }: { p: Pin; on: boolean; onPlay: () => void }) {
  const at = lengthText(p.position);
  return (
    <li className="pc-row pc-pin" data-testid="pin-row" data-id={p.id}>
      <button type="button" className="btn xs pri" data-testid="pin-play" aria-pressed={on} onClick={onPlay}>{on ? "Playing" : `Play ${at}`}</button>
      <span className="pc-title">{p.episodeTitle || "An episode"} <span className="pill">{at}</span></span>
      {p.note && <span className="meta pc-pinnote" data-testid="pin-note">Your note: {p.note}</span>}
      <span className="meta">Play opens this episode.</span>
    </li>
  );
}

// The player: the browser's own audio element on the audio route, so seeking is byte ranges. When the server will not give the
// audio (the one 404: missing, not shared with you, or the file is gone) the player says so and goes away: it never says why.
function Player({ title, id, onGone }: { title: string | null; id: string; onGone: () => void }) {
  const [err, setErr] = useState(false);
  const url = audioUrl(id);
  return (
    <section className="card pc-player" aria-labelledby="pc-player-h" data-testid="player">
      <h2 id="pc-player-h">Now playing</h2>
      {title && <p className="pc-title" data-testid="player-title">{title}</p>}
      {url && !err
        ? <audio controls preload="metadata" src={url} data-testid="audio" onError={() => setErr(true)} />
        : (
          <p className="note-err" role="alert" data-testid="player-gone">
            This episode is not available. <button type="button" data-testid="player-close" onClick={onGone}>Close</button>
          </p>
        )}
    </section>
  );
}

// ---- Make an episode -------------------------------------------------------------------------------------------------------
type Src = Source | null;

function MakeDialog({ search, onClose, onMade }: { search: string; onClose: () => void; onMade: (title: string) => void }) {
  const from = useRef(fromSearch(search)).current;
  const [kind, setKind] = useState<Kind>(from?.kind ?? "run");
  const [src, setSrc] = useState<Src>(from ? { id: from.id, label: "" } : null);
  const [picking, setPicking] = useState(false); // the topic search is open
  const [list, setList] = useState<Load<Source[]>>({ state: "loading" });
  const [filter, setFilter] = useState("");
  const [teams, setTeams] = useState<Load<Team[]>>({ state: "loading" });
  const [team, setTeam] = useState("");
  const [title, setTitle] = useState("");
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);

  useEffect(() => {
    readTeams().then((t) => { if (live.current) { setTeams({ state: "ok", data: t }); setTeam((cur) => cur || t[0]?.id || ""); } },
      () => { if (live.current) setTeams({ state: "failed" }); });
  }, []);

  // the list of the caller's own things of the chosen kind (a topic is searched; a report is only ever the one the address named)
  const listed = kind === "run" || kind === "document" || kind === "idea";
  useEffect(() => {
    if (!listed) return;
    let on = true;
    setList({ state: "loading" });
    readSources(kind as "run" | "document" | "idea").then((d) => {
      if (!on) return;
      setList({ state: "ok", data: d });
      // the thing the address named: give it its own words (from the caller's own list; one that is not in it keeps no label)
      const named = from && from.kind === kind ? d.find((s) => s.id === from.id) : undefined;
      if (named) { setSrc((cur) => (cur && cur.id === named.id && cur.label === "" ? named : cur)); setTitle((t) => (t === "" ? named.label.slice(0, TITLE_MAX) : t)); }
    }, () => { if (on) setList({ state: "failed" }); });
    return () => { on = false; };
  }, [kind, listed]);

  function chooseKind(k: Kind) {
    if (k === kind) return;
    setKind(k); setSrc(null); setFilter(""); setPicking(k === "topic"); setMsg(null);
    if (!touched) setTitle("");
  }
  function choose(s: Source) {
    setSrc(s); setMsg(null);
    if (!touched) setTitle(s.label.slice(0, TITLE_MAX));
  }

  const rows = list.state === "ok" ? list.data.filter((s) => !filter.trim() || s.label.toLowerCase().includes(filter.trim().toLowerCase())) : [];
  const SHOW = 50;
  const ready = !!src && !!team && title.trim() !== "" && !busy;

  async function submit() {
    if (!ready || !src) return;
    setBusy(true); setMsg(null);
    const out = await makeEpisode(makeBody(team, title, kind, src.id));
    if (!live.current) return;
    setBusy(false);
    if (out.ok) onMade(title.trim());
    else setMsg(out.message);
  }

  return (
    <section className="card pc-dialog" id="pc-make" aria-labelledby="pc-make-h" data-testid="make-dialog">
      <h2 id="pc-make-h">Make an episode</h2>
      <p className="meta" data-testid="make-private">The episode starts private to you. Nothing here shares it.</p>

      <fieldset className="radios" data-testid="make-kinds">
        <legend>Made from</legend>
        {KINDS.filter((k) => k.listed || from?.kind === k.key).map((k) => (
          <label key={k.key} className="opt">
            <input type="radio" name="pc-kind" value={k.key} checked={kind === k.key} onChange={() => chooseKind(k.key)} />{k.label}
          </label>
        ))}
      </fieldset>

      {listed && (
        <div className="pc-sources" data-testid="make-sources">
          {from && src?.id === from.id && from.kind === kind && <p className="meta" data-testid="make-named">The {kind} named in the address is chosen.</p>}
          <label htmlFor="pc-filter" className="pc-label">Find yours</label>
          <input id="pc-filter" type="text" value={filter} maxLength={200} autoComplete="off" data-testid="make-filter" onChange={(e) => setFilter(e.target.value)} />
          {list.state === "loading" && <p className="meta" role="status">Loading yours...</p>}
          {list.state === "failed" && <p className="meta" data-testid="make-list-failed">Could not load your {KINDS.find((k) => k.key === kind)!.one}s.</p>}
          {list.state === "ok" && list.data.length === 0 && <p className="empty" data-testid="make-none">You have no {KINDS.find((k) => k.key === kind)!.one}s to make an episode from.</p>}
          {list.state === "ok" && list.data.length > 0 && rows.length === 0 && <p className="empty">None of yours has that in it.</p>}
          {rows.length > SHOW && <p className="meta">Showing {SHOW} of {rows.length}. Type to narrow them.</p>}
          <ul className="plain">
            {rows.slice(0, SHOW).map((s) => (
              <li key={s.id}>
                <label className="opt pc-pick">
                  <input type="radio" name="pc-src" checked={src?.id === s.id} data-testid="make-source" onChange={() => choose(s)} />
                  <span>{s.label}</span>
                </label>
              </li>
            ))}
          </ul>
        </div>
      )}

      {kind === "topic" && (
        <div className="pc-sources" data-testid="make-topic">
          {src && !picking && (
            <p data-testid="make-topic-chosen">Topic: <strong>{src.label}</strong> <button type="button" className="btn sm" onClick={() => setPicking(true)}>Change</button></p>
          )}
          {!src && !picking && <button type="button" className="btn sm" data-testid="make-topic-search" onClick={() => setPicking(true)}>Search for a topic</button>}
          {picking && (
            <ItemPicker mode="single" title="Which topic?" subtitle="A topic page of the shared library. The episode is still private to you."
              scope={{ kind: "library" }} onlyKinds={["page"]} confirmLabel={() => "Use this topic"}
              onCancel={() => setPicking(false)}
              onConfirm={(sel: PickerItem[]) => { const t = sel[0]; if (t) { choose({ id: t.id, label: t.title }); setPicking(false); } }} />
          )}
        </div>
      )}

      {kind === "report" && !from && <p className="meta">Choose a report from where it is shown.</p>}
      {kind === "report" && from && <p className="meta" data-testid="make-named">The report named in the address is chosen.</p>}

      <div className="pc-team" data-testid="make-teams">
        <span className="pc-label" id="pc-team-l">Which team talks it through</span>
        {teams.state === "loading" && <p className="meta" role="status">Loading your teams...</p>}
        {teams.state === "failed" && <p className="meta" data-testid="make-teams-failed">Could not load your teams.</p>}
        {teams.state === "ok" && teams.data.length === 0 && (
          <p className="empty" data-testid="make-no-team">You have no team yet. <Link to="/cast">Set one up in Cast and voices</Link>, then come back.</p>
        )}
        {teams.state === "ok" && teams.data.length > 0 && (
          <div role="radiogroup" aria-labelledby="pc-team-l" className="pc-teamlist">
            {teams.data.map((t) => (
              <label key={t.id} className="opt"><input type="radio" name="pc-team" checked={team === t.id} data-testid="make-team" onChange={() => setTeam(t.id)} />{t.name}</label>
            ))}
          </div>
        )}
      </div>

      <div className="f">
        <label htmlFor="pc-title" className="pc-label">Title</label>
        <input id="pc-title" type="text" value={title} maxLength={TITLE_MAX} autoComplete="off" data-testid="make-title"
          onChange={(e) => { setTitle(e.target.value); setTouched(true); }} />
      </div>

      {msg && <p className="note-err" role="alert" data-testid="make-msg">{msg}</p>}
      <div className="pc-foot">
        <button type="button" className="btn pri" data-testid="make-go" disabled={!ready} onClick={() => void submit()}>{busy ? "Asking..." : "Make the episode"}</button>
        <button type="button" className="btn" data-testid="make-cancel" disabled={busy} onClick={onClose}>Cancel</button>
      </div>
    </section>
  );
}
