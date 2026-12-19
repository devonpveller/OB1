// Library > For my document (rwr-lib-fordoc): the graph around the locked document within 1 or 2 steps, cited items in amber, the gaps
// between its topics, the gap's detail (Add to my document's Coverage, Research this gap). The back end is the shared fakes the e2e stub
// runs: documents (docs-fake), hub context / neighbours / session cards / gaps (gaps-fake), account and settings (library-fake).
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { advanceFake } from "./advance-fake";
import { render, screen, fireEvent, cleanup, waitFor, within, act } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { App } from "../src/App";
import { ForDocument } from "../src/screens/library/ForDocument";
import { setFetcher, clearRequestLog } from "../src/lib/api";
import { navigate } from "../src/lib/router";
import { resetState, setLockedDocument } from "../src/lib/state";
import { titles } from "../src/lib/recent";
import { createFake, PEOPLE, uid } from "../e2e/docs-fake.mjs";
import { createGapsFake } from "../e2e/gaps-fake.mjs";
import { createLibraryFake } from "../e2e/library-fake.mjs";

type Person = "alice" | "bob";
const NOW = Date.now();
const docs = createFake({ now: () => NOW });
const gaps = createGapsFake({ ownsDocument: (w, p) => docs.db().docs.get(p)?.owner === w.sub, isListed: (_w, p) => docs.db().docs.has(p), now: () => NOW });
const lib = createLibraryFake({ docs, now: () => NOW });
const CPU = "documents/k-a/Hardware/cpu.md";
const BRAVO = "documents/k-b/bravo.md";
const GW = "documents/k-a/Stack/gateway.md";
const HIDDEN_ID = "c0de0000-0000-4000-8000-0000000000ff";
const hold = () => { let release!: () => void; const p = new Promise<void>((r) => { release = r; }); return { p, release }; };
const A = PEOPLE.alice, B = PEOPLE.bob;
const S1 = "5e550000-0000-4000-8000-000000000001", SB = "5e550000-0000-4000-8000-0000000000b1";
const SRC1 = "c0de0000-0000-4000-8000-000000000001", SRC2 = "c0de0000-0000-4000-8000-000000000002";
const PAIR = `How does "ZETA Cooling" relate to "ZETA Acoustics"?`;
const PAIR_FAR = `How does "Heat pipes" relate to "Fan curves"?`;
const HOW_FAR = "library.how_far_out";
let who: Person;
let seen: { method: string; url: string; body: any; who: Person }[];
let failHubs: { status: number; body: unknown } | null;
let failAdd: { status: number; body: unknown } | null;
let holdWho: Promise<void> | null = null;
let failSessions = 0;
let failNear = 0;
let holdAdd: Promise<void> | null;
let coolingTweak: ((l: { kind: string; id: string }[]) => { kind: string; id: string }[]) | null = null; // rwr-fordoc-distinct: reshapes the ZETA Cooling links as planted
let manyCooling = 0; // extra cited sources planted under the ZETA Cooling topic
let sessionQueue: { hold?: Promise<void>; fail?: boolean; n: number }[] = []; // scripted answers to the running-sessions read

const hub = (slug: string, title: string, links: { kind: string; id: string }[], extra: any = {}) => ({
  centre: { slug, title, page_class: "entity", in_degree: 3, lifecycle: null }, seeds: links.map((l) => "content/source/" + l.id), links,
  sources: 4, thin: false, contested: false, contested_claims: [], why: [], ...extra,
});
const plant = () => {
  gaps.plantSourceTitle(SRC1, "ZETA Heatsink Handbook", A.sub);
  gaps.plantSourceTitle(SRC2, "ZETA Fan Curve Study", A.sub);
  const extra = Array.from({ length: manyCooling }, (_, i) => {
    const id = `c0de0000-0000-4000-8000-0000000001${String(i).padStart(2, "0")}`;
    gaps.plantSourceTitle(id, `ZETA Extra Source ${i + 1}`, A.sub);
    return { kind: "source", id };
  });
  gaps.plantHubs(A, CPU, [
    hub("pages/cooling", "ZETA Cooling", (coolingTweak ?? ((l) => l))([{ kind: "source", id: SRC1 }, { kind: "source", id: SRC2 }, ...extra]), { thin: true }),
    hub("pages/noise", "ZETA Acoustics", [{ kind: "claim", id: "d0000000-0000-4000-8000-000000000009" }], { contested: true }),
  ]);
  // thermal-paste is one step from a topic; fins is TWO steps from it (the third step from the document): it must never be drawn
  gaps.plantPage({ id: "pages/cooling", title: "ZETA Cooling", links: ["pages/thermal-paste", "pages/noise"] });
  gaps.plantPage({ id: "pages/noise", title: "ZETA Acoustics", links: [] });
  gaps.plantPage({ id: "pages/thermal-paste", title: "ZETA Thermal Paste", links: ["pages/fins"] });
  gaps.plantPage({ id: "pages/fins", title: "ZETA Fins Far Away", links: [] });
  gaps.plantSession({ owner_sub: A.sub, path: CPU, id: S1, needs: [] });
  gaps.plantCard({ owner_sub: A.sub, id: S1, tree: [
    { id: "7a000000-0000-4000-8000-000000000001", branch_kind: "interhub", open: true, query: PAIR },
    { id: "7a000000-0000-4000-8000-000000000002", branch_kind: "interhub", open: true, query: PAIR_FAR },
    { id: "7a000000-0000-4000-8000-000000000003", branch_kind: "interhub", open: false, query: "ALPHA closed interhub" },
  ] });
  gaps.plantSourceTitle("c0de0000-0000-4000-8000-000000000003", "OMEGA Gateway Paper", A.sub);
  gaps.plantHubs(A, GW, [hub("pages/gateways", "OMEGA Gateways", [{ kind: "source", id: "c0de0000-0000-4000-8000-000000000003" }])]);
  gaps.plantHubs(B, BRAVO, [hub("pages/brakes", "BRAVO Brakes", [{ kind: "source", id: SRC2 }])]);
  gaps.plantSession({ owner_sub: B.sub, path: BRAVO, id: SB, needs: [] });
  gaps.plantCard({ owner_sub: B.sub, id: SB, tree: [{ id: "7b000000-0000-4000-8000-000000000001", branch_kind: "interhub", open: true, query: `How does "BRAVO a" relate to "BRAVO b"?` }] });
};

