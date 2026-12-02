// rw-hidden-source-reads (operator decision 2026-11-30): a source that is HIDDEN (suppressed, or cut loose = unlinked)
// or ERASED is hidden from everyone who is not an admin. A non-admin sees that it is hidden or erased and why (its
// state, lifecycle and reason) and nothing else about it: no title, link, domain, excerpt or text. ONE rule decides who
// is an admin (seesHiddenSources) and ONE reduction (the functions below) is applied on READ by every route and tool
// that can serve a source's fields. The stored suppression_context and tombstone rows are unchanged (the reduction is on
// read only).
//
// Who is an admin: decided once, from the identity the seam resolved, in the style of identity/private_view.ts rule D2.
//   * a signed-in user (kind "user") whose token names the admin group and who acts as themselves: yes;
//   * an admin impersonating someone (their subject is the person's, audited): NO - the act-as view is the person's view;
//   * a service (the mcp lane included), an on-behalf caller, a header identity, an anonymous caller: NO;
//   * the single-user default identity (sign-in not configured) is NOT an admin for this read (coordinator decision 2026-12-02): it gets the
//     same hiding as anyone else.
// Fail closed: anything that is not exactly one of the above reads the reduced view.
import type { Identity } from "../../middleware/identity.ts";

export function seesHiddenSources(who: unknown): boolean {
  const w = who as Partial<Identity> | null | undefined;
  if (!w || typeof w !== "object") return false;
  if (w.impersonating) return false;
  if (w.kind === "user") return w.admin === true && !!w.sub && w.actor === w.sub;
  return false;
}

// the lifecycle states whose source is hidden from a non-admin (erased: only its tombstone is left)
const HIDDEN = new Set(["suppressed", "unlinked", "erased"]);
export const isHiddenLifecycle = (l: unknown): boolean => typeof l === "string" && HIDDEN.has(l);
// SQL: the states above, for an expression that holds a lifecycle string
export const HIDDEN_LIFECYCLES_SQL = `('suppressed', 'unlinked', 'erased')`;

// What a non-admin reads of a hidden or erased source: the state and the reason, as a state_detail. `reason` for a
// hidden (suppressed / cut loose) source; reason_type, note for an erased one (the note is the reason's own text).
export function reducedStateDetail(detail: Record<string, unknown> | undefined | null, lifecycle: string | null | undefined): Record<string, unknown> {
  const d = detail ?? {};
  if (lifecycle === "erased") {
    const out: Record<string, unknown> = {};
    if ("reason_type" in d) out.reason_type = d.reason_type;
    if ("note" in d) out.note = d.note;
    if ("reason" in d) out.reason = d.reason;
    return out;
  }
  return "reason" in d ? { reason: d.reason } : {};
}

// the keys of a stored context that name the source (its title, link, text): dropped wherever they are nested
const NAMING = new Set(["title", "url", "excerpt", "content", "text", "domain", "snippet"]);
export function stripNaming<T>(v: T): unknown {
  if (Array.isArray(v)) return v.map(stripNaming);
  if (v && typeof v === "object") {
    const o: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (!NAMING.has(k)) o[k] = stripNaming(x);
    }
    return o;
  }
  return v;
}

// the reduced tombstone: its state, reason and dates stay; the title and link of what was erased are null
export function reduceTombstone<T extends { title?: unknown; url?: unknown }>(t: T): T & { title: null; url: null } {
  return { ...t, title: null, url: null };
}

// the reduced reference answer for a hidden or erased source (state, lifecycle, version, reason: nothing about the source)
export function reduceReference(r: Record<string, unknown> | null): Record<string, unknown> | null {
  if (!r) return r;
  const lifecycle = (r.lifecycle ?? null) as string | null;
  const hidden = isHiddenLifecycle(lifecycle) || (r.state === "erased");
  if (!hidden) return r;
  const out: Record<string, unknown> = { ...r, state_detail: reducedStateDetail(r.state_detail as Record<string, unknown>, lifecycle ?? "erased") };
  out.source = null;
  // the source's own revision count, and the revision the caller asked for, are the source's
  out.version = null;
  out.requested_version = null;
  if (out.tombstone) out.tombstone = reduceTombstone(out.tombstone as { title?: unknown; url?: unknown });
  // a reference RECORD's selectors carry a quote of the hidden source's own text
  if (out.record && typeof out.record === "object") out.record = stripRecord(out.record as Record<string, unknown>);
  return out;
}

// a reference RECORD of a hidden source: its ids stay; its anchor (the quote and position), the revision it was pinned at and the chunk are the source's
function stripRecord(rec: Record<string, unknown>): Record<string, unknown> {
  const o = { ...rec };
  for (const k of ["selectors", "pinned_revision", "chunk_idx"]) if (k in o) o[k] = null;
  return o;
}
