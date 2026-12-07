// What the "Only me" tab and the Research screen's private jobs read (rwr-lib-private): the owner-scoped routes
// /workbench/contract/private/* built by rw-owner-private-view. Every call goes through lib/api.ts (same-origin /workbench/* only,
// cache: no-store), for the subject the server resolves: this code names no person and sends no subject, owner or user parameter.
// Nothing read here is kept in the browser (no storage, no cache, no module state), logged, sent to a model, or put in the page title.
//
// Paging: claims and jobs page on `next`. A list is read until `next` is null, so every row of the owner is seen (a list that stops
// at the first page hides most of the owner's rows: the review lesson of rw-owner-private-view). Each row is kept once (by id), a
// cursor the server repeats ends the read (so a stuck cursor cannot loop for ever) and the end is SAID: the screen shows "not read to
// the end" when it is not. Moved sources (email bodies, podcast transcripts) are LISTED page by page
// (rw-private-sources-list: sourcesPage, one page at a time on `next`; the person asks for the next with "Load more") and, separately, SEARCHED
// (searchSources: the words in them). The list shows no count of what has not been loaded.
// A 200 that is not the route's shape is a FAILED read, never an empty list.
import { api, ApiError } from "../../lib/api";

export const BASE = "/workbench/contract/private";
export const PAGE = 100; // the page size asked for (the route allows 200)
export const MAX_PAGES = 1000;
export const LIST_PAGE = 50; // the page size asked for the moved-sources list (the route allows 200)
export const HITS_MAX = 50; // the most the source search returns (the route's own cap)
export const MIN_QUERY = 2;

export type PrivSource = { id: string; title: string; kind: string; created_at: string };
export type PrivClaim = {
  id: string; kind: "private" | "mixed" | string; text: string; status: string; epistemic_tag: string; confidence: number; contradicted: boolean; created_at: string;
  private_sources: PrivSource[]; private_parents: { id: string; text: string }[]; shared_sources: { id: string; title: string; url: string }[];
};
export type PrivListed = { id: string; title: string; kind: string; created_at: string; snippet: string };
export type PrivHit = { source_id: string; title: string; kind: string; created_at: string; idx: number; snippet: string; score: number };
export type PrivJob = { id: string; root_job_id: string | null; created_at: string; state: string; query: string | null };
export type PrivJobText = { id: string; query: string | null; result: Record<string, unknown> | null; progress: Record<string, unknown> | null; error: string | null };
// next: the cursor, null = the end, undefined = the answer's `next` was missing or not a string/null (the schema requires one of those)
export type Page<T> = { rows: T[]; next: string | null | undefined; signIn: boolean };
export type ReadAll<T> = { rows: T[]; complete: boolean; signIn: boolean };

const str = (v: unknown, what: string): string => { if (typeof v !== "string") throw new Error("unexpected answer: " + what); return v; };
const strOr = (v: unknown, d = ""): string => (typeof v === "string" ? v : d);
const strOrNull = (v: unknown): string | null => (typeof v === "string" ? v : null);
const nextOf = (v: unknown): string | null | undefined => (typeof v === "string" ? v : v === null ? null : undefined);
const recOrNull = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

