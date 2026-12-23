/**
 * THE REQUEST BOUNDARY (research-workbench rw-boundary-core, plan 09 sections 2-5, PD0a; operator 2026-11-04,
 * "PD0: approved", defaults D1-D12). Research formed from personal data reaches the shared store only as a
 * de-personalised request: `formDerivedRequest` forms it, `insertDerivedJob` writes it (the ONLY writer of
 * research_jobs.request_kind = 'derived'; slot 420's guard refuses a derived job that carries anything personal),
 * and the private hand-back (research_handbacks, owner-only) ties it to its owner.
 *
 * What a derived request carries (and nothing else): a question and a topic made of allow-listed tokens
 * (boundary-gate.ts), canonical public links each fetched anonymously with success, and the boundary stamp. Never
 * a field of the item, the owner, the inlet id or revision, a callback, a thread root or seed content: the
 * research service fetches the public links itself when it runs the job.
 *
 * The model only PROPOSES (deps.propose: the local model through the research service's LiteLLM key, tagged
 * `request-boundary`, D9); the pure gate DECIDES; the title template is the fallback. A refusal starts no job.
 */
import {
  BOUNDARY_VERSION, canonicalLink, cleanText, deniedIn, denySet, type Evidence, gate, type GateCode, lexicon, type Lexicon,
  linkPathRefusal, MAX_TOPIC_CHARS, noteFacts, ownerGate, type PublicPage, templateQuestion, tokens, topicGate, topicOf,
} from "./boundary-gate.ts";
import { judgeAddresses } from "./intake-fetch.ts";
import { type Budget, DEPTH_NAMES, type DepthName, resolveDepth, runCeilings } from "./depth.ts";

export type InletKind = "idea" | "gmail" | "google_activity" | "brainstorm" | "document" | "chat";
export type Purpose = "idea-research" | "digest-article" | "digest-gap" | "brainstorm-gap" | "user-start";
export const INLET_KINDS: ReadonlySet<string> = new Set(["idea", "gmail", "google_activity", "brainstorm", "document", "chat"]);
export const PURPOSES: ReadonlySet<string> = new Set(["idea-research", "digest-article", "digest-gap", "brainstorm-gap", "user-start"]);
/** rwr-research-start-api: the item kinds a user's start sends (attach to nothing = chat; a document) */
export const USER_START_KINDS: ReadonlySet<string> = new Set(["chat", "document"]);

export interface PersonalItem {
  kind: InletKind;
  id: string;                       // the private id (idea id, gmail id, MM post id) - hand-back only
  revision?: number;
  owner_sub: string;                // never 'service:*', never blank
  fields: Record<string, string>;   // the personal text - transient, never stored by this module
  links: string[];                  // URLs found in the item - candidates for public links
  identity?: string[];              // extra identity strings the caller knows (a Mattermost username)
}

export interface DerivedRequest {
  question: string;                 // <= 300 chars
  topic: string;                    // <= 80 chars
  links: string[];                  // canonical, anonymously fetched, public
  /** rwr-research-sources attempt 2: where those links led after redirects (only when different); checked by the
   *  start door, never stored */
  final_links?: string[];
  purpose: Purpose;
  // round 2 (TF4): the evidence snapshot rides on the stamp - the run-time fetch uses a page only if its hash matches
  boundary: { version: string; lexicon: string; verdict_id: string; evidence: Array<{ url: string; sha256: string }> };
}

export type Refusal = "no_owner" | "no_public_evidence" | "no_candidate_passed" | "identity_token" | "link_not_public" | "link_lookup_failed" | "empty";

/** The gate record: hashes and codes only, never the personal text (it is what the hand-back's `verdict` holds). */
export interface GateRecord {
  boundary_version: string;
  lexicon_version: string;
  purpose: Purpose;
  accepted_by: "model" | "template" | "owner" | null;
  /** rw-idea-topics-first: how many of the question's words were the OWNER's own topic words (the relaxation); absent = 0 */
  owned?: number;
  candidate_sha256: string | null;
  evidence: Array<{ url: string; sha256: string }>;
  refusal: Refusal | null;
  tried: number;
  codes: Array<GateCode | "ok">;
  links_dropped: number;
  /** rw-link-lookup-repair: how many of the dropped links could not be looked up at all (no name-lookup service
   *  answered): not a verdict on those links, they can be tried again. Absent = 0. */
  lookup_failed?: number;
  /** rw-link-lookup-repair (attempt 2, D2): how many names were really looked up (the resolver was asked). A link refused
   *  before any lookup (an id or identity in its path, a private host, a non-canonical link) is not one. Absent = 0. */
  lookups?: number;
}

export type BoundaryVerdict =
  | { ok: true; request: DerivedRequest; record: GateRecord; verdict_id: string }
  | { ok: false; refusal: Refusal; record: GateRecord; verdict_id: string; owner_view: OwnerView | null };

/** What only the owner sees on a refused idea (awaiting_owner, PD0b's review): the best candidate and its failing
 *  tokens. RLS-scoped to the owner in research_handbacks.owner_view; never in a shared row. */
export interface OwnerView { candidate: string; failing: string[]; code: GateCode | Refusal }

