// The Details tool in the canvas's sections (rwr-doc-details-fid; canvas project/Document.dc.html tool 'det'). The world is test/details-world.tsx:
// one fake back end answering from the server model (e2e/details-server-model.mjs, pinned to the server's own code by details-server-drift.test.ts),
// a mode per read (ok, 4xx, 5xx, dropped, never answers, garbage), honouring the request's abort signal.
//   1  sections, at 0, 1, a typical and a large number of rows
//   2  the runs of a document: the runs list and the document's sessions combined; what neither can find is never turned into "none"
//   3  every line goes to its place
//   4  counts agree with the tool list and move with it
//   5  one read failing, never answering, slow: only its own lines
//   6  the 12 s limit aborts the request; nothing holds the connection (saving needs it)
//   7  what makes a line wrong on this page, and what refreshes it (typing, saving, research queued here or elsewhere, time)
//   8  any wrong shape is the failure card, never a crash
//   9  focus after Retry / Try again / Read again
//  10  people, titles, storage
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { render, screen, fireEvent, cleanup, waitFor, within, act } from "@testing-library/react";
import { DetailsTab } from "../src/screens/document-editor/DetailsTab";
import { DEADLINE_MS, RUN_POLL_MS } from "../src/screens/document-editor/details-data";
import { requestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { cov, fakeUntil, has, hub, IDEA, idle, install, makeWorld, MARK, mount, NAMES, PATH, props, TEXT, tick, txt, type Name, type World } from "./details-world";

let w: World;
const addRun = (o: Record<string, unknown> = {}) => w.model.addJob({ path: PATH, question: "Which LGA2066 CPUs fit a 7820X board?", ...o });
const runLink = (id: string) => `/research?run=${id}`;
const settleAll = async () => { await waitFor(() => expect(document.querySelector("[data-testid$=-loading]")).toBeNull()); };
const activeRuns = () => [...document.querySelectorAll("[data-testid^=dtl-active-run-][data-testid$=-badge]")];

beforeEach(() => {
  cleanup(); resetState();
  window.localStorage.clear(); window.sessionStorage.clear();
  w = makeWorld();
  install(w);
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); Object.defineProperty(document, "hidden", { configurable: true, get: () => false }); });

