// rwr-lib-saved-fid: the one-source screen and the Library as the canvas draws them (Library.dc.html / Source.dc.html, state "One source -
// Source default"): Pin, "Add to references..." (one button, asks which document only when none is locked), separate Credibility and
// Currency badges, the dotted claim underline with its legend, "Flag it"; and the Only me TAB gone (its filter is on Saved).
// Same back end as source.test.tsx: the shared fakes of the real routes (e2e/library-fake.mjs over e2e/docs-fake.mjs).
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { render, screen, fireEvent, cleanup, waitFor, within, configure } from "@testing-library/react";
import { App } from "../src/App";
import { setFetcher, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { titles } from "../src/lib/recent";
import { currencyOf, credibilityOf } from "../src/screens/source/source-model";
import { createFake, PEOPLE } from "../e2e/docs-fake.mjs";
import { createLibraryFake, SRC, SRC_PRIVATE_A, SRC_HIDDEN, CLAIM_TORQUE } from "../e2e/library-fake.mjs";

configure({ asyncUtilTimeout: 5000 });
type Person = "alice" | "bob";
const CPU = "documents/k-a/Hardware/cpu.md";
const docs = createFake();
const lib = createLibraryFake({ docs });
let who: Person;
let seen: { method: string; url: string; body: any; who: Person }[];
let flagBody: any = null;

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
    if (p.startsWith("/workbench/contract/private/")) return j(200, { items: [], next: null });
    if (p === "/workbench/contract/flags" && method === "POST") { flagBody = body; return j(201, { id: "f1", state: "open" }); }
    if (p === "/workbench/contract/saved/of-item") return j(200, { saved: [] });
    if (p === "/workbench/contract/saved") return j(200, { items: [], total: 0, unread: 0 });
    if (p === "/workbench/contract/saved/favourites-by-topic") return j(200, { groups: [], total: 0 });
    const r = lib.handle(who, method, url, body) ?? docs.handle(who, method, url, body);
    if (!r) return j(404, { error: `no fake for ${method} ${url}` });
    return j(r.status, r.body);
  });
}
async function boot(path: string, plant?: () => void, as: Person = "alice") {
  cleanup(); clearRequestLog(); resetState(); titles.clear();
  lib.reset(); docs.reset(); who = as; seen = []; flagBody = null;
  plant?.();
  window.history.pushState({}, "", path);
  wire();
  render(<App />);
  await waitFor(() => expect(screen.getByTestId("strip").getAttribute("data-ready")).toBe("true"));
}
const T = (id: string) => screen.getByTestId(id);
const Q = (id: string) => screen.queryByTestId(id);
const lockDoc = (path = CPU) => lib.plantAccount("alice", "ui.locked_document", path);
const loaded = () => waitFor(() => expect(T("source").getAttribute("data-ready")).toBe("true"));
beforeEach(() => { vi.useRealTimers(); });
afterEach(() => { cleanup(); });

