// What's shifting: a random lifecycle walk checked against a small model of who erased each marker (rw-removals-keep-author).
// Each seed is a fixed script of events (a refresh, a card leaving or returning, a late or stale answer, a person switch, a sign-out and back in)
// with random answers from the who-erased-it read (good, 5xx, 400, 408, 429, 401/403/404, a dropped connection, a hang, a 200 with a missing or odd
// field, an answer with no may_lift). After every step the screen must show the author and the Lift right the model says: a known author is kept on
// a passing failure and dropped on 401/403/404, a person change or a card leaving; the right to lift comes only from the latest good answer.
// Adapted from the tester's model (journal/evidence/rw-removals-keep-author/test1/tester-model.test.tsx); the fake is copied from removals-lanes.test.tsx.
import { describe, it, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, within, act } from "@testing-library/react";
import { setFetcher, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { RemovalsScreen } from "../src/screens/removals/Removals";

// a failed assertion must not print 300 cards of DOM (the worker ran out of memory): keep the dump short
process.env.DEBUG_PRINT_LIMIT = "300";
const H = 3600 * 1000;
const iso = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();
const j = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
const AID = (n: number) => `a1000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

let SRC: any[], TRAIL: any[], ACTS: any[], DOCS: any[], IDEAS: any[], DTRAIL: any[];
let calls: { method: string; url: string; body: any }[];
let whoamiSub = "u-alice";
let settingsPuts: any[];
let tombDelayMs = 0; // slows the who-erased-it read, as a loaded host does
let tombHandler: ((id: string) => Promise<Response>) | null = null; // replaces the who-erased-it read (fail, hang, answer late)
let trailFails = false;
let eraseMarker = false; // an erase through the fake leaves a marker (t9) in the trail, as the real server does

// n sources: every 3rd may be erased (needs you), every 4th is alice's own action; n/6 documents; n/10 ideas; extra restored lines;
// every 12th source has a run of cut connections (one Settled card each: ceil(n/12))
function build(n: number, extraTrail = 0) {
  SRC = []; TRAIL = []; ACTS = []; DOCS = []; IDEAS = []; DTRAIL = []; calls = []; settingsPuts = []; whoamiSub = "u-alice";
  for (let i = 0; i < n; i++) {
    const fresh = i < 3; // inside "today" for the strip
    const at = fresh ? iso(60_000 * (i + 1)) : iso((10 + i) * 24 * H);
    SRC.push({ id: "g" + i, title: "Gen source " + i, url: null, lifecycle: i % 2 ? "unlinked" : "suppressed", reason: "r" + i, suppressed_at: at, counts: i % 3 === 0 ? {} : { chunk: 2 }, blocking: i % 3 === 0 ? 0 : 2, erase_allowed: i % 3 === 0 });
    const mine = i % 4 === 0;
    if (mine) ACTS.push({ id: AID(i), kind: "suppress", source_id: "g" + i, tombstone_id: null, created_at: at });
    TRAIL.push({ kind: "suppressed", source_id: "g" + i, tombstone_id: null, state: "current", reason: "r" + i, context: { title: "Gen source " + i, suppressed_by: "cleanup-action:" + (mine ? AID(i) : AID(900000 + i)) }, at, lifecycle: "suppressed", counts_as_evidence: false });
  }
  // an erased source whose marker waits (alice erased it): its card is Settled, never Under way
  if (n > 0) TRAIL.push({ kind: "erased", source_id: "gone", tombstone_id: "t1", state: "erased", reason: "debunked", context: { title: "Gen erased source", url: null }, at: iso(30 * 24 * H), lifecycle: "erased", counts_as_evidence: false });
  for (let i = 0; i < n; i += 12) TRAIL.push({ kind: "severed", source_id: "g" + i, tombstone_id: null, state: "current", reason: null, context: { title: "Gen source " + i, kind: "chunk", ref: "0" }, at: iso((10 + i) * 24 * H), lifecycle: "suppressed", counts_as_evidence: false });
  for (let i = 0; i < extraTrail; i++) TRAIL.push({ kind: "restored", source_id: "old" + i, tombstone_id: null, state: "current", reason: null, context: { from: "suppressed" }, at: iso((i + 1) * H), lifecycle: "active", counts_as_evidence: false });
  const nd = Math.floor(n / 6), ni = Math.floor(n / 10);
  for (let i = 0; i < nd; i++) DOCS.push({ title: "Doc " + i, path: `documents/k-a/${i % 2 ? ".archive" : ".trash"}/d${i}.md`, updated: iso((i + 1) * H), outbound_links: [] });
  for (let i = 0; i < Math.ceil(n / 6); i++) DOCS.push({ title: "Live doc " + i, path: `documents/k-a/live${i}.md`, updated: iso((i + 1) * H), outbound_links: [] }); // never a card
  for (let i = 0; i < ni; i++) IDEAS.push({ id: "i" + i, title: "Idea " + i, status: "archived", updated_at: iso((i + 1) * H), document_path: null });
  return { needs: SRC.filter((s) => s.erase_allowed).length, under: SRC.filter((s) => !s.erase_allowed).length + nd + ni, settled: Math.ceil(n / 12) + (n > 0 ? 1 : 0), mine: SRC.filter((_, i) => i % 4 === 0).length + nd + ni + (n > 0 ? 1 : 0), total: n + nd + ni + Math.ceil(n / 12) + (n > 0 ? 1 : 0) };
}

function stub() {
  setFetcher(async (u, init) => {
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const path = u.split("?")[0];
    calls.push({ method, url: u, body });
    if (path === "/workbench/workspace/whoami") return j({ subject_sub: whoamiSub, actor_sub: whoamiSub, name: "x" });
    if (path === "/workbench/auth/me") return j({ mode: "forward-auth", kind: "user" });
    if (path === "/workbench/settings") return j({ admin: false, settings: [{ key: "library.timeline_span", value: "this_week", version: 1 }] });
    if (path === "/workbench/settings/library.timeline_span" && method === "PUT") { settingsPuts.push(body); return j({ version: 2 }); }
    if (path.startsWith("/workbench/contract/tombstones/") && tombHandler) return tombHandler(path.split("/").pop()!);
    if (path === "/workbench/contract/trail" && trailFails) return j({ error: "boom" }, 500);
    if (path === "/workbench/contract/tombstones/t1") { if (tombDelayMs) await new Promise((r) => setTimeout(r, tombDelayMs)); return j({ id: "t1", lifted_at: null, may_lift: true, erased_by_you: true }); }
    if (path === "/workbench/contract/cleanup/sources") return j({ sources: SRC, total: SRC.length });
    if (path === "/workbench/contract/trail") return j({ entries: TRAIL, leads: [] });
    if (path === "/workbench/contract/cleanup/actions") return j({ actions: ACTS });
    if (path === "/workbench/contract/documents") return j({ documents: DOCS });
    if (path === "/workbench/contract/ideas") return j({ ideas: IDEAS });
    if (path === "/workbench/documents/trail") return j({ lines: DTRAIL, total: DTRAIL.length });
    let m = path.match(/^\/workbench\/sources\/([^/]+)\/restore$/);
    if (m && method === "POST") { SRC = SRC.filter((s) => s.id !== m![1]); return j({ source: { id: m[1] } }); }
    m = path.match(/^\/workbench\/contract\/cleanup\/sources\/([^/]+)\/erase$/);
    if (m && method === "POST") { SRC = SRC.filter((s) => s.id !== m![1]); if (eraseMarker) TRAIL.push({ kind: "erased", source_id: m[1], tombstone_id: "t9", state: "erased", reason: "x", context: { title: "Gen source 0", url: null }, at: iso(60_000), lifecycle: "erased", counts_as_evidence: false }); return j({ tombstone_id: eraseMarker ? "t9" : "t1" }); }
    return j({ error: "not found" }, 404);
  });
}

const LN = ["needs", "under", "settled"] as const;
const goLane = (l: (typeof LN)[number]) => fireEvent.click(screen.getByTestId("lane-" + l));
const laneN = (l: (typeof LN)[number]) => Number(screen.getByTestId("lane-" + l + "-n").textContent);
const cards = () => within(screen.getByTestId("list")).queryAllByTestId(/^row-(source|erased|cut|trashed|archived|idea)$/);
const posts = () => calls.filter((c) => c.method === "POST");

beforeEach(() => { cleanup(); clearRequestLog(); resetState(); build(7); stub(); });
afterEach(() => { vi.restoreAllMocks(); tombDelayMs = 0; tombHandler = null; trailFails = false; eraseMarker = false; vi.useRealTimers(); });

type Out = { k: "ok"; by: boolean; may: boolean | null } | { k: "st"; s: number } | { k: "drop" } | { k: "bad"; v: number } | { k: "hang" } | { k: "defer"; then: Out };
const GONE = [401, 403, 404];
function rng(seed: number) { let s = seed >>> 0; return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

const SEEDS = [1, 2, 3, 4, 5, 6, 7, 8]; // fixed: a failure names its seed and replays
describe("lifecycle walk against a model of the author and the lift right", () => {
  const turn = () => act(async () => { await new Promise((r) => setImmediate(r)); });
  const until = async (c: () => boolean) => { for (let i = 0; i < 600 && !c(); i++) await turn(); };
  const adv = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const addErased = (id: string, n: number) => { TRAIL.push({ kind: "erased", source_id: "gone" + id, tombstone_id: id, state: "erased", reason: "x", context: { title: "Erased " + id, url: null }, at: iso(n * 24 * H), lifecycle: "erased", counts_as_evidence: false }); };
  const title = (id: string) => (id === "t1" ? "Gen erased source" : "Erased " + id);
  const resp = (id: string, o: Out): Promise<Response> => {
    if (o.k === "ok") return Promise.resolve(j(o.may === null ? { id, lifted_at: null, erased_by_you: o.by } : { id, lifted_at: null, may_lift: o.may, erased_by_you: o.by }));
    if (o.k === "st") return Promise.resolve(j({ error: "e" }, o.s));
    if (o.k === "drop") return Promise.reject(new TypeError("Failed to fetch"));
    if (o.k === "bad") return Promise.resolve(o.v === 0 ? j({ id, may_lift: true }) : o.v === 1 ? j({ id, may_lift: true, erased_by_you: "yes" }) : o.v === 2 ? j({ id, may_lift: true, erased_by_you: null }) : j(null));
    return new Promise(() => {});
  };
  type Fk = { by: boolean } | undefined;
  type M = { known: Map<string, Fk>; lift: Map<string, boolean | null> };
  const OKD: Out = { k: "ok", by: true, may: true };
  const finalOf = (pl: Map<string, Out>) => (id: string): Out => { const o = pl.get(id) ?? OKD; return o.k === "defer" ? o.then : o; };
  const settle = (m: M, ids: string[], final: (id: string) => Out) => {
    const nk = new Map<string, Fk>(), nl = new Map<string, boolean | null>();
    for (const id of ids) {
      const o = final(id);
      if (o.k === "ok") { nk.set(id, { by: o.by }); nl.set(id, o.may === null ? false : o.may); }
      else if (o.k === "st" && GONE.includes(o.s)) { /* dropped */ }
      else if (m.known.get(id)) { nk.set(id, m.known.get(id)); nl.set(id, null); }
    }
    m.known = nk; m.lift = nl;
  };
  const completes = (pl: Map<string, Out>, ids: string[], resolved: boolean) => ids.every((id) => { const o = pl.get(id) ?? OKD; return o.k !== "hang" && (o.k !== "defer" || resolved); });
  for (const seed of SEEDS) {
    it("seed " + seed, async () => {
      const R = rng(seed * 7919 + 0);
      const pick = <T,>(a: T[]) => a[Math.floor(R() * a.length)];
      build(24); const IDS = ["x2", "x3", "x4", "x5", "x6"]; for (const id of IDS) addErased(id, 20 + IDS.indexOf(id)); stub();
      const ALL = ["t1", ...IDS];
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const randOut = (allowSlow: boolean): Out => {
        const x = R();
        if (x < 0.35) return { k: "ok", by: R() < 0.5, may: (y => (y < 0.1 ? null : y < 0.6) as any)(R()) };
        if (x < 0.5) return { k: "st", s: pick([500, 502, 503, 429, 400, 408]) };
        if (x < 0.57) return { k: "drop" };
        if (x < 0.64) return { k: "bad", v: Math.floor(R() * 4) };
        if (x < 0.76) return { k: "st", s: pick(GONE) };
        if (!allowSlow) return { k: "ok", by: R() < 0.5, may: true };
        if (x < 0.81) return { k: "hang" };
        return { k: "defer", then: randOut(false) };
      };
      let plan = new Map<string, Out>(); let epoch = 0;
      let pending: { epoch: number; id: string; res: (r: Response) => void; rej: (e: unknown) => void; then: Out }[] = [];
      tombHandler = (id) => {
        const o = plan.get(id) ?? OKD;
        if (o.k === "defer") return new Promise<Response>((res, rej) => { pending.push({ epoch, id, res, rej, then: o.then }); });
        return resp(id, o);
      };
      const release = (p: (typeof pending)[number], o: Out) => { resp(p.id, o).then(p.res, p.rej); };
      let subj = "u-alice"; let trailIds = [...ALL]; const removed: string[] = [];
      const scr = (who: string | null, ready = true) => <RemovalsScreen {...({ route: "removals", params: {} } as any)} subject={who} whoAnswered={ready} />;
      let ms: M[] = [{ known: new Map(), lift: new Map() }];
      const cl = (c: M): M => ({ known: new Map(c.known), lift: new Map(c.lift) });
      const app = (c: M, ids: string[], pl: Map<string, Out>): M => { const x = cl(c); settle(x, ids, finalOf(pl)); return x; };
      const dedupe = (a: M[]): M[] => { const seen = new Set<string>(); return a.filter((c) => { const k = JSON.stringify([[...c.known], [...c.lift]].map((z) => z.sort())); if (seen.has(k)) return false; seen.add(k); return true; }); };
      const log: string[] = [];
      const observe = () => {
        fireEvent.click(screen.getByTestId("scope-all")); goLane("settled");
        const got = new Map<string, string>(); const lifts = new Map<string, string>();
        for (const c of within(screen.getByTestId("list")).queryAllByTestId("row-erased")) {
          const t = within(c).getByTestId("card-title").textContent!;
          got.set(t, within(c).getByTestId("card-meta").textContent!.split("·")[1].trim());
          fireEvent.click(within(c).getByTestId("see-trail"));
          lifts.set(t, ((within(c).queryByTestId("lift") ? "card-lift " : "") + (screen.queryByTestId("pane-lift") ? "pane-lift " : "") + (screen.queryByTestId("lift-not-yours") ? "not-yours" : "")).trim());
        }
        const allN = Number(screen.getByTestId("scope-all-n").textContent);
        const allSum = laneN("needs") + laneN("under") + laneN("settled");
        fireEvent.click(screen.getByTestId("scope-mine"));
        const mineN = Number(screen.getByTestId("scope-mine-n").textContent);
        const mineSum = laneN("needs") + laneN("under") + laneN("settled");
        goLane("settled");
        const mineErased = within(screen.getByTestId("list")).queryAllByTestId("row-erased").map((c) => within(c).getByTestId("card-title").textContent!).sort();
        goLane("needs");
        return { got, lifts, allN, allSum, mineN, mineSum, mineErased };
      };
      const check = (step: string) => {
        const o = observe(); log.push("[tc=" + calls.filter((c) => c.url.includes("/tombstones/")).length + " cands=" + ms.length + "]");
        const J = (x: Map<string, string>) => JSON.stringify([...x].sort());
        let firstErr = "";
        for (const m of ms) {
          const want = new Map<string, string>(), wl = new Map<string, string>(); const wmine: string[] = [];
          for (const id of trailIds) {
            const k = m.known.get(id); want.set(title(id), k === undefined ? "Not known" : k.by ? "You" : "Someone else");
            const l = m.lift.get(id);
            wl.set(title(id), !k ? "" : l === true ? "card-lift pane-lift" : l === false ? "not-yours" : "");
            if (k && k.by) wmine.push(title(id));
          }
          let err = "";
          if (J(o.got) !== J(want)) err = "authors / got " + J(o.got) + " / want " + J(want);
          else if (J(o.lifts) !== J(wl)) err = "lifts / got " + J(o.lifts) + " / want " + J(wl);
          else if (JSON.stringify(o.mineErased) !== JSON.stringify(wmine.sort())) err = "mine erased " + JSON.stringify(o.mineErased) + " vs " + JSON.stringify(wmine);
          if (!err) { firstErr = ""; break; }
          if (!firstErr) firstErr = err;
        }
        if (firstErr) throw new Error(`seed ${seed} after [${step}] ${firstErr} / log: ${log.join(" ; ")}`);
        if (o.allN !== o.allSum || o.mineN !== o.mineSum) throw new Error(`seed ${seed} [${step}] counts ${[o.allN, o.allSum, o.mineN, o.mineSum]}`);
        if (o.allN < o.mineN) throw new Error(`seed ${seed} [${step}] all<mine`);
      };
      let tc0 = 0; const mount = (who: string | null, ready: boolean, rr?: any) => { if (who) whoamiSub = who; tc0 = calls.filter((c) => c.url.includes("/tombstones/")).length;
        plan = new Map(); for (const id of trailIds) plan.set(id, randOut(false));
        if (R() < 0.15) plan.set(pick(trailIds), { k: "hang" });
        epoch++;
        window.history.pushState({}, "", "/removals");
        if (rr) { rr.rerender(scr(who, ready)); return rr; }
        return render(scr(who, ready));
      };
      const afterMount = async (what: string) => {
        await until(() => calls.filter((c) => c.url.includes("/tombstones/")).length >= tc0 + trailIds.length);
        const anyHang = trailIds.some((id) => plan.get(id)?.k === "hang");
        await adv(anyHang ? 4600 : 1500);
        await until(() => screen.queryByTestId("list") !== null && !screen.queryByTestId("loading")); await adv(50);
        const ids = [...trailIds];
        if (anyHang) {
          const nk = new Map<string, Fk>(), nl = new Map<string, boolean | null>();
          for (const id of ids) { if (plan.get(id)?.k === "hang") continue; const o = finalOf(plan)(id); if (o.k === "ok") { nk.set(id, { by: o.by }); nl.set(id, o.may === null ? false : o.may); } }
          ms = [{ known: nk, lift: nl }];
        } else { const f: M = { known: new Map(), lift: new Map() }; settle(f, ids, finalOf(plan)); ms = [f]; }
        log.push(what + JSON.stringify([...plan]));
        check(what);
      };
      let rr: any = mount(subj, true); await afterMount("first");
      let nRef = 0;
      const STEPS = 10;
      for (let step = 0; step < STEPS; step++) {
        const x = R();
        if (x < 0.62) {
          const pre: string[] = [];
          const oldIds = [...trailIds];
          if (R() < 0.25 && trailIds.length > 1) { const id = pick(trailIds.filter((i) => i !== "t1")); trailIds = trailIds.filter((i) => i !== id); removed.push(id); TRAIL = TRAIL.filter((e) => e.tombstone_id !== id); pre.push("leave " + id); }
          if (R() < 0.25 && removed.length) { const id = removed.pop()!; trailIds.push(id); addErased(id, 40); pre.push("return " + id); }
          plan = new Map(); for (const id of [...new Set([...oldIds, ...trailIds])]) plan.set(id, randOut(true));
          epoch++; nRef++;
          fireEvent.click(screen.getByTestId("scope-all")); goLane("under");
          const row = cards().find((c) => c.getAttribute("data-testid") === "row-source" && within(c).queryByTestId("show-again") !== null && /Gen source/.test(c.textContent!));
          if (!row) throw new Error("no more show-again rows");
          fireEvent.click(within(row).getByTestId("show-again"));
          await until(() => posts().length === nRef); if (posts().length !== nRef) throw new Error("HARNESS: post did not happen " + posts().length + " vs " + nRef);
          fireEvent.click(screen.getByTestId("scope-mine"));
          await adv(1500);
          const pl = plan; const ids = [...trailIds];
          const changed = [...oldIds].sort().join() !== [...ids].sort().join();
          const hasDefer = ids.some((id) => pl.get(id)?.k === "defer"), hasHang = ids.some((id) => pl.get(id)?.k === "hang");
          const next: M[] = [];
          for (const c of ms) {
            next.push(completes(pl, ids, false) ? app(c, ids, pl) : c);
            if (changed && completes(pl, oldIds, false)) { let a = app(c, oldIds, pl); if (completes(pl, ids, false)) a = app(a, ids, pl); next.push(a); }
          }
          ms = dedupe(next);
          log.push("R" + nRef + " " + pre.join(",") + JSON.stringify([...pl]));
          check("R" + nRef);
          if (hasDefer && !hasHang && R() < 0.7) {
            const mine = pending.filter((p) => p.epoch === epoch).sort(() => R() - 0.5);
            for (const p of mine) release(p, p.then);
            pending = pending.filter((p) => p.epoch !== epoch);
            await adv(1000);
            ms = dedupe(ms.map((c) => app(c, ids, pl)));
            log.push("D"); check("D");
          }
        } else if (x < 0.77) {
          const stale = pending.filter((p) => p.epoch < epoch);
          for (const p of stale) release(p, { k: "ok", by: R() < 0.5, may: R() < 0.5 });
          pending = pending.filter((p) => p.epoch >= epoch);
          await adv(1000); log.push("S" + stale.length); check("S");
        } else if (x < 0.9) {
          subj = subj === "u-alice" ? "u-bob" : "u-alice";
          rr = mount(subj, true, rr); await afterMount("P->" + subj);
        } else {
          rr.rerender(scr(null, false)); await adv(300);
          rr = mount(subj, true, rr); await afterMount("Q " + subj);
        }
      }
      for (const p of pending.filter((q) => q.epoch < epoch)) release(p, { k: "ok", by: R() < 0.5, may: true });
      pending = pending.filter((q) => q.epoch >= epoch); await adv(2000); check("end");
    }, 60_000);
  }
});
