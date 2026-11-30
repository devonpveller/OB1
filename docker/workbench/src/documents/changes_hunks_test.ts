// deno test -A src/documents/changes_hunks_test.ts - rwr-doc-changes-api: the hunk splitter and the part locator, PURE (no DB,
// no vault). The property tests are the plan's requirement for the HIGH-risk piece: for thousands of random document pairs,
// applying every part reproduces the proposed text, no two parts overlap, no part is empty and the split is deterministic; and a
// merge of a subset into a text that has moved on never writes a part it cannot place with certainty.
import { assert, assertEquals } from "jsr:@std/assert@1";
import { applyAll, applyParts, collide, disjoint, type Hunk, locate, placesOf, splitHunks, toLines } from "./changes_hunks.ts";

// a small deterministic PRNG so a failure names its seed
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const WORDS = ["alpha", "beta", "gamma", "", "delta", "  ", "epsilon", "zeta", "eta", "theta", "# head", "- item", "iota"];
function randomText(r: () => number, lines: number, eol: boolean): string {
  const out: string[] = [];
  for (let i = 0; i < lines; i++) out.push(WORDS[Math.floor(r() * WORDS.length)] + (r() < 0.2 ? ` ${Math.floor(r() * 4)}` : ""));
  return out.join("\n") + (eol && out.length ? "\n" : "");
}
function mutate(r: () => number, text: string): string {
  const lines = toLines(text);
  const edits = Math.floor(r() * 6);
  for (let e = 0; e < edits; e++) {
    const k = r();
    const at = Math.floor(r() * (lines.length + 1));
    if (k < 0.34 && lines.length) lines.splice(Math.min(at, lines.length - 1), 1 + Math.floor(r() * 2));
    else if (k < 0.67) lines.splice(at, 0, `new ${Math.floor(r() * 50)}\n`, ...(r() < 0.3 ? [`more ${Math.floor(r() * 9)}\n`] : []));
    else if (lines.length) lines[Math.min(at, lines.length - 1)] = `changed ${Math.floor(r() * 50)}\n`;
  }
  return lines.join("");
}

Deno.test("toLines keeps terminators and rejoins exactly", () => {
  for (const t of ["", "a", "a\n", "a\nb", "a\nb\n", "\n", "\n\n", "a\r\nb\r\n"]) assertEquals(toLines(t).join(""), t);
  assertEquals(toLines("a\nb"), ["a\n", "b"]);
  assertEquals(toLines(""), []);
});

Deno.test("PROPERTY: applying every part reproduces the proposed text; parts are disjoint, non-empty and deterministic (4000 pairs)", () => {
  for (let seed = 1; seed <= 4000; seed++) {
    const r = rng(seed);
    const base = randomText(r, Math.floor(r() * 30), r() < 0.7);
    const proposed = r() < 0.1 ? randomText(r, Math.floor(r() * 30), r() < 0.7) : mutate(r, base);
    const hunks = splitHunks(base, proposed);
    const why = `seed ${seed}`;
    assertEquals(applyAll(base, hunks), proposed, `${why}: all parts reproduce the proposed text`);
    assert(disjoint(hunks), `${why}: no two parts overlap`);
    for (const h of hunks) assert(h.old.length + h.neu.length > 0, `${why}: a part is empty`);
    assertEquals(hunks.map((h) => h.idx), hunks.map((_, i) => i), `${why}: idx is 0..n-1 in order`);
    assertEquals(splitHunks(base, proposed), hunks, `${why}: deterministic`);
    if (base === proposed) assertEquals(hunks.length, 0, `${why}: identical texts have no parts`);
    else assert(hunks.length > 0, `${why}: different texts have parts`);
    // parts are in base order and carry the base's own context
    const bl = toLines(base);
    for (const h of hunks) {
      assertEquals(bl.slice(h.start, h.start + h.old.length), h.old, `${why}: old lines are the base's`);
      assertEquals(h.before, bl.slice(Math.max(0, h.start - 3), h.start), `${why}: context before`);
      assertEquals(h.after, bl.slice(h.start + h.old.length, h.start + h.old.length + 3), `${why}: context after`);
    }
  }
});

Deno.test("PROPERTY: with the text unchanged, any subset of parts applies exactly (the others left as in the base)", () => {
  for (let seed = 1; seed <= 1500; seed++) {
    const r = rng(seed * 7919);
    const base = randomText(r, 4 + Math.floor(r() * 25), true);
    const proposed = mutate(r, base);
    const hunks = splitHunks(base, proposed);
    if (!hunks.length) continue;
    const chosen = hunks.filter(() => r() < 0.5);
    const out = applyParts(base, true, chosen);
    assertEquals(out.unfit, [], `seed ${seed}: nothing unfit against the same text`);
    // oracle: apply the chosen parts by index arithmetic on the base lines
    assertEquals(out.text, applyAll(base, chosen), `seed ${seed}: the subset`);
    // all parts = the proposed text; no parts = the base
    assertEquals(applyParts(base, true, hunks).text, proposed);
    assertEquals(applyParts(base, true, []).text, base);
  }
});

