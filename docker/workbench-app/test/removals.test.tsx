// The Removals and trail screen (rwr-removals): each action against the route that already exists and its line in
// the trail with "You" as the actor, erase offered only when nothing depends on it, the typed word, private rows for
// their owner only, a read-only trail, and the two-identity planted-data test.
// a failed assertion must not print the whole page of DOM (a worker ran out of memory under a mutant): keep the dump short
process.env.DEBUG_PRINT_LIMIT = "300";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within } from "@testing-library/react";
import { App } from "../src/App";
import { setFetcher, requestLog, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { isMine, dependsOn } from "../src/screens/removals/removals-data";

type Id = "alice" | "bob";
const NOW = Date.now();
const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString();
const H = 3600 * 1000;
const AID = (n: number) => `a1000000-0000-4000-8000-00000000000${n}`;
const BID = (n: number) => `b2000000-0000-4000-8000-00000000000${n}`;

type Src = { id: string; title: string; url: string | null; lifecycle: "suppressed" | "unlinked"; reason: string; suppressed_at: string; counts: Record<string, number>; blocking: number; erase_allowed: boolean };
type Ev = { kind: string; source_id: string; tombstone_id: string | null; state: string; reason: string | null; context: Record<string, unknown>; at: string; lifecycle: string; counts_as_evidence: false };
type Act = { id: string; kind: string; source_id: string | null; tombstone_id: string | null; created_at: string };
type Doc = { title: string; path: string; updated: string; outbound_links: unknown[] };

// shared world (the library is shared); per-identity worlds hold the private rows
let SRC: Src[], TRAIL: Ev[], TOMB: Record<string, { erased_by: Id; lifted: boolean }>;
let ACTS: Record<Id, Act[]>, DOCS: Record<Id, Doc[]>, IDEAS: Record<Id, any[]>, DTRAIL: Record<Id, any[]>;
let who: Id;
let calls: { method: string; url: string; body: any }[];
let failNext: Record<string, number> = {};
const failAlways = new Set<string>(); // a read that fails every time it is asked (the shell may ask first)
let seq = 0;

const ev = (kind: string, source_id: string, over: Partial<Ev> = {}): Ev => ({ kind, source_id, tombstone_id: null, state: "current", reason: null, context: {}, at: iso(H), lifecycle: "suppressed", counts_as_evidence: false, ...over });

function world() {
  seq = 0; calls = []; failNext = {};
  SRC = [
    { id: "s1", title: "Hidden source one", url: "https://example.org/one", lifecycle: "suppressed", reason: "misattributed quote", suppressed_at: iso(5 * H), counts: { claim_edge: 2, chunk: 3, document_link: 1 }, blocking: 3, erase_allowed: false },
    { id: "s2", title: "Cut loose source two", url: "https://example.org/two", lifecycle: "unlinked", reason: "duplicate of another", suppressed_at: iso(4 * H), counts: {}, blocking: 0, erase_allowed: true },
    { id: "s3", title: "Held by private work", url: null, lifecycle: "suppressed", reason: "old", suppressed_at: iso(3 * H), counts: { reference_record: 4 }, blocking: 4, erase_allowed: false },
  ];
  TRAIL = [
    ev("suppressed", "s1", { reason: "misattributed quote", context: { title: "Hidden source one", suppressed_by: "cleanup-action:" + AID(1) }, at: iso(5 * H) }),
    ev("suppressed", "s2", { reason: "duplicate of another", context: { title: "Cut loose source two", suppressed_by: "cleanup-action:" + BID(1) }, at: iso(4 * H) }),
    ev("suppressed", "s3", { reason: "old", context: { title: "Held by private work", suppressed_by: "cleanup-action:" + BID(2) }, at: iso(3 * H) }),
    ev("severed", "s2", { context: { kind: "chunk", ref: "0", claims: 0, pages: 0 }, at: iso(3.5 * H) }),
    ev("severed", "s2", { context: { kind: "chunk", ref: "1", claims: 0, pages: 0 }, at: iso(3.5 * H) }),
    // an erased source whose marker waits: alice erased it
    ev("erased", "gone1", { tombstone_id: "t1", state: "erased", reason: "debunked", context: { title: "Erased shared source", url: "https://example.org/gone", eraser_kind: "user" }, lifecycle: "erased", at: iso(24 * H) }),
  ];
  TOMB = { t1: { erased_by: "alice", lifted: false } };
  ACTS = { alice: [{ id: AID(1), kind: "suppress", source_id: "s1", tombstone_id: null, created_at: iso(5 * H) }, { id: AID(2), kind: "erase", source_id: "gone1", tombstone_id: "t1", created_at: iso(24 * H) }], bob: [{ id: BID(1), kind: "suppress", source_id: "s2", tombstone_id: null, created_at: iso(4 * H) }] };
  DOCS = {
    alice: [
      { title: "ALPHA live plan", path: "documents/k-a/plan.md", updated: iso(H), outbound_links: [] },
      { title: "ALPHA trashed memo", path: "documents/k-a/.trash/memo.md", updated: iso(2 * H), outbound_links: [] },
      { title: "ALPHA archived notes", path: "documents/k-a/.archive/notes.md", updated: iso(3 * H), outbound_links: [] },
    ],
    bob: [{ title: "BRAVO trashed draft", path: "documents/k-b/.trash/draft.md", updated: iso(H), outbound_links: [] }],
  };
  IDEAS = {
    alice: [{ id: "i1", title: "ALPHA parked idea", status: "archived", updated_at: iso(6 * H), document_path: "documents/k-a/idea.md" }, { id: "i2", title: "ALPHA live idea", status: "engaged", updated_at: iso(H), document_path: null }],
    bob: [{ id: "i9", title: "BRAVO archived idea", status: "archived", updated_at: iso(H), document_path: null }],
  };
  DTRAIL = { alice: [{ id: "l1", kind: "delete_forever", path: "documents/k-a/.trash/ALPHA-old.md", actor_sub: "u-alice", trashed_at: iso(40 * H), created_at: iso(30 * H) }, { id: "l2", kind: "nightly_expired", path: "documents/k-a/.trash/ALPHA-expired.md", actor_sub: "system:nightly", trashed_at: iso(900 * H), created_at: iso(20 * H) }], bob: [{ id: "l9", kind: "delete_forever", path: "documents/k-b/.trash/BRAVO-gone.md", actor_sub: "u-bob", trashed_at: iso(H), created_at: iso(H) }] };
}

const j = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
const mineKey = () => (who === "alice" ? AID : BID);
function record(kind: string, source_id: string | null, tombstone_id: string | null) {
  const id = mineKey()(5 + ++seq);
  ACTS[who].push({ id, kind, source_id, tombstone_id, created_at: new Date().toISOString() });
  return id;
}
function stub() {
  setFetcher(async (u, init) => {
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const path = u.split("?")[0];
    calls.push({ method, url: u, body });
    const key = method + " " + path;
    if (failAlways.has(key)) return j({ error: "down" }, 500);
    if (failNext[key]) { const st = failNext[key]; delete failNext[key]; return j({ error: "SECRET-ALPHA-server-text for u-alice" }, st); }
    if (path === "/workbench/workspace/whoami") return j({ subject_sub: "u-" + who, actor_sub: "u-" + who, name: who });
    if (path === "/workbench/auth/me") return j({ mode: "forward-auth", kind: "user" });
    if (path === "/workbench/settings") return j({ admin: false, settings: [] });
    if (path === "/workbench/contract/cleanup/sources" && method === "GET") return j({ sources: SRC, total: SRC.length });
    if (path === "/workbench/contract/trail") return j({ entries: [...TRAIL].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)), leads: [] });
    if (path === "/workbench/contract/cleanup/actions") return j({ actions: [...ACTS[who]].reverse() });
    if (path === "/workbench/contract/documents") return j({ documents: DOCS[who] });
    if (path === "/workbench/contract/ideas") return j({ ideas: IDEAS[who] });
    if (path === "/workbench/documents/trail") return j({ lines: DTRAIL[who], total: DTRAIL[who].length });
    let m = path.match(/^\/workbench\/contract\/tombstones\/([^/]+)$/);
    if (m && method === "GET") { const t = TOMB[m[1]]; return t ? j({ id: m[1], lifted_at: t.lifted ? iso(0) : null, may_lift: t.erased_by === who, erased_by_you: t.erased_by === who }) : j({ error: "no tombstone" }, 404); }
    m = path.match(/^\/workbench\/sources\/([^/]+)\/restore$/);
    if (m && method === "POST") {
      const s = SRC.find((x) => x.id === m![1]); if (!s) return j({ error: "not found" }, 404);
      SRC = SRC.filter((x) => x !== s);
      const aid = record("restore", s.id, null);
      // REAL (repositories/sources.ts:330-333): restore clears retraction_committed_at / unlinked_at, so the derived 'suppressed'
      // line (contracts/repo/knowledge.ts:468-473) is gone; and (sources.ts:340-342) the 'restored' line's detail is
      // { from, to, reason, door } with NO title.
      TRAIL = TRAIL.filter((e) => !(e.kind === "suppressed" && e.source_id === s.id));
      TRAIL.push(ev("restored", s.id, { state: "current", context: { from: s.lifecycle, to: "active", reason: s.reason, door: "POST /workbench/sources/:id/restore" }, lifecycle: "active", at: new Date().toISOString() }));
      return j({ source: { id: s.id }, transition: { from: s.lifecycle, to: "active" }, aid });
    }
    m = path.match(/^\/workbench\/contract\/cleanup\/sources\/([^/]+)\/erase$/);
    if (m && method === "POST") {
      const s = SRC.find((x) => x.id === m![1]);
      if (!s || !s.erase_allowed) return j({ error: "erase refused" }, s ? 409 : 404);
      SRC = SRC.filter((x) => x !== s);
      const tid = "t" + (10 + ++seq); TOMB[tid] = { erased_by: who, lifted: false };
      record("erase", s.id, tid);
      TRAIL.push(ev("erased", s.id, { tombstone_id: tid, state: "erased", reason: body.reason_type, context: { title: s.title, url: s.url, eraser_kind: "user" }, lifecycle: "erased", at: new Date().toISOString() }));
      return j({ tombstone_id: tid, reason_type: body.reason_type });
    }
    m = path.match(/^\/workbench\/contract\/cleanup\/tombstones\/([^/]+)\/lift$/);
    if (m && method === "POST") {
      const t = TOMB[m[1]]; if (!t) return j({ error: "no" }, 404);
      if (t.erased_by !== who) return j({ error: "only the eraser" }, 403);
      t.lifted = true; record("lift", null, m[1]);
      // REAL (contracts/repo/lifecycle.ts:36-41 trail() inserts no tombstone_id column; :343 puts the id in detail only)
      TRAIL.push(ev("lifted", "gone1", { tombstone_id: null, context: { tombstone_id: m[1], note: null }, lifecycle: "erased", at: new Date().toISOString() }));
      return j({ tombstone_id: m[1] });
    }
    if (path === "/workbench/documents/restore" && method === "POST") {
      const d = DOCS[who].find((x) => x.path === body.path); if (!d) return j({ error: "no such document" }, 404);
      // REAL (documents/repo.ts:241-245 restoreDocument writes a 'restored' line to documents/trail; trail.ts:8 TrailKind)
      d.path = d.path.replace("/.trash/", "/").replace("/.archive/", "/");
      DTRAIL[who].unshift({ id: "lr" + ++seq, kind: "restored", path: d.path, actor_sub: "u-" + who, trashed_at: null, created_at: new Date().toISOString() });
      return j({ restored: d.path });
    }
    if (path === "/workbench/documents/unarchive" && method === "POST") {
      const d = DOCS[who].find((x) => x.path === body.path); if (!d) return j({ error: "no such document" }, 404);
      // REAL: the unarchive door writes an 'unarchived' line (documents/trail.ts:8)
      d.path = d.path.replace("/.archive/", "/");
      DTRAIL[who].unshift({ id: "lu" + ++seq, kind: "unarchived", path: d.path, actor_sub: "u-" + who, trashed_at: null, created_at: new Date().toISOString() });
      return j({ unarchived: d.path, refinery: { refinery_id: null, archived: false } });
    }
    // REAL (contracts/routes/idea_archive.ts:3,36-38; ideas/repo.ts reopenIdea): by the idea's id, for the caller's own ideas only.
    // Another user's idea is 404 exactly like a missing one; an idea that is not archived is 409; 200 {idea_id, status: <the state it
    // was archived from>, archived: false}. Needs no document.
    m = path.match(/^\/workbench\/ideas\/([^/]+)\/reopen$/);
    if (m && method === "POST") {
      const i = IDEAS[who].find((x) => x.id === m![1]); if (!i) return j({ error: "no such idea" }, 404);
      if (i.status !== "archived") return j({ error: "not archived" }, 409);
      // REAL (rw-idea-reopen-trail, ideas/repo.ts reopenIdea -> documents/trail.ts writeReopened): one owner-scoped line, kind 'reopened',
      // no path and no idea text; the same line is written by documents/refinery.ts reopenRefinery. A refused reopen (404, 409) writes none.
      i.status = "engaged";
      DTRAIL[who].unshift({ id: "lo" + ++seq, kind: "reopened", path: null, idea_id: i.id, actor_sub: "u-" + who, trashed_at: null, created_at: new Date().toISOString() });
      return j({ idea_id: i.id, status: "engaged", archived: false });
    }
    if (path === "/workbench/documents/delete-forever" && method === "POST") {
      if (body.confirm !== true) return j({ error: "confirm" }, 400);
      const d = DOCS[who].find((x) => x.path === body.path && x.path.includes("/.trash/")); if (!d) return j({ error: "no such document" }, 404);
      DOCS[who] = DOCS[who].filter((x) => x !== d);
      DTRAIL[who].unshift({ id: "l" + ++seq + "x", kind: "delete_forever", path: d.path, actor_sub: "u-" + who, trashed_at: iso(H), created_at: new Date().toISOString() });
      return j({ deleted: d.path });
    }
    return j({ error: "not found" }, 404);
  });
}


