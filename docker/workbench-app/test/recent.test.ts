// lib/recent.ts (rwr-lib-shell, rwr-lib-strip-pin): the Recently viewed list's rules as pure functions - what opening, pinning and the
// closes do to the stored list. The strip keeps SIZE unpinned chips (the person's setting: 5, 8, 10 or 15); a pinned chip (stored as
// `locked: true`) is never evicted and never closed in bulk.
import { describe, it, expect } from "vitest";
import { STRIP_DEFAULT, STRIP_SIZES, pinMax, stripSize, keyOf, openIn, pinIn, unpinAll, closeOne, closeSet, closeIn, titleMemory } from "../src/lib/recent";
import { RECENT_CAP, recentItemProblem, type RecentItem } from "../src/lib/state";

const s = (n: number): RecentItem => ({ kind: "source", id: `s-${n}` });
const ids = (l: RecentItem[]) => l.map((x) => x.id);
const many = (n: number) => Array.from({ length: n }, (_, i) => s(i + 1));

describe("the strip's size", () => {
  it("is 8 until the setting is read, and the registry's cap of 24 leaves room for 24 - size pinned ones", () => {
    expect(STRIP_DEFAULT).toBe(8);
    expect(pinMax()).toBe(16);
    for (const n of STRIP_SIZES) expect(pinMax(n)).toBe(RECENT_CAP - n);
  });
  it("is one of 5, 8, 10, 15: a stored value is that option, or the nearest one, or 8 when it is not a number", () => {
    expect([...STRIP_SIZES]).toEqual([5, 8, 10, 15]);
    for (const n of STRIP_SIZES) expect(stripSize(n)).toBe(n);
    expect(stripSize(24)).toBe(15);
    expect(stripSize(1)).toBe(5);
    expect(stripSize(9)).toBe(8);
    expect(stripSize(null)).toBe(8);
    expect(stripSize("10")).toBe(8);
    expect(stripSize(NaN)).toBe(8);
  });
});

describe("openIn with the person's size", () => {
  it("opening 9 items with size 5 keeps the last 5; with size 15 keeps all 9", () => {
    let a: RecentItem[] = [], b: RecentItem[] = [];
    for (let i = 1; i <= 9; i++) { a = openIn(a, s(i), 5); b = openIn(b, s(i), 15); }
    expect(ids(a)).toEqual(["s-9", "s-8", "s-7", "s-6", "s-5"]);
    expect(b).toHaveLength(9);
  });
  it("a smaller size takes effect at the NEXT open: the list is trimmed to the new size then, pinned chips stay", () => {
    let l: RecentItem[] = many(10).reverse(); // 10 chips, newest s-10
    l = pinIn(l, keyOf(s(1)), true).list;
    l = openIn(l, s(11), 5);
    expect(l.filter((x) => !x.locked)).toHaveLength(5);
    expect(ids(l.filter((x) => !x.locked))).toEqual(["s-11", "s-10", "s-9", "s-8", "s-7"]);
    expect(l.find((x) => x.id === "s-1")?.locked).toBe(true);
  });
  it("whatever the size, what it makes is storable (at most 24)", () => {
    for (const n of STRIP_SIZES) {
      let l: RecentItem[] = [];
      for (let i = 1; i <= 40; i++) { l = openIn(l, s(i), n); if (i <= pinMax(n)) l = pinIn(l, keyOf(s(i)), true, n).list; }
      expect(l.length).toBeLessThanOrEqual(RECENT_CAP);
      for (const x of l) expect(recentItemProblem(x)).toBeNull();
    }
  });
});

describe("unpinAll and closeOne", () => {
  it("unpinAll keeps every chip and its place, and drops every pin", () => {
    const l: RecentItem[] = [s(1), { ...s(2), locked: true }, { ...s(3), locked: true }];
    const u = unpinAll(l);
    expect(ids(u)).toEqual(["s-1", "s-2", "s-3"]);
    expect(u.some((x) => "locked" in x)).toBe(false);
  });
  it("closeOne takes that chip whether it is pinned or not, and no other", () => {
    const l: RecentItem[] = [s(1), { ...s(2), locked: true }, s(3)];
    expect(ids(closeOne(l, keyOf(s(2))))).toEqual(["s-1", "s-3"]);
    expect(ids(closeOne(l, keyOf(s(1))))).toEqual(["s-2", "s-3"]);
    expect(closeOne(l, "source:nope")).toEqual(l);
  });
});

