// rw-note-legacy-owner v2 (operator option A + D-TAG (c), 11-29). The operator is the only user. Structured notes saved
// before the per-writer tag (rw-note-slug-owner) sit at an untagged path, so an owner's re-save lands beside them as a
// duplicate. This is the ONE-TIME migration that gives every such note to the operator's subject:
//   - the file content/notebooks/<nb>/<stem>.md is renamed to the path the owner's re-save takes, <stem>-<tag>.md with
//     tag = writerTag(subject, nb, stem, key) = HMAC(NOTE_OWNER_KEY, subject NUL notebook-slug NUL stem) (structuredNoteStoredSlug, the SAME
//     function the save route uses, so the R1 hub rule applies too). One tag PER NOTE: no value is shared by two notes;
//   - NOTHING is written into the file (no `writer:` line: a per-writer value in the shared file would group one
//     writer's notes again, which D-TAG (c) removed). The note's bytes do not change; ownership IS the keyed path, which
//     only the key holder can compute. A note is legacy when it is a structured note whose stem does not end -<8 hex> (an 8-hex stem is keyed only when the suffix IS the subject's tag; otherwise ambiguous: listed by name, migrated only when named);
//   - its wiki_pages row moves to the new slug, and every stored `links` entry that pointed at the old slug follows;
//   - dry run by default; the manifest it returns is the recorded undo (undoMigration restores paths, rows and links).
// The subject and the key are PARAMETERS (never guessed, never a default; a missing key refuses like the save route,
// with the text naming NOTE_OWNER_KEY, and the key is never printed, logged or put in the manifest). The manifest is written BEFORE each note's move (onManifest), so a failure leaves a recorded, completable undo. A target that already exists is a conflict and nothing
// is overwritten. Pure over two ports (a vault and a wiki_pages), so it runs on a scratch directory and a stub; the
// live vault and database are only reached through the CLI at the workbench root.
import { NOTE_OWNER_KEY_MISSING, normalizeNoteOwnerKey, structuredNoteStoredSlug, writerTag } from "./structured-note-check.ts";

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
// legacy: no -<8 hex> suffix. keyed: the suffix IS the subject's tag for this stem's base (verified, not guessed).
// ambiguous: ends in 8 hex but is not the subject's tag: another writer's keyed note, or a legacy title that happens to end in
// 8 hex (a date such as meeting-20261129). Never claimed on a guess; named in the report; migrated only when the operator names it.
export type NoteClass = "legacy" | "keyed" | "ambiguous" | "nofrontmatter" | "other";

export async function classifyNote(rel: string, content: string, subject: string, key: string): Promise<NoteClass> {
  const m = NOTE_RE.exec(rel);
  if (!m) return "other";
  const [, nb, stem] = m;
  if (stem === nb || /^(readme|index)$/i.test(stem)) return "other"; // the notebook's regenerable hub / listings
  if (!FM_RE.test(content)) return "nofrontmatter";
  const t = /^(.+)-([0-9a-f]{8})$/.exec(stem);
  if (!t) return "legacy";
  return t[2] === (await writerTag(subject, nb, t[1], normalizeNoteOwnerKey(key))) ? "keyed" : "ambiguous"; // nb = the notebook slug of the directory the file lives in (F-T4)
}
export const isLegacyNote = async (rel: string, content: string, subject: string, key: string) => (await classifyNote(rel, content, subject, key)) === "legacy";

