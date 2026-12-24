// "Used in this chat", attempt-1 fixes (rwr-chat-used-panel): every value the panel writes is pinned (target, kind, added_from, origin, text, reason, from);
// a flag is never doubled (a lost answer, a return to the chat); a claim is never cut and sent; the person who signs out and in again is not left with a
// dead panel; an idea's unreadable document and a gone document are told as what they are; the question and the lock agree; focus goes somewhere sensible.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within, act } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { App } from "../src/App";
import { Chat } from "../src/screens/chat/Chat";
import { ToastProvider } from "../src/shell/Toast";
import { setFetcher, requestLog, clearRequestLog } from "../src/lib/api";
import { resetState, setLockedDocument } from "../src/lib/state";
import { createChatFake, plant, type Who } from "../e2e/chat-fake.mjs";

let fake = createChatFake();
let who: Who = "alice";
let ids: Record<string, string> = {};
function seed() { fake = createChatFake(); ids = plant(fake); }
let wrap: ((u: string, init?: RequestInit) => Promise<Response | null> | Response | null) | null = null;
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
const ctx = (sids: string[], chunk = 1, extra: Record<string, unknown> = {}) => sids.map((id) => ({ source_id: id, chunk, held: false, kind: "source", private: false, ...extra }));
function plantAnswer(room: string, context: any[]) {
  const r = fake.rooms.get(room);
  fake.addEntry(r, "user", "question");
  fake.addEntry(r, "assistant", "ANSWER " + context.map((_, i) => `[${i + 1}]`).join(" "), context, { passages: context.length });
}
const boot = async (room: string) => { window.history.pushState({}, "", `/chat?room=${room}`); render(<App />); await screen.findByTestId("used"); };
const bootChat = async (room: string) => { window.history.pushState({}, "", `/chat?room=${room}`); const v = render(<ToastProvider><Chat subject="u-alice" whoAnswered /></ToastProvider>); await screen.findByTestId("used"); return v; };
const rowsIn = (l: "used-sources" | "used-claims") => within(screen.getByTestId(l)).queryAllByTestId("used-row");
const tickOf = (r: HTMLElement) => within(r).getByTestId("used-tick");
const ticked = () => screen.queryAllByTestId("used-row").filter((r) => tickOf(r).getAttribute("aria-checked") === "true");
const nS = () => Number(screen.getByTestId("used-n-sources").textContent);
const nC = () => Number(screen.getByTestId("used-n-claims").textContent);
const btn = (id: string) => screen.getByTestId(id);
const off = (id: string) => btn(id).getAttribute("aria-disabled") === "true";
const waitTitles = async () => { await waitFor(() => expect(screen.queryAllByTestId("used-title").some((t) => t.textContent === "A source in the library")).toBe(false)); };
const bodiesOf = (re: RegExp) => fake.state.log.filter((l) => l.method === "POST" && re.test(l.url)).map((l) => l.body);
const otherDocs = () => [...fake.refs.db().docs.entries()].filter(([p, d]: any) => d.owner === "u-alice" && p !== fake.CPU && !/\/\.(trash|archive)\//.test(p)).map(([p, d]: any) => ({ path: p as string, title: d.title as string }));
const lock = (path: string) => fake.account.alice.set("ui.locked_document", { value: path, version: 1 });
async function rowsReady(n: number, m: number) { await waitFor(() => expect(nS()).toBe(n)); await waitFor(() => expect(nC()).toBe(m)); await waitTitles(); }

beforeEach(() => { cleanup(); clearRequestLog(); resetState(); who = "alice"; wrap = null; seed(); stub(); document.documentElement.removeAttribute("data-theme"); window.history.pushState({}, "", "/"); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe("every value the panel writes is pinned", () => {
  it("a document chat with ANOTHER document locked: references, Coverage and the flag's origin stay with the chat's own document, and every body is as the routes expect", async () => {
    const other = otherDocs()[0];
    lock(other.path);
    const set = fake.hook("plant-set", { n: 2, claims: 2, prefix: "VAL" }) as { sources: string[]; claims: string[] };
    plantAnswer(ids.rDoc, ctx(set.sources));
    await boot(ids.rDoc);
    await waitFor(() => expect(document.body.textContent).toMatch(new RegExp(other.title.slice(0, 12))));
    await waitFor(() => expect(rowsIn("used-claims").length).toBeGreaterThanOrEqual(2));
    await waitTitles();
    const s = rowsIn("used-sources").find((r) => /ALPHA VAL source 1/.test(r.textContent!))!;
    const c = rowsIn("used-claims").find((r) => /ALPHA VAL claim 1/.test(r.textContent!))!;
    fireEvent.click(tickOf(s)); fireEvent.click(tickOf(c));
    fireEvent.click(btn("act-refs"));
    await waitFor(() => expect(screen.getByTestId("used-note").textContent).toMatch(/Added 2 to the references/));
    expect(screen.queryByTestId("used-ask")).toBeNull();
    const refs = bodiesOf(/pending-refs$/);
    expect(refs).toEqual(expect.arrayContaining([{ path: fake.CPU, source_id: set.sources[0], added_from: "chat" }, { path: fake.CPU, claim_id: set.claims[0], added_from: "chat" }]));
    expect(refs.every((b: any) => b.path === fake.CPU && b.added_from === "chat")).toBe(true);
    fireEvent.click(tickOf(c));
    fireEvent.click(btn("act-coverage"));
    await waitFor(() => expect(screen.getByTestId("used-note").textContent).toMatch(/Added 1 claim to the Coverage of/));
    expect(bodiesOf(/contract\/gaps$/)).toEqual([{ path: fake.CPU, text: "ALPHA VAL claim 1 says something plain", origin: "user" }]);
    fireEvent.click(tickOf(s)); fireEvent.click(tickOf(c));
    fireEvent.click(btn("act-save"));
    await waitFor(() => expect(screen.getByTestId("used-note").textContent).toMatch(/Saved 2 for reading/));
    expect(bodiesOf(/contract\/saved$/)).toEqual(expect.arrayContaining([{ item_kind: "source", item_id: set.sources[0], kind: "reading" }, { item_kind: "claim", item_id: set.claims[0], kind: "reading" }]));
    fireEvent.click(tickOf(s)); fireEvent.click(tickOf(c));
    fireEvent.click(btn("act-flag"));
    await waitFor(() => expect(screen.getByTestId("used-note").textContent).toMatch(/Flagged 2/));
    expect(bodiesOf(/contract\/flags$/)).toEqual(expect.arrayContaining([
      { item_kind: "source", item_id: set.sources[0], reason: "other", from: { kind: "document", ref: fake.CPU } },
      { item_kind: "claim", item_id: set.claims[0], reason: "other", from: { kind: "document", ref: fake.CPU } }]));
    expect(JSON.stringify(fake.state.log.filter((l) => l.method === "POST").map((l) => l.body))).not.toContain(other.path);
  });
  it("a library chat: a flag is from the source (a claim's from is the source it was read in), and a run chat or a source chat has no Coverage even with a document locked", async () => {
    const set = fake.hook("plant-set", { n: 1, claims: 1, prefix: "LIB" }) as { sources: string[]; claims: string[] };
    plantAnswer(ids.rLibrary, ctx(set.sources));
    await boot(ids.rLibrary);
    await rowsReady(1, 1);
    fireEvent.click(tickOf(rowsIn("used-sources")[0])); fireEvent.click(tickOf(rowsIn("used-claims")[0]));
    fireEvent.click(btn("act-flag"));
    await waitFor(() => expect(screen.getByTestId("used-note").textContent).toMatch(/Flagged 2/));
    expect(bodiesOf(/contract\/flags$/).map((b: any) => b.from)).toEqual([{ kind: "source", ref: set.sources[0] }, { kind: "source", ref: set.sources[0] }]);
    for (const room of [ids.rSession, ids.rSource, ids.rChoice]) {
      cleanup(); lock(fake.CPU);
      const s2 = fake.hook("plant-set", { n: 1, claims: 1, prefix: "RUN" + room.slice(-2) }) as { sources: string[] };
      plantAnswer(room, ctx(s2.sources));
      await boot(room);
      await waitFor(() => expect(nC()).toBeGreaterThanOrEqual(1));
      await waitTitles();
      fireEvent.click(tickOf(rowsIn("used-claims")[0]));
      expect(off("act-coverage")).toBe(true);
    }
  });
  it("a claim's words are sent whole (never the 300-character title); above 2,000 characters nothing is sent, the row says so and stays ticked", async () => {
    const set = fake.hook("plant-set", { n: 1, claims: 2, prefix: "LONG" }) as { sources: string[]; claims: string[] };
    const long513 = "L".repeat(500) + " tail words 1";
    fake.refs.state().claims.get(set.claims[0]).text = long513;
    fake.refs.state().claims.get(set.claims[1]).text = "W".repeat(2300);
    plantAnswer(ids.rDoc, ctx(set.sources));
    await boot(ids.rDoc);
    await waitFor(() => expect(nC()).toBeGreaterThanOrEqual(2));
    const c1 = rowsIn("used-claims").find((r) => /^L{20}/.test(within(r).getByTestId("used-title").textContent!))!;
    const c2 = rowsIn("used-claims").find((r) => /^W{20}/.test(within(r).getByTestId("used-title").textContent!))!;
    expect(within(c1).getByTestId("used-title").textContent!.length).toBeLessThanOrEqual(300);
    fireEvent.click(tickOf(c1)); fireEvent.click(tickOf(c2));
    clearRequestLog();
    fireEvent.click(btn("act-coverage"));
    await screen.findByTestId("used-failure");
    expect(bodiesOf(/contract\/gaps$/)).toEqual([{ path: fake.CPU, text: long513, origin: "user" }]); // whole, not cut; the 2,300-character claim was not sent at all
    expect(screen.getByTestId("used-failure").textContent).toMatch(/longer than the 2,000 characters Coverage takes/);
    expect(within(c2).getByTestId("used-row-line").textContent).toMatch(/longer than the 2,000 characters Coverage takes/);
    expect(ticked().map((r) => r.getAttribute("data-key"))).toEqual([c2.getAttribute("data-key")]);
    expect(within(screen.getByTestId("used-failure")).queryByTestId("fc-retry")).toBeNull();
  });
});

describe("a flag is never doubled", () => {
  async function oneRow() {
    const set = fake.hook("plant-set", { n: 1, claims: 0, prefix: "FLG" }) as { sources: string[] };
    plantAnswer(ids.rLibrary, ctx(set.sources));
    await boot(ids.rLibrary);
    await waitFor(() => expect(nS()).toBe(1));
    await waitTitles();
    await waitFor(() => expect(btn("act-flag")).toBeTruthy());
    return rowsIn("used-sources")[0];
  }
  it("the answer is lost after the server saved it: the card says it is not known, and Retry reads the person's own flags first and sends nothing a second time", async () => {
    const row = await oneRow();
    fake.hook("inject", { method: "POST", url: "contract/flags", after: true, times: 1 });
    fireEvent.click(tickOf(row));
    fireEvent.click(btn("act-flag"));
    const card = await screen.findByTestId("used-failure");
    expect(card.textContent).toMatch(/may or may not have been flagged/);
    expect(within(row).getByTestId("used-row-line").textContent).toMatch(/not known whether it was saved/);
    expect(fake.flags.rows().length).toBe(1); // the server did save it
    clearRequestLog();
    fireEvent.click(within(card).getByTestId("fc-retry"));
    await waitFor(() => expect(screen.queryByTestId("used-failure")).toBeNull());
    expect(requestLog().some((r) => r.method === "GET" && /contract\/flags/.test(r.url))).toBe(true);
    expect(requestLog().filter((r) => r.method === "POST" && /contract\/flags$/.test(r.url)).length).toBe(0);
    expect(fake.flags.rows().length).toBe(1);
    expect(within(row).getByTestId("used-flag").textContent).toBe("Flagged ✓");
  });
  it("the answer is lost and the server did NOT save it: Retry flags it once", async () => {
    const row = await oneRow();
    fake.hook("inject", { method: "POST", url: "contract/flags", drop: true, times: 1 });
    fireEvent.click(tickOf(row)); fireEvent.click(btn("act-flag"));
    const card = await screen.findByTestId("used-failure");
    expect(fake.flags.rows().length).toBe(0);
    fireEvent.click(within(card).getByTestId("fc-retry"));
    await waitFor(() => expect(fake.flags.rows().length).toBe(1));
  });
  it("Retry whose read of the person's flags fails sends nothing; the row is still 'may or may not' (nothing was answered), never 'not flagged' (and not 'the connection dropped')", async () => {
    const row = await oneRow();
    fake.hook("inject", { method: "POST", url: "contract/flags", after: true, times: 1 });
    fireEvent.click(tickOf(row)); fireEvent.click(btn("act-flag"));
    const card = await screen.findByTestId("used-failure");
    fake.hook("inject", { method: "GET", url: "contract/flags", status: 500 });
    clearRequestLog();
    fireEvent.click(within(card).getByTestId("fc-retry"));
    await waitFor(() => expect(screen.getByTestId("used-note").textContent).toMatch(/1 item may or may not have been flagged/));
    expect(screen.getByTestId("used-failure").textContent).toMatch(/may or may not have been flagged/);
    expect(screen.getByTestId("used-failure").textContent).not.toMatch(/dropped connection|were not flagged/);
    expect(requestLog().filter((r) => r.method === "POST").length).toBe(0);
    expect(fake.flags.rows().length).toBe(1);
  });
  it("leaving the chat and coming back: the row says Flagged, and a second flag is not made", async () => {
    const row = await oneRow();
    fireEvent.click(within(row).getByTestId("used-flag"));
    await waitFor(() => expect(fake.flags.rows().length).toBe(1));
    cleanup();
    await boot(ids.rLibrary);
    await waitFor(() => expect(nS()).toBe(1));
    await waitFor(() => expect(within(rowsIn("used-sources")[0]).getByTestId("used-flag").textContent).toBe("Flagged ✓"));
    clearRequestLog();
    const again = rowsIn("used-sources")[0];
    fireEvent.click(within(again).getByTestId("used-flag"));
    fireEvent.click(tickOf(again)); fireEvent.click(btn("act-flag"));
    await waitFor(() => expect(screen.getByTestId("used-note").textContent).toMatch(/already flagged/));
    expect(requestLog().filter((r) => r.method === "POST" && /flags$/.test(r.url)).length).toBe(0);
    expect(fake.flags.rows().length).toBe(1);
  });
  it("the person's flags cannot be read at all: Flag it is still offered, but each press reads first, sends nothing and says so; once they can be read it flags once", async () => {
    const set = fake.hook("plant-set", { n: 1, claims: 0, prefix: "FLX" }) as { sources: string[] };
    plantAnswer(ids.rLibrary, ctx(set.sources));
    fake.hook("inject", { method: "GET", url: "contract/flags", status: 500 });
    await boot(ids.rLibrary);
    await waitTitles();
    const row = rowsIn("used-sources")[0];
    clearRequestLog();
    fireEvent.click(within(row).getByTestId("used-flag"));
    const card = await screen.findByTestId("used-failure");
    expect(card.textContent).toMatch(/your own flags could not be read first/);
    expect(requestLog().filter((r) => r.method === "POST").length).toBe(0);
    fake.hook("inject-clear");
    fireEvent.click(within(card).getByTestId("fc-retry"));
    await waitFor(() => expect(fake.flags.rows().length).toBe(1));
  });
  it("references, Coverage and Save with a lost answer: the server makes a repeat harmless (one row each), and Retry reports it as already done", async () => {
    const set = fake.hook("plant-set", { n: 1, claims: 1, prefix: "REP" }) as { sources: string[] };
    plantAnswer(ids.rDoc, ctx(set.sources));
    await boot(ids.rDoc);
    await rowsReady(nS(), nC());
    await waitFor(() => expect(nC()).toBeGreaterThanOrEqual(1));
    const s = rowsIn("used-sources").find((r) => /ALPHA REP source 1/.test(r.textContent!))!;
    const c = rowsIn("used-claims").find((r) => /ALPHA REP claim 1/.test(r.textContent!))!;
    const before = fake.refs.state().pending.size;
    fake.hook("inject", { method: "POST", url: "pending-refs", after: true, times: 1 });
    fireEvent.click(tickOf(s)); fireEvent.click(btn("act-refs"));
    fireEvent.click(within(await screen.findByTestId("used-failure")).getByTestId("fc-retry"));
    await waitFor(() => expect(screen.queryByTestId("used-failure")).toBeNull());
    expect(fake.refs.state().pending.size).toBe(before + 1);
    fake.hook("inject", { method: "POST", url: "contract/gaps", after: true, times: 1 });
    fireEvent.click(tickOf(c)); fireEvent.click(btn("act-coverage"));
    fireEvent.click(within(await screen.findByTestId("used-failure")).getByTestId("fc-retry"));
    await waitFor(() => expect(screen.queryByTestId("used-failure")).toBeNull());
    expect(fake.gaps.rows().length).toBe(1);
    fake.hook("inject", { method: "POST", url: "contract/saved", after: true, times: 1 });
    fireEvent.click(tickOf(s)); fireEvent.click(btn("act-save"));
    fireEvent.click(within(await screen.findByTestId("used-failure")).getByTestId("fc-retry"));
    await waitFor(() => expect(screen.queryByTestId("used-failure")).toBeNull());
    expect(fake.saved.rows().length).toBe(1);
  });
});

describe("the person signs out and in again", () => {
  it("the page's state is reset for the SAME person: the panel starts afresh and works (no dead panel until a reload)", async () => {
    const set = fake.hook("plant-set", { n: 2, claims: 0, prefix: "EPO" }) as { sources: string[] };
    plantAnswer(ids.rLibrary, ctx(set.sources));
    await bootChat(ids.rLibrary);
    await waitFor(() => expect(nS()).toBe(2));
    await waitTitles();
    fireEvent.click(tickOf(rowsIn("used-sources")[0]));
    act(() => { resetState(); });
    await waitFor(() => expect(ticked().length).toBe(0));
    await waitFor(() => expect(nS()).toBe(2));
    await waitTitles();
    fireEvent.click(tickOf(rowsIn("used-sources")[0]));
    fireEvent.click(btn("act-save"));
    await waitFor(() => expect(screen.getByTestId("used-note").textContent).toMatch(/Saved 1 for reading/));
    expect(fake.saved.rows().length).toBe(1);
  });
  it("the epoch changes while who-am-I is being asked: nothing is written afterwards (a mutant without the second epoch check writes)", async () => {
    const set = fake.hook("plant-set", { n: 2, claims: 0, prefix: "EPW" }) as { sources: string[] };
    plantAnswer(ids.rLibrary, ctx(set.sources));
    await bootChat(ids.rLibrary);
    await waitFor(() => expect(nS()).toBe(2));
    await waitTitles();
    rowsIn("used-sources").forEach((r) => fireEvent.click(tickOf(r)));
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    let asked = 0;
    wrap = async (u) => { if (/whoami/.test(u)) { asked++; await gate; } return null; };
    clearRequestLog();
    fireEvent.click(btn("act-save"));
    await waitFor(() => expect(asked).toBe(1));
    act(() => { resetState(); });
    release();
    await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
    expect(requestLog().filter((r) => r.method === "POST" && /saved$/.test(r.url)).length).toBe(0);
    expect(fake.saved.rows().length).toBe(0);
  });
});

describe("what the panel says is true", () => {
  it("an idea's document that cannot be read is a failure with Retry, not 'this chat has none'", async () => {
    const set = fake.hook("plant-set", { n: 1, claims: 1, prefix: "IDF" }) as { sources: string[] };
    plantAnswer(ids.rIdea, ctx(set.sources));
    fake.ideas.ideas.get(ids.idea).document = { path: fake.CPU, title: "ALPHA Upgrading the CPU" };
    fake.hook("inject", { method: "GET", url: "contract/ideas/", status: 503, times: 1 });
    await boot(ids.rIdea);
    await waitFor(() => expect(nC()).toBeGreaterThanOrEqual(1));
    await waitTitles();
    fireEvent.click(tickOf(rowsIn("used-claims")[0]));
    const card = await screen.findByTestId("used-idea-failure");
    expect(card.textContent).toMatch(/idea's document could not be read/);
    expect(screen.getByTestId("used-hint").textContent).toMatch(/could not be read/);
    expect(screen.getByTestId("used-hint").textContent).not.toMatch(/this chat has none/);
    expect(off("act-coverage")).toBe(true);
    fireEvent.click(within(card).getByTestId("fc-retry"));
    await waitFor(() => expect(screen.queryByTestId("used-idea-failure")).toBeNull());
    await waitFor(() => expect(off("act-coverage")).toBe(false));
    expect(screen.getByTestId("head-goes").textContent).toMatch(/\(the idea's document\)/);
  });
  it("an idea chat does not let a fast press ask for another document while the idea's document is still being read", async () => {
    const set = fake.hook("plant-set", { n: 1, claims: 0, prefix: "IDW" }) as { sources: string[] };
    plantAnswer(ids.rIdea, ctx(set.sources));
    fake.ideas.ideas.get(ids.idea).document = { path: fake.CPU, title: "ALPHA Upgrading the CPU" };
    fake.hook("inject", { method: "GET", url: "contract/ideas/", hang: true, times: 1 });
    await boot(ids.rIdea);
    await waitFor(() => expect(nS()).toBe(1));
    await waitTitles();
    fireEvent.click(tickOf(rowsIn("used-sources")[0]));
    expect(screen.getByTestId("used-hint").textContent).toMatch(/Looking up the idea's document/);
    expect(off("act-refs")).toBe(true);
    fireEvent.click(btn("act-refs"));
    expect(screen.queryByTestId("used-ask")).toBeNull();
  });
  it("a document chat whose document is gone says so: not bound, no references and no Coverage to any other document (even with one locked)", async () => {
    const other = otherDocs()[0];
    lock(other.path);
    const set = fake.hook("plant-set", { n: 1, claims: 1, prefix: "GON" }) as { sources: string[] };
    plantAnswer(ids.rDoc, ctx(set.sources));
    fake.hook("remove-document", { path: fake.CPU });
    await boot(ids.rDoc);
    await waitFor(() => expect(nS()).toBeGreaterThanOrEqual(1));
    await waitTitles();
    expect(screen.queryByTestId("head-bound")).toBeNull();
    expect(screen.getByTestId("head-goes").textContent).toMatch(/no longer available/);
    fireEvent.click(tickOf(rowsIn("used-sources")[0]));
    expect(off("act-refs")).toBe(true);
    expect(screen.getByTestId("used-hint").textContent).toMatch(/document is no longer available, so nothing can be added to it from here, and nothing is sent to another document/);
    clearRequestLog();
    fireEvent.click(btn("act-refs"));
    expect(screen.queryByTestId("used-ask")).toBeNull();
    expect(requestLog().filter((r) => r.method === "POST").length).toBe(0);
  });
  it("no chat but a document chat says it is bound to a document", async () => {
    await boot(ids.rLibrary);
    expect(screen.queryByTestId("head-bound")).toBeNull();
  });
  it("a tick that cannot be made says the TRUE reason for each state (hidden, cut loose, erased, unavailable), never 'only you can see this'", async () => {
    const set = fake.hook("plant-set", { n: 3, claims: 0, prefix: "RSN" }) as { sources: string[] };
    fake.hook("source-state", { id: set.sources[0], lifecycle: "suppressed" });
    fake.hook("source-state", { id: set.sources[1], lifecycle: "unlinked" });
    fake.hook("source-state", { id: set.sources[2], lifecycle: "erased" });
    const gone = "5e900000-0000-4000-8000-000000000001";
    plantAnswer(ids.rLibrary, ctx([...set.sources, gone]));
    await boot(ids.rLibrary);
    await waitFor(() => expect(nS()).toBe(4));
    await waitFor(() => expect(screen.getAllByRole("checkbox").map((c) => c.getAttribute("aria-label")).join("|")).toMatch(/no longer available to you/));
    const labels = screen.getAllByRole("checkbox").map((c) => c.getAttribute("aria-label")!);
    expect(labels[0]).toMatch(/this source is hidden, so it cannot be ticked/);
    expect(labels[1]).toMatch(/cut loose from the library, so it cannot be ticked/);
    expect(labels[2]).toMatch(/this source was erased, so it cannot be ticked/);
    expect(labels[3]).toMatch(/no longer available to you, so it cannot be ticked/);
    expect(labels.join("|")).not.toMatch(/only you can see this/);
  });
  it("a private source's tick says only you can see it", async () => {
    plantAnswer(ids.rLibrary, [{ source_id: ids.privSrc, chunk: 0, held: false, kind: "private_source", private: true }]);
    await boot(ids.rLibrary);
    await waitFor(() => expect(nS()).toBe(1));
    expect(screen.getAllByRole("checkbox")[0].getAttribute("aria-label")).toMatch(/only you can see this, so it cannot be ticked/);
  });
  it("an idea chat says the server also reads the idea's own held sources", async () => {
    await boot(ids.rIdea);
    expect(screen.getByTestId("head-see").textContent).toMatch(/shared library, plus this idea's own held sources/);
  });
  it("the three back buttons use the canvas's words and the idea one goes to the idea", async () => {
    for (const [room, label, href] of [[ids.rLibrary, "Open in the library", /^\/library$/], [ids.rIdea, "Back to the idea", new RegExp("^/ideas\\?idea=" + ids.idea)], [ids.rSource, "Open the source", /^\/library\?source=/], [ids.rDoc, "Back to the document", /^\/documents\/d\//], [ids.rSession, "Back to the run", /^\/research\?run=/]] as const) {
      cleanup(); await boot(room);
      expect(screen.getByTestId("head-back").textContent).toBe(label);
      expect(screen.getByTestId("head-back").getAttribute("href")).toMatch(href);
    }
  });
});

describe("the question and the lock agree", () => {
  async function ask3() {
    const set = fake.hook("plant-set", { n: 1, claims: 0, prefix: "ASK" }) as { sources: string[] };
    plantAnswer(ids.rLibrary, ctx(set.sources));
    await boot(ids.rLibrary);
    await waitFor(() => expect(nS()).toBe(1));
    await waitTitles();
    fireEvent.click(tickOf(rowsIn("used-sources")[0]));
  }
  it("the lock moves while the question is open and nothing was picked: the selected document follows it and the sentence says so", async () => {
    const [a, b] = otherDocs();
    lock(a.path);
    await ask3();
    await waitFor(() => expect(document.body.textContent).toMatch(new RegExp(a.title.slice(0, 10))));
    fireEvent.click(btn("act-refs"));
    const q = await screen.findByTestId("used-ask");
    await waitFor(() => expect(q.textContent).toMatch(/The locked one is chosen for you/));
    act(() => { setLockedDocument({ id: b.path, title: b.title }); });
    await waitFor(() => expect((within(q).getAllByTestId("used-doc").find((d) => /\(locked\)/.test(d.textContent!))!.querySelector("input") as HTMLInputElement).checked).toBe(true));
    expect(screen.getByTestId("used-ask-ok").textContent).toContain(b.title);
    act(() => { setLockedDocument(null); });
    await waitFor(() => expect(q.textContent).not.toMatch(/The locked one is chosen for you/));
    expect(screen.getByTestId("used-ask-ok").getAttribute("aria-disabled")).toBe("true");
  });
  it("the person picked a document, then the lock changed: the document named on the button is the one written to", async () => {
    const [a, b, c] = [...otherDocs(), { path: fake.CPU, title: "ALPHA Upgrading the CPU" }];
    lock(a.path);
    await ask3();
    await waitFor(() => expect(document.body.textContent).toMatch(new RegExp(a.title.slice(0, 10))));
    fireEvent.click(btn("act-refs"));
    const q = await screen.findByTestId("used-ask");
    await waitFor(() => expect(within(q).getAllByTestId("used-doc").length).toBeGreaterThan(2));
    fireEvent.click(within(q).getAllByTestId("used-doc").find((d) => d.textContent!.includes(c.title))!.querySelector("input")!);
    act(() => { setLockedDocument({ id: b.path, title: b.title }); });
    await waitFor(() => expect(q.textContent).not.toMatch(/The locked one is chosen for you/));
    expect(screen.getByTestId("used-ask-ok").textContent).toContain(c.title);
    clearRequestLog();
    fireEvent.click(screen.getByTestId("used-ask-ok"));
    await waitFor(() => expect(screen.getByTestId("used-note").textContent).toMatch(new RegExp("references of “" + c.title)));
    expect(bodiesOf(/pending-refs$/).map((x: any) => x.path)).toEqual([c.path]);
  });
});

describe("keyboard", () => {
  it("focus goes to the search box when the question opens, back to Add to references after 'Add to <document>' and after Cancel, and to the button that made the note after OK", async () => {
    const set = fake.hook("plant-set", { n: 1, claims: 0, prefix: "FOC" }) as { sources: string[] };
    plantAnswer(ids.rLibrary, ctx(set.sources));
    await boot(ids.rLibrary);
    await waitFor(() => expect(nS()).toBe(1));
    await waitTitles();
    fireEvent.click(tickOf(rowsIn("used-sources")[0]));
    fireEvent.click(btn("act-refs"));
    const q = await screen.findByTestId("used-ask");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("used-ask-search")));
    fireEvent.click(screen.getByTestId("used-ask-cancel"));
    await waitFor(() => expect(document.activeElement).toBe(btn("act-refs")));
    fireEvent.click(btn("act-refs"));
    await waitFor(() => expect(within(screen.getByTestId("used-ask")).getAllByTestId("used-doc").length).toBeGreaterThan(0));
    fireEvent.click(within(screen.getByTestId("used-ask")).getAllByTestId("used-doc")[0].querySelector("input")!);
    fireEvent.click(screen.getByTestId("used-ask-ok"));
    await waitFor(() => expect(screen.getByTestId("used-note")).toBeTruthy());
    expect(document.activeElement).toBe(btn("act-refs"));
    void q;
    fireEvent.click(screen.getByTestId("used-note-ok"));
    await waitFor(() => expect(document.activeElement).toBe(btn("act-refs")));
  });
});

describe("the canvas's numbers", () => {
  const css = readFileSync("src/screens/chat/chat.css", "utf8");
  it("+ New chat keeps 36 px when the list is long, and an empty live region adds no row gap under a bubble", () => {
    expect(css).toMatch(/\.chat \.chat-new\s*\{[^}]*flex:\s*none;[^}]*height:\s*36px/);
    expect(css).toMatch(/\.chat \.chat-list > \*\s*\{[^}]*flex-shrink:\s*0/);
    expect(css).toMatch(/\.chat \.msg-say:empty\s*\{[^}]*margin-top:\s*-6px/);
  });
});

describe("claims and sources: what is listed", () => {
  it("only the claims in the CITED passage are listed, not those of the source's other passages", async () => {
    const set = fake.hook("plant-set", { n: 1, claims: 2, prefix: "CHK" }) as { sources: string[]; claims: string[] };
    fake.hook("claim-at", { claim: set.claims[1], source: set.sources[0], chunk: 0 });
    plantAnswer(ids.rLibrary, ctx(set.sources, 1));
    await boot(ids.rLibrary);
    await rowsReady(1, 1);
    expect(rowsIn("used-claims")[0].textContent).toMatch(/ALPHA CHK claim 1/);
  });
  it("a held passage without a private mark is named by state, has no tick, and nothing is read about it", async () => {
    const set = fake.hook("plant-set", { n: 1, claims: 1, prefix: "HLD" }) as { sources: string[] };
    plantAnswer(ids.rLibrary, ctx(set.sources, 1, { held: true }));
    await boot(ids.rLibrary);
    await waitFor(() => expect(nS()).toBe(1));
    expect(rowsIn("used-sources")[0].getAttribute("data-private")).toBe("true");
    expect(rowsIn("used-sources")[0].textContent).toMatch(/Your held source/);
    expect(requestLog().some((r) => r.url.includes(set.sources[0]))).toBe(false);
    expect(nC()).toBe(0);
  });
  it("a reader answer marked private lists no claims", async () => {
    const set = fake.hook("plant-set", { n: 1, claims: 1, prefix: "PRV" }) as { sources: string[] };
    plantAnswer(ids.rLibrary, ctx(set.sources));
    fake.hook("inject", { method: "GET", url: "reader", status: 200, reply: { source_id: set.sources[0], state: "active", private: true, title: "x", sections: [], unplaced_claims: [], chunks: [{ idx: 1, content: "c", section: null, claims: [{ claim_id: "c9000000-0000-4000-8000-000000000001", text: "SECRET claim", edge_type: "states", epistemic_tag: "s", status: "active" }] }] } });
    await boot(ids.rLibrary);
    await waitFor(() => expect(nS()).toBe(1));
    await waitFor(() => expect(requestLog().some((r) => /reader/.test(r.url))).toBe(true)); // the claims WERE asked for, then refused
    await waitFor(() => expect(screen.queryByTestId("used-reading")).toBeNull());
    expect(nC()).toBe(0);
    expect(document.body.textContent).not.toMatch(/SECRET claim/);
  });
  it("a source whose state could not be checked has no claims read", async () => {
    const set = fake.hook("plant-set", { n: 2, claims: 2, prefix: "UNC" }) as { sources: string[] };
    plantAnswer(ids.rLibrary, ctx(set.sources));
    fake.hook("inject", { method: "POST", url: "source-states", status: 500, times: 1 });
    await boot(ids.rLibrary);
    await screen.findByTestId("used-states-failure");
    expect(requestLog().some((r) => /reader/.test(r.url))).toBe(false);
    expect(nC()).toBe(0);
  });
});