export interface BoundaryDeps {
  propose: (item: PersonalItem, evidence: Evidence) => Promise<string[]>;
  /** finalUrl (rwr-research-sources attempt 2): where the link led after redirects, when it differs */
  fetchPublic: (url: string) => Promise<{ title: string; text: string; finalUrl?: string } | null>;
  identity: (owner_sub: string) => Promise<string[]>;
  /** round 2 (TF6): the host's addresses (A + AAAA); a link whose host resolves to any private, loopback, link-local or
   *  reserved address (or does not resolve) is refused before its fetch (intake-fetch.ts judgeAddresses). */
  resolve: (host: string) => Promise<string[]>;
  lexicon?: Lexicon;
  /** rw-idea-topics-first: the SAME proposer call path as `propose` (the local model through the research service's
   *  LiteLLM key, tag request-boundary, JSON mode, the boundary's timeout), raw: the model's answer text. The idea path
   *  asks it for the idea's topics and for one question per topic. Absent = no model (every answer empty). */
  ask?: (system: string, user: string) => Promise<string>;
}

export const MAX_LINKS = 5;
export const MAX_CANDIDATES = 3;

/** round 2 (TF6): every address the link's host resolves to is public (judgeAddresses: IPv4 private / loopback /
 *  link-local / CGNAT / reserved, IPv6 outside global unicast, an empty answer - all refused). */
export async function publicAddress(url: string, deps: Pick<BoundaryDeps, "resolve">): Promise<boolean> {
  return (await lookupAddress(url, deps)) === "public";
}

/** rw-link-lookup-repair: the three outcomes of looking up a link's name. `lookup_failed` = the resolver gave no
 *  usable answer (it threw: LookupUnavailable); it is NOT `not_public` (an answer was judged: private, mixed, empty,
 *  no such name) and never `public`. The link is not opened for either of the last two; only the first can be retried. */
export type AddressVerdict = "public" | "not_public" | "lookup_failed";
export async function lookupAddress(url: string, deps: Pick<BoundaryDeps, "resolve">): Promise<AddressVerdict> {
  let host: string;
  try { host = new URL(url).hostname.toLowerCase().replace(/\.+$/, ""); } catch { return "not_public"; }
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return judgeAddresses(host, [host]).ok ? "public" : "not_public";
  let addrs: string[];
  try { addrs = await deps.resolve(host); } catch { return "lookup_failed"; }
  return judgeAddresses(host, addrs).ok ? "public" : "not_public";
}

/** The run-time re-check of a link a run is about to use (index.ts, the derived run's seeds): use it only when its name
 *  still resolves to public addresses only. A lookup that failed is not "public" (fail closed) and says so. */
export async function recheckLink(url: string, deps: Pick<BoundaryDeps, "resolve">): Promise<{ use: true } | { use: false; why: "lookup_failed" | "not_public" }> {
  const v = await lookupAddress(url, deps);
  return v === "public" ? { use: true } : { use: false, why: v };
}

/** Why no public page was gathered: a lookup that failed for any link is its own reason (try again later), else the
 *  caller's `otherwise` (the link was not public, or there was no link). */
function noPageRefusal(record: GateRecord, otherwise: Refusal): Refusal {
  return (record.lookup_failed ?? 0) > 0 ? "link_lookup_failed" : otherwise;
}

