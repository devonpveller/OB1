// The Find sources tool (rwr-doc-find-tool): the box keeps its last query per open document (the kept-query box "find"), the Library button, the list of
// sources not cited yet, Add to references with every failure path, the star and Save on each row, and the person guard. The tool is mounted on its own,
// against the shared fakes the e2e stub runs (e2e/refs-fake.mjs: documents, references, the To place queue, candidates) and the kept-query fake
// (test/kept-fake.ts), with the answers this item needs planted in the stub below: the topics (the coverage read), result lists of any size, a
// who-am-I that can answer as another person, nobody, or never; and a Saved store with the real routes' shapes.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { render, screen, fireEvent, cleanup, waitFor, within, act } from "@testing-library/react";
import { FindSources } from "../src/screens/document-editor/FindSources";
import { visibleRows, mergeRows, topicNamesOf, wholeWords, FIND_READ_MS, TOPIC_SEARCHES, type Found } from "../src/screens/document-editor/find-data";
import { DOC_TABS } from "../src/screens/document-editor/InThisDoc";
import { ToastProvider } from "../src/shell/Toast";
import { setFetcher, clearRequestLog } from "../src/lib/api";
import { loadAccountState, resetState } from "../src/lib/state";
import { forgetSettingsRead } from "../src/lib/settings-read";
import { keptSettled, KEPT_BOXES, keptKey, loadKept, resetKept, setKeptActAs } from "../src/lib/kept-query";
import { SETTLE_DELAYS, WRITE_LIMIT } from "../src/lib/lost-answer";
import { OF_ITEM_LANES } from "../src/screens/saved/saved-data";
import { CPU, createRefsFake, PEOPLE, S_BARE, S_NEW, S_SOCKET } from "../e2e/refs-fake.mjs";
import { fakeServer } from "./kept-fake";