function sourceRef(x: any): PrivSource {
  return { id: str(x?.id, "source id"), title: strOr(x?.title), kind: strOr(x?.kind, "other"), created_at: strOr(x?.created_at) };
}
export function claimOf(c: any): PrivClaim {
  if (!c || typeof c !== "object") throw new Error("unexpected answer: claim");
  return {
    id: str(c.id, "claim id"), kind: strOr(c.kind, "private"), text: strOr(c.text), status: strOr(c.status, "active"), epistemic_tag: strOr(c.epistemic_tag),
    confidence: typeof c.confidence === "number" ? c.confidence : 0, contradicted: c.contradicted === true, created_at: strOr(c.created_at),
    private_sources: (Array.isArray(c.private_sources) ? c.private_sources : []).map(sourceRef),
    private_parents: (Array.isArray(c.private_parents) ? c.private_parents : []).map((p: any) => ({ id: str(p?.id, "parent id"), text: strOr(p?.text) })),
    shared_sources: (Array.isArray(c.shared_sources) ? c.shared_sources : []).map((s: any) => ({ id: str(s?.id, "shared source id"), title: strOr(s?.title), url: strOr(s?.url) })),
  };
}
function jobOf(j: any): PrivJob {
  if (!j || typeof j !== "object") throw new Error("unexpected answer: job");
  return { id: str(j.id, "job id"), root_job_id: strOrNull(j.root_job_id), created_at: strOr(j.created_at), state: strOr(j.state), query: strOrNull(j.query) };
}
function hitOf(h: any): PrivHit {
  if (!h || typeof h !== "object") throw new Error("unexpected answer: hit");
  return { source_id: str(h.source_id, "source id"), title: strOr(h.title), kind: strOr(h.kind, "other"), created_at: strOr(h.created_at), idx: Number.isInteger(h.idx) ? h.idx : 0, snippet: strOr(h.snippet), score: typeof h.score === "number" ? h.score : 0 };
}
function checkPrivate(data: any): void {
  if (!data || typeof data !== "object" || data.private !== true) throw new Error("unexpected answer: not a private view");
}