Deno.test("a rewritten paragraph (one blank line between its groups) is one part; two blank lines separate", () => {
  const base = "intro\n\npara one\nsecond line\n\ntail\n";
  const one = splitHunks(base, "intro\n\nPARA ONE\n\nnew second\n\ntail\n");
  assertEquals(one.length, 1);
  const two = splitHunks("a\n\n\nb\n", "A\n\n\nB\n");
  assertEquals(two.length, 2);
});

Deno.test("the whole-middle fallback above the cell cap is still exact and disjoint", () => {
  const big = Array.from({ length: 2500 }, (_, i) => `line ${i}\n`).join("");
  const prop = Array.from({ length: 2500 }, (_, i) => (i % 2 ? `edited ${i}\n` : `line ${i}\n`)).join("");
  const h = splitHunks(big, prop);
  assertEquals(applyAll(big, h), prop);
  assert(disjoint(h));
});

// ── locating in a text that has moved on ─────────────────────────────────────────────────────
const doc = (...l: string[]) => l.map((x) => x + "\n").join("");
const BASE = doc("# Title", "", "one", "two", "three", "", "four", "five", "six", "", "seven", "eight", "nine", "ten");

Deno.test("3 parts: the accepted 2 are written exactly, the rejected one is not (acceptance 1)", () => {
  const proposed = doc("# Title", "", "ONE", "two", "three", "", "four", "FIVE", "six", "", "seven", "eight", "nine", "ten", "eleven");
  const h = splitHunks(BASE, proposed);
  assertEquals(h.length, 3);
  const r = applyParts(BASE, true, [h[0], h[2]]);
  assertEquals(r.text, doc("# Title", "", "ONE", "two", "three", "", "four", "five", "six", "", "seven", "eight", "nine", "ten", "eleven"));
  assertEquals(r.applied, [0, 2]);
});

Deno.test("text moved on: a part whose lines were edited does not fit and is flagged, never force-applied (acceptance 2)", () => {
  const proposed = doc("# Title", "", "one", "TWO", "three", "", "four", "FIVE", "six", "", "seven", "eight", "nine", "ten");
  const h = splitHunks(BASE, proposed);
  assertEquals(h.length, 2);
  // v15: someone edited "two" meanwhile, and left the second part's place alone
  const v15 = doc("# Title", "", "one", "two EDITED", "three", "", "four", "five", "six", "", "seven", "eight", "nine", "ten");
  const r = applyParts(v15, false, h);
  assertEquals(r.unfit, [0]);
  assertEquals(r.applied, [1]);
  assert(r.text.includes("two EDITED"), "the edited line is untouched");
  assert(!r.text.includes("TWO"), "the part that does not fit is NOT written");
  assert(r.text.includes("FIVE"), "the part that fits is written");
});

Deno.test("text moved on: a part that fits is written where its lines now are (lines added above it)", () => {
  const proposed = doc("# Title", "", "one", "two", "three", "", "four", "FIVE", "six", "", "seven", "eight", "nine", "ten");
  const [h] = splitHunks(BASE, proposed);
  const moved = doc("added a", "added b", "added c", ...BASE.split("\n").slice(0, -1));
  const r = applyParts(moved, false, [h]);
  assertEquals(r.unfit, []);
  assertEquals(r.text, moved.replace("five\n", "FIVE\n"));
});

Deno.test("a repeated line is not guessed: two places match, the context picks one only when it can", () => {
  const base = doc("x", "dup", "y", "p", "q", "r", "dup", "z");
  const [h] = splitHunks(base, doc("x", "dup", "y", "p", "q", "r", "DUP", "z"));
  assertEquals(h.old, ["dup\n"]);
  // changed so that BOTH occurrences have changed surroundings: ambiguous, flagged
  const cur = doc("x2", "dup", "y2", "p", "q", "r2", "dup", "z2");
  assertEquals(applyParts(cur, false, [h]).unfit, [0]);
  // the saved context still singles out the second occurrence: fits there
  const cur2 = doc("x2", "dup", "y2", "p", "q", "r", "dup", "z");
  const r = applyParts(cur2, false, [h]);
  assertEquals(r.unfit, []);
  assertEquals(r.text, doc("x2", "dup", "y2", "p", "q", "r", "DUP", "z"));
});

