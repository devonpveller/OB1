// deno test --allow-read src/contracts/hidden_inventory_test.ts - rw-hidden-source-reads, round 3 (coordinator stopping rule): the INVENTORY of
// every file that can read a source row for a caller, and the guard that fails closed when a new one appears.
//
// The rule: a route or repo function that emits a row describing a source to a non-admin reduces it for a hidden or erased source through
// the ONE allow-list reducer (contracts/logic/hidden.ts: maskSourceRow / reduceIfHidden), so a field added later, or a route added later, is
// masked by default. This test is a TRIPWIRE, not a proof: it scans src/ for the files that mention a source table (or a wiki page) and
// requires each to be named below, either as REDUCED (and the file must really use a reducer or an active-only filter) or EXEMPT (with the
// reason). A new file that reads sources and is in neither list fails, so whoever adds it must decide, here, how it is reduced.
// What it cannot see: a file that reads sources through another file's function (the function's own file is the one named), a route that
// returns a source's fields from a cache, and a reducer that is imported and then not applied. The integration test (every route of the
// inventory scanned with planted strings, plus the mutants) is the proof; this is what stops the inventory going stale.
import { assert, assertEquals } from "jsr:@std/assert@1";
import { maskSourceRow, reduceIfHidden } from "./logic/hidden.ts";

const READS = /public\.sources|public\.source_tombstones|public\.source_revisions|public\.source_corroborations|public\.held_sources|public\.source_chunks|JOIN sources|FROM sources|wiki_pages/;
const REDUCERS = /maskSourceRow|reduceIfHidden|reduceReference|reduceTombstone|hiddenSourceIds|hiddenSourceUrls|seesHiddenSources|isHiddenLifecycle|retraction_committed_at IS NULL|= 'active'/;

// file (relative to src/) -> how it is reduced for a non-admin
const REDUCED: Record<string, string> = {
  "contracts/repo/sources.ts": "reference(), chunkContext(), quality(), tombstone reads: reduceReference / reduceTombstone / reducedStateDetail; hiddenSourceIds, hiddenSourceUrls",
  "contracts/repo/references.ts": "referenceById, holderReferences, diffCheck (maskHidden), noteRefsView, anyTarget (a hidden source is not a target): maskSourceRow / reduceIfHidden",
  "contracts/repo/source_reader.ts": "the reader's reduced answer: maskSourceRow",
  "contracts/repo/knowledge.ts": "neighbours, search (hidden excluded), claims edges, timeline, trail, leads, sourceStates: reduceIfHidden, stripNaming, SQL filters",
  "contracts/repo/ideas.ts": "userSources, produced sources, dossier, document links, context graph: reduceIfHidden",
  "contracts/repo/cleanup.ts": "listSources, candidates: reduceIfHidden",
  "contracts/repo/cast.ts": "grounding labels, share preview: reduceIfHidden",
  "contracts/repo/lifecycle.ts": "dependence (titles of other sources), tombstone writes: hiddenSourceIds; erase/lift answers reduced in routes/lifecycle.ts",
  "contracts/repo/library.ts": "active sources only (SQL filter)",
  "documents/hub.ts": "hub centre title: isHiddenLifecycle",
  "documents/seed.ts": "a hidden dossier is not transcluded: hiddenSourceIds",
  "intake/repo.ts": "extract and import rows: reduceIfHidden",
  "repositories/notebooks.ts": "active sources only (retraction_committed_at IS NULL)",
  "rooms/context.ts": "active sources only (retraction_committed_at IS NULL)",
  "routes/grounding.ts": "active sources only (retraction_committed_at IS NULL)",
  "routes/documents.ts": "the references panel: SQL mask of title and pinned revision, titles of listed rows",
  "routes/graph.ts": "wiki graph titles of a hidden leaf: seesHiddenSources",
  "routes/search.ts": "wiki search: hidden leaf pages are not hits",
};

