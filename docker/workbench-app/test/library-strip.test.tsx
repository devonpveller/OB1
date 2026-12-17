// The Recently viewed strip as the canvas draws it (rwr-lib-strip-pin): ONE slim row (chips with a pin and an x, the count, ONE menu),
// 'Pin' as the word for keeping a chip, and the person's two settings working: library.recent_size (5, 8, 10, 15; default 8) limits
// the strip at the next open, library.clear_on_signout clears it on sign-out. The back end is the shared fake of the real routes
// (e2e/library-fake.mjs: GET /settings sends each key's `default`, library.recent_size accepts only its four options).
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within, act } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { App } from "../src/App";
import { setFetcher } from "../src/lib/api";
import { navigate } from "../src/lib/router";
import { resetState, getRecent, getStripSize } from "../src/lib/state";
import { titles } from "../src/lib/recent";
import { createFake, PEOPLE } from "../e2e/docs-fake.mjs";
import { createLibraryFake, SRC, CLAIM_SHARED } from "../e2e/library-fake.mjs";
import { createSavedFake } from "../e2e/saved-fake.mjs";

type Person = "alice" | "bob";
const docs = createFake();
const lib = createLibraryFake({ docs });
const saved = createSavedFake();
let who: Person;
let signedOut = false;
let gate: Promise<void> | null = null; // holds alice's settings read in flight (a person change while a read is out)
let gateHits = 0;
let holdSave: Promise<void> | null = null; // holds alice's first Save-all request in flight
let deleteStatus = 200; // the status the fake answers a DELETE of library.recent with (401: the session is already gone)
let seen: { method: string; url: string; body: any; who: Person }[];

function wire() {
  setFetcher(async (url, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    seen.push({ method, url, body, who });
    const j = (status: number, b: unknown) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
    const p = url.split("?")[0];
    const me = PEOPLE[who];
    if (gate && method === "GET" && p === "/workbench/settings" && who === "alice") { gateHits++; await gate; }
    if (holdSave && method === "POST" && p === "/workbench/contract/saved" && who === "alice") { const h = holdSave; holdSave = null; await h; }
    if (deleteStatus !== 200 && method === "DELETE" && p.includes("library.recent")) return j(deleteStatus, { error: "sign in" });
    if (p === "/workbench/workspace/whoami") return signedOut ? j(401, { error: "sign in" }) : j(200, { subject_sub: me.sub, actor_sub: me.sub, name: me.name });
    if (p === "/workbench/auth/me") return j(200, { mode: "forward-auth", signed_in: !signedOut, kind: signedOut ? "anonymous" : "user", subject_sub: signedOut ? null : me.sub, name: me.name });
    if (p === "/workbench/contract/sessions") return j(200, { sessions: [] });
    if (p === "/workbench/intake/jobs") return j(200, { jobs: [] });
    if (p === "/workbench/contract/cleanup/sources") return j(200, { sources: [], total: 0 });
    if (p === "/workbench/contract/cleanup/reopen-candidates") return j(200, { candidates: [] });
    const r = lib.handle(who, method, url, body) ?? saved.handle(me, method, url, body) ?? docs.handle(who, method, url, body);
    if (!r) return j(404, { error: `no fake for ${method} ${url}` });
    return j(r.status, r.body);
  });
}
async function boot(path = "/library", plant?: () => void) {
  cleanup(); resetState(); titles.clear();
  lib.reset(); docs.reset(); saved.reset(); who = "alice"; signedOut = false; seen = [];
  plant?.();
  window.history.pushState({}, "", path);
  wire();
  render(<App />);
  await ready();
}
const ready = () => waitFor(() => expect(screen.getByTestId("strip").getAttribute("data-ready")).toBe("true"));
const chips = () => Array.from(document.querySelectorAll<HTMLElement>('[data-testid="chip"]'));
const keys = () => chips().map((c) => c.getAttribute("data-key"));
const chip = (key: string) => chips().find((c) => c.getAttribute("data-key") === key)!;
const k = (n: number) => `source:${SRC(n)}`;
const stored = (p: Person = "alice") => (lib.account(p)["library.recent"]?.value ?? []) as { kind: string; id: string; locked?: boolean }[];
const open = async (n: number) => {
  act(() => navigate(`/library?source=${SRC(n)}`));
  await waitFor(() => expect(keys()).toContain(k(n)));
  await waitFor(() => expect(stored(who).map((x) => x.id)).toContain(SRC(n)));
};
const mb = (id: string) => { if (!screen.queryByTestId("strip-menu-panel")) fireEvent.click(screen.getByTestId("strip-menu")); return screen.getByTestId(id); };
const unpinned = () => chips().filter((c) => c.getAttribute("data-pinned") !== "true");

