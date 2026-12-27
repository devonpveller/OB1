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
