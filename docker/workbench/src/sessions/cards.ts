// Running-session cards (research-workbench P4b, rw-p4b-sessions): the pure half. Every research job,
// whatever started it, is ONE card of ONE shape (D17): its origin badge, a link back to its inlet where
// the job carries a reference to one, its phase, the artifact it is on, what it is waiting on, where an
// interjection would land (the next steering point), its branch tree with open and closed branches, and
// whether the viewer may steer or cancel it from the card.
//
// Privacy (07-MULTI-USER): the repository decides `foreign` in SQL (documents/ownership.ts FOREIGN_JOB)
// and hands this module a row whose private fields are already empty for anyone but the owner - the
// original prompt (query), the inlet reference, the refinery, the branch texts, the step ids and the
// per-source events. This module never re-derives ownership from a field it was not given.
//
// Authority (operator 2026-10-30, option "Admins"): a user's job is its owner's; a job a SERVICE owns
// (service:<caller>, e.g. Mattermost / agent-org) an admin's too; a job with no recorded owner the
// default subject's (rw-identity round 3). The research service enforces the same rule (viewer.ts
// MAY_ACT_SQL); the card only hides what would be refused.

export interface InletRef {
  kind?: string;
  id?: string;
}

export interface BranchRow {
  id: string;
  parent_job_id: string | null;
  branch_kind: string;
  rooted_step_id: string | null;
  status: string;
  query: string;
  created_at: string;
}

export interface EventRow {
  id: number | string;
  job_id: string;
  step_id: string | null;
  type: string;
  kind: string;
  payload: Record<string, unknown> | null;
  trail: Record<string, unknown> | null;
  created_at: string;
}

export interface CardInput {
  id: string;
  status: string;
  origin: string;
  caller: string | null;
  inlet_ref: InletRef | null;
  refinery_id: string | null;
  query: string;
  progress: Record<string, unknown> | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  queue_position: number | null;
  foreign: boolean;
  // the job came from an idea (inlet kind idea): not private - it decides the badge for every viewer
  idea_inlet?: boolean;
  can_act: boolean;
  // rwr-shell-nav: the viewer is the OWNER of the root session (not an admin acting on a service session)
  mine: boolean;
  // round 2: the branch ids of the viewer's own steers - their text stays theirs
  own_steers?: ReadonlySet<string>;
  branches: BranchRow[];
  events: EventRow[];
}

export type Link =
  | { kind: "external"; href: string }
  | { kind: "panel"; panel: string; params: Record<string, string> };

const OPEN = new Set(["queued", "running"]);
export const isOpen = (status: string) => OPEN.has(status);

// ── the origin badge ───────────────────────────────────────────────────────────────────────────
const LABELS: Record<string, string> = {
  workspace: "Workspace", owui: "Open WebUI", mattermost: "Mattermost", notebook: "Notebook", manual: "Manual",
  idea_refinery: "Idea Refinery",
};
// An Idea Refinery job rides the agent key (origin mattermost) until the refinery is rebuilt into the
// front end (D17, settled 2026-09-25); its inlet reference names the idea - that is its badge.
export function badgeOf(origin: string, inlet: InletRef | null): { key: string; label: string } {
  const key = inlet?.kind === "idea" ? "idea_refinery" : (origin || "manual");
  return { key, label: LABELS[key] ?? key };
}

// ── the link back to the inlet (operator 2026-10-30, option "Badge now, links later") ───────────
// OWUI: the chat, under WORKSPACE_OWUI_BASE_URL (shipped blank = no link). Workspace: the document or
// the refinery room. Idea Refinery: the idea's refinery room (its ideas-panel entry lands with P8a).
// Manual: its own session. Mattermost: the thread's permalink when the caller recorded one (rw-p8a3-room);
// otherwise, and notebook: the badge only - agent-org sends no thread
// permalink and the digest no run id today, and no link is invented for a reference that is absent.
export function linkOf(origin: string, inlet: InletRef | null, sessionId: string, owui: string): Link | null {
  const kind = inlet?.kind ?? "";
  const id = typeof inlet?.id === "string" ? inlet.id : "";
  if (kind === "chat_id" && id) return owui ? { kind: "external", href: `${owui.replace(/\/+$/, "")}/c/${encodeURIComponent(id)}` } : null;
  if (kind === "document" && id) return { kind: "panel", panel: "document", params: { path: id } };
  if ((kind === "refinery" || kind === "idea") && id) return { kind: "panel", panel: "refinery", params: { idea_id: id, focus: "room" } };
  // rw-p8a3-room (D2 / D17 item 3): a session started from a Mattermost thread links back to the thread -
  // the inlet's permalink as the caller recorded it (inlet_ref {kind: mattermost_permalink, id: <url>}),
  // http(s) only, no credentials in it. The room in the workspace is the record; the thread is never read
  // or written from here.
  if (kind === "mattermost_permalink" && id) {
    const href = permalink(id);
    if (href) return { kind: "external", href };
  }
  if (origin === "manual") return { kind: "panel", panel: "sessions", params: { session: sessionId } };
  return null;
}