describe("two separate badges: Credibility and Currency", () => {
  it("are two elements, each with its own words and its own reason; Credibility carries the rating, Currency reads Current for an active source", async () => {
    await boot(`/library?source=${SRC(1)}`);
    await loaded();
    await waitFor(() => expect(T("badge-credibility").textContent).toMatch(/0\.82/));
    const c = T("badge-credibility"), u = T("badge-currency");
    expect(c).not.toBe(u);
    expect(c.contains(u) || u.contains(c)).toBe(false);
    expect(c.textContent).toMatch(/^Credibility: /);
    expect(u.textContent).toBe("Currency: Current");
    expect(c.getAttribute("title")).toMatch(/two independent sources agree/);
    expect(u.getAttribute("title")).toBeTruthy();
    expect(u.getAttribute("title")).not.toBe(c.getAttribute("title"));
    // the line that tells them apart
    expect(T("badges-note").textContent).toMatch(/Credibility is about the source/);
    expect(T("badges-note").textContent).toMatch(/Currency is whether what it says still stands/);
  });
  it("an unrated source says Not rated; Currency is still its own badge", async () => {
    await boot(`/library?source=${SRC(2)}`);
    await loaded();
    await waitFor(() => expect(T("badge-credibility").textContent).toMatch(/Not rated/));
    expect(T("badge-currency").textContent).toBe("Currency: Current");
  });
  it("Currency only ever shows what the server returned: the reader's own state, never a state of this page's invention", () => {
    expect(currencyOf("active", null).label).toBe("Current");
    expect(currencyOf("current", null).label).toBe("Current");
    expect(currencyOf("redaction", "retraction staged").label).toBe("Being retracted");
    expect(currencyOf("redaction", "retraction staged").why).toMatch(/retraction staged/);
    for (const s of ["superseded", "contradicted", "stale", "whatever"]) expect(currencyOf(s, null).label).toBe("Not known");
    expect(credibilityOf(null).label).toBe("Not rated");
    expect(credibilityOf({ value: 0.5, family: "web", reason: "r" }).label).toBe("0.50 (web)");
  });
  it("a private source: Credibility is Not rated with its own reason, and Currency is Current; the old single Quality entry is gone", async () => {
    await boot(`/library?source=${SRC_PRIVATE_A}`);
    await loaded();
    expect(T("badge-credibility").textContent).toMatch(/Not rated/);
    expect(T("badge-credibility").getAttribute("title")).toMatch(/not in the shared library/);
    expect(T("badge-currency").textContent).toBe("Currency: Current");
    expect(Q("head-quality")).toBeNull();
  });
  it("a hidden source shows neither badge (its words and rating are not shown)", async () => {
    await boot(`/library?source=${SRC_HIDDEN}`);
    await waitFor(() => expect(T("source").getAttribute("data-ready")).toBe("true"));
    expect(Q("badge-credibility")).toBeNull();
    expect(Q("badge-currency")).toBeNull();
  });
});

