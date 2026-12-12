// rwr-pod-pins-api: the rules of a pin, as pure functions (no database, no clock).
//
// A pin is one person's mark on one moment of one episode, with an optional note. It is private to its owner: nothing here knows of
// anyone else. A position is kept in whole milliseconds and refused past the end of the episode.

export const NOTE_MAX = 500; // characters of a pin note
export const PINS_PER_EPISODE_MAX = 500; // a person's pins on one episode (a bound against a runaway client; nothing is trimmed to make room)
export const POSITION_CAP_SECONDS = 86_400; // the longest moment an episode of UNKNOWN length may be pinned at (a day)

export const PAST_END_MESSAGE = "That moment is after the end of this episode.";
export const TOO_MANY_MESSAGE = "This episode already has as many pins as one person can keep. Remove one first.";

// The ONE answer of every refusal that is "not yours, not there, or not a thing": same body, same headers, whatever the reason.
export const NOT_FOUND_BODY = { error: "not found" };
export const PRIVATE_NO_STORE = "private, no-store";

/** A position in seconds as whole milliseconds. */
export const msOf = (seconds: number): number => Math.round(seconds * 1000);

/** null when the moment is inside the episode; else the plain refusal. An episode of unknown length takes any moment up to a day. */
export function checkPosition(seconds: number, episodeSeconds: number | null): string | null {
  if (!Number.isFinite(seconds) || seconds < 0) return PAST_END_MESSAGE;
  const ms = msOf(seconds);
  const limitMs = episodeSeconds === null || !Number.isFinite(episodeSeconds) ? POSITION_CAP_SECONDS * 1000 : msOf(episodeSeconds);
  return ms > limitMs ? PAST_END_MESSAGE : null;
}

/** A note as stored: trimmed, no NUL (the database cannot hold one). Absent = none. */
export function cleanNote(raw: string | undefined | null): string {
  return (raw ?? "").replace(/\u0000/g, "").trim();
}

export interface PinRow {
  id: string;
  episode_id: string;
  episode_title: string;
  episode_seconds: number | null;
  position_ms: number;
  note: string;
  created_at: unknown;
  updated_at: unknown;
}
export interface PodPinOut {
  id: string;
  episode_id: string;
  episode_title: string;
  episode_seconds: number | null;
  position: number;
  note: string;
  created_at: string;
  updated_at: string;
}
const iso = (v: unknown): string => (v instanceof Date ? v : new Date(String(v))).toISOString();

/** A row as the wire carries it: the position in seconds, the times as ISO strings. */
export const pinOut = (r: PinRow): PodPinOut => ({
  id: r.id, episode_id: r.episode_id, episode_title: r.episode_title,
  episode_seconds: r.episode_seconds === null || r.episode_seconds === undefined ? null : Number(r.episode_seconds),
  position: Number(r.position_ms) / 1000, note: r.note, created_at: iso(r.created_at), updated_at: iso(r.updated_at),
});
