// What the Chat screen reads and writes (rwr-chat). Every call goes through lib/api.ts (the one door) for the subject the server
// resolves: this code names no person, and nothing here is kept in the browser (no storage, no cookie, no module state): a chat's
// subject and text are its owner's. The routes are the workbench's own, all of them existing ones (rwr-chat adds no server route):
//   GET  /workbench/rooms                      the caller's chats (rooms), newest first; each carries its subject kind and id
//   POST /workbench/rooms {subject_kind, subject_id}   open the caller's chat on a subject (201 new, 200 the one already there)
//   GET  /workbench/rooms/:id                  the chat: its subject (title, private), citations_go_to, scope, chat state, entries
//   POST /workbench/rooms/:id/chat {text}      ask; the question and the answer are written together (201 {entries})
// The answer actions (each one calls one existing route, named beside it):
//   Use this: steer          GET contract/research/runs/:id (next steering point), POST contract/sessions/:id/steer {step_id, text}
//   Save as a revision       POST ideas/:id/edit {summary}                                          (ideas-data revise)
// A refusal is ONE thing here: a 404 (missing, someone else's, or refused for this identity: the server answers them the same) and a
// 403 are both "refused", never an empty chat; the wording is the app's own, never the server's text.
import { api, ApiError } from "../../lib/api";
import { UnreadableAnswer } from "../../lib/failure-text";
import { outcomeOf, readBack, untilKnown } from "../../lib/lost-answer";
import { landedIn, type LostHow } from "./ask-state";
import { readRun } from "../research/runs-data";
import type { Review } from "../../components/textcheck/check-data";
import { outOfDate, type Refused as NotStarted, type Repeated, repeatedOf } from "../../components/textcheck/known";
import { OUT_OF_DATE } from "../../components/textcheck/words";
import { revise } from "../ideas/ideas-data";
import { readState } from "../documents/docs-data";

export type Kind = "idea" | "session" | "document" | "library" | "choice" | "source";
export const KINDS: Kind[] = ["idea", "session", "document", "library", "choice", "source"];
export const KIND_WORD: Record<Kind, string> = {
  idea: "Idea", session: "Research run", document: "Document", library: "Whole library", choice: "Choice", source: "Source",
};
export const MAX_QUESTION = 4000; // rooms/repo.ts MAX_QUESTION
export const LIST_CAP = 100;      // rooms/repo.ts listRooms' own cap

const enc = encodeURIComponent;
const str = (x: unknown) => (typeof x === "string" ? x : "");
const obj = (x: unknown): Record<string, any> => (x && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, any>) : {});
export const isKind = (k: unknown): k is Kind => typeof k === "string" && (KINDS as string[]).includes(k);

export type RoomRow = { id: string; kind: Kind; subjectId: string; goesTo: { kind: string; id: string | null }; scopeOn: boolean; scopeCount: number; updated: string };
export type Subject = {
  kind: Kind; id: string | null; title: string; private: boolean; gone: boolean; path: string | null; status: string | null; shared: boolean | null;
};
export type Cite = { n: number; sourceId: string; kind: string; held: boolean; private: boolean; chunk: number };
export type Entry = { id: string; seq: number; kind: "user" | "assistant" | "dossier"; body: string; cites: Cite[]; local: string | null; at: string };
export type Room = {
  id: string; kind: Kind; scopeOn: boolean; scopeCount: number; goesTo: { kind: string; id: string | null };
  subject: Subject; chat: "on" | "off" | "refused"; entries: Entry[];
};

function roomRowOf(r: any): RoomRow {
  const s = obj(r?.subject);
  if (!str(r?.id) || !isKind(s.kind)) throw new UnreadableAnswer("room");
  const g = obj(r.citations_go_to);
  return {
    id: r.id, kind: s.kind, subjectId: str(s.id), goesTo: { kind: str(g.kind) || "none", id: typeof g.id === "string" ? g.id : null },
    scopeOn: obj(r.scope).enabled === true, scopeCount: Array.isArray(obj(r.scope).sources) ? obj(r.scope).sources.length : 0, updated: str(r.updated_at),
  };
}

