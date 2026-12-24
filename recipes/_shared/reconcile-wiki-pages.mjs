#!/usr/bin/env node
/**
 * reconcile-wiki-pages - measure (and repair) drift between the vault's files
 * and the wiki_pages rows (research-workbench D13 item 4).
 *
 * Drift, per page_class (the value the page-class registry's compile rule
 * writes):
 *   missing  a file with no row          (a failed or skipped compile)
 *   stale    a row older than its file   (D13 item 5: stale is a miss), or a
 *            row dated in the FUTURE (beyond RECONCILE_FUTURE_MS): its time
 *            cannot show that a newer file replaced it, so it is not trusted
 *            (these are also listed under `future`)
 *   empty    a row whose body is EMPTY (isEmptyBody) while its file's body
 *            is not, other than a folder/tag index (an empty row standing in
 *            for content is never presented). A row and a file that are BOTH
 *            empty (a note that is frontmatter only) are a faithfully empty
 *            page: presented as Quartz presents it (an empty article) and not
 *            drift (rw-p1a-render attempt 3, decision on N2-4/N2-5)
 *   orphan   a row with no file          (a sweep whose delete did not land)
 *   failed   an OPEN structural compile failure (structural-ledger.mjs): the
 *            page stays pending and is listed here until it is fixed (D13
 *            item 6)
 * Non-zero drift is red and names the slugs; judgeDrift() says which of it is a fault for the health probe. rowState() is the same rule the
 * live renderer applies to one row (stale / future / empty are pending there,
 * never presented as-is).
 *
 * Three callers, one implementation:
 *   - after each compile (wiki-service)                 check
 *   - as a health probe (the viewer's /__health)       check
 *   - on (re)connect to the database (the viewer)      repair: every missing,
 *     stale or empty row whose file exists gets its row written now - the
 *     single-slug form of backfill-wiki-pages.mjs; a NOTE keeps its links
 *     resolved the way the workbench resolves them at save (exact slug, else
 *     the one slug ending in "/<target>", else the raw target). Orphans and
 *     open structural failures are reported, never repaired here (deleting is
 *     the sweeps' job; a structural failure needs a patch or new inputs).
 *
 * CLI (inside a container with the vault + OPEN_BRAIN_URL):
 *   node reconcile-wiki-pages.mjs [--repair] [--json] [--vault /wiki]
 * Exit: 0 = no drift (after repair, if --repair), 1 = drift, 2 = cannot check
 * (database or vault unreadable - never reported as "clean").
 */
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseWikiPage, upsertWikiPagesIsolated, isWithheldWikiPage, readWithheldRecord, recordWithheldPages, withheldFileFor, slugHash } from "./wiki-pages.mjs";
import { listOpen, STRUCTURAL_FILE } from "./structural-ledger.mjs";
import { isContentDir, isPagePath } from "./quartz-slug.mjs";
import { isRegenerable } from "./page-classes.mjs";

const OB_URL = () => (process.env.OPEN_BRAIN_URL || "http://openbrain-rest").replace(/\/+$/, "");
const SKEW_MS = () => Math.max(0, Number(process.env.RECONCILE_SKEW_MS || "2000"));
const FUTURE_MS = () => Math.max(0, Number(process.env.RECONCILE_FUTURE_MS || "60000"));

// A folder or tag index may legitimately have no body (Quartz then shows the
// listing alone); every other page with an empty body is an empty leaf.
export const emptyAllowed = (slug) => slug === "index" || slug.endsWith("/index") || slug.startsWith("tags/");

/**
 * PURE: does this markdown present NOTHING? The ONE emptiness rule of the
 * renderer and the reconciliation (rw-p1a-render attempt 3, near-miss N2-3:
 * they used to disagree on U+00A0 / U+3000). Empty after removing, in order:
 * a BOM, a leading frontmatter block (--- yaml --- or +++ toml +++), every
 * Obsidian comment (%% ... %%), every HTML comment, every raw-HTML element
 * whose content the renderer drops whole (script, style, iframe, object,
 * embed, template, noscript), every remaining HTML tag (the renderer drops raw
 * HTML from a body), and then any whitespace JavaScript knows (\s: incl.
 * U+00A0, U+3000, U+FEFF, the U+2000 range) plus the zero-width characters.
 * Applied to a row's body AND to its file: a row is "empty" drift only when
 * it is empty and its file is not (rowState).
 */
