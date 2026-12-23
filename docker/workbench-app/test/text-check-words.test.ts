// rw-research-text-check: the words of the window against the picture the operator approved (2026-12-22), each in the state in which
// it is true and in the nearest one in which it is not; the editing model with random typing; the fake server against the real rule.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { FAILED, gapLine, heading, KEEPS, maybe, NOTE, QUIET, rowText, summary } from "../src/components/textcheck/words";
import { cutText, draftOf, pieces, toggle, typed, type Draft, type Row } from "../src/components/textcheck/edit";
import { MAX_SHOWN, mayHaveStarted, needsLook, outOfDate, refKeeper, RESEARCH_CAP, startsOnce } from "../src/components/textcheck/check-data";
import { ApiError } from "../src/lib/api";
import { NEEDS_LOOK, NOT_REVIEWED, partsOf } from "../e2e/text-check-fake.mjs";

const T = "My neighbour Marisol Featherstone at 14 Elm Street, Springfield, IL 62704, wants to put a heat pump next to our fence.";
const row = (state: Row["state"]): Row => ({ id: "x" + Math.random(), kind: "name", word: "a person", original: "Marisol", state, start: 0, end: 8 });
const rows = (s: string) => [...s].map((c) => row(c === "o" ? "out" : c === "i" ? "in" : "changed"));

describe("the approved words", () => {
  it("the note, the failed check and the quiet lines are as approved", () => {
    expect(NOTE).toBe("This text becomes searches on the internet, and others may see it there. A model on this server writes the searches. If that fails, the text itself is searched. Leave out anything you want to keep private.");
    expect(FAILED).toBe("The check for private details did not work. Nothing has started, and nothing has been taken out. Read the text yourself, or try the check again.");
    expect([QUIET.document, QUIET.gaps, QUIET.chat]).toEqual(["Research turns the selected text into internet searches.", "Research turns the ticked gaps into internet searches.", "Steering turns this answer into internet searches."]);
    expect(Object.values(KEEPS)).toEqual(["You can edit it. Your document doesn't change.", "You can edit it. Your list keeps the gaps as you wrote them.", "You can edit it. The chat doesn't change."]);
    expect([heading("document", 1, false), heading("gaps", 3, false), heading("chat", 1, false), heading("chat", 1, true)])
      .toEqual(["Check this text before it goes to the internet", "Check these gaps before they go to the internet", "Check this answer before it goes to the internet", "This text could not be checked"]);
  });
  it("the counting line says what is true of every mix", () => {
    const more = " There may be more, so read the text through.";
    const say: [string, string][] = [
      ["o", "1 private detail was found and taken out."], ["oo", "2 private details were found and taken out."],
      ["ooi", "3 private details were found. 2 are taken out and 1 is back in."], ["i", "1 private detail was found. 1 is back in."], ["ii", "2 private details were found. 2 are back in."],
      ["ooc", "3 private details were found. 2 are taken out, and you changed 1."], ["c", "1 private detail was found. You changed 1."],
      ["oic", "3 private details were found. 1 is taken out, 1 is back in, and you changed 1."], ["ic", "2 private details were found. 1 is back in, and you changed 1."],
    ];
    for (const [mix, words] of say) expect(summary(rows(mix), 1, 1), mix).toBe(words + more);
    expect(summary(rows("oo"), 3, 1)).toBe("2 private details were found, in 1 of the 3 gaps. Both are taken out. There may be more, so read all three through.");
    expect(summary(rows("o"), 2, 1)).toBe("1 private detail was found, in 1 of the 2 gaps. It is taken out. There may be more, so read both through.");
    expect(summary(rows("ooo"), 12, 3)).toBe("3 private details were found, in 3 of the 12 gaps. All are taken out. There may be more, so read all 12 through.");
    expect(summary(rows("oi"), 3, 2)).toBe("2 private details were found, in 2 of the 3 gaps. 1 is taken out and 1 is back in. There may be more, so read all three through.");
  });
  it("rows and gap lines", () => {
    expect([rowText(row("out")), rowText(row("in")), rowText(row("changed"))]).toEqual(['name, now "a person"', "name, back in the text", "name, you changed this part"]);
    expect([gapLine(0, 3, 0, 0, false), gapLine(1, 3, 2, 2, false), gapLine(1, 3, 2, 1, false), gapLine(2, 3, 1, 1, false), gapLine(0, 3, 0, 0, true)])
      .toEqual(["Gap 1 of 3: nothing found", "Gap 2 of 3: 2 details taken out", "Gap 2 of 3: 2 details found", "Gap 3 of 3: 1 detail taken out", "Gap 1 of 3"]);
  });
  it("'only once' is said on the server's word alone; a refusal is never 'may have started'", () => {
    expect(maybe(true, true)).toBe("No answer came back, so this may have started. Press Start research again: the same text starts only once.");
    expect(maybe(false, true)).toBe("No answer came back, so this may have started. Look at Research before you start it again.");
    const e = (status: number, body = {}) => new ApiError(status, body);
    for (const x of [new TypeError("Failed to fetch"), new Error("no answer in time"), e(502, { code: "start_unknown" }), e(500), e(504)]) expect(mayHaveStarted(x)).toBe(true);
    for (const x of [e(400), e(404), e(409, { code: "text_needs_look" }), e(503), e(502, { code: "start_refused" })]) expect(mayHaveStarted(x)).toBe(false);
    expect([startsOnce(e(502, { code: "start_unknown", once: true })), startsOnce(e(502, { code: "start_unknown" })), startsOnce(new Error("x")), startsOnce(e(502, { once: "true" }))]).toEqual([true, false, false, false]);
    expect([needsLook(e(409, { code: "text_not_checked" })), needsLook(e(409)), outOfDate(e(409, { code: "text_not_reviewed" }))]).toEqual([true, false, true]);
  });
});

