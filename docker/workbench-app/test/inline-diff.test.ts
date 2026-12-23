// rwr-review-inline-diff: the pure side of the inline diff (src/screens/review/inline-diff.ts). Red first: on base none of this exists.
//   - the where and the what of a part, for fixtures of every shape the server's splitter makes (a reword, an added cite, a removed sentence,
//     an added paragraph, a part before any heading, a part inside a list, a table row, a heading, code, a cite removed, several edits in one
//     sentence, a part at the very start and at the very end, text with no sentence breaks);
//   - FIDELITY, as a property over generated edits: the old text and the new text are each rebuilt in full from what the view shows,
//     whitespace-only and invisible-character changes included; and applying every part's new text to the base gives the proposed text;
//   - the fallbacks: a part too large for prose is shown raw and says so.
import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describePart, baseOf, knownOf, rebuild, pieces, tokens, toLines, RAW_LIMIT, type PartIn, type PartView } from "../src/screens/review/inline-diff";
import { rng, doc, edit, partsOf } from "./inline-diff-gen";

const P = (over: Partial<PartIn> & { oldText: string; newText: string }): PartIn => ({ index: 0, line: 1, before: "", after: "", ...over });
// a document and a proposed text: the views of every part, with the whole text known (the document is as the change found it) or only what the parts show
function views(base: string, proposed: string, complete = true): { parts: PartIn[]; views: PartView[] } {
  const parts = partsOf(base, proposed);
  const lines = complete ? baseOf(parts, base) : null;
  if (complete) expect(lines, "the base must agree with its own parts").not.toBeNull();
  const k = knownOf(parts, lines);
  return { parts, views: parts.map((p) => describePart(p, k)) };
}
const DOC = [
  "---", 'title: "Upgrading the CPU"', "---",
  "Intro line before any heading.", "",
  "## Power and cooling", "",
  "The 10980XE draws far more than the 7820X under all-core load [3].", "",
  "The current cooler and the board's power stages need checking before buying.", "",
  "- first item", "- second item", "",
  "| board | phases |", "| --- | --- |", "| A | 8 |", "",
  "```", "# not a heading", "code line", "```", "",
  "## Focus", "", "Last paragraph.", "",
].join("\n");
const swap = (a: string, b: string) => DOC.replace(a, b);

