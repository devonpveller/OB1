// What the one-source screen reads (rwr-source). Every call goes through lib/api.ts (the one door), for the subject the server
// resolves: this file never names a user, keeps nothing in the browser and sends nothing to a model. The routes are the
// workbench's own, all landed:
//   GET contract/sources/<id>/reader            the text in chunks, the sections, the claims placed in them (rwr-source-reader-api).
//                                               A source that is not the caller's to read - missing, erased, held, another person's
//                                               private one - is ONE 404 body, so this file cannot tell them apart and the page does not.
//   GET contract/references/<id>                the type, site and family of a shared source (a private one has no answer here)
//   GET contract/sources/<id>/quality           the score and why
//   GET documents/citations?source_id=          the CALLER's own documents that link the source (user documents are per person)
//   GET contract/neighbours?id=content/source/<id>&depth=1   the pages next to the source's page: other sources, topics
// A private (inlet) source is read by the reader alone: nothing else is asked about it, so nothing of it reaches another route.
import { api, ApiError } from "../../lib/api";
import { hrefOfPath } from "../documents/docs-data";
import type { ReaderChunk, ReaderClaim, ReaderSection } from "./source-model";

const enc = encodeURIComponent;
const bad = () => new Error("unexpected answer");
const str = (v: unknown, max = 100_000) => (typeof v === "string" ? v.slice(0, max) : "");

export type Reader = {
  id: string; state: string; lifecycle: string | null; reason: string | null; revision: number | null; isPrivate: boolean;
  title: string; url: string | null; sections: ReaderSection[]; chunks: ReaderChunk[]; unplaced: ReaderClaim[];
};

function claimOf(x: any): ReaderClaim {
  if (!x || typeof x.claim_id !== "string") throw bad();
  const sp = x.span;
  const span = sp && Number.isInteger(sp.start) && Number.isInteger(sp.end) ? { start: sp.start as number, end: sp.end as number } : null;
  return {
    claimId: x.claim_id, text: str(x.text, 2000), edges: str(x.edge_type, 40) ? [str(x.edge_type, 40)] : [], tag: str(x.epistemic_tag, 40), status: str(x.status, 40),
    span, overlap: typeof x.overlap === "number" ? x.overlap : null,
  };
}

// The route answers one row per EDGE, and one claim can reach a source by more than one (it can state AND be backed up). The page counts
// CLAIMS: rows of one claim id are one claim holding every edge, in the first place it was found.
function mergeClaims(chunks: ReaderChunk[], unplaced: ReaderClaim[]): { chunks: ReaderChunk[]; unplaced: ReaderClaim[] } {
  const seen = new Map<string, ReaderClaim>();
  const fold = (list: ReaderClaim[]) => {
    const out: ReaderClaim[] = [];
    for (const c of list) {
      const have = seen.get(c.claimId);
      if (have) { for (const e of c.edges) if (!have.edges.includes(e)) have.edges.push(e); continue; }
      const own = { ...c, edges: [...c.edges] };
      seen.set(c.claimId, own);
      out.push(own);
    }
    return out;
  };
  return { chunks: chunks.map((c) => ({ ...c, claims: fold(c.claims) })), unplaced: fold(unplaced) };
}

