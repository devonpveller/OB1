// Ctrl K fidelity to the approved canvas (rwr-search-fid, Search.dc.html v95): the states 'Normal (last query kept)', 'Whole library', 'Library and
// my thoughts' and 'Cleared (recent searches)'. The back end is the same fakes as test/search.test.tsx plus the kept-query settings fake
// (test/kept-fake.ts), so what is kept lives on a fake SERVER and nowhere else. Quick ask (the artboard's fifth state) is not built here.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within, act, configure } from "@testing-library/react";
import { App } from "../src/App";
import { setFetcher, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { keptSettled, KEPT_BOXES, resetKept, setKeptActAs } from "../src/lib/kept-query";
import { titles } from "../src/lib/recent";
import { fakeServer } from "./kept-fake";
import { createFake, PEOPLE } from "../e2e/docs-fake.mjs";
import { createLibraryFake } from "../e2e/library-fake.mjs";
import { createSavedFake } from "../e2e/saved-fake.mjs";
import { createThoughtsFake } from "../e2e/thoughts-fake.mjs";
import { shortDate } from "../src/components/picker/ItemPicker";

configure({ asyncUtilTimeout: 6000 });
type Person = "alice" | "bob";
const CPU = "documents/k-a/Hardware/cpu.md";
const docs = createFake();
const lib = createLibraryFake({ docs });
const saved = createSavedFake();
const thoughts = createThoughtsFake();
const server = { current: fakeServer() };
let who: Person;
let seen: { method: string; url: string }[];
let slow = 0;

const j = (status: number, b: unknown) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
function wire() {
  setFetcher(async (url, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    seen.push({ method, url });
    server.current.as(who);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const p = url.split("?")[0];
    const me = PEOPLE[who];
    if (p === "/workbench/workspace/whoami") return j(200, { subject_sub: me.sub, actor_sub: me.sub, name: me.name });
    if (p === "/workbench/auth/me") return j(200, { mode: "forward-auth", signed_in: true, kind: "user", subject_sub: me.sub, name: me.name });
    if (p === "/workbench/contract/sessions") return j(200, { sessions: [] });
    if (p === "/workbench/intake/jobs") return j(200, { jobs: [] });
    if (p === "/workbench/contract/cleanup/sources") return j(200, { sources: [], total: 0 });
    if (p === "/workbench/contract/cleanup/reopen-candidates") return j(200, { candidates: [] });
    if (p === "/workbench/contract/documents/coverage") return j(200, { hubs: [{ centre: { slug: "wiki/Workstation hardware", title: "Workstation hardware" }, thin: false, contested: false, sources: 1, why: [], links: [], seeds: [] }], sessions: [] });
    if (p === "/workbench/documents/references") return j(200, { references: [] });
    if (p === "/workbench/contract/documents/pending-refs" && method === "GET") return j(200, { path: CPU, pending_refs: [], total: 0 });
    // the account's settings: the library fake's UI keys, plus the kept-query keys from the kept fake
    if (p === "/workbench/settings" && method === "GET") {
      const a = lib.handle(who, method, url, body);
      const k = await server.current.handle(url, init);
      const kb = k ? await k.json() : { settings: [] };
      return j(200, { ...a!.body, settings: [...(a!.body as any).settings, ...kb.settings] });
    }
    if (p.startsWith("/workbench/settings/ui.kept_query.")) { const k = await server.current.handle(url, init); if (k) return k; }
    if (p === "/workbench/contract/search" && slow) { const ms = slow; slow = 0; await new Promise((r) => setTimeout(r, ms)); }
    const r = thoughts.handle(me, method, url) ?? lib.handle(who, method, url, body) ?? saved.handle(me, method, url, body) ?? docs.handle(who, method, url, body);
    if (!r) return j(404, { error: `no fake for ${method} ${url}` });
    return j(r.status, r.body);
  });
}
const settle = async () => { await act(async () => { await Promise.all(KEPT_BOXES.map((b) => keptSettled(b))); await new Promise((r) => setTimeout(r, 0)); }); };

async function boot(opts: { lock?: boolean; as?: Person; keep?: boolean } = {}) {
  cleanup(); clearRequestLog(); resetState(); resetKept(); titles.clear(); setKeptActAs(false);
  lib.reset(); docs.reset(); saved.reset(); thoughts.reset();
  if (!opts.keep) server.current = fakeServer();
  who = opts.as ?? "alice"; seen = []; slow = 0;
  thoughts.plant(PEOPLE.alice.sub, "THOUGHT-ALICE compost tea on the beans\nsecond line");
  thoughts.plant(PEOPLE.bob.sub, "THOUGHT-BOB tomato feed notes");
  if (opts.lock) lib.plantAccount(who, "ui.locked_document", CPU);
  window.history.pushState({}, "", "/");
  wire();
  try { localStorage.clear(); sessionStorage.clear(); } catch { /* no storage */ }
  render(<App />);
  await waitFor(() => expect(screen.getByTestId("avatar")).toBeTruthy());
  if (opts.lock) await waitFor(() => expect(screen.getByTestId("lock-chip")).toBeTruthy());
}
const ctrlK = () => fireEvent.keyDown(window, { key: "k", ctrlKey: true });
const dialog = () => screen.getByRole("dialog", { name: "Search" });
const input = () => screen.getByTestId("picker-q") as HTMLInputElement;
const type = (v: string) => fireEvent.change(input(), { target: { value: v } });
const keys = () => [...document.querySelectorAll("[data-testid=picker-list] [role=option]")].map((e) => e.getAttribute("data-key") ?? "");
const row = (k: string) => document.querySelector(`[data-key="${k}"]`) as HTMLElement;
const scopes = () => screen.getByRole("group", { name: "Looking in" });
const chip = (name: RegExp) => within(scopes()).getByRole("button", { name });
const pickScope = (name: RegExp) => fireEvent.click(chip(name));
const rest = (ms = 800) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
// type a query, let it rest so it is kept, and wait for the write
const keepQuery = async (q: string) => { type(q); await rest(800); await settle(); }; // a typed query is kept once it has rested (COMMIT_MS)

beforeEach(() => { who = "alice"; seen = []; });
afterEach(() => { cleanup(); });

describe("the scope: 'Looking in' with the artboard's chips and a line saying what each one looks in", () => {
  it("a locked document: three chips named as the artboard names them; the chosen one says what it looks in", async () => {
    await boot({ lock: true });
    ctrlK();
    await waitFor(() => expect(chip(/^Here: my document\u2019s topics$/).getAttribute("aria-pressed")).toBe("true"));
    expect(within(scopes()).getAllByRole("button").map((b) => b.textContent)).toEqual(["Here: my document\u2019s topics", "Whole library", "Library and my thoughts"]);
    expect(screen.getByTestId("picker-scope-hint").textContent).toBe("Default on this screen: the topics your locked document touches");
    pickScope(/^Whole library$/);
    expect(screen.getByTestId("picker-scope-hint").textContent).toBe("Every shared source, claim and topic page, plus your private sources");
    pickScope(/^Library and my thoughts$/);
    expect(screen.getByTestId("picker-scope-hint").textContent).toBe("Adds your thoughts (only yours)");
  });
  it("no document locked: the two library chips, Whole library chosen", async () => {
    await boot();
    ctrlK();
    expect(within(scopes()).getAllByRole("button").map((b) => b.textContent)).toEqual(["Whole library", "Library and my thoughts"]);
    expect(chip(/^Whole library$/).getAttribute("aria-pressed")).toBe("true");
  });
  it("'What are thoughts?' is said in 'Library and my thoughts' and nowhere else", async () => {
    await boot();
    ctrlK();
    expect(screen.queryByTestId("picker-scope-help")).toBeNull();
    pickScope(/^Library and my thoughts$/);
    const help = screen.getByTestId("picker-scope-help").textContent!;
    expect(help).toMatch(/^What are thoughts\? Thoughts are the short notes you\u2019ve saved to your memory \(Open Brain\) from your assistants/);
    expect(help).toMatch(/Only yours; never shown to anyone else\.$/);
    pickScope(/^Whole library$/);
    expect(screen.queryByTestId("picker-scope-help")).toBeNull();
  });
});

describe("a thought row: the Thought label, where it came from, when, and 'private to you'", () => {
  it("'Thought' kind label, 'captured', the date as a person reads it, and the private marker, once", async () => {
    await boot();
    ctrlK();
    pickScope(/^Library and my thoughts$/);
    type("THOUGHT-ALICE");
    await waitFor(() => expect(keys().length).toBe(1));
    const r = row(keys()[0]);
    expect(within(r).getByText("Thought")).toBeTruthy();
    const line = within(r).getByTestId("thought-line").textContent!;
    expect(line).toMatch(/^captured \u00b7 \d{1,2} [A-Z][a-z]{2}( \d{4})? \u00b7 private to you$/);
    expect(within(r).getAllByTestId("private-tag")).toHaveLength(1);
    expect(within(r).getByTestId("private-tag").textContent).toBe("private to you");
    expect(r.textContent).not.toMatch(/\d{4}-\d{2}-\d{2}T/); // no ISO string
  });
  // the capture app (rwr-search-source): the fake back end plants a source exactly as the real route answers it (e2e/thoughts-fake.mjs copies
  // routes/own_thoughts.ts: a plain string, markers and control characters out, 60 characters at most, no key at all when blank or not a string)
  const line = (k: string) => within(row(k)).getByTestId("thought-line").textContent!;
  const when = "\\d{1,2} [A-Z][a-z]{2}( \\d{4})?";
  it("a thought captured by 'Claude' says 'captured from Claude'; the marker 'private to you' stays once", async () => {
    await boot();
    thoughts.plant(PEOPLE.alice.sub, "SRCTEST captured from the Claude app", "Claude");
    ctrlK();
    pickScope(/^Library and my thoughts$/);
    type("SRCTEST");
    await waitFor(() => expect(keys().length).toBe(1));
    expect(line(keys()[0])).toMatch(new RegExp("^captured from Claude \u00b7 " + when + " \u00b7 private to you$"));
    expect(within(row(keys()[0])).getAllByTestId("private-tag")).toHaveLength(1);
  });
  it("a thought with no recorded app (none, blank, or not a string) says 'captured' and never 'from'", async () => {
    await boot();
    thoughts.plant(PEOPLE.alice.sub, "SRCTEST one has none");
    thoughts.plant(PEOPLE.alice.sub, "SRCTEST two is blank", "   ");
    thoughts.plant(PEOPLE.alice.sub, "SRCTEST three is an object", { secret: "NESTED-LEAK" } as unknown as string);
    ctrlK();
    pickScope(/^Library and my thoughts$/);
    type("SRCTEST");
    await waitFor(() => expect(keys().length).toBe(3));
    for (const k of keys()) {
      expect(line(k)).toMatch(new RegExp("^captured \u00b7 " + when + " \u00b7 private to you$"));
      expect(within(row(k)).getAllByTestId("private-tag")).toHaveLength(1);
    }
    expect(document.body.textContent).not.toMatch(/NESTED-LEAK|\[object Object\]/);
  });
  it("a hostile source (markup, 500 characters, a forged highlight) is shown as plain text, capped, and nothing is drawn or run", async () => {
    await boot();
    thoughts.plant(PEOPLE.alice.sub, "SRCTEST hostile", `<img src=x onerror="window.__pwned=1"><<HL>>${"y".repeat(500)}<</HL>>`);
    ctrlK();
    pickScope(/^Library and my thoughts$/);
    type("SRCTEST");
    await waitFor(() => expect(keys().length).toBe(1));
    const r = row(keys()[0]);
    expect(r.querySelector("img")).toBeNull();
    expect((window as any).__pwned).toBeUndefined();
    const from = line(keys()[0]).replace(/^captured from /, "").split(" \u00b7 ")[0];
    expect(from.length).toBeLessThanOrEqual(60);
    expect(from.startsWith("<img src=x onerror=")).toBe(true);
    expect(r.querySelector("mark")?.textContent ?? "").not.toMatch(/y{5}/); // the forged highlight is not a highlight
  });
  it("the label is drawn inside <bdi>, so a bidi character that leaked cannot reorder '· date · private to you'", async () => {
    await boot();
    thoughts.plant(PEOPLE.alice.sub, "SRCTEST rlo", "Claude\u202e");
    ctrlK();
    pickScope(/^Library and my thoughts$/);
    type("SRCTEST");
    await waitFor(() => expect(keys().length).toBe(1));
    const tl = within(row(keys()[0])).getByTestId("thought-line");
    const bdi = tl.querySelector("bdi");
    expect(bdi?.textContent).toBe("Claude");
    expect(tl.textContent).toMatch(/^captured from Claude \u00b7 /);
    expect(tl.lastElementChild?.getAttribute("data-testid")).toBe("private-tag"); // 'private to you' stays last in the DOM
  });
  it("another person never sees a source label: B searching A's words gets no row and no label", async () => {
    await boot({ as: "bob" });
    thoughts.plant(PEOPLE.alice.sub, "SRCTEST alice only", "ALICE-ONLY-APP");
    thoughts.plant(PEOPLE.bob.sub, "SRCTEST bob own", "Bob-App");
    ctrlK();
    pickScope(/^Library and my thoughts$/);
    type("SRCTEST");
    await waitFor(() => expect(keys().length).toBe(1));
    expect(line(keys()[0])).toMatch(/^captured from Bob-App /);
    expect(document.body.textContent).not.toMatch(/ALICE-ONLY-APP|alice only/);
  });
  it("a library source row beside a thought row: no thought line, no 'captured', no private tag; the thought row keeps its own (F1)", async () => {
    await boot();
    thoughts.plant(PEOPLE.alice.sub, "SRC-SHARED Source 1 is in my own note too", "Claude");
    ctrlK();
    pickScope(/^Library and my thoughts$/);
    type("SRC-SHARED Source 1");
    await waitFor(() => expect(keys().some((k) => k.startsWith("source:"))).toBe(true));
    await waitFor(() => expect(keys().some((k) => k.startsWith("thought:"))).toBe(true));
    const srcRows = keys().filter((k) => k.startsWith("source:"));
    expect(srcRows.length).toBeGreaterThan(0);
    for (const k of srcRows) {
      const r = row(k);
      expect(within(r).queryByTestId("thought-line"), k).toBeNull();
      expect(r.textContent, k).not.toMatch(/captured/i);
      expect(within(r).queryByTestId("private-tag"), k).toBeNull(); // a shared source: no private tag
    }
    const t = row(keys().find((k) => k.startsWith("thought:"))!);
    expect(within(t).getAllByTestId("thought-line")).toHaveLength(1);
    expect(within(t).getAllByTestId("private-tag")).toHaveLength(1);
  });
  it("a library row in 'Whole library' has none of it either (no thought line, no captured, no private tag on a public row)", async () => {
    await boot();
    ctrlK();
    type("SRC-SHARED Source 1");
    await waitFor(() => expect(keys().length).toBeGreaterThan(0));
    for (const k of keys()) {
      expect(within(row(k)).queryByTestId("thought-line"), k).toBeNull();
      expect(row(k).textContent, k).not.toMatch(/captured/i);
      expect(within(row(k)).queryByTestId("private-tag"), k).toBeNull();
    }
  });
  it("shortDate: this year without the year, another year with it, nothing for no date", () => {
    const now = Date.parse("2026-12-12T10:00:00Z");
    expect(shortDate("2026-11-12T23:30:00Z", now)).toBe("12 Nov");
    expect(shortDate("2025-03-03T00:00:00Z", now)).toBe("3 Mar 2025");
    expect(shortDate("nonsense", now)).toBe("");
    expect(shortDate(null, now)).toBe("");
  });
  it("another person never sees it: B searching A's words in 'Library and my thoughts' gets no thought row", async () => {
    await boot({ as: "bob" });
    ctrlK();
    pickScope(/^Library and my thoughts$/);
    type("THOUGHT-ALICE");
    await waitFor(() => expect(screen.getByTestId("picker-count").textContent).toBe("0 matches"));
    expect(document.body.textContent).not.toMatch(/THOUGHT-ALICE compost/);
  });
});

describe("the search row and the kept line ('Normal (last query kept)' and 'Cleared (recent searches)')", () => {
  it("the x and the Esc key sit in the search row; the kept line is the next thing under it, then the scope", async () => {
    await boot({ lock: true });
    ctrlK();
    await keepQuery("x299 vrm thermals");
    const searchRow = input().closest(".ip-search") as HTMLElement;
    const x = within(searchRow).getByRole("button", { name: "Clear the search" });
    expect(x).toBeTruthy();
    expect(within(searchRow).getByText("Esc")).toBeTruthy();
    const order = [...dialog().querySelectorAll(".ip-search, [data-testid=search-kept-bar], .ip-scopes")].map((e) => e.className.split(" ")[0] || e.getAttribute("data-testid"));
    expect(order).toEqual(["ip-search", "kq-row", "ip-scopes"]);
    expect(screen.getByTestId("search-kept-line").textContent).toMatch(/^Kept from last time for your locked document, .*: the same search and results, refreshed in the background\./);
  });
  it("there is no second title line over the box: the dialog names itself", async () => {
    await boot();
    ctrlK();
    expect(dialog().querySelector(".ip-head")).toBeNull();
    expect(dialog().getAttribute("aria-label")).toBe("Search");
  });
  it("cleared: the x empties the box, 'Recent here:' chips and the artboard's line appear, a chip brings the search and its results back", async () => {
    await boot({ lock: true });
    ctrlK();
    await keepQuery("THOUGHT-ALICE");
    pickScope(/^Library and my thoughts$/);
    await waitFor(() => expect(keys().length).toBe(1));
    fireEvent.click(screen.getByTestId("search-kept-x"));
    await settle();
    expect(input().value).toBe("");
    expect(keys()).toEqual([]);
    expect(screen.getByTestId("search-kept-line").textContent).toBe("Cleared. Searches are kept per locked document, and one set for when no document is locked.");
    expect(screen.getByTestId("search-kept-row").textContent).toMatch(/Recent here:/);
    expect(screen.getByTestId("picker-empty-query").textContent).toBe("Type to search. Your recent searches for this document stay above; pick one to bring back its results.");
    fireEvent.click(screen.getByTestId("search-kept-chip"));
    await waitFor(() => expect(input().value).toBe("THOUGHT-ALICE"));
    await waitFor(() => expect(keys().length).toBe(1));
  });
  it("nothing to bring back yet: the line says only 'Type to search.'; with no document it does not say 'for this document'", async () => {
    await boot();
    ctrlK();
    expect(screen.getByTestId("picker-empty-query").textContent).toBe("Type to search.");
    await keepQuery("alpha words");
    fireEvent.click(screen.getByTestId("search-kept-x"));
    await settle();
    expect(screen.getByTestId("picker-empty-query").textContent).toBe("Type to search. Your recent searches stay above; pick one to bring back its results.");
  });
  it("the results are labelled, and what ticking does is said once above them", async () => {
    await boot();
    ctrlK();
    type("Source 1");
    await waitFor(() => expect(keys().length).toBeGreaterThan(0));
    const rn = dialog().querySelector(".ip-rn")!;
    expect(rn.textContent).toBe("ResultsTick results, then act on them in the bar below. Favourite lives on the source itself.");
  });
  it("the keys line ends with where Ctrl K opens", async () => {
    await boot();
    ctrlK();
    expect(screen.getByTestId("picker-keys").textContent).toMatch(/Enter opens .* Space ticks .* Ctrl\+Enter adds the ticked .* Esc closes\. Opens over whatever screen you are on, and closes back to it$/);
  });
});

describe("no document locked: Add to references is off, and says why", () => {
  it("the button is disabled with a ticked source, Ctrl+Enter adds nothing, and the artboard's line is on the page", async () => {
    await boot();
    ctrlK();
    type("Source 1");
    await waitFor(() => expect(keys().length).toBeGreaterThan(0));
    fireEvent.click(row(keys()[0]));
    const ok = screen.getByTestId("picker-ok") as HTMLButtonElement;
    expect(ok.disabled).toBe(true);
    expect(screen.getByTestId("search-nodoc").textContent).toMatch(/^With no document locked, Add to references is disabled: lock a document first\./);
    fireEvent.keyDown(input(), { key: "Enter", ctrlKey: true });
    await rest(100);
    expect(seen.filter((r) => r.method === "POST")).toHaveLength(0);
  });
  it("a locked document: the same button is on", async () => {
    await boot({ lock: true });
    ctrlK();
    type("Source 1");
    await waitFor(() => expect(keys().length).toBeGreaterThan(0));
    fireEvent.click(row(keys()[0]));
    expect((screen.getByTestId("picker-ok") as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByTestId("search-nodoc")).toBeNull();
  });
});

describe("reopening Ctrl K: the same query, scope and results for the same slot, shown at once", () => {
  it("closed and opened again: the scope and the query come back, the results are on the page before the new answer arrives", async () => {
    await boot();
    ctrlK();
    pickScope(/^Library and my thoughts$/);
    await keepQuery("THOUGHT-ALICE");
    await waitFor(() => expect(keys().length).toBe(1));
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    // the next answers are slow: whatever is on screen at once came from the memory of this page
    setFetcherSlow();
    ctrlK();
    expect(input().value).toBe("THOUGHT-ALICE");
    expect(chip(/^Library and my thoughts$/).getAttribute("aria-pressed")).toBe("true");
    await waitFor(() => expect(keys().length).toBe(1));
    expect(screen.getByTestId("picker-count").textContent).toMatch(/Searching|1 match/);
  });
  it("another slot has its own: with a document locked the first opening is that document's default scope, not the general slot's", async () => {
    await boot();
    ctrlK();
    pickScope(/^Library and my thoughts$/);
    fireEvent.keyDown(document.body, { key: "Escape" });
    cleanup();
    await boot({ lock: true, keep: true });
    ctrlK();
    await waitFor(() => expect(chip(/^Here: my document\u2019s topics$/).getAttribute("aria-pressed")).toBe("true"));
  });
  it("a different person on the page without a reload: nothing of the first person's scope or results is shown to them", async () => {
    await boot();
    ctrlK();
    pickScope(/^Library and my thoughts$/);
    await keepQuery("THOUGHT-ALICE");
    await waitFor(() => expect(keys().length).toBe(1));
    fireEvent.keyDown(document.body, { key: "Escape" });
    who = "bob";
    act(() => { resetState(); });
    await rest(50);
    ctrlK();
    expect(chip(/^Whole library$/).getAttribute("aria-pressed")).toBe("true");
    expect(input().value).toBe("");
    expect(keys()).toEqual([]);
    pickScope(/^Library and my thoughts$/); // the very scope the first person's remembered results were for
    slow = 400; // the answer is on its way: whatever is on the page now is not B's to see
    type("THOUGHT-ALICE");
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect(keys()).toEqual([]);
    expect(document.body.textContent).not.toMatch(/THOUGHT-ALICE compost/);
    await waitFor(() => expect(screen.getByTestId("picker-count").textContent).toBe("0 matches"));
    expect(document.body.textContent).not.toMatch(/THOUGHT-ALICE compost/);
  });
});

describe("the page itself: no native select or list, nothing in the browser but the theme, no query in the title", () => {
  it("no <select>, <datalist> or list= input anywhere in the overlay, in any scope", async () => {
    await boot({ lock: true });
    ctrlK();
    for (const s of [/^Here:/, /^Whole library$/, /^Library and my thoughts$/]) {
      pickScope(s);
      type("THOUGHT-ALICE");
      expect(dialog().querySelectorAll("select, datalist, input[list]")).toHaveLength(0);
    }
  });
  it("a whole session leaves only workbench.theme in storage and the title as it was", async () => {
    await boot({ lock: true });
    window.localStorage.setItem("workbench.theme", "light");
    const title = document.title;
    ctrlK();
    pickScope(/^Library and my thoughts$/);
    await keepQuery("THOUGHT-ALICE");
    await waitFor(() => expect(keys().length).toBe(1));
    fireEvent.keyDown(document.body, { key: "Escape" });
    ctrlK();
    expect(Object.keys(window.localStorage)).toEqual(["workbench.theme"]);
    expect(Object.keys(window.sessionStorage)).toEqual([]);
    expect(document.cookie).toBe("");
    expect(document.title).toBe(title);
  });
  it("what the server keeps for Ctrl K is the query, the recent ones and the scope word only (rwr-search-scope): no result, no count", async () => {
    await boot({ lock: true });
    ctrlK();
    pickScope(/^Library and my thoughts$/);
    await keepQuery("THOUGHT-ALICE");
    await waitFor(() => expect(keys().length).toBe(1));
    const kept = server.current.stored("ctrl_k")!;
    expect(kept).toEqual({ slots: { [CPU]: { q: "THOUGHT-ALICE", recent: ["THOUGHT-ALICE"], s: "library+mine" } } });
  });
});

// the next shared-library search takes a long time: the page must already show the remembered results
function setFetcherSlow() { slow = 60_000; }