function wire() {
  setFetcher(async (url, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    seen.push({ method, url, body, who });
    const j = (status: number, b: unknown) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
    const p = url.split("?")[0];
    const me = PEOPLE[who];
    if (p === "/workbench/workspace/whoami") { if (holdWho) await holdWho; return j(200, { subject_sub: me.sub, actor_sub: me.sub, name: me.name }); }
    if (p === "/workbench/auth/me") return j(200, { mode: "forward-auth", signed_in: true, kind: "user", subject_sub: me.sub, name: me.name });
    if (p === "/workbench/intake/jobs") return j(200, { jobs: [] });
    if (p === "/workbench/contract/cleanup/sources") return j(200, { sources: [], total: 0 });
    if (p === "/workbench/contract/cleanup/reopen-candidates") return j(200, { candidates: [] });
    if (failHubs && p === "/workbench/contract/documents/coverage") return j(failHubs.status, failHubs.body);
    if (sessionQueue.length && p === "/workbench/contract/sessions" && /state=running/.test(url)) {
      const e = sessionQueue[0];
      if (--e.n <= 0) sessionQueue.shift();
      if (e.hold) await e.hold;
      if (e.fail) return j(500, { error: "HOSTILE-SESSIONS" });
    }
    if (failSessions && p === "/workbench/contract/sessions" && /state=running/.test(url)) { failSessions--; return j(500, { error: "HOSTILE-SESSIONS" }); }
    if (failNear && p === "/workbench/contract/neighbours") { failNear--; return j(500, { error: "HOSTILE-NEAR" }); }
    if (p === "/workbench/contract/gaps" && method === "POST") {
      if (holdAdd) await holdAdd;
      if (failAdd) return j(failAdd.status, failAdd.body);
    }
    const g = gaps.handle(me, method, url, body ?? {});
    if (g) return j(g.status, g.body);
    if (p === "/workbench/contract/sessions") return j(200, { sessions: [] });
    const r = lib.handle(who, method, url, body) ?? docs.handle(who, method, url, body);
    if (!r) return j(404, { error: `no fake for ${method} ${url}` });
    return j(r.status, r.body);
  });
}

async function boot(path = "/library/for-document", pre?: () => void, many = 0, tweak: typeof coolingTweak = null) {
  cleanup(); clearRequestLog(); resetState(); titles.clear();
  lib.reset(); docs.reset(); gaps.reset(); who = "alice"; seen = []; failHubs = null; failAdd = null; holdAdd = null; holdWho = null; failSessions = 0; failNear = 0; manyCooling = many; sessionQueue = []; coolingTweak = tweak;
  window.localStorage.clear(); window.sessionStorage.clear();
  plant();
  pre?.();
  window.history.pushState({}, "", path);
  wire();
  render(<App />);
}
const lockA = (far: number | null = 2) => { lib.plantAccount("alice", "ui.locked_document", CPU); if (far !== null) lib.plantAccount("alice", HOW_FAR, far); };
const ready = () => waitFor(() => expect(screen.getByTestId("fd").getAttribute("data-ready")).toBe("true"));
const nodes = () => Array.from(document.querySelectorAll<HTMLElement>('[data-testid="fd-node"]'));
const gapPosts = () => seen.filter((r) => r.method === "POST" && r.url === "/workbench/contract/gaps");
const reads = (re: RegExp) => seen.filter((r) => re.test(r.url));
const pickGap = (text: string) => fireEvent.click(screen.getAllByTestId("fd-gap").find((b) => b.textContent!.includes(text))!);

beforeEach(() => { vi.useRealTimers(); });
afterEach(() => { cleanup(); });

describe("no locked document", () => {
  it("shows a lock prompt and no graph, and asks the back end for no document context", async () => {
    await boot();
    await waitFor(() => expect(screen.getByTestId("fd-lock")).toBeTruthy());
    expect(screen.queryByTestId("fd-graph")).toBeNull();
    expect(screen.queryByTestId("panel-coming")).toBeNull();
    expect(within(screen.getByTestId("fd-lock")).getByRole("link").getAttribute("href")).toBe("/documents");
    expect(reads(/documents\/coverage|neighbours|\/gaps/).length).toBe(0);
  });
});

describe("landmarks", () => {
  it("the Detail aside is not nested in a landmark other than main (a labelled section is a region landmark; axe landmark-complementary-is-top-level)", async () => {
    await boot("/library/for-document", () => lockA(1));
    await ready();
    const side = screen.getByTestId("fd-side");
    expect(side.tagName).toBe("ASIDE");
    expect(side.closest("section[aria-label],section[aria-labelledby],[role=region],nav,header,footer,form[aria-label]")).toBeNull();
    expect(screen.getByTestId("fd").getAttribute("role")).toBe("group");
  });
});