// ---- the lane-and-card screen (rwr-shift-lanes): helpers
const LANES = ["needs", "under", "settled"] as const;
const list = () => screen.getByTestId("list");
const goLane = (l: (typeof LANES)[number]) => fireEvent.click(screen.getByTestId("lane-" + l));
const cardsNow = () => within(list()).queryAllByTestId(/^row-(source|erased|cut|trashed|archived|idea)$/);
const titleOf = (c: HTMLElement) => c.querySelector("[data-testid=card-title]")!.textContent!;
const kindOf = (c: HTMLElement) => c.getAttribute("data-testid")!.slice(4);
// every card the current scope and filters show, lane by lane
const everyCard = () => { const out: { lane: string; kind: string; title: string }[] = []; for (const l of LANES) { goLane(l); for (const c of cardsNow()) out.push({ lane: l, kind: kindOf(c), title: titleOf(c) }); } return out; };
const titles = (...kinds: string[]) => everyCard().filter((c) => kinds.includes(c.kind)).map((c) => c.title).sort();
// the card with this title, in whichever lane holds it (the lane stays on it)
const card = (title: string): HTMLElement => {
  for (const l of LANES) { goLane(l); const c = cardsNow().find((x) => titleOf(x) === title); if (c) return c; }
  throw new Error("no card titled " + title);
};
const see = (title: string) => { fireEvent.click(within(card(title)).getByTestId("see-trail")); return screen.getByTestId("pane"); };
const open = async (id: Id = "alice", scope: "all" | "mine" = "all") => {
  who = id;
  window.history.pushState({}, "", "/removals");
  render(<App />);
  await waitFor(() => expect(screen.getByTestId("removals")).toBeTruthy());
  await waitFor(() => expect(screen.queryByTestId("loading")).toBeNull());
  // an erased card reads its tombstone (who erased it, may you lift it) after the list shows
  await waitFor(() => { goLane("settled"); expect(within(list()).queryAllByTestId("row-erased").every((c) => !/Not known/.test(c.textContent!))).toBe(true); });
  if (scope === "all") fireEvent.click(screen.getByTestId("scope-all"));
  goLane("needs");
};
const openLog = async () => {
  fireEvent.click(screen.getByTestId("open-log"));
  await waitFor(() => expect(screen.getByTestId("trail-tab")).toBeTruthy());
};
const lines = () => within(screen.getByTestId("trail-tab")).queryAllByTestId("trail-line").map((l) => l.textContent!);
const typeWord = (w: string) => fireEvent.change(screen.getByTestId("typed-input"), { target: { value: w } });
const posts = () => calls.filter((c) => c.method === "POST");