describe("1: the sections, at every size", () => {
  it("5 sections in the canvas's order, each with its heading", async () => {
    mount();
    await settleAll();
    expect([...document.querySelectorAll("[data-testid=details] h3")].map((h) => h.textContent)).toEqual(["Status: active", "Status: pending", "Content", "Topics, from its sources", "Links"]);
  });
  it("0 runs: 'nothing is running' is said once both reads are fresh and empty, in one short sentence; no podcast line, no empty row", async () => {
    mount();
    await settleAll();
    expect(txt("dtl-active-none")).toBe("No research run is running or waiting for this document");
    expect(has("dtl-runs-incomplete")).toBe(false);
    expect(has("dtl-active-podcasts") || has("dtl-podcasts")).toBe(false);
    expect(screen.getByTestId("details").textContent).not.toMatch(/podcast|unavailable|Looked at|session|either|branch/i);
    expect(screen.getByTestId("dtl-sec-active").children).toHaveLength(2);
    expect(txt("dtl-runs")).toContain("No current research runs");
  });
  it("1 running run: '1 research run · N branches so far', its question, a running pill, a link to that run", async () => {
    const r = addRun({ branches: 3 });
    mount();
    const row = await screen.findByTestId(`dtl-active-run-${r.id}`);
    expect(row.textContent).toContain("1 research run · 3 branches so far");
    expect(row.textContent).toContain("Which LGA2066 CPUs fit a 7820X board? · open the run");
    expect(txt(`dtl-active-run-${r.id}-badge`)).toBe("running");
    expect(row.textContent).not.toMatch(/step \d/);
    expect(screen.getByTestId(`dtl-active-run-${r.id}-go`).getAttribute("href")).toBe(runLink(r.id));
    expect(txt("dtl-runs")).toContain("1 research run · 1 running");
  });
  it("a queued run says it is waiting, and Content does not call it running (D5)", async () => {
    const r = addRun({ status: "queued", question: "Waits?" });
    mount();
    await screen.findByTestId(`dtl-active-run-${r.id}`);
    expect(txt(`dtl-active-run-${r.id}`)).toContain("1 research run · waiting to start");
    expect(txt(`dtl-active-run-${r.id}-badge`)).toBe("queued");
    expect(txt("dtl-runs")).toContain("1 research run · 0 running · 1 waiting");
    expect(txt("dtl-runs")).not.toContain("1 running");
    expect(txt("dtl-runs")).toContain("opens Research");
    expect(screen.getByTestId("dtl-runs-go").getAttribute("href")).toBe("/research");
  });
  it("2 running and 1 waiting: '3 research runs · 2 running · 1 waiting'", async () => {
    addRun({ question: "a" }); addRun({ question: "b" }); addRun({ status: "queued", question: "c" });
    mount();
    await waitFor(() => expect(txt("dtl-runs")).toContain("3 research runs · 2 running · 1 waiting"));
  });
  it("a finished, a stopped and an archived FINISHED run are not 'active'; a run of an unrelated document is not shown", async () => {
    const q = addRun({ status: "queued" });
    addRun({ status: "done" }); addRun({ status: "error" }); addRun({ archived: true, status: "done" });
    addRun({ from: "dialog", path: "documents/k-a/other.md" }); addRun({ from: "elsewhere" });
    mount();
    await screen.findByTestId(`dtl-active-run-${q.id}`);
    expect(activeRuns()).toHaveLength(1);
    expect(txt("dtl-runs")).toContain("3 research runs"); // the queued, the done and the stopped one of THIS document
    expect(document.body.textContent).not.toContain("documents/k-a/other.md");
  });
  it("an archived run that is still running is shown as what it is (E6): running, counted, marked archived", async () => {
    const r = addRun({ archived: true, question: "archived but running" });
    mount();
    const row = await screen.findByTestId(`dtl-active-run-${r.id}`);
    expect(txt(`dtl-active-run-${r.id}-badge`)).toBe("running, archived");
    expect(row.textContent).toContain("archived but running");
    expect(has("dtl-active-none")).toBe(false);
    expect(txt("dtl-runs")).toContain("1 research run · 1 running");
  });
  it("a queued run with open branches is running, as the server says (groupOf)", async () => {
    const r = addRun({ status: "queued", openBranches: 2, question: "queued root, running branches" });
    mount();
    await screen.findByTestId(`dtl-active-run-${r.id}`);
    expect(txt(`dtl-active-run-${r.id}-badge`)).toBe("running");
    expect(txt("dtl-runs")).toContain("1 research run · 1 running");
    expect(txt("dtl-runs")).not.toContain("waiting");
  });
  it.each([[4, 2], [40, 12], [40, 0], [1000, 700]])("%i runs, %i running: the first 3 are listed (newest first) and the rest counted; the Content line counts all", async (n, out) => {
    for (let i = 0; i < n; i++) addRun({ from: "dialog", status: i < out ? "running" : "done", question: `Q ${i}` }); // dialog runs name the document in the runs list; the sessions read holds only the newest 50
    mount();
    await waitFor(() => expect(txt("dtl-runs")).toContain(`${n} research runs · ${out} running`));
    expect(activeRuns()).toHaveLength(Math.min(out, 3));
    if (out > 3) {
      expect(txt("dtl-active-runs-more")).toContain(`${out - 3} more research run`);
      expect(screen.getByTestId("dtl-active-runs-more-go").getAttribute("href")).toBe("/research");
    } else expect(has("dtl-active-runs-more")).toBe(false);
  });
  it("the runs are listed newest first (T2)", async () => {
    const old = addRun({ question: "OLDEST", created: Date.now() - 9_000_000 });
    const mid = addRun({ question: "MIDDLE", created: Date.now() - 5_000_000 });
    const fresh = addRun({ question: "NEWEST", created: Date.now() - 1_000_000 });
    const old2 = addRun({ question: "OLDEST TOO", created: Date.now() - 9_500_000 });
    mount();
    await screen.findByTestId(`dtl-active-run-${fresh.id}`);
    const ids = activeRuns().map((b) => b.getAttribute("data-testid")!.replace("dtl-active-run-", "").replace("-badge", ""));
    expect(ids).toEqual([fresh.id, mid.id, old.id]);
    expect(txt("dtl-active-runs-more")).toContain("1 more research run");
    expect(has(`dtl-active-run-${old2.id}`)).toBe(false);
  });
  it("the Content run line opens the RUNNING run, not the newest one (T1)", async () => {
    const running = addRun({ question: "old but running", created: Date.now() - 9_000_000 });
    addRun({ question: "new but waiting", status: "queued", created: Date.now() - 1_000 });
    addRun({ question: "newest but done", status: "done", created: Date.now() - 500 });
    mount();
    await waitFor(() => expect(screen.getByTestId("dtl-runs-go").getAttribute("href")).toBe(runLink(running.id)));
    expect(txt("dtl-runs")).toContain("opens the running run in Research");
  });
  it("an enormous question is cut", async () => {
    const r = addRun({ question: "Q".repeat(5000) });
    mount();
    const row = await screen.findByTestId(`dtl-active-run-${r.id}`);
    expect((row.textContent ?? "").length).toBeLessThan(300);
  });
  it("Content: citations, SOURCES (distinct), gaps, words and versions are the numbers of the reads", async () => {
    mount();
    await waitFor(() => expect(txt("dtl-cites")).toContain("2 citations, 3 queued"));
    expect(txt("dtl-cites")).toContain("3 sources (1 attached without a citation) · opens References");
    expect(txt("dtl-gaps")).toContain("4 gaps open in Coverage");
    expect(txt("dtl-gaps")).toContain("1 researching, 2 covered");
    expect(txt("dtl-changes")).toContain("2 changes open");
    await waitFor(() => expect(txt("dtl-text")).toContain("14 versions, 1 snapshot"));
    expect(txt("dtl-text")).toContain("7 words · 2 sections");
  });
  it("two references to one source are 2 citations from 1 source (D6)", async () => {
    w.records = [{ source: "s1" }, { source: "s1" }];
    mount();
    await waitFor(() => expect(txt("dtl-cites")).toContain("2 citations, 3 queued"));
    expect(txt("dtl-cites")).toContain("1 source ·");
    expect(txt("dtl-cites")).not.toContain("attached");
  });
  it("'attached without a citation' counts the sources attached and NOT cited: a source both cited and attached is not one (E5)", async () => {
    w.records = [{ source: "s1" }, { source: "s1", origin: "added" }, { source: "s2", origin: "added" }];
    mount();
    await waitFor(() => expect(txt("dtl-cites")).toContain("1 citation,"));
    expect(txt("dtl-cites")).toContain("2 sources (1 attached without a citation)");
    cleanup();
    w.records = [{ source: "s1" }, { source: "s1", origin: "added" }];
    install(w);
    mount();
    await waitFor(() => expect(txt("dtl-cites")).toContain("1 citation,"));
    expect(txt("dtl-cites")).toContain("1 source ·");
    expect(txt("dtl-cites")).not.toContain("attached");
  });
  it("the canvas's own example: 6 citations from 5 sources", async () => {
    w.records = ["a", "b", "c", "d", "e", "e"].map((s) => ({ source: s }));
    mount();
    await waitFor(() => expect(txt("dtl-cites")).toContain("6 citations, 3 queued"));
    expect(txt("dtl-cites")).toContain("5 sources ·");
  });
  it("Content: one citation, one gap, one change, one version read as singular", async () => {
    w.records = [{ source: "s1" }]; w.versions = 1; w.snaps = 0;
    mount({ cov: cov(1, 0, 0), pending: 1, queued: 1 });
    await waitFor(() => expect(txt("dtl-cites")).toContain("1 citation, 1 queued"));
    expect(txt("dtl-cites")).toContain("1 source ·");
    expect(txt("dtl-gaps")).toContain("1 gap open");
    expect(txt("dtl-changes")).toContain("1 change open");
    await waitFor(() => expect(txt("dtl-text")).toContain("1 version, 0 snapshots"));
  });
  it("unsaved text is said", async () => {
    w.unsaved = true;
    mount();
    await waitFor(() => expect(txt("dtl-text")).toContain("the newest text is not saved as a version yet"));
  });
  it("Status: pending: changes and queued references with their badges; nothing waiting says so", async () => {
    mount({ pending: 2, queued: 10 });
    expect(txt("dtl-pending-changes")).toContain("2 changes to review");
    expect(txt("dtl-pending-changes-badge")).toBe("review");
    expect(txt("dtl-pending-refs")).toContain("10 references queued");
    expect(txt("dtl-pending-refs-badge")).toBe("place");
    cleanup();
    mount({ pending: 0, queued: 0 });
    expect(txt("dtl-pending-none")).toBe("Nothing is waiting for you");
    expect(has("dtl-pending-changes")).toBe(false);
  });
  it("Status: pending, one of the two not known: that one says so and never shows 0", async () => {
    mount({ pending: null, queued: 4 });
    expect(txt("dtl-pending-changes")).toContain("not known yet");
    expect(txt("dtl-pending-refs")).toContain("4 references queued");
    expect(has("dtl-pending-none")).toBe(false);
    expect(txt("dtl-changes")).toContain("not known yet");
  });
  it.each([[0], [1], [2], [6], [80]])("Topics, %i: named up to 6, the rest counted and sent to the Topics tool; no added words after them", async (n) => {
    w.hubs = Array.from({ length: n }, (_, i) => hub(`Topic number ${i}`));
    mount();
    await settleAll();
    if (n === 0) { expect(txt("dtl-topics-none")).toContain("No topics yet"); return; }
    expect((txt("dtl-topics").match(/Topic number/g) ?? []).length).toBe(Math.min(n, 6));
    if (n > 6) expect(txt("dtl-topics-more")).toContain(`${n - 6} more topics`); else expect(has("dtl-topics-more")).toBe(false);
    await waitFor(() => expect(txt("dtl-topics")).toContain("and nearby: Cooling and thermals"));
    expect(txt("dtl-topics")).not.toMatch(/opens Library/);
    expect(screen.getByTestId("dtl-topics-go").getAttribute("href")).toBe("/library");
  });
  it("topics with no nearby ones say nothing about nearby; a nearby read that failed says so, and the topics stay (E8)", async () => {
    w.near = [];
    mount();
    await settleAll();
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect(screen.getByTestId("dtl-topics").querySelector(".dtl-b")).toBeNull();
    cleanup();
    w.near = [{ id: "content/c", title: "C", distance: 1 }]; w.mode.near = "500"; install(w);
    mount();
    await waitFor(() => expect(txt("dtl-topics")).toContain("nearby topics could not be read"));
    expect(txt("dtl-topics")).toContain("Workstation hardware, Local inference performance");
    expect(has("dtl-topics-failed")).toBe(false);
  });
  it("the neighbours of one topic failing cost only that topic's nearby pages: the others' are shown, and the topics stay (E8)", async () => {
    w.hubs = [hub("Alpha"), hub("Beta")];
    w.nearFailSlug = "content/alpha";
    w.near = [{ id: "content/x", title: "Nearby of the working one", distance: 1 }];
    mount();
    await waitFor(() => expect(txt("dtl-topics")).toContain("and nearby: Nearby of the working one"));
    expect(txt("dtl-topics")).toContain("Alpha, Beta");
    expect(has("dtl-topics-failed")).toBe(false);
  });
  it("neighbours that never answer cost only 'and nearby': the topics are on screen at once and stay (E8)", async () => {
    vi.useFakeTimers();
    w.mode.near = "hang";
    mount();
    await fakeUntil(() => has("dtl-topics"));
    expect(txt("dtl-topics")).toContain("Workstation hardware");
    await tick(DEADLINE_MS + 500);
    expect(txt("dtl-topics")).toContain("Workstation hardware, Local inference performance");
    expect(txt("dtl-topics")).toContain("nearby topics could not be read");
    expect(has("dtl-topics-failed")).toBe(false);
    expect(w.open).toBe(0);
  });
  it("a topic that is only an id is never shown as its id; it is counted", async () => {
    w.hubs = [hub("Real topic"), hub("a1000000-0000-4000-8000-000000000001")];
    mount();
    await settleAll();
    expect(txt("dtl-topics")).toContain("Real topic");
    expect(document.body.textContent).not.toContain("a1000000-0000-4000-8000-000000000001");
    expect(txt("dtl-topics-more")).toContain("1 more topic");
  });
  it("Links: ONE box, as on the canvas: 'Idea: title' then 'folder Hardware · move it from Documents' (D10)", async () => {
    w.refinery = { id: IDEA };
    mount();
    expect((await screen.findByTestId("dtl-idea")).textContent).toBe("Idea: Plan the CPU upgrade");
    expect(screen.getByTestId("dtl-sec-links").querySelectorAll(".dtl-item")).toHaveLength(1);
    expect(screen.getByTestId("dtl-idea-go").getAttribute("href")).toBe(`/ideas?idea=${IDEA}`);
    expect(txt("dtl-folder")).toBe("folder Hardware · move it from Documents");
    expect(screen.getByTestId("dtl-folder-go").getAttribute("href")).toBe("/documents");
    cleanup();
    w.refinery = null; install(w);
    mount({ path: PATH });
    expect((await screen.findByTestId("dtl-idea-none")).textContent).toBe("Not made from an idea");
    expect(screen.getByTestId("dtl-sec-links").querySelectorAll(".dtl-item")).toHaveLength(1);
  });
  it("a document in no folder says 'no folder'", async () => {
    mount({ path: "documents/k-a/cpu.md" });
    expect(await screen.findByTestId("dtl-folder")).toBeTruthy();
    expect(txt("dtl-folder")).toBe("no folder · move it from Documents");
  });
});

