// deno test src/util/structured_note_owner_test.ts - rw-note-slug-owner: two writers' structured notes with the same
// notebook and title never share a stored path (so the wiki_pages ON CONFLICT (slug) overwrite never fires across
// writers), and the stored path's SHAPE does not depend on whether anyone else holds the name.
import { assert, assertEquals, assertNotEquals } from "jsr:@std/assert@1";
import { NOTE_OWNER_KEY_MISSING, StructuredNoteRefused, structuredNoteFileSlug, structuredNoteStoredSlug } from "./structured-note-check.ts";
// D-TAG (c): a FIXED TEST key (never a real one); the tag is HMAC(key, sub + NUL + base)
const KEY = "test-note-owner-key-not-a-secret";

// A stand-in for the vault + wiki_pages: one slot per stored slug, written the way syncNoteRow does (upsert by slug).
async function save(store: Map<string, string>, nb: string, titleSlug: string, sub: string, text: string): Promise<string> {
  const slug = await structuredNoteStoredSlug(nb, titleSlug, sub, KEY);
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
    assert(/^idea-[0-9a-f]{8}$/.test(await structuredNoteStoredSlug("nb", "idea", sub, KEY)), "one shape: <slug>-<8 hex>");
  }
  // the writer's subject itself is not readable from the path
  assert(!(await structuredNoteStoredSlug("nb", "idea", "sub-A", KEY)).includes("sub-A"));
});

Deno.test("the hub rule is unchanged: a title equal to the notebook still goes to <nb>-note, then gains the writer tag", async () => {
  assert((await structuredNoteStoredSlug("nb", "nb", "sub-A", KEY)).startsWith(`${structuredNoteFileSlug("nb", "nb")}-`));
  assertNotEquals(await structuredNoteStoredSlug("nb", "nb", "sub-A", KEY), "nb");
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
  assert(fnBody.includes("await structuredNoteStoredSlug(nbSlug, slugifyNotebook(input.title) || \"note\", input.authorSub ?? \"\", config.noteOwnerKey)"));
  assert(fnBody.includes("const rel = `content/notebooks/${nbSlug}/${fileSlug}.md`;"));
});

// rw-note-slug-owner fix round 1 (D3, tester F4): a [[title]] link resolves to the LINKING writer's own tagged note, then to a
// legacy (untagged) note, and never to another writer's tagged note - so link resolution tells a writer nothing about whom else
// holds the name.
import { ownTaggedSlugs, resolveLinkSlug, writerTag } from "./structured-note-check.ts";

const own = (sub: string, raw: string, slugs: string[]) => ownTaggedSlugs(sub, raw, slugs, KEY);

Deno.test("D3: a link resolves exact, then the linker's own tagged note, then a legacy note, else stays raw", async () => {
  const ta = await writerTag("sub-A", "nb", "idea", KEY);
  const tb = await writerTag("sub-B", "nb", "idea", KEY);
  const mine = `content/notebooks/nb/idea-${ta}`;
  const theirs = `content/notebooks/nb/idea-${tb}`;
  const legacy = "content/notebooks/nb/idea";
  assertEquals(resolveLinkSlug("idea", [legacy, mine], await own("sub-A", "idea", [legacy, mine])), mine, "own tagged beats legacy");
  assertEquals(resolveLinkSlug("idea", [legacy], await own("sub-A", "idea", [legacy])), legacy, "no own note: the legacy one");
  assertEquals(resolveLinkSlug("idea", [mine], await own("sub-A", "idea", [mine])), mine);
  assertEquals(resolveLinkSlug("idea", [], await own("sub-A", "idea", [])), "idea", "unresolvable stays raw");
  assertEquals(resolveLinkSlug("content/notebooks/nb/idea", [legacy, mine], await own("sub-A", "content/notebooks/nb/idea", [legacy, mine])), legacy, "an exact slug wins");
  assertEquals(resolveLinkSlug("idea", [mine, theirs], await own("sub-B", "idea", [mine, theirs])), theirs, "each writer reaches their own");
});

Deno.test("D3: no oracle - another writer's tagged note never changes what A's link resolves to", async () => {
  const tb = await writerTag("sub-B", "nb", "idea", KEY);
  const theirs = `content/notebooks/nb/idea-${tb}`;
  const legacy = "content/notebooks/nb/idea";
  for (const mine of [[], [legacy]]) {
    assertEquals(resolveLinkSlug("idea", [...mine, theirs], await own("sub-A", "idea", [...mine, theirs])), resolveLinkSlug("idea", [...mine], await own("sub-A", "idea", [...mine])), "B's note present or absent: same answer for A");
  }
  assertEquals(resolveLinkSlug("idea", [theirs], await own("sub-A", "idea", [theirs])), "idea", "only B holds the name: A's link stays raw, as if nobody held it");
});

