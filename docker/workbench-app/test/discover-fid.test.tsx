// Discover, fidelity cut (rwr-lib-discover-fid): the two filters Home links to (?added=week, ?backing=one-source: rwr-home-fid review F1) and the
// time strip's range over the neighbourhood list (the library's join dates). The back end is the shared fake of the real routes
// (e2e/library-fake.mjs: library/recent, waiting-claims, joined-days and joined are copies of contracts/repo/library.ts; the server's own
// isolation is the DB lab's, contract-test/run-library-topics-lab.ps1). "Today" is 9 Dec 2026 (UTC).
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, act } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { App } from "../src/App";
import { setFetcher, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { titles } from "../src/lib/recent";
import { DAY_MS } from "../src/lib/timeline";
import { JOINED } from "../src/screens/discover/discover-data";
import { filtersOf } from "../src/screens/discover/Discover";
import { createFake, PEOPLE } from "../e2e/docs-fake.mjs";
import { createLibraryFake, SRC_PRIVATE_A, SRC, SRC_HIDDEN, SRC_CUT, CLAIM_SHARED, CLAIM_TORQUE, CLAIM_CREEP, CLAIM_LOST, CLAIM_STAGE4, CLAIM_INLET_A, CLAIM_PRIVATE_A, PRIVATE_MARKER } from "../e2e/library-fake.mjs";
import { createSavedFake } from "../e2e/saved-fake.mjs";

type Person = "alice" | "bob";
const NOW = Date.UTC(2026, 11, 9, 12, 0, 0);
const TODAY = Math.floor(NOW / DAY_MS);
const at = (daysAgo: number, hour = 9) => new Date((TODAY - daysAgo) * DAY_MS + hour * 3600e3).toISOString();
const docs = createFake();
const lib = createLibraryFake({ docs, now: () => NOW });
const saved = createSavedFake();
let who: Person;
let seen: { method: string; url: string; body: any; who: Person }[];
const SERVER_TEXT = "SECRET-SERVER-TEXT db.internal:5432";
let failPath: string | null = null; // a GET whose path ends with this answers 500 with server text
let gate: { at: number; wait: Promise<void> } | null = null; // hold the Nth joined read until the gate opens
let joinedReads = 0;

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
    if (failPath && p.endsWith(failPath)) return j(500, { error: SERVER_TEXT });
    if (p === "/workbench/contract/library/joined") { joinedReads++; if (gate && joinedReads === gate.at) await gate.wait; }
    const r = lib.handle(who, method, url, body) ?? saved.handle(me, method, url, body) ?? docs.handle(who, method, url, body);
    if (!r) return j(404, { error: `no fake for ${method} ${url}` });
    return j(r.status, r.body);
  });
}
async function boot(path: string, plant?: () => void) {
  cleanup(); clearRequestLog(); resetState(); titles.clear();
  lib.reset(); docs.reset(); saved.reset(); who = "alice"; seen = []; failPath = null; gate = null; joinedReads = 0; JOINED.batch = 200;
  plant?.();
  window.history.pushState({}, "", path);
  wire();
  render(<App />);
  await waitFor(() => expect(screen.getByTestId("discover")).toBeTruthy());
}
const Q = (id: string) => screen.queryByTestId(id);
const all = (id: string) => screen.queryAllByTestId(id);
const reads = (needle: string) => seen.filter((r) => r.url.includes(needle));
const stepIn = async (re: RegExp) => {
  await waitFor(() => expect(all("dv-bubble").length).toBeGreaterThan(0));
  fireEvent.click(all("dv-bubble").find((b) => re.test(b.getAttribute("aria-label") ?? ""))!);
  await waitFor(() => expect(Q("dv-hood-all")).toBeTruthy()); // rwr-discover-bubble: a bubble click is the picture; the overview is its "Show all pages"
  fireEvent.click(screen.getByTestId("dv-hood-all"));
  await waitFor(() => expect(Q("dv-hood")).toBeTruthy());
  await waitFor(() => expect(Q("dv-hood-wait")).toBeNull());
};
const bars = () => screen.getByTestId("tl-bars");
function sized(n: number) {
  const el = bars();
  el.getBoundingClientRect = () => ({ left: 0, right: n * 100, width: n * 100, top: 0, bottom: 28, height: 28, x: 0, y: 0, toJSON() { return {}; } });
  return el;
}
const k = (b: number) => b * 100 + 50;
const brush = (el: Element, b1: number, b2: number) => {
  fireEvent.pointerDown(el, { clientX: k(b1), pointerId: 1 });
  fireEvent.pointerMove(el, { clientX: k(b2), pointerId: 1 });
  fireEvent.pointerUp(el, { clientX: k(b2), pointerId: 1 });
};
const memberSources = () => all("dv-member").filter((m) => m.getAttribute("data-cls") === "source").map((m) => m.getAttribute("data-id")!.replace("content/source/", ""));
// Pump room holds SRC(1..3); date them 6, 3 and 0 days ago = the week strip's first, fourth and last bar
const dateThree = () => { lib.setJoined(SRC(1), at(6)); lib.setJoined(SRC(2), at(3)); lib.setJoined(SRC(3), at(0)); };

