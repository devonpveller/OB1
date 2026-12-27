// Podcasts (research-workbench P7a): reads and writes of the presenter model and render requests,
// every one filtered by the identity seam's subject (`sub`). A request's requester is the caller's
// subject_sub and nothing in a body can name another; another user's request, team or presenter
// is "not found", never "forbidden" (it does not exist for the caller).
import { actsForAnother, EPISODE_BUILT_ON_SHARED, BUILT_ON_SHARED } from "../../documents/ownership.ts";
import type { Db } from "../db.ts";
import { Conflict, NotFound } from "./lifecycle.ts";
import type { Identity } from "../../middleware/identity.ts";
import { BadRequest } from "../logic/scope.ts";
import {
  type DisclosureItem, disclosureHash, disclosureText, type FromRef, isCloudTaggable, item, itemsOf, kindEntry, parseFrom,
} from "../logic/episode_inputs.ts";
import { type ResolveDeps, resolveFrom, resolveParts, UnknownChosen } from "./episode_inputs.ts";
import { CHOSEN_MAX, compose, defaultScope, SOURCES_LISTED_MAX, FOCUS_MAX, LENGTH_MAX, LENGTH_MIN, LENGTH_PRESETS, type Options, parseOptions, PASSAGE_MAX, scopesOf } from "../logic/pod_about.ts";
import { CLAIMS_LISTED_MAX } from "../logic/episode_inputs.ts";
import { kindLine, type Medians, NO_STAGE, STAGES, stageView } from "../logic/pod_progress.ts";
import { type FailureView, failureView } from "../logic/pod_failure.ts";

export async function presenters(db: Db, sub: string) {
  const rows = await db.query<Record<string, unknown>>(
    `SELECT p.id, p.name, p.personality, p.backstory, p.language, p.origin,
            json_build_object('id', v.id, 'route', v.route, 'voice', v.voice, 'speed', v.speed) AS voice
       FROM public.podcast_presenters p JOIN public.podcast_voice_links v ON v.id = p.voice_link_id
      WHERE p.owner_sub = $1 AND v.owner_sub = $1
      ORDER BY p.name, p.id`, [sub],
  );
  return { presenters: rows };
}

export async function teams(db: Db, sub: string) {
  const rows = await db.query<Record<string, unknown>>(
    `SELECT t.id, t.name, t.description, t.origin,
            COALESCE((SELECT json_agg(json_build_object('position', m.position, 'presenter_id', m.presenter_id, 'name', p.name) ORDER BY m.position)
                        FROM public.podcast_team_members m JOIN public.podcast_presenters p ON p.id = m.presenter_id AND p.owner_sub = $1
                       WHERE m.team_id = t.id), '[]'::json) AS presenters,
            COALESCE((SELECT json_agg(json_build_object('id', f.id, 'name', f.name, 'segments', f.segments, 'language', f.language, 'script_route', f.script_route) ORDER BY f.name)
                        FROM public.podcast_formats f WHERE f.team_id = t.id AND f.owner_sub = $1), '[]'::json) AS formats
       FROM public.podcast_teams t WHERE t.owner_sub = $1 ORDER BY t.name`, [sub],
  );
  return { teams: rows };
}

// The library's source (P7b lists it): the caller's own renders and renders shared with everyone.
// Rows exist only for renders of the new system (origin 'render'); Open Notebook's archived
// episodes are files in the archive folder and never rows, so they cannot appear here.
// `acting` (actsForAnother) on every read and write below: to a caller acting as its owner, an episode or request is there only
// when it is built on nothing private (documents/ownership.ts BUILT_ON_SHARED). A shared episode stays visible as it is to anyone,
// but its share preview, sharing and unsharing are the owner's and are refused while acting unless it is so built.
export async function podcasts(db: Db, sub: string, limit: number, acting = false) {
  const rows = await db.query<Record<string, unknown>>(
    `SELECT e.id, e.title, CASE WHEN e.owner_sub = $1 THEN e.team_id END AS team_id, e.audio_format, e.seconds, e.shared,
            (e.owner_sub = $1) AS mine, e.created_at
       FROM public.podcast_episodes e
      WHERE e.origin = 'render' AND (e.owner_sub = $1 OR e.shared)${acting ? ` AND (e.shared OR ${EPISODE_BUILT_ON_SHARED("e")})` : ""}
      ORDER BY e.created_at DESC LIMIT $2`, [sub, limit],
  );
  return { podcasts: rows };
}

