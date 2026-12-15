// rw-upload-imports-polish (FU-1..FU-7 of the rw-upload-sessions-imports review): the truth about every big upload on the Imports screen.
// (stub and helpers copied from imports-upload.test.tsx) // rw-upload-sessions-imports: the Imports screen sends a big file (over 25 MB, up to 500 MB) in pieces through the upload
// sessions (lib/uploads.ts), shows its progress, pauses on a dropped connection and resumes from what the server holds, ends in
// exactly one job, shows the server's own refusal text, and keeps one person's upload from another. One fake of the real routes
// (e2e/imports-fake.mjs: intake + upload sessions) stands behind the fetch door.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within, act } from "@testing-library/react";
import { App } from "../src/App";
import { Imports } from "../src/screens/imports/Imports";
import { setFetcher, requestLog, clearRequestLog, resetServerClock } from "../src/lib/api";
import { navigate } from "../src/lib/router";
import { resetState } from "../src/lib/state";
import { createFake, MB } from "../e2e/imports-fake.mjs";
import { UPLOAD_TUNING } from "../src/screens/imports/imports-data";

let fake = createFake();
let who: "alice" | "bob" = "alice";
let online = true;
let skew = 0;                            // the server's clock minus the page's (ms)
let cutAfter = -1;                       // go offline once this many pieces are stored (-1: never)
let hold: { offset: number; gate: Promise<void> } | null = null;
let corrupt = false;                     // the next upload's pieces will not join to the declared sha256
let stored: number[] = [];               // offsets of every piece that reached the server
let sent: { who: string; method: string; path: string; offset?: number }[] = []; // every request, with whose it was when it was MADE
let dropStartAnswer = false;                // the next start is made on the server but its answer is lost
const MARK = "ALPHA-secret-survey.pdf";
const UP = "/workbench/contract/uploads";

