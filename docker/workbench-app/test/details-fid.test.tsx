// The Details tool in the canvas's sections (rwr-doc-details-fid; canvas project/Document.dc.html tool 'det'). One fake back end with a mode per
// read (ok, 4xx, 5xx, dropped, never answers, late), so each read can fail on its own while the others answer.
//   1  sections: Status: active / Status: pending / Content / Topics / Links, at 0, 1, a typical and a large number of rows
//   2  every line is a link to its place and carries only opaque ids
//   3  counts agree with the numbers on the tool list and move with them
//   4  one read failing, never answering, answering late or failing after an answer touches only its own lines
//   5  "active" is read again at the app's pace, only while a run is out and the tool is open
//   6  another person starts from nothing; nothing private reaches the title or the browser's storage
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { render, screen, fireEvent, cleanup, waitFor, within, act } from "@testing-library/react";
import { DetailsTab } from "../src/screens/document-editor/DetailsTab";
import { DEADLINE_MS, RUN_POLL_MS } from "../src/screens/document-editor/details-data";
import { clearRequestLog, requestLog, setFetcher } from "../src/lib/api";
import { resetState } from "../src/lib/state";

const PATH = "documents/k-a/Hardware/cpu.md";
const MARK = "PRIVATE-DETAILS-MARKER-7743";
type Mode = "ok" | "404" | "500" | "401" | "garbage" | "drop" | "hang" | "late";
type Name = "refs" | "versions" | "snaps" | "runs" | "state" | "idea" | "hubs" | "near";
const NAMES: Name[] = ["refs", "versions", "snaps", "runs", "state", "idea", "hubs", "near"];
let mode: Record<Name, Mode>;
let late: { release: () => void; p: Promise<void> };
let data: { holders: any[]; versions: number; snaps: number; unsaved: boolean; runs: any[]; refinery: { id: string } | null; ideaTitle: string; hubs: any[]; near: any[] };
let seen: string[] = [];
let calls: Record<Name, number>;

const RID = (i: number) => `f6100000-0000-4000-8000-${String(i).padStart(12, "0")}`;
const IDEA = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1";
const run = (i: number, o: Record<string, unknown> = {}) => ({ id: RID(i), question: `Question ${i}?`, topic: null, document: PATH, status: "running", group: "running", branches: 2, created_at: new Date(Date.UTC(2026, 11, 1, 0, 0, i)).toISOString(), finished_at: null, archived: false, archived_at: null, ...o });
const hub = (t: string) => ({ centre: { slug: "content/" + t.toLowerCase().replace(/\W+/g, "-"), title: t }, seeds: [], links: [], thin: false, contested: false, sources: 1, why: [] });