describe("the anchor's fixtures keep their labels (the allow-list contract: test/inline-labels.test.ts)", () => {
  it("a reword, with its heading and paragraph number", () => {
    const { views: v } = views(DOC, swap("far more than the 7820X under all-core load [3].", "about 165 W more than the 7820X [3]."));
    expect(v).toHaveLength(1);
    expect(v[0].what).toBe("rewords");
    expect(v[0].where).toBe("§ Power and cooling · ¶1");
    expect(v[0].mode).toBe("prose");
  });
  it("an added cite; and the canvas's 'rewords, adds a cite'", () => {
    expect(views(DOC, swap("load [3].", "load [3][4].")).views[0].what).toBe("adds a cite");
    expect(views(DOC, swap("far more than the 7820X under all-core load [3].", "about 165 W more than the 7820X [3][4].")).views[0].what).toBe("rewords, adds a cite");
  });
  it("a removed cite", () => {
    const withTwo = DOC.replace("load [3].", "load [3][4].");
    expect(views(withTwo, withTwo.replace("[3][4].", "[3].")).views[0].what).toBe("removes a cite");
  });
  it("a removed sentence, and an added one", () => {
    const base = DOC.replace("Last paragraph.", "Last paragraph. Gone soon.");
    expect(views(base, base.replace(" Gone soon.", "")).views[0].what).toBe("removes a sentence");
    expect(views(DOC, swap("Last paragraph.", "Last paragraph. Another sentence here.")).views[0].what).toBe("adds a sentence");
  });
  it("an added paragraph", () => {
    const { views: v } = views(DOC, swap("before buying.\n", "before buying.\n\nBoards with an 8-phase stage throttle in long runs.\n"));
    expect(v[0].what).toBe("adds a paragraph");
    expect(v[0].where).toBe("§ Power and cooling · new ¶");
  });
  it("a part before any heading", () => {
    const { views: v } = views(DOC, swap("Intro line before any heading.", "Intro line, reworded."));
    expect(v[0].where).toMatch(/^Before any heading/);
    expect(v[0].what).toBe("rewords");
  });
  it("a part inside a list: the place is named, the change is not described (a list item is not a plain paragraph)", () => {
    const { views: v } = views(DOC, swap("- second item", "- the second item, reworded"));
    expect(v[0].where).toBe("§ Power and cooling · list");
    expect(v[0].what).toBe("changes the text");
    expect(views(DOC, swap("- second item", "- second item\n- third item")).views[0].what).toBe("adds a list item");
  });
  it("without the document's text: the plain place, the plain words, spacing and hidden characters still said", () => {
    const { views: v } = views(DOC, swap("far more than the 7820X under all-core load [3].", "about 165 W more [3][4]."), false);
    expect(v[0].where).toBe("near line 8");
    expect(v[0].what).toBe("changes the text");
    expect(views(DOC, swap("far more", "far​ more"), false).views[0].what).toBe("changes hidden characters");
    expect(views(DOC, swap("far more", "far  more"), false).views[0].what).toBe("changes spacing only");
  });
  it("a heading not in sight gives 'near line N', never a guess", () => {
    const parts = [P({ line: 120, oldText: "A line.\n", newText: "A new line.\n", before: "x\ny\nz\n", after: "p\nq\nr\n" })];
    const v = describePart(parts[0], knownOf(parts, null));
    expect(v.where).toBe("near line 120");
    expect(v.what).toBe("changes the text");
  });
  it("the sentence before is shown exactly as it is in the text (a '# line' in code stays '# line'); a real heading is its text without the marks", () => {
    const { views: v } = views(DOC, swap("code line", "changed code line"));
    expect(v[0].before).toBe("# not a heading");
    const { views: w } = views(DOC, swap("The 10980XE draws far more", "The 10980XE draws less"));
    expect(w[0].before).toBe("Power and cooling");   // a real heading: the text, as the canvas shows it
    const { views: x } = views(DOC, swap("before buying.", "before buying. A new sentence."));
    expect(x[0].before).toBe("");            // the part starts with an unchanged sentence: that sentence is the context, no second grey line above it
    const { views: y } = views(DOC, swap("The current cooler", "The present cooler"));
    expect(y[0].before).toBe("The 10980XE draws far more than the 7820X under all-core load [3].");   // it starts with a change: the line above is the context
  });
  it("the plain fallback when no phrase fits", () => {
    const v = describePart(P({ oldText: "same\n", newText: "same\n", before: "a\n", after: "b\n" }), knownOf([], null));
    expect(v.what).toBe("changes the text");
  });
});

describe("baseOf trusts the document text only when every part sits where it says", () => {
  it("accepts the base, refuses a moved-on text, a missing text and a part that disagrees", () => {
    const parts = partsOf(DOC, swap("Last paragraph.", "Last paragraph, new."));
    expect(baseOf(parts, DOC)).not.toBeNull();
    expect(baseOf(parts, "Something else entirely.\n")).toBeNull();
    expect(baseOf(parts, DOC.replace("## Focus", "## Focus\n\nNew"))).toBeNull();
    expect(baseOf(parts, null)).toBeNull();
  });
});

describe("raw: a part that cannot be shown as prose says so and shows the text whole", () => {
  it("a part over the limit", () => {
    const big = "x ".repeat(RAW_LIMIT / 2) + "\n";
    const v = describePart(P({ oldText: big, newText: big + "y\n" }), knownOf([], null));
    expect(v.mode).toBe("raw");
    expect(v.rawWhy).toMatch(/too large/);
    expect(rebuild(v)).toEqual({ old: big, neu: big + "y\n" });
  });
});