describe("acceptance 1: how far out", () => {
  it("at 1 step nothing beyond one hop is drawn or even asked for: the topics and the cited items, and no neighbour read at all", async () => {
    await boot("/library/for-document", () => lockA(1));
    await ready();
    expect(screen.getByTestId("fd-hop-1").getAttribute("aria-pressed")).toBe("true");
    const hops = nodes().map((n) => Number(n.getAttribute("data-hop")));
    expect(hops.length).toBeGreaterThan(0);
    expect(Math.max(...hops)).toBe(1);
    expect(nodes().filter((n) => n.getAttribute("data-kind") === "near")).toHaveLength(0);
    expect(document.body.textContent).not.toMatch(/Thermal Paste|Fins Far Away/);
    expect(reads(/contract\/neighbours/).length).toBe(0);
  });
  it("at 2 steps the pages next to its topics are drawn (hop 2) and nothing at hop 3, which is never requested (depth stays 1)", async () => {
    await boot("/library/for-document", () => lockA(2));
    await ready();
    await waitFor(() => expect(nodes().some((n) => n.getAttribute("data-kind") === "near")).toBe(true));
    const hops = nodes().map((n) => Number(n.getAttribute("data-hop")));
    expect(Math.max(...hops)).toBe(2);
    expect(document.body.textContent).toMatch(/ZETA Thermal Paste/);
    expect(document.body.textContent).not.toMatch(/Fins Far Away/);
    expect(reads(/contract\/neighbours/).length).toBeGreaterThan(0);
    for (const r of reads(/contract\/neighbours/)) expect(r.url).toMatch(/depth=1(&|$)/);
  });
  it("the segmented control moves this view between 1 and 2 steps; a stored 3 is capped to 2 (this tab never goes further)", async () => {
    await boot("/library/for-document", () => lockA(3));
    await ready();
    expect(screen.getByTestId("fd-hop-2").getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByTestId("fd-hop-1"));
    await waitFor(() => expect(nodes().some((n) => n.getAttribute("data-kind") === "near")).toBe(false));
    expect(screen.getByTestId("fd-hop-1").getAttribute("aria-pressed")).toBe("true");
    expect(within(screen.getByTestId("fd")).getByTestId("fd-further").getAttribute("href")).toBe("/library");
  });
  it("with no setting stored the default is 2 steps (the registry's default)", async () => {
    await boot("/library/for-document", () => lockA(null));
    await ready();
    expect(screen.getByTestId("fd-hop-2").getAttribute("aria-pressed")).toBe("true");
  });
});

describe("acceptance 3: the setting changes the default, never the view on screen", () => {
  it("a change made elsewhere while the tab is open (focus, visibility, time) leaves the view alone; the next open uses it", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await boot("/library/for-document", () => lockA(1));
      await ready();
      const before = nodes().map((n) => n.getAttribute("data-key")).join("|");
      const readsBefore = seen.length;
      lib.plantAccount("alice", HOW_FAR, 2);
      await act(async () => { window.dispatchEvent(new Event("focus")); document.dispatchEvent(new Event("visibilitychange")); await advanceFake(31000); });
      expect(screen.getByTestId("fd-hop-1").getAttribute("aria-pressed")).toBe("true");
      expect(nodes().map((n) => n.getAttribute("data-key")).join("|")).toBe(before);
      expect(reads(/contract\/neighbours/).length).toBe(0);
      expect(seen.slice(readsBefore).filter((r) => /documents\/coverage|neighbours/.test(r.url))).toEqual([]);
      // the next open: leave the tab and come back
      act(() => navigate("/library/saved"));
      await waitFor(() => expect(screen.queryByTestId("fd")).toBeNull());
      act(() => navigate("/library/for-document"));
      await ready();
      expect(screen.getByTestId("fd-hop-2").getAttribute("aria-pressed")).toBe("true");
    } finally { vi.useRealTimers(); }
  });
  it("choosing 1 or 2 steps on the tab writes nothing: it is this view only", async () => {
    await boot("/library/for-document", () => lockA(2));
    await ready();
    fireEvent.click(screen.getByTestId("fd-hop-1"));
    fireEvent.click(screen.getByTestId("fd-hop-2"));
    expect(seen.filter((r) => r.method !== "GET")).toEqual([]);
  });
});

describe("cited items are amber and the graph is the document's own", () => {
  it("cited items carry the cited mark, titled by their reference; a claim is named as a claim, never by its text; topics and near pages are not cited", async () => {
    await boot("/library/for-document", () => lockA(2));
    await ready();
    await waitFor(() => expect(nodes().some((n) => n.getAttribute("data-kind") === "near")).toBe(true));
    const cited = nodes().filter((n) => n.getAttribute("data-cited") === "true");
    expect(cited.map((n) => n.getAttribute("data-kind"))).toEqual(["cited", "cited", "cited"]);
    expect(cited.map((n) => n.getAttribute("aria-label")).join("|")).toMatch(/ZETA Heatsink Handbook/);
    expect(cited.map((n) => n.getAttribute("aria-label")).join("|")).toMatch(/a claim you cite/);
    for (const n of nodes().filter((n) => n.getAttribute("data-cited") !== "true")) expect(["topic", "near"]).toContain(n.getAttribute("data-kind"));
    expect(nodes().filter((n) => n.getAttribute("data-kind") === "topic")).toHaveLength(2);
    expect(screen.getByTestId("fd-count").textContent).toMatch(/2 topics/);
  });
  it("a topic and a cited item can be picked, from the list or the picture, and each says what it is", async () => {
    await boot("/library/for-document", () => lockA(2));
    await ready();
    fireEvent.click(nodes().find((n) => n.getAttribute("aria-label")!.includes("ZETA Heatsink Handbook"))!);
    expect(screen.getByTestId("fd-detail").textContent).toMatch(/ZETA Heatsink Handbook/);
    expect(screen.getByTestId("fd-detail").textContent).toMatch(/cited by your document/i);
    expect(within(screen.getByTestId("fd-detail")).getByTestId("fd-open").getAttribute("href")).toBe(`/library?source=${SRC1}`);
  });
});

