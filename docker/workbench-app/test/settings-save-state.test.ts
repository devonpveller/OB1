// The pane head's "Saved" (review 1, B2) is a pure function of what the writers on the pane say (src/screens/settings/save-state.ts), and no writer can be left out:
// the table below, and a guard that finds every component of the Settings folder that shows a save refusal and requires the hook in it.
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { headSays, type SaveStatus } from "../src/screens/settings/save-state";

const ALL: SaveStatus[] = ["idle", "saving", "saved", "refused"];
describe("headSays: the head from what the writers say right now", () => {
  it("the table", () => {
    const T: [SaveStatus[], string][] = [
      [[], ""], [["idle"], ""], [["saved"], "Saved"], [["saving"], ""], [["refused"], ""],
      [["saved", "saved"], "Saved"], [["saved", "idle"], "Saved"], [["saved", "saving"], ""], [["saved", "refused"], ""], [["refused", "saved"], ""],
      [["saving", "refused"], ""], [["idle", "idle", "idle"], ""], [["idle", "saved", "idle"], "Saved"], [["idle", "refused", "saved"], ""],
    ];
    for (const [s, want] of T) expect(headSays(s), JSON.stringify(s)).toBe(want);
  });
  it("every combination of up to four writers: Saved only with a saved writer and no saving or refused one", () => {
    const go = (cur: SaveStatus[], left: number) => {
      const bad = cur.some((x) => x === "saving" || x === "refused"), good = cur.some((x) => x === "saved");
      expect(headSays(cur), JSON.stringify(cur)).toBe(good && !bad ? "Saved" : "");
      if (left) for (const x of ALL) go([...cur, x], left - 1);
    };
    go([], 4);
  });
});

// every component of the Settings folder that can show a refused save (the red "err" alert, or the words "Not saved") says what it shows with useSaveState
const DIR = "src/screens/settings";
const NOT_A_WRITER: Record<string, string> = {
  "Attention.tsx": "the Attention panel is not given the frame's context: its messages are its own and it never puts Saved in the head",
};
describe("a writer cannot be forgotten", () => {
  const chunks = (src: string) => src.split(/\n(?=(?:export )?function [A-Z])/);
  it("every component with a save alert or 'Not saved' calls useSaveState (or is on the short list, with its reason)", () => {
    const bad: string[] = [];
    for (const f of readdirSync(DIR).filter((x) => /\.tsx$/.test(x) && !(x in NOT_A_WRITER))) {
      for (const c of chunks(readFileSync(`${DIR}/${f}`, "utf8"))) {
        if (!/className="err"|Not saved/.test(c)) continue;
        if (!/\buseSaveState\(/.test(c)) bad.push(`${f}: ${/function (\w+)/.exec(c)?.[1] ?? "(top)"}`);
      }
    }
    expect(bad).toEqual([]);
  });
  it("the guard sees a component that shows a refusal and does not tell the head (a planted one)", () => {
    const planted = 'function NewRow() {\n  const [s] = useState("");\n  return <span role="alert" className="err">{s}</span>;\n}\nfunction Other() { return null; }';
    expect(chunks(planted).filter((c) => /className="err"|Not saved/.test(c) && !/\buseSaveState\(/.test(c)).length).toBe(1);
  });
  it("the short list is real: the Attention panel shows messages and has no row callback", () => {
    expect(readFileSync(`${DIR}/Attention.tsx`, "utf8")).toMatch(/setMsg/);
    expect(Object.keys(NOT_A_WRITER)).toEqual(["Attention.tsx"]);
  });
});
