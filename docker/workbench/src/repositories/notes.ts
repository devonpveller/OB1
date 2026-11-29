// Notes repository (P3). Notes are markdown files in the author-owned `notes/`
// vault layer (NOT the generation pool). The workbench writes them + commits
// (G1 exception). One ingestion surface for both human and AI notes (3.3).
import { config } from "../config.ts";
import { query } from "../db/pool.ts";
import { safeFolderRel, safeJoin, safeRelPath } from "../util/paths.ts";
// @ts-ignore — plain .mjs from the /recipes bind-mount.
import { slugifyNotebook } from "@shared/slug";
import { parseNoteRow } from "../util/notes-parse.ts";
import { assertNoteNamesFit, isNoteSource, assertRawNoteNamesFit, structuredNoteFileSlug, structuredNoteViews, withPathLock, writeGuardedStructuredNote } from "../util/structured-note-check.ts";
export { parseNoteRow };
import { pool } from "../db/pool.ts";
import { poolDb } from "../contracts/db.ts";
import { markHolderRemoved, moveHolder, syncLegacyNote } from "../contracts/repo/references.ts";
import {
  gitMv,
  gitRm,
  vaultCommit,
  vaultCommitPath,
  vaultDelete,
  vaultExists,
  vaultFolderHistory,
  vaultGitShow,
  vaultRead,
  vaultWrite,
} from "../util/vault.ts";

const enc = new TextEncoder();

