// Saved items (research-workbench redesign, rwr-saved): a person keeps a source, a claim or a reference in a reading list
// or as a favourite. Per user: whose item it is comes from the identity seam, no request body has a user field and an
// unknown field is refused (strict schemas). What can be saved and why are the saved_item_kinds and saved_kinds
// registries, never a closed list here. A saved item stores a REFERENCE only; the `view` is read from the item at the time of
// the request and is shown to its owner alone: a hidden, cut-loose or erased source shows its state and reason, never
// its title or text.
import { z } from "../deps.ts";
import { REGISTRY, registryValue } from "../registry.ts";
import { Iso, uuid } from "./common.ts";
import { FX } from "./fixtures.ts";

const ID = "5a0e0000-0000-4000-8000-000000000001";

export const SavedView = z.object({
  state: z.string().openapi({
    example: "active",
    description: "the item's state now: active | suppressed | unlinked | erased | redaction (sources), active | retracted | superseded " +
      "(claims), or unavailable (not there, or not yours to see: one answer)",
  }),
  reason: z.string().nullable().openapi({ description: "why a source is hidden, cut loose or erased; null otherwise" }),
  title: z.string().nullable().openapi({ description: "the source's title, or the claim's text (cut); null when the item is not active: its words are not shown" }),
  snippet: z.string().nullable().openapi({ description: "a reference's quoted words (cut); null otherwise, and null when its source is not active" }),
  url: z.string().nullable(),
  topics: z.array(z.string()).openapi({ description: "a source's tags, a claim's thread name, a reference's source's tags; [] when none or when the item is not active" }),
  private: z.boolean().openapi({ description: "true for the caller's own private source or private-report claim: only they can see it" }),
}).openapi("SavedView");

export const SavedItem = z.object({
  id: uuid(ID, "saved item id"),
  item_kind: registryValue(REGISTRY.savedItemKinds, "source"),
  item_id: uuid(FX.sourceActive, "the saved source / claim / reference id"),
  kind: registryValue(REGISTRY.savedKinds, "reading"),
  read: z.boolean().openapi({ description: "a reading-list item the person marked read; always false for a favourite" }),
  read_at: Iso.nullable(),
  created_at: Iso,
  view: SavedView,
}).openapi("SavedItem");

export const SavedList = z.object({
  items: z.array(SavedItem),
  total: z.number().int().openapi({ description: "the caller's own saved items of this kind, not only this page" }),
  unread: z.number().int().openapi({ description: "the caller's own reading-list items not yet marked read" }),
}).openapi("SavedList");

export const SavedTopicGroup = z.object({
  topic: z.string().nullable().openapi({ description: "the topic; null is the group of favourites with no topic (or none to show)" }),
  items: z.array(SavedItem),
}).openapi("SavedTopicGroup");

export const SavedByTopic = z.object({
  groups: z.array(SavedTopicGroup),
  total: z.number().int().openapi({ description: "the caller's own favourites, not only these" }),
}).openapi("SavedByTopic");

const CLEAN_ID = z.string().regex(/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/);
export const SavedCreate = z.object({
  item_kind: registryValue(REGISTRY.savedItemKinds, "source"),
  item_id: CLEAN_ID.openapi({ example: FX.sourceActive }),
  kind: registryValue(REGISTRY.savedKinds, "reading"),
}).strict().openapi("SavedCreate");

export const SavedPatch = z.object({
  read: z.boolean().openapi({ description: "true: mark read now; false: back to unread. Only a reading-list item can be marked." }),
}).strict().openapi("SavedPatch");

export const SavedRemoved = z.object({ id: uuid(ID, "the saved item that was taken away") }).openapi("SavedRemoved");

const T = "2026-11-30T12:00:00.000Z";
export const SVX = {
  item: {
    id: ID, item_kind: "source", item_id: FX.sourceActive, kind: "reading", read: false, read_at: null, created_at: T,
    view: { state: "active", reason: null, title: "A source title", snippet: null, url: "https://example.org/a", topics: ["a topic"], private: false },
  },
  list: { items: [] as unknown[], total: 1, unread: 1 },
  byTopic: { groups: [] as unknown[], total: 1 },
  create: { item_kind: "source", item_id: FX.sourceActive, kind: "reading" },
  patch: { read: true },
  removed: { id: ID },
};
SVX.list.items.push(SVX.item);
SVX.byTopic.groups.push({ topic: "a topic", items: [SVX.item] });
