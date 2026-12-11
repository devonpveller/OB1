// Library > Insights (rwr-ins-api-a): the caller's own interests, read from their own attention rows. No model, no text: a topic
// is the opaque reference the person's own screens emitted, a place is an id the caller may open, everything else is a count.
import { z } from "../deps.ts";
import { REGISTRY, registryValue } from "../registry.ts";
import { topic } from "./attention.ts";

const day = (example: string, description: string) => z.string().openapi({ example, description });
const Head = {
  state: registryValue(REGISTRY.attentionStates, "on", "the caller's attention switch: on, paused or off"),
  learning: z.boolean().openapi({ description: "true only while the switch is on; false = nothing below is offered as current learning (paused or off)" }),
};
const Range = z.object({ from: day("2026-12-03", "first day, inclusive (UTC)"), to: day("2026-12-09", "last day, inclusive (UTC)") }).nullable()
  .openapi({ description: "the date range asked for; null = everything held" });
const Compared = z.object({ from: day("2026-11-26", "first day"), to: day("2026-12-02", "last day") }).nullable()
  .openapi({ description: "the equal span right before the range, which a trend is compared with" });
const ByKind = z.record(z.string(), z.number()).openapi({ description: "counts per attention kind in the range (opens, minutes, cites ...); keys are the attention_kinds registry's" });
export const InsightTrend = z.object({
  direction: z.string().openapi({ example: "up", description: "this range against the span before it: new, up, down, steady or quiet" }),
  prior_points: z.number().openapi({ description: "points in the span before" }),
}).openapi("InsightTrend");

export const InterestRow = z.object({
  rank: z.number().int(), topic: topic("idea:3f2a6c1e-0000-4000-8000-000000000001"),
  kind: z.string().openapi({ description: "what the reference points at: source, claim, doc, idea, run, scope or other" }),
  tracked: z.boolean().openapi({ description: "false = on the caller's don't-track list (no points are offered for it)" }),
  points: z.number().openapi({ description: "weighted points inside the range (opens 1, minutes 0.1 each, cites 3, searches 1, research 3, discussion 2, saves 2)" }),
  by_kind: ByKind, trend: InsightTrend,
  last_at: z.string().nullable().openapi({ description: "when the caller last did something with it" }),
}).openapi("InterestRow");
export const Interests = z.object({
  ...Head, range: Range, compared_with: Compared,
  total: z.number().int().openapi({ description: "how many interests there are before the limit" }), interests: z.array(InterestRow),
}).openapi("Interests");

export const HeatRow = z.object({
  rank: z.number().int(), topic: topic("idea:3f2a6c1e-0000-4000-8000-000000000001"), tracked: z.boolean(),
  cells: z.array(z.number().nullable()).openapi({ description: "points per week, oldest first, one per entry of weeks; null = not tracked" }),
}).openapi("HeatRow");
export const Heatmap = z.object({
  ...Head, range: Range, weeks: z.array(day("2026-12-07", "the Monday that starts the week (UTC)")),
  max: z.number().openapi({ description: "the largest cell, so a client can scale the colours" }), rows: z.array(HeatRow),
}).openapi("Heatmap");

export const TrackedState = z.object({
  ...Head, asked: z.boolean(), rows: z.number().int().openapi({ description: "how many events of the caller's are held" }),
  oldest_at: z.string().nullable().openapi({ description: "when the oldest held event happened" }), untracked: z.array(topic("gossip")),
}).openapi("TrackedState");

export const Place = z.object({
  kind: z.string().openapi({ example: "idea", description: "the screen that opens it: idea, doc, run or source" }),
  id: z.string().openapi({ description: "the opaque id, which the caller may open" }),
}).openapi("Place");
export const NewSince = z.object({
  available: z.boolean().openapi({ description: "false = there is no library mapping for this kind of topic, or nothing the caller may open; nothing below is a zero" }),
  reason: z.string().nullable().openapi({ example: "no_library_mapping", description: "why it is not available: no_library_mapping (scope or unknown kinds), not_openable (not the caller's to open, or not there: the same words), no_last_action" }),
  new_sources: z.number().int().nullable().openapi({ description: "sources that joined since the caller's last action; null = not applicable to this kind" }),
  new_claims: z.number().int().nullable().openapi({ description: "claims grounded on a source since; null = not applicable to this kind" }),
  contested_claims: z.number().int().nullable().openapi({ description: "claims that gained a contradicting edge since; null = not applicable to this kind" }),
  merged_claims: z.number().int().nullable().openapi({ description: "claims that already existed and had sources appended since (the same claim, grown, not changed); null = not applicable" }),
  updated_sources: z.number().int().nullable().openapi({ description: "sources the library holds a newer version of since; null = not recorded for this kind (see updated_sources_reason)" }),
  updated_sources_reason: z.string().nullable().openapi({ example: "not_recorded", description: "why updated_sources is null: not_recorded (held sources keep no versions)" }),
}).openapi("NewSince");
export const DriftingRow = z.object({
  topic: topic("idea:3f2a6c1e-0000-4000-8000-000000000001"), kind: z.string(), points: z.number(), prior_points: z.number(), trend: InsightTrend,
  last: z.object({ action: z.string().openapi({ description: "the attention kind of the last thing they did" }), at: z.string(), days_ago: z.number().int() }).nullable(),
  new_since: NewSince.openapi({ description: "what is new in the library around this topic since the last action: counts only" }),
  place: Place.nullable().openapi({ description: "where they left off, only when the caller may open it; null otherwise (never an error)" }),
}).openapi("DriftingRow");
export const Drifting = z.object({ ...Head, range: Range, compared_with: Compared, drifting: z.array(DriftingRow) }).openapi("Drifting");

