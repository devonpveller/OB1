// rw-note-legacy-owner v2 (operator option A + D-TAG (c), 11-29). The operator is the only user. Structured notes saved
// before the per-writer tag (rw-note-slug-owner) sit at an untagged path, so an owner's re-save lands beside them as a
// duplicate. This is the ONE-TIME migration that gives every such note to the operator's subject:
//   - the file content/notebooks/<nb>/<stem>.md is renamed to the path the owner's re-save takes, <stem>-<tag>.md with
//     tag = writerTag(subject, stem, key) = HMAC(NOTE_OWNER_KEY, subject NUL stem) (structuredNoteStoredSlug, the SAME
//     function the save route uses, so the R1 hub rule applies too). One tag PER NOTE: no value is shared by two notes;
//   - NOTHING is written into the file (no `writer:` line: a per-writer value in the shared file would group one
//     writer's notes again, which D-TAG (c) removed). The note's bytes do not change; ownership IS the keyed path, which
//     only the key holder can compute. A note is legacy when it is a structured note whose stem does not end -<8 hex>;
//   - its wiki_pages row moves to the new slug, and every stored `links` entry that pointed at the old slug follows;
//   - dry run by default; the manifest it returns is the recorded undo (undoMigration restores paths, rows and links).
// The subject and the key are PARAMETERS (never guessed, never a default; a missing key refuses like the save route,
// with the text naming NOTE_OWNER_KEY, and the key is never printed, logged or put in the manifest). A stem ending in
// 8 hex is treated as already keyed and left alone (counted); a target that already exists is a conflict and nothing
// is overwritten. Pure over two ports (a vault and a wiki_pages), so it runs on a scratch directory and a stub; the
// live vault and database are only reached through the CLI at the workbench root.
import { NOTE_OWNER_KEY_MISSING, structuredNoteStoredSlug } from "./structured-note-check.ts";

export interface NoteVault {
  list(): Promise<string[]>; // every .md under content/notebooks/, vault-relative, forward slashes
  read(rel: string): Promise<string>;
  write(rel: string, content: string): Promise<void>;
  remove(rel: string): Promise<void>;
  exists(rel: string): Promise<boolean>;
}
export interface WikiPort {
  hasRow(slug: string): Promise<boolean>;
  renameSlug(from: string, to: string): Promise<boolean>; // false when there is no such row
  // replace `from` by `to` inside the stored links of rows (all, or only `rows`); returns the slugs of the rows changed
  rewriteLinks(from: string, to: string, rows?: string[]): Promise<string[]>;
}

const NOTE_RE = /^content\/notebooks\/([^/]+)\/([^/]+)\.md$/;
const FM_RE = /^---(\r?\n)([\s\S]*?\r?\n)---/;
export type NoteClass = "legacy" | "keyed" | "nofrontmatter" | "other";

export function classifyNote(rel: string, content: string): NoteClass {
  const m = NOTE_RE.exec(rel);
  if (!m) return "other";
  const [, nb, stem] = m;
  if (stem === nb || /^(readme|index)$/i.test(stem)) return "other"; // the notebook's regenerable hub / listings
  if (!FM_RE.test(content)) return "nofrontmatter";
  return /-[0-9a-f]{8}$/.test(stem) ? "keyed" : "legacy";
}
export const isLegacyNote = (rel: string, content: string) => classifyNote(rel, content) === "legacy";

