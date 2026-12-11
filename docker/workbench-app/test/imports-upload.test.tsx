// rw-upload-sessions-imports: the Imports screen sends a big file (over 25 MB, up to 500 MB) in pieces through the upload
// sessions (lib/uploads.ts), shows its progress, pauses on a dropped connection and resumes from what the server holds, ends in
// exactly one job, shows the server's own refusal text, and keeps one person's upload from another. One fake of the real routes
// (e2e/imports-fake.mjs: intake + upload sessions) stands behind the fetch door.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within } from "@testing-library/react";
import { App } from "../src/App";
import { Imports } from "../src/screens/imports/Imports";
import { setFetcher, requestLog, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { createFake, MB } from "../e2e/imports-fake.mjs";
import { UPLOAD_TUNING } from "../src/screens/imports/imports-data";

let fake = createFake();
let who: "alice" | "bob" = "alice";
let online = true;
let cutAfter = -1;                       // go offline once this many pieces are stored (-1: never)
let hold: { offset: number; gate: Promise<void> } | null = null;
let corrupt = false;                     // the next upload's pieces will not join to the declared sha256
let stored: number[] = [];               // offsets of every piece that reached the server
let sent: { who: string; method: string; path: string; offset?: number }[] = []; // every request, with whose it was when it was MADE
const gates = new Map<string, { p: Promise<void>; r: () => void }>();
const gate = (k: string) => { let r!: () => void; const p = new Promise<void>((x) => { r = x; }); gates.set(k, { p, r }); };
const release = (k: string) => { gates.get(k)?.r(); gates.delete(k); };
let dropStartAnswer = false;                // the next start is made on the server but its answer is lost
const MARK = "ALPHA-secret-survey.pdf";
const UP = "/workbench/contract/uploads";

function stub() {
  setFetcher(async (u, init) => {
    const x = new URL(u, "http://x");
    const path = x.pathname;
    const j = (o: unknown, s = 200) => new Response(JSON.stringify(o), { status: s });
    const sub = "u-" + who;
    if (path === "/workbench/workspace/whoami") return j({ subject_sub: sub, actor_sub: sub, name: who });
    if (path === "/workbench/auth/me") return j({ mode: "forward-auth" });
    let json: any = {}, form: any = null, bytes: any = null;
    const method = init?.method ?? "GET";
    const offq = Number(x.searchParams.get("offset"));
    sent.push({ who: sub, method, path, ...(method === "PUT" ? { offset: offq } : {}) });
    const g = gates.get(method + " " + path.replace(/[0-9a-f-]{36}/, "{id}") + (method === "PUT" ? "@" + offq : ""));
    if (g) await g.p;
    if (method === "PUT") {
      const off = offq;
      if (hold && hold.offset === off) await hold.gate;
      if (!online) throw new TypeError("network error: the connection dropped");
      const blob = init!.body as Blob;
      bytes = { length: blob.size, head: await blob.slice(0, 512).text() };
    } else if (init?.body instanceof FormData) {
      form = {};
      for (const [k, v] of init.body.entries()) form[k] = v instanceof File ? { name: v.name, head: await v.text().then((t) => t.slice(0, 512)) } : v;
    } else if (init?.body) json = JSON.parse(String(init.body));
    const r = fake.handle({ who: sub, method, path, query: Object.fromEntries(x.searchParams), json, form, bytes });
    if (method === "PUT" && r && r.status === 200) {
      stored.push(Number(x.searchParams.get("offset")));
      if (corrupt) for (const up of fake.uploads.values()) up.corrupt = true;
      if (cutAfter >= 0 && stored.length >= cutAfter) online = false;
    }
    if (method === "POST" && path === UP && dropStartAnswer && r && r.status === 201) { dropStartAnswer = false; throw new TypeError("network error: the answer to start was lost"); }
    return r ? j(r.body, r.status) : new Response("{}", { status: 404 });
  });
}

const big = (mb: number, name = MARK, head = "%PDF-1.7 ") => {
  const a = new Uint8Array(Math.round(mb * MB)); a.set(new TextEncoder().encode(head));
  return new File([a], name, { type: "application/pdf" });
};
const fakeSize = (name: string, size: number) => Object.defineProperty(new File(["%PDF-1.7"], name, { type: "application/pdf" }), "size", { value: size });
const open = async () => {
  window.history.pushState({}, "", "/imports");
  render(<App />);
  await waitFor(() => expect(screen.getByTestId("imports")).toBeTruthy());
  await waitFor(() => expect(screen.queryByTestId("imp-loading")).toBeNull());
};
const chooseDoc = () => fireEvent.click(screen.getAllByTestId("where-opt").find((o) => o.parentElement!.textContent!.includes("ALPHA plan"))!);
const openForm = async () => {
  await open();
  fireEvent.click(screen.getByTestId("imp-add-toggle"));
  await waitFor(() => expect(screen.getAllByTestId("where-opt").length).toBeGreaterThan(0));
  chooseDoc();
  fireEvent.click(screen.getByTestId("mode-file"));
};
const pick = (f: File) => fireEvent.change(screen.getByTestId("add-file"), { target: { files: [f] } });
const mine = (name = MARK) => [...fake.jobs.values()].filter((j) => j.owner === "u-alice" && j.filename === name);
const start = (owner: string, filename: string, size: number) => fake.handle({ who: owner, method: "POST", path: UP, json: { filename, size, sha256: "a".repeat(64) } })!;
const bytesFile = (n: number, name = MARK) => { const a = new Uint8Array(n); a.set(new TextEncoder().encode("%PDF-1.7 ")); return new File([a], name, { type: "application/pdf" }); };
const settle = (ms = 60) => new Promise((r) => setTimeout(r, ms));
const age = (id: string, ms = 10 * 60 * 1000) => { fake.uploads.get(id).updated -= ms; }; // its last piece was a while ago: nobody is sending it
const state = () => within(screen.getByTestId("imp-upload")).getByTestId("imp-upload-state").textContent;

beforeEach(() => {
  cleanup(); clearRequestLog(); resetState(); who = "alice"; online = true; cutAfter = -1; hold = null; corrupt = false; stored = []; sent = []; gates.clear(); dropStartAnswer = false;
  UPLOAD_TUNING.retryDelayMs = 0; UPLOAD_TUNING.retries = 1;
  window.localStorage.clear(); window.sessionStorage.clear();
  fake = createFake();
  fake.docs.push({ owner: "u-alice", path: "documents/k-a/alpha-plan.md", title: "ALPHA plan", refinery: true }, { owner: "u-bob", path: "documents/k-b/bravo.md", title: "BRAVO doc", refinery: true });
  stub();
});
afterEach(() => { vi.unstubAllGlobals(); });

describe("a big file goes up in pieces and becomes one held job (acceptance 1, 2)", () => {
  it("26 MB is accepted (the screen refused it before), sent in pieces, and ONE job lands in the chosen document", async () => {
    await openForm();
    pick(big(26));
    fireEvent.click(screen.getByTestId("add-submit"));
    await waitFor(() => expect(mine()).toHaveLength(1), { timeout: 150000 });
    await waitFor(() => expect(screen.queryByTestId("imp-upload")).toBeNull());
    expect(screen.queryByTestId("imp-form")).toBeNull();
    expect(stored).toEqual([0, 8 * MB, 16 * MB, 24 * MB]);
    expect(mine()[0]).toMatchObject({ doc_path: "documents/k-a/alpha-plan.md", status: "queued" });
    // never the single multipart request
    expect(requestLog().filter((r) => r.url === "/workbench/intake/add")).toHaveLength(0);
    await waitFor(() => expect(screen.getAllByTestId("imp-title").map((e) => e.textContent)).toEqual([MARK]));
    await waitFor(() => expect(screen.getByTestId("imp-row").textContent).toMatch(/Only you/));
    await waitFor(() => expect(screen.getByTestId("imp-note").textContent).toMatch(/Added/));
  }, 600000);

  it("a file at or under 25 MB takes the single request: no upload session is made", async () => {
    await openForm();
    pick(big(25));
    fireEvent.click(screen.getByTestId("add-submit"));
    await waitFor(() => expect(screen.queryByTestId("imp-form")).toBeNull());
    await waitFor(() => expect(requestLog().filter((r) => r.url === "/workbench/intake/add" && r.method === "POST")).toHaveLength(1));
    expect(requestLog().filter((r) => r.method === "POST" && r.url === UP)).toHaveLength(0);
    expect(requestLog().filter((r) => r.method === "PUT")).toHaveLength(0);
    expect(fake.uploads.size).toBe(0);
    await waitFor(() => expect(mine()).toHaveLength(1));
  }, 600000);

  it("a file over 500 MB is refused before a single byte is sent, and the label names the 500 MB limit", async () => {
    await openForm();
    await waitFor(() => expect(screen.getByTestId("imp-form").textContent).toMatch(/up to 500 MB/));
    pick(fakeSize("huge.pdf", 501 * MB));
    fireEvent.click(screen.getByTestId("add-submit"));
    await waitFor(() => expect(screen.getByTestId("add-problem").textContent).toMatch(/over 500 MB/));
    expect(requestLog().filter((r) => r.method !== "GET")).toHaveLength(0);
    expect(fake.uploads.size).toBe(0);
  });

  it("shows 'Uploading N%' on its row while the pieces go (the page stays usable), then the row is replaced by the one job", async () => {
    let release!: () => void;
    hold = { offset: 8 * MB, gate: new Promise<void>((r) => { release = r; }) };
    await openForm();
    pick(big(26));
    fireEvent.click(screen.getByTestId("add-submit"));
    await waitFor(() => expect(state()).toMatch(/^Uploading 30%$/), { timeout: 150000 });
    await waitFor(() => expect(screen.getByTestId("imp-upload-title").textContent).toBe(MARK));
    await waitFor(() => expect(screen.getByTestId("imp-add-toggle")).toBeTruthy());
    release();
    await waitFor(() => expect(mine()).toHaveLength(1), { timeout: 150000 });
    await waitFor(() => expect(screen.queryByTestId("imp-upload")).toBeNull());
  }, 600000);
});

describe("resume after a dropped connection (acceptance 3)", () => {
  it("a drop mid-upload leaves a visible 'Upload paused' row; Resume sends only what the server lacks and ends in exactly one job", async () => {
    cutAfter = 2;
    await openForm();
    pick(big(26));
    fireEvent.click(screen.getByTestId("add-submit"));
    await waitFor(() => expect(state()).toMatch(/^Upload paused at 61%$/), { timeout: 150000 });
    expect(stored).toEqual([0, 8 * MB]);
    expect(mine()).toHaveLength(0);
    online = true; cutAfter = -1;
    fireEvent.click(screen.getByTestId("imp-upload-resume"));
    await waitFor(() => expect(mine()).toHaveLength(1), { timeout: 150000 });
    // no piece the server already held was sent again
    expect(stored).toEqual([0, 8 * MB, 16 * MB, 24 * MB]);
    expect(fake.uploads.size).toBe(1);
    await waitFor(() => expect(screen.queryByTestId("imp-upload")).toBeNull());
  }, 600000);

  it("a second window sees the same upload paused and cannot start a duplicate; 'Resume with the file' finishes it as one job", async () => {
    const file = big(26);
    const s = start("u-alice", MARK, file.size);
    expect(s.status).toBe(201);
    fake.handle({ who: "u-alice", method: "PUT", path: `${UP}/${s.body.id}/pieces`, query: { offset: "0" }, bytes: { length: 8 * MB, head: "%PDF-1.7 " } });
    age(s.body.id); // its last piece is old: no window is sending it
    await openForm(); // the form is open now: close it to see the list, then try the same file
    pick(file);
    fireEvent.click(screen.getByTestId("add-submit"));
    await waitFor(() => expect(screen.getByTestId("add-problem").textContent).toMatch(/already being uploaded/));
    expect(fake.uploads.size).toBe(1);
    expect(requestLog().filter((r) => r.method === "POST" && r.url === UP)).toHaveLength(0);
    fireEvent.click(screen.getByText("Cancel"));
    await waitFor(() => expect(screen.getByTestId("imp-upload-other").textContent).toMatch(/Upload paused at 30%/));
    fireEvent.click(screen.getByTestId("imp-upload-resume-file"));
    await waitFor(() => expect(screen.getAllByTestId("where-opt").length).toBeGreaterThan(0));
    chooseDoc();
    pick(big(26, "another-name.pdf"));
    fireEvent.click(screen.getByTestId("add-submit"));
    await waitFor(() => expect(screen.getByTestId("add-problem").textContent).toMatch(/choose the same file/));
    pick(file);
    fireEvent.click(screen.getByTestId("add-submit"));
    await waitFor(() => expect(mine()).toHaveLength(1), { timeout: 150000 });
    expect(stored).toEqual([8 * MB, 16 * MB, 24 * MB]);
    expect(fake.uploads.size).toBe(1);
  }, 600000);
});

describe("two identities (acceptance 4)", () => {
  it("bob's Imports never lists, resumes or finishes alice's upload; the same 404 as a missing one; her file name is in no URL or storage", async () => {
    const file = big(26);
    const a = start("u-alice", MARK, file.size);
    await open();
    await waitFor(() => expect(screen.getByTestId("imp-upload-other").textContent).toContain(MARK));
    cleanup(); who = "bob"; clearRequestLog();
    await open();
    expect(screen.queryByTestId("imp-uploads")).toBeNull();
    expect(document.documentElement.outerHTML).not.toContain(MARK);
    const get = fake.handle({ who: "u-bob", method: "GET", path: `${UP}/${a.body.id}` })!;
    const finish = fake.handle({ who: "u-bob", method: "POST", path: `${UP}/${a.body.id}/finish`, json: {} })!;
    const gone = fake.handle({ who: "u-bob", method: "GET", path: `${UP}/00000000-0000-4000-8000-00000000ffff` })!;
    for (const r of [get, finish]) expect(r).toEqual(gone);
    expect(gone.status).toBe(404);
    // alice's side: the name is in no address and no storage, only in the request body of the start
    cleanup(); who = "alice"; clearRequestLog();
    await openForm();
    pick(file);
    fireEvent.click(screen.getByTestId("add-submit"));
    await waitFor(() => expect(screen.getByTestId("add-problem").textContent).toMatch(/already being uploaded/));
    await waitFor(() => expect(requestLog().every((r) => !r.url.includes(MARK) && !r.url.includes(encodeURIComponent(MARK)))).toBe(true));
    expect(JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage })).not.toContain(MARK);
  }, 600000);
});