const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
async function answer(n: Name, ok: () => unknown): Promise<Response> {
  calls[n]++;
  const m = mode[n];
  if (m === "drop") throw new TypeError("network down");
  if (m === "hang") return new Promise<Response>(() => {});
  if (m === "late") { await late.p; return json(ok()); }
  if (m === "garbage") return json({ nothing: "useful" });
  if (m === "404") return json({ error: "there is no such thing" }, 404);
  if (m === "401") return json({ error: "sign in" }, 401);
  if (m === "500") return json({ error: MARK }, 500);
  return json(ok());
}
function stub() {
  seen = [];
  clearRequestLog();
  setFetcher(async (u) => {
    seen.push(u);
    const p = u.split("?")[0];
    if (p === "/workbench/documents/references") return answer("refs", () => ({ references: data.holders, listed: true }));
    if (p === "/workbench/documents/versions") return answer("versions", () => ({ path: PATH, current_version: data.versions, unsaved_changes: data.unsaved, total: data.versions, versions: [], next: null }));
    if (p === "/workbench/documents/snapshots") return answer("snaps", () => ({ path: PATH, total: data.snaps, snapshots: [] }));
    if (p === "/workbench/contract/research/runs") return answer("runs", () => ({ runs: data.runs, counts: { running: 0, queued: 0, done: 0, stopped: 0, archived: 0, total: data.runs.length } }));
    if (p === "/workbench/documents/state") return answer("state", () => ({ id: "x", path: PATH, listed: true, trashed: false, archived: false, carries_idea: false, refinery: data.refinery ? { ...data.refinery, status: "promoted", archived: false } : null, tags: [] }));
    if (p === `/workbench/contract/ideas/${IDEA}`) return answer("idea", () => ({ id: IDEA, title: data.ideaTitle, status: "promoted", summary: "s", current_revision: 1, created_at: "", updated_at: "", revisions: [], sessions: [] }));
    if (p === "/workbench/contract/documents/coverage") return answer("hubs", () => ({ hubs: data.hubs, sessions: [] }));
    if (p === "/workbench/contract/neighbours") return answer("near", () => ({ nodes: data.near }));
    return json({ error: "no fake" }, 404);
  });
}
const cov = (open = 4, researching = 1, covered = 2): any => ({ open, read: { s: "ready", list: { gaps: [], total: 7, counts: { open, researching, covered, dismissed: 0 } }, stale: false } });
const TEXT = "# One\n\nAlpha beta gamma.\n\n## Two\n\nDelta epsilon.\n";
type P = Partial<React.ComponentProps<typeof DetailsTab>>;
const mount = (p: P = {}) => render(<DetailsTab path={PATH} subject="alice" getBody={() => TEXT} cov={cov()} pending={2} queued={3} go={() => {}} {...p} />);
const txt = (id: string) => screen.getByTestId(id).textContent ?? "";
const has = (id: string) => screen.queryByTestId(id) !== null;
const idle = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
// pure fake timers (no real clock runs behind them): the polls and the deadline are driven by hand, so a slow host cannot add a tick
const tick = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const fakeUntil = async (cond: () => boolean, n = 60) => { for (let i = 0; i < n && !cond(); i++) await tick(5); expect(cond()).toBe(true); };
const settleAll = async () => { await waitFor(() => expect(document.querySelector("[data-testid$=-loading]")).toBeNull()); };