describe("2: the runs of a document: the runs list and the document's sessions, one model (details-runs.ts)", () => {
  const INCOMPLETE = "Some research runs could not be read.";
  it("a run made by 'Research this' has document null in the runs list and is found through the sessions (D1)", async () => {
    const r = addRun({ from: "this", question: "Research this text" });
    expect(w.model.runsList("u-alice").runs[0].document).toBeNull(); // as the server lists it
    mount();
    const row = await screen.findByTestId(`dtl-active-run-${r.id}`);
    expect(row.textContent).toContain("Research this text · open the run");
    expect(has("dtl-active-none")).toBe(false);
    expect(txt("dtl-runs")).toContain("1 research run · 1 running");
    expect(has("dtl-runs-incomplete")).toBe(false);
  });
  it("a run made by the Start dialog is found through the runs list; the two kinds together are two runs", async () => {
    addRun({ from: "this", question: "from the text" }); addRun({ from: "dialog", question: "from the dialog" });
    mount();
    await waitFor(() => expect(txt("dtl-runs")).toContain("2 research runs · 2 running"));
  });
  it("a session the runs list does not name (the run is newer than the list): not 'none', no sentence about a failed read", async () => {
    addRun({ from: "this" });
    w.model.runsList = () => ({ runs: [], counts: { running: 0, queued: 0, done: 0, stopped: 0, archived: 0, total: 0 } });
    mount();
    await settleAll();
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect(has("dtl-active-none")).toBe(false);
    expect(has("dtl-runs-incomplete")).toBe(false);
    expect(txt("dtl-runs")).toContain("Research runs: not known");
  });
  it("branches never reach the sessions, so no sentence about them exists (E8)", async () => {
    addRun({ from: "this", parent: "some-root" });
    mount();
    await settleAll();
    expect(w.model.coverageSessions("u-alice", PATH)).toEqual([]);
    expect(has("dtl-active-none")).toBe(true);
    expect(screen.getByTestId("details").textContent).not.toMatch(/branch(?!es so far)|session|either|runs-by-document/i);
  });
  it("the coverage read failing at the FIRST read: the runs of the list are shown, 'none' is not said, and the sentence is (E1)", async () => {
    const r = addRun({ from: "dialog" });
    w.mode.sessions = "500";
    mount();
    await screen.findByTestId(`dtl-active-run-${r.id}`);
    await screen.findByTestId("dtl-runs-incomplete");
    expect(txt("dtl-runs")).toContain(INCOMPLETE);
  });
  it("both reads answered, then the coverage read fails at the next poll: the run stays, said to be 'as of the last read' (G3), never 'none' (E1)", async () => {
    vi.useFakeTimers();
    const r = addRun({ from: "this", question: "My own run" });
    mount();
    await fakeUntil(() => has(`dtl-active-run-${r.id}`));
    expect(has("dtl-runs-stale")).toBe(false);
    w.mode.sessions = "500";
    await tick(RUN_POLL_MS + 100);
    await fakeUntil(() => has("dtl-runs-stale"));
    expect(txt("dtl-runs-stale")).toContain("Research runs of this document: this could not be read again just now; what is shown for it is as of the last read");
    expect(has(`dtl-active-run-${r.id}`)).toBe(true);
    expect(has("dtl-active-none")).toBe(false);
    expect(txt("dtl-runs")).not.toContain("No current research runs");
  });
  it("a coverage read that takes longer than the old 4 s cut does not make the run disappear (E1)", async () => {
    vi.useFakeTimers();
    const r = addRun({ from: "this" });
    mount();
    await fakeUntil(() => has(`dtl-active-run-${r.id}`));
    w.mode.sessions = "slow"; w.slowMs = 5000;
    await tick(RUN_POLL_MS + 100);
    await tick(6000);
    expect(has(`dtl-active-run-${r.id}`)).toBe(true);
    expect(has("dtl-active-none")).toBe(false);
    expect(has("dtl-runs-incomplete")).toBe(false); // it answered: fresh again
  });
  it("a coverage read that never answers: the list's runs are on screen at once, and after the limit the sentence is said, never 'none'", async () => {
    vi.useFakeTimers();
    const r = addRun({ from: "dialog" });
    w.mode.sessions = "hang";
    mount();
    await fakeUntil(() => has(`dtl-active-run-${r.id}`));
    expect(has("dtl-runs-incomplete")).toBe(false); // still reading: nothing is said about what is missing yet
    await tick(DEADLINE_MS + 200);
    expect(has("dtl-runs-incomplete")).toBe(true);
    expect(has(`dtl-active-run-${r.id}`)).toBe(true);
  });
  it("an answer that could not be read is said with runs shown; 50 runs read out of a list that holds 50 is NOT a failure: 'Showing the newest 50 runs.', no Try again (G4)", async () => {
    addRun({ from: "dialog" }); addRun({ from: "this" });
    w.mode.sessions = "500";
    mount();
    await screen.findByTestId("dtl-runs-incomplete");
    expect(txt("dtl-runs")).toContain(INCOMPLETE);
    cleanup();
    w.mode.sessions = "ok"; w.model.m.jobs.length = 0;
    for (let i = 0; i < 60; i++) addRun({ from: "this", status: "done" });
    install(w);
    mount();
    await waitFor(() => expect(txt("dtl-runs")).toContain("50 research runs"));
    expect(txt("dtl-runs-cut-doc")).toBe("Showing the newest 50 runs.");
    expect(has("dtl-runs-incomplete")).toBe(false);
    expect(screen.getByTestId("dtl-sec-active").textContent).not.toContain("Try again");
    expect(txt("dtl-runs")).not.toContain(INCOMPLETE);
  });
  it("the runs list at its limit of 1000 is said 'Showing the newest 1000 runs.', not 'none', and is not a failure", async () => {
    const many = Array.from({ length: 1000 }, (_, i) => ({ id: `f${String(i).padStart(7, "0")}-0000-4000-8000-000000000000`, question: "q", topic: null, document: null, status: "done", group: "done", branches: 0, created_at: "2026-12-01T00:00:00Z", finished_at: "2026-12-01T00:01:00Z", archived: false, archived_at: null }));
    w.model.runsList = () => ({ runs: many, counts: { running: 0, queued: 0, done: 1000, stopped: 0, archived: 0, total: 1000 } });
    mount();
    await screen.findByTestId("dtl-runs-cut-list");
    expect(txt("dtl-runs-cut-list")).toBe("Showing the newest 1000 runs.");
    expect(has("dtl-active-none")).toBe(false);
    expect(has("dtl-runs-incomplete")).toBe(false);
  });
  it("only archived finished runs: 'No current research runs' is true and is what is said (G7)", async () => {
    addRun({ from: "dialog", archived: true, status: "done" });
    mount();
    await settleAll();
    expect(txt("dtl-runs")).toContain("No current research runs");
    expect(txt("dtl-runs")).not.toContain("No research runs");
  });
  it("the runs list failing at the first read is its own card, and 'none' is not said", async () => {
    w.mode.runs = "500";
    mount();
    await screen.findByTestId("dtl-runs-failed");
    expect(has("dtl-active-none")).toBe(false);
    expect(txt("dtl-runs")).toContain("Research runs: not known");
  });
  it("the Try again on the sentence reads both reads again and the sentence goes", async () => {
    w.mode.sessions = "500";
    mount();
    const note = await screen.findByTestId("dtl-runs-incomplete");
    w.mode.sessions = "ok";
    fireEvent.click(within(note).getByRole("button", { name: /Try again/ }));
    await waitFor(() => expect(has("dtl-runs-incomplete")).toBe(false));
    expect(has("dtl-active-none")).toBe(true);
  });
});

describe("3: every line goes to its place", () => {
  it("tool lines are real links to ?tool= and open the tool; places elsewhere are plain in-app addresses with nothing but ids", async () => {
    const r = addRun();
    w.refinery = { id: IDEA };
    const go = vi.fn();
    mount({ go });
    await screen.findByTestId("dtl-idea");
    for (const [id, tool] of [["dtl-pending-changes", "history"], ["dtl-pending-refs", "references"], ["dtl-cites", "references"], ["dtl-gaps", "coverage"], ["dtl-changes", "history"], ["dtl-text", "history"]] as const) {
      const a = screen.getByTestId(id + "-go");
      expect(a.getAttribute("href")).toBe(`${window.location.pathname}?tool=${tool}`);
      fireEvent.click(a);
      expect(go).toHaveBeenLastCalledWith(tool);
    }
    const hrefs = [...document.querySelectorAll("[data-testid=details] a")].map((a) => a.getAttribute("href") ?? "");
    for (const h of hrefs) expect(h).toMatch(/^(\/(research|library|ideas|documents)(\?(run|idea)=[0-9a-f-]{36})?|[^?]*\?tool=(history|references|coverage|topics))$/);
    expect(hrefs).toContain(runLink(r.id));
    expect(hrefs.join(" ")).not.toContain("Hardware");
    expect(hrefs.join(" ")).not.toContain("cpu");
  });
});

