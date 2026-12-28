// deno test --allow-read src/contracts/claim_read_test.ts - no database (rw-claim-read): the quote of a claim in a source.
import { assert, assertEquals } from "jsr:@std/assert@1";
import { Hono } from "hono";
import * as reader from "./logic/source_reader.ts";
import { fail } from "./routes/http.ts";
import { privateNoStore } from "../middleware/private_no_store.ts";

const { claimFinder, placeClaim, quoteFor, QUOTE_MAX } = reader;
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

// ── rw-claim-read round 3 (tester attempt 2): the searches, limits and branches no case could tell from a changed one ──
const one7 = (content: string) => [{ idx: 0, content }];

// the finder steps through a text with exec: a step that lands inside a two-unit character finds the same place again for
// ever, so the calls are counted and the case fails instead of hanging
function bounded<T>(run: () => T): T {
  const real = RegExp.prototype.exec;
  let calls = 0;
  RegExp.prototype.exec = function (this: RegExp, s: string) {
    if (++calls > 100_000) throw new Error("the search does not move on");
    return real.call(this, s);
  };
  try {
    return run();
  } finally {
    RegExp.prototype.exec = real;
  }
}

Deno.test("CR20 after a failed try the search goes on one character, not behind what it tried", () => {
  // an ordinary claim whose sentence repeats, in a passage that repeats it once more
  const row = "The pump was checked and signed off by the duty engineer. ";
  const claim = row.repeat(5) + "Then it failed.";
  const content = "Log. " + row.repeat(6) + "Then it failed. End.";
  const at = 5 + row.length;
  assertEquals(placeClaim(claim, one7(content))?.span, { start: at, end: at + claim.length });
  assertEquals(quoteFor(claim, one7(content))?.exact, true);
  // the quote's own search for a whole-word place: the second place overlaps the first, which is glued to a letter
  const q = quoteFor("ha ha", one7("aha ha ha."));
  assertEquals([q?.exact, q?.text], [true, "aha ha ha."]);
  // two-unit characters: each step is over a whole one
  const rocket = "\u{1F680}";
  const line = `${rocket} the pump was checked and signed off by the duty engineer. `;
  const claim2 = line.repeat(5) + "Then it failed."; // over 200 letters before the words that differ
  bounded(() => assertEquals(claimFinder(claim2)(line.repeat(6) + "Then it failed."), [line.length, line.length + claim2.length]));
  bounded(() => assertEquals(quoteFor(`${rocket} go`, one7(`x ${rocket} gone, then ${rocket} go.`))?.exact, true));
});

Deno.test("CR21 claims around the length of a piece, and every character a pattern reads specially", () => {
  const letters = (n: number) => Array.from({ length: n }, (_, i) => "abcdefghijklm"[(i * 7) % 13]).join("");
  for (const n of [1, 199, 200, 201, 399, 400, 401, 601]) {
    for (const claim of [letters(n), `${letters(n)} tail`, `head ${letters(n)}`]) {
      const find = claimFinder(claim);
      assertEquals(find(claim), [0, claim.length], `${n}: the whole text`);
      assertEquals(find(`__${claim}`), [2, 2 + claim.length], `${n}: at the end`);
      assertEquals(find(claim.slice(0, -1) + "!"), null, `${n}: the last character differs`);
      assertEquals(find(claim.slice(0, -1) + "!" + " zzz".repeat(200)), null, `${n}: the last character differs, more text behind`);
      assertEquals(find(claim.replace(" ", " \t\n ")), [0, claim.length + (claim.includes(" ") ? 3 : 0)], `${n}: wider white space`);
      assertEquals(find(claim, 1), null, `${n}: from`);
    }
  }
  const signs = "a.b * c+d? ^e$ {2} (f) |g| [h] \\i";
  assertEquals(claimFinder(signs)(`: ${signs}`), [2, 2 + signs.length]);
  for (const [claim, other] of [["a.b", "aXb"], ["ab+c", "abbc"], ["ab?c", "ac"], ["x|y", "x"], ["[h]", "h"], ["a{2}", "aa"], ["b*c", "bbbc"]]) {
    assertEquals(claimFinder(claim)(other), null, claim);
  }
});

