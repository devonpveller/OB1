// Podcasts (rwr-podcasts): the signed-in person's episodes and the shared ones (All / Mine / Shared), what is being made, what
// failed (with Try again), a player, and "Make an episode" from a run, report, document, idea or topic. "Live now" is the place the
// live discussions will show: it stays empty until the discussion items land (rwr-disc-ui).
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
import {
  audioUrl, beingMade, failed, fromSearch, inTab, KINDS, lengthText, makeBody, makeEpisode, matches, readEpisodes, readRequests, readSources, readTeams,
  retryRequest, TABS, TITLE_MAX, when, type Episode, type Kind, type RenderRequest, type Source, type Tab, type Team,
} from "./podcasts-data";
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
  return <PodcastsScreen key={known + "|" + search} search={search} />;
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

function PodcastsScreen({ search }: { search: string }) {
  const [eps, reloadEps] = useList(readEpisodes, "episodes");
  const [reqs, reloadReqs] = useList(readRequests);
  const [tab, setTab] = useState<Tab>("all");
  const kept = useKeptQuery("podcasts"); // the title search: its last query and recent ones are kept for me on the server (rwr-r3-memory)
  const q = kept.text;
  const [playing, setPlaying] = useState<string | null>(null);
  const [making, setMaking] = useState(() => fromSearch(search) !== null);
  const [note, setNote] = useState<string | null>(null);
  const [retrying, setRetrying] = useState<string | null>(null);
  const [retryMsg, setRetryMsg] = useState<{ id: string; text: string } | null>(null);

  const episodes = eps.state === "ok" ? eps.data : [];
  const requests = reqs.state === "ok" ? reqs.data : [];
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

  const shown = episodes.filter((e) => inTab(e, tab) && matches(e, q));
  const count = (t: Tab) => episodes.filter((e) => inTab(e, t)).length;
  const playingEp = playing ? episodes.find((e) => e.id === playing) ?? null : null;

  async function tryAgain(r: RenderRequest) {
    if (retrying !== null) return;
    setRetrying(r.id);
    setRetryMsg(null);
    const out = await retryRequest(r.id);
    setRetrying(null);
    if (!out.ok) setRetryMsg({ id: r.id, text: out.message });
    reloadReqs();
  }

  return (
    <div className="screen podcasts" data-testid="podcasts">
      <div className="pc-head">
        <h1>Podcasts</h1>
        <span className="meta">Your episodes and the ones shared with everyone. Episodes you make start private to you.</span>
        <button type="button" className="btn pri sm pc-make" data-testid="make-open" aria-expanded={making} aria-controls="pc-make" disabled={making} onClick={() => { setNote(null); setMaking(true); }}>Make an episode</button>
      </div>

      {note && <p className="meta" role="status" data-testid="make-note">{note}</p>}
      {making && (
        <MakeDialog search={search} onClose={() => setMaking(false)}
          onMade={(title) => { setMaking(false); setNote(`Asked for "${title}". It is listed under Being made until it is ready.`); reloadReqs(); }} />
      )}

      <section className="card pc-live" aria-labelledby="pc-live-h" data-testid="live-now">
        <h2 id="pc-live-h">Live now</h2>
        <p className="empty" data-testid="live-empty">No live discussions are running. They will show here once discussions are available.</p>
      </section>

      <section className="card" aria-labelledby="pc-making-h" data-testid="being-made">
        <h2 id="pc-making-h">Being made{reqs.state === "ok" ? ` (${making_.length})` : ""}</h2>
        {reqs.state === "loading" && <p className="meta" role="status" data-testid="podcasts-loading">Loading...</p>}
        {reqs.state === "failed" && <p className="meta" data-testid="reqs-failed">Could not load what is being made. <button type="button" onClick={reloadReqs}>Try again</button></p>}
        {reqs.state === "ok" && making_.length === 0 && <p className="empty" data-testid="making-empty">Nothing is being made right now.</p>}
        <ul className="plain">
          {making_.map((r) => (
            <li key={r.id} className="pc-row" data-testid="making-row" data-id={r.id}>
              <span className="pc-title">{r.title}</span>
              <span className="pill wait">{r.state === "rendering" ? "Rendering" : "Waiting its turn"}</span>
            </li>
          ))}
        </ul>
      </section>

      {bad.length > 0 && (
        <section className="card" aria-labelledby="pc-failed-h" data-testid="failed">
          <h2 id="pc-failed-h">Failed ({bad.length})</h2>
          <ul className="plain">
            {bad.map((r) => (
              <li key={r.id} className="pc-row" data-testid="failed-row" data-id={r.id}>
                <span className="pc-title">{r.title}</span>
                <span className="meta">It did not finish.</span>
                <button type="button" className="btn sm" data-testid="try-again" disabled={retrying !== null} onClick={() => void tryAgain(r)}>
                  {retrying === r.id ? "Trying again..." : "Try again"}
                </button>
                {retryMsg?.id === r.id && <span className="note-err" role="alert" data-testid="retry-msg">{retryMsg.text}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="card" aria-labelledby="pc-eps-h" data-testid="episodes">
        <h2 id="pc-eps-h">Episodes</h2>
        <div role="tablist" aria-label="Which episodes" className="pc-tabs">
          {TABS.map((t) => (
            <button key={t.key} type="button" role="tab" id={"tab-" + t.key} aria-selected={tab === t.key} aria-controls="pc-panel" data-testid={"tab-" + t.key}
              className={"pc-tab" + (tab === t.key ? " on" : "")} onClick={() => setTab(t.key)}>
              {t.label}{eps.state === "ok" ? ` ${count(t.key)}` : ""}
            </button>
          ))}
        </div>
        <div className="pc-search">
          <label htmlFor="pc-q" className="pc-label">Search the titles</label>
          <div className="kq-row">
            <input id="pc-q" type="text" data-testid="search" value={q} maxLength={MAX_LEN} autoComplete="off" onChange={(e) => kept.setText(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); kept.submit(); } }} onBlur={kept.submit} />
            <KeptClear kept={kept} testid="pc-kept" />
          </div>
          <KeptLine kept={kept} testid="pc-kept" />
        </div>
        <div id="pc-panel" role="tabpanel" aria-labelledby={"tab-" + tab}>
          {eps.state === "loading" && <p className="meta" role="status">Loading the episodes...</p>}
          {eps.state === "failed" && <p className="meta" data-testid="eps-failed">Could not load the episodes. <button type="button" onClick={reloadEps}>Try again</button></p>}
          {eps.state === "ok" && shown.length === 0 && (
            <p className="empty" data-testid="eps-empty">
              {q.trim() ? "No episode has that in its title." : tab === "mine" ? "You have no episodes yet. Make one with Make an episode." : tab === "shared" ? "Nothing is shared yet." : "There are no episodes yet."}
            </p>
          )}
          <ul className="plain">
            {shown.map((e) => <EpisodeRow key={e.id} e={e} on={e.id === playing} onPlay={() => setPlaying(e.id)} />)}
          </ul>
        </div>
      </section>

      {playing && <Player key={playing} ep={playingEp} id={playing} onGone={() => { setPlaying(null); reloadEps(); }} />}
    </div>
  );
}

function EpisodeRow({ e, on, onPlay }: { e: Episode; on: boolean; onPlay: () => void }) {
  const len = lengthText(e.seconds);
  return (
    <li className="pc-row" data-testid="episode" data-id={e.id}>
      <span className="pc-title">{e.title}</span>
      <span className="meta">
        {e.mine ? "Yours" : "Shared with everyone"}
        {e.mine && (e.shared ? " · shared" : " · private to you")}
        {len ? ` · ${len}` : ""}{when(e.createdAt) ? ` · ${when(e.createdAt)}` : ""}
      </span>
      <button type="button" className="btn sm" data-testid="play" aria-pressed={on} onClick={onPlay}>{on ? "Playing" : "Play"}</button>
    </li>
  );
}

// The player: the browser's own audio element on the audio route, so seeking is byte ranges. When the server will not give the
// audio (the one 404: missing, not shared with you, or the file is gone) the player says so and goes away: it never says why.
function Player({ ep, id, onGone }: { ep: Episode | null; id: string; onGone: () => void }) {
  const [err, setErr] = useState(false);
  const url = audioUrl(id);
  return (
    <section className="card pc-player" aria-labelledby="pc-player-h" data-testid="player">
      <h2 id="pc-player-h">Now playing</h2>
      {ep && <p className="pc-title" data-testid="player-title">{ep.title}</p>}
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
