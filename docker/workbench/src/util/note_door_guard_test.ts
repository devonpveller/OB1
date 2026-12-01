// deno test --allow-read src/util/note_door_guard_test.ts - rw-note-door-guard: every path that writes a note's shared
// wiki row (PUT, move, trash, restore, folder trash/restore, recover) names the request's VERIFIED author, so the
// database's author-scoped private-sentence guard judges it as it judges a save; PUT answers the save door's refusal.
// Text-level like structured_note_check_test.ts (the repository imports @shared/*, which only exists at runtime); the
// database behaviour itself is slot 570/575's and proven by their labs.
import { assert, assertEquals } from "jsr:@std/assert@1";
import { putNote } from "./note-put.ts";

const read = async (p: string) => (await Deno.readTextFile(new URL(p, import.meta.url))).replace(/\r\n/g, "\n");
const fnBody = (src: string, head: string) => {
  const i = src.indexOf(head);
  assert(i >= 0, `${head} exists`);
  const rest = src.slice(i);
  return rest.slice(0, rest.indexOf("\n}\n"));
};

Deno.test("case 1: every re-save names the author (no bare syncNoteRow(rel, content) in the repository or in the locked operations)", async () => {
  const repo = await read("../repositories/notes.ts"); // fail closed: an unreadable source fails the test
  const rmw = await read("./note-rmw.ts"); // trash / restore / folder / recover moved here (rw-vault-commit-scope fix round 1)
  const bare = [
    ...repo.matchAll(/await syncNoteRow\(([^;]*)\);/g),
    ...rmw.matchAll(/await d\.syncRow\(([^;]*)\);/g),
  ].map((m) => m[1]);
  assert(bare.length >= 6, "the re-sync sites are found");
  for (const args of bare) assert(/authorSub/.test(args), `row write (${args}) names an author`);
  assert(/syncRow: \(rel, content, authorSub\) => syncNoteRow\(rel, content, authorSub\)/.test(repo), "the repository's wiring of the operations passes the author on");
});

Deno.test("case 2: each re-save function takes the verified author and passes it to its row write", async () => {
  const repo = await read("../repositories/notes.ts"); // fail closed: an unreadable source fails the test
  const rmw = await read("./note-rmw.ts");
  // moveNote still writes the row itself; the other five hand the author to a locked operation in util/note-rmw.ts, which writes it
  const want: Record<string, { repoCalls: string[]; rmwFn?: string; rmwCalls?: string[] }> = {
    moveNote: { repoCalls: ["syncNoteRow(toRel, content, authorSub)"] },
    trashNote: { repoCalls: ["trashNoteOp(rmwDeps, notesRel(notePath), author, authorSub)"], rmwFn: "trashNoteOp", rmwCalls: ["d.syncRow(rel, c, authorSub)"] },
    restoreNote: { repoCalls: ["restoreNoteOp(rmwDeps, notesRel(notePath), author, authorSub)"], rmwFn: "restoreNoteOp", rmwCalls: ["d.syncRow(rel, c, authorSub)"] },
    trashFolder: { repoCalls: ["trashFolderOp(rmwDeps, `notes/${rel}`, rel, author, authorSub)"], rmwFn: "trashFolderOp", rmwCalls: ["d.syncRow(f, c, authorSub)"] },
    restoreFolder: { repoCalls: ["restoreFolderOp(rmwDeps, `notes/${rel}`, rel, author, authorSub)"], rmwFn: "restoreFolderOp", rmwCalls: ["d.syncRow(f, c, authorSub)"] },
    recoverNote: { repoCalls: ["recoverNoteOp(rmwDeps, rel, content, fromCommit, author, authorSub)"], rmwFn: "recoverNoteOp", rmwCalls: ["d.syncRow(rel, c, authorSub)"] },
  };
  for (const [fn, w] of Object.entries(want)) {
    const src = repo.slice(repo.indexOf(`export async function ${fn}(`));
    const sig = src.slice(0, src.indexOf("): Promise<"));
    assert(sig.includes("authorSub?: string | null"), `${fn} takes authorSub`);
    const body = fnBody(repo, `export async function ${fn}(`);
    for (const c of w.repoCalls) assert(body.includes(c), `${fn} calls ${c}`);
    if (w.rmwFn) {
      const rbody = fnBody(rmw, `export async function ${w.rmwFn}(`);
      for (const c of w.rmwCalls ?? []) assert(rbody.includes(c), `${w.rmwFn} calls ${c}`);
    }
  }
});

