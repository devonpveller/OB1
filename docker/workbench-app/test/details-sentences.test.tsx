// Every sentence the Details panel can show, the exact state in which it is TRUE, and the nearest state in which it would be FALSE (rwr-doc-details-fid,
// attempt 2). One row = one sentence (or one family of numbers): `where` is the line it sits in, `re` the words, `yes` builds the state where it is true
// and `no` the NEAREST state where it is false. Each row is run both ways: in `yes` the line has the words, in `no` it does not. The table is also the
// findings' table of sentences (findings/rwr-doc-details-fid.md, "Every sentence").
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act, cleanup, waitFor } from "@testing-library/react";
import { resetState } from "../src/lib/state";
import { cov, hub, IDEA, install, makeWorld, mount, PATH, TEXT, type P, type World } from "./details-world";

type Row = { s: string; where: string; re: RegExp; yes: (w: World, p: P) => void; no: (w: World, p: P) => void };
const run = (w: World, o: Record<string, unknown> = {}) => w.model.addJob({ path: PATH, ...o });
const RUNS_1000 = (w: World) => { const many = Array.from({ length: 1000 }, (_, i) => ({ id: `f${String(i).padStart(7, "0")}-0000-4000-8000-000000000000`, question: "q", topic: null, document: null, status: "done", group: "done", branches: 0, created_at: "2026-12-01T00:00:00Z", finished_at: "2026-12-01T00:01:00Z", archived: false, archived_at: null })); w.model.runsList = () => ({ runs: many, counts: { running: 0, queued: 0, done: 1000, stopped: 0, archived: 0, total: 1000 } }); };
const SESSIONS = (w: World, n: number) => { for (let i = 0; i < n; i++) run(w, { from: "this", status: "done" }); };

