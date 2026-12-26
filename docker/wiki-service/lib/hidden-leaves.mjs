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
const REF_PAGE = 1000;
const REF_CEILING = 200_000;
// How a page "names" a source: the matcher is a wiki_pages filter. "links" = containment on the GIN-indexed links column
// (every writer prints `[[content/source/<id>|...]]`, which extractLinks stores as `content/source/<id>`); "body" = a
// full-scan ILIKE on the markdown (also catches a bare id in prose). The default is chosen by a timed run (findings).
export const REF_MATCH = "links";
export const referencingFilter = (ids, by = REF_MATCH) =>
  by === "body"
    ? `or=(${ids.map((id) => `body.ilike.*${id}*`).join(",")})`
    : `or=(${ids.map((id) => `links.cs.["content/source/${id}"]`).join(",")})`;
// ORDERED, and paged by the caller: a flat limit silently clips (the obFetchAll lesson, 2026-08-23)
export const referencingPagesQuery = (ids, { offset = 0, limit = REF_PAGE, by = REF_MATCH } = {}) =>
  `wiki_pages?select=slug,page_class,frontmatter,links&${referencingFilter(ids, by)}&order=slug.asc&limit=${limit}&offset=${offset}`;
export const ownedBySourceLeafSweep = (slug) => slug.startsWith("content/source/") || slug.startsWith("content/thought/");

// -> Map slug -> { page_class, entityId (an entity page's frontmatter entity_id), leaves (the source ids the page links, hidden or not) }
export async function findPagesReferencing({ ids, fetchRows, isRegenerable, by = REF_MATCH }) {
  const out = new Map();
  const list = [...new Set((ids || []).filter((id) => UUID.test(String(id))))];
  for (let i = 0; i < list.length; i += REF_CHUNK) {
    const chunk = list.slice(i, i + REF_CHUNK);
    for (let offset = 0; ; offset += REF_PAGE) {
      const rows = await fetchRows(referencingPagesQuery(chunk, { offset, limit: REF_PAGE, by }));
      for (const r of rows) {
        const slug = String(r.slug || "");
        if (!slug || ownedBySourceLeafSweep(slug) || slug.startsWith("notes/")) continue;
        if (!isRegenerable(`${slug}.md`)) continue;
        const fm = r.frontmatter && typeof r.frontmatter === "object" ? r.frontmatter : {};
        const links = Array.isArray(r.links) ? r.links : [];
        out.set(slug, {
          page_class: r.page_class || null,
          entityId: Number.isInteger(fm.entity_id) ? fm.entity_id : null,
          leaves: links.map((l) => /^content\/source\/([0-9a-fA-F-]{36})$/.exec(String(l))?.[1]?.toLowerCase()).filter(Boolean),
        });
      }
      if (rows.length < REF_PAGE) break;
      if (offset + REF_PAGE > REF_CEILING) throw new Error(`page read exceeded ${REF_CEILING} rows`);
    }
  }
  return out;
}

/** the ledger of withdrawn pages that are not entity pages (entities have their own failed-entity ledger) */
export const WITHDRAWN_FILE = ".withdrawn-pages.json";
const LEDGER_MAX_AGE_MS = 6 * 3600_000;
export function mergeWithdrawn(prev, items, nowMs) {
  const m = new Map((Array.isArray(prev) ? prev : []).map((e) => [e.slug, e]));
  for (const it of items) {
    const e = typeof it === "string" ? { slug: it, leaves: [] } : it;
    m.set(e.slug, { slug: e.slug, at: nowMs, leaves: e.leaves || [] });
  }
  return [...m.values()].sort((x, y) => x.slug.localeCompare(y.slug));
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
  // The hidden sources' own LEAVES go first, here, fail closed (round 6, review blocker 1): the full-directory sweep after the
  // recipe is a second line, but it sits in non-fatal blocks, so a swallowed error there must never be the only thing between
  // a hidden source's text and the viewer. A throw here fails the compile before the watermark is written.
  if (withdrawSlugs && hidden.length) {
    await withdrawSlugs(hidden.map((id) => `content/source/${id}`));
    log(`withdrew the leaf page(s) of ${hidden.length} newly hidden source(s)`);
  }
  const citing = new Set();
  for (let i = 0; i < hidden.length; i += CHUNK) {
    for (const r of await fetchEntityIds(hidden.slice(i, i + CHUNK))) citing.add(r.entity_id);
  }
  if (citing.size) {
    const n = await withdraw([...citing]);
    if (n) log(`withdrew ${n} entity page(s) citing a newly hidden source (regenerated below; a failure leaves them withdrawn)`);
  }
  if (fetchRows && withdrawSlugs && hidden.length) {
    const refs = await findPagesReferencing({ ids: hidden, fetchRows, isRegenerable });
    if (refs.size) {
      await withdrawSlugs([...refs.keys()]);
      const hiddenSet = new Set(hidden.map((x) => x.toLowerCase()));
      const ledgered = [...refs].filter(([, v]) => v.page_class !== "entity")
        .map(([slug, v]) => ({ slug, leaves: v.leaves.filter((id) => !hiddenSet.has(id)) }));
      if (ledgered.length) record(ledgered);
      // an entity page found only by its links (the source link was deleted before the hide) is regenerated too
      let extra = 0;
      for (const [, v] of refs) if (v.page_class === "entity" && v.entityId != null && !citing.has(v.entityId)) { citing.add(v.entityId); extra++; }
      log(`withdrew ${refs.size} page(s) that name a newly hidden source (${ledgered.length} ledgered for retry, ${extra} extra entity id(s) made dirty; e.g. ${[...refs.keys()].slice(0, 3).join(", ")})`);
    }
  }
  return [...citing];
}