describe("openIn: newest first, the 9th evicts the oldest unpinned chip", () => {
  it("puts a new item first", () => {
    expect(ids(openIn([s(1)], s(2)))).toEqual(["s-2", "s-1"]);
  });
  it("opening 9 items leaves the last 8", () => {
    let l: RecentItem[] = [];
    for (let i = 1; i <= 9; i++) l = openIn(l, s(i));
    expect(ids(l)).toEqual(["s-9", "s-8", "s-7", "s-6", "s-5", "s-4", "s-3", "s-2"]);
  });
  it("a pinned chip is never evicted: 9 more opened and it is still there, with the last 8 unpinned", () => {
    let l: RecentItem[] = openIn([], s(1));
    l = pinIn(l, keyOf(s(1)), true).list;
    for (let i = 2; i <= 10; i++) l = openIn(l, s(i));
    expect(l.filter((x) => !x.locked)).toHaveLength(8);
    expect(l.find((x) => x.id === "s-1")?.locked).toBe(true);
    expect(ids(l.filter((x) => !x.locked))).toEqual(["s-10", "s-9", "s-8", "s-7", "s-6", "s-5", "s-4", "s-3"]);
  });
  it("evicts the OLDEST unlocked one, not the oldest chip: an old pinned chip stays, the oldest unlocked goes", () => {
    const l0: RecentItem[] = [s(5), s(4), { ...s(3), locked: true }, s(2), s(1), s(6), s(7), s(8), s(9)]; // 8 unlocked + 1 locked
    const l = openIn(l0, s(10));
    expect(ids(l)).toEqual(["s-10", "s-5", "s-4", "s-3", "s-2", "s-1", "s-6", "s-7", "s-8"]);
  });
  it("an item already in the strip keeps its place and its lock (no reorder, no duplicate)", () => {
    const l0 = [s(3), { ...s(2), locked: true }, s(1)];
    expect(openIn(l0, s(2))).toEqual(l0);
    expect(openIn(l0, s(1))).toEqual(l0);
  });
  it("returns a new list and never changes the one it was given", () => {
    const l0 = Object.freeze([s(1)]) as RecentItem[];
    expect(() => openIn(l0, s(2))).not.toThrow();
    expect(l0).toHaveLength(1);
  });
  it("what it makes is always storable: at most 24 items, each one the registry accepts", () => {
    let l: RecentItem[] = [];
    for (let i = 1; i <= 40; i++) {
      l = openIn(l, s(i));
      if (i <= 16) l = pinIn(l, keyOf(s(i)), true).list;
    }
    expect(l.length).toBeLessThanOrEqual(RECENT_CAP);
    for (const x of l) expect(recentItemProblem(x)).toBeNull();
  });
});

describe("pinIn", () => {
  it("locks and unlocks a chip; an unpinned chip carries no `locked` key", () => {
    const a = pinIn([s(1), s(2)], keyOf(s(2)), true).list;
    expect(a[1]).toEqual({ kind: "source", id: "s-2", locked: true });
    const b = pinIn(a, keyOf(s(2)), false).list;
    expect(b[1]).toEqual({ kind: "source", id: "s-2" });
    expect("locked" in b[1]).toBe(false);
  });
  it("refuses a 17th pinned chip, with a reason, and changes nothing", () => {
    let l = many(17);
    for (let i = 1; i <= pinMax(); i++) l = pinIn(l, keyOf(s(i)), true).list;
    const r = pinIn(l, keyOf(s(17)), true);
    expect(r.refused).toMatch(/16/);
    expect(r.list).toEqual(l);
  });
  it("an unknown chip changes nothing", () => {
    expect(pinIn([s(1)], "source:nope", true).list).toEqual([s(1)]);
  });
});

describe("the five closes: a pinned chip is never closed in bulk", () => {
  const L: RecentItem[] = [s(1), { ...s(2), locked: true }, s(3), s(4), { ...s(5), locked: true }, s(6)];
  it("one closes that chip; a pinned chip does not close (unlock it first)", () => {
    expect(ids(closeIn(L, "one", keyOf(s(3))))).toEqual(["s-1", "s-2", "s-4", "s-5", "s-6"]);
    expect(closeSet(L, "one", keyOf(s(2)))).toEqual([]);
    expect(closeIn(L, "one", keyOf(s(2)))).toEqual(L);
  });
  it("left closes the unpinned chips before it", () => {
    expect(ids(closeSet(L, "left", keyOf(s(4))))).toEqual(["s-1", "s-3"]);
    expect(ids(closeIn(L, "left", keyOf(s(4))))).toEqual(["s-2", "s-4", "s-5", "s-6"]);
  });
  it("right closes the unpinned chips after it", () => {
    expect(ids(closeSet(L, "right", keyOf(s(3))))).toEqual(["s-4", "s-6"]);
    expect(ids(closeIn(L, "right", keyOf(s(3))))).toEqual(["s-1", "s-2", "s-3", "s-5"]);
  });
  it("others closes every unpinned chip but this one", () => {
    expect(ids(closeIn(L, "others", keyOf(s(3))))).toEqual(["s-2", "s-3", "s-5"]);
  });
  it("all closes every unpinned chip and keeps the locked ones", () => {
    expect(ids(closeIn(L, "all"))).toEqual(["s-2", "s-5"]);
  });
  it("closing on a chip that is not there closes nothing", () => {
    expect(closeSet(L, "left", "source:nope")).toEqual([]);
    expect(closeIn(L, "others", "source:nope")).toEqual(L);
  });
});

describe("the title memory: titles live in memory only, for the person on the page", () => {
  it("remembers a title for a kind and id, and forgets it all when the person changes", () => {
    const m = titleMemory();
    m.remember("source", "s-1", "SRC-SHARED one");
    expect(m.get("source", "s-1")).toBe("SRC-SHARED one");
    expect(m.get("claim", "s-1")).toBeNull();
    m.clear();
    expect(m.get("source", "s-1")).toBeNull();
  });
  it("keeps at most 200 characters of a title and ignores an empty one", () => {
    const m = titleMemory();
    m.remember("source", "a", "x".repeat(500));
    m.remember("source", "b", "   ");
    expect(m.get("source", "a")).toHaveLength(200);
    expect(m.get("source", "b")).toBeNull();
  });
});
