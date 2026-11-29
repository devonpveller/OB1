// deno test --no-check --allow-read --allow-write --allow-run --allow-env src/util/legacy_note_owner_test.ts
// rw-note-legacy-owner v2 (D-TAG c, operator 2026-11-29): a one-time migration moves every untagged legacy structured
// note (content/notebooks/<nb>/<stem>.md) to the OWNER's keyed per-note path <stem>-<writerTag(sub, stem, key)>.md and
// moves its wiki_pages row and the links that point at it. NO frontmatter line is added (a global writer: line would
// group one writer's notes again): the note's bytes do not change, ownership is the keyed path. Dry run by default;
// the manifest is the recorded undo. SCRATCH vault and STUB wiki_pages only. The key is a FIXED TEST key, never a real one.
import { assert, assertEquals, assertNotEquals, assertRejects } from "jsr:@std/assert@1";
import { dirVault, isLegacyNote, migrateLegacyNotes, type NoteVault, stubWikiDb, undoMigration } from "./legacy-note-owner.ts";
import { resolveLinkSlug, structuredNoteStoredSlug, writerTag } from "./structured-note-check.ts";

const KEY = "test-note-owner-key-not-a-secret";
const OP = "sub-operator";
const NB = "content/notebooks/nb";
const note = (title: string, body = "text") => `---\ntitle: ${JSON.stringify(title)}\nsource: ai_note\nnotebook: "nb"\ntags: [note, ai]\n---\n${body}\n`;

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
// the path an owner's re-save takes: the one the save route computes
const resavePath = async (stem: string, sub = OP) => `${NB}/${await structuredNoteStoredSlug("nb", stem, sub, KEY)}.md`;

