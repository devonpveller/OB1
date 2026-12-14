// Ctrl K keeps the scope you last chose (rwr-search-scope, V9, search-fid D2): the scope is one more optional field, s, on the slot the query is
// already kept in (ui.kept_query.ctrl_k, slot 808), so it lives on the SERVER for this person and nowhere in the browser, survives a reload
// and shows in a second browser, never reaches another person, and is written through the same guarded, versioned, queued write as the query.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within, act, configure } from "@testing-library/react";
import { App } from "../src/App";
import { setFetcher, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { keptSettled, KEPT_BOXES, resetKept, setKeptActAs, keepScope, keptScopeOf, keptKey, syncKeptSubject, loadKept } from "../src/lib/kept-query";
import { titles } from "../src/lib/recent";
import { fakeServer } from "./kept-fake";
import { createFake, PEOPLE } from "../e2e/docs-fake.mjs";
import { createLibraryFake } from "../e2e/library-fake.mjs";
import { createSavedFake } from "../e2e/saved-fake.mjs";
import { createThoughtsFake } from "../e2e/thoughts-fake.mjs";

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
let withSource = false; // the own-thoughts answer carries a `source` (the real route does not yet: see the findings)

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
    if (withSource && p === "/workbench/contract/own-thoughts/search") return j(r.status, { ...(r.body as any), results: (r.body as any).results.map((x: any) => ({ ...x, source: "Claude" })) });
    return j(r.status, r.body);
  });
}
const settle = async () => { await act(async () => { await Promise.all(KEPT_BOXES.map((b) => keptSettled(b))); await new Promise((r) => setTimeout(r, 0)); }); };