// A Mattermost permalink as a link: an absolute http(s) URL with no user or password; else none.
export function permalink(raw: string): string | null {
  try {
    const u = new URL(raw);
    if ((u.protocol !== "http:" && u.protocol !== "https:") || u.username || u.password) return null;
    return u.href;
  } catch {
    return null;
  }
}

// WORKSPACE_OWUI_BASE_URL, an http(s) URL without its trailing slash, or "" (no link).
export function owuiBase(env = (k: string) => Deno.env.get(k)): string {
  const raw = (env("WORKSPACE_OWUI_BASE_URL") ?? "").trim();
  if (!raw) return "";
  try {
    const u = new URL(raw);
    if (u.protocol !== "http:" && u.protocol !== "https:") return "";
    return raw.replace(/\/+$/, "");
  } catch {
    return "";
  }
}

// ── what the session is waiting on ─────────────────────────────────────────────────────────────
export function waitingOn(status: string, phase: string, openBranches: number, queuePos: number | null): { kind: string; detail: string } {
  if (status === "queued") return { kind: "queue", detail: queuePos ? `position ${queuePos}` : "the queue" };
  if (phase === "model_down") return { kind: "model", detail: "the model is unreachable; the job waits for it" };
  if (openBranches > 0) return { kind: "branches", detail: `${openBranches} open branch${openBranches === 1 ? "" : "es"}` };
  if (status === "running") return { kind: "stage", detail: phase || "running" };
  return { kind: "nothing", detail: status };
}

// ── where an interjection lands: the job's latest STEERING stage (P4a STAGE_KINDS) ─────────────
// A due-process stage (recall, screening, fetching, judging, filing) is never a steering point.
// Only a viewer who may act gets the step id (rw-identity round 5: step ids serve the owner's steering).
export function nextSteeringPoint(jobId: string, events: EventRow[], canAct: boolean): { step_id: string | null; phase: string } | null {
  // (another user's events arrive without step ids: the point is still shown, by its phase)
  const st = events.filter((e) => e.job_id === jobId && e.type === "stage" && e.kind === "steering");
  const last = st[st.length - 1];
  if (!last) return null;
  return { step_id: canAct ? last.step_id : null, phase: String(last.payload?.phase ?? "") };
}

// ── the branch tree ────────────────────────────────────────────────────────────────────────────
// A steer branch's question IS the steer's text - the words a person typed (07-MULTI-USER: original
// prompts are private). Round 2 (operator 2026-10-31): it is shown to who may act on the session (its
// owner; a service's session: the admins) and to the steer's own actor (ownSteers: the viewer's branch
// ids), never to every user. Any other branch's question is the session's, shared unless foreign.
export function treeOf(rows: BranchRow[], foreign: boolean, canAct: boolean, ownSteers: ReadonlySet<string> = new Set()) {
  return rows.map((b) => ({
    id: b.id,
    parent_job_id: b.parent_job_id,
    branch_kind: b.branch_kind,
    status: b.status,
    open: isOpen(b.status),
    // a steer's branch that has not started yet: what the card shows the moment a steer is accepted
    pending: b.branch_kind !== "root" && b.status === "queued",
    rooted_step_id: canAct ? b.rooted_step_id : null,
    query: foreign || (b.branch_kind === "steer" && !canAct && !ownSteers.has(b.id)) ? "" : b.query,
    created_at: b.created_at,
  }));
}

// ── what the events of a session carry for one viewer (round 2: the stream = the card) ─────────
// "none": one who may act - everything. "nonactor": shared research, yet a viewer who may not act gets
// no step id (rw-identity round 5: step ids serve only who may steer) and no steer text but their own
// (ownSteers: the viewer's steer ids). "foreign": another user's session - stage phases only (round 4).
export type EventView = "none" | "nonactor" | "foreign";
const STEP_FREE = (p: Record<string, unknown> | null, keep: string[]) =>
  p ? Object.fromEntries(Object.entries(p).filter(([k]) => keep.includes(k))) : p;