beforeEach(() => { failAlways.clear(); cleanup(); clearRequestLog(); resetState(); world(); stub(); document.documentElement.removeAttribute("data-theme"); });
afterEach(() => { vi.restoreAllMocks(); });

describe("the lanes list everything shifted, with by / why / depended on it / getting it back", () => {
  it("alice: sources by stage, erased markers, cut connections, trash, archive, archived ideas (Whole library)", async () => {
    await open();
    expect(titles("source")).toEqual(["Cut loose source two", "Held by private work", "Hidden source one"]);
    const s1 = card("Hidden source one"), s2 = card("Cut loose source two");
    expect(s1.getAttribute("data-stage")).toBe("hidden"); expect(s2.getAttribute("data-stage")).toBe("cut");
    const pane = see("Hidden source one");
    await waitFor(() => expect(within(pane).getByTestId("by").textContent).toBe("You"));
    expect(within(pane).getByTestId("why").textContent).toBe("misattributed quote");
    expect(within(pane).getByTestId("depended").textContent).toMatch(/2 claims, 3 text pieces/);
    const p2 = see("Cut loose source two");
    expect(within(p2).getByTestId("by").textContent).toBe("Someone else"); // bob's: never named
    expect(within(p2).getByTestId("depended").textContent).toMatch(/Nothing depends on it/);
    expect(titles("erased")).toEqual(["Erased shared source"]);
    expect(within(see("Erased shared source")).getByTestId("by").textContent).toBe("You"); // from the tombstone read: erased_by_you
    expect(titles("trashed")).toEqual(["ALPHA trashed memo"]);
    expect(titles("archived")).toEqual(["ALPHA archived notes"]);
    expect(titles("idea")).toEqual(["ALPHA parked idea"]);
    expect(titles("cut")).toEqual(["2 connections (a text piece) cut from Cut loose source two"]);
  });
  it("counts of dependence kinds a person can own are never shown: the card says only that something holds it", async () => {
    await open();
    const p1 = see("Hidden source one");
    expect(p1.textContent).toMatch(/something in private work still holds it/);
    expect(p1.textContent).not.toMatch(/document link|1 document/i);
    expect(card("Hidden source one").textContent).toMatch(/something in private work still holds it/);
    const p3 = see("Held by private work");
    expect(p3.textContent).toMatch(/something in private work still holds it/);
    expect(p3.textContent).not.toMatch(/\b4\b/);
    expect(dependsOn({ reference_record: 9, chunk: 1 })).toEqual({ shared: ["1 text pieces"], private: true });
  });
  it("every empty lane says so", async () => {
    SRC = []; TRAIL = []; ACTS.alice = []; DOCS.alice = []; IDEAS.alice = []; DTRAIL.alice = [];
    await open();
    for (const l of LANES) { goLane(l); expect(screen.getByTestId("no-cards").textContent).toBe("Nothing is in this lane."); expect(screen.getByTestId("lane-" + l + "-n").textContent).toBe("0"); }
    expect(screen.getByTestId("pane-empty")).toBeTruthy();
  });
  it("a read that fails says so (FailureCard, Try again); the other lists still show", async () => {
    failAlways.add("GET /workbench/contract/ideas");
    await open();
    const f = await screen.findByTestId("failed-ideas");
    expect(f.textContent).toMatch(/What happened/); expect(f.textContent).toMatch(/Can you fix it\?/); expect(f.textContent).toMatch(/What happens next/);
    expect(titles("trashed")).toEqual(["ALPHA trashed memo"]);
    failAlways.clear();
    fireEvent.click(within(f).getByText("Try again"));
    await waitFor(() => expect(titles("idea")).toEqual(["ALPHA parked idea"]));
    expect(screen.queryByTestId("failed-ideas")).toBeNull();
  });
});

