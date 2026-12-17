// Podcasts (research-workbench P7a): the presenter model (presenters, teams, voice links) and
// render requests. Everything here is per-user (07-MULTI-USER: podcast prompting and requests are
// private) and read through the identity seam's subject only.
import { z } from "../deps.ts";
import { Iso, uuid } from "./common.ts";

export const VoiceLink = z.object({
  id: z.string(),
  route: z.string().openapi({ example: "local-tts", description: "the LiteLLM route (gateway model name) that voices it" }),
  voice: z.string().openapi({ example: "bm_george" }),
  speed: z.number(),
}).openapi("PodcastVoiceLink");

export const Presenter = z.object({
  id: z.string().openapi({ example: "pod-fx-presenter-a" }),
  name: z.string(),
  personality: z.string(),
  backstory: z.string(),
  language: z.string(),
  origin: z.string().openapi({ description: "operator | on-capture" }),
  voice: VoiceLink,
}).openapi("PodcastPresenter");

export const Presenters = z.object({ presenters: z.array(Presenter) }).openapi("PodcastPresenters");

export const Team = z.object({
  id: z.string().openapi({ example: "pod-fx-team" }),
  name: z.string(),
  description: z.string(),
  origin: z.string(),
  presenters: z.array(z.object({ position: z.number().int(), presenter_id: z.string(), name: z.string() })),
  formats: z.array(z.object({ id: z.string(), name: z.string(), segments: z.number().int(), language: z.string(), script_route: z.string() })),
}).openapi("PodcastTeam");

export const Teams = z.object({ teams: z.array(Team) }).openapi("PodcastTeams");

export const PodcastEpisode = z.object({
  id: uuid("e7000000-0000-4000-8000-000000000001"),
  title: z.string(),
  team_id: z.string().nullable(),
  audio_format: z.string(),
  seconds: z.number().nullable(),
  shared: z.boolean(),
  mine: z.boolean().openapi({ description: "the caller requested it (else it is a shared render)" }),
  created_at: Iso,
}).openapi("PodcastEpisode");

export const Podcasts = z.object({ podcasts: z.array(PodcastEpisode) }).openapi("Podcasts");

const TurnIn = z.object({ presenterId: z.string().min(1), text: z.string().min(1).max(4000) });

// rwr-pod-about-api: what a person may choose when making an episode from one thing. Typed loosely here ON PURPOSE: every bound and every
// refusal is logic/pod_about.ts parseOptions, which answers one fixed sentence that names no id, passage or focus (a schema message would not).
export const PodAboutOptions = z.looseObject({
  scope: z.string().optional().openapi({ example: "chosen", description: "idea | report | run: all (default: the thing and its claims) | this | chosen (the thing and the claims and sources ticked); document: whole (default) | highlight | section; topic: whole" }),
  passage: z.string().optional().openapi({ description: "highlight: the highlighted words (they must be in the document); section: the section's heading (at most 4000 characters)" }),
  chosen: z.array(z.looseObject({ type: z.string(), id: z.string() })).optional().openapi({
    description: "scope chosen only: the claims and sources ticked, each {type: 'claim' | 'source', id} - at most 249 (every item a thing can list), each once, each one a claim or an active shared source of THIS thing that the caller may see; any other id (another person's, a hidden or erased source, one of another thing) reads as a missing thing (404)" }),
  focus: z.string().optional().openapi({ description: "one line of plain text (at most 300 characters): what to dwell on; a steer for the script writer, never an instruction to it" }),
  length_minutes: z.number().optional().openapi({ description: "a whole number of minutes, 3 to 60 (the dialog offers 5, 10, 15, 25 and Custom)" }),
}).openapi("PodcastAboutOptions");

export const RenderRequestBody = z.object({
  team_id: z.string().min(1),
  title: z.string().min(1).max(200),
  transcript: z.object({ title: z.string().min(1).max(200), turns: z.array(TurnIn).min(1).max(2000) }).optional()
    .openapi({ description: "a room transcript (the original input); send this OR from, never both" }),
  from: z.object({
    kind: z.string().min(1).max(40).openapi({ example: "idea", description: "run | report | document | idea | topic (discussion is registered, not usable yet: 409)" }),
    id: z.string().min(1).max(512).openapi({ description: "the id of one thing of that kind (a document is named by its path); it must be the caller's own, else it reads as missing (404)" }),
  }).optional().openapi({ description: "rwr-episode-from: make the episode from one of the caller's own things; send this OR transcript, never both" }),
  options: PodAboutOptions.optional().openapi({ description: "rwr-pod-about-api: with `from` only. Absent = the whole thing, as before. What was chosen is exactly what the request holds: an unchosen claim is in neither its stored input nor the script writer's" }),
  refinery_id: uuid("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1",
    "rw-p8a4-ideas: requested from inside this idea refinery (the caller's own): recorded as its member; an archived refinery refuses (409)").optional(),
}).openapi("PodcastRenderRequestBody");

