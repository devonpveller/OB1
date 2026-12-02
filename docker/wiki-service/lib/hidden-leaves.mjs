/**
 * hidden-leaves - remove the source leaf pages (content/source/<uuid>) of sources the database now hides
 * (rw-wiki-hidden-source).
 *
 * A leaf is the page /content/source/<uuid>: a source's title, url and text. A source that is suppressed or cut loose
 * (public.source_lifecycle_state: a committed retraction is suppressed, and unlinked is a suppressed source whose
 * dependence reached zero) must not stay readable through the wiki, whoever links it. The orphan sweep keeps a leaf
 * while any page links it, so a leaf built BEFORE its source was hidden would survive; this sweep removes it - the
 * file and its wiki_pages row - the next compile, and the compile's writeSourceLeaves (recipes/_shared/source-leaf.mjs)
 * does not write a hidden source's leaf in the first place. Restoring the source (admin) clears the retraction, and the
 * next compile writes the leaf again.
 *
 * Pure of the service: the caller hands in the database lookup and the two removers.
 *   fetchHiddenIds(ids) -> Set of lower-case ids (of those asked) whose source is hidden; may throw (nothing is removed)
 *   remove(absPath)     -> removes the file
 *   deleteRows(slugs)   -> removes the wiki_pages rows
 */
import { readdir } from "node:fs/promises";
import { entitySlug } from "./entity-links.mjs";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CHUNK = 100;

// The PostgREST read the service hands in as fetchHiddenIds: which of these source ids are hidden now. The filter is the
// database's derivation (public.source_lifecycle_state): a committed retraction. ids are uuid-checked file names.
export const hiddenIdsQuery = (ids) => `sources?select=id&id=in.(${ids.join(",")})&retraction_committed_at=not.is.null`;

export async function sweepHiddenSourceLeaves({ sourceDir, fetchHiddenIds, remove, deleteRows }) {
  let entries;
  try { entries = await readdir(sourceDir, { withFileTypes: true }); } catch { return { checked: 0, deleted: 0 }; }
  const leaves = entries
    .filter((e) => e.isFile() && e.name.endsWith(".md") && UUID.test(e.name.slice(0, -3)))
    .map((e) => ({ name: e.name, id: e.name.slice(0, -3) }));
  const hidden = new Set();
  for (let i = 0; i < leaves.length; i += CHUNK) {
    const got = await fetchHiddenIds(leaves.slice(i, i + CHUNK).map((l) => l.id.toLowerCase()));
    for (const id of got) hidden.add(String(id).toLowerCase());
  }
  const gone = leaves.filter((l) => hidden.has(l.id.toLowerCase()));
  const slugs = [];
  for (const l of gone) {
    await remove(`${sourceDir}/${l.name}`);
    slugs.push(`content/source/${l.id}`);
  }
  if (slugs.length) await deleteRows(slugs);
  return { checked: leaves.length, deleted: slugs.length };
}

/**
 * The entities whose pages cite a source that became hidden since `sinceIso` (rw-wiki-hidden-source, round 2).
 * An entity page quotes its sources (the "Grounded by [[content/source/<id>|<title>]]" line, any quoted text, its
 * graph links), and a suppress never touches entities.updated_at, so the compile's dirty set (entities updated since the
 * last compile) misses it: the page would keep the hidden title for ever. These are added to the dirty set, so the page
 * is regenerated - the generator already drops a committed-retracted source - or, with no evidence left, swept.
 * Both reads are handed in (PostgREST):
 *   fetchHiddenSince(iso) -> [{ id }]   sources with a committed retraction whose row changed since iso
 *   fetchEntityIds(ids)   -> [{ entity_id }] their source_entities links (ids is at most CHUNK long)
 * A failure throws: the caller falls back to a full rebuild, which regenerates every page.
 */
export const hiddenSinceQuery = (iso) => `sources?select=id&retraction_committed_at=not.is.null&updated_at=gte.${encodeURIComponent(iso)}&order=id.asc`;
export const entitiesOfSourcesQuery = (ids) => `source_entities?select=entity_id&source_id=in.(${ids.join(",")})`;

export async function entitiesCitingNewlyHidden({ sinceIso, fetchHiddenSince, fetchEntityIds }) {
  if (!sinceIso) return [];
  const ids = (await fetchHiddenSince(sinceIso)).map((r) => r.id).filter((id) => UUID.test(String(id)));
  const out = new Set();
  for (let i = 0; i < ids.length; i += CHUNK) {
    for (const r of await fetchEntityIds(ids.slice(i, i + CHUNK))) out.add(r.entity_id);
  }
  return [...out];
}

/**
 * FAIL CLOSED (round 3): withdraw the page of every entity that cites a newly hidden source BEFORE the compile regenerates
 * it. If the regeneration then fails (a transient LLM failure is ledgered, the watermark advances, a retry comes later), the
 * page stays withdrawn - the viewer shows the pending screen - instead of serving the hidden source's title, url and text
 * from the old page. The regeneration writes the page again when it succeeds. File and wiki_pages row both go.
 *   fetchEntities(ids)  -> [{ id, canonical_name, entity_type, metadata }]  (ids at most CHUNK long)
 *   remove(absPath)     -> removes the file;  deleteRows(slugs) -> removes the rows
 * Returns the number of pages withdrawn (a page with no file and no row counts too - the call is idempotent).
 */
export async function withdrawEntityPages({ ids, fetchEntities, slugifyEntity, outDir, remove, deleteRows }) {
  const list = [...new Set(ids || [])];
  const slugs = [];
  for (let i = 0; i < list.length; i += CHUNK) {
    for (const e of await fetchEntities(list.slice(i, i + CHUNK))) {
      const rel = `${e.entity_type}/${entitySlug(e, slugifyEntity)}`;
      await remove(`${outDir}/${rel}.md`);
      slugs.push(`content/${rel}`);
    }
  }
  if (slugs.length) await deleteRows(slugs);
  return slugs.length;
}

/**
 * The compile's hidden-source prelude, FAIL CLOSED (round 4): read the entities that cite a newly hidden source, then
 * withdraw their pages. A failed read THROWS before anything else runs - the compile fails (no recipe, no full-rebuild
 * fallback, the watermark is not written) and the change watch retries through its capped backoff. Returns the entity ids.
 * (Pages whose entities could not be read stay as they were; that happens when the database is failing, and the viewer then
 * shows its database screen, not pages.)
 */
export async function hiddenPrelude({ sinceIso, fetchHiddenSince, fetchEntityIds, withdraw, log = () => {} }) {
  const citing = await entitiesCitingNewlyHidden({ sinceIso, fetchHiddenSince, fetchEntityIds });
  if (citing.length) {
    const n = await withdraw(citing);
    if (n) log(`withdrew ${n} entity page(s) citing a newly hidden source (regenerated below; a failure leaves them withdrawn)`);
  }
  return citing;
}