// ── rw-wiki-compile-portions: by STATE, not by time ─────────────────────────────────────────────────────────────────
// A hide is stamped with the START of its transaction. Asked "what was hidden since T", a hide still open at T is never seen.
// So nothing here asks for a time: the whole list of hidden sources (one small query) is compared with the list already dealt
// with. The stamp is only a name for this particular hide, so hiding, restoring and hiding again is a new one.
export const hiddenListQuery = (afterId, limit = 1000) =>
  `sources?select=id,retraction_committed_at&retraction_committed_at=not.is.null${afterId ? `&id=gt.${afterId}` : ""}&order=id.asc&limit=${limit}`;
export const allSourcesQuery = (afterId, limit = 5000) =>
  `sources?select=id,retraction_committed_at${afterId ? `&id=gt.${afterId}` : ""}&order=id.asc&limit=${limit}`;
export async function readById(fetchRows, query) {
  const out = [];
  for (let after = null; ;) {
    const rows = await fetchRows(query(after));
    if (!Array.isArray(rows)) throw new Error("the list of sources could not be read (no rows in the answer)");
    if (!rows.length) return out;
    out.push(...rows);
    after = rows[rows.length - 1].id;
  }
}

/**
 * seen = { id: stamp } of the hides already dealt with. fresh: to withdraw now; restored: shown again (or erased): the
 * entities they are linked to are written again. No list yet: with a mark (the service before this item, which withdrew by
 * time) only hides from a day before it are fresh, and standingSources finds what that missed; with no mark every one is.
 */
export function diffHidden(seen, rows, markIso = null) {
  const now = Object.fromEntries(rows.map((r) => [r.id, r.retraction_committed_at]));
  if (!seen) {
    const from = markIso ? Date.parse(markIso) - 24 * 3600_000 : -Infinity;
    return { fresh: rows.filter((r) => !(Date.parse(r.retraction_committed_at) < from)).map((r) => r.id), restored: [], seen: now };
  }
  return { fresh: rows.filter((r) => seen[r.id] !== r.retraction_committed_at).map((r) => r.id), restored: Object.keys(seen).filter((id) => !(id in now)), seen: now };
}

// a malformed id names nothing: it is not a source, so it neither blocks, holds nor proves
const CITED = /(?:^|\[\[)(?:content\/)?source\/([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})/g;
export const citedIn = (text) => new Set([...String(text || "").matchAll(CITED)].map((m) => m[1].toLowerCase()));

/**
 * The check of what STANDS on the pages, once per compile: which compiler-owned pages name a source that is hidden or no
 * longer there, in the FILE or in the ROW (the two can differ). Pages under content/source are judged by their own id.
 *   files, rows   Map slug -> Set of source ids
 *   sources       Map id -> hidden? (every source there is)
 * Returns [{ slug, hidden: [ids], erased: [ids] }], sorted.
 */
export function standingSources({ files, rows, sources, isRegenerable }) {
  const out = new Map();
  for (const m of [files, rows]) {
    for (const [slug, ids] of m) {
      const own = /^content\/source\/([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$/.exec(slug)?.[1]?.toLowerCase();
      if (!own && (ownedBySourceLeafSweep(slug) || !isRegenerable(`${slug}.md`))) continue;
      for (const id of own ? [own] : ids) {
        const hidden = sources.get(id);
        if (hidden === false) continue;
        const e = out.get(slug) || { slug, hidden: new Set(), erased: new Set() };
        (hidden ? e.hidden : e.erased).add(id);
        out.set(slug, e);
      }
    }
  }
  return [...out.values()].map((e) => ({ slug: e.slug, hidden: [...e.hidden].sort(), erased: [...e.erased].sort() })).sort((a, b) => a.slug.localeCompare(b.slug));
}

/**
 * What to do with them. before = { slug: key } of the last compile's withdrawals. A page that is back with the SAME ids names
 * them for another reason than its sources (a thought that quotes the link): with a hidden one it is withdrawn and set aside,
 * with erased ones only it stays (the link leads nowhere, and there is nothing to protect any more).
 * Pages that name erased sources: only those PROVEN gone reach this function (applyProof); there is no count limit, since a page
 * whose source is gone must not stay readable (absence from a list is not proof; proof is not limited).
 */
export function judgeStanding(list, before = {}) {
  const withdraw = [];
  const aside = [];
  const next = {};
  for (const e of list) {
    const key = [...e.hidden, "|", ...e.erased].join(",");
    const again = before[e.slug] === key;
    next[e.slug] = key;
    if (e.hidden.length || !again) withdraw.push(e.slug);
    if (e.hidden.length && again) aside.push(e.slug);
  }
  return { withdraw, aside, next };
}

/**
 * standingSources names pages whose sources are not in the list of sources (`erased`). Absence from a list proves nothing: only
 * the ids in `gone` (sweep-proof.mjs proveGone) count. A page left with no hidden and no proven id is returned in `unproven`
 * (its slug): nothing is withdrawn for it, the guard says so.
 */
export function applyProof(list, gone) {
  const out = [];
  const unproven = [];
  for (const e of list) {
    const erased = e.erased.filter((id) => gone.has(id));
    if (!e.hidden.length && !erased.length) { unproven.push(e.slug); continue; }
    out.push({ ...e, erased });
  }
  return { list: out, unproven };
}

/** remove pages by slug: the file under the vault root and the wiki_pages row */
export async function withdrawSlugPages({ slugs, vaultRoot, remove, deleteRows }) {
  for (const s of slugs) await remove(`${vaultRoot}/${s}.md`);
  if (slugs.length) await deleteRows(slugs);
  return slugs.length;
}
