// rwr-pod-script-api: the timed script of an episode and its "Drawn from" lists, for the VIEWER.
//
// WHO MAY READ: the episode's owner, or any signed-in user when it is shared - the audio route's own rule (repo/podcasts.ts
// episodeAudio + logic/audio.ts mayHearShared). Another user's unshared episode, no such row, a path that leaves the archive and a
// service key all answer null, and the route turns null into the one 404 a missing episode gets.
//
// THE PRIVACY RULE: every drawn-from reference is resolved AS THE CALLER (`who` is the identity seam's subject of THIS request),
// through the same owner-checked resolvers a new episode's request uses (repo/episode_inputs.ts resolveFrom). The owner's identity
// is never used for a read here: the episode row's owner_sub is only the key to the request row that RECORDED the references (type
// and id), and only those two fields are read from it - never its text, its title or the labels it stored. What the viewer's own
// read returns is what the viewer may name, and its own title for it; everything else is one generic line (logic/pod_script.ts).
import type { Db } from "../db.ts";
import type { Identity } from "../../middleware/identity.ts";
import { actsForAnother, EPISODE_FROM_PRIVATE_REPORT } from "../../documents/ownership.ts";
import { AudioUnavailable, type AudioFs, cleanAbsolute, denoFs, mayHearShared, within } from "../logic/audio.ts";
import { type FromRef, kindEntry, labelOf } from "../logic/episode_inputs.ts";
import {
  buildScript, keyOf, PART_MAX, parseTranscript, type ParsedTranscript, type PodScript, primaryOf, recordedRefs, type Ref,
} from "../logic/pod_script.ts";
import { type Material, type ResolveDeps, resolveFrom } from "./episode_inputs.ts";

const MAX_READS = 12;

export interface PodScriptDeps {
  db: Db;
  mountsRoot: string;
  readOwnDocument?: ResolveDeps["readOwnDocument"];
  /** the owner-checked read of one thing, as the caller (default: repo/episode_inputs.ts resolveFrom); a test passes a recording stand-in */
  resolve?: (d: ResolveDeps, who: Identity, from: FromRef) => Promise<Material | null>;
  fs?: AudioFs;
  log?: (m: string) => void;
}

interface EpisodeRow {
  id: string;
  owner_sub: string;
  title: string;
  seconds: number | null;
  archive_dir: string;
  request_id: string | null;
}

// Visible exactly as podcasts() lists it and as the audio route serves it: the caller's own, or a shared one (to a listener).
async function episodeOf(db: Db, sub: string, id: string, shared: boolean, acting: boolean): Promise<EpisodeRow | null> {
  const rows = await db.query<EpisodeRow>(
    `SELECT e.id::text AS id, e.owner_sub, e.title, e.seconds, e.archive_dir, e.request_id::text AS request_id
       FROM public.podcast_episodes e
      WHERE e.id = $1::uuid AND e.origin = 'render' AND (e.owner_sub = $2 OR ($3::boolean AND e.shared))${acting ? ` AND (e.shared OR NOT ${EPISODE_FROM_PRIVATE_REPORT("e")})` : ""}`,
    [id, sub, shared],
  );
  return rows[0] ?? null;
}

// The request that recorded the references: the one the EPISODE says it came from, written by the episode's owner. Never found by
// anything the caller supplies. Only its `input` is read, and only type, id and the primary kind and id are taken from it.
async function inputOf(db: Db, ownerSub: string, requestId: string): Promise<unknown> {
  const rows = await db.query<{ input: unknown }>(
    `SELECT r.input FROM public.podcast_render_requests r WHERE r.id = $1::uuid AND r.requester_sub = $2`, [requestId, ownerSub],
  );
  return rows[0]?.input ?? null;
}

async function realDirOf(archiveDir: string, root: string, fs: AudioFs): Promise<string> {
  if (!cleanAbsolute(root)) throw new AudioUnavailable(`the archive root ${root} is not a clean absolute path`);
  if (!cleanAbsolute(archiveDir) || !within(root, archiveDir)) throw new AudioUnavailable(`archive_dir ${JSON.stringify(archiveDir)} is not a clean path under ${root}`);
  let realRoot: string, realDir: string;
  try {
    realRoot = await fs.realPath(root);
    realDir = await fs.realPath(archiveDir);
  } catch (e) {
    throw new AudioUnavailable(`the archive directory cannot be read: ${(e as Error)?.name ?? e}`);
  }
  if (!within(realRoot, realDir)) throw new AudioUnavailable(`archive_dir resolves to ${realDir}, outside ${realRoot}`);
  return realDir;
}

