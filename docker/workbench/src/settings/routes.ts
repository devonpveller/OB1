// /workbench/settings - the workspace Settings panel's back end (research-workbench rw-settings-store, plan 08 PD3).
//
//   GET    /                 my settings (the user tier, for the seam's subject only) and whether I am an admin
//   PUT    /:key {value, version?}   set one of mine (a registered, editable USER key; the registry validates)
//   DELETE /:key[?version=N] mine back to the default (the service's env value / code default); N, when sent, must
//                            be the version last read (a stale one is refused 409); the delete is itself a version
//   GET    /admin            admins only: the shared settings (the admin tier = public.contract_settings),
//                            research tuning among them, read-only
//   PUT    /admin/:key {value}   admins only: set a shared one (editable admin keys only)
//   DELETE /admin/:key       admins only: a shared one back to its default
//   GET    /admin/limits     admins only (rwr-settings-defaults): the research limits as named presets in groups, the preset in force
//   PUT    /admin/limits/:group {preset}   admins only: apply one preset (the database writes its keys inside their fixed ranges, logged)
//   DELETE /admin/limits/:group            admins only: the group back to the services' own (env) values
//   GET    /admin/limits/log[?limit=N&before=ID]   admins only: the admin change log (who, what, old value, new value), newest first
//
// Every read and write of the user tier is the caller's subject (the identity seam): there is no route that
// names another owner, so one user's value is never readable or writable by another. A refused write
// changes nothing. The admin decision is the one the global contract store already uses
// (contracts/routes/system.ts settingsAdmin): a signed-in member of WORKSPACE_FORWARD_AUTH_ADMIN_GROUP, or -
// with sign-in not configured, the single-user mode as shipped - the default subject itself
// (WORKSPACE_DEFAULT_SUB); never a service and never another header user.
import { Hono } from "hono";
import type { Context } from "hono";
import type { Db } from "../contracts/db.ts";
import type { RegistryReader } from "../contracts/registry.ts";
import { BadRequest } from "../contracts/logic/scope.ts";
import { NotFound } from "../contracts/repo/lifecycle.ts";
import { settingsAdmin } from "../contracts/routes/system.ts";
import { identityOf, type Identity } from "../middleware/identity.ts";
import * as store from "./store.ts";

export interface SettingsDeps {
  db: Db;
  reg: RegistryReader;
  mountsRoot: string;
}

// a NUL (U+0000) in any string or key of a value
function holdsNul(v: unknown): boolean {
  if (typeof v === "string") return v.includes(String.fromCharCode(0));
  if (Array.isArray(v)) return v.some(holdsNul);
  if (v && typeof v === "object") return Object.entries(v).some(([k, x]) => holdsNul(k) || holdsNul(x));
  return false;
}

// The PUT body: {value, version?}. Returns the parsed body or a message.
export function parseWrite(b: unknown): { value: unknown; version: number | null } | string {
  if (!b || typeof b !== "object" || Array.isArray(b)) return "send {\"value\": ...}";
  const o = b as Record<string, unknown>;
  if (!("value" in o) || o.value === null || o.value === undefined) return "send {\"value\": ...} (DELETE the setting to go back to the default)";
  // round 2 (review D1): a NUL anywhere in the value (a string, a key) is refused here - jsonb cannot hold it (a 500)
  if (holdsNul(o.value)) return "a value cannot hold a NUL character";
  let version: number | null = null;
  if (o.version !== undefined && o.version !== null) {
    if (!Number.isInteger(o.version) || (o.version as number) < 0) return "version must be a whole number";
    // rw-body-size-stall: the stored version is an INT; a larger one overflowed in user_setting_set (a 500)
    if ((o.version as number) > 2147483647) return "version must be a whole number no larger than 2147483647";
    version = o.version as number;
  }
  return { value: o.value, version };
}

// rwr-r3-memory (fix round 1, Case 11): a person's kept search queries are typed, possibly private text. While an admin ACTS AS that person (the seam:
// impersonating, or the actor is not the subject) they are neither READ (the list answers them as never stored: no value, version 0) nor WRITTEN (a write or a
// delete is refused with a fixed "not kept" message that never carries text). The app then starts every box empty and never replays a kept query - a replay would
// put the text into the request line the seam writes to admin_audit.route - and an acting admin's typing never lands in the person's recent chips. The same
// rule the operator set for private chats (act-as refuses them). Only the kept_query type is withheld; every other setting behaves as before.
export const actingAs = (who: Pick<Identity, "sub" | "actor" | "impersonating">) => !!who.impersonating || who.actor !== who.sub;
const KEPT_UNDER_ACT_AS = { error: "kept searches are not kept while acting as another person" };
export function withholdKept<T extends { type: string; key: string }>(rows: T[]): T[] {
  return rows.map((r) => (r.type === "kept_query" ? { ...r, value: null, is_default: true, version: 0, updated_at: null } : r));
}

const KEY_RX = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;