Deno.test("case 3: the routes pass the verified identity (never a body field) to every re-save", async () => {
  const route = await read("../routes/notes.ts");
  for (const call of ["repo.moveNote(", "repo.trashNote(", "repo.restoreNote(", "repo.trashFolder(", "repo.restoreFolder(", "repo.recoverNote("]) {
    const i = route.indexOf(call);
    assert(i > 0, `${call} is called`);
    const line = route.slice(i, route.indexOf(";", i));
    assert(line.includes("(await identityOf(c)).sub"), `${call} gets the verified subject`);
  }
});

const putBlock = (route: string) => {
  const i = route.indexOf('notes.put("/:notePath{.+}"');
  assert(i >= 0, "the PUT route exists");
  return route.slice(i);
};

Deno.test("case 4: the PUT route passes the verified identity's subject (never a header or body field) and answers the refusal, not 200", async () => {
  const route = await read("../routes/notes.ts");
  const put = putBlock(route);
  const call = put.slice(put.indexOf("repo.writeNote("), put.indexOf(";", put.indexOf("repo.writeNote(")));
  assert(call.includes("authorSub: (await identityOf(c)).sub"), "PUT names the verified subject");
  // M9b: no other header may become the author. The only headers PUT reads are the content type and If-Match.
  const headers = [...put.matchAll(/\.header\(\s*"([^"]+)"/gi)].map((m) => m[1].toLowerCase());
  for (const h of headers) assert(["content-type", "if-match"].includes(h), `PUT reads header ${h}, which is not an identity source`);
  assert(put.includes("if (e instanceof repo.StructuredNoteRefused) return c.json({ error: e.message }, e.status);"), "PUT answers 422/503 with the reason");
  assert(put.indexOf("StructuredNoteRefused") < put.indexOf("publicError("), "refusal handled before the generic 400");
});

Deno.test("case 4b: the structured POST route answers the refusal too (F2)", async () => {
  const route = await read("../routes/notes.ts");
  const i = route.indexOf('notes.post("/", async');
  assert(i >= 0, "the POST route exists");
  const post = route.slice(i, route.indexOf("// ── Folder management"));
  assert(post.includes("if (e instanceof repo.StructuredNoteRefused) return c.json({ error: e.message }, e.status);"), "POST answers 422/503 with the reason");
});

Deno.test("case 4c: writeNote hands the real vault, strict row sync and refusal question to the PUT sequence", async () => {
  const repo = await read("../repositories/notes.ts");
  const w = fnBody(repo, "export async function writeNote(");
  assert(w.includes("return await putNote("), "writeNote is putNote");
  for (const d of ["exists: vaultExists", "read: vaultRead", "write: vaultWrite", "del: vaultDelete", "commitPath: vaultCommitPath", "ask: askNoteRefused", "syncRow: syncNoteRow"]) assert(w.includes(d), `writeNote wires ${d}`);
  assert(w.includes("notesRel(notePath), content, ifMatch, opts"), "the opts (with the route's authorSub) are passed through");
});

// Behavioural: the PUT sequence over a recording fake. A disabled guard (the branch never taken, or no author passed) turns these red.
const REL = "notes/nb/n.md";
const BODY = "---\ntitle: T\n---\n\nhello\n";
function fake(over: { refuse?: (sub: string) => boolean | null; files?: Record<string, string> } = {}) {
  const files: Record<string, string> = { ...(over.files ?? {}) };
  const log: string[] = [];
  const asked: string[] = [];
  const strict: boolean[] = [];
  const d = {
    exists: (r: string) => Promise.resolve(r in files),
    read: (r: string) => Promise.resolve(files[r]),
    write: (r: string, c: string) => { files[r] = c; log.push("write"); return Promise.resolve(); },
    del: (r: string) => { delete files[r]; log.push("del"); return Promise.resolve(); },
    commitPath: () => { log.push("commit"); return Promise.resolve(); },
    sha256: (s: string) => Promise.resolve("h:" + s),
    ask: (sub: string) => (_s: string, _t: string, _b: string) => { asked.push(sub); return Promise.resolve(over.refuse ? over.refuse(sub) : false); },
    syncRow: (_r: string, _c: string, sub: string | null | undefined, st: boolean) => { log.push("row:" + sub); strict.push(st); return Promise.resolve(); },
  };
  return { d, files, log, asked, strict };
}

Deno.test("case 6: a PUT naming the writer takes the guarded branch - asked as that writer, before and at the row write, strict row", async () => {
  const f = fake();
  const res = await putNote(f.d, REL, BODY, null, { authorSub: "sub-A" });
  assertEquals(res, { hash: "h:" + BODY });
  assert(f.asked.length >= 2 && f.asked.every((s) => s === "sub-A"), "the writer's own check runs for every view, before the file and again at the row (kills: guarded branch never taken)");
  assertEquals(f.strict, [true], "the row write is strict (kills: non-strict row)");
  assertEquals(f.log, ["write", "row:sub-A"], "file then row, naming the writer");
});

Deno.test("case 7: the PUT's author is exactly the subject given - another name is never substituted", async () => {
  for (const sub of ["sub-A", "sub-B"]) {
    const f = fake();
    await putNote(f.d, REL, "x", null, { authorSub: sub });
    assertEquals(new Set(f.asked), new Set([sub]));
    assert(f.log.includes("row:" + sub), "the row is written naming that subject");
  }
});

Deno.test("case 8: a refused PUT answers the refusal and leaves nothing - a new file is removed, an old clean file is put back", async () => {
  const refuse = (sub: string) => sub === "sub-A";
  const f1 = fake({ refuse });
  let status = 0;
  try { await putNote(f1.d, REL, "secret", null, { authorSub: "sub-A" }); } catch (e) { status = (e as { status: number }).status; }
  assertEquals([status, REL in f1.files, f1.log], [422, false, []], "refused at the pre-check: nothing written");
  const f2 = fake({ refuse: () => f2.log.includes("write"), files: { [REL]: "clean" } }); // refused only at the row write
  status = 0;
  try { await putNote(f2.d, REL, "secret", null, { authorSub: "sub-A" }); } catch (e) { status = (e as { status: number }).status; }
  assertEquals([status, f2.files[REL]], [422, "clean"], "refused at the row write: the old clean file is back");
  assert(!f2.log.some((l) => l.startsWith("row") || l === "commit"), "no row, no commit");
  const f3 = fake({ refuse: () => f3.log.includes("write") });
  try { await putNote(f3.d, REL, "secret", null, { authorSub: "sub-A", commit: true }); } catch { /* refused */ }
  assertEquals([REL in f3.files, f3.log], [false, ["write", "del"]], "a refused new note leaves no file and no git revision");
});

Deno.test("case 9: the commit comes only after the guard; a stale If-Match is a conflict that writes nothing", async () => {
  const f = fake({ files: { [REL]: "old" } });
  const c = await putNote(f.d, REL, "new", "wrong", { authorSub: "sub-A" });
  assertEquals(c, { conflict: true, current: "h:old" });
  assertEquals(f.log, []);
  await putNote(f.d, REL, "new", "h:old", { authorSub: "sub-A", commit: true });
  assertEquals(f.log, ["write", "row:sub-A", "commit"]);
});

Deno.test("case 5: a note with no private sentence still saves - the pure sequence writes the file then the row", async () => {
  const { writeGuardedStructuredNote } = await import("./structured-note-check.ts");
  const log: string[] = [];
  const views = [{ slug: "notes/a", title: "a", body: "fine" }];
  await writeGuardedStructuredNote({
    views, ask: () => Promise.resolve(false), askAtWrite: () => Promise.resolve(false),
    writeFile: () => { log.push("file"); return Promise.resolve(); },
    writeRow: () => { log.push("row"); return Promise.resolve(); },
    undoFile: () => { log.push("undo"); return Promise.resolve(); },
  });
  assertEquals(log, ["file", "row"]);
  log.length = 0;
  let status = 0;
  try {
    await writeGuardedStructuredNote({
      views, ask: () => Promise.resolve(true), askAtWrite: () => Promise.resolve(true),
      writeFile: () => { log.push("file"); return Promise.resolve(); },
      writeRow: () => { log.push("row"); return Promise.resolve(); },
      undoFile: () => { log.push("undo"); return Promise.resolve(); },
    });
  } catch (e) { status = (e as { status: number }).status; }
  assertEquals([status, log], [422, []]);
});
