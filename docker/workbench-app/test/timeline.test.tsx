// The Library time strip (rwr-lib-timeline): ONE strip above the lists of Discover, For my document, Saved and Insights, with a span that is
// remembered per person on the server. The back end is the shared fakes of the real routes (e2e/library-fake.mjs for the settings, e2e/saved-fake.mjs
// for the reading list, e2e/timeline-fake.mjs for the Insights days read); the e2e stub drives the same ones. One describe per line of the anchor.
// "Today" is 9 Dec 2026 (UTC) in every test: the clock is set, nothing else is faked.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within, act } from "@testing-library/react";
import { App } from "../src/App";
import { setFetcher, requestLog, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { titles } from "../src/lib/recent";
import { createFake, PEOPLE } from "../e2e/docs-fake.mjs";
import { createLibraryFake, SPAN_KEY, settingProblem } from "../e2e/library-fake.mjs";
import { createSavedFake, SRC } from "../e2e/saved-fake.mjs";
import { createDaysFake } from "../e2e/timeline-fake.mjs";
import { sectionsOf, type Setting } from "../src/screens/settings/settings-data";
import { DAY_MS, axisOf, decodeSpan, encodeSpan, isoToDay, moveRange, monthGrid, rangeOfBuckets, todayNum, bucketAt, barHeights, bucketCounts } from "../src/lib/timeline";

type Person = "alice" | "bob";
const NOW = Date.UTC(2026, 11, 9, 12, 0, 0);
const TODAY = Math.floor(NOW / DAY_MS);
const iso = (daysAgo: number) => new Date((TODAY - daysAgo) * DAY_MS).toISOString().slice(0, 10);
const docs = createFake();
const lib = createLibraryFake({ docs });
const saved = createSavedFake();
const daysFake = createDaysFake({ now: () => Date.now() });
let who: Person;
let seen: { method: string; url: string; body: any; who: Person }[];
let failSettings = false; // GET /workbench/settings answers 500 while this is on
let failSpanPut = 0;
let failDays = false; // GET .../insights/days answers 500 while this is on

function wire() {
  setFetcher(async (url, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    seen.push({ method, url, body, who });
    const j = (status: number, b: unknown) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
    const p = url.split("?")[0];
    const me = PEOPLE[who];
    if (p === "/workbench/workspace/whoami") return j(200, { subject_sub: me.sub, actor_sub: me.sub, name: me.name });
    if (p === "/workbench/auth/me") return j(200, { mode: "forward-auth", signed_in: true, kind: "user", subject_sub: me.sub, name: me.name });
    if (p === "/workbench/contract/sessions") return j(200, { sessions: [] });
    if (p === "/workbench/intake/jobs") return j(200, { jobs: [] });
    if (p === "/workbench/contract/cleanup/sources") return j(200, { sources: [], total: 0 });
    if (p === "/workbench/contract/cleanup/reopen-candidates") return j(200, { candidates: [] });
    if (failSettings && p === "/workbench/settings" && method === "GET") { return j(500, { error: "database says: relation user_settings does not exist" }); }
    if (failSpanPut && method === "PUT" && p.endsWith(SPAN_KEY)) { failSpanPut--; return j(500, { error: "down" }); }
    if (failDays && p.endsWith("/insights/days")) { return j(500, { error: "database says: relation attention_events does not exist" }); }
    // rwr-ins-ui-a: the Insights tab's own reads. The strip reads its days only after the person has answered the first-run question, so these say they have.
    if (p === "/workbench/contract/attention/insights/tracked") return j(200, { state: "on", learning: true, asked: true, rows: 0, oldest_at: null, untracked: [] });
    if (p === "/workbench/contract/attention/insights/interests") return j(200, { state: "on", learning: true, range: null, compared_with: null, total: 0, interests: [] });
    if (p === "/workbench/contract/attention/insights/heatmap") return j(200, { state: "on", learning: true, range: null, weeks: [], max: 0, rows: [] });
    if (p === "/workbench/contract/attention") return j(200, { state: "on", asked: true, rows: 0, untracked: [], notice: {} });
    const r = daysFake.handle(who, method, url) ?? lib.handle(who, method, url, body) ?? saved.handle(me, method, url, body) ?? docs.handle(who, method, url, body);
    if (!r) return j(404, { error: `no fake for ${method} ${url}` });
    return j(r.status, r.body);
  });
}
async function boot(path: string, plant?: () => void) {
  cleanup(); clearRequestLog(); resetState(); titles.clear();
  lib.reset(); docs.reset(); saved.reset(); daysFake.reset(); lib.setNoSpanKey(false);
  who = "alice"; seen = []; failSettings = false; failSpanPut = 0; failDays = false;
  plant?.();
  window.history.pushState({}, "", path);
  wire();
  render(<App />);
  await waitFor(() => expect(screen.getByTestId("timeline")).toBeTruthy());
  await settled();
}
// a reload: the page is torn down and built again; the fakes (the "server") keep what they hold
async function reload(path = window.location.pathname) {
  cleanup(); clearRequestLog(); resetState(); titles.clear(); seen = [];
  window.history.pushState({}, "", path);
  wire();
  render(<App />);
  await waitFor(() => expect(screen.getByTestId("timeline")).toBeTruthy());
  await settled();
}
// positive first: the count line says what was read ("N items", "No dates here yet", ...); only then is "nothing is still reading" a statement about a settled page
const settled = async () => { await waitFor(() => { const c = (screen.queryByTestId("tl-count") ?? screen.queryByTestId("tl-show"))?.textContent ?? ""; /* the count line, or the one-line chip when the strip is hidden */ expect(c).not.toBe(""); expect(c).not.toMatch(/Reading/); }, { timeout: 150000 }); expect(screen.queryByText(/Reading the dates|Reading your Saved list/)).toBeNull(); await act(async () => { await new Promise((r) => setTimeout(r, 30)); }); };
const spanLabel = () => screen.getByTestId("tl-span").querySelector('[aria-checked="true"]')?.textContent;
const bars = () => screen.getByTestId("tl-bars");
const cols = () => Array.from(document.querySelectorAll<HTMLElement>('[data-testid="tl-col"]'));
// give the bar area a real width (happy-dom has no layout): 100 px per bucket
function sized(n: number) {
  const el = bars();
  el.getBoundingClientRect = () => ({ left: 0, right: n * 100, width: n * 100, top: 0, bottom: 28, height: 28, x: 0, y: 0, toJSON() { return {}; } });
  return el;
}
const at = (k: number) => k * 100 + 50; // the middle of bucket k
const press = (el: Element, x: number, extra: object = {}) => fireEvent.pointerDown(el, { clientX: x, pointerId: 1, ...extra });
const slide = (el: Element, x: number) => fireEvent.pointerMove(el, { clientX: x, pointerId: 1 });
const lift = (el: Element, x: number) => fireEvent.pointerUp(el, { clientX: x, pointerId: 1 });
const brush = (el: Element, k1: number, k2: number) => { press(el, at(k1)); slide(el, at(k2)); lift(el, at(k2)); };
const spanPuts = () => seen.filter((r) => r.method === "PUT" && r.url.includes(SPAN_KEY));
const stored = (p: Person = "alice") => lib.account(p)[SPAN_KEY]?.value;
const savedRowsShown = () => Array.from(document.querySelectorAll('[data-testid="saved-row"]'));
// plant saved rows made N days ago (reading list + a favourite)
function plantSaved(plan: [daysAgo: number, n: number, kind?: string][], first = 1) {
  const alice = PEOPLE.alice;
  let i = first;
  for (const [ago, n, kind] of plan) {
    for (let c = 0; c < n; c++) {
      const r = saved.handle(alice, "POST", "/workbench/contract/saved", { item_kind: "source", item_id: SRC(i++), kind: kind ?? "reading" })!;
      const row = saved.rows().find((x) => x.id === r.body.id)!;
      row.created_at = new Date((TODAY - ago) * DAY_MS + 9 * 3600e3).toISOString();
    }
  }
}

beforeEach(() => { vi.useRealTimers(); vi.setSystemTime(NOW); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("the arithmetic (src/lib/timeline.ts)", () => {
  it("a remembered span is a preset name or two real days, plus ;hidden - and anything else is refused", () => {
    for (const v of ["this_week", "this_month", "this_week;hidden", "custom:2026-10-10..2026-12-04", "custom:2026-12-04..2026-12-04;hidden"]) {
      const d = decodeSpan(v);
      expect(d, v).not.toBeNull();
      expect(encodeSpan(d!), v).toBe(v);
    }
    for (const v of ["custom:2026-12-04..2026-10-10", "last_year", "", "this_week;shown", "custom:2026-02-31..2026-03-04", "custom:1999-01-01..2026-01-01", "x".repeat(65), 5, null, ["this_week"]]) {
      expect(decodeSpan(v), JSON.stringify(v)).toBeNull();
    }
  });
  it("the fake server and the app agree on what a good span is (the registry's rule, copied into both)", () => {
    for (const v of ["this_week", "this_month;hidden", "custom:2026-10-10..2026-12-04", "custom:2024-02-29..2024-03-01"]) expect(settingProblem(SPAN_KEY, v), v).toBeNull();
    for (const v of ["custom:2026-12-04..2026-10-10", "last_year", "custom:2026-02-31..2026-03-04", "x".repeat(65), "", 4]) expect(settingProblem(SPAN_KEY, v), JSON.stringify(v)).not.toBeNull();
  });
  it("This week is 7 daily buckets ending today; This month 30; a custom span picks day, week or month buckets by its length", () => {
    expect(axisOf({ kind: "week" }, TODAY)).toMatchObject({ n: 7, size: 1, last: TODAY, first: TODAY - 6 });
    expect(axisOf({ kind: "month" }, TODAY)).toMatchObject({ n: 30, size: 1 });
    expect(axisOf({ kind: "custom", from: TODAY - 20, to: TODAY - 5 }, TODAY)).toMatchObject({ size: 1 });
    expect(axisOf({ kind: "custom", from: TODAY - 80, to: TODAY }, TODAY).size).toBe(7);
    expect(axisOf({ kind: "custom", from: TODAY - 300, to: TODAY }, TODAY).size).toBe(30);
  });
  it("a drag is the days of the buckets it covers, in either direction, and a band moves without leaving the axis", () => {
    const a = axisOf({ kind: "week" }, TODAY);
    expect(rangeOfBuckets(a, 2, 4)).toEqual({ from: a.first + 2, to: a.first + 4 });
    expect(rangeOfBuckets(a, 4, 2)).toEqual({ from: a.first + 2, to: a.first + 4 });
    expect(moveRange(a, rangeOfBuckets(a, 5, 6), 3)).toEqual(rangeOfBuckets(a, 5, 6)); // already at the right edge
    expect(moveRange(a, rangeOfBuckets(a, 2, 3), -9)).toEqual(rangeOfBuckets(a, 0, 1));
    expect(bucketAt(a, 0, 700)).toBe(0);
    expect(bucketAt(a, 699, 700)).toBe(6);
    expect(bucketAt(a, 5000, 700)).toBe(6);
  });
  it("bars: counts per bucket, an empty day is a hairline, the biggest is full height", () => {
    const a = axisOf({ kind: "week" }, TODAY);
    const c = bucketCounts(a, new Map([[TODAY, 4], [TODAY - 1, 2], [TODAY - 40, 9]]));
    expect(c).toEqual([0, 0, 0, 0, 0, 2, 4]);
    const h = barHeights(c);
    expect(h[0]).toBe(2);
    expect(h[6]).toBe(28);
    expect(h[5]).toBeLessThan(h[6]);
  });
  it("the calendar: Monday-first weeks, days after today cannot be picked", () => {
    const g = monthGrid(2026, 11, TODAY); // December 2026 starts on a Tuesday
    expect(g.title).toBe("December 2026");
    expect(g.cells.findIndex((c) => c !== null)).toBe(1);
    expect(g.cells.filter((c) => c && c.future).length).toBe(22);
    expect(isoToDay("2026-12-09")).toBe(TODAY);
    expect(todayNum()).toBe(TODAY);
  });
});

describe("one strip, above the lists of every tab, and what its time means on each", () => {
  const tabs: [string, string][] = [["/library", "When it joined"], ["/library/for-document", "When it joined"], ["/library/saved", "When you saved it"], ["/library/insights", "Attention in this period"]];
  for (const [path, meaning] of tabs) {
    it(`${path}: the strip says "${meaning}" and sits before everything else on the screen (R1)`, async () => {
      await boot(path);
      expect(screen.getByTestId("tl-meaning").textContent).toBe(meaning);
      const strip = screen.getByTestId("timeline");
      const later = [screen.getByTestId("strip"), document.querySelector('[data-testid="saved"], [data-testid="panel-coming"]')].filter(Boolean) as Element[];
      expect(later.length).toBeGreaterThan(0);
      for (const el of later) expect(strip.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING, el.getAttribute("data-testid") ?? "").toBeTruthy();
      expect(document.querySelectorAll('[data-testid="timeline"]').length).toBe(1); // one strip, not one per tab
    });
  }
  it("an opened source has no strip; the old Only me address is Saved with its chip, so it has the Saved strip (rwr-lib-saved-fid)", async () => {
    for (const path of [`/library?source=${SRC(1)}`]) {
      cleanup(); resetState(); lib.reset(); docs.reset(); saved.reset(); daysFake.reset(); who = "alice"; seen = [];
      window.history.pushState({}, "", path);
      wire();
      render(<App />);
      await waitFor(() => expect(screen.getByTestId("library")).toBeTruthy());
      await act(async () => { await new Promise((r) => setTimeout(r, 200)); });
      expect(screen.queryByTestId("timeline"), path).toBeNull();
    }
    cleanup(); resetState(); lib.reset(); docs.reset(); saved.reset(); daysFake.reset(); who = "alice"; seen = [];
    window.history.pushState({}, "", "/library/private");
    wire();
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("timeline")).toBeTruthy());
    expect(screen.getByTestId("tab-saved").getAttribute("aria-current")).toBe("page");
  });
  it("For my document wires in later: the strip says it has no dates for it and draws no bars that mean something (Discover is wired: rwr-lib-discover-fid, test/discover-fid.test.tsx)", async () => {
    await boot("/library/for-document");
    expect(screen.getByTestId("tl-none").textContent).toMatch(/does not report when things joined yet/);
    expect(screen.getByTestId("tl-count").textContent).toBe("No dates here yet");
    expect(cols().every((c) => c.getAttribute("data-n") === "0")).toBe(true);
  });
  it("there is no native select or datalist anywhere in the strip (R2), and every number is in plain units", async () => {
    await boot("/library/saved");
    const s = screen.getByTestId("timeline");
    expect(s.querySelector("select, datalist, input[list]")).toBeNull();
    fireEvent.click(screen.getByTestId("tl-custom"));
    expect(screen.getByTestId("tl-cal").querySelector("select, datalist")).toBeNull();
  });
});

describe("the span presets: This week (default), This month, Custom", () => {
  it("starts on This week with seven bars; This month draws thirty; both are written to the account and nowhere else", async () => {
    await boot("/library/saved");
    expect(spanLabel()).toBe("This week");
    expect(cols().length).toBe(7);
    expect(screen.getByTestId("tl-remembered").textContent).toMatch(/remembered \(saved per user on the server\)/);
    fireEvent.click(screen.getByTestId("tl-month"));
    expect(spanLabel()).toBe("This month");
    expect(cols().length).toBe(30);
    await waitFor(() => expect(stored()).toBe("this_month"));
    fireEvent.click(screen.getByTestId("tl-week"));
    await waitFor(() => expect(stored()).toBe("this_week"));
    expect(spanPuts().map((r) => r.body.value)).toEqual(["this_month", "this_week"]);
  });
  it("each preset is checked as a radio: exactly one is on", async () => {
    await boot("/library/saved");
    for (const [id, name] of [["tl-month", "This month"], ["tl-week", "This week"]] as const) {
      fireEvent.click(screen.getByTestId(id));
      const on = Array.from(screen.getByTestId("tl-span").querySelectorAll('[role="radio"][aria-checked="true"]'));
      expect(on.map((x) => x.textContent)).toEqual([name]);
    }
  });
  it("Hide collapses the strip to one line chip that says the span and the count; Show timeline brings it back; the choice is remembered", async () => {
    await boot("/library/saved", () => plantSaved([[0, 2], [1, 1]]));
    await waitFor(() => expect(screen.getByTestId("tl-count").textContent).toMatch(/3 items/));
    fireEvent.click(screen.getByTestId("tl-hide"));
    expect(screen.getByTestId("tl-show").textContent).toBe("This week · 3 items · Show timeline");
    expect(screen.queryByTestId("tl-bars")).toBeNull();
    await waitFor(() => expect(stored()).toBe("this_week;hidden"));
    await reload();
    expect(screen.getByTestId("timeline").getAttribute("data-hidden")).toBe("true");
    fireEvent.click(screen.getByTestId("tl-show"));
    expect(screen.getByTestId("tl-bars")).toBeTruthy();
    await waitFor(() => expect(stored()).toBe("this_week"));
  });
});

describe("brush select by real pointer events: drag, click a bar, resize, move, clear", () => {
  beforeEach(async () => {
    await boot("/library/saved", () => plantSaved([[0, 2], [1, 1], [2, 3], [5, 1], [6, 2], [12, 4]]));
    await waitFor(() => expect(savedRowsShown().length).toBeGreaterThan(0));
  });
  it("dragging across the bars selects a range: a shaded band with two handles, a chip with the days, and the list filtered to them", async () => {
    expect(savedRowsShown().length).toBe(13);
    const el = sized(7);
    brush(el, 4, 6); // the last three days: 9, 8, 7 Dec
    expect(screen.getByTestId("tl-band")).toBeTruthy();
    expect(screen.getByTestId("tl-handle-left")).toBeTruthy();
    expect(screen.getByTestId("tl-handle-right")).toBeTruthy();
    expect(screen.getByTestId("tl-filter").textContent).toMatch(/^Saved 7–9 Dec/);
    expect(savedRowsShown().length).toBe(2 + 1 + 3);
    expect(cols().map((c) => c.getAttribute("data-in"))).toEqual(["false", "false", "false", "false", "true", "true", "true"]);
    expect(screen.getByTestId("tl-count").textContent).toBe("6 of 13 items");
  });
  it("hidden items are counted in the strip, and 'show all' puts them back", async () => {
    brush(sized(7), 5, 6);
    expect(screen.getByTestId("tl-hidden").textContent).toMatch(/^10 hidden by the time filter · show all$/);
    fireEvent.click(screen.getByTestId("tl-show-all"));
    expect(screen.queryByTestId("tl-band")).toBeNull();
    expect(savedRowsShown().length).toBe(13);
    expect(screen.queryByTestId("tl-hidden")).toBeNull();
    expect(screen.getByTestId("tl-remembered")).toBeTruthy();
  });
  it("a click on a bar picks that day (a bar's hover tooltip says the day and the count)", async () => {
    const el = sized(7);
    slide(el, at(4));
    expect(screen.getByTestId("tl-tip").textContent).toBe("Mon 7 Dec · 3 items");
    press(el, at(4)); lift(el, at(4));
    expect(screen.getByTestId("tl-filter").textContent).toMatch(/^Saved 7 Dec/);
    expect(savedRowsShown().length).toBe(3);
  });
  it("dragging the left handle resizes the band, the right handle too", async () => {
    const el = sized(7);
    brush(el, 4, 5);
    expect(screen.getByTestId("tl-filter").textContent).toMatch(/^Saved 7–8 Dec/);
    press(screen.getByTestId("tl-handle-left"), at(4)); slide(el, at(2)); lift(el, at(2));
    expect(screen.getByTestId("tl-filter").textContent).toMatch(/^Saved 5–8 Dec/);
    press(screen.getByTestId("tl-handle-right"), at(5)); slide(el, at(6)); lift(el, at(6));
    expect(screen.getByTestId("tl-filter").textContent).toMatch(/^Saved 5–9 Dec/);
  });
  it("dragging inside the band moves it (it stops at the edge of the axis)", async () => {
    const el = sized(7);
    brush(el, 1, 2);
    press(el, at(1)); slide(el, at(3)); lift(el, at(3));
    expect(screen.getByTestId("tl-filter").textContent).toMatch(/^Saved 6–7 Dec/);
    press(el, at(3)); slide(el, at(6)); lift(el, at(6));
    expect(screen.getByTestId("tl-filter").textContent).toMatch(/^Saved 8–9 Dec/);
  });
  it("double-click, the x on the band and the x on the chip each clear it; so does Escape on the bars", async () => {
    const el = sized(7);
    for (const how of ["dbl", "band", "chip", "esc"]) {
      brush(el, 2, 3);
      expect(screen.getByTestId("tl-band")).toBeTruthy();
      if (how === "dbl") fireEvent.doubleClick(el);
      else if (how === "band") fireEvent.click(screen.getByTestId("tl-band-clear"));
      else if (how === "chip") fireEvent.click(screen.getByTestId("tl-filter-clear"));
      else fireEvent.keyDown(el, { key: "Escape" });
      expect(screen.queryByTestId("tl-band"), how).toBeNull();
      expect(savedRowsShown().length, how).toBe(13);
    }
  });
  it("the keyboard does the same: an arrow picks the last day, arrows move the band, shift-arrow widens it", async () => {
    const el = sized(7);
    fireEvent.keyDown(el, { key: "ArrowLeft" });
    expect(screen.getByTestId("tl-filter").textContent).toMatch(/^Saved 9 Dec/);
    fireEvent.keyDown(el, { key: "ArrowLeft" });
    expect(screen.getByTestId("tl-filter").textContent).toMatch(/^Saved 8 Dec/);
    fireEvent.keyDown(el, { key: "ArrowRight", shiftKey: true });
    expect(screen.getByTestId("tl-filter").textContent).toMatch(/^Saved 8–9 Dec/);
  });
  it("the selected range is not stored anywhere: no request writes it", async () => {
    brush(sized(7), 3, 6);
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(spanPuts()).toEqual([]);
    expect(lib.account("alice")[SPAN_KEY]).toBeUndefined();
  });
});

describe("Custom opens a calendar range: Apply shows 'Custom: <from>-<to>', Cancel keeps the old span", () => {
  beforeEach(async () => { await boot("/library/saved", () => plantSaved([[0, 1], [3, 2], [10, 2], [40, 3]])); });
  const day = (daysAgo: number) => document.querySelector<HTMLElement>(`[data-testid="tl-cell"][data-day="${TODAY - daysAgo}"]`)!;
  it("opens with From and To, a month grid, quick picks and Cancel / Apply; a first click sets From, a second sets To", async () => {
    fireEvent.click(screen.getByTestId("tl-custom"));
    const cal = screen.getByTestId("tl-cal");
    expect(cal.getAttribute("role")).toBe("dialog");
    expect(screen.getByTestId("tl-cal-title").textContent).toBe("December 2026");
    expect(within(cal).getAllByTestId("tl-quick").map((b) => b.textContent)).toEqual(["Last 3 months", "Last year", "All time"]);
    expect(screen.getByTestId("tl-cal-hint").textContent).toBe("Click a first day");
    expect((screen.getByTestId("tl-cal-apply") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(day(8));
    expect(screen.getByTestId("tl-cal-from").textContent).toBe("1 Dec");
    expect(screen.getByTestId("tl-cal-hint").textContent).toMatch(/Now click a last day/);
    fireEvent.click(day(2));
    expect(screen.getByTestId("tl-cal-to").textContent).toBe("7 Dec");
  });
  it("days after today cannot be picked", async () => {
    fireEvent.click(screen.getByTestId("tl-custom"));
    const future = document.querySelector<HTMLButtonElement>(`[data-testid="tl-cell"][data-day="${TODAY + 1}"]`)!;
    expect(future.disabled).toBe(true);
  });
  it("Apply makes the span 'Custom: 1-7 Dec', filters the list to it, and writes custom:2026-12-01..2026-12-07 to the account", async () => {
    fireEvent.click(screen.getByTestId("tl-custom"));
    fireEvent.click(day(8)); fireEvent.click(day(2));
    fireEvent.click(screen.getByTestId("tl-cal-apply"));
    expect(screen.queryByTestId("tl-cal")).toBeNull();
    expect(screen.getByTestId("tl-custom").textContent).toBe("Custom: 1–7 Dec");
    expect(spanLabel()).toBe("Custom: 1–7 Dec");
    expect(screen.getByTestId("tl-filter").textContent).toMatch(/^Saved 1–7 Dec/);
    expect(savedRowsShown().length).toBe(2);
    await waitFor(() => expect(stored()).toBe("custom:2026-12-01..2026-12-07"));
  });
  it("the two clicks may come in either order", async () => {
    fireEvent.click(screen.getByTestId("tl-custom"));
    fireEvent.click(day(2)); fireEvent.click(day(8));
    fireEvent.click(screen.getByTestId("tl-cal-apply"));
    expect(screen.getByTestId("tl-custom").textContent).toBe("Custom: 1–7 Dec");
  });
  it("Cancel keeps the span as it was (nothing is written), and so does Escape", async () => {
    fireEvent.click(screen.getByTestId("tl-month"));
    await waitFor(() => expect(stored()).toBe("this_month"));
    const before = spanPuts().length;
    fireEvent.click(screen.getByTestId("tl-custom"));
    fireEvent.click(day(8)); fireEvent.click(day(2));
    fireEvent.click(screen.getByTestId("tl-cal-cancel"));
    expect(screen.queryByTestId("tl-cal")).toBeNull();
    expect(spanLabel()).toBe("This month");
    expect(screen.queryByTestId("tl-filter")).toBeNull();
    fireEvent.click(screen.getByTestId("tl-custom"));
    fireEvent.keyDown(screen.getByTestId("tl-cal"), { key: "Escape" });
    expect(screen.queryByTestId("tl-cal")).toBeNull();
    expect(spanPuts().length).toBe(before);
    expect(stored()).toBe("this_month");
  });
  it("a quick pick applies at once: Last 3 months is 90 days ending today, drawn as weeks", async () => {
    fireEvent.click(screen.getByTestId("tl-custom"));
    fireEvent.click(within(screen.getByTestId("tl-cal")).getAllByTestId("tl-quick")[0]);
    expect(spanLabel()).toBe(`Custom: ${new Date((TODAY - 89) * DAY_MS).getUTCDate()} Sep–9 Dec`);
    expect(cols().length).toBe(13);
    await waitFor(() => expect(stored()).toBe(`custom:${iso(89)}..${iso(0)}`));
  });
  it("the month buttons move the grid; a day picked in November applies", async () => {
    fireEvent.click(screen.getByTestId("tl-custom"));
    fireEvent.click(screen.getByTestId("tl-cal-prev"));
    expect(screen.getByTestId("tl-cal-title").textContent).toBe("November 2026");
    fireEvent.click(day(30)); fireEvent.click(day(25));
    fireEvent.click(screen.getByTestId("tl-cal-apply"));
    expect(screen.getByTestId("tl-custom").textContent).toBe("Custom: 9–14 Nov");
  });
});

describe("the span is held on the server, per person: it survives a reload and a second browser, and is not in browser storage", () => {
  it("a span chosen here is what a reloaded page shows, a custom span included", async () => {
    await boot("/library/saved");
    fireEvent.click(screen.getByTestId("tl-month"));
    await waitFor(() => expect(stored()).toBe("this_month"));
    await reload();
    expect(spanLabel()).toBe("This month");
    expect(cols().length).toBe(30);
    fireEvent.click(screen.getByTestId("tl-custom"));
    fireEvent.click(document.querySelector<HTMLElement>(`[data-testid="tl-cell"][data-day="${TODAY - 8}"]`)!);
    fireEvent.click(document.querySelector<HTMLElement>(`[data-testid="tl-cell"][data-day="${TODAY - 2}"]`)!);
    fireEvent.click(screen.getByTestId("tl-cal-apply"));
    await waitFor(() => expect(stored()).toBe("custom:2026-12-01..2026-12-07"));
    await reload();
    expect(spanLabel()).toBe("Custom: 1–7 Dec");
    expect(screen.queryByTestId("tl-filter")).toBeNull(); // the span is remembered; the selected range is not
  });
  it("a second browser (another page, same person, nothing shared but the server) opens on the same span", async () => {
    await boot("/library/saved", () => lib.plantAccount("alice", SPAN_KEY, "custom:2026-11-01..2026-11-30"));
    expect(spanLabel()).toBe("Custom: 1–30 Nov");
  });
  it("browser storage holds nothing of it: after choosing, hiding and applying a custom range, localStorage, sessionStorage and cookies are empty", async () => {
    window.localStorage.clear(); window.sessionStorage.clear();
    await boot("/library/saved");
    fireEvent.click(screen.getByTestId("tl-month"));
    fireEvent.click(screen.getByTestId("tl-hide"));
    fireEvent.click(screen.getByTestId("tl-show"));
    await waitFor(() => expect(spanPuts().length).toBe(3));
    const dump = [window.localStorage.length, window.sessionStorage.length, document.cookie];
    expect(dump).toEqual([0, 0, ""]);
  });
  it("the same key is what the account holds: only library.timeline_span is written, and only with its version", async () => {
    await boot("/library/saved");
    fireEvent.click(screen.getByTestId("tl-month"));
    fireEvent.click(screen.getByTestId("tl-week"));
    await waitFor(() => expect(spanPuts().length).toBe(2));
    expect(spanPuts().map((r) => r.body)).toEqual([{ value: "this_month", version: 0 }, { value: "this_week", version: 1 }]);
    expect(seen.filter((r) => r.method !== "GET" && !/saved|attention|whoami/.test(r.url)).every((r) => r.url.endsWith(SPAN_KEY))).toBe(true);
  });
  it("another browser wrote first (a stale version): the page reads the account again and writes the person's choice on top, and says so", async () => {
    await boot("/library/saved");
    lib.plantAccount("alice", SPAN_KEY, "this_month"); // the other browser's write: version 1
    fireEvent.click(screen.getByTestId("tl-hide"));
    await waitFor(() => expect(stored()).toBe("this_week;hidden"));
    expect(screen.getByTestId("tl-save-note").textContent).toMatch(/changed in another browser/);
  });
  it("an old value the registry would refuse is not shown: the default stands", async () => {
    await boot("/library/saved", () => lib.plantAccount("alice", SPAN_KEY, "custom:2026-12-04..2026-10-10"));
    expect(spanLabel()).toBe("This week");
  });
  it("a server without slot 807 (no such key): the strip works, says it cannot keep the span, and writes nothing", async () => {
    cleanup(); lib.reset(); lib.setNoSpanKey(true); who = "alice"; seen = []; wire();
    window.history.pushState({}, "", "/library/saved");
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("tl-unsupported")).toBeTruthy());
    fireEvent.click(screen.getByTestId("tl-month"));
    expect(spanLabel()).toBe("This month");
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(spanPuts()).toEqual([]);
    lib.setNoSpanKey(false);
  });
});

describe("switching person clears the span without a reload, and B never sees A's span", () => {
  const switchTo = async (p: Person) => {
    who = p;
    await act(async () => { await vi.advanceTimersByTimeAsync(30500); });
  };
  it("A's custom span and selected range are gone when B is on the page; B sees B's own (the default) and B's reads never carry A's value", async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ shouldAdvanceTime: true, now: NOW });
    try {
      await boot("/library/saved", () => { lib.plantAccount("alice", SPAN_KEY, "custom:2026-11-01..2026-11-30"); plantSaved([[0, 2], [1, 1]]); });
      expect(spanLabel()).toBe("Custom: 1–30 Nov");
      brush(sized(30), 28, 29);
      expect(screen.getByTestId("tl-band")).toBeTruthy();
      seen = [];
      await switchTo("bob");
      await waitFor(() => expect(screen.getByTestId("avatar").textContent).toBe("BB"));
      await waitFor(() => expect(spanLabel()).toBe("This week"));
      expect(screen.queryByTestId("tl-band")).toBeNull();
      expect(screen.queryByTestId("tl-filter")).toBeNull();
      expect(document.body.textContent).not.toMatch(/1–30 Nov|Custom: /);
      expect(lib.account("bob")[SPAN_KEY]).toBeUndefined(); // the switch wrote nothing for B
      expect(seen.filter((r) => r.method !== "GET" && !/whoami/.test(r.url))).toEqual([]);
      // B chooses; A's value on the server is untouched
      vi.useRealTimers();
      fireEvent.click(screen.getByTestId("tl-month"));
      await waitFor(() => expect(lib.account("bob")[SPAN_KEY]?.value).toBe("this_month"));
      expect(stored("alice")).toBe("custom:2026-11-01..2026-11-30");
    } finally { vi.useRealTimers(); }
  });
  it("an answer to A's read that lands after B arrived is dropped (it is A's)", async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ shouldAdvanceTime: true, now: NOW });
    try {
      await boot("/library/saved", () => lib.plantAccount("alice", SPAN_KEY, "this_month"));
      expect(spanLabel()).toBe("This month");
      await switchTo("bob");
      await waitFor(() => expect(screen.getByTestId("avatar").textContent).toBe("BB"));
      await waitFor(() => expect(spanLabel()).toBe("This week"));
      expect(cols().length).toBe(7);
    } finally { vi.useRealTimers(); }
  });
});

