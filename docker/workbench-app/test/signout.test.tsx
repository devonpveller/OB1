// rwr-signout-button: a Sign out control in the shell. With library.clear_on_signout on, it clears Recently viewed on the server FIRST
// (the versioned DELETE of library.recent, while the session still exists), bounded, and only then sends the browser to the logout address
// /auth/me returned. A failed clear still signs the person out and says so in one plain sentence. Every write after an await is guarded by
// the epoch and the person captured at the click. The back end is the shared fake of the real routes (e2e/library-fake.mjs).
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, act } from "@testing-library/react";
import { App } from "../src/App";
import { setFetcher } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { titles } from "../src/lib/recent";
import { safeLogoutUrl, setSignOutNavigator, setSignOutTuning } from "../src/lib/signout";
import { createFake, PEOPLE } from "../e2e/docs-fake.mjs";
import { createLibraryFake, SRC, CLAIM_SHARED } from "../e2e/library-fake.mjs";
import { createSavedFake } from "../e2e/saved-fake.mjs";

type Person = "alice" | "bob";
const LOGOUT = "https://auth.lab.test/outpost.goauthentik.io/sign_out";
const docs = createFake();
const lib = createLibraryFake({ docs });
const saved = createSavedFake();
let who: Person;
let logoutUrl: string | null;
let deleteMode: "ok" | "500" | "hang";
let gate: Promise<void> | null = null; // holds alice's settings read (the clear's own read) in flight
let seen: { method: string; url: string; body: any; who: Person }[];
const HOSTILE = "relation library_secret does not exist (db-internal-9f3a)";

function wire() {
  setFetcher(async (url, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    seen.push({ method, url, body, who });
    const j = (status: number, b: unknown) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
    const p = url.split("?")[0];
    const me = PEOPLE[who];
    if (gate && method === "GET" && p === "/workbench/settings" && who === "alice") { const g = gate; gate = null; await g; }
    if (method === "DELETE" && p.includes("library.recent")) {
      if (deleteMode === "500") return j(500, { error: HOSTILE });
      if (deleteMode === "hang") return new Promise<Response>(() => {});
    }
    if (p === "/workbench/workspace/whoami") return j(200, { subject_sub: me.sub, actor_sub: me.sub, name: me.name });
    if (p === "/workbench/auth/me") return j(200, { mode: "forward-auth", signed_in: true, kind: "user", subject_sub: me.sub, name: me.name, logout: logoutUrl });
    if (p === "/workbench/contract/sessions") return j(200, { sessions: [] });
    if (p === "/workbench/intake/jobs") return j(200, { jobs: [] });
    if (p === "/workbench/contract/cleanup/sources") return j(200, { sources: [], total: 0 });
    if (p === "/workbench/contract/cleanup/reopen-candidates") return j(200, { candidates: [] });
    const r = lib.handle(who, method, url, body) ?? saved.handle(me, method, url, body) ?? docs.handle(who, method, url, body);
    if (!r) return j(404, { error: `no fake for ${method} ${url}` });
    return j(r.status, r.body);
  });
}
const planted = [{ kind: "source", id: SRC(1) }, { kind: "source", id: SRC(2), locked: true }, { kind: "claim", id: CLAIM_SHARED }];
const chips = () => Array.from(document.querySelectorAll<HTMLElement>('[data-testid="chip"]'));
const stored = (p: Person = "alice") => (lib.account(p)["library.recent"]?.value ?? []) as unknown[];
const btn = () => screen.queryByRole("button", { name: "Sign out" });
async function boot(opts: { clear?: boolean; chips?: boolean } = {}) {
  cleanup(); resetState(); titles.clear();
  lib.reset(); docs.reset(); saved.reset(); who = "alice"; seen = []; logoutUrl = LOGOUT; deleteMode = "ok"; gate = null;
  lib.plantAccount("alice", "library.recent", planted);
  lib.plantAccount("bob", "library.recent", [{ kind: "source", id: SRC(3) }]);
  if (opts.clear) { lib.plantAccount("alice", "library.clear_on_signout", true); lib.plantAccount("bob", "library.clear_on_signout", true); } // bob asked for it too: a write under his name would be a real one
  window.history.pushState({}, "", "/library");
  wire();
  render(<App />);
  await waitFor(() => expect(screen.getByTestId("strip").getAttribute("data-ready")).toBe("true"));
  await waitFor(() => expect(chips()).toHaveLength(3));
}
beforeEach(() => {
  setSignOutNavigator((u) => { seen.push({ method: "NAV", url: u, body: undefined, who }); });
  setSignOutTuning({ boundMs: 300, noticeMs: 20 });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });
const press = () => fireEvent.click(btn()!);
const navs = () => seen.filter((r) => r.method === "NAV");
const deletes = () => seen.filter((r) => r.method === "DELETE" && r.url.includes("library.recent"));
// every write to the account (settings): the library page's own read-by-POST of source states is not one
const writes = () => seen.filter((r) => ["PUT", "POST", "DELETE", "PATCH"].includes(r.method) && !r.url.startsWith("/workbench/contract/source-states"));

describe("the control", () => {
  it("is a button named Sign out, reachable by keyboard, in the top bar", async () => {
    await boot();
    const b = btn() as HTMLButtonElement;
    expect(b).toBeTruthy();
    expect(b.tabIndex).toBeGreaterThanOrEqual(0);
    expect(b.disabled).toBe(false);
    expect(screen.getByTestId("topbar").contains(b)).toBe(true);
  });
  it("is not there when the server gives no logout address (sign-in off) or a script address", async () => {
    await boot(); logoutUrl = null;
    cleanup(); resetState(); window.history.pushState({}, "", "/library"); render(<App />);
    await waitFor(() => expect(screen.getByTestId("avatar")).toBeTruthy());
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(btn()).toBeNull();
    logoutUrl = "javascript:alert(1)";
    cleanup(); resetState(); window.history.pushState({}, "", "/library"); render(<App />);
    await waitFor(() => expect(screen.getByTestId("avatar")).toBeTruthy());
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(btn()).toBeNull();
  });
  it("holds nothing new in the page title or the browser storage", async () => {
    await boot({ clear: true });
    press();
    await waitFor(() => expect(navs()).toHaveLength(1));
    expect(document.title).toBe("Library - Research workbench");
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
  });
});

describe("clear_on_signout ON", () => {
  it("sends the clear BEFORE the browser is sent to the logout address; the server list is empty after", async () => {
    await boot({ clear: true });
    press();
    await waitFor(() => expect(navs()).toHaveLength(1));
    const iDel = seen.findIndex((r) => r.method === "DELETE" && r.url.includes("library.recent") && /version=\d+/.test(r.url));
    const iNav = seen.findIndex((r) => r.method === "NAV");
    expect(iDel).toBeGreaterThanOrEqual(0);
    expect(iDel).toBeLessThan(iNav);
    expect(seen[iNav].url).toBe(LOGOUT);
    expect(lib.account("alice")["library.recent"]).toBeUndefined();
    expect(stored("bob")).toHaveLength(1);
  });
  it("a refused clear (hostile 500 body): still signed out, one plain sentence, no server text on the page", async () => {
    await boot({ clear: true });
    deleteMode = "500";
    press();
    await waitFor(() => expect(navs()).toHaveLength(1));
    expect(navs()[0].url).toBe(LOGOUT);
    expect(screen.getByTestId("toasts").textContent).toContain("Your Recently viewed list could not be cleared");
    expect(document.body.textContent).not.toContain("library_secret");
    expect(document.body.textContent).not.toContain("db-internal");
    expect(stored("alice")).toHaveLength(3);
  });
  it("a clear that hangs past its bound: still sent to the logout address, with the sentence", async () => {
    await boot({ clear: true });
    deleteMode = "hang";
    press();
    await waitFor(() => expect(navs()).toHaveLength(1), { timeout: 2000 });
    expect(deletes()).toHaveLength(1);
    expect(screen.getByTestId("toasts").textContent).toContain("could not be cleared");
  });
  it("a second press while it works sends nothing more", async () => {
    await boot({ clear: true });
    press(); press();
    await waitFor(() => expect(navs()).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 80));
    expect(deletes()).toHaveLength(1);
    expect(navs()).toHaveLength(1);
  });
});

