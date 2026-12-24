import { describe, it, expect } from "vitest";
import { workerLimit } from "./worker-limit";

describe("TEST_MAX_WORKERS is an upper limit, never a raise (rw-app-gate-under-load)", () => {
  it("2 processors: vitest's own default is 1, so 6 stays 1", () => { expect(workerLimit("6", 2)).toBe(1); expect(workerLimit("1", 2)).toBe(1); });
  it("4 processors: the default is 3, so 6 stays 3 and 2 lowers it", () => { expect(workerLimit("6", 4)).toBe(3); expect(workerLimit("2", 4)).toBe(2); });
  it("14 and 64 processors: 6 lowers it to 6, 20 lowers 14 to 13 only", () => {
    expect(workerLimit("6", 14)).toBe(6); expect(workerLimit("6", 64)).toBe(6); expect(workerLimit("20", 14)).toBe(13); expect(workerLimit("20", 64)).toBe(20);
  });
  it("one processor: still 1", () => { expect(workerLimit("6", 1)).toBe(1); });
  it("bad values are no limit: empty, unset, words, zero, negative, fractions, exponents, huge", () => {
    for (const bad of [undefined, "", "  ", "abc", "0", "-3", "2.5", "1e3", "0x10", "6 workers", "99999999999999999999"]) expect(workerLimit(bad, 14)).toBeUndefined();
  });
  it("surrounding spaces are fine", () => { expect(workerLimit(" 4 ", 14)).toBe(4); });
});
