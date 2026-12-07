// /workbench/rooms - the research room and its scoped chat (research-workbench rw-p8a3-room, D2 / D17
// item 3; operator 2026-11-01: chat IS the room). One per-user room store (init-rooms.sql, slot 340):
//
//   GET    /workbench/rooms                the caller's rooms, newest first
//   POST   /workbench/rooms                {subject_kind: idea|session, subject_id} - the caller's room on it,
//                                         created on first ask (201) or the one already there (200)
//   GET    /workbench/rooms/:id            the room: its subject (a session's card - origin badge and the
//                                         link back to its inlet, e.g. the Mattermost thread), its chat
//                                         scope, its draft, whether chat is on, and the transcript
//   PUT    /workbench/rooms/:id/scope      {enabled, sources[]} - the chat scope (enabled + empty = nothing)
//   POST   /workbench/rooms/:id/chat       {text} - a scoped chat message: the question and the model's
//                                         answer become two room entries, written together. Chat OFF
//                                         (blank 'workbench-chat' key, as shipped): 503 with ONE fixed
//                                         message and nothing written.
//   POST   /workbench/rooms/:id/propose    {title, proposed_text} - a chat about a DOCUMENT proposes a change to it
//                                         (rwr-doc-changes-api): a proposed change is created (201), the document's
//                                         text does not move; accepting it is the person's, in Review. Any other
//                                         subject: 400. Never edits.
//
// SUBJECTS (rwr-chat-subjects-api, slot 800): idea, session, document, library, choice, source (src/rooms/subjects.ts):
// each kind has its own checked context and a refusal that is the same 404 as a missing row. A chat whose context holds
// a private item is sent only to a local model (rooms/chat.ts locality).
//
// Every route acts for the identity seam's subject (identityOf); another user's room is 404. The room is
// the record: nothing here reads from or posts to Mattermost (a thread that started a session is the
// session's inlet, shown as the card's link back).
import { Hono } from "hono";
import type { Context } from "hono";
import type { Db } from "../contracts/db.ts";
import { identityOf, type Identity } from "../middleware/identity.ts";
import { card } from "../sessions/repo.ts";
import { owuiBase } from "../sessions/cards.ts";
import { CHAT_OFF, CHAT_REFUSED, type ChatConfig, chatCall, chatConfigFromEnv, ChatRefused, type ContextPassage, type Fetch, isPrivateContext } from "../rooms/chat.ts";
import { contextFor, refineryOf } from "../rooms/context.ts";
import * as rooms from "../rooms/repo.ts";
import { checkSubject, citationsGoTo, contextForSubject, NEW_KINDS, SubjectRefused } from "../rooms/subjects.ts";
import { createChange } from "../documents/changes.ts";
import { DocError, type DocDeps } from "../documents/repo.ts";
import { listingById } from "../documents/listing.ts";
import { ARCHIVED, archivedState } from "../ideas/repo.ts";

export interface RoomsDeps {
  db: Db;
  embed: (t: string) => Promise<number[]>;
  chat?: () => ChatConfig; // read per request (tests); production: the environment
  fetch?: Fetch;
  privateEmbed?: ((t: string) => Promise<number[]>) | null; // the owner's private search embedder (null = the person's private sources are not searched)
  docs?: DocDeps; // the document seam a chat about a document proposes changes through (absent = 503 on /propose)
}

const CONTEXT_UNAVAILABLE = "the room's context could not be read";

async function body(c: Context): Promise<Record<string, unknown>> {
  const b = await c.req.json().catch(() => null);
  return b && typeof b === "object" && !Array.isArray(b) ? b as Record<string, unknown> : {};
}

function fail(c: Context, e: unknown) {
  if (e instanceof rooms.RoomError) return c.json({ error: e.message }, e.status);
  if (e instanceof SubjectRefused) return c.json({ error: e.message }, 404);
  if (e instanceof DocError) return c.json({ error: e.message, ...e.detail }, e.status);
  if (e instanceof ChatRefused) return c.json({ error: e.message, code: e.code }, e.status);
  console.error("[rooms] error:", String((e as Error)?.message ?? e));
  return c.json({ error: "internal" }, 500);
}

const wrap = (fn: (c: Context, who: Identity) => Promise<Response>) => async (c: Context) => {
  try {
    return await fn(c, await identityOf(c));
  } catch (e) {
    return fail(c, e);
  }
};

function shapeRoom(r: rooms.RoomRow) {
  return {
    id: r.id, subject: { kind: r.subject_kind, id: r.subject_id }, citations_go_to: citationsGoTo(r.subject_kind, r.subject_id),
    scope: { enabled: r.scope_enabled, sources: r.scope_sources },
    draft: r.draft, draft_updated_at: r.draft_updated_at, created_at: r.created_at, updated_at: r.updated_at,
  };
}