describe("refusals show the server's text and leave nothing behind (acceptance 5)", () => {
  const send = async (f: File) => { await openForm(); pick(f); fireEvent.click(screen.getByTestId("add-submit")); await waitFor(() => expect(state()).toBe("Not uploaded"), { timeout: 150000 }); };
  it("a quota refusal (over 1 GB of unfinished uploads): the server's words, no job, no Resume, only Dismiss", async () => {
    expect(start("u-alice", "older.pdf", 500 * MB).status).toBe(201);
    expect(start("u-alice", "oldest.pdf", 500 * MB).status).toBe(201);
    await send(big(26));
    await waitFor(() => expect(screen.getByTestId("imp-upload-why").textContent).toMatch(/your unfinished uploads already come to .* finish or cancel one first/));
    expect(screen.queryByTestId("imp-upload-resume")).toBeNull();
    expect(mine()).toHaveLength(0);
    expect(fake.uploads.size).toBe(2);
    expect(stored).toEqual([]);
    fireEvent.click(screen.getByTestId("imp-upload-dismiss"));
    expect(screen.queryByTestId("imp-upload")).toBeNull();
  }, 600000);
  it("a wrong sha256 or damaged piece (finish refused): its reason, no job, no Resume", async () => {
    corrupt = true;
    await send(big(26));
    await waitFor(() => expect(screen.getByTestId("imp-upload-why").textContent).toMatch(/sha256 is .* a piece was not the file's/));
    expect(screen.queryByTestId("imp-upload-resume")).toBeNull();
    expect(mine()).toHaveLength(0);
  }, 600000);
  it("an unsupported type is refused at its first piece: the server's reason, no job, nothing more sent", async () => {
    await send(big(26, "tool-disguised.pdf", "MZ-not-a-pdf"));
    await waitFor(() => expect(screen.getByTestId("imp-upload-why").textContent).toMatch(/a file add is a PDF or a saved web page/));
    expect(screen.queryByTestId("imp-upload-resume")).toBeNull();
    expect(mine("tool-disguised.pdf")).toHaveLength(0);
    expect(stored).toEqual([]);
  }, 600000);
});

describe("another window's running upload is not 'paused' and cannot be resumed or removed (attempt 1, Case 3a/3c; tester X9, T7, T8)", () => {
  const windows = () => {
    const w1 = document.createElement("div"), w2 = document.createElement("div");
    document.body.append(w1, w2);
    return { w1, w2 };
  };
  it("X9: window 2 calls window 1's running upload 'in another window', offers no Resume or Remove, and no piece is sent twice", async () => {
    const { w1, w2 } = windows();
    render(<Imports subject="u-alice" whoAnswered />, { container: w1 });
    await waitFor(() => expect(within(w1).queryByTestId("imp-loading")).toBeNull());
    fireEvent.click(within(w1).getByTestId("imp-add-toggle"));
    await waitFor(() => expect(within(w1).getAllByTestId("where-opt").length).toBeGreaterThan(0));
    fireEvent.click(within(w1).getAllByTestId("where-opt").find((o) => o.parentElement!.textContent!.includes("ALPHA plan"))!);
    fireEvent.click(within(w1).getByTestId("mode-file"));
    fireEvent.change(within(w1).getByTestId("add-file"), { target: { files: [big(26)] } });
    gate("PUT " + UP + "/{id}/pieces@" + 8 * MB);
    fireEvent.click(within(w1).getByTestId("add-submit"));
    await waitFor(() => expect(sent.some((x) => x.method === "PUT" && x.offset === 8 * MB)).toBe(true), { timeout: 150000 });
    render(<Imports subject="u-alice" whoAnswered />, { container: w2 });
    await waitFor(() => expect(within(w2).getByTestId("imp-upload-other")).toBeTruthy());
    await waitFor(() => expect(within(w2).getByTestId("imp-upload-state").textContent).toBe("Uploading 30% in another window"));
    expect(within(w2).queryByTestId("imp-upload-resume-file")).toBeNull();
    expect(within(w2).queryByTestId("imp-upload-remove")).toBeNull();
    release("PUT " + UP + "/{id}/pieces@" + 8 * MB);
    await waitFor(() => expect(mine()).toHaveLength(1), { timeout: 150000 });
    await settle(200);
    expect(sent.filter((x) => x.method === "PUT").map((x) => x.offset! / MB)).toEqual([0, 8, 16, 24]);
    expect(within(w1).queryByText("Not uploaded")).toBeNull(); // the window that sent it is not told it failed
  }, 600000);

  it("a Resume that was offered while the session was quiet is refused when a piece arrives before it is sent (fresh read at the click)", async () => {
    const file = big(26);
    const s = start("u-alice", MARK, file.size);
    fake.handle({ who: "u-alice", method: "PUT", path: `${UP}/${s.body.id}/pieces`, query: { offset: "0" }, bytes: { length: 8 * MB, head: "%PDF-1.7 " } });
    age(s.body.id);
    await open();
    await waitFor(() => expect(screen.getByTestId("imp-upload-state").textContent).toBe("Upload paused at 30%"));
    fireEvent.click(screen.getByTestId("imp-upload-resume-file"));
    await waitFor(() => expect(screen.getAllByTestId("where-opt").length).toBeGreaterThan(0));
    chooseDoc();
    fake.uploads.get(s.body.id).updated = Date.now(); // another window sends a piece now
    pick(file);
    fireEvent.click(screen.getByTestId("add-submit"));
    await waitFor(() => expect(screen.getByTestId("add-problem").textContent).toMatch(/sent from another window right now/));
    expect(sent.filter((x) => x.method === "PUT")).toHaveLength(0);
  }, 600000);

  it("T8: Remove asks first; confirming removes a quiet upload; a running one is refused at the click", async () => {
    const a = start("u-alice", MARK, 26 * MB);
    fake.handle({ who: "u-alice", method: "PUT", path: `${UP}/${a.body.id}/pieces`, query: { offset: "0" }, bytes: { length: 8 * MB, head: "%PDF-1.7 " } });
    age(a.body.id);
    await open();
    fireEvent.click(screen.getByTestId("imp-upload-remove"));
    await waitFor(() => expect(screen.getByTestId("imp-upload-confirm").textContent).toMatch(/cannot be undone/));
    expect(fake.uploads.size).toBe(1); // one click removed nothing
    fireEvent.click(screen.getByTestId("imp-upload-remove-no"));
    expect(screen.queryByTestId("imp-upload-confirm")).toBeNull();
    expect(requestLog().filter((r) => r.method === "DELETE")).toHaveLength(0);
    fireEvent.click(screen.getByTestId("imp-upload-remove"));
    fake.uploads.get(a.body.id).updated = Date.now(); // a window starts sending it between the first click and the second
    fireEvent.click(screen.getByTestId("imp-upload-remove-yes"));
    await waitFor(() => expect(screen.getByTestId("imp-note").textContent).toMatch(/Another window is sending this upload right now/));
    expect(fake.uploads.size).toBe(1);
    expect(requestLog().filter((r) => r.method === "DELETE")).toHaveLength(0);
    age(a.body.id);
    fireEvent.click(await screen.findByTestId("imp-upload-remove", {}, { timeout: 150000 })); // the next poll re-reads the list: quiet again
    fireEvent.click(screen.getByTestId("imp-upload-remove-yes"));
    await waitFor(() => expect(fake.uploads.size).toBe(0));
  }, 600000);
});

describe("a person switch starts nothing in the new person's name (attempt 1, Case 4; tester X1, X2)", () => {
  const openFormIn = async () => {
    await waitFor(() => expect(screen.queryByTestId("imp-loading")).toBeNull());
    fireEvent.click(screen.getByTestId("imp-add-toggle"));
    await waitFor(() => expect(screen.getAllByTestId("where-opt").length).toBeGreaterThan(0));
    chooseDoc();
    fireEvent.click(screen.getByTestId("mode-file"));
  };
  it("X1: the switch happens while the form's fresh read of the uploads is on its way: no session is made as bob", async () => {
    const { rerender } = render(<Imports subject="u-alice" whoAnswered />);
    await openFormIn();
    pick(big(26));
    gate("GET " + UP);
    fireEvent.click(screen.getByTestId("add-submit"));
    await settle();
    who = "bob";
    rerender(<Imports subject="u-bob" whoAnswered />);
    await waitFor(() => expect(screen.queryByTestId("imp-loading")).toBeNull());
    gates.get("GET " + UP)?.r(); gates.delete("GET " + UP);
    await settle(400);
    expect([...fake.uploads.values()].filter((u) => u.owner === "u-bob").map((u) => u.filename)).toEqual([]);
    expect(sent.filter((x) => x.who === "u-bob" && x.method !== "GET")).toEqual([]);
    rerender(<Imports subject="u-bob" whoAnswered key="again" />);
    await settle(300);
    expect(document.documentElement.outerHTML).not.toContain(MARK);
  }, 600000);

  it("X10: the switch happens while the status read of the NEW session is on its way: nothing is sent as bob afterwards (the read-then-piece step)", async () => {
    const { rerender } = render(<Imports subject="u-alice" whoAnswered />);
    await openFormIn();
    pick(big(26));
    gate("GET " + UP + "/{id}");
    fireEvent.click(screen.getByTestId("add-submit"));
    await waitFor(() => expect(sent.some((x) => x.method === "GET" && /\/uploads\/[0-9a-f-]{36}$/.test(x.path))).toBe(true), { timeout: 150000 });
    who = "bob";
    rerender(<Imports subject="u-bob" whoAnswered />);
    await waitFor(() => expect(screen.queryByTestId("imp-loading")).toBeNull());
    gates.get("GET " + UP + "/{id}")?.r(); gates.delete("GET " + UP + "/{id}");
    await settle(500);
    const touches = sent.filter((x) => x.who === "u-bob" && x.path.startsWith(UP + "/")).map((x) => x.method + " " + x.path.replace(/[0-9a-f-]{36}/, "{id}") + (x.offset !== undefined ? "@" + x.offset / MB : ""));
    expect(touches).toEqual([]);
  }, 600000);

  it("X2: the switch happens while a piece is in flight: nothing more is sent, bob's page never shows her name, M7 (no abort on unmount) dies here", async () => {
    const { rerender } = render(<Imports subject="u-alice" whoAnswered />);
    await openFormIn();
    pick(big(26));
    gate("PUT " + UP + "/{id}/pieces@" + 8 * MB);
    fireEvent.click(screen.getByTestId("add-submit"));
    await waitFor(() => expect(sent.some((x) => x.method === "PUT" && x.offset === 8 * MB)).toBe(true), { timeout: 150000 });
    who = "bob";
    rerender(<Imports subject="u-bob" whoAnswered />);
    await waitFor(() => expect(screen.queryByTestId("imp-loading")).toBeNull());
    gates.get("PUT " + UP + "/{id}/pieces@" + 8 * MB)?.r(); gates.delete("PUT " + UP + "/{id}/pieces@" + 8 * MB);
    await settle(400);
    expect(sent.filter((x) => x.who === "u-bob" && x.path.startsWith(UP + "/"))).toEqual([]);
    expect(document.documentElement.outerHTML).not.toContain(MARK);
    expect([...fake.jobs.values()].filter((j) => j.owner === "u-bob" && j.filename === MARK)).toHaveLength(0);
  }, 600000);
});

describe("another window finishes the upload first (attempt 2, optional)", () => {
  it("the window that loses the race says the upload finished, not 'Not uploaded: this upload is done'", async () => {
    let release!: () => void;
    hold = { offset: 8 * MB, gate: new Promise<void>((r) => { release = r; }) };
    await openForm();
    pick(big(26));
    fireEvent.click(screen.getByTestId("add-submit"));
    await waitFor(() => expect(stored).toEqual([0]), { timeout: 150000 }); // the first piece is in; the second is held
    const id = [...fake.uploads.keys()][0];
    for (const off of [8, 16, 24]) fake.handle({ who: "u-alice", method: "PUT", path: `${UP}/${id}/pieces`, query: { offset: String(off * MB) }, bytes: { length: Math.min(8 * MB, 26 * MB - off * MB), head: "x" } });
    const fin = fake.handle({ who: "u-alice", method: "POST", path: `${UP}/${id}/finish`, json: { path: "documents/k-a/alpha-plan.md" } })!;
    expect(fin.body, "finish").toMatchObject({ job_id: expect.any(String) });
    release();
    await waitFor(() => expect(screen.queryByTestId("imp-upload")).toBeNull(), { timeout: 150000 });
    await waitFor(() => expect(screen.getByTestId("imp-note").textContent).toMatch(/Added/));
    await waitFor(() => expect(mine()).toHaveLength(1));
    expect(screen.queryByText(/Not uploaded/)).toBeNull();
  }, 600000);
});

describe("a lost answer to the start does not make a second session (attempt 1, Case 3b; tester X3)", () => {
  it("X3: Resume continues the ONE session the server made", async () => {
    await openForm();
    pick(big(26));
    dropStartAnswer = true;
    fireEvent.click(screen.getByTestId("add-submit"));
    await waitFor(() => expect(state()).toMatch(/paused/), { timeout: 150000 });
    expect(fake.uploads.size).toBe(1); // the server made it, the screen never heard
    fireEvent.click(screen.getByTestId("imp-upload-resume"));
    await waitFor(() => expect(mine()).toHaveLength(1), { timeout: 150000 });
    expect([...fake.uploads.values()].map((u) => u.state)).toEqual(["done"]);
    expect(sent.filter((x) => x.method === "POST" && x.path === UP)).toHaveLength(1);
  }, 600000);
});

describe("small defects (tester X4, X5)", () => {
  it("X4: 'Resume with the file' then a DIFFERENT small file is refused, never added as a new source", async () => {
    const s = start("u-alice", MARK, 26 * MB);
    age(s.body.id);
    await open();
    fireEvent.click(await screen.findByTestId("imp-upload-resume-file"));
    await waitFor(() => expect(screen.getAllByTestId("where-opt").length).toBeGreaterThan(0));
    chooseDoc();
    pick(bytesFile(1024, "unrelated-small.pdf"));
    fireEvent.click(screen.getByTestId("add-submit"));
    await waitFor(() => expect(screen.getByTestId("add-problem").textContent).toMatch(/same file/));
    expect(mine("unrelated-small.pdf")).toHaveLength(0);
    expect(requestLog().filter((r) => r.method === "POST")).toHaveLength(0);
  }, 600000);

  it("X5: after a refusal that ended the upload ('Not uploaded'), the same file can be added again once the cause is gone", async () => {
    const o1 = start("u-alice", "older.pdf", 500 * MB);
    start("u-alice", "oldest.pdf", 500 * MB);
    await openForm();
    pick(big(26));
    fireEvent.click(screen.getByTestId("add-submit"));
    await waitFor(() => expect(state()).toBe("Not uploaded"), { timeout: 150000 });
    fake.handle({ who: "u-alice", method: "DELETE", path: `${UP}/${o1.body.id}` }); // quota is freed
    fireEvent.click(screen.getByTestId("imp-add-toggle"));
    await waitFor(() => expect(screen.getAllByTestId("where-opt").length).toBeGreaterThan(0));
    chooseDoc();
    fireEvent.click(screen.getByTestId("mode-file"));
    pick(big(26));
    fireEvent.click(screen.getByTestId("add-submit"));
    await waitFor(() => expect(mine()).toHaveLength(1), { timeout: 150000 });
  }, 600000);
});

describe("plain http: no crypto.subtle (the shipped LAN door), and a local failure is not a dropped connection", () => {
  it("the file is hashed by the bundled SHA-256 and goes up as usual; the declared sha256 is the file's", async () => {
    const file = big(26);
    const want = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", await file.arrayBuffer()))).map((b) => b.toString(16).padStart(2, "0")).join("");
    vi.stubGlobal("crypto", {}); // as on a page served over http: there is no crypto.subtle
    await openForm();
    pick(file);
    fireEvent.click(screen.getByTestId("add-submit"));
    await waitFor(() => expect(mine()).toHaveLength(1), { timeout: 150000 });
    expect([...fake.uploads.values()][0].sha256).toBe(want);
    expect(stored).toEqual([0, 8 * MB, 16 * MB, 24 * MB]);
  }, 600000);

  it("a file that cannot be read is 'Not uploaded' with an honest reason and no Resume (never 'the connection dropped')", async () => {
    await openForm();
    const f = big(26);
    Object.defineProperty(f, "slice", { value: () => { throw new Error("read error"); } });
    Object.defineProperty(f, "arrayBuffer", { value: () => Promise.reject(new Error("read error")) });
    pick(f);
    fireEvent.click(screen.getByTestId("add-submit"));
    await waitFor(() => expect(state()).toBe("Not uploaded"), { timeout: 150000 });
    await waitFor(() => expect(screen.getByTestId("imp-upload-why").textContent).toMatch(/could not be read here, so it was not sent/));
    expect(screen.queryByTestId("imp-upload-resume")).toBeNull();
    expect(fake.uploads.size).toBe(0);
  }, 600000);
});
