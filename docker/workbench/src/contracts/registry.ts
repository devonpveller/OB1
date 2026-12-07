// Expansion by registration (D18). Every enumerated kind the contract exposes is a REGISTRY:
// declared, versioned rows in contract_registry_entries (content_types keeps its own table),
// never a closed list in a schema. Schemas therefore type these fields as plain strings with an
// `x-registry` annotation naming the registry; values are checked against the registry at
// runtime, on the write paths, so a new entry needs an INSERT and no schema change.
import { z } from "./deps.ts";
import type { Db } from "./db.ts";

// The registries the contract's schemas reference. The list exists so the generator can check
// that every x-registry annotation names a registry the migration declares (a typo would
// otherwise be an unvalidated free-text field).
export const REGISTRY = {
  recordStates: "record_states",
  sourceStates: "source_states",
  pageClasses: "page_classes",
  notificationClasses: "notification_classes",
  sourceFamilies: "source_families",
  origins: "origins",
  learningRecordFidelities: "learning_record_fidelities",
  contentTypes: "content_types",
  erasureReasons: "erasure_reasons",
  erasers: "erasers",
  dependenceKinds: "dependence_kinds",
  claimEdgeTypes: "claim_edge_types",
  userSourceStatuses: "user_source_statuses",
  admissionPaths: "admission_paths",
  admissionOutcomes: "admission_outcomes",
  jobKinds: "job_kinds",
  jobStates: "job_states",
  nodeKinds: "node_kinds",
  graphLinkKinds: "graph_link_kinds",
  refineryOrigins: "refinery_origins",
  refineryMemberKinds: "refinery_member_kinds",
  ideaStates: "idea_states",
  credibilityTerms: "credibility_terms",
  claimKinds: "claim_kinds",
  // research-workbench P3a (init-research-credibility.sql), referenced by the P8a-1 trail
  admissionTrailKinds: "admission_trail_kinds",
  trailEventKinds: "trail_event_kinds",
  timelineEventKinds: "timeline_event_kinds",
  settings: "settings",
  implementationStates: "implementation_states",
  // research-workbench P2a (init-references.sql): the reference record
  referenceScopes: "reference_scopes",
  referenceProvenances: "reference_provenances",
  referenceStates: "reference_states",
  referenceSelectorKinds: "reference_selector_kinds",
  referenceHolderKinds: "reference_holder_kinds",
  referenceOrigins: "reference_origins",
  referenceAnchorOutcomes: "reference_anchor_outcomes",
  // rwr-flags-api (init-flags.sql, slot 500): flag for cleanup
  flagReasons: "flag_reasons",
  flagItemKinds: "flag_item_kinds",
  flagFromKinds: "flag_from_kinds",
  flagStates: "flag_states",
  // rwr-doc-gaps-api (init-document-gaps.sql, slot 650): document gaps
  gapOrigins: "gap_origins",
  gapStates: "gap_states",
  // rwr-cleanup (init-cleanup-dismissals.sql, slot 710): what a person can tell Cleanup not to show again
  dismissalKinds: "dismissal_kinds",
  // rwr-cleanup-scan (init-cleanup-suggestions.sql, slot 802): what the cleanup scan proposes, and where a suggestion stands
  suggestionKinds: "suggestion_kinds",
  suggestionStates: "suggestion_states",
  // rwr-saved (init-saved-items.sql, slot 791): the reading list and favourites
  savedKinds: "saved_kinds",
  savedItemKinds: "saved_item_kinds",
  // rwr-attention-api (init-attention.sql, slot 792): what attention tracking counts, and a person's switch
  attentionKinds: "attention_kinds",
  attentionStates: "attention_states",
  // rwr-data-export (init-data-export.sql, slot 793): what an export holds and what it is made of
  dataExportScopes: "data_export_scopes",
  dataExportFormats: "data_export_formats",
  // rwr-cast-edit-api (init-cast.sql, slot 560): the cast model's new fields
  podcastFormatKinds: "podcast_format_kinds",
  podcastFormatUses: "podcast_format_uses",
  podcastPromptModes: "podcast_prompt_modes",
  podcastGroundingKinds: "podcast_grounding_kinds",
} as const;
export type RegistryName = typeof REGISTRY[keyof typeof REGISTRY];

// A registry-valued field: an open string, annotated. NEVER z.enum - see the file header.
export function registryValue(name: RegistryName, example: string, description?: string) {
  return z.string().min(1).openapi({
    "x-registry": name,
    example,
    description: description ?? `A key of the \`${name}\` registry (GET /workbench/contract/registries/${name}).`,
  } as Record<string, unknown>);
}

export interface RegistryEntry {
  registry: string;
  key: string;
  version: number;
  label: string;
  definition: Record<string, unknown>;
  retired_at: string | null;
  superseded_by: string | null;
}

// Runtime reader over contract_registry_view, cached briefly: registries change by migration
// or by an operator INSERT, never per request.
export class RegistryReader {
  #cache: { at: number; rows: RegistryEntry[] } | null = null;
  constructor(private db: Db, private ttlMs = 30_000) {}

  async all(): Promise<RegistryEntry[]> {
    const now = Date.now();
    if (this.#cache && now - this.#cache.at < this.ttlMs) return this.#cache.rows;
    const rows = await this.db.query<RegistryEntry>(
      `SELECT registry, key, version, label, definition, retired_at, superseded_by
         FROM public.contract_registry_view ORDER BY registry, key`,
    );
    this.#cache = { at: now, rows };
    return rows;
  }

  invalidate(): void {
    this.#cache = null;
  }

  async entries(registry: string): Promise<RegistryEntry[]> {
    return (await this.all()).filter((e) => e.registry === registry);
  }

  async entry(registry: string, key: string): Promise<RegistryEntry | undefined> {
    return (await this.all()).find((e) => e.registry === registry && e.key === key);
  }

  // A key a write may use: registered and NOT retired. A retired entry "stays readable, never
  // reused" (init-research-contract.sql): entry() still returns it for reads, but every door that
  // validates a value through has() / requireRegistered() refuses it (rw-p0b-purge-door attempt 2,
  // tester finding F2: a retired erasure reason was accepted by the purge and the erase doors).
  async has(registry: string, key: string): Promise<boolean> {
    const e = await this.entry(registry, key);
    return e !== undefined && !e.retired_at;
  }

  // The retirement time of a registered key, or null (active, or not registered at all).
  async retiredAt(registry: string, key: string): Promise<string | null> {
    return (await this.entry(registry, key))?.retired_at ?? null;
  }

  // A definition field, or the fallback when the entry or the field is absent.
  async definitionOf<T>(registry: string, key: string, field: string, fallback: T): Promise<T> {
    const e = await this.entry(registry, key);
    const v = e?.definition?.[field];
    return v === undefined ? fallback : v as T;
  }
}

export class UnregisteredValue extends Error {
  constructor(public registry: string, public value: string) {
    super(`'${value}' is not a key of the ${registry} registry`);
  }
}

export async function requireRegistered(reg: RegistryReader, registry: RegistryName, value: string) {
  if (!(await reg.has(registry, value))) throw new UnregisteredValue(registry, value);
}