export async function readRooms(signal?: AbortSignal): Promise<RoomRow[]> {
  const { data } = await api("GET", "/workbench/rooms", undefined, signal ? { signal } : {});
  if (!data || !Array.isArray((data as any).rooms)) throw new UnreadableAnswer("no rooms");
  return (data as any).rooms.map(roomRowOf);
}

function subjectOf(kind: Kind, s: any): Subject {
  const o = obj(s);
  // a session has no title of its own: its card's question is what the run is about
  const title = kind === "session" ? str(obj(o.card).query) : str(o.title);
  return {
    kind, id: typeof o.id === "string" ? o.id : null, title, private: o.private === true, gone: o.gone === true || o.status === "gone" || (kind === "session" && !o.card),
    path: typeof o.path === "string" ? o.path : null, status: typeof o.status === "string" ? o.status : null, shared: typeof o.shared === "boolean" ? o.shared : null,
  };
}

export function parseCites(ctx: unknown): Cite[] {
  if (!Array.isArray(ctx)) return [];
  return ctx.map((c: any, i: number) => ({
    n: i + 1, sourceId: str(c?.source_id), kind: str(c?.kind) || "source", held: c?.held === true, private: c?.private === true || c?.held === true,
    chunk: Number.isInteger(c?.chunk) && c.chunk >= 0 ? c.chunk : 0,
  }));
}

function entryOf(e: any): Entry {
  const kind = e?.kind === "user" || e?.kind === "assistant" || e?.kind === "dossier" ? e.kind : null;
  if (!kind || !str(e?.id)) throw new UnreadableAnswer("entry");
  const local = obj(e.meta).local;
  return { id: e.id, seq: Number(e.seq) || 0, kind, body: str(e.body), cites: parseCites(e.context), local: typeof local === "string" ? local : null, at: str(e.created_at) };
}

// A refusal: the chat is not the caller's to open (missing, someone else's, refused for this identity). One answer for all of them.
export class Refused extends Error {}
export const isRefusal = (e: unknown) => e instanceof ApiError && (e.status === 404 || e.status === 403);

export async function readRoom(id: string, signal?: AbortSignal): Promise<Room> {
  let data: any;
  try {
    data = (await api("GET", "/workbench/rooms/" + enc(id), undefined, signal ? { signal } : {})).data;
  } catch (e) {
    if (isRefusal(e)) throw new Refused();
    throw e;
  }
  const r = obj(data?.room), s = obj(data?.subject);
  if (!str(r.id) || !isKind(s.kind) || !Array.isArray(data?.entries)) throw new UnreadableAnswer("room");
  const g = obj(r.citations_go_to);
  const st = obj(data.chat).state;
  return {
    id: r.id, kind: s.kind, scopeOn: obj(r.scope).enabled === true, scopeCount: Array.isArray(obj(r.scope).sources) ? obj(r.scope).sources.length : 0,
    goesTo: { kind: str(g.kind) || "none", id: typeof g.id === "string" ? g.id : null },
    subject: subjectOf(s.kind, s), chat: st === "on" || st === "refused" ? st : "off", entries: data.entries.map(entryOf),
  };
}

// open (or reuse) the caller's chat on a subject; a refusal is the same one answer as everywhere
export async function openRoom(kind: Kind, id: string | null, signal?: AbortSignal): Promise<string> {
  try {
    const { data } = await api("POST", "/workbench/rooms", { subject_kind: kind, subject_id: id ?? "" }, signal ? { signal } : {});
    const rid = str(obj((data as any)?.room).id);
    if (!rid) throw new UnreadableAnswer("room");
    return rid;
  } catch (e) {
    if (isRefusal(e) || (e instanceof ApiError && e.status === 400)) throw new Refused();
    throw e;
  }
}