export async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Canonical JSON (keys sorted) - the verdict id is its sha256, so equal records have equal ids. */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v ?? null);
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).sort().filter((k) => o[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(",")}}`;
}

const BAD_SUB = /^(service|system|anonymous):/i;

/** What formDerivedRequest and formIdeaResearch share: the owner check, the public links (fetched, a snapshot), the
 *  DENY set, the evidence, the personal texts - and the verdict record they both fill. */
interface Prepared {
  lex: Lexicon; record: GateRecord; pages: PublicPage[]; finalOf: Map<string, string>; deny: ReturnType<typeof denySet>;
  ev: Evidence; personal: string[]; purpose: Purpose;
}
const refusalVerdict = async (record: GateRecord, refusal: Refusal, ownerView: OwnerView | null): Promise<BoundaryVerdict & { ok: false }> => {
  record.refusal = refusal;
  return { ok: false, refusal, record, verdict_id: await sha256Hex(canonicalJson(record)), owner_view: ownerView };
};

async function prepare(item: PersonalItem, purpose: Purpose, deps: BoundaryDeps): Promise<{ ok: true; p: Prepared } | { ok: false; verdict: BoundaryVerdict & { ok: false } }> {
  const lex = deps.lexicon ?? lexicon();
  const record: GateRecord = {
    boundary_version: BOUNDARY_VERSION, lexicon_version: lex.version, purpose, accepted_by: null, candidate_sha256: null,
    evidence: [], refusal: null, tried: 0, codes: [], links_dropped: 0,
  };
  const refuse = async (refusal: Refusal) => ({ ok: false as const, verdict: await refusalVerdict(record, refusal, null) });
  const owner = String(item.owner_sub ?? "").trim();
  if (!owner || BAD_SUB.test(owner)) return refuse("no_owner");
  const fields = Object.fromEntries(Object.entries(item.fields ?? {}).map(([k, v]) => [k, String(v ?? "")]));
  const rawLinks = (item.links ?? []).map((l) => String(l ?? "")).filter(Boolean);
  if (!Object.values(fields).some((v) => v.trim()) && !rawLinks.length) return refuse("empty");

  // round 2 (TF3): the identity / id part of DENY is known before any link is judged - a link whose path carries one
  // is refused before its fetch (the link-token part of DENY needs the public set, so it comes after)
  const identity = [...(await deps.identity(owner).catch(() => [] as string[])), ...(item.identity ?? [])].map(String);
  const baseDeny = denySet({ ownerSub: owner, identity, fields, links: [], publicLinks: [], id: item.id });
  // the public links: canonical, not on the private-host list, a public address, no id or identity in the path,
  // fetched anonymously with success (a snapshot)
  const pages: PublicPage[] = [];
  const finalOf = new Map<string, string>();   // rwr-research-sources attempt 2: link -> where it led
  const seen = new Set<string>();
  let asked = 0; // names really looked up (the resolver was asked)
  const counting = { ...deps, resolve: (h: string) => { asked++; return deps.resolve(h); } };
  for (const l of rawLinks) {
    const c = canonicalLink(l);
    if (!("url" in c) || seen.has(c.url)) { if (!("url" in c)) record.links_dropped++; continue; }
    seen.add(c.url);
    if (pages.length >= MAX_LINKS || linkPathRefusal(c.url, baseDeny)) { record.links_dropped++; continue; }
    const look = await lookupAddress(c.url, counting);
    if (look !== "public") {
      record.links_dropped++;
      if (look === "lookup_failed") record.lookup_failed = (record.lookup_failed ?? 0) + 1;
      continue;
    }
    const got = await deps.fetchPublic(c.url).catch(() => null);
    if (!got || !String(got.text ?? "").trim()) { record.links_dropped++; continue; }
    const title = String(got.title ?? ""), text = String(got.text ?? "");
    pages.push({ url: c.url, title, text, sha256: await sha256Hex(`${title}\n${text}`) });
    if (got.finalUrl && got.finalUrl !== c.url) finalOf.set(c.url, String(got.finalUrl));
  }
  if (asked) record.lookups = asked;
  record.evidence = pages.map((p) => ({ url: p.url, sha256: p.sha256 }));
  if (purpose === "digest-article" && !pages.length) return refuse(rawLinks.length ? noPageRefusal(record, "link_not_public") : "no_public_evidence");

  const deny = denySet({ ownerSub: owner, identity, fields, links: rawLinks, publicLinks: pages.map((p) => p.url), id: item.id });
  return { ok: true, p: { lex, record, pages, finalOf, deny, ev: { pages }, personal: Object.values(fields), purpose } };
}

type Candidate = { q: string; topic: string | null; by: "model" | "template"; owned?: ReadonlySet<string> };

/** One candidate through the gate; accepted, the verdict of its derived request (its own copy of the record). */
async function judge(p: Prepared, cand: Candidate): Promise<{ ok: true; verdict: BoundaryVerdict & { ok: true } } | { ok: false; code: GateCode | "identity_token"; tokens: string[] }> {
  const { record, ev, deny, lex, personal, pages, finalOf, purpose } = p;
  record.tried++;
  const owned = cand.owned ?? new Set<string>();
  const g = gate(cleanText(cand.q).trim(), ev, deny, lex, personal, owned);
  record.codes.push(g.ok ? "ok" : g.code);
  if (!g.ok) return { ok: false, code: g.code, tokens: g.tokens };
  // round 2 (TF1): the stored question IS the string the gate judged (cleanText: no invisible characters)
  const question = cleanText(cand.q).trim();
  const topic = (cand.topic ?? (pages[0] ? templateQuestion(pages[0].title, deny)?.topic : null) ?? topicOf(question)) || topicOf(question);
  // belt and braces (section 2.3, "an identity token present after the fallback"): neither string holds a DENY token
  if (deniedIn(question, deny).size || deniedIn(topic, deny).size || question !== cleanText(question)) return { ok: false, code: "identity_token", tokens: [] };
  const usedOwned = tokens(question).filter((w) => owned.has(w)).length;
  const rec: GateRecord = { ...record, evidence: [...record.evidence], codes: [...record.codes], accepted_by: cand.by, candidate_sha256: await sha256Hex(question), ...(usedOwned ? { owned: usedOwned } : {}) };
  const verdict_id = await sha256Hex(canonicalJson(rec));
  return {
    ok: true,
    verdict: {
      ok: true, record: rec, verdict_id,
      request: { question, topic, links: pages.map((x) => x.url), final_links: pages.flatMap((x) => finalOf.has(x.url) ? [finalOf.get(x.url)!] : []), purpose, boundary: { version: BOUNDARY_VERSION, lexicon: lex.version, verdict_id, evidence: rec.evidence } },
    },
  };
}

export async function formDerivedRequest(item: PersonalItem, purpose: Purpose, deps: BoundaryDeps): Promise<BoundaryVerdict> {
  const pr = await prepare(item, purpose, deps);
  if (!pr.ok) return pr.verdict;
  const p = pr.p;
  const { record, pages, deny } = p;

  // candidates: the model's (not for an article: the article is the subject, the template is the question), then
  // the template from each fetched page's title
  let proposed: string[] = [];
  if (purpose !== "digest-article") {
    proposed = (await deps.propose(item, p.ev).catch(() => [] as string[]))
      .filter((x) => typeof x === "string").slice(0, MAX_CANDIDATES);
  }
  const candidates: Candidate[] = proposed.map((q) => ({ q, topic: null, by: "model" as const }));
  for (const pg of pages) {
    const t = templateQuestion(pg.title, deny);
    if (t) candidates.push({ q: t.question, topic: t.topic, by: "template" });
  }
  if (!candidates.length) return refusalVerdict(record, pages.length ? "no_candidate_passed" : noPageRefusal(record, "no_public_evidence"), null);

  let best: OwnerView | null = null;
  for (const cand of candidates) {
    const j = await judge(p, cand);
    if (j.ok) return j.verdict;
    if (j.code === "identity_token") return refusalVerdict(record, "identity_token", best);
    if (!best && cand.by === "model") best = { candidate: cand.q.slice(0, 300), failing: j.tokens.slice(0, 20), code: j.code };
  }
  return refusalVerdict(record, "no_candidate_passed", purpose === "idea-research" ? best : null);
}

// ── rw-idea-topics-first (operator 2026-12-20): TOPICS FIRST, one question per topic, the private run last ─────────────
/** At most this many of the idea's topics are used, one derived job each (the rest are dropped without error). */
export const MAX_TOPICS = 3;
/** At most this many derived jobs per idea hand-back (link-title templates first, then one per topic). */
export const MAX_IDEA_QUESTIONS = 3;
/** ONE stricter re-ask of the topics, only when the first answer gives no topic that passes. */
export const TOPIC_REASKS = 1;
/** The private run's question is the idea's own wording, at most this long (slot 580 idea_handback_run_private: 3-2000). */
export const MAX_PRIVATE_QUESTION = 2000;

export const TOPICS_SYSTEM =
  `You find the separate subjects of a PRIVATE NOTE so each can be researched in a public library. List up to 5 short, ` +
  `generic topic phrases, 1 to 4 words each - a subject, a technique, a tool's name - one per separate subject the note ` +
  `is about, using the note's own subject words or common words. Never a person's name, an email address, a phone ` +
  `number, a street address, a handle, a link, a number other than a year, or a whole sentence. Answer JSON: {"topics": ["..."]}.`;
