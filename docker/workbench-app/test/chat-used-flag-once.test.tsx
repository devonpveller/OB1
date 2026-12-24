// "Used in this chat" and the server's one open flag per person and item (rw-flag-once): a row whose flag was there before is counted as "already", never as new.
import { describe, it, expect, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within } from "@testing-library/react";
import { App } from "../src/App";
import { setFetcher, requestLog, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { createChatFake, plant } from "../e2e/chat-fake.mjs";
import { flagOnce, type FlagSnapshot } from "../src/screens/chat/used-data";
import { notDone } from "../src/screens/chat/used-say";

const ALICE = { sub: "u-alice", key: "k-a" };
let fake = createChatFake();
let afterRead: (() => void) | null = null; // runs once, right after the server has answered the read of the person's flags
const flagElsewhere = (id: string) =>
  fake.flags.handle(ALICE, "POST", "/workbench/contract/flags", { item_kind: "source", item_id: id, reason: "wrong_claim", note: "FIRST", from: { kind: "source", ref: id } });

async function open(n: number) {
  const ids = plant(fake) as Record<string, string>;
  const set = fake.hook("plant-set", { n, claims: 0, prefix: "ONCE" }) as { sources: string[] };
  const room = fake.rooms.get(ids.rLibrary);
  fake.addEntry(room, "user", "question");
  fake.addEntry(room, "assistant", "ANSWER", set.sources.map((id) => ({ source_id: id, chunk: 1, held: false, kind: "source", private: false })), { passages: n });
  window.history.pushState({}, "", `/chat?room=${ids.rLibrary}`);
  render(<App />);
  await waitFor(() => expect(screen.getByTestId("used-n-sources").textContent).toBe(String(n)));
  await waitFor(() => expect(screen.queryAllByTestId("used-title").some((t) => t.textContent === "A source in the library")).toBe(false));
  await waitFor(() => expect(requestLog().filter((r) => r.method === "GET" && /contract\/flags/.test(r.url)).length).toBeGreaterThanOrEqual(2)); // the labels' own reads are over
  return set.sources;
}
const pressAll = () => {
  within(screen.getByTestId("used-sources")).getAllByTestId("used-row").forEach((r) => fireEvent.click(within(r).getByTestId("used-tick")));
  clearRequestLog();
  fireEvent.click(screen.getByTestId("act-flag"));
};
const posts = () => requestLog().filter((r) => r.method === "POST" && /contract\/flags$/.test(r.url)).length;
const note = () => screen.getByTestId("used-note").textContent;

beforeEach(() => {
  cleanup(); clearRequestLog(); resetState(); fake = createChatFake(); afterRead = null;
  setFetcher(async (u, init) => {
    const a = fake.handle((init?.method ?? "GET").toUpperCase(), u, init?.body ? JSON.parse(String(init.body)) : undefined, "alice");
    if (afterRead && /contract\/flags\?/.test(u)) { const f = afterRead; afterRead = null; f(); }
    return new Response(JSON.stringify(a.body), { status: a.status });
  });
});

describe("a flag that was there before", () => {
  it("flagged earlier: the read finds it, nothing is sent for it, and it is counted as already flagged", async () => {
    const [first] = await open(2);
    flagElsewhere(first);
    pressAll();
    await waitFor(() => expect(note()).toContain("Flagged 1. See Cleanup, Flagged by you. 1 item was already flagged."));
    expect(posts()).toBe(1);
  });
  it("flagged in another tab after the read: the server answers with the first flag; the row is counted as already flagged, not as new", async () => {
    const [first] = await open(2);
    afterRead = () => { flagElsewhere(first); };
    pressAll();
    await waitFor(() => expect(note()).toContain("Flagged 1. See Cleanup, Flagged by you. 1 item was already flagged."));
    expect(posts()).toBe(2); // the read did not know it, so both were sent
    const rows = fake.flags.rows();
    expect(rows.length).toBe(2);
    expect(rows.find((r: any) => r.item_id === first)).toMatchObject({ reason: "wrong_claim", note: "FIRST", state: "open" });
  });
  it("only a true `already_flagged` counts as already: a new flag and an older server's answer without the field are new", async () => {
    const row = { kind: "source", id: "s1", key: "source:s1" } as any;
    const snap: FlagSnapshot = new Map([["source", { ok: true, has: new Set<string>() }]]);
    for (const [body, already] of [[{ id: "f1" }, false], [{ id: "f1", already_flagged: false }, false], [{ id: "f1", already_flagged: true }, true]] as const) {
      setFetcher(async () => new Response(JSON.stringify(body), { status: already ? 200 : 201 }));
      expect(await flagOnce(row, { kind: "source", ref: "s1" }, snap)).toEqual({ ok: true, already });
    }
  });
  it("the card about too many flags says what this page reads, and nothing untrue about the server", () => {
    expect(notDone("flag", "flags-incomplete", { bound: false, idea: false, from: "ticks", partial: false }).noFixLine)
      .toBe("No. The page reads at most the newest 500 of your open flags of one kind.");
  });
});