// How an ask ends. The workbench's OWN refusals are known: it did not take the question (nothing was asked of the model, nothing was written), so the
// screen can say "not kept". Everything else is a LOST answer (lib/lost-answer.ts: a dropped connection, a time-out, a 502 / 503 / 504 from the forwarder
// or a 5xx the route had no code for, a body that is not entries): the question and the answer are written together, so it may be in the chat now.
// `why` for a known refusal is picked from the route's own codes (routes/rooms.ts, rooms/chat.ts ChatRefused), never from the status alone: a bare 503
// is not "chat is off" (the forwarder answers 503 too).
export type AskWhy = "refused" | "off" | "not-local" | "archived" | "unavailable" | "context" | "bad" | "rejected" | "signed-out";
export type AskOutcome =
  | { ok: true; entries: Entry[] }
  | { ok: false; why: AskWhy; status: number }
  | { ok: false; why: "lost"; status: number; how: LostHow };
/** The ask was given up at the limit (not a dropped connection). */
export class AskLimit extends Error { constructor() { super("no answer within the limit"); this.name = "AskLimit"; } }
export const ASK_LIMIT_MS = { ms: 150000 }; // the server's own model limit is 120 s; an ask unanswered after this is given up (its request is aborted)
const OFF_CODES = ["chat-off", "chat-misrouted", "chat-key-shared"];
export async function ask(roomId: string, text: string, signal?: AbortSignal): Promise<AskOutcome> {
  const ctl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  // the limit is a race as well as an abort: whatever sits behind the door, the ask is given up at the limit (an aborted request holds no connection)
  const limit = new Promise<never>((_, no) => { timer = setTimeout(() => { ctl.abort(); no(new AskLimit()); }, ASK_LIMIT_MS.ms); });
  const stop = () => ctl.abort();
  signal?.addEventListener("abort", stop);
  try {
    const { data } = await Promise.race([api("POST", "/workbench/rooms/" + enc(roomId) + "/chat", { text }, { signal: ctl.signal }), limit]);
    if (!Array.isArray((data as any)?.entries)) return { ok: false, why: "lost", status: 200, how: "not-chat" };
    try { return { ok: true, entries: (data as any).entries.map(entryOf) }; } catch { return { ok: false, why: "lost", status: 200, how: "not-chat" }; }
  } catch (e) {
    // how the answer was lost, each with its own true line: the request threw (the connection dropped), the limit was reached, the answer was not the chat server's, a status
    if (!(e instanceof ApiError)) return { ok: false, why: "lost", status: -1, how: e instanceof AskLimit || (e as { name?: string })?.name === "AbortError" ? "limit" : "dropped" };
    const code = str(e.body?.code);
    if (e.status === 404 || e.status === 403) return { ok: false, why: "refused", status: e.status };
    if (e.status === 401) return { ok: false, why: "signed-out", status: 401 };
    if (e.status === 503 && OFF_CODES.includes(code)) return { ok: false, why: "off", status: 503 };
    if (e.status === 503 && code === "chat-not-local") return { ok: false, why: "not-local", status: 503 };
    if (e.status === 502 && code === "chat-unavailable") return { ok: false, why: "unavailable", status: 502 };
    if (e.status === 502 && code === "chat-context-unavailable") return { ok: false, why: "context", status: 502 };
    if (e.status === 409 && code === "refinery-archived") return { ok: false, why: "archived", status: 409 };
    if (e.status === 400) return { ok: false, why: "bad", status: 400 };
    if (outcomeOf(e) === "refused") return { ok: false, why: "rejected", status: e.status };
    return { ok: false, why: "lost", status: e.status, how: "status" };
  } finally { if (timer) clearTimeout(timer); signal?.removeEventListener("abort", stop); }
}