const EXEMPT: Record<string, string> = {
  "contracts/migrate-references.ts": "the batch migration tool (run by an operator or a service); no read route",
  "contracts/repo/flags.ts": "an existence check of the flagged source only; nothing is returned",
  "contracts/repo/gaps.ts": "counts distinct domains of active grounding; no source row is returned",
  "contracts/repo/sessions.ts": "held sources and wiki page marks of a session; a held source is not hidden",
  "contracts/repo/trust.ts": "an id lookup of a report source; no field is returned",
  "contracts/repo/episode_inputs.ts": "mentions wiki pages of entities and notebooks only (comment); a report is read from the private reports",
  "contracts/schemas/library.ts": "schema text only",
  "documents/candidates.ts": "ids; the titles come from search(), which excludes hidden sources for a non-admin",
  "documents/ownership.ts": "SQL predicate builders; no row",
  "documents/refinery.ts": "existence checks only",
  "documents/repo.ts": "a comment: a user document has no wiki row",
  "export/repo.ts": "a suppressed source is REFUSED (422) and its title never printed (export/exporter.ts)",
  "repositories/import.ts": "writer (update of a source's content)",
  "repositories/notes.ts": "writer of wiki pages for notes",
  "repositories/sources.ts": "the legacy source reads; guarded by the route middleware hiddenGuard in routes/sources.ts",
  "util/notes-parse.ts": "a comment",
  "util/structured-note-check.ts": "a comment",
};

async function walk(dir: URL, out: string[] = []): Promise<string[]> {
  for await (const e of Deno.readDir(dir)) {
    const u = new URL(e.name + (e.isDirectory ? "/" : ""), dir);
    if (e.isDirectory) {
      if (e.name === "generated" || e.name === "node_modules") continue;
      await walk(u, out);
    } else if (e.name.endsWith(".ts") && !e.name.endsWith("_test.ts") && !e.name.endsWith("_fixtures.ts") && e.name !== "examples.ts") out.push(u.pathname);
  }
  return out;
}

Deno.test("every file that can read a source row is in the hidden-source inventory (REDUCED or EXEMPT with a reason)", async () => {
  const root = new URL("../", import.meta.url);
  const rootPath = decodeURIComponent(root.pathname).replace(/^\/([A-Za-z]:)/, "$1");
  const found: string[] = [];
  for (const f of await walk(root)) {
    const p = decodeURIComponent(f).replace(/^\/([A-Za-z]:)/, "$1");
    if (READS.test(await Deno.readTextFile(p))) found.push(p.slice(rootPath.length));
  }
  const named = new Set([...Object.keys(REDUCED), ...Object.keys(EXEMPT)]);
  assertEquals(found.filter((f) => !named.has(f)).sort(), [], "a file reads source rows and is not in the inventory: decide how it is reduced and add it to REDUCED or EXEMPT");
  assertEquals([...named].filter((f) => !found.includes(f)).sort(), [], "an inventory entry names a file that no longer reads source rows (stale)");
  assertEquals(Object.keys(REDUCED).filter((f) => f in EXEMPT), []);
});

Deno.test("every REDUCED file really uses a reducer or an active-only filter", async () => {
  const root = decodeURIComponent(new URL("../", import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, "$1");
  for (const f of Object.keys(REDUCED)) {
    const text = await Deno.readTextFile(root + f);
    assert(REDUCERS.test(text), `${f} is listed as reduced (${REDUCED[f]}) but names no reducer, hidden check or active filter`);
  }
});

Deno.test("maskSourceRow: every key is null unless named, and a field added later is masked until someone names it", () => {
  const row = { id: "i", state: "suppressed", title: "T", url: "U", revision: 2, corroboration: { givers: 1 }, brand_new_field: "x" };
  assertEquals(maskSourceRow(row, ["id", "state"], { title: "" }), { id: "i", state: "suppressed", title: "", url: null, revision: null, corroboration: null, brand_new_field: null });
  assertEquals(reduceIfHidden(row, false, false, ["id"]), row, "a visible source is returned as it was");
  assertEquals(reduceIfHidden(row, true, true, ["id"]), row, "an admin reads the row");
  assertEquals((reduceIfHidden(row, true, false, ["id"]) as Record<string, unknown>).brand_new_field, null);
});