Deno.test("CR22 word for word only when the match is not glued to more of a word or a number", () => {
  const joiners = ["-", "\u2010", "\u2011", "'", "\u2019", ".", ","];
  const cases: [string, string, boolean][] = [
    ...joiners.map((j): [string, string, boolean] => ["toxic waste", `non${j}toxic waste`, false]),
    ...joiners.map((j): [string, string, boolean] => ["toxic waste", `non${j} toxic waste`, true]),
    ...joiners.map((j): [string, string, boolean] => ["we can", `we can${j}t`, false]),
    ...joiners.map((j): [string, string, boolean] => ["we can", `we can${j} t`, true]),
    ...["x", "7", "_", "e\u0301"].map((c): [string, string, boolean] => ["toxic waste", `${c}toxic waste`, false]),
    ...["x", "7", "_", "\u0301"].map((c): [string, string, boolean] => ["we can", `we can${c}`, false]),
    ...["-", "\u2212", "$", "\u20ac", "\u00a3"].map((c): [string, string, boolean] => ["5 degrees", `it is ${c}5 degrees`, false]),
    ["toxic waste", "it is $toxic waste", true],
    ["rates rose 5", "rates rose 5%", false],
    ["rates rose 5", "rates rose 5\u00b0", false],
    ["rates rose fast", "rates rose fast%", true],
    ["rates rose 5.", "rates rose 5.5", false],
    ["rates rose 5,", "rates rose 5,000", false],
    ["rates rose 5.", "rates rose 5. 5 times", true],
    ["(rose)", "x(rose)", true],
    ["rose!", "it rose!x", true],
  ];
  for (const [claim, text, exact] of cases) assertEquals(quoteFor(claim, one7(text))?.exact, exact, JSON.stringify([claim, text]));
});

Deno.test("CR23 the quote is the sentence that holds the words, whatever ends a sentence", () => {
  const words = "the second harbour was dredged";
  for (const end of [".", "!", "?", '."', ".'", ".\u201d", ".\u2019", ".)", ".]", "\n"]) {
    const q = quoteFor(words, one7(`Earlier text${end} So ${words}${end} Later text.`));
    assertEquals(q?.text, `So ${words}${end}`.trim(), JSON.stringify(end));
  }
  assertEquals(quoteFor(words, one7(`Depth 3.5 m: ${words} there. Later.`))?.text, `Depth 3.5 m: ${words} there.`);
});

Deno.test("CR24 a sentence longer than the limit: the words in the middle of it, cut between words", () => {
  const w = (from: number, n: number) => Array.from({ length: n }, (_, i) => `w${String(from + i).padStart(3, "0")}`).join(" ");
  const claim = "zulu yankee xray";
  const whole = (text: string, content: string) => {
    const at = content.indexOf(text);
    assert(at === 0 || content[at - 1] === " ", `begins inside a word: ${text.slice(0, 12)}`);
    assert(at + text.length === content.length || content[at + text.length] === " ", `ends inside a word: ${text.slice(-12)}`);
  };
  for (const shift of [0, 1, 2, 3, 4]) {
    const content = `${"q".repeat(shift)} ${w(0, 100)} ${claim} ${w(100, 100)}`;
    const q = quoteFor(claim, one7(content))!;
    assert(q.text.length <= QUOTE_MAX && q.text.length >= QUOTE_MAX - 12, String(q.text.length));
    whole(q.text, content);
    const before = q.text.indexOf(claim), after = q.text.length - before - claim.length;
    assert(Math.abs(before - after) <= 12, `${before} before, ${after} after`);
  }
  for (const content of [`${claim} ${w(0, 200)}`, `${w(0, 200)} ${claim}`]) {
    const q = quoteFor(claim, one7(content))!;
    assert(q.text.includes(claim) && q.text.length <= QUOTE_MAX && q.text.length >= QUOTE_MAX - 6, String(q.text.length));
    whole(q.text, content);
  }
  // words longer than the limit: the quote starts where they do
  const big = w(0, 120);
  const q = quoteFor(big, one7(`${w(500, 50)} ${big} ${w(600, 50)}`))!;
  assert(big.startsWith(q.text) && q.text.length >= QUOTE_MAX - 6, q.text.slice(0, 40));
  // one very long word behind the words: cut inside it, not back to nothing
  assertEquals(quoteFor("zq zq", one7(`zq zq${"y".repeat(1000)}`))!.text.length, QUOTE_MAX);
  // the last word found stays whole when the word goes on past the limit
  const long = `${w(0, 59)} sea`;
  assertEquals(quoteFor(long, one7(`${long}${"z".repeat(600)}`))!.text, long);
});