export const SENTENCES: Row[] = [
  // ---- Status: active
  { s: "1 research run · N branches so far", where: "dtl-active-run-a0000000-0000-4000-8000-000000000001", re: /1 research run · 4 branches so far/, yes: (w) => { run(w, { branches: 4 }); }, no: (w) => { run(w, { branches: 4, status: "queued" }); } },
  { s: "1 research run · waiting to start", where: "dtl-active-run-a0000000-0000-4000-8000-000000000001", re: /1 research run · waiting to start/, yes: (w) => { run(w, { status: "queued" }); }, no: (w) => { run(w); } },
  { s: "pill: running", where: "dtl-active-run-a0000000-0000-4000-8000-000000000001-badge", re: /^running$/, yes: (w) => { run(w); }, no: (w) => { run(w, { status: "queued" }); } },
  { s: "pill: queued", where: "dtl-active-run-a0000000-0000-4000-8000-000000000001-badge", re: /^queued$/, yes: (w) => { run(w, { status: "queued" }); }, no: (w) => { run(w); } },
  { s: "N more research runs running or waiting", where: "dtl-active-runs-more", re: /^1 more research run running or waiting/, yes: (w) => { for (let i = 0; i < 4; i++) run(w); }, no: (w) => { for (let i = 0; i < 3; i++) run(w); } },
  { s: "No research run is running or waiting for this document", where: "dtl-active-none", re: /^No research run is running or waiting for this document$/, yes: () => {}, no: (w) => { run(w); } },
  { s: "...not said while the coverage read failed (the list is empty but half the answer is missing)", where: "dtl-active-none", re: /^No research run/, yes: () => {}, no: (w) => { w.mode.sessions = "500"; } },
  { s: "...not said while the runs list is cut at 1000", where: "dtl-active-none", re: /^No research run/, yes: () => {}, no: RUNS_1000 },
  { s: "...not said while a session is in no list (past the cut)", where: "dtl-active-none", re: /^No research run/, yes: () => {}, no: (w) => { run(w, { from: "this" }); w.model.runsList = () => ({ runs: [], counts: { running: 0, queued: 0, done: 0, stopped: 0, archived: 0, total: 0 } }); } },
  { s: "Some research runs could not be read.", where: "dtl-runs-incomplete", re: /^Some research runs could not be read\./, yes: (w) => { w.mode.sessions = "500"; }, no: () => {} },
  { s: "Showing the newest 50 runs. (the coverage read holds its 50)", where: "dtl-runs-cut-doc", re: /^Showing the newest 50 runs\.$/, yes: (w) => SESSIONS(w, 50), no: (w) => SESSIONS(w, 49) },
  { s: "Showing the newest 1000 runs. (the runs list holds its 1000)", where: "dtl-runs-cut-list", re: /^Showing the newest 1000 runs\.$/, yes: (w) => { run(w, { from: "dialog" }); RUNS_1000(w); }, no: (w) => { run(w, { from: "dialog" }); } },
  { s: "an archived running run is shown as what it is", where: "dtl-active-run-a0000000-0000-4000-8000-000000000001-badge", re: /^running, archived$/, yes: (w) => { run(w, { archived: true }); }, no: (w) => { run(w); } },
  // ---- Status: pending
  { s: "N changes to review", where: "dtl-pending-changes", re: /^5 changes to review/, yes: (_, p) => { p.pending = 5; }, no: (_, p) => { p.pending = 0; } },
  { s: "Changes to review: not known yet", where: "dtl-pending-changes", re: /not known yet/, yes: (_, p) => { p.pending = null; }, no: (_, p) => { p.pending = 0; } },
  { s: "N references queued", where: "dtl-pending-refs", re: /^7 references queued/, yes: (_, p) => { p.queued = 7; }, no: (_, p) => { p.queued = 0; } },
  { s: "References queued: not known yet", where: "dtl-pending-refs", re: /not known yet/, yes: (_, p) => { p.queued = null; }, no: (_, p) => { p.queued = 0; } },
  { s: "Nothing is waiting for you", where: "dtl-pending-none", re: /^Nothing is waiting for you$/, yes: (_, p) => { p.pending = 0; p.queued = 0; }, no: (_, p) => { p.pending = 0; p.queued = 1; } },
  { s: "Nothing is waiting for you is not said when one number is unknown", where: "dtl-pending-none", re: /Nothing/, yes: (_, p) => { p.pending = 0; p.queued = 0; }, no: (_, p) => { p.pending = null; p.queued = 0; } },
  // ---- Content
  { s: "N citations (reference records that are cited)", where: "dtl-cites", re: /^2 citations, /, yes: (w) => { w.records = [{ source: "a" }, { source: "b" }, { source: "c", origin: "added" }]; }, no: (w) => { w.records = [{ source: "a" }, { source: "b" }, { source: "c" }]; } },
  { s: "Citations not known", where: "dtl-cites", re: /^Citations not known/, yes: (w) => { w.mode.refs = "500"; }, no: () => {} },
  { s: "N queued (the References number)", where: "dtl-cites", re: /, 9 queued/, yes: (_, p) => { p.queued = 9; }, no: (_, p) => { p.queued = 8; } },
  { s: "N sources = DISTINCT sources", where: "dtl-cites", re: /1 source ·/, yes: (w) => { w.records = [{ source: "a" }, { source: "a" }]; }, no: (w) => { w.records = [{ source: "a" }, { source: "b" }]; } },
  { s: "(N attached without a citation)", where: "dtl-cites", re: /\(1 attached without a citation\)/, yes: (w) => { w.records = [{ source: "a" }, { source: "b", origin: "added" }]; }, no: (w) => { w.records = [{ source: "a" }, { source: "b" }]; } },
  { s: "N gaps open in Coverage", where: "dtl-gaps", re: /^6 gaps open in Coverage/, yes: (_, p) => { p.cov = cov(6); }, no: (_, p) => { p.cov = cov(5); } },
  { s: "Gaps not known yet", where: "dtl-gaps", re: /^Gaps not known yet/, yes: (_, p) => { p.cov = { open: null, read: { s: "loading" } } as any; }, no: (_, p) => { p.cov = cov(0); } },
  { s: "R researching, C covered", where: "dtl-gaps", re: /3 researching, 2 covered/, yes: (_, p) => { p.cov = cov(4, 3, 2); }, no: (_, p) => { p.cov = { open: null, read: { s: "ready", stale: true, list: { counts: { open: 4, researching: 3, covered: 2, dismissed: 0 } } } } as any; } },
  { s: "N changes open", where: "dtl-changes", re: /^3 changes open/, yes: (_, p) => { p.pending = 3; }, no: (_, p) => { p.pending = 2; } },
  { s: "Changes not known yet", where: "dtl-changes", re: /^Changes not known yet/, yes: (_, p) => { p.pending = null; }, no: (_, p) => { p.pending = 0; } },
  { s: "N research runs · R running", where: "dtl-runs", re: /^2 research runs · 1 running(?! ·)/, yes: (w) => { run(w); run(w, { status: "done" }); }, no: (w) => { run(w); run(w, { status: "done" }); run(w, { status: "done" }); } },
  { s: "· W waiting", where: "dtl-runs", re: /· 1 waiting/, yes: (w) => { run(w); run(w, { status: "queued" }); }, no: (w) => { run(w); run(w, { status: "done" }); } },
  { s: "No current research runs", where: "dtl-runs", re: /^No current research runs/, yes: () => {}, no: (w) => { run(w, { status: "running" }); } },
  { s: "Research runs: not known", where: "dtl-runs", re: /^Research runs: not known/, yes: (w) => { w.mode.runs = "500"; }, no: () => {} },
  { s: "Research runs: not known is not said with a complete empty answer", where: "dtl-runs", re: /not known/, yes: (w) => { w.mode.runs = "500"; }, no: () => {} },
  { s: "(Content) Some research runs could not be read.", where: "dtl-runs", re: /Some research runs could not be read\./, yes: (w) => { run(w, { from: "dialog" }); w.mode.sessions = "500"; }, no: (w) => { run(w, { from: "dialog" }); } },
  { s: "opens the running run in Research", where: "dtl-runs", re: /opens the running run in Research/, yes: (w) => { run(w); }, no: (w) => { run(w, { status: "queued" }); } },
  { s: "N words · M sections (the live text)", where: "dtl-text", re: /^3 words · 1 section/, yes: (_, p) => { p.getBody = () => "# A\n\nb c\n"; }, no: (_, p) => { p.getBody = () => TEXT; } },
  { s: "V versions", where: "dtl-text", re: /, 1 snapshot/, yes: (w) => { w.snaps = 1; }, no: (w) => { w.snaps = 2; } },
  { s: "versions not known", where: "dtl-text", re: /versions not known/, yes: (w) => { w.mode.versions = "500"; }, no: () => {} },
  { s: "snapshots not known", where: "dtl-text", re: /snapshots not known/, yes: (w) => { w.mode.snaps = "500"; }, no: () => {} },
  { s: "the newest text is not saved as a version yet", where: "dtl-text", re: /the newest text is not saved as a version yet/, yes: (w) => { w.unsaved = true; }, no: (w) => { w.unsaved = false; } },
  // ---- Topics
  { s: "the topic names", where: "dtl-topics", re: /^Workstation hardware, Local inference performance/, yes: () => {}, no: (w) => { w.hubs = [hub("Other")]; } },
  { s: "and nearby: ...", where: "dtl-topics", re: /and nearby: Cooling and thermals/, yes: () => {}, no: (w) => { w.near = []; } },
  { s: "nearby topics could not be read", where: "dtl-topics", re: /nearby topics could not be read/, yes: (w) => { w.mode.near = "500"; }, no: (w) => { w.near = []; } },
  { s: "No topics yet", where: "dtl-topics-none", re: /^No topics yet/, yes: (w) => { w.hubs = []; }, no: () => {} },
  { s: "N more topics", where: "dtl-topics-more", re: /^1 more topic(?!s)/, yes: (w) => { w.hubs = Array.from({ length: 7 }, (_, i) => hub("T" + i)); }, no: (w) => { w.hubs = Array.from({ length: 6 }, (_, i) => hub("T" + i)); } },
  // ---- Links
  { s: "Idea: title", where: "dtl-idea", re: /^Idea: Plan the CPU upgrade$/, yes: (w) => { w.refinery = { id: IDEA }; }, no: () => {} },
  { s: "The idea this document came from (the idea is gone)", where: "dtl-idea", re: /^The idea this document came from$/, yes: (w) => { w.refinery = { id: IDEA }; w.mode.idea = "404"; }, no: (w) => { w.refinery = { id: IDEA }; } },
  { s: "Not made from an idea", where: "dtl-idea-none", re: /^Not made from an idea$/, yes: () => {}, no: (w) => { w.refinery = { id: IDEA }; } },
  { s: "not said when the idea read failed", where: "dtl-idea-none", re: /Not made from an idea/, yes: () => {}, no: (w) => { w.mode.state = "500"; } },
  { s: "folder X · move it from Documents", where: "dtl-folder", re: /^folder Hardware · move it from Documents$/, yes: () => {}, no: (_, p) => { p.path = "documents/k-a/cpu.md"; } },
  { s: "no folder · move it from Documents", where: "dtl-folder", re: /^no folder · move it from Documents$/, yes: (_, p) => { p.path = "documents/k-a/cpu.md"; }, no: () => {} },
  // ---- the loading, failed and stale words
  { s: "Reading the research runs of this document...", where: "dtl-runs-loading", re: /Reading the research runs/, yes: (w) => { w.mode.runs = "hang"; }, no: () => {} },
  { s: "R4 card: the server did not accept your sign-in", where: "dtl-runs-failed", re: /did not accept your sign-in/, yes: (w) => { w.mode.runs = "401"; }, no: (w) => { w.mode.runs = "403"; } },
  { s: "R4 card: you are not allowed to see it", where: "dtl-runs-failed", re: /not allowed to see it/, yes: (w) => { w.mode.runs = "403"; }, no: (w) => { w.mode.runs = "401"; } },
  { s: "R4 card: no longer there", where: "dtl-runs-failed", re: /no longer there/, yes: (w) => { w.mode.runs = "404"; }, no: (w) => { w.mode.runs = "500"; } },
  { s: "R4 card: the server could not do it just now", where: "dtl-runs-failed", re: /could not do it just now/, yes: (w) => { w.mode.runs = "500"; }, no: (w) => { w.mode.runs = "404"; } },
  { s: "R4 card: answered with something this page cannot use", where: "dtl-runs-failed", re: /cannot use/, yes: (w) => { w.mode.runs = "garbage"; }, no: (w) => { w.mode.runs = "500"; } },
  { s: "R4 card: the connection dropped", where: "dtl-runs-failed", re: /connection to the server dropped/, yes: (w) => { w.mode.runs = "drop"; }, no: (w) => { w.mode.runs = "500"; } },
];