beforeEach(() => {
  cleanup(); resetState();
  window.localStorage.clear(); window.sessionStorage.clear();
  mode = Object.fromEntries(NAMES.map((n) => [n, "ok"])) as Record<Name, Mode>;
  calls = Object.fromEntries(NAMES.map((n) => [n, 0])) as Record<Name, number>;
  let release!: () => void;
  late = { release: () => release(), p: new Promise<void>((r) => { release = r; }) };
  data = {
    holders: [{ origin: "cited", reference_id: "r1", source_id: "s1", title: "A" }, { origin: "cited", reference_id: "r2", source_id: "s2", title: "B" }, { origin: "added", reference_id: "r3", source_id: "s3", title: "C" }],
    versions: 14, snaps: 1, unsaved: false, runs: [], refinery: null, ideaTitle: "Plan the CPU upgrade",
    hubs: [hub("Workstation hardware"), hub("Local inference performance")], near: [{ id: "content/cooling", title: "Cooling and thermals", distance: 1 }],
  };
  stub();
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe("1: the sections, at every size", () => {
  it("5 sections in the canvas's order, each with its heading; nothing running says so (not an empty heading)", async () => {
    mount();
    await settleAll();
    const heads = [...document.querySelectorAll("[data-testid=details] h3")].map((h) => h.textContent);
    expect(heads).toEqual(["Status: active", "Status: pending", "Content", "Topics, from its sources", "Links"]);
    expect(txt("dtl-active-none")).toBe("No research run is running or waiting for this document");
    expect(screen.getByTestId("dtl-sec-active").querySelectorAll("[data-testid^=dtl-active-run-]")).toHaveLength(0);
  });
  it("0 runs: the line speaks about research runs only; there is no podcast line anywhere (no empty heading, no gap, no 'unavailable')", async () => {
    mount();
    await settleAll();
    expect(txt("dtl-active-none")).toBe("No research run is running or waiting for this document");
    expect(has("dtl-active-podcasts")).toBe(false);
    expect(has("dtl-podcasts")).toBe(false);
    expect(document.querySelector("[data-testid=details]")!.textContent).not.toMatch(/podcast|generating|in progress|unavailable/i);
    // Status: active holds exactly its heading and the one line: no empty row where the podcast line was
    expect(screen.getByTestId("dtl-sec-active").children).toHaveLength(2);
    expect(txt("dtl-runs")).toContain("0 research runs · 0 running");
  });
  it("1 run at step ... (no step is known): shown with its running badge, its branches and its question; links to that run only", async () => {
    data.runs = [run(1, { branches: 3 })];
    mount();
    const row = await screen.findByTestId(`dtl-active-run-${RID(1)}`);
    expect(row.textContent).toContain("Research run · 3 branches so far");
    expect(row.textContent).toContain("Question 1? · open the run");
    expect(txt(`dtl-active-run-${RID(1)}-badge`)).toBe("running");
    expect(row.textContent).not.toMatch(/step \d/);
    expect(screen.getByTestId(`dtl-active-run-${RID(1)}-go`).getAttribute("href")).toBe(`/research?run=${RID(1)}`);
    expect(txt("dtl-runs")).toContain("1 research run · 1 running");
    expect(screen.getByTestId("dtl-runs-go").getAttribute("href")).toBe(`/research?run=${RID(1)}`);
  });
  it("a queued run says it waits; a finished, a stopped and an archived run are not 'active'; another document's run is not shown", async () => {
    data.runs = [run(1, { group: "queued", status: "queued", branches: 0 }), run(2, { group: "done", status: "done" }), run(3, { group: "stopped", status: "error" }), run(4, { archived: true }), run(5, { document: "documents/k-a/other.md" }), run(6, { document: null })];
    mount();
    await screen.findByTestId(`dtl-active-run-${RID(1)}`);
    expect(txt(`dtl-active-run-${RID(1)}`)).toContain("waiting to start");
    expect(txt(`dtl-active-run-${RID(1)}-badge`)).toBe("queued");
    expect(screen.getByTestId("dtl-sec-active").querySelectorAll("[data-testid^=dtl-active-run-][data-testid$=-badge]")).toHaveLength(1);
    expect(txt("dtl-runs")).toContain("3 research runs · 1 running"); // the three of THIS document that are not archived
    expect(document.body.textContent).not.toContain(RID(5));
  });
  it.each([[4, 2], [40, 12], [40, 0], [1000, 700]])("%i runs, %i running: the first %i... are listed up to the cap and the rest are counted; the Content line counts all", async (n, out) => {
    data.runs = Array.from({ length: n }, (_, i) => run(i + 1, i < out ? {} : { group: "done", status: "done", finished_at: "2026-12-01T00:00:00Z" }));
    mount();
    await settleAll();
    await waitFor(() => expect(txt("dtl-runs")).toContain(`${n} research runs`));
    expect(txt("dtl-runs")).toContain(`· ${out} running`);
    const listed = screen.getByTestId("dtl-sec-active").querySelectorAll("[data-testid^=dtl-active-run-][data-testid$=-badge]").length;
    expect(listed).toBe(Math.min(out, 3));
    if (out > 3) {
      expect(txt("dtl-active-runs-more")).toContain(`${out - 3} more research run`);
      expect(screen.getByTestId("dtl-active-runs-more-go").getAttribute("href")).toBe("/research");
    } else expect(has("dtl-active-runs-more")).toBe(false);
  });
  it("an enormous question is cut; the page shows no more than the cap", async () => {
    data.runs = [run(1, { question: "Q".repeat(5000) })];
    mount();
    const row = await screen.findByTestId(`dtl-active-run-${RID(1)}`);
    expect((row.textContent ?? "").length).toBeLessThan(300);
  });
  it("Content: citations and sources, gaps, words and versions are the numbers of the reads", async () => {
    mount({ getBody: () => TEXT });
    await waitFor(() => expect(txt("dtl-cites")).toContain("2 citations, 3 queued"));
    expect(txt("dtl-cites")).toContain("3 sources (1 attached without a citation) · opens References");
    expect(txt("dtl-gaps")).toContain("4 gaps open in Coverage");
    expect(txt("dtl-gaps")).toContain("1 researching, 2 covered");
    expect(txt("dtl-changes")).toContain("2 changes open");
    await waitFor(() => expect(txt("dtl-text")).toContain("14 versions, 1 snapshot"));
    expect(txt("dtl-text")).toContain("7 words · 2 sections");
  });
  it("Content: one citation, one gap, one change, one version read as singular", async () => {
    data.holders = [data.holders[0]]; data.versions = 1; data.snaps = 0;
    mount({ cov: cov(1, 0, 0), pending: 1, queued: 1 });
    await waitFor(() => expect(txt("dtl-cites")).toContain("1 citation, 1 queued"));
    expect(txt("dtl-cites")).toContain("1 source ·");
    expect(txt("dtl-gaps")).toContain("1 gap open");
    expect(txt("dtl-changes")).toContain("1 change open");
    await waitFor(() => expect(txt("dtl-text")).toContain("1 version, 0 snapshots"));
  });
  it("unsaved text is said", async () => {
    data.unsaved = true;
    mount();
    await waitFor(() => expect(txt("dtl-text")).toContain("the newest text is not saved as a version yet"));
  });
  it("Status: pending: changes and queued references, with their badges; nothing waiting says so", async () => {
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
  it.each([[0], [1], [2], [6], [80]])("Topics, %i: named up to the cap, the rest counted and sent to the Topics tool", async (n) => {
    data.hubs = Array.from({ length: n }, (_, i) => hub(`Topic number ${i}`));
    mount();
    await settleAll();
    if (n === 0) { expect(txt("dtl-topics-none")).toContain("No topics yet"); return; }
    const a = txt("dtl-topics");
    expect((a.match(/Topic number/g) ?? []).length).toBe(Math.min(n, 6));
    if (n > 6) { expect(txt("dtl-topics-more")).toContain(`${n - 6} more topics`); } else expect(has("dtl-topics-more")).toBe(false);
    expect(txt("dtl-topics")).toContain("and nearby: Cooling and thermals");
    expect(screen.getByTestId("dtl-topics-go").getAttribute("href")).toBe("/library");
  });
  it("a topic that is only an id is never shown as its id; it is counted", async () => {
    data.hubs = [hub("Real topic"), hub("a1000000-0000-4000-8000-000000000001")];
    mount();
    await settleAll();
    expect(txt("dtl-topics")).toContain("Real topic");
    expect(document.body.textContent).not.toContain("a1000000-0000-4000-8000-000000000001");
    expect(txt("dtl-topics-more")).toContain("1 more topic");
  });
  it("Links: the idea and the folder", async () => {
    data.refinery = { id: IDEA };
    mount();
    expect((await screen.findByTestId("dtl-idea")).textContent).toContain("Idea: Plan the CPU upgrade");
    expect(screen.getByTestId("dtl-idea-go").getAttribute("href")).toBe(`/ideas?idea=${IDEA}`);
    expect(txt("dtl-folder")).toContain("Folder Hardware");
    cleanup();
    data.refinery = null;
    mount({ path: PATH });
    expect((await screen.findByTestId("dtl-idea-none")).textContent).toBe("Not made from an idea");
  });
});

describe("2: every line goes to its place", () => {
  it("tool lines are real links to ?tool= and open the tool; places elsewhere are plain in-app addresses with nothing but ids", async () => {
    data.runs = [run(1)];
    data.refinery = { id: IDEA };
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
    expect(hrefs.join(" ")).not.toContain("Hardware"); // no folder name, no title, no path in any address
    expect(hrefs.join(" ")).not.toContain("cpu");
  });
});

describe("3: the counts are the counts on the tool list, and move with them", () => {
  it("the numbers handed in (queued, changes, open gaps) are the numbers shown, and a new number replaces the old at once", async () => {
    const view = mount({ pending: 2, queued: 3, cov: cov(4) });
    expect(txt("dtl-cites")).toContain("3 queued");
    expect(txt("dtl-pending-refs")).toContain("3 references queued");
    expect(txt("dtl-changes")).toContain("2 changes open");
    expect(txt("dtl-gaps")).toContain("4 gaps open");
    view.rerender(<DetailsTab path={PATH} subject="alice" getBody={() => TEXT} cov={cov(0)} pending={5} queued={11} go={() => {}} />);
    expect(txt("dtl-cites")).toContain("11 queued");
    expect(txt("dtl-pending-refs")).toContain("11 references queued");
    expect(txt("dtl-pending-changes")).toContain("5 changes to review");
    expect(txt("dtl-changes")).toContain("5 changes open");
    expect(txt("dtl-gaps")).toContain("0 gaps open");
  });
  it("when queued or changes move, the citations, versions and snapshots are read again (a placed cite or a merge changes them)", async () => {
    const view = mount({ pending: 2, queued: 3 });
    await settleAll();
    const before = { ...calls };
    data.holders = [...data.holders, { origin: "cited", reference_id: "r4", source_id: "s4", title: "D" }];
    data.versions = 15;
    view.rerender(<DetailsTab path={PATH} subject="alice" getBody={() => TEXT} cov={cov()} pending={1} queued={2} go={() => {}} />);
    await waitFor(() => expect(txt("dtl-cites")).toContain("3 citations, 2 queued"));
    await waitFor(() => expect(txt("dtl-text")).toContain("15 versions"));
    expect(calls.refs).toBe(before.refs + 1);
    expect(calls.runs).toBe(before.runs); // what did not move is not read again
  });
  it("a gap count that is not known (the Coverage read is stale) is not shown as 0", async () => {
    mount({ cov: { open: null, read: { s: "ready", stale: true, list: null } } as any });
    expect(txt("dtl-gaps")).toContain("Gaps not known yet");
  });
});

describe("4: reads that fail, never answer or answer late: each one only for its own lines", () => {
  const OWN: Record<Name, string[]> = { refs: ["sources"], versions: ["versions"], snaps: ["snaps"], runs: ["runs"], state: ["idea"], idea: ["idea"], hubs: ["topics"], near: [] };
  const FAILS: [Mode, string][] = [["500", "server"], ["404", "gone"], ["401", "auth"], ["drop", "dropped"], ["garbage", "unreadable"]];
  const CARDS = ["sources", "versions", "snaps", "runs", "topics", "idea"];
  // the idea's own 404 is not a failure: the idea is named without a title (its own case below)
  it.each(NAMES.flatMap((n) => FAILS.map(([m, c]) => [n, m, c] as const)).filter(([n, m]) => !(n === "idea" && m === "404")))("%s answers %s (%s): its own card, the others are fine and unharmed", async (n, m, cls) => {
    data.refinery = { id: IDEA };
    mode[n] = m;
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
    expect(txt("dtl-gaps")).toContain("4 gaps open"); // the numbers that come from the tool list never depend on a read here
    expect(txt("dtl-pending-changes")).toContain("2 changes");
    if (n !== "refs" && n !== "versions" && n !== "snaps") expect(txt("dtl-text")).toContain("7 words");
  });
  it("401 says what to do (sign in again), 404 says it is gone, 5xx and a dropped line say the server could not and nothing changed", async () => {
    mode.runs = "401"; mode.refs = "404"; mode.versions = "500"; mode.snaps = "drop";
    mount();
    await settleAll();
    expect(txt("dtl-runs-failed")).toContain("Sign in again");
    expect(txt("dtl-runs-failed")).toContain("Yes, by signing in again");
    expect(txt("dtl-sources-failed")).toContain("no longer there");
    expect(txt("dtl-versions-failed")).toContain("Nothing was changed");
    expect(txt("dtl-snaps-failed")).toContain("connection to the server dropped");
  });
  it("a read that fails leaves the numbers of the others and 'not known' on its own lines: never a zero", async () => {
    mode.refs = "500"; mode.versions = "500"; mode.snaps = "500"; mode.runs = "500";
    mount();
    await settleAll();
    expect(txt("dtl-cites")).toMatch(/^Citations not known, 3 queued/);
    expect(txt("dtl-text")).toContain("versions not known, snapshots not known");
    expect(txt("dtl-runs")).toContain("Research runs: not known");
    expect(txt("dtl-runs-go") || "").not.toMatch(/\b0\b/);
  });
  it("never answers: loading first, then 'no answer' after the deadline - no spinner for ever - and the other reads are on screen the whole time", async () => {
    vi.useFakeTimers();
    mode.runs = "hang";
    mount();
    await fakeUntil(() => (screen.queryByTestId("dtl-cites")?.textContent ?? "").includes("2 citations"));
    expect(has("dtl-runs-loading")).toBe(true);
    expect(has("dtl-runs-failed")).toBe(false);
    await tick(DEADLINE_MS - 100);
    expect(has("dtl-runs-loading")).toBe(true);
    await tick(200);
    const card = screen.getByTestId("dtl-runs-failed");
    expect(card.getAttribute("data-class")).toBe("noanswer");
    expect(has("dtl-runs-loading")).toBe(false);
    expect(card.textContent).toContain("did not answer in time");
    expect(txt("dtl-cites")).toContain("2 citations");
  });
  it("answers late: after the deadline the card is shown, and when the answer does come it is taken and the card goes", async () => {
    vi.useFakeTimers();
    data.runs = [run(1)];
    mode.runs = "late";
    mount();
    await tick(DEADLINE_MS + 100);
    expect(has("dtl-runs-failed")).toBe(true);
    late.release();
    await fakeUntil(() => has(`dtl-active-run-${RID(1)}`));
    expect(has("dtl-runs-failed")).toBe(false);
  });
  it("a read that fails AFTER an answer keeps what was known, says 'as of the last read', and shows no card and no zero", async () => {
    data.runs = [run(1)];
    mount();
    await screen.findByTestId(`dtl-active-run-${RID(1)}`);
    mode.runs = "500";
    fireEvent.click(screen.getByTestId("dtl-refresh"));
    await screen.findByTestId("dtl-runs-stale");
    expect(has(`dtl-active-run-${RID(1)}`)).toBe(true);
    expect(has("dtl-runs-failed")).toBe(false);
    expect(txt("dtl-runs")).toContain("1 research run · 1 running");
    mode.runs = "ok"; data.runs = [];
    fireEvent.click(within(screen.getByTestId("dtl-runs-stale")).getByText("Try again"));
    await waitFor(() => expect(has("dtl-runs-stale")).toBe(false));
    expect(has(`dtl-active-run-${RID(1)}`)).toBe(false);
  });
  it("Retry on a failed read asks again, and the card goes when it answers", async () => {
    mode.snaps = "500";
    mount();
    const card = await screen.findByTestId("dtl-snaps-failed");
    mode.snaps = "ok";
    fireEvent.click(within(card).getByRole("button", { name: /Retry/ }));
    await waitFor(() => expect(has("dtl-snaps-failed")).toBe(false));
    expect(txt("dtl-text")).toContain("1 snapshot");
    expect(calls.snaps).toBe(2);
  });
  it("the neighbours read failing only costs the 'nearby' words: the topics stay", async () => {
    mode.near = "500";
    mount();
    await settleAll();
    expect(txt("dtl-topics")).toContain("Workstation hardware, Local inference performance");
    expect(txt("dtl-topics")).toContain("nearby topics could not be read");
    expect(has("dtl-topics-failed")).toBe(false);
  });
  it("an idea whose own read says 'not there' is named without a made-up title", async () => {
    data.refinery = { id: IDEA };
    mode.idea = "404";
    mount();
    expect((await screen.findByTestId("dtl-idea")).textContent).toContain("The idea this document came from");
  });
  it("podcasts: the server has no read for them, so none is made and no podcast line is drawn (operator amend 2026-12-22)", async () => {
    data.runs = [run(1)];
    mount();
    await settleAll();
    expect(seen.filter((u) => /podcast/.test(u))).toEqual([]);
    expect(has("dtl-podcasts")).toBe(false);
    expect(has("dtl-active-podcasts")).toBe(false);
    expect(screen.getByTestId("details").textContent).not.toMatch(/podcast/i);
    expect(document.querySelector("[data-testid=details] a[href='/podcasts']")).toBeNull();
    const src = readFileSync("src/screens/document-editor/DetailsTab.tsx", "utf8").replace(/^\s*\/\/.*$/gm, "");
    expect(src).not.toMatch(/podcast/i); // none in the code either (comments aside): a podcast line coming back goes red
  });
  it("the same reads as before and nothing new: only routes that exist", async () => {
    data.refinery = { id: IDEA };
    mount();
    await settleAll();
    const routes = [...new Set(seen.map((u) => u.split("?")[0]))].sort();
    expect(routes).toEqual([
      "/workbench/contract/documents/coverage", "/workbench/contract/ideas/" + IDEA, "/workbench/contract/neighbours", "/workbench/contract/research/runs",
      "/workbench/documents/references", "/workbench/documents/snapshots", "/workbench/documents/state", "/workbench/documents/versions",
    ]);
  });
});

describe("5: what is active is read again at the app's pace, and only while it matters", () => {
  it("with a run out, the runs are read again every RUN_POLL_MS and a finished run leaves the list; with none out, never", async () => {
    vi.useFakeTimers();
    data.runs = [run(1)];
    mount();
    await fakeUntil(() => has(`dtl-active-run-${RID(1)}`));
    const n0 = calls.runs;
    await tick(RUN_POLL_MS - 500);
    expect(calls.runs).toBe(n0);
    data.runs = [run(1, { group: "done", status: "done", finished_at: "2026-12-01T00:00:00Z" })];
    await tick(600);
    await fakeUntil(() => !has(`dtl-active-run-${RID(1)}`));
    expect(calls.runs).toBe(n0 + 1);
    expect(txt("dtl-active-none")).toContain("No research run is running or waiting");
    await tick(RUN_POLL_MS * 3);
    expect(calls.runs).toBe(n0 + 1); // nothing is out: no more reads
  });
  it("nothing is read on a timer when no run is out at the start", async () => {
    vi.useFakeTimers();
    mount();
    await fakeUntil(() => has("dtl-active-none") && has("dtl-idea-none"));
    await tick(10);
    const n0 = { ...calls };
    await tick(RUN_POLL_MS * 10);
    expect(calls).toEqual(n0);
  });
  it("closing the tool (unmount) stops it; a hidden page is not polled", async () => {
    vi.useFakeTimers();
    data.runs = [run(1)];
    const v = mount();
    await fakeUntil(() => has(`dtl-active-run-${RID(1)}`));
    const n0 = calls.runs;
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    await tick(RUN_POLL_MS * 2);
    expect(calls.runs).toBe(n0);
    Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
    await tick(RUN_POLL_MS); // visible again: it reads again (the timer was not stopped, only skipped)
    expect(calls.runs).toBeGreaterThan(n0);
    const n1 = calls.runs;
    v.unmount();
    await tick(RUN_POLL_MS * 5);
    expect(calls.runs).toBe(n1);
  });
  it("another document starts from nothing and the old one's timer is gone", async () => {
    vi.useFakeTimers();
    data.runs = [run(1)];
    const v = mount();
    await fakeUntil(() => has(`dtl-active-run-${RID(1)}`));
    data.runs = [];
    v.rerender(<DetailsTab path="documents/k-a/other.md" subject="alice" getBody={() => "# x"} cov={cov()} pending={0} queued={0} go={() => {}} />);
    await fakeUntil(() => !has(`dtl-active-run-${RID(1)}`) && has("dtl-active-none"));
    await tick(10);
    const n0 = calls.runs;
    await tick(RUN_POLL_MS * 3);
    expect(calls.runs).toBe(n0);
  });
});

describe("6: people, titles and storage", () => {
  it("the state epoch alone (no new key yet): a read answered after the person changed is dropped, not shown", async () => {
    data.runs = [run(1, { question: MARK })];
    mode.runs = "late";
    mount();
    await idle();
    resetState(); // the shell has noticed a different person; this tab is still mounted
    late.release();
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect(document.body.textContent).not.toContain(MARK);
    expect(has(`dtl-active-run-${RID(1)}`)).toBe(false);
  });
  it("another person starts from nothing, and an answer to the first person's read that comes late is dropped", async () => {
    data.runs = [run(1, { question: MARK })];
    mode.runs = "late";
    const v = mount();
    await idle();
    resetState(); // the shell noticed a different person: the epoch moves
    v.rerender(<DetailsTab path={PATH} subject="bob" getBody={() => "# nothing"} cov={cov(1)} pending={0} queued={0} go={() => {}} />);
    mode.runs = "ok"; data.runs = [];
    await act(async () => { late.release(); await Promise.resolve(); });
    await settleAll();
    expect(document.body.textContent).not.toContain(MARK);
    expect(has("dtl-active-none")).toBe(true);
  });
  it("a private question and idea title are in the page for their owner but never in the page title or the browser's storage", async () => {
    document.title = "Workbench";
    data.runs = [run(1, { question: MARK })];
    data.refinery = { id: IDEA }; data.ideaTitle = MARK + " idea";
    mount({ getBody: () => "# " + MARK });
    await screen.findByTestId("dtl-idea");
    expect(document.body.textContent).toContain(MARK);
    expect(document.title).not.toContain(MARK);
    const store = (s: Storage) => Object.keys(s).map((k) => k + "=" + s.getItem(k)).join("|");
    expect(store(window.localStorage) + store(window.sessionStorage)).not.toContain(MARK);
  });
});

describe("the rules every screen keeps", () => {
  it("no native select or datalist, and no storage call, in the Details source", () => {
    const dir = "src/screens/document-editor/";
    for (const f of ["DetailsTab.tsx", "details-data.ts"]) {
      const src = readFileSync(dir + f, "utf8");
      expect(src, f).not.toMatch(/<select|<datalist|localStorage|sessionStorage|indexedDB/);
    }
    expect(readdirSync(dir)).toContain("DetailsTab.tsx");
  });
  it("it asks the server for nothing by a name of a person: no request holds a user field", async () => {
    mount();
    await settleAll();
    expect(requestLog().map((r) => r.url).join(" ")).not.toMatch(/user|owner|sub=/i);
  });
});

// THE DETAILS BAR, source side: the same table the lab reads from the browser (e2e/details.e2e.mjs, "D1 fidelity bar"), here read from the
// stylesheets where jsdom cannot resolve a layout. Expected values are the canvas v116 artboard's (project/Document.dc.html lines 214-228, and the
// .item / .pill / .p-run / .p-open / .lab / .meta rules, lines 36-60), measured in Chrome on the canvas itself. It sits BESIDE the frozen
// tool-area bar (doc-tools-panel.test.tsx); nothing in that table is touched.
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
  it("the colours of the canvas are the tokens the sections use (light): item #ffffff / #ece9e1, muted #5b6670, text #1d2327, pills #e3f1f0 / #0b5555 and #fbf1df / #e6c992 / #6e4100", () => {
    const light = tokens.slice(tokens.indexOf(":root {"), tokens.indexOf("}", tokens.indexOf(":root {")));
    for (const [k, v] of Object.entries({ "--panel": "#ffffff", "--muted": "#5b6670", "--fg": "#1d2327", "--accent-soft": "#e3f1f0", "--accent-strong": "#0b5555", "--amber-soft": "#fbf1df", "--amber-line": "#e6c992", "--amber-text": "#6e4100", "--line-strong": "#cfcbc0", "--fg-2": "#3d474f" })) {
      expect(light, k).toContain(`${k}: ${v};`);
    }
  });
  it("the sections set no line-height, font-family (but the heading's mono), letter-spacing or wrapping of their own: the canvas inherits 1.45 and the sans face", () => {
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
});
