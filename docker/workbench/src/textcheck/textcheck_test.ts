// deno test --allow-env --allow-read src/textcheck/textcheck_test.ts - rw-research-text-check: the check itself, no database.
//   contract   every example contract.ts gives is found (or left alone), so the written contract is what the rules do
//   lists      fixtures/: 244 ordinary research texts and 96 with invented private details (written with the rules, so they
//              must pass whole), and two blind lists (written by others who never saw the rules; blind-1 100 + 80, blind-2 150 +
//              100). The blind numbers are floors: what the rules find there must not get worse. The FIRST run on them, before
//              any rule was changed for them, took 106 of 136 and 83 of 103 details out whole: about one in five is missed in
//              texts the rules never saw. That, and not the numbers below, is what to expect
//   speed      no text a door can send holds the thread; too long, too slow or broken is never "clean"
//   list copy  lexicon.ts is the idea gate's list, byte for byte
import { assert, assertEquals } from "jsr:@std/assert@1";
import { find, type Kind } from "./find.ts";
import { COVERED, NOT_COVERED } from "./contract.ts";
import { check, cutText, MAX_TEXT, Reviewed, warm } from "./rule.ts";
import { LEXICON_COUNT, LEXICON_SHA256 } from "./lexicon.ts";
import { words } from "./words.ts";

const at = (f: string) => new URL(`./fixtures/${f}`, import.meta.url);
const lines = (f: string) => Deno.readTextFileSync(at(f)).split(/\r?\n/).filter((x) => x.trim());
const json = (f: string) => JSON.parse(Deno.readTextFileSync(at(f))) as { ordinary: string[]; personal: string[] };

// "{{kind|detail}}" -> the plain text and where its details are
function marked(raw: string) {
  let text = "", last = 0;
  const want: { a: number; b: number; kind: string }[] = [];
  for (const m of raw.matchAll(/\{\{(\w+)\|(.+?)\}\}/gs)) {
    text += raw.slice(last, m.index);
    want.push({ a: text.length, b: text.length + m[2].length, kind: m[1] });
    text += m[2];
    last = m.index! + m[0].length;
  }
  return { text: text + raw.slice(last), want };
}
function measure(ordinary: string[], personal: string[]) {
  const opened = ordinary.filter((t) => find(t).length > 0);
  let whole = 0, total = 0, silent = 0;
  const left: string[] = [];
  for (const raw of personal) {
    const { text, want } = marked(raw);
    const parts = find(text);
    if (!parts.length) silent++;
    for (const w of want) {
      total++;
      let rest = "";
      for (let i = w.a; i < w.b; i++) if (!parts.some((p) => i >= p.start && i < p.end)) rest += text[i];
      if (/[\p{L}\p{N}]/u.test(rest)) left.push(`${w.kind}: ${text.slice(w.a, w.b)}`); else whole++;
    }
  }
  return { opened, whole, total, silent, left };
}

Deno.test("contract: every covered example is found as its kind; every not-covered example is left alone", () => {
  for (const [kind, c] of Object.entries(COVERED)) {
    assert(c.examples.length >= 2, `${kind} has examples`);
    for (const e of c.examples) assert(find(e).some((p) => p.kind === kind as Kind), `${kind}: "${e}" -> ${JSON.stringify(find(e))}`);
  }
  for (const n of NOT_COVERED) assertEquals(find(n.example), [], `${n.what}: "${n.example}"`);
});

Deno.test("lists: at least 200 ordinary research texts, and far fewer than 1 in 10 open the window", () => {
  const own = lines("ordinary.txt");
  assert(own.length >= 200, String(own.length));
  const m = measure(own, []);
  assert(m.opened.length <= 1, `opened: ${m.opened.join("\n")}`);
  for (const f of ["blind-1.json", "blind-2.json"]) assertEquals(measure(json(f).ordinary, []).opened, [], f);
});

Deno.test("lists: every invented detail of the written list is taken out whole", () => {
  const m = measure([], lines("private.txt"));
  assertEquals([m.left, m.silent], [[], 0]);
  assert(m.total >= 120, String(m.total));
});

Deno.test("lists: on the blind lists the rules find no less than they did", () => {
  const one = measure([], json("blind-1.json").personal), two = measure([], json("blind-2.json").personal);
  assert(one.whole >= 124 && one.total === 136 && one.silent <= 4, JSON.stringify(one));
  assert(two.whole >= 93 && two.total === 103 && two.silent <= 9, JSON.stringify(two));
});

