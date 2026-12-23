// "Used in this chat", attempt-3 fixes (rwr-chat-used-panel): a batch of flags reads the person's flags once per kind (not before every write), shows progress and can
// be stopped; a flags read that never answers is given up after FLAG_READ_TIMEOUT and frees the other actions; the action bar stays in sight; small fixes.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within } from "@testing-library/react";
import { App } from "../src/App";
import { setFetcher, requestLog, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { createChatFake, plant, type Who } from "../e2e/chat-fake.mjs";
import { FLAG_READ_TIMEOUT } from "../src/screens/chat/used-data";

let fake = createChatFake();
let who: Who = "alice";
let ids: Record<string, string> = {};
let wrap: ((u: string, init?: RequestInit) => Promise<Response | null> | Response | null) | null = null;
function seed() { fake = createChatFake(); ids = plant(fake); }
function stub() {
  setFetcher(async (u, init) => {
    const o = await wrap?.(u, init);
    if (o) return o;
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const a = fake.handle((init?.method ?? "GET").toUpperCase(), u, body, who);
    if (a.drop) throw new TypeError("network down");
    if (a.hang) return new Promise<Response>(() => {});
    return new Response(JSON.stringify(a.body), { status: a.status });
  });
}
const ctx = (sids: string[], chunk = 1) => sids.map((id) => ({ source_id: id, chunk, held: false, kind: "source", private: false }));
function plantAnswer(room: string, context: any[]) { const r = fake.rooms.get(room); fake.addEntry(r, "user", "question"); fake.addEntry(r, "assistant", "ANSWER", context, { passages: context.length }); }
const boot = async (room: string) => { window.history.pushState({}, "", `/chat?room=${room}`); render(<App />); await screen.findByTestId("used"); };
const rowsIn = () => within(screen.getByTestId("used-sources")).queryAllByTestId("used-row");
const tickOf = (r: HTMLElement) => within(r).getByTestId("used-tick");
const nS = () => Number(screen.getByTestId("used-n-sources").textContent);
const btn = (id: string) => screen.getByTestId(id);
const hint = () => screen.getByTestId("used-hint").textContent!;
async function many(n: number) {
  const set = fake.hook("plant-set", { n, claims: 0, prefix: "MNY" }) as { sources: string[] };
  plantAnswer(ids.rLibrary, ctx(set.sources));
  await boot(ids.rLibrary);
  await waitFor(() => expect(nS()).toBe(n), { timeout: 20000 });
  await waitFor(() => expect(screen.queryAllByTestId("used-title").some((t) => t.textContent === "A source in the library")).toBe(false), { timeout: 20000 });
  return set;
}

beforeEach(() => { cleanup(); clearRequestLog(); resetState(); who = "alice"; wrap = null; seed(); stub(); FLAG_READ_TIMEOUT.ms = 12000; window.history.pushState({}, "", "/"); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); FLAG_READ_TIMEOUT.ms = 12000; });

describe("a batch of flags reads the person's flags once per kind, not before every write", () => {
  for (const n of [40, 200]) {
    it(`${n} rows: one read of the flags, ${n} writes, and two person checks per write at most`, async () => {
      await many(n);
      rowsIn().forEach((r) => fireEvent.click(tickOf(r)));
      clearRequestLog();
      fireEvent.click(btn("act-flag"));
      await waitFor(() => expect(screen.getByTestId("used-note").textContent).toMatch(new RegExp(`Flagged ${n}\\.`)), { timeout: 60000 });
      const log = requestLog();
      const reads = log.filter((r) => r.method === "GET" && /contract\/flags/.test(r.url)).length;
      const writes = log.filter((r) => r.method === "POST" && /contract\/flags$/.test(r.url)).length;
      const who$ = log.filter((r) => /whoami/.test(r.url)).length;
      console.log(`REQUESTS for ${n} rows: total ${log.length}, flag reads ${reads}, flag writes ${writes}, whoami ${who$}`);
      expect(reads).toBe(1);
      expect(writes).toBe(n);
      expect(who$).toBeGreaterThanOrEqual(n + 2); // before every write, and before and after the read (the shell's own poll may add one)
      expect(who$).toBeLessThanOrEqual(n + 4);
      expect(log.length).toBeLessThanOrEqual(2 * n + 12);
      expect(fake.flags.rows().length).toBe(n);
    }, 120000);
  }
  it("Retry reads again (once)", async () => {
    await many(2);
    rowsIn().forEach((r) => fireEvent.click(tickOf(r)));
    fake.hook("inject", { method: "POST", url: "contract/flags", status: 403, times: 1 });
    fireEvent.click(btn("act-flag"));
    const card = await screen.findByTestId("used-failure");
    clearRequestLog();
    fireEvent.click(within(card).getByTestId("fc-retry"));
    await waitFor(() => expect(screen.queryByTestId("used-failure")).toBeNull());
    expect(requestLog().filter((r) => r.method === "GET" && /contract\/flags/.test(r.url)).length).toBe(1);
  });
});

