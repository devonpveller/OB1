// Cleanup suggestions (research-workbench redesign, rwr-cleanup-scan): what the nightly scan and "Scan again" PROPOSE to one person.
// Proposals only: no operation here changes a source, claim or topic. Per user: whose suggestions these are comes from the identity
// seam, no request has a user field, a person reads only their own and another person's by id is not found, exactly as a missing one
// is. What a suggestion is about is the suggestion_kinds registry; where it stands is suggestion_states (never a closed list here).
import { z } from "../deps.ts";
import { REGISTRY, registryValue } from "../registry.ts";
import { Iso, Json, uuid } from "./common.ts";

const ID = "5e550000-0000-4000-8000-000000000001";

export const SuggestionSubject = z.object({
  kind: z.string().min(1).openapi({ example: "source", description: "what the subject is: source, private_item (the person's own 'only me' item), claim or topic" }),
  id: z.string().min(1).openapi({ example: "11111111-1111-4111-8111-111111111111" }),
}).openapi("SuggestionSubject");

export const Suggestion = z.object({
  id: uuid(ID, "suggestion id"),
  kind: registryValue(REGISTRY.suggestionKinds, "duplicate_source"),
  key: z.string().openapi({ example: "dup:11111111-1111-4111-8111-111111111111", description: "the scan's stable name for the thing; the ref a dismissal of kind 'suggestion' carries" }),
  state: registryValue(REGISTRY.suggestionStates, "open"),
  subjects: z.array(SuggestionSubject),
  has_private: z.boolean().openapi({ description: "true when a subject is the person's own private material" }),
  preview: Json.openapi({ description: "a short look at the thing: text, title, url, the members of a duplicate group" }),
  dependence: Json.openapi({ description: "what is connected to it, as the caller sees it (the cleanup doors' scoped counts): counts, blocking, severable, total" }),
  evidence: Json.openapi({ description: "what the scan found: the duplicate reason, the claim distance, the failed checks, the re-score and its floor" }),
  first_seen_at: Iso,
  last_seen_at: Iso,
}).openapi("Suggestion");

export const Suggestions = z.object({
  suggestions: z.array(Suggestion),
  total: z.number().int().openapi({ description: "the caller's own open suggestions (of the kind asked for), not only this page" }),
  by_kind: z.record(z.string(), z.number().int()).openapi({ description: "the caller's own open suggestions per kind (a registry key), dismissed ones left out" }),
}).openapi("Suggestions");

export const ScanResult = z.object({
  scanned_at: Iso,
  created: z.record(z.string(), z.number().int()).openapi({ description: "new suggestions this scan proposed, per kind" }),
  kept: z.number().int().openapi({ description: "open suggestions the scan found again (not duplicated)" }),
  resolved: z.number().int().openapi({ description: "suggestions that no longer hold, marked resolved" }),
  watching: z.number().int().openapi({ description: "dead-link candidates under the three-failures rule (not shown yet)" }),
  skipped: z.array(z.string()).openapi({ description: "parts left out and why: gate_unavailable, scorer_unavailable, embedding_unavailable, private_items_unavailable" }),
}).openapi("ScanResult");

const T = "2026-12-05T02:30:00.000Z";
const S1 = "11111111-1111-4111-8111-111111111111";
export const SGX = {
  suggestion: {
    id: ID, kind: "duplicate_source", key: `dup:${S1}`, state: "open",
    subjects: [{ kind: "source", id: S1 }, { kind: "source", id: "22222222-2222-4222-8222-222222222222" }], has_private: false,
    preview: { text: "A page", keeper: S1, why: ["same_address"], total: 2 },
    dependence: { counts: {}, blocking: 0, severable: 0, total: 0 }, evidence: { why: ["same_address"] }, first_seen_at: T, last_seen_at: T,
  },
  suggestions: { suggestions: [] as unknown[], total: 1, by_kind: {} as Record<string, number> },
  scan: { scanned_at: T, created: { duplicate_source: 1 }, kept: 0, resolved: 0, watching: 0, skipped: ["gate_unavailable"] },
};
SGX.suggestions.suggestions.push(SGX.suggestion);
