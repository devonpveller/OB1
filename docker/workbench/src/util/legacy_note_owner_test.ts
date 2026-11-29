// deno test --allow-read --allow-write src/util/legacy_note_owner_test.ts
// rw-note-legacy-owner (operator option A, 11-29): a one-time migration stamps the operator's subject as writer on every
// untagged legacy structured note (content/notebooks/<nb>/<note>.md): renames it to <stem>-<tag>.md, adds `writer: <tag>`
// to its frontmatter, moves its wiki_pages row and the links that point at it. Dry run by default, undo restores bytes.
// Runs against a SCRATCH vault directory and a STUB wiki_pages only; never the live vault or database.
import { assert, assertEquals, assertNotEquals } from "jsr:@std/assert@1";
import { dirVault, isLegacyNote, migrateLegacyNotes, type NoteVault, stubWikiDb, undoMigration } from "./legacy-note-owner.ts";
import { resolveLinkSlug, structuredNoteStoredSlug, writerTag } from "./structured-note-check.ts";

const OP = "sub-operator";
const note = (title: string, extra = "", body = "text") =>
  `---\ntitle: ${JSON.stringify(title)}\nsource: ai_note\nnotebook: "nb"\n${extra}tags: [note, ai]\n---\n${body}\n`;

async function scratch(files: Record<string, string>) {
  const root = await Deno.makeTempDir({ prefix: "legacy-owner-" });
  for (const [rel, text] of Object.entries(files)) {
    await Deno.mkdir(`${root}/${rel.split("/").slice(0, -1).join("/")}`, { recursive: true });
    await Deno.writeTextFile(`${root}/${rel}`, text);
  }
  return { root, vault: dirVault(root) as NoteVault };
}
async function snapshot(vault: NoteVault): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const r of await vault.list()) out[r] = await vault.read(r);
  return out;
}
const dbWith = (slugs: Record<string, string[]>) => stubWikiDb(slugs);

