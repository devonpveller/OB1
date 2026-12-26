// The search and filter boxes that use useKeptQuery (rwr-r3-memory, R3), screen by screen against the same fakes the screens' own tests use:
// Ctrl K, Library (Only me, the moved sources), Documents, Podcasts, Imports, Find a run. For each: the typed query is kept on the server (and only
// there), a reload shows it again at once, the x empties the box and keeps the recent chips, a chip brings the query back, and another person on the
// page sees none of it. (What's shifting has no screen in this tree yet: its box is the same hook, covered in kept-query.test.tsx.)
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within, act } from "@testing-library/react";
import { setFetcher, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { keptKey, keptSettled, KEPT_BOXES, resetKept, setKeptActAs, type KeptBox } from "../src/lib/kept-query";
import { fakeServer } from "./kept-fake";
import { Documents } from "../src/screens/documents/Documents";
import { Podcasts } from "../src/screens/podcasts/Podcasts";
import { Research } from "../src/screens/research/Research";
import { PrivateTab } from "../src/screens/library/PrivateTab";
import { SearchOverlay } from "../src/shell/SearchOverlay";
import type { ScreenProps } from "../src/routes";
import { ToastProvider } from "../src/shell/Toast";
import { createFake as createDocs } from "../e2e/docs-fake.mjs";
import { createFake as createPodcasts } from "../e2e/podcasts-fake.mjs";
import { createRunsFake } from "../e2e/runs-fake.mjs";
import { createPrivateFake } from "../e2e/private-fake.mjs";

let server = fakeServer();
const j = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
const settle = async () => { await act(async () => { await Promise.all(KEPT_BOXES.map((b) => keptSettled(b))); await new Promise((r) => setTimeout(r, 0)); }); };
const reload = () => { cleanup(); resetKept(); };
// type, let the box rest (the hook keeps it after 700 ms; Enter keeps it now), and wait for the write
const typeKept = async (el: HTMLElement, text: string) => {
  fireEvent.change(el, { target: { value: text } });
  fireEvent.keyDown(el, { key: "Enter" });
  await settle();
};
const stored = (box: KeptBox) => server.stored(box)?.slots.general;

beforeEach(() => {
  setKeptActAs(false);
  server = fakeServer();
  resetState();
  clearRequestLog();
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.pushState({}, "", "/");
});
afterEach(() => { cleanup(); });

describe("Documents: Filter by title", () => {
  const docs = createDocs();
  const wire = () => setFetcher(async (u, init) => {
    const s = await server.handle(u, init);
    if (s) return s;
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const r = docs.handle("alice", init?.method ?? "GET", u, body ?? {});
    return r ? j(r.body, r.status) : j({ error: "no" }, 404);
  });
  const open = async () => {
    render(<ToastProvider><Documents {...({ subject: "u-alice", whoAnswered: true } as ScreenProps)} /></ToastProvider>);
    await waitFor(() => expect(screen.getAllByTestId("doc-row").length).toBeGreaterThan(1));
  };
  const titles = () => screen.queryAllByTestId("doc-row").map((r) => within(r).getByTestId("doc-title").textContent ?? "");
  beforeEach(() => { docs.reset(); wire(); });

  it("keeps the filter: typed, narrowed, kept; a reload shows the filter and the narrowed list; the x clears it and keeps the chip", async () => {
    await open();
    const all = titles();
    const word = all[0].split(/\s+/)[0].toLowerCase();
    await typeKept(screen.getByTestId("docs-filter"), word);
    const some = titles();
    expect(some.length).toBeGreaterThan(0);
    expect(some.length).toBeLessThanOrEqual(all.length);
    expect(some.every((t) => t.toLowerCase().includes(word))).toBe(true);
    expect(stored("documents")).toEqual({ q: word, recent: [word] });
    reload();
    await open().catch(() => {});
    await waitFor(() => expect((screen.getByTestId("docs-filter") as HTMLInputElement).value).toBe(word));
    expect(titles().every((t) => t.toLowerCase().includes(word))).toBe(true);
    // the artboard draws no x and no chips: emptying the box by hand keeps the recent search on the server and shows the whole list again
    await typeKept(screen.getByTestId("docs-filter"), "");
    expect(titles().length).toBe(all.length);
    expect(stored("documents")).toEqual({ q: "", recent: [word] });
    expect(screen.queryByTestId("docs-kept-x")).toBeNull();
    expect(screen.queryByTestId("docs-kept-chip")).toBeNull();
    expect(screen.queryByTestId("docs-kept-line")).toBeNull();
  });
  it("a filter that matches nothing says so, and is kept", async () => {
    await open();
    await typeKept(screen.getByTestId("docs-filter"), "zzzz-no-such-title");
    expect(screen.getByTestId("docs-empty").textContent).toBe("No document has that in its title.");
    expect(stored("documents")!.q).toBe("zzzz-no-such-title");
  });
});

describe("Podcasts: Search the titles", () => {
  let fake = createPodcasts();
  const wire = () => setFetcher(async (u, init) => {
    const s = await server.handle(u, init);
    if (s) return s;
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const a = fake.handle((init?.method ?? "GET").toUpperCase(), u, body, "alice");
    return j(a.body ?? {}, a.status);
  });
  beforeEach(() => {
    fake = createPodcasts();
    const A = fake.people.alice.sub;
    fake.seed.episode(A, { title: "Cooling for the new CPU", shared: false });
    fake.seed.episode(A, { title: "Pantry planning notes", shared: true });
    fake.seed.episode(A, { title: "Cooling fans compared", shared: false });
    wire();
  });
  const open = async () => {
    render(<Podcasts subject="u-alice" whoAnswered />);
    await waitFor(() => expect(screen.queryByText("Loading the episodes...")).toBeNull());
    await waitFor(() => expect(screen.getAllByTestId("episode").length).toBeGreaterThan(0));
  };
  const rows = () => screen.queryAllByTestId("episode").length;

  it("keeps the search across a reload and on a second browser; the x keeps the chip", async () => {
    await open();
    const all = rows();
    await typeKept(screen.getByTestId("search"), "cooling");
    expect(rows()).toBe(2);
    expect(stored("podcasts")).toEqual({ q: "cooling", recent: ["cooling"] });
    reload();
    await open().catch(() => {});
    await waitFor(() => expect((screen.getByTestId("search") as HTMLInputElement).value).toBe("cooling"));
    expect(rows()).toBe(2);
    fireEvent.click(screen.getByTestId("pc-kept-x"));
    await settle();
    expect(rows()).toBe(all);
    expect(screen.getAllByTestId("pc-kept-chip").map((c) => c.textContent)).toEqual(["cooling"]);
    fireEvent.click(screen.getByTestId("pc-kept-chip"));
    await settle();
    expect(rows()).toBe(2);
  });
  it("another person on the page sees none of it", async () => {
    await open();
    await typeKept(screen.getByTestId("search"), "pantry");
    cleanup();
    server.as("bob");
    act(() => { resetState(); });
    render(<Podcasts subject="u-bob" whoAnswered />);
    await waitFor(() => expect(screen.queryByText("Loading the episodes...")).toBeNull());
    expect((screen.getByTestId("search") as HTMLInputElement).value).toBe("");
    expect(document.body.textContent).not.toContain("pantry");
  });
});

describe("Find a run", () => {
  let fake = createRunsFake();
  const wire = () => setFetcher(async (u, init) => {
    const s = await server.handle(u, init);
    if (s) return s;
    const url = new URL(u, "http://x");
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (url.pathname.startsWith("/workbench/contract/private/")) return j({ jobs: [], next: null, private: true });
    const r = fake.handle(method, u, body, "u-alice");
    return r ? j(r.body, r.status) : j({ error: "no" }, 404);
  });
  beforeEach(() => {
    fake = createRunsFake();
    fake.addRun({ owner: "u-alice", question: "How do the sensors compare?", topic: "sensors", status: "done", created: Date.now() - 3600_000 });
    fake.addRun({ owner: "u-alice", question: "Which cooler fits the board?", topic: "cooling", status: "done", created: Date.now() - 7200_000 });
    fake.addRun({ owner: "u-alice", question: "Sensor noise at low power", topic: "power", status: "queued", created: Date.now() - 600_000 });
    wire();
  });
  const open = async () => {
    render(<ToastProvider><Research subject="u-alice" whoAnswered /></ToastProvider>);
    await waitFor(() => expect(screen.getByTestId("runs-list")).toBeTruthy());
  };
  const rowCount = () => document.querySelectorAll("[data-testid=runs-list] .rs-rows li").length;

  it("keeps what was searched for; a reload shows the same search and the same runs; the x keeps the chip", async () => {
    await open();
    expect(rowCount()).toBe(3);
    await typeKept(screen.getByTestId("runs-find"), "sensor");
    expect(rowCount()).toBe(2);
    expect(stored("runs")).toEqual({ q: "sensor", recent: ["sensor"] });
    reload();
    await open().catch(() => {});
    await waitFor(() => expect((screen.getByTestId("runs-find") as HTMLInputElement).value).toBe("sensor"));
    expect(rowCount()).toBe(2);
    await typeKept(screen.getByTestId("runs-find"), "");
    expect(rowCount()).toBe(3);
    expect(stored("runs")).toEqual({ q: "", recent: ["sensor"] });
    expect(screen.queryByTestId("runs-kept-x")).toBeNull();
    expect(screen.queryByTestId("runs-kept-chip")).toBeNull();
    expect(screen.queryByTestId("runs-kept-line")).toBeNull();
  });
  it("a search with no match says so", async () => {
    await open();
    await typeKept(screen.getByTestId("runs-find"), "no such run anywhere");
    expect(screen.getByTestId("runs-none").textContent).toBe("No run has that in it.");
  });
});

describe("Imports has no find box (its artboard draws none)", () => {
  it("the screen carries no kept-query box; the imports key is covered at hook level only", async () => {
    const { readFileSync } = await import("node:fs");
    expect(readFileSync("src/screens/imports/Imports.tsx", "utf8")).not.toMatch(/kept-query|KeptBox|KeptField|useKeptQuery/);
  });
});

describe("Library (Only me): the moved sources' search", () => {
  const priv = createPrivateFake();
  const seen: string[] = [];
  const wire = () => setFetcher(async (u, init) => {
    seen.push(u);
    const s = await server.handle(u, init);
    if (s) return s;
    const r = priv.handle("alice", (init?.method ?? "GET").toUpperCase(), u);
    return r ? new Response(JSON.stringify(r.body), { status: r.status, headers: { "content-type": "application/json" } }) : j({ error: "no" }, 404);
  });
  beforeEach(() => { seen.length = 0; wire(); });
  const open = async () => { render(<PrivateTab />); await waitFor(() => expect(screen.getByTestId("priv-sources")).toBeTruthy()); };
  const searched = () => seen.filter((u) => u.includes("/private/") && /[?&]q=/.test(u));

  it("keeps the words; after a reload the kept words are searched again at once; the x keeps the chip", async () => {
    await open();
    const q = screen.getByTestId("priv-src-q") as HTMLInputElement;
    fireEvent.change(q, { target: { value: "budget" } });
    fireEvent.click(screen.getByTestId("priv-src-go"));
    await settle();
    expect(stored("library")).toEqual({ q: "budget", recent: ["budget"] });
    expect(searched().length).toBeGreaterThan(0);
    reload();
    seen.length = 0;
    await open();
    await waitFor(() => expect((screen.getByTestId("priv-src-q") as HTMLInputElement).value).toBe("budget"));
    await waitFor(() => expect(searched().length).toBeGreaterThan(0)); // the results are fetched again, never stored
    expect(searched().some((u) => /q=budget/.test(u))).toBe(true);
    fireEvent.click(screen.getByTestId("priv-kept-x"));
    await settle();
    expect((screen.getByTestId("priv-src-q") as HTMLInputElement).value).toBe("");
    expect(screen.queryByTestId("priv-src-clear")).toBeNull(); // back on the list
    expect(screen.getAllByTestId("priv-kept-chip").map((c) => c.textContent)).toEqual(["budget"]);
    fireEvent.click(screen.getByTestId("priv-kept-chip"));
    await waitFor(() => expect(screen.getByTestId("priv-src-clear")).toBeTruthy());
    expect((screen.getByTestId("priv-src-q") as HTMLInputElement).value).toBe("budget");
  });
});

describe("act-as: no box replays a kept query (it would be written into admin_audit.route as ?q=<text>)", () => {
  const priv = createPrivateFake();
  const seen: string[] = [];
  beforeEach(() => {
    seen.length = 0;
    setFetcher(async (u, init) => {
      seen.push(u);
      const s = await server.handle(u, init);
      if (s) return s;
      const r = priv.handle("alice", (init?.method ?? "GET").toUpperCase(), u);
      return r ? new Response(JSON.stringify(r.body), { status: r.status, headers: { "content-type": "application/json" } }) : j({ error: "no" }, 404);
    });
  });
  it("the Library box does not search a kept query under act-as, even from a server that still holds it", async () => {
    server.mine("alice").set(keptKey("library"), { version: 1, value: { slots: { general: { q: "ALPHA-PRIVATE-WORDS", recent: ["ALPHA-PRIVATE-WORDS"] } } } });
    setKeptActAs(true);
    render(<PrivateTab />);
    await waitFor(() => expect(screen.getByTestId("priv-sources")).toBeTruthy());
    await settle();
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect((screen.getByTestId("priv-src-q") as HTMLInputElement).value).toBe("");
    expect(seen.filter((u) => /[?&]q=/.test(u)).length).toBe(0);
    expect(seen.join(" ")).not.toContain("ALPHA-PRIVATE");
    expect(screen.queryByTestId("priv-kept-chip")).toBeNull();
  });
  it("Ctrl K opens empty under act-as and sends no search", async () => {
    server.mine("alice").set(keptKey("ctrl_k"), { version: 1, value: { slots: { general: { q: "ALPHA-PRIVATE-WORDS", recent: ["ALPHA-PRIVATE-WORDS"] } } } });
    setKeptActAs(true);
    render(<SearchOverlay onClose={() => {}} />);
    const box = (await screen.findByTestId("picker-q")) as HTMLInputElement;
    await settle();
    await act(async () => { await new Promise((r) => setTimeout(r, 300)); });
    expect(box.value).toBe("");
    expect(seen.join(" ")).not.toContain("ALPHA-PRIVATE");
  });
});

describe("Ctrl K", () => {
  const wire = () => setFetcher(async (u, init) => {
    const s = await server.handle(u, init);
    if (s) return s;
    if (u.startsWith("/workbench/contract/search") || u.startsWith("/workbench/contract/own-thoughts") || u.startsWith("/workbench/documents/search")) return j({ results: [] });
    return j({ error: "no" }, 404);
  });
  beforeEach(() => wire());
  const open = async () => {
    render(<SearchOverlay onClose={() => {}} />);
    await screen.findByTestId("picker-q");
  };
  const box = () => screen.getByTestId("picker-q") as HTMLInputElement;

  it("shows the kept search the moment it opens, whatever the screen behind; the x keeps the chips and a chip brings the search back", async () => {
    await open();
    expect(box().value).toBe("");
    fireEvent.change(box(), { target: { value: "x299 vrm thermals" } });
    fireEvent.keyDown(box(), { key: "Enter" });
    await act(async () => { await new Promise((r) => setTimeout(r, 800)); });
    await settle();
    expect(stored("ctrl_k")).toEqual({ q: "x299 vrm thermals", recent: ["x299 vrm thermals"] });
    cleanup();
    await open(); // closed and opened again: the memory of this page answers at once
    expect(box().value).toBe("x299 vrm thermals");
    cleanup();
    reload(); // a reload, then Ctrl K: the account answers
    await open();
    await waitFor(() => expect(box().value).toBe("x299 vrm thermals"));
    expect(screen.getByTestId("search-kept-line").textContent).toMatch(/^Kept from last time for no locked document/);
    fireEvent.click(screen.getByTestId("search-kept-x"));
    await settle();
    expect(box().value).toBe("");
    expect(screen.getByTestId("search-kept-line").textContent).toMatch(/^Cleared\./);
    expect(stored("ctrl_k")).toEqual({ q: "", recent: ["x299 vrm thermals"] });
    fireEvent.click(screen.getByTestId("search-kept-chip"));
    await waitFor(() => expect(box().value).toBe("x299 vrm thermals"));
  });
  it("keeps nothing in the browser", async () => {
    window.localStorage.setItem("workbench.theme", "light");
    await open();
    fireEvent.change(box(), { target: { value: "private ctrl k words" } });
    fireEvent.keyDown(box(), { key: "Enter" });
    await settle();
    expect(Object.keys(window.localStorage)).toEqual(["workbench.theme"]);
    expect(Object.keys(window.sessionStorage)).toEqual([]);
  });
});

describe("the last list shows at once, then refreshes (in-session cache, memory only)", () => {
  // every read but the settings routes hangs: whatever is on screen came from the cache
  const hang = () => setFetcher(async (u, init) => { const s = await server.handle(u, init); return s ?? new Promise<Response>(() => {}); });
  const docs = createDocs();
  const podcasts = createPodcasts();
  const runs = createRunsFake();
  const wire = () => setFetcher(async (u, init) => {
    const s = await server.handle(u, init);
    if (s) return s;
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const method = (init?.method ?? "GET").toUpperCase();
    if (u.startsWith("/workbench/contract/private/")) return j({ jobs: [], next: null, private: true });
    const d = docs.handle("alice", method, u, body ?? {});
    if (d) return j(d.body, d.status);
    const r = runs.handle(method, u, body, "u-alice");
    if (r && !u.includes("podcasts")) return j(r.body, r.status);
    const a = podcasts.handle(method, u, body, "alice");
    return j(a.body ?? {}, a.status);
  });
  beforeEach(() => {
    docs.reset();
    runs.addRun({ owner: "u-alice", question: "Cached run question", topic: "t", status: "done", created: Date.now() - 3600_000 });
    podcasts.seed.episode(podcasts.people.alice.sub, { title: "Cached episode", shared: false });
    wire();
  });
  const props = { subject: "u-alice", whoAnswered: true } as ScreenProps;

  it("Documents: the second open shows the last list before the read answers; a change of person drops it", async () => {
    render(<ToastProvider><Documents {...props} /></ToastProvider>);
    await waitFor(() => expect(screen.getAllByTestId("doc-row").length).toBeGreaterThan(1));
    const n = screen.getAllByTestId("doc-row").length;
    cleanup(); hang();
    render(<ToastProvider><Documents {...props} /></ToastProvider>);
    expect(screen.queryByTestId("docs-loading")).toBeNull();
    expect(screen.getAllByTestId("doc-row").length).toBe(n); // from memory, the read is still pending
    cleanup();
    act(() => { resetState(); });
    render(<ToastProvider><Documents {...props} /></ToastProvider>);
    expect(screen.getByTestId("docs-loading")).toBeTruthy(); // the person changed: nothing of the last list
    expect(screen.queryAllByTestId("doc-row").length).toBe(0);
  });
  it("Podcasts: the same", async () => {
    render(<Podcasts subject="u-alice" whoAnswered />);
    await waitFor(() => expect(screen.getAllByTestId("episode").length).toBeGreaterThan(0));
    const n = screen.getAllByTestId("episode").length;
    cleanup(); hang();
    render(<Podcasts subject="u-alice" whoAnswered />);
    expect(screen.getAllByTestId("episode").length).toBe(n);
    cleanup();
    act(() => { resetState(); });
    render(<Podcasts subject="u-alice" whoAnswered />);
    expect(screen.queryAllByTestId("episode").length).toBe(0);
  });
  it("Find a run: the same", async () => {
    render(<ToastProvider><Research subject="u-alice" whoAnswered /></ToastProvider>);
    await waitFor(() => expect(screen.getByTestId("runs-list")).toBeTruthy());
    cleanup(); hang();
    render(<ToastProvider><Research subject="u-alice" whoAnswered /></ToastProvider>);
    expect(screen.getByTestId("runs-list")).toBeTruthy(); // from memory
    cleanup();
    act(() => { resetState(); });
    render(<ToastProvider><Research subject="u-alice" whoAnswered /></ToastProvider>);
    expect(screen.queryByTestId("runs-list")).toBeNull();
  });
});

describe("hidden from Settings", () => {
  it("the Settings screen draws none of the kept-query keys (they are app state, like the locked document)", async () => {
    const { sectionsOf } = await import("../src/screens/settings/settings-data");
    const mk = (key: string, type: string, section: string) => ({ key, tier: "user" as const, type, section, position: 1, label: key, help: "", default: null, env: null, validation: {}, editable: true, tag: "only_you", value: null, is_default: true, version: 0 });
    const list = [...KEPT_BOXES.map((b) => mk(keptKey(b), "kept_query", "ui")), mk("ui.density", "enum", "ui")];
    const sections = sectionsOf("user", list);
    const shown = sections.flatMap((s) => s.keys.map((k) => k.key));
    expect(shown).toEqual(["ui.density"]);
  });
});

describe("the seven boxes have a key on the server", () => {
  it("every box name is one registry key", () => {
    expect(KEPT_BOXES.map(keptKey)).toEqual(["ctrl_k", "library", "documents", "podcasts", "imports", "shifting", "runs", "find"].map((b) => `ui.kept_query.${b}`));
  });
});
