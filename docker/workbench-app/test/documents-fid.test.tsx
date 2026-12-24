// The Documents screen drawn as the approved canvas (rwr-docs-fid, Documents.dc.html v95): tick boxes and the action bar, the Move to
// folder chooser, the sort kept on the server, Empty the trash in the tab bar, the title as the only open control, the undo line with
// its link. Against the shared fake documents back end (e2e/docs-fake.mjs, whose /move copies repo.ts moveDocument).
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { render, screen, fireEvent, cleanup, waitFor, within, act } from "@testing-library/react";
import { App } from "../src/App";
import { setFetcher, requestLog, clearRequestLog } from "../src/lib/api";
import { keptSettled, KEPT_BOXES } from "../src/lib/kept-query";
import { resetState } from "../src/lib/state";
import { Documents } from "../src/screens/documents/Documents";
import type { ScreenProps } from "../src/routes";
import { SORT_WAIT } from "../src/screens/documents/Documents";
import { moveProblem, sortRows, type DocRow } from "../src/screens/documents/docs-data";
import { ApiError } from "../src/lib/api";
import { isAppState } from "../src/screens/settings/settings-data";
import { createFake, PEOPLE } from "../e2e/docs-fake.mjs";

const NOW = Date.now();
const fake = createFake({ now: () => NOW });
let who: "alice" | "bob" = "alice";
let reqs: { method: string; url: string; body: any }[] = [];
const settings = { alice: new Map<string, { value: unknown; version: number }>(), bob: new Map<string, { value: unknown; version: number }>() };
let putStatus: number[] = []; // forced answers for the next sort PUTs (a 409 to prove the retry)

let afterReq: ((method: string, url: string) => void) | null = null; // runs after a request is answered (to change who is signed in mid-loop)
let whoamiDown = false; // who-am-I answers 500
let force412 = false; // rwr-callers-subject: every settings request answers 412 subject_changed (the session is someone else's)
const stubFetch = async (u: string, init?: RequestInit): Promise<Response> => {
  const r = await stubInner(u, init);
  afterReq?.(init?.method ?? "GET", u);
  return r;
};
const stubInner = async (u: string, init?: RequestInit): Promise<Response> => {
  {
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    reqs.push({ method, url: u, body });
    const j = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
    const path = u.split("?")[0];
    const me = PEOPLE[who];
    const mine = settings[who];
    if (force412 && path.startsWith("/workbench/settings")) return j({ error: "the signed-in person is not the one this page is for: nothing was read or changed", code: "subject_changed" }, 412);
    if (path === "/workbench/workspace/whoami" && whoamiDown) return j({ error: "SECRET server text" }, 500);
    if (path === "/workbench/workspace/whoami") return j({ subject_sub: me.sub, actor_sub: me.sub, name: me.name });
    if (path === "/workbench/auth/me") return j({ mode: "forward-auth", kind: "user", subject_sub: me.sub });
    if (path === "/workbench/settings") return j({ settings: [...mine].map(([key, v]) => ({ key, ...v })) });
    const sm = /^\/workbench\/settings\/(.+)$/.exec(path);
    if (sm) {
      const k = decodeURIComponent(sm[1]);
      const cur = mine.get(k)?.version ?? 0;
      if (method === "PUT" && putStatus.length) { const s = putStatus.shift()!; if (s === 409) { mine.set(k, { value: mine.get(k)?.value ?? null, version: cur + 3 }); return j({ error: "the setting changed since it was read" }, 409); } return j({ error: "no" }, s); }
      if (method === "PUT") {
        if (k === "ui.documents_sort" && !["edited", "title", "folder"].includes(body.value)) return j({ error: "must be one of [\"edited\",\"title\",\"folder\"]" }, 400);
        if (body.version !== undefined && body.version !== cur) return j({ error: "the setting changed since it was read" }, 409);
        mine.set(k, { value: body.value, version: cur + 1 });
        return j({ key: k, value: body.value, version: cur + 1 });
      }
      if (method === "DELETE") { mine.set(k, { value: null, version: cur + 1 }); return j({ key: k, value: null, version: cur + 1 }); }
    }
    const r = fake.handle(who, method, u, body ?? {});
    if (r) return j(r.body, r.status);
    if (path === "/workbench/contract/sessions") return j({ sessions: [] });
    if (path === "/workbench/intake/jobs") return j({ jobs: [] });
    if (path === "/workbench/contract/cleanup/sources") return j({ sources: [], total: 0 });
    if (path === "/workbench/contract/cleanup/reopen-candidates") return j({ candidates: [] });
    return j({ error: "not found" }, 404);
  }
};
function stub() { reqs = []; setFetcher(stubFetch); }
const settle = async () => { await waitFor(() => expect(screen.queryAllByRole("status").filter((e) => /Loading|Checking/.test(e.textContent ?? "")).length).toBe(0)); };
const openDocs = async () => {
  window.history.pushState({}, "", "/documents");
  render(<App />);
  await waitFor(() => expect(screen.getAllByTestId("doc-row").length).toBeGreaterThan(0));
};
const titles = () => screen.queryAllByTestId("doc-row").map((r) => within(r).getByTestId("doc-title").textContent);
const row = (t: string) => screen.getAllByTestId("doc-row").find((r) => within(r).getByTestId("doc-title").textContent === t)!;
const sortBtn = (n: string) => within(screen.getByRole("radiogroup", { name: "Sort documents" })).getByText(n);
const tick = (t: string) => fireEvent.click(within(row(t)).getByTestId("tick"));
const tab = async (t: "active" | "archived" | "trash") => { fireEvent.click(screen.getByTestId("tab-" + t)); await settle(); };
const moves = () => reqs.filter((r) => r.url === "/workbench/documents/move" && r.method === "POST");
const sortPuts = () => reqs.filter((r) => r.method === "PUT" && r.url.includes("ui.documents_sort"));
const pathsIn = (owner: string) => [...fake.db().docs].filter(([, d]: any) => d.owner === owner).map(([p]: any) => p as string);