// F-T4: each link is checked against the suffix of the candidate's OWN notebook.
Deno.test("F-T4: a link reaches the writer's own note in whichever notebook holds it, and never another writer's note there", async () => {
  const mk = async (sub: string, nb: string) => `content/notebooks/${nb}/idea-${await writerTag(sub, nb, "idea", KEY)}`;
  const aHealth = await mk("sub-A", "health"), aFin = await mk("sub-A", "finances");
  const bHealth = await mk("sub-B", "health"), bFin = await mk("sub-B", "finances");
  assert(!aHealth.endsWith(aFin.slice(-8)), "the two own notes carry different tags");
  const all = [aHealth, aFin, bHealth, bFin];
  assertEquals([...(await own("sub-A", "idea", all))].sort(), [aHealth, aFin].sort(), "both of A's, neither of B's");
  assertEquals([...(await own("sub-B", "idea", all))].sort(), [bHealth, bFin].sort());
  // a tag minted for another notebook does not match: A's finances tag on a health path is not A's note
  const crossed = `content/notebooks/health/idea-${aFin.slice(-8)}`;
  assertEquals((await own("sub-A", "idea", [crossed])).size, 0);
  assertEquals((await own("sub-A", "idea", [aHealth, "idea-aaaaaaaa", "notes/x/idea-" + aHealth.slice(-8)])).size, 1, "a slug outside content/notebooks never counts");
  assertEquals((await own(null as unknown as string, "idea", all)).size, 0, "no writer: none own");
  assertEquals((await ownTaggedSlugs("sub-A", "idea", all, "")).size, 0, "no key: none own");
});

Deno.test("D3: the link resolver in notes.ts asks for the linker's tag and takes the pick from resolveLinkSlug", () => {
  const repo = Deno.readTextFileSync(new URL("../repositories/notes.ts", import.meta.url));
  assert(repo.includes("resolveLinkSlug(") && repo.includes("ownTaggedSlugs(") && repo.includes("resolveLinks(rawLinks, authorSub)"), "syncNoteRow passes the writer; the pick is the tested rule");
});