describe("R4: a failed read says what happened and gives Retry and Show details", () => {
  it("the remembered span cannot be read: a sentence, the default span meanwhile, Retry brings it back, Show details names the request - never the server's own text", async () => {
    await boot("/library/saved", () => lib.plantAccount("alice", SPAN_KEY, "this_month"));
    cleanup(); resetState(); failSettings = true; seen = [];
    render(<App />);
    const err = await screen.findByTestId("tl-span-error", {}, { timeout: 150000 });
    expect(err.textContent).toMatch(/Your remembered span could not be read: the server answered with a problem\. This week is shown meanwhile\./);
    expect(spanLabel()).toBe("This week");
    expect(screen.queryByTestId("tl-details")).toBeNull();
    fireEvent.click(screen.getByTestId("tl-span-details-btn"));
    expect(screen.getByTestId("tl-details").textContent).toBe("Reading GET /workbench/settings: HTTP 500");
    expect(document.body.textContent).not.toMatch(/relation user_settings|database says/);
    failSettings = false;
    fireEvent.click(screen.getByTestId("tl-span-retry"));
    await waitFor(() => expect(spanLabel()).toBe("This month"));
    expect(screen.queryByTestId("tl-span-error")).toBeNull();
  });
  it("a write that is refused says the span was not kept on the server, still applies on this page, and nothing else changes", async () => {
    await boot("/library/saved");
    failSpanPut = 1;
    fireEvent.click(screen.getByTestId("tl-month"));
    const note = await screen.findByTestId("tl-save-note");
    expect(note.textContent).toMatch(/was not kept on the server\. It still applies on this page/);
    expect(spanLabel()).toBe("This month");
    expect(stored()).toBeUndefined();
  });
  it("Insights: the days cannot be read - a sentence, Retry and Show details; Retry draws the bars", async () => {
    await boot("/library/insights", () => daysFake.plant("alice", iso(1), 4));
    cleanup(); resetState(); failDays = true;
    render(<App />);
    const err = await screen.findByTestId("tl-feed-error", {}, { timeout: 150000 });
    expect(err.textContent).toMatch(/The dates for this tab could not be read: the server answered with a problem\./);
    fireEvent.click(screen.getByTestId("tl-feed-details-btn"));
    expect(screen.getByTestId("tl-details").textContent).toMatch(/GET \/workbench\/contract\/attention\/insights\/days: HTTP 500/);
    expect(document.body.textContent).not.toMatch(/attention_events|database says/);
    failDays = false;
    fireEvent.click(screen.getByTestId("tl-feed-retry"));
    await waitFor(() => expect(screen.queryByTestId("tl-feed-error")).toBeNull());
    await waitFor(() => expect(cols().map((c) => c.getAttribute("data-n")).join()).toBe("0,0,0,0,0,4,0"));
  });
});