Deno.test("a unique match whose surroundings changed on BOTH sides is not the same place", () => {
  const base = doc("a", "b", "c", "TARGET", "d", "e", "f");
  const [h] = splitHunks(base, doc("a", "b", "c", "NEW", "d", "e", "f"));
  assertEquals(applyParts(doc("A", "B", "C", "TARGET", "D", "E", "F"), false, [h]).unfit, [0]);
  // one side still there: fits
  assertEquals(applyParts(doc("A", "B", "C", "TARGET", "d", "e", "f"), false, [h]).unfit, []);
});

Deno.test("an insertion needs BOTH sides of its context in one place", () => {
  const base = doc("a", "b", "c", "d", "e", "f", "g", "h");
  const [h] = splitHunks(base, doc("a", "b", "c", "d", "NEW", "e", "f", "g", "h"));
  assertEquals(h.old, []);
  assertEquals(applyParts(doc("zz", ...["a", "b", "c", "d", "e", "f", "g", "h"]), false, [h]).text, doc("zz", "a", "b", "c", "d", "NEW", "e", "f", "g", "h"));
  assertEquals(applyParts(doc("a", "b", "c", "d", "CHANGED", "f", "g", "h"), false, [h]).unfit, [0]);
});

Deno.test("an insertion at the very start or end only fits at the start or end", () => {
  const base = doc("a", "b", "c", "d");
  const [first] = splitHunks(base, doc("TOP", "a", "b", "c", "d"));
  assertEquals(first.before, []);
  assertEquals(applyParts(doc("a", "b", "c", "d", "tail"), false, [first]).text, doc("TOP", "a", "b", "c", "d", "tail"));
  assertEquals(applyParts(doc("pre", "a", "b", "c", "d"), false, [first]).unfit, [0]);
  const [last] = splitHunks(base, doc("a", "b", "c", "d", "END"));
  assertEquals(applyParts(doc("head", "a", "b", "c", "d"), false, [last]).text, doc("head", "a", "b", "c", "d", "END"));
  assertEquals(applyParts(doc("a", "b", "c", "d", "later"), false, [last]).unfit, [0]);
});

Deno.test("two chosen parts that would touch the same place are both not written twice: the later one is flagged", () => {
  const h1: Hunk = { idx: 0, start: 1, old: ["b\n"], neu: ["B\n"], before: ["a\n"], after: ["c\n"] };
  const h2: Hunk = { idx: 1, start: 1, old: ["b\n"], neu: ["BB\n"], before: ["a\n"], after: ["c\n"] };
  const r = applyParts(doc("a", "b", "c"), false, [h1, h2]);
  assertEquals(r.applied, [0]);
  assertEquals(r.unfit, [1]);
  assertEquals(r.text, doc("a", "B", "c"));
});

Deno.test("collide: overlap, an insertion inside or at another's lines, touching ends are fine", () => {
  assert(collide({ start: 2, end: 5 }, { start: 4, end: 6 }));
  assert(!collide({ start: 2, end: 4 }, { start: 4, end: 6 }));
  assert(collide({ start: 3, end: 3 }, { start: 2, end: 5 }));
  assert(collide({ start: 3, end: 3 }, { start: 3, end: 3 }));
  assert(!collide({ start: 5, end: 5 }, { start: 2, end: 5 }));
  assert(!collide({ start: 2, end: 2 }, { start: 2, end: 2 }) === false);
});

Deno.test("placesOf gives every part's place, null for one that does not fit", () => {
  const [h] = splitHunks(BASE, BASE.replace("five\n", "FIVE\n"));
  assertEquals(placesOf(BASE, true, [h]).get(0), { start: 7, end: 8 });
  assertEquals(placesOf(BASE.replace("five\n", "5\n"), false, [h]).get(0), null);
  assertEquals(locate(toLines(BASE), h, true), { start: 7, end: 8 });
});

Deno.test("PROPERTY: against a text that moved on, a written part is always where its own lines are and the unfit are never written", () => {
  for (let seed = 1; seed <= 1500; seed++) {
    const r = rng(seed * 104729);
    const base = randomText(r, 6 + Math.floor(r() * 25), true);
    const hunks = splitHunks(base, mutate(r, base));
    if (!hunks.length) continue;
    const moved = mutate(r, base);
    const out = applyParts(moved, moved === base, hunks);
    // every applied part's new lines are in the result; every unfit part is not forced: removing the applied parts' effect
    // cannot be checked alone, so check the invariants that make force-applying visible
    assertEquals(out.applied.length + out.unfit.length, hunks.length, `seed ${seed}: each part is applied or flagged`);
    for (const i of out.applied) assert(out.text.includes(hunks[i].neu.join("")), `seed ${seed}: applied part ${i} is in the text`);
    if (moved === base) assertEquals(out.text, applyAll(base, hunks));
  }
});