// After a lost answer: read the chat again and look for the question. "landed" = the question is in the chat now, as a NEW entry (not one that was
// there before), and the entries are the server's own; "not-seen" = the read worked and it is not there YET (a write can land seconds after a read
// still shows the old chat, so this is NOT "it was not saved"); "unread" = the chat could not be read.
export type AskCheck = { kind: "landed"; entries: Entry[] } | { kind: "not-seen" } | { kind: "unread" };
export async function checkAsked(roomId: string, question: string, known: readonly string[]): Promise<AskCheck> {
  const once = async (): Promise<AskCheck & { kind: string }> => {
    const r = await readBack((signal) => readRoom(roomId, signal));
    if (!r.ok) return { kind: "unknown" } as never;
    return landedIn(r.value.entries, known, question) ? { kind: "landed", entries: r.value.entries } : { kind: "not-seen" };
  };
  const r = await untilKnown(once as () => Promise<{ kind: string }>);
  return r.kind === "unknown" ? { kind: "unread" } : (r as AskCheck);
}

/** The ids of the chat's entries as the server holds them NOW (a read cut at 6 s); when it cannot be read, the page's own entries. A question's landing is
 *  only ever an entry that is not in this list, so an older identical question (also one another tab added after this page was opened) never counts. */
export async function knownNow(roomId: string, shown: readonly { id: string }[]): Promise<string[]> {
  const r = await readBack((signal) => readRoom(roomId, signal), 6000);
  const ids = new Set(shown.map((e) => e.id));
  if (r.ok) for (const e of r.value.entries) ids.add(e.id);
  return [...ids];
}

// the title of a shared source (a citation's label); null = not readable. Never asked for a private or held cite.
export async function readSourceTitle(id: string): Promise<string | null> {
  try {
    const { data } = await api("GET", "/workbench/sources/" + enc(id));
    const t = obj(obj(data).source).title;
    return typeof t === "string" && t.trim() ? t.trim().slice(0, 300) : null;
  } catch { return null; }
}

// ── the header: what it can see, where citations go, where "back" goes ──
export function canSee(room: Room): string {
  const s = room.scopeOn ? `only the ${room.scopeCount} source${room.scopeCount === 1 ? "" : "s"} you listed` : "the whole shared library";
  switch (room.kind) {
    case "document": return "the document text and the references it holds";
    case "library": return room.scopeOn
      ? `${s}, and nothing private`
      : "the shared library, plus your own private sources and thoughts (only you)";
    case "choice": return "the run, the choice that is waiting, and what each option would change";
    case "source": return "this one source, nothing else";
    // the server also reads the idea's own held sources (rooms/context.ts: the refinery's held sources join the library), unless the person listed sources
    case "idea": return room.scopeOn ? s : "the whole shared library, plus this idea's own held sources (only you)";
    default: return s;
  }
}
// The ONE fact about "the document this chat goes to", read by the header and by the "Used in this chat" panel (used-say.ts), so the two cannot
// disagree about it: where a chat is bound to a document, an idea has one, or neither (a library, run, choice or source chat has none of its own).
export type IdeaDocState = "loading" | "failed" | "gone" | { path: string; title: string } | null;
export type DocFact =
  | { kind: "none" }                                              // nothing of its own: where a reference goes is asked, Coverage goes to a locked document
  | { kind: "loading" }                                           // an idea's document is being looked up
  | { kind: "unreadable" }                                        // the idea's document could not be read
  | { kind: "gone"; whose: "document" | "idea" | "idea-document" } // the chat's document, the idea itself, or the idea's document is no longer there
  | { kind: "present"; path: string; title: string };