export const TOPICS_STRICT_SYSTEM =
  `${TOPICS_SYSTEM} An empty list is NOT allowed: always give at least one topic - at the least the general subject ` +
  `area of the note in 1 to 3 common words (for example "home heating" or "small gardens").`;
export const QUESTION_SYSTEM =
  `You write ONE short, generic research question about the TOPIC below for a public research library, using common ` +
  `words and the topic's own words only. Answer JSON: {"questions": ["..."]}.`;

/** The topics call's user text: the note (the model is local; its answer is only a proposal) and the public pages. */
export const topicsUser = (item: PersonalItem, ev: Evidence) => proposerUser(item, ev);
/** The question call sees the topic phrase ONLY - nothing of the note. */
export const questionUser = (topic: string) => `TOPIC: ${topic}`;

export function parseTopics(raw: string): string[] {
  const j = JSON.parse(raw);
  const ts = Array.isArray(j) ? j : (j?.topics ?? []);
  return Array.isArray(ts) ? ts.filter((x: unknown) => typeof x === "string") : [];
}

/** The relaxation applies ONLY to the owner's own idea, for the search egress (the research service's private search
 *  gateway): the requester is the idea's owner. Never another inlet, another purpose, another requester, or a cloud model. */
export function ownerRelaxation(item: PersonalItem, purpose: Purpose, ctx: IdeaContext): boolean {
  const owner = String(item.owner_sub ?? "").trim();
  return item.kind === "idea" && purpose === "idea-research" && ctx.egress === "search" && !!owner && ctx.requester === owner;
}
export interface IdeaContext { requester: string; egress: "search" | "cloud" }

/** Counts and codes only - what the drain logs (never a topic, a question or the model's text). */
export interface IdeaTally { topic_calls: number; question_calls: number; topics: number; topics_passed: number; errors: string[]; codes: string[] }

export type IdeaOutcome =
  | { kind: "derived"; verdicts: Array<BoundaryVerdict & { ok: true }>; record: GateRecord; tally: IdeaTally }
  | { kind: "private"; question: string; record: GateRecord; verdict_id: string; tally: IdeaTally }
  | { kind: "refused"; verdict: BoundaryVerdict & { ok: false }; tally: IdeaTally };

const errCode = (e: unknown) => (e instanceof SyntaxError ? "bad_json" : String((e as Error)?.name || "error")).slice(0, 40);

/** The question of the private run when nothing shareable passed: built by the system from the idea's own wording (the
 *  person types nothing). It goes ONLY to idea_handback_run_private - a 'personal' job, its report the owner's alone, run
 *  with no web search (boundary-ideas.ts) - never to the search egress, a derived (shared) job or a cloud model. */
export function privateQuestion(item: PersonalItem): string {
  const f = item.fields ?? {};
  const title = cleanText(String(f.title ?? "")).replace(/\s+/g, " ").trim();
  const body = cleanText(String(f.summary ?? Object.entries(f).filter(([k]) => k !== "title").map(([, v]) => v).join(" "))).replace(/\s+/g, " ").trim();
  const q = [title, body].filter(Boolean).join(": ");
  return (q.length >= 3 ? q : `${q} (idea)`).slice(0, MAX_PRIVATE_QUESTION);
}

/** THE IDEA PATH (rw-idea-topics-first). Never asks the person to write a question:
 *   0. the existing link-title templates (a fetched public page's title, the strict gate) - kept, first;
 *   1. the local model lists the idea's TOPICS; each passes topicGate (the owner-topic relaxation only when
 *      ownerRelaxation says so); none passes -> ONE stricter re-ask (TOPIC_REASKS);
 *   2. one question per passing topic (MAX_TOPICS, at most MAX_IDEA_QUESTIONS jobs in all): the model's question (it sees
 *      the topic only), else the frame "What is publicly known about <topic>?" - EACH through gate() with that topic's
 *      owned words; every accepted question is its own derived job;
 *   3. nothing passed -> the private run (kind 'private': the idea's own wording, local only).
 *  A model error or timeout counts as an empty answer; its code is tallied (never its text). */
