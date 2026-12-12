// Chat SUBJECTS beyond an idea and a research session (rwr-chat-subjects-api, slot 800): a chat can be about a
// document, the library, a choice a run stopped at, or a source - and it only ever sees what it should.
//
//   document  the person's OWN document: its text and the references it holds, and nothing else from the library.
//             subject_id = the document's listing id. Another person's document, a deleted one and a malformed id
//             are the same 404 "no such document".
//   library   shared knowledge (active sources) + the caller's OWN private sources and OWN saved thoughts, never
//             anyone else's. subject_id = the nil uuid (one library chat per person). The private reads go through the
//             owner-scoped database functions only (slot 480 / 530), for the identity the seam resolved and only when
//             that identity may see its private views at all (identity/private_view.ts, identity/own_thoughts.ts).
//   choice    the run, the choice it stopped at and the options. subject_id = the run. Only the run's OWNER may chat
//             about it; everyone else, a run with no choice and a malformed id are the same 404 "no such choice".
//   source    one source: a shared one (active, not suppressed / cut loose / erased), or the caller's OWN private one.
//             Another person's private source is the same 404 "no such source" as a missing one.
//
// A refusal never says WHY (not yours / not there / hidden): one message per kind, one status. Nothing here reads
// another person's row to answer: every private read is keyed by the caller's subject IN THE QUERY.
//
// PRIVATE CONTEXT: a passage is `private` when it comes from something that is not shared knowledge (a document, a
// private source, a thought, a choice, a held source). The chat call refuses to send a private passage anywhere but a
// local model (chat.ts `locality`), so a private marker is never in a cloud-bound request.
import type { Db } from "../contracts/db.ts";
import type { Identity } from "../middleware/identity.ts";
import { privateEligible, privateViewConfig } from "../identity/private_view.ts";
import { ownThoughtsConfig, ownThoughtsEligible } from "../identity/own_thoughts.ts";
import { hasSources, knnHits } from "../contracts/repo/private.ts";
import { searchOwn } from "../contracts/repo/own_thoughts.ts";
import { hiddenSourceIds } from "../contracts/repo/sources.ts";
import { listingById } from "../documents/listing.ts";
import { HOLDER_KIND } from "../documents/paths.ts";
import { vaultExists, vaultRead } from "../util/vault.ts";
import { toVector } from "../util/embed.ts";
import type { ContextPassage } from "./chat.ts";
import { CONTEXT_SQL, MAX_PASSAGE, MAX_PASSAGES, type Scope } from "./context.ts";

export type SubjectKind = "idea" | "session" | "document" | "library" | "choice" | "source";
export const SUBJECT_KINDS: readonly SubjectKind[] = ["idea", "session", "document", "library", "choice", "source"];
export const NEW_KINDS: readonly SubjectKind[] = ["document", "library", "choice", "source"];
export const LIBRARY_ID = "00000000-0000-0000-0000-000000000000";

// the one refusal per kind (never says why)
export const NO_SUCH = { document: "no such document", choice: "no such choice", source: "no such source" } as const;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MAX_DOC_WINDOWS = 400;
export const PRIVATE_SHARE = 4; // at most this many private / thought passages in a library chat

export class SubjectRefused extends Error {
  constructor(readonly kind: keyof typeof NO_SUCH) { super(NO_SUCH[kind]); }
}

// What a subject check hands back: whether the thing is private (for the header and the local-model rule).
export interface SubjectInfo {
  title: string;
  private: boolean;
  detail: Record<string, unknown>;
}

// ── eligibility of the caller's private views (the identity's mode, never anything the request names) ──────────
export interface Eligibility {
  privateSources: boolean;
  thoughts: boolean;
}
export function eligibilityOf(who: Identity): Eligibility {
  return { privateSources: privateEligible(who, privateViewConfig()), thoughts: ownThoughtsEligible(who, ownThoughtsConfig()) };
}

// ── words, windows ─────────────────────────────────────────────────────────────────────────────────────────────
const WORD = /[\p{L}\p{N}]{3,}/gu;
export function wordsOf(s: string): Set<string> {
  return new Set((s.toLowerCase().match(WORD) ?? []).slice(0, 200));
}

