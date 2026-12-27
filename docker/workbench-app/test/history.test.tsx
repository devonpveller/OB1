// The History tab of the document screen (rwr-doc-history), against the shared fakes: the documents back end (e2e/docs-fake.mjs) and
// the versions back end (e2e/versions-fake.mjs), the same two the e2e stub runs; the versions fake copies the server's routes
// (routes/documents_versions.ts, documents/versions.ts). One describe per acceptance item of the anchor.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { render, screen, fireEvent, cleanup, waitFor, within, act } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import { App } from "../src/App";
import { DocumentScreen } from "../src/screens/documents/DocumentScreen";
import { ToastProvider } from "../src/shell/Toast";
import { HistoryTab, timing } from "../src/screens/document-editor/HistoryTab";
import { parseRoute } from "../src/lib/router";
import { setFetcher, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { holdAutosave } from "./hold-autosave";
import { createFake, PEOPLE, uid } from "../e2e/docs-fake.mjs";
import { createVersionsFake } from "../e2e/versions-fake.mjs";
import { createChangesFake } from "../e2e/changes-fake.mjs";

const NOW = Date.now();
const docs = createFake({ now: () => NOW });
const vers = createVersionsFake({ docs, now: () => NOW });
const chg = createChangesFake({ docs, vers, now: () => NOW });
let who: "alice" | "bob" = "alice";
let bodies: { method: string; url: string; body: any; who: string }[] = [];
let failVersions = false;
let failRestore = false;
let holdRestore: Promise<void> | null = null;
let holdPutAnswer: Promise<void> | null = null; // a PUT of the file is applied, then its answer is held back
let holdFileGet: Promise<void> | null = null;    // GET of the file waits (the restored text is read late)
let lostSnapshot = false;                          // the snapshot request never answers
let lostRestoreAnswer = false;                    // the restore is applied, its answer is lost
let failFileGet = false;                           // GET of the file answers 500 (the restored text cannot be read)
const CPU = "documents/k-a/Hardware/cpu.md";
const BRAVO = "documents/k-b/bravo.md";
const href = (p: string) => "/documents/d/" + uid(p);
const MARK = "PRIVATE-HISTORY-MARKER-4417";
const fm = (t: string) => `---\ntitle: "ALPHA Upgrading the CPU"\n---\n${t}`;
const V1 = "ALPHA body of the CPU plan.\nSecond line.";
const V2 = "ALPHA body v2.\nSecond line.";
const V3 = `ALPHA body v3 ${MARK}.\nSecond line.\nThird line.`;

function stub() {
  bodies = [];
  setFetcher(async (u, init) => {
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    bodies.push({ method, url: u, body, who });
    const j = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
    const path = u.split("?")[0];
    const me = PEOPLE[who];
    if (path === "/workbench/workspace/whoami") return j({ subject_sub: me.sub, actor_sub: me.sub, name: me.name });
    if (path === "/workbench/auth/me") return j({ mode: "forward-auth", kind: "user", subject_sub: me.sub });
    if (path === "/workbench/settings") return j({ settings: [] });
    if (failVersions && path === "/workbench/documents/versions") return j({ error: "internal" }, 500);
    if (failRestore && path === "/workbench/documents/restore-version") return j({ error: "internal" }, 500);
    if (lostSnapshot && path === "/workbench/documents/snapshot") await new Promise(() => {});
    const w0 = who; // the person the request was sent as, even when the answer is held back
    if (holdRestore && path === "/workbench/documents/restore-version") await holdRestore;
    if (holdFileGet && path === "/workbench/documents/file" && method === "GET") await holdFileGet;
    if (failFileGet && path === "/workbench/documents/file" && method === "GET") return j({ error: "internal" }, 500);
    const cg = chg.handle(w0, method, u);
    if (cg) return j(cg.body, cg.status);
    const v = vers.handle(w0, method, u, body ?? {});
    if (lostRestoreAnswer && path === "/workbench/documents/restore-version") await new Promise(() => {}); // applied on the server, answer never arrives
    if (v) return j(v.body, v.status);
    const r = docs.handle(who, method, u, body ?? {});
    if (holdPutAnswer && path === "/workbench/documents/file" && method === "PUT") await holdPutAnswer;
    if (r) return j(r.body, r.status);
    if (path === "/workbench/contract/gaps") return j({ gaps: [], total: 0, counts: { open: 0, researching: 0, covered: 0, dismissed: 0 } });
    if (path === "/workbench/contract/documents/coverage") return j({ sessions: [] });
    if (path === "/workbench/contract/sessions") return j({ sessions: [] });
    if (path === "/workbench/intake/jobs") return j({ jobs: [] });
    if (path === "/workbench/contract/cleanup/sources") return j({ sources: [], total: 0 });
    if (path === "/workbench/contract/cleanup/reopen-candidates") return j({ candidates: [] });
    return j({ error: "not found" }, 404);
  });
}
// a version made the way the app makes one: a save with commit=1 (the fake's PUT, with the right if_match)
function commit(p: string, text: string, person: "alice" | "bob" = "alice") {
  const g = docs.handle(person, "GET", `/workbench/documents/file?path=${encodeURIComponent(p)}`)!;
  const r = docs.handle(person, "PUT", `/workbench/documents/file?path=${encodeURIComponent(p)}&commit=1`, { content: fm(text), if_match: g.body.hash })!;
  expect(r.status).toBe(200);
}
function plantThree() { commit(CPU, V2); commit(CPU, V3); } // v1 is the planted file
const view = () => EditorView.findFromDOM(screen.getByTestId("doc-editor").querySelector(".cm-editor") as HTMLElement)!;
const editorText = () => view().state.doc.toString();
const type = (text: string) => act(() => { view().dispatch({ changes: { from: 0, to: view().state.doc.length, insert: text } }); });
const openDoc = async (p = CPU, tab = true) => {
  window.history.pushState({}, "", href(p));
  render(<App />);
  await waitFor(() => expect(screen.getByTestId("doc-editor").querySelector(".cm-content")).toBeTruthy());
  await waitFor(() => expect(screen.getByTestId("doc-version").textContent).toMatch(/^v\d/));
  if (tab) fireEvent.click(screen.getByTestId("dtab-history"));
};
const rowsOf = () => within(screen.getByTestId("hist-list")).getAllByRole("listitem").filter((r) => /^ver-\d+$/.test(r.getAttribute("data-testid") ?? ""));
const ver = (n: number) => screen.getByTestId("ver-" + n);
const writes = () => bodies.filter((b) => b.method !== "GET" && b.url.startsWith("/workbench/documents"));
const restorePosts = () => bodies.filter((b) => b.method === "POST" && b.url === "/workbench/documents/restore-version");
const snapPosts = () => bodies.filter((b) => b.method === "POST" && b.url === "/workbench/documents/snapshot");

beforeEach(() => {
  cleanup(); clearRequestLog(); resetState(); docs.reset(); vers.reset(); chg.reset(); who = "alice"; failVersions = false; failRestore = false; holdRestore = null; holdPutAnswer = null; holdFileGet = null; lostRestoreAnswer = false; lostSnapshot = false; failFileGet = false; timing.writeMs = 30000;
  window.localStorage.clear(); window.sessionStorage.clear();
  window.history.pushState({}, "", "/");
  stub();
});
afterEach(() => { vi.restoreAllMocks(); });

describe("the tab lists the versions newest first", () => {
  it("shows version, when, what changed and the snapshot names; the newest is marked current; the tab is built", async () => {
    plantThree();
    vers.handle("alice", "POST", "/workbench/documents/snapshot", { path: CPU, name: "ALPHA before the review", version: 2 });
    await openDoc();
    await waitFor(() => expect(screen.getByTestId("hist-list")).toBeTruthy());
    expect(screen.getByTestId("dpanel-history").textContent).not.toMatch(/not built yet/);
    const rows = rowsOf();
    expect(rows.map((r) => r.getAttribute("data-testid"))).toEqual(["ver-3", "ver-2", "ver-1"]);
    expect(ver(3).textContent).toMatch(/current/i);
    expect(ver(3).textContent).toMatch(/ago|just now|yesterday/);
    expect(ver(3).textContent).toMatch(/edited/i);
    expect(ver(1).textContent).toMatch(/created/i);
    expect(ver(2).textContent).toContain("ALPHA before the review");
    expect(ver(1).textContent).not.toContain("ALPHA before the review");
    await waitFor(() => expect(screen.getByTestId("hist-total").textContent).toMatch(/3 versions/));
    // the raw commit message names the path: it is never put on the screen
    expect(screen.getByTestId("hist-panel").textContent).not.toMatch(/documents\/|k-a/);
  });
  it("older versions are read a page at a time", async () => {
    const d = docs.db().docs.get(CPU)!;
    for (let i = 1; i <= 129; i++) { d.history.push(`documents: edit ${CPU}`); d.blobs = { ...d.blobs, [d.history.length - 1]: fm(`ALPHA body ${i}`) }; }
    d.raw = fm("ALPHA body 129"); d.committed = d.raw;
    await openDoc();
    await waitFor(() => expect(screen.getByTestId("hist-list")).toBeTruthy());
    await waitFor(() => expect(rowsOf().length).toBe(100));
    await waitFor(() => expect(screen.getByTestId("hist-total").textContent).toMatch(/130 versions/));
    fireEvent.click(screen.getByTestId("hist-more"));
    await waitFor(() => expect(rowsOf().length).toBe(130));
    expect(screen.queryByTestId("hist-more")).toBeNull();
    expect(bodies.some((b) => /versions\?.*before=31/.test(b.url))).toBe(true);
  });
  it("a read that fails says so and offers Try again; it never shows an empty list as if there were no history", async () => {
    failVersions = true;
    await openDoc();
    await waitFor(() => expect(screen.getByTestId("hist-err")).toBeTruthy());
    expect(screen.queryByTestId("hist-list")).toBeNull();
    failVersions = false;
    fireEvent.click(within(screen.getByTestId("hist-err")).getByRole("button", { name: /try again/i }));
    await waitFor(() => expect(screen.getByTestId("hist-list")).toBeTruthy());
  });
});

describe("restore shows what will happen before it does it", () => {
  it("the first press acts on nothing: it reads the comparison and explains; the second press restores as a new version", async () => {
    const releaseAutosave = holdAutosave();
    try {
      plantThree();
      await openDoc();
      await waitFor(() => expect(screen.getByTestId("hist-list")).toBeTruthy());
      const before = writes().length;
      fireEvent.click(within(ver(1)).getByRole("button", { name: /^restore/i }));
      await waitFor(() => expect(screen.getByTestId("hist-preview")).toBeTruthy());
      expect(restorePosts()).toEqual([]);
      await waitFor(() => expect(writes().length).toBe(before)); // not even a save
      await waitFor(() => expect(screen.getByTestId("hist-preview").textContent).toMatch(/Before restoring v1/)); // rw-app-gate-under-load: the comparison is read after the first explanation is drawn
      const t = screen.getByTestId("hist-preview").textContent!;
      expect(t).toMatch(/v1/);
      expect(t).toMatch(/Before restoring v1/);       // the snapshot that keeps today's text reachable (the server names it for the version asked for)
      expect(t).toMatch(/new version/i);
      expect(t).toMatch(/v4/);                        // what it becomes
      expect(t).toMatch(/nothing is deleted|nothing is lost|history is kept/i);
      expect(bodies.some((b) => /documents\/compare\?.*from=3.*to=1/.test(b.url))).toBe(true);
      await waitFor(() => expect(editorText()).toBe(V3));                  // the text did not move
      fireEvent.click(screen.getByTestId("hist-restore-ok"));
      await waitFor(() => expect(restorePosts().length).toBe(1));
      await waitFor(() => expect(restorePosts()[0].body).toEqual({ path: CPU, version: 1 }));
      await waitFor(() => expect(editorText()).toBe(V1));
      await waitFor(() => expect(screen.getByTestId("doc-version").textContent).toMatch(/^v4/));
      await waitFor(() => expect(rowsOf().length).toBe(4));
      expect(ver(4).textContent).toMatch(/current/i);
      expect(ver(4).textContent).toMatch(/restored from v1/i);
      expect(ver(3).textContent).toContain("Before restoring v1");
      expect(screen.queryByTestId("hist-preview")).toBeNull();
      // the editor holds the restored text under the new hash: a later save is not a conflict
      expect(screen.getByTestId("doc-version").getAttribute("data-save")).not.toBe("conflict");
      type(V1 + "\nmore");
      fireEvent.click(screen.getByTestId("doc-save"));
      await waitFor(() => expect(screen.getByTestId("doc-version").textContent).toMatch(/^v5/));
    } finally { releaseAutosave(); }
  });
  it("Cancel closes the preview and nothing was written", async () => {
    plantThree();
    await openDoc();
    await waitFor(() => expect(screen.getByTestId("hist-list")).toBeTruthy());
    const before = writes().length;
    fireEvent.click(within(ver(2)).getByRole("button", { name: /^restore/i }));
    await waitFor(() => expect(screen.getByTestId("hist-preview")).toBeTruthy());
    fireEvent.click(screen.getByTestId("hist-restore-cancel"));
    expect(screen.queryByTestId("hist-preview")).toBeNull();
    await waitFor(() => expect(writes().length).toBe(before));
    await waitFor(() => expect(editorText()).toBe(V3));
  });
  it("one confirmation at a time, keyed to its version: while one is open the other Restore buttons wait, and the preview names its own version", async () => {
    plantThree();
    await openDoc();
    await waitFor(() => expect(screen.getByTestId("hist-list")).toBeTruthy());
    fireEvent.click(within(ver(2)).getByRole("button", { name: /^restore/i }));
    await waitFor(() => expect(screen.getByTestId("hist-preview")).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId("hist-preview").getAttribute("data-target")).toBe("2"));
    await waitFor(() => expect((within(ver(1)).getByRole("button", { name: /^restore/i }) as HTMLButtonElement).disabled).toBe(true));
    expect(within(ver(3)).queryByRole("button", { name: /^restore/i })).toBeNull(); // the current version has nothing to restore
    await waitFor(() => expect((screen.getByTestId("hist-snap-add") as HTMLButtonElement).disabled).toBe(true));
    await waitFor(() => expect(screen.getAllByTestId("hist-preview").length).toBe(1));
  });
  it("a version with the text the document has now says nothing would change and cannot be confirmed", async () => {
    plantThree();
    commit(CPU, V1); // v4 has v1's text
    await openDoc();
    await waitFor(() => expect(screen.getByTestId("hist-list")).toBeTruthy());
    fireEvent.click(within(ver(1)).getByRole("button", { name: /^restore/i }));
    await waitFor(() => expect(screen.getByTestId("hist-preview")).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId("hist-preview").textContent).toMatch(/same text as now|nothing would change/i));
    expect(screen.queryByTestId("hist-restore-ok")).toBeNull();
    expect(restorePosts()).toEqual([]);
  });
  it("text typed in the box that is not a version yet is saved as one first, and the preview says so; nothing is lost", async () => {
    const releaseAutosave = holdAutosave();
    try {
      plantThree();
      await openDoc();
      await waitFor(() => expect(screen.getByTestId("hist-list")).toBeTruthy());
      type("ALPHA typed and not saved yet");
      fireEvent.click(within(ver(1)).getByRole("button", { name: /^restore/i }));
      await waitFor(() => expect(screen.getByTestId("hist-preview")).toBeTruthy());
      await waitFor(() => expect(screen.getByTestId("hist-preview").textContent).toMatch(/not a version yet|saved as a version first|v4/i));
      const n = writes().length;
      expect(restorePosts()).toEqual([]);
      fireEvent.click(screen.getByTestId("hist-restore-ok"));
      await waitFor(() => expect(restorePosts().length).toBe(1));
      const order = writes().slice(n).map((b) => b.method + " " + b.url.split("?")[0] + (b.url.includes("commit=1") ? " commit" : ""));
      expect(order[0]).toBe("PUT /workbench/documents/file commit"); // the typed text became a version BEFORE the restore
      expect(order[order.length - 1]).toBe("POST /workbench/documents/restore-version");
      await waitFor(() => expect(editorText()).toBe(V1));
      await waitFor(() => expect(rowsOf().length).toBe(5)); // v1 v2 v3, the typed text, the restore
      expect(ver(4).textContent).toContain("Before restoring v1");
    } finally { releaseAutosave(); }
  });
  it("a refused restore says why in words and leaves the text and the list alone", async () => {
    plantThree();
    await openDoc();
    await waitFor(() => expect(screen.getByTestId("hist-list")).toBeTruthy());
    failRestore = true;
    fireEvent.click(within(ver(1)).getByRole("button", { name: /^restore/i }));
    await waitFor(() => expect(screen.getByTestId("hist-restore-ok")).toBeTruthy());
    fireEvent.click(screen.getByTestId("hist-restore-ok"));
    await waitFor(() => expect(screen.getByTestId("hist-err")).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId("hist-err").textContent).toMatch(/not restored|nothing was changed/i));
    await waitFor(() => expect(editorText()).toBe(V3));
    await waitFor(() => expect(rowsOf().length).toBe(3));
  });
  it("a document trashed meanwhile is refused with the server's words, not a crash", async () => {
    plantThree();
    await openDoc();
    await waitFor(() => expect(screen.getByTestId("hist-list")).toBeTruthy());
    fireEvent.click(within(ver(1)).getByRole("button", { name: /^restore/i }));
    await waitFor(() => expect(screen.getByTestId("hist-restore-ok")).toBeTruthy());
    docs.handle("alice", "POST", "/workbench/documents/trash", { path: CPU });
    fireEvent.click(screen.getByTestId("hist-restore-ok"));
    await waitFor(() => expect(screen.getByTestId("hist-err")).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId("hist-err").textContent).toMatch(/no such document|There is no such document/i));
  });
});

