// /workbench/note-history + /workbench/note-commit (P4.7) — a note's revision
// history, git-backed (notes live in the vault repo). Notes follow the same
// working-draft model as sources: edits write the file; a revision is COMMITTED
// either by "commit now" here (authored = Authelia user) or by the next compile.
// Separate routers (not under notes/:notePath{.+}, which would swallow these).
import { withPathLock } from "../util/structured-note-check.ts";
import { Hono } from "hono";
import type { Context } from "hono";
import { safeRelPath } from "../util/paths.ts";
import { publicError } from "../util/public-error.ts";
import { ownedPathParam } from "../documents/ownership.ts";
import { identityOf } from "../middleware/identity.ts";
import { changeAuthor } from "../identity/author.ts";
import { pool } from "../db/pool.ts";
import { poolDb } from "../contracts/db.ts";
import {
  vaultCommitPath,
  vaultCommitPendingNotebookNotes,
  vaultDiscard,
  vaultExists,
  vaultFileHistory,
  vaultGitShow,
  vaultRead,
  vaultWrite,
} from "../util/vault.ts";

// Change author = the seam's signed-in user or edge identity, else "operator" (src/identity/author.ts;
// edge-b5-portal-retire: never a client-sent Remote-User / X-Forwarded-User).
function authorOf(c: Context): string {
  return changeAuthor(c, "operator");
}

// `path` is the FULL vault-relative note path (notes/…/x.md) — for the WRITE
// ops (commit/revert/discard), notes only.
function notePath(c: Context): string {
  const rel = safeRelPath(c.req.query("path") || "");
  if (!rel.startsWith("notes/") || !rel.endsWith(".md")) {
    throw new Error("path must be a notes/*.md file");
  }
  return rel;
}

// READ-ONLY history is allowed for ANY vault markdown — notes AND generated
// pages (entity wikis, notebook hubs, thought leaves). The vault root is the
// content/ dir, and the compiler commits it on every compile, so a page's git
// log IS its revision history (read-only — a revert would be overwritten by the
// next compile). safeRelPath already blocks traversal out of the vault.
function readPath(c: Context): string {
  const rel = safeRelPath(c.req.query("path") || "");
  if (!rel.endsWith(".md")) throw new Error("path must be a .md file");
  return rel;
}

// GET /workbench/note-history?path=notes/…/x.md
// → committed git revisions (with content for diffs) + the current WORKING
//   content (head) so the UI can show the live "uncommitted changes" diff.
export const noteHistory = new Hono();
// rw-p2b-workspace round 3: another user's document has no history to read (route check + the gate)
noteHistory.use("*", ownedPathParam(poolDb(pool), identityOf));
noteHistory.get("/", async (c) => {
  let rel: string;
  try {
    rel = readPath(c);
  } catch (e) {
    return c.json({ error: publicError(e, "the note history could not be read", "note-history", c.req.method) }, 400);
  }
  if (!(await vaultExists(rel))) return c.json({ error: "note not found" }, 404);
  const revisions = await vaultFileHistory(rel, 20);
  const working = await vaultRead(rel).catch(() => "");
  return c.json({ revisions, working });
});

// POST /workbench/note-commit?path=notes/…/x.md → commit THIS note's working file
//   (authored — "commit now"). No path → commit ALL pending notes (the
//   wiki-service calls this at compile start; operator-attributed fallback).
export const noteCommit = new Hono();
noteCommit.post("/", async (c) => {
  const p = c.req.query("path");
  if (p) {
    let rel: string;
    try {
      rel = notePath(c);
    } catch (e) {
      return c.json({ error: publicError(e, "the note history could not be read", "note-history", c.req.method) }, 400);
    }
    const res = await vaultCommitPath(rel, `notes: commit ${rel}`, authorOf(c));
    return c.json(res);
  }
  const res = await vaultCommitPath("notes/", "notes: commit pending edits (compile)");
  // the structured notes under content/notebooks/ that are still uncommitted (the compile no longer commits them for us)
  const nb = await vaultCommitPendingNotebookNotes("notes: commit pending notebook notes (compile)", withPathLock);
  return c.json({ committed: res.committed || nb.committed });
});

// POST /workbench/note-commit/revert?path=…&hash=… — commit current edits, then
// restore the note's content from commit <hash> (a new working draft = revert).
noteCommit.post("/revert", async (c) => {
  let rel: string;
  try {
    rel = notePath(c);
  } catch (e) {
    return c.json({ error: publicError(e, "the note history could not be read", "note-history", c.req.method) }, 400);
  }
  const hash = (c.req.query("hash") || "").toString();
  if (!hash) return c.json({ error: "hash is required" }, 400);
  const content = await vaultGitShow(hash, rel);
  if (content == null) return c.json({ error: "revision not found" }, 404);
  await vaultCommitPath(rel, `notes: commit before revert ${rel}`, authorOf(c));
  await vaultWrite(rel, content);
  return c.json({ ok: true });
});

// POST /workbench/note-commit/discard?path=… — drop uncommitted edits (restore
// the working file from HEAD).
noteCommit.post("/discard", async (c) => {
  let rel: string;
  try {
    rel = notePath(c);
  } catch (e) {
    return c.json({ error: publicError(e, "the note history could not be read", "note-history", c.req.method) }, 400);
  }
  if (!(await vaultExists(rel))) return c.json({ error: "note not found" }, 404);
  await vaultDiscard(rel);
  return c.json({ ok: true });
});
