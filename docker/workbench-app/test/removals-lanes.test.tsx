// What's shifting, the lane-and-card screen (rwr-shift-lanes): the numbers equal the data at several sizes, lanes and the pane,
// scope, filters, groups, the Library's time strip, the person guard (a mutant for each check), destructive confirms per target.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within, act } from "@testing-library/react";
import { App } from "../src/App";
import { setFetcher, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { RemovalsScreen } from "../src/screens/removals/Removals";

// a failed assertion must not print 300 cards of DOM (the worker ran out of memory): keep the dump short
process.env.DEBUG_PRINT_LIMIT = "300";
const H = 3600 * 1000;
const iso = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();
const j = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
const AID = (n: number) => `a1000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

let SRC: any[], TRAIL: any[], ACTS: any[], DOCS: any[], IDEAS: any[], DTRAIL: any[];
let calls: { method: string; url: string; body: any }[];
let whoamiSub = "u-alice";
let settingsPuts: any[];
let tombDelayMs = 0; // slows the who-erased-it read, as a loaded host does
let tombHandler: ((id: string) => Promise<Response>) | null = null; // replaces the who-erased-it read (fail, hang, answer late)
let trailFails = false;
let eraseMarker = false; // an erase through the fake leaves a marker (t9) in the trail, as the real server does

// n sources: every 3rd may be erased (needs you), every 4th is alice's own action; n/6 documents; n/10 ideas; extra restored lines;
// every 12th source has a run of cut connections (one Settled card each: ceil(n/12))
function build(n: number, extraTrail = 0) {
  SRC = []; TRAIL = []; ACTS = []; DOCS = []; IDEAS = []; DTRAIL = []; calls = []; settingsPuts = []; whoamiSub = "u-alice";
  for (let i = 0; i < n; i++) {
    const fresh = i < 3; // inside "today" for the strip
    const at = fresh ? iso(60_000 * (i + 1)) : iso((10 + i) * 24 * H);
    SRC.push({ id: "g" + i, title: "Gen source " + i, url: null, lifecycle: i % 2 ? "unlinked" : "suppressed", reason: "r" + i, suppressed_at: at, counts: i % 3 === 0 ? {} : { chunk: 2 }, blocking: i % 3 === 0 ? 0 : 2, erase_allowed: i % 3 === 0 });
    const mine = i % 4 === 0;
    if (mine) ACTS.push({ id: AID(i), kind: "suppress", source_id: "g" + i, tombstone_id: null, created_at: at });
    TRAIL.push({ kind: "suppressed", source_id: "g" + i, tombstone_id: null, state: "current", reason: "r" + i, context: { title: "Gen source " + i, suppressed_by: "cleanup-action:" + (mine ? AID(i) : AID(900000 + i)) }, at, lifecycle: "suppressed", counts_as_evidence: false });
  }
  // an erased source whose marker waits (alice erased it): its card is Settled, never Under way
  if (n > 0) TRAIL.push({ kind: "erased", source_id: "gone", tombstone_id: "t1", state: "erased", reason: "debunked", context: { title: "Gen erased source", url: null }, at: iso(30 * 24 * H), lifecycle: "erased", counts_as_evidence: false });
  for (let i = 0; i < n; i += 12) TRAIL.push({ kind: "severed", source_id: "g" + i, tombstone_id: null, state: "current", reason: null, context: { title: "Gen source " + i, kind: "chunk", ref: "0" }, at: iso((10 + i) * 24 * H), lifecycle: "suppressed", counts_as_evidence: false });
  for (let i = 0; i < extraTrail; i++) TRAIL.push({ kind: "restored", source_id: "old" + i, tombstone_id: null, state: "current", reason: null, context: { from: "suppressed" }, at: iso((i + 1) * H), lifecycle: "active", counts_as_evidence: false });
  const nd = Math.floor(n / 6), ni = Math.floor(n / 10);
  for (let i = 0; i < nd; i++) DOCS.push({ title: "Doc " + i, path: `documents/k-a/${i % 2 ? ".archive" : ".trash"}/d${i}.md`, updated: iso((i + 1) * H), outbound_links: [] });
  for (let i = 0; i < Math.ceil(n / 6); i++) DOCS.push({ title: "Live doc " + i, path: `documents/k-a/live${i}.md`, updated: iso((i + 1) * H), outbound_links: [] }); // never a card
  for (let i = 0; i < ni; i++) IDEAS.push({ id: "i" + i, title: "Idea " + i, status: "archived", updated_at: iso((i + 1) * H), document_path: null });
  return { needs: SRC.filter((s) => s.erase_allowed).length, under: SRC.filter((s) => !s.erase_allowed).length + nd + ni, settled: Math.ceil(n / 12) + (n > 0 ? 1 : 0), mine: SRC.filter((_, i) => i % 4 === 0).length + nd + ni + (n > 0 ? 1 : 0), total: n + nd + ni + Math.ceil(n / 12) + (n > 0 ? 1 : 0) };
}

function stub() {
  setFetcher(async (u, init) => {
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const path = u.split("?")[0];
    calls.push({ method, url: u, body });
    if (path === "/workbench/workspace/whoami") return j({ subject_sub: whoamiSub, actor_sub: whoamiSub, name: "x" });
    if (path === "/workbench/auth/me") return j({ mode: "forward-auth", kind: "user" });
    if (path === "/workbench/settings") return j({ admin: false, settings: [{ key: "library.timeline_span", value: "this_week", version: 1 }] });
    if (path === "/workbench/settings/library.timeline_span" && method === "PUT") { settingsPuts.push(body); return j({ version: 2 }); }
    if (path.startsWith("/workbench/contract/tombstones/") && tombHandler) return tombHandler(path.split("/").pop()!);
    if (path === "/workbench/contract/trail" && trailFails) return j({ error: "boom" }, 500);
    if (path === "/workbench/contract/tombstones/t1") { if (tombDelayMs) await new Promise((r) => setTimeout(r, tombDelayMs)); return j({ id: "t1", lifted_at: null, may_lift: true, erased_by_you: true }); }
    if (path === "/workbench/contract/cleanup/sources") return j({ sources: SRC, total: SRC.length });
    if (path === "/workbench/contract/trail") return j({ entries: TRAIL, leads: [] });
    if (path === "/workbench/contract/cleanup/actions") return j({ actions: ACTS });
    if (path === "/workbench/contract/documents") return j({ documents: DOCS });
    if (path === "/workbench/contract/ideas") return j({ ideas: IDEAS });
    if (path === "/workbench/documents/trail") return j({ lines: DTRAIL, total: DTRAIL.length });
    let m = path.match(/^\/workbench\/sources\/([^/]+)\/restore$/);
    if (m && method === "POST") { SRC = SRC.filter((s) => s.id !== m![1]); return j({ source: { id: m[1] } }); }
    m = path.match(/^\/workbench\/contract\/cleanup\/sources\/([^/]+)\/erase$/);
    if (m && method === "POST") { SRC = SRC.filter((s) => s.id !== m![1]); if (eraseMarker) TRAIL.push({ kind: "erased", source_id: m[1], tombstone_id: "t9", state: "erased", reason: "x", context: { title: "Gen source 0", url: null }, at: iso(60_000), lifecycle: "erased", counts_as_evidence: false }); return j({ tombstone_id: eraseMarker ? "t9" : "t1" }); }
    return j({ error: "not found" }, 404);
  });
}

const LN = ["needs", "under", "settled"] as const;
const goLane = (l: (typeof LN)[number]) => fireEvent.click(screen.getByTestId("lane-" + l));
const laneN = (l: (typeof LN)[number]) => Number(screen.getByTestId("lane-" + l + "-n").textContent);
const cards = () => within(screen.getByTestId("list")).queryAllByTestId(/^row-(source|erased|cut|trashed|archived|idea)$/);
const open = async (scope: "all" | "mine" = "all") => {
  window.history.pushState({}, "", "/removals");
  render(<App />);
  await waitFor(() => expect(screen.getByTestId("removals")).toBeTruthy());
  await waitFor(() => expect(screen.queryByTestId("loading")).toBeNull());
  if (scope === "all") fireEvent.click(screen.getByTestId("scope-all"));
};
const posts = () => calls.filter((c) => c.method === "POST");

beforeEach(() => { cleanup(); clearRequestLog(); resetState(); build(7); stub(); });
afterEach(() => { vi.restoreAllMocks(); tombDelayMs = 0; tombHandler = null; trailFails = false; eraseMarker = false; vi.useRealTimers(); });

describe("the lane counts, the 'N shown' line and the number of cards equal the data, at every size", () => {
  for (const [n, extra] of [[0, 0], [1, 0], [7, 5], [12, 12], [60, 40], [300, 200]] as const) {
    it(`${n} sources and ${extra} extra trail lines`, async () => {
      const want = build(n, extra); stub();
      await open();
      expect([laneN("needs"), laneN("under"), laneN("settled")]).toEqual([want.needs, want.under, want.settled]);
      expect(Number(screen.getByTestId("scope-all-n").textContent)).toBe(want.total);
      expect(Number(screen.getByTestId("scope-mine-n").textContent)).toBe(want.mine);
      for (const [l, k] of [["needs", want.needs], ["under", want.under], ["settled", want.settled]] as const) {
        goLane(l);
        expect(cards().length).toBe(k);
        expect(screen.getByTestId("shown").textContent).toMatch(new RegExp(`^${k} shown`));
        if (k === 0) expect(screen.getByTestId("no-cards")).toBeTruthy();
      }
    }, 60_000);
  }
});

describe("lanes, the pane beside the list, scope", () => {
  it("choosing a lane shows only its cards; choosing a card fills the pane (Pinned), Follow scroll lets it track", async () => {
    await open();
    goLane("under");
    expect(cards().every((c) => c.getAttribute("data-lane") === "under")).toBe(true);
    const pane = () => screen.getByTestId("pane");
    expect(pane().getAttribute("data-cid")).toBe(cards()[0].getAttribute("data-cid")); // the top card is in focus
    const second = cards()[1];
    fireEvent.click(within(second).getByTestId("card-title"));
    expect(pane().getAttribute("data-cid")).toBe(second.getAttribute("data-cid"));
    expect(screen.getByTestId("pin-pin").getAttribute("aria-checked")).toBe("true");
    goLane("needs"); // pinned: the pane keeps the clicked card
    expect(pane().getAttribute("data-cid")).toBe(second.getAttribute("data-cid"));
    fireEvent.click(screen.getByTestId("pin-follow"));
    expect(screen.getByTestId("pin-help").textContent).toMatch(/Following/);
    // the pane sits beside the list in the DOM's grid (CSS puts it in the right column; at 900px and below, under the lane radios)
    const body = screen.getByTestId("body");
    expect([...body.children].map((c) => c.getAttribute("data-testid"))).toEqual(["list", "pane"]);
  });
  it("Scope My work / Whole library changes the list and the counts", async () => {
    await open("mine");
    const w = build(7); stub(); // same data: 7 sources, 1 doc, 0 ideas
    cleanup(); await open("mine");
    expect(laneN("needs") + laneN("under") + laneN("settled")).toBe(w.mine);
    fireEvent.click(screen.getByTestId("scope-all"));
    expect(laneN("needs") + laneN("under") + laneN("settled")).toBe(w.total);
    expect(Number(screen.getByTestId("scope-all-n").textContent)).toBe(w.total);
    expect(Number(screen.getByTestId("scope-mine-n").textContent)).toBe(w.mine);
    expect(screen.getByTestId("scope-all").getAttribute("aria-checked")).toBe("true");
  });
  it("My work counts are final the moment the screen stops loading, even when the who-erased-it read is slow", async () => {
    const w = build(7); stub(); tombDelayMs = 150;
    await open("mine");
    expect(laneN("needs") + laneN("under") + laneN("settled")).toBe(w.mine); // read at once: no waitFor
    expect(Number(screen.getByTestId("scope-mine-n").textContent)).toBe(w.mine);
  });
  it("in My work, 'N other changes don't touch your work' shows them on request", async () => {
    await open("mine");
    const before = laneN("needs") + laneN("under");
    const t = screen.getByTestId("other-toggle");
    expect(t.textContent).toMatch(/other changes don't touch your work/);
    fireEvent.click(t);
    expect(laneN("needs") + laneN("under")).toBeGreaterThan(before);
  });
});

describe("the who-erased-it answers: failures and a hang never leave the screen loading (fix round 1)", () => {
  const addErased = (id: string, n: number) => { TRAIL.push({ kind: "erased", source_id: "gone" + id, tombstone_id: id, state: "erased", reason: "x", context: { title: "Erased " + id, url: null }, at: iso(n * 24 * H), lifecycle: "erased", counts_as_evidence: false }); };
  const ok = (id: string, byYou = true) => j({ id, lifted_at: null, may_lift: true, erased_by_you: byYou });
  const sum = () => laneN("needs") + laneN("under") + laneN("settled");
  it("a failing who-erased-it read still shows the list; that card's author is unknown, so it is not 'mine'", async () => {
    const w = build(7); stub(); tombHandler = async () => j({ error: "boom" }, 500);
    await open("mine");
    expect(screen.queryByTestId("loading")).toBeNull();
    expect(sum()).toBe(w.mine - 1);
    fireEvent.click(screen.getByTestId("scope-all"));
    expect(sum()).toBe(w.total);
  });
  it("one of several failing: the others still count (you, failed, someone else)", async () => {
    const w = build(7); addErased("t2", 31); addErased("t3", 32); addErased("t4", 33); stub();
    tombHandler = async (id) => id === "t3" ? j({ e: 1 }, 500) : id === "t4" ? ok(id, false) : ok(id);
    await open("mine");
    expect(sum()).toBe(w.mine + 1); // t1 and t2 are yours; t3 unknown; t4 someone else's
    expect(Number(screen.getByTestId("scope-mine-n").textContent)).toBe(w.mine + 1);
  });
  it("a failed trail read shows its failure card and does not load for ever", async () => {
    build(7); stub(); trailFails = true;
    window.history.pushState({}, "", "/removals"); render(<App />);
    await waitFor(() => expect(screen.getByTestId("removals")).toBeTruthy());
    await waitFor(() => expect(screen.queryByTestId("loading")).toBeNull(), { timeout: 3000, onTimeout: () => new Error("still Loading... after the trail read failed") }); // no DOM dump in the failure
    expect(screen.queryByTestId("failed-trail")).not.toBeNull();
  }, 10_000);
  it("the bound's timer is cleared when the screen goes away (no timer left behind, no late write)", async () => {
    build(7); stub(); tombHandler = () => new Promise<Response>(() => {});
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    window.history.pushState({}, "", "/removals"); const r = render(<App />);
    for (let i = 0; i < 400 && !calls.some((c) => c.url.includes("/tombstones/")); i++) await act(async () => { await new Promise((q) => setImmediate(q)); });
    expect(calls.some((c) => c.url.includes("/tombstones/"))).toBe(true);
    r.unmount();
    expect(vi.getTimerCount()).toBe(0);
  }, 10_000);
  it("a read that never answers: after the bound (4 s, all batches together) the list shows, the unanswered card's author unknown; a late answer updates it", async () => {
    const w = build(7); for (let i = 0; i < 20; i++) addErased("e" + i, 40 + i); stub();
    let late: (r: Response) => void = () => {};
    let asked = false;
    tombHandler = (id) => id === "e3" ? new Promise<Response>((r) => { asked = true; late = r; }) : Promise.resolve(ok(id));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    window.history.pushState({}, "", "/removals"); render(<App />);
    for (let i = 0; i < 400 && !asked; i++) await act(async () => { await new Promise((r) => setImmediate(r)); }); // real I/O turns: the reads land
    expect(asked).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(3500); });
    expect(screen.queryByTestId("loading")).not.toBeNull(); // still inside the bound
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(screen.queryByTestId("loading")).toBeNull();
    const before = sum();
    await act(async () => { late(ok("e3")); await vi.advanceTimersByTimeAsync(10); });
    expect(sum()).toBe(before + 14); // e3 is yours, and the 13 erased cards queued behind it (batch 2 and 3: 21 markers in all) are now asked and are yours too
    expect(w.mine).toBeGreaterThan(0);
  });
});

// ---- the lifecycle table (fix round 2): what the who-erased-it facts do at each event, for each way the read can go.
// RULE: a fact known for a card still listed changes only on a NEW answer for that card (a failed read is an answer; no answer changes nothing).
// Rows = events; columns = outcomes of the re-read. Each cell: loading line, My work count, the lane sum equal to it, and each erased card's author,
// at 1 s, 5 s and 7 s after the event (the late answer lands at 6 s; the first wait is bounded at 4 s).
// FACTS_TABLE_DUMP=1 prints the observations as JSON (run the same file on the base Removals.tsx to compare).
describe("the lifecycle table: events x read outcomes (fake timers)", () => {
  type Mode = "fast" | "late" | "fail" | "never" | "one";
  const OUTCOMES: Mode[] = ["fast", "late", "fail", "never", "one"];
  const EVENTS = ["first load", "action refresh", "trail retry", "a new erase", "person change"] as const;
  const sum = () => laneN("needs") + laneN("under") + laneN("settled");
  const turn = () => act(async () => { await new Promise((r) => setImmediate(r)); });
  const until = async (c: () => boolean) => { for (let i = 0; i < 600 && !c(); i++) await turn(); };
  const adv = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const addErased = (id: string, n: number) => { TRAIL.push({ kind: "erased", source_id: "gone" + id, tombstone_id: id, state: "erased", reason: "x", context: { title: "Erased " + id, url: null }, at: iso(n * 24 * H), lifecycle: "erased", counts_as_evidence: false }); };
  const handlerFor = (mode: Mode) => (id: string): Promise<Response> => {
    const okR = () => j({ id, lifted_at: null, may_lift: true, erased_by_you: id !== "t2" }); // t2 was erased by someone else
    if (mode === "fast") return Promise.resolve(okR());
    if (mode === "late") return new Promise((r) => setTimeout(() => r(okR()), 6000));
    if (mode === "fail") return Promise.resolve(j({ error: "boom" }, 500));
    if (mode === "never") return new Promise(() => {});
    return id === "t3" ? new Promise(() => {}) : Promise.resolve(okR()); // one of several hangs
  };
  const observe = () => {
    if (screen.queryByTestId("loading")) return { loading: true };
    const mineN = Number(screen.getByTestId("scope-mine-n").textContent);
    const mineSum = sum();
    fireEvent.click(screen.getByTestId("scope-all"));
    goLane("settled");
    const who: string[] = [];
    for (const c of within(screen.getByTestId("list")).queryAllByTestId("row-erased")) who.push(within(c).getByTestId("card-title").textContent + "=" + within(c).getByTestId("card-meta").textContent!.split("·")[1].trim());
    const allEq = Number(screen.getByTestId("scope-all-n").textContent) === sum();
    fireEvent.click(screen.getByTestId("scope-mine"));
    return { loading: false, mine: mineN, equal: mineN === mineSum && allEq, erased: who.sort().join(" | ") };
  };
  const loaded = async () => { await until(() => screen.queryByTestId("list") !== null && !screen.queryByTestId("loading")); await adv(50); };
  const restoreOne = async () => { // an action on another card: a source goes back, the screen re-reads everything
    fireEvent.click(screen.getByTestId("scope-all")); goLane("under");
    const row = cards().find((c) => within(c).queryByText("Gen source 1") !== null)!;
    fireEvent.click(within(row).getByTestId("show-again"));
    await until(() => posts().length === 1);
    fireEvent.click(screen.getByTestId("scope-mine"));
  };
  const asked = () => calls.some((c) => c.url.includes("/tombstones/"));
  const three = async (obs: any) => { await adv(1000); obs.s1 = observe(); await adv(4000); obs.s5 = observe(); await adv(2000); obs.s7 = observe(); };
  for (const ev of EVENTS) for (const mode of OUTCOMES) {
    it(`${ev} / ${mode}`, async () => {
      build(7); addErased("t2", 31); addErased("t3", 32); stub();
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const fastH = handlerFor("fast"), modeH = handlerFor(mode);
      const obs: any = {};
      if (ev === "first load") {
        tombHandler = modeH; window.history.pushState({}, "", "/removals"); render(<App />);
        await until(() => screen.queryByTestId("removals") !== null && asked()); await three(obs);
      } else if (ev === "action refresh" || ev === "a new erase") {
        tombHandler = fastH; window.history.pushState({}, "", "/removals"); render(<App />); await loaded();
        obs.before = observe();
        tombHandler = modeH;
        if (ev === "a new erase") {
          eraseMarker = true; fireEvent.click(screen.getByTestId("scope-all")); goLane("needs");
          const row = cards().find((c) => within(c).queryByText("Gen source 0") !== null)!;
          fireEvent.click(within(row).getByTestId("erase")); fireEvent.change(screen.getByTestId("typed-input"), { target: { value: "ERASE" } }); fireEvent.click(screen.getByTestId("typed-ok"));
          await until(() => posts().length === 1); fireEvent.click(screen.getByTestId("scope-mine"));
        } else await restoreOne();
        await three(obs);
      } else if (ev === "trail retry") {
        trailFails = true; tombHandler = modeH; window.history.pushState({}, "", "/removals"); render(<App />);
        await until(() => screen.queryByTestId("failed-trail") !== null); await adv(50);
        trailFails = false; fireEvent.click(within(screen.getByTestId("failed-trail")).getByTestId("fc-retry"));
        await until(asked); await three(obs);
      } else { // person change: alice's read is in flight, then bob is signed in; bob's reads answer fast; alice's late answers must not touch bob's screen
        tombHandler = modeH;
        const scr = (who: string) => <RemovalsScreen {...({ route: "removals", params: {} } as any)} subject={who} whoAnswered={true} />;
        window.history.pushState({}, "", "/removals"); const r = render(scr("u-alice"));
        await until(asked); await adv(1000);
        tombHandler = fastH; r.rerender(scr("u-bob")); await loaded();
        obs.s1 = observe(); await adv(6500); obs.s7 = observe();
      }
      if (process.env.FACTS_TABLE_DUMP) console.log("CELL " + JSON.stringify([`${ev} / ${mode}`, obs]));
      expect(obs).toEqual(WANT[`${ev} / ${mode}`]);
    }, 30_000);
  }

  // ---- keep the author (rw-removals-keep-author): who erased a marker never changes, so a failed re-read keeps a KNOWN author; only a server that says
  // "not yours / not allowed / gone" (401, 403, 404), a person change and a card leaving the list drop it. The right to lift is never kept.
  describe("keep the author", () => {
    const KNOWN = "Erased t2=Someone else | Erased t3=You | Gen erased source=You";
    const NONE = "Erased t2=Not known | Erased t3=Not known | Gen erased source=Not known";
    const okFor = (id: string, over: Record<string, unknown> = {}) => j({ id, lifted_at: null, may_lift: true, erased_by_you: id !== "t2", ...over });
    const start = async () => {
      build(7); addErased("t2", 31); addErased("t3", 32); stub();
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      tombHandler = (id) => Promise.resolve(okFor(id));
      window.history.pushState({}, "", "/removals"); const r = render(<App />); await loaded();
      return r;
    };
    let refreshes = 0;
    // an action on another card makes the screen re-read everything; the who-erased-it read then answers with `h`
    const refresh = async (h: (id: string) => Promise<Response>) => {
      tombHandler = h; refreshes++;
      fireEvent.click(screen.getByTestId("scope-all")); goLane("under");
      const row = cards().find((c) => within(c).queryByText("Gen source " + [1, 5, 2, 4][refreshes - 1]) !== null)!;
      fireEvent.click(within(row).getByTestId("show-again"));
      await until(() => posts().length === refreshes);
      fireEvent.click(screen.getByTestId("scope-mine"));
      await adv(1000);
      return observe();
    };
    beforeEach(() => { refreshes = 0; });
    const KEEP: [string, (id: string) => Promise<Response>][] = [
      ["500", () => Promise.resolve(j({ error: "boom" }, 500))],
      ["502", () => Promise.resolve(j({ error: "bad gateway" }, 502))],
      ["503", () => Promise.resolve(j({ error: "busy" }, 503))],
      ["429", () => Promise.resolve(j({ error: "slow down" }, 429))],
      ["400", () => Promise.resolve(j({ error: "bad request" }, 400))],
      ["408", () => Promise.resolve(j({ error: "request timeout" }, 408))],
      ["a dropped connection", () => Promise.reject(new TypeError("Failed to fetch"))],
      ["no answer at all", () => new Promise<Response>(() => {})],
      ["a 200 answer without erased_by_you", (id) => Promise.resolve(j({ id, lifted_at: null, may_lift: true }))],
      ["a 200 answer whose erased_by_you is not true or false", (id) => Promise.resolve(j({ id, may_lift: true, erased_by_you: "yes" }))],
    ];
    for (const [what, h] of KEEP) it(`kept: ${what}`, async () => {
      await start();
      expect(await refresh(h)).toEqual({ loading: false, mine: 5, equal: true, erased: KNOWN });
    }, 30_000);
    for (const st of [401, 403, 404]) it(`dropped: ${st}`, async () => {
      await start();
      expect(await refresh(() => Promise.resolve(j({ error: "no" }, st)))).toEqual({ loading: false, mine: 3, equal: true, erased: NONE });
    }, 30_000);
    it("dropped on 403 for one card only: the others keep theirs (t3 forbidden, t2 and t1 down)", async () => {
      await start();
      expect(await refresh((id) => Promise.resolve(id === "t3" ? j({ error: "no" }, 403) : j({ error: "boom" }, 500)))).toEqual({ loading: false, mine: 4, equal: true, erased: "Erased t2=Someone else | Erased t3=Not known | Gen erased source=You" });
    }, 30_000);
    it("a 200 answer without erased_by_you on the FIRST read is 'Not known', never 'Someone else'", async () => {
      build(7); addErased("t2", 31); addErased("t3", 32); stub();
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      tombHandler = (id) => Promise.resolve(j({ id, lifted_at: null, may_lift: true }));
      window.history.pushState({}, "", "/removals"); render(<App />); await loaded();
      expect(observe()).toEqual({ loading: false, mine: 3, equal: true, erased: NONE });
      fireEvent.click(screen.getByTestId("scope-all")); goLane("settled");
      expect(within(screen.getByTestId("list")).queryAllByTestId("row-erased").every((c) => !/Someone else/.test(c.textContent!))).toBe(true);
    }, 30_000);
    it("a card that leaves the list drops its author; when it comes back and the read fails, it is not remembered", async () => {
      await start();
      const t3 = TRAIL.find((e) => e.tombstone_id === "t3");
      TRAIL = TRAIL.filter((e) => e.tombstone_id !== "t3");
      expect(await refresh(() => Promise.resolve(j({ error: "boom" }, 500)))).toEqual({ loading: false, mine: 4, equal: true, erased: "Erased t2=Someone else | Gen erased source=You" });
      TRAIL.push(t3);
      expect(await refresh(() => Promise.resolve(j({ error: "boom" }, 500)))).toEqual({ loading: false, mine: 4, equal: true, erased: "Erased t2=Someone else | Erased t3=Not known | Gen erased source=You" });
    }, 30_000);
    it("an author that was never known is not invented by a failed read: first read fails, then another fails, both 'Not known'", async () => {
      build(7); addErased("t2", 31); addErased("t3", 32); stub();
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      tombHandler = () => Promise.resolve(j({ error: "boom" }, 500));
      window.history.pushState({}, "", "/removals"); render(<App />); await loaded();
      expect(observe()).toEqual({ loading: false, mine: 3, equal: true, erased: NONE });
      expect(await refresh(() => Promise.resolve(j({ error: "boom" }, 503)))).toEqual({ loading: false, mine: 3, equal: true, erased: NONE });
      expect(await refresh(() => Promise.resolve(j({ error: "boom" }, 500)))).toEqual({ loading: false, mine: 3, equal: true, erased: NONE });
    }, 30_000);
    it("a person change keeps nothing of the other person: bob's failed read shows 'Not known' for every card alice had", async () => {
      build(7); addErased("t2", 31); addErased("t3", 32); stub();
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const scr = (who: string) => <RemovalsScreen {...({ route: "removals", params: {} } as any)} subject={who} whoAnswered={true} />;
      tombHandler = (id) => Promise.resolve(okFor(id));
      window.history.pushState({}, "", "/removals"); const r = render(scr("u-alice")); await loaded();
      expect(observe().erased).toBe(KNOWN);
      tombHandler = () => Promise.resolve(j({ error: "boom" }, 500));
      r.rerender(scr("u-bob")); await loaded();
      expect(observe()).toEqual({ loading: false, mine: 3, equal: true, erased: NONE });
      await adv(7000);
      expect(observe().erased).toBe(NONE);
    }, 30_000);
    // the right to lift: t1 was erased by you, t2 by someone else (an administrator may still lift it), t3 by someone else and may not be lifted by you
    const lifts = () => {
      fireEvent.click(screen.getByTestId("scope-all")); goLane("settled");
      const out: string[] = [];
      for (const c of within(screen.getByTestId("list")).queryAllByTestId("row-erased")) {
        fireEvent.click(within(c).getByTestId("see-trail"));
        const title = within(c).getByTestId("card-title").textContent!.replace("Gen erased source", "t1").replace("Erased ", "");
        out.push(title + ":" + (within(c).queryByTestId("lift") ? "card-lift " : "") + (screen.queryByTestId("pane-lift") ? "pane-lift " : "") + (screen.queryByTestId("lift-not-yours") ? "not-yours" : ""));
      }
      fireEvent.click(screen.getByTestId("scope-mine"));
      return out.map((x) => x.trim()).sort().join(" | ");
    };
    it("the right to lift is never kept from an old answer: after a failed read there is no Lift button and no 'not yours' line, until a new answer", async () => {
      build(7); addErased("t2", 31); addErased("t3", 32); stub();
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      let t2lift = true;
      const answer = (id: string) => Promise.resolve(okFor(id, id === "t2" ? { may_lift: t2lift } : id === "t3" ? { may_lift: false, erased_by_you: false } : {}));
      tombHandler = answer;
      window.history.pushState({}, "", "/removals"); render(<App />); await loaded();
      expect(lifts()).toBe("t1:card-lift pane-lift | t2:card-lift pane-lift | t3:not-yours"); // an administrator (t2) may lift; t3 may not
      await refresh(() => Promise.resolve(j({ error: "boom" }, 500)));
      expect(lifts()).toBe("t1: | t2: | t3:"); // the right is unknown: neither a button nor a line (the authors are checked by refresh)
      t2lift = false;
      await refresh(answer);
      expect(lifts()).toBe("t1:card-lift pane-lift | t2:not-yours | t3:not-yours"); // the administrator lost the right: the NEW answer says so
    }, 30_000);
    it("a 200 answer that names the author but has no may_lift grants no Lift: no button, and the 'not yours' line", async () => {
      build(7); addErased("t2", 31); addErased("t3", 32); stub();
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      tombHandler = (id) => Promise.resolve(j({ id, lifted_at: null, erased_by_you: id !== "t2" }));
      window.history.pushState({}, "", "/removals"); render(<App />); await loaded();
      expect(observe()).toEqual({ loading: false, mine: 5, equal: true, erased: KNOWN });
      expect(lifts()).toBe("t1:not-yours | t2:not-yours | t3:not-yours");
    }, 30_000);
  });
});
// the tip's observations; equal to the previous tip (a7d1ca29) cell for cell except 'action refresh / fail' (3 -> 5) and 'a new erase / fail' (2 -> 4): a known author is kept
const WANT: Record<string, any> = {
  "first load / fast": {"s1": {"loading": false, "mine": 5, "equal": true, "erased": "Erased t2=Someone else | Erased t3=You | Gen erased source=You"}, "s5": {"loading": false, "mine": 5, "equal": true, "erased": "Erased t2=Someone else | Erased t3=You | Gen erased source=You"}, "s7": {"loading": false, "mine": 5, "equal": true, "erased": "Erased t2=Someone else | Erased t3=You | Gen erased source=You"}},
  "first load / late": {"s1": {"loading": true}, "s5": {"loading": false, "mine": 3, "equal": true, "erased": "Erased t2=Not known | Erased t3=Not known | Gen erased source=Not known"}, "s7": {"loading": false, "mine": 5, "equal": true, "erased": "Erased t2=Someone else | Erased t3=You | Gen erased source=You"}},
  "first load / fail": {"s1": {"loading": false, "mine": 3, "equal": true, "erased": "Erased t2=Not known | Erased t3=Not known | Gen erased source=Not known"}, "s5": {"loading": false, "mine": 3, "equal": true, "erased": "Erased t2=Not known | Erased t3=Not known | Gen erased source=Not known"}, "s7": {"loading": false, "mine": 3, "equal": true, "erased": "Erased t2=Not known | Erased t3=Not known | Gen erased source=Not known"}},
  "first load / never": {"s1": {"loading": true}, "s5": {"loading": false, "mine": 3, "equal": true, "erased": "Erased t2=Not known | Erased t3=Not known | Gen erased source=Not known"}, "s7": {"loading": false, "mine": 3, "equal": true, "erased": "Erased t2=Not known | Erased t3=Not known | Gen erased source=Not known"}},
  "first load / one": {"s1": {"loading": true}, "s5": {"loading": false, "mine": 4, "equal": true, "erased": "Erased t2=Someone else | Erased t3=Not known | Gen erased source=You"}, "s7": {"loading": false, "mine": 4, "equal": true, "erased": "Erased t2=Someone else | Erased t3=Not known | Gen erased source=You"}},
  "action refresh / fast": {"before": {"loading": false, "mine": 5, "equal": true, "erased": "Erased t2=Someone else | Erased t3=You | Gen erased source=You"}, "s1": {"loading": false, "mine": 5, "equal": true, "erased": "Erased t2=Someone else | Erased t3=You | Gen erased source=You"}, "s5": {"loading": false, "mine": 5, "equal": true, "erased": "Erased t2=Someone else | Erased t3=You | Gen erased source=You"}, "s7": {"loading": false, "mine": 5, "equal": true, "erased": "Erased t2=Someone else | Erased t3=You | Gen erased source=You"}},
  "action refresh / late": {"before": {"loading": false, "mine": 5, "equal": true, "erased": "Erased t2=Someone else | Erased t3=You | Gen erased source=You"}, "s1": {"loading": false, "mine": 5, "equal": true, "erased": "Erased t2=Someone else | Erased t3=You | Gen erased source=You"}, "s5": {"loading": false, "mine": 5, "equal": true, "erased": "Erased t2=Someone else | Erased t3=You | Gen erased source=You"}, "s7": {"loading": false, "mine": 5, "equal": true, "erased": "Erased t2=Someone else | Erased t3=You | Gen erased source=You"}},
  "action refresh / fail": {"before": {"loading": false, "mine": 5, "equal": true, "erased": "Erased t2=Someone else | Erased t3=You | Gen erased source=You"}, "s1": {"loading": false, "mine": 5, "equal": true, "erased": "Erased t2=Someone else | Erased t3=You | Gen erased source=You"}, "s5": {"loading": false, "mine": 5, "equal": true, "erased": "Erased t2=Someone else | Erased t3=You | Gen erased source=You"}, "s7": {"loading": false, "mine": 5, "equal": true, "erased": "Erased t2=Someone else | Erased t3=You | Gen erased source=You"}},
  "action refresh / never": {"before": {"loading": false, "mine": 5, "equal": true, "erased": "Erased t2=Someone else | Erased t3=You | Gen erased source=You"}, "s1": {"loading": false, "mine": 5, "equal": true, "erased": "Erased t2=Someone else | Erased t3=You | Gen erased source=You"}, "s5": {"loading": false, "mine": 5, "equal": true, "erased": "Erased t2=Someone else | Erased t3=You | Gen erased source=You"}, "s7": {"loading": false, "mine": 5, "equal": true, "erased": "Erased t2=Someone else | Erased t3=You | Gen erased source=You"}},
  "action refresh / one": {"before": {"loading": false, "mine": 5, "equal": true, "erased": "Erased t2=Someone else | Erased t3=You | Gen erased source=You"}, "s1": {"loading": false, "mine": 5, "equal": true, "erased": "Erased t2=Someone else | Erased t3=You | Gen erased source=You"}, "s5": {"loading": false, "mine": 5, "equal": true, "erased": "Erased t2=Someone else | Erased t3=You | Gen erased source=You"}, "s7": {"loading": false, "mine": 5, "equal": true, "erased": "Erased t2=Someone else | Erased t3=You | Gen erased source=You"}},
  "trail retry / fast": {"s1": {"loading": false, "mine": 5, "equal": true, "erased": "Erased t2=Someone else | Erased t3=You | Gen erased source=You"}, "s5": {"loading": false, "mine": 5, "equal": true, "erased": "Erased t2=Someone else | Erased t3=You | Gen erased source=You"}, "s7": {"loading": false, "mine": 5, "equal": true, "erased": "Erased t2=Someone else | Erased t3=You | Gen erased source=You"}},
  "trail retry / late": {"s1": {"loading": true}, "s5": {"loading": false, "mine": 3, "equal": true, "erased": "Erased t2=Not known | Erased t3=Not known | Gen erased source=Not known"}, "s7": {"loading": false, "mine": 5, "equal": true, "erased": "Erased t2=Someone else | Erased t3=You | Gen erased source=You"}},
  "trail retry / fail": {"s1": {"loading": false, "mine": 3, "equal": true, "erased": "Erased t2=Not known | Erased t3=Not known | Gen erased source=Not known"}, "s5": {"loading": false, "mine": 3, "equal": true, "erased": "Erased t2=Not known | Erased t3=Not known | Gen erased source=Not known"}, "s7": {"loading": false, "mine": 3, "equal": true, "erased": "Erased t2=Not known | Erased t3=Not known | Gen erased source=Not known"}},
  "trail retry / never": {"s1": {"loading": true}, "s5": {"loading": false, "mine": 3, "equal": true, "erased": "Erased t2=Not known | Erased t3=Not known | Gen erased source=Not known"}, "s7": {"loading": false, "mine": 3, "equal": true, "erased": "Erased t2=Not known | Erased t3=Not known | Gen erased source=Not known"}},
  "trail retry / one": {"s1": {"loading": true}, "s5": {"loading": false, "mine": 4, "equal": true, "erased": "Erased t2=Someone else | Erased t3=Not known | Gen erased source=You"}, "s7": {"loading": false, "mine": 4, "equal": true, "erased": "Erased t2=Someone else | Erased t3=Not known | Gen erased source=You"}},
  "a new erase / fast": {"before": {"loading": false, "mine": 5, "equal": true, "erased": "Erased t2=Someone else | Erased t3=You | Gen erased source=You"}, "s1": {"loading": false, "mine": 5, "equal": true, "erased": "Erased t2=Someone else | Erased t3=You | Gen erased source=You | Gen source 0=You"}, "s5": {"loading": false, "mine": 5, "equal": true, "erased": "Erased t2=Someone else | Erased t3=You | Gen erased source=You | Gen source 0=You"}, "s7": {"loading": false, "mine": 5, "equal": true, "erased": "Erased t2=Someone else | Erased t3=You | Gen erased source=You | Gen source 0=You"}},
  "a new erase / late": {"before": {"loading": false, "mine": 5, "equal": true, "erased": "Erased t2=Someone else | Erased t3=You | Gen erased source=You"}, "s1": {"loading": false, "mine": 4, "equal": true, "erased": "Erased t2=Someone else | Erased t3=You | Gen erased source=You | Gen source 0=Not known"}, "s5": {"loading": false, "mine": 4, "equal": true, "erased": "Erased t2=Someone else | Erased t3=You | Gen erased source=You | Gen source 0=Not known"}, "s7": {"loading": false, "mine": 5, "equal": true, "erased": "Erased t2=Someone else | Erased t3=You | Gen erased source=You | Gen source 0=You"}},
  "a new erase / fail": {"before": {"loading": false, "mine": 5, "equal": true, "erased": "Erased t2=Someone else | Erased t3=You | Gen erased source=You"}, "s1": {"loading": false, "mine": 4, "equal": true, "erased": "Erased t2=Someone else | Erased t3=You | Gen erased source=You | Gen source 0=Not known"}, "s5": {"loading": false, "mine": 4, "equal": true, "erased": "Erased t2=Someone else | Erased t3=You | Gen erased source=You | Gen source 0=Not known"}, "s7": {"loading": false, "mine": 4, "equal": true, "erased": "Erased t2=Someone else | Erased t3=You | Gen erased source=You | Gen source 0=Not known"}},
  "a new erase / never": {"before": {"loading": false, "mine": 5, "equal": true, "erased": "Erased t2=Someone else | Erased t3=You | Gen erased source=You"}, "s1": {"loading": false, "mine": 4, "equal": true, "erased": "Erased t2=Someone else | Erased t3=You | Gen erased source=You | Gen source 0=Not known"}, "s5": {"loading": false, "mine": 4, "equal": true, "erased": "Erased t2=Someone else | Erased t3=You | Gen erased source=You | Gen source 0=Not known"}, "s7": {"loading": false, "mine": 4, "equal": true, "erased": "Erased t2=Someone else | Erased t3=You | Gen erased source=You | Gen source 0=Not known"}},
  "a new erase / one": {"before": {"loading": false, "mine": 5, "equal": true, "erased": "Erased t2=Someone else | Erased t3=You | Gen erased source=You"}, "s1": {"loading": false, "mine": 4, "equal": true, "erased": "Erased t2=Someone else | Erased t3=You | Gen erased source=You | Gen source 0=Not known"}, "s5": {"loading": false, "mine": 4, "equal": true, "erased": "Erased t2=Someone else | Erased t3=You | Gen erased source=You | Gen source 0=Not known"}, "s7": {"loading": false, "mine": 4, "equal": true, "erased": "Erased t2=Someone else | Erased t3=You | Gen erased source=You | Gen source 0=Not known"}},
  "person change / fast": {"s1": {"loading": false, "mine": 5, "equal": true, "erased": "Erased t2=Someone else | Erased t3=You | Gen erased source=You"}, "s7": {"loading": false, "mine": 5, "equal": true, "erased": "Erased t2=Someone else | Erased t3=You | Gen erased source=You"}},
  "person change / late": {"s1": {"loading": false, "mine": 5, "equal": true, "erased": "Erased t2=Someone else | Erased t3=You | Gen erased source=You"}, "s7": {"loading": false, "mine": 5, "equal": true, "erased": "Erased t2=Someone else | Erased t3=You | Gen erased source=You"}},
  "person change / fail": {"s1": {"loading": false, "mine": 5, "equal": true, "erased": "Erased t2=Someone else | Erased t3=You | Gen erased source=You"}, "s7": {"loading": false, "mine": 5, "equal": true, "erased": "Erased t2=Someone else | Erased t3=You | Gen erased source=You"}},
  "person change / never": {"s1": {"loading": false, "mine": 5, "equal": true, "erased": "Erased t2=Someone else | Erased t3=You | Gen erased source=You"}, "s7": {"loading": false, "mine": 5, "equal": true, "erased": "Erased t2=Someone else | Erased t3=You | Gen erased source=You"}},
  "person change / one": {"s1": {"loading": false, "mine": 5, "equal": true, "erased": "Erased t2=Someone else | Erased t3=You | Gen erased source=You"}, "s7": {"loading": false, "mine": 5, "equal": true, "erased": "Erased t2=Someone else | Erased t3=You | Gen erased source=You"}},
};

describe("filters and groups", () => {
  const apply = (...ids: string[]) => { fireEvent.click(screen.getByTestId("open-filters")); for (const id of ids) fireEvent.click(screen.getByTestId(id)); fireEvent.click(screen.getByTestId("draft-apply")); };
  const total = () => laneN("needs") + laneN("under") + laneN("settled");
  it("Kind, Who and Status each narrow the list, show a removable chip, and Clear all restores it", async () => {
    await open();
    const all = total();
    apply("f-kind-document");
    expect(total()).toBe(1); expect(screen.getAllByTestId("active-chip")).toHaveLength(1);
    fireEvent.click(screen.getByLabelText("Remove filter Documents"));
    expect(total()).toBe(all); expect(screen.queryByTestId("active-chip")).toBeNull();
    apply("f-who-you");
    expect(total()).toBeLessThan(all); expect(screen.getByTestId("filter-n").textContent).toBe("1");
    apply("f-who-you", "f-status-hidden"); // toggles who off, status on
    const hiddenOnly = total();
    expect(hiddenOnly).toBeGreaterThan(0); expect(hiddenOnly).toBeLessThan(all);
    apply("f-kind-source", "f-who-other");
    expect(screen.getAllByTestId("active-chip").length).toBeGreaterThanOrEqual(2);
    fireEvent.click(screen.getByTestId("clear-all"));
    expect(total()).toBe(all); expect(screen.queryByTestId("active-chip")).toBeNull();
  });
  it("'Nothing matches these filters.' when nothing is left; the drawer carries the state legend and only today's states", async () => {
    await open();
    apply("f-kind-idea"); // build(7) has no ideas
    goLane("needs");
    expect(screen.getByTestId("no-cards").textContent).toBe("Nothing matches these filters.");
    fireEvent.click(screen.getByTestId("open-filters"));
    expect(screen.getByTestId("legend").textContent).toMatch(/Hidden.*Cut loose.*Erased.*Connection cut.*In the trash.*Archived/);
    expect(screen.getByTestId("filters-drawer").textContent).not.toMatch(/Contradicted|Superseded|Debunked|May be dated|Credibility/);
  });
  it("Group by: State puts a head row per state; Newest first has none and sorts by time", async () => {
    await open();
    goLane("under");
    expect(screen.getAllByTestId("group-head").length).toBeGreaterThan(0);
    fireEvent.click(screen.getByTestId("group-flat"));
    expect(screen.queryAllByTestId("group-head")).toHaveLength(0);
    const metas = cards().map((c) => c.getAttribute("data-cid"));
    expect(metas).toHaveLength(Number(screen.getByTestId("shown").textContent!.split(" ")[0]));
    expect(screen.getByTestId("shown").textContent).toMatch(/newest first/);
  });
});

describe("the Library's time strip", () => {
  it("is the shared component: bars, four-way span control saved to the account, Hide and Show", async () => {
    await open();
    const strip = screen.getByTestId("timeline");
    expect(strip.getAttribute("data-feed")).toBe("ready");
    expect(screen.getByTestId("tl-meaning").textContent).toBe("When it shifted");
    expect(screen.getByTestId("tl-count").textContent).toMatch(/shifts? in this week/i);
    fireEvent.click(screen.getByTestId("tl-month"));
    await waitFor(() => expect(settingsPuts).toEqual([{ value: "this_month", version: 1 }]));
    fireEvent.click(screen.getByTestId("tl-hide"));
    expect(screen.getByTestId("tl-show").textContent).toMatch(/Show timeline/);
    await waitFor(() => expect(settingsPuts.at(-1).value).toBe("this_month;hidden"));
    fireEvent.click(screen.getByTestId("tl-show"));
    expect(screen.getByTestId("tl-bars")).toBeTruthy();
  });
  it("picking a period (keyboard on the bars) filters the list; clearing restores it", async () => {
    await open();
    const all = laneN("needs") + laneN("under");
    fireEvent.keyDown(screen.getByTestId("tl-bars"), { key: "ArrowRight" }); // today
    await waitFor(() => expect(screen.getByTestId("tl-filter")).toBeTruthy());
    const inDay = laneN("needs") + laneN("under");
    expect(inDay).toBeGreaterThan(0); expect(inDay).toBeLessThan(all);
    expect(screen.getByTestId("tl-hidden").textContent).toMatch(/hidden by the time filter/);
    fireEvent.click(screen.getByTestId("tl-filter-clear"));
    expect(laneN("needs") + laneN("under")).toBe(all);
  });
});

describe("person guard: every write re-checks the state epoch AND who is signed in (mutants: drop either check and one of these goes red)", () => {
  it("MUTANT-EPOCH: after the page's state is reset (a person change), a click writes nothing and says so", async () => {
    await open();
    goLane("under");
    const btn = within(cards()[0]).getByTestId("show-again");
    resetState(); // bumps the epoch, as a change of person does
    fireEvent.click(btn);
    await waitFor(() => expect(screen.getAllByTestId("row-error")[0].textContent).toBe("The person signed in changed, so nothing was done."));
    expect(posts()).toHaveLength(0);
  });
  it("MUTANT-PERSON: when who is signed in is no longer the person the screen opened for, a click writes nothing and says so", async () => {
    await open();
    goLane("under");
    const btn = within(cards()[0]).getByTestId("show-again");
    whoamiSub = "u-mallory";
    fireEvent.click(btn);
    await waitFor(() => expect(screen.getAllByTestId("row-error")[0].textContent).toBe("The person signed in changed, so nothing was done."));
    expect(posts()).toHaveLength(0);
  });
  it("the guard is also on the erase from the pane", async () => {
    await open();
    fireEvent.click(within(cards()[0]).getByTestId("erase"));
    fireEvent.change(screen.getByTestId("typed-input"), { target: { value: "ERASE" } });
    whoamiSub = "u-mallory";
    fireEvent.click(screen.getByTestId("typed-ok"));
    await waitFor(() => expect(screen.getAllByTestId("row-error").length).toBeGreaterThan(0));
    expect(posts()).toHaveLength(0);
  });
});

describe("destructive confirms are keyed per target", () => {
  it("opening Erase on one card never arms another: the other card's Erase is off, and the word typed for one is not carried to the next", async () => {
    await open();
    const [a, b] = cards();
    expect(a.getAttribute("data-cid")).not.toBe(b.getAttribute("data-cid"));
    fireEvent.click(within(a).getByTestId("erase"));
    expect(screen.getByTestId("typed-confirm").getAttribute("data-target")).toBe(a.getAttribute("data-cid"));
    fireEvent.change(screen.getByTestId("typed-input"), { target: { value: "ERASE" } });
    expect((within(b).getByTestId("erase") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId("typed-cancel"));
    fireEvent.click(within(b).getByTestId("erase"));
    expect(screen.getByTestId("typed-confirm").getAttribute("data-target")).toBe(b.getAttribute("data-cid"));
    expect((screen.getByTestId("typed-input") as HTMLInputElement).value).toBe("");
    expect((screen.getByTestId("typed-ok") as HTMLButtonElement).disabled).toBe(true);
    expect(posts()).toHaveLength(0);
  });
});

describe("page title and storage", () => {
  it("a planted private title is not in document.title, localStorage, sessionStorage or the address", async () => {
    DOCS.push({ title: "PLANTED-private-title", path: "documents/k-a/.trash/p.md", updated: iso(H), outbound_links: [] });
    await open();
    fireEvent.click(screen.getByTestId("scope-mine"));
    const c = cards().concat((goLane("under"), cards())).find((x) => /PLANTED/.test(x.textContent!));
    expect(c).toBeTruthy();
    fireEvent.click(within(c!).getByTestId("see-trail"));
    expect(document.title + location.href + JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage })).not.toMatch(/PLANTED/);
  });
});

describe("review 1, point 3: Follow scroll hears the page scroll (phone width, where the list does not scroll)", () => {
  it("a scroll on the document moves the pane to the card nearest the top", async () => {
    await open();
    goLane("under");
    const list = cards();
    let offset = 0;
    const rect = (b: number) => ({ top: b - 100, bottom: b, left: 0, right: 0, width: 0, height: 100, x: 0, y: b - 100, toJSON: () => ({}) }) as DOMRect;
    list.forEach((c, i) => { c.getBoundingClientRect = () => rect(200 * (i + 1) - offset); });
    (document.querySelector("[data-sticky]") as HTMLElement).getBoundingClientRect = () => rect(50);
    expect(screen.getByTestId("pane").getAttribute("data-cid")).toBe(list[0].getAttribute("data-cid"));
    offset = 650; // the page scrolled: the first cards are above the lane radios
    document.dispatchEvent(new Event("scroll"));
    await waitFor(() => expect(screen.getByTestId("pane").getAttribute("data-cid")).toBe(list[3].getAttribute("data-cid")));
  });
});
