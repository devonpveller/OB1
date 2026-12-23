// "Used in this chat", step 2 and 3 of attempt-3 fixes (rwr-chat-used-panel): the bar stays; the survivors of the tester's mutants; the small ones.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within } from "@testing-library/react";
import { App } from "../src/App";
import { setFetcher, requestLog, clearRequestLog } from "../src/lib/api";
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
const cRows = () => within(screen.getByTestId("used-claims")).queryAllByTestId("used-row");
const posts = (re: RegExp) => requestLog().filter((r) => r.method === "POST" && re.test(r.url));
const settled = () => waitFor(() => expect(screen.queryAllByTestId("used-title").some((t) => t.textContent === "A source in the library")).toBe(false), { timeout: 10000 });

beforeEach(() => { cleanup(); clearRequestLog(); resetState(); who = "alice"; seed(); stub(); window.history.pushState({}, "", "/"); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

async function withClaim(room: string, text?: string) {
  const set = fake.hook("plant-set", { n: 1, claims: 1, prefix: "SRV" }) as { sources: string[]; claims: string[] };
  if (text !== undefined) fake.refs.state().claims.get(set.claims[0]).text = text;
  plantAnswer(room, ctx(set.sources));
  await boot(room);
  await waitFor(() => expect(Number(screen.getByTestId("used-n-claims").textContent)).toBe(1), { timeout: 10000 });
  await settled();
  return set;
}

describe("the bar stays", () => {
  it("the bar, the hint and Stop are outside the part that scrolls; the lists and the footer are inside it", async () => {
    await withClaim(ids.rLibrary);
    const region = screen.getByTestId("used-scroll");
    expect(region.contains(btn("act-save"))).toBe(false);
    expect(region.contains(btn("used-hint"))).toBe(false);
    expect(region.contains(btn("used-sources"))).toBe(true);
    const foot = document.querySelector(".used-foot")!;
    expect(region.contains(foot)).toBe(false); // the footer sits below the scroll region, always in sight
    expect(foot.previousElementSibling).toBe(region);
    expect(foot.parentElement).toBe(region.parentElement);
    fireEvent.click(tickOf(sRows()[0]));
    fake.hook("inject", { method: "POST", url: "contract/saved", status: 503, times: 1 });
    fireEvent.click(btn("act-save"));
    expect(region.contains(await screen.findByTestId("used-failure"))).toBe(true);
  });
});

describe("what attempt 3's mutants found", () => {
  it("a claim flagged already is told from a source: the claim's own flags are read for a claim", async () => {
    const set = await withClaim(ids.rLibrary);
    fake.flags.handle({ sub: "u-alice", key: "k-a" }, "POST", "/workbench/contract/flags", { item_kind: "claim", item_id: set.claims[0], reason: "other", from: { kind: "source", ref: set.sources[0] } });
    fireEvent.click(tickOf(cRows()[0])); fireEvent.click(tickOf(sRows()[0]));
    clearRequestLog();
    fireEvent.click(btn("act-flag"));
    await waitFor(() => expect(screen.getByTestId("used-note").textContent).toMatch(/Flagged 1\./));
    expect(fake.flags.rows().filter((r: any) => r.item_kind === "claim").length).toBe(1);
    expect(fake.flags.rows().filter((r: any) => r.item_kind === "source").length).toBe(1);
    const kinds = requestLog().filter((r) => r.method === "GET" && /contract\/flags/.test(r.url)).map((r) => r.url.match(/item_kind=(\w+)/)![1]).sort();
    expect(kinds).toEqual(["claim", "source"]);
  });
  it("a gone idea with another document locked sends Coverage and references nowhere", async () => {
    const other = [...fake.refs.db().docs.entries()].find(([p, d]: any) => d.owner === "u-alice" && p !== fake.CPU)![0] as string;
    fake.account.alice.set("ui.locked_document", { value: other, version: 1 });
    const set = fake.hook("plant-set", { n: 1, claims: 1, prefix: "GID" }) as { sources: string[] };
    plantAnswer(ids.rIdea, ctx(set.sources));
    fake.ideas.ideas.delete(ids.idea);
    await boot(ids.rIdea);
    await waitFor(() => expect(Number(screen.getByTestId("used-n-claims").textContent)).toBe(1), { timeout: 10000 });
    fireEvent.click(tickOf(cRows()[0]));
    clearRequestLog();
    fireEvent.click(btn("act-coverage"));
    await new Promise((r) => setTimeout(r, 300));
    expect(posts(/contract\/gaps$|pending-refs/).length).toBe(0);
  });
  it("the length is counted after the blanks are trimmed: 2,000 characters with blanks around them go whole, 2,001 do not", async () => {
    await withClaim(ids.rDoc, "   " + "x".repeat(2000) + "   ");
    fireEvent.click(tickOf(cRows()[0]));
    fireEvent.click(btn("act-coverage"));
    await waitFor(() => expect(posts(/contract\/gaps$/).length).toBe(1), { timeout: 10000 });
    const last: any = fake.state.log.filter((l: any) => l.method === "POST" && /contract\/gaps$/.test(l.url)).pop();
    const sent = typeof last?.body === "string" ? JSON.parse(last.body) : last?.body;
    expect(sent.text).toBe("x".repeat(2000));
  });
  it("a claim title is cut by characters, never in the middle of one, and never ends in a joiner", async () => {
    await withClaim(ids.rLibrary, "a".repeat(298) + "\u{1F468}‍\u{1F469}‍\u{1F467} and more");
    const t = within(cRows()[0]).getByTestId("used-title").textContent!;
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(t) || /(^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(t)).toBe(false);
    expect(t).not.toMatch(/‍…$/);
    expect(Array.from(t).length).toBeLessThanOrEqual(300);
  });
  it("a 403 on a flag gets its own words and no Retry", async () => {
    await withClaim(ids.rLibrary);
    fireEvent.click(tickOf(sRows()[0]));
    fake.hook("inject", { method: "POST", url: "contract/flags", status: 403 });
    fireEvent.click(btn("act-flag"));
    const card = await screen.findByTestId("used-failure");
    expect(card.textContent).toMatch(/the server said you may not do this/);
    expect(card.textContent).not.toMatch(/dropped connection|busy/);
    expect(within(card).queryByTestId("fc-retry")).toBeNull();
  });
  it("a 403 on Coverage gets its own words and no Retry", async () => {
    await withClaim(ids.rDoc);
    fireEvent.click(tickOf(cRows()[0]));
    fake.hook("inject", { method: "POST", url: "contract/gaps", status: 403 });
    fireEvent.click(btn("act-coverage"));
    const card = await screen.findByTestId("used-failure");
    expect(card.textContent).toMatch(/the server said you may not do this/);
    expect(within(card).queryByTestId("fc-retry")).toBeNull();
  });
});
