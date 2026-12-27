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
  "contracts/repo/claim_read.ts": "rw-claim-read: the edges are claims()' own (reduceIfHidden); no kind, chunk or quote is read for a hidden source unless the caller sees hidden sources (isHiddenLifecycle)",
  "contracts/repo/episode_sources.ts": "rwr-pod-about-api: the sources an episode may be made from are the ACTIVE rows only (source_lifecycle_state = 'active'): a hidden, cut-loose or erased source is not listed, cannot be chosen and reads as missing",
  "contracts/repo/knowledge.ts": "neighbours, search (hidden excluded), claims edges, timeline, trail, leads, sourceStates: reduceIfHidden, reduceContext, SQL filters",
  "contracts/repo/ideas.ts": "userSources, produced sources, dossier, document links, context graph: reduceIfHidden",
  "contracts/repo/cleanup.ts": "listSources, candidates: reduceIfHidden",
  "contracts/repo/cast.ts": "grounding labels, share preview: reduceIfHidden",
  "contracts/repo/lifecycle.ts": "dependence (titles of other sources), tombstone writes: hiddenSourceIds; erase/lift answers reduced in routes/lifecycle.ts",
  "contracts/repo/library.ts": "active sources only (SQL filter)",
  "contracts/repo/library_reports.ts": "rwr-lib-reports-api: active sources only (SQL filter: a report, a cited source and a counted source are each active; a hidden one is neither listed, joined nor counted)",
  "data_export/catalog.ts": "rwr-data-export (V7 integration): the caller's own export; a shared source or reference target is written only when its retraction is neither staged nor committed (retracted_at IS NULL AND retraction_committed_at IS NULL), so a hidden source's title and link are never exported; held sources are the caller's own (owner-checked join)",
  "documents/hub.ts": "hub centre title: isHiddenLifecycle",
  "documents/seed.ts": "a hidden dossier is not transcluded: hiddenSourceIds",
  "intake/repo.ts": "extract and import rows: reduceIfHidden",
  "repositories/notebooks.ts": "active sources only (retraction_committed_at IS NULL)",
  "rooms/context.ts": "active sources only (retraction_committed_at IS NULL)",
  "rooms/subjects.ts": "active sources only: hiddenSourceIds + retraction_committed_at IS NULL on every shared read; a private source only through the owner-scoped inlet_private_source",
  "routes/grounding.ts": "active sources only: every query, the extraction-queue backlog count included, joins sources with retraction_committed_at IS NULL",
  "routes/documents.ts": "the references panel: SQL mask of title and pinned revision, titles of listed rows",
  "routes/graph.ts": "wiki graph titles of a hidden leaf: seesHiddenSources",
  "routes/search.ts": "wiki search: hidden leaf pages are not hits",
  // V6 integration: files from items built beside rw-hidden-source-reads
  "outcome/repo.ts": "rwr-import-joinup: a shared source is read only when active (lifecycleActive: lifecycle = 'active'; a withdrawn page answers kind withdrawn with no title, id or figure); counts and the person's own items only",
  "batch/repo.ts": "rwr-import-batch-api existingCopies: a shared source only when active (lifecycle = 'active'); otherwise the caller's own private items and held sources; an id is returned, no field",
  "contracts/repo/suggestions.ts": "rwr-cleanup-scan: only live shared sources are subjects (lifecycle active in SQL); a stored preview is re-checked on every read (liveSql), so a source hidden later drops out and no title is served",
  "contracts/repo/saved.ts": "rwr-saved: a source that is not active reads as its state and reason only (logic/saved.ts hidden()); a claim of a hidden synthesis reads unavailable to a non-admin (seesHiddenSources, CLAIM_OF_HIDDEN_SYNTHESIS)",
};

