// rw-note-door-guard: the PUT door of a note, with every effect injected so a plain test can drive it (the repository
// imports @shared/* and the database pool, which do not exist at image build). repositories/notes.ts writeNote is this
// function with the real vault, database and row sync. A PUT that names the verified writer (authorSub) is a save
// door like the structured one: checked BEFORE the vault file is written and again at the row write; a refusal puts
// the path back as it was and throws StructuredNoteRefused (422 / 503), never a 200 over a refused row.
import { parseNoteRow } from "./notes-parse.ts";
import { structuredNoteViews, withPathLock, writeGuardedStructuredNote } from "./structured-note-check.ts";

export interface NotePutDeps {
  exists(rel: string): Promise<boolean>;
  read(rel: string): Promise<string>;
  write(rel: string, content: string): Promise<unknown>;
  del(rel: string): Promise<unknown>;
  commitPath(rel: string, message: string, author?: string): Promise<unknown>;
  sha256(s: string): Promise<string>;
  // the database's author-scoped refusal question for this writer
  ask(authorSub: string): (slug: string, title: string, body: string) => Promise<boolean | null>;
  // the shared wiki row write; strict = a refusal is thrown
  syncRow(rel: string, content: string, authorSub: string | null | undefined, strict: boolean): Promise<void>;
}

export type NotePutOpts = { commit?: boolean; author?: string; authorSub?: string | null };

export async function putNote(
  d: NotePutDeps,
  rel: string,
  content: string,
  ifMatch: string | null | undefined,
  opts?: NotePutOpts,
): Promise<{ hash: string } | { conflict: true; current: string }> {
  if (opts?.authorSub != null) {
    const authorSub = opts.authorSub;
    return await withPathLock(rel, async () => {
      const had = await d.exists(rel);
      const before = had ? await d.read(rel) : null;
      if (ifMatch != null && before !== null) {
        const current = await d.sha256(before);
        if (current !== ifMatch) return { conflict: true as const, current };
      }
      const row = parseNoteRow(rel, content);
      await writeGuardedStructuredNote({
        views: structuredNoteViews({ slug: row.slug, title: row.title, body: row.body }, content),
        ask: d.ask(authorSub),
        askAtWrite: d.ask(authorSub),
        writeFile: async () => { await d.write(rel, content); },
        writeRow: () => d.syncRow(rel, content, authorSub, true),
        undoFile: async () => {
          if (!(await d.exists(rel)) || (await d.read(rel)) !== content) return; // not ours any more: leave it
          if (before !== null) await d.write(rel, before);
          else await d.del(rel);
        },
      });
      if (opts?.commit) await d.commitPath(rel, `notes: edit ${rel}`, opts.author);
      return { hash: await d.sha256(content) };
    });
  }
  if (ifMatch != null && (await d.exists(rel))) {
    const current = await d.sha256(await d.read(rel));
    if (current !== ifMatch) return { conflict: true, current };
  }
  await d.write(rel, content);
  await d.syncRow(rel, content, opts?.authorSub, false);
  // Working-draft model (P4.7): autosave writes WITHOUT committing; only an explicit commit (Done / "commit now")
  // records a git revision - authored by the signed-in user. The compile catches any still-uncommitted notes.
  if (opts?.commit) await d.commitPath(rel, `notes: edit ${rel}`, opts.author);
  return { hash: await d.sha256(content) };
}