const qs = (o: Record<string, string | number | undefined | null>) => {
  const p = Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== "").map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`);
  return p.length ? "?" + p.join("&") : "";
};

export async function claimsPage(o: { q?: string; kind?: string; before?: string | null }): Promise<Page<PrivClaim>> {
  const { data } = await api("GET", `${BASE}/claims${qs({ q: o.q, kind: o.kind && o.kind !== "all" ? o.kind : undefined, before: o.before, limit: PAGE })}`);
  checkPrivate(data);
  if (!Array.isArray(data.claims)) throw new Error("unexpected answer: claims");
  return { rows: data.claims.map(claimOf), next: nextOf(data.next), signIn: data.sign_in_required === true };
}
export async function jobsPage(before: string | null): Promise<Page<PrivJob>> {
  const { data } = await api("GET", `${BASE}/jobs${qs({ before, limit: PAGE })}`);
  checkPrivate(data);
  if (!Array.isArray(data.jobs)) throw new Error("unexpected answer: jobs");
  return { rows: data.jobs.map(jobOf), next: nextOf(data.next), signIn: data.sign_in_required === true };
}

function listedOf(x: any): PrivListed {
  return { id: str(x?.id, "source id"), title: strOr(x?.title), kind: strOr(x?.kind, "other"), created_at: strOr(x?.created_at), snippet: strOr(x?.snippet) };
}
/** One page of the owner's moved sources, newest first (GET /private/sources/list). `next` null = the last page; the caller keeps the
 *  rows, asks for the next page only when the person does, and never shows a count of what it has not loaded. */
export async function sourcesPage(kind: string, before: string | null): Promise<Page<PrivListed>> {
  const { data } = await api("GET", `${BASE}/sources/list${qs({ kind: kind !== "all" ? kind : undefined, before, limit: LIST_PAGE })}`);
  checkPrivate(data);
  if (!Array.isArray(data.sources)) throw new Error("unexpected answer: sources");
  return { rows: data.sources.map(listedOf), next: nextOf(data.next), signIn: data.sign_in_required === true };
}

/** One page after another until `next` is null. `onRows` is told the rows so far after every page (so the screen shows them as they
 *  come); `live()` false stops the read (another filter or another person: nothing more is asked or kept). */
export async function readAll<T extends { id: string }>(
  one: (before: string | null) => Promise<Page<T>>, onRows: (rows: T[], signIn: boolean) => void, live: () => boolean,
): Promise<ReadAll<T>> {
  const byId = new Map<string, T>();
  const cursors = new Set<string>();
  let before: string | null = null, signIn = false, complete = false;
  for (let i = 0; i < MAX_PAGES; i++) {
    const pg = await one(before);
    if (!live()) return { rows: [...byId.values()], complete: false, signIn };
    signIn = signIn || pg.signIn;
    for (const r of pg.rows) if (!byId.has(r.id)) byId.set(r.id, r); // each row once, in the order the server sent them
    onRows([...byId.values()], signIn);
    if (pg.next === undefined) break; // no usable `next` (missing or not a string): not the end, so the read is NOT complete
    if (pg.next === null) { complete = true; break; }
    if (cursors.has(pg.next)) break; // the server handed back a cursor it had given before: the end of what can be read
    cursors.add(pg.next);
    before = pg.next;
  }
  return { rows: [...byId.values()], complete, signIn };
}
export const readAllClaims = (o: { q?: string; kind?: string }, onRows: (r: PrivClaim[], s: boolean) => void, live: () => boolean) =>
  readAll<PrivClaim>((before) => claimsPage({ ...o, before }), onRows, live);
export const readAllJobs = (onRows: (r: PrivJob[], s: boolean) => void, live: () => boolean) => readAll<PrivJob>(jobsPage, onRows, live);

/** The owner's moved sources matching the words, best first. One row per source (the best matching part first, the others kept as
 *  `parts`). `unavailable` = the route said so (503). */
export type SourceMatch = { id: string; title: string; kind: string; created_at: string; snippet: string; parts: { idx: number; snippet: string }[] };
export type SourceSearch = { matches: SourceMatch[]; signIn: boolean; atCap: boolean };
export async function searchSources(q: string, kind: string): Promise<SourceSearch> {
  const { data } = await api("GET", `${BASE}/sources${qs({ q, mode: "text", kind: kind !== "all" ? kind : undefined, limit: HITS_MAX })}`);
  checkPrivate(data);
  if (!Array.isArray(data.hits)) throw new Error("unexpected answer: hits");
  const hits: PrivHit[] = data.hits.map(hitOf);
  const by = new Map<string, SourceMatch>();
  for (const h of hits) {
    const m = by.get(h.source_id);
    if (m) { if (!m.parts.some((p) => p.idx === h.idx)) m.parts.push({ idx: h.idx, snippet: h.snippet }); }
    else by.set(h.source_id, { id: h.source_id, title: h.title, kind: h.kind, created_at: h.created_at, snippet: h.snippet, parts: [{ idx: h.idx, snippet: h.snippet }] });
  }
  return { matches: [...by.values()], signIn: data.sign_in_required === true, atCap: hits.length >= HITS_MAX };
}

/** A job's own text. null = not available (the owner's own job that is gone, and anyone else's, are the one 404). */
export async function readJobText(id: string): Promise<PrivJobText | null> {
  try {
    const { data } = await api("GET", `${BASE}/jobs/${encodeURIComponent(id)}`);
    checkPrivate(data);
    const j = data.job;
    if (!j || typeof j !== "object") throw new Error("unexpected answer: job text");
    return { id: str(j.id, "job id"), query: strOrNull(j.query), result: recOrNull(j.result), progress: recOrNull(j.progress), error: strOrNull(j.error) };
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return null;
    throw e;
  }
}

// ── plain words ──
export const KIND_WORDS: Record<string, string> = { private: "Private", mixed: "Mixed" };
export const SOURCE_KIND: Record<string, string> = { email: "Email", podcast: "Podcast", other: "Source" };
export const sourceKind = (k: string) => SOURCE_KIND[k] ?? "Source";

/** A snippet's inert markers (<<HL>> ... <</HL>>) as parts: text is ESCAPED by React, the markers only choose which part is marked. */
export function snippetParts(s: string): { text: string; hit: boolean }[] {
  const out: { text: string; hit: boolean }[] = [];
  let hit = false;
  for (const piece of s.split(/(<<HL>>|<<\/HL>>)/)) {
    if (piece === "<<HL>>") hit = true;
    else if (piece === "<</HL>>") hit = false;
    else if (piece !== "") out.push({ text: piece, hit });
  }
  return out;
}
export const day = (iso: string) => (/^\d{4}-\d\d-\d\d/.test(iso) ? iso.slice(0, 10) : "");
export const sourceHref = (id: string) => `/library?source=${encodeURIComponent(id)}&from=private`;
