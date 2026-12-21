// The Settings lab fake (e2e/settings.stub.mjs, e2e/settings-fake.mjs, e2e/slot811-rows.json) must not drift from the server (rwr-set-pickers-r2, tester
// round 1, Case 10): this parses the SQL of slot 811 (docker/init-settings-labels.sql) and the list route's columns (workbench/src/settings/store.ts) and
// fails when the fake's registry text, units, divisors, labels, options, retired rows or refusal words differ. It runs in the repo checkout, where the
// server source is beside the app; in the app image build (whose context holds only the app) the server files are absent and these cases are skipped.
import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseSlot811, parseStrictness, parseRetired } from "../e2e/slot811-parse.mjs";
import { SLOT811, STRICTNESS, RETIRED, withSlot811, limitsPhrase, limitsProblem, humanList } from "../e2e/settings-fake.mjs";

const SQL = resolve(__dirname, "../../init-settings-labels.sql");
const STORE = resolve(__dirname, "../../workbench/src/settings/store.ts");
const have = existsSync(SQL) && existsSync(STORE);
const read = (f: string) => readFileSync(f, "utf8").replace(/\r\n/g, "\n");
const JSON_FILE = resolve(__dirname, "../e2e/slot811-rows.json");

describe.skipIf(!have)("the Settings fake is the server's slot 811", () => {
  it("slot811-rows.json is exactly what the SQL says (every row: key, label, help, unit, divisor, merged validation; the strictness key; the retired keys)", () => {
    const sql = read(SQL);
    const file = JSON.parse(readFileSync(JSON_FILE, "utf8"));
    expect(file.rows).toEqual(parseSlot811(sql));
    expect(file.strictness).toEqual(parseStrictness(sql));
    expect(file.retired).toEqual(parseRetired(sql));
    expect(file.rows.length).toBeGreaterThan(25); // the parser found the table, not an empty block
    expect([...SLOT811.keys()].length).toBe(file.rows.length);
    expect(STRICTNESS.key).toBe("research.strictness");
    expect([...RETIRED].sort()).toEqual(["digest.send_time", "podcast.team"]);
  });

  it("every number row carries a unit and every enum row a label for each of its tokens, as the SQL promises (a registry-walk of the fake's own rows)", () => {
    for (const r of SLOT811.values()) {
      const lab = (r.merge as { labels?: Record<string, string>; enum?: string[] }).labels;
      if (r.unit !== null) expect(r.unit.length, r.key).toBeGreaterThan(0);
      expect(r.divisor, r.key).toBeGreaterThan(0);
      if (lab) for (const v of Object.values(lab)) expect(v.length, r.key).toBeGreaterThan(0);
    }
    expect(SLOT811.get("research.max_wall_ms")!.divisor).toBe(60000); // milliseconds stored, minutes shown
  });

  it("the refusal words are the SQL's: the format strings, and the two worked examples the SQL header quotes", () => {
    const sql = read(SQL);
    for (const t of ["'must be %s (%s is not allowed)'", "' to '", "'between '", "' and '", "'at least '", "'at most '", "'must be one of: %s (%s is not a choice)'", "' or '"]) expect(sql, t).toContain(t.replace(/^'|'$/g, "'"));
    expect(sql.replace(/\n-- +/g, " ")).toContain('must be 5, 8, 10 or 15 items (24 is not allowed)"'); // the header comment wraps the line
    expect(sql).toContain('"3 to 30 minutes"');
    const recent = withSlot811({ key: "library.recent_size", type: "integer", validation: { min: 1, max: 24 } });
    expect(limitsProblem(recent, 24)).toBe("must be 5, 8, 10 or 15 items (24 is not allowed)");
    expect(recent.limits).toBe("5, 8, 10 or 15 items");
    const minutes = withSlot811({ key: "podcast.episode_minutes", type: "integer", validation: { min: 3, max: 30 } });
    expect(minutes.limits).toBe("3 to 30 minutes");
    expect(limitsProblem(minutes, 31)).toBe("must be between 3 and 30 minutes (31 is not allowed)");
    expect(limitsProblem(minutes, 30)).toBeNull();
    const wall = withSlot811({ key: "research.max_wall_ms", type: "integer", validation: { min: 60000, max: 1800000 } });
    expect(wall.limits).toBe("1 to 30 minutes");
    expect(limitsProblem(wall, 2700000)).toBe("must be between 1 and 30 minutes (45 is not allowed)"); // stored in ms, worded in minutes
    const depth = withSlot811({ key: "research.default_depth", type: "enum", validation: { enum: ["quick", "standard", "deep"] } });
    expect(limitsProblem(depth, "slow")).toBe("must be one of: Quick, Standard or Deep (slow is not a choice)");
    expect(limitsProblem(depth, "deep")).toBeNull();
    expect(humanList(["a"])).toBe("a");
    expect(humanList(["a", "b"])).toBe("a or b");
    expect(humanList(["a", "b", "c"])).toBe("a, b or c");
    expect(limitsPhrase({ key: "x", type: "string", validation: {} })).toBeNull();
  });

  it("the list route puts unit, unit_divisor (a number, 1 by default) and limits on every row (store.ts), and the fake's rows have all three", () => {
    const store = read(STORE);
    expect(store).toContain("unit: k.unit ?? null, unit_divisor: Number(k.unit_divisor ?? 1) || 1, limits: k.limits ?? null");
    expect(store).toContain("AND NOT retired");
    for (const key of ["research.default_depth", "library.recent_size", "podcast.default_format", "ui.start_screen", "refinery.dormancy_days"]) {
      const r = withSlot811({ key, type: "string", validation: {} });
      expect(Object.keys(r), key).toEqual(expect.arrayContaining(["unit", "unit_divisor", "limits"]));
      expect(typeof r.unit_divisor, key).toBe("number");
    }
    expect(withSlot811({ key: "fx.nothing", type: "enum", validation: {} })).toMatchObject({ unit: null, unit_divisor: 1, limits: null });
  });

  it("the stub applies all of it: it imports the fake, drops retired rows, and runs the limits trigger before the ceiling", () => {
    const stub = read(resolve(__dirname, "../e2e/settings.stub.mjs"));
    expect(stub).toContain('from "./settings-fake.mjs"');
    expect(stub).toContain("RETIRED.has(REGISTRY[i].key)");
    expect(stub).toContain("withSlot811(REGISTRY[i])");
    expect(stub.indexOf("limitsProblem(k, b.value)")).toBeGreaterThan(0);
    expect(stub.indexOf("limitsProblem(k, b.value)")).toBeLessThan(stub.indexOf("CEIL[key] && b.value > CEIL[key].ceiling"));
    expect(stub).not.toMatch(/Ask me before a run reads more than this many pages/); // the label is slot 811's ("Ask me before a run reads more than"), taken from the fake
    expect(stub).toContain("STRICTNESS");
  });
});