describe("4: the counts are the counts on the tool list, and move with them", () => {
  it("the numbers handed in (queued, changes, open gaps) are the numbers shown, and a new number replaces the old at once", async () => {
    const view = mount({ pending: 2, queued: 3, cov: cov(4) });
    expect(txt("dtl-cites")).toContain("3 queued");
    expect(txt("dtl-pending-refs")).toContain("3 references queued");
    expect(txt("dtl-changes")).toContain("2 changes open");
    view.rerender(<DetailsTab {...props({ cov: cov(0), pending: 5, queued: 11 })} />);
    expect(txt("dtl-cites")).toContain("11 queued");
    expect(txt("dtl-pending-refs")).toContain("11 references queued");
    expect(txt("dtl-pending-changes")).toContain("5 changes to review");
    expect(txt("dtl-changes")).toContain("5 changes open");
    expect(txt("dtl-gaps")).toContain("0 gaps open");
  });
  it("when queued or changes move, the citations, versions and snapshots are read again; the runs are not", async () => {
    const view = mount({ pending: 2, queued: 3 });
    await settleAll();
    const before = { ...w.calls };
    w.records = [...w.records, { source: "s4" }]; w.versions = 15;
    view.rerender(<DetailsTab {...props({ pending: 1, queued: 2 })} />);
    await waitFor(() => expect(txt("dtl-cites")).toContain("3 citations, 2 queued"));
    await waitFor(() => expect(txt("dtl-text")).toContain("15 versions"));
    expect(w.calls.refs).toBe(before.refs + 1);
    expect(w.calls.runs).toBe(before.runs);
  });
  it("a gap count that is not known is not shown as 0; stale Coverage counts are not shown at all (T7)", async () => {
    mount({ cov: { open: null, read: { s: "ready", stale: true, list: { gaps: [], total: 9, counts: { open: 9, researching: 8, covered: 7, dismissed: 0 } } } } as any });
    expect(txt("dtl-gaps")).toContain("Gaps not known yet");
    expect(txt("dtl-gaps")).not.toMatch(/researching|covered|\b9\b|\b8\b|\b7\b/);
  });
});

describe("5: reads that fail or never answer: each one only for its own lines", () => {
  // the sessions and the topics are ONE url (coverage): a fault on one of them is seen by both reads, so the cards of both appear
  const OWN: Record<Name, string[]> = { refs: ["sources"], versions: ["versions"], snaps: ["snaps"], runs: ["runs"], sessions: ["topics"], state: ["idea"], idea: ["idea"], hubs: ["topics"], near: [] };
  const FAILS: [string, string][] = [["500", "server"], ["404", "gone"], ["401", "auth"], ["403", "denied"], ["drop", "dropped"], ["garbage", "unreadable"]];
  const CARDS = ["sources", "versions", "snaps", "runs", "topics", "idea"];
  it.each(NAMES.flatMap((n) => FAILS.map(([m, c]) => [n, m, c] as const)).filter(([n, m]) => !(n === "idea" && m === "404")))("%s answers %s (%s): its own card, the others unharmed", async (n, m, cls) => {
    w.refinery = { id: IDEA };
    w.mode[n] = m as any;
    mount();
    await settleAll();
    for (const c of CARDS) {
      if (OWN[n].includes(c)) {
        const card = await screen.findByTestId(`dtl-${c}-failed`);
        expect(card.getAttribute("data-class")).toBe(cls);
        expect(card.textContent).toContain("What happened:");
        expect(card.textContent).toContain("What happens next:");
        expect(card.textContent).toMatch(/Retry/);
      } else expect(has(`dtl-${c}-failed`), `no card for ${c} when only ${n} failed`).toBe(false);
    }
    expect(document.body.textContent).not.toContain(MARK);
    expect(txt("dtl-gaps")).toContain("4 gaps open");
    expect(txt("dtl-pending-changes")).toContain("2 changes");
    if (n !== "refs" && n !== "versions" && n !== "snaps") expect(txt("dtl-text")).toContain("7 words");
  });
  it("401 says what to do, 403 says it is not allowed (and not 'sign in'), 404 says gone, 5xx says nothing changed, a dropped line says dropped (T15)", async () => {
    w.mode.runs = "401"; w.mode.refs = "404"; w.mode.versions = "500"; w.mode.snaps = "drop"; w.mode.state = "403";
    mount();
    await settleAll();
    expect(txt("dtl-runs-failed")).toContain("Sign in again");
    expect(txt("dtl-runs-failed")).toContain("Yes, by signing in again");
    expect(txt("dtl-sources-failed")).toContain("no longer there");
    expect(txt("dtl-versions-failed")).toContain("Nothing was changed");
    expect(txt("dtl-snaps-failed")).toContain("connection to the server dropped");
    expect(txt("dtl-idea-failed")).toContain("not allowed to see it");
    expect(txt("dtl-idea-failed")).not.toMatch(/Sign in|sign-in/);
  });
  it("a read that fails leaves the others' numbers and 'not known' on its own lines: never a zero", async () => {
    w.mode.refs = "500"; w.mode.versions = "500"; w.mode.snaps = "500"; w.mode.runs = "500";
    mount();
    await settleAll();
    expect(txt("dtl-cites")).toMatch(/^Citations not known, 3 queued/);
    expect(txt("dtl-text")).toContain("versions not known, snapshots not known");
    expect(txt("dtl-runs")).toContain("Research runs: not known");
  });
  it("a read that fails AFTER an answer keeps what was known, names the read, and shows no card and no zero", async () => {
    w.records = [{ source: "s1" }];
    mount();
    await waitFor(() => expect(txt("dtl-cites")).toContain("1 citation"));
    w.mode.refs = "500";
    fireEvent.click(screen.getByTestId("dtl-refresh"));
    const note = await screen.findByTestId("dtl-sources-stale");
    expect(note.textContent).toContain("Citations of this document: this could not be read again");
    expect(txt("dtl-cites")).toContain("1 citation, 3 queued");
    expect(has("dtl-sources-failed")).toBe(false);
    w.mode.refs = "ok"; w.records = [{ source: "s1" }, { source: "s2" }];
    fireEvent.click(within(screen.getByTestId("dtl-sources-stale")).getByText("Try again"));
    await waitFor(() => expect(has("dtl-sources-stale")).toBe(false));
    expect(txt("dtl-cites")).toContain("2 citations");
  });
  it("every read has its own stale note, naming it: versions and snapshots are not the same sentence (T4)", async () => {
    mount();
    await settleAll();
    w.mode.versions = "500"; w.mode.snaps = "500"; w.mode.refs = "500"; w.mode.hubs = "500"; w.mode.state = "500";
    fireEvent.click(screen.getByTestId("dtl-refresh"));
    await waitFor(() => expect(has("dtl-versions-stale") && has("dtl-snaps-stale") && has("dtl-sources-stale") && has("dtl-topics-stale")).toBe(true));
    const t = ["versions", "snaps", "sources", "topics"].map((id) => txt(`dtl-${id}-stale`));
    expect(new Set(t).size).toBe(4);
    expect(txt("dtl-topics-stale")).toContain("Topics of this document");
    expect(txt("dtl-versions-stale")).toContain("Versions of this document");
    expect(txt("dtl-snaps-stale")).toContain("Snapshots of this document");
    expect(txt("dtl-text")).toContain("14 versions, 1 snapshot"); // what was known stays
  });
  it("Retry on a failed read asks again, for THAT read only (T9), and the card goes when it answers", async () => {
    w.mode.hubs = "500"; w.refinery = { id: IDEA };
    mount();
    const card = await screen.findByTestId("dtl-topics-failed");
    await settleAll();
    const before = { ...w.calls };
    w.mode.hubs = "ok";
    fireEvent.click(within(card).getByRole("button", { name: /Retry/ }));
    await waitFor(() => expect(has("dtl-topics-failed")).toBe(false));
    expect(w.calls.hubs).toBe(before.hubs + 1);
    expect(w.calls.state).toBe(before.state);
    expect(w.calls.idea).toBe(before.idea);
    expect(w.calls.refs).toBe(before.refs);
  });
  it("podcasts: no read is made and no podcast line is drawn (operator amend 2026-12-22)", async () => {
    addRun();
    mount();
    await settleAll();
    expect(w.seen.filter((u) => /podcast/.test(u))).toEqual([]);
    expect(screen.getByTestId("details").textContent).not.toMatch(/podcast/i);
    expect(document.querySelector("[data-testid=details] a[href='/podcasts']")).toBeNull();
    const src = readFileSync("src/screens/document-editor/DetailsTab.tsx", "utf8").replace(/^\s*\/\/.*$/gm, "");
    expect(src).not.toMatch(/podcast/i);
  });
  it("only routes that exist are read", async () => {
    w.refinery = { id: IDEA };
    mount();
    await settleAll();
    expect([...new Set(w.seen.map((u) => u.split("?")[0]))].sort()).toEqual([
      "/workbench/contract/documents/coverage", "/workbench/contract/ideas/" + IDEA, "/workbench/contract/neighbours", "/workbench/contract/research/runs",
      "/workbench/documents/references", "/workbench/documents/snapshots", "/workbench/documents/state", "/workbench/documents/versions",
    ]);
  });
});