Deno.test("Case 1: dry run counts the untagged legacy notes and changes nothing", async () => {
  const tb = await writerTag("sub-B");
  const { root, vault } = await scratch({
    "content/notebooks/nb/idea.md": note("idea"),
    "content/notebooks/nb/plan.md": note("plan"),
    "content/notebooks/nb/nb.md": note("hub"), // the notebook's regenerable hub, not a note
    [`content/notebooks/nb/theirs-${tb}.md`]: note("theirs", `writer: ${tb}\n`),
  });
  try {
    const before = await snapshot(vault);
    const db = dbWith({ "content/notebooks/nb/idea": [], "content/notebooks/nb/plan": [] });
    const rep = await migrateLegacyNotes({ vault, db, subject: OP });
    assertEquals(rep.apply, false);
    assertEquals(rep.legacy, 2);
    assertEquals(rep.assigned, 0);
    assertEquals(await snapshot(vault), before, "dry run writes nothing");
    assertEquals([...db.rows.keys()].sort(), ["content/notebooks/nb/idea", "content/notebooks/nb/plan"]);
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("Case 2: apply renames to the operator tag, stamps the writer, count equals the dry-run count; a re-save then REPLACES", async () => {
  const { root, vault } = await scratch({ "content/notebooks/nb/idea.md": note("idea"), "content/notebooks/nb/plan.md": note("plan") });
  try {
    const db = dbWith({ "content/notebooks/nb/idea": [], "content/notebooks/nb/plan": [] });
    const dry = await migrateLegacyNotes({ vault, db, subject: OP });
    const tag = await writerTag(OP);
    // before the migration the legacy slug and the tagged slug differ, so a re-save lands beside the legacy note
    const resave = await structuredNoteStoredSlug("nb", "idea", OP);
    assertNotEquals(resave, "idea");
    const rep = await migrateLegacyNotes({ vault, db, subject: OP, apply: true });
    assertEquals(rep.assigned, dry.legacy);
    const files = Object.keys(await snapshot(vault)).sort();
    assertEquals(files, [`content/notebooks/nb/idea-${tag}.md`, `content/notebooks/nb/plan-${tag}.md`]);
    assert((await vault.read(`content/notebooks/nb/idea-${tag}.md`)).includes(`\nwriter: ${tag}\n`));
    // the path a re-save by the operator takes is now the migrated file: one note, no duplicate
    assert(files.includes(`content/notebooks/nb/${resave}.md`));
    assertEquals([...db.rows.keys()].sort(), [`content/notebooks/nb/idea-${tag}`, `content/notebooks/nb/plan-${tag}`]);
    // a second apply finds nothing left to do
    assertEquals((await migrateLegacyNotes({ vault, db, subject: OP, apply: true })).legacy, 0);
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("Case 3: undo restores every migrated note byte for byte (files, rows, links)", async () => {
  const { root, vault } = await scratch({
    "content/notebooks/nb/idea.md": note("idea", "", "see [[plan]]\r\nx"),
    "content/notebooks/nb/plan.md": note("plan"),
    "content/notebooks/nb/crlf.md": '---\r\ntitle: "crlf"\r\nsource: ai_note\r\ntags: [note]\r\n---\r\nbody\r\n',
  });
  try {
    const before = await snapshot(vault);
    const db = dbWith({ "content/notebooks/nb/idea": ["content/notebooks/nb/plan"], "content/notebooks/nb/plan": [], "content/notebooks/nb/crlf": [] });
    const dbBefore = JSON.stringify([...db.rows].sort());
    const rep = await migrateLegacyNotes({ vault, db, subject: OP, apply: true });
    assertEquals(rep.assigned, 3);
    const u = await undoMigration({ vault, db, manifest: rep.manifest! });
    assertEquals(u.restored, 3);
    assertEquals(await snapshot(vault), before, "byte for byte");
    assertEquals(JSON.stringify([...db.rows].sort()), dbBefore);
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("Case 4: wiki links resolve before, after, and after undo, for legacy, migrated and tagged notes", async () => {
  const tag = await writerTag(OP);
  const tb = await writerTag("sub-B");
  const legacy = "content/notebooks/nb/idea";
  const theirs = `content/notebooks/nb/idea-${tb}`;
  const { root, vault } = await scratch({ "content/notebooks/nb/idea.md": note("idea"), "content/notebooks/nb/hub.md": note("hub") });
  try {
    // hub's stored link points at the legacy slug; a third row links at B's tagged note
    const db = dbWith({ [legacy]: [], "content/notebooks/nb/hub": [legacy], [theirs]: [], "content/notebooks/nb/other": [theirs] });
    const rep = await migrateLegacyNotes({ vault, db, subject: OP, apply: true });
    assertEquals(db.rows.get(`content/notebooks/nb/hub-${tag}`), [`content/notebooks/nb/idea-${tag}`], "a stored link follows the rename");
    assertEquals(db.rows.get("content/notebooks/nb/other"), [theirs], "another writer's row and its links are untouched");
    // a raw [[idea]] written by the operator now resolves to the migrated slug (own tagged) and still reaches it
    assertEquals(resolveLinkSlug("idea", [`content/notebooks/nb/idea-${tag}`, theirs], tag), `content/notebooks/nb/idea-${tag}`);
    // another writer's raw link: the legacy note is gone, so it never resolves to the operator's note
    assertEquals(resolveLinkSlug("idea", [`content/notebooks/nb/idea-${tag}`, theirs], tb), theirs);
    await undoMigration({ vault, db, manifest: rep.manifest! });
    assertEquals(db.rows.get(legacy), []);
    assertEquals(db.rows.get("content/notebooks/nb/hub"), [legacy], "undo puts the stored link back");
    assertEquals(resolveLinkSlug("idea", [legacy, theirs], tag), legacy, "the legacy slug resolves again after undo");
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("Case 5: another writer's tagged notes are never touched; ambiguous, conflicting and frontmatter-less files are skipped and counted", async () => {
  const tb = await writerTag("sub-B");
  const to = await writerTag(OP);
  const files = {
    [`content/notebooks/nb/theirs-${tb}.md`]: note("theirs", `writer: ${tb}\n`),
    // ends in 8 hex but has no writer line: never guessed, only reported
    "content/notebooks/nb/old-deadbeef.md": note("old"),
    "content/notebooks/nb/idea.md": note("idea"),
    // the operator already holds the migrated name: the legacy one is a conflict, nothing overwritten
    [`content/notebooks/nb/idea-${to}.md`]: note("idea2", `writer: ${to}\n`, "newer"),
    "content/notebooks/nb/README.md": "# r\n",
    "content/notebooks/nb/index.md": "# i\n",
    "content/notebooks/nb/nofm.md": "no frontmatter\n",
  };
  const { root, vault } = await scratch(files);
  try {
    const before = await snapshot(vault);
    const db = dbWith({});
    const rep = await migrateLegacyNotes({ vault, db, subject: OP, apply: true });
    assertEquals(rep.assigned, 0);
    assertEquals(rep.skippedAmbiguous, 1);
    assertEquals(rep.conflicts, 1);
    assertEquals(rep.skippedNoFrontmatter, 1);
    assertEquals(await snapshot(vault), before, "nothing moved, nothing overwritten");
    assert(isLegacyNote("content/notebooks/nb/idea.md", note("x")));
    assert(!isLegacyNote(`content/notebooks/nb/theirs-${tb}.md`, note("x", `writer: ${tb}\n`)));
    assert(!isLegacyNote("notes/nb/idea.md", note("x")), "the person-notes tree is not structured-note territory");
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("Case 6: the subject is a parameter - none given refuses, never a guess", async () => {
  const { root, vault } = await scratch({ "content/notebooks/nb/idea.md": note("idea") });
  try {
    for (const s of ["", "  ", undefined as unknown as string]) {
      let threw = false;
      try {
        await migrateLegacyNotes({ vault, db: dbWith({}), subject: s, apply: true });
      } catch {
        threw = true;
      }
      assert(threw);
    }
    const src = Deno.readTextFileSync(new URL("./legacy-note-owner.ts", import.meta.url));
    assert(!/sub-operator|["']operator["']|Remote-User/.test(src), "no subject is hard-coded");
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("Case 7: a new structured note records its writer tag in the frontmatter", () => {
  const repo = Deno.readTextFileSync(new URL("../repositories/notes.ts", import.meta.url));
  const w = repo.slice(repo.indexOf("export async function writeStructuredNote("));
  const fn = w.slice(0, w.indexOf("\n}\n"));
  assert(fn.includes("`writer: ${await writerTag(input.authorSub ?? \"\")}`"), "the frontmatter carries writer: <tag>");
  assert(fn.indexOf("writer:") > 0 && fn.indexOf("writer:") < fn.indexOf('"tags: [note, ai]"'), "inside the frontmatter, before the tags line");
  assert(!fn.includes("writer: ${input.authorSub"), "the tag, never the raw subject, goes into the shared file");
});

Deno.test("Case 8: undo never forces - a note edited since is refused and left as it is; a taken old path is refused too", async () => {
  const { root, vault } = await scratch({ "content/notebooks/nb/idea.md": note("idea"), "content/notebooks/nb/plan.md": note("plan") });
  try {
    const tag = await writerTag(OP);
    const db = dbWith({ "content/notebooks/nb/idea": [], "content/notebooks/nb/plan": [] });
    const rep = await migrateLegacyNotes({ vault, db, subject: OP, apply: true });
    const edited = `content/notebooks/nb/idea-${tag}.md`;
    await vault.write(edited, (await vault.read(edited)) + "operator edit\n");
    await vault.write("content/notebooks/nb/plan.md", "something new at the old path\n");
    const u = await undoMigration({ vault, db, manifest: rep.manifest! });
    assertEquals(u.restored, 0);
    assertEquals(u.refused.sort(), [edited, `content/notebooks/nb/plan-${tag}.md`].sort());
    assert((await vault.read(edited)).endsWith("operator edit\n"));
    assertEquals(await vault.read("content/notebooks/nb/plan.md"), "something new at the old path\n");
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("Case 9: a legacy note whose migrated ROW name is already held is a conflict (row-level), left alone", async () => {
  const tag = await writerTag(OP);
  const { root, vault } = await scratch({ "content/notebooks/nb/idea.md": note("idea") });
  try {
    const db = dbWith({ "content/notebooks/nb/idea": [], [`content/notebooks/nb/idea-${tag}`]: [] });
    const rep = await migrateLegacyNotes({ vault, db, subject: OP, apply: true });
    assertEquals([rep.legacy, rep.conflicts, rep.assigned], [1, 1, 0]);
    assertEquals(await vault.exists("content/notebooks/nb/idea.md"), true);
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});