// The longest distinctive words of a question (3+ characters, no stop-list: the longest are the least common), at most `max`.
export function keywordsOf(question: string, max: number): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const w of [...(question.toLowerCase().match(WORD) ?? [])].sort((a, b) => b.length - a.length)) {
    if (w.length < 4 || seen.has(w)) continue;
    seen.add(w);
    out.push(w.slice(0, 60));
    if (out.length >= max) break;
  }
  return out;
}

// A text cut into windows of at most `size` characters at paragraph / line boundaries (a line longer than the window is cut).
export function windowsOf(text: string, size = MAX_PASSAGE): string[] {
  const out: string[] = [];
  let cur = "";
  const push = () => {
    if (cur.trim()) out.push(cur.trim());
    cur = "";
  };
  for (const line of text.split(/\r?\n/)) {
    let l = line;
    while (l.length > size) {
      push();
      out.push(l.slice(0, size));
      l = l.slice(size);
    }
    if (cur.length + l.length + 1 > size) push();
    cur += (cur ? "\n" : "") + l;
    if (out.length >= MAX_DOC_WINDOWS) break;
  }
  push();
  return out.slice(0, MAX_DOC_WINDOWS);
}

// The windows that share the most words with the question (original order kept); none shared = the first ones.
export function pickWindows(windows: string[], question: string, max = MAX_PASSAGES): { idx: number; text: string }[] {
  const q = wordsOf(question);
  const scored = windows.map((text, idx) => {
    let n = 0;
    for (const w of wordsOf(text)) if (q.has(w)) n++;
    return { idx, text, n };
  });
  const hit = scored.filter((s) => s.n > 0).sort((a, b) => b.n - a.n || a.idx - b.idx).slice(0, max);
  const chosen = hit.length ? hit : scored.slice(0, max);
  return chosen.sort((a, b) => a.idx - b.idx).map(({ idx, text }) => ({ idx, text }));
}

// Acting as another person (operator 2026-12-06: an administrator acting as someone is refused that person's document and choice chats):
// the identity seam's two facts, nothing else - impersonating is set, OR the caller who really acts (actor) is not the person acted for (sub).
// Never keyed on who.kind: a header identity and the default identity acting as themselves are not acting as another person.
export function actingAsAnother(who: Identity): boolean {
  return !!who.impersonating || who.actor !== who.sub;
}

// ── the subject check (openRoom) ───────────────────────────────────────────────────────────────────────────────
async function ownDocument(db: Db, id: string, who: Identity) {
  if (actingAsAnother(who)) throw new SubjectRefused("document");
  if (!UUID_RE.test(id)) throw new SubjectRefused("document");
  const row = await listingById(db, id);
  if (!row || row.owner_sub !== who.sub) throw new SubjectRefused("document");
  return row;
}

type SourceFound =
  | { shared: true; title: string }
  | { shared: false; title: string; content: string };

// A shared (active) source, or the caller's own private one; else null (the same answer for every other cause).
async function sourceFor(db: Db, id: string, who: Identity, el: Eligibility): Promise<SourceFound | null> {
  if (!UUID_RE.test(id)) return null;
  const hidden = await hiddenSourceIds(db, [id]);
  if (hidden.has(id)) return null;
  const s = await db.query<{ title: string | null }>(
    `SELECT s.title FROM public.sources s WHERE s.id = $1::uuid AND s.retraction_committed_at IS NULL`, [id],
  );
  if (s.length) return { shared: true, title: s[0].title ?? "" };
  if (!el.privateSources || !who.sub || who.sub.startsWith("service:")) return null;
  try {
    const p = await db.query<{ title: string | null; content: string | null }>(
      `SELECT title, content FROM public.inlet_private_source($1::uuid, $2)`, [id, who.sub],
    );
    return p.length ? { shared: false, title: p[0].title ?? "", content: p[0].content ?? "" } : null;
  } catch (e) {
    const code = (e as { fields?: { code?: string } }).fields?.code;
    if (code === "42883" || code === "42501" || code === "42P01") return null; // slot not applied / role may not read: absent
    throw e;
  }
}