describe("each action calls the existing route and shows up in the log with the caller as the actor (acceptance 1)", () => {
  it("Show it again (source): POST sources/:id/restore, then a 'Shown again ... You' line", async () => {
    await open();
    fireEvent.click(within(card("Hidden source one")).getByTestId("show-again"));
    await waitFor(() => expect(titles("source")).toEqual(["Cut loose source two", "Held by private work"]));
    expect(posts().map((c) => c.url)).toEqual(["/workbench/sources/s1/restore"]);
    await openLog();
    const l = lines().find((x) => /Shown again \(it had been hidden\)/.test(x))!;
    expect(l).toBeTruthy(); expect(l).toMatch(/You/); expect(l).toMatch(/misattributed quote/); expect(l).not.toMatch(/Hidden source one/);
    expect(lines().some((x) => /Hidden: Hidden source one/.test(x))).toBe(false);
  });
  it("Erase for good: POST cleanup/sources/:id/erase with the chosen reason, then an 'Erased for good ... You' line", async () => {
    await open();
    fireEvent.click(within(card("Cut loose source two")).getByTestId("erase"));
    fireEvent.click(screen.getByTestId("erase-reason-credibility"));
    typeWord("ERASE");
    fireEvent.click(screen.getByTestId("typed-ok"));
    await waitFor(() => expect(titles("source")).toEqual(["Held by private work", "Hidden source one"]));
    const post = posts()[0];
    expect(post.url).toBe("/workbench/contract/cleanup/sources/s2/erase"); expect(post.body).toEqual({ reason_type: "credibility" });
    await openLog();
    const l = lines().find((x) => /Erased for good: Cut loose source two/.test(x))!;
    expect(l).toMatch(/You/); expect(l).toMatch(/Reason: credibility/);
  });
  it("Lift the marker: POST cleanup/tombstones/:id/lift, the card leaves, and a 'Marker lifted ... You' line appears", async () => {
    await open();
    fireEvent.click(within(card("Erased shared source")).getByTestId("lift"));
    await waitFor(() => expect(screen.getByTestId("lost-stays").textContent).toMatch(/does not bring it back/));
    fireEvent.click(screen.getByTestId("lift-ok"));
    await waitFor(() => expect(titles("erased")).toEqual([]));
    expect(posts()[0].url).toBe("/workbench/contract/cleanup/tombstones/t1/lift");
    await openLog();
    await waitFor(() => expect(lines().find((x) => /Marker lifted/.test(x))).toMatch(/You/));
  });
  it("Show it again for a trashed document, an archived document and an archived idea call their routes", async () => {
    await open();
    fireEvent.click(within(card("ALPHA trashed memo")).getByTestId("show-again"));
    await waitFor(() => expect(titles("trashed")).toEqual([]));
    fireEvent.click(within(card("ALPHA archived notes")).getByTestId("show-again"));
    await waitFor(() => expect(titles("archived")).toEqual([]));
    fireEvent.click(within(card("ALPHA parked idea")).getByTestId("show-again"));
    await waitFor(() => expect(titles("idea")).toEqual([]));
    expect(posts().map((c) => c.url)).toEqual(["/workbench/documents/restore", "/workbench/documents/unarchive", "/workbench/ideas/i1/reopen"]);
  });
  it("Delete forever (a trashed document): typed word, POST documents/delete-forever with confirm, then a 'Deleted forever ... You' line", async () => {
    await open();
    fireEvent.click(within(card("ALPHA trashed memo")).getByTestId("delete-forever"));
    await waitFor(() => expect(screen.getByTestId("lost-stays").textContent).toMatch(/What is lost/));
    typeWord("delete");
    await waitFor(() => expect((screen.getByTestId("typed-ok") as HTMLButtonElement).disabled).toBe(true));
    typeWord("DELETE");
    fireEvent.click(screen.getByTestId("typed-ok"));
    await waitFor(() => expect(titles("trashed")).toEqual([]));
    expect(posts()[0].url).toBe("/workbench/documents/delete-forever"); expect(posts()[0].body).toEqual({ path: "documents/k-a/.trash/memo.md", confirm: true });
    await openLog();
    const l = lines().find((x) => /Deleted forever: memo/.test(x))!;
    expect(l).toBeTruthy(); expect(l).toMatch(/You/);
  });
  it("the same actions work from the trail pane, not only from the card", async () => {
    await open();
    let pane = see("Cut loose source two");
    fireEvent.click(within(pane).getByTestId("pane-erase"));
    typeWord("ERASE"); fireEvent.click(screen.getByTestId("typed-ok"));
    await waitFor(() => expect(posts()[0].url).toBe("/workbench/contract/cleanup/sources/s2/erase"));
    pane = see("Hidden source one");
    fireEvent.click(within(pane).getByTestId("pane-show-again"));
    await waitFor(() => expect(posts().map((c) => c.url)).toContain("/workbench/sources/s1/restore"));
    pane = see("ALPHA trashed memo");
    fireEvent.click(within(pane).getByTestId("pane-delete-forever"));
    typeWord("DELETE"); fireEvent.click(screen.getByTestId("typed-ok"));
    await waitFor(() => expect(posts().map((c) => c.url)).toContain("/workbench/documents/delete-forever"));
    pane = see("Erased shared source");
    fireEvent.click(within(pane).getByTestId("pane-lift")); fireEvent.click(screen.getByTestId("lift-ok"));
    await waitFor(() => expect(posts().map((c) => c.url)).toContain("/workbench/contract/cleanup/tombstones/t1/lift"));
  });
});

describe("erase is offered only when nothing depends on the item, and needs the exact word (acceptance 2, 3)", () => {
  it("a blocked source has no Erase button, and says what keeps it", async () => {
    await open();
    for (const t of ["Hidden source one", "Held by private work"]) {
      expect(within(card(t)).queryByTestId("erase")).toBeNull();
      const pane = see(t);
      expect(within(pane).getByTestId("erase-blocked").textContent).toMatch(/Erase for good is not offered.*Erasing is not possible yet/);
      expect(within(pane).queryByTestId("pane-erase")).toBeNull();
    }
    expect(within(see("Hidden source one")).getByTestId("depended").textContent).toMatch(/2 claims/);
    expect(calls.some((c) => /erase/.test(c.url))).toBe(false);
  });
  it("the unblocked source offers Erase for good, with what is lost and what stays", async () => {
    await open();
    fireEvent.click(within(card("Cut loose source two")).getByTestId("erase"));
    const t = screen.getByTestId("lost-stays").textContent!;
    expect(t).toMatch(/What is lost/); expect(t).toMatch(/What stays/); expect(t).toMatch(/marker/i);
  });
  it("the button works only for the exact word ERASE", async () => {
    await open();
    fireEvent.click(within(card("Cut loose source two")).getByTestId("erase"));
    const ok = () => (screen.getByTestId("typed-ok") as HTMLButtonElement).disabled;
    await waitFor(() => expect(ok()).toBe(true));
    for (const w of ["erase", "Erase", "ERAS", "ERASEE", "ERASE it", "E R A S E", ""]) { typeWord(w); expect(ok(), w).toBe(true); }
    fireEvent.submit(screen.getByTestId("typed-confirm"));
    expect(posts()).toHaveLength(0);
    typeWord("ERASE"); expect(ok()).toBe(false);
  });
  it("cancel leaves everything as it was and sends nothing", async () => {
    await open();
    fireEvent.click(within(card("Cut loose source two")).getByTestId("erase"));
    fireEvent.click(screen.getByTestId("typed-cancel"));
    expect(screen.queryByTestId("erase-panel")).toBeNull();
    expect(posts()).toHaveLength(0);
  });
  it("a server that refuses the erase (it changed meanwhile) leaves the card and says nothing was changed", async () => {
    await open();
    SRC[1].erase_allowed = false; // the world changed after the list was read
    fireEvent.click(within(card("Cut loose source two")).getByTestId("erase"));
    typeWord("ERASE"); fireEvent.click(screen.getByTestId("typed-ok"));
    await waitFor(() => expect(screen.getAllByTestId("row-error")[0].textContent).toMatch(/no longer possible.*Nothing was changed/));
    expect(titles("source")).toContain("Cut loose source two");
  });
});

