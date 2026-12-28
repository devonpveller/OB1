// deno test --allow-read src/contracts/claim_read_test.ts - no database (rw-claim-read): the quote of a claim in a source.
import { assert, assertEquals } from "jsr:@std/assert@1";
import { placeClaim, quoteFor, QUOTE_MAX } from "./logic/source_reader.ts";

const one = (content: string) => [{ idx: 7, content }];

Deno.test("exact only for a word-for-word match: not inside a word or a number", () => {
  const cases: [string, string, boolean][] = [
    ["rates rose 5", "Rates rose 5.", true],
    ["rates rose 5", "RATES  rose\n5, they said.", true],
    ["rates rose 5", "Rates rose 50.", false],
    ["rates rose 5", "Rates rose 5.5 points.", false],
    ["rates rose 5", "Rates rose 5,000 points.", false],
    ["rates rose 5", "Rates rose 5% this year.", false],
    ["5 degrees", "It fell to -5 degrees.", false],
    ["5 degrees", "It costs $5 degrees.", false],
    ["toxic waste", "non-toxic waste", false],
    ["toxic waste", "nontoxic waste", false],
    ["seals the pipe", "seals the pipes", false],
    ["we can", "we can't", false],
    ["rose 5", "It rose 50. Later it rose 5.", true],
  ];
  for (const [claim, text, exact] of cases) {
    const q = quoteFor(claim, one(text));
    assert(q, `${claim} / ${text}`);
    assertEquals(q.exact, exact, `${claim} / ${text}: ${q.text}`);
    assertEquals(q.passage, 7);
  }
});

Deno.test("the passage is the chunk placeClaim says, and null where it says nothing", () => {
  const chunks = [{ idx: 0, content: "Nothing." }, { idx: 1, content: "The harbour was dredged in the second spring." }];
  const claim = "The harbour is dredged every second spring";
  assertEquals(quoteFor(claim, chunks)?.passage, placeClaim(claim, chunks)?.idx);
  assertEquals(quoteFor(claim, chunks)?.exact, false);
  assertEquals(quoteFor("Penguins navigate by starlight", chunks), null);
  assertEquals(quoteFor("anything", []), null);
  assertEquals(quoteFor("", chunks), null);
});

Deno.test("any text: at most the limit, cut out of the chunk, and an exact quote holds the claim", () => {
  const atoms = ["rate", "rose", "5", "5.5", "non-toxic", "\u{1F680}", ".", " ", "  ", "\n", "-", "availability", "x".repeat(500), "percent", "ninety", "four", "\u{1D400}b", "%", ","];
  let seed = 7;
  const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648, Math.floor(seed / 65536) % n);
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
  let seen = 0, exact = 0;
  for (let i = 0; i < 3000; i++) {
    const chunks = Array.from({ length: 1 + rnd(3) }, (_, idx) => ({ idx, content: Array.from({ length: rnd(200) }, () => atoms[rnd(atoms.length)]).join(rnd(2) ? " " : "") }));
    const c = chunks[rnd(chunks.length)].content;
    const at = rnd(Math.max(1, c.length));
    const claim = rnd(2) ? c.slice(at, at + 1 + rnd(600)) : "availability ninety four percent rose rate";
    const q = quoteFor(claim, chunks);
    if (!q) continue;
    seen++;
    assert(q.text.length > 0 && q.text.length <= QUOTE_MAX, `length ${q.text.length}`);
    assert(chunks[q.passage].content.includes(q.text), "not a part of the chunk");
    if (q.exact && norm(claim).length <= 300) {
      exact++;
      assert(norm(q.text).includes(norm(claim)), JSON.stringify([claim, q.text]));
    }
  }
  assert(seen > 500 && exact > 50, `${seen} quotes, ${exact} exact: the generator proves little`);
});