async function sha256(s: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export type Manifest = {
  version: 2; // v2: no tag, subject or key is recorded; the bytes of a note are unchanged by the move
  entries: { from: string; to: string; sha256: string; rowMoved: boolean }[]; // from/to: vault-relative .md paths
  links: { row: string; from: string; to: string }[]; // stored link rewrites; row = the row's slug AFTER the renames
};
export type Report = {
  apply: boolean;
  legacy: number; // untagged legacy notes found
  wouldAssign: number; // of those, the ones with a free target
  assigned: number; // done (0 on a dry run)
  conflicts: number; // target path or row already exists: left alone
  skippedNoFrontmatter: number;
  skippedTagged: number; // stem already ends -<8 hex>: never touched
  manifest?: Manifest;
};

export async function migrateLegacyNotes(o: { vault: NoteVault; db: WikiPort; subject: string; key: string; apply?: boolean }): Promise<Report> {
  if (typeof o.subject !== "string" || !o.subject.trim()) throw new Error("the operator's subject is required (never guessed)");
  if (typeof o.key !== "string" || o.key === "") throw new Error(NOTE_OWNER_KEY_MISSING);
  const apply = o.apply === true;
  const rep: Report = { apply, legacy: 0, wouldAssign: 0, assigned: 0, conflicts: 0, skippedNoFrontmatter: 0, skippedTagged: 0 };
  const manifest: Manifest = { version: 2, entries: [], links: [] };
  const todo: { from: string; to: string; content: string }[] = [];
  for (const rel of (await o.vault.list()).sort()) {
    const content = await o.vault.read(rel);
    const c = classifyNote(rel, content);
    if (c === "keyed") rep.skippedTagged++;
    else if (c === "nofrontmatter") rep.skippedNoFrontmatter++;
    else if (c === "legacy") {
      rep.legacy++;
      const [, nb, stem] = NOTE_RE.exec(rel)!;
      // the owner's per-note keyed path: exactly what a re-save of this note by the owner computes
      const to = `content/notebooks/${nb}/${await structuredNoteStoredSlug(nb, stem, o.subject, o.key)}.md`;
      if ((await o.vault.exists(to)) || (await o.db.hasRow(to.replace(/\.md$/, "")))) rep.conflicts++;
      else {
        rep.wouldAssign++;
        todo.push({ from: rel, to, content });
      }
    }
  }
  if (!apply) return rep;
  const renamed: [string, string][] = [];
  for (const t of todo) {
    const digest = await sha256(t.content);
    await o.vault.write(t.to, t.content);
    await o.vault.remove(t.from);
    const slugFrom = t.from.replace(/\.md$/, "");
    const slugTo = t.to.replace(/\.md$/, "");
    const rowMoved = await o.db.renameSlug(slugFrom, slugTo);
    manifest.entries.push({ from: t.from, to: t.to, sha256: digest, rowMoved });
    renamed.push([slugFrom, slugTo]);
    rep.assigned++;
  }
  // links last, so a row that was itself renamed is addressed by its final slug
  for (const [from, to] of renamed) {
    for (const row of await o.db.rewriteLinks(from, to)) manifest.links.push({ row, from, to });
  }
  rep.manifest = manifest;
  return rep;
}

export async function undoMigration(o: { vault: NoteVault; db: WikiPort; manifest: Manifest }): Promise<{ restored: number; refused: string[] }> {
  const m = o.manifest;
  let restored = 0;
  const refused: string[] = [];
  // links first (rows still carry their migrated slugs), then rows and files back in reverse order
  for (const l of [...m.links].reverse()) await o.db.rewriteLinks(l.to, l.from, [l.row]);
  for (const e of [...m.entries].reverse()) {
    let orig: string | null = null;
    if (await o.vault.exists(e.to)) {
      const cur = await o.vault.read(e.to);
      if ((await sha256(cur)) === e.sha256) orig = cur;
    }
    if (orig === null || (await o.vault.exists(e.from))) {
      refused.push(e.to); // edited since, or the old path is taken: left as it is, never forced
      continue;
    }
    await o.vault.write(e.from, orig);
    await o.vault.remove(e.to);
    if (e.rowMoved) await o.db.renameSlug(e.to.replace(/\.md$/, ""), e.from.replace(/\.md$/, ""));
    restored++;
  }
  return { restored, refused };
}

// ── ports ──
// A vault directory (the scratch dir in tests; the live vault only through the CLI). Only content/notebooks/ is listed.
export function dirVault(root: string): NoteVault {
  const abs = (rel: string) => `${root}/${rel}`;
  const walk = async (dir: string, out: string[]) => {
    let it: AsyncIterable<Deno.DirEntry>;
    try {
      it = Deno.readDir(abs(dir));
    } catch {
      return;
    }
    for await (const e of it) {
      if (e.name === ".git") continue;
      const rel = `${dir}/${e.name}`;
      if (e.isDirectory) await walk(rel, out);
      else if (e.isFile && e.name.endsWith(".md")) out.push(rel);
    }
  };
  return {
    list: async () => {
      const out: string[] = [];
      await walk("content/notebooks", out);
      return out;
    },
    read: (rel) => Deno.readTextFile(abs(rel)),
    write: async (rel, content) => {
      await Deno.mkdir(abs(rel).split("/").slice(0, -1).join("/"), { recursive: true });
      await Deno.writeTextFile(abs(rel), content);
    },
    remove: (rel) => Deno.remove(abs(rel)),
    exists: async (rel) => {
      try {
        await Deno.stat(abs(rel));
        return true;
      } catch {
        return false;
      }
    },
  };
}

// A stand-in wiki_pages: slug -> stored links. Tests only.
export function stubWikiDb(init: Record<string, string[]>): WikiPort & { rows: Map<string, string[]> } {
  const rows = new Map<string, string[]>(Object.entries(init).map(([k, v]) => [k, [...v]]));
  return {
    rows,
    hasRow: async (s) => rows.has(s),
    renameSlug: async (from, to) => {
      if (!rows.has(from) || rows.has(to)) return false;
      rows.set(to, rows.get(from)!);
      rows.delete(from);
      return true;
    },
    rewriteLinks: async (from, to, only) => {
      const changed: string[] = [];
      for (const [slug, links] of rows) {
        if (only && !only.includes(slug)) continue;
        if (links.includes(from)) {
          rows.set(slug, links.map((x) => (x === from ? to : x)));
          changed.push(slug);
        }
      }
      return changed;
    },
  };
}

// The real wiki_pages, given the workbench's `query` (kept as a parameter so this module imports no pool).
export function pgWikiDb(query: <T>(sql: string, params?: unknown[]) => Promise<T[]>): WikiPort {
  return {
    hasRow: async (s) => (await query(`SELECT 1 AS x FROM wiki_pages WHERE slug = $1`, [s])).length > 0,
    renameSlug: async (from, to) => (await query(`UPDATE wiki_pages SET slug = $2 WHERE slug = $1 RETURNING 1 AS x`, [from, to])).length > 0,
    rewriteLinks: async (from, to, rows) =>
      (await query<{ slug: string }>(
        `UPDATE wiki_pages
            SET links = (SELECT coalesce(jsonb_agg(CASE WHEN e = to_jsonb($1::text) THEN to_jsonb($2::text) ELSE e END), '[]'::jsonb)
                           FROM jsonb_array_elements(links) e)
          WHERE links @> to_jsonb($1::text) AND ($3::text[] IS NULL OR slug = ANY($3::text[]))
          RETURNING slug`,
        [from, to, rows ?? null],
      )).map((r) => r.slug),
  };
}