describe("a marker is lifted only by the one who erased it (or an administrator)", () => {
  it("bob sees no Lift button on alice's marker, only why", async () => {
    await open("bob");
    expect(within(card("Erased shared source")).queryByTestId("lift")).toBeNull();
    const pane = see("Erased shared source");
    await waitFor(() => expect(within(pane).getByTestId("lift-not-yours")).toBeTruthy());
    expect(within(pane).getByTestId("by").textContent).toBe("Someone else");
  });
  it("a lift the server refuses shows a plain sentence", async () => {
    await open();
    failNext["POST /workbench/contract/cleanup/tombstones/t1/lift"] = 403;
    fireEvent.click(within(card("Erased shared source")).getByTestId("lift")); fireEvent.click(screen.getByTestId("lift-ok"));
    await waitFor(() => expect(screen.getAllByTestId("row-error")[0].textContent).toMatch(/Only the person who erased this/));
  });
});

describe("the full log is read only (acceptance 4)", () => {
  it("has no action and no form control beyond the When radios and Close, and sends nothing but GETs", async () => {
    await open();
    clearRequestLog(); calls.length = 0;
    await openLog();
    const dlg = screen.getByTestId("log-dialog");
    expect(within(dlg).queryAllByRole("button").map((b) => b.getAttribute("data-testid"))).toEqual(["log-close"]);
    expect(within(dlg).queryAllByRole("radio").map((b) => b.getAttribute("data-testid"))).toEqual(["log-when-any", "log-when-w", "log-when-m"]);
    expect([...dlg.querySelectorAll("textarea, select, input, [contenteditable], form")]).toHaveLength(0);
    expect(calls.every((c) => c.method === "GET")).toBe(true);
    expect(dlg.textContent).toMatch(/Append-only: entries are never edited or deleted/);
  });
  it("lists newest first, source lines and document lines, with an entry count and a When filter", async () => {
    await open();
    await openLog();
    expect(lines().length).toBeGreaterThanOrEqual(8);
    expect(screen.getByTestId("log-count").textContent).toBe(`${lines().length} entries`);
    const times = within(screen.getByTestId("trail-tab")).getAllByTestId("trail-line").map((l) => l.querySelector(".meta")!.textContent!);
    expect([...times].sort().reverse()).toEqual(times);
    expect(lines().find((l) => /Removed after 30 days/.test(l))).toMatch(/The nightly clean-up/);
    fireEvent.click(screen.getByTestId("log-when-w"));
    await waitFor(() => expect(Number(screen.getByTestId("log-count").textContent!.split(" ")[0])).toBeLessThan(times.length + 1));
    fireEvent.click(screen.getByTestId("log-when-any"));
    expect(lines().length).toBe(times.length);
  });
  it("names only You, Someone else, the nightly clean-up or an administrator: never a subject or name", async () => {
    await open();
    await openLog();
    const t = screen.getByTestId("trail-tab").textContent!;
    expect(t).not.toMatch(/u-alice|u-bob|cleanup-action/);
    const who = within(screen.getByTestId("trail-tab")).getAllByTestId("trail-line").map((l) => l.getAttribute("data-who"));
    expect(new Set(who)).toEqual(new Set(["You", "Someone else", "The nightly clean-up"]));
  });
  it("the fallback line for an action with no shared trail line uses readable words, never the raw kind", async () => {
    ACTS.alice.push({ id: AID(7), kind: "lift", source_id: null, tombstone_id: "t77", created_at: iso(H) }, { id: AID(8), kind: "mystery", source_id: null, tombstone_id: null, created_at: iso(2 * H) });
    await open();
    await openLog();
    await waitFor(() => expect(lines().some((l) => /You lifted a marker/.test(l))).toBe(true));
    await waitFor(() => expect(lines().some((l) => /An action of yours/.test(l))).toBe(true));
    expect(lines().some((l) => /Action recorded in your log|\blift\b|\bmystery\b/.test(l))).toBe(false);
  });
});

