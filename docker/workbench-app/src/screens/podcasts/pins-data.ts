// What the pins of Podcasts read and write (rwr-pod-pins-ui), over the routes of rwr-pod-pins-api:
//   POST  /podcasts/{id}/pins        pin a moment of an episode the caller can open (their own, or one shared now); the pin is the caller's alone
//   GET   /podcasts/{id}/pins        the caller's OWN pins on that episode, by moment (the markers on the scrubber and the list in the rail)
//   PATCH /podcast-pins/{id}         change the note of one of the caller's own pins
// A pin is private to its owner, also on a shared episode. Another person's pin, a pin that is not there, an episode that is not theirs to open and a
// malformed id are ONE 404; this file never asks for anyone else's pin and never says whose a refusal was. No sentence the server wrote is shown: a status
// picks one of the app's own sentences (PinProblem.tsx); the server's two (400 past the end, 409 too many) are held to the server's source by test/podcasts-drift.test.ts.
import { api, ApiError } from "../../lib/api";
import type { PlayerState } from "../../lib/player";
import { mapPin, PINS_LIMIT, type Pin } from "./podcasts-data";

const enc = encodeURIComponent;
export { PINS_LIMIT };
export const NOTE_MAX = 500; // logic/pod_pins.ts NOTE_MAX
/** How long a pinned moment counts as "playing" after the playhead reaches it. The canvas lights a pin while its CHAPTER plays; every real episode has one
 *  chapter today (rwr-pod-script-api F2), so that would light every pin of the episode at once. A moment is a few seconds, so it is a window. */
export const PIN_WINDOW_S = 10;
export const PIN_LEAD_S = 0.1; // a seek can land a hair before the moment

export type PinFailKind = "past_end" | "full" | "gone" | "unconfirmed" | "failed";
export type PinOutcome = { ok: true; pin: Pin } | { ok: false; kind: PinFailKind; status: number | null }; // status: only for the card's details line
export type NoteOutcome = { ok: true; pin: Pin } | { ok: false; kind: "gone" | "bad" | "failed" };

/** A moment as the route takes it: seconds in whole milliseconds, never negative or not a number. */
export const momentOf = (seconds: number): number => (Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 1000) / 1000 : 0);

/** `knownLength`: the length the route checks against, the episode's STORED seconds (not the decoded audio length; null when the page has not read it). A 400 is "past the end" only when the moment is past that
 *  known length; any other 400 (a body the route refused for another reason) is the generic "Could not pin", never the past-end sentence. */
export async function createPin(episodeId: string, position: number, note = "", knownLength: number | null = null): Promise<PinOutcome> {
  try {
    const body: { position: number; note?: string } = { position: momentOf(position) };
    if (note.trim()) body.note = note.trim().slice(0, NOTE_MAX);
    const { data } = await api("POST", `/workbench/contract/podcasts/${enc(episodeId)}/pins`, body);
    const pin = mapPin(data);
    if (!pin.id) return { ok: false, kind: "failed", status: null }; // a 201 that is not a pin: nothing was kept that this page can show
    return { ok: true, pin };
  } catch (e) {
    if (e instanceof ApiError) {
      if (e.status === 400) return { ok: false, kind: knownLength !== null && Number.isFinite(knownLength) && momentOf(position) > knownLength ? "past_end" : "failed", status: 400 };
      if (e.status === 409) return { ok: false, kind: "full", status: 409 };
      if (e.status === 404) return { ok: false, kind: "gone", status: 404 };
      return { ok: false, kind: "failed", status: e.status };
    }
    return { ok: false, kind: "failed", status: null };
  }
}

export async function editPinNote(pinId: string, note: string): Promise<NoteOutcome> {
  try {
    const { data } = await api("PATCH", `/workbench/contract/podcast-pins/${enc(pinId)}`, { note: note.trim().slice(0, NOTE_MAX) });
    const pin = mapPin(data);
    return pin.id ? { ok: true, pin } : { ok: false, kind: "failed" };
  } catch (e) {
    if (e instanceof ApiError) {
      if (e.status === 404) return { ok: false, kind: "gone" };
      if (e.status === 400) return { ok: false, kind: "bad" };
    }
    return { ok: false, kind: "failed" };
  }
}

/** The caller's own pins on one episode, by moment. A throw is a failed read (the caller shows the R4 card); a 200 that is not the route's JSON is one too. */
export async function readEpisodePins(episodeId: string): Promise<Pin[]> {
  const { data } = await api("GET", `/workbench/contract/podcasts/${enc(episodeId)}/pins`);
  const v = data && typeof data === "object" ? (data as Record<string, unknown>).pins : undefined;
  if (!Array.isArray(v)) throw new Error("unexpected answer: no pins");
  return v.map(mapPin).filter((p) => p.id && p.episodeId === episodeId).sort((a, b) => a.position - b.position);
}

/** The pin whose moment is playing NOW: the player is playing this episode and the playhead is inside the pin's window; when two windows overlap, the later
 *  pin that has begun (one row at a time is "playing"). */
export function activePinId(pins: Pin[], episodeId: string, p: Pick<PlayerState, "id" | "status" | "time">): string | null {
  if (p.id !== episodeId || p.status !== "playing") return null;
  let best: Pin | null = null;
  for (const x of pins) {
    if (x.episodeId !== episodeId) continue;
    if (p.time >= x.position - PIN_LEAD_S && p.time < x.position + PIN_WINDOW_S && (best === null || x.position >= best.position)) best = x;
  }
  return best ? best.id : null;
}