Deno.test("Case 1: dry run counts the untagged legacy notes and changes nothing", async () => {
  const tb = await writerTag("sub-B", "theirs", KEY);
  const { root, vault } = await scratch({
    [`${NB}/idea.md`]: note("idea"),
    [`${NB}/plan.md`]: note("plan"),
    [`${NB}/nb.md`]: note("hub"),
    [`${NB}/theirs-${tb}.md`]: note("theirs"),
  });
  try {
    const before = await snapshot(vault);
    const db = stubWikiDb({ [`${NB}/idea`]: [], [`${NB}/plan`]: [] });
    const rep = await migrateLegacyNotes({ vault, db, subject: OP, key: KEY });
    assertEquals([rep.apply, rep.legacy, rep.wouldAssign, rep.assigned], [false, 2, 2, 0]);
    assertEquals(await snapshot(vault), before, "dry run writes nothing");
    assertEquals([...db.rows.keys()].sort(), [`${NB}/idea`, `${NB}/plan`]);
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("Case 2: apply moves each note to the OWNER's per-stem keyed path once; a re-save by the owner lands on it (no duplicate); no writer line", async () => {
  const { root, vault } = await scratch({ [`${NB}/idea.md`]: note("idea"), [`${NB}/plan.md`]: note("plan") });
  try {
    const db = stubWikiDb({ [`${NB}/idea`]: [], [`${NB}/plan`]: [] });
    const dry = await migrateLegacyNotes({ vault, db, subject: OP, key: KEY });
    const ti = await writerTag(OP, "idea", KEY);
    const tp = await writerTag(OP, "plan", KEY);
    assertNotEquals(ti, tp, "per note: two stems, two tags (no grouping)");
    const rep = await migrateLegacyNotes({ vault, db, subject: OP, key: KEY, apply: true });
    assertEquals(rep.assigned, dry.legacy);
    const files = Object.keys(await snapshot(vault)).sort();
    assertEquals(files, [`${NB}/idea-${ti}.md`, `${NB}/plan-${tp}.md`]);
    assert(files.includes(await resavePath("idea")), "the owner's re-save path IS the migrated file: replaced, not duplicated");
    assert(files.includes(await resavePath("plan")));
    assertEquals(await vault.read(`${NB}/idea-${ti}.md`), note("idea"), "bytes unchanged; no writer: line");
    assert(!Object.values(await snapshot(vault)).some((t) => /^writer:/m.test(t)));
    assertEquals([...db.rows.keys()].sort(), [`${NB}/idea-${ti}`, `${NB}/plan-${tp}`]);
    // moves ONCE: a second apply finds the notes already keyed and does nothing
    const again = await migrateLegacyNotes({ vault, db, subject: OP, key: KEY, apply: true });
    assertEquals([again.legacy, again.assigned], [0, 0]);
    assertEquals(Object.keys(await snapshot(vault)).sort(), files);
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("Case 3: another writer's save never claims a legacy or migrated note", async () => {
  const { root, vault } = await scratch({ [`${NB}/idea.md`]: note("idea") });
  const other = await scratch({ [`${NB}/idea.md`]: note("idea") });
  try {
    const db = stubWikiDb({ [`${NB}/idea`]: [] });
    // before: B's save path is neither the legacy path nor the operator's
    const bPath = await resavePath("idea", "sub-B");
    assertNotEquals(bPath, `${NB}/idea.md`);
    assertNotEquals(bPath, await resavePath("idea", OP));
    await migrateLegacyNotes({ vault, db, subject: OP, key: KEY, apply: true });
    assert(!(await vault.exists(bPath)), "B's path holds nothing after the migration");
    assert(await vault.exists(await resavePath("idea", OP)));
    // the migration under a different owner puts the note at THAT owner's path, never the operator's
    await migrateLegacyNotes({ vault: other.vault, db: stubWikiDb({}), subject: "sub-B", key: KEY, apply: true });
    assertEquals(Object.keys(await snapshot(other.vault)), [bPath]);
  } finally {
    await Deno.remove(root, { recursive: true });
    await Deno.remove(other.root, { recursive: true });
  }
});

Deno.test("Case 4: undo restores every migrated note byte for byte (files, rows, links), CRLF included", async () => {
  const { root, vault } = await scratch({
    [`${NB}/idea.md`]: note("idea", "see [[plan]]\r\nx"),
    [`${NB}/plan.md`]: note("plan"),
    [`${NB}/crlf.md`]: '---\r\ntitle: "crlf"\r\nsource: ai_note\r\ntags: [note]\r\n---\r\nbody\r\n',
  });
  try {
    const before = await snapshot(vault);
    const db = stubWikiDb({ [`${NB}/idea`]: [`${NB}/plan`], [`${NB}/plan`]: [], [`${NB}/crlf`]: [] });
    const dbBefore = JSON.stringify([...db.rows].sort());
    const rep = await migrateLegacyNotes({ vault, db, subject: OP, key: KEY, apply: true });
    assertEquals(rep.assigned, 3);
    const m = JSON.stringify(rep.manifest);
    assert(!m.includes(KEY) && !m.includes(OP), "the manifest records neither the key nor the subject");
    const u = await undoMigration({ vault, db, manifest: rep.manifest! });
    assertEquals(u.restored, 3);
    assertEquals(await snapshot(vault), before, "byte for byte");
    assertEquals(JSON.stringify([...db.rows].sort()), dbBefore);
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("Case 5: stored links follow the rename; resolution works before, after and after undo; others' rows untouched", async () => {
  const to = await writerTag(OP, "idea", KEY);
  const tb = await writerTag("sub-B", "idea", KEY);
  const legacy = `${NB}/idea`;
  const theirs = `${NB}/idea-${tb}`;
  const { root, vault } = await scratch({ [`${NB}/idea.md`]: note("idea"), [`${NB}/hub.md`]: note("hub") });
  try {
    const db = stubWikiDb({ [legacy]: [], [`${NB}/hub`]: [legacy], [theirs]: [], [`${NB}/other`]: [theirs] });
    const rep = await migrateLegacyNotes({ vault, db, subject: OP, key: KEY, apply: true });
    const th = await writerTag(OP, "hub", KEY);
    assertEquals(db.rows.get(`${NB}/hub-${th}`), [`${NB}/idea-${to}`], "a stored link follows the rename");
    assertEquals(db.rows.get(`${NB}/other`), [theirs], "another writer's row and links untouched");
    assertEquals(resolveLinkSlug("idea", [`${NB}/idea-${to}`, theirs], to), `${NB}/idea-${to}`);
    assertEquals(resolveLinkSlug("idea", [`${NB}/idea-${to}`, theirs], tb), theirs, "B never reaches the operator's note");
    await undoMigration({ vault, db, manifest: rep.manifest! });
    assertEquals(db.rows.get(`${NB}/hub`), [legacy], "undo puts the stored link back");
    assertEquals(resolveLinkSlug("idea", [legacy, theirs], to), legacy);
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("Case 6: keyed notes, hub/README/index, frontmatter-less files and a taken target are skipped and counted; nothing overwritten", async () => {
  const tb = await writerTag("sub-B", "theirs", KEY);
  const to = await writerTag(OP, "idea", KEY);
  const { root, vault } = await scratch({
    [`${NB}/theirs-${tb}.md`]: note("theirs"),
    [`${NB}/idea.md`]: note("idea"),
    [`${NB}/idea-${to}.md`]: note("idea2", "newer"), // the owner already holds the keyed name: conflict
    [`${NB}/README.md`]: "# r\n",
    [`${NB}/index.md`]: "# i\n",
    [`${NB}/nofm.md`]: "no frontmatter\n",
  });
  try {
    const before = await snapshot(vault);
    const rep = await migrateLegacyNotes({ vault, db: stubWikiDb({}), subject: OP, key: KEY, apply: true });
    assertEquals([rep.assigned, rep.conflicts, rep.skippedNoFrontmatter], [0, 1, 1]);
    assertEquals(rep.skippedTagged, 2, "both already-keyed names");
    assertEquals(await snapshot(vault), before, "nothing moved, nothing overwritten");
    assert(isLegacyNote(`${NB}/idea.md`, note("x")));
    assert(!isLegacyNote(`${NB}/theirs-${tb}.md`, note("x")));
    assert(!isLegacyNote("notes/nb/idea.md", note("x")), "person notes are not structured-note territory");
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("Case 7: subject and key are parameters - none refuses (NOTE_OWNER_KEY named, never its value); the CLI never prints the key", async () => {
  const { root, vault } = await scratch({ [`${NB}/idea.md`]: note("idea") });
  try {
    for (const s of ["", "  ", undefined as unknown as string]) {
      await assertRejects(() => migrateLegacyNotes({ vault, db: stubWikiDb({}), subject: s, key: KEY, apply: true }));
    }
    for (const k of ["", undefined as unknown as string, null as unknown as string]) {
      const e = await assertRejects(() => migrateLegacyNotes({ vault, db: stubWikiDb({}), subject: OP, key: k, apply: true }));
      assert(String((e as Error).message).includes("NOTE_OWNER_KEY"));
    }
    assertEquals(await vault.exists(`${NB}/idea.md`), true, "a refused run changed nothing");
    const src = Deno.readTextFileSync(new URL("./legacy-note-owner.ts", import.meta.url));
    assert(!/sub-operator|["']operator["']|Remote-User/.test(src), "no subject is hard-coded");
    // the CLI: no key in the environment -> refuses before touching anything; nothing it prints or writes holds the key
    const cli = decodeURIComponent(new URL("../../migrate-legacy-note-owner.ts", import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, "$1");
    const run = async (env: Record<string, string>, args: string[]) => {
      const o = await new Deno.Command(Deno.execPath(), {
        args: ["run", "--no-check", "--allow-read", "--allow-write", "--allow-env", cli, ...args],
        env: { ...env, SystemRoot: Deno.env.get("SystemRoot") ?? "", PATH: Deno.env.get("PATH") ?? "" },
        clearEnv: true, stdout: "piped", stderr: "piped",
      }).output();
      return { ok: o.success, out: new TextDecoder().decode(o.stdout) + new TextDecoder().decode(o.stderr) };
    };
    const base = ["--vault", root, "--subject", OP, "--no-db"];
    const noKey = await run({}, base);
    assert(!noKey.ok && noKey.out.includes("NOTE_OWNER_KEY"), "unset key refuses");
    assertEquals(await vault.exists(`${NB}/idea.md`), true);
    const dry = await run({ NOTE_OWNER_KEY: KEY }, base);
    assert(dry.ok && !dry.out.includes(KEY), "dry run prints counts, never the key");
    assertEquals(await vault.exists(`${NB}/idea.md`), true, "the dry run changed nothing");
    const ap = await run({ NOTE_OWNER_KEY: KEY }, [...base, "--apply", "--manifest", `${root}/m.json`]);
    assert(ap.ok && !ap.out.includes(KEY));
    assert(!(await Deno.readTextFile(`${root}/m.json`)).includes(KEY));
    assertEquals(Object.keys(await snapshot(vault)), [await resavePath("idea")]);
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("Case 8: the save path writes NO global writer: line (the D-TAG c cross-note grouping stays removed)", () => {
  const repo = Deno.readTextFileSync(new URL("../repositories/notes.ts", import.meta.url));
  const w = repo.slice(repo.indexOf("export async function writeStructuredNote("));
  const fn = w.slice(0, w.indexOf("\n}\n"));
  assert(!/writer:/.test(fn), "no writer: frontmatter line in writeStructuredNote");
  assert(!/writerTag\(\s*input\.authorSub \?\? ""\s*\)/.test(repo), "no one-argument writerTag call");
  const mig = Deno.readTextFileSync(new URL("./legacy-note-owner.ts", import.meta.url));
  assert(!/writer: \$\{/.test(mig), "the migration stamps no writer: line either");
});

Deno.test("Case 9: undo never forces - a note edited since is refused and left as it is; a taken old path is refused too", async () => {
  const { root, vault } = await scratch({ [`${NB}/idea.md`]: note("idea"), [`${NB}/plan.md`]: note("plan") });
  try {
    const db = stubWikiDb({ [`${NB}/idea`]: [], [`${NB}/plan`]: [] });
    const rep = await migrateLegacyNotes({ vault, db, subject: OP, key: KEY, apply: true });
    const edited = await resavePath("idea");
    const planNew = await resavePath("plan");
    await vault.write(edited, (await vault.read(edited)) + "operator edit\n");
    await vault.write(`${NB}/plan.md`, "something new at the old path\n");
    const u = await undoMigration({ vault, db, manifest: rep.manifest! });
    assertEquals(u.restored, 0);
    assertEquals(u.refused.sort(), [edited, planNew].sort());
    assert((await vault.read(edited)).endsWith("operator edit\n"));
    assertEquals(await vault.read(`${NB}/plan.md`), "something new at the old path\n");
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("Case 10: a legacy note whose keyed ROW name is already held is a conflict (row-level), left alone", async () => {
  const t = await writerTag(OP, "idea", KEY);
  const { root, vault } = await scratch({ [`${NB}/idea.md`]: note("idea") });
  try {
    const db = stubWikiDb({ [`${NB}/idea`]: [], [`${NB}/idea-${t}`]: [] });
    const rep = await migrateLegacyNotes({ vault, db, subject: OP, key: KEY, apply: true });
    assertEquals([rep.legacy, rep.conflicts, rep.assigned], [1, 1, 0]);
    assertEquals(await vault.exists(`${NB}/idea.md`), true);
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});