// rwr-settings-subject: the page says WHO it is reading or writing for. A page learns its person from whoami (subject_sub) and then sends
// that same opaque subject id, percent-encoded, in this header; the session that carries the request is judged by the identity seam as
// always (the key gate and the seam run first: the header never names an identity, never grants anything, and a service is refused on
// this path before it gets here). When the header names someone other than the seam's subject (the person changed between the page's
// whoami and this request: a second sign-in in another tab), the request is refused BEFORE any read or write - no key lookup, no row -
// with one fixed body that names nobody (neither the page's person nor the session's) and is never logged. No header: exactly as before.
// Under act-as the seam's subject is the person acted as (whoami answers the same), so the page's subject matches; the actor never does.
export const EXPECT_SUBJECT_HEADER = "x-ob-expect-subject";
export const SUBJECT_CHANGED_STATUS = 412;
export const SUBJECT_CHANGED = { error: "the signed-in person is not the one this page is for: nothing was read or changed", code: "subject_changed" } as const;
const EXPECT_UNUSABLE = { error: "x-ob-expect-subject is not a subject id (send the whoami subject_sub, percent-encoded)" } as const;
// "same" | "other" (a different subject) | "bad" (not a usable value: not percent-decodable, empty, too long, a control character)
export function expectedSubject(raw: string, sub: string): "same" | "other" | "bad" {
  if (raw.length === 0 || raw.length > 1024) return "bad";
  let v: string;
  try { v = decodeURIComponent(raw); } catch { return "bad"; }
  if (v.length === 0 || /[\x00-\x1f\x7f]/.test(v)) return "bad";
  return v === sub ? "same" : "other";
}

