// deno test --no-check --allow-read --allow-write --allow-run --allow-env src/util/legacy_note_owner_test.ts
// rw-note-legacy-owner v2 (D-TAG c, operator 2026-11-29): a one-time migration moves every untagged legacy structured
// note (content/notebooks/<nb>/<stem>.md) to the OWNER's keyed per-note path <stem>-<writerTag(sub, nb, stem, key)>.md and
// moves its wiki_pages row and the links that point at it. NO frontmatter line is added (a global writer: line would
// group one writer's notes again): the note's bytes do not change, ownership is the keyed path. Dry run by default;
// the manifest is the recorded undo. SCRATCH vault and STUB wiki_pages only. The key is a FIXED TEST key, never a real one.
import { assert, assertEquals, assertNotEquals, assertRejects } from "jsr:@std/assert@1";
import { dirVault, isLegacyNote, type Manifest, migrateLegacyNotes, type NoteVault, stubWikiDb, undoMigration, type WikiPort } from "./legacy-note-owner.ts";
import { normalizeNoteOwnerKey, ownTaggedSlugs, resolveLinkSlug, structuredNoteStoredSlug, writerTag } from "./structured-note-check.ts";

const KEY = "test-note-owner-key-not-a-secret";
const OP = "sub-operator";
const NB = "content/notebooks/nb";
const NBS = "nb"; // the notebook slug of the directory above (F-T4: the notebook is part of the tag)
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
  const tb = await writerTag("sub-B", NBS, "theirs", KEY);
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
    const ti = await writerTag(OP, NBS, "idea", KEY);
    const tp = await writerTag(OP, NBS, "plan", KEY);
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
  const to = await writerTag(OP, NBS, "idea", KEY);
  const tb = await writerTag("sub-B", NBS, "idea", KEY);
  const legacy = `${NB}/idea`;
  const theirs = `${NB}/idea-${tb}`;
  const { root, vault } = await scratch({ [`${NB}/idea.md`]: note("idea"), [`${NB}/hub.md`]: note("hub") });
  try {
    const db = stubWikiDb({ [legacy]: [], [`${NB}/hub`]: [legacy], [theirs]: [], [`${NB}/other`]: [theirs] });
    const rep = await migrateLegacyNotes({ vault, db, subject: OP, key: KEY, apply: true });
    const th = await writerTag(OP, NBS, "hub", KEY);
    assertEquals(db.rows.get(`${NB}/hub-${th}`), [`${NB}/idea-${to}`], "a stored link follows the rename");
    assertEquals(db.rows.get(`${NB}/other`), [theirs], "another writer's row and links untouched");
    assertEquals(resolveLinkSlug("idea", [`${NB}/idea-${to}`, theirs], await ownTaggedSlugs(OP, "idea", [`${NB}/idea-${to}`, theirs], KEY)), `${NB}/idea-${to}`);
    assertEquals(resolveLinkSlug("idea", [`${NB}/idea-${to}`, theirs], await ownTaggedSlugs("sub-B", "idea", [`${NB}/idea-${to}`, theirs], KEY)), theirs, "B never reaches the operator's note");
    await undoMigration({ vault, db, manifest: rep.manifest! });
    assertEquals(db.rows.get(`${NB}/hub`), [legacy], "undo puts the stored link back");
    assertEquals(resolveLinkSlug("idea", [legacy, theirs], await ownTaggedSlugs(OP, "idea", [legacy, theirs], KEY)), legacy);
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("Case 6: keyed notes, hub/README/index, frontmatter-less files and a taken target are skipped and counted; nothing overwritten", async () => {
  const tb = await writerTag("sub-B", NBS, "theirs", KEY);
  const to = await writerTag(OP, NBS, "idea", KEY);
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
    assert(await isLegacyNote(`${NB}/idea.md`, note("x"), OP, KEY));
    assert(!(await isLegacyNote(`${NB}/theirs-${tb}.md`, note("x"), OP, KEY)));
    assert(!(await isLegacyNote("notes/nb/idea.md", note("x"), OP, KEY)), "person notes are not structured-note territory");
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
  const t = await writerTag(OP, NBS, "idea", KEY);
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

// ── fix round 1 (tester attempt 1: Cases 12-15) ──
// a vault whose remove() fails on its Nth call, a wiki port that throws on the Nth rename / link rewrite
function flaky(vault: NoteVault, o: { removeFailsAt?: number }): NoteVault {
  let n = 0;
  return { ...vault, remove: async (rel) => { if (++n === o.removeFailsAt) throw new Error("disk error"); return await vault.remove(rel); } };
}
function flakyDb(db: WikiPort, o: { renameFailsAt?: number; linksFailsAt?: number }): WikiPort {
  let r = 0, l = 0;
  return {
    ...db,
    renameSlug: async (a, b) => { if (++r === o.renameFailsAt) throw new Error("42501 permission denied"); return await db.renameSlug(a, b); },
    rewriteLinks: async (a, b, c) => { if (++l === o.linksFailsAt) throw new Error("connection dropped"); return await db.rewriteLinks(a, b, c); },
  };
}
const dbState = (db: { rows: Map<string, string[]> }) => JSON.stringify([...db.rows].sort());

Deno.test("Case 12: a key with surrounding whitespace gives the SAME tag in the migration (library and CLI) as in the workbench (trimmed)", async () => {
  assertEquals(normalizeNoteOwnerKey(`${KEY}\n`), KEY);
  assertEquals(normalizeNoteOwnerKey(undefined), "");
  const { root, vault } = await scratch({ [`${NB}/idea.md`]: note("idea") });
  try {
    const rep = await migrateLegacyNotes({ vault, db: stubWikiDb({}), subject: OP, key: `  ${KEY}\r\n`, apply: true });
    assertEquals(rep.assigned, 1);
    assertEquals(Object.keys(await snapshot(vault)), [await resavePath("idea")], "the workbench (trimmed key) re-saves onto the migrated file");
    await assertRejects(() => migrateLegacyNotes({ vault, db: stubWikiDb({}), subject: OP, key: " \n", apply: true }));
  } finally {
    await Deno.remove(root, { recursive: true });
  }
  const s2 = await scratch({ [`${NB}/idea.md`]: note("idea") });
  try {
    const cli = decodeURIComponent(new URL("../../migrate-legacy-note-owner.ts", import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, "$1");
    const o = await new Deno.Command(Deno.execPath(), {
      args: ["run", "--no-check", "--allow-read", "--allow-write", "--allow-env", cli, "--vault", s2.root, "--subject", OP, "--no-db", "--apply", "--manifest", `${s2.root}/m.json`],
      env: { NOTE_OWNER_KEY: `${KEY}\n`, SystemRoot: Deno.env.get("SystemRoot") ?? "", PATH: Deno.env.get("PATH") ?? "" },
      clearEnv: true, stdout: "piped", stderr: "piped",
    }).output();
    assert(o.success);
    assertEquals(Object.keys(await snapshot(s2.vault)), [await resavePath("idea")], "CLI with a newline-terminated key lands where the workbench computes");
  } finally {
    await Deno.remove(s2.root, { recursive: true });
  }
});

Deno.test("Case 13: a failure mid-apply leaves a manifest written BEFORE each move, and undo restores the half-done state fully", async () => {
  const files = { [`${NB}/a.md`]: note("a", "see [[b]]"), [`${NB}/b.md`]: note("b"), [`${NB}/c.md`]: note("c") };
  const rows = () => ({ [`${NB}/a`]: [`${NB}/b`], [`${NB}/b`]: [], [`${NB}/c`]: [`${NB}/b`] });
  const faults: [string, (v: NoteVault, d: ReturnType<typeof stubWikiDb>) => { vault: NoteVault; db: WikiPort }][] = [
    ["rename throws on the 2nd note (guard 42501)", (v, d) => ({ vault: v, db: flakyDb(d, { renameFailsAt: 2 }) })],
    ["link rewrite throws on the 1st note", (v, d) => ({ vault: v, db: flakyDb(d, { linksFailsAt: 1 }) })],
    ["file remove throws on the 2nd note (copy written, old file left)", (v, d) => ({ vault: flaky(v, { removeFailsAt: 2 }), db: d })],
    ["rename throws on the 1st note", (v, d) => ({ vault: v, db: flakyDb(d, { renameFailsAt: 1 }) })],
  ];
  for (const [name, mk] of faults) {
    const { root, vault } = await scratch(files);
    try {
      const before = await snapshot(vault);
      const db = stubWikiDb(rows());
      const dbBefore = dbState(db);
      const seen: Manifest[] = [];
      const p = mk(vault, db);
      await assertRejects(() => migrateLegacyNotes({ vault: p.vault, db: p.db, subject: OP, key: KEY, apply: true, onManifest: async (m) => { seen.push(structuredClone(m)); } }), Error, undefined, name);
      assert(seen.length > 0, `${name}: a manifest was written before the failure`);
      const last = seen[seen.length - 1];
      assert(!JSON.stringify(last).includes(KEY));
      assertNotEquals(await snapshot(vault), before, `${name}: the state really is half done`);
      await undoMigration({ vault, db, manifest: last });
      assertEquals(await snapshot(vault), before, `${name}: undo restores every file`);
      assertEquals(dbState(db), dbBefore, `${name}: undo restores every row and link`);
      await undoMigration({ vault, db, manifest: last }); // undo twice is harmless
      assertEquals(await snapshot(vault), before);
    } finally {
      await Deno.remove(root, { recursive: true });
    }
  }
});

Deno.test("Case 13b: the manifest is persisted BEFORE the first file move", async () => {
  const { root, vault } = await scratch({ [`${NB}/a.md`]: note("a") });
  try {
    let filesAtFirstPersist: string[] = [];
    let first = true;
    await migrateLegacyNotes({ vault, db: stubWikiDb({}), subject: OP, key: KEY, apply: true, onManifest: async (m) => {
      if (first) { first = false; filesAtFirstPersist = Object.keys(await snapshot(vault)); assertEquals(m.entries.length, 1); }
    } });
    assertEquals(filesAtFirstPersist, [`${NB}/a.md`], "nothing was moved when the entry was first written");
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("Case 14: an undo that refuses a note reverts none of that note's links (no dangling link); other notes still undone", async () => {
  const { root, vault } = await scratch({ [`${NB}/idea.md`]: note("idea"), [`${NB}/hub.md`]: note("hub"), [`${NB}/plan.md`]: note("plan") });
  try {
    const legacy = `${NB}/idea`;
    const db = stubWikiDb({ [legacy]: [], [`${NB}/hub`]: [legacy], [`${NB}/plan`]: [legacy] });
    const rep = await migrateLegacyNotes({ vault, db, subject: OP, key: KEY, apply: true });
    const ti = await writerTag(OP, NBS, "idea", KEY);
    const edited = `${NB}/idea-${ti}.md`;
    await vault.write(edited, (await vault.read(edited)) + "operator edit\n");
    const u = await undoMigration({ vault, db, manifest: rep.manifest! });
    assertEquals(u.refused, [edited]);
    assertEquals(u.restored, 2, "hub and plan are undone");
    assert(db.rows.has(`${NB}/idea-${ti}`) && !db.rows.has(legacy), "the refused note keeps its migrated row");
    for (const [slug, links] of db.rows) for (const l of links) assert(db.rows.has(l), `${slug} links ${l} which has no row (dangling)`);
    assert(await vault.exists(`${NB}/hub.md`) && await vault.exists(`${NB}/plan.md`));
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("Case 14b: a refused note that is itself the linking row keeps its links pointing at restored notes", async () => {
  const { root, vault } = await scratch({ [`${NB}/hub.md`]: note("hub"), [`${NB}/idea.md`]: note("idea") });
  try {
    const db = stubWikiDb({ [`${NB}/hub`]: [`${NB}/idea`], [`${NB}/idea`]: [] });
    const rep = await migrateLegacyNotes({ vault, db, subject: OP, key: KEY, apply: true });
    const th = `${NB}/hub-${await writerTag(OP, NBS, "hub", KEY)}`;
    await vault.write(`${th}.md`, "edited\n"); // hub refused; idea (a later entry) is restored
    const u = await undoMigration({ vault, db, manifest: rep.manifest! });
    assertEquals([u.restored, u.refused.length], [1, 1]);
    assertEquals(db.rows.get(th), [`${NB}/idea`], "the refused hub row (renamed) still links the RESTORED idea");
    for (const [slug, links] of db.rows) for (const l of links) assert(db.rows.has(l), `${slug} links ${l} which has no row`);
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("Case 15: a dated legacy title ending in 8 hex is not mistaken for a keyed note; skipped notes are listed by name with the reason; include migrates a confirmed one", async () => {
  const tb = await writerTag("sub-B", NBS, "theirs", KEY);
  const mine = await writerTag(OP, NBS, "mine", KEY);
  const { root, vault } = await scratch({
    [`${NB}/meeting-20261129.md`]: note("meeting"),
    [`${NB}/mine-${mine}.md`]: note("mine"),
    [`${NB}/theirs-${tb}.md`]: note("theirs"),
    [`${NB}/nofm.md`]: "plain\n",
  });
  try {
    const rep = await migrateLegacyNotes({ vault, db: stubWikiDb({}), subject: OP, key: KEY });
    assertEquals([rep.legacy, rep.skippedAmbiguous], [0, 2], "the subject's own keyed note is verified; the two other 8-hex stems are ambiguous");
    const names = Object.fromEntries(rep.skipped.map((s) => [s.path, s.reason]));
    assert(names[`${NB}/meeting-20261129.md`]?.includes("8 hex"), "named, with the reason");
    assert(names[`${NB}/theirs-${tb}.md`]?.includes("8 hex"));
    assert(names[`${NB}/mine-${mine}.md`]?.includes("already"), "verified keyed note named too");
    assert(names[`${NB}/nofm.md`]?.includes("frontmatter"));
    const ap = await migrateLegacyNotes({ vault, db: stubWikiDb({}), subject: OP, key: KEY, apply: true, include: [`${NB}/meeting-20261129.md`] });
    assertEquals(ap.assigned, 1);
    const files = Object.keys(await snapshot(vault));
    assert(files.includes(await resavePath("meeting-20261129")), "the owner's re-save path is the migrated file");
    assert(files.includes(`${NB}/theirs-${tb}.md`), "another writer's note is never claimed without being named");
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("Case 16 (F-T4): legacy notes with the same title in two notebooks migrate to two different keyed paths, each the owner's re-save path for ITS notebook", async () => {
  const A = "content/notebooks/nb-a", B = "content/notebooks/nb-b";
  const { root, vault } = await scratch({
    [`${A}/idea.md`]: note("idea", "in a"),
    [`${B}/idea.md`]: note("idea", "in b"),
    [`${A}/nb-a.md`]: note("hub"),
    [`${B}/nb-b.md`]: note("hub"),
  });
  try {
    const db = stubWikiDb({ [`${A}/idea`]: [], [`${B}/idea`]: [] });
    const rep = await migrateLegacyNotes({ vault, db, subject: OP, key: KEY, apply: true });
    assertEquals([rep.legacy, rep.assigned, rep.conflicts], [2, 2, 0]);
    const pa = `${A}/${await structuredNoteStoredSlug("nb-a", "idea", OP, KEY)}.md`;
    const pb = `${B}/${await structuredNoteStoredSlug("nb-b", "idea", OP, KEY)}.md`;
    assert(pa !== pb.replace("nb-b", "nb-a"), "the two notebooks give two different tags for the same title");
    const files = Object.keys(await snapshot(vault));
    assert(files.includes(pa) && files.includes(pb), "each note sits exactly at structuredNoteStoredSlug for its own notebook");
    assert(!files.includes(`${A}/idea.md`) && !files.includes(`${B}/idea.md`), "the legacy paths are gone");
    assertEquals(await vault.read(pa), note("idea", "in a"), "bytes unchanged");
    assertEquals(await vault.read(pb), note("idea", "in b"));
    assertEquals(
      (await migrateLegacyNotes({ vault, db, subject: OP, key: KEY, apply: true })).assigned,
      0,
      "the keyed suffix is verified against its own notebook, so a second run finds nothing",
    );
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});