describe("6: the limit gives the request up; nothing holds the connection (D4, D9)", () => {
  it("at the deadline the request is aborted, the card says no answer, and the other lines were on screen the whole time", async () => {
    vi.useFakeTimers();
    w.mode.runs = "hang";
    mount();
    await fakeUntil(() => (screen.queryByTestId("dtl-cites")?.textContent ?? "").includes("2 citations"));
    expect(has("dtl-runs-loading")).toBe(true);
    expect(w.open).toBeGreaterThan(0);
    await tick(DEADLINE_MS - 100);
    expect(has("dtl-runs-loading")).toBe(true);
    expect(w.aborted.runs).toBe(0);
    await tick(200);
    const card = screen.getByTestId("dtl-runs-failed");
    expect(card.getAttribute("data-class")).toBe("noanswer");
    expect(card.textContent).toContain("given up");
    expect(w.aborted.runs).toBeGreaterThan(0);
    expect(w.open).toBe(0);
    expect(txt("dtl-cites")).toContain("2 citations");
  });
  it("eight hanging reads: never more than 3 out at once; a read that waits is NOT blamed; each card comes 12 s after ITS read was sent (G1)", async () => {
    vi.useFakeTimers();
    for (const n of NAMES) w.mode[n] = "hang";
    w.refinery = { id: IDEA };
    mount();
    await tick(50);
    expect(w.open).toBe(3);
    await tick(11_000);
    expect(document.querySelectorAll("[data-testid$=-failed]").length).toBe(0);
    expect(has("dtl-runs-loading")).toBe(true);
    await tick(1_100);
    expect(document.querySelectorAll("[data-testid$=-failed][data-class=noanswer]").length).toBe(3);
    expect(has("dtl-topics-loading") || has("dtl-runs-loading") || has("dtl-idea-loading")).toBe(true);
    await tick(DEADLINE_MS + 200);
    expect(w.maxOpen).toBeLessThanOrEqual(3);
    expect(document.querySelectorAll("[data-testid$=-failed][data-class=noanswer]").length).toBe(6);
    expect(document.querySelector("[data-testid=details] [data-testid$=-loading]")).toBeNull();
  });
  it("a late answer is NOT taken: the request was given up; Retry asks again", async () => {
    vi.useFakeTimers();
    const r = addRun();
    w.mode.runs = "slow"; w.slowMs = DEADLINE_MS + 3000;
    mount();
    await tick(DEADLINE_MS + 200);
    expect(has("dtl-runs-failed")).toBe(true);
    await tick(5000);
    expect(has(`dtl-active-run-${r.id}`)).toBe(false); // the answer that would have come is not shown
    w.mode.runs = "ok";
    fireEvent.click(within(screen.getByTestId("dtl-runs-failed")).getByRole("button", { name: /Retry/ }));
    await fakeUntil(() => has(`dtl-active-run-${r.id}`));
    expect(has("dtl-runs-failed")).toBe(false);
  });
  it("closing the tool aborts every request still out", async () => {
    vi.useFakeTimers();
    for (const n of NAMES) w.mode[n] = "hang";
    const v = mount();
    await tick(50);
    expect(w.open).toBeGreaterThan(0);
    v.unmount();
    expect(w.open).toBe(0);
  });
  it("another document, or another person, aborts what the previous one asked", async () => {
    vi.useFakeTimers();
    for (const n of NAMES) w.mode[n] = "hang";
    const v = mount();
    await tick(50);
    expect(w.open).toBeGreaterThan(0);
    v.rerender(<DetailsTab {...props({ path: "documents/k-a/other.md" })} />);
    expect(Object.values(w.aborted).reduce((a, b) => a + b, 0)).toBeGreaterThan(0);
    for (const n of NAMES) w.mode[n] = "ok";
    v.rerender(<DetailsTab {...props({ path: "documents/k-a/other.md", subject: "bob" })} />);
    await tick(10);
    expect(w.maxOpen).toBeLessThanOrEqual(3);
  });
  it("saving stays possible while the reads hang: never more than 3 out, and a poll never holds more than its own two requests", async () => {
    vi.useFakeTimers();
    for (const n of NAMES) w.mode[n] = "hang";
    mount();
    await tick(2 * DEADLINE_MS + 300);
    expect(w.open).toBeLessThanOrEqual(2);
    let most = 0;
    for (let i = 0; i < 12; i++) { await tick(RUN_POLL_MS / 4); most = Math.max(most, w.open); }
    expect(most).toBeLessThanOrEqual(2);
    expect(w.maxOpen).toBeLessThanOrEqual(3);
  });
  it("however often the person saves while the server hangs, the card is there 12 s after the first read was sent (G2)", async () => {
    vi.useFakeTimers();
    w.mode.sessions = "hang";
    const v = mount({ saveTick: 0 });
    for (let k = 1; k <= 6; k++) { await tick(2500); v.rerender(<DetailsTab {...props({ saveTick: k })} />); }
    await tick(100);
    expect(screen.getByTestId("dtl-topics-failed").getAttribute("data-class")).toBe("noanswer");
  });
});

describe("7: what makes a line wrong on this page, and what refreshes it", () => {
  it("a run started on this page ('Research this'): the runs are read again at once (D2)", async () => {
    const v = mount({ runTick: 0 });
    await settleAll();
    expect(has("dtl-active-none")).toBe(true);
    const n0 = w.calls.runs;
    const r = addRun({ from: "this", question: "Research queued on the selected text" });
    v.rerender(<DetailsTab {...props({ runTick: 1 })} />);
    await screen.findByTestId(`dtl-active-run-${r.id}`);
    expect(w.calls.runs).toBe(n0 + 1);
    expect(has("dtl-active-none")).toBe(false);
  });
  it("gaps sent to research (the researching count moves): the runs are read again", async () => {
    const v = mount({ cov: cov(4, 0, 2) });
    await settleAll();
    const r = addRun({ from: "this" });
    v.rerender(<DetailsTab {...props({ cov: cov(3, 1, 2) })} />);
    await screen.findByTestId(`dtl-active-run-${r.id}`);
  });
  it("a run started elsewhere, with none out: noticed at the next poll while the tool is open (D2)", async () => {
    vi.useFakeTimers();
    mount();
    await fakeUntil(() => has("dtl-active-none"));
    const n0 = w.calls.runs;
    const r = addRun({ from: "this", question: "started in another tab" });
    await tick(RUN_POLL_MS - 500);
    expect(w.calls.runs).toBe(n0);
    await tick(600);
    await fakeUntil(() => has(`dtl-active-run-${r.id}`));
    expect(w.calls.runs).toBe(n0 + 1);
  });
  it("a finished run leaves by itself at the next poll", async () => {
    vi.useFakeTimers();
    const r = addRun();
    mount();
    await fakeUntil(() => has(`dtl-active-run-${r.id}`));
    r.status = "done";
    await tick(RUN_POLL_MS + 100);
    await fakeUntil(() => !has(`dtl-active-run-${r.id}`));
    expect(has("dtl-active-none")).toBe(true);
  });
  it("the poll goes on whatever the last answer was: one failed poll does not stop it (T8)", async () => {
    vi.useFakeTimers();
    mount();
    await fakeUntil(() => has("dtl-active-none"));
    w.mode.runs = "500";
    await tick(RUN_POLL_MS + 100);
    await fakeUntil(() => has("dtl-runs-stale"));
    const r = addRun({ from: "this" });
    w.mode.runs = "ok";
    await tick(RUN_POLL_MS + 100);
    await fakeUntil(() => has(`dtl-active-run-${r.id}`));
    expect(has("dtl-runs-stale")).toBe(false);
  });
  it("a hidden page is not read; closing the tool stops the timer; another document starts from nothing", async () => {
    vi.useFakeTimers();
    addRun();
    const v = mount();
    await fakeUntil(() => !!document.querySelector("[data-testid^=dtl-active-run-]"));
    const n0 = w.calls.runs;
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    await tick(RUN_POLL_MS * 2);
    expect(w.calls.runs).toBe(n0);
    Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
    await tick(RUN_POLL_MS);
    expect(w.calls.runs).toBeGreaterThan(n0);
    const n1 = w.calls.runs;
    v.unmount();
    await tick(RUN_POLL_MS * 5);
    expect(w.calls.runs).toBe(n1);
  });
  it("another document: the old one's runs go and its timer is gone", async () => {
    vi.useFakeTimers();
    const r = addRun();
    const v = mount();
    await fakeUntil(() => has(`dtl-active-run-${r.id}`));
    w.model.m.jobs.length = 0;
    v.rerender(<DetailsTab {...props({ path: "documents/k-a/other.md", getBody: () => "# x", pending: 0, queued: 0 })} />);
    await fakeUntil(() => !has(`dtl-active-run-${r.id}`) && has("dtl-active-none"));
    await tick(10);
    const n0 = w.calls.runs;
    await tick(RUN_POLL_MS * 3);
    expect(w.calls.runs).toBeGreaterThan(n0); // the new document is polled at the app's pace
    expect(w.calls.runs).toBeLessThanOrEqual(n0 + 3);
  });
  it("typing: the words and sections follow the live text at every render (D3), not the text of the first one", async () => {
    let body = TEXT;
    const v = mount({ getBody: () => body });
    expect(txt("dtl-text")).toContain("7 words · 2 sections");
    body = TEXT + "\n## Three\n\nOne two three four five six seven eight nine ten.\n";
    v.rerender(<DetailsTab {...props({ getBody: () => body })} />);
    expect(txt("dtl-text")).toContain("18 words · 3 sections");
  });
  it("a save confirmed (saveTick moves): the citations, versions and snapshots are read again and show the new numbers (D3)", async () => {
    const v = mount({ saveTick: 1 });
    await waitFor(() => expect(txt("dtl-text")).toContain("14 versions"));
    const before = { ...w.calls };
    w.versions = 15; w.snaps = 2; w.records = [...w.records, { source: "s9" }];
    v.rerender(<DetailsTab {...props({ saveTick: 2 })} />);
    await waitFor(() => expect(txt("dtl-text")).toContain("15 versions, 2 snapshots"));
    expect(txt("dtl-cites")).toContain("4 sources");
    expect(w.calls.refs).toBe(before.refs + 1);
    expect(w.calls.versions).toBe(before.versions + 1);
    expect(w.calls.snaps).toBe(before.snaps + 1);
    expect(w.calls.runs).toBe(before.runs);
  });
  it("the topics follow the citations: when the number of sources changes they are read again", async () => {
    const v = mount({ saveTick: 1 });
    await settleAll();
    const n0 = w.calls.hubs;
    w.records = [...w.records, { source: "s9" }];
    w.hubs = [...w.hubs, hub("A brand new topic")];
    v.rerender(<DetailsTab {...props({ saveTick: 2 })} />);
    await waitFor(() => expect(txt("dtl-topics")).toContain("A brand new topic"));
    expect(w.calls.hubs).toBeGreaterThan(n0);
  });
  it("'Read again' reads every one of the reads again, including the runs (T11) and the text (T12)", async () => {
    let body = TEXT;
    mount({ getBody: () => body });
    await settleAll();
    const before = { ...w.calls };
    body = "# Only\n\nTwo words.\n";
    fireEvent.click(screen.getByTestId("dtl-refresh"));
    await settleAll();
    for (const n of ["refs", "versions", "snaps", "runs", "hubs", "state"] as const) expect(w.calls[n], n).toBeGreaterThan(before[n]);
    expect(txt("dtl-text")).toContain("3 words · 1 section");
  });
});