Deno.test("CR25 words found only loosely: the stretch of at most 400 characters with the most of them, the first of equals", () => {
  const pad = (n: number) => "mmm ".repeat(n / 4);
  const claim = "alpha bravo charlie delta echo";
  const most = quoteFor(claim, one7(`alpha nn bravo. ${pad(800)}echo nn delta nn charlie. ${pad(800)}`))!;
  assert(!most.exact && most.text.includes("charlie") && !most.text.includes("bravo"), most.text.slice(0, 60));
  const first = quoteFor(claim, one7(`alpha nn bravo nn charlie. ${pad(800)}echo nn delta nn charlie. ${pad(800)}`))!;
  assert(first.text.includes("bravo") && !first.text.includes("echo"), first.text.slice(0, 60));
  // a fourth word within 400 characters counts with the three, further off it does not
  const three = "echo nn delta nn charlie. ";
  const near = quoteFor(claim, one7(`${three}${pad(800)}alpha nn bravo nn charlie ${pad(360)}delta. ${pad(800)}`))!;
  assert(near.text.includes("alpha"), near.text.slice(0, 60));
  const far = quoteFor(claim, one7(`${three}${pad(800)}alpha nn bravo nn charlie ${pad(400)}delta. ${pad(800)}`))!;
  assert(far.text.includes("echo"), far.text.slice(0, 60));
});

Deno.test("CR26 no-store on every spelling of the claim's address, and on nothing beside it", async () => {
  const app = new Hono();
  app.use("*", privateNoStore());
  app.all("*", (c) => c.text("ok"));
  const cc = async (path: string) => (await app.fetch(new Request(`http://wb.lab${path}`))).headers.get("cache-control");
  const covered = [
    "/workbench/contract/claims/1", "/workbench/contract/claims/", "/workbench/contract/claims;x/1", "/workbench/contract/claims%80",
    "/workbench/contract/claims%2F1", "/workbench/contract/claims%3Bx/1", "/workbench/contract/%63laims%5C1", "/workbench/contract/%63%6C%61%69%6D%73/1",
    "/workbench/contract/claim%73%ff", "/workbench/contract/CLAIMS/1", "/Workbench/Contract/claims/1", "//workbench/contract/claims/1", "/workbench//contract/claims/1", "/workbench/contract//claims/1",
  ];
  for (const p of covered) assertEquals(await cc(p), "no-store, private", p);
  for (
    const p of ["/workbench/contract/claims", "/workbench/contract/claims?x=/1", "/workbench/contract/claimsx", "/workbench/contract/claims-foo/1",
      "/x/workbench/contract/claims/1", "/workbench/contract/x/claims/1"]
  ) assertEquals(await cc(p), null, p);
});

Deno.test("CR27 the quiet error line: the error's name and the database's code, never a message", async () => {
  const lines: string[] = [];
  const keep = console.error;
  console.error = (...a: unknown[]) => void lines.push(a.map(String).join(" "));
  try {
    const c = { json: (body: unknown, status: number) => new Response(JSON.stringify(body), { status }) };
    const named = (name: string, fields?: Record<string, string>) => Object.assign(new Error("MARKWORDS message"), { name, fields });
    const errors: unknown[] = [
      named("PostgresError", { code: "P0001", message: "MARKWORDS claim", detail: "MARKWORDS" }),
      named("RangeError"),
      { fields: { code: "XX000", message: "MARKWORDS" } },
      "MARKWORDS thrown as text",
    ];
    for (const e of errors) {
      const r = fail(c as never, e, { quiet: true });
      assertEquals([r.status, await r.text()], [500, '{"error":"internal"}']);
    }
  } finally {
    console.error = keep;
  }
  assertEquals(lines, ["[contract] error: PostgresError (database P0001)", "[contract] error: RangeError",
    "[contract] error: unknown (database XX000)", "[contract] error: unknown"]);
});
