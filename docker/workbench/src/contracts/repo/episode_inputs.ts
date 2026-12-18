// rwr-episode-from: resolving "make an episode from <kind> <id>" - on the REQUESTER's side only.
//
// Every resolver here takes the identity seam's subject (who.sub, never a user the caller names) and returns the
// material of THAT user's own thing, or null. A thing that is another user's, a thing that does not exist, an id that
// cannot exist and a kind that has no such thing all answer the same null, and the caller turns it into one NotFound
// with one sentence - so a refusal for another user's row reads exactly as a missing one (timing aside).
//
// What a resolver returns is the text the script writer will read and the list of items that text came from, each
// marked (private / cloud): the list a later share step shows the owner before anything becomes visible to others.
// Nothing here writes a row. The caller (podcasts.ts createRequest) records the material on the request row, which only
// its requester reads; it is never written to a shared row.
//
// THE REQUEST BOUNDARY: the only way personal text leaves the private side toward the shared research store is the
// research service's derived door (repo/research_start.ts). An episode does not use it and does not need to: its script
// is written from the requester's own material by the local gateway alias on the podcast service's own key, and the
// result is an episode private to its owner. No resolver below, and no code in this item, sends material to the
// research service, the shared search or any shared row.
import type { Db } from "../db.ts";
import type { Identity } from "../../middleware/identity.ts";
import { FOREIGN_JOB } from "../../documents/ownership.ts";
import { CLAIMS_LISTED_MAX, type DisclosureItem, type FromRef, item, labelOf } from "../logic/episode_inputs.ts";
import { clipText, compose, type Options, type Parts, TEXT_MAX } from "../logic/pod_about.ts";
import { ideaSources, runSources, type SourceList } from "./episode_sources.ts";
import { ownPrivateReportClaims } from "./ideas.ts";
import { OWN_QUERY } from "./sessions.ts";

export interface Material {
  title: string;
  text: string;
  items: DisclosureItem[];
}

export interface ResolveDeps {
  db: Db;
  /** the owner's document as theirs, or null (injected by src/app.ts, as research_start's readDoc) */
  readOwnDocument?: (path: string, who: Identity) => Promise<{ path: string; content: string } | null>;
}

export { TEXT_MAX };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const clip = (s: string) => clipText(s);
const NO_SOURCES: SourceList = { sources: [], total: 0 };