const REQUEST_COLS = `r.id, r.team_id, r.title, r.state, r.episode_id::text AS episode_id, r.error,
  COALESCE(jsonb_array_length(r.input->'transcript'->'turns'), 0) AS turns, r.created_at, r.updated_at`;

// rwr-pod-progress-api: what a request in progress says about itself (its stage, how far, when it will be ready, what it is for).
// Every row of the caller's own list, the row a new request returns and the row a retry returns carry the same six fields; a row not
// in progress (done, failed) has them null. Nothing here reads another subject's row: every query is filtered by the caller's sub.
type Row = Record<string, unknown>;
const NO_PROGRESS = { ...NO_STAGE, kind_line: null as string | null, failure: null as FailureView | null };

async function medianDurations(db: Db, sub: string): Promise<Medians> {
  // the caller's OWN done renders, newest 20 per stage; a stage with fewer than MIN_SAMPLES gives no estimate (logic/pod_progress.ts)
  const rows = await db.query<{ key: string; n: number; median_ms: number }>(
    `SELECT k.key, count(*)::int AS n, percentile_cont(0.5) WITHIN GROUP (ORDER BY r.ms)::float8 AS median_ms
       FROM unnest($2::text[]) AS k(key)
       JOIN LATERAL (SELECT (q.stage_durations ->> k.key)::numeric AS ms FROM public.podcast_render_requests q
                      WHERE q.requester_sub = $1 AND q.state = 'done' AND jsonb_typeof(q.stage_durations -> k.key) = 'number'
                      ORDER BY q.updated_at DESC LIMIT 20) r ON true
      GROUP BY k.key`, [sub, STAGES.map((s) => s.key)],
  );
  const out: Medians = {};
  for (const r of rows) out[r.key as keyof Medians] = { n: Number(r.n), median_ms: Number(r.median_ms) };
  return out;
}

// rwr-pod-failed: a failed row says what class of failure it was (logic/pod_failure.ts) and the step it stopped at. The stage is read
// from the caller's OWN rows only; a database without slot 809 has no stage column, so the class is still given, with no step.
async function withFailures(db: Db, sub: string, base: Row[]): Promise<void> {
  const bad = base.filter((r) => r.state === "failed");
  if (!bad.length) return;
  let stages: Row[] = [];
  try {
    stages = await db.query<Row>(
      `SELECT id::text AS id, stage AS stage_only FROM public.podcast_render_requests WHERE requester_sub = $1 AND id = ANY($2::uuid[])`,
      [sub, bad.map((r) => String(r.id))],
    );
  } catch { /* no stage columns: no step */ }
  const byId = new Map(stages.map((s) => [String(s.id), s.stage_only]));
  for (const r of bad) r.failure = failureView({ state: r.state, error: r.error, stage: byId.get(String(r.id)) });
}