// null = a 404: not there for this person (the page then says one thing, whatever the reason)
export async function readReader(id: string): Promise<Reader | null> {
  try {
    const { data } = await api<any>("GET", `/workbench/contract/sources/${enc(id)}/reader`);
    if (!data || typeof data !== "object" || typeof data.source_id !== "string" || !Array.isArray(data.chunks) || !Array.isArray(data.sections) || !Array.isArray(data.unplaced_claims)) throw bad();
    const reason = data.state_detail && typeof data.state_detail === "object" && typeof data.state_detail.reason === "string" ? data.state_detail.reason.slice(0, 400) : null;
    const rawChunks: ReaderChunk[] = data.chunks.map((c: any) => {
      if (!c || !Number.isInteger(c.idx) || typeof c.content !== "string" || !Array.isArray(c.claims)) throw bad();
      return { idx: c.idx as number, content: c.content as string, section: typeof c.section === "string" ? c.section : null, claims: c.claims.map(claimOf) };
    });
    const merged = mergeClaims(rawChunks, data.unplaced_claims.map(claimOf));
    return {
      id: data.source_id, state: str(data.state, 40), lifecycle: typeof data.lifecycle === "string" ? data.lifecycle : null, reason,
      revision: Number.isInteger(data.revision) ? data.revision : null, isPrivate: data.private === true,
      title: str(data.title, 400), url: typeof data.url === "string" ? data.url : null,
      sections: data.sections.map((s: any) => ({ name: str(s?.name, 200), level: Number(s?.level) || 1, firstChunk: Number.isInteger(s?.first_chunk_idx) ? s.first_chunk_idx : null })).filter((s: ReaderSection) => s.name !== ""),
      chunks: merged.chunks, unplaced: merged.unplaced,
    };
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return null;
    throw e;
  }
}

// The source's own text (the head the reader chunks, the one a placed quote is looked up in): the page cuts every cite from it, so a cite
// is always words that are in it. Asked only for a shared source that is shown; null = a 404.
export async function readSourceText(id: string): Promise<string | null> {
  try {
    const { data } = await api<any>("GET", `/workbench/sources/${enc(id)}`);
    const c = data?.source?.content;
    if (typeof c !== "string") throw bad();
    return c;
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return null;
    throw e;
  }
}

export type Head = { type: string; family: string; domain: string | null; added: string | null };
export async function readHead(id: string): Promise<Head | null> {
  try {
    const { data } = await api<any>("GET", `/workbench/contract/references/${enc(id)}`);
    const s = data?.source;
    if (!s || typeof s !== "object") return null;
    return { type: str(s.content_type, 60), family: str(s.family, 60), domain: typeof s.domain === "string" && s.domain ? s.domain.slice(0, 200) : null, added: typeof s.created_at === "string" ? s.created_at : null };
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return null;
    throw e;
  }
}

export type UsedIn = { path: string; title: string; href: string | null };
export const USED_IN_SHOWN = 50;
export async function readUsedIn(id: string): Promise<{ total: number; docs: UsedIn[] }> {
  const { data } = await api<any>("GET", `/workbench/documents/citations?source_id=${enc(id)}`);
  if (!data || !Array.isArray(data.documents)) throw bad();
  const rows = (data.documents as any[]).filter((d) => d && typeof d.path === "string").map((d) => ({ path: d.path as string, title: str(d.title, 200) }));
  const docs = await Promise.all(rows.slice(0, USED_IN_SHOWN).map(async (d) => ({ ...d, href: await hrefOfPath(d.path) })));
  return { total: rows.length, docs };
}

export type NearSource = { id: string; title: string | null; state: string };
export type Near = { sources: NearSource[]; topics: string[]; truncated: boolean };
const LEAF = /^content\/source\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
export async function readNear(id: string): Promise<Near> {
  const slug = `content/source/${id}`;
  const { data } = await api<any>("GET", `/workbench/contract/neighbours?id=${enc(slug)}&depth=1&limit=60`);
  if (!data || !Array.isArray(data.nodes)) throw bad();
  const sources: NearSource[] = [];
  const topics: string[] = [];
  for (const n of data.nodes as any[]) {
    if (!n || typeof n.id !== "string" || n.id === slug || n.distance === 0) continue;
    const m = LEAF.exec(n.id);
    if (n.page_class === "source" && m) {
      // a source that is not active is shown by its state, never by its title (nothing of a hidden source is on the page)
      const lc = typeof n.lifecycle === "string" ? n.lifecycle : null;
      sources.push({ id: m[1].toLowerCase(), title: lc === "active" ? str(n.title, 200) || null : null, state: lc ?? "unavailable" });
    } else if (n.page_class === "entity" || n.page_class === "notebook") {
      const t = str(n.title, 200).trim();
      if (t && !topics.includes(t)) topics.push(t);
    }
  }
  return { sources, topics, truncated: data.truncated === true };
}