beforeEach(() => {
  cleanup(); clearRequestLog(); resetState(); fake.reset(); settings.alice.clear(); settings.bob.clear(); who = "alice"; putStatus = []; afterReq = null; whoamiDown = false; force412 = false;
  window.localStorage.clear(); window.sessionStorage.clear();
  window.history.pushState({}, "", "/");
  stub();
});
// rw-app-gate-under-load: a test ends when every write of the filter box's kept text its screen sent has reached the fake. The box keeps its text on the server after a
// pause and again when the screen goes; on a slow host that write came in the NEXT test (it found the old filter "gateway" in the box and listed one row).
afterEach(async () => {
  cleanup();
  await act(async () => { await Promise.all(KEPT_BOXES.map((b) => keptSettled(b))); });
  const keptPuts = (l: { method: string; url: string }[]) => l.filter((r) => r.method === "PUT" && r.url.includes("ui.kept_query")).length;
  await waitFor(() => expect(keptPuts(reqs)).toBe(keptPuts(requestLog())));
  vi.restoreAllMocks();
});

describe("tick boxes and the action bar", () => {
  it("each row has a tick box; ticking two shows '2 selected' and the bar above the list; nothing ticked: the hint and dimmed buttons", async () => {
    await openDocs();
    expect(screen.getByTestId("sel-line").textContent).toBe("Tick documents to file or archive them");
    for (const id of ["sel-move", "sel-arch", "sel-trash"]) expect((screen.getByTestId(id) as HTMLButtonElement).disabled).toBe(true);
    tick("ALPHA Upgrading the CPU"); tick("ALPHA Untitled draft");
    expect(screen.getByTestId("sel-line").textContent).toBe("2 selected");
    for (const id of ["sel-move", "sel-arch", "sel-trash"]) expect((screen.getByTestId(id) as HTMLButtonElement).disabled).toBe(false);
    expect(within(row("ALPHA Upgrading the CPU")).getByTestId("tick").getAttribute("aria-checked")).toBe("true");
    expect(within(row("ALPHA One gateway")).getByTestId("tick").getAttribute("aria-checked")).toBe("false");
    // the bar is ABOVE the table in the document (R1)
    const bar = screen.getByTestId("docs-bar"), table = screen.getByTestId("docs-scroll");
    expect(bar.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
  it("select all ticks every shown row; again unticks them; a row the filter hides is not counted", async () => {
    await openDocs();
    fireEvent.click(screen.getByTestId("select-everything"));
    expect(screen.getByTestId("sel-line").textContent).toBe("3 selected");
    fireEvent.change(screen.getByTestId("docs-filter"), { target: { value: "gateway" } });
    await waitFor(() => expect(titles()).toEqual(["ALPHA One gateway"]));
    expect(screen.getByTestId("sel-line").textContent).toBe("1 selected");
    fireEvent.change(screen.getByTestId("docs-filter"), { target: { value: "" } });
    await waitFor(() => expect(titles().length).toBe(3));
    fireEvent.click(screen.getByTestId("select-everything"));
    expect(screen.getByTestId("sel-line").textContent).toBe("Tick documents to file or archive them");
  });
  it("the selection is dropped when the tab changes; the bar's actions exist only in Active", async () => {
    await openDocs();
    tick("ALPHA One gateway");
    await tab("archived");
    expect(screen.getByTestId("sel-line").textContent).toBe("Tick documents to file or archive them");
    for (const id of ["sel-move", "sel-arch", "sel-trash"]) expect(screen.queryByTestId(id)).toBeNull();
    await tab("trash");
    for (const id of ["sel-move", "sel-arch", "sel-trash"]) expect(screen.queryByTestId(id)).toBeNull();
    await tab("active");
    expect(screen.getByTestId("sel-line").textContent).toBe("Tick documents to file or archive them");
  });
  it("Archive and Move to trash on two ticked rows act on exactly those two (and only alice's: bob's are untouched)", async () => {
    await openDocs();
    const bobBefore = pathsIn("u-bob").sort();
    tick("ALPHA One gateway"); tick("ALPHA Untitled draft");
    fireEvent.click(screen.getByTestId("sel-arch"));
    await waitFor(() => expect(screen.getByTestId("docs-ok").textContent).toMatch(/Archived 2 documents\./));
    const posts = reqs.filter((r) => r.method === "POST" && r.url.endsWith("/archive")).map((r) => r.body.path).sort();
    expect(posts).toEqual(["documents/k-a/Stack/gateway.md", "documents/k-a/draft.md"]);
    await waitFor(() => expect(titles()).toEqual(["ALPHA Upgrading the CPU"]));
    tick("ALPHA Upgrading the CPU");
    fireEvent.click(screen.getByTestId("sel-trash"));
    await waitFor(() => expect(screen.getByTestId("docs-ok").textContent).toMatch(/Moved to the trash: 1 document\./));
    expect(pathsIn("u-bob").sort()).toEqual(bobBefore);
    expect(screen.getByTestId("docs-ok").textContent).toMatch(/You can undo this for 30 days/);
  });
});

describe("the Move to folder chooser", () => {
  it("two ticked rows: Move to folder... opens the chooser with the folders and New folder; Move sends exactly those two", async () => {
    await openDocs();
    await waitFor(() => expect(titles()).toEqual(expect.arrayContaining(["ALPHA One gateway", "ALPHA Untitled draft"]))); // rw-app-gate-under-load: the first rows are not all the rows; tick only what has been drawn
    tick("ALPHA One gateway"); tick("ALPHA Untitled draft");
    fireEvent.click(screen.getByTestId("sel-move"));
    const ch = screen.getByTestId("move-chooser");
    expect(ch.textContent).toMatch(/Move 2 documents to which folder\?/);
    const radios = within(ch).getAllByRole("radio").map((r) => r.textContent);
    expect(radios).toEqual(["Hardware", "Recipes", "Stack", "Unfiled", "New folder…"]);
    expect(within(ch).getAllByRole("radio").filter((r) => r.getAttribute("aria-checked") === "true").length).toBe(1);
    fireEvent.click(within(ch).getByText("Recipes"));
    fireEvent.click(screen.getByTestId("move-go"));
    await waitFor(() => expect(screen.getByTestId("docs-ok").textContent).toMatch(/Moved 2 documents to "Recipes"\./));
    expect(moves().map((m) => m.body).sort((a, b) => (a.from < b.from ? -1 : 1))).toEqual([
      { from: "documents/k-a/Stack/gateway.md", to_folder: "Recipes" }, { from: "documents/k-a/draft.md", to_folder: "Recipes" }].sort((a, b) => (a.from < b.from ? -1 : 1)));
    expect(pathsIn("u-alice")).toEqual(expect.arrayContaining(["documents/k-a/Recipes/gateway.md", "documents/k-a/Recipes/draft.md", "documents/k-a/Hardware/cpu.md"]));
    expect(screen.queryByTestId("move-chooser")).toBeNull();
    expect(screen.getByTestId("sel-line").textContent).toBe("Tick documents to file or archive them");
    await waitFor(() => expect(within(row("ALPHA One gateway")).getAllByRole("cell")[2].textContent).toBe("Recipes"));
  });
  it("moving to Unfiled sends the person's root (an empty folder)", async () => {
    await openDocs();
    tick("ALPHA One gateway");
    fireEvent.click(screen.getByTestId("sel-move"));
    fireEvent.click(within(screen.getByTestId("move-chooser")).getByText("Unfiled"));
    fireEvent.click(screen.getByTestId("move-go"));
    await waitFor(() => expect(moves().length).toBe(1));
    expect(moves()[0].body).toEqual({ from: "documents/k-a/Stack/gateway.md", to_folder: "" });
    await waitFor(() => expect(pathsIn("u-alice")).toContain("documents/k-a/gateway.md"));
  });
  it("New folder...: a name box, Move stays off until it is filled, the folder is made, then the rows move into it", async () => {
    await openDocs();
    tick("ALPHA Untitled draft");
    fireEvent.click(screen.getByTestId("sel-move"));
    fireEvent.click(within(screen.getByTestId("move-chooser")).getByText("New folder…"));
    expect((screen.getByTestId("move-go") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByTestId("move-new-name"), { target: { value: "Quarterly" } });
    expect((screen.getByTestId("move-go") as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByTestId("move-go"));
    await waitFor(() => expect(screen.getByTestId("docs-ok").textContent).toMatch(/Moved 1 document to "Quarterly" \(new folder\)\./));
    expect(reqs.filter((r) => r.method === "POST").map((r) => r.url)).toEqual(expect.arrayContaining(["/workbench/documents/folders", "/workbench/documents/move"]));
    expect(moves()[0].body).toEqual({ from: "documents/k-a/draft.md", to_folder: "Quarterly" });
    expect(pathsIn("u-alice")).toContain("documents/k-a/Quarterly/draft.md");
  });
  it("a row's own Move... opens the chooser for that one row; Cancel closes it and moves nothing", async () => {
    await openDocs();
    fireEvent.click(within(row("ALPHA One gateway")).getByTestId("act-move"));
    expect(screen.getByTestId("sel-line").textContent).toBe("1 selected");
    expect(screen.getByTestId("move-chooser").textContent).toMatch(/Move 1 document to which folder\?/);
    fireEvent.click(screen.getByTestId("move-cancel"));
    expect(screen.queryByTestId("move-chooser")).toBeNull();
    expect(moves()).toEqual([]);
  });
  it("a name already taken in that folder is said in a sentence; the other row still moves", async () => {
    await openDocs();
    // alice already has Recipes/draft.md
    fake.db().docs.set("documents/k-a/Recipes/draft.md", { ...fake.db().docs.get("documents/k-a/draft.md"), id: "c1000000-0000-4000-8000-000000000001", title: "ALPHA Other draft", owner: "u-alice" } as any);
    fireEvent.click(screen.getByTestId("tab-active")); await settle();
    fireEvent.click(screen.getByTestId("select-everything")); // reload not needed: the listing is read again on any action
    cleanup(); await openDocs();
    tick("ALPHA Untitled draft"); tick("ALPHA One gateway");
    fireEvent.click(screen.getByTestId("sel-move"));
    fireEvent.click(within(screen.getByTestId("move-chooser")).getByText("Recipes"));
    fireEvent.click(screen.getByTestId("move-go"));
    await waitFor(() => expect(screen.getByTestId("docs-error").textContent).toMatch(/"ALPHA Untitled draft" was not moved: a document with that name is already in that folder\./));
    expect(pathsIn("u-alice")).toContain("documents/k-a/Recipes/gateway.md");
    expect(pathsIn("u-alice")).toContain("documents/k-a/draft.md");
  });
  it("a row already in the chosen folder is not sent and says so; the server's 400 reads the same", async () => {
    await openDocs();
    tick("ALPHA One gateway"); tick("ALPHA Upgrading the CPU");
    fireEvent.click(screen.getByTestId("sel-move"));
    fireEvent.click(within(screen.getByTestId("move-chooser")).getByText("Stack"));
    fireEvent.click(screen.getByTestId("move-go"));
    await waitFor(() => expect(screen.getByTestId("docs-error").textContent).toMatch(/"ALPHA One gateway" is already in that folder\./));
    expect(moves().map((m) => m.body.from)).toEqual(["documents/k-a/Hardware/cpu.md"]);
    expect(moveProblem(new ApiError(400, { error: "the document is already in that folder" }), "T")).toBe('"T" is already in that folder.');
    expect(moveProblem(new ApiError(409, { error: "x" }), "T")).toMatch(/already in that folder\.$/);
    expect(moveProblem(new ApiError(404, { error: "no such document" }), "T")).toBe("There is no such document.");
    expect(moveProblem(new Error("net"), "T")).toBe('"T" was not moved: the request did not go through.');
  });
  it("dragging a row onto a folder of the panel moves it; a ticked dragged row takes the other ticked rows along", async () => {
    await openDocs();
    const folderBtn = (n: string) => screen.getAllByTestId("folder").find((b) => b.textContent?.startsWith(n))!;
    fireEvent.dragStart(row("ALPHA Untitled draft"));
    fireEvent.dragOver(folderBtn("Hardware"));
    fireEvent.drop(folderBtn("Hardware"));
    await waitFor(() => expect(pathsIn("u-alice")).toContain("documents/k-a/Hardware/draft.md"));
    expect(moves().length).toBe(1);
    await waitFor(() => expect(screen.getByTestId("docs-ok").textContent).toMatch(/Moved 1 document to "Hardware"/));
    tick("ALPHA One gateway"); tick("ALPHA Upgrading the CPU");
    fireEvent.dragStart(row("ALPHA One gateway"));
    fireEvent.drop(folderBtn("Unfiled"));
    await waitFor(() => expect(moves().length).toBe(3)); // gateway and cpu: two documents, one drop (after the earlier one)
    expect(moves().slice(1).map((m) => m.body.to_folder)).toEqual(["", ""]);
  });
  it("a row of another tab is not draggable and the panel's folders are drop targets only for a dragged row", async () => {
    await openDocs();
    await tab("archived");
    expect(row("ALPHA Old wiki plan").getAttribute("draggable")).not.toBe("true");
    fireEvent.drop(screen.getAllByTestId("folder")[0]);
    expect(moves()).toEqual([]);
  });
});

describe("sort, kept on the server", () => {
  it("Sort by Edited / Title / Folder: a radio group, Edited is the default and newest first", async () => {
    await openDocs();
    const g = screen.getByRole("radiogroup", { name: "Sort documents" });
    expect(within(g).getAllByRole("radio").map((r) => r.textContent)).toEqual(["Edited", "Title", "Folder"]);
    expect(within(g).getByText("Edited").getAttribute("aria-checked")).toBe("true");
    expect(titles()).toEqual(["ALPHA Upgrading the CPU", "ALPHA One gateway", "ALPHA Untitled draft"]);
    fireEvent.click(within(g).getByText("Title"));
    expect(titles()).toEqual(["ALPHA One gateway", "ALPHA Untitled draft", "ALPHA Upgrading the CPU"]);
    fireEvent.click(within(g).getByText("Folder"));
    expect(titles()).toEqual(["ALPHA Upgrading the CPU", "ALPHA One gateway", "ALPHA Untitled draft"]); // Hardware, Stack, Unfiled
  });
  it("a pick is written to the account (PUT ui.documents_sort, versioned) and survives a reload", async () => {
    await openDocs();
    fireEvent.click(sortBtn("Title"));
    await waitFor(() => expect(sortPuts().length).toBe(1));
    expect(sortPuts()[0].body).toEqual({ value: "title", version: 0 });
    expect(settings.alice.get("ui.documents_sort")?.value).toBe("title");
    cleanup(); resetState(); stub();
    await openDocs();
    expect(titles()).toEqual(["ALPHA One gateway", "ALPHA Untitled draft", "ALPHA Upgrading the CPU"]);
    expect(sortBtn("Title").getAttribute("aria-checked")).toBe("true");
    fireEvent.click(sortBtn("Folder"));
    await waitFor(() => expect(sortPuts().length).toBe(1)); // the log was reset with the reload
    expect(sortPuts()[0].body).toEqual({ value: "folder", version: 1 });
  });
  it("a stale version (another browser wrote first) is read again and written once more", async () => {
    await openDocs();
    putStatus = [409];
    fireEvent.click(sortBtn("Title"));
    await waitFor(() => expect(sortPuts().length).toBe(2));
    expect(settings.alice.get("ui.documents_sort")?.value).toBe("title");
    expect(screen.queryByTestId("docs-error")).toBeNull();
  });
  it("a refused write says so and keeps the choice on screen", async () => {
    await openDocs();
    putStatus = [500, 500];
    fireEvent.click(sortBtn("Title"));
    await waitFor(() => expect(screen.getByTestId("docs-error").textContent).toMatch(/sort could not be kept/));
    expect(sortBtn("Title").getAttribute("aria-checked")).toBe("true");
  });
  it("rwr-callers-subject: a sort write answered 412 subject_changed lands nowhere, says nothing (no 'could not be kept'), and is not retried; the choice stays on screen", async () => {
    await openDocs();
    force412 = true;
    fireEvent.click(sortBtn("Title"));
    await waitFor(() => expect(sortPuts().length).toBe(1));
    await act(async () => { await new Promise((r) => setTimeout(r, 300)); });
    expect(sortPuts().length).toBe(1); // not retried as a version conflict
    expect(settings.alice.has("ui.documents_sort")).toBe(false);
    expect(screen.queryByTestId("docs-error")).toBeNull();
    expect(document.body.textContent).not.toMatch(/could not be kept|signed-in person|Bravo|u-bob/i);
    expect(sortBtn("Title").getAttribute("aria-checked")).toBe("true");
  });
  it("rwr-callers-subject: a sort read answered 412 merges nothing (the list opens in Edited order) and says nothing", async () => {
    settings.alice.set("ui.documents_sort", { value: "folder", version: 2 });
    force412 = true;
    window.history.pushState({}, "", "/documents");
    render(<App />);
    await waitFor(() => expect(screen.getAllByTestId("doc-row").length).toBeGreaterThan(0), { timeout: 8000 });
    expect(sortBtn("Edited").getAttribute("aria-checked")).toBe("true");
    expect(screen.queryByTestId("docs-error")).toBeNull();
  });
  it("B never gets A's sort; a different person on the page starts from their own", async () => {
    await openDocs();
    fireEvent.click(sortBtn("Title"));
    await waitFor(() => expect(settings.alice.get("ui.documents_sort")?.value).toBe("title"));
    cleanup(); resetState(); who = "bob"; stub();
    window.history.pushState({}, "", "/documents");
    render(<App />);
    await waitFor(() => expect(titles()).toEqual(["BRAVO plan"]));
    expect(sortBtn("Edited").getAttribute("aria-checked")).toBe("true");
    expect(settings.bob.size).toBe(0);
  });
  it("the sort is the app's, not a setting: it is in no storage and sortRows is pure", async () => {
    const rows: DocRow[] = [
      { ref: "1", title: "b", path: "p/1", updated: "2026-01-01T00:00:00Z", links: [], tab: "active", folder: "B" },
      { ref: "2", title: "a", path: "p/2", updated: "2026-04-01T00:00:00Z", links: [], tab: "active", folder: "" },
      { ref: "3", title: "", path: "p/3", updated: "2026-03-01T00:00:00Z", links: [], tab: "active", folder: "A" }];
    expect(sortRows(rows, "edited").map((r) => r.ref)).toEqual(["2", "3", "1"]);
    expect(sortRows(rows, "title").map((r) => r.ref)).toEqual(["3", "2", "1"]);
    expect(sortRows(rows, "folder").map((r) => r.ref)).toEqual(["3", "1", "2"]);
    expect(rows.map((r) => r.ref)).toEqual(["1", "2", "3"]);
    await openDocs();
    fireEvent.click(sortBtn("Folder"));
    await waitFor(() => expect(sortPuts().length).toBe(1));
    expect(window.localStorage.length + window.sessionStorage.length).toBe(0);
  });
});

describe("the trash tab, the title, the undo line", () => {
  it("Empty the trash… is in the tab bar (beside the tabs, above the list), only in Trash with something in it, and still needs its typed word", async () => {
    await openDocs();
    expect(screen.queryByTestId("empty-trash")).toBeNull();
    await tab("trash");
    const btn = screen.getByTestId("empty-trash");
    expect(btn.closest(".docs-tabs")).toBeTruthy();
    expect(btn.compareDocumentPosition(screen.getByTestId("docs-scroll")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
  it("Empty the trash needs DELETE typed; the confirmation is keyed per target; Cancel then Empty starts with an empty word", async () => {
    await openDocs();
    await tab("trash");
    fireEvent.click(screen.getByTestId("empty-trash"));
    expect((screen.getByTestId("typed-ok") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByTestId("typed-input"), { target: { value: "DELETE" } });
    expect((screen.getByTestId("typed-ok") as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByTestId("typed-cancel"));
    expect(reqs.some((r) => r.url.endsWith("/empty-trash"))).toBe(false);
    fireEvent.click(screen.getByTestId("empty-trash"));
    expect((screen.getByTestId("typed-input") as HTMLInputElement).value).toBe("");
    expect((screen.getByTestId("typed-ok") as HTMLButtonElement).disabled).toBe(true);
  });
  it("while a Delete forever or Empty confirmation is open every other destructive or moving button is off", async () => {
    await openDocs();
    tick("ALPHA One gateway");
    await tab("trash");
    fireEvent.click(screen.getByTestId("empty-trash"));
    for (const b of [...screen.queryAllByTestId("act-delete"), ...screen.queryAllByTestId("act-restore")]) expect((b as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId("typed-cancel"));
    await tab("active");
    fireEvent.click(within(row("ALPHA One gateway")).getByTestId("act-trash"));
    await waitFor(() => expect(screen.getByTestId("docs-undo")).toBeTruthy());
  });
  it("the title is the only open control: one link in a row, no Open button; Archive is a button and Move to trash is the quieter one", async () => {
    await openDocs();
    const r = row("ALPHA One gateway");
    expect(r.querySelectorAll("a").length).toBe(1);
    expect(within(r).queryByTestId("act-open")).toBeNull();
    expect(within(r).getByTestId("act-archive").className).not.toMatch(/quiet/);
    expect(within(r).getByTestId("act-trash").className).toMatch(/quiet/);
    expect(within(r).getByTestId("act-trash").getAttribute("title")).toBe("You can undo this");
    expect(r.getAttribute("title")).toBe("Drag onto a folder to move it");
  });
  it("the Trash tab as drawn: the column is Edited and says 'trashed ... goes by itself in 28 days'; Restore and Delete forever… per row", async () => {
    await openDocs();
    await tab("trash");
    const heads = [...screen.getByTestId("docs-scroll").querySelectorAll("th")].map((h) => h.textContent);
    expect(heads).toEqual(["", "Title", "Folder", "Edited", "Linked to", "Actions"]);
    const r = row("ALPHA CPU duplicate");
    expect(within(r).getByTestId("doc-when").textContent).toBe("trashed 2 days ago · goes by itself in 28 days");
    expect(within(r).getByTestId("act-restore").textContent).toMatch(/^Restore/);
    expect(within(r).getByTestId("act-delete").textContent).toMatch(/^Delete forever…/);
    expect(screen.getByTestId("empty-trash").textContent).toBe("Empty the trash…");
  });
  it("after Archive the line says it, offers Undo and the What's shifting link to Removals, and OK hides it; Undo brings the row back", async () => {
    await openDocs();
    fireEvent.click(within(row("ALPHA One gateway")).getByTestId("act-archive"));
    await waitFor(() => expect(screen.getByTestId("docs-ok").textContent).toMatch(/Archived "ALPHA One gateway"\./));
    const link = screen.getByTestId("docs-removals") as HTMLAnchorElement;
    expect(link.getAttribute("href")).toBe("/removals");
    expect(link.textContent).toBe("What's shifting");
    const okLine = screen.getByTestId("docs-ok");
    expect(okLine.compareDocumentPosition(screen.getByTestId("docs-scroll")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(screen.getByTestId("docs-undo"));
    await waitFor(() => expect(titles()).toContain("ALPHA One gateway"));
    await waitFor(() => expect(screen.getByTestId("docs-ok").textContent).toBe("Undone.What's shiftingOK")); // rw-app-gate-under-load: the line says it when the unarchive answer is drawn, not with the row
    fireEvent.click(screen.getByTestId("docs-ok-hide"));
    expect(screen.queryByTestId("docs-ok")).toBeNull();
  });
  it("the line is the screen's own: a different person on the page (remount) shows none of alice's", async () => {
    await openDocs();
    fireEvent.click(within(row("ALPHA One gateway")).getByTestId("act-archive"));
    await waitFor(() => expect(screen.getByTestId("docs-ok")).toBeTruthy());
    cleanup(); resetState(); who = "bob"; stub();
    await openDocs();
    expect(screen.queryByTestId("docs-ok")).toBeNull();
    expect(document.body.innerHTML).not.toMatch(/ALPHA/);
  });
  it("the folders panel says how to file; 'Closing a document never loses it' is said twice as drawn (head and foot)", async () => {
    await openDocs();
    expect(screen.getByTestId("folders-hint").textContent).toBe("To file a document: drag a row onto a folder here, or tick rows and use Move to folder… above the list.");
    expect(screen.getByTestId("documents").textContent).toMatch(/Closing a document never loses it: it stays here\. Archive and Move to trash can both be undone\./);
  });
});

describe("fix round 3: the rows the person sees, and the person before each write", () => {
  const SAID = "We could not confirm who is signed in, so nothing was changed.";
  const archives = () => reqs.filter((r) => r.method === "POST" && r.url.endsWith("/archive"));
  it("F1: dragging a ticked row moves only the ticked rows that are shown (one the filter hides is left alone)", async () => {
    await openDocs();
    await waitFor(() => expect(titles()).toEqual(expect.arrayContaining(["ALPHA One gateway", "ALPHA Untitled draft"]))); // rw-app-gate-under-load: the first rows are not all the rows; tick only what has been drawn
    tick("ALPHA One gateway"); tick("ALPHA Untitled draft");
    fireEvent.change(screen.getByTestId("docs-filter"), { target: { value: "gateway" } });
    await waitFor(() => expect(titles()).toEqual(["ALPHA One gateway"]));
    expect(screen.getByTestId("sel-line").textContent).toBe("1 selected");
    fireEvent.dragStart(row("ALPHA One gateway"));
    fireEvent.drop(screen.getAllByTestId("folder").find((b) => b.textContent?.startsWith("Hardware"))!);
    await waitFor(() => expect(moves().length).toBe(1));
    await new Promise((r) => setTimeout(r, 80));
    expect(moves().map((m) => m.body.from)).toEqual(["documents/k-a/Stack/gateway.md"]);
    expect(pathsIn("u-alice")).toContain("documents/k-a/draft.md");
  });
  it("F1: the bar's Move, Archive and Move to trash also send only the shown ticked rows", async () => {
    await openDocs();
    await waitFor(() => expect(titles()).toEqual(expect.arrayContaining(["ALPHA One gateway", "ALPHA Untitled draft"]))); // rw-app-gate-under-load: the first rows are not all the rows; tick only what has been drawn
    tick("ALPHA One gateway"); tick("ALPHA Untitled draft");
    fireEvent.change(screen.getByTestId("docs-filter"), { target: { value: "gateway" } });
    await waitFor(() => expect(titles()).toEqual(["ALPHA One gateway"]));
    fireEvent.click(screen.getByTestId("sel-arch"));
    await waitFor(() => expect(archives().length).toBe(1));
    await new Promise((r) => setTimeout(r, 80));
    expect(archives().map((r) => r.body.path)).toEqual(["documents/k-a/Stack/gateway.md"]);
  });
  it("F2: a bulk Archive whose person changes after the first write (no resetState) sends no second write", async () => {
    await openDocs();
    await waitFor(() => expect(titles()).toEqual(expect.arrayContaining(["ALPHA One gateway", "ALPHA Untitled draft"]))); // rw-app-gate-under-load: the first rows are not all the rows; tick only what has been drawn
    tick("ALPHA One gateway"); tick("ALPHA Untitled draft");
    afterReq = (m, u) => { if (m === "POST" && u.endsWith("/archive")) who = "bob"; };
    fireEvent.click(screen.getByTestId("sel-arch"));
    await waitFor(() => expect(archives().length).toBe(1));
    await new Promise((r) => setTimeout(r, 150));
    expect(archives().length).toBe(1);
    expect(screen.queryByTestId("docs-error")).toBeNull(); // a real change of person stops silently
  });
  it("F2: Move whose person changes after the first move sends no second move; and no New folder is made for the next person", async () => {
    await openDocs();
    await waitFor(() => expect(titles()).toEqual(expect.arrayContaining(["ALPHA One gateway", "ALPHA Untitled draft"]))); // rw-app-gate-under-load: the first rows are not all the rows; tick only what has been drawn
    tick("ALPHA One gateway"); tick("ALPHA Untitled draft");
    fireEvent.click(screen.getByTestId("sel-move"));
    fireEvent.click(within(screen.getByTestId("move-chooser")).getByText("Recipes"));
    afterReq = (m, u) => { if (m === "POST" && u.endsWith("/move")) who = "bob"; };
    fireEvent.click(screen.getByTestId("move-go"));
    await waitFor(() => expect(moves().length).toBe(1));
    await new Promise((r) => setTimeout(r, 150));
    expect(moves().length).toBe(1);
    // the same for the folder that would be made first
    cleanup(); resetState(); who = "alice"; afterReq = null; stub();
    await openDocs();
    tick("ALPHA One gateway");
    fireEvent.click(screen.getByTestId("sel-move"));
    fireEvent.click(within(screen.getByTestId("move-chooser")).getByText("New folder…"));
    fireEvent.change(screen.getByTestId("move-new-name"), { target: { value: "Zeta" } });
    who = "bob"; // the person changed; the shell has not noticed yet (no resetState)
    fireEvent.click(screen.getByTestId("move-go"));
    await new Promise((r) => setTimeout(r, 150));
    expect(reqs.filter((r) => r.method === "POST" && /\/(folders|move)$/.test(r.url))).toEqual([]);
  });
  it("F2: a sort write queued for a person who is no longer signed in is not sent, and its 409 retry does not write over the next person's version", async () => {
    await openDocs();
    who = "bob";
    fireEvent.click(sortBtn("Title"));
    await new Promise((r) => setTimeout(r, 150));
    expect(sortPuts()).toEqual([]);
    expect(settings.bob.size).toBe(0);
    // and a retry after a stale version
    cleanup(); resetState(); who = "alice"; stub();
    await openDocs();
    putStatus = [409];
    afterReq = (m, u) => { if (m === "PUT" && u.includes("ui.documents_sort")) who = "bob"; };
    fireEvent.click(sortBtn("Title"));
    await waitFor(() => expect(sortPuts().length).toBe(1));
    await new Promise((r) => setTimeout(r, 200));
    expect(sortPuts().length).toBe(1);
    expect(settings.bob.size).toBe(0);
  });
  it("F2: when who-is-signed-in cannot be read (500) nothing is written, the controls stay usable and the sentence is shown without any server text", async () => {
    await openDocs();
    await waitFor(() => expect(titles()).toEqual(expect.arrayContaining(["ALPHA One gateway", "ALPHA Untitled draft"]))); // rw-app-gate-under-load: the first rows are not all the rows; tick only what has been drawn
    tick("ALPHA One gateway"); tick("ALPHA Untitled draft");
    whoamiDown = true;
    fireEvent.click(screen.getByTestId("sel-arch"));
    await waitFor(() => expect(screen.getByTestId("docs-error").textContent).toBe(SAID));
    expect(archives()).toEqual([]);
    expect(document.body.textContent).not.toMatch(/SECRET/);
    expect((screen.getByTestId("sel-arch") as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByTestId("sel-move") as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByTestId("sel-move"));
    fireEvent.click(within(screen.getByTestId("move-chooser")).getByText("Recipes"));
    fireEvent.click(screen.getByTestId("move-go"));
    await waitFor(() => expect(screen.getByTestId("docs-error").textContent).toBe(SAID));
    expect(moves()).toEqual([]);
    fireEvent.click(sortBtn("Title"));
    await waitFor(() => expect(screen.getByTestId("docs-error").textContent).toBe(SAID));
    expect(sortPuts()).toEqual([]);
  });
});

describe("fix round 1", () => {
  it("a sort read that hangs does not hold the list back: after SORT_WAIT.ms it shows in Edited order, and a late answer still applies", async () => {
    const was = SORT_WAIT.ms; SORT_WAIT.ms = 400;
    try {
      const late: ((r: Response) => void)[] = [];
      let armed = false; // the screen's own read of the sort (made right after it asks for the listing) hangs; the shell's reads do not
      setFetcher(async (u, init) => {
        if (u.startsWith("/workbench/contract/documents")) armed = true;
        if (armed && u.split("?")[0] === "/workbench/settings" && (init?.method ?? "GET") === "GET") return new Promise<Response>((r) => { late.push(r); });
        return stubFetch(u, init);
      });
      window.history.pushState({}, "", "/documents");
      render(<App />);
      await waitFor(() => expect(screen.getByTestId("docs-loading")).toBeTruthy());
      expect(screen.queryAllByTestId("doc-row").length).toBe(0); // held back while the read is in flight
      await waitFor(() => expect(titles()).toEqual(["ALPHA Upgrading the CPU", "ALPHA One gateway", "ALPHA Untitled draft"])); // Edited, after the (shortened) wait
      await act(async () => { for (const r of late) r(new Response(JSON.stringify({ settings: [{ key: "ui.documents_sort", value: "title", version: 1 }] }), { status: 200 })); });
      await waitFor(() => expect(titles()).toEqual(["ALPHA One gateway", "ALPHA Untitled draft", "ALPHA Upgrading the CPU"]));
    } finally { SORT_WAIT.ms = was; }
  });
  it("the cancel button of the typed confirmation reads 'Keep them' (the canvas), the shared default stays 'Cancel'", async () => {
    await openDocs();
    await tab("trash");
    fireEvent.click(within(row("ALPHA CPU duplicate")).getByTestId("act-delete"));
    expect(screen.getByTestId("typed-cancel").textContent).toBe("Keep them");
    fireEvent.click(screen.getByTestId("typed-cancel"));
    fireEvent.click(screen.getByTestId("empty-trash"));
    expect(screen.getByTestId("typed-cancel").textContent).toBe("Keep them");
    const { TypedConfirm } = await import("../src/shell/TypedConfirm");
    cleanup();
    render(<TypedConfirm word="X" prompt="p" confirmLabel="Go" onConfirm={() => {}} onCancel={() => {}} />);
    expect(screen.getByTestId("typed-cancel").textContent).toBe("Cancel");
  });
  it("a ticked path that left the list does not show ticked again when the path returns (Undo, or another browser)", async () => {
    await openDocs();
    tick("ALPHA One gateway");
    const docs = fake.db().docs as Map<string, any>;
    const d = docs.get("documents/k-a/Stack/gateway.md");
    const again = async (name: string) => { // any action reads the list again
      fireEvent.click(screen.getByTestId("new-folder")); fireEvent.change(screen.getByTestId("folder-name"), { target: { value: name } }); fireEvent.click(screen.getByTestId("folder-ok"));
      await waitFor(() => expect(screen.getByTestId("docs-ok").textContent).toContain(`"${name}"`));
      fireEvent.click(screen.getByTestId("folder-all"));
    };
    docs.delete("documents/k-a/Stack/gateway.md"); docs.set("documents/k-a/.archive/Stack/gateway.md", d); // archived elsewhere
    await again("Aaa");
    await waitFor(() => expect(titles()).not.toContain("ALPHA One gateway"));
    docs.delete("documents/k-a/.archive/Stack/gateway.md"); docs.set("documents/k-a/Stack/gateway.md", d); // and back
    await again("Bbb");
    await waitFor(() => expect(titles()).toContain("ALPHA One gateway"));
    expect(within(row("ALPHA One gateway")).getByTestId("tick").getAttribute("aria-checked")).toBe("false");
    expect(screen.getByTestId("sel-line").textContent).toBe("Tick documents to file or archive them");
  });
  it("the chooser closes when the last tick is taken off and does not come back with the next tick", async () => {
    await openDocs();
    fireEvent.click(within(row("ALPHA One gateway")).getByTestId("act-move"));
    expect(screen.getByTestId("move-chooser")).toBeTruthy();
    tick("ALPHA One gateway"); // off
    await waitFor(() => expect(screen.queryByTestId("move-chooser")).toBeNull());
    tick("ALPHA One gateway"); // on again
    expect(screen.queryByTestId("move-chooser")).toBeNull();
    expect(screen.getByTestId("sel-line").textContent).toBe("1 selected");
  });
});

describe("a different person on the page (no reload)", () => {
  it("the open chooser, the typed new-folder name, the ticks and the undo line all go; the next person starts clean", async () => {
    const A = { subject: "u-alice", whoAnswered: true } as ScreenProps, B = { subject: "u-bob", whoAnswered: true } as ScreenProps;
    const view = render(<Documents {...A} />);
    await waitFor(() => expect(screen.getAllByTestId("doc-row").length).toBe(3));
    fireEvent.click(within(row("ALPHA One gateway")).getByTestId("act-archive"));
    await waitFor(() => expect(screen.getByTestId("docs-ok")).toBeTruthy());
    tick("ALPHA Untitled draft");
    fireEvent.click(screen.getByTestId("sel-move"));
    fireEvent.click(within(screen.getByTestId("move-chooser")).getByText("New folder…"));
    fireEvent.change(screen.getByTestId("move-new-name"), { target: { value: "Secret plans" } });
    who = "bob"; resetState();
    view.rerender(<Documents {...B} />);
    await waitFor(() => expect(titles()).toEqual(["BRAVO plan"]));
    expect(screen.queryByTestId("docs-ok")).toBeNull();
    expect(screen.queryByTestId("move-chooser")).toBeNull();
    expect(screen.getByTestId("sel-line").textContent).toBe("Tick documents to file or archive them");
    expect(document.body.innerHTML).not.toMatch(/ALPHA|Secret plans/);
    tick("BRAVO plan"); fireEvent.click(screen.getByTestId("sel-move"));
    expect(within(screen.getByTestId("move-chooser")).getAllByRole("radio").map((r) => r.textContent)).toEqual(["Unfiled", "New folder…"]);
  });
  it("a sort write queued for the previous person never runs for the next one", async () => {
    await openDocs();
    act(() => { fireEvent.click(sortBtn("Title")); resetState(); });
    await new Promise((r) => setTimeout(r, 60));
    expect(sortPuts()).toEqual([]);
  });
});

describe("the rules: what is in the page", () => {
  it("no piece of app state is shown as a setting: Settings does not offer the sort", () => {
    expect(isAppState({ key: "ui.documents_sort", type: "enum", tier: "user", section: "ui" } as any)).toBe(true);
    expect(isAppState({ key: "ui.start_screen", type: "enum", tier: "user", section: "ui" } as any)).toBe(false);
  });
  it("R1: every always-present control sits above the list, none below it; R2: no select, no datalist", async () => {
    await openDocs();
    const main = screen.getByTestId("main");
    const table = screen.getByTestId("docs-scroll");
    expect(main.querySelectorAll("select, datalist").length).toBe(0);
    const controls = [...main.querySelectorAll("button, input, a")].filter((e) => !table.contains(e) && !e.closest("nav[aria-label='Folders']") && !e.closest(".docs-foot"));
    for (const c of controls) expect(c.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING || !!(c.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_CONTAINS), c.outerHTML.slice(0, 80)).toBeTruthy();
  });
  it("R3: only what the filter keeps and the sort stay with the account; the browser holds no title, no page title names a document", async () => {
    await openDocs();
    fireEvent.change(screen.getByTestId("docs-filter"), { target: { value: "gateway" } });
    fireEvent.click(sortBtn("Title"));
    tick("ALPHA One gateway");
    fireEvent.click(screen.getByTestId("sel-move"));
    fireEvent.click(within(screen.getByTestId("move-chooser")).getByText("Recipes"));
    fireEvent.click(screen.getByTestId("move-go"));
    await waitFor(() => expect(screen.getByTestId("docs-ok")).toBeTruthy());
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
    expect(document.title).not.toMatch(/ALPHA|gateway/i);
    expect(document.cookie).toBe("");
  });
  it("the screen's code draws no select or datalist and keeps nothing in the browser", () => {
    const src = readFileSync("src/screens/documents/Documents.tsx", "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    expect(src).not.toMatch(/<select|<datalist|localStorage|sessionStorage|document\.cookie|console\./);
    const data = readFileSync("src/screens/documents/docs-data.ts", "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    expect(data).not.toMatch(/localStorage|sessionStorage|console\./);
  });
  it("a document moved while it is the locked one: the shell's slot follows it", async () => {
    await openDocs();
    const { setLockedDocument, getLockedDocument } = await import("../src/lib/state");
    act(() => { setLockedDocument({ id: "documents/k-a/Stack/gateway.md", title: "ALPHA One gateway" }); });
    tick("ALPHA One gateway");
    fireEvent.click(screen.getByTestId("sel-move"));
    fireEvent.click(within(screen.getByTestId("move-chooser")).getByText("Recipes"));
    fireEvent.click(screen.getByTestId("move-go"));
    await waitFor(() => expect(getLockedDocument()?.id).toBe("documents/k-a/Recipes/gateway.md"));
  });
});