describe("Create version snapshot", () => {
  it("names the newest version; the name is required and at most 120 characters; the box is cleared after", async () => {
    plantThree();
    await openDoc();
    await waitFor(() => expect(screen.getByTestId("hist-list")).toBeTruthy());
    const add = screen.getByTestId("hist-snap-add") as HTMLButtonElement;
    expect(add.disabled).toBe(true);
    fireEvent.change(screen.getByTestId("hist-snap-name"), { target: { value: "x".repeat(121) } });
    expect(add.disabled).toBe(true);
    await waitFor(() => expect(screen.getByTestId("hist-panel").textContent).toMatch(/at most 120/));
    fireEvent.change(screen.getByTestId("hist-snap-name"), { target: { value: "ALPHA ready for review" } });
    expect(add.disabled).toBe(false);
    fireEvent.click(add);
    await waitFor(() => expect(snapPosts().length).toBe(1));
    await waitFor(() => expect(snapPosts()[0].body).toEqual({ path: CPU, name: "ALPHA ready for review" }));
    await waitFor(() => expect(ver(3).textContent).toContain("ALPHA ready for review"));
    await waitFor(() => expect((screen.getByTestId("hist-snap-name") as HTMLTextAreaElement).value).toBe(""));
  });
  it("text typed and not yet a version is saved first, so the snapshot is on what the person sees", async () => {
    const releaseAutosave = holdAutosave();
    try {
      plantThree();
      await openDoc();
      await waitFor(() => expect(screen.getByTestId("hist-list")).toBeTruthy());
      type("ALPHA typed text");
      fireEvent.change(screen.getByTestId("hist-snap-name"), { target: { value: "ALPHA mark" } });
      fireEvent.click(screen.getByTestId("hist-snap-add"));
      await waitFor(() => expect(snapPosts().length).toBe(1));
      const order = writes().map((b) => b.method + " " + (b.url.includes("commit=1") ? "commit" : b.url.split("?")[0]));
      expect(order.indexOf("PUT commit")).toBeGreaterThan(-1);
      expect(order.indexOf("PUT commit")).toBeLessThan(order.indexOf("POST /workbench/documents/snapshot"));
      await waitFor(() => expect(ver(4).textContent).toContain("ALPHA mark"));
    } finally { releaseAutosave(); }
  });
  it("a refusal (a name the server rejects) is shown in the server's words and the draft stays", async () => {
    plantThree();
    await openDoc();
    await waitFor(() => expect(screen.getByTestId("hist-list")).toBeTruthy());
    fireEvent.change(screen.getByTestId("hist-snap-name"), { target: { value: "bad\u0001name" } });
    fireEvent.click(screen.getByTestId("hist-snap-add"));
    await waitFor(() => expect(screen.getByTestId("hist-err").textContent).toMatch(/needs a name of 1 to 120/));
    await waitFor(() => expect((screen.getByTestId("hist-snap-name") as HTMLTextAreaElement).value).toBe("bad\u0001name"));
  });
});