// What the room is about, as the caller may see it: an idea's title and state (the caller's own idea); a
// session's card (sessions are shared; its inlet and link back are answered to its owner only).
async function subjectOf(db: Db, r: rooms.RoomRow, who: Identity) {
  if ((NEW_KINDS as readonly string[]).includes(r.subject_kind)) {
    // the caller's own room, but the thing it is about may have gone (a deleted document, a source cut loose): the same neutral answer
    try {
      const i = await checkSubject(db, r.subject_kind as "document" | "library" | "choice" | "source", r.subject_id, who);
      return { kind: r.subject_kind, id: r.subject_kind === "library" ? null : r.subject_id, title: i.title, private: i.private, ...i.detail };
    } catch (e) {
      if (e instanceof SubjectRefused) return { kind: r.subject_kind, id: r.subject_kind === "library" ? null : r.subject_id, title: "", gone: true };
      throw e;
    }
  }
  if (r.subject_kind === "idea") {
    const i = (await db.query<{ title: string; status: string }>(
      `SELECT title, status FROM public.ideas WHERE id = $1::uuid AND owner_sub = $2`, [r.subject_id, who.sub],
    ))[0];
    return i ? { kind: "idea", id: r.subject_id, title: i.title, status: i.status } : { kind: "idea", id: r.subject_id, title: "", status: "gone" };
  }
  const l = await card(db, r.subject_id, who, owuiBase());
  if (!l || l.privateOther) return { kind: "session", id: r.subject_id, card: null }; // option A: a private run's card is never shown to a non-owner
  const { id, status, origin, badge, link, query } = l.card as unknown as Record<string, unknown>;
  return { kind: "session", id: r.subject_id, card: { id, status, origin, badge, link, query } };
}

export function roomsRouter(deps: RoomsDeps) {
  const { db } = deps;
  const chatCfg = deps.chat ?? (() => chatConfigFromEnv());
  const r = new Hono();

  r.get("/", wrap(async (c, who) => c.json({ rooms: (await rooms.listRooms(db, who)).map(shapeRoom) })));

  r.post("/", wrap(async (c, who) => {
    const out = await rooms.openRoom(db, rooms.parseSubject(await body(c)), who);
    return c.json({ room: shapeRoom(out.room), created: out.created }, out.created ? 201 : 200);
  }));

  r.get("/:id", wrap(async (c, who) => {
    const room = await rooms.roomOf(db, c.req.param("id") ?? "", who);
    const cfg = chatCfg();
    return c.json({
      room: shapeRoom(room),
      subject: await subjectOf(db, room, who),
      chat: { state: cfg.state },
      entries: await rooms.entries(db, room.id, who),
    });
  }));

  r.put("/:id/scope", wrap(async (c, who) => {
    const scope = rooms.parseScope(await body(c));
    return c.json({ room: shapeRoom(await rooms.setScope(db, c.req.param("id") ?? "", scope, who)) });
  }));

  r.post("/:id/chat", wrap(async (c, who) => {
    const room = await rooms.roomOf(db, c.req.param("id") ?? "", who);
    // rw-p8a4-ideas (D17 archive): engagement skips a resting refinery - its room still reads, nothing is added
    if (room.subject_kind === "idea" && await archivedState(db, room.subject_id, who.sub)) {
      return c.json({ error: ARCHIVED, code: "refinery-archived" }, 409);
    }
    const question = rooms.parseQuestion(await body(c));
    const cfg = chatCfg();
    // chat off (as shipped) or misconfigured: the fixed refusal, before anything is read or written
    if (cfg.state === "off") return c.json({ error: CHAT_OFF, code: "chat-off" }, 503);
    if (cfg.state === "refused") return c.json({ error: CHAT_REFUSED, code: cfg.code }, 503);
    const scope = { enabled: room.scope_enabled, sources: room.scope_sources };
    let ctx: ContextPassage[];
    const newKind = (NEW_KINDS as readonly string[]).includes(room.subject_kind);
    try {
      ctx = newKind
        ? await contextForSubject({ db, embed: deps.embed, privateEmbed: deps.privateEmbed }, room, question, who)
        : await contextFor(db, deps.embed, question, scope, refineryOf(room));
    } catch (e) {
      // the thing the chat is about is no longer the caller's to read (deleted, hidden, a choice that is gone): the neutral refusal, nothing written
      if (e instanceof SubjectRefused) return c.json({ error: e.message }, 404);
      console.error("[rooms] context:", String((e as Error)?.message ?? e).slice(0, 200));
      return c.json({ error: CONTEXT_UNAVAILABLE, code: "chat-context-unavailable" }, 502);
    }
    const answer = await chatCall(cfg, await rooms.history(db, room.id, who), question, ctx, deps.fetch, newKind ? room.subject_kind : undefined);
    const written = await rooms.appendExchange(db, room.id, who, question, answer, ctx, {
      scope: scope.enabled ? "listed" : "all", refinery: refineryOf(room) !== null, passages: ctx.length,
      ...(newKind ? { subject: room.subject_kind, local: isPrivateContext(ctx) ? "private-local" : "local" } : {}),
    });
    return c.json({ entries: written }, 201);
  }));

  // A chat about a DOCUMENT proposes a change instead of editing it: the full proposed text becomes a proposed change (parts the
  // person decides); the document's text does not move. The change is the person's own (owner_sub = the caller).
  r.post("/:id/propose", wrap(async (c, who) => {
    const room = await rooms.roomOf(db, c.req.param("id") ?? "", who);
    if (room.subject_kind !== "document") throw new rooms.RoomError(400, "only a chat about a document can propose a change");
    if (!deps.docs) throw new rooms.RoomError(409, "proposed changes are not available");
    const b = await body(c);
    const row = await listingById(db, room.subject_id);
    if (!row || row.owner_sub !== who.sub) throw new rooms.RoomError(404, "no such document");
    const change = await createChange(deps.docs, {
      path: row.path, title: b.title, proposed_text: b.proposed_text, origin_kind: "chat", origin_ref: `room:${room.id}`, origin_class: "local",
    }, who);
    return c.json({ change }, 201);
  }));

  return r;
}