describe("the claim underline is dotted, with a legend", () => {
  it("the stylesheet draws the underline dotted; the reader says in a line what the dotted underline is", async () => {
    const css = readFileSync("src/screens/source/source.css", "utf8");
    const rule = css.split("\n").find((l) => l.includes(".sr-claim {") || l.includes(".sr-claim{")) ?? "";
    expect(rule).toMatch(/dotted/);
    await boot(`/library?source=${SRC(1)}`);
    await loaded();
    expect(T("underline-legend").textContent).toMatch(/dotted underline/i);
    expect(T("underline-legend").textContent).toMatch(/click it/i);
    expect(screen.getAllByTestId("underline").length).toBeGreaterThan(0);
    expect(T("underline-legend").compareDocumentPosition(screen.getAllByTestId("chunk")[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy(); // legend above the text
  });
});

describe("Add to references...: one button, on a source and on a claim", () => {
  it("with NO locked document it reads 'Add to references…', asks which document (the shared picker) and adds nothing until one is chosen", async () => {
    await boot(`/library?source=${SRC(1)}`);
    await loaded();
    await waitFor(() => expect((T("item-add") as HTMLButtonElement).disabled).toBe(false));
    expect(T("item-add").textContent).toBe("Add to references…");
    fireEvent.click(T("item-add"));
    const picker = await screen.findByTestId("picker");
    expect(picker.getAttribute("data-mode")).toBe("single");
    expect(lib.pendingRows()).toHaveLength(0);
  });
  it("with a document locked it reads 'Add to references', names the document, and adds at once without asking", async () => {
    await boot(`/library?source=${SRC(1)}`, () => lockDoc());
    await loaded();
    await waitFor(() => expect((T("item-add") as HTMLButtonElement).disabled).toBe(false));
    expect(T("item-add").textContent).toBe("Add to references");
    expect(T("item-add").getAttribute("title")).toMatch(/ALPHA Upgrading the CPU/);
    fireEvent.click(T("item-add"));
    await waitFor(() => expect(lib.pendingRows()).toHaveLength(1));
    expect(Q("picker")).toBeNull();
  });
  it("a claim opened in the Library has the very same button: same words, same behaviour", async () => {
    await boot(`/library?source=${SRC(1)}`);
    await loaded();
    const src = T("item-add").textContent;
    const cls = T("item-add").className;
    await boot(`/library?claim=${CLAIM_TORQUE}`);
    await waitFor(() => expect(Q("item-add")).toBeTruthy());
    expect(T("item-add").textContent).toBe(src);
    expect(T("item-add").className).toBe(cls);
  });
  it("the same one component renders both (a single source of the button)", () => {
    const lib_ = readFileSync("src/screens/library/Library.tsx", "utf8");
    expect(lib_).toMatch(/AddToReferences/);
    expect(lib_.match(/data-testid="item-add"/g) ?? []).toHaveLength(0); // the button's markup lives in the one component
    expect(readFileSync("src/components/references/AddToReferences.tsx", "utf8")).toMatch(/data-testid="item-add"/);
  });
});

describe("Pin", () => {
  it("Pin keeps this source in Recently viewed (it is the chip's pin), Unpin lets it drop off again", async () => {
    await boot(`/library?source=${SRC(1)}`);
    await loaded();
    await waitFor(() => expect(screen.getAllByTestId("chip").some((c) => c.getAttribute("data-key") === `source:${SRC(1)}`)).toBe(true));
    const chip = () => screen.getAllByTestId("chip").find((c) => c.getAttribute("data-key") === `source:${SRC(1)}`)!;
    await waitFor(() => expect((T("item-pin") as HTMLButtonElement).disabled).toBe(false));
    expect(T("item-pin").textContent).toBe("Pin");
    expect(T("item-pin").getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(T("item-pin"));
    await waitFor(() => expect(chip().getAttribute("data-locked")).toBe("true"));
    expect(T("item-pin").textContent).toBe("Unpin");
    expect(T("item-pin").getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(T("item-pin"));
    await waitFor(() => expect(chip().getAttribute("data-locked")).toBe("false"));
  });
});

describe("Flag it", () => {
  it("opens the flag dialog for this source from this source; a reason is chosen, nothing is flagged until it is sent", async () => {
    await boot(`/library?source=${SRC(1)}`);
    await loaded();
    const btn = await screen.findByTestId("flag-open");
    expect(btn.textContent).toBe("Flag it");
    fireEvent.click(btn);
    expect(await screen.findByText(/Nothing changes until it is decided/)).toBeTruthy();
    expect(flagBody).toBeNull();
    fireEvent.click(screen.getByTestId("flag-reason-low_quality"));
    fireEvent.click(screen.getByTestId("flag-send"));
    await waitFor(() => expect(flagBody).not.toBeNull());
    expect(flagBody).toMatchObject({ item_kind: "source", item_id: SRC(1), reason: "low_quality" });
    expect(JSON.stringify(flagBody)).toMatch(/source/);
  });
  it("a private source offers no flag (nothing of it leaves its owner)", async () => {
    await boot(`/library?source=${SRC_PRIVATE_A}`);
    await loaded();
    expect(Q("flag-open")).toBeNull();
    expect(Q("badge-currency")).toBeTruthy();
  });
});

describe("the Only me tab is gone; its filter is on Saved", () => {
  it("the tabs are Discover, For my document, Saved, Insights", async () => {
    await boot("/library");
    const tabs = within(T("library-tabs")).getAllByRole("link").map((a) => a.textContent);
    expect(tabs).toEqual(["Discover", "For my document", "Saved", "Insights"]);
    expect(Q("tab-private")).toBeNull();
  });
  it("an old address /library/private lands on Saved with Only me on, showing the private material", async () => {
    await boot("/library/private");
    await waitFor(() => expect(Q("saved")).toBeTruthy());
    expect(T("tab-saved").getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("button", { name: "Only me" }).getAttribute("aria-pressed")).toBe("true");
    await waitFor(() => expect(Q("private-tab")).toBeTruthy());
  });
});
