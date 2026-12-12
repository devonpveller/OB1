// rwr-pod-pins-api: the reads and writes over public.podcast_pins (init-podcast-pins.sql, slot 810).
//
// PRIVATE TO THE PINNER. owner_sub is the identity seam's subject of THIS request, passed as $1; EVERY statement over podcast_pins filters
// or writes by it (`p.owner_sub = $1`, and the insert's owner is the `$1` the caller is, never the episode's owner). Another person's pin is
// never selected, counted, edited or removed - and a refusal for it is the same `null` as for a pin that is not there, which the route turns
// into the one 404.
//
// WHICH EPISODES. A pin is returned, counted and changeable only while the pinner can still open its episode: their own, or one that is
// shared now (the audio route's own rule, repo/podcasts.ts episodeAudio). An episode unshared later takes the pinner's pins out of every
// answer here (they come back if it is shared again), and nothing says they exist. B's pin on A's shared episode is B's: A never sees it.
//
// No model, no other table is written; nothing reads this table but these statements and the owner's data export.
import type { Db } from "../db.ts";
import type { Identity } from "../../middleware/identity.ts";
import { checkPosition, msOf, PINS_PER_EPISODE_MAX, type PinRow, pinOut, type PodPinOut } from "../logic/pod_pins.ts";

// WHOSE pins: only the person themselves. An admin acting as another person, an on-behalf caller and a caller with no subject are not that
// person (decision D2, as repo/saved.ts ownerFor): none of them reads or writes a pin. A service identity never reaches these routes (USER_ONLY).
export const pinnerOf = (who: Identity): string | null =>
  who.impersonating || who.actor !== who.sub || !who.sub || who.kind === "service" || who.kind === "anonymous" || who.kind === "on-behalf" ? null : who.sub;

const COLS = `p.id::text AS id, p.episode_id::text AS episode_id, e.title AS episode_title, e.seconds AS episode_seconds,
       p.position_ms, p.note, p.created_at, p.updated_at`;
// the episode as THE PINNER may open it: their own, or a shared one ($1 = the pinner)
const OPENABLE = `e.id = p.episode_id AND e.origin = 'render' AND (e.owner_sub = $1 OR e.shared)`;

export type CreateResult = { pin: PodPinOut } | { refused: "not_found" | "past_end" | "full" };

export async function createPin(db: Db, who: Identity, episodeId: string, position: number, note: string): Promise<CreateResult> {
  const me = pinnerOf(who);
  if (!me) return { refused: "not_found" };
  const eps = await db.query<{ id: string; title: string; seconds: number | null }>(
    `/* pins:episode */ SELECT e.id::text AS id, e.title, e.seconds FROM public.podcast_episodes e
      WHERE e.id = $2::uuid AND e.origin = 'render' AND (e.owner_sub = $1 OR e.shared)`, [me, episodeId]);
  const ep = eps[0];
  if (!ep) return { refused: "not_found" };
  if (checkPosition(position, ep.seconds === null ? null : Number(ep.seconds))) return { refused: "past_end" };
  const have = await db.query<{ n: number }>(
    `/* pins:count */ SELECT count(*)::int AS n FROM public.podcast_pins p WHERE p.owner_sub = $1 AND p.episode_id = $2::uuid`, [me, episodeId]);
  if ((have[0]?.n ?? 0) >= PINS_PER_EPISODE_MAX) return { refused: "full" };
  // the guard runs in the same statement as the write: an episode unshared in between inserts nothing
  const rows = await db.query<PinRow>(
    `/* pins:create */ WITH ins AS (
       INSERT INTO public.podcast_pins (owner_sub, episode_id, position_ms, note)
       SELECT $1, e.id, $3::int, $4 FROM public.podcast_episodes e
        WHERE e.id = $2::uuid AND e.origin = 'render' AND (e.owner_sub = $1 OR e.shared)
       RETURNING id, owner_sub, episode_id, position_ms, note, created_at, updated_at)
     SELECT ins.id::text AS id, ins.episode_id::text AS episode_id, e.title AS episode_title, e.seconds AS episode_seconds,
            ins.position_ms, ins.note, ins.created_at, ins.updated_at
       FROM ins JOIN public.podcast_episodes e ON e.id = ins.episode_id`,
    [me, episodeId, msOf(position), note]);
  return rows[0] ? { pin: pinOut(rows[0]) } : { refused: "not_found" };
}

