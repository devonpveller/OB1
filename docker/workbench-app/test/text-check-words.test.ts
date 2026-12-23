// rw-research-text-check: the words of the window against the picture the operator approved (2026-12-22), each in the state in which
// it is true and in the nearest one in which it is not; the editing model with random typing; the fake server against the real rule.
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { already, failedCheck, gapLine, heading, KEEPS, maybe, NOTE, notNoted, notSureWho, QUIET, refused, rowText, summary } from "../src/components/textcheck/words";
import { cutText, draftOf, pieces, sameWords, toggle, typed, type Draft, type Row } from "../src/components/textcheck/edit";
import { MAX_SHOWN, RESEARCH_CAP } from "../src/components/textcheck/check-data";
import { isNothing, needsLook, type Nothing, outcomeOf, type Started, type Unknown, outOfDate, type Past, repeatedOf, Starts } from "../src/components/textcheck/known";
import { ApiError } from "../src/lib/api";
import { NEEDS_LOOK, NOT_REVIEWED, partsOf } from "../e2e/text-check-fake.mjs";

const T = "My neighbour Marisol Featherstone at 14 Elm Street, Springfield, IL 62704, wants to put a heat pump next to our fence.";
const row = (state: Row["state"]): Row => ({ id: "x" + Math.random(), kind: "name", word: "a person", original: "Marisol", state, start: 0, end: 8 });
const NOTHING = new Starts().past();
const PERHAPS = (() => { const s = new Starts(); s.begin("x"); return s.past(); })();
const rows = (s: string) => [...s].map((c) => row(c === "o" ? "out" : c === "i" ? "in" : "changed"));

