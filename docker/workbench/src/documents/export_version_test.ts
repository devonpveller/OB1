// deno test -A src/documents/export_version_test.ts - rwr-doc-details-export: the export reads a document AT A VERSION and never writes.
// A REAL git vault in a temp directory, an in-memory stand-in for the listing tables. What it pins:
//   X1 no `version`, saved text that is not yet a version: it is exported as it is, the run records NO version, and git has NO new commit
//      (a GET never writes: the browser door skips its Origin check for GET on that premise)
//   X2 no `version`, nothing pending: the newest version is recorded
//   X3 `version=N` reads that version's own text (never the file) and records N; a version that is not there is null
//   X4 another person's document, a missing one: null (the route's one 404)
import { assert, assertEquals } from "jsr:@std/assert@1";

const vault = await Deno.makeTempDir({ prefix: "expver-vault-" });
Deno.env.set("WIKI_GIT_DIR", vault);
const git = async (...a: string[]) => {
  const r = await new Deno.Command("git", { args: ["-C", vault, ...a], stdout: "piped", stderr: "piped" }).output();
  if (!r.success) throw new Error(new TextDecoder().decode(r.stderr));
  return new TextDecoder().decode(r.stdout);
};
await git("init", "-q");
await git("config", "user.email", "t@lab.local");
await git("config", "user.name", "lab");
const { docVersionWiring } = await import("./export_version.ts");
const vlt = await import("../util/vault.ts");

const A = { sub: "user-a", actor: "user-a", name: "Alice", key: "user-a" };
const B = { sub: "user-b", actor: "user-b", name: "Bob", key: "user-b" };
// deno-lint-ignore no-explicit-any
const db: any = { query: () => Promise.resolve([]), tx: (fn: (d: unknown) => unknown) => fn(db) };
const wiring = (who: typeof A) => docVersionWiring({ db, reg: {} as never }, (md) => Promise.resolve(md), () => Promise.resolve(who as never));
// deno-lint-ignore no-explicit-any
const ctx: any = {};
const REL = "documents/user-a/paper.md";
const commits = async () => (await git("rev-list", "--count", "HEAD")).trim();
const commit = async (text: string, msg: string) => {
  await vlt.vaultWrite(REL, text);
  await vlt.vaultCommitPath(REL, msg, "Alice");
};
await commit("first text\n", "documents: create paper");
await commit("second text\n", "documents: edit paper");

Deno.test("X2: no version, nothing pending: the document as it stands, recorded as the newest version", async () => {
  const r = await wiring(A).resolve(ctx, REL, null);
  assertEquals(r?.md, "second text\n");
  assertEquals(r?.at?.version, 2);
});

Deno.test("X3: version=N is that version's own text and number, whatever the file holds now; a version that is not there is null", async () => {
  const r = await wiring(A).resolve(ctx, REL, 1);
  assertEquals([r?.md, r?.at?.version], ["first text\n", 1]);
  assertEquals(await wiring(A).resolve(ctx, REL, 9), null);
});

Deno.test("X1: saved but not yet a version: exported as it is, NO version recorded, and NO commit is made", async () => {
  await vlt.vaultWrite(REL, "pending text, saved by the editor but not committed\n");
  const before = await commits();
  const r = await wiring(A).resolve(ctx, REL, null);
  assertEquals(r?.md, "pending text, saved by the editor but not committed\n");
  assertEquals(r?.at, null, "no version is recorded for text that is not one");
  assertEquals(await commits(), before, "a GET never writes: git has no new commit");
  assertEquals((await git("status", "--porcelain")).includes("paper.md"), true, "the pending text is still only a file");
  // an explicit past version is still its own text
  assertEquals((await wiring(A).resolve(ctx, REL, 2))?.md, "second text\n");
  assertEquals(await commits(), before);
});

Deno.test("X4: another person's document and a missing one answer null", async () => {
  assertEquals(await wiring(B).resolve(ctx, REL, null), null);
  assertEquals(await wiring(B).resolve(ctx, REL, 1), null);
  assertEquals(await wiring(A).resolve(ctx, "documents/user-a/nothing.md", null), null);
  assert(true);
});