// The run's choice, for the run's OWNER only: its question and options (events of type 'choice', rwr-choice-point's shape:
// payload {question, options: [{label, looks_into, pick_if}]}). Null for anyone else and for a run with no choice.
interface ChoiceOptionRow { label: string; looks_into: string; pick_if: string }
interface ChoiceFound { run_status: string; run_query: string; question: string; options: ChoiceOptionRow[] }
async function choiceFor(db: Db, id: string, who: Identity): Promise<ChoiceFound | null> {
  if (actingAsAnother(who)) throw new SubjectRefused("choice");
  if (!UUID_RE.test(id) || !who.sub) return null;
  const run = await db.query<{ status: string; prompt: string }>(
    `SELECT j.status, p.prompt FROM public.research_jobs j
       JOIN public.research_prompts p ON p.job_id IN (j.id, coalesce(j.root_job_id, j.id)) AND p.owner_sub = $2
      WHERE j.id = $1::uuid LIMIT 1`, [id, who.sub],
  );
  if (!run.length) return null;
  const ev = await db.query<{ payload: Record<string, unknown> }>(
    `SELECT e.payload FROM public.research_job_events e WHERE e.job_id = $1::uuid AND e.type = 'choice' ORDER BY e.id DESC LIMIT 1`, [id],
  );
  if (!ev.length) return null;
  const pl = ev[0].payload ?? {};
  const opts = Array.isArray(pl.options) ? pl.options : [];
  const options: ChoiceOptionRow[] = opts.slice(0, 12).map((o) => {
    const x = (o ?? {}) as Record<string, unknown>;
    return { label: String(x.label ?? "").slice(0, 300), looks_into: String(x.looks_into ?? "").slice(0, 600), pick_if: String(x.pick_if ?? "").slice(0, 600) };
  });
  return { run_status: run[0].status, run_query: String(run[0].prompt ?? ""), question: String(pl.question ?? "").slice(0, 1000), options };
}

// Checks that `kind`/`id` is a subject the caller may open; throws SubjectRefused (the one refusal) otherwise.
export async function checkSubject(db: Db, kind: "document" | "library" | "choice" | "source", id: string, who: Identity, el: Eligibility = eligibilityOf(who)): Promise<SubjectInfo> {
  if (kind === "library") return { title: "The library", private: false, detail: {} };
  if (kind === "document") {
    const row = await ownDocument(db, id, who);
    return { title: row.title, private: true, detail: { path: row.path } };
  }
  if (kind === "choice") {
    const c = await choiceFor(db, id, who);
    if (!c) throw new SubjectRefused("choice");
    return { title: c.question || "A choice", private: true, detail: { run_status: c.run_status, options: c.options.length } };
  }
  const s = await sourceFor(db, id, who, el);
  if (!s) throw new SubjectRefused("source");
  return { title: s.title, private: !s.shared, detail: { shared: s.shared } };
}

// ── the context of each subject ────────────────────────────────────────────────────────────────────────────────
export interface ContextDeps {
  db: Db;
  embed: (t: string) => Promise<number[]>;
  privateEmbed?: ((t: string) => Promise<number[]>) | null;
}

const asPassage = (p: Partial<ContextPassage> & Pick<ContextPassage, "source_id" | "chunk" | "title" | "text" | "kind">): ContextPassage => ({
  held: false, private: false, ...p,
});

async function documentContext(deps: ContextDeps, id: string, question: string, who: Identity): Promise<ContextPassage[]> {
  const row = await ownDocument(deps.db, id, who);
  const out: ContextPassage[] = [];
  if (await vaultExists(row.path)) {
    const text = await vaultRead(row.path);
    for (const w of pickWindows(windowsOf(text), question, MAX_PASSAGES - 3)) {
      out.push(asPassage({ source_id: row.id, chunk: w.idx, title: row.title, text: w.text.slice(0, MAX_PASSAGE), kind: "document", private: true }));
    }
  }
  out.push(...await documentReferences(deps.db, row.path, who, MAX_PASSAGES - out.length));
  return out.slice(0, MAX_PASSAGES);
}

