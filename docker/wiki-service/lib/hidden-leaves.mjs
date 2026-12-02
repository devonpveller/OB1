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
 * ROUND 5 - every compiler-owned page that REFERENCES a newly hidden source, not only the entity pages (the notebook hub kept
 * the hidden title, url and id while the model was down: a hub-only source has no citing entity, so no entity was dirty and
 * no ledger entry existed). The rule is by CONTENT, not by page type: a page whose body names the hidden source's id (every
 * place the wiki writes a source - a `[[content/source/<id>|<title>]]` link, `source_doc_ids`, an evolution line - carries the
 * id) is withdrawn (file + row) before the compile regenerates anything, and ledgered so the change watch retries until the
 * page is back. Leaves of sources (content/source/*, their own sweep; a research report's id-only "Source N" links are not
 * content), thoughts and everything not regenerable compile output (notes/, AI notes) are never touched.
 *   fetchRows(query)   -> [{ slug, page_class }]   (PostgREST read of wiki_pages)
 *   isRegenerable(rel) -> boolean                  (recipes/_shared/page-classes.mjs)
 */
const REF_CHUNK = 20;
export const referencingPagesQuery = (ids) =>
  `wiki_pages?select=slug,page_class&or=(${ids.map((id) => `body.ilike.*${id}*`).join(",")})&limit=2000`;
export const ownedBySourceLeafSweep = (slug) => slug.startsWith("content/source/") || slug.startsWith("content/thought/");

export async function findPagesReferencing({ ids, fetchRows, isRegenerable }) {
  const out = new Map();
  const list = [...new Set((ids || []).filter((id) => UUID.test(String(id))))];
  for (let i = 0; i < list.length; i += REF_CHUNK) {
    for (const r of await fetchRows(referencingPagesQuery(list.slice(i, i + REF_CHUNK)))) {
      const slug = String(r.slug || "");
      if (!slug || ownedBySourceLeafSweep(slug) || slug.startsWith("notes/")) continue;
      if (!isRegenerable(`${slug}.md`)) continue;
      out.set(slug, r.page_class || null);
    }
  }
  return out; // slug -> page_class
}

/** the ledger of withdrawn pages that are not entity pages (entities have their own failed-entity ledger) */
export const WITHDRAWN_FILE = ".withdrawn-pages.json";
const LEDGER_MAX_AGE_MS = 6 * 3600_000;
export function mergeWithdrawn(prev, slugs, nowMs) {
  const m = new Map((Array.isArray(prev) ? prev : []).map((e) => [e.slug, e]));
  for (const s of slugs) m.set(s, { slug: s, at: nowMs });
  return [...m.values()].sort((a, b) => a.slug.localeCompare(b.slug));
}
/** entries still to be retried: the page is not back yet, and the entry is not older than 6 h (a page that never returns, e.g. a swept notebook, must not retry for ever) */
export function pendingWithdrawn(entries, { exists, nowMs }) {
  return (Array.isArray(entries) ? entries : []).filter((e) => e && e.slug && nowMs - Number(e.at || 0) < LEDGER_MAX_AGE_MS && !exists(e.slug));
}

/**
 * The compile's hidden-source prelude, FAIL CLOSED: read the newly hidden sources, the entities that cite them and every
 * other compiler-owned page that names them; withdraw all those pages; ledger the non-entity ones. A failed read or
 * withdrawal THROWS before anything else runs - the compile fails (no recipe, no full-rebuild fallback, the watermark is not
 * written) and the change watch retries through its capped backoff. Returns the citing entity ids.
 *   withdraw(ids)      -> number   withdraws the citing entities' pages (entity slug mapping lives with the caller)
 *   withdrawSlugs(s[]) -> number   withdraws pages by slug (file + row)
 *   record(slugs)      -> void     writes the ledger of withdrawn non-entity pages
 */
export async function hiddenPrelude({ sinceIso, fetchHiddenSince, fetchEntityIds, withdraw, fetchRows = null, isRegenerable = () => false, withdrawSlugs = null, record = () => {}, log = () => {} }) {
  if (!sinceIso) return [];
  const hidden = (await fetchHiddenSince(sinceIso)).map((r) => r.id).filter((id) => UUID.test(String(id)));
  const citing = new Set();
  for (let i = 0; i < hidden.length; i += CHUNK) {
    for (const r of await fetchEntityIds(hidden.slice(i, i + CHUNK))) citing.add(r.entity_id);
  }
  const ids = [...citing];
  if (ids.length) {
    const n = await withdraw(ids);
    if (n) log(`withdrew ${n} entity page(s) citing a newly hidden source (regenerated below; a failure leaves them withdrawn)`);
  }
  if (fetchRows && withdrawSlugs && hidden.length) {
    const refs = await findPagesReferencing({ ids: hidden, fetchRows, isRegenerable });
    if (refs.size) {
      await withdrawSlugs([...refs.keys()]);
      const ledgered = [...refs].filter(([, cls]) => cls !== "entity").map(([slug]) => slug);
      if (ledgered.length) record(ledgered);
      log(`withdrew ${refs.size} page(s) that name a newly hidden source (${ledgered.length} ledgered for retry; e.g. ${[...refs.keys()].slice(0, 3).join(", ")})`);
    }
  }
  return ids;
}

/** remove pages by slug: the file under the vault root and the wiki_pages row */
export async function withdrawSlugPages({ slugs, vaultRoot, remove, deleteRows }) {
  for (const s of slugs) await remove(`${vaultRoot}/${s}.md`);
  if (slugs.length) await deleteRows(slugs);
  return slugs.length;
}
