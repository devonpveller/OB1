// One-time operator step (rw-note-legacy-owner): give every untagged legacy structured note to the operator's subject.
//   deno run --allow-read --allow-write --allow-env --allow-net migrate-legacy-note-owner.ts \
//     --vault <dir> --subject <operator subject> (--db | --no-db) [--apply] [--manifest <file>] [--commit]
//   ... --undo <manifest file> --vault <dir> (--db | --no-db)
// DRY RUN unless --apply: prints the count and changes nothing. --apply writes the manifest (the recorded undo) first
// to --manifest (default ./legacy-note-owner.manifest.json). The subject is never defaulted. --db touches the wiki_pages
// of the workbench's own database connection; run it only as the deliberate live step, never in a test.
import { migrateLegacyNotes, type Manifest, pgWikiDb, dirVault, undoMigration, type WikiPort } from "./src/util/legacy-note-owner.ts";

const a = Deno.args;
const flag = (n: string) => a.includes(n);
const val = (n: string) => (a.includes(n) ? a[a.indexOf(n) + 1] : undefined);
const vaultDir = val("--vault");
if (!vaultDir) throw new Error("--vault <dir> is required");
if (flag("--db") === flag("--no-db")) throw new Error("say --db (move the wiki_pages rows too) or --no-db (files only)");
let db: WikiPort;
if (flag("--db")) {
  const { query } = await import("./src/db/pool.ts");
  db = pgWikiDb(query as never);
} else {
  db = { hasRow: async () => false, renameSlug: async () => false, rewriteLinks: async () => [] };
}
const vault = dirVault(vaultDir);
const manifestPath = val("--manifest") ?? "./legacy-note-owner.manifest.json";
const git = async (...args: string[]) => await new Deno.Command("git", { args: ["-C", vaultDir, ...args], stdout: "piped", stderr: "piped" }).output();

if (flag("--undo")) {
  const m = JSON.parse(await Deno.readTextFile(val("--undo")!)) as Manifest;
  const r = await undoMigration({ vault, db, manifest: m });
  console.log(`undo: restored ${r.restored} note(s); refused ${r.refused.length}${r.refused.length ? ": " + r.refused.join(", ") : ""}`);
  if (flag("--commit")) await git("add", "-A", "content/notebooks"), await git("commit", "-q", "-m", "legacy-note-owner: undo");
} else {
  const subject = val("--subject");
  if (!subject) throw new Error("--subject <operator subject> is required (never guessed)");
  const r = await migrateLegacyNotes({ vault, db, subject, apply: flag("--apply") });
  const { manifest, ...counts } = r;
  console.log(JSON.stringify(counts));
  if (!r.apply) console.log(`dry run: ${r.wouldAssign} note(s) would be assigned; nothing changed. Re-run with --apply.`);
  else if (manifest) {
    await Deno.writeTextFile(manifestPath, JSON.stringify(manifest, null, 1));
    console.log(`assigned ${r.assigned}; undo manifest: ${manifestPath}`);
    if (flag("--commit")) await git("add", "-A", "content/notebooks"), await git("commit", "-q", "-m", `legacy-note-owner: assign ${r.assigned} legacy note(s)`);
  }
}