Deno.test("places: they are those of the text as it was given, whatever its characters", () => {
  const t = "\u{1F3E0}​ My neighbour Marisol Featherstone, １４ Elm Street, wrote to me at a­nna@example.com \u{1F600}.";
  const got = find(t).map((p) => t.slice(p.start, p.end));
  assertEquals(got, ["Marisol Featherstone", "１４ Elm Street", "a­nna@example.com"]);
  for (const p of find(t)) assert(p.start < p.end && p.end <= t.length);
});

Deno.test("names: the person's own full name is taken out, a one-word name is not a rule", () => {
  assertEquals(find("A survey by Chloe Marchetti on damp", { ownName: "Chloe Marchetti" }).map((p) => p.kind), ["name"]);
  assertEquals(find("The operator of the pump", { ownName: "Operator" }), []);
  assertEquals(find("a.b (c) and more", { ownName: "a.b (c)" }).length <= 1, true, "a name is never a pattern");
});

Deno.test("checked: too long, too many, too slow, or an error is { ok: false }, never an empty list", async () => {
  assertEquals(await check([]), { ok: false });
  assertEquals(await check(["a".repeat(MAX_TEXT + 1)]), { ok: false });
  assertEquals(await check(Array(51).fill("a")), { ok: false });
  assertEquals(await check([null as unknown as string]), { ok: false });
  let t = 0;
  assertEquals(await check(["How loud is it?"], { now: () => (t += 100) }), { ok: false }, "a clock that runs out");
  const said: string[] = [], keep = console.error;
  console.error = (...a: unknown[]) => { said.push(a.map(String).join(" ")); };
  try { assertEquals(await check(["How loud is it?"], { now: () => { throw new Error("My neighbour Marisol Featherstone"); } }), { ok: false }); } finally { console.error = keep; }
  assert(said.length === 1 && !/Marisol/.test(said[0]), "the log names the error's class, never its text: " + said.join());
  assertEquals(await check(["How loud is it?"]), { ok: true, items: [[]] });
});

Deno.test("Reviewed: nobody makes one outside the rule", () => {
  let threw = false;
  try { new Reviewed(Symbol("reviewed"), "x", "y"); } catch { threw = true; }
  assert(threw);
});

Deno.test("the cut never leaves half a character", () => {
  assertEquals(cutText("a".repeat(999) + "\u{1F600}"), "a".repeat(999));
  assertEquals(cutText("abc"), "abc");
});

// texts made to be slow for patterns like these: one short piece, repeated to the length a door can send
const PIECES = ["Anna ", "14 Elm ", "1 ", "0 1", "a.", "a@", "a.b-", "A ", "Calle de la ", "my friend ", "https://a/", "Aa'Bb-", "12-", "born on ", "flat 1 ", "(", " at ", "é", "Straße ", "AB12 ",
  "\n", "A1 ", "Van der ", "my neighbour Anna ", "+44 ", "IBAN DE89 ", "no 1 ", "14 Elm Street ", "a@b.cc ", "I told Anna ", "%", "x", "[at] ", "Mr ", "1-1-1 A", "rue de la "];
Deno.test("speed: no text a door can send holds the thread for 200 ms", () => {
  warm();
  const time = (t: string) => { let best = Infinity; for (let i = 0; i < 3; i++) { const s = performance.now(); find(t); best = Math.min(best, performance.now() - s); } return best; };
  for (const a of PIECES) {
    for (const b of ["", "x", "Van der ", "1 ", "@"]) {
      const fill = (n: number) => (a + b).repeat(Math.ceil(n / (a + b).length)).slice(0, n);
      // a pattern whose time grows with the square of the length took over a second here before the repeats were bounded
      const full = time(fill(MAX_TEXT));
      assert(full < 200, `${JSON.stringify(a + b)}: ${full.toFixed(0)} ms for ${MAX_TEXT} characters`);
    }
  }
});

Deno.test("list copy: the word list is the idea gate's own, byte for byte, and whole", async () => {
  const text = [...words()].join("\n");
  const sha = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, "0")).join("");
  assertEquals([sha, words().size], [LEXICON_SHA256, LEXICON_COUNT]);
  let gate: string;
  try { gate = await Deno.readTextFile(new URL("../../../../integrations/research-service/boundary-lexicon.ts", import.meta.url)); } catch { return; } // not in the image's build context
  assertEquals((await Deno.readTextFile(new URL("./lexicon.ts", import.meta.url))).replace(/\r/g, "") === gate.replace(/\r/g, ""), true, "the copies differ: copy boundary-lexicon.ts to textcheck/lexicon.ts");
});

Deno.test("the notices name the word list", async () => {
  const n = await Deno.readTextFile(new URL("../../THIRD-PARTY-NOTICES.md", import.meta.url));
  assert(/\| SCOWL [^\n]*2020\.12\.07[^\n]*Kevin Atkinson/.test(n));
});
