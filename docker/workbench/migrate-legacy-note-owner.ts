// One-time operator step (rw-note-legacy-owner v2, D-TAG c): give every untagged legacy structured note to the operator's
// subject, at the owner's per-note KEYED path (HMAC(NOTE_OWNER_KEY, subject NUL stem)).
//   NOTE_OWNER_KEY=<the workbench's key> deno run --allow-read --allow-write --allow-env --allow-net migrate-legacy-note-owner.ts \
//     --vault <dir> --subject <operator subject> (--db | --no-db) [--apply] [--manifest <file>] [--commit]
//   ... --undo <manifest file> --vault <dir> (--db | --no-db)
// The key is read from the ENVIRONMENT only (never an argument, so it is not in a command line), refused when unset, and
// never printed or written (the manifest holds paths and hashes only). DRY RUN unless --apply: prints the count and changes
// nothing. --apply writes the manifest (the recorded undo) to --manifest (default ./legacy-note-owner.manifest.json).
// The subject is never defaulted. --db touches the wiki_pages of the workbench's own database connection; run it only as
// the deliberate live step, never in a test.
import { normalizeNoteOwnerKey } from "./src/util/structured-note-check.ts";
import { dirVault, type Manifest, migrateLegacyNotes, pgWikiDb, undoMigration, type WikiPort } from "./src/util/legacy-note-owner.ts";

const a = Deno.args;
const flag = (n: string) => a.includes(n);
const val = (n: string) => (a.includes(n) ? a[a.indexOf(n) + 1] : undefined);
const vaultDir = val("--vault");
if (!vaultDir) throw new Error("--vault <dir> is required");
if (flag("--db") === flag("--no-db")) throw new Error("say --db (move the wiki_pages rows too) or --no-db (files only)");
const undo = flag("--undo");
const key = normalizeNoteOwnerKey(Deno.env.get("NOTE_OWNER_KEY")); // the same reader the workbench uses (src/config.ts)
if (!undo && !key) throw new Error("NOTE_OWNER_KEY is not set in the environment: refusing (it is the key the workbench derives note paths with)");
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

if (undo) {
  const m = JSON.parse(await Deno.readTextFile(val("--undo")!)) as Manifest;
  const r = await undoMigration({ vault, db, manifest: m });
  console.log(`undo: restored ${r.restored} note(s); refused ${r.refused.length}${r.refused.length ? ": " + r.refused.join(", ") : ""}`);
  if (flag("--commit")) await git("add", "-A", "content/notebooks"), await git("commit", "-q", "-m", "legacy-note-owner: undo");
} else {
  const subject = val("--subject");
  if (!subject) throw new Error("--subject <operator subject> is required (never guessed)");
  // --include <vault-relative .md path> (repeatable): a note whose stem ends in 8 hex but is not the subject's tag (a dated title)
  // that the operator confirms is legacy. Without it such a note is only listed.
  const include = a.flatMap((x, i) => (x === "--include" && a[i + 1] ? [a[i + 1]] : []));
  // the manifest is (re)written BEFORE each note's move: a failure partway leaves the undo record on disk
  const onManifest = flag("--apply") ? async (m: Manifest) => {
    await Deno.writeTextFile(manifestPath + ".tmp", JSON.stringify(m, null, 1));
    await Deno.rename(manifestPath + ".tmp", manifestPath);
  } : undefined;
  let r;
  try {
    r = await migrateLegacyNotes({ vault, db, subject, key, apply: flag("--apply"), include, onManifest });
  } catch (e) {
    if (flag("--apply")) console.error(`FAILED part way: ${(e as Error).message}
the undo manifest so far is ${manifestPath}; run --undo ${manifestPath} (it handles a half-done note) before retrying`);
    throw e;
  }
  const { manifest, skipped, ...counts } = r;
  console.log(JSON.stringify(counts));
  for (const s of skipped) console.log(`skipped ${s.path}: ${s.reason}`);
  if (!r.apply) console.log(`dry run: ${r.wouldAssign} note(s) would be moved to the owner's keyed paths; nothing changed. Re-run with --apply.`);
  else if (manifest) {
    console.log(`moved ${r.assigned}; undo manifest: ${manifestPath}`);
    if (flag("--commit")) await git("add", "-A", "content/notebooks"), await git("commit", "-q", "-m", `legacy-note-owner: move ${r.assigned} legacy note(s) to the owner's keyed paths`);
  }
}