function stub() {
  setFetcher(async (u, init) => {
    const x = new URL(u, "http://x");
    const path = x.pathname;
    const j = (o: unknown, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { Date: new Date(Date.now() + skew).toUTCString() } }); // the server answers with ITS clock
    const sub = "u-" + who;
    if (path === "/workbench/workspace/whoami") return j({ subject_sub: sub, actor_sub: sub, name: who });
    if (path === "/workbench/auth/me") return j({ mode: "forward-auth" });
    let json: any = {}, form: any = null, bytes: any = null;
    const method = init?.method ?? "GET";
    const offq = Number(x.searchParams.get("offset"));
    sent.push({ who: sub, method, path, ...(method === "PUT" ? { offset: offq } : {}) });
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
const settle = (ms = 60) => new Promise((r) => setTimeout(r, ms));
const state = () => within(screen.getByTestId("imp-upload")).getByTestId("imp-upload-state").textContent;

beforeEach(() => {
  cleanup(); clearRequestLog(); resetState(); who = "alice"; online = true; cutAfter = -1; hold = null; corrupt = false; stored = []; sent = []; dropStartAnswer = false; skew = 0; resetServerClock();
  UPLOAD_TUNING.retryDelayMs = 0; UPLOAD_TUNING.retries = 1;
  window.localStorage.clear(); window.sessionStorage.clear();
  fake = createFake();
  fake.docs.push({ owner: "u-alice", path: "documents/k-a/alpha-plan.md", title: "ALPHA plan", refinery: true }, { owner: "u-bob", path: "documents/k-b/bravo.md", title: "BRAVO doc", refinery: true });
  stub();
});
afterEach(() => { vi.unstubAllGlobals(); });


// a session of alice's with its first piece in, whose last piece landed `agoMs` ago ON THE SERVER'S CLOCK
const seed = (name: string, agoMs: number, size = 26 * MB) => {
  const s = start("u-alice", name, size);
  fake.handle({ who: "u-alice", method: "PUT", path: `${UP}/${s.body.id}/pieces`, query: { offset: "0" }, bytes: { length: 8 * MB, head: "%PDF-1.7 " } });
  fake.uploads.get(s.body.id).updated = Date.now() + skew - agoMs;
  return s.body.id as string;
};
const rowOf = (name: string) => screen.getAllByTestId("imp-upload-other").find((r) => r.textContent!.includes(name))!;

describe("FU-1: a healthy slow upload is never offered for removal; the window is above the server's piece window", () => {
  // rw-load-flakes-v9: the age of a piece is the page's/server's clock minus the stamp the test gave it, so the test's own pace must not move it: a starved
  // machine took long enough between seed() and the read for "100 s old" to cross the 150 s window. The Date is frozen; timers stay real.
  beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(Date.now()); });
  afterEach(() => { vi.useRealTimers(); });
  it("a foreign session whose last piece is 100 s old is 'in another window' (no Resume, no Remove); at 200 s it is 'paused' with both", async () => {
    seed("running.pdf", 100_000);
    seed("quiet.pdf", 200_000);
    await open();
    await screen.findAllByTestId("imp-upload-other"); // the sessions are a second read after the page; rows are read synchronously below
    await waitFor(() => expect(within(rowOf("running.pdf")).getByTestId("imp-upload-state").textContent).toBe("Uploading 30% in another window"));
    expect(within(rowOf("running.pdf")).queryByTestId("imp-upload-resume-file")).toBeNull();
    expect(within(rowOf("running.pdf")).queryByTestId("imp-upload-remove")).toBeNull();
    await waitFor(() => expect(within(rowOf("quiet.pdf")).getByTestId("imp-upload-state").textContent).toBe("Upload paused at 30%"));
    await waitFor(() => expect(within(rowOf("quiet.pdf")).getByTestId("imp-upload-resume-file")).toBeTruthy());
    await waitFor(() => expect(within(rowOf("quiet.pdf")).getByTestId("imp-upload-remove")).toBeTruthy());
  }, 600000);

  it("Remove, after its confirm, re-reads and refuses a session that moved in between: no DELETE is sent", async () => {
    const id = seed("quiet.pdf", 200_000);
    await open();
    await screen.findAllByTestId("imp-upload-other"); // the sessions are a second read after the page; rows are read synchronously below
    fireEvent.click(screen.getByTestId("imp-upload-remove"));
    fake.uploads.get(id).updated = Date.now(); // a piece lands between the two clicks
    fireEvent.click(screen.getByTestId("imp-upload-remove-yes"));
    await waitFor(() => expect(screen.getByTestId("imp-note").textContent).toMatch(/Another window is sending this upload right now/));
    expect(requestLog().filter((r) => r.method === "DELETE")).toHaveLength(0);
    expect(fake.uploads.size).toBe(1);
  }, 600000);
});

describe("FU-2: the age of a piece is judged on the server's clock, whatever the page's clock says", () => {
  // rw-load-flakes-v9: the age of a piece is the page's/server's clock minus the stamp the test gave it, so the test's own pace must not move it: a starved
  // machine took long enough between seed() and the read for "100 s old" to cross the 150 s window. The Date is frozen; timers stay real.
  beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(Date.now()); });
  afterEach(() => { vi.useRealTimers(); });
  for (const [label, ms] of [["an hour ahead of", 3600_000], ["an hour behind", -3600_000]] as const) {
    it(`the server's clock is ${label} the page's: 5 s ago reads 'in another window', 10 minutes ago reads 'paused' with Resume and Remove`, async () => {
      skew = ms;
      seed("fresh.pdf", 5_000);
      seed("stale.pdf", 10 * 60_000);
      await open();
      await screen.findAllByTestId("imp-upload-other"); // the sessions are a second read after the page; rows are read synchronously below
      await waitFor(() => expect(within(rowOf("fresh.pdf")).getByTestId("imp-upload-state").textContent).toBe("Uploading 30% in another window"));
      expect(within(rowOf("fresh.pdf")).queryByTestId("imp-upload-remove")).toBeNull();
      await waitFor(() => expect(within(rowOf("stale.pdf")).getByTestId("imp-upload-state").textContent).toBe("Upload paused at 30%"));
      await waitFor(() => expect(within(rowOf("stale.pdf")).getByTestId("imp-upload-resume-file")).toBeTruthy());
      await waitFor(() => expect(within(rowOf("stale.pdf")).getByTestId("imp-upload-remove")).toBeTruthy());
    }, 600000);
  }
});