describe("the approved words", () => {
  it("the note, the failed check and the quiet lines are as approved", () => {
    expect(NOTE).toBe("This text becomes searches on the internet, and others may see it there. A model on this server writes the searches. If that fails, the text itself is searched. Leave out anything you want to keep private.");
    expect(failedCheck(NOTHING)).toBe("The check for private details did not work. It started nothing, and nothing has been taken out. Read the text yourself, or try the check again.");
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
  it("'not a second time' is said on the server's word alone, and with a time that is over no later than the rule", () => {
    const u: Unknown = { kind: "unknown", onceForS: 900 }, d: Started = { kind: "started", onceForS: 900 }, at = new Date(2026, 11, 23, 14, 32, 40);
    expect(maybe(u, at, true)).toBe("No answer came back, so this may have started. Press Start research again before 14:32: if it is running or has finished, it is not started a second time.");
    expect(maybe(u, at, false)).toContain("Press the button again before 14:32");
    expect(maybe(u, null, true)).toBe("No answer came back, so this may have started. Look at Research before you start it again.");
    expect(notNoted(d, at, false)).toBe("The research has started, but the workbench could not note it, so it may be missing from your lists. Press the button again before 14:32 to repair that: it is not started a second time.");
    expect(notNoted(d, null, false)).toMatch(/^The research has started, .*Do not start it again\.$/);
    expect(already({ state: "running" }, "text")).toBe("This text is being researched already, so no second run was started. Look in Research.");
    expect(already({ state: "done", again: at }, "gaps")).toBe("These gaps were just researched, so no second run was started: look in Research, or start it again after 14:33.");
    expect(already({ state: "done", again: null }, "text")).toMatch(/or start it again in 15 minutes\.$/);
    expect([repeatedOf({ repeated: "running" }), repeatedOf({ repeated: "done", again_in_s: 60 }, 1000), repeatedOf({ repeated: "done" }), repeatedOf({ repeated: true }), repeatedOf({}), repeatedOf(null)])
      .toEqual([{ state: "running" }, { state: "done", again: new Date(61_000) }, { state: "done", again: null }, undefined, undefined, undefined]);
  });
  it("the time counts from the first start of the same words, and is not promised once it is nearly over", () => {
    const s = new Starts(), T = 1_000_000, u: Unknown = { kind: "unknown", onceForS: 900 };
    s.begin("a", T)(u);
    expect(s.until("a", 900, T + 25_000)).toEqual(new Date(T + 900_000)); // the answer was given up 25 s later
    s.begin("a", T + 600_000)(u);
    expect(s.until("a", 900, T + 600_000)).toEqual(new Date(T + 900_000)); // pressed again, lost again: still the first one's time
    expect([s.until("a", 900, T + 841_000), s.until("a", null, T), s.until("b", 900, T)]).toEqual([null, null, null]);
    s.begin("a", T + 650_000)("runs");
    s.begin("a", T + 700_000)(u);
    expect(s.until("a", 900, T + 700_000)).toEqual(new Date(T + 1_600_000)); // answered in between: a new count
  });
  it("an answer is a refusal only when the server says no; a bare server error, a proxy's or none at all is not known", () => {
    const e = (status: number, body = {}) => new ApiError(status, body);
    const kind = (x: unknown) => outcomeOf(x).kind;
    for (const x of [new TypeError("Failed to fetch"), new Error("no answer in time"), e(502, { code: "start_unknown" }), e(500), e(502), e(503), e(504), e(408), e(499), e(0)]) expect(kind(x), JSON.stringify(x)).toBe("unknown");
    for (const x of [e(400), e(401), e(404), e(409, { code: "text_needs_look" }), e(503, { code: "not_started" }), e(502, { code: "start_refused" })]) expect(kind(x), JSON.stringify(x)).toBe("refused");
    expect(outcomeOf(e(502, { code: "start_not_noted", once_for_s: 900 }))).toEqual({ kind: "started", onceForS: 900 });
    expect([{ code: "start_unknown", once_for_s: 900 }, { code: "start_unknown" }, { once_for_s: "900" }, { once_for_s: 0 }, { once: true }].map((b) => (outcomeOf(e(502, b)) as Unknown).onceForS)).toEqual([900, null, null, null, null]);
    expect([needsLook(e(409, { code: "text_not_checked" })), needsLook(e(409)), outOfDate(e(409, { code: "text_not_reviewed" }))]).toEqual([true, false, true]);
  });
  it("with an earlier start open, no sentence says that nothing has started", () => {
    expect(notSureWho(NOTHING)).toBe("This was not started: this page could not confirm that you are still signed in. Try again.");
    expect(refused(NOTHING, "The run has moved on.")).toBe("The run has moved on.");
    const said = [failedCheck(PERHAPS), notSureWho(PERHAPS), refused(PERHAPS, "Nothing was started. The text is empty.")];
    for (const t of said) { expect(t).toMatch(/earlier (try|one) may have/); expect(t).not.toMatch(/nothing (has|was) started/i); }
    expect(said[2]).toBe("This try did not start, but an earlier one may have. The text is empty.");
  });
  it("what is known: a start is open from the moment it is sent until its words are known to run", () => {
    const s = new Starts(), known = () => isNothing(s.past());
    expect(known()).toBe(true);
    const one = s.begin("a"); expect(known()).toBe(false); // on its way
    one({ kind: "refused", error: null }); expect(known()).toBe(true);
    s.begin("a")({ kind: "unknown", onceForS: 900 }); expect(known()).toBe(false);
    s.begin("a")({ kind: "refused", error: null }); expect(known()).toBe(false); // a refusal now says nothing of the one before
    s.begin("b")("runs"); expect(known()).toBe(false);                           // nor do other words
    s.begin("a")("runs"); expect(known()).toBe(true);
    s.begin("a")({ kind: "started", onceForS: 900 }); expect(known()).toBe(false);
    const old = s.begin("c"); s.forget(); expect(known()).toBe(true);
    s.begin("c"); old("runs"); expect(known()).toBe(false); // an answer for the person before
  });
  it("only Starts can say 'nothing', by type", () => {
    // @ts-expect-error a Nothing cannot be written down
    const a: Nothing = {};
    // @ts-expect-error an outcome is not one, whichever it is
    const b: Past = outcomeOf(new Error("x"));
    // @ts-expect-error the sentence asks for what is known
    failedCheck();
    // @ts-expect-error a refusal is no unknown answer
    expect(() => maybe({ kind: "refused", error: null }, null, true)).not.toThrow();
    expect([a, b].length).toBe(2);
  });
  it("at the three buttons and the typed steer, no file says that nothing has started", () => {
    const files = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((f) => (f.isDirectory() ? files(`${d}/${f.name}`) : /\.tsx?$/.test(f.name) ? [`${d}/${f.name}`] : []));
    const said = files("src").filter((f) => /["'`][^"'`\n]*nothing (?:has|was|has been) started/i.test(readFileSync(f, "utf8").replace(/^\s*\/\/.*$/gm, "")));
    // (the Start research page has a check and sentences of its own)
    expect(said.filter((f) => f !== "src/screens/research-start/StartResearch.tsx")).toEqual([]);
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
  it("one way to write a text, as the server has it", () => {
    expect([sameWords(" a\r\nb\rc\n "), sameWords("a  b")]).toEqual(["a\nb\nc", "a  b"]);
  });
});

describe("the fake and the limits are the server's", () => {
  it("rule.ts has the same sentences, codes and numbers", () => {
    let rule: string;
    try { rule = readFileSync("../workbench/src/textcheck/rule.ts", "utf8"); } catch { return; } // not in the app image's build context
    for (const s of [NOT_REVIEWED, NEEDS_LOOK, '"text_not_reviewed"', '"text_needs_look"', '"text_not_checked"', `RESEARCH_CAP = ${RESEARCH_CAP};`, `MAX_SHOWN = ${MAX_SHOWN};`, "PAST_THE_CUT = 300;", "MAX_TEXT = 10_000;", "MAX_TEXTS = 50;"]) expect(rule, s).toContain(s);
    expect(rule).toContain(String.raw`export const sameWords = (t: string): string => t.replace(/\r\n?/g, "\n").trim();`);
    const contract = readFileSync("../workbench/src/textcheck/contract.ts", "utf8");
    for (const [, kind, word] of [["", "name", "a person"], ["", "address", "an address"], ["", "postcode", "a postcode"], ["", "email", "an e-mail address"], ["", "phone", "a phone number"]]) expect(contract).toContain(`${kind}: { word: "${word}"`);
  });
});