describe("gaps between its topics: dedupe, add, research", () => {
  it("lists only the OPEN pairs of this document's own runs; a pair naming two drawn topics is a dashed line between them", async () => {
    await boot("/library/for-document", () => lockA(2));
    await ready();
    const rows = await screen.findAllByTestId("fd-gap");
    expect(rows.map((r) => r.textContent).join("|")).toMatch(/Heat pipes/);
    expect(rows).toHaveLength(2);
    expect(document.body.textContent).not.toMatch(/closed interhub|BRAVO/);
    const lines = document.querySelectorAll('[data-testid="fd-gap-line"]');
    expect(lines).toHaveLength(1); // PAIR names both topics; PAIR_FAR names topics this document does not touch
  });
  it("a line that names one topic on both sides draws no dashed line (it is still listed)", async () => {
    await boot("/library/for-document", () => {
      lockA(2);
      gaps.plantCard({ owner_sub: A.sub, id: S1, tree: [{ id: "7a000000-0000-4000-8000-0000000000aa", branch_kind: "interhub", open: true, query: `How does "ZETA Cooling" relate to "zeta cooling"?` }] });
    });
    await ready();
    await waitFor(() => expect(screen.getAllByTestId("fd-gap").length).toBe(3));
    expect(document.querySelectorAll('[data-testid="fd-gap-line"]')).toHaveLength(1);
  });
  it("Add to my document's Coverage creates ONE gap (origin topic) and says so; a second press on a stale list is the server's 409 and still one gap", async () => {
    await boot("/library/for-document", () => lockA(2));
    await ready();
    await screen.findAllByTestId("fd-gap");
    pickGap("ZETA Cooling");
    fireEvent.click(screen.getByTestId("fd-add"));
    await waitFor(() => expect(screen.getByTestId("fd-on-list")).toBeTruthy());
    expect(gapPosts()).toHaveLength(1);
    expect(gapPosts()[0].body).toEqual({ path: CPU, text: PAIR, origin: "topic" });
    expect(gaps.rows().filter((x) => x.owner_sub === A.sub)).toHaveLength(1);
    expect(screen.queryByTestId("fd-add")).toBeNull();
    // the server's own 409: the list this page holds does not know the gap yet
    cleanup(); await boot("/library/for-document", () => lockA(2));
    await ready();
    await screen.findAllByTestId("fd-gap");
    pickGap("Heat pipes");
    gaps.plantGap(A, { path: CPU, text: PAIR_FAR }); // added in another tab after this one read the list
    fireEvent.click(screen.getByTestId("fd-add"));
    await waitFor(() => expect(screen.getByTestId("fd-note").textContent).toMatch(/Already a gap/));
    expect(gaps.rows().filter((x) => x.owner_sub === A.sub && x.text === PAIR_FAR)).toHaveLength(1);
  });
  it("a gap already on the list says so and offers no button; a covered one says covered; nothing is sent", async () => {
    await boot("/library/for-document", () => { lockA(2); gaps.plantGap(A, { path: CPU, text: PAIR }); gaps.plantGap(A, { path: CPU, text: PAIR_FAR, state: "covered" }); });
    await ready();
    await screen.findAllByTestId("fd-gap");
    pickGap("ZETA Cooling");
    expect(screen.getByTestId("fd-on-list").textContent).toMatch(/Already on your list/);
    expect(screen.queryByTestId("fd-add")).toBeNull();
    pickGap("Heat pipes");
    expect(screen.getByTestId("fd-on-list").textContent).toMatch(/Already covered/);
    expect(gapPosts()).toHaveLength(0);
  });
  it("three fast presses send one request", async () => {
    await boot("/library/for-document", () => lockA(2));
    await ready();
    await screen.findAllByTestId("fd-gap");
    pickGap("ZETA Cooling");
    let release!: () => void;
    holdAdd = new Promise<void>((r) => { release = r; });
    const b = screen.getByTestId("fd-add");
    fireEvent.click(b); fireEvent.click(b); fireEvent.click(b);
    await waitFor(() => expect(gapPosts().length).toBe(1));
    release();
    await waitFor(() => expect(screen.getByTestId("fd-on-list")).toBeTruthy());
    expect(gapPosts()).toHaveLength(1);
  });
  it("Research this gap: the hide rule is out of date (the Start research dialog is deployed), so it ships as a LINK to that dialog for this document; pressing it sends nothing here", async () => {
    await boot("/library/for-document", () => lockA(2));
    await ready();
    await screen.findAllByTestId("fd-gap");
    pickGap("ZETA Cooling");
    const a = screen.getByTestId("fd-research") as HTMLAnchorElement;
    expect(a.getAttribute("href")).toBe(`/research/start?document=${encodeURIComponent(uid(CPU))}`);
    expect(seen.filter((r) => /gaps\/research|research\/(preview|start)/.test(r.url) && r.method !== "GET")).toEqual([]);
  });
});

