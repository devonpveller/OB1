// The Topics tab of the document screen (rwr-doc-topics), against the shared fakes: the documents back end (e2e/docs-fake.mjs) and the
// gaps / hub-context / neighbours / session-card back end (e2e/gaps-fake.mjs), the same two the e2e stub runs. One describe per
// acceptance item of the anchor.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { readFileSync } from "node:fs";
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
let failHubs = false;
let lockedPath: string | null = null;
const CPU = "documents/k-a/Hardware/cpu.md";
const BRAVO = "documents/k-b/bravo.md";
const href = (p: string) => "/documents/d/" + uid(p);
const A = PEOPLE.alice, B = PEOPLE.bob;
const S1 = "5e550000-0000-4000-8000-000000000001";
const SB = "5e550000-0000-4000-8000-0000000000b1";
const SRC1 = "c0de0000-0000-4000-8000-000000000001";
const SRC2 = "c0de0000-0000-4000-8000-000000000002";
const MARK = "PRIVATE-TOPIC-MARKER-5512";
const PAIR = `How does "Heat pipes" relate to "Fan curves"?`;

const hub = (slug: string, title: string, links: { kind: string; id: string }[], extra: any = {}) => ({
  centre: { slug, title, page_class: "entity", in_degree: 3, lifecycle: null }, seeds: links.map((l) => "content/source/" + l.id), links,
  sources: 4, thin: false, contested: false, contested_claims: [], why: ["4 source pages around the centre"], ...extra,
});
const plant = () => {
  gaps.plantSourceTitle(SRC1, `ZETA Heatsink Handbook ${MARK}`, A.sub);
  gaps.plantSourceTitle(SRC2, "ZETA Fan Curve Study", A.sub);
  gaps.plantHubs(A, CPU, [
    hub("pages/cooling", `ZETA Cooling ${MARK}`, [{ kind: "source", id: SRC1 }, { kind: "source", id: SRC2 }], { thin: true, sources: 2, why: ["2 source page(s) around the centre (thin below 3)"] }),
    hub("pages/noise", "ZETA Acoustics", [{ kind: "claim", id: "d0000000-0000-4000-8000-000000000009" }], { contested: true }),
  ]);
  gaps.plantPage({ id: "pages/cooling", title: `ZETA Cooling ${MARK}`, links: ["pages/thermal-paste", "pages/noise", "pages/alpha-private"] });
  gaps.plantPage({ id: "pages/noise", title: "ZETA Acoustics", links: [] });
  gaps.plantPage({ id: "pages/thermal-paste", title: "ZETA Thermal Paste", links: [] });
  gaps.plantPage({ id: "pages/alpha-private", title: `ALPHA shared page ${MARK}`, links: [] });
  gaps.plantSession({ owner_sub: A.sub, path: CPU, id: S1, needs: [] });
  gaps.plantCard({ owner_sub: A.sub, id: S1, tree: [
    { id: "7a000000-0000-4000-8000-000000000001", branch_kind: "interhub", open: true, query: PAIR },
    { id: "7a000000-0000-4000-8000-000000000002", branch_kind: "interhub", open: false, query: "ALPHA closed interhub" },
    { id: "7a000000-0000-4000-8000-000000000003", branch_kind: "gap", open: true, query: "ALPHA per-claim gap" },
  ] });
  // bob has his own document, hub, session and card
  gaps.plantHubs(B, BRAVO, [hub("pages/brakes", "BRAVO Brakes", [{ kind: "source", id: SRC2 }])]);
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
    if (path === "/workbench/settings") return j({ settings: lockedPath ? [{ key: "ui.locked_document", value: lockedPath, version: 1 }] : [] });
    if (failHubs && path === "/workbench/contract/documents/coverage") return j({ error: "internal" }, 500);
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
const openDoc = async (p = CPU, tab = true) => {
  window.history.pushState({}, "", href(p));
  render(<App />);
  await waitFor(() => expect(screen.getByTestId("doc-editor").querySelector(".cm-content")).toBeTruthy());
  await waitFor(() => expect(screen.getByTestId("doc-version").textContent).toMatch(/^v\d/));
  if (tab) fireEvent.click(screen.getByTestId("dtab-topics"));
};
const panel = () => screen.getByTestId("dpanel-topics");
const gapPosts = () => bodies.filter((b) => b.method === "POST" && b.url === "/workbench/contract/gaps");
const ready = () => waitFor(() => expect(within(panel()).getAllByTestId("tpc-gap").length).toBeGreaterThan(0));

beforeEach(() => {
  cleanup(); clearRequestLog(); resetState(); docs.reset(); gaps.reset(); who = "alice"; failHubs = false; lockedPath = null;
  window.localStorage.clear(); window.sessionStorage.clear();
  window.history.pushState({}, "", "/");
  stub();
});
afterEach(() => { vi.restoreAllMocks(); });

describe("the tab lists the topics the document touches, nearby topics and the gaps between topics", () => {
  it("shows each touched topic with its markers, the nearby ones the document does not touch, and the open inter-topic gaps of its own runs only", async () => {
    plant();
    await openDoc();
    await ready();
    const hubs = within(screen.getByTestId("tpc-hubs")).getAllByTestId("tpc-hub");
    expect(hubs.length).toBe(2);
    expect(hubs[0].textContent).toMatch(/thin: few sources/);
    expect(hubs[1].textContent).toMatch(/contested/);
    // nearby: the thermal paste page; not the topics the document already touches, not the centre itself
    const near = within(screen.getByTestId("tpc-nearby")).getAllByTestId("tpc-near").map((x) => x.textContent);
    expect(near.length).toBe(2); // thermal paste, and the shared page that carries the ALPHA marker (the wiki is shared: no owner filter)
    expect(near.join("|")).toMatch(/ZETA Thermal Paste/);
    expect(near.join("|")).not.toMatch(/ZETA Acoustics/);
    // between: only the open interhub branch (not a closed one, not a per-claim gap)
    const gapsShown = within(screen.getByTestId("tpc-between")).getAllByTestId("tpc-gap");
    expect(gapsShown.length).toBe(1);
    expect(gapsShown[0].textContent).toContain(PAIR);
    expect(panel().textContent).not.toMatch(/closed interhub|per-claim gap/);
  });
  it("says so plainly for a document that touches no topic, and when the read fails (with a retry that works)", async () => {
    await openDoc();
    await waitFor(() => expect(screen.getByTestId("tpc-none")).toBeTruthy());
    cleanup(); failHubs = true; stub();
    await openDoc();
    await waitFor(() => expect(screen.getByTestId("tpc-err")).toBeTruthy());
    expect(screen.getByTestId("tpc-err").textContent).not.toMatch(/internal/);
    failHubs = false;
    fireEvent.click(within(screen.getByTestId("tpc-err")).getByRole("button", { name: /try again/i }));
    await waitFor(() => expect(screen.getByTestId("tpc-none")).toBeTruthy());
  });
});

describe("a topic reached through a reference names that reference", () => {
  it("each topic says which sources of the document led to it, by title; a claim is named as a claim", async () => {
    plant();
    await openDoc();
    await ready();
    const via = within(screen.getByTestId("tpc-hubs")).getAllByTestId("tpc-via").map((x) => x.textContent);
    expect(via[0]).toContain(`ZETA Heatsink Handbook ${MARK}`);
    expect(via[0]).toContain("ZETA Fan Curve Study");
    expect(via[1]).toMatch(/a claim you cite/);
    expect(document.body.innerHTML).not.toMatch(/c0de0000-0000|d0000000-0000/); // no bare ids on the page
  });
  it("a source that cannot be opened is named as that, not by its id", async () => {
    plant();
    gaps.plantSourceTitle(SRC1, "Someone else's source", B.sub);
    await openDoc();
    await ready();
    await waitFor(() => expect(within(screen.getByTestId("tpc-hubs")).getAllByTestId("tpc-via")[0].textContent).toMatch(/a source you cannot open/));
  });
});

describe("adding an inter-topic gap that already exists shows the existing gap and adds nothing", () => {
  it("Add as a gap adds one gap of origin topic and the tab then says it is on the list", async () => {
    plant();
    await openDoc();
    await ready();
    fireEvent.click(within(panel()).getByTestId("tpc-add"));
    await waitFor(() => expect(screen.getByTestId("tpc-on-list")).toBeTruthy());
    await waitFor(() => expect(gapPosts().length).toBe(1));
    await waitFor(() => expect(gapPosts()[0].body).toEqual({ path: CPU, text: PAIR, origin: "topic" }));
    expect(gaps.rows().filter((r) => r.owner_sub === A.sub).map((r) => r.origin)).toEqual(["topic"]);
    // and Coverage lists it
    fireEvent.click(screen.getByTestId("dtab-coverage"));
    await waitFor(() => expect(screen.getByTestId("cov-mine").textContent).toContain(PAIR));
    await waitFor(() => expect(screen.getByTestId("dtab-coverage").textContent).toBe("Coverage 1 open"));
  });
  it("a text already on the Coverage list is shown as that gap and nothing is sent (even worded with other case and marks)", async () => {
    plant();
    gaps.plantGap(A, { path: CPU, text: `how does "heat pipes" relate to "fan curves"`, origin: "user" });
    await openDoc();
    await ready();
    await waitFor(() => expect(screen.queryByTestId("tpc-add")).toBeNull()); // the Coverage list has it: no button
    await waitFor(() => expect(screen.getByTestId("tpc-on-list").textContent).toMatch(/already on your list/i));
    expect(gapPosts()).toEqual([]);
    expect(gaps.rows().length).toBe(1);
  });
  it("when the Coverage list was not up to date, the server's 409 is shown as the existing gap and still adds nothing", async () => {
    plant();
    await openDoc();
    await ready();
    gaps.plantGap(A, { path: CPU, text: `  ${PAIR} `, origin: "user" }); // added behind the page's back (a second tab)
    fireEvent.click(within(panel()).getByTestId("tpc-add"));
    await waitFor(() => expect(screen.getByTestId("tpc-note").textContent).toMatch(/already a gap/i));
    await waitFor(() => expect(screen.getByTestId("tpc-note").textContent).toContain(PAIR));
    expect(gaps.rows().length).toBe(1);
  });
  it("a gap dismissed earlier from a topic is named as dismissed, not added again", async () => {
    plant();
    gaps.plantGap(A, { path: CPU, text: PAIR, origin: "topic", state: "dismissed" });
    await openDoc();
    await ready();
    fireEvent.click(within(panel()).getByTestId("tpc-add"));
    await waitFor(() => expect(screen.getByTestId("tpc-note").textContent).toMatch(/dismissed this gap earlier/i));
    expect(gaps.rows().length).toBe(1);
  });
  it("nothing is added by itself: opening the tab sends no write", async () => {
    plant();
    await openDoc();
    await ready();
    expect(bodies.filter((b) => b.method !== "GET" && b.url.startsWith("/workbench/contract/gaps"))).toEqual([]);
  });
});

describe("See the gaps on the map opens Library > For my document only for the document that is locked (rwr-lib-fordoc review 1, B1)", () => {
  const mapLinks = () => Array.from(panel().querySelectorAll("a[href='/library/for-document']"));
  it("this document is the locked one: the link is there and the tab it opens draws THIS document's topics", async () => {
    lockedPath = CPU;
    plant();
    await openDoc();
    await ready();
    await waitFor(() => expect(mapLinks().length).toBe(1));
    expect(mapLinks()[0].textContent).toMatch(/see the gaps on the map/i);
    fireEvent.click(mapLinks()[0]);
    await waitFor(() => expect(screen.getByTestId("fd").getAttribute("data-ready")).toBe("true"));
    expect(screen.getByTestId("fd-doc-name").textContent).toMatch(/ALPHA Upgrading the CPU/);
    expect(document.body.textContent).toMatch(/ZETA Cooling/);
  });
  it("another document of mine is open while X is locked: no link (it would open the locked document's map, not this one)", async () => {
    lockedPath = "documents/k-a/Stack/gateway.md";
    plant();
    await openDoc();
    await ready();
    await waitFor(() => expect(screen.getByTestId("dpanel-topics")).toBeTruthy());
    await new Promise((r) => setTimeout(r, 300));
    expect(mapLinks()).toHaveLength(0);
    expect(panel().textContent).not.toMatch(/see the gaps on the map/i);
  });
  it("nothing is locked: no link", async () => {
    plant();
    await openDoc();
    await ready();
    await new Promise((r) => setTimeout(r, 300));
    expect(mapLinks()).toHaveLength(0);
  });
});

describe("two identities: bob never sees alice's topics, hubs, pages, gaps, counts or messages", () => {
  it("bob on his own document sees only his own topic and gap, and no trace of alice's marker on the page or in what was sent", async () => {
    plant();
    who = "bob";
    await openDoc(BRAVO);
    await waitFor(() => expect(within(panel()).getAllByTestId("tpc-gap").length).toBe(1));
    await waitFor(() => expect(panel().textContent).toMatch(/BRAVO Brakes/));
    await waitFor(() => expect(panel().textContent).toMatch(/BRAVO a/));
    expect(document.body.innerHTML).not.toMatch(new RegExp(`${MARK}|ALPHA|ZETA`));
    expect(JSON.stringify(bodies.filter((b) => b.who === "bob").map((b) => b.url))).not.toContain("k-a");
  });
  it("bob's read of alice's document is the same refusal as a missing one: the same one sentence, no counts, no names", async () => {
    plant();
    who = "bob";
    const read = async (p: string) => {
      const r = await fetch_(`/workbench/contract/documents/coverage?path=${encodeURIComponent(p)}`);
      return r;
    };
    const fetch_ = async (u: string) => {
      const res = await (await import("../src/lib/api")).api("GET", u).then((x) => ({ status: x.status, data: x.data }), (e) => ({ status: e.status, data: e.body }));
      return res;
    };
    const foreign = await read(CPU);
    const missing = await read("documents/k-z/does-not-exist.md");
    expect(foreign.status).toBe(404);
    expect(JSON.stringify(foreign.data)).toBe(JSON.stringify(missing.data));
    expect(JSON.stringify(foreign)).not.toMatch(new RegExp(`${MARK}|ZETA|hubs`));
  });
  it("another person's session card carries no text and is never listed as a gap here, even for a session id this document knows", async () => {
    plant();
    who = "bob";
    gaps.plantSession({ owner_sub: B.sub, path: BRAVO, id: S1, needs: [] }); // bob's document claims alice's run id (a made-up link)
    await openDoc(BRAVO);
    await waitFor(() => expect(within(panel()).getAllByTestId("tpc-gap").length).toBe(1));
    expect(panel().textContent).not.toContain("Heat pipes");
  });
  it("when the person changes without a reload, the notes are gone and nothing of alice is asked under bob", async () => {
    plant();
    gaps.plantGap(A, { path: CPU, text: PAIR, origin: "topic", state: "dismissed" });
    window.history.pushState({}, "", href(CPU));
    const route = () => ({ route: parseRoute(window.location.pathname), params: { ref: uid(CPU) }, whoAnswered: true });
    const ui = (subject: string) => <ToastProvider><DocumentScreen {...route()} subject={subject} /></ToastProvider>;
    const r = render(ui("u-alice"));
    await waitFor(() => expect(screen.getByTestId("doc-editor").querySelector(".cm-content")).toBeTruthy());
    fireEvent.click(screen.getByTestId("dtab-topics"));
    await ready();
    fireEvent.click(within(panel()).getByTestId("tpc-add"));
    await waitFor(() => expect(screen.getByTestId("tpc-note")).toBeTruthy()); // a message bound to alice is up
    who = "bob";
    const n = bodies.length;
    act(() => resetState());
    r.rerender(ui("u-bob"));
    await waitFor(() => expect(screen.getByTestId("doc-gone")).toBeTruthy());
    expect(document.body.innerHTML).not.toMatch(new RegExp(`${MARK}|ZETA|Heat pipes`));
    expect(bodies.slice(n).some((b) => b.method !== "GET" && b.url.includes("contract/gaps"))).toBe(false);
  });
  it("a write after a silent change of person sends nothing under the new session and says so", async () => {
    plant();
    await openDoc();
    await ready();
    who = "bob"; // the session is bob's; this page has not been told
    fireEvent.click(within(panel()).getByTestId("tpc-add"));
    await waitFor(() => expect(screen.getByTestId("tpc-note").textContent).toMatch(/could not confirm that you are still/i));
    expect(gapPosts()).toEqual([]);
  });
});

describe("nothing private in the browser or on shared surfaces", () => {
  it("after reading and adding, the browser holds no marker or topic text and the page title is the app's", async () => {
    plant();
    await openDoc();
    await ready();
    fireEvent.click(within(panel()).getByTestId("tpc-add"));
    await waitFor(() => expect(screen.getByTestId("tpc-on-list")).toBeTruthy());
    const keep = (s: Storage) => Array.from({ length: s.length }, (_, i) => `${s.key(i)}=${s.getItem(s.key(i)!)}`).join("\n");
    expect(keep(window.localStorage) + keep(window.sessionStorage)).not.toMatch(new RegExp(`${MARK}|ZETA|Heat pipes|topic`, "i"));
    expect(document.title).not.toMatch(new RegExp(`${MARK}|ZETA|Heat pipes`));
    const keys = bodies.filter((b) => b.method !== "GET" && b.url.startsWith("/workbench/settings")).map((b) => decodeURIComponent(b.url.split("/").pop()!));
    expect(keys.filter((k) => !["ui.locked_document", "ui.last_document", "ui.start_screen", "library.recent"].includes(k))).toEqual([]);
  });
  it("the tab's source keeps nothing in the browser and uses no select or datalist; the panel holds none either", async () => {
    const src = ["TopicsTab.tsx", "topics-data.ts", "topics.css"].map((f) => readFileSync(`src/screens/document-editor/${f}`, "utf8")).join("\n");
    expect(src).not.toMatch(/localStorage|sessionStorage|indexedDB|document\.title|<select|<datalist|document\.cookie/);
    plant();
    await openDoc();
    await ready();
    expect(panel().querySelector("select, datalist")).toBeNull();
  });
  it("every read goes through the app's one door and none names a user", async () => {
    plant();
    await openDoc();
    await ready();
    const urls = bodies.map((b) => b.url);
    expect(urls.every((u) => u.startsWith("/workbench/"))).toBe(true);
    expect(urls.join("\n")).not.toMatch(/u-alice|owner|sub=|actor/);
  });
});