export async function formIdeaResearch(item: PersonalItem, deps: BoundaryDeps, ctx: IdeaContext): Promise<IdeaOutcome> {
  const tally: IdeaTally = { topic_calls: 0, question_calls: 0, topics: 0, topics_passed: 0, errors: [], codes: [] };
  const pr = await prepare(item, "idea-research", deps);
  if (!pr.ok) return { kind: "refused", verdict: pr.verdict, tally };
  const p = pr.p;
  const relax = ownerRelaxation(item, "idea-research", ctx);
  const out: Array<BoundaryVerdict & { ok: true }> = [];
  const seen = new Set<string>();
  const accept = async (cand: Candidate): Promise<boolean> => {
    if (out.length >= MAX_IDEA_QUESTIONS) return false;
    const key = cleanText(cand.q).trim().toLowerCase();
    if (!key || seen.has(key)) return false;
    const j = await judge(p, cand);
    if (!j.ok) return false;
    seen.add(key);
    out.push(j.verdict);
    return true;
  };
  // 0. the link-title templates (unchanged behaviour: the strict gate, no owned words)
  for (const pg of p.pages) {
    const t = templateQuestion(pg.title, p.deny);
    if (t) await accept({ q: t.question, topic: t.topic, by: "template" });
  }
  // 1. the topics, then at most ONE stricter re-ask
  const ask = async (system: string, user: string): Promise<string | null> => {
    if (!deps.ask) { tally.errors.push("no_model"); return null; }
    try { return await deps.ask(system, user); } catch (e) { tally.errors.push(errCode(e)); return null; }
  };
  const facts = noteFacts(p.personal, p.lex);
  const topicsOf = async (strict: boolean) => {
    tally.topic_calls++;
    const raw = await ask(strict ? TOPICS_STRICT_SYSTEM : TOPICS_SYSTEM, topicsUser(item, p.ev));
    let proposed: string[] = [];
    if (raw !== null) { try { proposed = parseTopics(raw); } catch (e) { tally.errors.push(errCode(e)); } }
    tally.topics += proposed.length;
    const passed: Array<{ topic: string; owned: Set<string> }> = [];
    for (const t of proposed) {
      const g = topicGate(t, p.ev, p.deny, p.lex, p.personal, relax, facts);
      tally.codes.push(g.ok ? "ok" : g.code);
      if (g.ok && !passed.some((x) => x.topic === g.topic)) passed.push({ topic: g.topic, owned: g.owned });
    }
    return passed;
  };
  if (out.length < MAX_IDEA_QUESTIONS) {
    let topics = await topicsOf(false);
    for (let r = 0; !topics.length && r < TOPIC_REASKS; r++) topics = await topicsOf(true);
    tally.topics_passed = topics.length;
    // 2. one question per topic
    for (const t of topics.slice(0, MAX_TOPICS)) {
      if (out.length >= MAX_IDEA_QUESTIONS) break;
      tally.question_calls++;
      const raw = await ask(QUESTION_SYSTEM, questionUser(t.topic));
      let q = "";
      if (raw !== null) {
        try { const j = JSON.parse(raw); const qs = Array.isArray(j) ? j : (j?.questions ?? []); q = Array.isArray(qs) && typeof qs[0] === "string" ? qs[0] : ""; }
        catch (e) { tally.errors.push(errCode(e)); }
      }
      const topic = t.topic.slice(0, MAX_TOPIC_CHARS);
      if (q && await accept({ q, topic, by: "model", owned: t.owned })) continue;
      await accept({ q: `What is publicly known about ${t.topic}?`, topic, by: "template", owned: t.owned });
    }
  }
  if (out.length) return { kind: "derived", verdicts: out, record: out[0].record, tally };
  // 3. nothing shareable: the private run (the record says why, in codes only)
  p.record.refusal = p.pages.length || p.record.tried ? "no_candidate_passed" : noPageRefusal(p.record, "no_public_evidence");
  return { kind: "private", question: privateQuestion(item), record: p.record, verdict_id: await sha256Hex(canonicalJson(p.record)), tally };
}

/** rw-boundary-ideas (plan 09 D7): the request an OWNER approved for their idea after the boundary could not phrase it.
 *  The owner's words, so no lexicon / evidence / copy rule - but ownerGate still refuses the identity deny list (the
 *  owner's identity, the idea's ids, a non-public link's words) and any id-shaped token. The request carries no links
 *  (the service searches the approved question itself) and its stamp records accepted_by 'owner'. */
export async function formOwnerApprovedRequest(item: PersonalItem, question: string, deps: Pick<BoundaryDeps, "identity" | "lexicon">): Promise<BoundaryVerdict> {
  const lex = deps.lexicon ?? lexicon();
  const record: GateRecord = {
    boundary_version: BOUNDARY_VERSION, lexicon_version: lex.version, purpose: "idea-research", accepted_by: null, candidate_sha256: null,
    evidence: [], refusal: null, tried: 1, codes: [], links_dropped: 0,
  };
  const owner = String(item.owner_sub ?? "").trim();
  const refuse = async (refusal: Refusal, ov: OwnerView | null): Promise<BoundaryVerdict> => {
    record.refusal = refusal;
    return { ok: false, refusal, record, verdict_id: await sha256Hex(canonicalJson(record)), owner_view: ov };
  };
  if (!owner || BAD_SUB.test(owner)) return refuse("no_owner", null);
  const fields = Object.fromEntries(Object.entries(item.fields ?? {}).map(([k, v]) => [k, String(v ?? "")]));
  const identity = [...(await deps.identity(owner).catch(() => [] as string[])), ...(item.identity ?? [])].map(String);
  const deny = denySet({ ownerSub: owner, identity, fields, links: (item.links ?? []).map(String), publicLinks: [], id: item.id });
  const q = cleanText(String(question ?? "")).trim();
  const g = ownerGate(q, deny);
  record.codes.push(g.ok ? "ok" : g.code);
  if (!g.ok) return refuse(g.code === "length" ? "empty" : "identity_token", { candidate: q.slice(0, 300), failing: g.tokens.slice(0, 20), code: g.code });
  const topic = topicOf(q);
  if (deniedIn(topic, deny).size || q !== cleanText(q)) return refuse("identity_token", { candidate: q.slice(0, 300), failing: [], code: "denied_token" });
  record.accepted_by = "owner";
  record.candidate_sha256 = await sha256Hex(q);
  const verdict_id = await sha256Hex(canonicalJson(record));
  return {
    ok: true, record, verdict_id,
    request: { question: q, topic, links: [], purpose: "idea-research", boundary: { version: BOUNDARY_VERSION, lexicon: lex.version, verdict_id, evidence: [] } },
  };
}