describe("the screen tells the panel what it must hear", () => {
  it("DocEditor passes a save COUNTER (every confirmed save and adopted version, not the first version read) and a research tick (every 'Research this' queued here, after the server answered)", () => {
    const src = readFileSync("src/screens/document-editor/DocEditor.tsx", "utf8");
    expect(src).toContain("saveTick={saves}");
    expect(src).toContain("runTick={runTick}");
    expect(src.match(/setSaves\(\(n\) => n \+ 1\)/g)?.length).toBe(3); // the save, the restore and the merge adopt; the first read of the version at open is not one
    expect(src).toContain("started: ({ cut, repeated }) => { setRunTick((n) => n + 1);"); // after the answer (U12): the text check calls `started` only then
    expect(src.match(/setRunTick\(/g)?.length).toBe(1);
  });
});

describe("8: any wrong shape is the failure card, never a crash (D8)", () => {
  const SHAPES: [Name, unknown, string][] = [
    ["refs", { references: [null] }, "sources"], ["refs", { references: [5] }, "sources"], ["refs", { references: [{ origin: 1, source_id: "s" }] }, "sources"], ["refs", { references: "x" }, "sources"], ["refs", "x", "sources"],
    ["versions", { versions: [null], total: 1 }, "versions"], ["versions", { versions: "x", total: 1 }, "versions"],
    ["snaps", { total: "x" }, "snaps"], ["snaps", { total: -1 }, "snaps"], ["snaps", null, "snaps"],
    ["runs", { runs: [null], counts: {} }, "runs"], ["runs", { runs: [{ id: 1 }], counts: {} }, "runs"], ["runs", { runs: "x" }, "runs"],
    ["state", "x", "idea"], ["state", { path: "x" }, "idea"], ["state", null, "idea"],
    ["hubs", { hubs: "x" }, "topics"],
  ];
  it.each(SHAPES)("%s answers %j: the %s card, the rest of the panel is fine", async (n, body, card) => {
    w.mode[n] = "garbage"; w.garbage[n] = body;
    mount();
    await settleAll();
    expect(screen.getByTestId(`dtl-${card}-failed`).getAttribute("data-class")).toBe("unreadable");
    expect(has("details")).toBe(true);
    expect(txt("dtl-gaps")).toContain("4 gaps open");
  });
  it("a null row among the sessions: the runs list is still shown, and the one sentence is said", async () => {
    const r = addRun({ from: "dialog" });
    w.mode.sessions = "garbage"; w.garbage.sessions = { hubs: [], sessions: [null] };
    mount();
    await screen.findByTestId(`dtl-active-run-${r.id}`);
    await screen.findByTestId("dtl-runs-incomplete");
  });
  it("a null hub or null neighbour is skipped, not a crash", async () => {
    w.hubs = [null as any, hub("Real")]; w.near = [null as any, { id: "content/x", title: "X", distance: 1 }];
    mount();
    await settleAll();
    expect(txt("dtl-topics")).toContain("Real");
  });
  it("an idea answer with a wrong shape is the card, not a crash", async () => {
    w.refinery = { id: IDEA }; w.mode.idea = "garbage"; w.garbage.idea = { id: 5 };
    mount();
    await settleAll();
    expect(screen.getByTestId("dtl-idea-failed").getAttribute("data-class")).toBe("unreadable");
  });
});

describe("versions follow the saves: a counter, the last answer wins, and it recovers (E7)", () => {
  it("every bump of the save counter reads citations, versions, snapshots and the topics again; nothing is read when it does not move", async () => {
    const v = mount({ saveTick: 0 });
    await settleAll();
    const n = { ...w.calls };
    v.rerender(<DetailsTab {...props({ saveTick: 0 })} />);
    await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
    expect(w.calls.versions).toBe(n.versions);
    w.versions = 15;
    v.rerender(<DetailsTab {...props({ saveTick: 1 })} />);
    await waitFor(() => expect(txt("dtl-text")).toContain("15 versions"));
    expect(w.calls.refs).toBe(n.refs + 1); expect(w.calls.snaps).toBe(n.snaps + 1); expect(w.calls.hubs).toBe(n.hubs + 1);
    w.versions = 16;
    v.rerender(<DetailsTab {...props({ saveTick: 2 })} />); // the same text saved again is still a save
    await waitFor(() => expect(txt("dtl-text")).toContain("16 versions"));
  });
  it("the first save is a save even when the screen's own first version read failed (E7a)", async () => {
    w.mode.versions = "500";
    const v = mount({ saveTick: 0 });
    await screen.findByTestId("dtl-versions-failed");
    w.mode.versions = "ok"; w.versions = 15;
    v.rerender(<DetailsTab {...props({ saveTick: 1 })} />);
    await waitFor(() => expect(txt("dtl-text")).toContain("15 versions"));
    expect(has("dtl-versions-failed")).toBe(false);
  });
  it("saves every 2 s against a server that needs 2.5 s: one read at a time and ONE further read after it; when the saves stop the number is the server's (E7b, G2)", async () => {
    vi.useFakeTimers();
    w.mode.versions = "slow"; w.slowMs = 2500; w.versions = 14;
    const v = mount({ saveTick: 0 });
    await tick(3000);
    expect(txt("dtl-text")).toContain("14 versions");
    for (let k = 1; k <= 6; k++) {
      w.versions = 14 + k;
      v.rerender(<DetailsTab {...props({ saveTick: k })} />);
      await tick(2000);
      expect(w.open).toBeLessThanOrEqual(3);
    }
    await tick(8000);
    expect(txt("dtl-text")).toContain("20 versions");
    expect(has("dtl-versions-stale")).toBe(false);
  });
});

describe("one wrong session row costs nothing else", () => {
  it("an unreadable row is left out and counted as 'could not be read'; the topics stay", async () => {
    const base = w.model.coverageSessions;
    w.model.coverageSessions = (...a: any[]) => [null, ...(base as any)(...a)];
    mount();
    await waitFor(() => expect(has("dtl-topics")).toBe(true));
    expect(has("dtl-topics-failed")).toBe(false);
    expect(txt("dtl-topics")).toContain("Workstation hardware");
    await waitFor(() => expect(has("dtl-runs-incomplete")).toBe(true));
    expect(txt("dtl-runs-incomplete")).toContain("Some research runs could not be read.");
  });
});

describe("topics follow the identity of what they are made from, not its number (E4)", () => {
  it("a source swapped for another (same count): the topics are read again at the save and show the new ones", async () => {
    const v = mount({ saveTick: 0 });
    await waitFor(() => expect(txt("dtl-topics")).toContain("Workstation hardware"));
    w.hubs = [hub("Brand new topic"), hub("Local inference performance")];
    v.rerender(<DetailsTab {...props({ saveTick: 1 })} />);
    await waitFor(() => expect(txt("dtl-topics")).toContain("Brand new topic"));
    expect(txt("dtl-topics")).not.toContain("Workstation hardware");
  });
  it("a page or a claim linked (no reference row, the same topics): the nearby topics are read again when what a topic was reached through changed", async () => {
    const v = mount({ saveTick: 0 });
    await waitFor(() => expect(txt("dtl-topics")).toContain("and nearby: Cooling and thermals"));
    const n = w.calls.near;
    w.hubs = w.hubs.map((h: any, i: number) => (i === 0 ? { ...h, links: [{ kind: "claim", id: "c1" }] } : h));
    w.near = [{ id: "content/other", title: "Power delivery", distance: 1 }];
    v.rerender(<DetailsTab {...props({ saveTick: 1 })} />);
    await waitFor(() => expect(txt("dtl-topics")).toContain("and nearby: Power delivery"));
    expect(w.calls.near).toBeGreaterThan(n);
  });
  it("the same topics reached through the same things are not read for their neighbours again", async () => {
    const v = mount({ saveTick: 0 });
    await waitFor(() => expect(txt("dtl-topics")).toContain("and nearby"));
    const n = w.calls.near;
    v.rerender(<DetailsTab {...props({ saveTick: 1 })} />);
    await act(async () => { await new Promise((r) => setTimeout(r, 80)); });
    expect(w.calls.near).toBe(n);
  });
});

describe("opening Details reads each thing once (not again when the Coverage tool's numbers arrive)", () => {
  it("cov arriving after the first render (null -> a number) reads nothing a second time; a later change reads the runs", async () => {
    w.refinery = { id: IDEA };
    const loadingCov: any = { open: null, read: { s: "loading" } };
    const v = mount({ cov: loadingCov });
    await settleAll();
    v.rerender(<DetailsTab {...props({ cov: cov(4, 0, 2) })} />);
    await settleAll();
    await act(async () => { await new Promise((r) => setTimeout(r, 80)); });
    expect(w.calls.runs).toBe(1);
    expect(w.calls.refs).toBe(1); expect(w.calls.versions).toBe(1); expect(w.calls.snaps).toBe(1); expect(w.calls.state).toBe(1); expect(w.calls.idea).toBe(1);
    expect(w.calls.hubs).toBe(1); // the topics and the sessions are ONE read of the coverage route
    v.rerender(<DetailsTab {...props({ cov: cov(3, 1, 2) })} />);
    await waitFor(() => expect(w.calls.runs).toBe(2));
  });
  it("a poll does not turn a card or an answer back into 'Reading...' (no flicker every 20 s)", async () => {
    vi.useFakeTimers();
    w.mode.runs = "500";
    mount();
    await fakeUntil(() => has("dtl-runs-failed"));
    w.mode.runs = "hang";
    await tick(RUN_POLL_MS + 100);
    expect(has("dtl-runs-failed")).toBe(true);
    expect(has("dtl-runs-loading")).toBe(false);
  });
  it("a hanging poll is marked old after its own limit (12 s after it was sent) and goes on being tried (U2)", async () => {
    vi.useFakeTimers();
    const r = addRun({ from: "dialog" });
    mount();
    await fakeUntil(() => has(`dtl-active-run-${r.id}`));
    w.mode.runs = "hang";
    await tick(RUN_POLL_MS + DEADLINE_MS + 200);
    expect(has(`dtl-active-run-${r.id}`)).toBe(true);
    expect(has("dtl-runs-stale")).toBe(true);
    expect(w.open).toBeLessThanOrEqual(2);
  });
  it("ten refreshes asked while a read is out make ONE further read (the 'again' mark)", async () => {
    vi.useFakeTimers();
    w.mode.versions = "slow"; w.slowMs = 3000;
    const v = mount({ saveTick: 0 });
    await tick(100);
    const n0 = w.calls.versions;
    for (let k = 1; k <= 10; k++) v.rerender(<DetailsTab {...props({ saveTick: k })} />);
    await tick(100);
    expect(w.calls.versions).toBe(n0);
    await tick(7000);
    expect(w.calls.versions).toBe(n0 + 1);
  });
  it("one neighbour that never answers is given up 1.5 s after it was sent; the other topics' neighbours are shown (W4)", async () => {
    vi.useFakeTimers();
    w.hubs = [hub("Alpha"), hub("Beta")];
    w.hangSlug = "content/alpha";
    w.near = [{ id: "content/x", title: "Nearby of Beta", distance: 1 }];
    mount();
    await fakeUntil(() => has("dtl-topics"));
    await tick(1_800);
    await fakeUntil(() => (screen.queryByTestId("dtl-topics")?.textContent ?? "").includes("and nearby: Nearby of Beta"));
    expect(w.open).toBeLessThanOrEqual(1);
  });
  it("'Read again' reads the neighbours too (W17)", async () => {
    mount();
    await waitFor(() => expect(txt("dtl-topics")).toContain("and nearby"));
    const n = w.calls.near;
    fireEvent.click(screen.getByTestId("dtl-refresh"));
    await waitFor(() => expect(w.calls.near).toBeGreaterThan(n));
  });
  it("after a Retry on the runs card the focus lands on Status: active, not on another section (W16)", async () => {
    w.mode.runs = "500";
    mount();
    const card = await screen.findByTestId("dtl-runs-failed");
    const btn = within(card).getByRole("button", { name: /Retry/ });
    btn.focus();
    w.mode.runs = "ok";
    fireEvent.click(btn);
    await waitFor(() => expect(has("dtl-runs-failed")).toBe(false));
    await waitFor(() => expect(document.activeElement?.id).toBe("dtl-h-active")); // rw-app-gate-under-load: the focus moves in an effect that runs after the commit waitFor saw: wait for the focus itself
    await act(async () => { await new Promise((r) => setTimeout(r, 200)); });
    expect(document.activeElement?.id).toBe("dtl-h-active");
  });
  it("the neighbours and the idea get an abort too (U4, U5): closing the tool leaves nothing open", async () => {
    vi.useFakeTimers();
    w.refinery = { id: IDEA };
    w.mode.near = "hang"; w.mode.idea = "hang";
    const v = mount();
    await tick(100);
    expect(w.open).toBeGreaterThan(0);
    v.unmount();
    expect(w.open).toBe(0);
    expect(w.aborted.near).toBeGreaterThan(0);
    expect(w.aborted.idea).toBeGreaterThan(0);
  });
});

describe("9: focus stays on something sensible after Retry, Try again and Read again (D7)", () => {
  const inDetails = () => !!document.activeElement && document.activeElement !== document.body && !!document.querySelector("[data-testid=details]")?.contains(document.activeElement);
  it("Retry that works: focus goes to the section heading, not the page", async () => {
    w.mode.snaps = "500";
    mount();
    const card = await screen.findByTestId("dtl-snaps-failed");
    const btn = within(card).getByRole("button", { name: /Retry/ });
    btn.focus();
    w.mode.snaps = "ok";
    fireEvent.click(btn);
    await waitFor(() => expect(has("dtl-snaps-failed")).toBe(false));
    await waitFor(() => expect(document.activeElement?.id).toBe("dtl-h-content")); // rw-app-gate-under-load: the focus moves in an effect that runs after the commit waitFor saw: wait for the focus itself
    await act(async () => { await new Promise((r) => setTimeout(r, 150)); });
    expect(inDetails()).toBe(true);
    expect(document.activeElement?.id).toBe("dtl-h-content");
  });
  it("Retry that fails again: focus stays inside the panel", async () => {
    w.mode.snaps = "500";
    mount();
    const card = await screen.findByTestId("dtl-snaps-failed");
    const btn = within(card).getByRole("button", { name: /Retry/ });
    btn.focus();
    fireEvent.click(btn);
    await act(async () => { await new Promise((r) => setTimeout(r, 150)); });
    await waitFor(() => expect(inDetails()).toBe(true)); // rw-app-gate-under-load: the focus is inside the panel again (it is restored in an effect after the card is redrawn)
    expect(inDetails()).toBe(true);
  });
  it("Try again on an 'as of the last read' note that works: focus goes to the section heading", async () => {
    mount();
    await settleAll();
    w.mode.versions = "500";
    fireEvent.click(screen.getByTestId("dtl-refresh"));
    const note = await screen.findByTestId("dtl-versions-stale");
    const btn = within(note).getByRole("button", { name: /Try again/ });
    btn.focus();
    w.mode.versions = "ok";
    fireEvent.click(btn);
    await waitFor(() => expect(has("dtl-versions-stale")).toBe(false));
    await waitFor(() => expect(inDetails()).toBe(true)); // rw-app-gate-under-load: the focus moves in an effect that runs after the commit waitFor saw: wait for the focus itself
    await act(async () => { await new Promise((r) => setTimeout(r, 150)); });
    expect(inDetails()).toBe(true);
  });
  it("Retry does not take the keyboard from a person who went back to writing during the read (E2, U13)", async () => {
    w.mode.snaps = "500";
    render(<><textarea data-testid="ta" defaultValue="" /><DetailsTab {...props()} /></>);
    const card = await screen.findByTestId("dtl-snaps-failed");
    const btn = within(card).getByRole("button", { name: /Retry/ });
    btn.focus();
    w.mode.snaps = "slow"; w.slowMs = 300;
    fireEvent.click(btn);
    const ta = screen.getByTestId("ta") as HTMLTextAreaElement;
    ta.focus(); // the person clicks back into the text and types while the read is out
    fireEvent.keyDown(ta, { key: "a" });
    await waitFor(() => expect(has("dtl-snaps-failed")).toBe(false), { timeout: 3000 });
    await act(async () => { await new Promise((r) => setTimeout(r, 200)); });
    expect(document.activeElement).toBe(ta);
  });
  it("a click elsewhere on the page during the read (no focusable target) is also the person's: focus is not touched", async () => {
    w.mode.snaps = "500";
    render(<><button data-testid="other">other</button><DetailsTab {...props()} /></>);
    const card = await screen.findByTestId("dtl-snaps-failed");
    const btn = within(card).getByRole("button", { name: /Retry/ });
    btn.focus();
    w.mode.snaps = "slow"; w.slowMs = 300;
    fireEvent.click(btn);
    fireEvent.pointerDown(document.body);
    (document.activeElement as HTMLElement | null)?.blur();
    await waitFor(() => expect(has("dtl-snaps-failed")).toBe(false), { timeout: 3000 });
    await act(async () => { await new Promise((r) => setTimeout(r, 200)); });
    expect(document.activeElement === document.body || document.activeElement === null).toBe(true);
  });
  it("Read again keeps the focus on its own button", async () => {
    mount();
    await settleAll();
    const b = screen.getByTestId("dtl-refresh");
    b.focus();
    fireEvent.click(b);
    await settleAll();
    expect(document.activeElement).toBe(b);
  });
});

describe("10: people, titles, storage", () => {
  it("the state epoch alone (no new key yet): a read answered after the person changed is dropped, not shown", async () => {
    addRun({ question: MARK });
    w.mode.runs = "slow"; w.slowMs = 400;
    mount();
    await idle();
    resetState(); // the shell has noticed a different person; this tab is still mounted
    await act(async () => { await new Promise((r) => setTimeout(r, 700)); });
    expect(document.body.textContent).not.toContain(MARK);
  });
  it("another person starts from nothing", async () => {
    addRun({ question: MARK });
    const v = mount();
    await screen.findByText(new RegExp(MARK));
    w.model.m.jobs.length = 0;
    v.rerender(<DetailsTab {...props({ subject: "bob", getBody: () => "# nothing", pending: 0, queued: 0 })} />);
    await waitFor(() => expect(document.body.textContent).not.toContain(MARK));
  });
  it("a private question and idea title are in the page for their owner but never in the page title or the browser's storage", async () => {
    document.title = "Workbench";
    addRun({ question: MARK });
    w.refinery = { id: IDEA }; w.ideaTitle = MARK + " idea";
    mount({ getBody: () => "# " + MARK });
    await screen.findByTestId("dtl-idea");
    expect(document.body.textContent).toContain(MARK);
    expect(document.title).not.toContain(MARK);
    const store = (s: Storage) => Object.keys(s).map((k) => k + "=" + s.getItem(k)).join("|");
    expect(store(window.localStorage) + store(window.sessionStorage)).not.toContain(MARK);
  });
  it("no native select or datalist, no storage call in the Details source", () => {
    for (const f of ["DetailsTab.tsx", "details-data.ts"]) {
      expect(readFileSync("src/screens/document-editor/" + f, "utf8"), f).not.toMatch(/<select|<datalist|localStorage|sessionStorage|indexedDB/);
    }
  });
  it("no request names a person", async () => {
    mount();
    await settleAll();
    expect(requestLog().map((r) => r.url).join(" ")).not.toMatch(/user|owner|sub=/i);
  });
});

// THE DETAILS BAR, source side: the same table the lab reads from the browser (e2e/details.e2e.mjs, "D1 fidelity bar"), here read from the
// stylesheets where jsdom cannot resolve a layout. Expected values are the canvas v116 artboard's, measured in Chrome on the canvas itself. It sits
// BESIDE the frozen tool-area bar (doc-tools-panel.test.tsx); nothing in that table is touched.
describe("the Details bar: every box and type property of the sections equals the canvas", () => {
  const css = readFileSync("src/screens/document-editor/details-export.css", "utf8");
  const tokens = readFileSync("src/theme/tokens.css", "utf8");
  const decls = (sel: string) => {
    const i = css.indexOf("\n" + sel + " {");
    expect(i, `a rule for ${sel}`).toBeGreaterThanOrEqual(0);
    const body = css.slice(i).match(/\{([^}]*)\}/)![1];
    return Object.fromEntries(body.split(";").map((d) => d.trim()).filter(Boolean).map((d) => [d.slice(0, d.indexOf(":")).trim(), d.slice(d.indexOf(":") + 1).trim()]));
  };
  const BAR: [string, Record<string, string>][] = [
    [".dtl", { display: "flex", "flex-direction": "column", gap: "7px", "--dtl-line": "#ece9e1", "--dtl-run-line": "#a9d3cf" }],
    [".dtl .dtl-sec", { display: "flex", "flex-direction": "column", gap: "7px" }],
    [".dtl .dtl-sec-head", { display: "flex", "align-items": "baseline", gap: "8px", "padding-top": "4px" }],
    [".dtl .dtl-lab", { "font-family": "var(--font-mono)", "font-size": "11px", "font-weight": "400", "letter-spacing": "0.08em", "text-transform": "uppercase", color: "var(--muted)", margin: "0" }],
    [".dtl .dtl-item", { display: "flex", "flex-wrap": "wrap", "align-items": "center", gap: "8px", padding: "8px 10px", border: "1px solid var(--dtl-line)", "border-radius": "8px", background: "var(--panel)" }],
    [".dtl .dtl-link", { flex: "1 1 0%", color: "var(--fg)", "text-decoration": "none" }],
    [".dtl .dtl-a", { "font-weight": "500" }],
    [".dtl .dtl-b", { display: "block" }],
    [".dtl .pill", { "font-size": "10px", padding: "2px 6px" }],
    [".dtl .pill.run", { "border-color": "var(--dtl-run-line)" }],
  ];
  for (const [sel, want] of BAR) {
    it(`${sel} holds ${Object.keys(want).join(", ")}`, () => {
      const d = decls(sel);
      for (const [k, v] of Object.entries(want)) expect(d[k], `${sel} { ${k} }`).toBe(v);
    });
  }
  it("the colours of the canvas are the tokens the sections use (light)", () => {
    const light = tokens.slice(tokens.indexOf(":root {"), tokens.indexOf("}", tokens.indexOf(":root {")));
    for (const [k, v] of Object.entries({ "--panel": "#ffffff", "--muted": "#5b6670", "--fg": "#1d2327", "--accent-soft": "#e3f1f0", "--accent-strong": "#0b5555", "--amber-soft": "#fbf1df", "--amber-line": "#e6c992", "--amber-text": "#6e4100", "--line-strong": "#cfcbc0", "--fg-2": "#3d474f" })) {
      expect(light, k).toContain(`${k}: ${v};`);
    }
  });
  it("the sections set no line-height, font-family (but the heading's mono), letter-spacing or font-size of their own", () => {
    for (const sel of [".dtl", ".dtl .dtl-sec", ".dtl .dtl-sec-head", ".dtl .dtl-item", ".dtl .dtl-link", ".dtl .dtl-a", ".dtl .dtl-b"]) {
      const d = decls(sel);
      for (const k of ["line-height", "font-family", "letter-spacing", "text-transform", "font-size"]) expect(d[k], `${sel} { ${k} }`).toBeUndefined();
    }
  });
  it("R1: 'Read again' sits in the first heading row (above everything that grows), as a text button of the row's own height", () => {
    const src = readFileSync("src/screens/document-editor/DetailsTab.tsx", "utf8");
    expect(src).toMatch(/<Section id="active"[^>]*action=\{<button[^>]*dtl-again/s);
    expect(decls(".dtl .dtl-again")["margin"]).toBe("0 0 0 auto");
    expect(decls(".dtl .dtl-again")["border"]).toBe("0");
  });
  it("the one-line notes (reading, old, incomplete, cut) have no margin of their own: the line sits 7 px under the one above (G8)", () => {
    expect(decls(".dtl .dtl-wait, .dtl .dtl-stale, .dtl .dtl-incomplete, .dtl .dtl-cut")["margin"]).toBe("0");
  });
});