export async function withProgress(
  db: Db, sub: string, rows: Row[], who?: Identity, deps?: Omit<ResolveDeps, "db">, nowMs = Date.now(),
): Promise<Row[]> {
  const live = rows.filter((r) => r.state === "queued" || r.state === "rendering");
  const base: Row[] = rows.map((r) => ({ ...r, ...NO_PROGRESS }));
  await withFailures(db, sub, base);
  if (!live.length) return base;
  let extra: Row[] = [];
  let medians: Medians = {};
  try { // a database without slot 809 (or a failed read) leaves the rows as they were: no stage, never an error
    extra = await db.query<Row>(
      `SELECT id::text AS id, state, stage, stage_progress, stage_started_at,
              input -> 'source' ->> 'kind' AS src_kind, input -> 'source' ->> 'id' AS src_id, input -> 'radio' ->> 'name' AS radio_name,
              (input ? 'source') AS has_source
         FROM public.podcast_render_requests WHERE requester_sub = $1 AND id = ANY($2::uuid[])`, [sub, live.map((r) => String(r.id))],
    );
    if (live.some((r) => r.state === "rendering")) medians = await medianDurations(db, sub);
  } catch {
    return base;
  }
  const byId = new Map(extra.map((e) => [String(e.id), e]));
  const out: Row[] = [];
  for (const r of base) {
    const e = byId.get(String(r.id));
    if (!e) {
      out.push(r);
      continue;
    }
    // the thing the episode is for, found NOW as the caller's own (the owner-checked resolver); null when it is not theirs, is gone or
    // cannot be opened: then the line is neutral. The title recorded on the request is never read for this.
    let title: string | null = null;
    if (who && e.has_source && typeof e.src_kind === "string" && typeof e.src_id === "string") {
      title = (await resolveFrom({ db, ...deps }, who, { kind: e.src_kind, id: e.src_id }).catch(() => null))?.title ?? null;
    }
    const input = { source: e.has_source ? {} : undefined, radio: typeof e.radio_name === "string" ? { name: e.radio_name } : undefined };
    out.push({ ...r, ...stageView(e, medians, nowMs), kind_line: kindLine(input, title) });
  }
  return out;
}

export async function requests(db: Db, sub: string, limit: number, who?: Identity, deps?: Omit<ResolveDeps, "db">) {
  const hide = who && actsForAnother(who) ? ` AND ${BUILT_ON_SHARED("r.input")}` : "";
  const rows = await db.query<Record<string, unknown>>(
    `SELECT ${REQUEST_COLS} FROM public.podcast_render_requests r WHERE r.requester_sub = $1${hide} ORDER BY r.created_at DESC LIMIT $2`,
    [sub, limit],
  );
  return { requests: await withProgress(db, sub, rows, who, deps) };
}

export interface RequestIn {
  team_id: string;
  title: string;
  // exactly one of these two: a room transcript (the original input), or the thing to make the episode from
  transcript?: { title: string; turns: { presenterId: string; text: string }[] };
  from?: FromRef;
  // rwr-pod-about-api: what was chosen about `from` (scope, claims ticked, passage, focus, length); only with `from`
  options?: unknown;
  // rw-p8a4-ideas (D17 item 6): a podcast engaged from inside an idea refinery is recorded as its member
  refinery_id?: string;
}

export const NO_INPUT = "no such input";

export async function createRequest(db: Db, who: { sub: string; actor: string }, b: RequestIn, deps?: Omit<ResolveDeps, "db">) {
  if ((b.transcript === undefined) === (b.from === undefined)) throw new BadRequest("send either a transcript or from, not both and not neither");
  if (b.options !== undefined && b.from === undefined) throw new BadRequest("options go with from"); 
  const team = await db.query<{ id: string }>(`SELECT id FROM public.podcast_teams WHERE id = $1 AND owner_sub = $2`, [b.team_id, who.sub]);
  if (!team.length) throw new NotFound("no such team");
  let input: Record<string, unknown>;
  if (b.from !== undefined) {
    const from = parseFrom(b.from);
    // registered, not usable yet: the same answer whatever the id (it looks nothing up)
    if (!kindEntry(from.kind)!.available) throw new Conflict("episodes from this kind are not available yet", { code: "kind-unavailable" });
    const opts = parseOptions(b.options, from.kind); // shape and bounds only: a fixed sentence, nothing looked up
    let m;
    try {
      m = await resolveFrom({ db, ...deps }, who as Identity, from, opts);
    } catch (e) {
      if (e instanceof UnknownChosen) throw new NotFound(NO_INPUT); // a chosen id that is not the owner's own for this thing is a missing thing
      throw e;
    }
    if (!m) throw new NotFound(NO_INPUT); // another user's, a missing one and an id that cannot exist: one answer
    // what was chosen is recorded beside what it gave: the items are exactly those the person ticked, nothing else is in `text`
    input = { source: { kind: from.kind, id: from.id, title: b.title, text: m.text, items: m.items,
      ...(opts.scope ? { scope: opts.scope } : {}), ...(opts.focus ? { focus: opts.focus } : {}), ...(opts.length_minutes ? { length_minutes: opts.length_minutes } : {}) } };
  } else {
    const transcript = b.transcript!;
    const members = new Set((await db.query<{ presenter_id: string }>(
      `SELECT presenter_id FROM public.podcast_team_members WHERE team_id = $1`, [b.team_id],
    )).map((m) => m.presenter_id));
    const stray = transcript.turns.find((t) => !members.has(t.presenterId));
    if (stray) throw new NotFound("a turn names a presenter who is not in the team");
    input = { transcript };
  }
  const made = await db.tx(async (t) => {
    const rows = await t.query<Record<string, unknown>>(
      `INSERT INTO public.podcast_render_requests AS r (requester_sub, actor_sub, team_id, title, input)
       VALUES ($1, $2, $3, $4, $5::jsonb) RETURNING ${REQUEST_COLS}`,
      [who.sub, who.actor, b.team_id, b.title, JSON.stringify(input)],
    );
    if (b.refinery_id) {
      // the owner-checked engagement (slot 370): another user's refinery is none; a resting one records nothing
      const o = (await t.query<{ o: { outcome: string } }>(
        `SELECT public.refinery_engage($1::uuid, $2, 'podcast_request', $3) AS o`, [b.refinery_id, who.sub, String(rows[0].id)],
      ))[0].o;
      if (o.outcome === "not_found") throw new NotFound("no such refinery");
      if (o.outcome !== "engaged") throw new Conflict("this refinery is archived: reopen it from its document first");
    }
    return rows[0];
  });
  return (await withProgress(db, who.sub, [made], who as Identity, deps))[0];
}

