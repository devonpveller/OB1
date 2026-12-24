// "Used in this chat", the last two survivors of attempt 3 (rwr-chat-used-panel): a document the person CHOSE in the question must not block the chat; focus is not taken
// back after a click elsewhere.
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
const sRows = () => within(screen.getByTestId("used-sources")).queryAllByTestId("used-row");
const settled = () => waitFor(() => expect(screen.queryAllByTestId("used-title").some((t) => t.textContent === "A source in the library")).toBe(false), { timeout: 10000 });

beforeEach(() => { cleanup(); clearRequestLog(); resetState(); who = "alice"; seed(); stub(); window.history.pushState({}, "", "/"); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe("the last survivors", () => {
  it("a document the person chose that is not there does not block an idea chat that has no document of its own", async () => {
    fake.ideas.ideas.get(ids.idea).document = null;
    const set = fake.hook("plant-set", { n: 1, claims: 0, prefix: "VAN" }) as { sources: string[] };
    plantAnswer(ids.rIdea, ctx(set.sources));
    await boot(ids.rIdea);
    await waitFor(() => expect(Number(screen.getByTestId("used-n-sources").textContent)).toBe(1), { timeout: 10000 });
    await settled();
    fireEvent.click(tickOf(sRows()[0]));
    fireEvent.click(btn("act-refs"));
    const q = await screen.findByTestId("used-ask");
    await waitFor(() => expect(within(q).getAllByTestId("used-doc").length).toBeGreaterThan(0), { timeout: 10000 });
    fireEvent.click(within(q).getAllByTestId("used-doc")[0].querySelector("input")!);
    fake.hook("inject", { method: "POST", url: "pending-refs", status: 404, reply: { error: "no such document" }, times: 1 });
    fireEvent.click(screen.getByTestId("used-ask-ok"));
    const card = await screen.findByTestId("used-failure");
    expect(card.textContent).toMatch(/That document is not available/);
    expect(btn("act-refs").getAttribute("aria-disabled")).not.toBe("true"); // the chat is not blocked: another document can be chosen
    expect(screen.getByTestId("used-hint").textContent).not.toMatch(/no longer available/);
    expect(screen.getByTestId("head-goes").textContent).not.toMatch(/no longer available/);
  });
  it("focus is not taken back after a click elsewhere on the page", async () => {
    const set = fake.hook("plant-set", { n: 1, claims: 0, prefix: "FOC" }) as { sources: string[] };
    plantAnswer(ids.rLibrary, ctx(set.sources));
    await boot(ids.rLibrary);
    await waitFor(() => expect(Number(screen.getByTestId("used-n-sources").textContent)).toBe(1), { timeout: 10000 });
    await settled();
    fireEvent.click(tickOf(sRows()[0]));
    fake.hook("inject", { method: "POST", url: "contract/saved", status: 503, times: 1 });
    fireEvent.click(btn("act-save"));
    const card = await screen.findByTestId("used-failure");
    const retry = within(card).getByTestId("fc-retry");
    retry.focus();
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true })); // a click somewhere else: the hand-back is cancelled
    fireEvent.click(retry);
    await waitFor(() => expect(screen.queryByTestId("used-failure")).toBeNull());
    expect(document.activeElement === document.body || document.activeElement === null).toBe(true);
  });
});
