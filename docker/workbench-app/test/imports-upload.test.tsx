// rw-upload-sessions-imports: the Imports screen sends a big file (over 25 MB, up to 500 MB) in pieces through the upload
// sessions (lib/uploads.ts), shows its progress, pauses on a dropped connection and resumes from what the server holds, ends in
// exactly one job, shows the server's own refusal text, and keeps one person's upload from another. One fake of the real routes
// (e2e/imports-fake.mjs: intake + upload sessions) stands behind the fetch door.
import { describe, it, expect, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within } from "@testing-library/react";
import { App } from "../src/App";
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
    if (method === "PUT") {
      const off = Number(x.searchParams.get("offset"));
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
const state = () => within(screen.getByTestId("imp-upload")).getByTestId("imp-upload-state").textContent;

beforeEach(() => {
  cleanup(); clearRequestLog(); resetState(); who = "alice"; online = true; cutAfter = -1; hold = null; corrupt = false; stored = [];
  UPLOAD_TUNING.retryDelayMs = 0; UPLOAD_TUNING.retries = 1;
  window.localStorage.clear(); window.sessionStorage.clear();
  fake = createFake();
  fake.docs.push({ owner: "u-alice", path: "documents/k-a/alpha-plan.md", title: "ALPHA plan", refinery: true }, { owner: "u-bob", path: "documents/k-b/bravo.md", title: "BRAVO doc", refinery: true });
  stub();
});

describe("a big file goes up in pieces and becomes one held job (acceptance 1, 2)", () => {
  it("26 MB is accepted (the screen refused it before), sent in pieces, and ONE job lands in the chosen document", async () => {
    await openForm();
    pick(big(26));
    fireEvent.click(screen.getByTestId("add-submit"));
    await waitFor(() => expect(mine()).toHaveLength(1), { timeout: 15000 });
    await waitFor(() => expect(screen.queryByTestId("imp-upload")).toBeNull());
    expect(screen.queryByTestId("imp-form")).toBeNull();
    expect(stored).toEqual([0, 8 * MB, 16 * MB, 24 * MB]);
    expect(mine()[0]).toMatchObject({ doc_path: "documents/k-a/alpha-plan.md", status: "queued" });
    // never the single multipart request
    expect(requestLog().filter((r) => r.url === "/workbench/intake/add")).toHaveLength(0);
    await waitFor(() => expect(screen.getAllByTestId("imp-title").map((e) => e.textContent)).toEqual([MARK]));
    expect(screen.getByTestId("imp-row").textContent).toMatch(/Only you/);
    expect(screen.getByTestId("imp-note").textContent).toMatch(/Added/);
  }, 30000);

  it("a file at or under 25 MB takes the single request: no upload session is made", async () => {
    await openForm();
    pick(big(25));
    fireEvent.click(screen.getByTestId("add-submit"));
    await waitFor(() => expect(screen.queryByTestId("imp-form")).toBeNull());
    expect(requestLog().filter((r) => r.url === "/workbench/intake/add" && r.method === "POST")).toHaveLength(1);
    expect(requestLog().filter((r) => r.method === "POST" && r.url === UP)).toHaveLength(0);
    expect(requestLog().filter((r) => r.method === "PUT")).toHaveLength(0);
    expect(fake.uploads.size).toBe(0);
    expect(mine()).toHaveLength(1);
  }, 30000);

  it("a file over 500 MB is refused before a single byte is sent, and the label names the 500 MB limit", async () => {
    await openForm();
    expect(screen.getByTestId("imp-form").textContent).toMatch(/up to 500 MB/);
    pick(fakeSize("huge.pdf", 501 * MB));
    fireEvent.click(screen.getByTestId("add-submit"));
    expect(screen.getByTestId("add-problem").textContent).toMatch(/over 500 MB/);
    expect(requestLog().filter((r) => r.method !== "GET")).toHaveLength(0);
    expect(fake.uploads.size).toBe(0);
  });

  it("shows 'Uploading N%' on its row while the pieces go (the page stays usable), then the row is replaced by the one job", async () => {
    let release!: () => void;
    hold = { offset: 8 * MB, gate: new Promise<void>((r) => { release = r; }) };
    await openForm();
    pick(big(26));
    fireEvent.click(screen.getByTestId("add-submit"));
    await waitFor(() => expect(state()).toMatch(/^Uploading 30%$/), { timeout: 15000 });
    expect(screen.getByTestId("imp-upload-title").textContent).toBe(MARK);
    expect(screen.getByTestId("imp-add-toggle")).toBeTruthy();
    release();
    await waitFor(() => expect(mine()).toHaveLength(1), { timeout: 15000 });
    await waitFor(() => expect(screen.queryByTestId("imp-upload")).toBeNull());
  }, 30000);
});

describe("resume after a dropped connection (acceptance 3)", () => {
  it("a drop mid-upload leaves a visible 'Upload paused' row; Resume sends only what the server lacks and ends in exactly one job", async () => {
    cutAfter = 2;
    await openForm();
    pick(big(26));
    fireEvent.click(screen.getByTestId("add-submit"));
    await waitFor(() => expect(state()).toMatch(/^Upload paused at 61%$/), { timeout: 15000 });
    expect(stored).toEqual([0, 8 * MB]);
    expect(mine()).toHaveLength(0);
    online = true; cutAfter = -1;
    fireEvent.click(screen.getByTestId("imp-upload-resume"));
    await waitFor(() => expect(mine()).toHaveLength(1), { timeout: 15000 });
    // no piece the server already held was sent again
    expect(stored).toEqual([0, 8 * MB, 16 * MB, 24 * MB]);
    expect(fake.uploads.size).toBe(1);
    await waitFor(() => expect(screen.queryByTestId("imp-upload")).toBeNull());
  }, 30000);

  it("a second window sees the same upload paused and cannot start a duplicate; 'Resume with the file' finishes it as one job", async () => {
    const file = big(26);
    const s = start("u-alice", MARK, file.size);
    expect(s.status).toBe(201);
    fake.handle({ who: "u-alice", method: "PUT", path: `${UP}/${s.body.id}/pieces`, query: { offset: "0" }, bytes: { length: 8 * MB, head: "%PDF-1.7 " } });
    await openForm(); // the form is open now: close it to see the list, then try the same file
    pick(file);
    fireEvent.click(screen.getByTestId("add-submit"));
    await waitFor(() => expect(screen.getByTestId("add-problem").textContent).toMatch(/already being uploaded/));
    expect(fake.uploads.size).toBe(1);
    expect(requestLog().filter((r) => r.method === "POST" && r.url === UP)).toHaveLength(0);
    fireEvent.click(screen.getByText("Cancel"));
    expect(screen.getByTestId("imp-upload-other").textContent).toMatch(/Upload paused at 30%/);
    fireEvent.click(screen.getByTestId("imp-upload-resume-file"));
    await waitFor(() => expect(screen.getAllByTestId("where-opt").length).toBeGreaterThan(0));
    chooseDoc();
    pick(big(26, "another-name.pdf"));
    fireEvent.click(screen.getByTestId("add-submit"));
    expect(screen.getByTestId("add-problem").textContent).toMatch(/choose the same file/);
    pick(file);
    fireEvent.click(screen.getByTestId("add-submit"));
    await waitFor(() => expect(mine()).toHaveLength(1), { timeout: 15000 });
    expect(stored).toEqual([8 * MB, 16 * MB, 24 * MB]);
    expect(fake.uploads.size).toBe(1);
  }, 30000);
});

describe("two identities (acceptance 4)", () => {
  it("bob's Imports never lists, resumes or finishes alice's upload; the same 404 as a missing one; her file name is in no URL or storage", async () => {
    const file = big(26);
    const a = start("u-alice", MARK, file.size);
    await open();
    expect(screen.getByTestId("imp-upload-other").textContent).toContain(MARK);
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
    expect(requestLog().every((r) => !r.url.includes(MARK) && !r.url.includes(encodeURIComponent(MARK)))).toBe(true);
    expect(JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage })).not.toContain(MARK);
  }, 30000);
});