// -- the share step (operator decision 2026-11-22) -----------------------------------------------------------------
// An episode starts private to its owner (shared = false: nothing in the renderer or here sets it otherwise). It is
// shared by ONE path: the owner is shown what would become visible (shareDisclosure), then confirms it (shareEpisode,
// sending back the fingerprint of the list they were shown). No background, bulk or automatic path calls this.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const NO_EPISODE = "no such episode";

interface EpisodeRow { id: string; title: string; shared: boolean; request_id: string | null }

// The owner's own render, or NotFound: another user's, a missing one and an id that cannot exist are one answer.
async function ownEpisode(db: Db, sub: string, id: string, acting: boolean): Promise<EpisodeRow> {
  if (!UUID.test(id)) throw new NotFound(NO_EPISODE);
  const row = (await db.query<EpisodeRow>(
    `SELECT id::text AS id, title, shared, request_id::text AS request_id FROM public.podcast_episodes
      WHERE id = $1::uuid AND owner_sub = $2 AND origin = 'render'${acting ? ` AND ${EPISODE_BUILT_ON_SHARED("podcast_episodes")}` : ""}`, [id, sub],
  ))[0];
  if (!row) throw new NotFound(NO_EPISODE);
  return row;
}

// -- the cloud tag (rwr-episode-cloud-tag; operator decision 2026-11-22, revised) ----------------------------------------
// Sharing an episode marks every input it was made from metadata.share = "cloud" (slot 761's three functions: state, tag,
// untag - the only writers, all owner-checked, all reachable from this file alone). What can carry the tag: an idea, a
// private report and a claim of the owner's private store. Every other input (the episode itself, a run, a document, a
// run's claim, a transcript) has no column: it is listed as staying unreachable from cloud, never dropped.
// A share's tags are RECORDED (podcast_episode_cloud_tags), so unshare can take back exactly what this share added and
// never a tag that was there before (the safer of the two behaviours the anchor allows).

interface CloudRow { type: string; id: string; state?: string }

// Slot 761 absent (42883) or not callable (42501): fail closed - nothing is tagged, every input is listed as unreachable.
// In a savepoint, so the refusal never aborts the caller's transaction.
// `onRefused` is told the code when the call was refused: the untag path uses it to surface a refusal (see setShared).
async function cloudCall(db: Db, sql: string, args: unknown[], onRefused?: (code: string) => void): Promise<CloudRow[] | null> {
  return await db.tx(async (t) => {
    await t.query("SAVEPOINT cloud_tag");
    try {
      const rows = await t.query<CloudRow>(sql, args);
      await t.query("RELEASE SAVEPOINT cloud_tag");
      return rows;
    } catch (e) {
      const code = (e as { fields?: { code?: string } }).fields?.code;
      if (code !== "42883" && code !== "42501") throw e;
      await t.query("ROLLBACK TO SAVEPOINT cloud_tag");
      console.warn(`[podcasts] the cloud tag is not available (${code}): the share lists every input as unreachable from cloud`);
      if (code === "42501") onRefused?.(code); // a refused grant is a failure to report; 42883 (slot absent) is not (see setShared)
      return null;
    }
  });
}

