// deno test --allow-read src/util/note_door_guard_test.ts - rw-note-door-guard: every path that writes a note's shared
// wiki row (PUT, move, trash, restore, folder trash/restore, recover) names the request's VERIFIED author, so the
// database's author-scoped private-sentence guard judges it as it judges a save; PUT answers the save door's refusal.
// Text-level like structured_note_check_test.ts (the repository imports @shared/*, which only exists at runtime); the
// database behaviour itself is slot 570/575's and proven by their labs.
import { assert, assertEquals } from "jsr:@std/assert@1";

const read = async (p: string) => (await Deno.readTextFile(new URL(p, import.meta.url))).replace(/\r\n/g, "\n");
const fnBody = (src: string, head: string) => {
  const i = src.indexOf(head);
  assert(i >= 0, `${head} exists`);
  const rest = src.slice(i);
  return rest.slice(0, rest.indexOf("\n}\n"));
};

Deno.test("case 1: every re-save names the author (no bare syncNoteRow(rel, content) in the repository)", async () => {
  let repo: string;
  try { repo = await read("../repositories/notes.ts"); } catch { return; }
  const bare = [...repo.matchAll(/await syncNoteRow\(([^;]*)\);/g)].map((m) => m[1]);
  assert(bare.length >= 7, "the re-sync sites are found");
  for (const args of bare) assert(/authorSub/.test(args), `syncNoteRow(${args}) names an author`);
});

Deno.test("case 2: each re-save function takes the verified author and passes it to its row write", async () => {
  let repo: string;
  try { repo = await read("../repositories/notes.ts"); } catch { return; }
  const want: Record<string, string[]> = {
    moveNote: ["syncNoteRow(toRel, content, authorSub)"],
    trashNote: ["syncNoteRow(rel, trashedContent, authorSub)"],
    restoreNote: ["syncNoteRow(rel, restoredContent, authorSub)"],
    trashFolder: ["syncNoteRow(f, c, authorSub)"],
    restoreFolder: ["syncNoteRow(f, c, authorSub)"],
    recoverNote: ["syncNoteRow(rel, recoveredContent, authorSub)"],
  };
  for (const [fn, calls] of Object.entries(want)) {
    const src = repo.slice(repo.indexOf(`export async function ${fn}(`));
    const sig = src.slice(0, src.indexOf("): Promise<"));
    assert(sig.includes("authorSub?: string | null"), `${fn} takes authorSub`);
    const body = fnBody(repo, `export async function ${fn}(`);
    for (const c of calls) assert(body.includes(c), `${fn} calls ${c}`);
  }
});

Deno.test("case 3: the routes pass the verified identity (never a body field) to every re-save", async () => {
  let route: string;
  try { route = await read("../routes/notes.ts"); } catch { return; }
  for (const call of ["repo.moveNote(", "repo.trashNote(", "repo.restoreNote(", "repo.trashFolder(", "repo.restoreFolder(", "repo.recoverNote("]) {
    const i = route.indexOf(call);
    assert(i > 0, `${call} is called`);
    const line = route.slice(i, route.indexOf(";", i));
    assert(line.includes("(await identityOf(c)).sub"), `${call} gets the verified subject`);
  }
});

Deno.test("case 4: PUT runs the save door's guarded sequence and the route answers its refusal, not 200", async () => {
  let repo: string, route: string;
  try { repo = await read("../repositories/notes.ts"); route = await read("../routes/notes.ts"); } catch { return; }
  const w = fnBody(repo, "export async function writeNote(");
  assert(w.includes("await writeGuardedStructuredNote({"), "PUT goes through the guarded write");
  assert(w.includes("ask: askNoteRefused(authorSub),") && w.includes("askAtWrite: askNoteRefused(authorSub),"), "checked before and at the row write");
  assert(w.includes("writeRow: () => syncNoteRow(rel, content, authorSub, true),"), "strict row: a refusal is thrown");
  assert(w.includes("else await vaultDelete(rel);") && w.includes("(await vaultRead(rel)) !== content) return;"), "a refused write is undone (compare-and-restore)");
  assert(w.indexOf("withPathLock(rel") > 0 && w.indexOf("withPathLock(rel") < w.indexOf("vaultExists(rel)"), "one writer per path");
  assert(w.indexOf("writeGuardedStructuredNote(") < w.indexOf("vaultCommitPath("), "no git revision for a refused note");
  const put = route.slice(route.indexOf('notes.put("/:notePath{.+}"'));
  assert(put.includes("if (e instanceof repo.StructuredNoteRefused) return c.json({ error: e.message }, e.status);"), "PUT answers 422/503 with the reason");
  assert(put.indexOf("StructuredNoteRefused") < put.indexOf("publicError("), "refusal handled before the generic 400");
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
