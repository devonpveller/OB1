// The Ctrl+K overlay (rwr-search): one describe per acceptance line of the anchor. The back end is the shared fakes of the real routes
// (e2e/library-fake.mjs over e2e/docs-fake.mjs, e2e/saved-fake.mjs, e2e/thoughts-fake.mjs); the e2e stub drives the same ones.
// Planted marks: SRC-SHARED is in every shared source title; alice's documents carry ALPHA, bob's BRAVO; THOUGHT-ALICE / THOUGHT-BOB are in
// each person's own thought; CLAIM-PRIVATE-ALICE-REPORT was drawn from alice's PRIVATE idea report.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { render, screen, fireEvent, cleanup, waitFor, within, act } from "@testing-library/react";
import { App } from "../src/App";
import { setFetcher, clearRequestLog } from "../src/lib/api";
import { navigate } from "../src/lib/router";
import { resetState } from "../src/lib/state";
import { titles } from "../src/lib/recent";
import { createFake, PEOPLE } from "../e2e/docs-fake.mjs";
import { createLibraryFake, SRC, CLAIM_SHARED, CLAIM_PRIVATE_A, PRIVATE_MARKER } from "../e2e/library-fake.mjs";
import { createSavedFake } from "../e2e/saved-fake.mjs";
import { addAllToReferences, saveAllForReading } from "../src/shell/search-data";
import { createThoughtsFake } from "../e2e/thoughts-fake.mjs";

type Person = "alice" | "bob";
const CPU = "documents/k-a/Hardware/cpu.md";
const docs = createFake();
const lib = createLibraryFake({ docs });
const saved = createSavedFake();
const thoughts = createThoughtsFake();
let who: Person;
let seen: { method: string; url: string; body: any; who: Person }[];
let held: { source_id?: string; claim_id?: string }[]; // what the locked document already cites / has waiting
let hubs: string[];                                    // the locked document's topics
let slow = 0;                                          // ms the next shared-library search takes (a scope switch while it is pending)
let failHeld = false;                                  // the read of what the document holds fails
let thoughtsDown = false;                              // the own-thoughts search fails

function wire() {
  setFetcher(async (url, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    seen.push({ method, url, body, who });
    const j = (status: number, b: unknown) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
    const p = url.split("?")[0];
    const me = PEOPLE[who];
    if (p === "/workbench/workspace/whoami") return j(200, { subject_sub: me.sub, actor_sub: me.sub, name: me.name });
    if (p === "/workbench/auth/me") return j(200, { mode: "forward-auth", signed_in: true, kind: "user", subject_sub: me.sub, name: me.name });
    if (p === "/workbench/contract/sessions") return j(200, { sessions: [] });
    if (p === "/workbench/intake/jobs") return j(200, { jobs: [] });
    if (p === "/workbench/contract/cleanup/sources") return j(200, { sources: [], total: 0 });
    if (p === "/workbench/contract/cleanup/reopen-candidates") return j(200, { candidates: [] });
    if (p === "/workbench/contract/documents/coverage") return j(200, { hubs: hubs.map((t) => ({ centre: { slug: "wiki/" + t, title: t }, thin: false, contested: false, sources: 1, why: [], links: [], seeds: [] })), sessions: [] });
    if (p === "/workbench/documents/references") {
      if (failHeld) return j(500, { error: "down" });
      return j(200, { references: held.filter((h) => h.source_id).map((h, i) => ({ origin: "o", seq: i, reference_id: "r" + i, source_id: h.source_id, pinned_revision: 1, scope: "source", title: "t" })) });
    }
    if (p === "/workbench/contract/documents/pending-refs" && method === "GET") {
      const mine = lib.pendingRows().filter((r) => r.owner === me.sub);
      return j(200, { path: CPU, pending_refs: [...held.filter((h) => h.claim_id).map((h, i) => ({ id: "p" + i, source_id: null, claim_id: h.claim_id, section: "", quote: "", added_from: "x", created_at: "" })),
        ...mine.map((r) => ({ id: r.id, source_id: r.source_id, claim_id: r.claim_id, section: "", quote: "", added_from: r.added_from, created_at: r.created_at }))], total: 0 });
    }
    if (p === "/workbench/contract/search" && slow) { const ms = slow; slow = 0; await new Promise((r) => setTimeout(r, ms)); }
    if (thoughtsDown && p === "/workbench/contract/own-thoughts/search") return j(500, { error: "relation thoughts does not exist" });
    const r = thoughts.handle(me, method, url) ?? lib.handle(who, method, url, body) ?? saved.handle(me, method, url, body) ?? docs.handle(who, method, url, body);
    if (!r) return j(404, { error: `no fake for ${method} ${url}` });
    return j(r.status, r.body);
  });
}