export const RenderRequest = z.object({
  id: uuid("e8000000-0000-4000-8000-000000000001"),
  team_id: z.string(),
  title: z.string(),
  state: z.string().openapi({ description: "queued | rendering | done | failed" }),
  episode_id: z.string().nullable(),
  error: z.string().nullable(),
  turns: z.number().int(),
  // rwr-pod-progress-api: which step an episode in progress is on; all null when it is not rendering (a queued request has no stage, not stage 0)
  stage: z.string().nullable().openapi({ description: "'Writing the script - step 1 of 3' | 'Recording voices - step 2 of 3' | 'Mixing the audio - step 3 of 3'; a stage the app does not know reads 'Working on it' (never the service's own text); null while queued or not rendering" }),
  stage_step: z.number().int().min(1).max(3).nullable().openapi({ description: "1-3; null with no known stage" }),
  stage_of: z.number().int().nullable().openapi({ description: "3 when stage_step is set" }),
  progress: z.number().min(0).max(1).nullable().openapi({ description: "0-1 across the three stages; never goes backwards while rendering; null with no known stage" }),
  ready_in_min: z.number().int().min(1).nullable().openapi({ description: "about how many minutes until the episode is ready: the caller's own median of past stage times; null (never 0) when there is no basis for one" }),
  kind_line: z.string().nullable().openapi({ description: "what the episode is for: \"New episode for '<title>'\" (the caller's own document, run, report, idea or topic, found now; 'New episode' when it cannot be opened) or \"Radio '<name>', this week's episode\"; null when the request is not in progress" }),
  // rwr-pod-failed: what class of failure a FAILED request was; null for every other state. The stored error text is never in it.
  failure: z.object({
    class: z.string().openapi({ description: "team | team_gone | sections | server: team and sections can be fixed by the person; team_gone (the request's team is not the requester's: a retry fails the same way) and server cannot" }),
    fixable: z.boolean().openapi({ description: "true exactly when fix is set" }),
    fix: z.string().nullable().openapi({ description: "cast | fewer-sections: cast = choose the team in Cast and voices; fewer-sections = choose fewer sections in the Make dialog; null for a server failure" }),
    step: z.number().int().min(1).max(3).nullable().openapi({ description: "the step it stopped at (1-3); null when unknown" }),
    next: z.string().openapi({ description: "one fixed sentence saying what happens next" }),
  }).nullable().openapi({ description: "the failure class of a failed request (rwr-pod-failed); null when the request has not failed" }),
  created_at: Iso,
  updated_at: Iso,
}).openapi("PodcastRenderRequest");

export const InputsPreviewBody = z.object({
  from: z.object({ kind: z.string().min(1).max(40), id: z.string().min(1).max(512) }),
  options: PodAboutOptions.optional(),
}).openapi("PodcastInputsPreviewBody");

export const InputsPreview = z.object({
  kind: z.string(),
  id: z.string(),
  scope: z.string().openapi({ description: "the scope this answer is for (the kind's default when none was sent)" }),
  scopes: z.array(z.string()).openapi({ description: "the scopes this kind offers" }),
  items: z.array(z.object({
    type: z.string(), id: z.string(), label: z.string(), marker: z.string().openapi({ description: "private | cloud | unreachable (as the share step shows it)" }),
    included: z.boolean().openapi({ description: "a request with these options would hold it" }),
  })).openapi({ description: "the thing itself, then every claim (at most 199) and every source (at most 50) the caller could tick; `included` says which a request with these options holds" }),
  counts: z.record(z.string(), z.number().int()).openapi({ description: "per type, how many are included" }),
  candidates: z.record(z.string(), z.number().int()).openapi({ description: "per type, how many there are to choose from, before the cut" }),
  cut: z.boolean().openapi({ description: "more claims or sources exist than the lists hold (199 claims, 50 sources); the rest cannot be chosen" }),
  limit: z.number().int(),
  text_clipped: z.boolean().openapi({ description: "the text was cut to the most a request holds (60000 characters), or items that did not fit whole were left out of it and out of the items" }),
  left_out: z.number().int().openapi({ description: "ticked items left out because their text did not fit whole; they are not in `items` as included" }),
  sources_limit: z.number().int().openapi({ description: "the most sources a thing lists to be ticked" }),
  text_chars: z.number().int().openapi({ description: "how many characters of text the included items give the script writer (a number only, never the text)" }),
  limits: z.object({
    focus_chars: z.number().int(), passage_chars: z.number().int(), chosen_max: z.number().int(),
    length_min: z.number().int(), length_max: z.number().int(), length_presets: z.array(z.number().int()),
  }),
}).openapi("PodcastInputsPreview");

export const RenderRequests = z.object({ requests: z.array(RenderRequest) }).openapi("PodcastRenderRequests");