// ── rw-claim-read round 2 (tester attempt 1, D3 and D4) ─────────────────────────────────────────────────────────────
// the pattern placeClaim built until round 2, kept here as the oracle for claims short enough to build it
const oldPattern = (claim: string) =>
  new RegExp(claim.trim().split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+"), "iu");

Deno.test("CR16 placeClaim finds what the one pattern of all the words found: case, Unicode, white space, pieces", () => {
  // letters that fold onto each other (long s, Kelvin, sigma's two forms, sharp s, dotted I), astral ones, joiners, punctuation
  const atoms = ["a", "A", "b", "s", "S", "\u017f", "k", "K", "\u212a", "\u03c3", "\u03c2", "\u03a3", "\u00df", "\u1e9e", "i", "I", "\u0130",
    "\u0131", "\u{10400}", "\u{10428}", "\u{1F680}", ".", "*", "(", "-", "5", "%", "\u00e9", "e\u0301"];
  const gaps = [" ", "  ", "\n", "\t", "\u00a0", "\u2028", "\ufeff", "\u3000", " \r\n "];
  let seed = 20261228;
  const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  const word = (max: number) => Array.from({ length: 1 + rnd(max) }, () => atoms[rnd(atoms.length)]).join("");
  const swap = (s: string) => [...s].map((c) => rnd(3) ? c : rnd(2) ? c.toUpperCase() : c.toLowerCase()).join("");
  let tried = 0, found = 0;
  for (let n = 0; n < 6000; n++) {
    // every tenth claim is longer than a piece of the finder
    const long = n % 10 === 0;
    const words = Array.from({ length: long ? 40 + rnd(60) : 1 + rnd(5) }, () => word(long ? 12 : 4));
    const claim = words.join(gaps[rnd(gaps.length)]);
    let inside = words.map(swap).join(gaps[rnd(gaps.length)]);
    if (n % 7 === 0) inside = inside.slice(0, rnd(inside.length + 1)) + atoms[rnd(atoms.length)] + inside.slice(rnd(inside.length + 1));
    const around = () => Array.from({ length: rnd(6) }, () => word(5)).join(gaps[rnd(gaps.length)]);
    const content = around() + (rnd(2) ? " " : "") + (n % 5 === 0 ? word(4) : inside) + (rnd(2) ? " " : "") + around();
    const want = oldPattern(claim).exec(content);
    const got = placeClaim(claim, [{ idx: 0, content }])?.span ?? null;
    tried++;
    if (want) found++;
    assertEquals(got, want ? { start: want.index, end: want.index + want[0].length } : null, JSON.stringify({ claim, content }));
  }
  assert(found > 2000 && tried - found > 500, `${found} of ${tried} found: the inputs do not exercise both answers`);
});

Deno.test("CR17 a claim of 20,000 and 200,000 characters is placed and quoted: found, not found, one unbroken word", () => {
  for (const size of [20_000, 200_000]) {
    for (const claim of ["tidal turbine output ".repeat(size / 21).trim(), "x".repeat(size), Array.from({ length: size / 8 }, (_, i) => `w${i}`).join(" ")]) {
      const holds = [{ idx: 3, content: `Intro. ${claim.toUpperCase()}. The end.` }];
      assertEquals(placeClaim(claim, holds)?.span, { start: 7, end: 7 + claim.length });
      const q = quoteFor(claim, holds)!;
      assert(q.exact && q.text.length <= QUOTE_MAX && holds[0].content.includes(q.text), String(q.exact));
      placeClaim(claim, [{ idx: 0, content: "Nothing here is about it. ".repeat(100) }]);
      quoteFor(claim, [{ idx: 0, content: claim.slice(0, claim.length - 1) + "!" }]);
    }
  }
});

Deno.test("CR18 a quote never begins or ends with half of a two-unit character", () => {
  const rocket = "\u{1F680}";
  const half = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
  let n = 0;
  for (const run of [199, 200, 250, 400]) {
    for (const [lead, tail] of [["", ""], ["x", ""], ["", "x"], ["x", "x"]]) {
      for (const sep of ["", " ", "."]) {
        for (const words of ["rocket launch window", "rocket launch windows"]) {
          const content = lead + rocket.repeat(run) + sep + words + sep + rocket.repeat(run) + tail;
          for (const claim of ["rocket launch window", "the window of the next rocket launch"]) {
            const q = quoteFor(claim, [{ idx: 0, content }]);
            if (!q) continue;
            assert(!half.test(q.text), `${run} ${JSON.stringify([lead, tail, sep, words])}: ${q.text.length}`);
            n++;
          }
        }
      }
    }
  }
  assert(n >= 144, String(n));
});
