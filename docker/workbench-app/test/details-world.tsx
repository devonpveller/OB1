// The world the Details tests run in (rwr-doc-details-fid): one fake back end, answering the eight reads from the server model
// (e2e/details-server-model.mjs: derived from the server's own SQL and schemas, pinned by details-server-drift.test.ts), with a mode per read
// (ok, 4xx, 5xx, dropped, never answers, garbage shapes), and it HONOURS the request's abort signal (it counts the requests still open).
import { render } from "@testing-library/react";
import { vi } from "vitest";
import { act, screen } from "@testing-library/react";
import { DetailsTab } from "../src/screens/document-editor/DetailsTab";
import { clearRequestLog, setFetcher } from "../src/lib/api";
import { createServerModel } from "../e2e/details-server-model.mjs";

export const PATH = "documents/k-a/Hardware/cpu.md";
export const OWNER = "u-alice";
export const MARK = "PRIVATE-DETAILS-MARKER-7743";
export const IDEA = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1";
export type Mode = "ok" | "404" | "403" | "500" | "401" | "garbage" | "drop" | "hang" | "slow";
export type Name = "refs" | "versions" | "snaps" | "runs" | "sessions" | "state" | "idea" | "hubs" | "near";
export const NAMES: Name[] = ["refs", "versions", "snaps", "runs", "sessions", "state", "idea", "hubs", "near"];

export type World = ReturnType<typeof makeWorld>;
export function makeWorld() {
  const model = createServerModel();
  const w = {
    model,
    mode: Object.fromEntries(NAMES.map((n) => [n, "ok"])) as Record<Name, Mode>,
    calls: Object.fromEntries(NAMES.map((n) => [n, 0])) as Record<Name, number>,
    aborted: Object.fromEntries(NAMES.map((n) => [n, 0])) as Record<Name, number>,
    open: 0,
    maxOpen: 0, // the most requests of the panel out at once (the gate keeps it at 3)
    seen: [] as string[],
    slowMs: 0,
    records: [{ source: "s1" }, { source: "s2" }, { source: "s3", origin: "added" }] as { source: string; origin?: string }[],
    versions: 14, snaps: 1, unsaved: false, refinery: null as { id: string } | null, refineryOfDoc: null as string | null, ideaTitle: "Plan the CPU upgrade",
    hubs: [] as any[], near: [] as any[],
    garbage: {} as Partial<Record<Name, unknown>>,
    runsLimit: 1000,
    hangSlug: "" as string, // the neighbours of this one topic never answer
    nearFailSlug: "" as string, // the neighbours of this one topic answer 500, the others answer
    ignoreAbort: false, // a fake server (or a proxy) that answers whatever the page did: the app must still not show an answer to a read it gave up
  };
  w.hubs = [hub("Workstation hardware"), hub("Local inference performance")];
  w.near = [{ id: "content/cooling", title: "Cooling and thermals", distance: 1 }];
  return w;
}
export const hub = (t: string) => ({ centre: { slug: "content/" + t.toLowerCase().replace(/\W+/g, "-"), title: t }, seeds: [], links: [], thin: false, contested: false, sources: 1, why: [] });
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });

