// The app-wide player (rwr-pod-player): ONE audio element lives above the router (src/shell/PlayerHost.tsx), so an episode keeps playing while the
// person moves between screens; the mini player in the top bar and the Podcasts screens only read this store and ask it to act.
//
// The element is the browser's own, on the audio route (/workbench/contract/podcasts/<id>/audio), so seeking is byte ranges (HTTP 206). Nothing
// here is kept in the browser: not the episode, not the title, not the time. The title is held in memory for the person who started the episode
// and is never put in the page title or the address.
//
// The player belongs to ONE person. It is closed (paused, source removed, title forgotten) when
//   - a different KNOWN person is on the page (setPlayerSubject, called by the shell, with or without the shell's reset), and
//   - the shell resets the per-person state (a person changed on the page, a sign-out): the state epoch moved.
// A missing who-am-I answer is not a change of person (the same rule the toast layer follows): it is ignored.
import { useSyncExternalStore } from "react";
import { isWorkbenchUrl } from "./api";
import { stateEpoch, subscribeState } from "./state";

export type PlayerStatus = "idle" | "loading" | "playing" | "paused" | "error";
export type PlayerState = { id: string | null; title: string | null; status: PlayerStatus; time: number; duration: number | null; code: number | null; session: number; storedSeconds: number | null }; // storedSeconds: the episode's STORED length (what the server checks a pin against), carried with the player by whoever played it; null = not known. session: counts every fresh load and every close, so a read made for an earlier one can be told from this one even for the SAME episode
const IDLE: PlayerState = { id: null, title: null, status: "idle", time: 0, duration: null, code: null, session: 0, storedSeconds: null };
let sessionN = 0;

/** The address of an episode's audio: the id is encoded, and the result must be a same-origin /workbench/* path (the same guard every request passes).
 *  null = no player. */
export function audioUrl(id: string): string | null {
  const u = `/workbench/contract/podcasts/${encodeURIComponent(id)}/audio`;
  return id && isWorkbenchUrl(u) ? u : null;
}

let state: PlayerState = IDLE;
const subs = new Set<() => void>();
let el: HTMLAudioElement | null = null;
let pendingAt: number | null = null; // a moment asked for before the metadata is there
let subject: string | null = null;
let epoch = stateEpoch();

function set(p: Partial<PlayerState>) {
  state = { ...state, ...p };
  subs.forEach((f) => f());
}
export const getPlayer = (): PlayerState => state;
export function subscribePlayer(f: () => void): () => void { subs.add(f); return () => { subs.delete(f); }; }
export const usePlayer = (): PlayerState => useSyncExternalStore(subscribePlayer, getPlayer);

const finite = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);

function start() {
  if (!el) return;
  try {
    const p = el.play();
    if (p && typeof p.catch === "function") {
      const mine = state.id;
      p.catch((e: unknown) => {
        if (state.id !== mine || mine === null) return;
        const name = (e as { name?: string } | null)?.name;
        if (name === "AbortError") return; // a newer load took over
        set({ status: name === "NotAllowedError" ? "paused" : "error" }); // no gesture yet: wait for a tap, not an error
      });
    }
  } catch { set({ status: "error" }); }
}
function load() {
  if (!state.id) return;
  const u = audioUrl(state.id);
  if (!u) { set({ status: "error" }); return; }
  if (!el) return; // the host mounts the element and registers it; it then loads what was asked for
  el.src = u;
  el.load();
  start();
}

/** The host hands over its audio element (and takes it back on unmount). */
export function registerAudio(a: HTMLAudioElement | null) {
  el = a;
  if (a && state.id && state.status === "loading" && !a.getAttribute("src")) load();
}

/** Play an episode from the start, or from `at` seconds. The episode already loaded is not loaded again: it only seeks (if asked) and plays.
 *  `seconds` is the episode's stored length from the row the caller holds (null / left out = not known): it travels with the player so a pin is judged
 *  against the length the server checks, whichever list or slot the episode came from. A play of the loaded episode fills it in only when it was missing. */