describe("FU-3 and FU-4: the loser of a finish race", () => {
  // window 1 is sending; its second piece is held while another window's finish starts joining the pieces
  const race = async () => {
    let release!: () => void;
    hold = { offset: 8 * MB, gate: new Promise<void>((r) => { release = r; }) };
    await openForm();
    pick(big(26));
    fireEvent.click(screen.getByTestId("add-submit"));
    await waitFor(() => expect(stored).toEqual([0]), { timeout: 150000 });
    return { id: [...fake.uploads.keys()][0], release };
  };
  it("FU-3: a piece answered 409 'finishing' ends the loop; the finish waits on the status; 'Added', one job, no 'Not uploaded', no further piece", async () => {
    const { id, release } = await race();
    fake.startFinishing(id, 1, { path: "documents/k-a/alpha-plan.md" });
    release();
    await waitFor(() => expect(screen.queryByTestId("imp-upload")).toBeNull(), { timeout: 150000 });
    await waitFor(() => expect(screen.getByTestId("imp-note").textContent).toMatch(/Added/));
    await waitFor(() => expect(mine()).toHaveLength(1));
    expect(screen.queryByText(/Not uploaded/)).toBeNull();
    expect(sent.filter((x) => x.method === "PUT").map((x) => x.offset! / MB)).toEqual([0, 8]); // the held piece was answered 409; none after it
  }, 600000);

  it("FU-4: when the wait on the other finish ends 'failed', the row says 'Not uploaded' with the server's reason, Dismiss and no Resume, never 'connection dropped'", async () => {
    const { id, release } = await race();
    fake.startFinishing(id, 1000, { path: "documents/k-a/alpha-plan.md" });
    release();
    await settle(100);
    const u = fake.uploads.get(id);
    u.state = "failed"; u.reason = "the joined file's sha256 is 000, not the 111 declared: a piece was not the file's; start the upload again";
    await waitFor(() => expect(state()).toBe("Not uploaded"), { timeout: 150000 });
    await waitFor(() => expect(screen.getByTestId("imp-upload-why").textContent).toMatch(/sha256 is 000/));
    expect(screen.getByTestId("imp-upload").textContent).not.toMatch(/connection dropped/i);
    expect(screen.queryByTestId("imp-upload-resume")).toBeNull();
    await waitFor(() => expect(screen.getByTestId("imp-upload-dismiss")).toBeTruthy());
    expect(mine()).toHaveLength(0);
  }, 600000);

  it("FU-4: a real dropped connection still reads 'Upload paused' with Resume", async () => {
    cutAfter = 1;
    await openForm();
    pick(big(26));
    fireEvent.click(screen.getByTestId("add-submit"));
    await waitFor(() => expect(state()).toMatch(/^Upload paused at/), { timeout: 150000 });
    await waitFor(() => expect(screen.getByTestId("imp-upload-resume")).toBeTruthy());
  }, 600000);
});