export function install(w: World) {
  w.seen = [];
  clearRequestLog();
  const answer = (n: Name, init: RequestInit | undefined, ok: () => unknown): Promise<Response> => {
    w.calls[n]++;
    const m = w.mode[n];
    const signal = init?.signal as AbortSignal | undefined;
    if (m === "drop") return Promise.reject(new TypeError("network down"));
    const abortable = (inner: () => Promise<Response>): Promise<Response> => w.ignoreAbort ? inner() : new Promise((res, rej) => {
      w.open++; w.maxOpen = Math.max(w.maxOpen, w.open);
      const done = () => { w.open--; };
      if (signal?.aborted) { done(); w.aborted[n]++; return rej(new DOMException("aborted", "AbortError")); }
      signal?.addEventListener("abort", () => { done(); w.aborted[n]++; rej(new DOMException("aborted", "AbortError")); }, { once: true });
      inner().then((r) => { if (!signal?.aborted) { done(); res(r); } }, (e) => { if (!signal?.aborted) { done(); rej(e); } });
    });
    if (m === "hang") return abortable(() => new Promise<Response>(() => {}));
    if (m === "slow") { const body = ok(); return abortable(() => new Promise<Response>((r) => setTimeout(() => r(json(body)), w.slowMs))); } // the answer is what the server knew when it was ASKED
    if (m === "garbage") return Promise.resolve(json(w.garbage[n] ?? { nothing: "useful" }));
    if (m === "404") return Promise.resolve(json({ error: "there is no such thing" }, 404));
    if (m === "403") return Promise.resolve(json({ error: "forbidden " + MARK }, 403));
    if (m === "401") return Promise.resolve(json({ error: "sign in" }, 401));
    if (m === "500") return Promise.resolve(json({ error: MARK }, 500));
    return Promise.resolve(json(ok()));
  };
  setFetcher(async (u, init) => {
    w.seen.push(u);
    const p = u.split("?")[0];
    if (p === "/workbench/documents/references") return answer("refs", init, () => w.model.referenceRows(w.records));
    if (p === "/workbench/documents/versions") return answer("versions", init, () => ({ path: PATH, current_version: w.versions, unsaved_changes: w.unsaved, total: w.versions, versions: [], next: null }));
    if (p === "/workbench/documents/snapshots") return answer("snaps", init, () => ({ path: PATH, total: w.snaps, snapshots: [] }));
    if (p === "/workbench/contract/research/runs") return answer("runs", init, () => w.model.runsList(OWNER, w.runsLimit));
    if (p === "/workbench/documents/state") return answer("state", init, () => ({ id: "x", path: PATH, listed: true, trashed: false, archived: false, carries_idea: false, refinery: w.refinery ? { ...w.refinery, status: "promoted", archived: false } : null, tags: [] }));
    if (p === `/workbench/contract/ideas/${IDEA}`) return answer("idea", init, () => ({ id: IDEA, title: w.ideaTitle, status: "promoted", summary: "s", current_revision: 1, created_at: "", updated_at: "", revisions: [], sessions: [] }));
    if (p === "/workbench/contract/documents/coverage") {
      // the same URL is the Topics read and the sessions read: the mode of "hubs" breaks the hubs, the mode of "sessions" breaks the sessions (one request cannot do both, so the
      // first of the two modes that is not "ok" answers; a test breaks one at a time)
      const n: Name = w.mode.sessions !== "ok" ? "sessions" : "hubs";
      return answer(n, init, () => ({ path: PATH, computed_at: new Date().toISOString(), hubs: w.hubs, sessions: w.model.coverageSessions(OWNER, PATH, w.refineryOfDoc) }));
    }
    if (p === "/workbench/contract/neighbours") {
      if (w.nearFailSlug && u.includes(encodeURIComponent(w.nearFailSlug))) { w.calls.near++; return json({ error: "no" }, 500); }
      if (w.hangSlug && u.includes(encodeURIComponent(w.hangSlug))) { const save = w.mode.near; w.mode.near = "hang"; try { return answer("near", init, () => ({ nodes: w.near })); } finally { w.mode.near = save; } }
      return answer("near", init, () => ({ nodes: w.near }));
    }
    return json({ error: "no fake" }, 404);
  });
}

export const cov = (open = 4, researching = 1, covered = 2): any => ({ open, read: { s: "ready", list: { gaps: [], total: 7, counts: { open, researching, covered, dismissed: 0 } }, stale: false } });
export const TEXT = "# One\n\nAlpha beta gamma.\n\n## Two\n\nDelta epsilon.\n";
export type P = Partial<React.ComponentProps<typeof DetailsTab>>;
export const props = (p: P = {}): React.ComponentProps<typeof DetailsTab> => ({ path: PATH, subject: "alice", getBody: () => TEXT, cov: cov(), pending: 2, queued: 3, go: () => {}, ...p });
export const mount = (p: P = {}) => render(<DetailsTab {...props(p)} />);
export const txt = (id: string) => screen.getByTestId(id).textContent ?? "";
export const has = (id: string) => screen.queryByTestId(id) !== null;
export const tick = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
export const fakeUntil = async (cond: () => boolean, n = 80) => { for (let i = 0; i < n && !cond(); i++) await tick(5); if (!cond()) throw new Error("condition not reached with fake timers"); };
export const idle = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
