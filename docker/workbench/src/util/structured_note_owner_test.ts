// deno test src/util/structured_note_owner_test.ts - rw-note-slug-owner: two writers' structured notes with the same
// notebook and title never share a stored path (so the wiki_pages ON CONFLICT (slug) overwrite never fires across
// writers), and the stored path's SHAPE does not depend on whether anyone else holds the name.
import { assert, assertEquals, assertNotEquals } from "jsr:@std/assert@1";
import { structuredNoteFileSlug, structuredNoteStoredSlug } from "./structured-note-check.ts";

// A stand-in for the vault + wiki_pages: one slot per stored slug, written the way syncNoteRow does (upsert by slug).
async function save(store: Map<string, string>, nb: string, titleSlug: string, sub: string, text: string): Promise<string> {
  const slug = await structuredNoteStoredSlug(nb, titleSlug, sub);
  store.set(slug, text);
  return slug;
}

Deno.test("two identities, same notebook and title: both notes survive, two slots", async () => {
  for (const t of ["idea", "nb", "nb-note"]) {
    const s = new Map<string, string>();
    const a = await save(s, "nb", t, "sub-A", "X");
    const b = await save(s, "nb", t, "sub-B", "Y");
    assertNotEquals(a, b);
    assertEquals(s.size, 2);
    assertEquals([s.get(a), s.get(b)], ["X", "Y"]);
  }
});

Deno.test("the same writer saving again replaces only their own note", async () => {
  const s = new Map<string, string>();
  const a = await save(s, "nb", "idea", "sub-A", "X");
  const b = await save(s, "nb", "idea", "sub-B", "Y");
  assertEquals(await save(s, "nb", "idea", "sub-A", "X2"), a);
  assertEquals([s.size, s.get(a), s.get(b)], [2, "X2", "Y"]);
});

Deno.test("no oracle: the stored slug is a function of (notebook, title, writer) alone and has one shape for everyone", async () => {
  const alone = new Map<string, string>();
  const held = new Map<string, string>();
  await save(held, "nb", "idea", "sub-A", "X");
  const p1 = await save(alone, "nb", "idea", "sub-B", "Y");
  const p2 = await save(held, "nb", "idea", "sub-B", "Y");
  assertEquals(p1, p2, "B's path is the same whether or not A holds the name");
  for (const sub of ["sub-A", "sub-B", "", "x".repeat(300)]) {
    assert(/^idea-[0-9a-f]{8}$/.test(await structuredNoteStoredSlug("nb", "idea", sub)), "one shape: <slug>-<8 hex>");
  }
  // the writer's subject itself is not readable from the path
  assert(!(await structuredNoteStoredSlug("nb", "idea", "sub-A")).includes("sub-A"));
});

Deno.test("the hub rule is unchanged: a title equal to the notebook still goes to <nb>-note, then gains the writer tag", async () => {
  assert((await structuredNoteStoredSlug("nb", "nb", "sub-A")).startsWith(`${structuredNoteFileSlug("nb", "nb")}-`));
  assertNotEquals(await structuredNoteStoredSlug("nb", "nb", "sub-A"), "nb");
});

Deno.test("writeStructuredNote builds its path through the owner rule", async () => {
  let repo: string;
  try {
    repo = (await Deno.readTextFile(new URL("../repositories/notes.ts", import.meta.url))).replace(/\r\n/g, "\n");
  } catch {
    return;
  }
  const w = repo.slice(repo.indexOf("export async function writeStructuredNote("));
  const fnBody = w.slice(0, w.indexOf("\n}\n"));
  assert(fnBody.includes("await structuredNoteStoredSlug(nbSlug, slugifyNotebook(input.title) || \"note\", input.authorSub ?? \"\")"));
  assert(fnBody.includes("const rel = `content/notebooks/${nbSlug}/${fileSlug}.md`;"));
});

// rw-note-slug-owner fix round 1 (D3, tester F4): a [[title]] link resolves to the LINKING writer's own tagged note, then to a
// legacy (untagged) note, and never to another writer's tagged note - so link resolution tells a writer nothing about whom else
// holds the name.
import { resolveLinkSlug, writerTag } from "./structured-note-check.ts";

