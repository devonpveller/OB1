// "Used in this chat", attempt 4's eight defects (rwr-chat-used-panel): the path from the REAL status to the sentence for every action, an unknown result that Stop
// does not clear, a row's own Flag it without "ticked", Stop asked again before each write, focus after Stop, Save's promise, the 50 cap, an idea's own document.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within } from "@testing-library/react";
import { App } from "../src/App";
import { setFetcher, requestLog, clearRequestLog } from "../src/lib/api";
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
const hint = () => screen.getByTestId("used-hint").textContent!;
const sRows = () => within(screen.getByTestId("used-sources")).queryAllByTestId("used-row");
const cRows = () => within(screen.getByTestId("used-claims")).queryAllByTestId("used-row");
const posts = (re: RegExp) => requestLog().filter((r) => r.method === "POST" && re.test(r.url));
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

// 1. the real status, through the real write, to the sentence
const URL_OF = { refs: "pending-refs", coverage: "contract/gaps", save: "contract/saved", flag: "contract/flags" } as const;
describe("what the server answered decides the sentence, for all four actions", () => {
  for (const a of ["refs", "coverage", "save", "flag"] as const) {
    for (const status of [400, 401, 403, 422, 429, 500, 502, 503, 0]) {
      it(`${a}: ${status === 0 ? "a dropped connection" : "HTTP " + status}`, async () => {
        await plantSet(ids.rDoc, 1, 1);
        fireEvent.click(tickOf(a === "coverage" ? cRows()[0] : sRows()[0]));
        fake.hook("inject", status === 0 ? { method: "POST", url: URL_OF[a], drop: true } : { method: "POST", url: URL_OF[a], status });
        fireEvent.click(btn("act-" + a));
        const card = await screen.findByTestId("used-failure");
        const known = status >= 400 && status < 500;
        if (known) { expect(card.textContent).not.toMatch(/may or may not/); expect(within((a === "coverage" ? cRows() : sRows())[0]).getAllByTestId("used-row-line")[0].textContent).not.toMatch(/answer was lost/); }
        else { expect(card.textContent).toMatch(/may or may not have been/); expect(card.textContent).not.toMatch(/(were|was) not (added|saved|flagged)/); }
      });
    }
  }
});

// 2. a lost answer stays unknown through a Stop
describe("Stop does not clear an unknown result", () => {
  it("six flags whose answers were lost, Retry, Stop while the flags are read: still six that may or may not have been flagged", async () => {
    await plantSet(ids.rLibrary, 6);
    sRows().forEach((r) => fireEvent.click(tickOf(r)));
    fake.hook("inject", { method: "POST", url: "contract/flags", after: true, drop: true, times: 6 });
    fireEvent.click(btn("act-flag"));
    const card = await screen.findByTestId("used-failure");
    expect(fake.flags.rows().length).toBe(6);
    let release: (() => void) | null = null;
    wrap = async (u, init) => { if ((init?.method ?? "GET") === "GET" && /contract\/flags/.test(u)) await new Promise<void>((r) => { release = r; }); return null; };
    fireEvent.click(within(card).getByTestId("fc-retry"));
    await waitFor(() => expect(release).not.toBeNull());
    fireEvent.click(btn("used-stop"));
    release!();
    await waitFor(() => expect(screen.queryByTestId("used-stop")).toBeNull());
    expect(screen.getByTestId("used-note").textContent).toMatch(/6 items may or may not have been flagged/);
    expect(screen.getByTestId("used-failure").textContent).toMatch(/may or may not have been flagged/);
    expect(sRows().every((r) => !/not started/.test(within(r).getByTestId("used-row-line").textContent!))).toBe(true);
  });
});

// 3. a row's own Flag it
describe("a row's own Flag it never speaks of ticked rows", () => {
  it("while it works, after Stop, and in Retry", async () => {
    await plantSet(ids.rLibrary, 1);
    let release: (() => void) | null = null;
    wrap = async (u, init) => { if ((init?.method ?? "GET") === "GET" && /contract\/flags/.test(u)) await new Promise<void>((r) => { release = r; }); return null; };
    fireEvent.click(within(sRows()[0]).getByTestId("used-flag"));
    await waitFor(() => expect(release).not.toBeNull());
    expect(hint()).toBe("Working on this item...");
    fireEvent.click(btn("used-stop"));
    expect(hint()).toBe("Stopping after this one...");
    release!();
    await waitFor(() => expect(screen.queryByTestId("used-stop")).toBeNull());
    const note = screen.getByTestId("used-note").textContent!;
    expect(note).toMatch(/Stopped: this item was not started\./);
    expect(note).not.toMatch(/ticked|the rest/i);
    wrap = null;
    fake.hook("inject", { method: "POST", url: "contract/flags", drop: true, times: 1 });
    fireEvent.click(within(sRows()[0]).getByTestId("used-flag"));
    const card = await screen.findByTestId("used-failure");
    let hold: (() => void) | null = null;
    wrap = async (u, init) => { if ((init?.method ?? "GET") === "GET" && /contract\/flags/.test(u)) await new Promise<void>((r) => { hold = r; }); return null; };
    fireEvent.click(within(card).getByTestId("fc-retry"));
    await waitFor(() => expect(hold).not.toBeNull());
    expect(hint()).toBe("Working on this item..."); // Retry of a row's own flag is still the row's own
    hold!(); wrap = null;
    await waitFor(() => expect(screen.queryByTestId("used-failure")).toBeNull());
    expect(screen.getByTestId("used-note").textContent).not.toMatch(/ticked/);
  });
});