async function boot(path = "/", opts: { lock?: boolean; as?: Person } = {}) {
  cleanup(); clearRequestLog(); resetState(); titles.clear();
  lib.reset(); docs.reset(); saved.reset(); thoughts.reset();
  who = opts.as ?? "alice"; seen = []; held = []; hubs = []; slow = 0; failHeld = false; thoughtsDown = false;
  thoughts.plant(PEOPLE.alice.sub, "THOUGHT-ALICE compost tea on the beans\nsecond line");
  thoughts.plant(PEOPLE.bob.sub, "THOUGHT-BOB tomato feed notes");
  if (opts.lock) lib.plantAccount(who, "ui.locked_document", who === "bob" ? "documents/k-b/bravo.md" : CPU);
  window.history.pushState({}, "", path);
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
const search = async (q: string, expectKeys = true) => { ctrlK(); await waitFor(() => dialog()); type(q); if (expectKeys) await waitFor(() => expect(keys().length).toBeGreaterThan(0)); };
const idle = () => waitFor(() => expect(screen.getByTestId("picker-count").textContent).not.toMatch(/Searching/));
const chipOn = (name: RegExp) => within(screen.getByRole("group", { name: "Looking in" })).getByRole("button", { name });
const scopeChip = (name: RegExp) => fireEvent.click(chipOn(name));
const urls = (needle: string) => seen.filter((r) => r.url.includes(needle));
const MENU = ["/", "/research", "/chat", "/documents", "/ideas", "/podcasts", "/cast", "/library", "/imports", "/removals", "/cleanup", "/settings", "/your-data", "/library/saved", "/what-moved-where"];

beforeEach(() => { who = "alice"; seen = []; });
afterEach(() => { cleanup(); });

describe("acceptance 1: opens from every screen and closes back to the same place", () => {
  for (const path of MENU) {
    it(`Ctrl+K over ${path}: opens with focus in the search box; Esc returns focus to what had it and the scroll to where it was`, async () => {
      await boot(path);
      const main = screen.getByTestId("main");
      main.scrollTop = 137;
      const theme = screen.getByTestId("nav-library");
      theme.focus();
      ctrlK();
      await waitFor(() => expect(dialog().getAttribute("aria-modal")).toBe("true"));
      await waitFor(() => expect(document.activeElement).toBe(input()));
      main.scrollTop = 0; // whatever happened behind it while it was open
      fireEvent.keyDown(document.body, { key: "Escape" });
      expect(screen.queryByRole("dialog")).toBeNull();
      await waitFor(() => expect(document.activeElement).toBe(theme));
      expect(main.scrollTop).toBe(137);
    });
  }
  it("Close and the backdrop close it the same way; the top-bar search box opens it", async () => {
    await boot("/documents");
    const main = screen.getByTestId("main");
    main.scrollTop = 55;
    screen.getByTestId("search-box").focus();
    fireEvent.click(screen.getByTestId("search-box"));
    await waitFor(() => expect(dialog()).toBeTruthy());
    fireEvent.click(screen.getByTestId("search-close"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(main.scrollTop).toBe(55);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("search-box")));
    fireEvent.click(screen.getByTestId("search-box"));
    fireEvent.mouseDown(screen.getByTestId("search-overlay-back"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("opening a result goes to that screen and closes the overlay", async () => {
    await boot("/");
    await search("Source 1");
    fireEvent.keyDown(input(), { key: "Enter" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(window.location.pathname + window.location.search).toMatch(/^\/library\?source=/);
  });
});

describe("acceptance 2: the default scope", () => {
  it("is the locked document's topics when a document is locked (its topics shown), else the whole library", async () => {
    await boot("/", { lock: true });
    hubs = ["Workstation hardware", "Cooling"];
    ctrlK();
    await waitFor(() => expect(screen.getByTestId("picker-scope-note").textContent).toMatch(/Topics: Workstation hardware, Cooling/));
    expect(chipOn(/^Here: my document/).getAttribute("aria-pressed")).toBe("true");
    expect(chipOn(/^Whole library/).getAttribute("aria-pressed")).toBe("false");
    expect(chipOn(/^Library and my thoughts/).getAttribute("aria-pressed")).toBe("false");
    await waitFor(() => expect(screen.getByTestId("search-for").textContent).toMatch(/ALPHA Upgrading the CPU/));
    cleanup();
    await boot("/");
    ctrlK();
    expect(chipOn(/^Whole library/).getAttribute("aria-pressed")).toBe("true");
    expect(within(screen.getByRole("group", { name: "Looking in" })).queryAllByRole("button")).toHaveLength(2); // no document scope offered when none is locked
  });
  it("a locked document with no topics says it shows the whole library rather than pretend to narrow", async () => {
    await boot("/", { lock: true });
    ctrlK();
    await waitFor(() => expect(screen.getByTestId("picker-scope-note").textContent).toMatch(/no topics to narrow by yet, so this shows the whole library/));
  });
  it("the topics read for the locked document is one GET", async () => {
    await boot("/", { lock: true });
    ctrlK();
    await waitFor(() => expect(urls("documents/coverage").length).toBe(1));
    expect(urls("documents/coverage")[0].method).toBe("GET");
  });
});

describe("acceptance 3: a thought appears only in 'library and my thoughts', marked private to you", () => {
  it("whole library and the document scope never ask for, show or count a thought; library+mine shows it marked 'private to you'", async () => {
    await boot("/", { lock: true });
    const n0 = urls("contract/search").length;
    await search("THOUGHT-ALICE", false);
    await waitFor(() => expect(urls("contract/search").length).toBeGreaterThan(n0)); // the library search HAS been made (so a thoughts search would have been too)
    await waitFor(() => expect(screen.getByTestId("picker-count").textContent).toBe("0 matches"));
    expect(urls("own-thoughts")).toHaveLength(0);
    expect(keys()).toEqual([]);
    const n1 = urls("contract/search").length;
    scopeChip(/^Whole library/);
    await waitFor(() => expect(urls("contract/search").length).toBeGreaterThan(n1));
    await waitFor(() => expect(screen.getByTestId("picker-count").textContent).toBe("0 matches"));
    expect(urls("own-thoughts")).toHaveLength(0);
    expect(keys()).toEqual([]);
    scopeChip(/^Library and my thoughts/);
    await waitFor(() => expect(keys().some((k) => k.startsWith("thought:"))).toBe(true));
    expect(urls("own-thoughts").length).toBeGreaterThan(0);
    const r = row(keys().find((k) => k.startsWith("thought:"))!);
    await waitFor(() => expect(within(r).getByTestId("private-tag").textContent).toBe("private to you"));
    expect(r.textContent).toMatch(/THOUGHT-ALICE/);
    await waitFor(() => expect(screen.getByTestId("picker-count").textContent).toBe("1 match"));
  });
  it("switching away drops the thought AT ONCE, while the next answer is still on its way (no stale thought in another scope)", async () => {
    await boot("/");
    ctrlK();
    scopeChip(/^Library and my thoughts/);
    type("THOUGHT-ALICE");
    await waitFor(() => expect(keys().some((k) => k.startsWith("thought:"))).toBe(true));
    slow = 400;
    scopeChip(/^Whole library/);
    expect(keys().filter((k) => k.startsWith("thought:"))).toEqual([]); // the previous answer is still held; the thought is not shown
    expect(document.body.textContent).not.toMatch(/THOUGHT-ALICE/);
    scopeChip(/^Library and my thoughts/);
    await waitFor(() => expect(keys().some((k) => k.startsWith("thought:"))).toBe(true));
    scopeChip(/^Whole library/);
    await idle();
    expect(document.body.textContent).not.toMatch(/THOUGHT-ALICE/);
  });
  it("a thought does not open a screen (it stays private): Enter says so and nothing navigates", async () => {
    await boot("/documents");
    ctrlK();
    scopeChip(/^Library and my thoughts/);
    type("THOUGHT-ALICE");
    await waitFor(() => expect(keys().length).toBe(1));
    fireEvent.keyDown(input(), { key: "Enter" });
    await waitFor(() => expect(screen.getByTestId("search-said").textContent).toMatch(/no screen of its own/));
    expect(window.location.pathname).toBe("/documents");
    expect(screen.queryByRole("dialog")).not.toBeNull();
  });
  it("an own-thoughts search that fails says so, never in the server's words, and still shows the library", async () => {
    await boot("/");
    thoughtsDown = true;
    ctrlK();
    scopeChip(/^Library and my thoughts/);
    type("Source 1");
    await waitFor(() => expect(keys().length).toBeGreaterThan(0));
    await waitFor(() => expect(screen.getByTestId("picker-mine-note")).toBeTruthy());
    expect(document.body.textContent).not.toMatch(/relation thoughts/);
  });
});

describe("acceptance 4: the keyboard alone", () => {
  it("arrows move, Space ticks the row arrowed to, Enter opens it, Esc closes: no mouse", async () => {
    await boot("/documents");
    await search("SRC-SHARED Source 1");
    const all = keys();
    expect(all.length).toBeGreaterThan(2);
    const opt = () => document.querySelector("[role=option].act") as HTMLElement;
    await waitFor(() => expect(opt().getAttribute("data-key")).toBe(all[0]));
    fireEvent.keyDown(input(), { key: "ArrowDown" });
    fireEvent.keyDown(input(), { key: "ArrowDown" });
    await waitFor(() => expect(opt().getAttribute("data-key")).toBe(all[2]));
    await waitFor(() => expect(input().getAttribute("aria-activedescendant")).toBe(opt().id));
    fireEvent.keyDown(input(), { key: "ArrowUp" });
    await waitFor(() => expect(opt().getAttribute("data-key")).toBe(all[1]));
    fireEvent.keyDown(input(), { key: " " });
    await waitFor(() => expect(screen.getByTestId("picker-nsel").textContent).toBe("Selected (1)"));
    expect(row(all[1]).getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(input(), { key: " " }); // again: unticks
    await waitFor(() => expect(screen.getByTestId("picker-nsel").textContent).toBe("Selected (0)"));
    fireEvent.keyDown(input(), { key: " " });
    fireEvent.keyDown(input(), { key: "ArrowDown" });
    fireEvent.keyDown(input(), { key: " " });
    await waitFor(() => expect(screen.getByTestId("picker-nsel").textContent).toBe("Selected (2)"));
    fireEvent.keyDown(input(), { key: "Enter" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(window.location.search).toContain("source=");
    // Esc on a fresh overlay
    ctrlK();
    await waitFor(() => expect(dialog()).toBeTruthy());
    fireEvent.keyDown(input(), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("a space typed before any arrow key is just a space in the query (Space ticks only the row the arrows moved to)", async () => {
    await boot("/");
    await search("SRC-SHARED Source 1");
    const before = screen.getByTestId("picker-nsel").textContent;
    expect(fireEvent.keyDown(input(), { key: " " })).toBe(true); // not prevented: the browser types the space
    await waitFor(() => expect(screen.getByTestId("picker-nsel").textContent).toBe(before));
    fireEvent.keyDown(input(), { key: "ArrowDown" });
    expect(fireEvent.keyDown(input(), { key: " " })).toBe(false); // prevented: ticked
    type("SRC-SHARED Source 1 "); // typing again hands Space back to the query
    expect(fireEvent.keyDown(input(), { key: " " })).toBe(true);
  });
  it("Ctrl+Enter adds the ticked ones; Tab stays inside the dialog; no control in it has a positive or negative tab index", async () => {
    await boot("/", { lock: true });
    await search("Source 2");
    fireEvent.keyDown(input(), { key: "ArrowDown" });
    fireEvent.keyDown(input(), { key: " " });
    fireEvent.keyDown(input(), { key: "Enter", ctrlKey: true });
    await waitFor(() => expect(screen.getByTestId("add-said").textContent).toMatch(/Added 1 to ALPHA Upgrading the CPU/));
    (document.activeElement as HTMLElement).blur();
    fireEvent.keyDown(document.body, { key: "Tab" });
    await waitFor(() => expect(dialog().contains(document.activeElement)).toBe(true));
    for (const e of within(dialog()).queryAllByRole("button")) expect(e.getAttribute("tabindex")).toBeNull();
  });
});

describe("acceptance 5: what the locked document already holds is hidden, with a 'show'", () => {
  it("is hidden by default in one line with its count, 'show' reveals it marked, 'hide' hides it again; no document, no such line", async () => {
    await boot("/", { lock: true });
    held = [{ source_id: SRC(1) }, { claim_id: CLAIM_SHARED }];
    ctrlK();
    await waitFor(() => expect(screen.getByTestId("linked-state").textContent).toBe("already in your document: hidden"));
    type("SRC-SHARED Source 1");
    await waitFor(() => expect(keys().length).toBeGreaterThan(0));
    expect(keys()).not.toContain("source:" + SRC(1));
    await waitFor(() => expect(screen.getByTestId("linked-state").textContent).toBe("already in your document: hidden (1)"));
    fireEvent.click(screen.getByTestId("linked-toggle"));
    await waitFor(() => expect(screen.getByTestId("linked-toggle").textContent).toBe("hide"));
    await waitFor(() => expect(keys()).toContain("source:" + SRC(1)));
    await waitFor(() => expect(within(row("source:" + SRC(1))).getByText("already in your document")).toBeTruthy());
    fireEvent.click(screen.getByTestId("linked-toggle"));
    expect(keys()).not.toContain("source:" + SRC(1));
    // a claim waiting in the to-place list is held too
    type("socket takes");
    await waitFor(() => expect(screen.getByTestId("picker-empty")).toBeTruthy());
    fireEvent.click(screen.getByTestId("linked-toggle"));
    await waitFor(() => expect(keys()).toContain("claim:" + CLAIM_SHARED));
    cleanup();
    await boot("/");
    ctrlK();
    expect(screen.queryByTestId("linked-line")).toBeNull();
  });
  it("a read of the document's holdings that fails hides nothing (no guess)", async () => {
    await boot("/", { lock: true });
    held = [{ source_id: SRC(1) }];
    failHeld = true;
    ctrlK();
    type("SRC-SHARED Source 1");
    await waitFor(() => expect(keys()).toContain("source:" + SRC(1)));
    expect(screen.queryByTestId("linked-line")).toBeNull();
  });
});

describe("tick several: Add all to references, Save for reading", () => {
  it("Add all puts every ticked source and claim in the locked document's to-place list (one request each) and then hides what it added", async () => {
    await boot("/", { lock: true });
    await search("Source ");
    const want = keys().filter((k) => k.startsWith("source:")).slice(0, 3);
    for (const k of want) fireEvent.click(row(k));
    await waitFor(() => expect(screen.getByTestId("picker-nsel").textContent).toBe("Selected (3)"));
    await waitFor(() => expect(screen.getByTestId("picker-ok").textContent).toBe("Add all 3 to references"));
    fireEvent.click(screen.getByTestId("picker-ok"));
    await waitFor(() => expect(screen.getByTestId("add-said").textContent).toMatch(/Added 3 to ALPHA Upgrading the CPU's to-place list/));
    const posts = seen.filter((r) => r.method === "POST" && r.url.includes("pending-refs"));
    expect(posts.map((p) => p.body.source_id).sort()).toEqual(want.map((k) => k.slice(7)).sort());
    expect(posts.every((p) => p.body.path === CPU && p.body.added_from === "library")).toBe(true);
    expect(lib.pendingRows().filter((r) => r.owner === PEOPLE.alice.sub)).toHaveLength(3);
    await waitFor(() => expect(screen.getByTestId("picker-nsel").textContent).toBe("Selected (0)"));
    await waitFor(() => expect(keys().length).toBeGreaterThan(0)); // the same query again, after the remount
    expect(keys().some((k) => want.includes(k))).toBe(false); // the same render as the non-empty list just seen: the three added sources are not offered again
    await waitFor(() => expect(screen.getByTestId("linked-state").textContent).toMatch(/hidden \(3\)/));
  });
  it("a document in the tray is named as not added and nothing is sent for it; no lock: a plain note and nothing sent", async () => {
    await boot("/", { lock: true });
    await search("ALPHA");
    const doc = keys().find((k) => k.startsWith("document:"))!;
    fireEvent.click(row(doc));
    fireEvent.click(screen.getByTestId("picker-ok"));
    await waitFor(() => expect(screen.getByTestId("add-notadded").textContent).toMatch(/only a source or a claim can be added to references/));
    expect(seen.filter((r) => r.method === "POST" && r.url.includes("pending-refs"))).toHaveLength(0);
    cleanup();
    await boot("/");
    await search("Source 1");
    fireEvent.click(row(keys()[0]));
    // rwr-search-fid: with no document locked the button is off and says why (Search.dc.html), instead of answering a press
    expect((screen.getByTestId("picker-ok") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("search-nodoc").textContent).toMatch(/Add to references is disabled: lock a document first/);
    expect(seen.filter((r) => r.method === "POST")).toHaveLength(0);
  });
  it("Save for reading saves the ticked sources to the person's own reading list, and nobody else's", async () => {
    await boot("/");
    await search("SRC-SHARED Source 1");
    const src = keys().filter((k) => k.startsWith("source:")).slice(0, 2);
    for (const k of src) fireEvent.click(row(k));
    await waitFor(() => expect(screen.getByTestId("search-save").textContent).toBe("Save 2 for reading"));
    fireEvent.click(screen.getByTestId("search-save"));
    await waitFor(() => expect(screen.getByTestId("search-said").textContent).toMatch(/Saved 2 for reading/));
    const mine = saved.rows().filter((r) => r.owner_sub === PEOPLE.alice.sub);
    expect(mine.map((r) => r.item_id).sort()).toEqual(src.map((k) => k.slice(7)).sort());
    expect(mine.every((r) => r.kind === "reading" && r.item_kind === "source")).toBe(true);
    expect(saved.rows().some((r) => r.owner_sub === PEOPLE.bob.sub)).toBe(false);
  });
  it("Save for reading leaves a document and a thought out of the saves, and says so: one save request for the one source", async () => {
    await boot("/");
    ctrlK();
    scopeChip(/^Library and my thoughts/);
    type("THOUGHT-ALICE");
    await waitFor(() => expect(keys().length).toBe(1));
    fireEvent.click(row(keys()[0])); // the thought
    type("ALPHA");
    await waitFor(() => expect(keys().some((k) => k.startsWith("document:"))).toBe(true));
    fireEvent.click(row(keys().find((k) => k.startsWith("document:"))!)); // a document
    type("SRC-SHARED Source 1");
    await waitFor(() => expect(keys().some((k) => k.startsWith("source:"))).toBe(true));
    fireEvent.click(row(keys().find((k) => k.startsWith("source:"))!));
    await waitFor(() => expect(screen.getByTestId("picker-nsel").textContent).toBe("Selected (3)"));
    fireEvent.click(screen.getByTestId("search-save"));
    await waitFor(() => expect(screen.getByTestId("search-said").textContent).toMatch(/Saved 1 for reading\. 2 are not a source or a claim, so was left out/));
    expect(seen.filter((r) => r.method === "POST" && r.url.includes("contract/saved"))).toHaveLength(1);
    expect(saved.rows().filter((r) => r.owner_sub === PEOPLE.alice.sub)).toHaveLength(1);
  });
  it("Save for reading is disabled with only a thought ticked", async () => {
    await boot("/");
    ctrlK();
    scopeChip(/^Library and my thoughts/);
    type("THOUGHT-ALICE");
    await waitFor(() => expect(keys().length).toBe(1));
    fireEvent.click(row(keys()[0]));
    await waitFor(() => expect((screen.getByTestId("search-save") as HTMLButtonElement).disabled).toBe(true));
  });
  it("results span the person's documents and the shared sources, all through the one picker (kinds listed with counts)", async () => {
    await boot("/");
    await search("ALPHA");
    await waitFor(() => expect(keys().some((k) => k.startsWith("document:"))).toBe(true));
    type("SRC-SHARED");
    await waitFor(() => expect(keys().some((k) => k.startsWith("source:"))).toBe(true));
    const kinds = within(screen.getByRole("group", { name: "Kind" })).getAllByRole("button").map((b) => b.textContent ?? "");
    expect(kinds.some((t) => /^source/i.test(t))).toBe(true); // the artboard writes kind words with a capital
  });
});

describe("acceptance 6: two identities - B never gets, sees or counts A's documents, thoughts or private claims", () => {
  it("A finds their thought, their document and their private-report claim; B searching the very same words gets exactly what a search for nothing gets", async () => {
    await boot("/");
    ctrlK();
    scopeChip(/^Library and my thoughts/);
    type("THOUGHT-ALICE");
    await waitFor(() => expect(keys().length).toBe(1));
    type("ALPHA");
    await waitFor(() => expect(keys().some((k) => k.startsWith("document:"))).toBe(true));
    type(PRIVATE_MARKER);
    await waitFor(() => expect(keys()).toContain("claim:" + CLAIM_PRIVATE_A)); // the owner sees their own private-report claim
    cleanup();
    await boot("/", { as: "bob" });
    for (const words of ["THOUGHT-ALICE", "ALPHA", PRIVATE_MARKER, "compost tea", "owner's own finding"]) {
      ctrlK();
      scopeChip(/^Library and my thoughts/);
      type(words);
      await waitFor(() => expect(urls("own-thoughts").length).toBeGreaterThan(0));
      await idle();
      expect(keys(), words).toEqual([]);
      await waitFor(() => expect(screen.getByTestId("picker-count").textContent, words).toBe("0 matches")); // the count of nothing, not "of N found"
      expect(document.body.textContent).not.toMatch(/THOUGHT-ALICE|ALPHA|compost|CLAIM-PRIVATE/);
      expect(document.querySelector("[data-testid=picker-empty]")).toBeTruthy();
      fireEvent.keyDown(document.body, { key: "Escape" });
      clearRequestLog(); seen = [];
    }
    // B's own thought is B's: found by B, in the library+mine scope only
    ctrlK();
    scopeChip(/^Library and my thoughts/);
    type("THOUGHT-BOB");
    await waitFor(() => expect(keys().length).toBe(1));
    expect(row(keys()[0]).textContent).toMatch(/THOUGHT-BOB/);
  });
  it("B's search never carries A's private-report claim, even on a locked document's scope", async () => {
    await boot("/", { as: "bob", lock: true });
    await search("Source 1");
    expect(document.body.textContent).not.toContain(PRIVATE_MARKER);
    const n = urls("contract/search").length;
    type(PRIVATE_MARKER);
    await waitFor(() => expect(urls("contract/search").length).toBeGreaterThan(n)); // the search for A's words HAS been made
    await waitFor(() => expect(screen.getByTestId("picker-count").textContent).toBe("0 matches"));
    expect(keys()).toEqual([]);
    expect(document.body.textContent).not.toContain("the owner's own finding");
  });
  it("a different person on the page without a reload: the dialog closes and nothing of the first person's is left on the page", async () => {
    await boot("/");
    ctrlK();
    scopeChip(/^Library and my thoughts/);
    type("THOUGHT-ALICE");
    await waitFor(() => expect(keys().length).toBe(1));
    fireEvent.click(row(keys()[0]));
    who = "bob";
    act(() => { resetState(); });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.body.textContent).not.toMatch(/THOUGHT-ALICE/);
    ctrlK();
    await waitFor(() => expect(screen.getByTestId("picker-nsel").textContent).toBe("Selected (0)"));
    await waitFor(() => expect(input().value).toBe(""));
  });
  it("the fake this suite drives matches the real search (a private-report claim is the owner's alone): it fails if the fake returns it to anyone", () => {
    const r = (p: Person) => lib.handle(p, "GET", `/workbench/contract/search?q=${encodeURIComponent(PRIVATE_MARKER)}`)!.body.results.map((x: any) => x.id);
    expect(r("alice")).toEqual([CLAIM_PRIVATE_A]);
    expect(r("bob")).toEqual([]);
  });
});

describe("acceptance 7: retrieval only - no model is called, nothing is stored", () => {
  it("every request an open-search-add session makes is a plain read, or a write to the person's own lists on /workbench: no model, embedding or chat path", async () => {
    await boot("/", { lock: true });
    const mark = seen.length; // the screen's own reads (Home's) are before this; the overlay's are after
    await search("Source 1");
    fireEvent.click(row(keys()[0]));
    fireEvent.click(screen.getByTestId("picker-ok"));
    await waitFor(() => expect(screen.getByTestId("add-said")).toBeTruthy());
    const allowed = [
      /^\/workbench\/contract\/search\?/, /^\/workbench\/contract\/own-thoughts\/search\?/, /^\/workbench\/contract\/documents(\?|\/coverage|\/pending-refs)/,
      /^\/workbench\/documents\/references\?/, /^\/workbench\/contract\/saved/, /^\/workbench\/(workspace|auth|settings|intake|contract\/(sessions|cleanup))/,
    ];
    expect(seen.length).toBeGreaterThan(mark);
    for (const r of seen.slice(mark)) {
      expect(allowed.some((a) => a.test(r.url)), `${r.method} ${r.url}`).toBe(true);
      expect(r.url).not.toMatch(/chat|embed|completion|llm|\/ask|model|rooms/i);
    }
  });
  it("the overlay and its data module import nothing that talks to a model and name no model, key or cloud word", () => {
    for (const f of ["src/shell/SearchOverlay.tsx", "src/shell/search-data.ts"]) {
      const text = readFileSync(f, "utf8");
      for (const m of text.matchAll(/from\s+"([^"]+)"/g)) expect(m[1], `${f} imports ${m[1]}`).not.toMatch(/chat|ask|research-start|llm|model/i);
      expect(text.replace(/\/\/.*$/gm, "")).not.toMatch(/openai|anthropic|embedding|completion|api[_-]?key|\/chat\b|\/ask\b/i);
    }
  });
  it("nothing is written to the browser's storage and the page title never carries a result", async () => {
    await boot("/", { lock: true });
    const title = document.title;
    await search("SRC-SHARED Source 1");
    fireEvent.click(row(keys()[0]));
    scopeChip(/^Library and my thoughts/);
    type("THOUGHT-ALICE");
    await waitFor(() => expect(keys().length).toBe(1));
    await waitFor(() => expect(document.title).toBe(title));
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
    expect(document.cookie).toBe("");
  });
  it("the thoughts route is asked with the query and the limit only (no subject, no owner) and by GET", async () => {
    await boot("/");
    ctrlK();
    scopeChip(/^Library and my thoughts/);
    type("THOUGHT-ALICE");
    await waitFor(() => expect(keys().length).toBe(1));
    expect(urls("own-thoughts").length).toBeGreaterThan(0);
    for (const r of urls("own-thoughts")) {
      expect(r.method).toBe("GET");
      expect(r.body).toBeUndefined();
      expect([...new URL(r.url, "http://x").searchParams.keys()].sort()).toEqual(["limit", "q"]);
    }
  });
});

describe("the fake matches the server on the call Add all makes, and Add all checks the person before each request", () => {
  const post = (p: Person, claim: string) => lib.handle(p, "POST", "/workbench/contract/documents/pending-refs", { path: p === "bob" ? "documents/k-b/bravo.md" : CPU, claim_id: claim, added_from: "library" })!;
  it("another person's private-report claim posted to one's OWN document is 404 'no such claim' (repo/pending_refs.ts claimVisibleTo); the owner's own is accepted; a shared claim is accepted for both", () => {
    expect(post("bob", CLAIM_PRIVATE_A).status).toBe(404);
    expect(post("bob", CLAIM_PRIVATE_A).body.error).toBe("no such claim");
    expect(post("bob", "c3000000-0000-4000-8000-0000000000ee").status).toBe(404); // and exactly as a missing claim
    expect(lib.pendingRows().some((r) => r.claim_id === CLAIM_PRIVATE_A)).toBe(false);
    expect(post("alice", CLAIM_PRIVATE_A).status).toBe(201);
    expect(post("bob", CLAIM_SHARED).status).toBe(201);
  });
  it("addAllToReferences: when the person is not the same any more BEFORE a request, nothing is sent (first check); after a request, nothing more (second check)", async () => {
    await boot("/", { lock: true });
    const items = [SRC(1), SRC(2)].map((id) => ({ kind: "source", id, title: "t", snippet: "", state: null, lifecycle: null, type: null }));
    const n0 = seen.length;
    const none = await addAllToReferences(CPU, items, () => false);
    expect(none.stopped).toBe(true);
    expect(seen.slice(n0).filter((r) => r.method === "POST")).toEqual([]);
    let calls = 0;
    const one = await addAllToReferences(CPU, items, () => ++calls <= 1);
    expect(one.stopped).toBe(true);
    expect(seen.slice(n0).filter((r) => r.method === "POST")).toHaveLength(1);
    const sv = await saveAllForReading(items, () => false);
    expect(sv.stopped).toBe(true);
    expect(seen.slice(n0).filter((r) => r.url.includes("contract/saved") && r.method === "POST")).toEqual([]);
  });
});

describe("the page behind", () => {
  it("one dialog however many times Ctrl+K is pressed; the page is inert while it is open", async () => {
    await boot("/documents");
    ctrlK(); ctrlK();
    await waitFor(() => expect(screen.getAllByRole("dialog", { name: "Search" })).toHaveLength(1));
    await waitFor(() => expect(screen.getByTestId("page").hasAttribute("inert")).toBe(true));
    fireEvent.keyDown(document.body, { key: "Escape" });
    await waitFor(() => expect(screen.getByTestId("page").hasAttribute("inert")).toBe(false));
    act(() => navigate("/library"));
  });
});