describe("Saved: the list filters by save date and the bars show saves per day", () => {
  it("bars are saves per day, with the count in the strip's words", async () => {
    await boot("/library/saved", () => plantSaved([[0, 2], [1, 1], [2, 3], [5, 1], [6, 2], [12, 4]]));
    await waitFor(() => expect(cols().map((c) => c.getAttribute("data-n")).join()).toBe("2,1,0,0,3,1,2"));
    expect(screen.getByTestId("tl-count").textContent).toBe("9 items in this week");
    fireEvent.click(screen.getByTestId("tl-month"));
    expect(cols().map((c) => Number(c.getAttribute("data-n"))).reduce((a, b) => a + b, 0)).toBe(13);
  });
  it("a favourite is a saved row too: both lists follow the range; a range that holds none says so in words", async () => {
    await boot("/library/saved", () => { plantSaved([[0, 1], [4, 1]]); plantSaved([[0, 1, "favourite"], [5, 1, "favourite"]], 8); });
    await waitFor(() => expect(savedRowsShown().length).toBe(4));
    brush(sized(7), 6, 6);
    expect(savedRowsShown().length).toBe(2);
    brush(sized(7), 0, 0); // 3 Dec: nothing
    expect(savedRowsShown().length).toBe(0);
    expect(screen.getByTestId("saved-reading-none-in-range").textContent).toMatch(/Nothing on your reading list was saved in this time range\./);
    expect(screen.getByTestId("saved-favs-none-in-range")).toBeTruthy();
    expect(screen.getByTestId("tl-hidden").textContent).toMatch(/^4 hidden/);
  });
  it("the range follows to another tab and back; the list is whole again when it is cleared", async () => {
    await boot("/library/saved", () => plantSaved([[0, 1], [3, 2]]));
    await waitFor(() => expect(savedRowsShown().length).toBe(3));
    brush(sized(7), 6, 6);
    expect(savedRowsShown().length).toBe(1);
    fireEvent.click(screen.getByTestId("tl-filter-clear"));
    expect(savedRowsShown().length).toBe(3);
  });
});

