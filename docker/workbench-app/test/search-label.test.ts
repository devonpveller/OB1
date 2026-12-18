// rwr-search-label-r2: the e2e fake's sourceLabel answers the shared case table exactly as the real route does.
// The table is a byte-equal copy of workbench/src/contracts/own_thoughts_label_cases.json (separate Docker build contexts);
// the route's own test (own_thoughts_test.ts) pins the same expectations, and run-own-thoughts-tests.ps1 checks the two copies are equal.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { sourceLabel } from "../e2e/thoughts-fake.mjs";

type C = { name: string; cps: number[] };
const table = JSON.parse(readFileSync(new URL("../e2e/own_thoughts_label_cases.json", import.meta.url), "utf8")) as { blank: C[]; kept: C[]; routeOnly: C[] };
const s = (c: C) => String.fromCodePoint(...c.cps);

describe("thoughts fake sourceLabel (the route's rule)", () => {
  it("has the cases it must pin", () => {
    expect(table.blank.length).toBeGreaterThanOrEqual(40);
    expect(table.kept.length).toBeGreaterThanOrEqual(8);
  });
  for (const c of [...table.blank, ...table.routeOnly]) it(`blank: ${c.name}`, () => expect(sourceLabel(s(c))).toBe(""));
  for (const c of table.kept) it(`kept: ${c.name}`, () => expect(sourceLabel(s(c))).toBe(s(c)));
  it("keeps the old rules", () => {
    expect(Array.from(sourceLabel("x".repeat(500))).length).toBe(60);
    expect(sourceLabel("a\u0000b\nc\u001bd")).toBe("a b c d");
    expect(sourceLabel("<<HL>>Claude<</HL>>")).toBe("Claude");
    expect(sourceLabel("  Open WebUI chat  ")).toBe("Open WebUI chat");
    for (const v of ["", "   ", "\n\t", null, undefined, 7, { a: 1 }]) expect(sourceLabel(v)).toBe("");
  });
});