describe("a flags read that never answers is given up", () => {
  it("after the deadline the read is aborted (the request's signal), a card says so with Retry, and the other actions are free", async () => {
    await many(1);
    FLAG_READ_TIMEOUT.ms = 120;
    const signals: AbortSignal[] = [];
    fake.hook("inject", { method: "GET", url: "contract/flags", hang: true, times: 1 });
    wrap = async (u, init) => { if (/contract\/flags\?/.test(u) && init?.signal) signals.push(init.signal as AbortSignal); return null; };
    fireEvent.click(tickOf(rowsIn()[0]));
    fireEvent.click(btn("act-flag"));
    const card = await screen.findByTestId("used-failure");
    expect(card.textContent).toMatch(/your own flags did not answer within 12 seconds/);
    expect(signals.length).toBeGreaterThan(0);
    expect(signals.every((s) => s.aborted)).toBe(true);
    expect(posts().length).toBe(0);
    expect(btn("act-save").getAttribute("aria-disabled")).not.toBe("true");
    expect(btn("act-flag").getAttribute("aria-disabled")).not.toBe("true");
    expect(btn("used-hint") ?? null).toBeTruthy();
    fireEvent.click(within(card).getByTestId("fc-retry"));
    await waitFor(() => expect(fake.flags.rows().length).toBe(1));
  });
  const posts = () => requestLog().filter((r) => r.method !== "GET" && !/source-states$/.test(r.url));
});

describe("progress and Stop", () => {
  it("'Flagging 2 of 6...' while it works; Stop finishes the row in hand, starts no other, says what was done and what was not started, and leaves the rest ticked", async () => {
    await many(6);
    rowsIn().forEach((r) => fireEvent.click(tickOf(r)));
    let release: (() => void) | null = null;
    let posted = 0;
    wrap = async (u, init) => {
      if (init?.method === "POST" && /contract\/flags$/.test(u)) { posted++; if (posted === 2) await new Promise<void>((r) => { release = r; }); }
      return null;
    };
    fireEvent.click(btn("act-flag"));
    await waitFor(() => expect(hint()).toBe("Flagging 2 of 6..."));
    expect(btn("used-stop")).toBeTruthy();
    fireEvent.click(btn("used-stop"));
    release!();
    await waitFor(() => expect(screen.getByTestId("used-note").textContent).toMatch(/Flagged 2\./));
    expect(screen.getByTestId("used-note").textContent).toMatch(/Stopped: 2 of 6 done, 4 not started\. The rest stay ticked\./);
    expect(fake.flags.rows().length).toBe(2);
    expect(screen.queryByTestId("used-failure")).toBeNull();
    const still = rowsIn().filter((r) => tickOf(r).getAttribute("aria-checked") === "true");
    expect(still.length).toBe(4);
    expect(within(still[0]).getByTestId("used-row-line").textContent).toMatch(/not started: you pressed Stop/);
    expect(screen.queryByTestId("used-stop")).toBeNull();
  });
});
