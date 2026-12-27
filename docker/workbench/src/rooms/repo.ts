// The room store's SQL half (rw-p8a3-room; tables in init-rooms.sql, slot 340). Every read and write is
// decided for the request's subject (subject_sub) where it is read: a room is the caller's when its
// owner_sub is the caller's subject, and anything else - another user's room, a room id that does not
// exist - is the same 404 (never an existence oracle). The subject a room is ABOUT:
//   idea     the caller's own idea (refinery) only: another user's idea is 404, like the idea routes
//   session  any research session (sessions are shared knowledge); each user keeps their own room on it,
//            and the session's private fields (its inlet) are read through the session card, which
//            answers them to the session's owner only (sessions/repo.ts card())
//   document / library / choice / source (rwr-chat-subjects-api, slot 800): src/rooms/subjects.ts - each is checked for the
//            caller there, and a refusal is the one "no such <kind>" 404 whatever the cause (never an existence oracle)
import type { Db } from "../contracts/db.ts";
import type { Identity } from "../middleware/identity.ts";
import { DOSSIER_BODY, OR_PRIVATE_WHILE_ACTING, PRIVATE_REPORT_WITHHELD, PRIVATE_RUN_OF_OTHER, SHARED_RUN } from "../documents/ownership.ts";
import type { ContextPassage } from "./chat.ts";
import { actingAsAnother, checkSubject, LIBRARY_ID, NEW_KINDS, SUBJECT_KINDS, SubjectRefused, type SubjectKind } from "./subjects.ts";