export const DayRow = z.object({ day: day("2026-12-08", "UTC day"), points: z.number(), events: z.number().int() }).openapi("DayRow");
export const AttentionDays = z.object({
  ...Head, range: z.object({ from: z.string(), to: z.string() }), days: z.array(DayRow),
}).openapi("AttentionDays");

export const LibraryNumbers = z.object({
  mine: z.object({
    documents: z.number().int(), ideas: z.number().int(), runs: z.number().int(), reading_unread: z.number().int(), favourites: z.number().int(),
  }).openapi({ description: "the caller's own counts" }),
  shared: z.object({
    sources: z.number().int(), claims: z.number().int(), claims_on_one_source: z.number().int(),
  }).openapi({ description: "shared totals, the same for every person" }),
}).openapi("LibraryNumbers");

// -- rwr-ins-api-b: edges warming up, what shifted, inlets vs interests, next to your interests --------------------------------------
const SRC = "8d2f0b7e-0000-4000-8000-000000000003";
const IDEA = "3f2a6c1e-0000-4000-8000-000000000001";
const Side = z.object({
  topic: topic(`doc:${IDEA}`), kind: z.string().openapi({ description: "what the reference points at: source, claim, doc or run (an idea has no library footprint yet)" }),
  rank: z.number().int().openapi({ description: "its place in the caller's interests" }),
});
export const WarmPair = z.object({
  a: Side, b: Side,
  new_sources: z.number().int().openapi({ description: "sources that joined both topics in the window: each has a new edge onto a claim of each, and not the same claim" }),
  prior_sources: z.number().int().openapi({ description: "the same count in the equal window right before" }),
  opened_by_you: z.number().int().openapi({ description: "how many of the connecting sources the caller opened in the window (their own events only)" }),
  saved_by_you: z.number().int().openapi({ description: "how many of them the caller saved (their own saved items only)" }),
  source_ids: z.array(z.string()).openapi({ description: "the first connecting sources, ids of active shared sources (no title: the caller opens them)" }),
}).openapi("WarmPair");
export const Warming = z.object({
  ...Head, days: z.number().int().openapi({ description: "the window, in days" }), pairs: z.array(WarmPair),
}).openapi("Warming");

export const ShiftedTopic = z.object({
  rank: z.number().int(), topic: topic(`doc:${IDEA}`), kind: z.string(),
  overturned_claims: z.number().int().openapi({ description: "claims of the topic that gained a contradicting source in the window" }),
  updated_sources: z.number().int().openapi({ description: "sources behind the topic that the library holds a newer version of" }),
  removed_sources: z.number().int().openapi({ description: "sources behind the topic that were suppressed or cut loose" }),
  flagged_by_you: z.number().int().openapi({ description: "the caller's own open flags on a source or claim of the topic" }),
  below_the_bar: z.number().int().openapi({ description: "the caller's own open 'below the bar' cleanup proposals on a source of the topic" }),
  total: z.number().int(),
}).openapi("ShiftedTopic");
export const Shifted = z.object({
  ...Head, days: z.number().int(), since: z.string().nullable().openapi({ description: "the start of the window; null while paused or off" }),
  shift_states: z.object({ available: z.boolean(), reason: z.string().nullable() }).openapi({ description: "the stored currency states (Superseded, Contradicted, Debunked, May be dated) are rwr-shift-states-api's; until they exist available is false and the counts above come from removals, versions, contradictions, flags and cleanup proposals" }),
  unmapped: z.number().int().openapi({ description: "how many of the caller's top interests have no library footprint (an idea, a scope, or something they cannot open)" }),
  total: z.number().int().openapi({ description: "how many topics shifted, before the limit" }), topics: z.array(ShiftedTopic),
}).openapi("Shifted");

export const InletReading = z.object({
  kind: z.string().openapi({ example: "vault", description: "the caller's own connection: gmail or vault" }), connected_at: z.string(),
  items: z.number().int().nullable().openapi({ description: "items this inlet brought in during the window; null = not countable (see reason)" }),
  opened: z.number().int().nullable().openapi({ description: "how many of those the caller opened in the window (their own events); null = not countable" }),
  rarely_opened: z.boolean().nullable().openapi({ description: "true when there were items and none was opened" }),
  reason: z.string().nullable().openapi({ example: "not_countable", description: "why items and opened are null" }),
}).openapi("InletReading");
export const InterestFeed = z.object({
  rank: z.number().int(), topic: topic(`doc:${IDEA}`), kind: z.string(),
  fed_by: z.array(z.string()).nullable().openapi({ description: "the caller's inlets that feed it; [] = none; null = no link is recorded for this kind (see reason)" }),
  reason: z.string().nullable().openapi({ example: "no_inlet_link" }),
}).openapi("InterestFeed");
export const InletsVsInterests = z.object({
  ...Head, weeks: z.number().int(), inlets: z.array(InletReading), interests: z.array(InterestFeed),
  without_inlet: z.number().int().openapi({ description: "top interests whose kind records a link and that no inlet of the caller's feeds" }),
}).openapi("InletsVsInterests");