beforeEach(() => { vi.useRealTimers(); gate = null; gateHits = 0; deleteStatus = 200; });
afterEach(() => { cleanup(); });

describe("the strip is one slim row with one menu", () => {
  it("the row holds the chips, the count and ONE menu button; Add all, Save all, the closes and Unpin all are NOT always visible", async () => {
    await boot("/library/for-document", () => lib.plantAccount("alice", "library.recent", [{ kind: "source", id: SRC(1) }, { kind: "source", id: SRC(2) }])); // V8 integration: Discover is built (rwr-lib-discover); For my document is built (rwr-lib-fordoc) and with no locked document shows its lock prompt
    await waitFor(() => expect(chips()).toHaveLength(2));
    const strip = screen.getByTestId("strip");
    for (const id of ["add-all", "save-all", "close-all", "unpin-all", "act-close-left", "act-close-right", "act-close-others"]) expect(screen.queryByTestId(id)).toBeNull();
    // everything pressable in the strip: a pin and an x on each chip, and the one menu button
    const pressable = Array.from(strip.querySelectorAll("button")).map((b) => b.getAttribute("data-testid"));
    expect(pressable.sort()).toEqual(["chip-close", "chip-close", "chip-pin", "chip-pin", "strip-menu"]);
    expect(screen.getAllByTestId("strip-menu")).toHaveLength(1);
    // R1: the controls sit BESIDE the chips (the same row), and the strip sits ABOVE the tab's content
    const row = screen.getByTestId("strip-menu").parentElement!;
    expect(row.contains(chips()[0])).toBe(true);
    expect(row.contains(screen.getByTestId("strip-count"))).toBe(true);
    expect(strip.compareDocumentPosition(await screen.findByTestId("fd-lock")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
  it("the menu holds Add all / Save all / Close left / Close right / Close others / Close all / Unpin all, and Escape closes it", async () => {
    await boot();
    fireEvent.click(screen.getByTestId("strip-menu"));
    const panel = screen.getByTestId("strip-menu-panel");
    expect(Array.from(panel.querySelectorAll("button")).map((b) => b.getAttribute("data-testid"))).toEqual(
      ["add-all", "save-all", "act-close-left", "act-close-right", "act-close-others", "close-all", "unpin-all"]);
    expect(panel.textContent).toMatch(/Save all for reading/);
    expect(panel.textContent).toMatch(/Close all \(pinned ones stay\)/);
    expect(screen.getByTestId("strip-menu").getAttribute("aria-expanded")).toBe("true");
    fireEvent.keyDown(panel, { key: "Escape" });
    expect(screen.queryByTestId("strip-menu-panel")).toBeNull();
    expect(document.activeElement).toBe(screen.getByTestId("strip-menu"));
  });
  it("a menu item closes the menu; Add all with no locked document still asks which document", async () => {
    await boot("/library", () => lib.plantAccount("alice", "library.recent", [{ kind: "source", id: SRC(1) }]));
    await waitFor(() => expect((mb("add-all") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(mb("add-all"));
    expect(screen.queryByTestId("strip-menu-panel")).toBeNull();
    await screen.findByTestId("picker");
    expect(seen.filter((r) => r.url.includes("pending-refs") && r.method === "POST")).toEqual([]);
  });
  it("no native <select> or <datalist> in the strip or its menu (R2)", async () => {
    await boot("/library", () => lib.plantAccount("alice", "library.recent", [{ kind: "source", id: SRC(1) }]));
    await waitFor(() => expect(chips()).toHaveLength(1));
    mb("add-all");
    expect(document.querySelectorAll("select, datalist")).toHaveLength(0);
    const src = readFileSync("src/screens/library/Library.tsx", "utf8");
    expect(src).not.toMatch(/<select|<datalist/);
  });
  it("shows the count as N of SIZE and how many are pinned", async () => {
    await boot();
    await open(1); await open(2);
    expect(screen.getByTestId("strip-count").textContent).toBe("2 of 8 · 0 pinned");
    fireEvent.click(within(chip(k(1))).getByTestId("chip-pin"));
    await waitFor(() => expect(screen.getByTestId("strip-count").textContent).toBe("1 of 8 · 1 pinned"));
  });
});

describe("'Pin' is the word for keeping a chip; 'Lock' is left to documents", () => {
  it("a chip, its buttons, its tooltips and the count carry no 'lock' wording, pinned or not", async () => {
    await boot("/library", () => lib.plantAccount("alice", "library.recent", [{ kind: "source", id: SRC(1), locked: true }, { kind: "source", id: SRC(2) }]));
    await waitFor(() => expect(chips()).toHaveLength(2));
    const words = [...chips(), screen.getByTestId("strip-count"), screen.getByTestId("strip-menu")].flatMap((e) =>
      [e.textContent, ...Array.from(e.querySelectorAll("*")).flatMap((c) => [c.getAttribute("aria-label"), c.getAttribute("title")]), e.getAttribute("aria-label"), e.getAttribute("title")]);
    expect(words.filter((w) => w && /lock/i.test(w))).toEqual([]);
    expect(within(chip(k(1))).getByTestId("chip-pin").getAttribute("aria-label")).toMatch(/^Unpin /);
    expect(within(chip(k(2))).getByTestId("chip-pin").getAttribute("aria-label")).toMatch(/^Pin /);
    expect(within(chip(k(1))).getByTestId("chip-pin").getAttribute("aria-pressed")).toBe("true");
    // the menu says Unpin all and Pin, and still says a DOCUMENT is locked
    mb("unpin-all");
    expect(screen.getByTestId("strip-menu-panel").textContent).toMatch(/Unpin all/);
    expect(screen.getByTestId("strip-menu-panel").textContent).not.toMatch(/Lock this chip|Unlock/);
    // the built strings of the strip (the screen's source) hold no chip-lock wording either
    const src = readFileSync("src/screens/library/Library.tsx", "utf8");
    for (const bad of ["Lock this chip", "Unlock this chip", "locked chips", "Locked chips", "Unlock one", "act-lock", "chip-lock"]) expect(src).not.toContain(bad);
  });
  it("pinning stores {kind, id, locked: true} (the registry's field), unpinning drops the key; Unpin all drops every pin and keeps the chips", async () => {
    await boot();
    await open(1); await open(2); await open(3);
    fireEvent.click(within(chip(k(1))).getByTestId("chip-pin"));
    fireEvent.click(within(chip(k(2))).getByTestId("chip-pin"));
    await waitFor(() => expect(stored().filter((x) => x.locked)).toHaveLength(2));
    expect(chip(k(1)).getAttribute("data-pinned")).toBe("true");
    fireEvent.click(mb("unpin-all"));
    await waitFor(() => expect(stored().filter((x) => x.locked)).toHaveLength(0));
    expect(stored().map((x) => x.id)).toEqual([SRC(3), SRC(2), SRC(1)]);
    expect(chips().every((c) => c.getAttribute("data-pinned") === "false")).toBe(true);
    expect((mb("unpin-all") as HTMLButtonElement).disabled).toBe(true);
  });
  it("a refused pin says 'Unpin one' in the new word", async () => {
    const v = Array.from({ length: 16 }, (_, i) => ({ kind: "topic", id: "t" + i, locked: true }));
    await boot("/library", () => lib.plantAccount("alice", "library.recent", [{ kind: "source", id: SRC(1) }, ...v]));
    await waitFor(() => expect(chips()).toHaveLength(17));
    fireEvent.click(within(chip(k(1))).getByTestId("chip-pin"));
    expect(screen.getByTestId("strip-pin-note").textContent).toMatch(/At most 16 chips can be pinned\. Unpin one first\./);
  });
});

describe("library.recent_size: opening 9 items keeps the last N plus the pinned ones", () => {
  const nine = async () => { for (let n = 1; n <= 9; n++) await open(n); };
  it("with nothing set the server's default (8) applies", async () => {
    await boot();
    await nine();
    expect(unpinned()).toHaveLength(8);
    expect(getStripSize()).toBe(8);
    expect(screen.getByTestId("strip-count").textContent).toBe("8 of 8 · 0 pinned");
  });
  for (const [size, kept] of [[5, 5], [10, 9], [15, 9]] as const) {
    it(`size ${size}: the strip keeps ${kept} of 9 and says ${Math.min(kept, 9)} of ${size}`, async () => {
      await boot("/library", () => lib.plantAccount("alice", "library.recent_size", size));
      await nine();
      expect(unpinned()).toHaveLength(kept);
      expect(stored()).toHaveLength(kept);
      expect(screen.getByTestId("strip-count").textContent).toBe(`${kept} of ${size} · 0 pinned`);
      expect(keys()[0]).toBe(k(9));
    });
  }
  it("pinned chips stay on top of the size: size 5, one pinned, 9 opened = 5 unpinned + 1 pinned", async () => {
    await boot("/library", () => lib.plantAccount("alice", "library.recent_size", 5));
    await open(1);
    fireEvent.click(within(chip(k(1))).getByTestId("chip-pin"));
    await waitFor(() => expect(stored()[0]?.locked).toBe(true));
    for (let n = 2; n <= 10; n++) await open(n);
    expect(unpinned()).toHaveLength(5);
    expect(keys()).toContain(k(1));
    expect(screen.getByTestId("strip-count").textContent).toBe("5 of 5 · 1 pinned");
  });
  it("changing the setting changes the NEXT open (read again then, no reload): 8 -> 5 trims at the next open, 5 -> 15 grows", async () => {
    await boot();
    for (let n = 1; n <= 6; n++) await open(n);
    expect(unpinned()).toHaveLength(6);
    lib.plantAccount("alice", "library.recent_size", 5); // the Settings screen saved a new value, in another tab
    await open(7);
    await waitFor(() => expect(unpinned()).toHaveLength(5));
    expect(keys()).toEqual([7, 6, 5, 4, 3].map(k));
    lib.plantAccount("alice", "library.recent_size", 15);
    for (let n = 8; n <= 12; n++) await open(n);
    expect(unpinned()).toHaveLength(10);
  });
  it("a stored value that is not one of the options (an old 24) is the nearest option, never a different size", async () => {
    await boot("/library", () => lib.plantAccount("alice", "library.recent_size", 24));
    expect(getStripSize()).toBe(15);
    await waitFor(() => expect(screen.getByTestId("strip-count").textContent).toMatch(/of 15/));
  });
  it("the settings are never written by the Library: it only reads them", async () => {
    await boot();
    await nine();
    expect(seen.filter((r) => r.method !== "GET" && /library\.(recent_size|clear_on_signout)/.test(r.url))).toEqual([]);
  });
  it("the size is the person's own: alice's 5 is gone when bob is on the page (no reload) and bob's default 8 applies", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await boot("/library", () => lib.plantAccount("alice", "library.recent_size", 5));
      expect(getStripSize()).toBe(5);
      who = "bob";
      await act(async () => { await vi.advanceTimersByTimeAsync(30500); });
      await waitFor(() => expect(screen.getByTestId("avatar").textContent).toBe("BB"));
      await ready();
      await waitFor(() => expect(getStripSize()).toBe(8));
      for (let n = 1; n <= 7; n++) await open(n);
      expect(stored("bob")).toHaveLength(7);
      expect(stored("alice")).toEqual([]);
    } finally { vi.useRealTimers(); }
  });
});

describe("library.clear_on_signout", () => {
  const signOut = async () => {
    signedOut = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(30500); });
  };
  const planted = [{ kind: "source", id: SRC(1) }, { kind: "source", id: SRC(2), locked: true }, { kind: "claim", id: CLAIM_SHARED }];
  it("ON: when the person signs out their strip leaves the page at once and their list is cleared in the account", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await boot("/library", () => { lib.plantAccount("alice", "library.recent", planted); lib.plantAccount("alice", "library.clear_on_signout", true); });
      await waitFor(() => expect(chips()).toHaveLength(3));
      await signOut();
      await waitFor(() => expect(chips()).toHaveLength(0));
      expect(getRecent()).toEqual([]);
      await waitFor(() => expect(lib.account("alice")["library.recent"]).toBeUndefined());
      expect(seen.some((r) => r.method === "DELETE" && r.url.includes("library.recent"))).toBe(true);
    } finally { vi.useRealTimers(); }
  });
  it("OFF (the default): the strip leaves the page at once (nobody is on it) but the account's list is kept for the next visit", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await boot("/library", () => lib.plantAccount("alice", "library.recent", planted));
      await waitFor(() => expect(chips()).toHaveLength(3));
      await signOut();
      await waitFor(() => expect(chips()).toHaveLength(0));
      expect(seen.some((r) => r.method === "DELETE" || (r.method === "PUT" && r.url.includes("library.recent")))).toBe(false);
      expect(stored()).toHaveLength(3);
      // the person signs in again (no reload): the same list is there
      signedOut = false;
      await act(async () => { await vi.advanceTimersByTimeAsync(30500); });
      await waitFor(() => expect(chips()).toHaveLength(3));
    } finally { vi.useRealTimers(); }
  });
  it("a failed identity read is NOT a sign-out: nothing is cleared", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await boot("/library", () => { lib.plantAccount("alice", "library.recent", planted); lib.plantAccount("alice", "library.clear_on_signout", true); });
      await waitFor(() => expect(chips()).toHaveLength(3));
      const was = seen.length;
      setFetcher(async () => new Response("down", { status: 503 }));
      await act(async () => { await vi.advanceTimersByTimeAsync(30500); });
      wire();
      expect(seen.slice(was).some((r) => r.method === "DELETE")).toBe(false);
      expect(stored()).toHaveLength(3);
    } finally { vi.useRealTimers(); }
  });
});