describe("what the restore does to what is on screen (attempt 1 defects)", () => {
  it("P1 text typed while the restore request is in flight is never dropped: it stays in the box and is autosaved over the restored file", async () => {
    const releaseAutosave = holdAutosave();
    try {
      plantThree();
      await openDoc();
      await waitFor(() => expect(screen.getByTestId("hist-list")).toBeTruthy());
      fireEvent.click(within(ver(1)).getByRole("button", { name: /^restore/i }));
      await waitFor(() => expect(screen.getByTestId("hist-restore-ok")).toBeTruthy());
      let release!: () => void;
      holdRestore = new Promise<void>((r) => { release = r; });
      fireEvent.click(screen.getByTestId("hist-restore-ok"));
      await waitFor(() => expect(restorePosts().length).toBe(1));
      type(V3 + "\nTYPED-DURING-RESTORE");
      release();
      await waitFor(() => expect(rowsOf().length).toBe(4));
      await waitFor(() => expect(editorText()).toContain("TYPED-DURING-RESTORE"));
      expect(screen.getByTestId("doc-version").getAttribute("data-save")).not.toBe("saved");
      // the pause ends now (and again on each look until the restore's hold is over), not whenever a starved machine gets there
      await waitFor(() => { act(() => { releaseAutosave.fire(); }); expect(docs.db().docs.get(CPU)!.raw ?? "").toContain("TYPED-DURING-RESTORE"); }, { timeout: 150000 });
      expect(screen.getByTestId("doc-version").getAttribute("data-save")).not.toBe("conflict");
    } finally { releaseAutosave(); }
  }, 600000);
  it("P2 unsaved box text and a version equal to the last saved one: the preview says the box text is replaced, never that nothing changes", async () => {
    const releaseAutosave = holdAutosave();
    try {
      plantThree();
      commit(CPU, V1); // v4 = v1's text
      await openDoc();
      await waitFor(() => expect(screen.getByTestId("hist-list")).toBeTruthy());
      type("ALPHA TYPED-UNSAVED text");
      fireEvent.click(within(ver(1)).getByRole("button", { name: /^restore/i }));
      await waitFor(() => expect(screen.getByTestId("hist-restore-ok")).toBeTruthy());
      const pv = screen.getByTestId("hist-preview").textContent!;
      expect(pv).not.toMatch(/would change nothing|same text as now/);
      await waitFor(() => expect(screen.getByTestId("hist-box-replaced").textContent).toMatch(/replaces it/));
      fireEvent.click(screen.getByTestId("hist-restore-ok"));
      await waitFor(() => expect(editorText()).toBe(V1));
    } finally { releaseAutosave(); }
  });
  it("P4 typing after the question opened makes it read again (the numbers and the box note change) before anything is sent", async () => {
    const releaseAutosave = holdAutosave();
    try {
      plantThree();
      await openDoc();
      await waitFor(() => expect(screen.getByTestId("hist-list")).toBeTruthy());
      fireEvent.click(within(ver(1)).getByRole("button", { name: /^restore/i }));
      await waitFor(() => expect(screen.getByTestId("hist-restore-ok")).toBeTruthy());
      await waitFor(() => expect(screen.getByTestId("hist-preview").textContent).toMatch(/new version, v4/));
      type("ALPHA TYPED-DURING-CONFIRM");
      await waitFor(() => expect(screen.getByTestId("hist-preview").textContent).toMatch(/not a version yet/));
      await waitFor(() => expect(screen.getByTestId("hist-restore-ok")).toBeTruthy());
      await waitFor(() => expect(screen.getByTestId("hist-preview").textContent).toMatch(/new version, v5/));
      expect(restorePosts()).toEqual([]);
      const n = writes().length;
      fireEvent.click(screen.getByTestId("hist-restore-ok"));
      await waitFor(() => expect(restorePosts().length).toBe(1));
      const order = writes().slice(n).map((b) => b.method + " " + b.url.split("?")[0] + (b.url.includes("commit=1") ? " commit" : ""));
      expect(order[0]).toBe("PUT /workbench/documents/file commit");
      await waitFor(() => expect(rowsOf().length).toBe(5));
    } finally { releaseAutosave(); }
  });
  it("P4b a Save made after the question opened also makes it read again, and a confirm on a stale question sends nothing", async () => {
    const releaseAutosave = holdAutosave();
    try {
      plantThree();
      await openDoc();
      await waitFor(() => expect(screen.getByTestId("hist-list")).toBeTruthy());
      type("ALPHA typed before opening");
      fireEvent.click(within(ver(1)).getByRole("button", { name: /^restore/i }));
      await waitFor(() => expect(screen.getByTestId("hist-restore-ok")).toBeTruthy());
      await waitFor(() => expect(screen.getByTestId("hist-preview").textContent).toMatch(/new version, v5/));
      fireEvent.click(screen.getByTestId("doc-save"));
      await waitFor(() => expect(screen.getByTestId("hist-preview").textContent).toMatch(/new version, v5/));
      await waitFor(() => expect(screen.getByTestId("hist-preview").textContent).not.toMatch(/not a version yet/));
      expect(restorePosts()).toEqual([]);
    } finally { releaseAutosave(); }
  });
  it("P6 the person changes while a restore is in flight: nothing of alice's is asked or said under bob", async () => {
    plantThree();
    window.history.pushState({}, "", href(CPU));
    const route = () => ({ route: parseRoute(window.location.pathname), params: { ref: uid(CPU) }, whoAnswered: true });
    const ui = (subject: string) => <ToastProvider><DocumentScreen {...route()} subject={subject} /></ToastProvider>;
    const r = render(ui("u-alice"));
    await waitFor(() => expect(screen.getByTestId("doc-editor").querySelector(".cm-content")).toBeTruthy());
    fireEvent.click(screen.getByTestId("dtab-history"));
    await waitFor(() => expect(screen.getByTestId("hist-list")).toBeTruthy());
    fireEvent.click(within(ver(1)).getByRole("button", { name: /^restore/i }));
    await waitFor(() => expect(screen.getByTestId("hist-restore-ok")).toBeTruthy());
    let release!: () => void;
    holdRestore = new Promise<void>((res) => { release = res; });
    fireEvent.click(screen.getByTestId("hist-restore-ok"));
    await waitFor(() => expect(restorePosts().length).toBe(1));
    who = "bob";
    const n = bodies.length;
    act(() => resetState());
    r.rerender(ui("u-bob"));
    await waitFor(() => expect(screen.getByTestId("doc-gone")).toBeTruthy());
    release();
    await new Promise((res) => setTimeout(res, 800));
    const after = bodies.slice(n).filter((b) => b.who === "bob").map((b) => b.method + " " + decodeURIComponent(b.url));
    expect(after.filter((u) => u.includes("k-a"))).toEqual([]);
    expect(document.body.textContent).not.toMatch(/Restored v|ALPHA|PRIVATE-HISTORY/);
  }, 600000);
});

