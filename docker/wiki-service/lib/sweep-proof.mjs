/**
 * sweep-proof - when is a source or a thought GONE? (rw-wiki-sweep-guard, attempt 2)
 *
 * ABSENCE FROM A LIST IS NOT PROOF: an answer that is short or empty lacks sources that are still there. So a page that names
 * a source or thought is withdrawn at once, without a limit (its text must not stay readable), only on PROOF: one request that
 * asks for the missing ids TOGETHER WITH CONTROL ids that this compile's own list holds, whose answer is well formed, holds
 * every control and does not hold the asked id. Controls missing, an error, a malformed answer, or no controls at all (an empty
 * list) prove nothing: the caller leaves the page to the clean-up guard. An id that comes back is present: the list was short.
 *
 * Known limits: a row cap below the request size (none is set today) is not detected; a database role that cannot see part of the
 * sources looks like erasure (the notice is the sign); the last source of all has no control row.
 * No database grant is involved: the lookup is the wiki's own read of `sources`.
 */
export const BATCH = 80; // ids per request, controls included (the URL stays short)
export const CONTROLS = 3;

const norm = (id) => String(id).toLowerCase();
// only a strictly valid uuid is ever asked: a malformed id in a page text names nothing (it neither proves, blocks nor holds)
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
 * lookup(list) -> the rows ({ id }) of those of `list` that exist; may throw.
 * -> { gone: Set, present: Set, failed: n } (ids lower case); an id in neither was not proven either way; failed = the requests
 * that failed or whose answer lacked a control (the compile is then unfinished, so that the watch asks again). One refused request
 * never affects another.
 */
export async function proveGone({ ids, known, lookup }) {
  const gone = new Set();
  const present = new Set();
  let failed = 0;
  const asked = [...new Set([...ids].map(norm))].filter((i) => UUID.test(i));
  const size = Math.max(1, BATCH - CONTROLS);
  for (let i = 0; i < asked.length; i += size) {
    const chunk = asked.slice(i, i + size);
    const controls = pickControls(known || [], new Set(chunk), CONTROLS).map(norm);
    if (!controls.length) continue; // nothing to check the answer against
    let rows;
    try { rows = await lookup([...chunk, ...controls]); } catch { failed++; continue; }
    if (!Array.isArray(rows) || rows.some((r) => !r || r.id === undefined || r.id === null)) { failed++; continue; }
    const got = new Set(rows.map((r) => norm(r.id)));
    if (!controls.every((c) => got.has(c))) { failed++; continue; } // the answer lacks a row that must be there: it proves nothing
    for (const id of chunk) (got.has(id) ? present : gone).add(id);
  }
  return { gone, present, failed };
}