describe("what the strip keeps, and where", () => {
  it("only identifiers go to the account; no title reaches the page title or the browser's storage", async () => {
    await boot();
    titles.remember("source", SRC(1), "SRC-SHARED Source 1");
    await open(1);
    fireEvent.click(within(chip(k(1))).getByTestId("chip-pin"));
    await waitFor(() => expect(stored()[0]?.locked).toBe(true));
    for (const w of seen.filter((r) => r.method === "PUT")) expect(JSON.stringify(w.body)).not.toMatch(/SRC-SHARED|title/);
    expect(document.title).toBe("Library - Research workbench");
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
  });
  it("the strip is clipped to its own box (nothing in main can be wider than 400 px): the row and the chip list may shrink", () => {
    const css = readFileSync("src/screens/library/library.css", "utf8");
    expect(css).toMatch(/\.library \.trail \{[^}]*min-width: 0/);
    expect(css).toMatch(/\.library \.strip-chips \{[^}]*flex-wrap: wrap[^}]*min-width: 0|\.library \.strip-chips \{[^}]*min-width: 0[^}]*flex-wrap: wrap/);
    expect(css).toMatch(/\.library \.rv-open \{[^}]*min-width: 0/);
    expect(css).toMatch(/\.library \.trail-menu \{[^}]*max-width: 100%/);
  });
});