describe("refusals show the server's text and leave nothing behind (acceptance 5)", () => {
  const send = async (f: File) => { await openForm(); pick(f); fireEvent.click(screen.getByTestId("add-submit")); await waitFor(() => expect(state()).toBe("Not uploaded"), { timeout: 15000 }); };
  it("a quota refusal (over 1 GB of unfinished uploads): the server's words, no job, no Resume, only Dismiss", async () => {
    expect(start("u-alice", "older.pdf", 500 * MB).status).toBe(201);
    expect(start("u-alice", "oldest.pdf", 500 * MB).status).toBe(201);
    await send(big(26));
    expect(screen.getByTestId("imp-upload-why").textContent).toMatch(/your unfinished uploads already come to .* finish or cancel one first/);
    expect(screen.queryByTestId("imp-upload-resume")).toBeNull();
    expect(mine()).toHaveLength(0);
    expect(fake.uploads.size).toBe(2);
    expect(stored).toEqual([]);
    fireEvent.click(screen.getByTestId("imp-upload-dismiss"));
    expect(screen.queryByTestId("imp-upload")).toBeNull();
  }, 30000);
  it("a wrong sha256 or damaged piece (finish refused): its reason, no job, no Resume", async () => {
    corrupt = true;
    await send(big(26));
    expect(screen.getByTestId("imp-upload-why").textContent).toMatch(/sha256 is .* a piece was not the file's/);
    expect(screen.queryByTestId("imp-upload-resume")).toBeNull();
    expect(mine()).toHaveLength(0);
  }, 30000);
  it("an unsupported type is refused at its first piece: the server's reason, no job, nothing more sent", async () => {
    await send(big(26, "tool-disguised.pdf", "MZ-not-a-pdf"));
    expect(screen.getByTestId("imp-upload-why").textContent).toMatch(/a file add is a PDF or a saved web page/);
    expect(screen.queryByTestId("imp-upload-resume")).toBeNull();
    expect(mine("tool-disguised.pdf")).toHaveLength(0);
    expect(stored).toEqual([]);
  }, 30000);
});
