// "Used in this chat", attempt 5 (rwr-chat-used-panel): an unknown result stays unknown until an ANSWER settles it.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within } from "@testing-library/react";
import { App } from "../src/App";
import { setFetcher, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { createChatFake, plant, type Who } from "../e2e/chat-fake.mjs";
import { GUARD_TIMEOUT } from "../src/screens/chat/used-data";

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
const tickOf = (r: HTMLElement) => within(r).getByTestId("used-tick");
const btn = (id: string) => screen.getByTestId(id);
const sRows = () => within(screen.getByTestId("used-sources")).queryAllByTestId("used-row");
const cRows = () => within(screen.getByTestId("used-claims")).queryAllByTestId("used-row");
async function plantSet(room: string, n: number, claims = 0) {
  const set = fake.hook("plant-set", { n, claims, prefix: "R8" }) as { sources: string[]; claims: string[] };
  plantAnswer(room, ctx(set.sources));
  await boot(room);
  await waitFor(() => expect(Number(screen.getByTestId("used-n-sources").textContent)).toBe(n), { timeout: 10000 });
  if (claims) await waitFor(() => expect(Number(screen.getByTestId("used-n-claims").textContent)).toBe(claims), { timeout: 10000 });
  await waitFor(() => expect(screen.queryAllByTestId("used-title").some((t) => t.textContent === "A source in the library")).toBe(false), { timeout: 10000 });
  return set;
}
beforeEach(() => { cleanup(); clearRequestLog(); resetState(); who = "alice"; wrap = null; seed(); stub(); GUARD_TIMEOUT.ms = 12000; window.history.pushState({}, "", "/"); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); GUARD_TIMEOUT.ms = 12000; });

const URL_OF = { refs: "pending-refs", coverage: "contract/gaps", save: "contract/saved", flag: "contract/flags" } as const;
describe("a row stays 'may or may not' until an answer settles it", () => {
  it("a lost flag, then a Retry whose flags read fails (503): the card is still 'may or may not', never 'were not flagged'", async () => {
    await plantSet(ids.rLibrary, 1);
    fireEvent.click(tickOf(sRows()[0]));
    fake.hook("inject", { method: "POST", url: "contract/flags", after: true, drop: true, times: 1 });
    fireEvent.click(btn("act-flag"));
    const card = await screen.findByTestId("used-failure");
    fake.hook("inject", { method: "GET", url: "contract/flags", status: 503, times: 1 });
    fireEvent.click(within(card).getByTestId("fc-retry"));
    await waitFor(() => expect(screen.getByTestId("used-note")).toBeTruthy());
    const all = screen.getAllByTestId("used-failure").map((c) => c.textContent).join(" | ");
    expect(all).toMatch(/may or may not have been flagged/);
    expect(all).not.toMatch(/were not flagged|not be told from the first/);
    expect(screen.getByTestId("used-note").textContent).toMatch(/1 item may or may not have been flagged/);
  });
  for (const a of ["refs", "coverage", "save"] as const) {
    it(`${a}: a lost answer, Retry, Stop before the write: still 'may or may not'`, async () => {
      await plantSet(ids.rDoc, 1, 1);
      fireEvent.click(tickOf(a === "coverage" ? cRows()[0] : sRows()[0]));
      fake.hook("inject", { method: "POST", url: URL_OF[a], drop: true, times: 1 });
      fireEvent.click(btn("act-" + a));
      const card = await screen.findByTestId("used-failure");
      let n = 0, release: (() => void) | null = null;
      wrap = async (u) => { if (/whoami/.test(u)) { n++; if (n === 1) await new Promise<void>((r) => { release = r; }); } return null; };
      fireEvent.click(within(card).getByTestId("fc-retry"));
      await waitFor(() => expect(release).not.toBeNull());
      fireEvent.click(btn("used-stop"));
      release!();
      await waitFor(() => expect(screen.queryByTestId("used-stop")).toBeNull());
      expect(screen.getByTestId("used-failure").textContent).toMatch(/may or may not have been/);
      expect(screen.getByTestId("used-note").textContent).toMatch(/1 item may or may not have been/);
    });
  }
  it("a lost Save, then a flag of the same row whose flags read fails: 'not flagged' is certain (the Save's unknown does not leak into the flag)", async () => {
    await plantSet(ids.rLibrary, 1);
    fireEvent.click(tickOf(sRows()[0]));
    fake.hook("inject", { method: "POST", url: "contract/saved", drop: true, times: 1 });
    fireEvent.click(btn("act-save"));
    await screen.findByTestId("used-failure");
    fake.hook("inject", { method: "GET", url: "contract/flags", status: 503, times: 1 });
    fireEvent.click(btn("act-flag"));
    await waitFor(() => expect(screen.getAllByTestId("used-failure").map((c) => c.textContent).join(" | ")).toMatch(/flag/));
    const flagCard = screen.getAllByTestId("used-failure").map((c) => c.textContent!).find((t) => /flag/.test(t))!;
    expect(flagCard).toMatch(/were not flagged/);
    expect(flagCard).not.toMatch(/may or may not have been flagged/);
    expect(fake.flags.rows().length).toBe(0);
  });
  it("a lost Save, then a Retry the server refuses (400): the refusal settles the row", async () => {
    await plantSet(ids.rLibrary, 1);
    fireEvent.click(tickOf(sRows()[0]));
    fake.hook("inject", { method: "POST", url: "contract/saved", drop: true, times: 1 });
    fireEvent.click(btn("act-save"));
    const card = await screen.findByTestId("used-failure");
    fake.hook("inject", { method: "POST", url: "contract/saved", status: 400, times: 1 });
    fireEvent.click(within(card).getByTestId("fc-retry"));
    await waitFor(() => expect(screen.getByTestId("used-failure").textContent).toMatch(/not accepted/));
    expect(screen.getByTestId("used-failure").textContent).not.toMatch(/may or may not/);
    expect(screen.queryByTestId("used-note")?.textContent ?? "").not.toMatch(/may or may not/);
  });
});
