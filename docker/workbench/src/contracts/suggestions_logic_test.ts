// deno test src/contracts/suggestions_logic_test.ts - rwr-cleanup-scan, pure rules (no database): the address normalisation, the
// duplicate group's stable key, the dead-link week rule, the off-hours window, the rotating slice.
import { assert, assertEquals } from "jsr:@std/assert@1";
import {
  checkStep, DEAD_LINK_FAILS, DEAD_LINK_WINDOW_DAYS, dupKeyOf, groupDuplicates, inWindow, normaliseUrl, parseWindow, pairKey, previewText,
} from "./logic/suggestions.ts";

Deno.test("S1 normaliseUrl: scheme, host case, www, default port, fragment, tracking params, trailing slash and param order all fold", () => {
  const base = normaliseUrl("https://example.com/a/b?x=1&y=2");
  assertEquals(base, "example.com/a/b?x=1&y=2");
  for (const v of [
    "HTTP://Example.COM/a/b/?y=2&x=1#frag", "https://www.example.com:443/a/b?utm_source=n&x=1&y=2", "http://example.com:80/a/b?fbclid=z&y=2&x=1",
  ]) assertEquals(normaliseUrl(v), base, v);
  assert(normaliseUrl("https://example.com/a/c") !== base, "a different path is a different address");
  assert(normaliseUrl("https://example.com/a/b?x=2&y=2") !== base, "a different real parameter is a different address");
  assertEquals(normaliseUrl("https://example.com/"), "example.com/");
});

Deno.test("S1 normaliseUrl: not an http(s) address is null", () => {
  for (const v of ["", "   ", "ftp://x.org/a", "mailto:a@b.c", "not a url", "javascript:alert(1)", null, undefined]) assertEquals(normaliseUrl(v as string), null, String(v));
});

Deno.test("S2 groupDuplicates: same address OR same text joins, the keeper is the earliest, one group has one stable key", () => {
  const items = [
    { id: "b", url: "https://www.x.org/p?utm_x=1", hash: "h1", at: "2026-01-02T00:00:00Z" },
    { id: "a", url: "https://x.org/p", hash: "h2", at: "2026-01-01T00:00:00Z" },
    { id: "c", url: "https://other.org/q", hash: "h2", at: "2026-01-03T00:00:00Z" }, // same text as a
    { id: "d", url: "https://alone.org/", hash: "h9", at: "2026-01-04T00:00:00Z" },
    { id: "e", url: null, hash: null, at: "2026-01-05T00:00:00Z" },
  ];
  const g = groupDuplicates(items);
  assertEquals(g.length, 1);
  assertEquals(g[0].keeper, "a");
  assertEquals(g[0].members.map((m) => m.id).sort(), ["a", "b", "c"]);
  assertEquals(g[0].key, dupKeyOf("a"));
  // a third copy later changes nothing about the key (the keeper stays the earliest)
  const g2 = groupDuplicates([...items, { id: "z", url: "https://x.org/p", hash: "h3", at: "2026-02-01T00:00:00Z" }]);
  assertEquals(g2[0].key, g[0].key);
  assertEquals(g2[0].members.length, 4);
  assertEquals(g2[0].why.sort(), ["same_address", "same_text"]);
});

Deno.test("S2 groupDuplicates: ties on time break on id; a null hash or url never joins", () => {
  const t = "2026-01-01T00:00:00Z";
  const g = groupDuplicates([{ id: "2", url: "https://x.org/", hash: null, at: t }, { id: "1", url: "https://x.org/", hash: null, at: t }]);
  assertEquals(g[0].keeper, "1");
  assertEquals(groupDuplicates([{ id: "1", url: null, hash: null, at: t }, { id: "2", url: null, hash: null, at: t }]), []);
});

Deno.test("S3 pairKey is order-free", () => {
  assertEquals(pairKey("b", "a"), pairKey("a", "b"));
  assert(pairKey("a", "b").startsWith("claimdup:"));
});

const DAY = 24 * 3600 * 1000;
const t0 = Date.parse("2026-03-10T03:00:00Z");
const fail = (reason = "error: the site answered with an HTTP error status") => ({ ok: false as const, reason });

Deno.test("S4 checkStep: three failed checks on three days inside seven days open it; two do not", () => {
  let s = checkStep([], t0, fail());
  assertEquals([s.state, s.checks.length], ["watching", 1]);
  s = checkStep(s.checks, t0 + DAY, fail());
  assertEquals([s.state, s.checks.length], ["watching", 2]);
  s = checkStep(s.checks, t0 + 2 * DAY, fail());
  assertEquals([s.state, s.checks.length], ["open", 3]);
  assertEquals(DEAD_LINK_FAILS, 3);
  assertEquals(DEAD_LINK_WINDOW_DAYS, 7);
});

Deno.test("S4 checkStep: at most one counted check per day (a manual 'Scan again' is not three fast checks)", () => {
  let s = checkStep([], t0, fail());
  s = checkStep(s.checks, t0 + 60_000, fail());
  s = checkStep(s.checks, t0 + 3_600_000, fail());
  assertEquals([s.state, s.checks.length], ["watching", 1]);
});

Deno.test("S4 checkStep: a failure older than the week falls out; a success clears every failure", () => {
  let s = checkStep([], t0, fail());
  s = checkStep(s.checks, t0 + DAY, fail());
  s = checkStep(s.checks, t0 + 8 * DAY, fail()); // the first two are now outside the week
  assertEquals([s.state, s.checks.length], ["watching", 1]);
  const ok = checkStep(s.checks, t0 + 9 * DAY, { ok: true });
  assertEquals([ok.state, ok.checks.length], ["resolved", 0]);
});