export function settingsRouter(deps: SettingsDeps) {
  const r = new Hono();
  r.use("*", async (c, next) => {
    c.header("cache-control", "no-store");
    await next();
  });
  // rwr-settings-subject: every route of this router (the user tier and the admin tier) is judged here, before its handler runs
  r.use("*", async (c, next) => {
    const raw = c.req.header(EXPECT_SUBJECT_HEADER);
    if (raw === undefined) return await next();
    const v = expectedSubject(raw, (await identityOf(c)).sub);
    if (v === "bad") return c.json(EXPECT_UNUSABLE, 400);
    if (v === "other") return c.json(SUBJECT_CHANGED, SUBJECT_CHANGED_STATUS);
    await next();
  });

  const refused = (c: Context, e: unknown) => {
    if (e instanceof store.SettingRefused) return c.json({ error: e.message }, e.status);
    if (e instanceof BadRequest) return c.json({ error: e.message }, 400);
    if (e instanceof NotFound) return c.json({ error: e.message }, 404);
    throw e;
  };
  const known = async (c: Context): Promise<store.KeyRow | Response> => {
    const key = c.req.param("key") ?? "";
    if (!KEY_RX.test(key)) return c.json({ error: "not a setting key" }, 400);
    const k = await store.keyRow(deps.db, key);
    if (!k) return c.json({ error: `${key} is not a setting` }, 404);
    return k;
  };
  const adminOnly = async (c: Context) => {
    const who = await identityOf(c);
    return settingsAdmin(who) ? who : null;
  };
  // An admin key reached through the user door (rwr-settings-shell): an admin is told where to go; anyone else gets exactly
  // what a key that does not exist gets (404), so a non-admin cannot learn which admin keys exist by trying names.
  const notYours = (c: Context, who: Awaited<ReturnType<typeof identityOf>>, k: store.KeyRow, hint: string) =>
    settingsAdmin(who) ? c.json({ error: hint }, 403) : c.json({ error: `${k.key} is not a setting` }, 404);
  const ADMIN_ONLY = { error: "only an admin may read or change the shared settings" };

  // ── the admin research limits: PRESETS inside fixed ranges, never a raw number (rwr-settings-defaults) ──
  // Every one of these answers a non-admin exactly as /admin/<anything> does (403, the same words), so the door teaches nothing.
  const GROUP_RX = /^[a-z][a-z_]{0,40}$/;
  r.get("/admin/limits", async (c) => {
    if (!await adminOnly(c)) return c.json(ADMIN_ONLY, 403);
    return c.json({ groups: await store.limitGroups(deps.db) });
  });
  r.get("/admin/limits/log", async (c) => {
    if (!await adminOnly(c)) return c.json(ADMIN_ONLY, 403);
    const lim = c.req.query("limit"), before = c.req.query("before");
    if ((lim !== undefined && !/^\d{1,3}$/.test(lim)) || (before !== undefined && !/^\d{1,15}$/.test(before))) return c.json({ error: "limit and before are whole numbers" }, 400);
    const n = Math.min(200, Math.max(1, lim === undefined ? 50 : Number(lim)));
    return c.json({ log: await store.limitsLog(deps.db, n, before === undefined ? null : Number(before)) });
  });
  r.put("/admin/limits/:group", async (c) => {
    const who = await adminOnly(c);
    if (!who) return c.json(ADMIN_ONLY, 403);
    const group = c.req.param("group") ?? "";
    if (!GROUP_RX.test(group)) return c.json({ error: `${group.slice(0, 40)} is not a limits group` }, 404);
    const b = await c.req.json().catch(() => null) as Record<string, unknown> | null;
    // the body is {"preset": name} and nothing else: a number, a list of values or any other field is refused (a preset is the only way in)
    if (!b || typeof b !== "object" || Array.isArray(b) || Object.keys(b).some((k) => k !== "preset") || typeof b.preset !== "string" || !GROUP_RX.test(b.preset)) {
      return c.json({ error: "send {\"preset\": the name of a preset}; the limits are chosen from presets, not typed" }, 400);
    }
    try {
      return c.json(await store.applyLimitPreset(deps.db, who.actor, group, b.preset));
    } catch (e) {
      return refused(c, e);
    }
  });
  r.delete("/admin/limits/:group", async (c) => {
    const who = await adminOnly(c);
    if (!who) return c.json(ADMIN_ONLY, 403);
    const group = c.req.param("group") ?? "";
    if (!GROUP_RX.test(group)) return c.json({ error: `${group.slice(0, 40)} is not a limits group` }, 404);
    try {
      return c.json(await store.resetLimitGroup(deps.db, who.actor, group));
    } catch (e) {
      return refused(c, e);
    }
  });

  // ── the admin tier (registered before /:key; a key always holds a '.', so it is never "admin") ──
  r.get("/admin", async (c) => {
    if (!await adminOnly(c)) return c.json(ADMIN_ONLY, 403);
    return c.json({ settings: await store.adminSettings(deps.db, deps.reg, deps.mountsRoot) });
  });
  r.put("/admin/:key", async (c) => {
    const who = await adminOnly(c);
    if (!who) return c.json(ADMIN_ONLY, 403);
    const k = await known(c);
    if (k instanceof Response) return k;
    if (k.tier !== "admin") return c.json({ error: `${k.key} is a user setting: PUT /workbench/settings/${k.key}` }, 400);
    if (!k.editable) return c.json({ error: `${k.key} is read-only here` }, 409);
    const p = parseWrite(await c.req.json().catch(() => null));
    if (typeof p === "string") return c.json({ error: p }, 400);
    try {
      return c.json(await store.setAdminSetting(deps.db, deps.reg, deps.mountsRoot, who.actor, k, p.value));
    } catch (e) {
      return refused(c, e);
    }
  });
  r.delete("/admin/:key", async (c) => {
    const who = await adminOnly(c);
    if (!who) return c.json(ADMIN_ONLY, 403);
    const k = await known(c);
    if (k instanceof Response) return k;
    if (k.tier !== "admin") return c.json({ error: `${k.key} is a user setting` }, 400);
    if (!k.editable) return c.json({ error: `${k.key} is read-only here` }, 409);
    return c.json(await store.clearAdminSetting(deps.db, deps.reg, deps.mountsRoot, who.actor, k));
  });

  // ── the user tier: always the caller's own ───────────────────────────────────────────────────
  r.get("/", async (c) => {
    const who = await identityOf(c);
    const settings = await store.userSettings(deps.db, who.sub);
    return c.json({ admin: settingsAdmin(who), settings: actingAs(who) ? withholdKept(settings) : settings });
  });
  r.put("/:key", async (c) => {
    const who = await identityOf(c);
    const k = await known(c);
    if (k instanceof Response) return k;
    if (k.tier !== "user") return notYours(c, who, k, `${k.key} is a shared setting: only an admin changes it (PUT /workbench/settings/admin/${k.key})`);
    if (!k.editable) return c.json({ error: `${k.key} is read-only here` }, 409);
    if (k.type === "kept_query" && actingAs(who)) return c.json(KEPT_UNDER_ACT_AS, 403);
    const p = parseWrite(await c.req.json().catch(() => null));
    if (typeof p === "string") return c.json({ error: p }, 400);
    try {
      return c.json(await store.setUserSetting(deps.db, who.sub, who.actor, k, p.value, p.version));
    } catch (e) {
      return refused(c, e);
    }
  });
  r.delete("/:key", async (c) => {
    const who = await identityOf(c);
    const k = await known(c);
    if (k instanceof Response) return k;
    if (k.tier !== "user") return notYours(c, who, k, `${k.key} is a shared setting: only an admin changes it`);
    if (k.type === "kept_query" && actingAs(who)) return c.json(KEPT_UNDER_ACT_AS, 403);
    // ?version=N: the version the caller last read; a stale one is refused (409) and nothing is deleted
    const v = c.req.query("version");
    if (v !== undefined && !/^\d{1,9}$/.test(v)) return c.json({ error: "version must be a whole number" }, 400);
    try {
      return c.json(await store.clearUserSetting(deps.db, who.sub, k, v === undefined ? null : Number(v)));
    } catch (e) {
      return refused(c, e);
    }
  });
  return r;
}