/** The proposer's prompt (the local model; D9). It sees the personal item - the model is local and its output is
 *  only a proposal: nothing it writes reaches a shared row unless the gate accepts it. */
export const PROPOSER_SYSTEM =
  `You write research questions for a public research library. From the PRIVATE NOTE below, write up to 3 short, ` +
  `self-contained questions about the PUBLIC topic it concerns, using only common words and the words of the PUBLIC ` +
  `PAGES. Never include a person's name, an address, a company or product the note invents, an id, a code, a date, a ` +
  `number that is not on a public page, or any phrase copied from the note. Answer JSON: {"questions": ["..."]}.`;

export function proposerUser(item: PersonalItem, ev: Evidence): string {
  const note = Object.entries(item.fields).map(([k, v]) => `${k}: ${String(v).slice(0, 2000)}`).join("\n");
  const pages = ev.pages.map((p) => `- ${p.title}: ${p.text.slice(0, 1500)}`).join("\n");
  return `PRIVATE NOTE:\n${note}\n\nPUBLIC PAGES:\n${pages || "(none)"}`;
}

export function parseProposals(raw: string): string[] {
  try {
    const j = JSON.parse(raw);
    const qs = Array.isArray(j) ? j : (j?.questions ?? []);
    return Array.isArray(qs) ? qs.filter((x: unknown) => typeof x === "string").slice(0, MAX_CANDIDATES) : [];
  } catch { return []; }
}

// ── the one writer ───────────────────────────────────────────────────────────────────────────
export interface Q { queryObject<T>(sql: string, args?: unknown[]): Promise<{ rows: T[] }> }

/** The ONLY writer of a derived job (request_kind 'derived'): query = anchor = the question, no inlet_ref, no
 *  refinery_id, no seed content / callback / on-behalf in options (the public links ride as `public_links`, which
 *  the research service fetches itself), caller 'boundary', origin 'manual' (generic: no lane names the inlet), the
 *  boundary stamp. No research_prompts row: the question is public. Slot 420's trigger refuses anything else. */
export async function insertDerivedJob(c: Q, req: DerivedRequest, run: DerivedRun = {}, ceilings: Budget = runCeilings()): Promise<string> {
  // rw-boundary-digest (slot 460): the engine's run knobs ride beside the links - fixed values, a flag and a time,
  // nothing a caller wrote (parseDoorBody validated them; slot 460's allow-list refuses anything else)
  const options = { public_links: req.links, queue_origin: "manual", ...runOptions(run, ceilings) };
  const r = await c.queryObject<{ id: string }>(
    `INSERT INTO public.research_jobs (status, origin, caller, query, anchor, options, request_kind, boundary)
     VALUES ('queued', 'manual', 'boundary', $1, $1, $2::jsonb, 'derived', $3::jsonb) RETURNING id::text AS id`,
    [req.question, JSON.stringify(options), JSON.stringify({ ...req.boundary, topic: req.topic })],
  );
  return r.rows[0].id;
}

/** rw-boundary-digest (plan 09 2.5 P3/P5, slot 460): how a derived job RUNS - never what it is about. The digest's
 *  article keeps its article mode and its preliminary gap pass; a dry run writes nothing canonical; the caller's
 *  deadline means the engine never starts a job nobody waits for. Enumerated values, a boolean and a timestamp only. */
export interface DerivedRun {
  mode?: "article"; gap_research?: "none" | "preliminary"; dry_run?: boolean; deadline_at?: string; depth?: DepthName;
  /** rwr-research-sources (slot 750): which sources the run may read; absent = the caller did not choose (unchanged) */
  sources?: "credible" | "community";
}

export function runOptions(run: DerivedRun, ceilings: Budget = runCeilings()): Record<string, unknown> {
  return {
    // rwr-research-start-api (slot 540): a depth preset is a budget, min(preset, admin ceiling) per limit - numbers
    // the service chose, never a caller's (the engine clamps contract.budget against its ceilings again)
    ...(run.depth ? { contract: { budget: resolveDepth(run.depth, ceilings).budget } } : {}),
    ...(run.mode === "article" ? { mode: "article" } : {}),
    ...(run.gap_research ? { gap_research: run.gap_research } : {}),
    ...(run.dry_run === true ? { dry_run: true } : {}),
    ...(run.deadline_at ? { deadline_at: run.deadline_at } : {}),
    ...(run.sources ? { sources: run.sources } : {}),
  };
}

/** The door's `run` object, validated: anything but the four keys and their fixed shapes is refused. The deadline is
 *  normalised to the one stored shape (Date#toISOString), as POST /research does. */
