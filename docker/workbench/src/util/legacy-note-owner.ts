// rw-note-legacy-owner (operator option A, 11-29). The operator is the only user. Structured notes saved before the
// per-writer tag (rw-note-slug-owner) record no writer anywhere, so a re-save lands beside them as a duplicate. This
// is the ONE-TIME migration that gives every such note to the operator's subject:
//   - the file content/notebooks/<nb>/<stem>.md is renamed <stem>-<tag>.md (the path a tagged re-save takes), and a
//     `writer: <tag>` line is added to its frontmatter (the tag, never the raw subject, goes into the shared file);
//   - its wiki_pages row moves to the new slug, and every stored `links` entry that pointed at the old slug follows;
//   - dry run by default; the manifest it returns is the recorded undo (undoMigration restores bytes, rows and links).
// The subject is a PARAMETER (never guessed, never a default). A note that already names a writer is never touched;
// a note whose name ends in 8 hex but names no writer is reported, never guessed; a target that already exists is
// a conflict and nothing is overwritten. Pure over two ports (a vault and a wiki_pages), so it runs on a scratch
// directory and a stub; the live vault and database are only reached through the CLI at the workbench root.
import { writerTag } from "./structured-note-check.ts";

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
export type NoteClass = "legacy" | "tagged" | "ambiguous" | "nofrontmatter" | "other";

export function classifyNote(rel: string, content: string): NoteClass {
  const m = NOTE_RE.exec(rel);
  if (!m) return "other";
  const [, nb, stem] = m;
  if (stem === nb || /^(readme|index)$/i.test(stem)) return "other"; // the notebook's regenerable hub / listings
  const fm = FM_RE.exec(content);
  if (!fm) return "nofrontmatter";
  if (/^writer:/m.test(fm[2])) return "tagged";
  return /-[0-9a-f]{8}$/.test(stem) ? "ambiguous" : "legacy";
}
export const isLegacyNote = (rel: string, content: string) => classifyNote(rel, content) === "legacy";

// Insert `writer: <tag>` as the last frontmatter line, keeping the file's own line ending.
export function stampWriter(content: string, tag: string): string {
  const fm = FM_RE.exec(content)!;
  const at = fm[0].length - 3;
  return content.slice(0, at) + `writer: ${tag}${fm[1]}` + content.slice(at);
}
// The exact inverse of stampWriter; null when the line is not where it was put.
export function unstampWriter(content: string, tag: string): string | null {
  const fm = FM_RE.exec(content);
  if (!fm) return null;
  const line = `writer: ${tag}${fm[1]}`;
  const at = fm[0].length - 3 - line.length;
  if (at < 0 || content.slice(at, at + line.length) !== line) return null;
  return content.slice(0, at) + content.slice(at + line.length);
}

async function sha256(s: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export type Manifest = {
  version: 1;
  tag: string; // the writer tag (a hash); the raw subject is not recorded
  entries: { from: string; to: string; origSha256: string; rowMoved: boolean }[]; // from/to: vault-relative .md paths
  links: { row: string; from: string; to: string }[]; // stored link rewrites; row = the row's slug AFTER the renames
};
export type Report = {
  apply: boolean;
  legacy: number; // untagged legacy notes found
  wouldAssign: number; // of those, the ones with a free target
  assigned: number; // done (0 on a dry run)
  conflicts: number; // target path or row already exists: left alone
  skippedAmbiguous: number; // no writer line but a name ending in 8 hex: never guessed
  skippedNoFrontmatter: number;
  skippedTagged: number; // already name a writer (any writer): never touched
  manifest?: Manifest;
};

export async function migrateLegacyNotes(o: { vault: NoteVault; db: WikiPort; subject: string; apply?: boolean }): Promise<Report> {
  if (typeof o.subject !== "string" || !o.subject.trim()) throw new Error("the operator's subject is required (never guessed)");
  const tag = await writerTag(o.subject);
  const apply = o.apply === true;
  const rep: Report = { apply, legacy: 0, wouldAssign: 0, assigned: 0, conflicts: 0, skippedAmbiguous: 0, skippedNoFrontmatter: 0, skippedTagged: 0 };
  const manifest: Manifest = { version: 1, tag, entries: [], links: [] };
  const todo: { from: string; to: string; content: string }[] = [];
  for (const rel of (await o.vault.list()).sort()) {
    const content = await o.vault.read(rel);
    const c = classifyNote(rel, content);
    if (c === "tagged") rep.skippedTagged++;
    else if (c === "ambiguous") rep.skippedAmbiguous++;
    else if (c === "nofrontmatter") rep.skippedNoFrontmatter++;
    else if (c === "legacy") {
      rep.legacy++;
      const to = rel.replace(/\.md$/, `-${tag}.md`);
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
    const origSha256 = await sha256(t.content);
    await o.vault.write(t.to, stampWriter(t.content, tag));
    await o.vault.remove(t.from);
    const slugFrom = t.from.replace(/\.md$/, "");
    const slugTo = t.to.replace(/\.md$/, "");
    const rowMoved = await o.db.renameSlug(slugFrom, slugTo);
    manifest.entries.push({ from: t.from, to: t.to, origSha256, rowMoved });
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
      const back = unstampWriter(await o.vault.read(e.to), m.tag);
      if (back !== null && (await sha256(back)) === e.origSha256) orig = back;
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