const taggableOf = (items: DisclosureItem[]) => items.filter((i) => isCloudTaggable(i.type)).map((i) => ({ type: i.type, id: i.id }));

/** The recorded items with their markers as they stand NOW: tagged already (cloud), taggable (private) or unreachable. */
async function withCloudMarkers(db: Db, sub: string, items: DisclosureItem[]): Promise<DisclosureItem[]> {
  const want = taggableOf(items);
  const rows = want.length ? await cloudCall(db, `SELECT item_type AS type, item_id AS id, state FROM public.episode_cloud_state($1, $2::jsonb)`, [sub, JSON.stringify(want)]) : [];
  const state = new Map((rows ?? []).map((r) => [`${r.type}::${r.id}`, r.state]));
  return items.map((i) => {
    const st = isCloudTaggable(i.type) ? state.get(`${i.type}::${i.id}`) : undefined;
    return { ...i, marker: st === "cloud" ? "cloud" : st === "private" ? "private" : "unreachable" };
  });
}

/** Every item that becomes visible to another user if this episode is shared, each with what sharing does to it. */
export async function disclosureItems(db: Db, sub: string, e: EpisodeRow): Promise<DisclosureItem[]> {
  const req = e.request_id
    ? (await db.query<{ input: unknown }>(`SELECT input FROM public.podcast_render_requests WHERE id = $1::uuid AND requester_sub = $2`, [e.request_id, sub]))[0]
    : undefined;
  const source = (req?.input as { source?: { kind?: string } } | undefined)?.source;
  const personal = source ? (kindEntry(String(source.kind))?.personal ?? true) : true; // a transcript or an unknown origin: the owner's own
  const out: DisclosureItem[] = [];
  // the episode itself: its audio and script are derived from what follows
  if (personal) out.push(item("episode", e.id, e.title));
  if (source) out.push(...itemsOf(req!.input));
  else if (req) out.push(item("transcript", e.request_id!, e.title)); // a room transcript: the owner's own prompting
  return await withCloudMarkers(db, sub, out);
}

const counts = (items: DisclosureItem[]) => ({
  will_tag: items.filter((i) => i.marker === "private").length,
  already_cloud: items.filter((i) => i.marker === "cloud").length,
  unreachable: items.filter((i) => i.marker === "unreachable").length,
});

// An episode with no render request (the daily digest's, made from the owner's email) has no recorded inputs to show, so
// it cannot honestly be disclosed: it has no share path, as before this item. The owner can still unshare (a no-op).
export const NOT_SHAREABLE = "this episode was not made from a request and cannot be shared";
function assertShareable(e: EpisodeRow) {
  if (!e.request_id) throw new Conflict(NOT_SHAREABLE, { code: "not-shareable" });
}

export async function sharePreview(db: Db, sub: string, id: string, acting = false) {
  const e = await ownEpisode(db, sub, id, acting);
  assertShareable(e);
  const items = await disclosureItems(db, sub, e);
  return { episode_id: e.id, already_shared: e.shared, text: disclosureText("podcast", items), would_share: items, cloud: counts(items), share_digest: await disclosureHash(items) };
}