export const NextTo = z.object({
  topic: topic(`source:${SRC}`), place: Place,
  interests: z.array(topic(`doc:${IDEA}`)).openapi({ description: "which of the caller's top interests it sits next to" }),
  shared_claims: z.number().int().openapi({ description: "how many of those interests' claims it also grounds" }),
}).openapi("NextTo");
export const AdjacentTopics = z.object({
  ...Head, considered: z.number().int().openapi({ description: "how many of the caller's top interests had a library footprint to look next to" }), suggestions: z.array(NextTo),
}).openapi("AdjacentTopics");

const trend = { direction: "up", prior_points: 4 };
export const INX = {
  interests: {
    state: "on", learning: true, range: { from: "2026-12-03", to: "2026-12-09" }, compared_with: { from: "2026-11-26", to: "2026-12-02" }, total: 1,
    interests: [{ rank: 1, topic: "idea:3f2a6c1e-0000-4000-8000-000000000001", kind: "idea", tracked: true, points: 9.5, by_kind: { open: 4, minutes: 55 }, trend, last_at: "2026-12-08T10:00:00.000Z" }],
  },
  heatmap: {
    state: "on", learning: true, range: null, weeks: ["2026-11-23", "2026-11-30", "2026-12-07"], max: 9.5,
    rows: [{ rank: 1, topic: "idea:3f2a6c1e-0000-4000-8000-000000000001", tracked: true, cells: [0, 4, 9.5] }],
  },
  tracked: { state: "on", learning: true, asked: true, rows: 12, oldest_at: "2026-10-20T08:00:00.000Z", untracked: ["gossip"] },
  drifting: {
    state: "on", learning: true, range: null, compared_with: { from: "2026-10-14", to: "2026-11-10" },
    drifting: [{ topic: "idea:3f2a6c1e-0000-4000-8000-000000000001", kind: "idea", points: 1, prior_points: 6, trend: { direction: "down", prior_points: 6 },
      last: { action: "open", at: "2026-11-02T09:00:00.000Z", days_ago: 37 }, place: { kind: "idea", id: "3f2a6c1e-0000-4000-8000-000000000001" },
      new_since: { available: true, reason: null, new_sources: 2, new_claims: null, contested_claims: null, merged_claims: null, updated_sources: null, updated_sources_reason: "not_recorded" } }],
  },
  days: { state: "on", learning: true, range: { from: "2026-12-03", to: "2026-12-09" }, days: [{ day: "2026-12-08", points: 5.5, events: 6 }] },
  library: { mine: { documents: 3, ideas: 2, runs: 5, reading_unread: 4, favourites: 3 }, shared: { sources: 120, claims: 640, claims_on_one_source: 18 } },
  warming: {
    state: "on", learning: true, days: 7,
    pairs: [{ a: { topic: `doc:${IDEA}`, kind: "doc", rank: 1 }, b: { topic: `source:${SRC}`, kind: "source", rank: 3 }, new_sources: 5, prior_sources: 1, opened_by_you: 2, saved_by_you: 1, source_ids: [SRC] }],
  },
  shifted: {
    state: "on", learning: true, days: 30, since: "2026-11-11T00:00:00.000Z", shift_states: { available: false, reason: "not_built" }, unmapped: 1, total: 1,
    topics: [{ rank: 1, topic: `doc:${IDEA}`, kind: "doc", overturned_claims: 3, updated_sources: 1, removed_sources: 0, flagged_by_you: 0, below_the_bar: 0, total: 4 }],
  },
  inlets: {
    state: "on", learning: true, weeks: 8,
    inlets: [{ kind: "vault", connected_at: "2026-10-01T09:00:00.000Z", items: 12, opened: 0, rarely_opened: true, reason: null }, { kind: "gmail", connected_at: "2026-10-01T09:00:00.000Z", items: null, opened: null, rarely_opened: null, reason: "not_countable" }],
    interests: [{ rank: 1, topic: `doc:${IDEA}`, kind: "doc", fed_by: ["vault"], reason: null }, { rank: 2, topic: `source:${SRC}`, kind: "source", fed_by: null, reason: "no_inlet_link" }], without_inlet: 0,
  },
  adjacent: {
    state: "on", learning: true, considered: 3,
    suggestions: [{ topic: `source:${SRC}`, place: { kind: "source", id: SRC }, interests: [`doc:${IDEA}`], shared_claims: 2 }],
  },
};
