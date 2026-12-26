/**
 * orphan-sweeps - the compile's three bulk clean-ups of pages and rows (entity pages, notebook hubs, source and thought
 * leaves), moved out of wiki-service.mjs so that they can be tested (rw-wiki-sweep-guard). The bodies are the ones that stood
 * in wiki-service.mjs; what they reach (the database, the notices) is handed in.
 */
import { readdir, readFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { keptEntityPages } from "./entity-links.mjs";
import { citedIn } from "./hidden-leaves.mjs";
import { createSweepGuard } from "./sweep-guard.mjs";
import { UUID } from "./sweep-proof.mjs";

export function createOrphanSweeps({
  outDir: WIKI_OUT_DIR, notesDir: NOTES_DIR, minLinked: BATCH_MIN_LINKED, slugifyEntity,
  fetchActiveThreadSlugs, deleteWikiPages, deleteWikiPagesUnder, pendingWithdrawnPages,
  notify, forgetNotice, maxPages, proveIds = null, now = Date.now, log = console.log, error = console.error,
}) {
  // the one gate of every bulk clean-up below (sweep-guard.mjs); the privacy withdrawals never use it
  const guard = createSweepGuard({ dir: WIKI_OUT_DIR, notify, forget: forgetNotice, maxPages, now, log: error });
  // PROOF (sweep-proof.mjs): proveIds({ sources: [ids] }) -> { sources: Set } of the sources PROVEN gone. A page that names one is
  // dead whatever any limit says (its text must not stay readable); none handed in = nothing is proven. Only strict uuids are asked.
  // THOUGHTS have no proof (a shared thought is never linked on the live schema): a page that names only thoughts, and a thought
  // leaf, go as on the base, outside the guard and not counted.
  const proven = (named, g) => new Set([...named].filter(([, n]) => n.s.some((i) => g.sources.has(i)) || n.thoughtOnly).map(([k]) => k));
  const proveSources = async (S) => (proveIds && S.size ? await proveIds({ sources: [...S] }) : { sources: new Set() });
  async function proveFiles(items) { // [{ key, abs }]: the pages that NAME a source proven gone, or only thoughts
    const named = new Map(); const S = new Set();
    for (const { key, abs } of items) {
      let text; try { text = await readFile(abs, "utf8"); } catch { continue; }
      const sources = [...citedIn(text)];
      named.set(key, { s: sources, thoughtOnly: !sources.length && /\[\[(?:content\/)?thought\/\d+/.test(text) });
      sources.forEach((i) => S.add(i));
    }
    return proven(named, await proveSources(S));
  }
  async function proveOwn(items) { // [{ key, source }]: the leaves whose OWN source is proven gone
    return proven(new Map(items.map((i) => [i.key, { s: [i.source] }])), await proveSources(new Set(items.map((i) => i.source))));
  }
// ── Orphan sweep ────────────────────────────────────────────────────────────
// slugifyEntity / slugifyNotebook are imported from the shared canonical
// module (top of file). Only used when an entity has no pinned wiki_slug yet.

// Walks one level under outDir/<subdir>/ and returns absolute paths of
// .md files, skipping README.md.
async function listEntityFiles(outDir) {
  const out = [];
  let typeDirs;
  try {
    typeDirs = await readdir(outDir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const d of typeDirs) {
    if (!d.isDirectory()) continue;
    // Non-entity page classes, each with its OWN kept-set, skipped here so the
    // entity sweep never deletes them against the wrong set: `notebook/` (P2
    // hubs → sweepOrphanNotebookPages), `topic/` (retired, swept wholesale),
    // `thought/`+`source/` (P1 leaves → sweepOrphanLeafPages).
    // `notebooks/` (plural) holds AI-authored notes (content/notebooks/<nb>/) —
    // author-owned-in-content, never swept. `notebook/` (singular) = the hubs.
    if (
      d.name === "notebook" || d.name === "notebooks" || d.name === "topic" ||
      d.name === "thought" || d.name === "source"
    ) continue;
    const dirPath = `${outDir}/${d.name}`;
    let entries;
    try {
      entries = await readdir(dirPath, { withFileTypes: true });
    } catch { continue; }
    for (const e of entries) {
      if (!e.isFile()) continue;
      if (!e.name.endsWith(".md")) continue;
      if (/^README\.md$/i.test(e.name)) continue;
      out.push(`${dirPath}/${e.name}`);
    }
  }
  return out;
}

// Brain → wiki delete-propagation. After each compile, query the
// authoritative kept-set from OpenBrain (entities meeting the
// BATCH_MIN_LINKED threshold) and remove any content/<type>/<slug>.md
// not in that set. This is what makes a thought-delete in the brain
// erase the corresponding wiki page on the next compile.
// Takes the compile's shared link snapshot (fetchEntityLinkData) so the
// kept-set here and the planned manifest are computed from the SAME data —
// they can never disagree about who deserves a page (lib/entity-links.mjs
// holds the invariant + the churn story). null snapshot → skip: a partial
// kept-set deletes real pages.
async function sweepOrphanEntityPages(linkData) {
  const minLinked = Math.max(1, Number(BATCH_MIN_LINKED) || 1);
  if (!linkData) {
    error("[wiki-service] orphan-sweep skipped: no entity link data this compile");
    return { kept: 0, deleted: 0, error: true };
  }
  const kept = keptEntityPages(linkData.entities, linkData.counts, minLinked, slugifyEntity);
  const files = await listEntityFiles(WIKI_OUT_DIR);
  let deleted = 0;
  const droppedSlugs = [];
  // listEntityFiles joins with "/": a "\" here is part of a file name (Linux),
  // never a separator - the dropped row is the file's own (rw-p1a-deploy-prep attempt 2)
  const relOf = (abs) => abs.slice(WIKI_OUT_DIR.length + 1);
  const drop = files.filter((abs) => !kept.has(relOf(abs)));
  const gate = await guard.check({
    step: "entity", label: "entity pages", candidates: drop.map(relOf), total: files.length, basisEmpty: kept.size === 0,
    reason: "the database listed no entity with links",
    prove: (names) => proveFiles(names.map((n) => ({ key: n, abs: `${WIKI_OUT_DIR}/${n}` }))),
  });
  const removeSet = new Set(gate.remove);
  for (const abs of drop.filter((a) => removeSet.has(relOf(a)))) {
    const rel = relOf(abs);
    try {
      await rm(abs, { force: true });
      deleted++;
      droppedSlugs.push(`content/${rel.replace(/\.md$/, "")}`);
    } catch (e) {
      error(`[wiki-service] orphan-sweep delete failed for ${rel}:`, e?.message || e);
    }
  }
  if (deleted > 0) {
    log(`[wiki-service] orphan-sweep: deleted ${deleted} stale entity page(s)`);
    await deleteWikiPages(droppedSlugs);
  }
  if (gate.released) await guard.finish("entity");
  return { kept: kept.size, deleted, proven: gate.proven, ...(gate.held ? { held: gate.held } : {}) };
}

// P2.3 — notebook hubs replace topic pages. Keep only `content/notebook/<slug>.md`
// for an ACTIVE thread (the slug kept-set comes from threads.slug), and RETIRE
// the old `topic/` layer wholesale (synthesis now lands in notebook/). The
// `notebook/` dir has its own kept-set here, exactly as `topic/` used to —
// don't let the entity sweep eat hubs (same bug-class as the leaf sweep).
async function sweepOrphanNotebookPages() {
  // 1. Retire the old layers (one-time, idempotent): `topic/` (research
  //    synthesis, superseded) and the SINGULAR `notebook/` (hubs moved into
  //    content/notebooks/<slug>/<slug>.md).
  let retired = 0;
  for (const d of ["topic", "notebook"]) {
    const dir = `${WIKI_OUT_DIR}/${d}`;
    if (existsSync(dir)) {
      try { await rm(dir, { recursive: true, force: true }); retired++; }
      catch (e) { error(`[wiki-service] ${d}/ retire failed:`, e?.message || e); }
    }
  }
  await rm(`${WIKI_OUT_DIR}/topic.md`, { force: true }).catch(() => {});
  await rm(`${WIKI_OUT_DIR}/notebook.md`, { force: true }).catch(() => {});
  // ...and their ROWS, every cycle (rw-p1a-deploy-prep, NA4-2): the layers are
  // retired wholesale, so every row under them goes too - with or without a
  // file, including one a writer racing this sweep (a backfill) left. Same
  // DELETE half as the other sweeps; a failed delete is logged, the
  // reconciliation names the orphans, and the renderer never presents one.
  const retiredRows = await deleteWikiPagesUnder(["content/topic", "content/notebook"]);
  if (retiredRows) log(`[wiki-service] orphan-sweep: deleted ${retiredRows} row(s) of the retired topic/+notebook/ layers`);

  // 2. Sweep notebook HUB pages (content/notebooks/<slug>/<slug>.md) whose
  //    thread is gone/archived. The folder also holds author-owned AI notes —
  //    only the hub file (named after its folder) is swept; AI notes are left.
  const nbDir = `${WIKI_OUT_DIR}/notebooks`;
  if (!existsSync(nbDir)) return { kept: 0, deleted: retired };
  let active = new Set();
  try {
    for (const slug of await fetchActiveThreadSlugs()) if (slug) active.add(slug);
  } catch (e) {
    error("[wiki-service] notebook-sweep query failed (skipping):", e?.message || e);
    return { kept: 0, deleted: retired, error: true };
  }
  let entries;
  try { entries = await readdir(nbDir, { withFileTypes: true }); } catch { return { kept: active.size, deleted: retired }; }
  let deleted = 0;
  const droppedHubSlugs = [];
  const hubOf = (slug) => `${nbDir}/${slug}/${slug}.md`;
  const folders = entries.filter((e) => e.isDirectory()).map((e) => e.name);
  const withHub = folders.filter((slug) => existsSync(hubOf(slug)));
  const drop = withHub.filter((slug) => !active.has(slug));
  const gate = await guard.check({
    step: "hubs", label: "notebook hubs", candidates: drop, total: withHub.length, basisEmpty: active.size === 0,
    reason: "the database listed no active notebook",
    prove: (names) => proveFiles(names.map((n) => ({ key: n, abs: hubOf(n) }))),
  });
  for (const slug of gate.remove) {
    try {
      await rm(hubOf(slug), { force: true });
      deleted++;
      droppedHubSlugs.push(`content/notebooks/${slug}/${slug}`); // the slug form the entity sweep uses
    } catch (err) { error(`[wiki-service] notebook hub delete failed for ${slug}:`, err?.message || err); }
  }
  // The DELETE half, as the entity and leaf sweeps do: a swept hub must lose
  // its row too, or the live renderer keeps presenting it (rw-p1a-render
  // attempt 2: the hub sweep removed the file and left an orphan row).
  if (droppedHubSlugs.length) await deleteWikiPages(droppedHubSlugs);
  if (deleted > 0 || retired > 0) {
    log(`[wiki-service] orphan-sweep: deleted ${deleted} stale notebook hub(s)${retired ? " + retired topic/+notebook/ layers" : ""}`);
  }
  if (gate.released) await guard.finish("hubs");
  return { kept: active.size, deleted: deleted + retired, proven: gate.proven, ...(gate.held ? { held: gate.held } : {}) };
}

// Recursively collect absolute paths of .md files under `dir`, skipping any
// directory whose absolute path is in `skip` (plus the usual build/git dirs).
async function collectMarkdown(dir, skip, acc = []) {
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); } catch { return acc; }
  for (const e of entries) {
    const abs = `${dir}/${e.name}`;
    if (e.isDirectory()) {
      if (skip.has(abs)) continue;
      if (/^(\.git|\.quartz-cache|public|node_modules)$/.test(e.name)) continue;
      await collectMarkdown(abs, skip, acc);
    } else if (e.isFile() && e.name.endsWith(".md")) {
      acc.push(abs);
    }
  }
  return acc;
}

// P1.5 — sweep provenance leaf pages (content/thought/<id>.md,
// content/source/<uuid>.md) no longer cited by ANY vault page. A leaf exists
// only to back a citation; once nothing links to it, remove it. CRITICAL: the
// kept-set is read from ON-DISK citations ([[thought/<id>…]] /
// [[source/<uuid>…]]) across every content/ + notes/ page — NOT from "ids
// cited this compile" — so an incremental compile (which regenerates only
// dirty pages) never deletes a leaf still cited by an unchanged page. This is
// a DEDICATED sweep, never the entity sweep (which keys on entity slugs and
// would delete every leaf — the P1.5 data-loss bug).
async function sweepOrphanLeafPages() {
  const thoughtDir = `${WIKI_OUT_DIR}/thought`;
  const sourceDir = `${WIKI_OUT_DIR}/source`;
  const droppedLeafSlugs = [];
  // Scan content/ (minus the leaf dirs themselves) + the author-owned notes/
  // layer, since a hand-written note may also [[source/…]] a leaf.
  const skip = new Set([thoughtDir, sourceDir]);
  const pages = [
    ...(await collectMarkdown(WIKI_OUT_DIR, skip)),
    ...(await collectMarkdown(NOTES_DIR, skip)),
  ];
  const keptThoughts = new Set();
  const keptSources = new Set();
  // Match BOTH the bare (`[[source/<uuid>]]`) and content-prefixed
  // (`[[content/source/<uuid>]]`) link forms. The compiler emits the prefixed
  // form (viewer's Quartz root is the whole vault, so leaf slugs are
  // `content/source/<uuid>`); the bare form is kept for backward-compat. If this
  // regex misses the emitted form, the keep-set is empty and EVERY leaf is
  // wrongly swept as an orphan.
  const reThought = /\[\[(?:content\/)?thought\/(\d+)/g;
  const reSource = /\[\[(?:content\/)?source\/([0-9a-fA-F-]{36})/g;
  const cites = new Map(); // slug -> the source ids its FILE names (the hidden-source check of what stands reads it)
  for (const p of pages) {
    let text;
    try { text = await readFile(p, "utf8"); } catch { continue; }
    let m;
    while ((m = reThought.exec(text)) !== null) keptThoughts.add(m[1]);
    while ((m = reSource.exec(text)) !== null) keptSources.add(m[1].toLowerCase());
    if (p.startsWith(`${WIKI_OUT_DIR}/`)) { const c = citedIn(text); if (c.size) cites.set(`content/${p.slice(WIKI_OUT_DIR.length + 1).replace(/\.md$/, "")}`, c); }
  }
  // rw-wiki-hidden-source round 6 (review c): a notebook hub withdrawn for a hidden source and not back yet (the model is down)
  // takes its VISIBLE leaves with it in this sweep (no page links them). Keep the leaves the ledger says it linked.
  try {
    for (const e of await pendingWithdrawnPages()) for (const id of e.leaves || []) keptSources.add(String(id).toLowerCase());
  } catch { /* the ledger is best effort; the leaves come back with the hub */ }
  let deleted = 0;
  const all = [];
  const drop = [];
  for (const [dir, kept, isSource] of [
    [thoughtDir, keptThoughts, false],
    [sourceDir, keptSources, true],
  ]) {
    let entries;
    try { entries = await readdir(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (!e.isFile() || !e.name.endsWith(".md")) continue;
      const id = e.name.replace(/\.md$/, "");
      const key = isSource ? id.toLowerCase() : id;
      const leaf = { dir, name: e.name, id, isSource };
      all.push(leaf);
      if (!kept.has(key)) drop.push(leaf);
    }
  }
  // thought leaves go as on the base (no proof exists for thoughts); only source leaves are the guard's
  const dropSources = drop.filter((l) => l.isSource);
  const gate = await guard.check({
    step: "leaves", label: "source and thought pages", candidates: dropSources.map((l) => `source/${l.id}`), total: all.filter((l) => l.isSource).length,
    basisEmpty: keptThoughts.size === 0 && keptSources.size === 0, reason: "no page names any source or thought page",
    prove: (names) => proveOwn(names.map((n) => ({ key: n, source: n.slice(7).toLowerCase() })).filter((i) => UUID.test(i.source))),
  });
  const removeSet = new Set(gate.remove);
  for (const { dir, name, id, isSource } of drop.filter((l) => !l.isSource || removeSet.has(`source/${l.id}`))) {
    try {
      await rm(`${dir}/${name}`, { force: true });
      deleted++;
      droppedLeafSlugs.push(`content/${isSource ? "source" : "thought"}/${id}`);
    } catch (err) {
      error(`[wiki-service] leaf orphan delete failed for ${name}:`, err?.message || err);
    }
  }
  if (deleted > 0) {
    log(`[wiki-service] orphan-sweep: deleted ${deleted} stale leaf page(s)`);
    await deleteWikiPages(droppedLeafSlugs);
  }
  if (gate.released) await guard.finish("leaves");
  return { kept: keptThoughts.size + keptSources.size, deleted, cites, proven: gate.proven, ...(gate.held ? { held: gate.held } : {}) };
}

  return { sweepOrphanEntityPages, sweepOrphanNotebookPages, sweepOrphanLeafPages, listEntityFiles, collectMarkdown, guard };
}
