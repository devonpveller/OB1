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
