// rw-vault-commit-scope fix round 1 (finding 5): the read-modify-write note operations (trash, restore, trash/restore a
// folder, recover) with every effect injected, so a plain test can drive them (repositories/notes.ts imports the database
// pool, which a unit test does not have). Each one does its read, its write, its row sync and its commit INSIDE the same
// per-path lock putNote and writeStructuredNote take (withPathLock(rel)): a PUT racing a trash of the same note is
// serialised with it, so the trash never writes back the text it read before the PUT, and never commits the PUT's text under
// the trasher's name. A folder takes the lock of every note in it, in sorted order (a fixed order, so two folder
// operations cannot deadlock), and holds them across its one commit, which names exactly those notes (fix round 2: never the
// directory, which would also take a draft another person saved into the folder after the listing).
import { withPathLock } from "./structured-note-check.ts";

// Add or remove the `trashed`/`trashed_at` frontmatter keys on a note's content.
export function setTrashed(content: string, trashed: boolean, at?: string): string {
  const m = content.match(/^(---\r?\n)([\s\S]*?)(\r?\n---\r?\n?)/);
  if (!m) {
    return trashed ? `---\ntrashed: true\ntrashed_at: ${at}\n---\n\n${content}` : content;
  }
  const keep = m[2].split(/\r?\n/).filter((l) => !/^\s*trashed(_at)?\s*:/.test(l));
  if (trashed) keep.push("trashed: true", `trashed_at: ${at}`);
  return m[1] + keep.join("\n") + m[3] + content.slice(m[0].length);
}

export interface NoteRmwDeps {
  exists(rel: string): Promise<boolean>;
  read(rel: string): Promise<string>;
  write(rel: string, content: string): Promise<unknown>;
  syncRow(rel: string, content: string, authorSub?: string | null): Promise<void>;
  commitPath(rel: string, message: string, author?: string): Promise<unknown>;
  // commit exactly these paths (never a directory): a note another person autosaved into the folder after the listing is not theirs to sweep
  commitPaths(paths: string[], message: string, author?: string): Promise<unknown>;
  listMd(dir: string): Promise<string[]>;
}

// Run `fn` holding the path lock of every path (sorted, de-duplicated: one fixed order for everybody).
export async function withPathLocks<T>(paths: string[], fn: () => Promise<T>): Promise<T> {
  const sorted = [...new Set(paths)].sort();
  const go = (i: number): Promise<T> => (i >= sorted.length ? fn() : withPathLock(sorted[i], () => go(i + 1)));
  return await go(0);
}

export async function trashNoteOp(d: NoteRmwDeps, rel: string, author?: string, authorSub?: string | null): Promise<{ trashed: string } | { error: string; code: 404 }> {
  return await withPathLock(rel, async () => {
    if (!(await d.exists(rel))) return { error: "note not found", code: 404 as const };
    const c = setTrashed(await d.read(rel), true, new Date().toISOString());
    await d.write(rel, c);
    await d.syncRow(rel, c, authorSub);
    await d.commitPath(rel, `notes: trash ${rel}`, author);
    return { trashed: rel.replace(/^notes\//, "") };
  });
}

export async function restoreNoteOp(d: NoteRmwDeps, rel: string, author?: string, authorSub?: string | null): Promise<{ restored: string } | { error: string; code: 404 }> {
  return await withPathLock(rel, async () => {
    if (!(await d.exists(rel))) return { error: "note not found", code: 404 as const };
    const c = setTrashed(await d.read(rel), false);
    await d.write(rel, c);
    await d.syncRow(rel, c, authorSub);
    await d.commitPath(rel, `notes: restore ${rel}`, author);
    return { restored: rel.replace(/^notes\//, "") };
  });
}

export async function trashFolderOp(d: NoteRmwDeps, dir: string, rel: string, author?: string, authorSub?: string | null): Promise<{ trashed: string; count: number } | { error: string; code: 404 }> {
  if (!(await d.exists(dir))) return { error: "folder not found", code: 404 };
  const files = await d.listMd(dir);
  return await withPathLocks(files, async () => {
    const at = new Date().toISOString();
    for (const f of files) {
      const c = setTrashed(await d.read(f), true, at);
      await d.write(f, c);
      await d.syncRow(f, c, authorSub);
    }
    await d.commitPaths(files, `notes: trash folder ${rel} (and contents)`, author);
    return { trashed: rel, count: files.length };
  });
}

export async function restoreFolderOp(d: NoteRmwDeps, dir: string, rel: string, author?: string, authorSub?: string | null): Promise<{ restored: string; count: number } | { error: string; code: 404 }> {
  if (!(await d.exists(dir))) return { error: "folder not found", code: 404 };
  const files = await d.listMd(dir);
  return await withPathLocks(files, async () => {
    for (const f of files) {
      const c = setTrashed(await d.read(f), false);
      await d.write(f, c);
      await d.syncRow(f, c, authorSub);
    }
    await d.commitPaths(files, `notes: restore folder ${rel}`, author);
    return { restored: rel, count: files.length };
  });
}

// `content` is what the past commit held (read by the caller: history is immutable, so it needs no lock); the write, the row
// and the commit are under the note's lock.
export async function recoverNoteOp(d: NoteRmwDeps, rel: string, content: string, fromCommit: string, author?: string, authorSub?: string | null): Promise<{ recovered: string }> {
  return await withPathLock(rel, async () => {
    const c = setTrashed(content, false);
    await d.write(rel, c);
    await d.syncRow(rel, c, authorSub);
    await d.commitPath(rel, `notes: recover ${rel} @ ${fromCommit.slice(0, 8)}`, author);
    return { recovered: rel.replace(/^notes\//, "") };
  });
}
