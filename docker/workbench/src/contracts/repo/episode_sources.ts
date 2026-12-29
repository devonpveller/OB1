// rwr-pod-about-api: the SOURCES a person may tick when making an episode from one of their own things.
//
// A source here is an ACTIVE row of the shared library (public.sources, source_lifecycle_state = 'active'): shared knowledge, so there is no
// private text in it, and a source that is hidden (suppressed), cut loose (unlinked) or erased is not a candidate for anyone - it is not
// listed, it cannot be chosen, and a chosen id that names one is refused as a missing thing (the same 404, the same words). A source that is
// another person's private one (held, or an inlet's) is in no table read here, so it is missing too.
//
// Which sources belong to a thing (the candidates; a chosen id must be one of them, so a source of the shared library that is not THIS
// thing's reads as missing exactly as another person's claim does):
//   idea    the sources the owner added to it (ideas.ts USER_SOURCES)
//   report  those of the idea it belongs to
//   run     the sources the run cited (result.cited_sources), found by their link
// A ticked source gives the script its title and the first SOURCE_EXCERPT_MAX characters of its own text (a block, see sourceBlock); an
// unticked one gives nothing.
//
// This file reads public.sources: hidden_inventory_test.ts names it in the inventory with the predicate it carries.
import type { Db } from "../db.ts";
import { type Candidate, SOURCE_EXCERPT_MAX, SOURCES_LISTED_MAX } from "../logic/pod_about.ts";
import { item } from "../logic/episode_inputs.ts";
import { USER_SOURCES } from "./ideas.ts";

const ACTIVE = `public.source_lifecycle_state(s.retraction_committed_at, s.unlinked_at) = 'active'`;

export const sourceBlock = (title: string, excerpt: string): string => `Source: ${title.trim() || "untitled"}${excerpt.trim() ? `\n${excerpt.trim()}` : ""}`;

interface Row { id: string; title: string | null; excerpt: string | null }
export interface SourceList { sources: Candidate[]; total: number }

const shape = (rows: Row[], total: number): SourceList => ({
  total,
  sources: rows.slice(0, SOURCES_LISTED_MAX).map((r) => ({
    item: item("source", r.id, r.title || "A source", "unreachable"), // shared knowledge: there is no cloud tag to carry
    block: sourceBlock(r.title ?? "", r.excerpt ?? ""),
  })),
});

/** The active shared sources the owner added to this idea, in a stable order (title, then id). */
export async function ideaSources(db: Db, ideaId: string): Promise<SourceList> {
  const rows = await db.query<Row & { n: string }>(
    `SELECT s.id::text AS id, s.title, left(s.content, ${SOURCE_EXCERPT_MAX}) AS excerpt, count(*) OVER ()::text AS n
       FROM (${USER_SOURCES("$1")}) rus JOIN public.sources s ON s.id = rus.source_id
      WHERE ${ACTIVE}
      ORDER BY s.title, s.id LIMIT ${SOURCES_LISTED_MAX + 1}`, [ideaId],
  );
  return shape(rows, rows.length ? Number(rows[0].n) : 0);
}

/** The active shared sources a run cited, found by their link. */
export async function runSources(db: Db, urls: string[]): Promise<SourceList> {
  const clean = [...new Set(urls.filter((u) => typeof u === "string" && u.length > 0 && u.length <= 2048))].slice(0, 200);
  if (!clean.length) return { sources: [], total: 0 };
  const rows = await db.query<Row & { n: string }>(
    `SELECT s.id::text AS id, s.title, left(s.content, ${SOURCE_EXCERPT_MAX}) AS excerpt, count(*) OVER ()::text AS n
       FROM public.sources s WHERE s.url = ANY($1::text[]) AND ${ACTIVE}
      ORDER BY s.title, s.id LIMIT ${SOURCES_LISTED_MAX + 1}`, [clean],
  );
  return shape(rows, rows.length ? Number(rows[0].n) : 0);
}