describe("the text in the window", () => {
  const draft = () => draftOf(T, partsOf(T));
  it("holds the neutral words, and one can be put back and taken out again", () => {
    const d = draft();
    expect(d.text).toBe("My neighbour a person at an address, Springfield, IL a postcode, wants to put a heat pump next to our fence.");
    const back = toggle(d, d.rows[1].id);
    expect(back.text).toContain("a person at 14 Elm Street, Springfield, IL a postcode,");
    expect(toggle(back, d.rows[1].id)).toEqual(d);
    expect(d.rows.reduce((x, r) => toggle(x, r.id), d).text).toBe(T);
  });
  it("typing around a word keeps it, typing in it makes it the person's, equal letters are told apart by the caret", () => {
    const d = draft(), at = d.rows[0].start;
    const before = typed(d, d.text.slice(0, at) + "a" + d.text.slice(at), at + 1); // "aa person": the new a stands before the word
    expect(before.rows.map((r) => r.state)).toEqual(["out", "out", "out"]);
    expect(before.text.slice(before.rows[0].start, before.rows[0].end)).toBe("a person");
    const inside = typed(d, d.text.slice(0, at + 2) + "nice " + d.text.slice(at + 2), at + 7);
    expect(inside.rows.map((r) => r.state)).toEqual(["changed", "out", "out"]);
    expect(toggle(inside, inside.rows[0].id)).toBe(inside);
    expect(inside.text.slice(inside.rows[1].start, inside.rows[1].end)).toBe("an address");
    const end = d.rows[0].end; // an n typed right behind "a person" is not a letter of the word
    const behind = typed(d, d.text.slice(0, end) + "n" + d.text.slice(end), end + 1);
    expect([behind.rows[0].state, behind.text.slice(behind.rows[0].start, behind.rows[0].end)]).toEqual(["out", "a person"]);
    expect(typed(d, "", 0)).toMatchObject({ text: "", rows: [{ state: "changed" }, { state: "changed" }, { state: "changed" }] });
  });
  it("random typing, deleting, pasting, putting back: every row that is not changed stands exactly on its words, and the drawing is the text", () => {
    let seed = 7;
    const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
    for (let round = 0; round < 300; round++) {
      let d: Draft = draft();
      for (let step = 0; step < 25; step++) {
        if (rnd(3) === 0) { d = toggle(d, d.rows[rnd(d.rows.length)].id); } else {
          const a = rnd(d.text.length + 1), b = Math.min(d.text.length, a + (rnd(2) ? 0 : rnd(12))), put = ["", "a", " ", "a person", "an ", "\n", "\u{1F600}"][rnd(7)];
          d = typed(d, d.text.slice(0, a) + put + d.text.slice(b), a + put.length);
        }
        for (const r of d.rows) if (r.state !== "changed") expect(d.text.slice(r.start, r.end)).toBe(r.state === "out" ? r.word : r.original);
        expect(pieces(d).map((p) => p.text).join("")).toBe(d.text);
      }
    }
  });
  it("the cut: a detail across it is taken out whole, nothing after it is in the text", () => {
    const head = "x".repeat(990), text = `${head} 14 Elm Street and more`;
    const d = draftOf(text, partsOf(text), RESEARCH_CAP);
    expect(d.text).toBe(`${head} an address`);
    expect(toggle(d, d.rows[0].id).text).toBe(`${head} 14 Elm Street`);
    expect(draftOf(head + "y".repeat(40), [], RESEARCH_CAP).text.length).toBe(1000);
    const after = `${head}${"y".repeat(40)} 14 Elm Street`; // starts behind the cut: neither the detail nor the words before it are shown
    expect(draftOf(after, partsOf(after), RESEARCH_CAP)).toEqual({ text: after.slice(0, 1000), rows: [] });
    expect(cutText("a".repeat(999) + "\u{1F600}", 1000)).toBe("a".repeat(999));
  });
  it("one reference for the same words, another for other words or after an answer", () => {
    const k = refKeeper(), a = k.of("one");
    expect(k.of("one")).toBe(a);
    expect(k.of("two")).not.toBe(a);
    const b = k.of("one"); k.done();
    expect(k.of("one")).not.toBe(b);
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});

describe("the fake and the limits are the server's", () => {
  it("rule.ts has the same sentences, codes and numbers", () => {
    let rule: string;
    try { rule = readFileSync("../workbench/src/textcheck/rule.ts", "utf8"); } catch { return; } // not in the app image's build context
    for (const s of [NOT_REVIEWED, NEEDS_LOOK, '"text_not_reviewed"', '"text_needs_look"', '"text_not_checked"', `RESEARCH_CAP = ${RESEARCH_CAP};`, `MAX_SHOWN = ${MAX_SHOWN};`, "PAST_THE_CUT = 300;", "MAX_TEXT = 10_000;", "MAX_TEXTS = 50;"]) expect(rule, s).toContain(s);
    const contract = readFileSync("../workbench/src/textcheck/contract.ts", "utf8");
    for (const [, kind, word] of [["", "name", "a person"], ["", "address", "an address"], ["", "postcode", "a postcode"], ["", "email", "an e-mail address"], ["", "phone", "a phone number"]]) expect(contract).toContain(`${kind}: { word: "${word}"`);
  });
});