// The references the document holds: the quoted passage and the source's title. A reference whose source is hidden, or is
// another person's held source, is left out; a reference to the caller's own private or held source is private.
export async function documentReferences(db: Db, path: string, who: Identity, max: number): Promise<ContextPassage[]> {
  if (max <= 0) return [];
  const refs = await db.query<{ source_id: string; quote: string | null; chunk_idx: number | null }>(
    `SELECT r.source_id::text AS source_id, r.selectors #>> '{quote,exact}' AS quote, r.chunk_idx
       FROM public.reference_holders h JOIN public.reference_records r ON r.id = h.reference_id
      WHERE h.holder_kind = $1 AND h.holder_ref = $2 ORDER BY h.seq LIMIT 100`, [HOLDER_KIND, path],
  );
  if (!refs.length) return [];
  const ids = [...new Set(refs.map((r) => r.source_id))];
  const hidden = await hiddenSourceIds(db, ids);
  const shared = new Map((await db.query<{ id: string; title: string | null }>(
    `SELECT s.id::text AS id, s.title FROM public.sources s WHERE s.id = ANY($1::uuid[]) AND s.retraction_committed_at IS NULL`, [ids],
  )).map((r) => [r.id, r.title ?? ""]));
  const held = new Map((await db.query<{ id: string; title: string | null }>(
    `SELECT h.id::text AS id, h.title FROM public.held_sources h JOIN public.ideas i ON i.id = h.refinery_id
      WHERE h.id = ANY($1::uuid[]) AND i.owner_sub = $2`, [ids, who.sub],
  )).map((r) => [r.id, r.title ?? ""]));
  const out: ContextPassage[] = [];
  for (const r of refs) {
    if (out.length >= max) break;
    if (hidden.has(r.source_id) || !r.quote) continue;
    if (shared.has(r.source_id)) {
      out.push(asPassage({ source_id: r.source_id, chunk: r.chunk_idx ?? 0, title: shared.get(r.source_id)!, text: r.quote.slice(0, MAX_PASSAGE), kind: "reference" }));
    } else if (held.has(r.source_id)) {
      out.push(asPassage({ source_id: r.source_id, chunk: r.chunk_idx ?? 0, title: held.get(r.source_id)!, text: r.quote.slice(0, MAX_PASSAGE), kind: "reference", held: true, private: true }));
    }
  }
  return out;
}

async function sharedPassages(deps: ContextDeps, question: string, scope: Scope, limit: number, vec?: number[]): Promise<ContextPassage[]> {
  const v = vec ?? await deps.embed(question);
  const rows = await deps.db.query<ContextPassage>(CONTEXT_SQL, [toVector(v), scope.enabled, scope.sources, null, limit]);
  return rows.map(({ source_id, chunk, title, text }) => asPassage({ source_id, chunk: Number(chunk), title: title ?? "", text: text ?? "", kind: "source" }));
}

async function libraryContext(deps: ContextDeps, question: string, scope: Scope, who: Identity, el: Eligibility): Promise<ContextPassage[]> {
  // scope on with an EMPTY list reads nothing (never the whole library, never the person's own private items)
  if (scope.enabled && scope.sources.length === 0) return [];
  const mine: ContextPassage[] = [];
  const sub = who.sub;
  const usable = !!sub && !sub.startsWith("service:");
  if (usable && el.privateSources && deps.privateEmbed && await hasSources(deps.db, sub)) {
    const hits = await knnHits(deps.db, sub, await deps.privateEmbed(question), "all", PRIVATE_SHARE * 3);
    for (const h of hits) {
      if (mine.length >= PRIVATE_SHARE) break;
      if (scope.enabled && !scope.sources.includes(String(h.source_id).toLowerCase())) continue;
      mine.push(asPassage({ source_id: h.source_id, chunk: Number(h.idx), title: h.title ?? "", text: String(h.snippet ?? "").slice(0, MAX_PASSAGE), kind: "private_source", private: true }));
    }
  }
  // saved thoughts are not sources: a chat listing sources reads none. The thought search is a TEXT match of one phrase, so it is
  // asked once per distinctive word of the question (at most three), the caller's own thoughts only (slot 530 keys it by subject)
  if (usable && el.thoughts && !scope.enabled) {
    const seen = new Set<string>();
    for (const w of keywordsOf(question, 3)) {
      for (const t of await searchOwn(deps.db, sub, w, PRIVATE_SHARE)) {
        const id = String(t.thought_id);
        if (seen.has(id) || mine.length >= PRIVATE_SHARE * 2) continue;
        seen.add(id);
        mine.push(asPassage({ source_id: id, chunk: 0, title: t.title ?? "", text: String(t.snippet_src ?? "").slice(0, MAX_PASSAGE), kind: "thought", private: true }));
      }
    }
  }
  const shared = await sharedPassages(deps, question, scope, Math.max(1, MAX_PASSAGES - mine.length));
  return [...mine, ...shared].slice(0, MAX_PASSAGES);
}