export function docFact(room: Room, ideaDoc: IdeaDocState, vanished: boolean): DocFact {
  if (room.kind === "document") {
    if (room.subject.gone || !room.subject.path || vanished) return { kind: "gone", whose: "document" };
    return { kind: "present", path: room.subject.path, title: room.subject.title };
  }
  if (room.kind === "idea") {
    if (ideaDoc === "gone") return { kind: "gone", whose: "idea" };
    if (ideaDoc === "loading") return { kind: "loading" };
    if (ideaDoc === "failed") return { kind: "unreadable" };
    if (vanished) return { kind: "gone", whose: "idea-document" };
    return ideaDoc ? { kind: "present", path: ideaDoc.path, title: ideaDoc.title } : { kind: "none" };
  }
  return { kind: "none" };
}
export type GoesCtx = { lockedTitle?: string | null; doc: DocFact };
// The canvas's words (Chat.dc.html) where they are true in this build. Where they are not, the true ones stay (findings, "Header wording").
export function goesToText(room: Room, ctx: GoesCtx): string {
  const asks = "asks which document when you add a reference";
  const d = ctx.doc;
  switch (room.kind) {
    case "document": return d.kind === "gone" ? "nowhere: this chat's document is no longer available" : room.subject.title ? room.subject.title + " (this document)" : "this document";
    case "library": return ctx.lockedTitle ? `asks which document; your locked one (${ctx.lockedTitle}) is chosen for you` : "asks which document";
    case "idea":
      switch (d.kind) {
        case "present": return `${d.title} (the idea's document)`;
        case "loading": return "looking up the idea's document";
        case "unreadable": return `${asks} (the idea's document could not be read)`;
        case "gone": return d.whose === "idea" ? "nowhere: this idea is no longer available" : "nowhere: the idea's document is no longer available";
        default: return asks;
      }
    case "choice": return "this research run (an answer used as a steer lands here); Add to references asks which document";
    default: return asks; // a research run, a source
  }
}
// the screen the chat's subject lives on; null = nowhere to go back to
export function backTo(room: Room): { to: string; label: string } | null {
  const id = room.subject.id;
  switch (room.kind) {
    case "idea": return { to: id ? "/ideas?idea=" + enc(id) : "/ideas", label: "Back to the idea" };
    case "session": case "choice": return id ? { to: "/research?run=" + enc(id), label: "Back to the run" } : null;
    case "document": return id ? { to: "/documents/d/" + enc(id), label: "Back to the document" } : null;
    case "source": return id ? { to: "/library?source=" + enc(id) + "&from=chat", label: "Open the source" } : null;
    default: return { to: "/library", label: "Open in the library" };
  }
}

// ── answer actions ──
// What is added to references, to Coverage, saved or flagged is no longer an answer action: the "Used in this chat" panel (UsedPanel.tsx,
// used-data.ts) does it for the ticked rows. What stays here is what only an answer can do: steer a run, save an answer as a revision.
export type SteerRead = { ok: true; stepId: string } | { ok: false; why: "gone" | "no-point" | "cannot" | "failed" };
export async function steerPoint(runId: string): Promise<SteerRead> {
  try {
    const d = await readRun(runId);
    if (!d) return { ok: false, why: "gone" };
    if (!d.can_act) return { ok: false, why: "cannot" };
    return d.next_steering_point?.step_id ? { ok: true, stepId: d.next_steering_point.step_id } : { ok: false, why: "no-point" };
  } catch { return { ok: false, why: "failed" }; }
}
// rw-research-text-check: a steer throws what the server answered, so that a refusal, a second look and a lost answer are told apart
export async function steer(runId: string, stepId: string, text: string, review: Review, signal?: AbortSignal): Promise<Repeated | undefined> {
  const { data } = await api<unknown>("POST", `/workbench/contract/sessions/${encodeURIComponent(runId)}/steer`, { step_id: stepId, text, review }, { signal });
  return repeatedOf(data);
}
/** The run could not be steered: nothing was sent. */
export class NoPoint extends ApiError {
  constructor(public why: "gone" | "no-point" | "cannot" | "failed") { super(409, { code: "no_point" }); }
}
export function steerProblem({ error: e }: NotStarted): string {
  if (e instanceof NoPoint) return e.why === "gone" ? "That run is not available." : e.why === "cannot" ? "You cannot steer that run." : e.why === "no-point" ? "That run has no point to steer from right now." : "Could not read the run. Try again.";
  if (outOfDate(e)) return OUT_OF_DATE;
  return "The steer was not added. " + (e instanceof ApiError && e.status === 409 ? "The run has moved on; try again." : "Try again.");
}
export const saveRevision = revise;

// the opaque id of the person's own document at a path (a chat is opened on the listing id, never the path)
export async function documentId(path: string): Promise<string | null> {
  try { const s = await readState(path); return s.id || null; } catch { return null; }
}