const fake = createRefsFake({ now: () => Date.now() });
let kept = fakeServer();
const SUB = PEOPLE.alice.sub;
const OTHER_DOC = "documents/k-a/Hardware/gpu.md";
const idn = (n: number) => `b8000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const j = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });

// ── the stub ──
type Cand = { kind: string; id: string; title: string; snippet: string; state: string; lifecycle: string | null; insert: string; tags: string[] };
const cand = (n: number, title = `Find source ${n}`, kind = "source"): Cand => ({ kind, id: idn(n), title, snippet: "", state: "active", lifecycle: "active", insert: `[[source:${idn(n)}|${title}]]`, tags: [] });
let lists: Record<string, Cand[]> | null = null;                   // planted answers of the search read, by exact query text (null: the refs fake's own search)
let hubs: string[] = [];                                           // topic titles the coverage read answers
let hubsMode: "ok" | "fail" | "never" = "ok";
let whoMode: "same" | "other" | "out" | "fail" | "gate" = "same";
let whoGate: Promise<void> | null = null;
let postMode: "ok" | { status: number; body?: unknown } | "drop" | "never" = "ok"; // the POST of pending-refs: real answer, a status, a dropped connection, or never
let postLanded = false;                                            // with "drop": the write still landed on the server
let pendingGetFail = false;
let holdersFail = false;
let searchFail: "no" | "500" | "never" = "no";
let candidateCalls: string[] = [];
let calls: { method: string; url: string; body?: any }[] = [];
let lockedPath: string | null = null;
let saved: { id: string; item_kind: string; item_id: string; kind: string }[] = [];
let ofItemInFlight = 0, ofItemMax = 0;
let savedPostStatus = 201;
let citedExtra: string[] = [];                                     // ids the cited list holds as well
let hold: ((method: string, path: string, url: string) => Promise<void> | null) | null = null; // a test keeps one kind of request waiting (round 4)

function stub() {
  calls = []; candidateCalls = [];
  setFetcher(async (u, init) => {
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url: u, body });
    const path = u.split("?")[0];
    const sig = init?.signal as AbortSignal | undefined;
    const never = () => new Promise<Response>((_, rej) => { sig?.addEventListener("abort", () => rej(new DOMException("aborted", "AbortError"))); });
    const held = hold?.(method, path, u);
    if (held) await Promise.race([held, ...(sig ? [never()] : [])]); // a held request still ends when its sender gives it up
    if (path === "/workbench/workspace/whoami") {
      if (whoMode === "gate") await whoGate;
      if (whoMode === "fail") return j({ error: "down" }, 500);
      if (whoMode === "out") return j({ error: "signed out" }, 401);
      const me = whoMode === "other" ? PEOPLE.bob : PEOPLE.alice;
      return j({ subject_sub: me.sub, actor_sub: me.sub, name: me.name });
    }
    if (path === "/workbench/auth/me") return j({ mode: "forward-auth", kind: "user", subject_sub: SUB });
    if (path === "/workbench/settings" && method === "GET") {
      const r = await kept.handle(u, init);
      const o = await r!.json();
      return j({ ...o, settings: [...(lockedPath ? [{ key: "ui.locked_document", value: lockedPath, version: 1 }] : []), ...o.settings] });
    }
    const s = await kept.handle(u, init);
    if (s) return s;
    if (path === "/workbench/contract/documents/coverage") {
      if (hubsMode === "never") return never();
      if (hubsMode === "fail") return j({ error: "internal" }, 500);
      return j({ path: CPU, computed_at: "2026-12-26T00:00:00.000Z", sessions: [], hubs: hubs.map((t, i) => ({ centre: { slug: `content/topic/t${i}`, title: t }, seeds: [], links: [], thin: false, contested: false, sources: 1, why: [] })) });
    }
    if (path === "/workbench/documents/candidates") {
      candidateCalls.push(decodeURIComponent((u.split("q=")[1] ?? "").split("&")[0]));
      if (searchFail === "never") return never();
      if (searchFail === "500") return j({ error: "boom" }, 500);
      if (lists) { const q = candidateCalls[candidateCalls.length - 1]; return j({ query: q, refinery_id: null, candidates: lists[q] ?? [] }); }
    }
    if (holdersFail && path === "/workbench/documents/references") return j({ error: "boom" }, 500);
    if (citedExtra.length && path === "/workbench/documents/references" && method === "GET") return j({ references: citedExtra.map((id, i) => ({ origin: "added", seq: i, reference_id: `r${i}`, source_id: id, pinned_revision: 1, scope: "source", title: "" })), listed: [] });
    if (pendingGetFail && method === "GET" && path === "/workbench/contract/documents/pending-refs") return j({ error: "boom" }, 500);
    if (method === "POST" && path === "/workbench/contract/documents/pending-refs") {
      if (postMode === "never") return never();
      if (postMode === "drop") { if (postLanded) fake.handle("alice", method, u, body); throw new TypeError("network"); }
      if (postMode !== "ok") return j(postMode.body ?? { error: "no" }, postMode.status);
    }
    if (path === "/workbench/contract/saved/of-item") {
      ofItemInFlight++; ofItemMax = Math.max(ofItemMax, ofItemInFlight);
      await new Promise((r) => setTimeout(r, 5));
      ofItemInFlight--;
      const id = new URL(u, "http://x").searchParams.get("item_id");
      return j({ saved: saved.filter((x) => x.item_id === id).map((x) => ({ id: x.id, kind: x.kind, read: false })) });
    }
    if (path === "/workbench/contract/saved" && method === "POST") {
      if (savedPostStatus !== 201) return j({ error: "no such item" }, savedPostStatus);
      const row = { id: `5a0e0000-0000-4000-8000-${String(saved.length + 1).padStart(12, "0")}`, item_kind: body.item_kind, item_id: body.item_id, kind: body.kind };
      saved.push(row);
      return j(row, 201);
    }
    const r = fake.handle("alice", method, u, body ?? {});
    if (r) return j(r.body, r.status);
    return j({ error: "not found" }, 404);
  });
}

const opened: string[] = [];
const queuedTotals: number[] = [];
const mount = (path = CPU, subject = SUB) => render(
  <ToastProvider><FindSources path={path} subject={subject} openSource={(t) => opened.push(t.id)} onQueued={(n) => queuedTotals.push(n)} /></ToastProvider>,
);
const settle = async () => { await act(async () => { await Promise.all(KEPT_BOXES.map((b) => keptSettled(b))); await new Promise((r) => setTimeout(r, 0)); }); };
const type = (v: string) => fireEvent.change(screen.getByTestId("find-q"), { target: { value: v } });
const go = async () => { fireEvent.click(screen.getByTestId("find-go")); await settle(); };
const search = async (v: string) => { type(v); await go(); };
const rows = () => screen.queryAllByTestId("find-row").map((r) => r.getAttribute("data-source")!);
const posts = () => calls.filter((c) => c.method === "POST" && c.url === "/workbench/contract/documents/pending-refs");
const reload = () => { cleanup(); resetKept(); };
const fastFor = () => { SETTLE_DELAYS.ms = [0, 5, 10]; WRITE_LIMIT.ms = 60; FIND_READ_MS.ms = 150; };
const savedFrom = { settle: [...SETTLE_DELAYS.ms], write: WRITE_LIMIT.ms, read: FIND_READ_MS.ms };

beforeEach(() => {
  cleanup(); clearRequestLog(); resetState(); setKeptActAs(false); resetKept(); fake.reset(); kept = fakeServer();
  lists = null; hubs = []; hubsMode = "ok"; whoMode = "same"; whoGate = null; postMode = "ok"; postLanded = false; pendingGetFail = false; holdersFail = false; searchFail = "no";
  lockedPath = null; hold = null; citedExtra = []; saved = []; ofItemInFlight = 0; ofItemMax = 0; savedPostStatus = 201; opened.length = 0; queuedTotals.length = 0;
  window.localStorage.clear(); window.sessionStorage.clear(); window.history.pushState({}, "", "/");
  stub();
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); SETTLE_DELAYS.ms = savedFrom.settle; WRITE_LIMIT.ms = savedFrom.write; FIND_READ_MS.ms = savedFrom.read; });

describe("acceptance 1: the box keeps its last query per open document", () => {
  it("a query typed and searched is still in the box after the tool is closed and opened again (and after a reload), and its search runs again", async () => {
    mount();
    await waitFor(() => expect((screen.getByTestId("find-q") as HTMLInputElement).value).toBe(""));
    await search("ALPHA");
    await waitFor(() => expect(rows().length).toBeGreaterThan(0));
    expect(kept.stored("find")?.slots[CPU]?.q).toBe("ALPHA");
    expect(kept.puts("find").length).toBeGreaterThan(0);
    reload(); // the tool is closed and opened again, and the page reloaded: the in-memory copy is gone, the server's is not
    mount();
    await waitFor(() => expect((screen.getByTestId("find-q") as HTMLInputElement).value).toBe("ALPHA"));
    await waitFor(() => expect(rows().length).toBeGreaterThan(0)); // the kept query is searched again at once
  });
  it("is kept per document: another document has its own, the first keeps its", async () => {
    mount();
    await search("ALPHA");
    reload();
    mount(OTHER_DOC);
    await waitFor(() => expect(screen.getByTestId("find-q")).toBeTruthy());
    await waitFor(() => expect(kept.mine()).toBeTruthy());
    await new Promise((r) => setTimeout(r, 20));
    expect((screen.getByTestId("find-q") as HTMLInputElement).value).toBe("");
    await search("Memory");
    expect(kept.stored("find")?.slots[CPU]?.q).toBe("ALPHA");
    expect(kept.stored("find")?.slots[OTHER_DOC]?.q).toBe("Memory");
  });
  it("writes only its own key and no other box's query is touched", async () => {
    mount();
    await search("ALPHA");
    const keys = kept.seen.filter((r) => r.method === "PUT").map((r) => decodeURIComponent(r.url.split("/").pop()!));
    expect(keys.length).toBeGreaterThan(0);
    expect([...new Set(keys)]).toEqual([keptKey("find")]);
    for (const b of KEPT_BOXES.filter((x) => x !== "find")) expect(kept.stored(b)).toBeUndefined();
  });
  it("when the database does not have the key yet the query is used, nothing is shown about it, and the other boxes still work", async () => {
    const base = kept.handle;
    // a server before slot 808 was re-run: the list has no find key and a write of it is a 404 "is not a setting"
    kept.handle = async (u: string, init?: RequestInit) => {
      const path = u.split("?")[0];
      if (path === "/workbench/settings" && (init?.method ?? "GET") === "GET") {
        const r = (await base(u, init))!; const o = await r.json();
        return j({ ...o, settings: o.settings.filter((s: { key: string }) => s.key !== keptKey("find")) });
      }
      if (path === `/workbench/settings/${keptKey("find")}`) return j({ error: `${keptKey("find")} is not a setting` }, 404);
      return base(u, init);
    };
    mount();
    await search("ALPHA");
    await waitFor(() => expect(rows().length).toBeGreaterThan(0));
    expect(screen.queryAllByRole("alert")).toEqual([]);
    expect(document.body.textContent).not.toMatch(/not a setting|could not be kept|not kept/i);
    expect((screen.getByTestId("find-q") as HTMLInputElement).value).toBe("ALPHA");
    // the page still works for another box: its write goes through
    const { keepQuery } = await import("../src/lib/kept-query");
    await act(async () => { await keepQuery("documents", "general", "other"); });
    await settle();
    expect(kept.stored("documents")?.slots.general?.q).toBe("other");
    kept.handle = base;
  });
});

describe("acceptance 2: the Library button, and what is listed", () => {
  it("the Library button sits above the results, opens For my document and carries no query (the tab has no box, and private text stays out of the address)", async () => {
    lockedPath = CPU;
    await loadAccountState();
    mount();
    await search("ALPHA");
    await waitFor(() => expect(rows().length).toBeGreaterThan(0));
    const a = await screen.findByTestId("find-library") as HTMLAnchorElement;
    expect(a.textContent).toBe("Open in the Library (For my document)");
    expect(a.getAttribute("href")).toBe("/library/for-document");
    expect(a.compareDocumentPosition(screen.getByTestId("find-results")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(a.compareDocumentPosition(screen.getByTestId("find-q")) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
  });
  it("on a document that is not the locked one the button is not drawn (For my document would show another document), and the tool says why", async () => {
    lockedPath = OTHER_DOC;
    await loadAccountState();
    mount();
    await search("ALPHA");
    await waitFor(() => expect(screen.getByTestId("find-library-lock")).toBeTruthy());
    expect(screen.queryByTestId("find-library")).toBeNull();
    expect(screen.getByTestId("find-library-lock").textContent).toMatch(/Lock this document/);
  });
  it("lists only sources the document does not cite, leaves out what already waits in To place and says how many", async () => {
    mount();
    await search("ALPHA");
    await waitFor(() => expect(rows().length).toBeGreaterThan(0));
    const ids = rows();
    for (const cited of [S_SOCKET]) expect(ids).not.toContain(cited);
    expect(ids).not.toContain(S_NEW);            // waits in To place
    expect(ids).toContain(S_BARE);
    expect(screen.getByTestId("find-waiting").textContent).toMatch(/1 more source already waits in To place, so it is left out/);
    expect(screen.getByTestId("find-count").textContent).toBe(`${ids.length} results`);
  });
  it("blurb, placeholder and button are the canvas's words", () => {
    expect(DOC_TABS.find((t) => t.id === "find")!.will).toBe("Searches the topics this document touches, leaving out what it already cites. Results stay under the box.");
    mount();
    const q = screen.getByTestId("find-q") as HTMLInputElement;
    expect(q.placeholder).toBe("Search this document’s topics");
    expect(q.getAttribute("aria-label")).toBe("Search this document’s topics");
    expect(screen.getByTestId("find-go").textContent).toBe("Search");
  });
});

describe("acceptance 3: Add to references", () => {
  const first = async (q = "ALPHA") => {
    mount();
    await search(q);
    await waitFor(() => expect(rows().length).toBeGreaterThan(0));
  };
  it("sends one write for the source, the row leaves the list, a line under the box says where it went, and the queue's number is reported", async () => {
    await first("unrated");
    expect(rows()).toEqual([S_BARE]);
    fireEvent.click(screen.getByTestId(`find-add-${S_BARE}`));
    await waitFor(() => expect(screen.queryByTestId("find-row")).toBeNull());
    expect(posts().length).toBe(1);
    expect(posts()[0].body).toEqual({ path: CPU, source_id: S_BARE, added_from: "find" });
    const said = screen.getByTestId("find-said");
    expect(said.textContent).toMatch(/^Added “ALPHA Unrated memo” to References\. It waits in To place until you place it where it belongs\.$/);
    await waitFor(() => expect(document.activeElement).toBe(said));
    await waitFor(() => expect(queuedTotals.at(-1)).toBe(3)); // the queue held 2 (a source and a claim), now 3
    expect([...fake.state().pending.values()].filter((r) => r.owner === SUB).length).toBe(3);
    // the row stays out after the search is made again, without a reload
    await go();
    await waitFor(() => expect(screen.getByTestId("find-none")).toBeTruthy());
  });
  it("locks every Add from the first click until the answer: a second click sends nothing", async () => {
    await first("unrated");
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    whoMode = "gate"; whoGate = gate;
    const add = screen.getByTestId(`find-add-${S_BARE}`) as HTMLButtonElement;
    // two clicks in the same tick (before the screen has drawn the disabled button): the first one locks, the second sends nothing
    act(() => { add.click(); add.click(); });
    await waitFor(() => expect(add.disabled).toBe(true));
    fireEvent.click(add);
    release();
    await waitFor(() => expect(posts().length).toBe(1));
    await waitFor(() => expect(screen.queryByTestId("find-row")).toBeNull());
    expect(posts().length).toBe(1);
  });
  it("a source that was cited meanwhile is not added: the row leaves with a line saying so", async () => {
    await first("unrated");
    fake.handle("alice", "POST", "/workbench/documents/references", { path: CPU, source_id: S_BARE, form: "added" });
    fireEvent.click(screen.getByTestId(`find-add-${S_BARE}`));
    await waitFor(() => expect(screen.getByTestId("find-said").textContent).toMatch(/already cited/));
    expect(posts().length).toBe(0);
  });
  it("409 for a cite that already waits: nothing is added again, the row leaves with a line saying so", async () => {
    await first("unrated");
    postMode = { status: 409, body: { error: "this cite is already waiting in this document", detail: { pending_ref_id: "9e000000-0000-4000-8000-000000000001" } } };
    pendingGetFail = false;
    fireEvent.click(screen.getByTestId(`find-add-${S_BARE}`));
    await waitFor(() => expect(screen.getByTestId("find-said").textContent).toMatch(/already waiting in To place, so nothing was added again/));
    expect(screen.queryByTestId("find-row")).toBeNull();
  });
  it.each([
    ["409 queue full", { status: 409, body: { error: "full" } }, /Not added: the To place list of this document is full/, false],
    ["404 the source is gone", { status: 404, body: { error: "no such source" } }, /Not added: that source is not available any more/, false],
    ["400 refused", { status: 400, body: { error: "invalid request" } }, /Not added: the server did not accept it/, true],
    ["403", { status: 403, body: { error: "permission denied for table x" } }, /Not added: the server did not accept it/, true],
  ] as const)("%s: says so on the row, the row stays, nothing is added", async (_n, post, what, retry) => {
    await first("unrated");
    postMode = post as any;
    fireEvent.click(screen.getByTestId(`find-add-${S_BARE}`));
    const card = await screen.findByTestId(`find-fail-${S_BARE}`);
    expect(within(card).getByTestId("fc-what").textContent).toMatch(what);
    expect(within(card).getByTestId("fc-next").textContent).toMatch(/Nothing was added/);
    expect(!!within(card).queryByTestId("fc-retry")).toBe(retry);
    expect(card.textContent).not.toMatch(/permission denied|no such source/); // a server's words are never shown
    expect(rows()).toEqual([S_BARE]);
    expect((screen.getByTestId(`find-add-${S_BARE}`) as HTMLButtonElement).disabled).toBe(false);
  });
  it("a 500 whose write DID land: the queue is read back and the row leaves, saying the answer did not come back", async () => {
    await first("unrated");
    fastFor();
    postMode = "drop"; postLanded = true;
    fireEvent.click(screen.getByTestId(`find-add-${S_BARE}`));
    await waitFor(() => expect(screen.getByTestId("find-said").textContent).toMatch(/the answer did not come back, but To place lists it/));
    expect(screen.queryByTestId("find-row")).toBeNull();
    expect(posts().length).toBe(1);
  });
  it("a dropped connection whose write did NOT land: the card says it is not in To place, and Retry reads the list first and then sends once", async () => {
    await first("unrated");
    fastFor();
    postMode = "drop"; postLanded = false;
    fireEvent.click(screen.getByTestId(`find-add-${S_BARE}`));
    const card = await screen.findByTestId(`find-fail-${S_BARE}`);
    expect(within(card).getByTestId("fc-what").textContent).toMatch(/does not show it/);
    postMode = "ok";
    fireEvent.click(within(card).getByTestId("fc-retry"));
    await waitFor(() => expect(screen.getByTestId("find-said").textContent).toMatch(/^Added/));
    expect(posts().length).toBe(2); // the failed attempt and the one that went through; never a third
    expect([...fake.state().pending.values()].filter((r) => r.source_id === S_BARE).length).toBe(1);
  });
  it("an answer that never comes is given up (the request is aborted) and is read back, not reported as a refusal", async () => {
    await first("unrated");
    fastFor();
    postMode = "never";
    fireEvent.click(screen.getByTestId(`find-add-${S_BARE}`));
    const card = await screen.findByTestId(`find-fail-${S_BARE}`, {}, { timeout: 3000 });
    expect(within(card).getByTestId("fc-what").textContent).toMatch(/does not show it/);
  });
  it("the read-back fails too: the card says it may or may not have been added and where to look; Retry reads before it sends", async () => {
    await first("unrated");
    fastFor();
    postMode = "drop"; postLanded = true;
    // make every read of the queue fail from now on
    const before = calls.length;
    pendingGetFail = true;
    fireEvent.click(screen.getByTestId(`find-add-${S_BARE}`));
    const card = await screen.findByTestId(`find-fail-${S_BARE}`, {}, { timeout: 3000 });
    // the pre-write read of the queue failed (that read is allowed to fail: the cited list decides), the write dropped, the read-back failed
    expect(within(card).getByTestId("fc-what").textContent).toMatch(/may or may not have been added/);
    expect(within(card).getByTestId("fc-next").textContent).toMatch(/Open References and look in To place/);
    expect(calls.length).toBeGreaterThan(before);
    expect(posts().length).toBe(1);
    pendingGetFail = false;
    fireEvent.click(within(card).getByTestId("fc-retry"));
    await waitFor(() => expect(screen.getByTestId("find-said")).toBeTruthy());
    expect(posts().length).toBe(1); // the retry found it waiting and sent nothing: never twice
    expect(screen.getByTestId("find-said").textContent).toMatch(/already waiting/);
  });
  it("what the document cites cannot be read: nothing is sent, and the card says what to do", async () => {
    await first("unrated");
    holdersFail = true;
    fireEvent.click(screen.getByTestId(`find-add-${S_BARE}`));
    const card = await screen.findByTestId(`find-fail-${S_BARE}`);
    expect(within(card).getByTestId("fc-what").textContent).toMatch(/could not be read/);
    expect(posts().length).toBe(0);
    expect(within(card).getByTestId("fc-retry")).toBeTruthy();
  });
});

describe("the person guard: every write re-checks who is signed in and the page's state epoch first", () => {
  const first = async () => { mount(); await search("unrated"); await waitFor(() => expect(rows().length).toBe(1)); };
  it.each([
    ["another person is signed in", "other", /could not confirm that you are still the person who opened this document/, false],
    ["nobody is signed in", "out", /you are signed out/, false],
    ["who is signed in cannot be read", "fail", /could not check who is signed in/, true],
  ] as const)("%s: nothing is sent, and the card says it", async (_n, mode, what, retry) => {
    await first();
    whoMode = mode;
    fireEvent.click(screen.getByTestId(`find-add-${S_BARE}`));
    const card = await screen.findByTestId(`find-fail-${S_BARE}`);
    expect(within(card).getByTestId("fc-what").textContent).toMatch(what);
    expect(!!within(card).queryByTestId("fc-retry")).toBe(retry);
    expect(posts().length).toBe(0);
  });
  it("the page's state changes (another person arrives without a reload) while who-am-I is being asked: nothing is sent and nothing is said", async () => {
    await first();
    let release!: () => void;
    whoGate = new Promise<void>((r) => { release = r; }); whoMode = "gate";
    fireEvent.click(screen.getByTestId(`find-add-${S_BARE}`));
    await waitFor(() => expect(calls.filter((c) => c.url === "/workbench/workspace/whoami").length).toBeGreaterThan(0));
    act(() => { resetState(); });
    release();
    await new Promise((r) => setTimeout(r, 30));
    expect(posts().length).toBe(0);
    expect(screen.queryByTestId("find-said")).toBeNull();
  });
  it("the page's state changes while the write is on its way: the answer changes nothing on screen", async () => {
    await first();
    let letGo!: () => void;
    const held = new Promise<void>((r) => { letGo = r; });
    setFetcher(async (u, init) => {
      if ((init?.method ?? "GET") === "POST" && u === "/workbench/contract/documents/pending-refs") { await held; return j({ id: "9e000000-0000-4000-8000-000000000999" }, 201); }
      if (u.split("?")[0] === "/workbench/workspace/whoami") return j({ subject_sub: SUB, actor_sub: SUB, name: "A" });
      if (u.startsWith("/workbench/contract/documents/pending-refs")) return j({ pending_refs: [], total: 0 });
      if (u.startsWith("/workbench/documents/references")) return j({ references: [] });
      return j({ error: "no" }, 404);
    });
    fireEvent.click(screen.getByTestId(`find-add-${S_BARE}`));
    await waitFor(() => expect((screen.getByTestId(`find-add-${S_BARE}`) as HTMLButtonElement).disabled).toBe(true));
    await new Promise((r) => setTimeout(r, 30));
    act(() => { resetState(); });
    letGo();
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByTestId("find-said")).toBeNull();
    expect(queuedTotals.length).toBe(0);
  });
});

describe("the search: sizes, topics, failures", () => {
  it.each([[0], [1], [8], [200]])("%i results: the count, the list that scrolls inside its own area, and the controls above it", async (n) => {
    lists = { many: Array.from({ length: n }, (_, i) => cand(i + 1)) };
    mount();
    await search("many");
    await waitFor(() => expect(screen.getByTestId("find-count").textContent).toBe(`${n} ${n === 1 ? "result" : "results"}`));
    if (n === 0) { expect(screen.getByTestId("find-none")).toBeTruthy(); expect(screen.queryByTestId("find-scroll")).toBeNull(); return; }
    expect(rows().length).toBe(n);
    const scroll = screen.getByTestId("find-scroll");
    expect(scroll.contains(screen.getByTestId("find-q"))).toBe(false);
    expect(scroll.contains(screen.getByTestId("find-go"))).toBe(false);
    expect(scroll.getAttribute("tabindex")).toBe("0");
    expect(screen.getByTestId(`find-title-${idn(1)}`).textContent).toBe("Find source 1");
  });
  it("200 rows mount the star and Save on each, and no more than the lane limit of their reads are in flight at once", async () => {
    lists = { many: Array.from({ length: 200 }, (_, i) => cand(i + 1)) };
    mount();
    await search("many");
    await waitFor(() => expect(rows().length).toBe(200));
    await waitFor(() => expect(screen.getAllByTestId("save-fav").filter((b) => !(b as HTMLButtonElement).disabled).length).toBe(200), { timeout: 8000 });
    expect(ofItemMax).toBeLessThanOrEqual(OF_ITEM_LANES);
  }, 15000);
  it("fewer than two letters: a hint, and no read of the search", async () => {
    mount();
    await search("a");
    expect(screen.getByTestId("find-hint").textContent).toBe("Type at least two letters to look for sources.");
    expect(candidateCalls).toEqual([]);
  });
  it("sources in the document's topics come first and name them; the typed words alone decide what is listed", async () => {
    hubs = ["Workstation hardware", "Power supplies"];
    const three = cand(3, "VRM C: Workstation hardware and Power supplies"), two = cand(2, "VRM B for power supplies");
    lists = { vrm: [cand(1, "VRM A"), two, three], "Workstation hardware": [three, cand(9)], "Power supplies": [three, two] };
    mount();
    await search("vrm");
    await waitFor(() => expect(rows().length).toBe(3));
    expect(rows()).toEqual([idn(2), idn(3), idn(1)]);
    expect(screen.getByTestId(`find-meta-${idn(3)}`).textContent).toBe("source · Workstation hardware, Power supplies");
    expect(screen.getByTestId(`find-meta-${idn(2)}`).textContent).toBe("source · Power supplies");
    expect(screen.getByTestId(`find-meta-${idn(1)}`).textContent).toBe("source");
    expect(screen.queryByTestId("find-aim")).toBeNull(); // no line about the order: the anchor allows only the words, what waits, and a cut-off or partial search
    expect(candidateCalls.sort()).toEqual(["Power supplies", "Workstation hardware", "vrm"]);
  });
  it("a document with no topics, and one whose topics cannot be read, are searched by the typed words alone and say so", async () => {
    lists = { vrm: [cand(1)] };
    mount();
    await search("vrm");
    await waitFor(() => expect(rows()).toEqual([idn(1)]));
    expect(screen.queryByTestId("find-aim")).toBeNull();
    cleanup(); resetKept(); hubsMode = "fail"; kept = fakeServer(); candidateCalls = [];
    mount();
    await search("vrm");
    await waitFor(() => expect(screen.getByTestId("find-aim").textContent).toMatch(/topics could not be read/));
    expect(rows()).toEqual([idn(1)]);
    expect(candidateCalls).toEqual(["vrm"]);
  });
  it("one search makes at most 1 + 5 reads of the search route and never more than 3 in flight; a newer search aborts the older one's requests", async () => {
    hubs = Array.from({ length: 8 }, (_, i) => `Topic ${i}`);
    lists = { vrm: [cand(1)], again: [cand(2)] };
    // every search read waits for a release, and records its signal
    const held: { q: string; signal: AbortSignal; release: () => void }[] = [];
    let flight = 0, most = 0;
    setFetcher(async (u, init) => {
      const path = u.split("?")[0];
      if (path === "/workbench/documents/candidates") {
        const q = decodeURIComponent((u.split("q=")[1] ?? "").split("&")[0]);
        flight++; most = Math.max(most, flight);
        await new Promise<void>((go, no) => {
          const sig = init!.signal as AbortSignal;
          held.push({ q, signal: sig, release: go });
          sig.addEventListener("abort", () => no(new DOMException("aborted", "AbortError")));
        }).finally(() => { flight--; });
        return j({ query: q, refinery_id: null, candidates: lists![q] ?? [] });
      }
      if (path === "/workbench/contract/documents/coverage") return j({ path: CPU, computed_at: "x", sessions: [], hubs: hubs.map((t, i) => ({ centre: { slug: `t${i}`, title: t }, seeds: [], links: [], thin: false, contested: false, sources: 1, why: [] })) });
      if (path === "/workbench/workspace/whoami") return j({ subject_sub: SUB, actor_sub: SUB, name: "A" });
      if (path === "/workbench/settings") { const r = await kept.handle(u, init); return r ?? j({ settings: [] }); }
      const s = await kept.handle(u, init);
      if (s) return s;
      const r = fake.handle("alice", init?.method ?? "GET", u, init?.body ? JSON.parse(String(init.body)) : {});
      return r ? j(r.body, r.status) : j({ error: "no" }, 404);
    });
    mount();
    await search("vrm");
    await waitFor(() => expect(held.length).toBe(3)); // the first three are in flight, the other three wait for a lane
    expect(most).toBe(3);
    const first = [...held];
    await search("again");                              // a newer search: the older one's open requests are aborted
    await waitFor(() => expect(first.every((h) => h.signal.aborted)).toBe(true));
    for (let i = 0; i < 20; i++) { held.filter((h) => !h.signal.aborted).forEach((h) => h.release()); await new Promise((r) => setTimeout(r, 10)); }
    await waitFor(() => expect(rows()).toEqual([idn(2)]));
    expect(most).toBeLessThanOrEqual(3);
    expect(held.filter((h) => h.q === "vrm").length).toBeLessThanOrEqual(3); // the aborted search never started its other reads
    expect(held.length).toBeLessThanOrEqual(3 + 6);   // 1 + 5 at most for the newer one, and the three the older one had open
  });
  it("only the first topic names are searched", async () => {
    hubs = Array.from({ length: TOPIC_SEARCHES + 4 }, (_, i) => `Topic ${i}`);
    lists = { vrm: [cand(1)] };
    mount();
    await search("vrm");
    await waitFor(() => expect(rows().length).toBe(1));
    expect(candidateCalls.length).toBe(1 + TOPIC_SEARCHES);
  });
  it("topic names that are only an id are never searched", () => {
    expect(topicNamesOf([{ title: "b8000000-0000-4000-8000-000000000001" }, { title: "a source you cited" }, { title: "Cooling" }, { title: "cooling" }])).toEqual(["Cooling"]);
  });
  it("a topic search that does not answer is said, and the list of the typed words still shows", async () => {
    fastFor();
    hubs = ["Workstation hardware"];
    lists = { vrm: [cand(1)], "Workstation hardware": [cand(1)] };
    const real = lists;
    lists = new Proxy(real, { get: (t, k: string) => { if (k === "Workstation hardware") throw new Error("x"); return t[k]; } }) as any;
    mount();
    await search("vrm");
    // the stub throws for that query: the request fails, which counts as no answer
    await waitFor(() => expect(rows()).toEqual([idn(1)]));
    await waitFor(() => expect(screen.getByTestId("find-partial").textContent).toMatch(/1 of 1 topic searches did not answer/));
  });
  it("the search read fails: the card, Retry, and the words stay kept; a later answer shows the list", async () => {
    searchFail = "500";
    mount();
    await search("ALPHA");
    const card = await screen.findByTestId("find-failure-card");
    expect(within(card).getByTestId("fc-what").textContent).toMatch(/did not answer/);
    expect((screen.getByTestId("find-q") as HTMLInputElement).value).toBe("ALPHA");
    expect(kept.stored("find")?.slots[CPU]?.q).toBe("ALPHA");
    searchFail = "no";
    fireEvent.click(within(card).getByTestId("fc-retry"));
    await waitFor(() => expect(rows().length).toBeGreaterThan(0));
    expect(screen.queryByTestId("find-failure-card")).toBeNull();
  });
  it("what the document cites cannot be read: no list is shown at all (it could include a cited source)", async () => {
    holdersFail = true;
    mount();
    await search("ALPHA");
    const card = await screen.findByTestId("find-failure-card");
    expect(within(card).getByTestId("fc-what").textContent).toMatch(/a result could be a source it already cites/);
    expect(screen.queryByTestId("find-results")).toBeNull();
  });
  it("a read that never answers is given up at its limit: the card, never a spinner for ever", async () => {
    fastFor();
    searchFail = "never";
    mount();
    await search("ALPHA");
    await screen.findByTestId("find-failure-card", {}, { timeout: 3000 });
    expect(screen.queryByTestId("find-busy")).toBeNull();
  });
  it("a failed search never wipes the last list that answered: it stays, with the words it belongs to", async () => {
    mount();
    await search("ALPHA");
    await waitFor(() => expect(rows().length).toBeGreaterThan(0));
    const before = rows();
    searchFail = "500";
    await search("Memory");
    await screen.findByTestId("find-failure-card");
    expect(rows()).toEqual(before);
    expect(screen.getByTestId("find-stale").textContent).toMatch(/last search that answered: “ALPHA”/);
  });
});

describe("the star and Save on each row", () => {
  const first = async () => { mount(); await search("unrated"); await waitFor(() => expect(rows().length).toBe(1)); };
  it("are the shared buttons, drawn small: the star alone and Save, with their full names for a screen reader", async () => {
    await first();
    await waitFor(() => expect((screen.getByTestId("save-fav") as HTMLButtonElement).disabled).toBe(false));
    expect(screen.getByTestId("save-fav").textContent).toBe("☆");
    expect(screen.getByTestId("save-fav").getAttribute("aria-label")).toBe("Favourite");
    expect(screen.getByTestId("save-reading").textContent).toBe("Save");
    expect(screen.getByTestId("save-reading").getAttribute("aria-label")).toBe("Save for reading");
  });
  it("the star and Save each write once and show their state afterwards", async () => {
    await first();
    await waitFor(() => expect((screen.getByTestId("save-fav") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId("save-fav"));
    await waitFor(() => expect(screen.getByTestId("save-fav").textContent).toBe("★"));
    expect(screen.getByTestId("save-fav").getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByTestId("save-reading"));
    await waitFor(() => expect(screen.getByTestId("save-reading").textContent).toBe("Saved"));
    expect(saved.map((s) => [s.item_kind, s.item_id, s.kind])).toEqual([["source", S_BARE, "favourite"], ["source", S_BARE, "reading"]]);
  });
  it("a refused Save says so on the row and the button stays what it was", async () => {
    await first();
    await waitFor(() => expect((screen.getByTestId("save-reading") as HTMLButtonElement).disabled).toBe(false));
    savedPostStatus = 404;
    fireEvent.click(screen.getByTestId("save-reading"));
    await waitFor(() => expect(screen.getByTestId("save-problem").textContent).toMatch(/not available to save/));
    expect(screen.getByTestId("save-reading").textContent).toBe("Save");
  });
  it("a row opens its source in the drawer by its title", async () => {
    await first();
    fireEvent.click(screen.getByTestId(`find-title-${S_BARE}`));
    expect(opened).toEqual([S_BARE]);
  });
});

describe("pure helpers", () => {
  const found = (over: Partial<Found> = {}): Found => ({ term: "x", rows: [{ id: "A1", title: "a", snippet: "", kind: "source", topics: [], tags: [] }, { id: "B2", title: "b", snippet: "", kind: "report", topics: ["T"], tags: [] }], cited: new Set(), queued: new Set(), queuedKnown: true, topics: "used", searches: 1, unanswered: 0, capped: false, ...over });
  it("visibleRows leaves out the cited, the waiting and the added, and counts the waiting only when the queue was read", () => {
    expect(visibleRows(found({ cited: new Set(["a1"]) }), new Map()).rows.map((r) => r.id)).toEqual(["B2"]);
    expect(visibleRows(found({ queued: new Set(["b2"]) }), new Map())).toMatchObject({ waiting: 1 });
    expect(visibleRows(found({ queued: new Set(["b2"]), queuedKnown: false }), new Map())).toMatchObject({ waiting: 0 });
    expect(visibleRows(found(), new Map([["a1", "cited"], ["b2", "waiting"]])).rows).toEqual([]);
  });
  const hit = (id: string, title = id, kind = "source", snippet = "") => ({ kind, id, title, snippet, tags: [] });
  it("mergeRows keeps sources and reports only, each once, the ones in a topic first", () => {
    const e = hit("e", "word T1 and T2", "report"), b = hit("b", "word T2");
    const r = mergeRows("word", [hit("a"), hit("a"), b, hit("p", "p", "page"), hit("d", "d", "document"), e], [{ topic: "T1", list: [e, hit("zzz")] }, { topic: "T2", list: [e, b] }]);
    expect(r.map((x) => [x.id, x.topics])).toEqual([["b", ["T2"]], ["e", ["T1", "T2"]], ["a", []]]);
  });
  it("a topic search's hit that shows the typed words is a proven match and is added; one that does not show them is not", () => {
    const r = mergeRows("vrm", [hit("a", "VRM a")], [{ topic: "Cooling", list: [hit("b", "Cooling of the VRM"), hit("c", "Cooling fans"), hit("d", "Cooling", "source", "about vrm heat")] }]);
    expect(r.map((x) => [x.id, x.topics])).toEqual([["b", ["Cooling"]], ["d", ["Cooling"]], ["a", []]]);
  });
  it("a topic is named only when its name stands as whole words in what the server sent", () => {
    expect(wholeWords("Sourdough: maintain your starter", "AI")).toBe(false);
    expect(wholeWords("AI, and the rest", "ai")).toBe(true);
    expect(wholeWords("the (AI) lab", "AI")).toBe(true);
    expect(wholeWords("AIM high", "AI")).toBe(false);
    expect(wholeWords("aiméd", "aim")).toBe(false);
    expect(wholeWords("C++ notes", "C++")).toBe(true);
    expect(wholeWords("ends with AI", "AI", true)).toBe(false); // the text was cut there: it may go on
    const long = "x".repeat(296) + " and AI".slice(-4);       // a 300 character snippet ending in " AI"
    const cut = hit("s", "maintain", "source", long.padStart(300, "y"));
    expect(mergeRows("maintain", [cut], [{ topic: "AI", list: [cut] }])[0].topics).toEqual([]);
  });
});

const boxValue = () => (screen.getByTestId("find-q") as HTMLInputElement).value;
const none = () => screen.getByTestId("find-none").textContent;
const kepts = () => waitFor(() => expect(kept.puts("find").length).toBeGreaterThan(0)); // the typing pause has passed: the words were kept
const whoAsks = () => calls.filter((c) => c.url === "/workbench/workspace/whoami").length;

describe("round 3: the list speaks only about the words that were sent", () => {
  it("a typing pause keeps the words and searches nothing", async () => {
    lists = { vr: [], "vrm thermals": [cand(1, "VRM thermals under load")] };
    mount(); await settle();
    type("vr"); await kepts(); await settle();
    expect(candidateCalls).toEqual([]);
    expect(screen.queryByTestId("find-count")).toBeNull();
    expect(screen.queryByTestId("find-none")).toBeNull();
    expect(screen.getByTestId("find-idle").textContent).toMatch(/Nothing has been searched here yet/);
  }, 10000);
  it("when the box has changed since, the list says which words it belongs to", async () => {
    lists = { vr: [] };
    mount(); await search("vr");
    await waitFor(() => expect(none()).toBe("No source matches “vr”."));
    expect(screen.queryByTestId("find-for")).toBeNull();
    type("vrm thermals");
    expect(screen.getByTestId("find-for").textContent).toMatch(/These results are for “vr”/);
    expect(none()).toBe("No source matches “vr”.");
    await waitFor(() => expect(kept.stored("find")?.slots[CPU]?.q).toBe("vrm thermals"));
    expect(candidateCalls).toEqual(["vr"]);
  }, 10000);
  it("a kept query is restored and searched once; typing afterwards searches nothing", async () => {
    mount(); await search("ALPHA"); reload(); candidateCalls = [];
    mount(); await waitFor(() => expect(rows().length).toBeGreaterThan(0));
    const before = kept.puts("find").length;
    type("Memory"); await waitFor(() => expect(kept.puts("find").length).toBeGreaterThan(before)); await settle();
    expect(candidateCalls).toEqual(["ALPHA"]);
  }, 10000);
});

describe("round 3: 'no source matches' only when that is known", () => {
  it("the only match, added: it waits in To place, also on a fresh search", async () => {
    mount(); await search("unrated");
    await waitFor(() => expect(rows()).toEqual([S_BARE]));
    fireEvent.click(screen.getByTestId(`find-add-${S_BARE}`));
    await waitFor(() => expect(screen.queryByTestId("find-row")).toBeNull());
    expect(none()).toBe("The one source that matches “unrated” is waiting in To place.");
    await go();
    await waitFor(() => expect(none()).toBe("The one source that matches “unrated” is waiting in To place."));
    expect(screen.queryByTestId("find-waiting")).toBeNull();
  });
  it("matches that are all cited are said to be cited", async () => {
    lists = { vrm: [cand(1), cand(2)] };
    citedExtra = [idn(1), idn(2)];
    mount(); await search("vrm");
    await waitFor(() => expect(none()).toBe("All 2 sources that match “vrm” are cited in this document already."));
  });
  it("at the search's cap with nothing left: the first 25 are cited, more precise words, never 'no source matches'", async () => {
    const all = Array.from({ length: 25 }, (_, i) => cand(i + 1));
    lists = { vrm: all }; citedExtra = all.map((c) => c.id);
    mount(); await search("vrm");
    await waitFor(() => expect(none()).toBe("The first 25 matches for “vrm” are all cited in this document already, and the search shows no more than those. Use more precise words."));
  });
  it("at the cap with rows left: the list says there may be more; below the cap it does not", async () => {
    lists = { many: Array.from({ length: 25 }, (_, i) => cand(i + 1)), few: Array.from({ length: 24 }, (_, i) => cand(i + 1)) };
    mount(); await search("many");
    await waitFor(() => expect(screen.getByTestId("find-capped").textContent).toMatch(/at most 25 matches/));
    await search("few");
    await waitFor(() => expect(rows().length).toBe(24));
    expect(screen.queryByTestId("find-capped")).toBeNull();
  });
  it("a topic that is only inside another word is not named ('AI' in 'maintain')", async () => {
    hubs = ["AI"];
    const s = cand(1, "Sourdough: maintain your starter");
    lists = { starter: [s], AI: [s] };
    mount(); await search("starter");
    await waitFor(() => expect(rows()).toEqual([idn(1)]));
    expect(screen.getByTestId(`find-meta-${idn(1)}`).textContent).toBe("source");
    expect(screen.queryByTestId("find-aim")).toBeNull();
  });
});

describe("round 3: another person signs in, and none of the first one's words is sent", () => {
  const listed = async () => { mount(); await search("ALPHA"); await waitFor(() => expect(rows().length).toBeGreaterThan(0)); calls.length = 0; candidateCalls = []; };
  const wordsSent = () => calls.filter((c) => c.method !== "GET" || c.url.includes("/candidates"));
  const dropped = async () => {
    await waitFor(() => expect(boxValue()).toBe(""));
    expect(screen.queryByTestId("find-row")).toBeNull();
    expect(screen.queryByTestId("find-count")).toBeNull();
  };
  it("the typing pause: nothing is written, the box and the list are dropped", async () => {
    await listed(); whoMode = "other";
    type("ALICE-DRAFT");
    await dropped();
    expect(wordsSent()).toEqual([]);
    expect(JSON.stringify(calls)).not.toContain("ALICE-DRAFT");
  }, 10000);
  it("Search: nothing is written or searched, and the box and the list are dropped", async () => {
    await listed(); whoMode = "other";
    type("ALICE-DRAFT");
    fireEvent.click(screen.getByTestId("find-go"));
    await dropped();
    await settle();
    expect(JSON.stringify(calls)).not.toContain("ALICE-DRAFT");
    expect(wordsSent()).toEqual([]);
  });
  // the same words again are already kept, so no kept write stands between: only the search's own question stops them
  it("Search again with the words already kept: they are not searched, and everything is dropped", async () => {
    await listed(); whoMode = "other";
    fireEvent.click(screen.getByTestId("find-go"));
    await dropped();
    await settle();
    expect(candidateCalls).toEqual([]);
    expect(wordsSent()).toEqual([]);
  });
  it("closing the tool with a word still resting: nothing is written", async () => {
    await listed(); whoMode = "other";
    type("ALICE-DRAFT");
    cleanup(); await settle();
    await waitFor(() => expect(whoAsks()).toBeGreaterThan(0));
    await settle();
    expect(wordsSent()).toEqual([]);
  });
  it("who is signed in cannot be read: the search is not made and says so; the words stay", async () => {
    await listed(); whoMode = "fail";
    await search("Memory");
    const card = await screen.findByTestId("find-failure-card");
    expect(within(card).getByTestId("fc-what").textContent).toMatch(/could not check who is signed in/);
    expect(boxValue()).toBe("Memory");
    expect(wordsSent()).toEqual([]);
    whoMode = "same";
    fireEvent.click(within(card).getByTestId("fc-retry"));
    await waitFor(() => expect(candidateCalls).toContain("Memory"));
  });
});

describe("round 3: star and Save, and closing the tool", () => {
  it("Save: the page's state changes while who-am-I is asked: nothing is written", async () => {
    mount(); await search("unrated");
    await waitFor(() => expect((screen.getByTestId("save-fav") as HTMLButtonElement).disabled).toBe(false));
    let release!: () => void;
    whoGate = new Promise<void>((r) => { release = r; }); whoMode = "gate";
    const before = whoAsks();
    fireEvent.click(screen.getByTestId("save-fav"));
    await waitFor(() => expect(whoAsks()).toBeGreaterThan(before));
    act(() => { resetState(); });
    await act(async () => { release(); await new Promise((r) => setTimeout(r, 20)); });
    expect(calls.filter((c) => c.method === "POST" && c.url === "/workbench/contract/saved")).toEqual([]);
  });
  it("closing the tool aborts the search: no further read of the search route starts", async () => {
    hubs = Array.from({ length: 5 }, (_, i) => `Topic ${i}`);
    searchFail = "never"; FIND_READ_MS.ms = 400;
    mount(); await search("ALPHA");
    await waitFor(() => expect(candidateCalls.length).toBe(3));
    cleanup();
    await new Promise((r) => setTimeout(r, 700)); // past the read limit: an unaborted search would have started its other three reads by now
    expect(candidateCalls.length).toBe(3);
  });
});

// Round 4: the checks made after an await, and the flag that stops a late restore. Each test holds one request, changes what the check looks at, lets
// the request answer, and reads what left the page or what the panel says. No test here waits for a fixed time.
const flush = async () => { for (let i = 0; i < 10; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
// hold every request that matches; `seen` counts them, `release` lets them all answer
const holding = (match: (method: string, path: string, url: string) => boolean) => {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const h = { seen: 0, release: async () => { hold = null; release(); await flush(); } };
  hold = (m, p, u) => (match(m, p, u) ? (h.seen++, gate) : null);
  return h;
};
const held = (h: { seen: number }, n = 1) => waitFor(() => expect(h.seen).toBeGreaterThanOrEqual(n));
const SETTINGS = (m: string, p: string) => m === "GET" && p === "/workbench/settings";
const CANDIDATES = (_m: string, p: string) => p === "/workbench/documents/candidates";
const keptElsewhere = (q: string) => kept.mine().set(keptKey("find"), { value: { slots: { [CPU]: { q, recent: [q] } } }, version: 1 });
const loaded = async () => { await act(async () => { await loadKept(); }); await flush(); };

describe("round 4: a kept query that arrives late is not searched", () => {
  const early = async (first: () => void) => {
    keptElsewhere("stored words");
    const h = holding(SETTINGS);
    mount(); await held(h);
    first();
    await h.release(); await loaded();
    expect(candidateCalls).toEqual([]);
  };
  it("typed before the kept query was read: the stored words are not searched", async () => {
    await early(() => type("fresh words"));
    expect(boxValue()).toBe("fresh words");
  });
  it("the page's state is reset before the kept query was read: what is read afterwards is shown, not searched", async () => {
    await early(() => act(() => { resetState(); }));
    expect(boxValue()).toBe("stored words");
  });
  it("the box opened empty and a query kept elsewhere arrives later: it is shown, not searched", async () => {
    mount(); await loaded();
    keptElsewhere("from another browser"); forgetSettingsRead();
    await loaded();
    await waitFor(() => expect(boxValue()).toBe("from another browser"));
    expect(candidateCalls).toEqual([]);
  });
});

describe("round 4: after each wait, Add, the count and the search look again", () => {
  const listed = async () => { mount(); await search("unrated"); await waitFor(() => expect(rows()).toEqual([S_BARE])); };
  const add = () => fireEvent.click(screen.getByTestId(`find-add-${S_BARE}`));
  const reset = () => act(() => { resetState(); });
  const searchReads = () => calls.filter((c) => c.url.startsWith("/workbench/documents/candidates")).length; // requests that left, answered or not
  it("reset while what the document cites is read: nothing is said about the old page's source, and nobody is asked who", async () => {
    await listed();
    citedExtra = [S_BARE];
    const h = holding((m, p) => m === "GET" && p === "/workbench/documents/references");
    add(); await held(h);
    const asks = whoAsks();
    reset(); await h.release();
    expect(screen.queryByTestId("find-said")).toBeNull();
    expect(whoAsks()).toBe(asks);
  });
  it("reset while the write is being refused as already waiting: nothing is said", async () => {
    await listed();
    postMode = { status: 409, body: { error: "this cite is already waiting in this document", detail: { pending_ref_id: "9e000000-0000-4000-8000-000000000001" } } };
    const h = holding((m, p) => m === "POST" && p === "/workbench/contract/documents/pending-refs");
    add(); await held(h);
    reset(); await h.release();
    expect(screen.queryByTestId("find-said")).toBeNull();
  });
  it("reset while a lost answer is read back: nothing is said", async () => {
    await listed();
    postMode = "drop"; postLanded = true;
    const h = holding((m, p) => m === "GET" && p === "/workbench/contract/documents/pending-refs" && posts().length > 0);
    add(); await held(h);
    reset(); await h.release();
    expect(screen.queryByTestId("find-said")).toBeNull();
  });
  it("the tool is closed while who is signed in is asked: nothing is added", async () => {
    await listed();
    const h = holding((_m, p) => p === "/workbench/workspace/whoami");
    add(); await held(h);
    cleanup(); await h.release();
    expect(posts()).toEqual([]);
  });
  it("the tool is closed while the queue's number is read: the number is not reported", async () => {
    await listed();
    const h = holding((m, p) => m === "GET" && p === "/workbench/contract/documents/pending-refs" && posts().length > 0);
    add(); await held(h);
    cleanup(); await h.release();
    expect(queuedTotals).toEqual([]);
  });
  it("the tool is closed while the search's first reads are out: nobody is asked who afterwards", async () => {
    mount(); await loaded();
    const h = holding((_m, p) => p === "/workbench/contract/documents/coverage");
    await search("ALPHA"); await held(h);
    await waitFor(() => expect(kept.puts("find").length).toBeGreaterThan(0));
    await settle(); await flush();
    const asks = whoAsks();
    cleanup(); await flush();
    expect(whoAsks()).toBe(asks);
  });
  it("a newer search while the older one is out: the older one's end is not shown as a failure", async () => {
    mount(); await loaded();
    const h = holding(CANDIDATES);
    await search("ALPHA"); await held(h);
    await search("Memory"); await flush();
    expect(screen.queryByTestId("find-failure-card")).toBeNull();
    expect(screen.getByTestId("find-busy")).toBeTruthy();
    await h.release();
  });
  it("an older search whose typed words had answered never puts its list up while the newer one is out", async () => {
    hubs = ["Cooling"];
    mount(); await loaded();
    const h = holding((_m, p, u) => p === "/workbench/documents/candidates" && u.includes("q=Cooling")); // the topic search stays out, the typed words answer
    await search("ALPHA"); await held(h);
    await flush();
    await search("Memory"); await held(h, 2); await flush();
    expect(screen.queryByTestId("find-count")).toBeNull();
    expect(screen.getByTestId("find-busy")).toBeTruthy();
    await h.release();
  });
  it("another person is found while a search is out: no further topic is searched and no failure is shown to them", async () => {
    hubs = Array.from({ length: 5 }, (_, i) => `Topic ${i}`);
    mount(); await loaded();
    const h = holding(CANDIDATES);
    await search("ALPHA"); await held(h, 3);
    whoMode = "other";
    type("ALPHA more");
    await waitFor(() => expect(boxValue()).toBe(""), { timeout: 3000 });
    await h.release();
    expect(screen.queryByTestId("find-failure-card")).toBeNull();
    expect(screen.queryByTestId("find-busy")).toBeNull();
    expect(searchReads()).toBe(3);
  });
  it("the page's state is reset while a search is out: no further topic is searched and no failure is shown", async () => {
    hubs = Array.from({ length: 5 }, (_, i) => `Topic ${i}`);
    mount(); await loaded();
    const h = holding(CANDIDATES);
    await search("ALPHA"); await held(h, 3);
    reset(); await h.release();
    expect(screen.queryByTestId("find-failure-card")).toBeNull();
    expect(screen.queryByTestId("find-row")).toBeNull();
    expect(searchReads()).toBe(3);
  });
});

// ── the four documents used last (review 1, R1). The fake stores the keys in the database's order, so only the stored counter can say which was used last. ──
const DOCS = ["a", "bb", "ccc", "a-long-name", "e"].map((n) => `documents/k-a/${n}.md`);
const [A1, B2, C3, LONG, E5] = DOCS;
const newPage = () => { cleanup(); act(() => { resetState(); }); forgetSettingsRead(); };
const openDoc = async (path: string) => { mount(path); await loaded(); await settle(); };
const useDoc = async (path: string, q: string) => { newPage(); await openDoc(path); await search(q); await waitFor(() => expect(kept.stored("find")?.slots[path]?.q).toBe(q)); };
const storedDocs = () => Object.keys(kept.stored("find")!.slots).sort();
const findPuts = () => kept.puts("find").length;
// another tab (or browser) of the same person writes: the server's copy and version move, this page's memory does not
const otherTab = (change: (slots: Record<string, any>) => void) => {
  const row = kept.mine().get(keptKey("find")) as { value: { slots: Record<string, any> }; version: number };
  const slots = JSON.parse(JSON.stringify(row.value.slots));
  change(slots);
  kept.mine().set(keptKey("find"), { value: { slots }, version: row.version + 1 });
};
const uses = () => Object.fromEntries(Object.entries(kept.stored("find")!.slots).map(([k, s]: [string, any]) => [k, s.u]));
const fourUsed = async () => { for (const [d, q] of [[A1, "qa"], [B2, "qb"], [C3, "qc"], [LONG, "yesterday"]]) await useDoc(d, q); };

describe("the four documents used last", () => {
  const othersNewer = () => otherTab((s) => { let u = 10; for (const d of [B2, C3, LONG]) s[d] = { ...s[d], u: u++ }; });
  const reopen = async () => { cleanup(); await openDoc(A1); await waitFor(() => expect(boxValue()).toBe("qa")); await settle(); };
  it("reopened with no reload after another device used three others: the use is judged on the account, and written once", async () => {
    await fourUsed(); await useDoc(A1, "qa"); cleanup(); othersNewer(); const before = findPuts();
    await reopen();
    expect(findPuts()).toBe(before + 1);
    expect(uses()[A1]).toBeGreaterThan(uses()[LONG] as number);
  });
  it("reopened with no reload while the account's read is slow: nothing is written before it lands", async () => {
    await fourUsed(); await useDoc(A1, "qa"); cleanup(); othersNewer(); const before = findPuts();
    const h = holding(SETTINGS); mount(A1); await held(h); await settle();
    expect(findPuts()).toBe(before);
    await h.release(); await loaded(); await settle();
    expect(findPuts()).toBe(before + 1);
  });
  it("another person, or a sign-out, during that wait: nothing is written", async () => {
    await fourUsed(); await useDoc(A1, "qa"); cleanup(); othersNewer(); const before = findPuts();
    const h = holding(SETTINGS); mount(A1); await held(h); await settle();
    act(() => { resetState(); });
    await h.release(); await settle();
    expect(findPuts()).toBe(before);
  });
  it("that read fails: the use is written anyway, over the account's newer copy", async () => {
    await fourUsed(); await useDoc(A1, "qa"); cleanup(); othersNewer();
    let failed = 0;
    hold = (m, p) => (m === "GET" && p === "/workbench/settings" && failed === 0 ? (failed++, Promise.reject(new TypeError("network"))) : null);
    await reopen();
    expect(failed).toBe(1);
    expect(uses()[A1]).toBeGreaterThan(uses()[LONG] as number);
    expect(storedDocs()).toEqual([A1, B2, C3, LONG].sort());
  });
  it("that read fails after another device changed this document's words: the use never brings the old words back", async () => {
    await fourUsed(); await useDoc(A1, "qa"); cleanup(); othersNewer(); otherTab((s) => { s[A1] = { ...s[A1], q: "theirs", recent: ["theirs"] }; });
    let failed = 0;
    hold = (m, p) => (m === "GET" && p === "/workbench/settings" && failed === 0 ? (failed++, Promise.reject(new TypeError("network"))) : null);
    mount(A1); await settle();
    expect(failed).toBe(1);
    expect(kept.stored("find")!.slots[A1].q).toBe("theirs");
    expect(uses()[A1]).toBeGreaterThan(uses()[LONG] as number);
  });
  it("that read fails after another device dropped this document: the refused write is laid over theirs with the document back in", async () => {
    await fourUsed(); await useDoc(A1, "qa"); cleanup(); otherTab((s) => { delete s[A1]; });
    let failed = 0;
    hold = (m, p) => (m === "GET" && p === "/workbench/settings" && failed === 0 ? (failed++, Promise.reject(new TypeError("network"))) : null);
    mount(A1); await settle();
    expect(failed).toBe(1);
    expect(kept.stored("find")!.slots[A1]?.q).toBe("qa");
  });
  it("reopened with no reload after another device cleared this document's box: nothing is written", async () => {
    await fourUsed(); await useDoc(A1, "qa"); cleanup(); othersNewer(); otherTab((s) => { s[A1] = { ...s[A1], q: "" }; }); const before = findPuts();
    mount(A1); await loaded(); await settle();
    expect(findPuts()).toBe(before);
    expect(boxValue()).toBe("");
  });
  it("opening a cleared box writes nothing even when the account cannot be read", async () => {
    kept.mine().set(keptKey("find"), { value: { slots: { [A1]: { q: "", recent: ["x"], u: 1 }, [B2]: { q: "qb", recent: ["qb"], u: 2 } } }, version: 1 });
    await openDoc(A1); cleanup();
    let failed = 0;
    hold = (m, p) => (m === "GET" && p === "/workbench/settings" && failed === 0 ? (failed++, Promise.reject(new TypeError("network"))) : null);
    mount(A1); await settle();
    expect(failed).toBe(1);
    expect(findPuts()).toBe(0);
  });
  it("opening a document whose box was cleared writes nothing", async () => {
    kept.mine().set(keptKey("find"), { value: { slots: { [A1]: { q: "", recent: ["x"], u: 1 }, [B2]: { q: "qb", recent: ["qb"], u: 2 } } }, version: 1 });
    await openDoc(A1); await settle();
    expect(findPuts()).toBe(0);
  });
  it("a fifth document after a reload each time replaces the oldest, not the longest path", async () => {
    await fourUsed();
    await useDoc(E5, "today");
    expect(storedDocs()).toEqual([B2, C3, LONG, E5].sort());
    newPage(); await openDoc(LONG);
    await waitFor(() => expect(boxValue()).toBe("yesterday"));
  });
  it("opening a document whose query is put back is a use: one write, none when it is already the one used last", async () => {
    await fourUsed();
    newPage(); const before = findPuts();
    await openDoc(A1); await waitFor(() => expect(boxValue()).toBe("qa")); await settle();
    expect(findPuts()).toBe(before + 1);
    expect(uses()[A1]).toBeGreaterThan(uses()[LONG]);
    newPage(); await openDoc(A1); await waitFor(() => expect(boxValue()).toBe("qa")); await settle();
    expect(findPuts()).toBe(before + 1);
    await useDoc(E5, "today");
    expect(storedDocs()).toEqual([A1, C3, LONG, E5].sort()); // bb, not the one just opened
  });
  it("without a reload: opened, then a fifth is searched", async () => {
    await fourUsed();
    newPage(); await openDoc(A1); await waitFor(() => expect(boxValue()).toBe("qa"));
    cleanup(); await openDoc(E5); await search("today");
    expect(storedDocs()).toEqual([A1, C3, LONG, E5].sort());
  });
  it("the kept words typed again before they were read, then searched: that counts as a use", async () => {
    await fourUsed();
    newPage();
    const h = holding(SETTINGS);
    mount(A1); await held(h); type("qa");   // typed first, so nothing is restored
    await h.release(); await loaded(); await go();
    await useDoc(E5, "today");
    expect(storedDocs()).toContain(A1);
  });
  it("a value kept before there was an order is accepted, and an open gives it one", async () => {
    const slot = (q: string) => ({ q, recent: [q] });
    kept.mine().set(keptKey("find"), { value: { slots: { [A1]: slot("qa"), [B2]: slot("qb"), [C3]: slot("qc"), [LONG]: slot("yesterday") } }, version: 1 });
    await openDoc(LONG); await waitFor(() => expect(boxValue()).toBe("yesterday")); await settle();
    expect(uses()[LONG]).toBe(1);
    await useDoc(E5, "today");
    expect(storedDocs()).toContain(LONG);
    expect(storedDocs()).toContain(E5);
    expect(storedDocs().length).toBe(4);
  });
  it("two tabs: an open in one does not replace newer words the other kept for the same document, or for another", async () => {
    await useDoc(A1, "qa"); await useDoc(B2, "qb"); // this page holds both
    otherTab((s) => { s[A1] = { q: "newer in the other tab", recent: ["newer in the other tab"], u: 3 }; s[C3] = { q: "third", recent: ["third"], u: 4 }; });
    cleanup(); mount(A1); await settle();
    await waitFor(() => expect(kept.stored("find")!.slots[A1] as any).toMatchObject({ q: "newer in the other tab", u: 5 }));
    expect(kept.stored("find")!.slots[C3]?.q).toBe("third");
    expect(kept.stored("find")!.slots[B2]?.q).toBe("qb");
    await waitFor(() => expect(boxValue()).toBe("newer in the other tab"));
  });
  it("two tabs: after this page's own write went through, an open still takes the other tab's newer words", async () => {
    await useDoc(A1, "qa");
    cleanup(); await openDoc(B2); await search("qb");   // same page: nothing is dropped from memory between
    otherTab((s) => { s[A1] = { ...s[A1], q: "newer in the other tab" }; });
    cleanup(); mount(A1); await settle();
    await waitFor(() => expect((kept.stored("find")!.slots[A1] as any).u).toBeGreaterThan(uses()[B2] as number));
    expect(kept.stored("find")!.slots[A1]?.q).toBe("newer in the other tab");
  });
  it("two tabs: an open of a document the other tab has since replaced puts it back as used", async () => {
    await useDoc(A1, "qa"); await useDoc(B2, "qb");
    otherTab((s) => { delete s[A1]; });
    cleanup(); mount(A1); await settle();
    await waitFor(() => expect(kept.stored("find")!.slots[A1]?.q).toBe("qa"));
    expect(kept.stored("find")!.slots[B2]?.q).toBe("qb");
    expect(boxValue()).toBe("qa");
  });
  it("two tabs: after a repeated search that wrote nothing, a later write keeps what the other tab added", async () => {
    await useDoc(A1, "qa");
    const before = findPuts();
    await go(); expect(findPuts()).toBe(before);
    otherTab((s) => { s[C3] = { q: "third", recent: ["third"], u: 9 }; });
    forgetSettingsRead(); await loaded();
    await search("changed");
    await waitFor(() => expect(kept.stored("find")!.slots[A1]?.q).toBe("changed"));
    expect(kept.stored("find")!.slots[C3]?.q).toBe("third");
  });
  it("two tabs: after a write that failed, a later write keeps what the other tab added", async () => {
    await useDoc(A1, "qa");
    kept.down = 500; await search("not saved"); await settle(); kept.down = 0;
    otherTab((s) => { s[C3] = { q: "third", recent: ["third"], u: 9 }; });
    forgetSettingsRead(); await loaded();
    await search("saved now");
    await waitFor(() => expect(kept.stored("find")!.slots[A1]?.q).toBe("saved now"));
    expect(kept.stored("find")!.slots[C3]?.q).toBe("third");
  });
  it("another person signed in: opening a document writes nothing", async () => {
    await fourUsed();
    newPage(); const before = findPuts(), was = JSON.stringify(kept.stored("find"));
    whoMode = "other";
    mount(A1); await loaded(); await settle(); await flush();
    expect(findPuts()).toBe(before);
    expect(JSON.stringify(kept.stored("find"))).toBe(was);
    expect(candidateCalls.length).toBe(0);
  });
});

describe("review 1: nothing untrue on the screen", () => {
  const first = async () => { mount(); await search("unrated"); await waitFor(() => expect(rows()).toEqual([S_BARE])); };
  const add = () => fireEvent.click(screen.getByTestId(`find-add-${S_BARE}`));
  const card = () => screen.getByTestId(`find-fail-${S_BARE}`);
  const EARLIER = /An earlier try got no answer, so it may already have been added: look in To place under References\./;
  // every failure a retry can meet after a lost Add: its own cause and its own "can you fix it" stay; only "not added" is taken back
  it.each([
    ["the cites cannot be read", () => { holdersFail = true; }, /could not be checked that it is not cited/, /Not by you: this is on the server\. Trying again in a moment may work\./, / Retry reads it again\./],
    ["who is signed in cannot be read", () => { whoMode = "fail"; }, /could not check who is signed in/, /Trying again in a moment may work\./, / Retry asks again\./],
    ["the person is signed out", () => { whoMode = "out"; }, /you are signed out/, /Yes: sign in again/, null],
    ["somebody else is signed in", () => { whoMode = "other"; }, /could not confirm that you are still the person/, /Reopen the document as yourself/, null],
    ["the write is refused", () => { postMode = { status: 400 }; }, /the server did not accept it/, /not in your settings/, / Retry asks once more\./],
    ["To place is full", () => { postMode = { status: 409, body: { error: "full" } }; }, /the To place list of this document is full/, /Yes: place or remove some cites/, / The source stays in this list\./],
    ["the source is gone", () => { postMode = { status: 404 }; }, /that source is not available any more/, /removed or hidden/, / Search again to refresh the list\./],
  ] as const)(
    "after a lost answer, a retry where %s keeps that cause and never says that nothing was added", async (_n, broken, cause, fix, tail) => {
      await first(); fastFor(); postMode = "drop";
      add();
      await waitFor(() => expect(within(card()).getByTestId("fc-what").textContent).toMatch(/does not show it yet, so this may or may not have been added/), { timeout: 3000 });
      expect(card().textContent).not.toMatch(/Nothing was added|Not added/);
      postMode = "ok"; broken();
      fireEvent.click(within(card()).getByTestId("fc-retry"));
      await waitFor(() => expect(within(card()).getByTestId("fc-what").textContent).toMatch(cause));
      expect(within(card()).getByTestId("fc-what").textContent).toMatch(/This try did not add it: /);
      expect(card().textContent).toMatch(fix);
      expect(card().textContent).toMatch(EARLIER);
      if (tail) expect(card().textContent).toMatch(tail);
      expect(card().textContent).not.toMatch(/Nothing was added|Not added|could not be checked since/);
    });
  it("after a lost answer, a retry that finds the source cited does not say that nothing was added", async () => {
    await first(); fastFor(); postMode = "drop"; postLanded = true; pendingGetFail = true;
    add();
    await waitFor(() => expect(within(card()).getByTestId("fc-what").textContent).toMatch(/could not be checked since/), { timeout: 3000 });
    citedExtra = [S_BARE];
    fireEvent.click(within(card()).getByTestId("fc-retry"));
    await waitFor(() => expect(screen.getByTestId("find-said").textContent).toMatch(/is already cited in this document, so it was not added this time\./));
    expect(screen.getByTestId("find-said").textContent).not.toMatch(/nothing was added/i);
  });
  it("with no unanswered try before it, a failure still says that nothing was added", async () => {
    await first(); fastFor(); postMode = { status: 404 };
    add();
    await waitFor(() => expect(within(card()).getByTestId("fc-what").textContent).toMatch(/Not added: that source is not available any more/));
    expect(card().textContent).toMatch(/Nothing was added\. Search again/);
    expect(card().textContent).not.toMatch(EARLIER);
  });
  it("a repeated search fails and the box then changes: the old list still says which words it belongs to", async () => {
    mount(); await search("ALPHA"); await waitFor(() => expect(rows().length).toBeGreaterThan(0));
    searchFail = "500"; await go(); await screen.findByTestId("find-failure-card");
    type("Memory");
    expect(screen.getByTestId("find-for").textContent).toMatch(/These results are for “ALPHA”/);
  });
  it("Search pressed before the kept query was read, on a box an earlier mount filled: the words are searched once", async () => {
    const h = holding(SETTINGS);
    mount(); await held(h); type("vrm");
    await waitFor(() => expect(whoAsks()).toBeGreaterThan(0), { timeout: 3000 });
    cleanup(); candidateCalls = [];
    mount(); expect(boxValue()).toBe("vrm");
    await go();
    await h.release(); await loaded(); await settle();
    expect(candidateCalls.filter((q) => q === "vrm").length).toBe(1);
  });
});

describe("house rules", () => {
  it("a private title is never in the page title or in browser storage", async () => {
    const MARK = "PRIVATE-FIND-TITLE-7731";
    lists = { ALPHA: [cand(1, MARK)] };
    mount();
    await search("ALPHA");
    await waitFor(() => expect(screen.getByTestId(`find-title-${idn(1)}`).textContent).toBe(MARK));
    fireEvent.click(screen.getByTestId("save-fav"));
    expect(document.title).not.toContain(MARK);
    expect(JSON.stringify({ ...window.localStorage })).not.toContain(MARK);
    expect(JSON.stringify({ ...window.sessionStorage })).not.toContain(MARK);
    expect(JSON.stringify({ ...window.localStorage })).not.toContain("ALPHA");
    expect(window.location.href).not.toContain("ALPHA");
  });
  it("no native select or datalist, and no browser storage, in the files of this tool", () => {
    for (const f of ["FindSources.tsx", "find-data.ts"]) {
      const src = readFileSync(`src/screens/document-editor/${f}`, "utf8");
      expect(src).not.toMatch(/<select|<datalist|localStorage|sessionStorage|indexedDB|document\.cookie/);
    }
    expect(readdirSync("src/screens/document-editor")).toContain("find.css");
  });
  it("find.css is scoped: every selector starts with .fs", () => {
    const css = readFileSync("src/screens/document-editor/find.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const sels = [...css.matchAll(/(?:^|[}])\s*([^{}]+)\{/g)].flatMap((m) => m[1].split(",").map((s) => s.trim())).filter(Boolean);
    expect(sels.length).toBeGreaterThan(5);
    for (const s of sels) expect(s).toMatch(/^\.fs(\s|$)/);
  });
  it("another person's page: the kept query of the first is not shown to the second, and the box is empty", async () => {
    mount();
    await search("ALPHA");
    cleanup();
    act(() => { resetState(); });
    kept.as("bob");
    mount();
    await new Promise((r) => setTimeout(r, 30));
    expect((screen.getByTestId("find-q") as HTMLInputElement).value).toBe("");
  });
});