// One JSON part of an episode (transcript.json, render.json). Absent or not JSON = null (the script is then untimed or empty, never an
// error); a part that is not a plain file inside the episode directory, or is too big, is refused like a path that leaves the archive.
async function partOf(realDir: string, name: string, fs: AudioFs): Promise<unknown> {
  const path = `${realDir}/${name}`;
  let st;
  try {
    st = await fs.stat(path);
  } catch (e) {
    if ((e as { name?: string })?.name === "NotFound") return null;
    throw new AudioUnavailable(`the part ${name} cannot be read: ${(e as Error)?.name ?? e}`);
  }
  if (!st.isFile || st.size > PART_MAX) throw new AudioUnavailable(`the part ${name} is not a plain file of a sane size`);
  let real: string;
  try {
    real = await fs.realPath(path);
  } catch (e) {
    throw new AudioUnavailable(`the part ${name} cannot be resolved: ${(e as Error)?.name ?? e}`);
  }
  if (!within(realDir, real)) throw new AudioUnavailable(`the part ${name} resolves to ${real}, outside ${realDir}`);
  try {
    return JSON.parse(await fs.readTextFile(real));
  } catch {
    return null;
  }
}

/** What THE VIEWER may name of what the episode was drawn from, and the viewer's own name for each. The primary thing is read once,
 *  as the viewer, by the owner-checked resolver; the references the episode recorded that the viewer's read does not return
 *  are not in the map, and so are hidden. A read that fails is a read that returned nothing. */
async function visibleTo(d: PodScriptDeps, who: Identity, input: unknown, universe: Ref[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!universe.length) return out;
  // the things to read: the one the request was made from, and any other recorded thing that is a readable KIND of thing on its own
  // (an idea, a report, a run, a document, a topic) - at most MAX_READS, each read once, each as the viewer
  const asked = new Map<string, FromRef>();
  const primary = primaryOf(input);
  if (primary) asked.set(keyOf({ type: primary.kind, id: primary.id }), primary);
  for (const r of universe) {
    if (kindEntry(r.type)?.available && !asked.has(keyOf(r))) asked.set(keyOf(r), { kind: r.type, id: r.id });
  }
  const recorded = new Set(universe.map(keyOf));
  for (const from of [...asked.values()].slice(0, MAX_READS)) {
    let m: Material | null = null;
    try {
      m = await (d.resolve ?? resolveFrom)({ db: d.db, readOwnDocument: d.readOwnDocument }, who, from);
    } catch {
      m = null; // the error may carry the very thing that could not be read: it is neither logged nor answered
    }
    if (!m) continue;
    for (const it of m.items) {
      const k = keyOf({ type: it.type, id: it.id });
      if (recorded.has(k) && !out.has(k)) out.set(k, labelOf(it.label));
    }
  }
  return out;
}

/** The script of episode `id` for `who`, or null when `who` may not read it (or there is nothing to read it from). */
export async function podScript(d: PodScriptDeps, who: Identity, id: string): Promise<PodScript | null> {
  const ep = await episodeOf(d.db, who.sub, id, mayHearShared(who.kind), actsForAnother(who));
  if (!ep) return null;
  const fs = d.fs ?? denoFs;
  let transcript: ParsedTranscript | null;
  let render: unknown;
  try {
    const dir = await realDirOf(ep.archive_dir, d.mountsRoot, fs);
    transcript = parseTranscript(await partOf(dir, "transcript.json", fs));
    render = await partOf(dir, "render.json", fs);
  } catch (e) {
    if (!(e instanceof AudioUnavailable)) throw e;
    d.log?.(`podcast script ${ep.id} refused: ${e.reason}`);
    return null;
  }
  const input = ep.request_id ? await inputOf(d.db, ep.owner_sub, ep.request_id) : null;
  const universe = recordedRefs(input);
  const visible = await visibleTo(d, who, input, universe);
  return buildScript({ episodeId: ep.id, title: ep.title, seconds: ep.seconds, transcript, render, universe, visible });
}