const EXEMPT: Record<string, string> = {
  "contracts/migrate-references.ts": "the batch migration tool (run by an operator or a service); no read route",
  "contracts/logic/hidden.ts": "the reducer itself and its SQL fragments (CLAIM_OF_HIDDEN_SYNTHESIS); no route",
  "contracts/repo/source_authority.ts": "who may hide / restore / sever / erase (D3, D4): an ownership lookup of a held source; no source row is returned",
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
  // V6 integration: files from items built beside rw-hidden-source-reads
  "contracts/repo/dependence_set.ts": "rw-cleanup-sources-speed: public.source_dependence() for many sources at once (the SQL fragment only); its callers (cleanup.ts listSources, derived_unlinked.ts) keep the kind of each connection and count it, and return no field of any source it names (a report or lead's title sits in the row's detail, which neither caller returns)",
  "contracts/repo/derived_unlinked.ts": "rw-cleanup-doors-scope (T7): the lifecycle and trail times of a suppressed source, for the derived unlinked state; no field of the source is returned (the callers reduce after it)",
  "util/legacy-note-owner.ts": "rw-note-legacy-owner: the operator migration tool over notes/ files and their wiki_pages rows (a note is not a source leaf); no read route",
  "contracts/logic/topics_cache.ts": "rw-discover-topics-speed: holds the answer of repo/library.ts topics() (reduced there: sources counts ACTIVE leaves, the rest are a count only, never a title); it reads no source row itself (its comment names the tables topics() reads)",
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

// ── the VAULT reads (review 1, blocker): a source's leaf page is a file (source/<uuid>.md) with its title, link and text, and a git history of its
// past versions. A route that reads a vault file by a caller's path reads it outside every table above, so it is inventoried here: every file that
// reads the vault names how the path is scoped. The two routes that accept ANY vault .md path (export, note-history) are guarded by
// ownedPathParam, which answers a hidden or erased source's leaf as a missing note to a non-admin.
const VAULT_READS = /\bvault(?:Read|FileHistory|GitShow|FolderHistory)\b|\breadNote\(/;
const VAULT: Record<string, string> = {
  "documents/refinery.ts": "documents/ paths of the caller's own documents (ownedPath)",
  "documents/repo.ts": "documents/ paths of the caller's own documents (ownedPath)",
  "documents/seed.ts": "the caller's own seeded document",
  "documents/versions.ts": "documents/ paths of the caller's own documents (ownedPath)",
  "documents/export_version.ts": "documents/ paths of the caller's own documents (ownedPath, then the route's ownedPathParam)",
  "repositories/notes.ts": "every path is notes/-prefixed (notesRel); a note is not a source leaf",
  "routes/documents.ts": "documents/ paths (ownedPath)",
  "rooms/subjects.ts": "documents/ path of the caller's own document only: the listing row is read by id and must be the caller's (owner_sub), never a path from the request",
  "routes/export.ts": "ANY vault .md: ownedPathParam (the leaf guard) is mounted on the router",
  "export/exporter.ts": "readNote(rel) is called with the path export.ts already passed through ownedPathParam",
  "routes/note-history.ts": "ANY vault .md for the read-only history: ownedPathParam (the leaf guard) is mounted on the router",
  "routes/notes.ts": "notes/-prefixed paths only (repo.readNote -> notesRel)",
  "routes/note-refs.ts": "notes/*.md only (notePath)",
  "util/changeslog.ts": "the notes/Changes log",
  "util/vault.ts": "the primitives (no route)",
  "data_export/documents.ts": "rwr-data-export (V7 integration): documents/ files of the caller's own folder and the caller's own listing rows (owner_sub = caller); never a path from a request",
  "documents/changes.ts": "rwr-doc-changes-api: documents/ paths of the caller's own documents (ownedPath, then the listing row's owner_sub)",
};

Deno.test("every file that reads the vault by a path is in the vault inventory, and the routes that take any .md path carry the leaf guard", async () => {
  const root = new URL("../", import.meta.url);
  const rootPath = decodeURIComponent(root.pathname).replace(/^\/([A-Za-z]:)/, "$1");
  const found: string[] = [];
  for (const f of await walk(root)) {
    const p = decodeURIComponent(f).replace(/^\/([A-Za-z]:)/, "$1");
    if (VAULT_READS.test(await Deno.readTextFile(p))) found.push(p.slice(rootPath.length));
  }
  assertEquals(found.filter((f) => !(f in VAULT)).sort(), [], "a file reads the vault by a path and is not in the vault inventory: say how its path is scoped (a source leaf page is a vault file)");
  assertEquals(Object.keys(VAULT).filter((f) => !found.includes(f)).sort(), [], "a vault inventory entry names a file that no longer reads the vault (stale)");
  const own = await Deno.readTextFile(rootPath + "documents/ownership.ts");
  assert(/sourceLeafId/.test(own) && /hiddenSourceIds/.test(own) && /seesHiddenSources/.test(own), "ownedPathParam no longer carries the leaf guard");
  for (const r of ["routes/export.ts", "routes/note-history.ts"]) {
    assert(/\.use\("\*", ownedPathParam\(/.test(await Deno.readTextFile(rootPath + r)), `${r} must mount ownedPathParam (the leaf guard) on its router`);
  }
});

// ── round 8: every place that STORES or READS the text of a claim (D1: the claims of a hidden synthesis are an admin's) ──────────────────────
// public.claims is the home of claim text; source_corroborations.claim_text is a COPY (the synthesis line a corroboration was judged on);
// source_dependence() returns left(c.text, 200) per claim edge; research_jobs.result (curator.claims.filed, line_credibility) and
// research_private_reports(.claim) hold lines of the OWNER'S OWN run or private report (owner-only reads, not a shared route). A file that
// mentions any of them must be named here, GUARDED (it must carry the hidden-synthesis predicate or the seeHidden flag) or NOT_TEXT
// (it returns no claim text for a caller, with the reason). A new carrier fails until someone decides.
const CLAIM_TEXT = /public\.claims|claim_sources|source_corroborations|claim_text|research_private_report|line_credibility|source_dependence/;
const GUARD = /CLAIM_OF_HIDDEN_SYNTHESIS|seeHidden|seesHiddenSources|source_lifecycle_state\(y\.retraction_committed_at/;
const CLAIM_GUARDED: Record<string, string> = {
  "outcome/repo.ts": "rwr-import-joinup: a COUNT of the active 'states' claims of the caller's own import's source, claimVisibleTo(caller) and NOT CLAIM_OF_HIDDEN_SYNTHESIS; no claim text is returned",
  "contracts/repo/knowledge.ts": "claims list, search, timeline, neighbours contested: CLAIM_OF_HIDDEN_SYNTHESIS",
  "contracts/repo/source_reader.ts": "the reader's claims: CLAIM_OF_HIDDEN_SYNTHESIS (dropped)",
  "contracts/repo/claim_read.ts": "rw-claim-read: the claim is claims()' own; a related claim passes claimVisibleTo and CLAIM_OF_HIDDEN_SYNTHESIS; contradicted_by_newer leaves a hidden report's claim out for a caller who may not see it",
  "contracts/repo/sources.ts": "quality(): co-grounds / contradicts rows dropped, the corroboration line blanked by provenance (job) with a normalised-text backstop (CORROBORATION_LINE_OF_HIDDEN)",
  "contracts/repo/ideas.ts": "produced.claims and the context graph: CLAIM_OF_HIDDEN_SYNTHESIS / lifecycle-state form",
  "contracts/repo/lifecycle.ts": "dependence claim_text blanked for a hidden synthesis's claim",
  "contracts/repo/research_runs.ts": "reused-claim text: CLAIM_OF_HIDDEN_SYNTHESIS",
  "documents/hub.ts": "contested_claims: CLAIM_OF_HIDDEN_SYNTHESIS",
  "contracts/repo/suggestions.ts": "rwr-cleanup-scan: CLAIM_LIVE (CLAIM_OF_HIDDEN_SYNTHESIS) on every claim it selects, and again on read (liveSql)",
  "contracts/repo/saved.ts": "rwr-saved claim views: a claim of a hidden synthesis reads unavailable to a non-admin (CLAIM_OF_HIDDEN_SYNTHESIS, V6 integration)",
  "contracts/repo/library_reports.ts": "rwr-lib-reports-api: no claim text at all (ids and counts); a claim of a hidden synthesis is not answered for (CLAIM_OF_HIDDEN_SYNTHESIS) and a hidden synthesis is no report, so its claims are never counted",
};
const CLAIM_NOT_TEXT: Record<string, string> = {
  "contracts/logic/hidden.ts": "the predicates themselves (CLAIM_OF_HIDDEN_SYNTHESIS, CORROBORATION_LINE_OF_HIDDEN): existence tests, no text returned",
  "contracts/logic/dependence.ts": "pure aggregation of the rows lifecycle.ts already blanked",
  "contracts/repo/dependence_set.ts": "rw-cleanup-sources-speed: source_dependence() for many sources in one statement (a SQL fragment); a claim edge's text rides in the row's detail, which its two callers never return: the listing counts kinds, the derived-unlinked read tests existence",
  "contracts/repo/derived_unlinked.ts": "rw-cleanup-doors-scope (T7): source_dependence() rows read for their kind and the claim id's visibility (claimIdVisibleTo); no claim text returned",
  "contracts/logic/source_reader.ts": "pure placement of claims the repo already filtered",
  "contracts/repo/episode_inputs.ts": "the owner's own private report (owner_sub bound)",
  "data_export/catalog.ts": "rwr-data-export (V7 integration): claim text only from the caller's OWN private store (repo/private.ts owner-scoped reads) and research_private_reports (owner_sub bound); no shared claim, so no hidden synthesis's claim, is exported",
  "contracts/repo/flags.ts": "a table-name map for an existence check; nothing returned",
  "contracts/repo/gaps.ts": "a boolean (coveredBy)",
  "contracts/repo/library.ts": "waiting-claims excludes hidden-synthesis claims for every caller (inline predicate, decided 6b); recent counts only",
  "contracts/repo/pending_refs.ts": "the caller's own queued cite; a source id and an existence check",
  "contracts/repo/private_claims.ts": "the private-only predicate itself; no row",
  "contracts/repo/references.ts": "a comment: nothing here reads claims",
  "contracts/repo/trust.ts": "source ids of the owner's own report; verdicts only, no text",
  "contracts/schemas/library.ts": "schema text only",
  "contracts/schemas/source_reader.ts": "schema text only",
  "documents/refinery.ts": "dependence counts and an existence lookup; no claim text",
  "documents/seed.ts": "the owner's own idea's produced claims (already filtered in ideas.ts)",
};

function walk2(rootPath: string): string[] {
  const out: string[] = [];
  const rec = (d: string) => {
    for (const e of Deno.readDirSync(d)) {
      if (e.isDirectory) { if (e.name !== "generated" && e.name !== "node_modules") rec(d + e.name + "/"); }
      else if (e.name.endsWith(".ts") && !e.name.endsWith("_test.ts") && !e.name.endsWith("_fixtures.ts") && e.name !== "examples.ts") out.push(d + e.name);
    }
  };
  rec(rootPath);
  return out;
}

Deno.test("every file that stores or reads claim text is in the claim-text inventory, and a GUARDED file carries the hidden-synthesis predicate", async () => {
  const root = new URL("../", import.meta.url);
  const rootPath = decodeURIComponent(root.pathname).replace(/^\/([A-Za-z]:)/, "$1");
  const found: string[] = [];
  for (const f of await walk(root)) {
    const p = decodeURIComponent(f).replace(/^\/([A-Za-z]:)/, "$1");
    if (CLAIM_TEXT.test(await Deno.readTextFile(p))) found.push(p.slice(rootPath.length));
  }
  const named = new Set([...Object.keys(CLAIM_GUARDED), ...Object.keys(CLAIM_NOT_TEXT)]);
  assertEquals(found.filter((f) => !named.has(f)).sort(), [], "a file reads or stores claim text and is not in the claim-text inventory: decide how a hidden synthesis's claims are kept from a non-admin and add it");
  assertEquals([...named].filter((f) => !found.includes(f)).sort(), [], "a claim-text inventory entry names a file that no longer touches claim text (stale)");
  for (const f of Object.keys(CLAIM_GUARDED)) {
    assert(GUARD.test(await Deno.readTextFile(rootPath + f)), `${f} is listed as guarded (${CLAIM_GUARDED[f]}) but carries no hidden-synthesis predicate or seeHidden flag`);
  }
  // the one COPY of claim text in a table of its own (source_corroborations.claim_text): every read of the table that is not a count must carry
  // the provenance guard (CORROBORATION_LINE_OF_HIDDEN, logic/hidden.ts). Per-read, not per-file: a second read of the table in sources.ts
  // raises the first count above the second and fails. ideas.ts reads givers and amount only (no claim_text).
  for (const f of walk2(rootPath)) {
    const text = await Deno.readTextFile(f);
    if (f.endsWith("contracts/logic/hidden.ts") || f.endsWith("contracts/repo/ideas.ts")) continue;
    const reads = (text.match(/FROM public\.source_corroborations/g) ?? []).length;
    const guards = (text.match(/\$\{CORROBORATION_LINE_OF_HIDDEN\(/g) ?? []).length;
    assertEquals(guards, reads, `${f}: ${reads} read(s) of source_corroborations, ${guards} carrying CORROBORATION_LINE_OF_HIDDEN`);
  }
  const ideas = await Deno.readTextFile(rootPath + "contracts/repo/ideas.ts");
  assert(!/sc\.claim_text/.test(ideas), "ideas.ts must not read source_corroborations.claim_text (counts only)");
});