async function sha256(s: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

type LinkRewrite = { row: string; from: string; to: string }; // row = the row's slug at the time of the rewrite
export type Manifest = {
  version: 3; // v3: per-entry link rewrites; written BEFORE each move (an entry may be half done); no tag, subject or key recorded
  // from/to: vault-relative .md paths. rowMoved is false until the row rename returns (undo checks the database, not this flag)
  entries: { from: string; to: string; sha256: string; rowMoved: boolean; links: LinkRewrite[] }[];
};
export type Skipped = { path: string; reason: string };
export type Report = {
  apply: boolean;
  legacy: number; // untagged legacy notes found (plus any ambiguous note the operator named in `include`)
  wouldAssign: number; // of those, the ones with a free target
  assigned: number; // done (0 on a dry run)
  conflicts: number; // target path or row already exists: left alone
  skippedNoFrontmatter: number;
  skippedTagged: number; // already keyed (verified) + ambiguous: never touched
  skippedAmbiguous: number; // of skippedTagged: ends in 8 hex but is not the subject's tag
  skipped: Skipped[]; // every note left alone, by name, with the reason
  manifest?: Manifest;
};

export async function migrateLegacyNotes(
  o: { vault: NoteVault; db: WikiPort; subject: string; key: string; apply?: boolean; include?: string[]; onManifest?: (m: Manifest) => Promise<void> },
): Promise<Report> {
  if (typeof o.subject !== "string" || !o.subject.trim()) throw new Error("the operator's subject is required (never guessed)");
  const key = normalizeNoteOwnerKey(o.key); // exactly as the workbench reads it (src/config.ts)
  if (key === "") throw new Error(NOTE_OWNER_KEY_MISSING);
  const apply = o.apply === true;
  const include = new Set(o.include ?? []);
  const rep: Report = { apply, legacy: 0, wouldAssign: 0, assigned: 0, conflicts: 0, skippedNoFrontmatter: 0, skippedTagged: 0, skippedAmbiguous: 0, skipped: [] };
  const manifest: Manifest = { version: 3, entries: [] };
  const persist = async () => await o.onManifest?.(structuredClone(manifest));
  const todo: { from: string; to: string; content: string }[] = [];
  for (const rel of (await o.vault.list()).sort()) {
    const content = await o.vault.read(rel);
    let c = await classifyNote(rel, content, o.subject, key);
    if (c === "ambiguous" && include.has(rel)) c = "legacy"; // the operator named it
    if (c === "keyed") {
      rep.skippedTagged++;
      rep.skipped.push({ path: rel, reason: "already at the subject's keyed path (suffix verified)" });
    } else if (c === "ambiguous") {
      rep.skippedTagged++;
      rep.skippedAmbiguous++;
      rep.skipped.push({ path: rel, reason: "stem ends in 8 hex but is not the subject's tag: another writer's note, or a legacy title ending in 8 hex (e.g. a date); left alone, name it in include to migrate it" });
    } else if (c === "nofrontmatter") {
      rep.skippedNoFrontmatter++;
      rep.skipped.push({ path: rel, reason: "no frontmatter: not a structured note" });
    } else if (c === "legacy") {
      rep.legacy++;
      const [, nb, stem] = NOTE_RE.exec(rel)!;
      // the owner's per-note keyed path: exactly what a re-save of this note by the owner computes
      const to = `content/notebooks/${nb}/${await structuredNoteStoredSlug(nb, stem, o.subject, key)}.md`;
      if ((await o.vault.exists(to)) || (await o.db.hasRow(to.replace(/\.md$/, "")))) {
        rep.conflicts++;
        rep.skipped.push({ path: rel, reason: `conflict: the keyed target ${to} (file or row) already exists` });
      } else {
        rep.wouldAssign++;
        todo.push({ from: rel, to, content });
      }
    }
  }
  if (!apply) return rep;
  for (const t of todo) {
    const slugFrom = t.from.replace(/\.md$/, "");
    const slugTo = t.to.replace(/\.md$/, "");
    // the recorded undo comes FIRST: whatever fails below, the manifest already names this note, and undo handles a half-done one
    const entry = { from: t.from, to: t.to, sha256: await sha256(t.content), rowMoved: false, links: [] as LinkRewrite[] };
    manifest.entries.push(entry);
    await persist();
    await o.vault.write(t.to, t.content);
    await o.vault.remove(t.from);
    entry.rowMoved = await o.db.renameSlug(slugFrom, slugTo);
    await persist();
    for (const row of await o.db.rewriteLinks(slugFrom, slugTo)) entry.links.push({ row, from: slugFrom, to: slugTo });
    await persist();
    rep.assigned++;
  }
  rep.manifest = manifest;
  return rep;
}

// Undo decides EVERY refusal first, then restores. A note is refused when its migrated file was edited or its old path is taken
// (never forced); a refused note keeps its migrated row, file AND the links that point at it, so nothing dangles. A note the
// migration never got to move (or that an earlier undo already restored) is left as it is. A note caught half done (file copied
// but the old one not removed; file moved but row not renamed) is completed backwards.
export async function undoMigration(o: { vault: NoteVault; db: WikiPort; manifest: Manifest }): Promise<{ restored: number; refused: string[]; untouched: number }> {
  const m = o.manifest;
  const slug = (p: string) => p.replace(/\.md$/, "");
  const plan: { e: Manifest["entries"][number]; action: "restore" | "dropCopy" | "untouched" | "refuse"; orig?: string }[] = [];
  for (const e of [...m.entries].reverse()) {
    const toHere = await o.vault.exists(e.to);
    const fromHere = await o.vault.exists(e.from);
    const toOk = toHere && (await sha256(await o.vault.read(e.to))) === e.sha256;
    if (toHere && !toOk) plan.push({ e, action: "refuse" }); // edited since
    else if (toHere && !fromHere) plan.push({ e, action: "restore", orig: await o.vault.read(e.to) });
    else if (toHere && fromHere) {
      // both present: a copy that never got its old file removed; safe only when the old file is still the original
      const same = (await sha256(await o.vault.read(e.from))) === e.sha256;
      plan.push(same ? { e, action: "dropCopy" } : { e, action: "refuse" });
    } else if (fromHere) plan.push({ e, action: "untouched" });
    else plan.push({ e, action: "refuse" }); // neither file exists: nothing to restore from
  }
  // a refused note's row stays at its migrated slug: a link record naming that row by its OLD slug is addressed by the new one
  const rowNow = new Map<string, string>();
  for (const p of plan) if (p.action === "refuse" && (await o.db.hasRow(slug(p.e.to)))) rowNow.set(slug(p.e.from), slug(p.e.to));
  let restored = 0;
  let untouched = 0;
  const refused: string[] = [];
  for (const p of plan) {
    const e = p.e;
    if (p.action === "refuse") {
      refused.push(e.to);
      continue;
    }
    if (p.action === "untouched") {
      untouched++;
      continue;
    }
    for (const l of [...e.links].reverse()) await o.db.rewriteLinks(l.to, l.from, [rowNow.get(l.row) ?? l.row]);
    if (p.action === "restore") await o.vault.write(e.from, p.orig!);
    await o.vault.remove(e.to);
    if ((await o.db.hasRow(slug(e.to))) && !(await o.db.hasRow(slug(e.from)))) await o.db.renameSlug(slug(e.to), slug(e.from));
    restored++;
  }
  return { restored, refused, untouched };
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