export function redactEvents(rows: EventRow[], view: EventView, ownSteers: ReadonlySet<string>): EventRow[] {
  if (view === "none") return rows;
  if (view === "foreign") {
    return rows.filter((e) => e.type === "stage").map((e) => ({ ...e, step_id: null, trail: null, payload: { phase: e.payload?.phase ?? null } }));
  }
  return rows.map((e) => {
    const own = typeof e.payload?.steer_id === "string" && ownSteers.has(e.payload.steer_id as string);
    let payload = e.payload;
    if (e.type === "human_steer") payload = own ? STEP_FREE(e.payload, ["steer_id", "child_job_id", "text"]) : STEP_FREE(e.payload, ["steer_id", "child_job_id"]);
    else if (e.type === "branch_open" || e.type === "branch_close") payload = STEP_FREE(e.payload, ["steer_id", "steer_kind", "parent_job_id"]);
    else if (payload && "step_id" in payload) payload = STEP_FREE(payload, Object.keys(payload).filter((k) => k !== "step_id"));
    return { ...e, step_id: null, payload };
  });
}

// ── authority ──────────────────────────────────────────────────────────────────────────────────
// owner: the root's research_prompts.owner_sub (null = no recorded owner); ownerless: who owns those.
// rw-research-run-steer: `started` = run_started_by (slot 999 provisional, the ONE owner read of a Start-dialog run, shared
// with the research service's MAY_ACT_SQL): a started run has no prompt row, and its owner is the person who started it -
// never the default subject, never an admin. 'none' (no started record) is the rule as it was.
export type Started = "mine" | "other" | "none";
export function mayActOn(owner: string | null, who: { sub: string }, ownerless: string | null, admin: boolean, started: Started = "none"): boolean {
  if (owner === null) return started !== "none" ? started === "mine" : ownerless !== null && ownerless === who.sub;
  if (owner === who.sub) return true;
  return admin && owner.startsWith("service:");
}

// The admin group from the signed-in token, re-read on every request (rw-identity); never while
// impersonating (the admin then acts as that user). In single-user mode (no sign-in configured) the
// default subject counts as admin (operator 2026-10-30).
export function adminOf(
  who: { sub: string; admin?: boolean; impersonating?: unknown },
  cfg: { signIn?: boolean; defaultSub: string },
): boolean {
  if (cfg.signIn) return !!who.admin && !who.impersonating;
  return who.sub === cfg.defaultSub;
}

// rwr-shell-nav: the viewer OWNS the session: the root's recorded owner is the viewer, or it has none and
// the viewer is the ownerless owner (the default subject). Unlike mayActOn, an admin never "owns" a service's.
export const ownsSession = (owner: string | null, who: { sub: string }, ownerless: string | null, started: Started = "none"): boolean =>
  owner === null ? (started !== "none" ? started === "mine" : ownerless !== null && ownerless === who.sub) : owner === who.sub;

// ── the card ───────────────────────────────────────────────────────────────────────────────────
export const CARD_KEYS = [
  "id", "status", "state", "origin", "badge", "link", "caller", "query", "phase", "current_artifact", "waiting_on",
  "next_steering_point", "tree", "can_act", "mine", "created_at", "started_at", "finished_at",
] as const;

export function currentArtifact(jobId: string, events: EventRow[], phase: string): { kind: string; label: string } {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (e.type === "source" && typeof e.payload?.url === "string") return { kind: "source", label: e.payload.url };
    if (e.type === "stage" && e.job_id === jobId) break;
  }
  return { kind: "stage", label: phase };
}

// The contract has no unions (schemas/common.ts rule 1): a link is one flat shape on the wire.
export function flatLink(l: Link | null) {
  if (!l) return null;
  return l.kind === "external"
    ? { kind: l.kind, href: l.href, panel: null, params: {} as Record<string, string> }
    : { kind: l.kind, href: null, panel: l.panel, params: l.params };
}

export function cardOf(r: CardInput, owui: string) {
  const phase = String(r.progress?.phase ?? r.status);
  const tree = treeOf(r.branches, r.foreign, r.can_act, r.own_steers);
  const openChildren = tree.filter((b) => b.id !== r.id && b.open).length;
  return {
    id: r.id,
    status: r.status,
    state: isOpen(r.status) || openChildren > 0 ? "loading" : "current",
    origin: r.origin,
    badge: badgeOf(r.origin, r.idea_inlet ? { kind: "idea" } : r.inlet_ref),
    link: flatLink(linkOf(r.origin, r.foreign ? null : r.inlet_ref, r.id, owui)),
    caller: r.caller,
    query: r.foreign ? "" : r.query,
    phase,
    current_artifact: currentArtifact(r.id, r.events, phase),
    waiting_on: waitingOn(r.status, phase, openChildren, r.queue_position),
    // a cancelled or failed line is not steered (P4a STEERABLE): its card offers no steering point
    next_steering_point: r.status === "cancelled" || r.status === "error" ? null : nextSteeringPoint(r.id, r.events, r.can_act),
    tree,
    can_act: r.can_act,
    mine: r.mine,
    created_at: r.created_at,
    started_at: r.started_at,
    finished_at: r.finished_at,
  };
}
export type Card = ReturnType<typeof cardOf>;