describe("guards the attempt-1 mutants slipped through", () => {
  it("a triple press of the confirm, before any re-render, sends exactly one restore", async () => {
    plantThree();
    await openDoc();
    await waitFor(() => expect(screen.getByTestId("hist-list")).toBeTruthy());
    fireEvent.click(within(ver(1)).getByRole("button", { name: /^restore/i }));
    await waitFor(() => expect(screen.getByTestId("hist-restore-ok")).toBeTruthy());
    const b = screen.getByTestId("hist-restore-ok");
    act(() => { b.click(); b.click(); b.click(); });
    await waitFor(() => expect(rowsOf().length).toBe(4));
    await new Promise((r) => setTimeout(r, 300));
    await waitFor(() => expect(restorePosts().length).toBe(1));
  });
  it("Create version snapshot stays off while a restore question is open, even with a name typed", async () => {
    plantThree();
    await openDoc();
    await waitFor(() => expect(screen.getByTestId("hist-list")).toBeTruthy());
    fireEvent.change(screen.getByTestId("hist-snap-name"), { target: { value: "ALPHA a real name" } });
    await waitFor(() => expect((screen.getByTestId("hist-snap-add") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(within(ver(1)).getByRole("button", { name: /^restore/i }));
    await waitFor(() => expect(screen.getByTestId("hist-preview")).toBeTruthy());
    await waitFor(() => expect((screen.getByTestId("hist-snap-add") as HTMLButtonElement).disabled).toBe(true));
    fireEvent.keyDown(screen.getByTestId("hist-snap-name"), { key: "Enter" });
    await new Promise((r) => setTimeout(r, 200));
    expect(snapPosts()).toEqual([]);
  });
  it("the tab itself starts from nothing for another person: the draft and the open question are gone", async () => {
    plantThree();
    const props = { path: CPU, settle: async () => true, unsaved: () => false, adopt: async () => "replaced" as const, ifSamePerson: async <T,>(f: () => Promise<T> | T) => ({ ran: true as const, value: await f() }) };
    const ui = (subject: string) => <ToastProvider><HistoryTab subject={subject} {...props} /></ToastProvider>;
    const r = render(ui("u-alice"));
    await waitFor(() => expect(screen.getByTestId("hist-list")).toBeTruthy());
    fireEvent.change(screen.getByTestId("hist-snap-name"), { target: { value: "ALPHA draft" } });
    fireEvent.click(within(ver(1)).getByRole("button", { name: /^restore/i }));
    await waitFor(() => expect(screen.getByTestId("hist-preview")).toBeTruthy());
    r.rerender(ui("u-bob"));
    expect(screen.queryByTestId("hist-preview")).toBeNull();
    await waitFor(() => expect(screen.queryByTestId("hist-snap-name")).toBeTruthy());
    await waitFor(() => expect((screen.getByTestId("hist-snap-name") as HTMLTextAreaElement).value).toBe(""));
  });
  it("the length limit counts runs of spaces as one, as the server does: 120 padded characters are accepted and sent trimmed and collapsed", async () => {
    plantThree();
    await openDoc();
    await waitFor(() => expect(screen.getByTestId("hist-list")).toBeTruthy());
    const spaced = "a  ".repeat(50).trim(); // 148 characters, 99 after the server's collapse
    fireEvent.change(screen.getByTestId("hist-snap-name"), { target: { value: spaced } });
    await waitFor(() => expect((screen.getByTestId("hist-snap-add") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId("hist-snap-add"));
    await waitFor(() => expect(snapPosts().length).toBe(1));
    await waitFor(() => expect(snapPosts()[0].body.name).toBe(spaced.replace(/\s+/g, " ")));
  });
});

describe("proposed changes", () => {
  // rwr-history-changes replaced the pin "no request, no section" knowingly: the list is read and shown now (test/history-changes.test.tsx
  // holds the acceptance cases). What stays pinned here: with none planted the tab says so, and it reads only the existing list route.
  it("the tab reads the open changes through the existing list route only, and with none it says so (the tab reads '0 changes')", async () => {
    plantThree();
    await openDoc();
    await waitFor(() => expect(screen.getByTestId("hist-list")).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId("chg-empty")).toBeTruthy());
    const asked = bodies.filter((b) => /documents\/changes|document_changes/.test(b.url));
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every((b) => b.method === "GET" && b.url.startsWith("/workbench/documents/changes?"))).toBe(true);
    expect(screen.getByTestId("dbadge-history").textContent).toBe("0"); // rwr-doc-tools-panel: zero is a number on the list ("0 changes", as the canvas)
  });
});

describe("two identities", () => {
  it("bob sees only his own document's history; none of alice's versions, snapshots or marker, and asks for no path of hers", async () => {
    plantThree();
    vers.handle("alice", "POST", "/workbench/documents/snapshot", { path: CPU, name: `ALPHA ${MARK} snap` });
    who = "bob";
    await openDoc(BRAVO);
    await waitFor(() => expect(screen.getByTestId("hist-list")).toBeTruthy());
    await waitFor(() => expect(rowsOf().length).toBe(1));
    expect(document.body.innerHTML).not.toMatch(new RegExp(`${MARK}|ALPHA`));
    expect(bodies.filter((b) => b.url.includes("/versions") || b.url.includes("/compare") || b.url.includes("/snapshot")).every((b) => !decodeURIComponent(b.url + JSON.stringify(b.body)).includes("k-a"))).toBe(true);
  });
  it("another person's path is the same answer as a missing one, in the tab's words as well", async () => {
    plantThree();
    who = "bob";
    const r1 = vers.handle("bob", "GET", `/workbench/documents/versions?path=${encodeURIComponent(CPU)}`);
    const r2 = vers.handle("bob", "GET", `/workbench/documents/versions?path=${encodeURIComponent("documents/k-b/none.md")}`);
    expect(r1).toEqual(r2);
    const s1 = vers.handle("bob", "POST", "/workbench/documents/restore-version", { path: CPU, version: 1 });
    const s2 = vers.handle("bob", "POST", "/workbench/documents/restore-version", { path: "documents/k-b/none.md", version: 1 });
    expect(s1).toEqual(s2);
  });
  it("when the person changes without a reload, the draft, the open preview and every message are gone, and nothing of alice is asked under bob", async () => {
    plantThree();
    vers.handle("alice", "POST", "/workbench/documents/snapshot", { path: CPU, name: `ALPHA ${MARK} snap` });
    window.history.pushState({}, "", href(CPU));
    const route = () => ({ route: parseRoute(window.location.pathname), params: { ref: uid(CPU) }, whoAnswered: true });
    const ui = (subject: string) => <ToastProvider><DocumentScreen {...route()} subject={subject} /></ToastProvider>;
    const r = render(ui("u-alice"));
    await waitFor(() => expect(screen.getByTestId("doc-editor").querySelector(".cm-content")).toBeTruthy());
    fireEvent.click(screen.getByTestId("dtab-history"));
    await waitFor(() => expect(screen.getByTestId("hist-list")).toBeTruthy());
    fireEvent.change(screen.getByTestId("hist-snap-name"), { target: { value: `ALPHA ${MARK} draft` } });
    fireEvent.click(within(ver(1)).getByRole("button", { name: /^restore/i }));
    await waitFor(() => expect(screen.getByTestId("hist-preview")).toBeTruthy());
    who = "bob";
    const n = bodies.length;
    act(() => resetState());
    r.rerender(ui("u-bob"));
    await waitFor(() => expect(screen.getByTestId("doc-gone")).toBeTruthy());
    expect(document.body.innerHTML).not.toMatch(new RegExp(`${MARK}|ALPHA`));
    expect(bodies.slice(n).some((b) => b.method !== "GET" && b.url.startsWith("/workbench/documents/"))).toBe(false);
    expect(JSON.stringify(bodies.slice(n))).not.toContain(MARK);
    expect(restorePosts()).toEqual([]);
  });
  it("a restore or a snapshot after a silent change of person sends nothing under the new session and says so", async () => {
    plantThree();
    await openDoc();
    await waitFor(() => expect(screen.getByTestId("hist-list")).toBeTruthy());
    fireEvent.click(within(ver(1)).getByRole("button", { name: /^restore/i }));
    await waitFor(() => expect(screen.getByTestId("hist-restore-ok")).toBeTruthy());
    who = "bob"; // the session is bob's; this page has not been told
    fireEvent.click(screen.getByTestId("hist-restore-ok"));
    await waitFor(() => expect(screen.getByTestId("hist-err").textContent).toMatch(/could not confirm that you are still/i));
    expect(restorePosts()).toEqual([]);
    fireEvent.click(screen.getByTestId("hist-restore-cancel"));
    fireEvent.change(screen.getByTestId("hist-snap-name"), { target: { value: "ALPHA late" } });
    fireEvent.click(screen.getByTestId("hist-snap-add"));
    await waitFor(() => expect(screen.getByTestId("hist-err").textContent).toMatch(/could not confirm that you are still/i));
    expect(snapPosts()).toEqual([]);
  });
});

describe("nothing private in the browser or on shared surfaces", () => {
  it("after reading, snapshotting and restoring, the browser holds no marker, no version text, and the page title is the app's", async () => {
    plantThree();
    await openDoc();
    await waitFor(() => expect(screen.getByTestId("hist-list")).toBeTruthy());
    fireEvent.change(screen.getByTestId("hist-snap-name"), { target: { value: `ALPHA ${MARK} snap` } });
    fireEvent.click(screen.getByTestId("hist-snap-add"));
    await waitFor(() => expect(ver(3).textContent).toContain(MARK));
    fireEvent.click(within(ver(1)).getByRole("button", { name: /^restore/i }));
    await waitFor(() => expect(screen.getByTestId("hist-restore-ok")).toBeTruthy());
    fireEvent.click(screen.getByTestId("hist-restore-ok"));
    await waitFor(() => expect(rowsOf().length).toBe(4));
    const keep = (s: Storage) => Array.from({ length: s.length }, (_, i) => `${s.key(i)}=${s.getItem(s.key(i)!)}`).join("\n");
    expect(keep(window.localStorage) + keep(window.sessionStorage)).not.toMatch(new RegExp(`${MARK}|ALPHA|snap|version`, "i"));
    expect(document.title).not.toMatch(new RegExp(`${MARK}|ALPHA`));
    const keys = bodies.filter((b) => b.method !== "GET" && b.url.startsWith("/workbench/settings")).map((b) => decodeURIComponent(b.url.split("/").pop()!));
    expect(keys.filter((k) => !["ui.locked_document", "ui.last_document", "ui.start_screen", "library.recent"].includes(k))).toEqual([]);
  });
  it("the tab's source keeps nothing in the browser and uses no select or datalist", () => {
    const src = ["HistoryTab.tsx", "history-data.ts", "history.css"].map((f) => readFileSync(`src/screens/document-editor/${f}`, "utf8")).join("\n");
    expect(src).not.toMatch(/localStorage|sessionStorage|indexedDB|document\.title|<select|<datalist|document\.cookie/);
  });
  it("the panel holds no select or datalist when rendered", async () => {
    plantThree();
    await openDoc();
    await waitFor(() => expect(screen.getByTestId("hist-list")).toBeTruthy());
    fireEvent.click(within(ver(1)).getByRole("button", { name: /^restore/i }));
    await waitFor(() => expect(screen.getByTestId("hist-preview")).toBeTruthy());
    expect(screen.getByTestId("hist-panel").querySelector("select, datalist")).toBeNull();
  });
});

describe("the stylesheet", () => {
  const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");
  const css = readFileSync("src/screens/document-editor/history.css", "utf8");
  const selectors = [...strip(css).matchAll(/(?:^|[}{;])\s*([^{}@;]+)\{/g)].flatMap((m) => m[1].split(",").map((s) => s.trim())).filter(Boolean);
  it("every rule applies only inside .hist", () => {
    expect(selectors.length).toBeGreaterThan(10);
    expect(selectors.filter((s) => !/^\.hist(\s|$)/.test(s))).toEqual([]);
  });
  it("long names, rows and the comparison wrap, so nothing inside main is wider than main at 400 px", () => {
    expect(css).toMatch(/\.hist \*\s*\{[^}]*min-width:\s*0/);
    expect(css).toMatch(/\.hist \.hist-snap\s*\{[^}]*overflow-wrap:\s*anywhere/);
    expect(css).toMatch(/\.hist \.hist-diff\s*\{[^}]*white-space:\s*pre-wrap/);
    expect(css).toMatch(/\.hist \.hist-diff\s*\{[^}]*overflow-wrap:\s*anywhere/);
  });
});

// ---- rwr-history-polish (FU1-FU9, from reviews/rwr-doc-history-review1.md) ----
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const filePuts = () => bodies.filter((b) => b.method === "PUT" && b.url.startsWith("/workbench/documents/file"));
const toasts = () => screen.queryAllByTestId("toast").map((t) => t.textContent ?? "").join(" / ");
const openQuestion = async (n: number) => {
  await waitFor(() => expect(screen.getByTestId("hist-list")).toBeTruthy());
  fireEvent.click(within(ver(n)).getByRole("button", { name: /^restore/i }));
  await waitFor(() => expect(screen.getByTestId("hist-restore-ok")).toBeTruthy());
};
const tabProps = { path: CPU, settle: async () => true, unsaved: () => false, ifSamePerson: async <T,>(f: () => Promise<T> | T) => ({ ran: true as const, value: await f() }) };

describe("FU1 the toast never says the text is autosaved when it is not", () => {
  const confirmWith = async (adopt: () => Promise<"replaced" | "kept" | "conflict" | "gone">) => {
    plantThree();
    render(<ToastProvider><HistoryTab subject="u-alice" {...tabProps} adopt={adopt} /></ToastProvider>);
    await openQuestion(1);
    fireEvent.click(screen.getByTestId("hist-restore-ok"));
    await waitFor(() => expect(toasts()).toMatch(/Restored v1 as v4/));
    return toasts();
  };
  it("a conflicted box: the toast says the text is in the box and NOT saved and points to the message above the box", async () => {
    const t = await confirmWith(async () => "conflict");
    expect(t).toMatch(/in the box/);
    expect(t).toMatch(/NOT saved/);
    expect(t).toMatch(/message above the box/);
    expect(t).not.toMatch(/autosaved/i);
  });
  it("a dirty, non-conflicted box still says its text is autosaved", async () => {
    const t = await confirmWith(async () => "kept");
    expect(t).toMatch(/autosaved/);
    expect(t).not.toMatch(/NOT saved/);
  });
  it("a replaced box says nothing about the box's text", async () => {
    const t = await confirmWith(async () => "replaced");
    expect(t).not.toMatch(/autosaved|NOT saved/);
  });
});

describe("FU1 the conflict banner names its cause", () => {
  it("a restore whose restored text cannot be read, with text typed meanwhile, leaves the box conflicted and the banner says the restore from History caused it", async () => {
    plantThree();
    await openDoc();
    await openQuestion(1);
    let release!: () => void;
    holdRestore = new Promise<void>((r) => { release = r; });
    fireEvent.click(screen.getByTestId("hist-restore-ok"));
    await waitFor(() => expect(restorePosts().length).toBe(1));
    type(V3 + "\nTYPED-DURING-RESTORE");
    const putsBefore = filePuts().length;
    failFileGet = true;
    release();
    await waitFor(() => expect(screen.getByTestId("doc-conflict")).toBeTruthy());
    const b = screen.getByTestId("doc-conflict").textContent!;
    expect(b).toMatch(/restor/i);
    expect(b).toMatch(/History/);
    expect(b).not.toMatch(/another tab or window/);
    await waitFor(() => expect(toasts()).toMatch(/Restored v1 as v4/));
    await waitFor(() => expect(toasts()).toMatch(/NOT saved/));
    expect(toasts()).not.toMatch(/autosaved/i);
    await waitFor(() => expect(editorText()).toContain("TYPED-DURING-RESTORE"));
    await sleep(2000);
    await waitFor(() => expect(filePuts().length).toBe(putsBefore)); // X7: nothing was sent with the stale hash
  }, 600000);
  it("a conflict from a genuinely other session keeps the old wording", async () => {
    plantThree();
    await openDoc(CPU, false);
    commit(CPU, "ALPHA changed in another tab");
    type("ALPHA my text");
    fireEvent.click(screen.getByTestId("doc-save"));
    await waitFor(() => expect(screen.getByTestId("doc-conflict")).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId("doc-conflict").textContent).toMatch(/another tab or window/));
    expect(screen.getByTestId("doc-conflict").textContent).not.toMatch(/restore/i);
  });
});

describe("FU1 ordering and FU6 late answers", () => {
  it("with a History write in flight a keystroke sends no save; after it settles the text is saved against the restored hash exactly once", async () => {
    plantThree();
    await openDoc();
    await openQuestion(1);
    let release!: () => void;
    holdRestore = new Promise<void>((r) => { release = r; });
    fireEvent.click(screen.getByTestId("hist-restore-ok"));
    await waitFor(() => expect(restorePosts().length).toBe(1));
    const n = filePuts().length;
    type(V3 + "\nTYPED-IN-WINDOW");
    await sleep(2300); // past the autosave pause (1500 ms)
    await waitFor(() => expect(filePuts().length).toBe(n)); // nothing was sent while the restore was in flight
    release();
    await waitFor(() => expect(docs.db().docs.get(CPU)!.raw ?? "").toContain("TYPED-IN-WINDOW"), { timeout: 150000 });
    await sleep(2300);
    await waitFor(() => expect(filePuts().length).toBe(n + 1)); // once
    await waitFor(() => expect(editorText()).toContain("TYPED-IN-WINDOW"));
    expect(screen.getByTestId("doc-version").getAttribute("data-save")).not.toBe("conflict");
  }, 600000);
  it("FU6 an autosave answer that arrives after the restore was adopted does not move the hash back: the next edit is no conflict", async () => {
    plantThree();
    await openDoc();
    await openQuestion(1);
    let release!: () => void, releaseAnswer!: () => void;
    holdRestore = new Promise<void>((r) => { release = r; });
    holdPutAnswer = new Promise<void>((r) => { releaseAnswer = r; });
    fireEvent.click(screen.getByTestId("hist-restore-ok"));
    await waitFor(() => expect(restorePosts().length).toBe(1));
    type(V3 + "\nTYPED-FU6");
    await sleep(2300);
    release();
    await waitFor(() => expect(rowsOf().length).toBeGreaterThanOrEqual(4));
    await sleep(300);
    releaseAnswer();
    await sleep(500);
    holdPutAnswer = null;
    expect(screen.getByTestId("doc-version").getAttribute("data-save")).not.toBe("conflict");
    type(V1 + "\nNEXT-EDIT-FU6");
    fireEvent.click(screen.getByTestId("doc-save"));
    await waitFor(() => expect(docs.db().docs.get(CPU)!.raw ?? "").toContain("NEXT-EDIT-FU6"), { timeout: 150000 });
    expect(screen.getByTestId("doc-version").getAttribute("data-save")).not.toBe("conflict");
  }, 600000);
});

describe("FU2 / FU3 the numbers in the question are the numbers of the restore", () => {
  it("FU2 type then delete so the box equals the last version: no 'saved as a version first' step, and the toast number matches", async () => {
    const releaseAutosave = holdAutosave();
    try {
      plantThree();
      await openDoc();
      await waitFor(() => expect(screen.getByTestId("hist-list")).toBeTruthy());
      type("ALPHA something else");
      type(V3);
      fireEvent.click(within(ver(1)).getByRole("button", { name: /^restore/i }));
      await waitFor(() => expect(screen.getByTestId("hist-restore-ok")).toBeTruthy());
      const t = screen.getByTestId("hist-preview").textContent!;
      expect(t).not.toMatch(/version first|not a version yet/);
      expect(t).toMatch(/new version, v4/);
      fireEvent.click(screen.getByTestId("hist-restore-ok"));
      await waitFor(() => expect(toasts()).toMatch(/Restored v1 as v4/));
      await waitFor(() => expect(rowsOf().length).toBe(4));
    } finally { releaseAutosave(); }
  });
  it("FU3 a version added by another session after the question was read: the confirm re-asks with the new numbers and sends no restore", async () => {
    plantThree();
    await openDoc();
    await openQuestion(1);
    await waitFor(() => expect(screen.getByTestId("hist-preview").textContent).toMatch(/new version, v4/));
    commit(CPU, "ALPHA from another session");
    fireEvent.click(screen.getByTestId("hist-restore-ok"));
    await waitFor(() => expect(screen.getByTestId("hist-preview").textContent).toMatch(/new version, v5/));
    expect(restorePosts()).toEqual([]);
    await waitFor(() => expect(screen.getByTestId("hist-note").textContent).toMatch(/another session|changed|moved/i));
    fireEvent.click(screen.getByTestId("hist-restore-ok"));
    await waitFor(() => expect(restorePosts().length).toBe(1));
    await waitFor(() => expect(toasts()).toMatch(/Restored v1 as v5/));
  });
});

describe("FU4 / FU5 same-tick guards", () => {
  it("FU4 two Enter presses in the snapshot name box in one tick send exactly one snapshot", async () => {
    plantThree();
    await openDoc();
    await waitFor(() => expect(screen.getByTestId("hist-list")).toBeTruthy());
    const box = screen.getByTestId("hist-snap-name");
    fireEvent.change(box, { target: { value: "ALPHA once only" } });
    act(() => { fireEvent.keyDown(box, { key: "Enter" }); fireEvent.keyDown(box, { key: "Enter" }); });
    await waitFor(() => expect(snapPosts().length).toBeGreaterThanOrEqual(1));
    await sleep(400);
    await waitFor(() => expect(snapPosts().length).toBe(1));
  });
  it("FU5 (tester T4c) the confirm pressed in the same tick as a keystroke sends no restore; the question is read again", async () => {
    plantThree();
    await openDoc();
    await openQuestion(1);
    const n = writes().length;
    const ok = screen.getByTestId("hist-restore-ok");
    view().dispatch({ changes: { from: 0, to: view().state.doc.length, insert: "ALPHA SAMETICK-4C" } });
    ok.click();
    await sleep(600);
    expect(writes().slice(n).filter((b) => b.url.includes("restore-version"))).toEqual([]);
    await waitFor(() => expect(screen.getByTestId("hist-preview").textContent).toMatch(/not a version yet|saved as a version first/), { timeout: 150000 });
  }, 600000);
});

describe("FU8 FU9 FU7", () => {
  it("FU8 the comparison is a named region in the tab order", async () => {
    plantThree();
    await openDoc();
    await openQuestion(1);
    const r = screen.getByRole("region", { name: /What restoring v1 changes/ });
    expect(r.tabIndex).toBe(0);
    expect(r.getAttribute("data-testid")).toBe("hist-diff");
  });
  it("FU9 only the server reports unsaved text and the box is clean: step 1 says the latest saved text; a dirty box says the text in the box", async () => {
    const releaseAutosave = holdAutosave();
    try {
      plantThree();
      const g = docs.handle("alice", "GET", `/workbench/documents/file?path=${encodeURIComponent(CPU)}`)!;
      expect(docs.handle("alice", "PUT", `/workbench/documents/file?path=${encodeURIComponent(CPU)}`, { content: fm("ALPHA written by another tab"), if_match: g.body.hash })!.status).toBe(200);
      await openDoc();
      await openQuestion(1);
      const t = screen.getByTestId("hist-preview").textContent!;
      expect(t).toMatch(/latest saved text is not a version yet/);
      expect(t).not.toMatch(/text in the box/);
      fireEvent.click(screen.getByTestId("hist-restore-cancel"));
      type("ALPHA typed in the box");
      fireEvent.click(within(ver(1)).getByRole("button", { name: /^restore/i }));
      await waitFor(() => expect(screen.getByTestId("hist-restore-ok")).toBeTruthy());
      await waitFor(() => expect(screen.getByTestId("hist-preview").textContent).toMatch(/The text in the box is not a version yet/));
    } finally { releaseAutosave(); }
  });
  it("FU7 the small buttons in the tab have no fixed height", () => {
    const css = readFileSync("src/screens/document-editor/history.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const rule = /\.hist \.btn\.sm\s*\{([^}]*)\}/.exec(css)![1];
    expect(rule).toMatch(/min-height:\s*28px/);
    expect(rule).toMatch(/height:\s*auto/);
    expect(rule).not.toMatch(/(^|[;\s])height:\s*28px/);
  });
});

// ---- review 1 (r-hist-polish): R1 unmount mid-restore, R2 autosave between typing and deleting, F1 deadline, X1/X7 ----
describe("R1 a restore that answers after the History panel is gone is still adopted", () => {
  it("A: the person opens another tab while the restore is in flight: the box takes the restored text and the next edit saves without a conflict", async () => {
    plantThree();
    await openDoc();
    await openQuestion(1);
    let release!: () => void;
    holdRestore = new Promise<void>((r) => { release = r; });
    fireEvent.click(screen.getByTestId("hist-restore-ok"));
    await waitFor(() => expect(restorePosts().length).toBe(1));
    fireEvent.click(screen.getByTestId("dtab-references"));
    await waitFor(() => expect(screen.queryByTestId("hist-panel")).toBeNull());
    release();
    await waitFor(() => expect(editorText()).toBe(V1), { timeout: 150000 });
    type(V1 + "\nAFTER-TAB-SWITCH");
    await waitFor(() => expect(docs.db().docs.get(CPU)!.raw ?? "").toContain("AFTER-TAB-SWITCH"), { timeout: 150000 });
    expect(screen.getByTestId("doc-version").getAttribute("data-save")).not.toBe("conflict");
  }, 600000);
  it("B: text typed during the restore and the screen left by a link: that text is saved once against the restored hash, not lost", async () => {
    plantThree();
    await openDoc();
    await openQuestion(1);
    let release!: () => void;
    holdRestore = new Promise<void>((r) => { release = r; });
    fireEvent.click(screen.getByTestId("hist-restore-ok"));
    await waitFor(() => expect(restorePosts().length).toBe(1));
    type(V3 + "\nTYPED-THEN-LEFT");
    const n = filePuts().length;
    fireEvent.click(within(screen.getByTestId("breadcrumb")).getByRole("link", { name: /documents/i }));
    await waitFor(() => expect(screen.queryByTestId("doc-editor")).toBeNull());
    release();
    await waitFor(() => expect(docs.db().docs.get(CPU)!.raw ?? "").toContain("TYPED-THEN-LEFT"), { timeout: 150000 });
    await sleep(500);
    await waitFor(() => expect(filePuts().length).toBe(n + 1));
    expect(toasts()).not.toMatch(/NOT saved/);
  }, 600000);
});

describe("R2 FU2 with a real autosave between the typing and the deleting", () => {
  it("the box equals the last version and the server holds nothing unsaved: no version-first step, v4 then v5 numbers match the toast", async () => {
    plantThree();
    await openDoc();
    await waitFor(() => expect(screen.getByTestId("hist-list")).toBeTruthy());
    type("ALPHA x");
    await waitFor(() => expect(filePuts().length).toBe(1), { timeout: 150000 });
    type(V3);
    await waitFor(() => expect(filePuts().length).toBe(2), { timeout: 150000 });
    await waitFor(() => expect(screen.getByTestId("doc-version").getAttribute("data-save")).toBe("saved"));
    fireEvent.click(within(ver(1)).getByRole("button", { name: /^restore/i }));
    await waitFor(() => expect(screen.getByTestId("hist-restore-ok")).toBeTruthy());
    const t = screen.getByTestId("hist-preview").textContent!;
    expect(t).not.toMatch(/version first|not a version yet/);
    expect(t).toMatch(/new version, v4/);
    fireEvent.click(screen.getByTestId("hist-restore-ok"));
    await waitFor(() => expect(toasts()).toMatch(/Restored v1 as v4/));
  }, 600000);
});

describe("F1 the History write has a deadline and the editor says why saves wait", () => {
  it("while the restore is in flight the editor says saves are waiting; a restore that does not answer fails after the deadline and releases them", async () => {
    // The deadline is real time (timing.writeMs), and the test must look at the held state INSIDE it: on a starved machine 400 ms can pass
    // before the first look. So the deadline timer is captured, not run, and fired by the test once the held state has been seen.
    timing.writeMs = 4321;
    const dl: { fire: (() => void) | null } = { fire: null };
    const real = globalThis.setTimeout;
    const spy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: any, ms?: number, ...rest: any[]) => { if (ms === 4321) { dl.fire = fn; return 0 as any; } return real(fn, ms, ...rest); }) as any);
    try {
      plantThree();
      await openDoc();
      await openQuestion(1);
      holdRestore = new Promise<void>(() => {}); // never answers
      fireEvent.click(screen.getByTestId("hist-restore-ok"));
      await waitFor(() => expect(restorePosts().length).toBe(1));
      type(V3 + "\nTYPED-DEADLINE");
      await waitFor(() => expect(screen.getByTestId("doc-held").textContent).toMatch(/waiting/i));
      expect(dl.fire).not.toBeNull();
      await act(async () => { dl.fire!(); });
      await waitFor(() => expect(screen.getByTestId("hist-err").textContent).toMatch(/did not answer/i), { timeout: 150000 });
      expect(screen.queryByTestId("doc-held")).toBeNull();
      await waitFor(() => expect(docs.db().docs.get(CPU)!.raw ?? "").toContain("TYPED-DEADLINE"), { timeout: 150000 });
    } finally { spy.mockRestore(); }
  }, 600000);
});

describe("X1 saves wait for adopt's read, X7 no PUT when the restored text cannot be read", () => {
  it("X1: with the restored file's read delayed, the held save sends nothing until adopt has the restored hash, then once", async () => {
    plantThree();
    await openDoc();
    await openQuestion(1);
    let release!: () => void, releaseGet!: () => void;
    holdRestore = new Promise<void>((r) => { release = r; });
    fireEvent.click(screen.getByTestId("hist-restore-ok"));
    await waitFor(() => expect(restorePosts().length).toBe(1));
    type(V3 + "\nTYPED-X1");
    holdFileGet = new Promise<void>((r) => { releaseGet = r; });
    const n = filePuts().length;
    release();
    await sleep(1800); // past the autosave pause and past the person check
    await waitFor(() => expect(filePuts().length).toBe(n));
    releaseGet();
    await waitFor(() => expect(docs.db().docs.get(CPU)!.raw ?? "").toContain("TYPED-X1"), { timeout: 150000 });
    await sleep(400);
    await waitFor(() => expect(filePuts().length).toBe(n + 1));
    expect(screen.getByTestId("doc-version").getAttribute("data-save")).not.toBe("conflict");
  }, 600000);
});

describe("FU-c a restore applied on the server whose answer never arrives", () => {
  it("after the deadline the box takes the file's real hash, so the text typed meanwhile is saved without a conflict", async () => {
    timing.writeMs = 400;
    plantThree();
    await openDoc();
    await openQuestion(1);
    lostRestoreAnswer = true;
    fireEvent.click(screen.getByTestId("hist-restore-ok"));
    await waitFor(() => expect(restorePosts().length).toBe(1));
    type(V3 + "\nTYPED-LOST-ANSWER");
    await waitFor(() => expect(screen.getByTestId("hist-err").textContent).toMatch(/did not answer/i), { timeout: 150000 });
    await waitFor(() => expect(docs.db().docs.get(CPU)!.raw ?? "").toContain("TYPED-LOST-ANSWER"), { timeout: 150000 });
    expect(screen.getByTestId("doc-version").getAttribute("data-save")).not.toBe("conflict");
  }, 600000);
});

describe("rwr-history-changes Case 9 (history-polish F-1): a restore failure stays visible; a late answer says the restore may have happened", () => {
  it("a refused restore's message is still shown after typing in the box makes the question be read again", async () => {
    plantThree();
    await openDoc();
    await openQuestion(1);
    failRestore = true;
    fireEvent.click(screen.getByTestId("hist-restore-ok"));
    await waitFor(() => expect(screen.getByTestId("hist-err").textContent).toMatch(/Not restored/));
    const reads = bodies.filter((b) => b.url.startsWith("/workbench/documents/compare")).length;
    type(V3 + "\nTYPED-F1");
    // the effect-driven re-read runs (a new comparison is read) and the message is still there
    await waitFor(() => expect(bodies.filter((b) => b.url.startsWith("/workbench/documents/compare")).length).toBeGreaterThan(reads));
    await waitFor(() => expect(screen.getByTestId("hist-preview")).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId("hist-err").textContent).toMatch(/Not restored/));
  }, 600000);
  it("a restore that does not answer in time toasts that it may have happened and that the newer text is saved on top of it", async () => {
    timing.writeMs = 400;
    plantThree();
    await openDoc();
    await openQuestion(1);
    lostRestoreAnswer = true;
    fireEvent.click(screen.getByTestId("hist-restore-ok"));
    await waitFor(() => expect(restorePosts().length).toBe(1));
    type(V3 + "\nTYPED-F1-LATE");
    await waitFor(() => expect(toasts()).toMatch(/restore may have happened.*saved on top of it/i), { timeout: 150000 });
    await waitFor(() => expect(screen.getByTestId("hist-err").textContent).toMatch(/saved next/));
  }, 600000);
});

