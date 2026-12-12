// rwr-doc-topics adversarial cases: the tester attempt-1 probes (P1-P10) adopted, plus the attempt-2 cases at the end. Same two fakes as test/topics.test.tsx.
import { describe, it, expect, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within, act } from "@testing-library/react";
import { App } from "../src/App";
import { DocumentScreen } from "../src/screens/documents/DocumentScreen";
import { ToastProvider } from "../src/shell/Toast";
import { parseRoute } from "../src/lib/router";
import { setFetcher, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { createFake, PEOPLE, uid } from "../e2e/docs-fake.mjs";
import { createGapsFake } from "../e2e/gaps-fake.mjs";

const NOW = Date.now();
const docs = createFake({ now: () => NOW });
const gaps = createGapsFake({ ownsDocument: (w, p) => docs.db().docs.get(p)?.owner === w.sub, isListed: (_w, p) => docs.db().docs.has(p), now: () => NOW });
let who: "alice" | "bob" = "alice";
let bodies: { method: string; url: string; body: any; who: string }[] = [];
let holdPost: null | Promise<void> = null;
let extraCards: any[] | null = null;
const CPU = "documents/k-a/Hardware/cpu.md";
const BRAVO = "documents/k-b/bravo.md";
const href = (p: string) => "/documents/d/" + uid(p);
const A = PEOPLE.alice, B = PEOPLE.bob;
const S1 = "5e550000-0000-4000-8000-000000000001";
const S9 = "5e550000-0000-4000-8000-000000000009";
const SB = "5e550000-0000-4000-8000-0000000000b1";
const SRC1 = "c0de0000-0000-4000-8000-000000000001";
const MARK = "PRIVATE-TOPIC-MARKER-5512";
const PAIR = `How does "Heat pipes" relate to "Fan curves"?`;
const hub = (slug: string, title: string, links: { kind: string; id: string }[]) => ({
  centre: { slug, title, page_class: "entity", in_degree: 3, lifecycle: null }, seeds: links.map((l) => "content/source/" + l.id), links,
  sources: 4, thin: false, contested: false, contested_claims: [], why: [],
});
const plant = () => {
  gaps.plantSourceTitle(SRC1, `ZETA Heatsink ${MARK}`, A.sub);
  gaps.plantHubs(A, CPU, [hub("pages/cooling", `ZETA Cooling ${MARK}`, [{ kind: "source", id: SRC1 }])]);
  gaps.plantPage({ id: "pages/cooling", title: `ZETA Cooling ${MARK}`, links: [] });
  gaps.plantSession({ owner_sub: A.sub, path: CPU, id: S1, needs: [] });
  gaps.plantCard({ owner_sub: A.sub, id: S1, tree: [{ id: "7a000000-0000-4000-8000-000000000001", branch_kind: "interhub", open: true, query: PAIR }] });
  gaps.plantHubs(B, BRAVO, [hub("pages/brakes", "BRAVO Brakes", [])]);
  gaps.plantSession({ owner_sub: B.sub, path: BRAVO, id: SB, needs: [] });
  gaps.plantCard({ owner_sub: B.sub, id: SB, tree: [{ id: "7b000000-0000-4000-8000-000000000001", branch_kind: "interhub", open: true, query: `How does "BRAVO a" relate to "BRAVO b"?` }] });
};
function stub() {
  bodies = [];
  setFetcher(async (u, init) => {
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    bodies.push({ method, url: u, body, who });
    const j = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
    const path = u.split("?")[0];
    const me = PEOPLE[who];
    if (path === "/workbench/workspace/whoami") return j({ subject_sub: me.sub, actor_sub: me.sub, name: me.name });
    if (path === "/workbench/auth/me") return j({ mode: "forward-auth", kind: "user", subject_sub: me.sub });
    if (path === "/workbench/settings") return j({ settings: [] });
    if (extraCards && path === "/workbench/contract/sessions") return j({ sessions: extraCards });
    if (holdPost && method === "POST" && path === "/workbench/contract/gaps") await holdPost;
    const g = gaps.handle(me, method, u, body ?? {});
    if (g) return j(g.body, g.status);
    const r = docs.handle(who, method, u, body ?? {});
    if (r) return j(r.body, r.status);
    if (path === "/workbench/contract/sessions") return j({ sessions: [] });
    if (path === "/workbench/intake/jobs") return j({ jobs: [] });
    if (path === "/workbench/contract/cleanup/sources") return j({ sources: [], total: 0 });
    if (path === "/workbench/contract/cleanup/reopen-candidates") return j({ candidates: [] });
    return j({ error: "not found" }, 404);
  });
}
const openDoc = async (p = CPU) => {
  window.history.pushState({}, "", href(p));
  render(<App />);
  await waitFor(() => expect(screen.getByTestId("doc-editor").querySelector(".cm-content")).toBeTruthy());
  await waitFor(() => expect(screen.getByTestId("doc-version").textContent).toMatch(/^v\d/));
  fireEvent.click(screen.getByTestId("dtab-topics"));
};
const panel = () => screen.getByTestId("dpanel-topics");
const gapPosts = () => bodies.filter((b) => b.method === "POST" && b.url === "/workbench/contract/gaps");
const settled = () => waitFor(() => expect(panel().querySelector("[data-testid=tpc-between],[data-testid=tpc-between-none]")).toBeTruthy());

beforeEach(() => {
  cleanup(); clearRequestLog(); resetState(); docs.reset(); gaps.reset(); who = "alice"; holdPost = null; extraCards = null;
  window.localStorage.clear(); window.sessionStorage.clear();
  window.history.pushState({}, "", "/");
  stub();
});

describe("tester probes", () => {
  it("P1 a gap from the SAME person's run on ANOTHER document is not listed on this one", async () => {
    plant();
    gaps.plantCard({ owner_sub: A.sub, id: S9, tree: [{ id: "7a000000-0000-4000-8000-000000000009", branch_kind: "interhub", open: true, query: "OTHERDOC pair" }] });
    await openDoc();
    await settled();
    await waitFor(() => expect(panel().textContent).toContain(PAIR));
    expect(panel().textContent).not.toContain("OTHERDOC pair");
  });
  it("P2 a non-mine card whose id IS one of this document's runs and whose text is NOT blank is not listed (the mine filter on its own)", async () => {
    plant();
    extraCards = [{ id: S1, mine: false, can_act: true, tree: [{ id: "x", branch_kind: "interhub", open: true, query: "SERVICE pair visible to admin" }] }];
    await openDoc();
    await settled();
    expect(panel().textContent).not.toContain("SERVICE pair");
  });
  it("P3 run ids compare case-insensitively (an upper-case card id of this document's run is still listed)", async () => {
    plant();
    extraCards = [{ id: S1.toUpperCase(), mine: true, can_act: true, tree: [{ id: "x", branch_kind: "interhub", open: true, query: PAIR }] }];
    await openDoc();
    await settled();
    await waitFor(() => expect(panel().textContent).toContain(PAIR));
  });
  it("P4 a double press on Add as a gap sends ONE write", async () => {
    plant();
    let release!: () => void;
    holdPost = new Promise<void>((r) => (release = r));
    await openDoc();
    await waitFor(() => expect(within(panel()).getByTestId("tpc-add")).toBeTruthy());
    const btn = within(panel()).getByTestId("tpc-add");
    act(() => { btn.dispatchEvent(new MouseEvent("click", { bubbles: true })); btn.dispatchEvent(new MouseEvent("click", { bubbles: true })); btn.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    await waitFor(() => expect((within(panel()).getByTestId("tpc-add") as HTMLButtonElement).disabled).toBe(true));
    fireEvent.click(within(panel()).getByTestId("tpc-add"));
    release();
    await waitFor(() => expect(screen.getByTestId("tpc-on-list")).toBeTruthy());
    await waitFor(() => expect(gapPosts().length).toBe(1));
    expect(gaps.rows().length).toBe(1);
  });
  it("P5 a person change while an add is in flight leaves no note or row of alice under bob", async () => {
    plant();
    let release!: () => void;
    holdPost = new Promise<void>((r) => (release = r));
    window.history.pushState({}, "", href(CPU));
    const route = () => ({ route: parseRoute(window.location.pathname), params: { ref: uid(CPU) }, whoAnswered: true });
    const ui = (subject: string) => <ToastProvider><DocumentScreen {...route()} subject={subject} /></ToastProvider>;
    const r = render(ui("u-alice"));
    await waitFor(() => expect(screen.getByTestId("doc-editor").querySelector(".cm-content")).toBeTruthy());
    fireEvent.click(screen.getByTestId("dtab-topics"));
    await waitFor(() => expect(within(panel()).getByTestId("tpc-add")).toBeTruthy());
    fireEvent.click(within(panel()).getByTestId("tpc-add"));
    await waitFor(() => expect(gapPosts().length).toBe(1));
    who = "bob";
    act(() => resetState());
    r.rerender(ui("u-bob"));
    release();
    await waitFor(() => expect(screen.getByTestId("doc-gone")).toBeTruthy());
    await new Promise((res) => setTimeout(res, 300));
    expect(document.body.innerHTML).not.toMatch(new RegExp(`${MARK}|ZETA|Heat pipes|On your list`));
    expect(bodies.filter((b) => b.who === "bob" && b.url.includes("k-a")).length).toBe(0);
  });
  it("P6 a 409 for a gap researching right now is named as the existing gap and adds nothing", async () => {
    plant();
    await openDoc();
    await waitFor(() => expect(within(panel()).getByTestId("tpc-add")).toBeTruthy());
    gaps.plantGap(A, { path: CPU, text: PAIR.toUpperCase(), origin: "user", state: "researching" });
    fireEvent.click(within(panel()).getByTestId("tpc-add"));
    await waitFor(() => expect(screen.getByTestId("tpc-note").textContent).toMatch(/already a gap/i));
    await waitFor(() => expect(screen.getByTestId("tpc-note").textContent).toContain(PAIR.toUpperCase()));
    expect(gaps.rows().length).toBe(1);
  });
  it("P7 a server error on add shows the app's words, never the server's", async () => {
    plant();
    await openDoc();
    await waitFor(() => expect(within(panel()).getByTestId("tpc-add")).toBeTruthy());
    setFetcher(async (u, init) => {
      const method = init?.method ?? "GET";
      if (method === "POST" && u.startsWith("/workbench/contract/gaps")) return new Response(JSON.stringify({ error: `db exploded for ${MARK} u-bob` }), { status: 500 });
      const path = u.split("?")[0];
      if (path === "/workbench/workspace/whoami") return new Response(JSON.stringify({ subject_sub: A.sub, actor_sub: A.sub, name: A.name }));
      const g = gaps.handle(A, method, u, {});
      if (g) return new Response(JSON.stringify(g.body), { status: g.status });
      const r = docs.handle("alice", method, u, {});
      if (r) return new Response(JSON.stringify(r.body), { status: r.status });
      return new Response(JSON.stringify({ sessions: [], settings: [] }));
    });
    fireEvent.click(within(panel()).getByTestId("tpc-add"));
    await waitFor(() => expect(screen.getByTestId("tpc-note")).toBeTruthy());
    expect(screen.getByTestId("tpc-note").textContent).not.toMatch(/exploded|u-bob/);
  });
  it("P9 a document citing one source whose leaf page has no neighbour: the hub centre is that seed, titled by hub.ts:63 as the bare id - no uuid on the page", async () => {
    gaps.plantSourceTitle(SRC1, "Lone Source Title", A.sub);
    // exactly what documents/hub.ts:63 returns for a seed with no neighbour: centre slug = seed, title = seed.split("/").pop()
    gaps.plantHubs(A, CPU, [{ centre: { slug: "content/source/" + SRC1, title: SRC1, page_class: null, in_degree: 0, lifecycle: null }, seeds: ["content/source/" + SRC1], links: [{ kind: "source", id: SRC1 }], sources: 1, thin: true, contested: false, contested_claims: [], why: [] }]);
    await openDoc();
    await settled();
    console.log("P9TEXT " + panel().textContent);
    await waitFor(() => expect(panel().textContent).toContain("Lone Source Title"));
    expect(document.body.innerHTML).not.toMatch(/c0de0000-0000/);
  });
  it("P10 a page link to a source leaf page (content/source/<uuid>) is not named by its bare id", async () => {
    gaps.plantHubs(A, CPU, [hub("pages/cooling", "ZETA Cooling", [{ kind: "page", id: "content/source/" + SRC1 }])]);
    await openDoc();
    await settled();
    console.log("P10TEXT " + panel().textContent);
    expect(document.body.innerHTML).not.toMatch(/c0de0000-0000/);
  });
  it("P8 bob on alice's document address: no topic read is made and nothing of alice shows", async () => {
    plant();
    who = "bob";
    window.history.pushState({}, "", href(CPU));
    render(<App />);
    await new Promise((res) => setTimeout(res, 800));
    expect(document.body.innerHTML).not.toMatch(new RegExp(`${MARK}|ZETA|Heat pipes`));
  });
  it("A1 (attempt 2) a neighbour page titled by a bare id is named neutrally, never by the id", async () => {
    const SRC2 = "c0de0000-0000-4000-8000-000000000002";
    plant();
    gaps.plantPage({ id: "content/source/" + SRC2, title: SRC2, links: ["pages/cooling"] });
    await openDoc();
    await settled();
    await waitFor(() => expect(within(panel()).getAllByTestId("tpc-near").map((x) => x.textContent).join("|")).toMatch(/a source page/)); // the page is there, named neutrally
    expect(document.body.innerHTML).not.toMatch(/c0de0000-0000/);
  });
  it("A2 (attempt 2) a page link to a source leaf page of a source the reader cannot open says so", async () => {
    gaps.plantSourceTitle(SRC1, "Someone else source", B.sub);
    gaps.plantHubs(A, CPU, [hub("pages/cooling", "ZETA Cooling", [{ kind: "page", id: "content/source/" + SRC1 }])]);
    await openDoc();
    await settled();
    await waitFor(() => expect(within(panel()).getByTestId("tpc-via").textContent).toMatch(/a source you cannot open/));
    expect(document.body.innerHTML).not.toMatch(/c0de0000-0000/);
  });
  it("A3 (attempt 2) a lone seed hub is titled by the reference title it was read through, and a report likewise", async () => {
    const REP = "c0de0000-0000-4000-8000-0000000000e1";
    gaps.plantSourceTitle(SRC1, "Lone Source Title", A.sub);
    gaps.plantSourceTitle(REP, "Lone Report Title", A.sub);
    const lone = (id: string, kind: string) => ({ centre: { slug: "content/source/" + id, title: id, page_class: null, in_degree: 0, lifecycle: null }, seeds: ["content/source/" + id], links: [{ kind, id }], sources: 1, thin: true, contested: false, contested_claims: [], why: [] });
    gaps.plantHubs(A, CPU, [lone(SRC1, "source"), lone(REP, "report")]);
    await openDoc();
    await settled();
    const titles = within(panel()).getAllByTestId("tpc-hub").map((h) => h.querySelector(".tpc-title")!.textContent);
    expect(titles).toEqual(["Lone Source Title", "Lone Report Title"]);
    expect(document.body.innerHTML).not.toMatch(/c0de0000-0000/);
  });
  it("A4 (attempt 2) a lone seed hub whose source cannot be opened gets a neutral title", async () => {
    gaps.plantSourceTitle(SRC1, "Hidden", B.sub);
    gaps.plantHubs(A, CPU, [{ centre: { slug: "content/source/" + SRC1, title: SRC1, page_class: null, in_degree: 0, lifecycle: null }, seeds: ["content/source/" + SRC1], links: [{ kind: "source", id: SRC1 }], sources: 1, thin: true, contested: false, contested_claims: [], why: [] }]);
    await openDoc();
    await settled();
    await waitFor(() => expect(within(panel()).getAllByTestId("tpc-hub")[0].querySelector(".tpc-title")!.textContent).toMatch(/a source you cannot open/));
    expect(document.body.innerHTML).not.toMatch(/c0de0000-0000/);
  });
  it("A5 (attempt 2) a gap already covered is named as covered, not offered again, and nothing is sent", async () => {
    plant();
    gaps.plantGap(A, { path: CPU, text: PAIR, origin: "user", state: "covered" });
    await openDoc();
    await settled();
    expect(screen.queryByTestId("tpc-add")).toBeNull();
    await waitFor(() => expect(screen.getByTestId("tpc-on-list").textContent).toMatch(/already covered/i));
    expect(gapPosts()).toEqual([]);
  });
});
