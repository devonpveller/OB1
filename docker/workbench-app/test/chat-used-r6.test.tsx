// "Used in this chat", step 5 (rwr-chat-used-panel): the sentences that were not true (attempt 3), each in the state that used to make them untrue.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within } from "@testing-library/react";
import { App } from "../src/App";
import { setFetcher, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { createChatFake, plant, type Who } from "../e2e/chat-fake.mjs";

let fake = createChatFake();
let who: Who = "alice";
let ids: Record<string, string> = {};
function seed() { fake = createChatFake(); ids = plant(fake); }
function stub() {
  setFetcher(async (u, init) => {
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
const settled = () => waitFor(() => expect(screen.queryAllByTestId("used-title").some((t) => t.textContent === "A source in the library")).toBe(false), { timeout: 10000 });

beforeEach(() => { cleanup(); clearRequestLog(); resetState(); who = "alice"; seed(); stub(); window.history.pushState({}, "", "/"); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

async function plantSet(room: string, n: number, claims: number) {
  const set = fake.hook("plant-set", { n, claims, prefix: "SAY" }) as { sources: string[]; claims: string[] };
  plantAnswer(room, ctx(set.sources));
  await boot(room);
  await waitFor(() => expect(Number(screen.getByTestId("used-n-sources").textContent)).toBe(n), { timeout: 10000 });
  if (claims) await waitFor(() => expect(Number(screen.getByTestId("used-n-claims").textContent)).toBe(claims), { timeout: 10000 });
  await settled();
  return set;
}
const UNTRUE_WHEN_UNKNOWN = /(were|was) not (added|saved|flagged)|nothing was sent|did not take/i;

describe("an unknown outcome says 'may or may not', for all four actions", () => {
  for (const a of ["refs", "coverage", "save", "flag"] as const) {
    it(`${a}: a lost answer`, async () => {
      await plantSet(ids.rDoc, 1, 1);
      fireEvent.click(tickOf(a === "coverage" ? cRows()[0] : sRows()[0]));
      const url = { refs: "pending-refs", coverage: "contract/gaps", save: "contract/saved", flag: "contract/flags" }[a];
      fake.hook("inject", { method: "POST", url, drop: true });
      fireEvent.click(btn("act-" + a));
      const card = await screen.findByTestId("used-failure");
      expect(card.textContent).toMatch(/may or may not have been/);
      expect(card.textContent).not.toMatch(UNTRUE_WHEN_UNKNOWN);
      expect(within(card).getByTestId("fc-retry")).toBeTruthy();
    });
  }
});

describe("a mixed result names both parts and never says 'nothing' beside what was done", () => {
  it("one kind of row is flagged and the other kind's flags could not be read", async () => {
    await plantSet(ids.rLibrary, 1, 1);
    fireEvent.click(tickOf(sRows()[0])); fireEvent.click(tickOf(cRows()[0]));
    fake.hook("inject", { method: "GET", url: "item_kind=claim", status: 500 });
    fireEvent.click(btn("act-flag"));
    const card = await screen.findByTestId("used-failure");
    expect(screen.getByTestId("used-note").textContent).toMatch(/Flagged 1\./);
    expect(card.textContent).not.toMatch(/Nothing was sent\./);
    expect(card.textContent).toMatch(/Nothing was sent for these rows/);
  });
  it("a document that goes away halfway: 'Added 1' and then 'the rest', never 'the ticked items were not added'", async () => {
    const set = await plantSet(ids.rDoc, 2, 0);
    sRows().forEach((r) => fireEvent.click(tickOf(r)));
    fake.hook("inject", { method: "POST", url: "pending-refs", status: 404, reply: { error: "no such document" }, body: set.sources[1] });
    fireEvent.click(btn("act-refs"));
    const card = await screen.findByTestId("used-failure");
    expect(screen.getByTestId("used-note").textContent).toMatch(/Added 1/);
    expect(card.textContent).toMatch(/the rest of the ticked items were not added to it/);
    expect(card.textContent).not.toMatch(/so the ticked items were not added/);
    // the header says the same thing about the same document
    expect(screen.getByTestId("head-goes").textContent).toMatch(/no longer available/);
    expect(screen.queryByTestId("head-bound")).toBeNull();
    expect(hint()).toMatch(/This chat's document is no longer available/);
  });
});

describe("a row's own Flag it never speaks of ticked rows", () => {
  it("a refused flag, a lost answer and an unreadable list: no 'ticked', no 'the rest'", async () => {
    await plantSet(ids.rLibrary, 1, 0);
    for (const inject of [{ method: "POST", url: "contract/flags", status: 401 }, { method: "POST", url: "contract/flags", drop: true }, { method: "GET", url: "contract/flags", status: 500 }]) {
      cleanup(); clearRequestLog(); seed(); stub();
      await plantSet(ids.rLibrary, 1, 0);
      fake.hook("inject", { ...inject });
      fireEvent.click(within(sRows()[0]).getByTestId("used-flag"));
      const card = await screen.findByTestId("used-failure");
      expect(card.textContent).not.toMatch(/ticked|the rest|rows/i);
      expect(card.textContent).toMatch(/This item/);
    }
  });
});

describe("the header and the panel say the same about the document and the idea", () => {
  it("an idea that is gone: both say so, and neither says anything goes to a document", async () => {
    const set = fake.hook("plant-set", { n: 1, claims: 0, prefix: "GON" }) as { sources: string[] };
    plantAnswer(ids.rIdea, ctx(set.sources));
    fake.ideas.ideas.delete(ids.idea);
    await boot(ids.rIdea);
    await waitFor(() => expect(Number(screen.getByTestId("used-n-sources").textContent)).toBe(1), { timeout: 10000 });
    fireEvent.click(tickOf(sRows()[0]));
    await waitFor(() => expect(hint()).toMatch(/This idea is no longer available/));
    expect(screen.getByTestId("head-goes").textContent).toBe("nowhere: this idea is no longer available");
  });
});

describe("'No claim used yet.' only after a complete read", () => {
  it("while the state of the cited sources has not come back (it never does), the panel does not say there is no claim", async () => {
    fake.hook("inject", { method: "POST", url: "source-states", hang: true });
    await (async () => {
      const set = fake.hook("plant-set", { n: 1, claims: 0, prefix: "HNG" }) as { sources: string[] };
      plantAnswer(ids.rLibrary, ctx(set.sources));
      await boot(ids.rLibrary);
    })();
    await waitFor(() => expect(screen.getByTestId("used-checking")).toBeTruthy(), { timeout: 5000 });
    expect(screen.queryByTestId("used-no-claims")).toBeNull();
  });
  it("the state of a source could not be checked: its card says so and 'No claim used yet.' is not said beside it", async () => {
    fake.hook("inject", { method: "POST", url: "source-states", status: 500 });
    const set = fake.hook("plant-set", { n: 1, claims: 0, prefix: "UNK" }) as { sources: string[] };
    plantAnswer(ids.rLibrary, ctx(set.sources));
    await boot(ids.rLibrary);
    await screen.findByTestId("used-states-failure");
    expect(screen.queryByTestId("used-no-claims")).toBeNull();
  });
  it("after a complete read with no claim, it is said", async () => {
    await plantSet(ids.rLibrary, 1, 0);
    await waitFor(() => expect(screen.getByTestId("used-no-claims").textContent).toBe("No claim used yet."));
  });
});

describe("a document search that stops at 50 says there are more", () => {
  it("63 documents match: 'Showing 8 of the first 50 matches' (the search cannot count past 50, so it does not say more)", async () => {
    const base = fake.refs.db().docs.get(fake.CPU);
    for (let i = 0; i < 63; i++) { const path = `docs/more-${i}.md`; fake.refs.db().docs.set(path, { ...base, path, title: `MORE document ${i}` }); }
    await plantSet(ids.rLibrary, 1, 0);
    fireEvent.click(tickOf(sRows()[0]));
    fireEvent.click(btn("act-refs"));
    const q = await screen.findByTestId("used-ask");
    await waitFor(() => expect(within(q).getAllByTestId("used-doc").length).toBe(8), { timeout: 10000 });
    expect(q.textContent).toMatch(/Showing 8 of the first 50 matches\. Search to narrow\./);
    expect(q.textContent).not.toMatch(/there are more/);
    expect(q.textContent).not.toMatch(/Showing 8 of 50\./);
  });
});