describe("pieces and tokens give the text back", () => {
  it("joined, they are the text; invisible characters are named", () => {
    const t = "a​b  c\td\r\n e 🙂 á";
    expect(tokens(t).join("")).toBe(t);
    for (const sp of [false, true]) expect(pieces(t, sp).map((x) => x.t).join("")).toBe(t);
    const m = pieces("a​b", false).filter((x) => x.mark);
    expect(m).toHaveLength(1);
    expect(m[0].mark!.name).toBe("zero-width space");
    expect(pieces("a b\n", false).some((x) => x.mark)).toBe(false);
    expect(pieces("a b\n", true).filter((x) => x.mark).map((x) => x.mark!.show)).toEqual(["·", "↵"]);
  });
});

describe("FIDELITY (property): the old and the new text are rebuilt in full from the view", () => {
  const N = 1500;
  it(`${N} generated changes: every part's view rebuilds its old and new text exactly, with the document known and unknown`, () => {
    let parts = 0;
    let prose = 0;
    for (let seed = 1; seed <= N; seed++) {
      const r = rng(seed);
      const base = doc(r);
      const proposed = r.chance(0.05) ? doc(r) : edit(r, base);
      if (proposed === base) continue;
      const ps = partsOf(base, proposed);
      const known = [baseOf(ps, base), null];
      expect(known[0], "seed " + seed).not.toBeNull();
      const rebuiltNew: string[] = [];
      for (const lines of known) {
        const k = knownOf(ps, lines);
        for (const p of ps) {
          const v = describePart(p, k);
          const back = rebuild(v);
          expect(back.old, `seed ${seed} part ${p.index}: old`).toBe(p.oldText);
          expect(back.neu, `seed ${seed} part ${p.index}: new`).toBe(p.newText);
          expect(v.what.length, "what is never empty").toBeGreaterThan(0);
          expect(v.where.length, "where is never empty").toBeGreaterThan(0);
          parts++;
          if (v.mode === "prose") prose++;
          // every piece of every shown text is whole
          for (const row of v.rows) if (row.k === "chg") for (const side of [row.del, row.ins]) for (const s of side ?? []) expect(pieces(s.t, true).map((x) => x.t).join("")).toBe(s.t);
          if (lines) rebuiltNew.push(p.newText);
        }
      }
      // applying every part's rebuilt new text to the base gives the proposed text (the views lose nothing between them)
      const lines = toLines(base);
      const out: string[] = [];
      let at = 0;
      for (const p of ps) {
        const v = describePart(p, knownOf(ps, baseOf(ps, base)));
        out.push(...lines.slice(at, p.line - 1), rebuild(v).neu);
        at = p.line - 1 + toLines(p.oldText).length;
      }
      out.push(...lines.slice(at));
      expect(out.join(""), "seed " + seed + ": the parts' new texts rebuild the proposal").toBe(proposed);
    }
    expect(parts).toBeGreaterThan(1500);
    expect(prose / parts).toBeGreaterThan(0.99); // the raw fallback is for the exceptional part, not the normal one
  });
  it("whitespace-only and invisible-only edits are never lost or collapsed (a hand-made set)", () => {
    const cases: [string, string][] = [
      ["a b\n", "a  b\n"], ["a b\n", "a\tb\n"], ["a b\n", "a b\n"], ["a b\n", "a​b\n"], ["a b.\n", "a b. \n"], ["a b.\n", "a b.\r\n"], ["a b.\n", "a b."],
      ["a\n", "\n"], ["", "\n"], ["\n", ""], ["a\n\nb\n", "a\n\n\nb\n"], ["​\n", "‌\n"], ["x‮y\n", "xy‮\n"], ["á\n", "á\n"], ["️\n", "\n"],
    ];
    for (const [o, n] of cases) {
      const v = describePart(P({ oldText: o, newText: n, before: "before\n", after: "after\n" }), knownOf([], null));
      const back = rebuild(v);
      expect(back, JSON.stringify([o, n])).toEqual({ old: o, neu: n });
      expect(v.what, JSON.stringify([o, n])).not.toBe("");
    }
  });
});

