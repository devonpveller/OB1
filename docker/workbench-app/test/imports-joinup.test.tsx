// rwr-import-joinup: what an import turned into and what it connected to, in the Imports Details panel. One fake of the real intake, batch and
// outcome routes (e2e/imports-fake.mjs: the outcome route answers the person's own job and nothing else, every other case the one 404). The
// figures are the server's row counts; this screen only draws them, and a figure the pipeline does not write is a dash, never a zero.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, act } from "@testing-library/react";
import { App } from "../src/App";
import { Imports } from "../src/screens/imports/Imports";
import { OutcomeCard } from "../src/screens/imports/Imports";
import { setFetcher, requestLog, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { createFake, NO_SUCH_IMPORT } from "../e2e/imports-fake.mjs";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { outcomeOf, outcomeProblem, OUTCOME_FAILED, OUTCOME_FORBIDDEN } from "../src/screens/imports/imports-data";
import { ApiError } from "../src/lib/api";

const H = 3600 * 1000;
const UUID_A = "aaaaaaaa-0000-4000-8000-000000000001";
let fake = createFake();
let who: "alice" | "bob" = "alice";
// a held answer: the outcome route answers a job only when the test lets it
let hold: Record<string, Promise<void>> = {};
let override: Record<string, { status: number; body: any }> = {};
// rw-app-gate-under-load: how many fake answers are still owed, and how late the list of imports answers (0 = at once)
let inflight = 0;
let generation = 0; // bumped by every beforeEach: an answer owed to an earlier test must not change this test's count
let rowsHold: Promise<void> | null = null; // the reads that draw the rows are not answered until the test resolves this
let listDelay = 0;

const outcome = (over: Record<string, any> = {}) => ({
  job_id: "x", status: "done", batch: null, who_sees: "everyone", landed: { kind: "shared", id: UUID_A, title: "Pump manual" }, reading: "complete",
  passages: 12, claims: 3, topics: 4, names: 6, matched: 2, duplicates: 1,
  quality: { outcome: "shared", reason_code: "cleared", reason: "shared with Everyone: it cleared the bar", score: 0.81, floor: 0.6, version: "v7", factors: [], rescored: 0, can_rescore: false },
  connections: { gaps: [], sources: [{ kind: "shared", id: "bbbbbbbb-0000-4000-8000-000000000001", title: "Pump maintenance guide" }] },
  ...over,
});
const privateOutcome = (over: Record<string, any> = {}) => outcome({
  who_sees: "only_me", landed: { kind: "own_private", id: UUID_A, title: "My notes" }, reading: null, passages: null, claims: null, topics: null, names: null, matched: null,
  duplicates: 0, quality: null, connections: { gaps: [], sources: [{ kind: "own_private", id: "cccccccc-0000-4000-8000-000000000001", title: "My other notes" }] }, ...over,
});

function seedAll() {
  fake = createFake();
  hold = {}; override = {};
  const a = fake.seed("u-alice", { url: "https://alpha.example/a-shared", status: "done", created: Date.now() - 3 * H });
  const p = fake.seed("u-alice", { url: "https://alpha.example/a-private", status: "done", created: Date.now() - 4 * H });
  const h = fake.seed("u-alice", { url: "https://alpha.example/a-held", status: "held", doc_path: "documents/k-a/alpha.md", held_source_id: UUID_A, created: Date.now() - 5 * H });
  const b = fake.seed("u-bob", { url: "https://bravo.example/b-own", status: "done", created: Date.now() - H });
  fake.outcomes.set(a.id, outcome({ job_id: a.id }));
  fake.outcomes.set(p.id, privateOutcome({ job_id: p.id }));
  fake.outcomes.set(h.id, outcome({
    job_id: h.id, who_sees: null, landed: { kind: "held", id: UUID_A, title: "Held page" }, reading: null, passages: 5, claims: null, topics: null, names: null, matched: null, quality: null,
    connections: { gaps: [{ id: "dddddddd-0000-4000-8000-000000000001", text: "how the pump seal is replaced", state: "open" }], sources: [] },
  }));
  fake.outcomes.set(b.id, privateOutcome({ job_id: b.id, landed: { kind: "own_private", id: UUID_A, title: "BOBSECRETTITLE" } }));
  ids = { shared: a.id, priv: p.id, held: h.id, bob: b.id };
}
let ids = { shared: "", priv: "", held: "", bob: "" };

function stub() {
  setFetcher(async (u, init) => { const g = generation; inflight++; try { return await answer(u, init); } finally { if (g === generation) inflight--; } });
}
async function answer(u: string, init?: any): Promise<Response> {
  {
    const x = new URL(u, "http://x");
    const path = x.pathname;
    const j = (o: unknown, s = 200) => new Response(JSON.stringify(o), { status: s });
    const sub = "u-" + who;
    // every answer but the outcome reads is late, whoami and auth/me too: with whoami late the loading line is not drawn yet when open() looks for it
    if (listDelay && !path.startsWith("/workbench/intake/outcomes/")) await new Promise((r) => setTimeout(r, listDelay));
    if (rowsHold && path !== "/workbench/workspace/whoami" && path !== "/workbench/auth/me" && !path.startsWith("/workbench/intake/outcomes/")) await rowsHold;
    if (path === "/workbench/workspace/whoami") return j({ subject_sub: sub, actor_sub: sub, name: who });
    if (path === "/workbench/auth/me") return j({ mode: "forward-auth" });
    const id = path.split("/").pop() ?? "";
    if (path.startsWith("/workbench/intake/outcomes/")) {
      if (id in hold) await hold[id];
      if (override[id]) return j(override[id].body, override[id].status);
    }
    let json: any = {};
    if (init?.body && !(init.body instanceof FormData)) json = JSON.parse(String(init.body));
    const r = fake.handle({ who: sub, method: init?.method ?? "GET", path, query: Object.fromEntries(x.searchParams), json, form: null });
    return r ? j(r.body, r.status) : new Response("{}", { status: 404 });
  }
}
const open = async (beforeRows = () => {}) => {
  window.history.pushState({}, "", "/imports");
  render(<App />);
  await waitFor(() => expect(screen.getByTestId("imports")).toBeTruthy());
  // the rows themselves, not the absence of the loading line (that line is absent before the read has started, too)
  // one wait for both, directly after `beforeRows`: without it nothing is awaited between the release and the caller's first look for a row
  beforeRows();
  await waitFor(() => { expect(screen.getAllByTestId("imp-row").length).toBeGreaterThan(0); expect(screen.queryByTestId("imp-loading")).toBeNull(); });
};
// every answer owed has been given and drawn, and what the screen asked for because of an answer has been asked and answered too
const landed = async () => {
  await waitFor(() => expect(inflight).toBe(0));
  for (let i = 0, seen = -1; i < 20 && seen !== requestLog().length; i++) { seen = requestLog().length; await act(async () => {}); await waitFor(() => expect(inflight).toBe(0)); }
};
const pickRow = (t: string) => fireEvent.click(screen.getAllByTestId("imp-row").find((r) => r.textContent!.includes(t))!);
const outcomeReads = () => requestLog().filter((r) => r.method === "GET" && r.url.includes("/workbench/intake/outcomes/")).map((r) => r.url);
const figs = () => ["passages", "claims", "topics", "names", "matched", "duplicates"].map((k) => screen.getByTestId("fig-" + k).textContent);

beforeEach(() => { cleanup(); clearRequestLog(); resetState(); who = "alice"; generation++; inflight = 0; listDelay = 0; rowsHold = null; window.localStorage.clear(); window.sessionStorage.clear(); seedAll(); stub(); });
afterEach(() => { vi.restoreAllMocks(); });

describe("what it turned into (the server's row counts, drawn as they come)", () => {
  it("a shared page: every figure, the quality bar sentence with its score and floor, what it connected to", async () => {
    await open();
    pickRow("a-shared");
    await waitFor(() => expect(screen.getByTestId("imp-outcome")).toBeTruthy());
    expect(figs()).toEqual(["12", "3", "4", "6", "2", "1"]);
    expect(screen.getByTestId("imp-quality").textContent).toMatch(/shared with Everyone: it cleared the bar \(score 0\.81, 0\.60 needed\)/);
    expect(screen.getByTestId("imp-conn-sources").textContent).toMatch(/Shared page: Pump maintenance guide/);
    expect(outcomeReads()).toEqual([`/workbench/intake/outcomes/jobs/${ids.shared}`]);
  });
  it("an item kept as Only me: a dash for every figure the pipeline does not write (never a zero), the kept-as-text sentence, no quality bar", async () => {
    await open();
    pickRow("a-private");
    await waitFor(() => expect(screen.getByTestId("imp-outcome")).toBeTruthy());
    expect(figs()).toEqual(["–", "–", "–", "–", "–", "0"]);
    expect(screen.getByTestId("imp-outcome-note").textContent).toMatch(/Kept as text for you only: it is not cut into passages/);
    expect(screen.queryByTestId("imp-quality")).toBeNull();
    expect(screen.getByTestId("imp-quality-none").textContent).toMatch(/No quality bar applied/);
    expect(screen.getByTestId("imp-conn-sources").textContent).toMatch(/Your private item: My other notes/);
  });
  it("an add into a document: the held passages and the gaps of the target document it speaks to", async () => {
    await open();
    pickRow("a-held");
    await waitFor(() => expect(screen.getByTestId("imp-outcome")).toBeTruthy());
    expect(screen.getByTestId("fig-passages").textContent).toBe("5");
    expect(screen.getByTestId("imp-gaps").textContent).toMatch(/Speaks to a gap in your document: how the pump seal is replaced/);
    expect(screen.getByTestId("imp-outcome-note").textContent).toMatch(/Held in your idea/);
  });
  it("a withdrawn page shows its note and 'nothing to connect'; a reading that is still going says figures can grow", async () => {
    fake.outcomes.set(ids.shared, outcome({ job_id: ids.shared, landed: { kind: "withdrawn", id: null, title: null }, passages: null, claims: null, topics: null, names: null, matched: null, duplicates: 0, quality: null, connections: { gaps: [], sources: [] } }));
    await open();
    pickRow("a-shared");
    await waitFor(() => expect(screen.getByTestId("imp-outcome-note").textContent).toMatch(/withdrawn/));
    expect(screen.getByTestId("imp-conn-none").textContent).toBe("Nothing to connect.");
    cleanup(); clearRequestLog(); resetState();
    fake.outcomes.set(ids.shared, outcome({ job_id: ids.shared, reading: "processing" }));
    await open();
    pickRow("a-shared");
    await waitFor(() => expect(screen.getByTestId("imp-outcome-reading").textContent).toMatch(/Still reading it for topics and names/));
  });
  it("a batch job also reads its batch: the totals line, and a failed batch read does not hide the job's figures", async () => {
    const batchId = "eeeeeeee-0000-4000-8000-000000000001";
    fake.batches.set(batchId, { id: batchId, owner: "u-alice", kind: "links", who_sees: "everyone" });
    fake.jobs.get(ids.shared).batch_id = batchId;
    fake.batchOutcomes.set(batchId, { id: batchId, kind: "links", who_sees: "everyone", created_at: "2026-01-01T00:00:00.000Z",
      totals: { lines: 4, shared: 2, kept_private: 1, skipped: 1, left_out: 0, passages: 20, claims: 5, topics: 6, names: 9, matched: 3, duplicates: 2 }, items: [] });
    await open();
    pickRow("a-shared");
    await waitFor(() => expect(screen.getByTestId("imp-batch-totals")).toBeTruthy());
    expect(screen.getByTestId("imp-batch-totals").textContent).toMatch(/4 lines, 2 shared, 1 kept for you only, 1 skipped as already imported, 0 left out/);
    expect(screen.getByTestId("imp-batch-totals").textContent).toMatch(/Passages 20, claims 5, topics 6, names 9, matched 3, duplicates 2/);
    expect(outcomeReads()).toEqual([`/workbench/intake/outcomes/jobs/${ids.shared}`, `/workbench/intake/outcomes/batches/${batchId}`]);
    cleanup(); clearRequestLog(); resetState();
    override[batchId] = { status: 500, body: { error: "BATCHLEAK pg: connection refused 10.0.0.5" } };
    await open();
    pickRow("a-shared");
    await waitFor(() => expect(screen.getByTestId("imp-batch-failed").textContent).toBe(OUTCOME_FAILED));
    expect(screen.getByTestId("fig-passages").textContent).toBe("12");
    expect(document.body.textContent).not.toMatch(/BATCHLEAK|10\.0\.0\.5/);
  });
});

describe("no raw server text reaches the screen: only a 400, 404 or 409 body passes; a 403 and a 5xx get fixed sentences", () => {
  const cases: [number, any, RegExp | string][] = [
    [500, { error: "SERVERLEAK stack at db.ts:12 password=hunter2" }, OUTCOME_FAILED],
    [502, { error: "SERVERLEAK upstream" }, OUTCOME_FAILED],
    [503, { error: "SERVERLEAK" }, OUTCOME_FAILED],
    [403, { error: "SERVERLEAK you are not admin" }, OUTCOME_FORBIDDEN],
    [401, { error: "SERVERLEAK sign in" }, OUTCOME_FAILED],
    [404, { error: NO_SUCH_IMPORT }, NO_SUCH_IMPORT],
    [400, { error: "invalid request: a parameter is not a valid value" }, "invalid request: a parameter is not a valid value"],
    [409, { error: "this import moved on" }, "this import moved on"],
  ];
  for (const [status, body, shown] of cases) {
    it(`${status}: ${typeof shown === "string" ? shown.slice(0, 40) : ""}`, async () => {
      override[ids.shared] = { status, body };
      await open();
      pickRow("a-shared");
      await waitFor(() => expect(screen.getByTestId("imp-outcome-failed")).toBeTruthy());
      expect(screen.getByTestId("imp-outcome-failed").textContent).toBe(shown);
      expect(document.body.textContent).not.toMatch(/SERVERLEAK|hunter2/);
      expect(screen.queryByTestId("imp-outcome")).toBeNull();
    });
  }
  it("a body that is not a short sentence, a network failure and a thrown error are the fixed sentence", () => {
    expect(outcomeProblem(new ApiError(404, { error: "x".repeat(400) }))).toBe(OUTCOME_FAILED);
    expect(outcomeProblem(new ApiError(404, {}))).toBe(OUTCOME_FAILED);
    expect(outcomeProblem(new ApiError(400, { error: 7 }))).toBe(OUTCOME_FAILED);
    expect(outcomeProblem(new TypeError("Failed to fetch http://10.0.0.5:8000"))).toBe(OUTCOME_FAILED);
    expect(outcomeProblem("a string")).toBe(OUTCOME_FAILED);
    expect(outcomeProblem(null)).toBe(OUTCOME_FAILED);
  });
  it("an answer that is not the expected shape is a failed read, never zeros", () => {
    const ok = outcome();
    expect(() => outcomeOf(ok)).not.toThrow();
    for (const broken of [null, {}, { ...ok, job_id: 3 }, { ...ok, landed: { kind: "elsewhere" } }, { ...ok, passages: -1 }, { ...ok, claims: "3" }, { ...ok, duplicates: null },
      { ...ok, connections: { gaps: [{ text: "no id" }], sources: [] } }, { ...ok, connections: { gaps: [], sources: [{ kind: "private", id: "x", title: "y" }] } }, { ...ok, connections: null }]) {
      expect(() => outcomeOf(broken)).toThrow(/unexpected answer/);
    }
  });
  it("a 200 of the wrong shape on the screen is the fixed failure sentence", async () => {
    override[ids.shared] = { status: 200, body: { ...outcome(), passages: "twelve" } };
    await open();
    pickRow("a-shared");
    await waitFor(() => expect(screen.getByTestId("imp-outcome-failed").textContent).toBe(OUTCOME_FAILED));
  });
});

describe("two people: the other person's job is the missing row's answer, and nothing of it is drawn", () => {
  it("bob's job id asked by alice is the one 404 sentence; bob's own screen has only bob's job", async () => {
    // alice cannot pick bob's job (the jobs list is hers), so ask the card for it directly: the server's answer is the missing row's
    render(<OutcomeCard jobId={ids.bob} batchId="" />);
    await waitFor(() => expect(screen.getByTestId("imp-outcome-failed").textContent).toBe(NO_SUCH_IMPORT));
    expect(document.body.textContent).not.toMatch(/BOBSECRETTITLE/);
    cleanup(); who = "bob"; resetState();
    await open();
    pickRow("b-own");
    await waitFor(() => expect(screen.getByTestId("imp-outcome")).toBeTruthy());
    expect(screen.getByTestId("imp-outcome").textContent).toMatch(/My other notes/);
    expect(screen.queryByText(/Pump manual|Pump maintenance guide/)).toBeNull();
  });
  it("the person switches while a read is in flight: the late answer of the first person is never drawn, and no second read is sent for them", async () => {
    let release!: () => void;
    hold[ids.shared] = new Promise<void>((ok) => { release = ok; });
    fake.batches.set("eeeeeeee-0000-4000-8000-000000000002", { id: "eeeeeeee-0000-4000-8000-000000000002", owner: "u-alice", kind: "links", who_sees: "everyone" });
    fake.jobs.get(ids.shared).batch_id = "eeeeeeee-0000-4000-8000-000000000002";
    window.history.pushState({}, "", "/imports");
    const view = render(<Imports subject="u-alice" whoAnswered />);
    await waitFor(() => expect(screen.getAllByTestId("imp-row").length).toBeGreaterThan(0));
    pickRow("a-shared");
    await waitFor(() => expect(outcomeReads().length).toBe(1));
    who = "bob";
    view.rerender(<Imports subject="u-bob" whoAnswered />);
    await waitFor(() => expect(screen.getAllByTestId("imp-row").map((r) => r.textContent).join("|")).toMatch(/b-own/));
    release();
    await landed();
    expect(screen.queryByTestId("imp-outcome")).toBeNull();
    expect(document.body.textContent).not.toMatch(/Pump manual|Pump maintenance guide|alpha\.example/);
    expect(outcomeReads()).toEqual([`/workbench/intake/outcomes/jobs/${ids.shared}`]); // no batch read followed the dropped answer
  });
});

describe("rw-app-gate-under-load: every answer but the outcomes is late (whoami too)", () => {
  it("the rows are asked for after they are drawn, whatever the loading line says: pick a row and see its figures", async () => {
    listDelay = 400;
    let answerRows!: () => void;
    rowsHold = new Promise<void>((r) => { answerRows = r; });
    await open(answerRows);
    pickRow("a-held");
    await waitFor(() => expect(screen.getByTestId("imp-outcome")).toBeTruthy());
    expect(screen.getByTestId("fig-passages").textContent).toBe("5");
  });
});

describe("a read is used only by the card that asked: one condition at a time", () => {
  it("epoch alone: the job changes under one mounted card; the first job's late answer does not overwrite the second's", async () => {
    let release!: () => void;
    hold[ids.shared] = new Promise<void>((ok) => { release = ok; });
    const view = render(<OutcomeCard jobId={ids.shared} batchId="" />);
    await waitFor(() => expect(outcomeReads().length).toBe(1));
    view.rerender(<OutcomeCard jobId={ids.priv} batchId="" />);
    await waitFor(() => expect(screen.getByTestId("imp-outcome")).toBeTruthy());
    expect(screen.getByTestId("fig-passages").textContent).toBe("–");
    release();
    await landed();
    expect(screen.getByTestId("fig-passages").textContent).toBe("–");
    expect(document.body.textContent).not.toMatch(/Pump manual/);
  });
  it("unmount alone: a card that is gone sends no second read when its first answer comes", async () => {
    let release!: () => void;
    hold[ids.shared] = new Promise<void>((ok) => { release = ok; });
    fake.batches.set("eeeeeeee-0000-4000-8000-000000000003", { id: "eeeeeeee-0000-4000-8000-000000000003", owner: "u-alice", kind: "links", who_sees: "everyone" });
    const view = render(<OutcomeCard jobId={ids.shared} batchId="eeeeeeee-0000-4000-8000-000000000003" />);
    await waitFor(() => expect(outcomeReads().length).toBe(1));
    view.unmount();
    release();
    await landed();
    expect(outcomeReads()).toEqual([`/workbench/intake/outcomes/jobs/${ids.shared}`]);
  });
  it("before the await and after: the loading line first, the figures only when the answer is the current one", async () => {
    let release!: () => void;
    hold[ids.shared] = new Promise<void>((ok) => { release = ok; });
    render(<OutcomeCard jobId={ids.shared} batchId="" />);
    expect(screen.getByTestId("imp-outcome-loading").textContent).toBe("Counting what it turned into…");
    expect(screen.queryByTestId("imp-figs")).toBeNull();
    release();
    await waitFor(() => expect(screen.getByTestId("imp-figs")).toBeTruthy());
    expect(screen.queryByTestId("imp-outcome-loading")).toBeNull();
  });
});

describe("nothing is kept in the browser", () => {
  it("the outcome reads leave local and session storage empty and the page title unchanged", async () => {
    const title = document.title;
    await open();
    pickRow("a-private");
    await waitFor(() => expect(screen.getByTestId("imp-outcome")).toBeTruthy());
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
    expect(document.title).toBe(title);
  });
});

// the fake and this screen must not drift from the real server (read from the checkout; skipped inside the app's own image build, where the server source is absent)
const SERVER = resolve(__dirname, "../../workbench/src");
describe.skipIf(!existsSync(resolve(SERVER, "outcome/repo.ts")))("the screen and the fake match the server's outcome source", () => {
  const repo = () => readFileSync(resolve(SERVER, "outcome/repo.ts"), "utf8");
  const route = () => readFileSync(resolve(SERVER, "contracts/routes/import_outcome.ts"), "utf8");
  it("the one 404 sentence and the two paths", () => {
    expect(repo()).toContain(`export const NO_SUCH_IMPORT = "${NO_SUCH_IMPORT}"`);
    expect(route()).toContain('const P = "/workbench/intake/outcomes"');
    expect(route()).toContain("path: `${P}/jobs/{id}`");
    expect(route()).toContain("path: `${P}/batches/{id}`");
  });
  it("the landed kinds and the connected source kinds the screen accepts are the server's", () => {
    expect(repo()).toContain('export type LandedKind = "shared" | "own_private" | "held" | "withdrawn" | "none";');
    expect(repo()).toContain('kind: "shared" | "own_private" | "held"; id: string; title: string');
  });
  it("the server's reader rule: only the person themselves (the screen can never read an administrator-acting-as view)", () => {
    expect(route()).toContain("who.actor === who.sub && !who.impersonating");
  });
});