Deno.test("D2: a legacy untagged note is never rewritten by a tagged save (no writer can be proven for it)", () => {
  const repo = Deno.readTextFileSync(new URL("../repositories/notes.ts", import.meta.url));
  const w = repo.slice(repo.indexOf("export async function writeStructuredNote("));
  const fn = w.slice(0, w.indexOf("\n}\n"));
  assert(!/vaultDelete\(\s*`content\/notebooks/.test(fn) && fn.includes("const rel = `content/notebooks/${nbSlug}/${fileSlug}.md`;"), "the only path a save touches is its own tagged one");
});

// R1 (review 1, fix round 2): the hub rule holds on the FINAL stored slug. Since F-T4 the tag also depends on the notebook, so a
// notebook "foo-<tag>" whose own tag is <tag> is a fixed point (about 1 in 2^32) that cannot be constructed; the guard loop is
// kept, and these cases pin what can be shown: no stored slug is the notebook's slug, and every one ends in the tag for its
// notebook and FINAL base.
Deno.test("R1: no stored slug is the notebook's hub path, and each ends in the writer's tag for its notebook and final base", async () => {
  for (const sub of ["operator", "sub-A", "service:owui", ""]) {
    for (const [nb, title] of [["foo", "foo"], ["foo-note", "foo-note"], ["foo", "foo-note"], ["x", "x"], ["foo", "bar"]]) {
      const slug = await structuredNoteStoredSlug(nb, title, sub, KEY);
      assertNotEquals(slug, nb, `${nb}/${title} by ${sub} must not be the hub`);
      const m = /^(.*)-([0-9a-f]{8})$/.exec(slug)!;
      assertEquals(m[2], await writerTag(sub, nb, m[1], KEY), "tag = this writer, this notebook, the final base");
    }
  }
});

Deno.test("R1: the final-slug rule leaves every other shape unchanged and stays per writer", async () => {
  const ta = await writerTag("sub-A", "nb", "idea", KEY);
  assertEquals(await structuredNoteStoredSlug("nb", "idea", "sub-A", KEY), `idea-${ta}`);
  assertEquals(await structuredNoteStoredSlug("nb", "nb", "sub-A", KEY), `nb-note-${await writerTag("sub-A", "nb", "nb-note", KEY)}`);
  assertNotEquals(await structuredNoteStoredSlug("nb", "foo", "sub-A", KEY), await structuredNoteStoredSlug("nb", "foo", "sub-B", KEY));
  assertEquals(await structuredNoteStoredSlug("nb", "foo", "sub-A", KEY), await structuredNoteStoredSlug("nb", "foo", "sub-A", KEY));
});

// D-TAG (c) + F-T4 (operator 2026-11-29): tag = HMAC-SHA256(NOTE_OWNER_KEY, sub + NUL + notebook + NUL + base), first 8 hex.
Deno.test("D-TAG c: stable - the same writer, base and key always give the same tag; it is 8 hex", async () => {
  const a = await writerTag("sub-A", "nb", "idea", KEY);
  assertEquals(await writerTag("sub-A", "nb", "idea", KEY), a);
  assert(/^[0-9a-f]{8}$/.test(a));
  // an independent computation of the stated formula (HMAC-SHA256, key, sub NUL notebook NUL base) matches
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(KEY), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode("sub-A\u0000nb\u0000idea")));
  assertEquals(a, [...mac.slice(0, 4)].map((b) => b.toString(16).padStart(2, "0")).join(""));
});

Deno.test("D-TAG c: no grouping - one writer's notes under different titles carry unrelated tags; two writers differ too", async () => {
  const titles = ["alpha", "beta", "gamma", "delta", "idea", "plan", "log", "todo"];
  const tags = new Set<string>();
  for (const t of titles) tags.add(await writerTag("sub-A", "nb", t, KEY));
  assertEquals(tags.size, titles.length, "every title gets its own tag for one writer (a shared suffix would group them)");
  for (const t of titles) assertNotEquals(await writerTag("sub-A", "nb", t, KEY), await writerTag("sub-B", "nb", t, KEY));
});

Deno.test("D-TAG c: no confirmation - a known subject's tag cannot be computed without the key (the old unkeyed sha256 does not match, nor another key)", async () => {
  const sha = async (x: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(x))).slice(0, 4)].map((b) => b.toString(16).padStart(2, "0")).join("");
  for (const sub of ["operator", "service:owui"]) {
    const real = await writerTag(sub, "nb", "idea", KEY);
    for (const guess of [await sha(`note-owner:${sub}`), await sha(sub), await sha(`${sub}\0idea`), await writerTag(sub, "nb", "idea", "another-key")]
      ) assertNotEquals(guess, real);
  }
});

Deno.test("D-TAG c: a missing or empty key REFUSES (503, names the variable); never an unkeyed fallback", async () => {
  for (const key of ["", undefined as unknown as string, null as unknown as string]) {
    for (const call of [() => writerTag("sub-A", "nb", "idea", key), () => structuredNoteStoredSlug("nb", "idea", "sub-A", key)]) {
      let err: unknown;
      try { await call(); } catch (e) { err = e; }
      assert(err instanceof StructuredNoteRefused && err.status === 503 && err.message === NOTE_OWNER_KEY_MISSING && err.message.includes("NOTE_OWNER_KEY"));
    }
  }
});

Deno.test("D-TAG c: the config reads the dedicated NOTE_OWNER_KEY (not WORKBENCH_KEY) and the link resolver tags per link", () => {
  const cfg = Deno.readTextFileSync(new URL("../config.ts", import.meta.url));
  assert(/noteOwnerKey:[^\n]*NOTE_OWNER_KEY/.test(cfg) && !/noteOwnerKey:[^\n]*WORKBENCH_KEY/.test(cfg));
  const repo = Deno.readTextFileSync(new URL("../repositories/notes.ts", import.meta.url));
  assert(repo.includes("ownTaggedSlugs(authorSub, r, slugs, key)") && repo.includes("resolveLinkSlug(r, slugs,"));
});

// F-T4 option A (operator 2026-11-29): the notebook is in the tag. One writer, one title, two notebooks: two different suffixes,
// so a reader of the shared index cannot link the two notes to one person.
Deno.test("F-T4: the same writer and title in two notebooks get different suffixes (red before the notebook entered the tag)", async () => {
  const a = await structuredNoteStoredSlug("health", "summary", "sub-A", KEY);
  const b = await structuredNoteStoredSlug("finances", "summary", "sub-A", KEY);
  assertNotEquals(a.slice(-8), b.slice(-8), "same writer + same title in two notebooks: the tag differs");
  assertEquals(await structuredNoteStoredSlug("health", "summary", "sub-A", KEY), a, "still stable for the same notebook (a re-save replaces)");
});