describe("rwr-history-changes Cases 10-12 (review 1: R-2, R-3, R-5, R-6)", () => {
  it("Case 10 (R-2): a snapshot that does not answer in time never says a restore may have happened", async () => {
    timing.writeMs = 400;
    plantThree();
    await openDoc();
    await waitFor(() => expect(screen.getByTestId("hist-list")).toBeTruthy());
    lostSnapshot = true;
    fireEvent.change(screen.getByTestId("hist-snap-name"), { target: { value: "ALPHA slow snapshot" } });
    fireEvent.click(screen.getByTestId("hist-snap-add"));
    await waitFor(() => expect(screen.getByTestId("hist-err").textContent).toMatch(/did not answer/i), { timeout: 150000 });
    await sleep(300);
    expect(toasts()).not.toMatch(/restore/i);
    expect(restorePosts().length).toBe(0);
  }, 600000);
  const lateRestore = async (sameAfter: number, adopt: () => Promise<"replaced">) => {
    timing.writeMs = 400;
    plantThree();
    let calls = 0;
    const ifSamePerson = async <T,>(f: () => Promise<T> | T) => (++calls <= sameAfter ? { ran: true as const, value: await f() } : { ran: false as const });
    render(<ToastProvider><HistoryTab subject="u-alice" {...tabProps} ifSamePerson={ifSamePerson} adopt={adopt} /></ToastProvider>);
    await openQuestion(1);
    lostRestoreAnswer = true;
    fireEvent.click(screen.getByTestId("hist-restore-ok"));
    await waitFor(() => expect(restorePosts().length).toBe(1));
    await sleep(1500); // past the 400 ms deadline and the handlers
  };
  it("Case 11 (R-3, F-3): a late restore answer for a person who is no longer on the page toasts nothing and does not read the document", async () => {
    const adopt = vi.fn(async () => "replaced" as const);
    await lateRestore(1, adopt);           // the write frame's own check passes; every later check says the person changed
    expect(toasts()).not.toMatch(/restore may have happened/i);
    expect(adopt).not.toHaveBeenCalled();
  }, 600000);
  it("Case 11 control: the same late answer for the same person toasts once and reads the document once", async () => {
    const adopt = vi.fn(async () => "replaced" as const);
    await lateRestore(99, adopt);
    await waitFor(() => expect(toasts()).toMatch(/restore may have happened/i));
    expect(adopt).toHaveBeenCalledTimes(1);
  }, 600000);
  it("Case 12 (R-5): a refused restore's message is gone when its question is cancelled", async () => {
    plantThree();
    await openDoc();
    await openQuestion(1);
    failRestore = true;
    fireEvent.click(screen.getByTestId("hist-restore-ok"));
    await waitFor(() => expect(screen.getByTestId("hist-err").textContent).toMatch(/Not restored/));
    fireEvent.click(screen.getByTestId("hist-restore-cancel"));
    await waitFor(() => expect(screen.queryByTestId("hist-preview")).toBeNull());
    expect(screen.queryByTestId("hist-err")).toBeNull();
  }, 600000);
});
