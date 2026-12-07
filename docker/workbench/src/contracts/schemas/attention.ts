// Attention tracking (research-workbench redesign, rwr-attention-api; Q7): off until a person switches it on, and then a
// count per topic of what they do - never what they read or type. Per user: whose it is comes from the identity seam, no
// body has a user field and an unknown field is refused (strict schemas). There is no free text anywhere in these shapes:
// a topic is a slug, a kind a registry key, a count a small integer, and the time is the server's.
import { z } from "../deps.ts";
import { REGISTRY, registryValue } from "../registry.ts";

// the topic reference: a short slug (same rule as the table's CHECK), so nothing a person typed can ride in it
export const TOPIC_RE = /^[a-z0-9][a-z0-9_.:-]{0,79}$/;
export const topic = (example = "machine-learning") =>
  z.string().regex(TOPIC_RE).openapi({ example, description: "a topic reference (a short slug of a-z, 0-9, _ . : -, at most 80 characters); never text" });

export const CLEAR_PHRASE = "clear history";

// What the person is told before they switch it on (asked once). Served by the API so the front end and the contract say
// the same words; the front end shows them as they are.
export const NOTICE = {
  counted: "Counted, per topic: opens, minutes, cites, searches, research, discussion, saves.",
  never_kept: "Never kept: any text, whether from a private source or typed by you.",
  used_for: "Used only for your own Insights and suggestions.",
  private: "Private to you: it stays on this server, no other person sees it and it goes to no model.",
  retention: "Events older than 12 weeks are removed every night; Clear history removes them all now.",
  untracked: "Your don't-track list holds the topic references you chose; it is kept until you track a topic again.",
};

export const AttentionNotice = z.object({
  counted: z.string(), never_kept: z.string(), used_for: z.string(), private: z.string(), retention: z.string(), untracked: z.string(),
}).openapi("AttentionNotice");

export const Attention = z.object({
  state: registryValue(REGISTRY.attentionStates, "off", "off until the person switches it on; on; or paused (nothing is written)"),
  asked: z.boolean().openapi({ description: "true once the person has answered the question; it is asked once" }),
  rows: z.number().int().openapi({ description: "how many events of the caller's are held now" }),
  untracked: z.array(topic()).openapi({ description: "the topics the caller said not to track" }),
  notice: AttentionNotice,
}).openapi("Attention");

export const AttentionStateSet = z.object({
  state: registryValue(REGISTRY.attentionStates, "on"),
}).strict().openapi("AttentionStateSet");

export const AttentionEvent = z.object({
  topic: topic(),
  kind: registryValue(REGISTRY.attentionKinds, "open"),
  count: z.number().int().min(1).max(1440).optional().openapi({ example: 1, description: "how many (minutes for the minutes kind); 1 when absent" }),
}).strict().openapi("AttentionEvent");

export const AttentionEvents = z.object({
  events: z.array(AttentionEvent).min(1).max(50),
}).strict().openapi("AttentionEvents");

export const AttentionRecorded = z.object({
  recorded: z.number().int().openapi({ description: "events written; 0 when tracking is off or paused, or the topic is not tracked" }),
}).openapi("AttentionRecorded");

export const AttentionClear = z.object({
  confirm: z.string().refine((v) => v === CLEAR_PHRASE, { message: `type "${CLEAR_PHRASE}" to confirm` })
    .openapi({ example: CLEAR_PHRASE, description: `the typed confirmation: exactly "${CLEAR_PHRASE}"` }),
}).strict().openapi("AttentionClear");

export const AttentionCleared = z.object({
  deleted: z.number().int().openapi({ description: "how many of the caller's events were deleted for good" }),
}).openapi("AttentionCleared");

// R2: the don't-track topic travels in the body, never in the path (the act-as audit stores path + query)
export const AttentionTopicSet = z.object({
  topic: topic(),
}).strict().openapi("AttentionTopicSet");

export const AttentionUntracked = z.object({
  topic: topic(),
  tracked: z.boolean().openapi({ description: "false while the topic is on the don't-track list" }),
}).openapi("AttentionUntracked");

export const ATX = {
  attention: {
    state: "on", asked: true, rows: 12, untracked: ["gossip"], notice: NOTICE,
  },
  stateSet: { state: "on" },
  events: { events: [{ topic: "machine-learning", kind: "open", count: 1 }] },
  recorded: { recorded: 1 },
  clear: { confirm: CLEAR_PHRASE },
  cleared: { deleted: 12 },
  topicSet: { topic: "gossip" },
  untracked: { topic: "gossip", tracked: false },
};