Deno.test("S5 off-hours window: 02-05 means local hours 2, 3, 4; a wrapping window works; garbage falls back to 02-05", () => {
  assertEquals(parseWindow("02-05"), { from: 2, to: 5 });
  assertEquals(parseWindow("22-04"), { from: 22, to: 4 });
  assertEquals(parseWindow("nonsense"), { from: 2, to: 5 });
  assertEquals(parseWindow("5-5"), { from: 2, to: 5 });
  const at = (h: number) => new Date(2026, 2, 10, h, 30);
  assertEquals([1, 2, 4, 5, 12].map((h) => inWindow(at(h), parseWindow("02-05"))), [false, true, true, false, false]);
  assertEquals([21, 22, 23, 0, 3, 4].map((h) => inWindow(at(h), parseWindow("22-04"))), [false, true, true, true, true, false]);
});

Deno.test("S6 previewText cuts, collapses white space and strips control characters", () => {
  assertEquals(previewText("a\n\n  b\u0000c", 50), "a b c");
  const p = previewText("x".repeat(500), 200);
  assert(p.length <= 200);
  assertEquals(previewText(null, 10), "");
});

import { limitsFromEnv } from "./logic/suggestions.ts";
Deno.test("S7 limitsFromEnv: a positive integer up to 1000, else the default (nothing)", () => {
  const e = (o: Record<string, string>) => (k: string) => o[k];
  assertEquals(limitsFromEnv(e({})), {});
  assertEquals(limitsFromEnv(e({ WORKBENCH_CLEANUP_SCAN_LINK_CHECKS: "40", WORKBENCH_CLEANUP_SCAN_RESCORES: "7" })), { linkChecks: 40, rescores: 7 });
  for (const bad of ["0", "-1", "1001", "x", "1.5", "", "99999"]) assertEquals(limitsFromEnv(e({ WORKBENCH_CLEANUP_SCAN_LINK_CHECKS: bad })), {}, bad);
});

import { GRACE_DAYS, NEAR_DUP_DISTANCE } from "./logic/suggestions.ts";
Deno.test("S8 the proposed values are tight ones (the operator confirms them): a near-duplicate is under 0.2 cosine distance, a grace period is at least a day", () => {
  assert(NEAR_DUP_DISTANCE > 0 && NEAR_DUP_DISTANCE <= 0.2, String(NEAR_DUP_DISTANCE));
  assert(GRACE_DAYS >= 1);
});

// rwr-cleanup-scan-r2: NEAR_DUP_DISTANCE is a setting (default 0.08), validated; a bad value keeps the default and logs one fixed line that never carries the value
import { NEAR_DUP_MAX, parseNearDup } from "./logic/suggestions.ts";
Deno.test("S9 parseNearDup: a plain decimal in (0, NEAR_DUP_MAX] and nothing else", () => {
  for (const [raw, want] of [["0.08", 0.08], ["0.3", 0.3], [".1", 0.1], [" 0.25 ", 0.25], ["0.5", 0.5], ["0.000001", 0.000001]] as [string, number][]) assertEquals(parseNearDup(raw), want, raw);
  for (const bad of ["", " ", "abc", "0", "0.0", "-0.1", "NaN", "Infinity", "1e-1", "0.08x", "+0.1", "0.51", "1", "2", "99", "100", "0.1.2", "0,1", "0x1", "0.1234567"]) assertEquals(parseNearDup(bad), undefined, JSON.stringify(bad));
  assertEquals(NEAR_DUP_MAX, 0.5);
});
Deno.test("S10 limitsFromEnv reads NEAR_DUP_DISTANCE: unset, empty and blank are the default and silent; a bad value is the default and one fixed line without the value", () => {
  const e = (o: Record<string, string>) => (k: string) => o[k];
  const lines: string[] = [];
  const log = (l: string) => lines.push(l);
  for (const quiet of [undefined, "", "   "]) assertEquals(limitsFromEnv(e(quiet === undefined ? {} : { NEAR_DUP_DISTANCE: quiet }), log), {});
  assertEquals(lines, [], "an unset, empty or blank variable logs nothing");
  assertEquals(limitsFromEnv(e({ NEAR_DUP_DISTANCE: "0.3" }), log), { nearDupDistance: 0.3 });
  assertEquals(lines, []);
  const fixed = new Set<string>();
  for (const bad of ["abc", "0", "-0.1", "NaN", "1e-1", "0.08x", "0.9", "+0.1"]) {
    lines.length = 0;
    assertEquals(limitsFromEnv(e({ NEAR_DUP_DISTANCE: bad }), log), {}, bad);
    assertEquals(lines.length, 1, bad);
    assert(lines[0].includes("NEAR_DUP_DISTANCE") && lines[0].includes("0.08"), lines[0]);
    fixed.add(lines[0]);
  }
  assertEquals(fixed.size, 1, "the same fixed line whatever the rejected value was: it never carries the value");
  for (const secret of ["hunter2", "0.987654"]) {
    lines.length = 0;
    limitsFromEnv(e({ NEAR_DUP_DISTANCE: secret }), log);
    assert(lines.length === 1 && !lines[0].includes(secret));
  }
  assertEquals(limitsFromEnv(e({ NEAR_DUP_DISTANCE: "abc" })), {}, "no logger given: nothing thrown");
  assertEquals(limitsFromEnv(e({ NEAR_DUP_DISTANCE: "0.2", WORKBENCH_CLEANUP_SCAN_LINK_CHECKS: "40" })), { linkChecks: 40, nearDupDistance: 0.2 });
});