export function parseRun(v: unknown): { run: DerivedRun } | { error: string } {
  if (v === undefined || v === null) return { run: {} };
  if (typeof v !== "object" || Array.isArray(v)) return { error: "run is an object" };
  const r = v as Record<string, unknown>;
  const extra = Object.keys(r).filter((k) => !["mode", "gap_research", "dry_run", "deadline_at", "depth", "sources"].includes(k));
  if (extra.length) return { error: `run carries only mode, gap_research, dry_run, deadline_at, depth, sources (not ${extra.join(", ").slice(0, 80)})` };
  const run: DerivedRun = {};
  if (r.mode !== undefined) { if (r.mode !== "article") return { error: "run.mode is article" }; run.mode = "article"; }
  if (r.gap_research !== undefined) {
    if (r.gap_research !== "none" && r.gap_research !== "preliminary") return { error: "run.gap_research is none or preliminary" };
    run.gap_research = r.gap_research;
  }
  if (r.dry_run !== undefined) { if (typeof r.dry_run !== "boolean") return { error: "run.dry_run is a boolean" }; if (r.dry_run) run.dry_run = true; }
  if (r.sources !== undefined) {
    if (r.sources !== "credible" && r.sources !== "community") return { error: "run.sources is credible or community" };
    run.sources = r.sources;
  }
  if (r.depth !== undefined) {
    if (typeof r.depth !== "string" || !DEPTH_NAMES.has(r.depth)) return { error: "run.depth is quick, standard or deep" };
    run.depth = r.depth as DepthName;
  }
  if (r.deadline_at !== undefined && r.deadline_at !== null && r.deadline_at !== "") {
    const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})$/i;
    if (typeof r.deadline_at !== "string" || !ISO.test(r.deadline_at.trim())) return { error: "run.deadline_at is an ISO-8601 date-time with a zone" };
    const d = new Date(r.deadline_at.trim());
    if (!Number.isFinite(d.getTime())) return { error: "run.deadline_at is not a valid time" };
    // round 2 (tester F4): after its zone offset the time must still be a four-digit year (slot 460 stores only that
    // shape; 9999-12-31T23:59:59-23:59 normalises to +010000-..., 0000-01-01T00:00:00+01:00 to -000001-...)
    const iso = d.toISOString();
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(iso)) return { error: "run.deadline_at is outside the years 0000-9999" };
    run.deadline_at = iso;
  }
  return { run };
}

/** rw-brainstorm-gap-caller (slot 805): handback_open refuses, with this fixed SQLSTATE and no detail, a brainstorm-gap open or re-open by a
 *  caller that did not first open the row (or names no caller). The door answers it with its fixed refusal, never the error's text. */
export const HANDBACK_REFUSED_CODE = "RW805";
export function handbackRefused(e: unknown): boolean {
  return (e as { fields?: { code?: string } } | null)?.fields?.code === HANDBACK_REFUSED_CODE;
}

/** The hand-back row (slot 420's SECURITY DEFINER handback_open: the app role has no grant on the table). */
export async function openHandback(c: Q, h: {
  item: PersonalItem; purpose: Purpose; jobId: string | null; state: "queued" | "refused" | "awaiting_owner";
  record: GateRecord; verdictId: string; ownerView: OwnerView | null; deliver: Record<string, unknown>;
}): Promise<string> {
  const r = await c.queryObject<{ id: string }>(
    `SELECT public.handback_open($1, $2, $3, $4, $5, $6::uuid, $7, $8::jsonb, $9::jsonb, $10::jsonb)::text AS id`,
    [h.item.owner_sub, h.item.kind, String(h.item.id), h.item.revision ?? null, h.purpose, h.jobId, h.state,
     JSON.stringify({ ...h.record, verdict_id: h.verdictId }), h.ownerView ? JSON.stringify(h.ownerView) : null, JSON.stringify(h.deliver ?? {})],
  );
  return r.rows[0].id;
}

/** The door's body, validated: a refusal names why (400). Seed content, callbacks, inlet refs, on-behalf subjects, a
 *  query or options are refused outright - a derived request carries nothing a caller chose to put on the job. */
export const DOOR_REFUSED_KEYS = ["seed_sources", "callback", "inlet_ref", "on_behalf_of", "query", "options", "thread_id", "refinery_id"];