describe("FU-5: leaving the screen does not silently kill an upload", () => {
  const unloadHandlers = () => (spyAdd.mock.calls.filter((c) => c[0] === "beforeunload").length - spyRemove.mock.calls.filter((c) => c[0] === "beforeunload").length);
  let spyAdd: ReturnType<typeof vi.spyOn>, spyRemove: ReturnType<typeof vi.spyOn>;
  beforeEach(() => { spyAdd = vi.spyOn(window, "addEventListener"); spyRemove = vi.spyOn(window, "removeEventListener"); });
  afterEach(() => { spyAdd.mockRestore(); spyRemove.mockRestore(); });

  it("a beforeunload handler exists exactly while a transfer runs, and it asks the browser to confirm", async () => {
    let release!: () => void;
    hold = { offset: 8 * MB, gate: new Promise<void>((r) => { release = r; }) };
    await openForm();
    expect(unloadHandlers()).toBe(0); // nothing has been sent: the form is open and no handler is wanted
    pick(big(26));
    fireEvent.click(screen.getByTestId("add-submit"));
    await waitFor(() => expect(state()).toMatch(/^Uploading 30%$/), { timeout: 150000 });
    await waitFor(() => expect(unloadHandlers()).toBe(1));
    const ev = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    release();
    await waitFor(() => expect(screen.queryByTestId("imp-upload")).toBeNull(), { timeout: 150000 });
    await waitFor(() => expect(unloadHandlers()).toBe(0)); // the row leaves and the handler is removed in separate commits: await it, do not race it
    const ev2 = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(ev2);
    expect(ev2.defaultPrevented).toBe(false);
  }, 600000);

  it("in-app navigation mid-upload asks first: declining keeps the upload running; accepting leaves, and on return the row reads 'Upload paused' at once (memory only)", async () => {
    let release!: () => void;
    hold = { offset: 8 * MB, gate: new Promise<void>((r) => { release = r; }) };
    const ask = vi.fn(() => false);
    vi.stubGlobal("confirm", ask);
    await openForm();
    pick(big(26));
    fireEvent.click(screen.getByTestId("add-submit"));
    await waitFor(() => expect(state()).toMatch(/^Uploading 30%$/), { timeout: 150000 });
    navigate("/documents");
    expect(ask).toHaveBeenCalledTimes(1);
    expect(window.location.pathname).toBe("/imports");
    await waitFor(() => expect(screen.getByTestId("imp-upload")).toBeTruthy());
    ask.mockImplementation(() => true);
    navigate("/documents");
    expect(window.location.pathname).toBe("/documents");
    await waitFor(() => expect(screen.queryByTestId("imports")).toBeNull());
    await act(async () => {}); // the abort is an effect cleanup: the screen being gone from the page is not yet "aborted"; release the held piece only after it has run
    release();
    await waitFor(() => expect(stored).toContain(8 * MB)); // the server applies the held piece (its answer went nowhere: this app had already left); the next read must see that piece, not race it
    navigate("/imports");
    await waitFor(() => expect(screen.getByTestId("imports")).toBeTruthy());
    await waitFor(() => expect(screen.queryByTestId("imp-upload-other")).toBeTruthy());
    await waitFor(() => expect(within(screen.getByTestId("imp-upload-other")).getByTestId("imp-upload-state").textContent).toBe("Upload paused at 61%"));
    await waitFor(() => expect(within(screen.getByTestId("imp-upload-other")).getByTestId("imp-upload-resume-file")).toBeTruthy());
    expect(screen.queryByText(/another window/)).toBeNull();
    const id = [...fake.uploads.keys()][0];
    expect(JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage })).not.toContain(id);
  }, 600000);

  it("after the return, 'Resume with the file' is not refused as 'another window', and finishes the one upload", async () => {
    let release!: () => void;
    hold = { offset: 8 * MB, gate: new Promise<void>((r) => { release = r; }) };
    vi.stubGlobal("confirm", () => true);
    const file = big(26);
    await openForm();
    pick(file);
    fireEvent.click(screen.getByTestId("add-submit"));
    await waitFor(() => expect(state()).toMatch(/^Uploading 30%$/), { timeout: 150000 });
    navigate("/documents");
    await waitFor(() => expect(screen.queryByTestId("imports")).toBeNull());
    await act(async () => {}); // the abort is an effect cleanup: the screen being gone from the page is not yet "aborted"; release the held piece only after it has run
    release();
    await waitFor(() => expect(stored).toContain(8 * MB)); // the server applies the held piece (its answer went nowhere: this app had already left); the next read must see that piece, not race it
    navigate("/imports");
    fireEvent.click(await screen.findByTestId("imp-upload-resume-file"));
    await waitFor(() => expect(screen.getAllByTestId("where-opt").length).toBeGreaterThan(0));
    chooseDoc();
    pick(file);
    fireEvent.click(screen.getByTestId("add-submit"));
    await waitFor(() => expect(mine()).toHaveLength(1), { timeout: 150000 });
    expect(fake.uploads.size).toBe(1);
  }, 600000);

  it("the 'aborted by this app' memory is gone after a person switch (the row reads as a foreign window's again)", async () => {
    let release!: () => void;
    hold = { offset: 8 * MB, gate: new Promise<void>((r) => { release = r; }) };
    const first = render(<Imports subject="u-alice" whoAnswered />);
    await waitFor(() => expect(screen.queryByTestId("imp-loading")).toBeNull());
    fireEvent.click(screen.getByTestId("imp-add-toggle"));
    await waitFor(() => expect(screen.getAllByTestId("where-opt").length).toBeGreaterThan(0));
    chooseDoc();
    fireEvent.click(screen.getByTestId("mode-file"));
    pick(big(26));
    fireEvent.click(screen.getByTestId("add-submit"));
    await waitFor(() => expect(state()).toMatch(/^Uploading 30%$/), { timeout: 150000 });
    first.unmount();
    await act(async () => {}); // the abort is an effect cleanup: the screen being gone from the page is not yet "aborted"; release the held piece only after it has run
    release();
    await waitFor(() => expect(stored).toContain(8 * MB)); // the server applies the held piece (its answer went nowhere: this app had already left); the next read must see that piece, not race it
    who = "bob";
    const second = render(<Imports subject="u-bob" whoAnswered />);
    await waitFor(() => expect(screen.queryByTestId("imp-loading")).toBeNull());
    second.unmount();
    who = "alice";
    render(<Imports subject="u-alice" whoAnswered />);
    await waitFor(() => expect(screen.getByTestId("imp-upload-other")).toBeTruthy());
    await waitFor(() => expect(within(screen.getByTestId("imp-upload-other")).getByTestId("imp-upload-state").textContent).toBe("Uploading 61% in another window"));
  }, 600000);
});