describe("the server's own splitter agrees with the parts these tests build (drift)", () => {
  it("partsOf carries the response shape: line = start + 1, texts are lines joined, context is up to three lines", () => {
    const base = "a\nb\nc\nd\ne\nf\ng\nh\n";
    const ps = partsOf(base, "a\nb\nc\nD\ne\nf\ng\nh\n");
    expect(ps).toEqual([{ index: 0, line: 4, oldText: "d\n", newText: "D\n", before: "a\nb\nc\n", after: "e\nf\ng\n" }]);
  });
});

// The splitter the generators use is a byte-identical copy of the server's (test/support/changes_hunks.ts): the image build's context holds only the
// app, so the copy travels with it. In a checkout, where the server source is beside the app, this case fails the moment the two differ.
describe("the splitter copy is the server's splitter", () => {
  const server = resolve(__dirname, "../../workbench/src/documents/changes_hunks.ts");
  it.skipIf(!existsSync(server))("byte for byte", () => {
    expect(readFileSync(resolve(__dirname, "support/changes_hunks.ts"), "utf8")).toBe(readFileSync(server, "utf8"));
  });
});

// ── round 3 (T6, T7, T10 and the lead flags) ──
describe("baseOf checks the whole of every part's surroundings (T6, T7)", () => {
  const body = ["a1", "a2", "a3", "a4", "a5", "a6", "a7", "a8", "a9", ""].join("\n");
  const parts = partsOf(body, body.replace("a5", "A5"));
  it("accepts the base; refuses a context after the part that disagrees (T6)", () => {
    expect(baseOf(parts, body)).not.toBeNull();
    const bad = parts.map((p) => ({ ...p, after: "a6\nXX\na8\n" }));
    expect(baseOf(bad, body)).toBeNull();
  });
  it("refuses a short context that is not the start or the end of the text (T7)", () => {
    const shortBefore = parts.map((p) => ({ ...p, before: "a4\n" }));      // the part is at line 5: one line before it cannot be "the start"
    expect(baseOf(shortBefore, body)).toBeNull();
    const shortAfter = parts.map((p) => ({ ...p, after: "a6\n" }));         // more text follows: one line after it cannot be "the end"
    expect(baseOf(shortAfter, body)).toBeNull();
  });
});

describe("the sentence before is the LAST sentence of the nearest line (T10)", () => {
  it("two sentences on the line before: the second", () => {
    const v = describePart(P({ line: 3, oldText: "x\n", newText: "y\n", before: "Intro line.\nFirst one. Second one.\n", after: "" }), knownOf([], null));
    expect(v.before).toBe("Second one.");
  });
});

describe("the leading-space flag is set only for a text that follows a sentence on the same line", () => {
  it("a text at the start of a line never has it; the second sentence does", () => {
    const first = describePart(P({ oldText: "", newText: "    - child\n" }), knownOf([], null));
    const f = first.rows.find((r) => r.k === "chg")!;
    expect(f.k === "chg" && f.leadIns).toBe(false);
    const second = describePart(P({ oldText: "Hello there.\n", newText: "Hello there. More to say.\n" }), knownOf([], null));
    const s = second.rows.find((r) => r.k === "chg")!;
    expect(s.k === "chg" && s.leadIns).toBe(true);
    const next = describePart(P({ oldText: "A.\nB.\n", newText: "A.\n  B.\n" }), knownOf([], null));
    const n = next.rows.find((r) => r.k === "chg");
    expect(n && n.k === "chg" && n.leadIns).toBe(false);     // an indented line: its spaces are indentation, drawn
  });
});