// shared: true needs the digest of the list the owner was shown, and nothing less: a missing or stale digest is a 409 that
// says to read the preview again. shared: false needs none (it only takes visibility away).
export async function setShared(db: Db, sub: string, id: string, shared: boolean, digest: string | undefined, acting = false) {
  let untagRefused = "";
  const res = await db.tx(async (t) => {
    const e = await ownEpisode(t, sub, id, acting);
    if (!shared) {
      if (e.shared) await t.query(`UPDATE public.podcast_episodes SET shared = false WHERE id = $1::uuid AND owner_sub = $2`, [e.id, sub]);
      // take back only the tags THIS episode's share added (its record); never one that was there before it, and never
      // one another shared episode also added
      const un = await cloudCall(t, `SELECT item_type AS type, item_id AS id FROM public.episode_cloud_untag($1, $2::uuid)`, [sub, e.id], (code) => { untagRefused = code; });
      return { episode_id: e.id, shared: false, disclosed: 0, cloud_tagged: 0, cloud_untagged: un?.length ?? 0 };
    }
    assertShareable(e);
    const items = await disclosureItems(t, sub, e);
    if (digest !== await disclosureHash(items)) {
      throw new Conflict("review what would be shared first: GET .../share-preview, then send its share_digest (this one is missing or out of date)", { needs: "share-preview" });
    }
    // tag exactly the listed inputs that are not yet cloud, then prove it: the rows that changed are the list. A mismatch
    // (a row moved since the list was read) refuses the share and, the transaction being rolled back, tags nothing.
    const listed = items.filter((i) => i.marker === "private");
    const tagged = listed.length
      ? (await cloudCall(t, `SELECT item_type AS type, item_id AS id FROM public.episode_cloud_tag($1, $2::uuid, $3::jsonb)`, [sub, e.id, JSON.stringify(taggableOf(listed))])) ?? []
      : [];
    const key = (r: { type: string; id: string }) => `${r.type}::${r.id}`;
    const want = new Set(listed.map(key));
    if (tagged.length !== want.size || !tagged.every((r) => want.has(key(r)))) {
      throw new Conflict("the inputs tagged cloud are not the inputs listed (one changed meanwhile): nothing was shared; read the preview again", { needs: "share-preview", code: "cloud-tag-mismatch" });
    }
    if (!e.shared) await t.query(`UPDATE public.podcast_episodes SET shared = true WHERE id = $1::uuid AND owner_sub = $2`, [e.id, sub]);
    return { episode_id: e.id, shared: true, disclosed: items.length, cloud_tagged: tagged.length, cloud_untagged: 0 };
  });
  // The unshare stands (taking visibility away is never held back), but a refused untag must not pass for success: the tags
  // this share added are still on the rows, against what the disclosure promised. Said after the unshare committed.
  if (untagRefused) {
    throw new Conflict(`the episode is no longer shared, but the cloud tags it added could not be taken back (the database refused the call to the cloud tag function: permission denied, ${untagRefused}); they stay on the inputs until the grant on it is restored`, { code: "cloud-untag-failed" });
  }
  return res;
}

// rwr-podcast-audio-api: the row an episode's audio is served from. Visible to the caller exactly
// as podcasts() lists it - the caller's own render, or one shared with everyone (when the caller
// may hear shared ones) - and nothing else: another user's unshared episode and an id that is no
// row both come back null, so the route answers them the same way. The id is the only input; the
// archive directory comes from the row, never from the request.
export async function episodeAudio(db: Db, sub: string, id: string, shared: boolean, acting = false) {
  const rows = await db.query<{ id: string; archive_dir: string; audio_format: string; shared: boolean }>(
    `SELECT e.id::text AS id, e.archive_dir, e.audio_format, e.shared
       FROM public.podcast_episodes e
      WHERE e.id = $1::uuid AND e.origin = 'render' AND (e.owner_sub = $2 OR ($3::boolean AND e.shared))${acting ? ` AND (e.shared OR ${EPISODE_BUILT_ON_SHARED("e")})` : ""}`,
    [id, sub, shared],
  );
  return rows[0] ?? null;
}

// rwr-podcast-audio-api: retry a failed render request - the requester's own only. ONE conditional
// UPDATE moves failed -> queued, so two retries racing move it once and the second is refused (the
// row is then queued, not failed). Another user's request and an id that is no row are the same
// NotFound; the requester's own request in another state is a Conflict naming its state (the
// requester can see that state in their own list anyway).
export const NO_SUCH_REQUEST = "no such request";