Deno.test("D3: a link resolves exact, then the linker's own tagged note, then a legacy note, else stays raw", async () => {
  const ta = await writerTag("sub-A");
  const tb = await writerTag("sub-B");
  const own = `content/notebooks/nb/idea-${ta}`;
  const theirs = `content/notebooks/nb/idea-${tb}`;
  const legacy = "content/notebooks/nb/idea";
  assertEquals(resolveLinkSlug("idea", [legacy, own], ta), own, "own tagged beats legacy");
  assertEquals(resolveLinkSlug("idea", [legacy], ta), legacy, "no own note: the legacy one");
  assertEquals(resolveLinkSlug("idea", [own], ta), own);
  assertEquals(resolveLinkSlug("idea", [], ta), "idea", "unresolvable stays raw");
  assertEquals(resolveLinkSlug("content/notebooks/nb/idea", [legacy, own], ta), legacy, "an exact slug wins");
  assertEquals(resolveLinkSlug("idea", [own, theirs], tb), theirs, "each writer reaches their own");
});

Deno.test("D3: no oracle - another writer's tagged note never changes what A's link resolves to", async () => {
  const ta = await writerTag("sub-A");
  const tb = await writerTag("sub-B");
  const theirs = `content/notebooks/nb/idea-${tb}`;
  const legacy = "content/notebooks/nb/idea";
  for (const mine of [[], [legacy]]) {
    assertEquals(resolveLinkSlug("idea", [...mine, theirs], ta), resolveLinkSlug("idea", [...mine], ta), "B's note present or absent: same answer for A");
  }
  assertEquals(resolveLinkSlug("idea", [theirs], ta), "idea", "only B holds the name: A's link stays raw, as if nobody held it");
});

Deno.test("D3: the link resolver in notes.ts asks for the linker's tag and takes the pick from resolveLinkSlug", () => {
  const repo = Deno.readTextFileSync(new URL("../repositories/notes.ts", import.meta.url));
  assert(repo.includes("resolveLinkSlug(") && repo.includes("writerTag(") && repo.includes("resolveLinks(rawLinks, authorSub)"), "syncNoteRow passes the writer; the pick is the tested rule");
});

Deno.test("D2: a legacy untagged note is never rewritten by a tagged save (no writer can be proven for it)", () => {
  const repo = Deno.readTextFileSync(new URL("../repositories/notes.ts", import.meta.url));
  const w = repo.slice(repo.indexOf("export async function writeStructuredNote("));
  const fn = w.slice(0, w.indexOf("\n}\n"));
  assert(!/vaultDelete\(\s*`content\/notebooks/.test(fn) && fn.includes("const rel = `content/notebooks/${nbSlug}/${fileSlug}.md`;"), "the only path a save touches is its own tagged one");
});

// R1 (review 1, fix round 2): the hub rule holds on the FINAL stored slug. A notebook named after the writer's own tag
// ("foo-<tag>") with title "foo" used to store at <nb>/<nb> = the notebook's regenerable HUB.
Deno.test("R1: a tagged notebook never gets its hub path, whatever the title (final-slug rule)", async () => {
  for (const sub of ["operator", "sub-A", "service:owui", ""]) {
    const tag = await writerTag(sub);
    for (const [nb, title] of [[`foo-${tag}`, "foo"], [`foo-note-${tag}`, "foo"], [`foo-note-${tag}`, "foo-note"], [`foo-${tag}`, `foo-${tag}`], [tag, ""], [`x-${tag}`, "x"]]) {
      const slug = await structuredNoteStoredSlug(nb, title, sub);
      assertNotEquals(slug, nb, `${nb}/${title} by ${sub} must not be the hub`);
      assert(slug.endsWith(`-${tag}`), "still ends in the writer tag");
    }
  }
});

Deno.test("R1: the final-slug rule leaves every other shape unchanged and stays per writer", async () => {
  const ta = await writerTag("sub-A");
  assertEquals(await structuredNoteStoredSlug("nb", "idea", "sub-A"), `idea-${ta}`);
  assertEquals(await structuredNoteStoredSlug("nb", "nb", "sub-A"), `nb-note-${ta}`);
  const nb = `foo-${ta}`;
  assertNotEquals(await structuredNoteStoredSlug(nb, "foo", "sub-A"), await structuredNoteStoredSlug(nb, "foo", "sub-B"));
  assertEquals(await structuredNoteStoredSlug(nb, "foo", "sub-A"), await structuredNoteStoredSlug(nb, "foo", "sub-A"));
});