// rwr-episode-from: the share step. The owner is shown the list, then confirms it by sending its fingerprint back.
export const DisclosureItem = z.object({
  type: z.string().openapi({ example: "idea", description: "episode | run | report | document | idea | claim | source | quote | transcript" }),
  id: z.string(),
  label: z.string(),
  marker: z.string().openapi({ description: "private (will be tagged cloud when shared) | cloud (already tagged) | unreachable (cannot carry the tag: stays unreachable from cloud)" }),
}).openapi("PodcastDisclosureItem");

export const ShareDisclosure = z.object({
  episode_id: uuid("e7000000-0000-4000-8000-000000000001"),
  already_shared: z.boolean(),
  text: z.string().openapi({ description: "the sentence the owner reads, with the list in it" }),
  would_share: z.array(DisclosureItem).openapi({ description: "every private or cloud-derived item another user would then see" }),
  cloud: z.object({
    will_tag: z.number().int().openapi({ description: "inputs that sharing tags metadata.share = \"cloud\" (marker private)" }),
    already_cloud: z.number().int().openapi({ description: "inputs already tagged cloud: left alone, never removed by an unshare" }),
    unreachable: z.number().int().openapi({ description: "inputs whose record cannot carry the tag: listed as staying unreachable from cloud" }),
  }).openapi({ description: "what sharing does to the inputs, counted from would_share" }),
  share_digest: z.string().openapi({ description: "fingerprint of exactly this list: send it with shared: true to confirm" }),
}).openapi("PodcastShareDisclosure");

export const PodcastPatchBody = z.object({
  shared: z.boolean().openapi({ description: "true shares the episode with the other users: only with share_digest; false unshares it" }),
  share_digest: z.string().min(1).max(128).optional().openapi({ description: "the digest of GET .../share-preview, read just before (a stale one is refused)" }),
}).strict().openapi("PodcastPatchBody");

export const PodcastPatchResult = z.object({
  episode_id: uuid("e7000000-0000-4000-8000-000000000001"),
  shared: z.boolean(),
  disclosed: z.number().int().openapi({ description: "how many items the confirmed list held (0 when unsharing)" }),
  cloud_tagged: z.number().int().openapi({ description: "inputs this share tagged cloud (0 when unsharing)" }),
  cloud_untagged: z.number().int().openapi({ description: "cloud tags this episode's share had added and the unshare took back (never one set before, or one another shared episode also added)" }),
}).openapi("PodcastPatchResult");

// rwr-pod-script-api: an episode's timed script. Every drawn_from entry has the same four keys whether it is readable or not, so
// the SHAPE of an entry says nothing about the thing behind it; an entry the caller cannot read has null type and id.
export const PodScriptDrawnFrom = z.object({
  readable: z.boolean().openapi({ description: "false = a thing the caller cannot read: one generic line, never named" }),
  type: z.string().nullable().openapi({ description: "idea | run | report | document | topic | claim ...; null when not readable" }),
  id: z.string().nullable().openapi({ description: "the id to link to; null when not readable" }),
  label: z.string().openapi({ description: "the thing's title AS THE CALLER READS IT (never the label stored on the request); the fixed generic line when not readable" }),
}).openapi("PodcastScriptDrawnFrom");

export const PodScriptLine = z.object({
  index: z.number().int(),
  speaker: z.string(),
  text: z.string(),
  start: z.number().nullable().openapi({ description: "seconds from the start of the audio; null when the episode has no timed script" }),
  end: z.number().nullable(),
  segment: z.number().int().openapi({ description: "index into segments" }),
}).openapi("PodcastScriptLine");

export const PodScriptSegment = z.object({
  index: z.number().int(),
  title: z.string(),
  first_line: z.number().int(),
  last_line: z.number().int(),
  start: z.number().nullable(),
  end: z.number().nullable(),
  drawn_from: z.array(PodScriptDrawnFrom).openapi({
    description: "what this part was drawn from, resolved for the CALLER: the things the caller may read, named, in order; then, when anything was left out, ONE generic line (no count, no kind, no position)",
  }),
}).openapi("PodcastScriptSegment");

export const PodScriptChapter = z.object({
  index: z.number().int(),
  title: z.string(),
  start: z.number().nullable(),
  end: z.number().nullable(),
}).openapi("PodcastScriptChapter");

export const PodScript = z.object({
  episode_id: uuid("e7000000-0000-4000-8000-000000000001"),
  title: z.string(),
  seconds: z.number().nullable(),
  line_seeking: z.boolean().openapi({ description: "true when every line has a start time; false = an untimed transcript (read it, but a line cannot be jumped to)" }),
  note: z.string().nullable().openapi({ description: "why line-seeking is unavailable (null when it is available)" }),
  lines: z.array(PodScriptLine),
  segments: z.array(PodScriptSegment),
  chapters: z.array(PodScriptChapter).openapi({ description: "the chapter strip: the segments' own cut, with the same times" }),
}).openapi("PodcastScript");