export function playEpisode(id: string, title: string | null, opts: { at?: number; seconds?: number | null } = {}) {
  if (!id) return;
  const at = finite(opts.at) && opts.at >= 0 ? opts.at : null;
  const stored = finite(opts.seconds) && opts.seconds >= 0 ? opts.seconds : null;
  if (state.id === id && state.status !== "error") {
    if (title && !state.title) set({ title });
    if (stored !== null && state.storedSeconds === null) set({ storedSeconds: stored });
    if (at !== null) seekTo(at);
    start();
    return;
  }
  pendingAt = at;
  set({ id, title, status: "loading", time: at ?? 0, duration: null, code: null, session: ++sessionN, storedSeconds: stored ?? (state.id === id ? state.storedSeconds : null) }); // a reload of the SAME episode (after an error) keeps what it carried; another episode never inherits it
  load();
}
export function togglePlay() {
  if (!el || !state.id || state.status === "error") return;
  if (state.status === "playing" || (state.status === "loading" && !el.paused)) { el.pause(); return; }
  start();
}
/** Move to a time (seconds), kept inside the episode. Before the metadata is there it is held and applied then. */
export function seekTo(t: number) {
  if (!el || !state.id || !finite(t)) return;
  let at = Math.max(0, t);
  if (state.duration !== null) at = Math.min(at, state.duration);
  if (el.readyState < 1) { pendingAt = at; set({ time: at }); return; }
  el.currentTime = at;
  set({ time: at });
}
function unload() {
  pendingAt = null;
  if (el) {
    try { el.pause(); } catch { /* nothing to stop */ }
    el.removeAttribute("src");
    try { el.load(); } catch { /* nothing to drop */ }
  }
}
/** Close the player: stop, drop the source, forget the episode and its title. */
export function closePlayer() {
  state = { ...IDLE, session: ++sessionN }; // before unload(): an event the element raises while it empties finds no episode
  unload();
  subs.forEach((f) => f());
}
/** Try the same episode again (after a failed load), from where it was. */
export function retryPlayer() {
  if (!state.id) return;
  pendingAt = state.time > 0 ? state.time : null;
  set({ status: "loading", code: null });
  load();
}

/** The shell tells the player who is signed in. Only a change from one KNOWN person to a DIFFERENT known one closes it. */
export function setPlayerSubject(s: string | null | undefined) {
  if (typeof s !== "string" || s === "") return;
  const was = subject;
  subject = s;
  if (was !== null && was !== s) closePlayer();
}
/** Who the shell last said is signed in (null until it says). A write that follows an await asks whether this is still the person it began for. */
export const getPlayerSubject = (): string | null => subject;
export function resetPlayerForTests() { state = { ...IDLE, session: ++sessionN }; pendingAt = null; subject = null; epoch = stateEpoch(); if (el) { el.removeAttribute("src"); } }

// ---- what the element reports (wired by the host). An event that belongs to no episode (after Close, or a person change) is ignored.
export const audioEvents = {
  loadedmetadata() {
    if (!el || !state.id) return;
    const d = el.duration;
    set({ duration: finite(d) && d > 0 ? d : state.duration });
    if (pendingAt !== null) { const at = state.duration !== null ? Math.min(pendingAt, state.duration) : pendingAt; pendingAt = null; el.currentTime = at; set({ time: at }); }
  },
  durationchange() { if (el && state.id && finite(el.duration) && el.duration > 0) set({ duration: el.duration }); },
  timeupdate() { if (el && state.id && finite(el.currentTime) && pendingAt === null) set({ time: el.currentTime }); },
  play() { if (state.id && state.status !== "error") set({ status: "playing" }); },
  playing() { if (state.id && state.status !== "error") set({ status: "playing" }); },
  waiting() { if (state.id && state.status === "playing") set({ status: "loading" }); },
  pause() { if (state.id && state.status !== "error") set({ status: "paused" }); },
  ended() { if (state.id) set({ status: "paused", time: state.duration ?? state.time }); },
  error() { if (state.id) set({ status: "error", code: typeof el?.error?.code === "number" ? el.error.code : null }); }, // MediaError.code: 2 = the network dropped
};

/** Called by the host once: a reset of the per-person state (a person changed on the page, a sign-out) closes the player. */
export function watchEpoch(): () => void {
  epoch = stateEpoch();
  return subscribeState(() => { if (stateEpoch() !== epoch) { epoch = stateEpoch(); closePlayer(); } });
}