export async function retryRequest(db: Db, sub: string, id: string, who?: Identity, deps?: Omit<ResolveDeps, "db">) {
  const hide = who && actsForAnother(who) ? ` AND ${BUILT_ON_SHARED("r.input")}` : "";
  const moved = await db.query<Record<string, unknown>>(
    `UPDATE public.podcast_render_requests AS r SET state = 'queued', error = NULL, updated_at = now()
      WHERE r.id = $1::uuid AND r.requester_sub = $2 AND r.state = 'failed'${hide}
      RETURNING ${REQUEST_COLS}`,
    [id, sub],
  );
  if (moved.length) {
    // rwr-pod-progress-api: a retried request starts again, so its old stage and times go (a separate statement: a database
    // without slot 809 has no such columns, and the retry itself must not depend on them)
    await db.query(
      `UPDATE public.podcast_render_requests SET stage = NULL, stage_progress = NULL, stage_started_at = NULL, stage_durations = '{}'::jsonb
        WHERE id = $1::uuid AND requester_sub = $2`, [id, sub],
    ).catch(() => {});
    return (await withProgress(db, sub, [moved[0]], who, deps))[0];
  }
  const mine = await db.query<{ state: string }>(
    `SELECT r.state FROM public.podcast_render_requests r WHERE r.id = $1::uuid AND r.requester_sub = $2${hide}`, [id, sub],
  );
  if (!mine.length) throw new NotFound(NO_SUCH_REQUEST);
  throw new Conflict(`only a failed request can be retried: this one is ${mine[0].state}`, { state: mine[0].state });
}

// -- rwr-pod-about-api: what a request with these options would hold, BEFORE it is made ---------------------------------------
// The same owner-checked parts and the same compose() as createRequest, so the list shown is the material recorded: nothing the person
// did not choose is in either. Read-only. The answer is the owner's: a thing that is not theirs, a missing one, an id that cannot exist
// and a chosen id that is not theirs for this thing are one NotFound with one sentence.
export async function inputsPreview(db: Db, who: { sub: string; actor: string }, b: { from?: unknown; options?: unknown }, deps?: Omit<ResolveDeps, "db">) {
  const from = parseFrom(b.from);
  if (!kindEntry(from.kind)!.available) throw new Conflict("episodes from this kind are not available yet", { code: "kind-unavailable" });
  const opts: Options = parseOptions(b.options, from.kind);
  const parts = await resolveParts({ db, ...deps }, who as Identity, from);
  if (!parts) throw new NotFound(NO_INPUT);
  const { m, unknown } = compose(parts, from.kind, opts);
  if (unknown.length || !m) throw new NotFound(NO_INPUT);
  const all = [...parts.head, ...parts.candidates.map((c) => c.item), ...parts.sources.map((c) => c.item)];
  const marked = await withCloudMarkers(db, who.sub, all);
  const key = (i: { type: string; id: string }) => `${i.type}:${i.id}`;
  const items = marked.map((i, n) => ({ ...i, included: n < parts.head.length || m.included.has(key(i)) }));
  const tally = (xs: { type: string }[]) => xs.reduce<Record<string, number>>((o, x) => (o[x.type] = (o[x.type] ?? 0) + 1, o), {});
  const candidates = tally(all);
  if (parts.claimsTotal > parts.candidates.length) candidates.claim = parts.claimsTotal;
  if (parts.sourcesTotal > parts.sources.length) candidates.source = parts.sourcesTotal;
  return {
    kind: from.kind, id: from.id, scope: opts.scope ?? defaultScope(from.kind), scopes: [...scopesOf(from.kind)], items,
    counts: tally(items.filter((i) => i.included)), candidates, cut: parts.claimsTotal > parts.candidates.length || parts.sourcesTotal > parts.sources.length, limit: CLAIMS_LISTED_MAX,
    // the text and the items are the CLIPPED material the request stores (logic/pod_about.ts compose applies TEXT_MAX): never more than is used
    text_chars: Array.from(m.text).length, text_clipped: m.cut, left_out: m.leftOut, sources_limit: SOURCES_LISTED_MAX,
    limits: { focus_chars: FOCUS_MAX, passage_chars: PASSAGE_MAX, chosen_max: CHOSEN_MAX, length_min: LENGTH_MIN, length_max: LENGTH_MAX, length_presets: [...LENGTH_PRESETS] },
  };
}