describe("a person change while the strip's settings read is in flight (the epoch guard in the record-effect)", () => {
  it("alice's read finishes after bob arrived: her open is NOT written into bob's list, bob has no chip and his own size", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await boot("/library", () => lib.plantAccount("alice", "library.recent_size", 5));
      expect(getStripSize()).toBe(5);
      let release!: () => void;
      gate = new Promise<void>((r) => { release = r; });
      act(() => navigate(`/library?source=${SRC(1)}`)); // alice opens an item: the strip re-reads her settings first, and that read is held
      await waitFor(() => expect(gateHits).toBeGreaterThan(0));
      act(() => navigate("/library"));
      who = "bob";
      const before = seen.length;
      await act(async () => { await vi.advanceTimersByTimeAsync(30500); });
      await waitFor(() => expect(screen.getByTestId("avatar").textContent).toBe("BB"));
      await ready();
      release();
      await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
      await new Promise((r) => setTimeout(r, 200));
      expect(chips()).toHaveLength(0);
      expect(stored("bob")).toEqual([]);
      expect(stored("alice")).toEqual([]);
      expect(getStripSize()).toBe(8);
      expect(seen.slice(before).filter((r) => r.method !== "GET" && r.url.includes("library.recent") && r.who === "bob")).toEqual([]);
    } finally { vi.useRealTimers(); }
  });
});