beforeEach(() => { vi.useRealTimers(); vi.setSystemTime(NOW); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("?added=week and ?backing=one-source: what Home's two Review links land on (rwr-home-fid review F1)", () => {
  it("reads the two parameters and nothing else: any other value, or none, asks for nothing", () => {
    expect(filtersOf("?added=week")).toEqual({ added: true, backing: false });
    expect(filtersOf("?backing=one-source")).toEqual({ added: false, backing: true });
    expect(filtersOf("?added=week&backing=one-source")).toEqual({ added: true, backing: true });
    for (const s of ["", "?added=month", "?added=", "?backing=two-sources", "?added=WEEK", "?item=x&backing=1"]) expect(filtersOf(s), s).toEqual({ added: false, backing: false });
  });

  it("?added=week lists the active sources that joined in the last 7 days, with the exact totals, each opening its tab; an older one, a hidden one and a cut-loose one are not there", async () => {
    await boot("/library?added=week", () => { lib.setJoined(SRC(12), at(10)); });
    await waitFor(() => expect(Q("dv-added-count")).toBeTruthy());
    expect(Q("dv-filter-backing")).toBeNull();
    expect(reads("/library/recent").map((r) => r.url)).toEqual(["/workbench/contract/library/recent?days=7&limit=50"]);
    expect(Q("dv-added-count")!.textContent).toBe("11 sources and 6 claims joined in the last 7 days."); // SRC(1..11); the six shared claims, the private-report claim is not counted
    const rows = all("dv-added-row");
    expect(rows).toHaveLength(11);
    expect(rows.map((r) => r.getAttribute("href"))).toContain(`/library?source=${SRC(1)}`);
    expect(rows.map((r) => r.getAttribute("href"))).not.toContain(`/library?source=${SRC(12)}`);
    expect(document.body.textContent).not.toMatch(/Hidden source|Cut loose source/);
    expect(Q("dv-chip-added")!.textContent).toMatch(/Joined in the last 7 days/);
    expect(Q("discover")).toBeTruthy(); // the map is still under the filter
  });

  it("?backing=one-source lists the claims backed by exactly one active source; a private-report claim is in it for NOBODY, the person whose report it is included", async () => {
    for (const person of ["alice", "bob"] as const) {
      await boot("/library?backing=one-source");
      if (person === "bob") { cleanup(); who = "bob"; resetState(); titles.clear(); seen = []; render(<App />); await waitFor(() => expect(Q("discover")).toBeTruthy()); }
      await waitFor(() => expect(Q("dv-backing-count")).toBeTruthy());
      expect(Q("dv-filter-added")).toBeNull();
      expect(reads("/library/waiting-claims").map((r) => r.url)).toEqual(["/workbench/contract/library/waiting-claims?limit=50"]);
      const hrefs = all("dv-backing-row").map((r) => r.getAttribute("href")).sort();
      // the shared claim, the two on SRC(1) (two edges from ONE source is one source) and the stage-4 claim; not the contradicted-only one, not the one on a
      // private source, not the private-report claim
      expect(hrefs, person).toEqual([CLAIM_SHARED, CLAIM_TORQUE, CLAIM_CREEP, CLAIM_STAGE4].map((c) => `/library?claim=${c}`).sort());
      expect(Q("dv-backing-count")!.textContent).toBe("4 claims are backed by exactly one source and not contradicted.");
      const text = document.body.textContent ?? "";
      expect(text, person).not.toContain(PRIVATE_MARKER);
      for (const c of [CLAIM_LOST, CLAIM_INLET_A, CLAIM_PRIVATE_A]) expect(hrefs.join(), person).not.toContain(c);
    }
  });

  it("both parameters together show both filters; removing a chip is a link to the whole Library and the filters are gone", async () => {
    await boot("/library?added=week&backing=one-source");
    await waitFor(() => expect(Q("dv-added-count") && Q("dv-backing-count")).toBeTruthy());
    expect(Q("dv-chip-added-remove")!.getAttribute("href")).toBe("/library");
    fireEvent.click(Q("dv-chip-backing-remove")!);
    await waitFor(() => expect(Q("dv-filters")).toBeNull());
    expect(window.location.search).toBe("");
    await waitFor(() => expect(all("dv-bubble").length).toBeGreaterThan(0));
  });

  it("no parameter, or an unknown value, shows no filter and makes no read of either", async () => {
    await boot("/library?added=month&backing=all");
    expect(Q("dv-filters")).toBeNull();
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect(reads("/library/recent")).toHaveLength(0);
    expect(reads("/library/waiting-claims")).toHaveLength(0);
  });

  it("a failed read says so in a fixed sentence with Retry, never the server's text; Retry shows the list", async () => {
    await boot("/library?added=week&backing=one-source", () => undefined);
    cleanup(); failPath = "/library/recent"; seen = []; render(<App />);
    await waitFor(() => expect(Q("dv-filter-added-error")).toBeTruthy());
    expect(Q("dv-filter-added-error")!.textContent).toBe("What is new could not be read just now. Try again");
    expect(document.body.textContent).not.toMatch(/SECRET-SERVER-TEXT|db\.internal/);
    failPath = "/library/waiting-claims";
    cleanup(); seen = []; render(<App />);
    await waitFor(() => expect(Q("dv-filter-backing-error")).toBeTruthy());
    expect(document.body.textContent).not.toMatch(/SECRET-SERVER-TEXT|db\.internal/);
    failPath = null;
    fireEvent.click(Q("dv-filter-backing-retry")!);
    await waitFor(() => expect(Q("dv-backing-count")).toBeTruthy());
    expect(Q("dv-filter-backing-error")).toBeNull();
  });
});

describe("the time strip over Discover: the library's join dates", () => {
  it("the strip draws the days things joined (it does not say there are no dates) and the read is the joined-days route over the span", async () => {
    await boot("/library", dateThree);
    await waitFor(() => expect(screen.getByTestId("timeline").getAttribute("data-feed")).toBe("ready"));
    expect(document.body.textContent).not.toMatch(/No dates here yet|does not report when things joined/);
    const rs = reads("/library/joined-days");
    expect(rs.length).toBeGreaterThan(0);
    expect(rs[0].url).toBe(`/workbench/contract/library/joined-days?from=${new Date((TODAY - 6) * DAY_MS).toISOString().slice(0, 10)}&to=${new Date(TODAY * DAY_MS).toISOString().slice(0, 10)}`);
    expect(Q("tl-count") ?? screen.getByTestId("timeline")).toBeTruthy();
  });

  it("with a range set, a neighbourhood draws only the sources that joined in it, counts the others in 'N hidden by the time filter', and 'show all' puts them back", async () => {
    await boot("/library", dateThree);
    await stepIn(/Pump room/);
    // alice's own PRIVATE source page is in her walk (the fake's stand-in for what the real wiki_pages never holds); it has no shared date
    expect(memberSources().sort()).toEqual([SRC(1), SRC(2), SRC(3), SRC_PRIVATE_A].sort());
    await waitFor(() => expect(screen.getByTestId("timeline").getAttribute("data-feed")).toBe("ready"));
    brush(sized(7), 0, 3); // 3 Dec .. 6 Dec: SRC(1) and SRC(2)
    await waitFor(() => expect(memberSources().sort()).toEqual([SRC(1), SRC(2)].sort()));
    expect(all("dv-node").filter((n) => n.getAttribute("data-cls") === "source")).toHaveLength(2); // nothing outside the range is DRAWN either
    await waitFor(() => expect(screen.getByTestId("tl-hidden").textContent).toMatch(/^2 hidden by the time filter/)); // SRC(3), and the private page that has no shared date
    expect(reads("/library/joined?ids=").length).toBe(1);
    expect(reads("/library/joined?ids=")[0].url.split("ids=")[1].split(",").sort()).toEqual([SRC(1), SRC(2), SRC(3), SRC_PRIVATE_A].sort());
    fireEvent.click(screen.getByTestId("tl-show-all"));
    await waitFor(() => expect(memberSources()).toHaveLength(4));
    expect(Q("tl-hidden")).toBeNull();
  });

  it("a source with no join date (hidden, cut loose) is not drawn under a range and is counted as hidden; a range that holds none says so", async () => {
    await boot("/library", () => { lib.setJoined(SRC(4), at(6)); lib.setJoined(SRC(5), at(6)); });
    await stepIn(/Flange/);
    expect(memberSources().sort()).toEqual([SRC(4), SRC(5), SRC_HIDDEN, SRC_CUT].sort());
    await waitFor(() => expect(screen.getByTestId("timeline").getAttribute("data-feed")).toBe("ready"));
    brush(sized(7), 0, 0); // 3 Dec only: SRC(4) and SRC(5) joined that day
    await waitFor(() => expect(memberSources().sort()).toEqual([SRC(4), SRC(5)].sort()));
    await waitFor(() => expect(screen.getByTestId("tl-hidden").textContent).toMatch(/^2 hidden by the time filter/));
    brush(sized(7), 5, 5); // 8 Dec: nothing joined
    await waitFor(() => expect(Q("dv-range-none")).toBeTruthy());
    expect(memberSources()).toEqual([]);
  });

  it("at the map level the bubbles say so: the filter works inside a neighbourhood", async () => {
    await boot("/library", dateThree);
    await waitFor(() => expect(screen.getByTestId("timeline").getAttribute("data-feed")).toBe("ready"));
    brush(sized(7), 0, 3);
    await waitFor(() => expect(Q("dv-range-note")).toBeTruthy());
  });

  it("when the dates cannot be read the filter is not applied, the page says so in a fixed sentence (never the server's), and Try again applies it", async () => {
    await boot("/library", dateThree);
    await stepIn(/Pump room/);
    await waitFor(() => expect(screen.getByTestId("timeline").getAttribute("data-feed")).toBe("ready"));
    failPath = "/library/joined";
    brush(sized(7), 0, 3);
    await waitFor(() => expect(Q("dv-dates-error")).toBeTruthy());
    expect(Q("dv-dates-error")!.textContent).toBe("When these joined could not be read just now, so the time filter is not applied here. Try again");
    expect(document.body.textContent).not.toMatch(/SECRET-SERVER-TEXT|db\.internal/);
    expect(memberSources()).toHaveLength(4); // whole, not half filtered
    expect(Q("tl-hidden")).toBeNull();
    failPath = null;
    fireEvent.click(Q("dv-dates-retry")!);
    await waitFor(() => expect(memberSources()).toHaveLength(2));
  });

  it("a neighbourhood of more than one batch is read in batches, one after the other; each page of dates is what the library answered", async () => {
    await boot("/library", dateThree);
    JOINED.batch = 2;
    await stepIn(/Pump room/);
    await waitFor(() => expect(screen.getByTestId("timeline").getAttribute("data-feed")).toBe("ready"));
    brush(sized(7), 0, 3);
    await waitFor(() => expect(memberSources().sort()).toEqual([SRC(1), SRC(2)].sort()));
    const js = reads("/library/joined?ids=");
    expect(js.map((r) => r.url.split("ids=")[1].split(",").length)).toEqual([2, 2]);
  });

  it("a person change in the middle of the batches: the next batch is never asked, and nothing of the first person's dates reaches the second", async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ shouldAdvanceTime: true, now: NOW });
    try {
      await boot("/library", dateThree);
      JOINED.batch = 1;
      await stepIn(/Pump room/);
      await waitFor(() => expect(screen.getByTestId("timeline").getAttribute("data-feed")).toBe("ready"));
      let open!: () => void;
      gate = { at: 2, wait: new Promise<void>((r) => { open = r; }) };
      brush(sized(7), 0, 3);
      await waitFor(() => expect(joinedReads).toBe(2)); // the second batch is on the wire, held
      who = "bob";
      await act(async () => { await vi.advanceTimersByTimeAsync(30500); });
      await waitFor(() => expect(screen.getByTestId("avatar").textContent).toBe("BB"));
      const before = joinedReads;
      open();
      await act(async () => { await vi.advanceTimersByTimeAsync(500); });
      expect(joinedReads).toBe(before); // the loop did not ask for the third batch
      expect(seen.filter((r) => r.who === "bob" && r.url.includes("/library/joined?ids=")).length).toBe(0);
      expect(Q("dv-hood")).toBeNull(); // bob's Discover is a new tree on the map
    } finally { vi.useRealTimers(); }
  });

  it("still interactive at 800 pages: a neighbourhood of 195 sources is dated in ONE read of 200, and the range filters it", async () => {
    const list: { slug: string; title: string; page_class: string; links: string[] }[] = [];
    const srcs: string[] = [];
    for (let i = 0; i < 195; i++) { const slug = `content/source/b4000000-0000-4000-8000-${String(i).padStart(12, "0")}`; srcs.push(slug); list.push({ slug, title: `SRC-BIG ${i}`, page_class: "source", links: [] }); }
    list.push({ slug: "content/tool/topic-big", title: "Big topic", page_class: "entity", links: srcs });
    await boot("/library", () => lib.plantPages(list));
    await stepIn(/Big topic/);
    await waitFor(() => expect(screen.getByTestId("timeline").getAttribute("data-feed")).toBe("ready"));
    brush(sized(7), 6, 6); // today: the planted pages joined "now" = 9 Dec 12:00
    await waitFor(() => expect(Q("dv-dates-wait")).toBeNull());
    const drawn = () => all("dv-node").filter((n) => n.getAttribute("data-cls") === "source").length;
    await waitFor(() => expect(drawn()).toBe(195));
    expect(reads("/library/joined?ids=")).toHaveLength(1);
    brush(sized(7), 0, 0);
    await waitFor(() => expect(drawn()).toBe(0));
    await waitFor(() => expect(screen.getByTestId("tl-hidden").textContent).toMatch(/^195 hidden/));
  });
});

describe("the stylesheet and the source", () => {
  it("no native <select> or <datalist> in what this item draws; nothing is kept in the browser", () => {
    const src = readFileSync("src/screens/discover/Discover.tsx", "utf8");
    expect(src).not.toMatch(/<select|<datalist|localStorage|sessionStorage|document\.title/);
  });
});