async function boot(opts: { lock?: boolean; as?: Person; keep?: boolean } = {}) {
  cleanup(); clearRequestLog(); resetState(); resetKept(); titles.clear(); setKeptActAs(false);
  lib.reset(); docs.reset(); saved.reset(); thoughts.reset();
  if (!opts.keep) server.current = fakeServer();
  who = opts.as ?? "alice"; seen = []; slow = 0; withSource = false;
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
const scopes = () => screen.getByRole("group", { name: "Looking in" });
const chip = (name: RegExp) => within(scopes()).getByRole("button", { name });
const pickScope = (name: RegExp) => fireEvent.click(chip(name));
const rest = (ms = 800) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
// type a query, let it rest so it is kept, and wait for the write
const keepQuery = async (q: string) => { type(q); await rest(800); await settle(); }; // a typed query is kept once it has rested (COMMIT_MS)

beforeEach(() => { who = "alice"; seen = []; });
afterEach(() => { cleanup(); });

const pressed = (name: RegExp) => chip(name).getAttribute("aria-pressed");
// a reload: the page's memory is gone, the person and the server's copy are not
const reload = (o: { lock?: boolean; as?: Person } = {}) => boot({ ...o, keep: true });

describe("the scope you chose is kept on the server and opens the overlay after a reload", () => {
  it("whole library chosen, query typed, page reloaded: Ctrl K opens on Whole library with the same query", async () => {
    await boot();
    ctrlK();
    expect(pressed(/^Whole library$/)).toBe("true"); // no document locked: today's default
    pickScope(/^Library and my thoughts$/);
    await keepQuery("THOUGHT-ALICE");
    await settle();
    expect(server.current.stored("ctrl_k")).toEqual({ slots: { general: { q: "THOUGHT-ALICE", recent: ["THOUGHT-ALICE"], s: "library+mine" } } });
    await reload();
    ctrlK();
    await waitFor(() => expect(pressed(/^Library and my thoughts$/)).toBe("true"));
    expect(input().value).toBe("THOUGHT-ALICE");
    await waitFor(() => expect(keys().length).toBe(1));
  });
  it("a second browser of the same person (a fresh page, the same account) opens on the same scope", async () => {
    await boot();
    ctrlK();
    pickScope(/^Library and my thoughts$/);
    await settle();
    cleanup();
    await reload(); // the other browser: nothing of this page's memory
    ctrlK();
    await waitFor(() => expect(pressed(/^Library and my thoughts$/)).toBe("true"));
  });
  it("a scope chosen without typing anything is kept too (a slot with only s)", async () => {
    await boot();
    ctrlK();
    pickScope(/^Library and my thoughts$/);
    await settle();
    expect(server.current.stored("ctrl_k")).toEqual({ slots: { general: { q: "", recent: [], s: "library+mine" } } });
    expect(server.current.puts("ctrl_k").length).toBe(1);
  });
  it("the locked document has its own scope; the general slot's does not leak into it, nor the reverse", async () => {
    await boot({ lock: true });
    ctrlK();
    expect(pressed(/^Here:/)).toBe("true"); // the default with a document locked
    pickScope(/^Whole library$/);
    await settle();
    expect(server.current.stored("ctrl_k")).toEqual({ slots: { [CPU]: { q: "", recent: [], s: "library" } } });
    await reload({ lock: true });
    ctrlK();
    await waitFor(() => expect(pressed(/^Whole library$/)).toBe("true"));
    // no document locked: the general slot never held a scope, so today's default
    await reload();
    ctrlK();
    await waitFor(() => expect(screen.getByTestId("search-for").textContent).toBe("No document is locked"));
    await rest(50);
    expect(pressed(/^Whole library$/)).toBe("true");
    expect(pressed(/^Library and my thoughts$/)).toBe("false");
  });
  it("a value kept before this change (no s) still reads and opens on today's default", async () => {
    await boot();
    server.current.mine().set(keptKey("ctrl_k"), { version: 3, value: { slots: { general: { q: "THOUGHT-ALICE", recent: ["THOUGHT-ALICE"] } } } });
    await reload();
    ctrlK();
    await waitFor(() => expect(input().value).toBe("THOUGHT-ALICE"));
    expect(pressed(/^Whole library$/)).toBe("true");
  });
  it("a scope word the page does not know (another build wrote it) is ignored, the default stands", async () => {
    await boot({ lock: true });
    server.current.mine().set(keptKey("ctrl_k"), { version: 2, value: { slots: { [CPU]: { q: "", recent: [], s: "everything" } } } });
    await reload({ lock: true });
    ctrlK();
    await rest(50);
    expect(pressed(/^Here:/)).toBe("true");
  });
  it("a kept 'document' scope with no document locked falls to the whole library (the chip is not there)", async () => {
    await boot();
    server.current.mine().set(keptKey("ctrl_k"), { version: 2, value: { slots: { general: { q: "", recent: [], s: "document" } } } });
    await reload();
    ctrlK();
    await rest(50);
    expect(pressed(/^Whole library$/)).toBe("true");
  });
  it("choosing the scope again changes it; the query and the recent chips stay as they were", async () => {
    await boot();
    ctrlK();
    await keepQuery("THOUGHT-ALICE");
    pickScope(/^Library and my thoughts$/);
    await settle();
    pickScope(/^Whole library$/);
    await settle();
    expect(server.current.stored("ctrl_k")).toEqual({ slots: { general: { q: "THOUGHT-ALICE", recent: ["THOUGHT-ALICE"], s: "library" } } });
  });
});

describe("two identities: the scope is the person's own", () => {
  it("alice's scope never opens bob's overlay; bob's default is unchanged and nothing is written for bob", async () => {
    await boot();
    ctrlK();
    pickScope(/^Library and my thoughts$/);
    await keepQuery("THOUGHT-ALICE");
    await settle();
    fireEvent.keyDown(document.body, { key: "Escape" });
    who = "bob";
    server.current.as("bob");
    act(() => { resetState(); }); // bob signs in on the same page: no reload
    await rest(100);
    ctrlK();
    await rest(100);
    expect(pressed(/^Whole library$/)).toBe("true");
    expect(pressed(/^Library and my thoughts$/)).toBe("false");
    expect(input().value).toBe("");
    expect(server.current.stored("ctrl_k", "bob")).toBeUndefined();
    expect(server.current.seen.filter((r) => r.who === "bob" && r.method === "PUT")).toEqual([]);
    expect(server.current.stored("ctrl_k", "alice")!.slots.general.s).toBe("library+mine");
  });
  it("the server holds only q, recent and s for a slot; no result, no count", async () => {
    await boot({ lock: true });
    ctrlK();
    pickScope(/^Library and my thoughts$/);
    await keepQuery("THOUGHT-ALICE");
    await waitFor(() => expect(keys().length).toBe(1));
    expect(server.current.stored("ctrl_k")).toEqual({ slots: { [CPU]: { q: "THOUGHT-ALICE", recent: ["THOUGHT-ALICE"], s: "library+mine" } } });
  });
});

describe("the write is guarded by the person (stateEpoch and subject), before each write", () => {
  async function gated() {
    const orig = server.current.fetcher;
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    let blocked = 0;
    setFetcher(async (url, init) => {
      const r = await orig(url, init); // the server has it, as alice
      if (init?.method === "PUT" && blocked++ === 0) await gate; // ... the answer is held: the first write is in flight
      return r;
    });
    return release;
  }
  const hookBoot = async () => {
    cleanup(); resetState(); resetKept(); setKeptActAs(false);
    server.current = fakeServer(); server.current.as("alice");
    setFetcher(server.current.fetcher);
    syncKeptSubject("u-alice");
    await act(async () => { await loadKept(); });
  };
  it("a scope queued behind a write in flight, the person changing meanwhile (resetState): the queued write never goes, nothing reaches bob", async () => {
    await hookBoot();
    const release = await gated();
    const first = keepScope("ctrl_k", "general", "library");
    const second = keepScope("ctrl_k", "general", "library+mine"); // queued behind the first
    await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
    server.current.as("bob");
    act(() => { resetState(); });
    await act(async () => { release(); await first; await second; });
    await settle();
    expect(server.current.seen.filter((r) => r.method === "PUT").map((r) => r.who)).toEqual(["alice"]);
    // the write in flight carries what the page held when it started (the second choice has already replaced the first, as with queries)
    expect(server.current.stored("ctrl_k", "alice")!.slots.general.s).toMatch(/^library/);
    expect(server.current.stored("ctrl_k", "bob")).toBeUndefined();
    expect(keptScopeOf("ctrl_k", "general")).toBeNull();
  });
  it("the subject changes WITHOUT resetState (a screen's own subject guard): the queued write never goes either", async () => {
    await hookBoot();
    const release = await gated();
    const first = keepScope("ctrl_k", "general", "library");
    const second = keepScope("ctrl_k", "general", "library+mine");
    await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
    server.current.as("bob");
    syncKeptSubject("u-bob"); // no resetState: only the subject moved
    await act(async () => { release(); await first; await second; });
    await settle();
    expect(server.current.seen.filter((r) => r.method === "PUT").map((r) => r.who)).toEqual(["alice"]);
    expect(server.current.stored("ctrl_k", "bob")).toBeUndefined();
    expect(keptScopeOf("ctrl_k", "general")).toBeNull();
  });
  it("a write refused as stale reads the account again, then the person is re-checked before the second write", async () => {
    await hookBoot();
    server.current.mine("alice").set(keptKey("ctrl_k"), { version: 4, value: { slots: {} } }); // the page's version 0 is stale
    const orig = server.current.fetcher;
    let moved = false;
    setFetcher(async (url, init) => {
      const r = await orig(url, init);
      if (!moved && init?.method === "GET" && url === "/workbench/settings" && server.current.puts("ctrl_k").length === 1) { moved = true; server.current.as("bob"); syncKeptSubject("u-bob"); }
      return r;
    });
    await keepScope("ctrl_k", "general", "library");
    await settle();
    expect(server.current.seen.filter((r) => r.method === "PUT").map((r) => r.who)).toEqual(["alice"]); // the first (refused) one only
    expect(server.current.stored("ctrl_k", "bob")).toBeUndefined();
  });
  it("a scope word that is not one of the three is never sent", async () => {
    await hookBoot();
    // @ts-expect-error the type refuses it; the runtime must as well
    expect(await keepScope("ctrl_k", "general", "everything")).toBe(false);
    expect(server.current.puts("ctrl_k")).toEqual([]);
  });
});

describe("the page itself", () => {
  it("nothing is kept in the browser but workbench.theme, whatever scope was chosen", async () => {
    await boot({ lock: true });
    window.localStorage.setItem("workbench.theme", "light");
    ctrlK();
    pickScope(/^Library and my thoughts$/);
    await settle();
    fireEvent.keyDown(document.body, { key: "Escape" });
    ctrlK();
    expect(Object.keys(window.localStorage)).toEqual(["workbench.theme"]);
    expect(Object.keys(window.sessionStorage)).toEqual([]);
    expect(document.cookie).toBe("");
  });
  it("no <select>, <datalist> or list= input in the overlay when it opens on a kept scope", async () => {
    await boot({ lock: true });
    server.current.mine().set(keptKey("ctrl_k"), { version: 1, value: { slots: { [CPU]: { q: "", recent: [], s: "library+mine" } } } });
    await reload({ lock: true });
    ctrlK();
    await waitFor(() => expect(pressed(/^Library and my thoughts$/)).toBe("true"));
    expect(dialog().querySelectorAll("select, datalist, input[list]")).toHaveLength(0);
  });
});