describe("Save all stops at a person change (the epoch guard in saveAll)", () => {
  it("bob arrives while alice's first save is in flight: no further save goes out under bob", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await boot("/library", () => lib.plantAccount("alice", "library.recent", [1, 2, 3].map((n) => ({ kind: "source", id: SRC(n) }))));
      await waitFor(() => expect(chips()).toHaveLength(3));
      let release!: () => void;
      holdSave = new Promise<void>((r) => { release = r; });
      fireEvent.click(mb("save-all"));
      await waitFor(() => expect(seen.some((r) => r.method === "POST" && r.url.includes("/contract/saved"))).toBe(true));
      who = "bob";
      await act(async () => { await vi.advanceTimersByTimeAsync(30500); });
      await waitFor(() => expect(screen.getByTestId("avatar").textContent).toBe("BB"));
      release();
      await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
      await new Promise((r) => setTimeout(r, 200));
      expect(seen.filter((r) => r.method === "POST" && r.url.includes("/contract/saved") && r.who === "bob")).toEqual([]);
      expect(document.body.textContent).not.toMatch(/Saved \d+ for reading/);
    } finally { vi.useRealTimers(); }
  });
});

describe("clear_on_signout when the sign-out write is refused (the session was already gone)", () => {
  const planted = [{ kind: "source", id: SRC(1) }, { kind: "source", id: SRC(2), locked: true }];
  const advance = () => act(async () => { await vi.advanceTimersByTimeAsync(30500); });
  const start = async () => {
    await boot("/library", () => { lib.plantAccount("alice", "library.recent", planted); lib.plantAccount("alice", "library.clear_on_signout", true); });
    await waitFor(() => expect(chips()).toHaveLength(2));
    deleteStatus = 401;
    signedOut = true;
    await advance();
    await waitFor(() => expect(chips()).toHaveLength(0));
    expect(seen.some((r) => r.method === "DELETE" && r.url.includes("library.recent"))).toBe(true); // tried, refused
    expect(stored()).toHaveLength(2); // the server list is still there
  };
  it("the SAME person signing in again on the same page: the kept clear is sent first (versioned) and the stale list is not read back", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await start();
      deleteStatus = 200; signedOut = false;
      const before = seen.length;
      await advance();
      await waitFor(() => expect(lib.account("alice")["library.recent"]).toBeUndefined());
      const after = seen.slice(before);
      const del = after.findIndex((r) => r.method === "DELETE" && r.url.includes("library.recent") && /version=\d+/.test(r.url));
      expect(del).toBeGreaterThanOrEqual(0);
      expect(after[del].who).toBe("alice");
      await new Promise((r) => setTimeout(r, 300));
      expect(chips()).toHaveLength(0);
      expect(getRecent()).toEqual([]);
    } finally { vi.useRealTimers(); }
  });
  it("a DIFFERENT person signing in: nobody's list is cleared, alice's stays for her, bob has his own empty strip", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await start();
      deleteStatus = 200; signedOut = false; who = "bob";
      const before = seen.length;
      await advance();
      await waitFor(() => expect(screen.getByTestId("avatar").textContent).toBe("BB"));
      await new Promise((r) => setTimeout(r, 300));
      expect(seen.slice(before).filter((r) => r.method === "DELETE")).toEqual([]);
      expect(stored("alice")).toHaveLength(2);
      expect(chips()).toHaveLength(0);
      // and when alice comes back later the kept clear is gone with bob's visit: it is not sent for her either
      who = "alice";
      await advance();
      await waitFor(() => expect(chips()).toHaveLength(2));
      expect(stored("alice")).toHaveLength(2);
    } finally { vi.useRealTimers(); }
  });
  it("with the setting OFF nothing is kept: the same person signing in again gets the list back", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await boot("/library", () => lib.plantAccount("alice", "library.recent", planted));
      await waitFor(() => expect(chips()).toHaveLength(2));
      deleteStatus = 401; signedOut = true;
      await advance();
      await waitFor(() => expect(chips()).toHaveLength(0));
      deleteStatus = 200; signedOut = false;
      await advance();
      await waitFor(() => expect(chips()).toHaveLength(2));
      expect(seen.some((r) => r.method === "DELETE")).toBe(false);
    } finally { vi.useRealTimers(); }
  });
});