describe("private rows show only to their owner, and user B never sees user A's data (acceptance 3)", () => {
  const everything = () => document.body.textContent ?? "";
  it("bob's lanes hold bob's rows only, in either scope: none of alice's documents, ideas or document trail", async () => {
    await open("bob", "mine");
    for (const scope of ["scope-mine", "scope-all"]) {
      fireEvent.click(screen.getByTestId(scope));
      expect(titles("trashed")).toEqual(["BRAVO trashed draft"]);
      expect(titles("archived")).toEqual([]);
      expect(titles("idea")).toEqual(["BRAVO archived idea"]);
      expect(everything()).not.toMatch(/ALPHA/);
    }
    await openLog();
    expect(everything()).not.toMatch(/ALPHA/);
    await waitFor(() => expect(lines().filter((l) => /BRAVO-gone/.test(l))).toHaveLength(1));
    expect(everything()).not.toMatch(/u-alice/);
  });
  it("alice's lanes never hold bob's rows", async () => {
    await open("alice");
    await openLog();
    expect(everything()).not.toMatch(/BRAVO|u-bob/);
  });
  it("a refusal for another user's row reads exactly like a missing row, and never echoes the server's words", async () => {
    await open("bob");
    const refuse = async () => {
      failNext["POST /workbench/documents/restore"] = 404;
      fireEvent.click(within(card("BRAVO trashed draft")).getByTestId("show-again"));
      await waitFor(() => expect(screen.getAllByTestId("row-error").length).toBeGreaterThan(0));
      const text = screen.getAllByTestId("row-error")[0].textContent!;
      cleanup(); world(); stub();
      await open("bob");
      return text;
    };
    const a = await refuse(), b = await refuse();
    expect(a).toBe(b);
    expect(a).toBe("That is not there any more, so nothing was changed.");
    expect(a).not.toMatch(/SECRET|u-alice|ALPHA/);
  });
  it("another person's erased marker can be seen as shared knowledge but the actor is only 'Someone else', and no private count shows", async () => {
    await open("bob");
    expect(everything()).not.toMatch(/\b4 references|document_link/);
    expect(everything()).not.toMatch(/cleanup-action:/);
  });
  it("a planted private title reaches no request URL, no storage, no document title and no console call", async () => {
    const log = vi.spyOn(console, "log"), err = vi.spyOn(console, "error"), warn = vi.spyOn(console, "warn");
    await open("alice");
    see("ALPHA trashed memo"); see("ALPHA parked idea");
    await openLog();
    await waitFor(() => expect(requestLog().every((r) => !/ALPHA/.test(r.url))).toBe(true));
    expect(calls.every((c) => !/ALPHA/.test(c.url))).toBe(true);
    expect(window.location.href + window.location.search + document.title).not.toMatch(/ALPHA|memo|parked/);
    expect(window.localStorage.length + window.sessionStorage.length).toBe(0);
    expect(document.cookie).toBe("");
    expect(log).not.toHaveBeenCalled(); expect(err).not.toHaveBeenCalled(); expect(warn).not.toHaveBeenCalled();
  });
  it("the source holds no storage, cookie, cache, console, raw fetch, search box, select or datalist", async () => {
    const { readFileSync, readdirSync } = await import("node:fs");
    for (const f of readdirSync("src/screens/removals")) {
      const s = readFileSync("src/screens/removals/" + f, "utf8").split(/\r?\n/).filter((l) => !/^\s*\/\//.test(l)).join(" ");
      expect(s, f).not.toMatch(/localStorage|sessionStorage|indexedDB|document\.cookie|caches\.|console\.|fetch\(|XMLHttpRequest|sendBeacon/);
      expect(s, f).not.toMatch(/type="search"|role="search"|type="text"|<select|<datalist|role="listbox"/);
    }
  });
  it("every read is a GET and every action a POST to a /workbench/ route the lifecycle items own; nothing names a person in a URL", async () => {
    await open("alice");
    fireEvent.click(within(card("Hidden source one")).getByTestId("show-again"));
    await waitFor(() => expect(titles("source")).not.toContain("Hidden source one"));
    const ps = requestLog().filter((r) => r.method === "POST").map((r) => r.url);
    expect(ps.every((u) => /^\/workbench\/(sources\/[^/]+\/restore|contract\/cleanup\/(sources\/[^/]+\/erase|tombstones\/[^/]+\/lift)|documents\/(restore|unarchive|delete-forever)|ideas\/[^/]+\/reopen)$/.test(u))).toBe(true);
    expect(requestLog().some((r) => /alice|bob|u-|subject|owner/i.test(r.url))).toBe(false);
  });
});

describe("who did it is answered from the caller's own action log", () => {
  it("isMine: a suppression by one of my action refs, a lift by tombstone, a sever by source and time; never a stranger's", () => {
    const mine = [{ id: AID(1), kind: "suppress", sourceId: "s1", tombstoneId: null, at: iso(5 * H) }, { id: AID(2), kind: "lift", sourceId: null, tombstoneId: "t1", at: iso(H) }, { id: AID(3), kind: "sever", sourceId: "s2", tombstoneId: null, at: iso(3.5 * H) }];
    const e = (kind: string, over: object = {}) => ({ kind, sourceId: "s1", tombstoneId: null, state: "current", reason: "", context: {}, at: iso(5 * H), ...over });
    expect(isMine(e("suppressed", { context: { suppressed_by: "cleanup-action:" + AID(1) } }), mine)).toBe(true);
    expect(isMine(e("suppressed", { context: { suppressed_by: "cleanup-action:" + BID(1) } }), mine)).toBe(false);
    expect(isMine(e("lifted", { tombstoneId: "t1", sourceId: "x" }), mine)).toBe(true);
    expect(isMine(e("severed", { sourceId: "s2", at: iso(3.5 * H) }), mine)).toBe(true);
    expect(isMine(e("severed", { sourceId: "s2", at: iso(10 * H) }), mine)).toBe(false);
    expect(isMine(e("suppressed", { context: { suppressed_by: "operator" } }), mine)).toBe(false);
    expect(isMine(e("suppressed"), [])).toBe(false);
  });
});

describe("fix round 1 (tester t-removals, attempt 1): the screen against the real route shapes", () => {
  it("F1 (T1): a lift whose real trail line has tombstone_id NULL still leaves the erased card and reads You", async () => {
    await open();
    fireEvent.click(within(card("Erased shared source")).getByTestId("lift"));
    fireEvent.click(screen.getByTestId("lift-ok"));
    await waitFor(() => expect(titles("erased")).toEqual([]));
    await openLog();
    await waitFor(() => expect(lines().find((x) => /Marker lifted/.test(x))).toMatch(/You/));
    expect(TRAIL.find((e) => e.kind === "lifted")!.tombstone_id).toBeNull(); // the fake is the real shape
  });
  it("F1: isMine matches a lifted line by the id in its detail; another person's tombstone id does not match", () => {
    const mine = [{ id: AID(2), kind: "lift", sourceId: null, tombstoneId: "t1", at: iso(H) }];
    const line = (tid: string) => ({ kind: "lifted", sourceId: "gone1", tombstoneId: null, state: "current", reason: "", context: { tombstone_id: tid, note: null }, at: iso(H) });
    expect(isMine(line("t1"), mine)).toBe(true);
    expect(isMine(line("t9"), mine)).toBe(false);
  });
  it("F2 (T3): a document put back from the trash or the archive reads as put back, never 'Removed'", async () => {
    await open();
    fireEvent.click(within(card("ALPHA trashed memo")).getByTestId("show-again"));
    await waitFor(() => expect(titles("trashed")).toEqual([]));
    fireEvent.click(within(card("ALPHA archived notes")).getByTestId("show-again"));
    await waitFor(() => expect(titles("archived")).toEqual([]));
    await openLog();
    const memo = lines().find((x) => /memo/.test(x) && /Shown again/.test(x))!;
    expect(memo, lines().join("\n")).toBeTruthy(); expect(memo).toMatch(/You/);
    const notes = lines().find((x) => /notes/.test(x))!;
    expect(notes).toMatch(/Taken out of the archive/); expect(notes).toMatch(/You/);
    expect(lines().some((x) => /^.*Removed: (memo|notes)/.test(x))).toBe(false);
  });
  it("F3 (T2): a source shown again reads from what the real lines carry; no title is invented, the old reason is kept", async () => {
    await open();
    fireEvent.click(within(card("Hidden source one")).getByTestId("show-again"));
    await waitFor(() => expect(titles("source")).toEqual(["Cut loose source two", "Held by private work"]));
    await openLog();
    const l = lines().find((x) => /Shown again/.test(x))!;
    expect(l).toMatch(/Shown again \(it had been hidden\): a source/);
    expect(l).toMatch(/It had been taken out because: misattributed quote/);
    expect(l).not.toMatch(/Hidden source one/);
  });
  it("Case 10 (T4): while one Erase confirmation is open, every other destructive button is off", async () => {
    await open();
    fireEvent.click(within(card("Cut loose source two")).getByTestId("erase"));
    await waitFor(() => expect(screen.getByTestId("erase-panel")).toBeTruthy());
    expect((within(card("ALPHA trashed memo")).getByTestId("delete-forever") as HTMLButtonElement).disabled).toBe(true);
    expect((within(card("Erased shared source")).getByTestId("lift") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId("typed-cancel"));
    expect((within(card("ALPHA trashed memo")).getByTestId("delete-forever") as HTMLButtonElement).disabled).toBe(false);
    expect((within(card("Erased shared source")).getByTestId("lift") as HTMLButtonElement).disabled).toBe(false);
  });
  it("Case 10 (T5): two confirmations are never open together, whichever is opened first (keyed per target)", async () => {
    await open();
    fireEvent.click(within(card("Cut loose source two")).getByTestId("erase"));
    expect(screen.getByTestId("typed-confirm").getAttribute("data-target")).toBe("src:s2");
    fireEvent.click(within(card("ALPHA trashed memo")).getByTestId("delete-forever")); // disabled: no second confirmation
    expect(screen.queryAllByTestId("typed-confirm").length).toBe(1);
    expect(screen.getByTestId("typed-confirm").getAttribute("data-target")).toBe("src:s2");
    fireEvent.click(screen.getByTestId("typed-cancel"));
    fireEvent.click(within(card("ALPHA trashed memo")).getByTestId("delete-forever"));
    expect(screen.getByTestId("typed-confirm").getAttribute("data-target")).toBe("doc:documents/k-a/.trash/memo.md");
    expect((within(card("Cut loose source two")).getByTestId("erase") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(card("Erased shared source")).getByTestId("lift"));
    expect(screen.queryAllByTestId("typed-confirm").length).toBe(1);
    expect(screen.queryByTestId("lift-panel")).toBeNull();
  });
  it("Case 10: a lift panel open also turns the Erase and Delete forever buttons off", async () => {
    await open();
    fireEvent.click(within(card("Erased shared source")).getByTestId("lift"));
    expect((within(card("ALPHA trashed memo")).getByTestId("delete-forever") as HTMLButtonElement).disabled).toBe(true);
    expect((within(card("Cut loose source two")).getByTestId("erase") as HTMLButtonElement).disabled).toBe(true);
  });
  it("Case 13: the screen holds no <select> or <datalist>; the choices are radios, and the erase reason is sent", async () => {
    await open();
    expect(document.querySelectorAll("select, datalist")).toHaveLength(0);
    fireEvent.click(within(card("Cut loose source two")).getByTestId("erase"));
    expect(document.querySelectorAll("select, datalist")).toHaveLength(0);
    await waitFor(() => expect((screen.getByTestId("erase-reason-deliberate") as HTMLInputElement).checked).toBe(true));
    fireEvent.click(screen.getByTestId("erase-reason-debunked"));
    await waitFor(() => expect((screen.getByTestId("erase-reason-debunked") as HTMLInputElement).checked).toBe(true));
    typeWord("ERASE"); fireEvent.click(screen.getByTestId("typed-ok"));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0].body).toEqual({ reason_type: "debunked" });
  });
  it("T9: the Who filter 'You' shows only the caller's own cards, not someone else's or the unknown", async () => {
    await open();
    fireEvent.click(screen.getByTestId("open-filters"));
    fireEvent.click(screen.getByTestId("f-who-you")); fireEvent.click(screen.getByTestId("draft-apply"));
    const got = everyCard().map((c) => c.title).sort();
    expect(got).toEqual(["ALPHA archived notes", "ALPHA parked idea", "ALPHA trashed memo", "Erased shared source", "Hidden source one"]);
  });
});

describe("review D1: every archived idea reopens by its id, with or without a document", () => {
  it("bob's idea with no document (i9) has Show it again and reopens through POST ideas/:id/reopen", async () => {
    await open("bob");
    const row = card("BRAVO archived idea");
    expect(row.textContent).not.toMatch(/no document/i);
    fireEvent.click(within(row).getByTestId("show-again"));
    await waitFor(() => expect(titles("idea")).toEqual([]));
    expect(posts()[0].url).toBe("/workbench/ideas/i9/reopen"); expect(posts()[0].body).toEqual({});
  });
  it("a reopen the server refuses reads as the plain sentences: 404 not there any more, 409 no longer possible", async () => {
    await open("bob");
    failNext["POST /workbench/ideas/i9/reopen"] = 404;
    fireEvent.click(within(card("BRAVO archived idea")).getByTestId("show-again"));
    await waitFor(() => expect(screen.getAllByTestId("row-error")[0].textContent).toBe("That is not there any more, so nothing was changed."));
    failNext["POST /workbench/ideas/i9/reopen"] = 409;
    fireEvent.click(within(card("BRAVO archived idea")).getByTestId("show-again"));
    await waitFor(() => expect(screen.getAllByTestId("row-error")[0].textContent).toMatch(/no longer possible.*Nothing was changed/));
    expect(document.body.textContent).not.toMatch(/SECRET|ALPHA/);
  });
  it("rw-idea-reopen-trail: Show it again leaves one 'Reopened an idea' line for you, none for the other person, and no idea text", async () => {
    await open("alice");
    fireEvent.click(within(card("ALPHA parked idea")).getByTestId("show-again"));
    await waitFor(() => expect(titles("idea")).toEqual([]));
    await openLog();
    const mineLines = lines().filter((l) => /Reopened an idea/.test(l));
    expect(mineLines.length).toBe(1);
    expect(mineLines[0]).toMatch(/You/);
    expect(mineLines[0]).not.toMatch(/ALPHA parked idea|i1/);
    cleanup(); who = "bob";
    await open("bob"); await openLog();
    await waitFor(() => expect(lines().some((l) => /Hidden:/.test(l))).toBe(true));
    expect(lines().some((l) => /Reopened an idea/.test(l))).toBe(false);
  });
  it("rw-idea-reopen-trail: a refused reopen leaves no line (the fake writes none, as the server)", async () => {
    await open("alice");
    const { api } = await import("../src/lib/api");
    await expect(api("POST", "/workbench/ideas/i2/reopen", {})).rejects.toMatchObject({ status: 409 });
    await expect(api("POST", "/workbench/ideas/i9/reopen", {})).rejects.toMatchObject({ status: 404 });
    expect(DTRAIL.alice.some((l) => l.kind === "reopened")).toBe(false);
  });
  it("the real route's refusals: another user's idea is 404, an idea that is not archived is 409 (the fake behaves as the server)", async () => {
    await open("alice");
    who = "bob"; IDEAS.bob[0].status = "engaged";
    const { api } = await import("../src/lib/api");
    await expect(api("POST", "/workbench/ideas/i9/reopen", {})).rejects.toMatchObject({ status: 409 });
    who = "alice";
    await expect(api("POST", "/workbench/ideas/i9/reopen", {})).rejects.toMatchObject({ status: 404 });
  });
});

describe("review 1, defect 1: a confirm is never stranded", () => {
  it("while a card's Erase confirm is open, that card has no Show it again", async () => {
    await open();
    const c = card("Cut loose source two");
    expect(within(c).queryByTestId("show-again")).not.toBeNull();
    fireEvent.click(within(c).getByTestId("erase"));
    expect(within(card("Cut loose source two")).queryByTestId("show-again")).toBeNull();
    fireEvent.click(screen.getByTestId("typed-cancel"));
    expect(within(card("Cut loose source two")).queryByTestId("show-again")).not.toBeNull();
  });
  it("when the card whose confirm is open is gone, the confirm closes and the other destructive buttons come back", async () => {
    await open();
    fireEvent.click(within(card("Cut loose source two")).getByTestId("erase"));
    expect(screen.queryAllByTestId("typed-confirm").length).toBe(1);
    SRC = SRC.filter((x) => x.id !== "s2"); // it went away behind the page (another browser, a clean-up)
    fireEvent.click(within(card("Hidden source one")).getByTestId("show-again")); // any action re-reads everything
    await waitFor(() => expect(titles("source")).toEqual(["Held by private work"]));
    await waitFor(() => expect(screen.queryAllByTestId("typed-confirm").length).toBe(0));
    expect((within(card("ALPHA trashed memo")).getByTestId("delete-forever") as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByTestId("pane-empty")).toBeNull(); // the pane follows a card again
  });
});

describe("review 4: a confirm opened from a card is brought into view and takes focus", () => {
  it("Erase for good and Delete forever put focus in the typed input and scroll the confirm into view; Lift puts focus in its first control", async () => {
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled as unknown as typeof Element.prototype.scrollIntoView;
    await open();
    fireEvent.click(within(card("Cut loose source two")).getByTestId("erase"));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("typed-input")));
    expect(scrolled).toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("typed-cancel"));
    fireEvent.click(within(card("ALPHA trashed memo")).getByTestId("delete-forever"));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("typed-input")));
    fireEvent.click(screen.getByTestId("typed-cancel"));
    fireEvent.click(within(card("Erased shared source")).getByTestId("lift"));
    await waitFor(() => expect(document.activeElement?.textContent).toBe("Cancel"));
    expect(screen.getByTestId("lift-panel").contains(document.activeElement)).toBe(true);
  });
  it("m2: a filter or scope that hides the card does NOT close its confirm", async () => {
    await open();
    fireEvent.click(within(card("Cut loose source two")).getByTestId("erase"));
    expect(screen.queryAllByTestId("typed-confirm").length).toBe(1);
    fireEvent.click(screen.getByTestId("open-filters"));
    fireEvent.click(screen.getByTestId("f-kind-document")); fireEvent.click(screen.getByTestId("draft-apply")); // the card is a source: the filter hides it
    expect(cardsNow().some((c) => titleOf(c) === "Cut loose source two")).toBe(false);
    expect(screen.queryAllByTestId("typed-confirm").length).toBe(1);
    fireEvent.click(screen.getByTestId("scope-mine")); // and so does a scope that hides it (bob's source)
    expect(screen.queryAllByTestId("typed-confirm").length).toBe(1);
  });
  it("m4: in a world of one card the confirm opens, stays open and works", async () => {
    SRC = [SRC[1]]; TRAIL = [TRAIL[1]]; DOCS.alice = []; IDEAS.alice = []; DTRAIL.alice = [];
    await open();
    expect(everyCard().length).toBe(1);
    fireEvent.click(within(card("Cut loose source two")).getByTestId("erase"));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("typed-input")));
    expect(screen.queryAllByTestId("typed-confirm").length).toBe(1);
    typeWord("ERASE"); fireEvent.click(screen.getByTestId("typed-ok"));
    await waitFor(() => expect(posts()[0]?.url).toBe("/workbench/contract/cleanup/sources/s2/erase"));
  });
});