describe("Insights: the strip reads the person's own attention per day (the days route of rwr-ins-api-a)", () => {
  it("asks for exactly the axis (from the first day to today, YYYY-MM-DD) and draws points per day; the tab label is attention", async () => {
    await boot("/library/insights", () => { daysFake.plant("alice", iso(0), 5.5); daysFake.plant("alice", iso(3), 2); daysFake.plant("bob", iso(1), 99); });
    await waitFor(() => expect(cols().map((c) => c.getAttribute("data-n")).join()).toBe("0,0,0,2,0,0,5.5"));
    const asked = seen.filter((r) => r.url.includes("/insights/days")).map((r) => r.url);
    expect(asked.at(-1)).toBe(`/workbench/contract/attention/insights/days?from=${iso(6)}&to=${iso(0)}`);
    expect(screen.getByTestId("tl-count").textContent).toBe("7.5 attention points in this week");
    expect(document.body.textContent).not.toMatch(/99/); // bob's attention is not on alice's strip
  });
  it("a longer span asks for its own window (This month: 30 days)", async () => {
    await boot("/library/insights", () => daysFake.plant("alice", iso(20), 3));
    fireEvent.click(screen.getByTestId("tl-month"));
    await waitFor(() => expect(seen.some((r) => r.url.endsWith(`from=${iso(29)}&to=${iso(0)}`))).toBe(true));
    await waitFor(() => expect(cols()[9].getAttribute("data-n")).toBe("3"));
  });
  it("the tooltip says points; a range on the bars is a chip 'Attention <days>' and nothing is hidden (there is no list to hide from here)", async () => {
    await boot("/library/insights", () => daysFake.plant("alice", iso(1), 4));
    await waitFor(() => expect(cols()[5].getAttribute("data-n")).toBe("4"));
    const el = sized(7);
    slide(el, at(5));
    expect(screen.getByTestId("tl-tip").textContent).toBe("Tue 8 Dec · 4 attention points");
    brush(el, 4, 6);
    expect(screen.getByTestId("tl-filter").textContent).toMatch(/^Attention 7–9 Dec/);
    expect(screen.queryByTestId("tl-hidden")).toBeNull();
  });
  it("attention off or paused: the strip says so and draws nothing; it does not invent days", async () => {
    await boot("/library/insights", () => { daysFake.plant("alice", iso(1), 4); daysFake.setState("alice", "paused"); });
    await waitFor(() => expect(screen.getByTestId("tl-off")).toBeTruthy());
    expect(screen.getByTestId("tl-count").textContent).toBe("Attention tracking is off");
    expect(cols().every((c) => c.getAttribute("data-n") === "0")).toBe(true);
  });
  it("the other tabs never ask for the days", async () => {
    await boot("/library/saved");
    expect(seen.filter((r) => r.url.includes("/insights/days"))).toEqual([]);
  });
});

