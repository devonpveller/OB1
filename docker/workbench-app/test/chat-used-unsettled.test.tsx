// "Used in this chat": a lost answer stays unknown through any other action (review 1 of rwr-chat-used-panel, N1), and every [n] goes somewhere (N3).
import { describe, it, expect, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within } from "@testing-library/react";
import { App } from "../src/App";
import { setFetcher, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { createChatFake, plant } from "../e2e/chat-fake.mjs";

let fake = createChatFake();
let ids: Record<string, string> = {};
let whoami = true;
beforeEach(() => {
  cleanup(); clearRequestLog(); resetState(); whoami = true;
  fake = createChatFake(); ids = plant(fake);
  setFetcher(async (u, init) => {
    if (!whoami && /whoami/.test(u)) throw new TypeError("network down");
    const a = fake.handle((init?.method ?? "GET").toUpperCase(), u, init?.body ? JSON.parse(String(init.body)) : undefined, "alice");
    if (a.drop) throw new TypeError("network down");
    return new Response(JSON.stringify(a.body), { status: a.status });
  });
});
const boot = async (room: string, context: any[], body = "ANSWER") => {
  const r = fake.rooms.get(room);
  fake.addEntry(r, "user", "question"); fake.addEntry(r, "assistant", body, context, { passages: context.length });
  window.history.pushState({}, "", `/chat?room=${room}`); render(<App />); await screen.findByTestId("used");
};
const two = async () => {
  const set = fake.hook("plant-set", { n: 2, claims: 0, prefix: "UNS" }) as { sources: string[] };
  await boot(ids.rLibrary, set.sources.map((id) => ({ source_id: id, chunk: 1, held: false, kind: "source", private: false })));
  await waitFor(() => expect(rows().length).toBe(2));
  await waitFor(() => expect(screen.queryAllByTestId("used-title").some((t) => t.textContent === "A source in the library")).toBe(false));
};
const rows = () => within(screen.getByTestId("used-sources")).queryAllByTestId("used-row");
const tick = (i: number) => fireEvent.click(within(rows()[i]).getByTestId("used-tick"));
const press = (id: string) => fireEvent.click(screen.getByTestId(id));
const cards = () => screen.queryAllByTestId("used-failure").map((c) => c.textContent).join(" ");

describe("N1: a row whose answer was lost stays unknown until an answer about it", () => {
  it("a flag kept by the server but never answered, then another row saved, then the flags cannot be read: never 'not flagged'", async () => {
    await two();
    tick(0);
    fake.hook("inject", { method: "POST", url: "contract/flags", after: true, times: 1 });
    press("act-flag");
    await waitFor(() => expect(cards()).toMatch(/may or may not have been flagged/));
    expect(fake.flags.rows().length).toBe(1);
    tick(0); tick(1); press("act-save");
    await waitFor(() => expect(screen.getByTestId("used-note").textContent).toMatch(/Saved 1/));
    tick(0);
    fake.hook("inject", { method: "GET", url: "contract/flags", status: 503, times: 2 });
    press("act-flag");
    await waitFor(() => expect(cards()).toMatch(/flagged/));
    expect(cards()).toMatch(/may or may not have been flagged/);
    expect(cards()).not.toMatch(/not flagged/);
  });
  it("Save alone: A lost, B saved, A again while nobody can say who is signed in", async () => {
    await two();
    tick(0);
    fake.hook("inject", { method: "POST", url: "contract/saved", after: true, times: 1 });
    press("act-save");
    await waitFor(() => expect(cards()).toMatch(/may or may not have been saved/));
    tick(0); tick(1); press("act-save");
    await waitFor(() => expect(screen.getByTestId("used-note").textContent).toMatch(/Saved 1/));
    tick(0); whoami = false; press("act-save");
    await waitFor(() => expect(cards()).toMatch(/saved/));
    expect(cards()).toMatch(/may or may not have been saved/);
    expect(cards()).not.toMatch(/not saved/);
  });
});

describe("N3: [n] of the chat's own subject", () => {
  it("has no row in the panel, so the focus goes to its name under the answer", async () => {
    await boot(ids.rDoc, [{ source_id: "", chunk: 0, held: false, kind: "document", private: false }], "It says so [1].");
    fireEvent.click(await screen.findByTestId("cite-ref"));
    expect(document.activeElement?.getAttribute("data-testid")).toBe("cite");
  });
});