describe("the write is dropped when the person or the document moved while who-is-signed-in was being asked (the stateEpoch / alive half of the guard)", () => {
  const press = async () => {
    await boot("/library/for-document", () => lockA(2));
    await ready();
    await screen.findAllByTestId("fd-gap");
    pickGap("ZETA Cooling");
    const h = hold();
    const before = seen.filter((r) => r.url.startsWith("/workbench/workspace/whoami")).length;
    holdWho = h.p;
    fireEvent.click(screen.getByTestId("fd-add"));
    await waitFor(() => expect(seen.filter((r) => r.url.startsWith("/workbench/workspace/whoami")).length).toBeGreaterThan(before));
    return h;
  };
  it("D1: the state is reset (epoch bump) while the add's whoami is in flight and whoami still answers alice: nothing is written", async () => {
    const h = await press();
    act(() => { resetState(); });
    holdWho = null; h.release();
    await act(async () => { await new Promise((r) => setTimeout(r, 300)); });
    expect(gapPosts()).toHaveLength(0);
  });
  it("D2: the lock moves to another of alice's own documents during that wait: nothing is written for the old document", async () => {
    const h = await press();
    act(() => { setLockedDocument({ id: GW, title: "ALPHA One gateway" }); });
    holdWho = null; h.release();
    await act(async () => { await new Promise((r) => setTimeout(r, 300)); });
    expect(gapPosts()).toHaveLength(0);
    await waitFor(() => expect(document.body.textContent).toMatch(/OMEGA Gateways/));
    expect(document.body.textContent).not.toMatch(/ZETA/);
  });
  it("three presses dispatched in ONE task (no render between them) send one request", async () => {
    await boot("/library/for-document", () => lockA(2));
    await ready();
    await screen.findAllByTestId("fd-gap");
    pickGap("ZETA Cooling");
    const h = hold(); holdAdd = h.p;
    const b = screen.getByTestId("fd-add") as HTMLButtonElement;
    act(() => { b.click(); b.click(); b.click(); });
    await waitFor(() => expect(gapPosts().length).toBeGreaterThan(0));
    await act(async () => { await new Promise((r) => setTimeout(r, 200)); });
    h.release();
    await waitFor(() => expect(screen.getByTestId("fd-on-list")).toBeTruthy());
    expect(gapPosts()).toHaveLength(1);
  });
  it("the Research this gap link is the first action and stays put when Add is replaced by 'On your list' (a double click cannot land on it)", async () => {
    await boot("/library/for-document", () => lockA(2));
    await ready();
    await screen.findAllByTestId("fd-gap");
    pickGap("ZETA Cooling");
    const box = () => Array.from(document.querySelector(".fd-actions")!.children).map((c) => c.getAttribute("data-testid"));
    expect(box()[0]).toBe("fd-research");
    fireEvent.click(screen.getByTestId("fd-add"));
    await waitFor(() => expect(screen.getByTestId("fd-on-list")).toBeTruthy());
    expect(box()[0]).toBe("fd-research");
  });
});

describe("review 1: sources on each side, an active neighbour, Try again, and a label cut at a grapheme", () => {
  it("B2: the gap detail lists the items your document cites on each side as rows you can click through to", async () => {
    await boot("/library/for-document", () => lockA(2));
    await ready();
    await screen.findAllByTestId("fd-gap");
    pickGap("ZETA Cooling");
    const a = within(screen.getByTestId("fd-side-a")).getAllByTestId("fd-side-row").map((b) => b.textContent);
    expect(a).toEqual(["ZETA Heatsink Handbook", "ZETA Fan Curve Study"]);
    expect(within(screen.getByTestId("fd-side-b")).getAllByTestId("fd-side-row").map((b) => b.textContent)).toEqual(["a claim you cite"]);
    fireEvent.click(within(screen.getByTestId("fd-side-a")).getAllByTestId("fd-side-row")[0]);
    expect(screen.getByTestId("fd-detail").textContent).toMatch(/ZETA Heatsink Handbook/);
    expect(within(screen.getByTestId("fd-detail")).getByTestId("fd-open").getAttribute("href")).toBe(`/library?source=${SRC1}`);
    // a side that is not a topic your document touches has no rows
    pickGap("Heat pipes");
    expect(screen.queryAllByTestId("fd-side-row")).toHaveLength(0);
    expect(screen.getByTestId("fd-side-a").textContent).toMatch(/not a topic your document touches/);
  });
  it("F3: an ACTIVE source next to a topic keeps its title at step 2 and can be opened (only a hidden one is masked)", async () => {
    const ACTIVE = "c0de0000-0000-4000-8000-0000000000aa";
    await boot("/library/for-document", () => {
      lockA(2);
      gaps.plantPage({ id: "content/source/" + ACTIVE, title: "ZETA Active Neighbour Source", page_class: "source", lifecycle: "active", links: ["pages/cooling"] });
    });
    await ready();
    await waitFor(() => expect(document.body.textContent).toMatch(/ZETA Active Neighbour Source/));
    fireEvent.click(Array.from(document.querySelectorAll<HTMLElement>('[data-testid="fd-node"]')).find((n) => n.getAttribute("aria-label")!.includes("ZETA Active Neighbour Source"))!);
    expect(within(screen.getByTestId("fd-detail")).getByTestId("fd-open").getAttribute("href")).toBe(`/library?source=${ACTIVE}`);
  });
  it("F6: a failed read of the gaps between topics, and a topic whose neighbours could not be read, each offer Try again that works; the hostile bodies are not shown", async () => {
    await boot("/library/for-document", () => { lockA(2); failSessions = 50; failNear = 50; });
    await ready();
    await waitFor(() => expect(screen.getByTestId("fd-between-err")).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId("fd-near-partial")).toBeTruthy());
    expect(document.body.textContent).not.toMatch(/HOSTILE/);
    failSessions = 0;
    fireEvent.click(screen.getByTestId("fd-between-retry"));
    await waitFor(() => expect(screen.getAllByTestId("fd-gap").length).toBe(2));
    expect(screen.queryByTestId("fd-between-err")).toBeNull();
    failNear = 0;
    fireEvent.click(screen.getByTestId("fd-near-retry"));
    await waitFor(() => expect(screen.queryByTestId("fd-near-partial")).toBeNull());
    await waitFor(() => expect(document.body.textContent).toMatch(/ZETA Thermal Paste/));
  });
});