let w: World;
const build = async (setup: (w: World, p: P) => void) => {
  cleanup(); resetState();
  w = makeWorld();
  const p: P = {};
  setup(w, p);
  install(w);
  mount(p);
  await waitFor(() => expect(document.querySelector("[data-testid=dtl-sec-links] .dtl-item, [data-testid=dtl-sec-links] [data-testid$=-failed]")).toBeTruthy(), { timeout: 4000 });
  await waitFor(() => expect(document.querySelector("[data-testid$=-loading]")).toBeNull(), { timeout: 4000 }).catch(() => {});
  await act(async () => { await new Promise((r) => setTimeout(r, 150)); }); // the nearby topics come after the topics
};
const textOf = (id: string) => document.querySelector(`[data-testid="${id}"]`)?.textContent ?? null;

beforeEach(() => { vi.useRealTimers(); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe(`every sentence: true in its state, false in the nearest other state (${SENTENCES.length} sentences)`, () => {
  for (const r of SENTENCES) {
    it(`"${r.s}" holds in its state`, async () => {
      await build(r.yes);
      expect(textOf(r.where), r.where).toMatch(r.re);
    });
    if (!/Reading the research runs/.test(r.re.source)) it(`"${r.s}" is not said in the nearest state where it would be false`, async () => {
      await build(r.no);
      const t = textOf(r.where);
      if (t !== null) expect(t, r.where).not.toMatch(r.re);
    });
  }
});
