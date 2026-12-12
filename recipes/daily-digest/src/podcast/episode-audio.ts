/**
 * One render, end to end (research-workbench P7a): a RoomTranscript and its Team -> the renderer
 * (cache + semaphore) -> ffmpeg (a separate process) encodes the native format -> the archive
 * writer puts it under the destination the configuration store names at this moment -> a
 * podcast_episodes row records it. Every render lands in the archive on generation.
 */
import { type ArchiveWriter } from "./archive.ts";
import { encodePcm, type Ffmpeg, NATIVE_FORMAT } from "./ffmpeg.ts";
import { lastEpisodeNotes, type RoomTranscript, type Team } from "./presenters.ts";
import type { NotesKind, PresenterStore } from "./presenter-store.ts";
import { type RenderedAudio, renderTranscript } from "./renderer.ts";
import type { StageReport } from "./stage-report.ts";
import type { SegmentCache } from "./segment-cache.ts";

export interface VoiceDeps {
  cache: SegmentCache;
  concurrency: number;
  ffmpeg: Ffmpeg;
  archive: ArchiveWriter;
  store: PresenterStore | null; // null = no episode row (the capture's lab replays, unit tests)
  log?: (m: string) => void;
  /** the encoder (a test passes a stand-in: no ffmpeg needed to drive the whole voicing step); default encodePcm */
  encode?: typeof encodePcm;
  /** rwr-pod-progress-api: told when voicing and mixing begin and how far voicing is; absent = nothing reported (the digest, the lab replays) */
  report?: StageReport;
}

export interface VoiceRequest {
  ownerSub: string;
  requesterSub?: string | null;
  shared: boolean;
  requestId?: string | null;
  slug: string;
  /** rwr-episode-from: the episode starts from personal data - its title and text appear in no log line */
  private?: boolean;
  /** rwr-voices-last-episode: what the presenters said may be kept as their "notes from last episode", and what kind of episode it was
   *  ("topic": shared-knowledge material, any later episode may read it; "digest": the owner's mail-derived digest, only a later digest
   *  reads it). Opt-in (fail closed): absent = no notes (a migration, a personal kind, a room transcript). */
  notes?: NotesKind;
  /** a digest's still-pending gap follow-ups (short titles), kept in its notes so the next digest can say what was still open. Digest only. */
  notesOpen?: string[];
  meta?: Record<string, unknown>;
}

export interface Voiced {
  dir: string;
  archiveId: string;
  episodeRowId: string | null;
  rendered: RenderedAudio;
}

function slugOf(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "episode";
}

/** rwr-voices-last-episode (slot 770): after an episode is recorded, each presenter who spoke gets "notes from last episode" on
 *  the OWNER's own row of that presenter (never another person's: the store filters on owner_sub, and reads only own rows).
 *  Only an episode whose material is not personal records any (`notes` true and not `private`): the notes feed every later
 *  script prompt, so notes cut from an idea, report, run or document would carry that text into an episode whose disclosure
 *  says nothing private. Never a shared episode. Best-effort: a failure (or a database without slot 770) never costs the
 *  episode, and the log line carries nothing of the episode. */
export async function recordLastEpisodeNotes(
  store: PresenterStore | null, team: Team, t: RoomTranscript, o: { ownerSub: string; shared: boolean; episodeId: string | null; private?: boolean; notes?: NotesKind; open?: string[] }, log: (m: string) => void,
): Promise<void> {
  if (!store || o.shared || o.private || o.notes === undefined || !o.episodeId) return;
  for (const p of team.presenters) {
    const notes = lastEpisodeNotes(t.title, t.turns, p.id, o.notes === "digest" ? o.open : undefined, o.notes === "digest");
    if (notes === null) continue;
    try {
      await store.setLastEpisodeNotes(o.ownerSub, p.id, notes, o.episodeId, o.notes);
    } catch (e) {
      // the HTTP status and nothing else of the error (a refused door write, 403, would otherwise be invisible); never episode text
      const status = /^PostgREST [A-Z]+ [a-z_]+: (\d{3}) /.exec(String((e as Error)?.message ?? ""))?.[1];
      log(`[podcast-audio] notes from last episode were not stored${status ? ` (${status})` : ""}`);
    }
  }
}

/** What recordLastEpisodeNotes is told about one voiced request (one place, so the render path and a test's stand-in agree). */
export function notesOpts(req: VoiceRequest, episodeId: string | null) {
  return { ownerSub: req.ownerSub, shared: req.shared, episodeId, private: req.private, notes: req.notes, open: req.notes === "digest" ? req.notesOpen : undefined };
}

export async function voiceAndArchive(t: RoomTranscript, team: Team, req: VoiceRequest, d: VoiceDeps): Promise<Voiced> {
  const log = d.log ?? ((m: string) => console.log(m));
  // round 2 (tester D3): a destination that is not usable refuses the render up front (no synthesis, no
  // file, no row); it is read again at the write itself, so a change in between is honoured too.
  await d.archive.destination();
  d.report?.enter("voices");
  const rendered = await renderTranscript(t, team, { cache: d.cache, concurrency: d.concurrency, onTurn: d.report ? (n, total) => d.report!.progress(n / total) : undefined });
  d.report?.enter("mixing");
  log(`[podcast-audio] ${req.private ? "(private episode)" : `"${t.title}"`}: ${rendered.stats.turns} turns, ${rendered.stats.hits} cached, ${rendered.stats.misses} synthesised, ` +
    `${rendered.stats.coalesced} coalesced, peak ${rendered.stats.peakConcurrency} at once, ${rendered.seconds.toFixed(1)} s`);
  const tmp = await Deno.makeTempDir({ prefix: "podcast-render-" });
  try {
    const out = `${tmp}/episode.${NATIVE_FORMAT}`;
    await (d.encode ?? encodePcm)(d.ffmpeg, rendered.pcm, out, NATIVE_FORMAT);
    const audio = await Deno.readFile(out);
    const createdAt = new Date().toISOString();
    const archiveId = `${createdAt.slice(0, 10)}-${slugOf(req.slug)}-${crypto.randomUUID().slice(0, 8)}`;
    const { dir } = await d.archive.write({
      origin: "render", episodeId: archiveId, title: t.title, createdAt, ownerSub: req.ownerSub,
      requesterSub: req.requesterSub ?? null, shared: req.shared,
      audio: { data: audio, format: NATIVE_FORMAT, seconds: rendered.seconds },
      parts: [
        { name: "transcript.json", data: JSON.stringify(t, null, 2) + "\n" },
        { name: "render.json", data: JSON.stringify({ team: { id: team.id, name: team.name, presenters: team.presenters }, turns: rendered.turns, stats: rendered.stats }, null, 2) + "\n" },
      ],
      meta: { team_id: team.id, request_id: req.requestId ?? null, ...(req.meta ?? {}) },
    });
    const episodeRowId = d.store
      ? await d.store.recordEpisode({
        ownerSub: req.ownerSub, shared: req.shared, title: t.title, teamId: team.id, audioFormat: NATIVE_FORMAT,
        seconds: rendered.seconds, archiveDir: dir, requestId: req.requestId ?? null,
      })
      : null;
    await recordLastEpisodeNotes(d.store, team, t, notesOpts(req, episodeRowId), log);
    log(`[podcast-audio] archived ${dir}${episodeRowId ? ` (episode ${episodeRowId})` : ""}`);
    return { dir, archiveId, episodeRowId, rendered };
  } finally {
    await Deno.remove(tmp, { recursive: true }).catch(() => {});
  }
}
