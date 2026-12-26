/**
 * sweep-proof - when is a source or a thought GONE? (rw-wiki-sweep-guard, attempt 2)
 *
 * ABSENCE FROM A LIST IS NOT PROOF: an answer that is short or empty lacks sources that are still there. So a page that names
 * a source or thought is withdrawn at once, without a limit (its text must not stay readable), only on PROOF: one request that
 * asks for the missing ids TOGETHER WITH CONTROL ids that this compile's own list holds, whose answer is well formed, holds
 * every control and does not hold the asked id. Controls missing, an error, a malformed answer, or no controls at all (an empty
 * list) prove nothing: the caller leaves the page to the clean-up guard. An id that comes back is present: the list was short.
 *
 * No database grant is involved: the lookup is the wiki's own read of `sources` (and `thoughts`, with the condition of the
 * wiki's normal query, user_id is null = shared).
 */
export const BATCH = 80; // ids per request, controls included (the URL stays short)
export const CONTROLS = 3;

const norm = (id) => String(id).toLowerCase();

// n ids spread over the list, none of them in `not`
function pickControls(known, not, n) {
  const pool = known.filter((id) => !not.has(norm(id)));
  if (!pool.length) return [];
  const out = [];
  for (let i = 0; i < Math.min(n, pool.length); i++) out.push(pool[Math.floor((i * pool.length) / Math.min(n, pool.length))]);
  return out;
}

/**
 * ids: the ids to judge. known: ids of this compile's own list (the controls come from it).
 * lookup(list) -> the rows ({ id }) of those of `list` that exist (and are shared, for thoughts); may throw.
 * -> { gone: Set, present: Set } (ids as given, lower case); an id in neither was not proven either way.
 */
export async function proveGone({ ids, known, lookup }) {
  const gone = new Set();
  const present = new Set();
  const asked = [...new Set([...ids].map(norm))];
  const size = Math.max(1, BATCH - CONTROLS);
  for (let i = 0; i < asked.length; i += size) {
    const chunk = asked.slice(i, i + size);
    const controls = pickControls(known || [], new Set(chunk), CONTROLS).map(norm);
    if (!controls.length) continue; // nothing to check the answer against
    let rows;
    try { rows = await lookup([...chunk, ...controls]); } catch { continue; }
    if (!Array.isArray(rows) || rows.some((r) => !r || r.id === undefined || r.id === null)) continue;
    const got = new Set(rows.map((r) => norm(r.id)));
    if (!controls.every((c) => got.has(c))) continue; // the answer lacks a row that must be there: it proves nothing
    for (const id of chunk) (got.has(id) ? present : gone).add(id);
  }
  return { gone, present };
}