// ---- THE CONFIRM LIFECYCLE (table-driven): this table covers the confirm-lifecycle dimension of the screen. A confirm (Erase for good on the
// source "Cut loose source two", opened from its card) is open; one lifecycle event happens; the table says whether the confirm is still open.
// A mutant of the effect that closes a confirm is covered if some row below tells it from the code. Events NOT in the table are not covered.
describe("the confirm lifecycle: one open confirm x one event", () => {
  const confirmUp = () => screen.queryAllByTestId("typed-confirm").length === 1;
  const reread = () => fireEvent.click(within(card("Hidden source one")).getByTestId("show-again")); // any action re-reads every list
  const rows: { event: string; open: boolean; run: () => Promise<void> | void }[] = [
    { event: "nothing (baseline: open, focus in the typed input)", open: true, run: () => {} },
    { event: "a filter hides its card", open: true, run: () => {
      fireEvent.click(screen.getByTestId("open-filters")); fireEvent.click(screen.getByTestId("f-kind-document")); fireEvent.click(screen.getByTestId("draft-apply"));
      expect(cardsNow().some((c) => titleOf(c) === "Cut loose source two")).toBe(false);
    } },
    { event: "the scope hides its card (it is someone else's source)", open: true, run: () => {
      fireEvent.click(screen.getByTestId("scope-mine"));
      expect(cardsNow().some((c) => titleOf(c) === "Cut loose source two")).toBe(false);
    } },
    { event: "another card is removed (re-read)", open: true, run: async () => {
      SRC = SRC.filter((x) => x.id !== "s3"); reread();
      await waitFor(() => expect(titles("source")).toEqual(["Cut loose source two"]));
    } },
    { event: "the lists are re-read with nothing removed", open: true, run: async () => {
      reread(); await waitFor(() => expect(titles("source")).toEqual(["Cut loose source two", "Held by private work"]));
    } },
    { event: "a filter hides its card and the lists are then re-read (M2b)", open: true, run: async () => {
      fireEvent.click(screen.getByTestId("open-filters")); fireEvent.click(screen.getByTestId("f-kind-document")); fireEvent.click(screen.getByTestId("draft-apply"));
      fireEvent.click(within(card("ALPHA trashed memo")).getByTestId("show-again")); // a visible card; the action re-reads everything
      await waitFor(() => expect(posts().map((c) => c.url)).toEqual(["/workbench/documents/restore"]));
      await waitFor(() => expect(titles("trashed")).toEqual([]));
    } },
    { event: "the scope hides its card and the lists are then re-read", open: true, run: async () => {
      fireEvent.click(screen.getByTestId("scope-mine"));
      fireEvent.click(within(card("ALPHA trashed memo")).getByTestId("show-again"));
      await waitFor(() => expect(titles("trashed")).toEqual([]));
    } },
    { event: "its own card is removed (it went away behind the page, then a re-read)", open: false, run: async () => {
      SRC = SRC.filter((x) => x.id !== "s2"); reread();
      await waitFor(() => expect(titles("source")).toEqual(["Held by private work"]));
    } },
    { event: "the person signed in changes, then the confirm is pressed (nothing is written; the confirm stays for the person to cancel)", open: true, run: async () => {
      who = "bob";
      typeWord("ERASE"); fireEvent.click(screen.getByTestId("typed-ok"));
      await waitFor(() => expect(screen.getAllByTestId("row-error")[0].textContent).toBe("The person signed in changed, so nothing was done."));
      expect(posts().length).toBe(0);
    } },
  ];
  for (const r of rows) {
    it(`${r.open ? "stays open" : "closes"}: ${r.event}`, async () => {
      await open();
      fireEvent.click(within(card("Cut loose source two")).getByTestId("erase"));
      await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("typed-input")));
      expect(confirmUp()).toBe(true);
      await r.run();
      await waitFor(() => expect(confirmUp()).toBe(r.open));
      if (r.open && r.event.startsWith("nothing")) expect(document.activeElement).toBe(screen.getByTestId("typed-input"));
      if (!r.open) { // closed: no destructive button is left off for nothing
        expect((within(card("ALPHA trashed memo")).getByTestId("delete-forever") as HTMLButtonElement).disabled).toBe(false);
        expect(screen.queryByTestId("pane-empty")).toBeNull();
      }
    });
  }
});