describe("review 2 (R2-F1, R2-F2): Try again cannot be overtaken by an older answer; a side with many references says there are more", () => {
  const sessionReads = () => reads(/contract\/sessions\?.*state=running/);
  const pressBypassingDisabled = (el: HTMLElement) => {
    const k = Object.keys(el).find((x) => x.startsWith("__reactProps"))!;
    (el as any)[k].onClick();
  };
  it("R2-F1: while the read runs the gaps Try again is disabled and a second press sends nothing; when it ends the button is pressable again", async () => {
    await boot("/library/for-document", () => { lockA(2); failSessions = 50; });
    await ready();
    await waitFor(() => expect(screen.getByTestId("fd-between-err")).toBeTruthy());
    failSessions = 0;
    const slow = hold();
    sessionQueue = [{ hold: slow.p, fail: true, n: 1 }];
    const before = sessionReads().length;
    const btn = screen.getByTestId("fd-between-retry") as HTMLButtonElement;
    fireEvent.click(btn);
    await waitFor(() => expect((screen.getByTestId("fd-between-retry") as HTMLButtonElement).disabled).toBe(true));
    fireEvent.click(screen.getByTestId("fd-between-retry"));
    fireEvent.click(screen.getByTestId("fd-between-retry"));
    expect(sessionReads().length - before).toBe(1);
    await act(async () => { slow.release(); });
    await waitFor(() => expect((screen.getByTestId("fd-between-retry") as HTMLButtonElement).disabled).toBe(false));
    // pressable again, and it works
    fireEvent.click(screen.getByTestId("fd-between-retry"));
    await waitFor(() => expect(screen.getAllByTestId("fd-gap").length).toBe(2));
  });
  it("R2-F1: an older slow FAILING answer that arrives after a newer good one is dropped (the second press forced past the disabled button)", async () => {
    await boot("/library/for-document", () => { lockA(2); failSessions = 50; });
    await ready();
    await waitFor(() => expect(screen.getByTestId("fd-between-err")).toBeTruthy());
    failSessions = 0;
    const slow = hold();
    sessionQueue = [{ hold: slow.p, fail: true, n: 1 }];
    const first = screen.getByTestId("fd-between-retry");
    fireEvent.click(first);
    await waitFor(() => expect(sessionReads().length).toBeGreaterThan(0));
    await waitFor(() => expect((screen.getByTestId("fd-between-retry") as HTMLButtonElement).disabled).toBe(true));
    await act(async () => { pressBypassingDisabled(screen.getByTestId("fd-between-retry")); });
    await waitFor(() => expect(screen.getAllByTestId("fd-gap").length).toBe(2));
    expect(screen.queryByTestId("fd-between-err")).toBeNull();
    await act(async () => { slow.release(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(screen.getAllByTestId("fd-gap").length).toBe(2);
    expect(screen.queryByTestId("fd-between-err")).toBeNull();
    expect(document.body.textContent).not.toMatch(/HOSTILE/);
  });
  it("R2-F1: the step-2 Try again is offered only once the read has ended, and one press sends one round of neighbour reads", async () => {
    await boot("/library/for-document", () => { lockA(2); failNear = 50; });
    await ready();
    await waitFor(() => expect(screen.getByTestId("fd-near-partial")).toBeTruthy());
    failNear = 0;
    const before = reads(/contract\/neighbours/).length;
    fireEvent.click(screen.getByTestId("fd-near-retry"));
    expect(screen.queryByTestId("fd-near-retry")).toBeNull();
    await waitFor(() => expect(document.body.textContent).toMatch(/ZETA Thermal Paste/));
    expect(reads(/contract\/neighbours/).length - before).toBe(2);
  });
  it("R2-F2: a topic with 12 references shows 10 rows and '2 more'; the count line says 12", async () => {
    await boot("/library/for-document", () => { lockA(2); }, 10);
    await ready();
    await screen.findAllByTestId("fd-gap");
    pickGap("ZETA Cooling");
    const a = screen.getByTestId("fd-side-a");
    expect(a.textContent).toMatch(/12 references of yours lead there/);
    expect(within(a).getAllByTestId("fd-side-row")).toHaveLength(10);
    expect(within(a).getByTestId("fd-side-more").textContent).toMatch(/^2 more/);
  });
  it("R2-F2: exactly 10 references, or fewer, show no 'more' line, and the count and the rows agree", async () => {
    await boot("/library/for-document", () => { lockA(2); }, 8);
    await ready();
    await screen.findAllByTestId("fd-gap");
    pickGap("ZETA Cooling");
    const a = screen.getByTestId("fd-side-a");
    expect(a.textContent).toMatch(/10 references of yours lead there/);
    expect(within(a).getAllByTestId("fd-side-row")).toHaveLength(10);
    expect(within(a).queryByTestId("fd-side-more")).toBeNull();
    pickGap("ZETA Acoustics");
    expect(within(screen.getByTestId("fd-side-b")).queryByTestId("fd-side-more")).toBeNull();
  });
});

describe("a hidden neighbour is named by its state, never by a title", () => {
  it("the real neighbours route masks a hidden source (title becomes the id tail) and keeps its lifecycle: the tab says 'hidden or no longer available', never the title or the id", async () => {
    await boot("/library/for-document", () => {
      lockA(2);
      gaps.plantPage({ id: "content/source/" + HIDDEN_ID, title: "ALPHA SECRET HIDDEN TITLE", page_class: "source", lifecycle: "suppressed", links: ["pages/cooling"] });
    });
    await ready();
    await waitFor(() => expect(document.body.textContent).toMatch(/a source that is hidden or no longer available/));
    const seenText = document.body.textContent + " " + Array.from(document.querySelectorAll("[aria-label],[title]")).map((e) => e.getAttribute("aria-label") + " " + e.getAttribute("title")).join(" ");
    expect(seenText).not.toMatch(/ALPHA SECRET|c0de0000-0000-4000-8000-0000000000ff|0000000000ff/);
    expect(document.querySelector('[data-testid="fd-open"]')).toBeNull();
  });
});

describe("failures say what happened, never the server's words", () => {
  it("a failed read shows one fixed sentence and Try again; a hostile body and a 403 body never reach the page", async () => {
    for (const status of [500, 403, 404]) {
      await boot("/library/for-document", () => lockA(2));
      failHubs = { status, body: { error: "HOSTILE-SERVER-TEXT secret=1" } };
      cleanup(); wire(); render(<App />);
      await waitFor(() => expect(screen.getByTestId("fd-err")).toBeTruthy());
      expect(document.body.textContent).not.toMatch(/HOSTILE|secret/);
      failHubs = null;
      fireEvent.click(within(screen.getByTestId("fd-err")).getByRole("button", { name: /try again/i }));
      await ready();
      expect(screen.queryByTestId("fd-err")).toBeNull();
    }
  });
  it("a failed add says the fixed sentence for its status; 403 and 500 bodies are never shown; the gap list is unchanged", async () => {
    await boot("/library/for-document", () => lockA(2));
    await ready();
    await screen.findAllByTestId("fd-gap");
    pickGap("ZETA Cooling");
    for (const status of [403, 500]) {
      failAdd = { status, body: { error: "HOSTILE-ADD-TEXT" } };
      fireEvent.click(screen.getByTestId("fd-add"));
      await waitFor(() => expect(screen.getByTestId("fd-note")).toBeTruthy());
      expect(document.body.textContent).not.toMatch(/HOSTILE/);
      expect(screen.getByTestId("fd-note").textContent).toMatch(/Could not add that gap/);
      await waitFor(() => expect((screen.getByTestId("fd-add") as HTMLButtonElement).disabled).toBe(false));
    }
    expect(gaps.rows()).toHaveLength(0);
  });
});

describe("acceptance 5: two identities", () => {
  it("bob locked on his own document sees his own topics and gaps and nothing of alice's", async () => {
    await boot("/library/for-document", () => { lib.plantAccount("bob", "ui.locked_document", BRAVO); who = "bob"; });
    await ready();
    await screen.findAllByTestId("fd-gap");
    expect(document.body.textContent).toMatch(/BRAVO/);
    expect(document.body.textContent).not.toMatch(/ZETA|ALPHA|Heat pipes/);
    expect(reads(/path=documents%2Fk-a|k-a/).length).toBe(0);
  });
  it("alice's graph, a gap she picked and her note are gone when bob is on the page with no reload, and the switch writes nothing", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await boot("/library/for-document", () => lockA(2));
      await ready();
      await screen.findAllByTestId("fd-gap");
      pickGap("ZETA Cooling");
      failAdd = { status: 500, body: {} };
      fireEvent.click(screen.getByTestId("fd-add"));
      await waitFor(() => expect(screen.getByTestId("fd-note")).toBeTruthy());
      const writes = seen.filter((r) => r.method !== "GET").length;
      who = "bob";
      await act(async () => { await advanceFake(30500); });
      await waitFor(() => expect(screen.getByTestId("avatar").textContent).toBe("BB"));
      await waitFor(() => expect(screen.queryByTestId("fd-node")).toBeNull());
      expect(document.body.textContent).not.toMatch(/ZETA|Heat pipes|Could not add/);
      expect(screen.queryByTestId("fd-note")).toBeNull();
      expect(seen.filter((r) => r.method !== "GET").length).toBe(writes);
      expect(screen.getByTestId("fd-lock")).toBeTruthy(); // bob locked nothing
    } finally { vi.useRealTimers(); }
  });
  it("subject changes WITHOUT resetState (the shell's copy of the account still says alice's): the tab for bob starts over, and alice's pick and note are gone", async () => {
    await boot("/library/for-document", () => lockA(2));
    await ready();
    cleanup(); // the account stays loaded in the module, as if the shell had not noticed the new person yet
    const view = render(<ForDocument subject={A.sub} whoAnswered />);
    await screen.findAllByTestId("fd-gap");
    pickGap("ZETA Cooling");
    failAdd = { status: 500, body: {} };
    fireEvent.click(screen.getByTestId("fd-add"));
    await waitFor(() => expect(screen.getByTestId("fd-note")).toBeTruthy());
    who = "bob";
    view.rerender(<ForDocument subject={B.sub} whoAnswered />);
    expect(screen.queryByTestId("fd-note")).toBeNull();
    expect(screen.queryByTestId("fd-detail")).toBeNull();
    expect(document.body.textContent).not.toMatch(/Could not add|ZETA Cooling relate/);
    await waitFor(() => expect(screen.queryByTestId("fd-reading")).toBeNull());
    expect(document.body.textContent).not.toMatch(/ZETA|Heat pipes/); // bob reading alice's document path is a missing one: one fixed sentence
    expect(screen.getByTestId("fd-err").textContent).toMatch(/not available/);
  });
  it("a write is never sent for the next person: the page re-asks who is signed in first, and sends nothing when it is not the person the tab was opened for", async () => {
    await boot("/library/for-document", () => lockA(2));
    await ready();
    await screen.findAllByTestId("fd-gap");
    pickGap("ZETA Cooling");
    who = "bob"; // the shell has not noticed yet (its read runs on a timer)
    fireEvent.click(screen.getByTestId("fd-add"));
    await waitFor(() => expect(screen.getByTestId("fd-note").textContent).toMatch(/could not confirm that you are still the person/));
    expect(gapPosts()).toHaveLength(0);
  });
  it("a person change while the add is on its way drops the answer: bob never sees alice's 'On your list'", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await boot("/library/for-document", () => lockA(2));
      await ready();
      await screen.findAllByTestId("fd-gap");
      pickGap("ZETA Cooling");
      let release!: () => void;
      holdAdd = new Promise<void>((r) => { release = r; });
      fireEvent.click(screen.getByTestId("fd-add"));
      await waitFor(() => expect(gapPosts().length).toBe(1));
      who = "bob";
      await act(async () => { await advanceFake(30500); });
      await waitFor(() => expect(screen.getByTestId("avatar").textContent).toBe("BB"));
      release();
      await act(async () => { await advanceFake(2000); });
      expect(screen.queryByTestId("fd-on-list")).toBeNull();
      expect(document.body.textContent).not.toMatch(/On your list|ZETA/);
    } finally { vi.useRealTimers(); }
  });
});