export async function sha256(s: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", enc.encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// `notePath` is relative to notes/ (e.g. "my-notebook/idea.md"). Must be .md.
function notesRel(notePath: string): string {
  const rel = safeRelPath(notePath);
  if (!rel.endsWith(".md")) throw new Error("notes must be .md files");
  return `notes/${rel}`;
}

// ── wiki_pages sync (no-rebuild Phase B, 2026-08-26; chokepoint 2026-08-28) ──
// A note exists as a FILE the moment it is saved; the workbench is the notes
// writer, so it owns the row. EVERY mutation below (write, move, trash,
// restore, recover, empty-trash) goes through syncNoteRow/deleteNoteRow —
// the 2026-08-28 audit found move/trash/empty mutating files with no row
// sync, which left ghost rows in the live nav ("removed item still in the
// list") and moved notes invisible at their new location. Best-effort: a DB
// hiccup must never fail a file op (the file is the source of truth;
// backfill-wiki-pages.mjs can rebuild the table at any time).
// Resolve raw [[wikilink]] targets to full wiki_pages slugs, the way Quartz
// resolves them at build time: exact slug first, else a page whose slug ENDS
// with "/<target>" (hand-written notes say [[tool-postgresql]], the page lives
// at content/tool/tool-postgresql). Without this the graph endpoint dropped
// every hand-written link — the operator's "3 nodes local, 2 fullscreen"
// inconsistency (2026-08-28). Unresolvable targets are kept raw: harmless to
// the graph (no matching node) and self-healing if the page appears later.
async function resolveLinks(rawLinks: string[]): Promise<string[]> {
  const raws = rawLinks.filter((l) => typeof l === "string" && l.length > 0).slice(0, 200);
  if (!raws.length) return [];
  const esc = (s: string) => s.replace(/([\\%_])/g, "\\$1");
  const rows = await query<{ raw: string; slug: string }>(
    `SELECT DISTINCT ON (t.raw) t.raw, w.slug
       FROM unnest($1::text[], $2::text[]) AS t(raw, pat)
       JOIN wiki_pages w ON w.slug = t.raw OR w.slug LIKE '%/' || t.pat
      ORDER BY t.raw, (w.slug = t.raw) DESC, length(w.slug) ASC`,
    [raws, raws.map(esc)],
  );
  const map = new Map(rows.map((r) => [r.raw, r.slug]));
  return raws.map((r) => map.get(r) ?? r);
}

// rw-private-report-claims-fix round 2 (A1): `authorSub` is the subject who wrote the note (the PUT's verified
// identity). It is named to the database for this ONE statement (ob.page_author, set_config local): slot 570's wiki
// guard refuses a note only when it carries its AUTHOR's own private-report claim, never another user's - so a note's
// save (and its presence in search) never depends on whether someone else holds a sentence. Every re-sync (move, trash, restore, folder
// trash/restore, recover) now names the verified writer too (rw-note-door-guard), so the same author-scoped refusal applies; a structured / AI note (writeStructuredNote) names its
// writer (rw-570-hub-note-scope, the operator's second ruling).
// rw-note-write-guard (1): `strict` is the structured note's own write - the row's failure (the guard's 42501 above all)
// is thrown, never swallowed (it used to be logged and the request answered 201 with the file left in the shared vault).
async function syncNoteRow(rel: string, content: string, authorSub?: string | null, strict = false): Promise<void> {
  try {
    const { slug, title, body, tags, rawLinks } = parseNoteRow(rel, content);
    const links = await resolveLinks(rawLinks);
    await query(
      `WITH who AS (SELECT set_config('ob.page_author', $6, true) AS a)
       INSERT INTO wiki_pages (slug, page_class, title, body, tags, links, updated_at)
       SELECT $1, 'note', $2, $3, $4, $5, now() FROM who
       ON CONFLICT (slug) DO UPDATE SET title = $2, body = $3, tags = $4, links = $5, updated_at = now()`,
      [slug, title, body, JSON.stringify(tags), JSON.stringify(links), authorSub ?? ""],
    );
  } catch (e) {
    if (strict) throw e;
    console.error("[wiki-pages] note row sync failed (non-fatal):", (e as Error).message);
  }
  await syncNoteReferences(rel, content);
}

// research-workbench P2a: a legacy note's references are reference records the note holds by id.
// Every write that changes a note reconciles them with the file (cited links; the added ones live
// in the record). Best-effort like the row sync: a failure is logged once here, and the next
// note-refs or export read reconciles again (it sees the file hash changed) - the file stays the
// truth for what the body cites. Only the legacy notes/ tree holds references.
const refDb = poolDb(pool);
async function syncNoteReferences(rel: string, content: string): Promise<void> {
  if (!rel.startsWith("notes/")) return;
  try {
    await syncLegacyNote(refDb, rel, content);
  } catch (e) {
    console.error(`[references] note reference sync failed for ${rel} (non-fatal; the next read reconciles):`, (e as Error).message);
  }
}

async function deleteNoteRow(rel: string): Promise<void> {
  try {
    await query(`DELETE FROM wiki_pages WHERE slug = $1`, [rel.replace(/\.md$/i, "")]);
  } catch (e) {
    console.error("[wiki-pages] note row delete failed (non-fatal):", (e as Error).message);
  }
}

export async function readNote(notePath: string): Promise<{ content: string; hash: string } | null> {
  const rel = notesRel(notePath);
  if (!(await vaultExists(rel))) return null;
  const content = await vaultRead(rel);
  return { content, hash: await sha256(content) };
}

// Write a note with optimistic concurrency: if `ifMatch` is given it must equal
// the current on-disk hash, else 409-style conflict. Returns the new hash.
export async function writeNote(
  notePath: string,
  content: string,
  ifMatch?: string | null,
  opts?: { commit?: boolean; author?: string; authorSub?: string | null },
): Promise<{ hash: string } | { conflict: true; current: string }> {
  const rel = notesRel(notePath);
  // rw-note-door-guard: a PUT is a save door like the structured one. With the verified writer named, the note is
  // checked BEFORE the vault file is written and again at the row write; a refusal puts the path back as it was and
  // throws StructuredNoteRefused (422 / 503), which the route answers - never a 200 over a refused row.
  if (opts?.authorSub != null) {
    const authorSub = opts.authorSub;
    return await withPathLock(rel, async () => {
      const had = await vaultExists(rel);
      const before = had ? await vaultRead(rel) : null;
      if (ifMatch != null && before !== null) {
        const current = await sha256(before);
        if (current !== ifMatch) return { conflict: true as const, current };
      }
      const row = parseNoteRow(rel, content);
      await writeGuardedStructuredNote({
        views: structuredNoteViews({ slug: row.slug, title: row.title, body: row.body }, content),
        ask: askNoteRefused(authorSub),
        askAtWrite: askNoteRefused(authorSub),
        writeFile: async () => { await vaultWrite(rel, content); },
        writeRow: () => syncNoteRow(rel, content, authorSub, true),
        undoFile: async () => {
          if (!(await vaultExists(rel)) || (await vaultRead(rel)) !== content) return; // not ours any more: leave it
          if (before !== null) await vaultWrite(rel, before);
          else await vaultDelete(rel);
        },
      });
      if (opts?.commit) await vaultCommitPath(rel, `notes: edit ${rel}`, opts.author);
      return { hash: await sha256(content) };
    });
  }
  if (ifMatch != null && (await vaultExists(rel))) {
    const current = await sha256(await vaultRead(rel));
    if (current !== ifMatch) return { conflict: true, current };
  }
  await vaultWrite(rel, content);
  await syncNoteRow(rel, content, opts?.authorSub);
// Working-draft model (P4.7): autosave writes WITHOUT committing; only an
  // explicit commit (Done / "commit now") records a git revision — authored by
  // the Authelia user. The compile catches any still-uncommitted notes.
  if (opts?.commit) await vaultCommitPath(rel, `notes: edit ${rel}`, opts.author);
  return { hash: await sha256(content) };
}

// rw-570-hub-note-scope R5: the structured-note check (util/structured-note-check.ts) asks the database this - the
// wiki guard's author-only predicate for this writer (slot 575's private_report_claims_note_refused).
export { StructuredNoteRefused } from "../util/structured-note-check.ts";
// Test seam (the lab only; production never sets it): forces the PRE-check to answer "not refused" so the lab can prove
// the check at the row write (askNoteRefused, never forced) catches a claim that appears in between.
function askNoteRefusedPre(authorSub: string): (slug: string, title: string, body: string) => Promise<boolean | null> {
  if (Deno.env.get("WORKBENCH_TEST_FORCE_PRECHECK_FALSE") === "1") return () => Promise.resolve(false);
  return askNoteRefused(authorSub);
}
function askNoteRefused(authorSub: string): (slug: string, title: string, body: string) => Promise<boolean | null> {
  return async (slug, title, body) => {
    const r = await query<{ refused: boolean | null }>(
      `SELECT public.private_report_claims_note_refused($1, $2, $3, $4) AS refused`,
      [authorSub, slug, title, body],
    );
    return r[0]?.refused ?? null;
  };
}

// Structured / AI-note hand-off (3.3/3.4): write into notes/<notebook-slug>/ with
// a provenance stamp in frontmatter (source = user_note | ai_note + agent/chat).
// One write path — the same as human notes; ingestNotes tethers it.
export async function writeStructuredNote(input: {
  notebook: string;
  title: string;
  content: string;
  source?: "user_note" | "ai_note";
  agent?: string;
  chat?: string;
  // round 2 (operator 2026-11-24): the writer (the request's verified identity) - the row's author for the wiki guard
  authorSub?: string | null;
}): Promise<{ path: string; hash: string }> {
  // attempt 1 (tester): a 200,000-letter name took 85-118 s to refuse; the raw length is capped before any slug work
  assertRawNoteNamesFit(input.notebook, input.title);
  const nbSlug = slugifyNotebook(input.notebook);
  // rw-570-hub-note-scope attempt 2 (tester defect): a structured note is NEVER stored at a shared regenerable path.
  // content/notebooks/<nb>/<nb> is the notebook's HUB (the notebook synthesis owns it; the wiki guard judges it as shared
  // text, any user's claim): a title that slugifies to the notebook's own slug (any case or punctuation) is stored at
  // <nb>/<nb>-note instead. Decided from the slugs alone, never from the content, so the same request is stored at the
  // same path whatever its text - the hub shape can never answer differently for another user's sentence.
  const fileSlug = structuredNoteFileSlug(nbSlug, slugifyNotebook(input.title) || "note");
  // rw-note-write-guard (3): a name whose slug makes a file name the OS rejects is refused 422 first, before any check
  // or write, from the slugs alone (the same answer for every user).
  assertNoteNamesFit(nbSlug, fileSlug);
  // Layout (operator-chosen): AI-generated content (from external inlets) lives
  // on the wiki/AI side under content/notebooks/<notebook>/ so it propagates;
  // user notes live under notes/notebooks/<notebook>/ (#4/#5). They never mix.
  // The compiler skips content/notebooks/ in its sweeps (author-owned-in-content).
  const rel = `content/notebooks/${nbSlug}/${fileSlug}.md`;
  const fm = [
    "---",
    `title: ${JSON.stringify(input.title)}`,
    `source: ${isNoteSource(input.source) ? input.source : "ai_note"}`,
    ...(input.agent ? [`agent: ${JSON.stringify(input.agent)}`] : []),
    ...(input.chat ? [`chat: ${JSON.stringify(input.chat)}`] : []),
    `notebook: ${JSON.stringify(input.notebook)}`,
    "tags: [note, ai]",
    "---",
    "",
  ].join("\n");
  const body = fm + input.content + "\n";
  // rw-570-hub-note-scope R5 (operator 2026-11-24): this note goes to the SHARED wiki (content/notebooks/...), so one
  // whose text carries one of its WRITER's own private-report claim sentences is refused BEFORE anything is written (no
  // vault file, no wiki_pages row). The database judges the row exactly as slot 570's wiki guard does with the same
  // author (slot 575's private_report_claims_note_refused); an unanswered check refuses too (fail closed).
  // Round 2 (the operator's second ruling): only the WRITER's own private-report claims refuse the note; a sentence
  // that is only in another user's report is saved and served (the row names its author, so the guard judges it
  // author-only too - no refusal, no silent withhold, no existence signal).
  // Attempt 2 (tester F1) + attempt 3 (tester Case 6): two views, refused when either carries the writer's own
  // sentence - the ROW exactly as the guard will judge it (slug, title, body: a sentence split across title and
  // content is caught as the guard would catch it) and the WHOLE file the vault would hold (the frontmatter's agent,
  // chat and notebook lines too: the vault file is the shared page).
  const row = parseNoteRow(rel, body);
  // rw-note-write-guard (1)+(2): the views now include agent beside the content; the check is made again at the row
  // write (never the test seam) and a refusal there - or the guard's own 42501 - removes the vault file (the path's
  // previous content is put back when it had one) and fails the request 422 / 503: no row, no commit.
  const views = structuredNoteViews({ slug: row.slug, title: row.title, body: row.body }, body, {
    title: input.title,
    agent: input.agent,
    chat: input.chat,
    notebook: input.notebook,
    content: input.content,
  });
  // attempt 1 (tester, race R2): one writer at a time per path - read-previous, write, re-check, row, undo and commit are
  // one critical section, so a refused write's undo can never take another request's saved file out; and the undo is
  // compare-and-restore (it touches the path only while it still holds THIS request's bytes).
  await withPathLock(rel, async () => {
    const had = await vaultExists(rel);
    const before = had ? await vaultRead(rel) : null;
    await writeGuardedStructuredNote({
      views,
      ask: askNoteRefusedPre(input.authorSub ?? ""),
      askAtWrite: askNoteRefused(input.authorSub ?? ""),
      writeFile: async () => { await vaultWrite(rel, body); },
      writeRow: () => syncNoteRow(rel, body, input.authorSub, true),
      undoFile: async () => {
        if (!(await vaultExists(rel)) || (await vaultRead(rel)) !== body) return; // not ours any more: leave it
        if (before !== null) await vaultWrite(rel, before);
        else await vaultDelete(rel);
      },
    });
    await vaultCommit(`ai-note: write ${rel}`);
  });
  return { path: rel, hash: await sha256(body) };
}

// Notes index — git-tracked .md, split by ownership: `user`
// (notes/notebooks/…) vs `ai` (content/notebooks/…). Paths are relative to
// `notebooks/`. READMEs + the Changes log excluded.
export async function notesIndex(): Promise<{ user: string[]; ai: string[] }> {
  const ls = async (dir: string): Promise<string[]> => {
    const cmd = new Deno.Command("git", {
      args: ["-C", config.vault.gitDir, "ls-files", dir],
      stdout: "piped",
      stderr: "piped",
    });
    const { stdout } = await cmd.output();
    return new TextDecoder().decode(stdout)
      .split("\n")
      .filter((f) => f.endsWith(".md") && !/README\.md$/i.test(f) && !/\/index\.md$/i.test(f));
  };
  return {
    user: (await ls("notes/notebooks/")).map((f) => f.replace(/^notes\/notebooks\//, "")),
    ai: (await ls("content/notebooks/")).map((f) => f.replace(/^content\/notebooks\//, "")),
  };
}

// ── Folder management for the user notes/ layer (folders may live ANYWHERE under
// notes/: top-level notes/<folder>/ AND inside a notebook notes/notebooks/<nb>/<folder>/) ──

// Every folder in the user notes/ tree, derived from tracked paths + `.gitkeep`
// markers (git can't track empty dirs) — so folders-with-notes AND explicitly
// created empty folders both appear. Paths are RELATIVE to notes/ ("" = root).
export async function notesFolders(): Promise<{ folders: string[] }> {
  const cmd = new Deno.Command("git", {
    args: ["-C", config.vault.gitDir, "ls-files", "notes/"],
    stdout: "piped",
    stderr: "piped",
  });
  const { stdout } = await cmd.output();
  const files = new TextDecoder().decode(stdout).split("\n").filter((f) => f.trim());
  const dirs = new Set<string>([""]); // the notes/ root itself
  for (const f of files) {
    const parts = f.replace(/^notes\//, "").split("/");
    parts.pop(); // drop the filename, keep ancestor dirs
    let acc = "";
    for (const p of parts) {
      acc = acc ? `${acc}/${p}` : p;
      dirs.add(acc);
    }
  }
  return { folders: [...dirs].sort() };
}

// Create a folder under notes/ by committing an empty `.gitkeep`. Idempotent —
// a no-op (created:false) if the folder already exists. `folderPath` is relative
// to notes/.
export async function createFolder(
  folderPath: string,
  author?: string,
): Promise<{ path: string; created: boolean }> {
  const rel = safeFolderRel(folderPath);
  // Materialize the folder as a real landing page (index.md), NOT a hidden
  // .gitkeep: Quartz only renders folders that contain a page, so an empty
  // .gitkeep folder 404s and never appears in the Explorer. index.md gives the
  // folder a navigable page + an Explorer entry immediately, and the NotesEditor
  // (folder-page detection keys on the trailing /index) shows its create buttons.
  const index = `notes/${rel}/index.md`;
  if ((await vaultExists(`notes/${rel}`)) || (await vaultExists(index))) {
    return { path: rel, created: false };
  }
  const name = rel
    .split("/")
    .pop()!
    .replace(/-+/g, " ")
    .replace(/\b\w/g, (m) => m.toUpperCase());
  const body = [
    "---",
    `title: ${JSON.stringify(name)}`,
    "tags: [notes, folder]",
    "---",
    "",
    `# ${name}`,
    "",
    "_Notes folder — use “✎ Write a note” to add a note here, or move notes into it._",
    "",
  ].join("\n");
  await vaultWrite(index, body);
  await vaultCommitPath(index, `notes: create folder ${rel}`, author);
  return { path: rel, created: true };
}

// Move a note to another folder under notes/ — `git mv` so history is preserved,
// and the frontmatter is left untouched (only the path moves). `fromPath` is
// notes-relative + must be .md; `toFolder` is the destination folder ("" = root).
// Returns the new note-relative path + content hash so an open editor can keep
// autosaving against the new location.
export async function moveNote(
  fromPath: string,
  toFolder: string,
  ifMatch?: string | null,
  author?: string,
  authorSub?: string | null,
): Promise<
  | { from: string; to: string; hash: string }
  | { conflict: true; current: string }
  | { error: string; code: 400 | 404 | 409 }
> {
  const fromRel = notesRel(fromPath); // notes/<…>.md, traversal-safe + .md-checked
  const filename = fromRel.slice(fromRel.lastIndexOf("/") + 1);
  const folderRel = toFolder ? safeFolderRel(toFolder) : "";
  const toRel = `notes/${folderRel ? `${folderRel}/` : ""}${filename}`;
  if (toRel === fromRel) return { error: "note is already in that folder", code: 400 };
  if (!(await vaultExists(fromRel))) return { error: "note not found", code: 404 };
  if (await vaultExists(toRel)) return { error: "a note with that name already exists there", code: 409 };
  const content = await vaultRead(fromRel);
  if (ifMatch != null && (await sha256(content)) !== ifMatch) {
    return { conflict: true, current: await sha256(content) };
  }
  await gitMv(fromRel, toRel, `notes: move ${fromRel} -> ${toRel}`, author);
  // P2a: the note's references (and their pins) move with it, before the row sync reconciles.
  try {
    await moveHolder(refDb, fromRel, toRel);
  } catch (e) {
    console.error(`[references] moving references ${fromRel} -> ${toRel} failed:`, (e as Error).message);
  }
  // The row follows the file: without this, the live nav kept showing the note
  // at its OLD folder and never at the new one (2026-08-28 audit).
  await deleteNoteRow(fromRel);
  await syncNoteRow(toRel, content, authorSub);
  return {
    from: fromRel.replace(/^notes\//, ""),
    to: toRel.replace(/^notes\//, ""),
    hash: await sha256(content),
  };
}

// ── Trash (soft-delete) ─────────────────────────────────────────────────────
// "Delete" is a SOFT delete: it stamps `trashed: true` + `trashed_at` into the
// note's frontmatter (the file stays, fully recoverable via Restore). A clear
// trash card surfaces it in the viewer immediately. The actual removal happens
// at the nightly clean rebuild (emptyTrash → git rm), so the heavy 4.6-min wiki
// build runs once a day rather than on every delete.

const PROTECTED_FOLDERS = new Set(["", "notebooks"]);

// Add or remove the `trashed`/`trashed_at` frontmatter keys on a note's content.
function setTrashed(content: string, trashed: boolean, at?: string): string {
  const m = content.match(/^(---\r?\n)([\s\S]*?)(\r?\n---\r?\n?)/);
  if (!m) {
    return trashed ? `---\ntrashed: true\ntrashed_at: ${at}\n---\n\n${content}` : content;
  }
  const keep = m[2].split(/\r?\n/).filter((l) => !/^\s*trashed(_at)?\s*:/.test(l));
  if (trashed) keep.push("trashed: true", `trashed_at: ${at}`);
  return m[1] + keep.join("\n") + m[3] + content.slice(m[0].length);
}

// Recursively list git-relative .md paths under a vault dir (incl. untracked
// drafts; excludes folder-landing index.md unless asked).
async function listNoteMd(vaultDir: string, includeIndex = true): Promise<string[]> {
  const out: string[] = [];
  const walk = async (rel: string) => {
    let entries;
    try {
      entries = [];
      for await (const e of Deno.readDir(safeJoin(config.vault.gitDir, rel))) entries.push(e);
    } catch {
      return;
    }
    for (const e of entries) {
      const child = `${rel}/${e.name}`;
      if (e.isDirectory) await walk(child);
      else if (e.name.endsWith(".md") && (includeIndex || e.name !== "index.md")) out.push(child);
    }
  };
  await walk(vaultDir);
  return out;
}

// Trash a single note (soft).
export async function trashNote(
  notePath: string,
  author?: string,
  authorSub?: string | null,
): Promise<{ trashed: string } | { error: string; code: 404 }> {
  const rel = notesRel(notePath);
  if (!(await vaultExists(rel))) return { error: "note not found", code: 404 };
  const trashedContent = setTrashed(await vaultRead(rel), true, new Date().toISOString());
  await vaultWrite(rel, trashedContent);
  await syncNoteRow(rel, trashedContent, authorSub);
  await vaultCommitPath(rel, `notes: trash ${rel}`, author);
  return { trashed: rel.replace(/^notes\//, "") };
}

// Restore a trashed note (clears the flag).
export async function restoreNote(
  notePath: string,
  author?: string,
  authorSub?: string | null,
): Promise<{ restored: string } | { error: string; code: 404 }> {
  const rel = notesRel(notePath);
  if (!(await vaultExists(rel))) return { error: "note not found", code: 404 };
  const restoredContent = setTrashed(await vaultRead(rel), false);
  await vaultWrite(rel, restoredContent);
  await syncNoteRow(rel, restoredContent, authorSub);
  await vaultCommitPath(rel, `notes: restore ${rel}`, author);
  return { restored: rel.replace(/^notes\//, "") };
}

// Trash a folder + every note inside it (soft; one commit). Protections as before.
export async function trashFolder(
  folderPath: string,
  author?: string,
  authorSub?: string | null,
): Promise<{ trashed: string; count: number } | { error: string; code: 403 | 404 }> {
  const rel = safeFolderRel(folderPath);
  if (PROTECTED_FOLDERS.has(rel)) return { error: "this folder is protected and cannot be deleted", code: 403 };
  const dir = `notes/${rel}`;
  if (!(await vaultExists(dir))) return { error: "folder not found", code: 404 };
  const at = new Date().toISOString();
  const files = await listNoteMd(dir);
  for (const f of files) {
    const c = setTrashed(await vaultRead(f), true, at);
    await vaultWrite(f, c);
    await syncNoteRow(f, c, authorSub);
  }
  await vaultCommitPath(dir, `notes: trash folder ${rel} (and contents)`, author);
  return { trashed: rel, count: files.length };
}

// Restore a trashed folder + every note inside it (clears the flags).
export async function restoreFolder(
  folderPath: string,
  author?: string,
  authorSub?: string | null,
): Promise<{ restored: string; count: number } | { error: string; code: 404 }> {
  const rel = safeFolderRel(folderPath);
  const dir = `notes/${rel}`;
  if (!(await vaultExists(dir))) return { error: "folder not found", code: 404 };
  const files = await listNoteMd(dir);
  for (const f of files) {
    const c = setTrashed(await vaultRead(f), false);
    await vaultWrite(f, c);
    await syncNoteRow(f, c, authorSub);
  }
  await vaultCommitPath(dir, `notes: restore folder ${rel}`, author);
  return { restored: rel, count: files.length };
}

// All currently-trashed note paths (notes-relative, without the notes/ prefix),
// so the viewer can mark them with a 🗑 in every listing/Explorer entry live.
export async function listTrashed(): Promise<{ trashed: string[] }> {
  const trashed: string[] = [];
  for (const rel of await listNoteMd("notes")) {
    try {
      const fm = (await vaultRead(rel)).match(/^---\r?\n([\s\S]*?)\r?\n---/);
      if (fm && /^\s*trashed\s*:\s*true\s*$/m.test(fm[1])) trashed.push(rel.replace(/^notes\//, ""));
    } catch { /* skip unreadable */ }
  }
  return { trashed };
}

// Empty the trash: hard-delete (git rm) every note flagged `trashed: true` across
// notes/. Run by the nightly cleanup, just before the daily wiki rebuild. Returns
// the paths removed (recoverable from git history).
export async function emptyTrash(author?: string): Promise<{ removed: string[] }> {
  const removed: string[] = [];
  for (const rel of await listNoteMd("notes")) {
    let content: string;
    try {
      content = await vaultRead(rel);
    } catch {
      continue;
    }
    const fm = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    if (fm && /^\s*trashed\s*:\s*true\s*$/m.test(fm[1])) {
      await gitRm(rel, `notes: empty trash — remove ${rel}`, author);
      // Without this the row outlived the file: the live nav listed a note
      // whose page said "not in the knowledge base" (2026-08-28 audit).
      await deleteNoteRow(rel);
      // P2a: a hard-removed note stops counting as a dependence; a recover finds its pins.
      await markHolderRemoved(refDb, rel).catch((e) =>
        console.error(`[references] marking ${rel} removed failed:`, (e as Error).message)
      );
      removed.push(rel.replace(/^notes\//, ""));
    }
  }
  return { removed };
}

// ── Folder history + recover ────────────────────────────────────────────────

// Recent git history of a folder: commits with their changed NOTES (status
// A/M/D/R), notes-relative. So a folder view can show what was added/edited/
// trashed/removed over time and recover any of it.
export async function folderHistory(folderPath: string, limit = 40): Promise<{
  commits: { hash: string; author: string; date: string; message: string; files: { status: string; path: string }[] }[];
}> {
  const rel = folderPath ? safeFolderRel(folderPath) : "";
  const dir = rel ? `notes/${rel}` : "notes";
  const commits = (await vaultFolderHistory(dir, limit)).map((c) => ({
    ...c,
    files: c.files
      .filter((f) => f.path.endsWith(".md") && f.path.startsWith("notes/"))
      .map((f) => ({ status: f.status, path: f.path.replace(/^notes\//, "") })),
  }));
  return { commits };
}

// Recover a note's content from a past commit (e.g. one the nightly cleanup
// hard-removed). Writes it back un-trashed + commits. `notePath` notes-relative.
export async function recoverNote(
  notePath: string,
  fromCommit: string,
  author?: string,
  authorSub?: string | null,
): Promise<{ recovered: string } | { error: string; code: 400 | 404 }> {
  const rel = notesRel(notePath);
  if (!/^[0-9a-fA-F]{7,40}$/.test(fromCommit)) return { error: "bad commit hash", code: 400 };
  // The note exists AT this commit (edit/add) → use it; if it was REMOVED in this
  // commit (a delete/empty-trash) the content lives in the parent.
  const content = (await vaultGitShow(fromCommit, rel)) ?? (await vaultGitShow(`${fromCommit}~1`, rel));
  if (content == null) return { error: "note not found at that revision", code: 404 };
  const recoveredContent = setTrashed(content, false);
  await vaultWrite(rel, recoveredContent);
  await syncNoteRow(rel, recoveredContent, authorSub);
  await vaultCommitPath(rel, `notes: recover ${rel} @ ${fromCommit.slice(0, 8)}`, author);
  return { recovered: rel.replace(/^notes\//, "") };
}