describe("FU-7: a long-abandoned session does not keep the screen polling", () => {
  const reads = () => requestLog().filter((r) => r.method === "GET" && (r.url === UP || r.url.startsWith("/workbench/intake/jobs?kinds="))).length;
  const tick = async (ms: number) => { vi.advanceTimersByTime(ms); await settle(30); };
  beforeEach(() => { vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] }); });
  afterEach(() => { vi.useRealTimers(); });

  it("with only a session abandoned two hours ago: no list or jobs read in three 4 s periods, and at most one per 60 s", async () => {
    seed("abandoned.pdf", 2 * 3600_000);
    await open();
    await screen.findAllByTestId("imp-upload-other"); // the sessions are a second read after the page: its request is in the log before the row shows, so clearing the log now drops it and only it
    clearRequestLog();
    await tick(4000); await tick(4000); await tick(4000);
    expect(reads()).toBe(0); // the request log only grows: a read made in the three periods is in it now, and a wait would pass on a count taken too early
    await tick(48_000); // 60 s in all
    expect(reads()).toBeLessThanOrEqual(2); // one job read and one list read make one poll
    await waitFor(() => expect(reads()).toBeGreaterThan(0));
  }, 600000);

  it("a foreign session inside the activity window still polls every 4 s", async () => {
    seed("running.pdf", 5_000);
    await open();
    clearRequestLog();
    await tick(4000);
    await waitFor(() => expect(reads()).toBeGreaterThan(0));
  }, 600000);

  it("a transfer of this window still polls every 4 s", async () => {
    let release!: () => void;
    hold = { offset: 8 * MB, gate: new Promise<void>((r) => { release = r; }) };
    await openForm();
    pick(big(26));
    fireEvent.click(screen.getByTestId("add-submit"));
    await waitFor(() => expect(state()).toMatch(/^Uploading 30%$/), { timeout: 150000 });
    clearRequestLog();
    await tick(4000);
    await waitFor(() => expect(reads()).toBeGreaterThan(0));
    release();
    await waitFor(() => expect(screen.queryByTestId("imp-upload")).toBeNull(), { timeout: 150000 });
  }, 600000);
});