describe("clear_on_signout OFF", () => {
  it("sends no clear and keeps the list; goes to the logout address", async () => {
    await boot();
    press();
    await waitFor(() => expect(navs()).toHaveLength(1));
    expect(writes()).toEqual([]);
    expect(stored("alice")).toHaveLength(3);
  });
});

describe("two identities (the person guard)", () => {
  it("the shell switches to bob while the clear's read is in flight: nothing is written, nobody is sent to log out", async () => {
    await boot({ clear: true });
    let release!: () => void; gate = new Promise<void>((r) => { release = r; });
    press();
    await waitFor(() => expect(seen.filter((r) => r.method === "GET" && r.url.startsWith("/workbench/settings") && r.who === "alice").length).toBeGreaterThan(0));
    const mark = seen.length;
    who = "bob";
    act(() => resetState()); // the shell's own reset when it sees a different person
    release();
    await new Promise((r) => setTimeout(r, 150));
    expect(writes().filter((r) => seen.indexOf(r) >= mark)).toEqual([]);
    expect(navs()).toEqual([]);
    expect(stored("bob")).toHaveLength(1);
    expect(stored("alice")).toHaveLength(3);
  });
  it("the state was reset but nobody changed (epoch only): the clear is not sent on the stale copy", async () => {
    await boot({ clear: true });
    let release!: () => void; gate = new Promise<void>((r) => { release = r; });
    press();
    await waitFor(() => expect(seen.filter((r) => r.method === "GET" && r.url.startsWith("/workbench/settings")).length).toBeGreaterThan(1));
    act(() => resetState());
    release();
    await new Promise((r) => setTimeout(r, 150));
    expect(deletes()).toEqual([]);
    expect(navs()).toEqual([]);
  });
  it("the server's person is bob while the page still shows alice (no reset happened): no write under bob's name, no logout for bob", async () => {
    await boot({ clear: true });
    who = "bob"; // the page has not noticed yet
    press();
    await new Promise((r) => setTimeout(r, 200));
    expect(writes().filter((r) => r.who === "bob")).toEqual([]);
    expect(navs()).toEqual([]);
    expect(stored("bob")).toHaveLength(1);
    expect(screen.getByTestId("toasts").textContent).toMatch(/signed in changed/);
  });
});

describe("the logout address is judged the way a browser reads it", () => {
  const O = "http://app.lab.test:8080";
  it("accepts a path on this site and an https address", () => {
    expect(safeLogoutUrl("/outpost/sign_out", O)).toBe("/outpost/sign_out");
    expect(safeLogoutUrl("https://auth.lab.test/sign_out", O)).toBe("https://auth.lab.test/sign_out");
  });
  it.each([
    ["//evil", "//evil"], ["slash backslash", "/\u005cevil"], ["slash TAB slash", "/\t/evil"], ["slash CR slash", "/\r/evil"], ["slash LF slash", "/\n/evil"],
    ["///evil", "///evil"], ["slash space slash", "/ /evil"], ["javascript:", "javascript:alert(1)"], ["java TAB script", "java\tscript:alert(1)"],
    ["data:", "data:text/html,x"], ["http elsewhere", "http://evil/"], ["file:", "file:///etc/passwd"], ["empty", ""], ["blank", "  "],
    ["https:// alone", "https://"], ["slash NEL slash", "/\u0085/evil"], ["backslash path", "\u005c\u005cevil"],
  ])("refuses %s", (_n, v) => { expect(safeLogoutUrl(v, O)).toBeNull(); });
  it("refuses what is not text", () => { expect(safeLogoutUrl(null, O)).toBeNull(); expect(safeLogoutUrl(5 as unknown, O)).toBeNull(); });
  it("the control is not shown for a hostile address the server returned", async () => {
    await boot(); logoutUrl = "/\u005cevil";
    cleanup(); resetState(); window.history.pushState({}, "", "/library"); render(<App />);
    await waitFor(() => expect(screen.getByTestId("avatar")).toBeTruthy());
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(btn()).toBeNull();
  });
});