async function choiceContext(deps: ContextDeps, id: string, who: Identity): Promise<ContextPassage[]> {
  const c = await choiceFor(deps.db, id, who);
  if (!c) throw new SubjectRefused("choice");
  const out: ContextPassage[] = [
    asPassage({ source_id: id, chunk: 0, title: "The run", text: `Status: ${c.run_status}\nQuestion the run is about: ${c.run_query}`.slice(0, MAX_PASSAGE), kind: "choice", private: true }),
    asPassage({ source_id: id, chunk: 1, title: "The choice", text: c.question.slice(0, MAX_PASSAGE), kind: "choice", private: true }),
  ];
  c.options.forEach((o, i) => {
    out.push(asPassage({
      source_id: id, chunk: 2 + i, title: `Option: ${o.label}`,
      text: `${o.label}\nLooks into: ${o.looks_into}\nPick this if: ${o.pick_if}`.slice(0, MAX_PASSAGE), kind: "choice", private: true,
    }));
  });
  return out.slice(0, MAX_PASSAGES);
}

async function sourceContext(deps: ContextDeps, id: string, question: string, who: Identity, el: Eligibility): Promise<ContextPassage[]> {
  const s = await sourceFor(deps.db, id, who, el);
  if (!s) throw new SubjectRefused("source");
  if (s.shared) return await sharedPassages(deps, question, { enabled: true, sources: [id] }, MAX_PASSAGES);
  // the caller's own private source: its nearest chunks when the private embedder is on, else its first windows
  let hits: ContextPassage[] = [];
  if (deps.privateEmbed) {
    const rows = await knnHits(deps.db, who.sub, await deps.privateEmbed(question), "all", 50);
    hits = rows.filter((h) => String(h.source_id).toLowerCase() === id.toLowerCase()).slice(0, MAX_PASSAGES)
      .map((h) => asPassage({ source_id: id, chunk: Number(h.idx), title: s.title, text: String(h.snippet ?? "").slice(0, MAX_PASSAGE), kind: "private_source", private: true }));
  }
  if (hits.length) return hits;
  return pickWindows(windowsOf(s.content), question, MAX_PASSAGES)
    .map((w) => asPassage({ source_id: id, chunk: w.idx, title: s.title, text: w.text, kind: "private_source", private: true }));
}

// The context of a chat about a document, the library, a choice or a source. Every path re-checks the subject for the caller.
export async function contextForSubject(
  deps: ContextDeps, room: { subject_kind: SubjectKind; subject_id: string; scope_enabled: boolean; scope_sources: string[] },
  question: string, who: Identity, el: Eligibility = eligibilityOf(who),
): Promise<ContextPassage[]> {
  switch (room.subject_kind) {
    case "document": return await documentContext(deps, room.subject_id, question, who);
    case "library": return await libraryContext(deps, question, { enabled: room.scope_enabled, sources: room.scope_sources }, who, el);
    case "choice": return await choiceContext(deps, room.subject_id, who);
    case "source": return await sourceContext(deps, room.subject_id, question, who, el);
    default: throw new Error("contextForSubject: not a new subject kind");
  }
}

// Where a chat's citations go (the header's "citations go to"): the thing an answer's "add to references" lands on.
export function citationsGoTo(kind: SubjectKind, id: string): { kind: string; id: string | null } {
  switch (kind) {
    case "idea": return { kind: "idea", id };
    case "session": return { kind: "session", id };
    case "document": return { kind: "document", id };
    case "choice": return { kind: "run", id }; // an answer used as a steer lands on the run
    case "source": return { kind: "source", id };
    default: return { kind: "none", id: null }; // the library: nowhere until the person picks a document
  }
}