// rwr-pod-about-api: a resolver returns the PARTS of the owner's thing (the thing, the claims the owner could tick, the text blocks around
// them); compose() (logic/pod_about.ts) turns parts and the person's options into the material. The preview and the request both go
// through it, so what is shown is what is recorded.
type Resolver = (d: ResolveDeps, who: Identity, id: string) => Promise<Parts | null>;
const claimLine = (t: string) => `- ${t}`;
// An administrator acting as another person is refused that person's PRIVATE claims (operator 2026-12-06; rule D2, routes/claim_owner.ts): the
// two facts of the identity seam, nothing else. The thing itself is still theirs to read through the seam as before; only the private-report
// claims (and a run's owner-only result) are withheld, so under act-as there is nothing private to list, tick or send.
const actingAsAnother = (who: Identity): boolean => !!who.impersonating || who.actor !== who.sub;
// the owner's private-report claims come back in no stated order: a stable one (text, then id) makes the list, the cut at CLAIMS_LISTED_MAX and the
// script text the same every time, so the preview and the request that follows it agree
const stable = <T extends { id: string; text: string }>(xs: T[]): T[] => [...xs].sort((a, b) => (a.text < b.text ? -1 : a.text > b.text ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

const idea: Resolver = async (d, who, id) => {
  if (!UUID.test(id)) return null;
  const row = (await d.db.query<{ id: string; title: string; summary: string }>(
    `SELECT id::text AS id, title, summary FROM public.ideas WHERE id = $1::uuid AND owner_sub = $2`, [id, who.sub],
  ))[0];
  if (!row) return null;
  const claims = actingAsAnother(who) ? [] : stable(await ownPrivateReportClaims(d.db, row.id, who.sub));
  const src = await ideaSources(d.db, row.id); // shared active sources the owner added to the idea: shared knowledge, nothing private
  // the script is given exactly the claims the owner is shown (never more than the list): the rest are left out of both
  const used = claims.slice(0, CLAIMS_LISTED_MAX);
  return {
    title: row.title || labelOf(row.summary), head: [item("idea", row.id, row.title || row.summary)], pre: [row.summary],
    candidates: used.map((c) => ({ item: item("claim", c.id, c.text), block: c.text })), claimsTotal: claims.length, claimsInText: true, post: [],
    sources: src.sources, sourcesTotal: src.total,
  };
};

const report: Resolver = async (d, who, id) => {
  if (!UUID.test(id)) return null;
  // operator 2026-12-17: a PRIVATE report is the person's alone: an administrator acting as them is refused it entirely, a missing thing to them (preview and request)
  if (actingAsAnother(who)) return null;
  const row = (await d.db.query<{ id: string; idea_id: string | null; title: string; content: string }>(
    `SELECT id::text AS id, idea_id::text AS idea_id, title, content FROM public.research_private_reports WHERE id = $1::uuid AND owner_sub = $2`,
    [id, who.sub],
  ))[0];
  if (!row) return null;
  // the claims drawn from the idea's private reports are the owner's (slot 570): the owner-checked read, as the idea's own
  const claims = row.idea_id ? stable(await ownPrivateReportClaims(d.db, row.idea_id, who.sub)) : [];
  const src = row.idea_id ? await ideaSources(d.db, row.idea_id) : NO_SOURCES; // the idea this report belongs to (the owner's: the report row is theirs)
  return {
    title: row.title || labelOf(row.content), head: [item("report", row.id, row.title || row.content)], pre: [row.content],
    candidates: claims.slice(0, CLAIMS_LISTED_MAX).map((c) => ({ item: item("claim", c.id, c.text), block: c.text })), claimsTotal: claims.length,
    claimsInText: false, post: [], sources: src.sources, sourcesTotal: src.total,
  };
};

const run: Resolver = async (d, who, id) => {
  if (!UUID.test(id)) return null;
  // the caller's own FINISHED run: a recorded prompt of theirs on the job or its root, or the refinery of their idea;
  // and not foreign by the one rule every job read uses (documents/ownership.ts FOREIGN_JOB)
  // the run's question is read through the one rule (OWN_QUERY, repo/sessions.ts), never as a bare column
  const row = (await d.db.query<{ id: string; question: string; result: Record<string, unknown> | null }>(
    `SELECT j.id::text AS id, ${OWN_QUERY("j", "$2", who, "$4")} AS question, j.result FROM public.research_jobs j
      WHERE j.id = $1::uuid AND j.status = 'done'
        AND NOT ${FOREIGN_JOB("j", "$2", "$3")}
        AND (EXISTS (SELECT 1 FROM public.research_prompts p WHERE p.job_id IN (j.id, COALESCE(j.root_job_id, j.id)) AND p.owner_sub = $2)
             OR EXISTS (SELECT 1 FROM public.ideas i WHERE i.id = j.refinery_id AND i.owner_sub = $2))`,
    [id, who.sub, who.key, who.actor ?? who.sub],
  ))[0];
  if (!row) return null;
  let result = row.result;
  if (!actingAsAnother(who)) try { // the owner's own text of a run started from personal data lives in the owner-only store (slot 440)
    const own = (await d.db.query<{ result: Record<string, unknown> | null }>(`SELECT result FROM public.inlet_private_job($1::uuid, $2)`, [row.id, who.sub]))[0];
    if (own?.result) result = own.result;
  } catch { /* slot 440 absent or not readable by this role: the shared text is all there is */ }
  // the script is given exactly the claims the owner is shown (never more than the list)
  const claims = (Array.isArray(result?.claims) ? (result!.claims as { text?: unknown }[]).map((c) => (typeof c?.text === "string" ? c.text : "")).filter(Boolean) : []).slice(0, CLAIMS_LISTED_MAX);
  const prose = ["synthesis", "prose_synthesis", "summary"].map((k) => result?.[k]).find((v) => typeof v === "string" && v) as string | undefined;
  const gaps = Array.isArray(result?.gaps) ? (result!.gaps as unknown[]).filter((g): g is string => typeof g === "string") : [];
  const cited = (Array.isArray(result?.cited_sources) ? (result!.cited_sources as unknown[]) : []).map((x) => (x && typeof x === "object" ? (x as { url?: unknown }).url : null)).filter((u): u is string => typeof u === "string");
  const src = await runSources(d.db, cited);
  const title = row.question ? labelOf(row.question) : "A research run";
  const pre = [row.question ? `Question: ${row.question}` : "", prose ?? ""];
  const post = [gaps.length ? `Still open: ${gaps.join("; ")}` : ""];
  if (![...pre, ...claims.map(claimLine), ...post].filter(Boolean).join("\n\n").trim()) return null; // nothing to talk about is the same as nothing there
  return {
    title, head: [item("run", row.id, title)], pre, candidates: claims.map((c, i) => ({ item: item("claim", `${row.id}#${i}`, c), block: claimLine(c) })),
    claimsTotal: claims.length, claimsInText: true, post, sources: src.sources, sourcesTotal: src.total,
  };
};

const document: Resolver = async (d, who, id) => {
  if (!d.readOwnDocument) return null;
  const doc = await d.readOwnDocument(id, who).catch(() => null);
  if (!doc) return null;
  const title = (/^#\s+(.+)$/m.exec(clip(doc.content))?.[1] ?? "").trim() || doc.path.split("/").pop() || "A document";
  return { title, head: [item("document", doc.path, title)], pre: [doc.content], candidates: [], claimsTotal: 0, claimsInText: false, post: [], document: clip(doc.content), sources: [], sourcesTotal: 0 };
};

// a topic is shared knowledge (an entity or notebook page of the wiki): nothing private in it. Its page is still the input
// the episode was made from, and wiki_pages has no metadata column to carry the cloud tag, so the page is recorded as an item
// that stays unreachable from cloud (rwr-episode-cloud-tag, tester attempt 1 Case 11): listed, never omitted.
// A person's note (class note) is theirs, not a topic; a page the privacy guards withheld has no row at all.
const topic: Resolver = async (d, _who, id) => {
  const row = (await d.db.query<{ slug: string; title: string; body: string }>(
    `SELECT slug, title, body FROM public.wiki_pages WHERE slug = $1 AND page_class IN ('entity', 'notebook')`, [id],
  ))[0];
  if (!row || !row.body.trim()) return null;
  return { title: row.title || row.slug, head: [item("topic", row.slug, row.title || row.slug, "unreachable")], pre: [row.body], candidates: [], claimsTotal: 0, claimsInText: false, post: [], sources: [], sourcesTotal: 0 };
};

// the resolvers by kind: the registry's workbench half (logic/episode_inputs.ts KINDS names the same kinds, and
// episode_inputs_test.ts proves the two agree). `discussion` has none until its store exists.
const PARTS: Record<string, Resolver> = { run, report, document, idea, topic };
// each kind's material with no options: what a request has always held (the thing and every claim it lists)
export type MaterialResolver = (d: ResolveDeps, who: Identity, id: string) => Promise<Material | null>;
export const RESOLVERS: Record<string, MaterialResolver> = Object.fromEntries(Object.entries(PARTS).map(([kind, r]) => [kind, async (d: ResolveDeps, who: Identity, id: string) => {
  const parts = await r(d, who, id);
  if (!parts) return null;
  const { m } = compose(parts, kind, {});
  return m ? { title: parts.title, text: clip(m.text), items: m.items } : null;
}]));

/** The owner's thing as parts, or null (another user's, a missing one, an id that cannot exist and a kind with no such thing: one answer). */
export async function resolveParts(d: ResolveDeps, who: Identity, from: FromRef): Promise<Parts | null> {
  const r = Object.hasOwn(PARTS, from.kind) ? PARTS[from.kind] : null;
  return r ? await r(d, who, from.id) : null;
}

export class UnknownChosen extends Error {}

/** The material of a thing under the person's options, or null when the thing is not the owner's. A chosen id that is not one of the
 *  owner's own candidates throws UnknownChosen (the caller answers it as a missing thing). With no options this is what a request
 *  has always held. */
export async function resolveFrom(d: ResolveDeps, who: Identity, from: FromRef, opts: Options = {}): Promise<Material | null> {
  const parts = await resolveParts(d, who, from);
  if (!parts) return null;
  const { m, unknown } = compose(parts, from.kind, opts);
  if (unknown.length || !m) throw new UnknownChosen();
  return { title: parts.title, text: clip(m.text), items: m.items };
}