const FRONTMATTER_RE = /^(?:---[^\S\n]*\n[\s\S]*?\n---|\+\+\+[^\S\n]*\n[\s\S]*?\n\+\+\+)[^\S\n]*(?:\n|$)/;
const DROPPED_WHOLE_RE = /<(script|style|iframe|object|embed|template|noscript)\b[\s\S]*?<\/\1\s*>/gi;
export function isEmptyBody(text) {
  let s = String(text ?? "").replace(/\r\n?/g, "\n").replace(/^﻿/, "").replace(/^\s+/, "");
  s = s.replace(FRONTMATTER_RE, "")
    .replace(/%%[\s\S]*?%%/g, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(DROPPED_WHOLE_RE, "")
    .replace(/<\/?[A-Za-z][^>]*>/g, "");
  return /^[\s​‌‍⁠]*$/u.test(s);
}

/**
 * PURE: is this row presentable as-is? Returns null when it is, else why it is
 * a miss: "stale" (older than its file, or no valid date), "future" (dated
 * beyond now + RECONCILE_FUTURE_MS: its time cannot be compared with the
 * file's), "empty" (an empty body - isEmptyBody - where one is required,
 * unless its file's body is empty too: `fileEmpty`, which the caller reads
 * for an empty row only; a page whose source is empty is faithfully empty and
 * presented as Quartz presents it). `fileMtimeMs` is null when the row has no
 * file (an orphan, reported separately; an empty orphan stays "empty").
 * `row.empty` (set by listRows) stands in for row.body.
 */
export function rowState(row, fileMtimeMs, { now = Date.now(), allowEmpty = emptyAllowed(String(row.slug || "")), fileEmpty = false } = {}) {
  const blank = row.empty === true || (row.empty === undefined && "body" in row && isEmptyBody(row.body));
  if (!allowEmpty && blank && !(fileEmpty === true && fileMtimeMs != null)) return "empty";
  const rowMs = Date.parse(row.updated_at);
  if (!Number.isFinite(rowMs)) return "stale";
  if (rowMs > now + FUTURE_MS()) return "future";
  if (fileMtimeMs != null && rowMs + SKEW_MS() < fileMtimeMs) return "stale";
  return null;
}

/**
 * The vault walk: every page Quartz builds (quartz-slug.mjs isPagePath - its
 * ignorePatterns at the vault root, no dot-directory or dot-file, no
 * non-content directory, .md only). ONE walk for the reconciliation, the
 * repair pass and the one-time backfill (rw-p1a-deploy-prep, RV-1: the
 * backfill had its own walk that wrote rows for private/, templates/ and
 * dot-directories). Yields vault-relative paths ("notes/x.md"). The vault
 * root itself unreadable throws (the caller cannot check); a sub-directory
 * that vanishes mid-walk is skipped (a sweep).
 */
export async function* walkVault(absDir, relDir = "") {
  let entries;
  try {
    entries = await readdir(absDir, { withFileTypes: true });
  } catch (e) {
    if (!relDir) throw e; // the vault root itself is unreadable: cannot check
    return;
  }
  for (const e of entries) {
    const rel = relDir ? `${relDir}/${e.name}` : e.name;
    if (e.isDirectory()) {
      if (!isContentDir(rel)) continue;
      yield* walkVault(join(absDir, e.name), rel);
    } else if (e.isFile() && isPagePath(rel)) {
      yield rel;
    }
  }
}
const walk = walkVault;

export async function listFiles(vault) {
  const files = new Map(); // slug -> { rel, mtimeMs }
  for await (const rel of walk(vault)) {
    try {
      const st = await stat(join(vault, rel));
      files.set(rel.replace(/\.md$/i, ""), { rel, mtimeMs: st.mtimeMs });
    } catch { /* vanished mid-walk: a sweep; not drift */ }
  }
  return files;
}

async function keysetWalk(fetchImpl, select, extra, onPage) {
  let cursor = null;
  for (;;) {
    const q = [`select=${select}`, "order=slug.asc", "limit=5000", ...extra];
    if (cursor) q.push(`slug=gt.${encodeURIComponent(cursor)}`);
    const r = await fetchImpl(`${OB_URL()}/rest/v1/wiki_pages?${q.join("&")}`, {
      headers: { ...restAuth() }, signal: AbortSignal.timeout(30_000),
    });
    if (!r.ok) throw new Error(`wiki_pages ${r.status} ${(await r.text()).slice(0, 160)}`);
    const page = await r.json();
    if (!Array.isArray(page) || page.length === 0) break;
    onPage(page);
    cursor = page[page.length - 1].slug;
    if (page.length < 5000) break;
  }
}

// The database-side PREFILTER for empty bodies (`match` is PostgREST's ~): a
// SUPERSET of the bodies isEmptyBody() calls empty, so only those bodies are
// read and the ONE rule decides. An empty body either has no alphanumeric
// character at all, or its first one sits inside markup the rule removes -
// and every such construct opens with ---, +++, %% or <, preceded only by
// non-alphanumerics. (In any locale a character the database does not count
// as alnum only widens the superset.)
export const EMPTY_BODY_PREFILTER = "^[^[:alnum:]]*($|---|[+][+][+]|%%|<)";

// Keyset walk of every row's (slug, page_class, updated_at), plus which rows
// have an empty body (the prefilter, then isEmptyBody on those bodies only).
// Throws when the database does not answer: the caller must never read that
// as "no rows".
export async function listRows(fetchImpl = fetch) {
  const rows = new Map();
  await keysetWalk(fetchImpl, "slug,page_class,updated_at,links", [], (page) => {
    for (const x of page) rows.set(x.slug, { ...x, empty: false });
  });
  await keysetWalk(fetchImpl, "slug,body", [`body=match.${encodeURIComponent(EMPTY_BODY_PREFILTER)}`], (page) => {
    for (const x of page) if (rows.has(x.slug) && isEmptyBody(x.body)) rows.get(x.slug).empty = true;
  });
  return rows;
}

// For every EMPTY row whose file exists: is the file's body empty too? Read
// only for empty rows (a handful), never the whole vault. Sets
// files.get(slug).emptyBody.
export async function markEmptyFiles(vault, files, rows) {
  for (const [slug, row] of rows) {
    if (!row.empty) continue;
    const f = files.get(slug);
    if (!f) continue;
    try {
      f.emptyBody = isEmptyBody(await readFile(join(vault, f.rel), "utf8"));
    } catch {
      f.emptyBody = false; // vanished or unreadable: not shown to be empty
    }
  }
}

/**
 * PURE: files + rows (+ the open structural failures) -> the drift report.
 * failed: [{ slug, ... }] from structural-ledger listOpen().
 */
export function diffFilesRows(files, rows, classOf, { failed = [], now = Date.now() } = {}) {
  const byClass = {};
  const bucket = (c) => (byClass[c] ??= { files: 0, rows: 0, missing: [], stale: [], empty: [], orphan: [], failed: [] });
  const future = [];
  for (const [slug, f] of files) {
    const b = bucket(classOf(f.rel));
    b.files++;
    const row = rows.get(slug);
    if (!row) { b.missing.push(slug); continue; }
    const st = rowState(row, f.mtimeMs, { now, fileEmpty: f.emptyBody === true });
    if (st === "stale" || st === "future") b.stale.push(slug);
    if (st === "future") future.push(slug);
    if (st === "empty") b.empty.push(slug);
  }
  for (const [slug, row] of rows) {
    const b = bucket(row.page_class || "root");
    b.rows++;
    if (files.has(slug)) continue;
    b.orphan.push(slug);
    // An orphan has no file to compare with; a future date or an empty body
    // is still drift on top of the orphan.
    const st = rowState(row, null, { now });
    if (st === "future") { b.stale.push(slug); future.push(slug); }
    if (st === "empty") b.empty.push(slug);
  }
  for (const f of failed) {
    if (f && f.slug) bucket(classOf(`${f.slug}.md`)).failed.push(f.slug);
  }
  // when each drifted page's file was written (trackDrift: the first guess at how long the drift has lasted)
  const fileMs = {};
  for (const b of Object.values(byClass)) for (const s of [...b.missing, ...b.stale, ...b.empty]) if (files.has(s)) fileMs[s] = files.get(s).mtimeMs;
  const all = (k) => Object.values(byClass).flatMap((b) => b[k]).sort();
  const missing = all("missing");
  const stale = all("stale");
  const empty = all("empty");
  const orphan = all("orphan");
  const failedSlugs = all("failed");
  return {
    files: files.size, rows: rows.size, byClass, missing, stale, future: future.sort(), empty, orphan, failed: failedSlugs, fileMs,
    drift: missing.length + stale.length + empty.length + orphan.length + failedSlugs.length,
  };
}

/**
 * PURE: which drift heals by itself, and which is a fault (rw-wiki-compile-portions). The rule:
 *   heals   a missing, old or empty row of a page the COMPILE owns that has been so for at most HEAL_MS (120 minutes), while
 *           at most HEAL_MAX (50) pages are in that state;
 *   fault   everything else: an older one, more than 50, a page a person owns, a row dated in the future, a row with no file,
 *           an open structural failure.
 * 120 minutes: a row that did not land is written again after 6, 12, 24, 30 and 30 minutes (wiki-pages.mjs backoffMs), so all
 * five tries have had their turn after 102. 50: the nightly batch leaves 15 to 40 such rows (measured 12-16 to 12-23).
 */
export const HEAL_MS = 120 * 60_000;
export const HEAL_MAX = 50;
export const compileOwns = (slug) => slug === "index" || slug === "content/entities" || isRegenerable(`${slug}.md`);
/**
 * PURE: since when each drifted page has been drifting. The FIRST sighting counts and stays while the drift lasts: the time of
 * the file says nothing, a page that is written again every hour always has a young one. A first sighting starts at the
 * earliest of: the file's time, the retry record's `since` (it outlives a restart of the viewer), now.
 */
export function trackDrift(prev, report, { now = Date.now(), recorded = {} } = {}) {
  const out = {};
  for (const s of new Set([...report.missing, ...report.stale, ...report.empty])) {
    out[s] = Math.min(prev?.[s] ?? Infinity, recorded[s] ?? Infinity, report.fileMs?.[s] ?? Infinity, now);
  }
  return out;
}
export function judgeDrift(report, { now = Date.now(), since = trackDrift(null, report, { now }) } = {}) {
  const future = new Set(report.future || []);
  const orphan = new Set(report.orphan);
  const rows = [...new Set([...report.missing, ...report.stale, ...report.empty])].filter((s) => !orphan.has(s));
  const young = rows.filter((s) => compileOwns(s) && !future.has(s) && now - (since[s] ?? 0) <= HEAL_MS);
  const healing = young.length <= HEAL_MAX ? young : [];
  const heals = new Set(healing);
  return { healing, fault: [...rows.filter((s) => !heals.has(s)), ...report.orphan, ...report.failed] };
}

// The workbench's note-link resolution (repositories/notes.ts resolveLinks):
// exact slug, else the single slug ending in "/<target>", else raw.
export function resolveNoteLinks(links, slugs) {
  const set = slugs instanceof Set ? slugs : new Set(slugs);
  return links.map((t) => {
    if (set.has(t)) return t;
    const hits = [];
    for (const s of set) if (s.endsWith("/" + t)) { hits.push(s); if (hits.length > 1) break; }
    return hits.length === 1 ? hits[0] : t;
  });
}

/**
 * The row a page FILE gets when the repair pass (or the one-time backfill)
 * writes it: the compile rule (parseWikiPage), and for a NOTE its links
 * resolved the way the workbench resolves them at save (resolveNoteLinks)
 * against `slugs` - every row slug and every file slug the caller knows. ONE
 * function for both writers, so a backfilled note row and a repaired one are
 * the same row (rw-p1a-deploy-prep, RV-1).
 */
export function rowFromFile(rel, markdown, slugs) {
  const row = parseWikiPage(rel, markdown);
  if (row.page_class === "note") row.links = resolveNoteLinks(row.links, slugs);
  return row;
}

// The open structural failures of the vault's compile (its out-dir is
// <vault>/content; WIKI_STRUCTURAL_FILE overrides, as it does for the compile).
export function structuralFileFor(vault) {
  return process.env.WIKI_STRUCTURAL_FILE || join(vault, "content", STRUCTURAL_FILE);
}


// ── the MISSING re-check (rw-p1b-ready round 3, operator 2026-10-26, option 1) ──
// A page CREATED inside a pass has its file before its row for one row write
// (writeWikiPage: file first, then an immediate flush; measured 10.5-27.4 ms,
// n=8), and this pass lists files before it reads rows - so it can see the
// file and not yet the row. Every slug found MISSING is re-read ONCE, after a
// short delay, before it counts: a row that has landed by then is taken (its
// state still judged by rowState - a stale or empty row still counts). A slug
// still missing on the re-read COUNTS; a re-read that fails resolves nothing.
// Bounds: one re-read, delay RECONCILE_MISSING_RECHECK_MS (default 250 ms,
// capped at RECHECK_MAX_MS = 270 ms = 10 x the 27 ms measured window), at most
// RECHECK_MAX_SLUGS slugs re-read (the rest count as reported). Only MISSING is
// re-checked: stale, orphan, empty and failed are counted as found.
export const RECHECK_MAX_MS = 270;
export const RECHECK_MAX_SLUGS = 500;
export const RECHECK_CHUNK = 100; // slugs per request (a 100-slug in.() URL is ~6-8 KB; 300-500 failed - round 4)
const RECHECK_MS = () => Math.min(RECHECK_MAX_MS, Math.max(0, Number(process.env.RECONCILE_MISSING_RECHECK_MS ?? "250")));
export async function recheckMissing({ rows, missing, fetchImpl = fetch, delayMs = RECHECK_MS() } = {}) {
  const ask = (missing || []).slice(0, RECHECK_MAX_SLUGS);
  if (!ask.length) return { asked: 0, resolved: 0, delayMs: 0 };
  const d = Math.min(RECHECK_MAX_MS, Math.max(0, Number(delayMs) || 0));
  if (d) await new Promise((r) => setTimeout(r, d));
  // In chunks of RECHECK_CHUNK slugs (round 4, tester attempt 3 F-T3-2: one request for
  // 300-500 slugs exceeded the URL limit and resolved nothing). Still ONE re-read per
  // slug; a chunk that fails leaves its slugs counted, the others are still taken.
  let resolved = 0;
  let error = null;
  const want = new Set(ask);
  for (let i = 0; i < ask.length; i += RECHECK_CHUNK) {
    try {
      const list = ask.slice(i, i + RECHECK_CHUNK).map((s) => `"${String(s).replace(/["\\]/g, (c) => "\\" + c)}"`).join(",");
      const r = await fetchImpl(`${OB_URL()}/rest/v1/wiki_pages?select=slug,page_class,updated_at,links,body&slug=in.(${encodeURIComponent(list)})`, {
        headers: { ...restAuth() }, signal: AbortSignal.timeout(10_000),
      });
      if (!r.ok) throw new Error(`wiki_pages ${r.status}`);
      for (const x of await r.json()) {
        if (!x || !want.has(x.slug) || rows.has(x.slug)) continue;
        const { body, ...row } = x;
        rows.set(x.slug, { ...row, empty: isEmptyBody(body) });
        resolved++;
      }
    } catch (e) {
      error ??= String(e?.message || e).slice(0, 200);
    }
  }
  return error ? { asked: ask.length, resolved, delayMs: d, error } : { asked: ask.length, resolved, delayMs: d };
}

/**
 * Check (and with repair:true, repair) a vault against the table.
 * Returns the report; with repair, `repaired` lists the slugs whose row was
 * written and the report is re-measured afterwards (`after`).
 */
// slug hashes this process's repair passes saw a guard withhold or refuse (the viewer cannot write the record)
const _learnedHeld = new Set();
export function _resetReconcileForTests() { _learnedHeld.clear(); }

export async function reconcile({ vault = process.env.WIKI_GIT_DIR || "/wiki", repair = false, log = console.log, classOf, structuralFile, withheldFile, onRows = null } = {}) {
  const { classify } = await import("./page-classes.mjs");
  const cls = classOf || ((rel) => classify(rel).page_class);
  const files = await listFiles(vault);
  // rw-idea-privacy round 4 (review R1): a page a database guard WITHHOLDS (its row refused - see wiki-pages.mjs
  // upsertWikiPagesReport) is not drift: it has no row by design. Such slugs, as this process has learned them (from
  // its own writes, or this pass's repair below), leave the file list before the diff, and only their COUNT is
  // reported - never the slugs (which pages are withheld is itself private).
  // (a withheld UPDATE keeps its older row and that row's file: only a withheld slug with NO row leaves the list)
  // rw-wiki-guarded-pages: and the WITHHELD RECORD (wiki-pages.mjs, <vault>/content/.withheld-pages.json, slug hashes only):
  // what a guard withheld or refused in ANY process - the compile's, the retry's, a cleanup's - is expected, not drift. A
  // recorded slug leaves BOTH lists: its file (the refused text, moved out by the writer or the cleanup) and an older row
  // the guard kept (stale or, its file gone, an orphan: the viewer presents neither, so neither is drift). A slug that is
  // not recorded is judged as before - a genuinely missing page still counts.
  const wfile = withheldFile || withheldFileFor(vault);
  const recorded = new Set([...Object.keys(readWithheldRecord(wfile)), ..._learnedHeld]);
  const isHeld = (s) => isWithheldWikiPage(s) || (recorded.size > 0 && recorded.has(slugHash(s)));
  const heldSeen = new Set();
  let withheldFiles = 0;
  const leaveOutHeld = (rowsNow) => {
    for (const s of [...files.keys()]) if (isHeld(s) && (!rowsNow.has(s) || recorded.has(slugHash(s)))) { files.delete(s); heldSeen.add(s); withheldFiles++; }
    for (const s of [...rowsNow.keys()]) if (!files.has(s) && isHeld(s)) { rowsNow.delete(s); heldSeen.add(s); }
    return heldSeen.size;
  };
  const rows = await listRows();
  if (onRows) onRows(rows); // every row's slug, class and links, as the database has them (the hidden-source check reads them)
  let withheld = leaveOutHeld(rows);
  await markEmptyFiles(vault, files, rows);
  const failed = listOpen(null, structuralFile || structuralFileFor(vault));
  let report = diffFilesRows(files, rows, cls, { failed });
  report.withheld = withheld;
  report.withheldFiles = withheldFiles;
  if (report.missing.length) {
    // round 3: a page created inside this pass is re-read once before it counts
    const rc = await recheckMissing({ rows, missing: report.missing });
    if (rc.resolved) { await markEmptyFiles(vault, files, rows); report = diffFilesRows(files, rows, cls, { failed }); report.withheld = withheld; report.withheldFiles = withheldFiles; }
    report.missingRecheck = rc;
  }
  report.checkedAt = new Date().toISOString();
  // What a file can fix: a missing, stale / future-dated or empty row whose
  // file exists. Orphans and open structural failures are only reported.
  const todo = [...new Set([...report.missing, ...report.stale, ...report.empty])].filter((s) => files.has(s));
  if (!repair || !todo.length) return report;
  const slugs = new Set([...rows.keys(), ...files.keys()]);
  const batch = [];
  const repaired = [];
  const failedWrites = [];
  for (const slug of todo) {
    const f = files.get(slug);
    let md;
    try { md = await readFile(join(vault, f.rel), "utf8"); } catch { continue; }
    batch.push(rowFromFile(f.rel, md, slugs));
  }
  // rw-wiki-guarded-pages: in small chunks, a guard's refusal (42501) isolated to its row - one refused note used to fail
  // the whole repair batch, every pass - and a withheld or refused row is RECORDED (hash only; a read-only vault - the
  // viewer's - keeps it in this process: leaveOutHeld below)
  const rep = await upsertWikiPagesIsolated(batch);
  repaired.push(...rep.written);   // a withheld row is not repaired (and is remembered: see leaveOutHeld)
  failedWrites.push(...(rep.hidden || []).map((s) => ({ slug: s, error: "not returned and not reported withheld by a guard (row-level security?)" })));
  failedWrites.push(...rep.failed);
  const heldNow = [...rep.withheld, ...rep.refused];
  if (heldNow.length) {
    const pc = new Map(batch.map((r) => [r.slug, r.page_class]));
    recordWithheldPages(heldNow, { file: wfile, pageClassOf: (s) => pc.get(s) || null });
    // this pass and this process's later ones, whether or not the record could be written (a read-only vault)
    for (const s of heldNow) { recorded.add(slugHash(s)); _learnedHeld.add(slugHash(s)); }
  }
  log(`[reconcile] repair pass: ${repaired.length} row(s) written (${report.missing.length} missing, ${report.stale.length} stale, ${report.empty.length} empty)` +
    (heldNow.length ? `, ${heldNow.length} withheld by a privacy guard (not drift)` : "") +
    (failedWrites.length ? `, ${failedWrites.length} FAILED (first ${failedWrites[0].slug}: ${failedWrites[0].error})` : "") +
    (repaired.length ? `; first: ${repaired.slice(0, 5).join(", ")}` : ""));
  const rowsAfter = await listRows();
  withheld = leaveOutHeld(rowsAfter); // heldSeen is cumulative
  await markEmptyFiles(vault, files, rowsAfter);
  const after = diffFilesRows(files, rowsAfter, cls, { failed });
  after.withheld = withheld;
  after.withheldFiles = withheldFiles;
  return { ...report, repaired, repairFailed: failedWrites, after };
}

export function formatReport(r) {
  const lines = [];
  const red = r.drift > 0;
  lines.push(`[reconcile] ${red ? "DRIFT" : "clean"}: ${r.files} file(s), ${r.rows} row(s); ${r.missing.length} missing, ` +
    `${r.stale.length} stale, ${r.empty.length} empty, ${r.orphan.length} orphan, ${r.failed.length} failed` +
    (r.withheld ? `; ${r.withheld} withheld by the database (not drift${r.withheldFiles ? `; ${r.withheldFiles} of their files still in the vault` : ""})` : ""));
  for (const [c, b] of Object.entries(r.byClass).sort()) {
    lines.push(`[reconcile]   ${c}: files=${b.files} rows=${b.rows} missing=${b.missing.length} stale=${b.stale.length} ` +
      `empty=${b.empty.length} orphan=${b.orphan.length} failed=${b.failed.length}`);
  }
  for (const k of ["missing", "stale", "future", "empty", "orphan", "failed"]) {
    if (r[k]?.length) lines.push(`[reconcile]   ${k}: ${r[k].slice(0, 20).join(", ")}${r[k].length > 20 ? ` (+${r[k].length - 20} more)` : ""}`);
  }
  return lines.join("\n");
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  const args = process.argv.slice(2);
  const vi = args.indexOf("--vault");
  const vault = vi >= 0 ? args[vi + 1] : undefined;
  reconcile({ vault, repair: args.includes("--repair") })
    .then((r) => {
      const final = r.after || r;
      if (args.includes("--json")) console.log(JSON.stringify(r));
      else {
        console.log(formatReport(r));
        if (r.after) console.log(formatReport(r.after).replace(/\[reconcile\]/g, "[reconcile:after-repair]"));
      }
      process.exitCode = final.drift > 0 ? 1 : 0;
    })
    .catch((e) => {
      console.error(`[reconcile] CANNOT CHECK: ${e?.message || e}`);
      process.exitCode = 2;
    });
}

// rw-rest-door-auth: the REST door (openbrain-rest -> PostgREST) refuses a request that does not carry this caller's own
// token - a JWT minted per caller whose role holds only what the caller uses. OPEN_BRAIN_REST_TOKEN, or
// OPEN_BRAIN_SERVICE_KEY (the name the wiki compile hands its child scripts). No token = no header = 401 at the door.
function restAuth() {
  const t = String(process.env.OPEN_BRAIN_REST_TOKEN || process.env.OPEN_BRAIN_SERVICE_KEY || "").trim();
  return t && t !== "local-trust" ? { authorization: `Bearer ${t}` } : {};
}