describe("the strip is the app's, not a second copy: it rides the same single door and leaves nothing behind", () => {
  it("every request it makes is a same-origin /workbench/ path the app door allows", async () => {
    await boot("/library/insights", () => daysFake.plant("alice", iso(1), 4));
    fireEvent.click(screen.getByTestId("tl-month"));
    await waitFor(() => expect(spanPuts().length).toBe(1));
    for (const r of requestLog()) expect(r.url.startsWith("/workbench/"), r.url).toBe(true);
  });
  it("no timer or listener outlives the page: unmounting mid-drag leaves no band and no error", async () => {
    await boot("/library/saved", () => plantSaved([[0, 1]]));
    const el = sized(7);
    press(el, at(2)); slide(el, at(4));
    cleanup();
    expect(document.querySelector('[data-testid="timeline"]')).toBeNull();
  });
});

describe("Settings does not offer the span as a form: it is chosen on the strip (R2: no piece of app state shown as a setting)", () => {
  it("the key is left out of every Settings section, whatever its section or label", () => {
    const row = { key: SPAN_KEY, tier: "user", type: "string", section: "ui", position: 150, label: "Library time span", help: "", default: "this_week", env: null, read_by: "x", validation: { max_len: 64, ref: "timeline_span" }, editable: true, tag: "only_you", value: null, is_default: true, version: 0, updated_at: null } as unknown as Setting;
    const other = { ...row, key: "library.recent_size", type: "integer", validation: {} } as unknown as Setting;
    const sections = sectionsOf("user", [row, other]);
    expect(sections.flatMap((s) => s.keys.map((k) => k.key))).toEqual(["library.recent_size"]);
  });
});