export class RoomError extends Error {
  constructor(readonly status: 400 | 404 | 409, msg: string) { super(msg); }
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MAX_QUESTION = 4000;
export const MAX_SCOPE = 200;
export const HISTORY_TURNS = 8;

export interface RoomRow {
  id: string;
  subject_kind: SubjectKind;
  subject_id: string;
  scope_enabled: boolean;
  scope_sources: string[];
  draft: string;
  draft_updated_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface EntryRow {
  id: string;
  seq: number;
  kind: "user" | "assistant" | "dossier";
  body: string;
  context: { source_id: string; chunk: number; held: boolean; kind?: string; private?: boolean }[];
  meta: Record<string, unknown>;
  created_at: string;
  mine: boolean;
}

const ROOM_COLS = `r.id::text AS id, r.subject_kind, r.subject_id::text AS subject_id, r.scope_enabled,
  ARRAY(SELECT x::text FROM unnest(r.scope_sources) x) AS scope_sources, r.draft, r.draft_updated_at, r.created_at, r.updated_at`;

export function parseSubject(b: Record<string, unknown>): { kind: SubjectKind; id: string } {
  const kind = b.subject_kind;
  const id = typeof b.subject_id === "string" ? b.subject_id.trim() : "";
  if (typeof kind !== "string" || !(SUBJECT_KINDS as readonly string[]).includes(kind)) {
    throw new RoomError(400, "subject_kind is idea, session, document, library, choice or source");
  }
  // the library is one room per person: its subject is the nil uuid whatever the request says
  if (kind === "library") return { kind, id: LIBRARY_ID };
  if (!UUID_RE.test(id)) throw new RoomError(400, "subject_id is a uuid");
  return { kind: kind as SubjectKind, id: id.toLowerCase() };
}

// Kinds whose chat scope the person may set (a source list). A document, a choice and a source fix what the chat reads.
export const SCOPE_KINDS: readonly SubjectKind[] = ["idea", "session", "library"];

export function parseScope(b: Record<string, unknown>): { enabled: boolean; sources: string[] } {
  if (typeof b.enabled !== "boolean") throw new RoomError(400, "enabled is true (only the listed sources) or false (the whole knowledge database)");
  const raw = b.sources ?? [];
  if (!Array.isArray(raw)) throw new RoomError(400, "sources is a list of source ids");
  if (raw.length > MAX_SCOPE) throw new RoomError(400, `at most ${MAX_SCOPE} sources in a chat scope`);
  const out: string[] = [];
  for (const s of raw) {
    if (typeof s !== "string" || !UUID_RE.test(s)) throw new RoomError(400, "every source in a chat scope is a source id");
    if (!out.includes(s.toLowerCase())) out.push(s.toLowerCase());
  }
  return { enabled: b.enabled, sources: out };
}

export function parseQuestion(b: Record<string, unknown>): string {
  const t = typeof b.text === "string" ? b.text.trim() : "";
  if (!t) throw new RoomError(400, "text is the question");
  if (t.length > MAX_QUESTION) throw new RoomError(400, `a question is at most ${MAX_QUESTION} characters`);
  return t;
}

// The caller's room on a subject, created on first ask. 201 when it was made now.
export async function openRoom(db: Db, subject: { kind: SubjectKind; id: string }, who: Identity): Promise<{ room: RoomRow; created: boolean }> {
  if ((NEW_KINDS as readonly string[]).includes(subject.kind)) {
    try {
      await checkSubject(db, subject.kind as "document" | "library" | "choice" | "source", subject.id, who);
    } catch (e) {
      if (e instanceof SubjectRefused) throw new RoomError(404, e.message);
      throw e;
    }
  } else if (subject.kind === "idea") {
    const own = await db.query<{ id: string }>(`SELECT id::text FROM public.ideas WHERE id = $1::uuid AND owner_sub = $2`, [subject.id, who.sub]);
    if (!own.length) throw new RoomError(404, "no such idea");
  } else {
    const job = await db.query<{ id: string }>(`SELECT j.id::text FROM public.research_jobs j WHERE j.id = $1::uuid AND NOT (${PRIVATE_RUN_OF_OTHER("j", "$2", "$3")}${OR_PRIVATE_WHILE_ACTING("j", who)})`, [subject.id, who.sub, who.key]);
    if (!job.length) throw new RoomError(404, "no such session");
  }
  const made = await db.query<{ id: string }>(
    `INSERT INTO public.workspace_rooms (owner_sub, actor_sub, subject_kind, subject_id) VALUES ($1, $2, $3, $4::uuid)
     ON CONFLICT DO NOTHING RETURNING id::text AS id`,
    [who.sub, who.actor, subject.kind, subject.id],
  );
  const rows = await db.query<RoomRow>(
    `SELECT ${ROOM_COLS} FROM public.workspace_rooms r WHERE r.owner_sub = $1 AND r.subject_kind = $2 AND r.subject_id = $3::uuid`,
    [who.sub, subject.kind, subject.id],
  );
  // an idea's room belongs to the idea's owner: it is this caller's (checked above)
  if (!rows.length) throw new RoomError(409, "the room could not be opened");
  return { room: rows[0], created: made.length > 0 };
}

// rwr-chat-actas-refuse (operator 2026-12-06): while the caller acts as another person, a document or choice room is not theirs to see.
// rw-own-runs-complete: and so is the room on a run whose report is private (its chat was answered about that run), or on a run that
// can't be found. The clause is in every read of a room or its transcript (by id, the list, the entries, the history, the write lock)
// so the room is unreachable as one thing; the refusal is the one a room that does not exist gets. $n is the "acting as another
// person" flag.
export const NOT_PRIVATE_WHEN_ACTING = (n: number) =>
  `($${n}::boolean = false OR r.subject_kind NOT IN ('document', 'choice'))
     AND ($${n}::boolean = false OR r.subject_kind <> 'session' OR ${SHARED_RUN("r.subject_id::text")})`;

export async function roomOf(db: Db, id: string, who: Identity): Promise<RoomRow> {
  if (!UUID_RE.test(id)) throw new RoomError(404, "no such room");
  const rows = await db.query<RoomRow>(
    `SELECT ${ROOM_COLS} FROM public.workspace_rooms r WHERE r.id = $1::uuid AND r.owner_sub = $2 AND ${NOT_PRIVATE_WHEN_ACTING(3)}`,
    [id, who.sub, actingAsAnother(who)],
  );
  if (!rows.length) throw new RoomError(404, "no such room");
  return rows[0];
}

export async function listRooms(db: Db, who: Identity, limit = 100): Promise<RoomRow[]> {
  return await db.query<RoomRow>(
    `SELECT ${ROOM_COLS} FROM public.workspace_rooms r WHERE r.owner_sub = $1 AND ${NOT_PRIVATE_WHEN_ACTING(3)} ORDER BY r.updated_at DESC LIMIT $2`,
    [who.sub, Math.max(1, Math.min(limit, 500)), actingAsAnother(who)],
  );
}

export async function entries(db: Db, roomId: string, who: Identity, limit = 500): Promise<EntryRow[]> {
  const rows = await db.query<EntryRow>(
    `SELECT e.id::text AS id, e.seq, e.kind, ${DOSSIER_BODY("e", 5, 6)} AS body, e.context,
            CASE WHEN $5::boolean AND e.meta ->> 'job_id' IS NOT NULL AND NOT ${SHARED_RUN("e.meta ->> 'job_id'")}
                 THEN e.meta - 'job_id' ELSE e.meta END AS meta, e.created_at, (e.actor_sub = $3) AS mine
       FROM public.workspace_room_entries e JOIN public.workspace_rooms r ON r.id = e.room_id
      WHERE e.room_id = $1::uuid AND r.owner_sub = $2 AND ${NOT_PRIVATE_WHEN_ACTING(5)}
      ORDER BY e.seq DESC LIMIT $4`,
    [roomId, who.sub, who.actor, Math.max(1, Math.min(limit, 2000)), actingAsAnother(who), PRIVATE_REPORT_WITHHELD],
  );
  return rows.reverse().map((r) => ({ ...r, seq: Number(r.seq) }));
}

// The last turns of the chat, oldest first (dossiers are not chat turns).
export async function history(db: Db, roomId: string, who: Identity): Promise<{ role: "user" | "assistant"; content: string }[]> {
  const rows = await db.query<{ kind: "user" | "assistant"; body: string }>(
    `SELECT e.kind, e.body FROM public.workspace_room_entries e JOIN public.workspace_rooms r ON r.id = e.room_id
      WHERE e.room_id = $1::uuid AND r.owner_sub = $2 AND e.kind IN ('user', 'assistant') AND ${NOT_PRIVATE_WHEN_ACTING(4)}
      ORDER BY e.seq DESC LIMIT $3`,
    [roomId, who.sub, HISTORY_TURNS, actingAsAnother(who)],
  );
  return rows.reverse().map((r) => ({ role: r.kind, content: r.body.slice(0, 4000) }));
}

export async function setScope(db: Db, roomId: string, scope: { enabled: boolean; sources: string[] }, who: Identity): Promise<RoomRow> {
  const room = await roomOf(db, roomId, who);
  if (!SCOPE_KINDS.includes(room.subject_kind)) throw new RoomError(400, "this chat's scope is fixed by what it is about");
  const n = await db.query<{ id: string }>(
    `UPDATE public.workspace_rooms SET scope_enabled = $3, scope_sources = $4::uuid[], actor_sub = $5, updated_at = now()
      WHERE id = $1::uuid AND owner_sub = $2 RETURNING id::text AS id`,
    [roomId, who.sub, scope.enabled, scope.sources, who.actor],
  );
  if (!n.length) throw new RoomError(404, "no such room");
  return await roomOf(db, roomId, who);
}

// The question and its answer, written together (one transaction) - or nothing.
export async function appendExchange(
  db: Db, roomId: string, who: Identity, question: string, answer: string, ctx: ContextPassage[], meta: Record<string, unknown>,
): Promise<EntryRow[]> {
  // ids, indexes and kinds only - never the passage text; `kind` / `private` are written only for the new subjects' passages
  const context = ctx.map((c) => ({ source_id: c.source_id, chunk: c.chunk, held: c.held, ...(c.kind ? { kind: c.kind } : {}), ...(c.private ? { private: true } : {}) }));
  await db.tx(async (t) => {
    const own = await t.query<{ id: string }>(
      `SELECT r.id::text AS id FROM public.workspace_rooms r WHERE r.id = $1::uuid AND r.owner_sub = $2 AND ${NOT_PRIVATE_WHEN_ACTING(3)} FOR UPDATE`,
      [roomId, who.sub, actingAsAnother(who)],
    );
    if (!own.length) throw new RoomError(404, "no such room");
    await t.query(`INSERT INTO public.workspace_room_entries (room_id, actor_sub, kind, body) VALUES ($1::uuid, $2, 'user', $3)`, [roomId, who.actor, question]);
    await t.query(
      `INSERT INTO public.workspace_room_entries (room_id, actor_sub, kind, body, context, meta) VALUES ($1::uuid, $2, 'assistant', $3, $4::jsonb, $5::jsonb)`,
      [roomId, who.actor, answer, JSON.stringify(context), JSON.stringify(meta)],
    );
    await t.query(`UPDATE public.workspace_rooms SET updated_at = now() WHERE id = $1::uuid`, [roomId]);
  });
  return (await entries(db, roomId, who, 2));
}
