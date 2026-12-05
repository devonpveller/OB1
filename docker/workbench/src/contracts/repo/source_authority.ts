// rw-hidden-source-reads (operator decision 2026-12-02, D3 + D4): WHO MAY ACT on a source (hide, restore, cut loose = sever, erase).
//
// The operator's rule: all sources are shared knowledge unless a user owns them.
//   * a source a user OWNS (a private, unshared one) is its owner's to hide, restore, cut loose and erase; an admin overrides;
//   * a SHARED source follows the shared rules - whoever hid it has no more authority over it than anyone else. Today those rules are:
//     restore is an admin's (L7); hide, sever and erase keep their existing permissions (any caller of the route, as before);
//   * an admin (a signed-in admin acting as themselves) may always;
//   * D4, sign-in off: the single-user default subject is the owner and admin of the install, so it may restore (the 400-A4 rule,
//     settingsAdmin in routes/system.ts). Reads stay masked: this does NOT make the default identity an admin for seesHiddenSources.
//
// How ownership is recorded today (findings, "D3 ownership"): public.sources holds SHARED rows only - a DB trigger refuses a personal
// source there (init-inlet-stamp.sql, "sources: a shared source may never be personal"). A user's own sources live in other stores:
// a refinery's HELD source (public.held_sources; its owner is its idea's owner_sub, public.ideas) and the inlet-private sources
// (public.inlet_private_sources, owner-only functions of slots 440/520). The lifecycle (suppress / sever / erase / restore) is written
// over public.sources only, so an owned source reaches none of those four acts today; this helper still decides it, so that rule is one
// function, used by every door, and an owned source is never acted on by anyone else.
import type { Db } from "../db.ts";
import { type Identity, identityConfig } from "../../middleware/identity.ts";
import { seesHiddenSources } from "../logic/hidden.ts";
import { settingsAdmin } from "../routes/system.ts";

export type SourceAct = "hide" | "restore" | "sever" | "erase";

/** the subject that owns this source, or null when it is shared (a row of public.sources, or no such source) */
export async function sourceOwner(db: Db, id: string): Promise<string | null> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return null;
  const r = await db.query<{ owner_sub: string | null }>(
    `SELECT i.owner_sub FROM public.held_sources h JOIN public.ideas i ON i.id = h.refinery_id WHERE h.id = $1::uuid`, [id],
  );
  return r.length ? (r[0].owner_sub ?? "") : null;
}

/** D4: the install's one person when sign-in is off (the existing 400-A4 single-user rule), never an impersonation */
export function singleUserOwner(who: Identity, cfg = identityConfig()): boolean {
  return who.kind === "default" && !who.impersonating && settingsAdmin(who, cfg);
}

export async function maySourceAct(db: Db, who: Identity, id: string, act: SourceAct, cfg = identityConfig()): Promise<boolean> {
  if (seesHiddenSources(who)) return true; // an admin overrides everything
  const owner = await sourceOwner(db, id);
  if (owner !== null) {
    // kept for the future: NO owned source reaches this branch today (the lifecycle routes act on public.sources, which holds shared rows only)
    // an owned source: its owner, acting as themselves
    return owner !== "" && (["user", "header", "default"] as (string | undefined)[]).includes(who.kind) && !who.impersonating && who.actor === who.sub && who.sub === owner;
  }
  if (act === "restore") return singleUserOwner(who, cfg);
  return true; // hide, sever and erase of a shared source keep their existing permissions
}