export function parseDoorBody(body: unknown): { item: PersonalItem; purpose: Purpose; deliver: Record<string, unknown>; run: DerivedRun; approved?: string } | { error: string } {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { error: "bad body" };
  const b = body as Record<string, unknown>;
  const bad = DOOR_REFUSED_KEYS.filter((k) => k in b);
  const it = b.item as Record<string, unknown> | undefined;
  if (it && typeof it === "object") for (const k of DOOR_REFUSED_KEYS) if (k in it && !bad.includes(k)) bad.push(k);
  if (bad.length) return { error: `refused: a derived request carries no ${bad.join(", ")} (seed content is fetched by the service itself)` };
  if (!it || typeof it !== "object") return { error: "item required" };
  const purpose = String(b.purpose ?? "");
  if (!PURPOSES.has(purpose)) return { error: `purpose is one of ${[...PURPOSES].join(", ")}` };
  const kind = String(it.kind ?? "");
  if (!INLET_KINDS.has(kind)) return { error: `item.kind is one of ${[...INLET_KINDS].join(", ")}` };
  // rwr-research-start-api (round 2, tester A2): a user's start is a chat item (attach to nothing) or a document - never
  // a gmail / google_activity / brainstorm item under the user-start purpose. (An idea is left to the doors' own idea
  // refusal, slot 580's rule, so every idea answers the one idea refusal.)
  if (purpose === "user-start" && !USER_START_KINDS.has(kind) && kind !== "idea") {
    return { error: `purpose user-start takes item.kind ${[...USER_START_KINDS].join(" or ")}` };
  }
  const id = String(it.id ?? "").trim();
  if (!id || id.length > 500) return { error: "item.id required (<= 500 chars)" };
  const fields: Record<string, string> = {};
  if (it.fields && typeof it.fields === "object" && !Array.isArray(it.fields)) {
    for (const [k, v] of Object.entries(it.fields as Record<string, unknown>)) {
      if (typeof v !== "string") return { error: `item.fields.${k} is a string` };
      fields[k.slice(0, 64)] = v.slice(0, 20000);
    }
  }
  const links = Array.isArray(it.links) ? it.links : [];
  if (links.some((l) => typeof l !== "string")) return { error: "item.links are strings (urls)" };
  const identity = Array.isArray(it.identity) ? it.identity.filter((x) => typeof x === "string").map(String) : [];
  const deliver = b.deliver && typeof b.deliver === "object" && !Array.isArray(b.deliver) ? b.deliver as Record<string, unknown> : {};
  if (JSON.stringify(deliver).length > 4000) return { error: "deliver is at most 4000 characters of JSON" };
  const rev = it.revision === undefined || it.revision === null ? undefined : Number(it.revision);
  if (rev !== undefined && !Number.isInteger(rev)) return { error: "item.revision is an integer" };
  const run = parseRun(b.run);
  if ("error" in run) return { error: run.error };
  // rwr-research-start-api: the question the owner saw in the preview (the start replaces the model's proposal with it)
  if (b.approved_question !== undefined && (typeof b.approved_question !== "string" || !b.approved_question.trim() || b.approved_question.length > 300)) {
    return { error: "approved_question is a string of at most 300 characters" };
  }
  return {
    item: { kind: kind as InletKind, id, revision: rev, owner_sub: String(it.owner_sub ?? ""), fields, links: (links as string[]).slice(0, 50), identity },
    purpose: purpose as Purpose, deliver, run: run.run,
    ...(typeof b.approved_question === "string" ? { approved: b.approved_question } : {}),
  };
}

/** rw-boundary-digest: the delivery record's body - job ids (uuid), a boolean, and at most two ids (uuid) per job:
 *  the private episode it fed and the shared thread it resolved to. Nothing else reaches the hand-back. */
export interface Delivery { job_id: string; ok: boolean; note: { episode_id?: string; thread_id?: string } }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function parseDeliveries(body: unknown): { deliveries: Delivery[] } | { error: string } {
  const b = body as { deliveries?: unknown } | null;
  if (!b || typeof b !== "object" || !Array.isArray(b.deliveries)) return { error: "deliveries required" };
  if (b.deliveries.length > 500) return { error: "at most 500 deliveries" };
  const out: Delivery[] = [];
  for (const raw of b.deliveries) {
    const d = raw as Record<string, unknown>;
    if (!d || typeof d !== "object" || Array.isArray(d)) return { error: "a delivery is an object" };
    const extra = Object.keys(d).filter((k) => !["job_id", "ok", "episode_id", "thread_id"].includes(k));
    if (extra.length) return { error: `a delivery carries only job_id, ok, episode_id, thread_id` };
    if (typeof d.job_id !== "string" || !UUID.test(d.job_id)) return { error: "job_id is a uuid" };
    if (typeof d.ok !== "boolean") return { error: "ok is a boolean" };
    const note: Delivery["note"] = {};
    for (const k of ["episode_id", "thread_id"] as const) {
      if (d[k] === undefined || d[k] === null) continue;
      if (typeof d[k] !== "string" || !UUID.test(d[k] as string)) return { error: `${k} is a uuid` };
      note[k] = (d[k] as string).toLowerCase();
    }
    out.push({ job_id: d.job_id.toLowerCase(), ok: d.ok, note });
  }
  return { deliveries: out };
}

/** rw-boundary-brainstorm: the brainstorm's finished gap result, readable ONLY by the caller that opened it. Slot 780
 *  (run_private_to_other) makes a brainstorm hand-back's run read as a missing id (404) for every viewer but its owner,
 *  and the refinery - a service key, no on-behalf-of - is not the owner; so it cannot poll GET /research/jobs/:id. This
 *  is the one narrow read it gets instead, decided for EXACTLY ONE job by slot 798's handback_result_visible: the job is
 *  finished, and a queued 'brainstorm-gap' hand-back names it whose deliver.caller (stamped by the door from the key,
 *  never the caller's word) is exactly this caller. No list and no cap (the first version scanned handback_deliverables,
 *  oldest first, 500 at most, and starved every newer job once 500 rows were orphaned). Anyone else, any other purpose, a
 *  running job, a delivered one: false (the route answers 404, byte for byte a missing id). */
export async function derivedResultVisible(c: Q, jobId: string, caller: string): Promise<boolean> {
  if (!UUID.test(jobId) || !String(caller ?? "").trim()) return false;
  const r = await c.queryObject<{ v: boolean | null }>(`SELECT public.handback_result_visible($1::uuid, $2) AS v`, [jobId, caller]);
  return r.rows[0]?.v === true;
}

/** The delivery on the private hand-back (slot 460's SECURITY DEFINER handback_deliver: the caller that opened it
 *  only, a queued row only, the two ids only). True when a hand-back took it. */
export async function recordDelivery(c: Q, d: Delivery, caller: string): Promise<boolean> {
  const r = await c.queryObject<{ ok: boolean }>(`SELECT public.handback_deliver($1::uuid, $2, $3, $4::jsonb) AS ok`,
    [d.job_id, caller, d.ok, JSON.stringify(d.note)]);
  return r.rows[0]?.ok === true;
}
