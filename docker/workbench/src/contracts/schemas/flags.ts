// Flag for cleanup (research-workbench redesign, rwr-flags-api): a person flags a source, a claim or a
// reference as wrong, low quality, a duplicate or other, with an optional note and where the flag was made
// from. A flag changes nothing about the flagged item. Every enumerated kind is a registry (flag_reasons,
// flag_item_kinds, flag_from_kinds, flag_states), never a closed list here. No request body has a user field:
// whose flag it is comes from the identity seam, and an unknown field is refused (strict schemas).
import { z } from "../deps.ts";
import { REGISTRY, registryValue } from "../registry.ts";
import { Iso, uuid } from "./common.ts";
import { FX } from "./fixtures.ts";

const FLAG = "f1a90000-0000-4000-8000-000000000001";
// a C0 control character (bar tab, newline, carriage return) or DEL is refused here: a NUL would otherwise reach Postgres (22021)
const CLEAN = (s: string) => !/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(s);
const CLEAN_MSG = { message: "must not contain control characters" };
const NOTE = z.string().max(2000).refine(CLEAN, CLEAN_MSG);

export const FlagFrom = z.object({
  kind: registryValue(REGISTRY.flagFromKinds, "document", "where the flag was made from: a document or a source"),
  ref: z.string().min(1).max(1024).refine(CLEAN, CLEAN_MSG).openapi({ example: "documents/lab-user/notes.md", description: "the document's vault path, or the source's id" }),
}).strict().openapi("FlagFrom");

const FLAG_FIELDS = {
  id: uuid(FLAG, "flag id"),
  item_kind: registryValue(REGISTRY.flagItemKinds, "source"),
  item_id: uuid(FX.sourceActive, "the flagged source / claim / reference id"),
  reason: registryValue(REGISTRY.flagReasons, "low_quality"),
  note: NOTE.openapi({ description: "the flagger's own note; shown only to the flagger and to admins, never on a shared surface" }),
  from: FlagFrom.openapi({ description: "the link back to where the flag was made" }),
  state: registryValue(REGISTRY.flagStates, "open"),
  created_at: Iso,
  updated_at: Iso,
  flagged_by: z.string().nullable().openapi({ description: "who flagged it: set ONLY in an admin's all-flags listing, null for everyone else" }),
};

export const Flag = z.object(FLAG_FIELDS).openapi("Flag");

// rw-flag-once: the answer to a flag. `already_flagged` is false for a flag that was just made (201) and true when the person's own
// open flag on that item was there before (200): the flag that exists, as it is - its reason, note and place are the first one's.
export const FlagCreated = z.object({
  ...FLAG_FIELDS,
  already_flagged: z.boolean().openapi({ description: "true: the caller's own open flag on this item existed before this request and is returned unchanged (HTTP 200); false: a new flag (HTTP 201)" }),
}).openapi("FlagCreated");

export const Flags = z.object({
  flags: z.array(Flag),
  total: z.number().int().openapi({ description: "the caller's own flags (all flags for an admin asking scope=all) that match the filters, not only this page" }),
  next: z.string().nullable().optional().openapi({
    description: "only in a paged read (item_ids or after given): the `after` value for the next page, null on the last page. Absent otherwise.",
  }),
}).openapi("Flags");

export const FlagCreate = z.object({
  item_kind: registryValue(REGISTRY.flagItemKinds, "source"),
  item_id: uuid(FX.sourceActive, "the source / claim / reference id"),
  reason: registryValue(REGISTRY.flagReasons, "low_quality"),
  note: NOTE.optional(),
  from: FlagFrom,
}).strict().openapi("FlagCreate");

export const FlagUpdate = z.object({
  reason: registryValue(REGISTRY.flagReasons, "duplicate").optional(),
  note: NOTE.optional(),
  state: registryValue(REGISTRY.flagStates, "withdrawn").optional(),
}).strict().openapi("FlagUpdate");

const T = "2026-10-17T12:00:00.000Z";
export const FLX = {
  flag: {
    id: FLAG, item_kind: "source", item_id: FX.sourceActive, reason: "low_quality", note: "thin and repeated elsewhere",
    from: { kind: "source", ref: FX.sourceActive }, state: "open", created_at: T, updated_at: T, flagged_by: null,
  },
  flags: { flags: [] as unknown[], total: 1 },
  create: { item_kind: "source", item_id: FX.sourceActive, reason: "low_quality", note: "thin and repeated elsewhere", from: { kind: "source", ref: FX.sourceActive } },
  update: { reason: "duplicate", note: "same text as another source" },
};
FLX.flags.flags.push(FLX.flag);
export const FLX_CREATED = { ...FLX.flag, already_flagged: false };
export const FLX_ALREADY = { ...FLX.flag, already_flagged: true };