describe("what the page keeps and the controls it uses", () => {
  it("no title in the page title or the browser's storage; no select or datalist", async () => {
    await boot("/library/for-document", () => lockA(2));
    await ready();
    await screen.findAllByTestId("fd-gap");
    pickGap("ZETA Cooling");
    expect(document.title).not.toMatch(/ZETA|ALPHA|Cooling/);
    expect(JSON.stringify({ ...window.localStorage })).not.toMatch(/ZETA|ALPHA|Cooling|Heat pipes/);
    expect(JSON.stringify({ ...window.sessionStorage })).not.toMatch(/ZETA|ALPHA|Cooling|Heat pipes/);
    expect(document.querySelector("select, datalist")).toBeNull();
  });
  it("sends nothing to any model: every request is a read of the workbench, and the only write is the gap", async () => {
    await boot("/library/for-document", () => lockA(2));
    await ready();
    await screen.findAllByTestId("fd-gap");
    pickGap("ZETA Cooling");
    fireEvent.click(screen.getByTestId("fd-add"));
    await waitFor(() => expect(screen.getByTestId("fd-on-list")).toBeTruthy());
    expect(seen.filter((r) => r.method !== "GET").map((r) => r.method + " " + r.url)).toEqual(["POST /workbench/contract/gaps"]);
    expect(seen.filter((r) => /llm|chat\/completions|research\/start|gaps\/research|podcast|episode/.test(r.url))).toEqual([]);
    // no claim's words are ever read (a claim drawn from a private report is its owner's): no claims read, no library read
    expect(seen.filter((r) => /contract\/claims|contract\/library\//.test(r.url))).toEqual([]);
  });
  it("the source of the tab holds no storage or model call, and its stylesheet is scoped under .library .fordoc", () => {
    const code = ["ForDocument.tsx", "fordoc-data.ts", "fordoc-model.ts"].map((f) => readFileSync("src/screens/library/" + f, "utf8")).join("\n");
    expect(code).not.toMatch(/localStorage|sessionStorage|indexedDB|document\.cookie|document\.title|<select|<datalist/);
    expect(code).not.toMatch(/gaps\/research|researchGaps|completions/);
    expect(code).not.toMatch(/\be\.message\b/);
  });
});

describe("rwr-fordoc-distinct: the side panel counts distinct references", () => {
  it("a hub that lists one source twice says 2 references (not 3), lists each row once and never warns of a duplicate key", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    await boot("/library/for-document", () => lockA(2), 0, (l) => [...l, l[0]]);
    await ready();
    await screen.findAllByTestId("fd-gap");
    pickGap("ZETA Cooling");
    const a = within(screen.getByTestId("fd-side-a"));
    expect(a.getAllByTestId("fd-side-row").map((b) => b.textContent)).toEqual(["ZETA Heatsink Handbook", "ZETA Fan Curve Study"]);
    expect(screen.getByTestId("fd-side-a").textContent).toMatch(/ZETA Cooling: 2 references of yours/);
    expect(a.queryByTestId("fd-side-more")).toBeNull();
    expect(err.mock.calls.some((c) => /same key|unique "key"/.test(String(c[0])))).toBe(false);
    err.mockRestore();
  });
  it("N more counts distinct undrawn items only: 12 distinct (2 not drawn) plus a repeat of one of them is 2 more, not 3", async () => {
    // 2 planted + 10 extra = 12 distinct; 10 are drawn; the repeat is of an undrawn one
    await boot("/library/for-document", () => lockA(2), 10, (l) => [...l, l[11]]);
    await ready();
    await screen.findAllByTestId("fd-gap");
    pickGap("ZETA Cooling");
    expect(screen.getByTestId("fd-side-a").textContent).toMatch(/12 references of yours/);
    expect(within(screen.getByTestId("fd-side-a")).getByTestId("fd-side-more").textContent).toMatch(/^2 more references/);
  });
});
