// "Used in this chat" (rwr-chat-used-panel): the side panel that lists what a chat's answers relied on and acts on the ticked rows. The back end is
// e2e/chat-fake.mjs, the SAME module the headless-Chromium lab serves (its reader, saved, flags and gaps routes are the fakes that pin the real ones).
// Each acceptance line has a case here; the mutants a tester runs are in the test plan. Sizes: 0, 1, 6 and 60 sources (and 0, 1, 3, 40 claims).
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within, act } from "@testing-library/react";
import { readFileSync, readdirSync } from "node:fs";
import { App } from "../src/App";
import { Chat } from "../src/screens/chat/Chat";
import { ToastProvider } from "../src/shell/Toast";
import { setFetcher, requestLog, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { createChatFake, plant, type Who } from "../e2e/chat-fake.mjs";
import { sourceRows, claimRows, keepTicks, type ClaimsRead } from "../src/screens/chat/used-model";
import { runBatch } from "../src/screens/chat/used-data";
import type { Entry } from "../src/screens/chat/chat-data";

let fake = createChatFake();
let who: Who = "alice";
let ids: Record<string, string> = {};
let override: ((u: string, init?: RequestInit) => Promise<Response | null> | Response | null) | null = null;

function seed() { fake = createChatFake(); ids = plant(fake); override = null; }
function stub() {
  setFetcher(async (u, init) => {
    const o = await override?.(u, init);
    if (o) return o;
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const a = fake.handle((init?.method ?? "GET").toUpperCase(), u, body, who);
    if (a.drop) throw new TypeError("network down");
    if (a.hang) return new Promise<Response>(() => {});
    return new Response(JSON.stringify(a.body), { status: a.status });
  });
}
const ctx = (sids: string[], chunk = 1, extra: Record<string, unknown> = {}) => sids.map((id) => ({ source_id: id, chunk, held: false, kind: "source", private: false, ...extra }));
function plantAnswer(room: string, context: any[], q = "question") {
  const r = fake.rooms.get(room);
  fake.addEntry(r, "user", q);
  fake.addEntry(r, "assistant", "ANSWER " + context.map((_, i) => `[${i + 1}]`).join(" "), context, { passages: context.length });
}
const boot = async (path: string) => {
  window.history.pushState({}, "", path);
  render(<App />);
  await screen.findByTestId("used");
};
// the source-states read is a POST that changes nothing (a read of up to 200 ids): it is not a write
const posts = () => requestLog().filter((r) => r.method !== "GET" && !/contract\/source-states$/.test(r.url)).map((r) => r.method + " " + r.url);
const countPosts = (re: RegExp) => posts().filter((p) => re.test(p)).length;
const rowsIn = (list: "used-sources" | "used-claims") => within(screen.getByTestId(list)).queryAllByTestId("used-row");
const titleOfRow = (r: HTMLElement) => within(r).getByTestId("used-title").textContent!;
const tickOf = (r: HTMLElement) => within(r).getByTestId("used-tick");
const ticked = () => screen.queryAllByTestId("used-row").filter((r) => tickOf(r).getAttribute("aria-checked") === "true");
const nSources = () => Number(screen.getByTestId("used-n-sources").textContent);
const nClaims = () => Number(screen.getByTestId("used-n-claims").textContent);
const act$ = (id: "act-refs" | "act-coverage" | "act-save" | "act-flag") => screen.getByTestId(id);
const isOff = (id: Parameters<typeof act$>[0]) => act$(id).getAttribute("aria-disabled") === "true";
const waitTitles = async () => { await waitFor(() => expect(screen.queryAllByTestId("used-title").some((t) => t.textContent === "A source in the library")).toBe(false)); };
const lockAlicesDocument = () => fake.account.alice.set("ui.locked_document", { value: fake.CPU, version: 1 });
const libraryWith = async (n: number, m: number, opts: { long?: boolean; answers?: number } = {}) => {
  const set = fake.hook("plant-set", { n, claims: m, long: opts.long }) as { sources: string[]; claims: string[] };
  if (n > 0) {
    const k = opts.answers ?? 1;
    const per = Math.ceil(n / k);
    for (let a = 0; a < k; a++) plantAnswer(ids.rLibrary, ctx(set.sources.slice(a * per, (a + 1) * per)), "q" + (a + 1));
  }
  await boot(`/chat?room=${ids.rLibrary}`);
  await waitFor(() => expect(nSources()).toBe(n));
  if (n > 0) await waitFor(() => expect(nClaims()).toBe(m));
  return set;
};

beforeEach(() => {
  cleanup(); clearRequestLog(); resetState(); who = "alice"; seed(); stub();
  document.documentElement.removeAttribute("data-theme");
  window.localStorage.clear(); window.sessionStorage.clear();
  window.history.pushState({}, "", "/");
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe("acceptance: the panel's counts and lists equal the real set, deduplicated, each row naming the first answer it came up in", () => {
  for (const [n, m] of [[0, 0], [1, 1], [6, 3], [60, 40]] as const) {
    it(`${n} sources and ${m} claims`, async () => {
      // the large case cites each source in TWO answers (the second answer repeats the first's last third): the rows stay one per source
      const set = fake.hook("plant-set", { n, claims: m, long: true }) as { sources: string[]; claims: string[] };
      if (n > 0) {
        plantAnswer(ids.rLibrary, ctx(set.sources.slice(0, Math.ceil(n * 0.7))), "first");
        plantAnswer(ids.rLibrary, ctx(set.sources.slice(Math.floor(n * 0.5))), "second");
      }
      await boot(`/chat?room=${ids.rLibrary}`);
      await waitFor(() => expect(nSources()).toBe(n));
      await waitFor(() => expect(nClaims()).toBe(m));
      expect(rowsIn("used-sources").length).toBe(n);
      expect(rowsIn("used-claims").length).toBe(m);
      expect(new Set(rowsIn("used-sources").map((r) => r.getAttribute("data-key"))).size).toBe(n);
      if (n === 0) { expect(screen.getByTestId("used-no-sources").textContent).toBe("No source used yet. Sources the answers rely on appear here."); expect(screen.getByTestId("used-no-claims").textContent).toBe("No claim used yet."); }
      if (n > 0) {
        const first = rowsIn("used-sources")[0];
        expect(within(first).getByTestId("used-came").textContent).toBe("came up in answer 1 · [1]");
        const last = rowsIn("used-sources")[n - 1];
        // a source cited by both answers names the FIRST; one cited only by the second names the second
        const lastFirstOnly = Math.ceil(n * 0.7) - 1;
        expect(within(rowsIn("used-sources")[lastFirstOnly]).getByTestId("used-came").textContent).toMatch(/^came up in answer 1 /);
        if (n >= 6) expect(within(last).getByTestId("used-came").textContent).toMatch(/^came up in answer 2 /);
      }
      expect(screen.getByTestId("used-count").textContent).toBe("nothing ticked");
    });
  }
  it("the old per-answer 'Add both' / 'Add all N' buttons and per-citation 'Add to references' buttons are gone from every kind", async () => {
    await boot(`/chat?room=${ids.rLibrary}`);
    for (const room of [ids.rLibrary, ids.rDoc, ids.rIdea, ids.rSession, ids.rSource, ids.rChoice]) {
      cleanup(); window.history.pushState({}, "", `/chat?room=${room}`); render(<App />);
      await screen.findByTestId("used");
      fireEvent.change(screen.getByTestId("compose-text"), { target: { value: "x" } });
      fireEvent.click(screen.getByTestId("compose-send"));
      await waitFor(() => expect(screen.getAllByTestId("msg").length).toBe(2));
      expect(screen.queryByTestId("act-both")).toBeNull();
      expect(screen.queryByTestId("act-add")).toBeNull();
    }
  });
});

describe("acceptance: nothing is ticked on arrival; the bar acts on exactly the ticked rows", () => {
  it("nothing is ticked, the four actions are off with the reason, and pressing one sends nothing", async () => {
    await libraryWith(6, 3);
    await waitTitles();
    expect(ticked().length).toBe(0);
    for (const id of ["act-refs", "act-coverage", "act-save", "act-flag"] as const) expect(isOff(id), id).toBe(true);
    expect(screen.getByTestId("used-hint").textContent).toBe("Tick sources or claims; the buttons act on the ticked ones only.");
    clearRequestLog();
    for (const id of ["act-refs", "act-coverage", "act-save", "act-flag"] as const) fireEvent.click(act$(id));
    expect(posts()).toEqual([]);
    expect(screen.queryByTestId("used-ask")).toBeNull();
  });
  it("Save for reading and Flag it act on exactly the ticked rows: two sources and one claim of nine", async () => {
    await libraryWith(6, 3);
    await waitTitles();
    const s = rowsIn("used-sources"), c = rowsIn("used-claims");
    fireEvent.click(tickOf(s[1])); fireEvent.click(tickOf(s[4])); fireEvent.click(tickOf(c[2]));
    expect(screen.getByTestId("used-count").textContent).toBe("3 ticked");
    expect(isOff("act-save")).toBe(false);
    clearRequestLog();
    fireEvent.click(act$("act-save"));
    await waitFor(() => expect(screen.getByTestId("used-note").textContent).toMatch(/Saved 3 for reading/));
    expect(posts()).toEqual(Array(3).fill("POST /workbench/contract/saved"));
    const saved = fake.saved.rows().map((r: any) => r.item_kind + ":" + r.item_id).sort();
    expect(saved).toEqual([s[1], s[4], c[2]].map((r) => r.getAttribute("data-key")!.replace(":", ":")).sort());
    expect(ticked().length).toBe(0); // the ones that went through are un-ticked
    // Flag it: the bar's own, on a fresh tick of two rows
    fireEvent.click(tickOf(s[0])); fireEvent.click(tickOf(c[0]));
    clearRequestLog();
    fireEvent.click(act$("act-flag"));
    await waitFor(() => expect(screen.getByTestId("used-note").textContent).toMatch(/Flagged 2/));
    expect(countPosts(/contract\/flags$/)).toBe(2);
    const flagged = fake.flags.rows();
    expect(flagged.map((r: any) => r.reason)).toEqual(["other", "other"]);
    expect(flagged.every((r: any) => r.from_kind === "source")).toBe(true);
    expect(within(s[0]).getByTestId("used-flag").textContent).toBe("Flagged ✓");
  });
  it("a per-row Flag flags that row only, and never twice", async () => {
    await libraryWith(2, 1);
    await waitTitles();
    const s = rowsIn("used-sources");
    clearRequestLog();
    fireEvent.click(within(s[0]).getByTestId("used-flag"));
    await waitFor(() => expect(within(s[0]).getByTestId("used-flag").textContent).toBe("Flagged ✓"));
    fireEvent.click(within(s[0]).getByTestId("used-flag"));
    fireEvent.click(within(s[0]).getByTestId("used-flag"));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(countPosts(/contract\/flags$/)).toBe(1);
    expect(fake.flags.rows().length).toBe(1);
  });
  it("Add to Coverage takes ticked CLAIMS only; the sources ticked beside them stay ticked", async () => {
    await boot(`/chat?room=${ids.rDoc}`);
    fireEvent.change(screen.getByTestId("compose-text"), { target: { value: "x" } });
    fireEvent.click(screen.getByTestId("compose-send"));
    await waitFor(() => expect(nSources()).toBeGreaterThan(0));
    await waitFor(() => expect(nClaims()).toBeGreaterThan(0));
    const s = rowsIn("used-sources")[0], c = rowsIn("used-claims")[0];
    fireEvent.click(tickOf(s));
    expect(isOff("act-coverage")).toBe(true);
    expect(screen.getByTestId("used-hint").textContent).toBe("Add to Coverage works on ticked claims.");
    fireEvent.click(tickOf(c));
    expect(isOff("act-coverage")).toBe(false);
    clearRequestLog();
    fireEvent.click(act$("act-coverage"));
    await waitFor(() => expect(screen.getByTestId("used-note").textContent).toMatch(/Added 1 claim to the Coverage of/));
    expect(posts()).toEqual(["POST /workbench/contract/gaps"]);
    expect(screen.queryByTestId("used-failure")).toBeNull(); // the ticked source was not sent to Coverage (it would have been a failed row)
    expect(within(s).queryByTestId("used-row-line")).toBeNull();
    const body = fake.state.log.filter((l) => l.method === "POST" && /contract\/gaps/.test(l.url))[0].body;
    expect(body).toEqual({ path: fake.CPU, text: titleOfRow(c).replace(/\s+/g, " "), origin: "user" });
    expect(ticked().map((r) => r.getAttribute("data-key"))).toEqual([s.getAttribute("data-key")]);
  });
  it("a chat with no document to cover (a library chat with none locked) turns Add to Coverage off and says why", async () => {
    await libraryWith(2, 2);
    await waitTitles();
    fireEvent.click(tickOf(rowsIn("used-claims")[0]));
    expect(isOff("act-coverage")).toBe(true);
    expect(screen.getByTestId("used-hint").textContent).toBe("Add to Coverage needs a document: this chat has none, so it is off.");
  });
});

describe("acceptance: Add to references asks which document first, unless one is locked or the chat is bound to one", () => {
  it("with none locked it asks, sends nothing first, then adds the ticked rows to the chosen document and confirms", async () => {
    await libraryWith(3, 2);
    await waitTitles();
    const s = rowsIn("used-sources"), c = rowsIn("used-claims");
    fireEvent.click(tickOf(s[0])); fireEvent.click(tickOf(s[2])); fireEvent.click(tickOf(c[1]));
    clearRequestLog();
    const had = new Set(fake.refs.state().pending.keys());
    fireEvent.click(act$("act-refs"));
    const ask$ = await screen.findByTestId("used-ask");
    expect(ask$.textContent).toMatch(/Which document gets these references\?/);
    expect(ask$.querySelector("select, datalist")).toBeNull();
    expect(posts()).toEqual([]);
    await waitFor(() => expect(within(ask$).getAllByTestId("used-doc").length).toBeGreaterThan(0));
    expect(screen.getByTestId("used-ask-ok").getAttribute("aria-disabled")).toBe("true"); // no document chosen yet: nothing to add to
    expect(isOff("act-refs")).toBe(false);
    fireEvent.click(within(ask$).getAllByTestId("used-doc").find((d) => /Upgrading the CPU/.test(d.textContent!))!.querySelector("input")!);
    expect(posts()).toEqual([]);
    fireEvent.click(screen.getByTestId("used-ask-ok"));
    await waitFor(() => expect(screen.getByTestId("used-note").textContent).toMatch(/Added 3 to the references of “ALPHA Upgrading the CPU”/));
    expect(posts()).toEqual(Array(3).fill("POST /workbench/contract/documents/pending-refs"));
    const got = [...fake.refs.state().pending.values()].filter((r: any) => !had.has(r.id));
    expect(got.map((r: any) => r.path)).toEqual([fake.CPU, fake.CPU, fake.CPU]);
    expect(got.filter((r: any) => r.source_id).length).toBe(2);
    expect(got.filter((r: any) => r.claim_id).length).toBe(1);
    expect(ticked().length).toBe(0);
    expect(screen.queryByTestId("used-ask")).toBeNull();
  });
  it("cancelling the question adds nothing and keeps the ticks", async () => {
    await libraryWith(2, 0);
    await waitTitles();
    fireEvent.click(tickOf(rowsIn("used-sources")[0]));
    clearRequestLog();
    fireEvent.click(act$("act-refs"));
    await screen.findByTestId("used-ask");
    fireEvent.click(screen.getByTestId("used-ask-cancel"));
    expect(screen.queryByTestId("used-ask")).toBeNull();
    expect(posts()).toEqual([]);
    expect(ticked().length).toBe(1);
  });
  it("with a locked document the locked one is chosen for the person, and the question still comes first", async () => {
    lockAlicesDocument();
    await libraryWith(2, 0);
    await waitTitles();
    await waitFor(() => expect(document.body.textContent).toMatch(/ALPHA Upgrading the CPU/));
    fireEvent.click(tickOf(rowsIn("used-sources")[0]));
    clearRequestLog();
    fireEvent.click(act$("act-refs"));
    const ask$ = await screen.findByTestId("used-ask");
    expect(ask$.textContent).toMatch(/The locked one is chosen for you/);
    const chosen = within(ask$).getAllByTestId("used-doc").find((d) => (d.querySelector("input") as HTMLInputElement).checked)!;
    expect(chosen.textContent).toMatch(/Upgrading the CPU \(locked\)/);
    expect(posts()).toEqual([]);
    fireEvent.click(screen.getByTestId("used-ask-ok"));
    await waitFor(() => expect(screen.getByTestId("used-note").textContent).toMatch(/Added 1 to the references/));
    expect([...fake.refs.state().pending.values()].some((r: any) => r.added_from === "chat" && r.path === fake.CPU)).toBe(true);
  });
  it("a document chat is bound to its own document: no question, the references go there", async () => {
    lockAlicesDocument();
    await boot(`/chat?room=${ids.rDoc}`);
    fireEvent.change(screen.getByTestId("compose-text"), { target: { value: "x" } });
    fireEvent.click(screen.getByTestId("compose-send"));
    await waitFor(() => expect(nSources()).toBeGreaterThan(0));
    await waitTitles();
    fireEvent.click(tickOf(rowsIn("used-sources")[0]));
    clearRequestLog();
    fireEvent.click(act$("act-refs"));
    await waitFor(() => expect(screen.getByTestId("used-note").textContent).toMatch(/Added 1 to the references of/));
    expect(screen.queryByTestId("used-ask")).toBeNull();
    expect(posts()).toEqual(["POST /workbench/contract/documents/pending-refs"]);
  });
  it("an idea chat sends its references to the idea's own document", async () => {
    fake.ideas.ideas.get(ids.idea).document = { path: fake.CPU, title: "ALPHA Upgrading the CPU" };
    const set = fake.hook("plant-set", { n: 1, claims: 0 }) as { sources: string[] };
    plantAnswer(ids.rIdea, ctx(set.sources));
    await boot(`/chat?room=${ids.rIdea}`);
    await waitFor(() => expect(nSources()).toBe(1));
    await waitTitles();
    fireEvent.click(tickOf(rowsIn("used-sources")[0]));
    await waitFor(() => expect(screen.getByTestId("used-hint").textContent).not.toMatch(/Looking up/));
    clearRequestLog();
    fireEvent.click(act$("act-refs"));
    await waitFor(() => expect(screen.getByTestId("used-note").textContent).toMatch(/Added 1 to the references of/));
    expect(screen.queryByTestId("used-ask")).toBeNull();
  });
});

describe("acceptance: some rows succeed and some fail", () => {
  const tickAll3 = async () => {
    await libraryWith(3, 0);
    await waitTitles();
    const s = rowsIn("used-sources");
    s.forEach((r) => fireEvent.click(tickOf(r)));
    return s;
  };
  it("says which failed, un-ticks the ones that went through, keeps the failed ticked, and Retry sends ONLY the failed one: nothing is written twice", async () => {
    const s = await tickAll3();
    const failId = s[1].getAttribute("data-key")!.split(":")[1];
    fake.hook("inject", { method: "POST", url: "save|saved", body: failId, status: 503 });
    clearRequestLog();
    fireEvent.click(act$("act-save"));
    const card = await screen.findByTestId("used-failure");
    expect(posts().length).toBe(3);
    expect(card.textContent).toMatch(/Some of the ticked items may or may not have been saved for reading/);
    expect(card.querySelector("[data-testid=fc-fixable]")!.textContent).toMatch(/No\./);
    expect(card.querySelector("[data-testid=fc-next]")!.textContent).toMatch(/Retry sends them again/);
    expect(ticked().map((r) => r.getAttribute("data-key"))).toEqual([s[1].getAttribute("data-key")]);
    expect(within(s[1]).getByTestId("used-row-line").textContent).toMatch(/Save for reading: the answer was lost, so it is not known whether it was saved./);
    expect(within(s[0]).getByTestId("used-row-line").textContent).toMatch(/saved for reading/);
    expect(fake.saved.rows().length).toBe(2);
    fake.hook("inject-clear");
    clearRequestLog();
    fireEvent.click(within(card).getByTestId("fc-retry"));
    await waitFor(() => expect(screen.queryByTestId("used-failure")).toBeNull());
    expect(posts()).toEqual(["POST /workbench/contract/saved"]); // exactly one: the failed row
    expect(fake.saved.rows().length).toBe(3);
    expect(ticked().length).toBe(0);
  });
  it("pressing the same action again on a row that already went through sends nothing for it (a flag has no dedupe on the server)", async () => {
    const s = await tickAll3();
    fireEvent.click(act$("act-flag"));
    await waitFor(() => expect(screen.getByTestId("used-note").textContent).toMatch(/Flagged 3/));
    expect(fake.flags.rows().length).toBe(3);
    s.forEach((r) => fireEvent.click(tickOf(r)));
    clearRequestLog();
    fireEvent.click(act$("act-flag"));
    await waitFor(() => expect(screen.getByTestId("used-note").textContent).toMatch(/3 items were already flagged/));
    expect(posts()).toEqual([]);
    expect(fake.flags.rows().length).toBe(3);
  });
  it("a gone item (404) says so, offers no Retry (it would not help) and stays ticked", async () => {
    const s = await tickAll3();
    fake.hook("inject", { method: "POST", url: "pending-refs", body: s[0].getAttribute("data-key")!.split(":")[1], status: 404, reply: { error: "no such source" } });
    fireEvent.click(act$("act-refs"));
    const ask$ = await screen.findByTestId("used-ask");
    await waitFor(() => expect(within(ask$).getAllByTestId("used-doc").length).toBeGreaterThan(0));
    fireEvent.click(within(ask$).getAllByTestId("used-doc")[0].querySelector("input")!);
    fireEvent.click(screen.getByTestId("used-ask-ok"));
    const card = await screen.findByTestId("used-failure");
    expect(card.textContent).toMatch(/no longer available/);
    expect(within(card).queryByTestId("fc-retry")).toBeNull();
    expect(ticked().length).toBe(1);
  });
  it("a dropped connection counts as a failure of that row, the others still go, and a second failure card is not stacked on Retry", async () => {
    const s = await tickAll3();
    fake.hook("inject", { method: "POST", url: "saved", body: s[2].getAttribute("data-key")!.split(":")[1], drop: true, times: 1 });
    fireEvent.click(act$("act-save"));
    const card = await screen.findByTestId("used-failure");
    expect(fake.saved.rows().length).toBe(2);
    clearRequestLog();
    fireEvent.click(within(card).getByTestId("fc-retry"));
    await waitFor(() => expect(screen.queryByTestId("used-failure")).toBeNull());
    expect(posts()).toEqual(["POST /workbench/contract/saved"]);
  });
  it("an answer that never comes: the lock stays until it does, no other button starts a second write, and the card unlocks", async () => {
    const s = await tickAll3();
    fake.hook("inject", { method: "POST", url: "saved", body: s[0].getAttribute("data-key")!.split(":")[1], hang: true, times: 1 });
    clearRequestLog();
    fireEvent.click(act$("act-save"));
    await waitFor(() => expect(screen.getByTestId("used").getAttribute("data-busy")).toBe("save"));
    fireEvent.click(act$("act-flag")); fireEvent.click(act$("act-save")); fireEvent.click(within(s[1]).getByTestId("used-flag"));
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect(posts()).toEqual(["POST /workbench/contract/saved"]); // one write in flight, nothing else started
    expect(isOff("act-flag")).toBe(true);
  });
  it("a locked button is locked on every path: two clicks in one tick start one batch", async () => {
    await tickAll3();
    clearRequestLog();
    const b = act$("act-save");
    fireEvent.click(b); fireEvent.click(b);
    await waitFor(() => expect(screen.getByTestId("used-note").textContent).toMatch(/Saved 3/));
    expect(countPosts(/contract\/saved$/)).toBe(3);
  });
});

describe("person guard: the epoch and who is signed in are checked before EACH write", () => {
  it("the person changes after the first write: the rest are not sent, are named, and stay ticked (a mutant that drops the per-write person check writes all three)", async () => {
    await libraryWith(3, 0);
    await waitTitles();
    rowsIn("used-sources").forEach((r) => fireEvent.click(tickOf(r)));
    let n = 0;
    setFetcher(async (u, init) => {
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      const a = fake.handle((init?.method ?? "GET").toUpperCase(), u, body, who);
      if ((init?.method ?? "GET") === "POST" && /contract\/saved$/.test(u) && ++n === 1) who = "bob"; // the session changes under the page, no reload
      return new Response(JSON.stringify(a.body), { status: a.status });
    });
    clearRequestLog();
    fireEvent.click(act$("act-save"));
    const card = await screen.findByTestId("used-failure");
    expect(card.textContent).toMatch(/the person signed in changed/);
    expect(countPosts(/contract\/saved$/)).toBe(1);
    expect(ticked().length).toBe(2);
    expect(fake.saved.rows().filter((r: any) => r.owner_sub === "u-bob").length).toBe(0);
  });
  it("the page's state is reset for the SAME person (a new epoch): the rest of the batch is not written either (a mutant that drops the epoch check writes all three)", async () => {
    const set = fake.hook("plant-set", { n: 3, claims: 0 }) as { sources: string[] };
    plantAnswer(ids.rLibrary, ctx(set.sources));
    window.history.pushState({}, "", `/chat?room=${ids.rLibrary}`);
    render(<ToastProvider><Chat subject="u-alice" whoAnswered /></ToastProvider>);
    await waitFor(() => expect(nSources()).toBe(3));
    await waitTitles();
    rowsIn("used-sources").forEach((r) => fireEvent.click(tickOf(r)));
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    let n = 0;
    setFetcher(async (u, init) => {
      if (init?.method === "POST" && /contract\/saved$/.test(u) && ++n === 1) await gate;
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      const a = fake.handle((init?.method ?? "GET").toUpperCase(), u, body, "alice");
      return new Response(JSON.stringify(a.body), { status: a.status });
    });
    clearRequestLog();
    fireEvent.click(act$("act-save"));
    await waitFor(() => expect(countPosts(/contract\/saved$/)).toBe(1));
    resetState(); // the same person, a new epoch (what a sign-out and back in does)
    release();
    await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
    expect(countPosts(/contract\/saved$/)).toBe(1);
    expect(fake.saved.rows().length).toBe(1);
  });
  it("who is signed in cannot be read (unknown): the rest are not sent and the card says it could not tell, with Retry", async () => {
    await libraryWith(2, 0);
    await waitTitles();
    rowsIn("used-sources").forEach((r) => fireEvent.click(tickOf(r)));
    fake.ideas.hook("fail-whoami", { status: 500 });
    clearRequestLog();
    fireEvent.click(act$("act-save"));
    const card = await screen.findByTestId("used-failure");
    expect(card.textContent).toMatch(/could not tell who is signed in/);
    expect(posts()).toEqual([]);
    expect(within(card).getByTestId("fc-retry")).toBeTruthy();
    expect(ticked().length).toBe(2);
  });
  it("signed out (401): says you are signed out and sends nothing", async () => {
    await libraryWith(2, 0);
    await waitTitles();
    rowsIn("used-sources").forEach((r) => fireEvent.click(tickOf(r)));
    fake.ideas.hook("fail-whoami", { status: 401 });
    clearRequestLog();
    fireEvent.click(act$("act-save"));
    const card = await screen.findByTestId("used-failure");
    expect(card.textContent).toMatch(/you are signed out/);
    expect(posts()).toEqual([]);
  });
  it("a person change without a reload clears the panel, the ticks and a half-finished action (the question about the document), and a late answer is dropped", async () => {
    const view = render(<ToastProvider><Chat subject="u-alice" whoAnswered /></ToastProvider>);
    await screen.findByTestId("chat-list");
    await waitFor(() => expect(screen.queryAllByTestId("chat-row").length).toBe(6));
    fireEvent.click(screen.queryAllByTestId("chat-row").find((r) => r.getAttribute("data-room") === ids.rLibrary)!);
    await screen.findByTestId("used");
    const set = fake.hook("plant-set", { n: 2, claims: 1 }) as { sources: string[] };
    plantAnswer(ids.rLibrary, ctx(set.sources));
    // read the chat again so the planted answer is in it
    cleanup(); window.history.pushState({}, "", `/chat?room=${ids.rLibrary}`);
    const v2 = render(<ToastProvider><Chat subject="u-alice" whoAnswered /></ToastProvider>);
    await waitFor(() => expect(nSources()).toBe(2));
    fireEvent.click(tickOf(rowsIn("used-sources")[0]));
    fireEvent.click(act$("act-refs"));
    await screen.findByTestId("used-ask");
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    setFetcher(async (u, init) => {
      if (/pending-refs$/.test(u) && init?.method === "POST") await gate;
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      const a = fake.handle((init?.method ?? "GET").toUpperCase(), u, body, "alice");
      return new Response(JSON.stringify(a.body), { status: a.status });
    });
    await waitFor(() => expect(within(screen.getByTestId("used-ask")).getAllByTestId("used-doc").length).toBeGreaterThan(0));
    fireEvent.click(within(screen.getByTestId("used-ask")).getAllByTestId("used-doc")[0].querySelector("input")!);
    fireEvent.click(screen.getByTestId("used-ask-ok"));
    who = "bob"; resetState(); stub();
    window.history.pushState({}, "", "/chat");
    v2.rerender(<ToastProvider><Chat subject="u-bob" whoAnswered /></ToastProvider>);
    await waitFor(() => expect(screen.queryAllByTestId("chat-row").length).toBe(3));
    expect(screen.queryByTestId("used")).toBeNull();
    expect(screen.queryByTestId("used-ask")).toBeNull();
    release();
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect(document.documentElement.outerHTML).not.toMatch(/ALPHA|Added \d|to the references/);
    view.unmount();
  });
});

describe("ticks follow the item, not its row", () => {
  it("a new answer, which appends rows, leaves the ticked items ticked; switching to another chat drops every tick", async () => {
    await libraryWith(3, 0);
    await waitTitles();
    const before = rowsIn("used-sources");
    const tickedTitle = titleOfRow(before[1]);
    fireEvent.click(tickOf(before[1]));
    fireEvent.change(screen.getByTestId("compose-text"), { target: { value: "more" } });
    fireEvent.click(screen.getByTestId("compose-send"));
    await waitFor(() => expect(screen.getAllByTestId("msg").length).toBe(4));
    expect(ticked().map((r) => titleOfRow(r))).toEqual([tickedTitle]);
    // switching chats: a new panel, nothing ticked
    fireEvent.click(screen.getAllByTestId("chat-row").find((r) => r.getAttribute("data-room") === ids.rDoc)!);
    await waitFor(() => expect(screen.getByTestId("chat-open").getAttribute("data-kind")).toBe("document"));
    expect(ticked().length).toBe(0);
    fireEvent.click(screen.getAllByTestId("chat-row").find((r) => r.getAttribute("data-room") === ids.rLibrary)!);
    await waitFor(() => expect(screen.getByTestId("chat-open").getAttribute("data-kind")).toBe("library"));
    expect(ticked().length).toBe(0);
  });
  it("the pure model: a tick set only keeps keys that are still rows, and a key is the item, not the position", () => {
    const e = (n: number, ids: string[]): Entry => ({ id: "e" + n, seq: n, kind: "assistant", body: "", at: "", local: null, cites: ids.map((id, i) => ({ n: i + 1, sourceId: id, kind: "source", held: false, private: false, chunk: 1 })) });
    const A = "aaaaaaaa-0000-4000-8000-000000000001", B = "aaaaaaaa-0000-4000-8000-000000000002", C = "aaaaaaaa-0000-4000-8000-000000000003";
    const r1 = sourceRows([e(1, [A, B])], {});
    const t = new Set([r1[1].key]);
    const r2 = sourceRows([e(1, [A, B]), e(2, [C, B, A])], {}); // B moved in the second answer; C is new; order of FIRST appearance holds
    expect(r2.map((r) => r.id)).toEqual([A, B, C]);
    expect([...keepTicks(t, r2)]).toEqual([r1[1].key]);
    expect(r2[1].answer).toBe(1);
    expect(keepTicks(new Set(["source:gone"]), r2).size).toBe(0);
    const reads = new Map<string, ClaimsRead>([[A.toLowerCase(), { state: "ok", byChunk: new Map([[1, [{ id: "cl1", text: "one" }, { id: "cl2", text: "two" }]]]) }], [B.toLowerCase(), { state: "ok", byChunk: new Map([[1, [{ id: "cl2", text: "two" }]]]) }], [C.toLowerCase(), { state: "failed" }]]);
    expect(claimRows([e(1, [A, B])], reads).map((c) => [c.id, c.answer, c.n])).toEqual([["cl1", 1, 1], ["cl2", 1, 1]]);
  });
});

describe("private sources are named by state and never written anywhere", () => {
  it("a private source has a row naming its state, no tick, no Flag, and no title or read; nothing about it is sent by any action", async () => {
    const set = fake.hook("plant-set", { n: 2, claims: 0 }) as { sources: string[] };
    plantAnswer(ids.rLibrary, [...ctx(set.sources), { source_id: ids.privSrc, chunk: 0, held: false, kind: "private_source", private: true }]);
    await boot(`/chat?room=${ids.rLibrary}`);
    await waitFor(() => expect(nSources()).toBe(3));
    await waitTitles();
    const priv = rowsIn("used-sources").find((r) => r.getAttribute("data-private") === "true")!;
    expect(priv.textContent).toMatch(/Your private source/);
    expect(tickOf(priv).getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(tickOf(priv));
    expect(ticked().length).toBe(0);
    expect(within(priv).queryByTestId("used-flag")).toBeNull();
    expect(document.body.textContent).not.toMatch(/ALPHA my private notes/);
    expect(requestLog().some((r) => r.url.includes(ids.privSrc))).toBe(false); // no title read, no reader read
    rowsIn("used-sources").filter((r) => r !== priv).forEach((r) => fireEvent.click(tickOf(r)));
    fireEvent.click(act$("act-flag"));
    await waitFor(() => expect(screen.getByTestId("used-note").textContent).toMatch(/Flagged 2/));
    expect(JSON.stringify(fake.state.log.filter((l) => l.method === "POST"))).not.toContain(ids.privSrc);
  });
  it("a source that was hidden, cut loose or erased after it was cited is named by its STATE, has no tick, and its title and claims are never asked for or shown", async () => {
    const set = fake.hook("plant-set", { n: 4, claims: 4, prefix: "HID" }) as { sources: string[] };
    fake.hook("source-state", { id: set.sources[1], lifecycle: "suppressed" });
    fake.hook("source-state", { id: set.sources[2], lifecycle: "unlinked" });
    fake.hook("source-state", { id: set.sources[3], lifecycle: "erased" });
    plantAnswer(ids.rLibrary, ctx(set.sources));
    await boot(`/chat?room=${ids.rLibrary}`);
    await waitFor(() => expect(nSources()).toBe(4));
    await waitFor(() => expect(screen.getAllByTestId("used-title").map((t) => t.textContent).join("|")).toMatch(/Hidden source \(/));
    await waitFor(() => expect(titleOfRow(rowsIn("used-sources")[0])).toMatch(/ALPHA HID source 1/));
    const rows = rowsIn("used-sources");
    const names = rows.map(titleOfRow);
    expect(names[0]).toMatch(/ALPHA HID source 1/);
    expect(names[1]).toMatch(/^Hidden source \(/);
    expect(names[2]).toMatch(/^Cut-loose source \(/);
    expect(names[3]).toMatch(/^Erased source \(/);
    for (const r of rows.slice(1)) { expect(tickOf(r).getAttribute("aria-disabled")).toBe("true"); expect(r.textContent).toMatch(/Its title and text are not shown|Nothing of it is shown/); }
    expect(document.body.textContent).not.toMatch(/ALPHA HID source [234]/);
    expect(requestLog().some((r) => set.sources.slice(1).some((id) => r.url.includes(id) && /\/sources\/|reader/.test(r.url)))).toBe(false); // no title read, no claims read for them
    expect(nClaims()).toBe(1); // only the active source's claim (round-robin: claim 1)
  });
  it("a state that cannot be read is 'unknown': no title is shown, the shared card offers Retry, and the rows can still be ticked", async () => {
    const set = fake.hook("plant-set", { n: 2, claims: 0, prefix: "UNK" }) as { sources: string[] };
    plantAnswer(ids.rLibrary, ctx(set.sources));
    fake.hook("inject", { method: "POST", url: "source-states", status: 500, times: 1 });
    await boot(`/chat?room=${ids.rLibrary}`);
    const card = await screen.findByTestId("used-states-failure");
    expect(card.textContent).toMatch(/could not be checked/);
    expect(screen.getAllByTestId("used-title").every((t) => /\(state unknown\)/.test(t.textContent!))).toBe(true);
    expect(document.body.textContent).not.toMatch(/ALPHA UNK/);
    fireEvent.click(tickOf(rowsIn("used-sources")[0]));
    expect(ticked().length).toBe(1);
    fireEvent.click(within(card).getByTestId("fc-retry"));
    await waitFor(() => expect(screen.queryByTestId("used-states-failure")).toBeNull());
    await waitFor(() => expect(document.body.textContent).toMatch(/ALPHA UNK source 1/));
  });
  it("the chat's own subject (the document text, a choice's passages) is not 'used': no row for it", async () => {
    await boot(`/chat?room=${ids.rDoc}`);
    fireEvent.change(screen.getByTestId("compose-text"), { target: { value: "x" } });
    fireEvent.click(screen.getByTestId("compose-send"));
    await waitFor(() => expect(screen.getAllByTestId("msg").length).toBe(2));
    expect(screen.queryAllByTestId("used-row").some((r) => r.getAttribute("data-key")!.includes(ids.doc))).toBe(false);
  });
  it("a claim read of a source that is not the caller's (a 404) is 'gone': no claims, no card, the source row stays", async () => {
    const set = fake.hook("plant-set", { n: 1, claims: 1 }) as { sources: string[] };
    fake.hook("inject", { method: "GET", url: "reader", status: 404, reply: { error: "no source with this id" } });
    plantAnswer(ids.rLibrary, ctx(set.sources));
    await boot(`/chat?room=${ids.rLibrary}`);
    await waitFor(() => expect(nSources()).toBe(1));
    await waitFor(() => expect(screen.queryByTestId("used-reading")).toBeNull());
    expect(nClaims()).toBe(0);
    expect(screen.queryByTestId("used-claims-failure")).toBeNull();
  });
});

describe("reads that fail or never answer", () => {
  it("a failed claims read says so with the shared card, keeps the sources, and Retry reads them again", async () => {
    const set = fake.hook("plant-set", { n: 2, claims: 2 }) as { sources: string[] };
    plantAnswer(ids.rLibrary, ctx(set.sources));
    fake.hook("inject", { method: "GET", url: "reader", status: 500, times: 2 });
    await boot(`/chat?room=${ids.rLibrary}`);
    const card = await screen.findByTestId("used-claims-failure");
    expect(card.textContent).toMatch(/The claims of some cited sources could not be read/);
    expect(nSources()).toBe(2);
    expect(nClaims()).toBe(0);
    fireEvent.click(within(card).getByTestId("fc-retry"));
    await waitFor(() => expect(nClaims()).toBe(2));
    expect(screen.queryByTestId("used-claims-failure")).toBeNull();
  });
  it("a claims read that never answers leaves 'Reading...' and never a spinner for ever on the rest: the sources stay usable", async () => {
    const set = fake.hook("plant-set", { n: 1, claims: 1 }) as { sources: string[] };
    plantAnswer(ids.rLibrary, ctx(set.sources));
    fake.hook("inject", { method: "GET", url: "reader", hang: true });
    await boot(`/chat?room=${ids.rLibrary}`);
    await waitFor(() => expect(nSources()).toBe(1));
    await waitFor(() => expect(screen.getByTestId("used-reading")).toBeTruthy());
    await waitTitles();
    fireEvent.click(tickOf(rowsIn("used-sources")[0]));
    fireEvent.click(act$("act-save"));
    await waitFor(() => expect(screen.getByTestId("used-note").textContent).toMatch(/Saved 1/));
  });
  it("nothing already known is overwritten by a failed read: a second answer's failed claims read leaves the first answer's claims in place", async () => {
    const set = fake.hook("plant-set", { n: 2, claims: 2 }) as { sources: string[] };
    plantAnswer(ids.rLibrary, ctx([set.sources[0]]));
    await boot(`/chat?room=${ids.rLibrary}`);
    await waitFor(() => expect(nClaims()).toBe(1));
    fake.hook("inject", { method: "GET", url: "reader", status: 500 });
    plantAnswer(ids.rLibrary, ctx([set.sources[1]]));
    fireEvent.change(screen.getByTestId("compose-text"), { target: { value: "more" } });
    fireEvent.click(screen.getByTestId("compose-send"));
    await screen.findByTestId("used-claims-failure");
    expect(nClaims()).toBe(1);
  });
});

describe("streaming and focus", () => {
  it("while an answer is being asked the panel does not change; when it arrives the new rows are appended and the focus stays where the person put it", async () => {
    await libraryWith(2, 0);
    await waitTitles();
    const before = rowsIn("used-sources").map((r) => r.getAttribute("data-key"));
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    setFetcher(async (u, init) => {
      if (/\/chat$/.test(u)) await gate;
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      const a = fake.handle((init?.method ?? "GET").toUpperCase(), u, body, "alice");
      return new Response(JSON.stringify(a.body), { status: a.status });
    });
    const t = tickOf(rowsIn("used-sources")[1]);
    t.focus(); fireEvent.click(t);
    fireEvent.change(screen.getByTestId("compose-text"), { target: { value: "slow" } });
    fireEvent.click(screen.getByTestId("compose-send"));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(rowsIn("used-sources").map((r) => r.getAttribute("data-key"))).toEqual(before);
    expect(document.activeElement).toBe(t);
    release();
    await waitFor(() => expect(screen.getAllByTestId("msg").length).toBe(4));
    expect(rowsIn("used-sources").map((r) => r.getAttribute("data-key")).slice(0, before.length)).toEqual(before); // appended, never inserted above
    expect(document.activeElement).toBe(t);
  });
  it("focus stays on the button that was pressed after the write ends", async () => {
    await libraryWith(1, 0);
    await waitTitles();
    fireEvent.click(tickOf(rowsIn("used-sources")[0]));
    const b = act$("act-save");
    b.focus();
    fireEvent.click(b);
    await waitFor(() => expect(screen.getByTestId("used-note")).toBeTruthy());
    expect(document.activeElement).toBe(b);
  });
  it("a citation [n] in an answer moves focus to its row's tick, only when it is pressed", async () => {
    await libraryWith(2, 0);
    await waitTitles();
    const ref = screen.getAllByTestId("cite-ref")[1];
    expect(document.activeElement).not.toBe(tickOf(rowsIn("used-sources")[1]));
    fireEvent.click(ref);
    expect(document.activeElement).toBe(tickOf(rowsIn("used-sources")[1]));
  });
});

describe("the 'from' line is one chip holding every label, each its own link for a shared source", () => {
  it("one chip; a shared source's label is a keyboard-reachable link named by its title; a private one is plain text; labels are separated by commas", async () => {
    const set = fake.hook("plant-set", { n: 2, claims: 0, prefix: "CHIP" }) as { sources: string[] };
    plantAnswer(ids.rLibrary, [...ctx(set.sources), { source_id: ids.privSrc, chunk: 0, held: false, kind: "private_source", private: true }]);
    await boot(`/chat?room=${ids.rLibrary}`);
    await waitTitles();
    const chip = screen.getByTestId("cites-chip");
    expect(screen.getAllByTestId("cites-chip").length).toBe(1);
    const links = within(chip).getAllByTestId("cite-link") as HTMLAnchorElement[];
    expect(links.map((a) => a.textContent)).toEqual([expect.stringMatching(/ALPHA CHIP source 1/), expect.stringMatching(/ALPHA CHIP source 2/)]);
    for (const a of links) { expect(a.getAttribute("href")).toMatch(/^\/library\?source=/); expect(a.tabIndex).toBeGreaterThanOrEqual(0); }
    const plain = within(chip).getAllByTestId("cite").find((c) => c.getAttribute("data-kind") === "private_source")!;
    expect(within(plain).queryByTestId("cite-link")).toBeNull();
    expect(plain.textContent).toMatch(/Your private source/);
    expect(chip.textContent).toMatch(/\[1\] ALPHA CHIP source 1.*, \[2\] ALPHA CHIP source 2.*, \[3\] Your private source/);
  });
});

describe("the other answer actions", () => {
  it("Use this: steer is drawn on a choice chat only; a research-run chat has none", async () => {
    await boot(`/chat?room=${ids.rSession}`);
    fireEvent.change(screen.getByTestId("compose-text"), { target: { value: "x" } });
    fireEvent.click(screen.getByTestId("compose-send"));
    await waitFor(() => expect(screen.getAllByTestId("msg").length).toBe(2));
    expect(screen.queryByTestId("act-steer")).toBeNull();
    cleanup(); window.history.pushState({}, "", `/chat?room=${ids.rChoice}`); render(<App />);
    await screen.findByTestId("used");
    fireEvent.change(screen.getByTestId("compose-text"), { target: { value: "which?" } });
    fireEvent.click(screen.getByTestId("compose-send"));
    fireEvent.click(await screen.findByTestId("act-steer"));
    await waitFor(() => expect(screen.getByTestId("say-text").textContent).toMatch(/added to the run/));
    expect(fake.runs.find(ids.choice).nodes.filter((n: any) => n.kind === "steer").length).toBe(1);
    expect(fake.runs.find(ids.run).nodes.filter((n: any) => n.kind === "steer").length).toBe(0);
  });
});

describe("the panel's shape and source rules", () => {
  it("it is a region named 'Used in this chat' with the bar above the lists, and folds away under a toggle for narrow screens", async () => {
    await libraryWith(2, 0);
    const panel = screen.getByRole("region", { name: "Used in this chat" });
    const kids = [...panel.querySelectorAll("[data-testid=used-bar], [data-testid=used-lists]")].map((e) => e.getAttribute("data-testid"));
    expect(kids).toEqual(["used-bar", "used-lists"]); // R1: the always-present controls come before the list that can grow
    expect(screen.getByTestId("used-lists").tabIndex).toBe(-1);
    const toggle = screen.getByTestId("used-toggle");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(panel.className).toMatch(/used-collapsed/);
  });
  it("the page title and the browser's storage hold nothing of the chat, ticks included", async () => {
    await libraryWith(3, 1);
    await waitTitles();
    rowsIn("used-sources").forEach((r) => fireEvent.click(tickOf(r)));
    expect(document.title).toBe("Chat - Research workbench");
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
    expect(window.location.search).toBe(`?room=${ids.rLibrary}`);
    expect(document.cookie).toBe("");
  });
  it("no select, datalist, storage or console in the panel's source; every fixed set is a radio group, a switch or a button group", () => {
    const dir = "src/screens/chat";
    for (const f of readdirSync(dir).filter((x) => /\.(tsx?|css)$/.test(x))) {
      const src = readFileSync(`${dir}/${f}`, "utf8").replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
      expect(src, f).not.toMatch(/localStorage|sessionStorage|indexedDB|document\.cookie|console\.|<select|<datalist/);
    }
    expect(readFileSync(`${dir}/UsedPanel.tsx`, "utf8")).toMatch(/role="radiogroup"/);
  });
});

describe("runBatch (the one write path): the guard is asked before EACH write", () => {
  const row = (n: number) => ({ key: "source:" + n, kind: "source" as const, id: String(n), title: "t", answer: 1, n, sourceId: String(n), priv: false, note: null, noTick: null, text: "" });
  it("stops at the first guard that says no and writes nothing after it", async () => {
    const wrote: string[] = [];
    let asks = 0;
    const r = await runBatch([row(1), row(2), row(3)], async (x) => { wrote.push(x.id); return { ok: true, already: false }; }, async () => (++asks === 2 ? "changed" : "ok"), new Set(), "t");
    expect(wrote).toEqual(["1"]);
    expect([...r.rows.values()].map((x) => x.state)).toEqual(["done", "skipped", "skipped"]);
    expect(asks).toBe(2);
  });
  it("a stale page drops the whole batch (no result is reported)", async () => {
    const r = await runBatch([row(1), row(2)], async () => ({ ok: true, already: false }), async () => "stale", new Set(), "t");
    expect(r.stale).toBe(true);
  });
  it("a row already written under this tag is not written again", async () => {
    const done = new Set(["t|source:1"]);
    const wrote: string[] = [];
    const r = await runBatch([row(1), row(2)], async (x) => { wrote.push(x.id); return { ok: true, already: false }; }, async () => "ok", done, "t");
    expect(wrote).toEqual(["2"]);
    expect(r.rows.get("source:1")!.state).toBe("already");
  });
});