// 4 and 5. Stop between two writes, and the focus
describe("Stop is asked again right before each write", () => {
  it("pressed while who is signed in is asked before row 3: row 3 is not written; focus goes to the note; a later batch is not stopped", async () => {
    await plantSet(ids.rLibrary, 4);
    sRows().forEach((r) => fireEvent.click(tickOf(r)));
    let n = 0, release: (() => void) | null = null;
    wrap = async (u) => { if (/whoami/.test(u)) { n++; if (n === 5) await new Promise<void>((r) => { release = r; }); } return null; };
    fireEvent.click(btn("act-flag"));
    await waitFor(() => expect(release).not.toBeNull());
    const stop = btn("used-stop");
    stop.focus();
    fireEvent.click(stop);
    release!();
    await waitFor(() => expect(screen.queryByTestId("used-stop")).toBeNull());
    expect(posts(/contract\/flags$/).length).toBe(2);
    expect(screen.getByTestId("used-note").textContent).toMatch(/Flagged 2\..*Stopped: 2 of 4 done, 2 not started/);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("used-note"))); // rw-app-gate-under-load: the focus moves in an effect that runs after the commit waitFor saw: wait for the focus itself
    wrap = null;
    fireEvent.click(btn("act-save"));
    await waitFor(() => expect(screen.getByTestId("used-note").textContent).toMatch(/Saved 2 for reading/));
  });
});

// 6. Save's Retry promise
describe("Save's card promises only what is true", () => {
  it("it does not say a kept one is 'reported as already saved'", async () => {
    await plantSet(ids.rLibrary, 1);
    fireEvent.click(tickOf(sRows()[0]));
    fake.hook("inject", { method: "POST", url: "contract/saved", status: 503, times: 1 });
    fireEvent.click(btn("act-save"));
    const card = await screen.findByTestId("used-failure");
    expect(card.textContent).not.toMatch(/already saved/);
    expect(card.textContent).toMatch(/the server keeps one copy of an item/);
    fireEvent.click(within(card).getByTestId("fc-retry"));
    await waitFor(() => expect(screen.getByTestId("used-note").textContent).toMatch(/Saved 1 for reading/));
  });
});

// 7. the 50 cap
describe("the document question at the cap", () => {
  for (const [n, want] of [[49, /Showing 8 of 49\. Search to narrow\./], [50, /Showing 8 of the first 50 matches\. Search to narrow\./]] as const) {
    it(`${n} documents match`, async () => {
      const base = fake.refs.db().docs.get(fake.CPU);
      for (let i = 0; i < n; i++) { const path = `docs/cap-${i}.md`; fake.refs.db().docs.set(path, { ...base, path, title: `CAP document ${i}` }); }
      for (const p of [...fake.refs.db().docs.keys()]) if (!/^docs\/cap-/.test(p)) fake.refs.db().docs.delete(p);
      await plantSet(ids.rLibrary, 1);
      fireEvent.click(tickOf(sRows()[0]));
      fireEvent.click(btn("act-refs"));
      const q = await screen.findByTestId("used-ask");
      await waitFor(() => expect(within(q).getAllByTestId("used-doc").length).toBe(8), { timeout: 10000 });
      expect(q.textContent).toMatch(want);
      expect(q.textContent).not.toMatch(/there are more/);
    });
  }
});

// 8. an idea chat speaks of the idea's document
describe("an idea chat's document goes away", () => {
  it("the card, the hint and the header all say the idea's document; Coverage and references go off", async () => {
    const set = fake.hook("plant-set", { n: 1, claims: 1, prefix: "IDV" }) as { sources: string[] };
    plantAnswer(ids.rIdea, ctx(set.sources));
    fake.ideas.ideas.get(ids.idea).document = { path: fake.CPU, title: "ALPHA Upgrading the CPU" };
    await boot(ids.rIdea);
    await waitFor(() => expect(screen.getByTestId("head-goes").textContent).toMatch(/\(the idea's document\)/), { timeout: 10000 });
    await waitFor(() => expect(Number(screen.getByTestId("used-n-claims").textContent)).toBe(1), { timeout: 10000 });
    await waitFor(() => expect(screen.queryAllByTestId("used-title").some((t) => t.textContent === "A source in the library")).toBe(false), { timeout: 10000 });
    fireEvent.click(tickOf(sRows()[0])); fireEvent.click(tickOf(cRows()[0]));
    fake.hook("inject", { method: "POST", url: "pending-refs", status: 404, reply: { error: "no such document" } });
    fireEvent.click(btn("act-refs"));
    const card = await screen.findByTestId("used-failure");
    expect(card.textContent).toMatch(/The idea's document is no longer available/);
    expect(card.textContent).not.toMatch(/this chat's document|this chat stays bound/i);
    expect(hint()).toMatch(/The idea's document is no longer available/);
    expect(screen.getByTestId("head-goes").textContent).toBe("nowhere: the idea's document is no longer available");
    expect(btn("act-refs").getAttribute("aria-disabled")).toBe("true");
    expect(btn("act-coverage").getAttribute("aria-disabled")).toBe("true");
  });
});

// the sign-in check ends like any other read
describe("a sign-in check that never answers", () => {
  it("is given up: nothing is sent, the card says the app could not tell who is signed in, and the buttons are free", async () => {
    await plantSet(ids.rLibrary, 1);
    GUARD_TIMEOUT.ms = 100;
    fireEvent.click(tickOf(sRows()[0]));
    wrap = (u) => (/whoami/.test(u) ? new Promise<Response>(() => {}) : null);
    fireEvent.click(btn("act-save"));
    const card = await screen.findByTestId("used-failure");
    expect(card.textContent).toMatch(/could not tell who is signed in/);
    expect(posts(/contract\/saved$/).length).toBe(0);
    expect(btn("act-save").getAttribute("aria-disabled")).not.toBe("true");
  });
});