/** The caller's pins on one episode, by moment; null when they cannot open the episode (the route's one 404). */
export async function pinsOfEpisode(db: Db, who: Identity, episodeId: string): Promise<PodPinOut[] | null> {
  const me = pinnerOf(who);
  if (!me) return null;
  const eps = await db.query<{ id: string }>(
    `/* pins:episode */ SELECT e.id::text AS id, e.title, e.seconds FROM public.podcast_episodes e
      WHERE e.id = $2::uuid AND e.origin = 'render' AND (e.owner_sub = $1 OR e.shared)`, [me, episodeId]);
  if (!eps[0]) return null;
  const rows = await db.query<PinRow>(
    `/* pins:of-episode */ SELECT ${COLS} FROM public.podcast_pins p JOIN public.podcast_episodes e ON ${OPENABLE}
      WHERE p.owner_sub = $1 AND p.episode_id = $2::uuid ORDER BY p.position_ms, p.created_at, p.id`, [me, episodeId]);
  return rows.map(pinOut);
}

/** All the caller's pins on episodes they can still open, newest first (the Pinned tab); null for a caller who may not pin. */
export async function allPins(db: Db, who: Identity, limit: number, offset: number): Promise<{ pins: PodPinOut[]; total: number } | null> {
  const me = pinnerOf(who);
  if (!me) return null;
  const rows = await db.query<PinRow>(
    `/* pins:all */ SELECT ${COLS} FROM public.podcast_pins p JOIN public.podcast_episodes e ON ${OPENABLE}
      WHERE p.owner_sub = $1 ORDER BY p.created_at DESC, p.id DESC LIMIT $2::int OFFSET $3::int`, [me, limit, offset]);
  const total = await db.query<{ n: number }>(
    `/* pins:all-total */ SELECT count(*)::int AS n FROM public.podcast_pins p JOIN public.podcast_episodes e ON ${OPENABLE} WHERE p.owner_sub = $1`, [me]);
  return { pins: rows.map(pinOut), total: total[0]?.n ?? 0 };
}

/** Change the note of the caller's own pin; null = not theirs, not there, or its episode cannot be opened any more. */
export async function editNote(db: Db, who: Identity, id: string, note: string): Promise<PodPinOut | null> {
  const me = pinnerOf(who);
  if (!me) return null;
  const rows = await db.query<PinRow>(
    `/* pins:edit */ WITH up AS (
       UPDATE public.podcast_pins p SET note = $3, updated_at = now() FROM public.podcast_episodes e
        WHERE p.id = $2::uuid AND p.owner_sub = $1 AND ${OPENABLE}
       RETURNING p.id, p.episode_id, p.position_ms, p.note, p.created_at, p.updated_at)
     SELECT up.id::text AS id, up.episode_id::text AS episode_id, e.title AS episode_title, e.seconds AS episode_seconds,
            up.position_ms, up.note, up.created_at, up.updated_at
       FROM up JOIN public.podcast_episodes e ON e.id = up.episode_id`, [me, id, note]);
  return rows[0] ? pinOut(rows[0]) : null;
}

/** Remove the caller's own pin; false = not theirs, not there, or its episode cannot be opened any more. */
export async function removePin(db: Db, who: Identity, id: string): Promise<boolean> {
  const me = pinnerOf(who);
  if (!me) return false;
  const rows = await db.query<{ id: string }>(
    `/* pins:remove */ DELETE FROM public.podcast_pins p USING public.podcast_episodes e
      WHERE p.id = $2::uuid AND p.owner_sub = $1 AND ${OPENABLE} RETURNING p.id::text AS id`, [me, id]);
  return rows.length === 1;
}
