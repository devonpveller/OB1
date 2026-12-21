// Discover (rwr-lib-discover): the Library's first tab. A map of neighbourhoods (size = material), step inside, a centre item with typed
// connections, breadcrumbs that return to the exact earlier view, and the actions. The back end is the shared fake of the real routes
// (e2e/library-fake.mjs: neighbours + claims copied from contracts/repo/knowledge.ts, over e2e/docs-fake.mjs); the e2e stub drives the same.
// Planted marks: SRC-SHARED is in every shared source title; SRC-PRIVATE-ALICE is alice's private source page; THOUGHT-MARKER her
// private thought page; CLAIM-PRIVATE-ALICE-REPORT is a claim drawn from her PRIVATE idea report.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within, act } from "@testing-library/react";
import { readFileSync, readdirSync } from "node:fs";
import { cpuMs } from "./cpu-budget";
import { App } from "../src/App";
import { Discover } from "../src/screens/discover/Discover";
import { todayNum } from "../src/lib/timeline";
import { setFetcher, clearRequestLog } from "../src/lib/api";
import { navigate } from "../src/lib/router";
import { resetState } from "../src/lib/state";
import { titles } from "../src/lib/recent";
import { createFake, PEOPLE } from "../e2e/docs-fake.mjs";
import {
  createLibraryFake, SRC, SRC_HIDDEN, SRC_CUT, CLAIM_SHARED, CLAIM_PRIVATE_A, CLAIM_TORQUE, CLAIM_LOST, PRIVATE_MARKER, PRIVATE_SRC_MARKER, SRC_PRIVATE_A,
} from "../e2e/library-fake.mjs";
import { createSavedFake } from "../e2e/saved-fake.mjs";

type Person = "alice" | "bob";
const CPU = "documents/k-a/Hardware/cpu.md";
const docs = createFake();
const lib = createLibraryFake({ docs });
const saved = createSavedFake();
let who: Person;
let seen: { method: string; url: string; body: any; who: Person }[];
// fix round 2 (F3): while set, the page-graph walk around a SOURCE page (the centre's "topics it sits in" read) answers 500 with server text
let failTopicsRead: false | "500" = false;
const SERVER_TEXT = "SECRET-SERVER-TEXT db.internal:5432";

function wire() {
  setFetcher(async (url, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    seen.push({ method, url, body, who });
    const j = (status: number, b: unknown) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
    const p = url.split("?")[0];
    const me = PEOPLE[who];
    if (failTopicsRead && p === "/workbench/contract/neighbours" && decodeURIComponent(url).includes("id=content/source/")) return j(500, { error: SERVER_TEXT });
    if (p === "/workbench/workspace/whoami") return j(200, { subject_sub: me.sub, actor_sub: me.sub, name: me.name });
    if (p === "/workbench/auth/me") return j(200, { mode: "forward-auth", signed_in: true, kind: "user", subject_sub: me.sub, name: me.name });
    if (p === "/workbench/contract/sessions") return j(200, { sessions: [] });
    if (p === "/workbench/intake/jobs") return j(200, { jobs: [] });
    if (p === "/workbench/contract/cleanup/sources") return j(200, { sources: [], total: 0 });
    if (p === "/workbench/contract/cleanup/reopen-candidates") return j(200, { candidates: [] });
    const r = lib.handle(who, method, url, body) ?? saved.handle(me, method, url, body) ?? docs.handle(who, method, url, body);
    if (!r) return j(404, { error: `no fake for ${method} ${url}` });
    return j(r.status, r.body);
  });
}

async function boot(path = "/library", plant?: () => void) {
  cleanup(); clearRequestLog(); resetState(); titles.clear();
  lib.reset(); docs.reset(); saved.reset(); who = "alice"; seen = []; failTopicsRead = false;
  plant?.();
  window.history.pushState({}, "", path);
  wire();
  render(<App />);
  await waitFor(() => expect(screen.getByTestId("dv-map")).toBeTruthy());
}
const Q = (id: string) => screen.queryByTestId(id);
const all = (id: string) => screen.queryAllByTestId(id);
const bubbles = () => all("dv-bubble");
const bubbleWith = (re: RegExp) => bubbles().find((b) => re.test(b.getAttribute("aria-label") ?? ""))!;
const vp = () => { const m = screen.getByTestId("dv-map"); return `${m.getAttribute("data-zoom")}|${m.getAttribute("data-x")}|${m.getAttribute("data-y")}`; };
const crumbs = () => all("dv-crumb").map((c) => c.textContent);
// the hood frame is drawn before its pages are read: the members (and the nodes) are what says the read has landed, so wait for them, never read them on the next line
const membersIn = () => waitFor(() => expect(all("dv-member").length).toBeGreaterThan(0));
// rwr-discover-bubble: a bubble click opens the focus picture; the overview of the topic's pages is the picture's "Show all pages". stepIn = both steps.
const pictureIn = async () => { await waitFor(() => expect(Q("dv-centre")).toBeTruthy()); await waitFor(() => expect(Q("dv-centre-wait")).toBeNull()); await waitFor(() => expect(Q("dv-focus")).toBeTruthy()); };
const showAllPages = async () => { await pictureIn(); fireEvent.click(screen.getByTestId("dv-hood-all")); await waitFor(() => expect(Q("dv-hood")).toBeTruthy()); await membersIn(); };
const stepIn = async (re: RegExp) => { fireEvent.click(bubbleWith(re)); await showAllPages(); };
const openSource = async (n: number) => {
  fireEvent.click(all("dv-member").find((m) => m.getAttribute("data-id") === `content/source/${SRC(n)}`)!);
  await waitFor(() => expect(Q("dv-centre")).toBeTruthy());
  await waitFor(() => expect(Q("dv-centre-wait")).toBeNull());
};
const lockDoc = () => lib.plantAccount("alice", "ui.locked_document", CPU);
// 800 pages as the contract's walk can give them: a topic page has at most 200 neighbours per step (knowledge.ts neighbours, LIMIT 200), so
// five topics hold 4 x 195 + 15 sources; the two hub pages hold the topics (notebooks: t0 t1; entities: t2 t3 t4)
const planted800 = () => {
  const list: { slug: string; title: string; page_class: string; links: string[] }[] = [];
  const hold = [195, 195, 195, 195, 15];
  let n = 0;
  hold.forEach((count, t) => {
    const srcs: string[] = [];
    for (let i = 0; i < count; i++, n++) {
      const slug = `content/source/b4000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
      srcs.push(slug);
      list.push({ slug, title: `SRC-BIG ${n}`, page_class: "source", links: [] });
    }
    list.push({ slug: `content/tool/topic-${t}`, title: `Big topic ${t}`, page_class: t < 2 ? "notebook" : "entity", links: srcs });
  });
  list.push({ slug: "notebooks", title: "Notebooks", page_class: "root", links: ["content/tool/topic-0", "content/tool/topic-1"] });
  list.push({ slug: "entities", title: "Entities", page_class: "root", links: ["content/tool/topic-2", "content/tool/topic-3", "content/tool/topic-4"] });
  lib.plantPages(list);
};

beforeEach(() => { vi.useRealTimers(); });
afterEach(() => { cleanup(); });

describe("the map", () => {
  it("Discover is the Library's own address and shows a map of neighbourhoods, sized by material; the 'not built yet' panel is gone", async () => {
    await boot();
    expect(Q("panel-coming")).toBeNull();
    expect(Q("discover")).toBeTruthy();
    expect(bubbles().length).toBe(3);
    expect(bubbleWith(/Gasket/).getAttribute("data-material")).toBe("3"); // SRC(6), SRC(7), SRC(8)
    expect(bubbleWith(/Pump room/).getAttribute("data-material")).toBe("3"); // SRC(1..3)
    expect(bubbleWith(/Flange/).getAttribute("data-material")).toBe("2"); // SRC(4), SRC(5): the hidden and the cut-loose one are not material
    // size stands for material: the bubbles' radii follow it
    const r = (re: RegExp) => Number(bubbleWith(re).getAttribute("data-r"));
    expect(r(/Pump room/)).toBe(r(/Gasket/));
    expect(r(/Gasket/)).toBeGreaterThan(r(/Flange/));
    expect(Q("dv-truncated")).toBeNull(); // nothing is capped: no "N of M" note
  });
  it("a hub page, a thought and a note are never drawn; Worth a look and Discuss it are not offered", async () => {
    await boot();
    const text = document.body.textContent ?? "";
    expect(text).not.toMatch(/THOUGHT-MARKER/);
    expect(Q("dv-worth")).toBeNull();
    expect(text).not.toMatch(/Worth a look/i);
    expect(Q("dv-act-discuss")).toBeNull();
    // no neighbourhood is called after a hub page
    expect(bubbles().map((b) => b.getAttribute("aria-label")).join("|")).not.toMatch(/Notebooks|Entities/);
  });
  it("sends nothing to any model: every request is one of the workbench's own reads, and the map's reads are GETs", async () => {
    await boot();
    const urls = seen.map((r) => `${r.method} ${r.url.split("?")[0]}`);
    const allowed = /^(GET|PUT) \/workbench\/(settings|workspace\/whoami|auth\/me|contract\/(neighbours|claims|sessions|attention|cleanup\/.*|library\/.*|saved\/.*)|intake\/jobs)/;
    for (const u of urls) expect(u, u).toMatch(allowed);
    expect(urls.some((u) => /chat|completions|embed|llm|litellm|model/i.test(u))).toBe(false);
  });
  it("the page title and the browser's storage never hold a title from the library", async () => {
    await boot();
    await stepIn(/Gasket/);
    expect(document.title).not.toMatch(/SRC-|Gasket|Flange|Pump/);
    const keys = Object.keys(window.localStorage);
    expect(keys.every((k) => k === "workbench.theme")).toBe(true);
    expect(Object.keys(window.sessionStorage).length).toBe(0);
    for (const k of keys) expect(window.localStorage.getItem(k)).not.toMatch(/SRC-|Gasket|Flange/);
  });
  it("no <select> or <datalist> in the tab; its only picker is the one ItemPicker", async () => {
    await boot();
    await stepIn(/Gasket/);
    expect(document.body.querySelector("select, datalist")).toBeNull();
    for (const f of readdirSync("src/screens/discover")) {
      if (!/\.tsx?$/.test(f)) continue;
      const src = readFileSync(`src/screens/discover/${f}`, "utf8").replace(/\/\/.*$/gm, "");
      expect(src, f).not.toMatch(/<select|<datalist|role="(listbox|option|combobox)"/);
    }
  });
});

describe("pan and click", () => {
  it("a drag pans the map and does not click the bubble it ends on; a click after it is a click", async () => {
    await boot();
    const svg = screen.getByTestId("dv-map");
    const before = vp();
    fireEvent.pointerDown(svg, { button: 0, clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(svg, { clientX: 160, clientY: 130, pointerId: 1 });
    fireEvent.pointerUp(svg, { clientX: 160, clientY: 130, pointerId: 1 });
    expect(svg.getAttribute("data-x")).not.toBe(before.split("|")[1]);
    fireEvent.click(bubbleWith(/Gasket/)); // the click that ends the drag
    expect(Q("dv-centre")).toBeNull();
    await new Promise((r) => setTimeout(r, 120));
    fireEvent.click(bubbleWith(/Gasket/));
    await waitFor(() => expect(Q("dv-centre")).toBeTruthy()); // the picture, not the overview
  });
  it("a bubble is a button for the keyboard: Enter steps in", async () => {
    await boot();
    fireEvent.keyDown(bubbleWith(/Gasket/), { key: "Enter" });
    await waitFor(() => expect(Q("dv-centre")).toBeTruthy());
  });
  it("a tap that does not move is a click, not a pan", async () => {
    await boot();
    const svg = screen.getByTestId("dv-map");
    const before = svg.getAttribute("data-x");
    fireEvent.pointerDown(svg, { button: 0, clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(svg, { clientX: 101, clientY: 101, pointerId: 1 });
    fireEvent.pointerUp(svg, { clientX: 101, clientY: 101, pointerId: 1 });
    expect(svg.getAttribute("data-x")).toBe(before);
    fireEvent.click(bubbleWith(/Gasket/));
    await waitFor(() => expect(Q("dv-centre")).toBeTruthy());
  });
});

describe("stepping in, the centre and the breadcrumbs", () => {
  it("clicking a bubble steps inside: its pages are the members, drawn as nodes and listed; Step back returns to the map", async () => {
    await boot();
    expect(Q("dv-back")).toBeNull();
    await stepIn(/Gasket/);
    expect(crumbs()).toEqual(["Library map"]);
    expect(Q("dv-hood")!.textContent).toMatch(/Gasket/);
    expect(all("dv-node").length).toBe(4); // the topic page and its three sources
    expect(all("dv-member").map((m) => m.getAttribute("data-id"))).toContain(`content/source/${SRC(6)}`);
    fireEvent.click(screen.getByTestId("dv-back"));
    await waitFor(() => expect(Q("dv-hood")).toBeNull());
    expect(bubbles().length).toBeGreaterThanOrEqual(2);
    expect(Q("dv-back")).toBeNull();
  });
  it("a source at the centre shows its claims with the edge types the contract sent, and the other sources on the same claim", async () => {
    await boot("/library", () => { lib.plantEdge(CLAIM_SHARED, SRC(1), "corroborates"); });
    await stepIn(/Pump room/);
    await openSource(1);
    const rows = all("dv-conn");
    const byClaim = (id: string) => rows.find((r) => r.getAttribute("data-claim") === id);
    expect(byClaim(CLAIM_TORQUE)!.getAttribute("data-types")).toBe("states,corroborates"); // one claim, two edges
    expect(byClaim(CLAIM_TORQUE)!.textContent).toMatch(/states/);
    expect(byClaim(CLAIM_TORQUE)!.textContent).toMatch(/supports/);
    expect(byClaim(CLAIM_LOST)!.getAttribute("data-types")).toBe("contradicts");
    expect(byClaim(CLAIM_LOST)!.textContent).toMatch(/contradicts/);
    // CLAIM_SHARED is stated by SRC(2) and (planted) corroborated by SRC(1): SRC(2) is "the same claim, another source", typed by its own edge
    const others = all("dv-other");
    const two = others.find((o) => o.getAttribute("data-source") === SRC(2))!;
    expect(two.getAttribute("data-type")).toBe("states");
    expect(two.textContent).toMatch(/SRC-SHARED Source 2/);
    // every typed row's type is one the response held
    for (const r of [...rows, ...others]) expect(r.getAttribute("data-type") ?? r.getAttribute("data-types")).toMatch(/^[a-z_]+(,[a-z_]+)*$/);
  });
  it("an edge with no type is not shown, and is counted; a type this app has no words for is shown as the contract sent it", async () => {
    await boot("/library", () => {
      lib.plantClaim("c3000000-0000-4000-8000-0000000000e1", "CLAIM-NOTYPE a claim with a blank edge");
      lib.plantEdge("c3000000-0000-4000-8000-0000000000e1", SRC(1), "");
      lib.plantClaim("c3000000-0000-4000-8000-0000000000e2", "CLAIM-ODD a claim with a new edge type");
      lib.plantEdge("c3000000-0000-4000-8000-0000000000e2", SRC(1), "refines");
    });
    await stepIn(/Pump room/);
    await openSource(1);
    expect(Q("dv-centre")!.textContent).not.toMatch(/CLAIM-NOTYPE/);
    expect(screen.getByTestId("dv-untyped").textContent).toMatch(/1 connection/);
    const odd = all("dv-conn").find((r) => r.getAttribute("data-claim") === "c3000000-0000-4000-8000-0000000000e2")!;
    expect(odd.getAttribute("data-types")).toBe("refines");
    expect(odd.textContent).toMatch(/refines/);
  });
  it("a claim can be stepped into; it shows where it comes from, typed", async () => {
    await boot();
    await stepIn(/Pump room/);
    await openSource(1);
    fireEvent.click(within(all("dv-conn").find((r) => r.getAttribute("data-claim") === CLAIM_TORQUE)!).getByTestId("dv-step-claim"));
    await waitFor(() => expect(Q("dv-centre")!.getAttribute("data-kind")).toBe("claim"));
    expect(Q("dv-centre")!.textContent).toMatch(/12 Nm/);
    expect(crumbs().length).toBe(3); // map, neighbourhood, source
  });
  it("breadcrumbs return to the exact earlier view: the same neighbourhood, centre and zoom", async () => {
    await boot();
    const v0 = vp();
    fireEvent.click(screen.getByTestId("dv-zoom-in"));
    fireEvent.click(screen.getByTestId("dv-zoom-in"));
    const mapVp = vp();
    expect(mapVp).not.toBe(v0);
    await stepIn(/Pump room/);
    const hoodTitle = Q("dv-hood")!.getAttribute("data-key");
    fireEvent.click(screen.getByTestId("dv-zoom-in"));
    fireEvent.click(screen.getByTestId("dv-zoom-in"));
    fireEvent.click(screen.getByTestId("dv-zoom-in"));
    const hoodVp = vp();
    await openSource(1);
    const centreTitle = Q("dv-centre")!.getAttribute("data-id");
    expect(crumbs()).toHaveLength(2);
    // to the neighbourhood: its own zoom, not the map's
    fireEvent.click(all("dv-crumb")[1]);
    await waitFor(() => expect(Q("dv-hood")).toBeTruthy());
    expect(Q("dv-centre")).toBeNull();
    expect(Q("dv-hood")!.getAttribute("data-key")).toBe(hoodTitle);
    expect(vp()).toBe(hoodVp);
    // to the map: the map's own zoom
    fireEvent.click(all("dv-crumb")[0]);
    await waitFor(() => expect(Q("dv-hood")).toBeNull());
    expect(vp()).toBe(mapVp);
    // forward again to the same centre, then Step back twice
    await stepIn(/Pump room/);
    await openSource(1);
    expect(Q("dv-centre")!.getAttribute("data-id")).toBe(centreTitle);
    fireEvent.click(screen.getByTestId("dv-back"));
    await waitFor(() => expect(Q("dv-hood")).toBeTruthy());
    expect(Q("dv-hood")!.getAttribute("data-key")).toBe(hoodTitle);
  });
  it("Step back from the centre lands on the neighbourhood at the zoom it was left at", async () => {
    await boot();
    await stepIn(/Pump room/);
    fireEvent.click(screen.getByTestId("dv-zoom-out"));
    const left = vp();
    await openSource(1);
    fireEvent.click(screen.getByTestId("dv-back"));
    await waitFor(() => expect(Q("dv-hood")).toBeTruthy());
    expect(vp()).toBe(left);
  });
});

describe("suppressed items show their state", () => {
  it("a hidden and a cut-loose source stay in their neighbourhood, named by their state and counted apart from the material", async () => {
    await boot();
    const b = bubbleWith(/Flange/);
    expect(Number(b.getAttribute("data-notactive"))).toBe(2); // SRC_HIDDEN and SRC_CUT
    await stepIn(/Flange/);
    const hidden = all("dv-member").find((m) => m.getAttribute("data-id") === `content/source/${SRC_HIDDEN}`)!;
    expect(hidden.getAttribute("data-state")).toBe("suppressed");
    expect(hidden.textContent).toMatch(/Hidden source/);
    expect(hidden.textContent).not.toMatch(/SRC-SHARED Hidden source/);
    const cut = all("dv-member").find((m) => m.getAttribute("data-id") === `content/source/${SRC_CUT}`)!;
    expect(cut.getAttribute("data-state")).toBe("unlinked");
    expect(cut.textContent).toMatch(/Cut-loose source/);
    expect(all("dv-node").some((n) => n.getAttribute("data-state") === "suppressed")).toBe(true); // drawn, dashed, not dropped
    expect(document.body.textContent).not.toMatch(/SRC-SHARED Hidden source|SRC-SHARED Cut loose source/);
    // stepping to it shows its state and no claims
    fireEvent.click(hidden);
    await waitFor(() => expect(Q("dv-centre")).toBeTruthy());
    expect(Q("dv-centre")!.textContent).toMatch(/hidden/i);
    expect(Q("dv-centre")!.textContent).not.toMatch(/SRC-SHARED Hidden/);
    expect(all("dv-conn")).toHaveLength(0);
  });
});

describe("two identities: only what the caller may read", () => {
  it("alice's private claim is hers; bob's centre, counts and addresses hold none of it", async () => {
    await boot();
    await stepIn(/Pump room/);
    await openSource(1);
    expect(Q("dv-centre")!.textContent).toMatch(new RegExp(PRIVATE_MARKER)); // the owner sees her own
    cleanup(); who = "bob"; resetState(); titles.clear(); seen = [];
    window.history.pushState({}, "", "/library");
    wire(); render(<App />);
    await waitFor(() => expect(screen.getByTestId("dv-map")).toBeTruthy());
    await stepIn(/Pump room/);
    await openSource(1);
    expect(all("dv-conn").some((r) => r.getAttribute("data-claim") === CLAIM_PRIVATE_A)).toBe(false);
    expect(document.body.textContent).not.toMatch(new RegExp(`${PRIVATE_MARKER}|${PRIVATE_SRC_MARKER}|THOUGHT-MARKER|ALPHA`));
    // her private source page is not a member of any bob neighbourhood, and not in a count
    expect(all("dv-member").some((m) => m.getAttribute("data-id") === `content/source/${SRC_PRIVATE_A}`)).toBe(false);
    expect(window.location.href).not.toMatch(new RegExp(`${CLAIM_PRIVATE_A}|${SRC_PRIVATE_A}`));
    expect(seen.every((r) => r.who === "bob")).toBe(true);
  });
  it("the counts are the library's, the same for both; alice's own planted private pages come back to her walk and to nobody else's", async () => {
    await boot();
    const mat = () => bubbles().map((b) => `${b.getAttribute("data-key")}:${b.getAttribute("data-material")}/${b.getAttribute("data-notactive")}`).sort();
    const alice = mat();
    await stepIn(/Pump room/);
    expect(all("dv-member").some((m) => m.getAttribute("data-id") === `content/source/${SRC_PRIVATE_A}`)).toBe(true); // the fake's stand-in, hers
    cleanup(); who = "bob"; resetState(); titles.clear();
    window.history.pushState({}, "", "/library");
    wire(); render(<App />);
    await waitFor(() => expect(screen.getByTestId("dv-map")).toBeTruthy());
    expect(mat()).toEqual(alice);
    await stepIn(/Pump room/);
    expect(all("dv-member").some((m) => m.getAttribute("data-id") === `content/source/${SRC_PRIVATE_A}`)).toBe(false);
    expect(Q("dv-hood-cap")).toBeNull();
  });
  it("everything bound to alice is gone when bob arrives without a reload: the centre, the picker, the result, the breadcrumbs", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await boot("/library", () => { lockDoc(); });
      await stepIn(/Pump room/);
      await openSource(1);
      fireEvent.click(screen.getByTestId("dv-act-use"));
      await waitFor(() => expect(screen.getByTestId("dv-use-result")).toBeTruthy());
      who = "bob";
      await act(async () => { await vi.advanceTimersByTimeAsync(30500); });
      await waitFor(() => expect(screen.getByTestId("avatar").textContent).toBe("BB"));
      await waitFor(() => expect(Q("dv-map")).toBeTruthy());
      expect(Q("dv-centre")).toBeNull();
      expect(Q("dv-use-result")).toBeNull();
      expect(Q("dv-hood")).toBeNull();
      expect(all("dv-crumb")).toHaveLength(0);
      expect(Q("picker")).toBeNull();
      expect(document.body.textContent).not.toMatch(/ALPHA|CLAIM-PRIVATE/);
    } finally { vi.useRealTimers(); }
  });
});

describe("the actions", () => {
  it("Open in a tab is the Library tab's own address; Research this topic opens Start research for the source; Discuss it is not offered", async () => {
    await boot();
    await stepIn(/Pump room/);
    await openSource(1);
    expect(screen.getByTestId("dv-act-open").getAttribute("href")).toBe(`/library?source=${SRC(1)}`);
    expect(screen.getByTestId("dv-act-research").getAttribute("href")).toBe(`/research/start?source=${SRC(1)}`);
    expect(Q("dv-act-discuss")).toBeNull();
    expect(document.body.textContent).not.toMatch(/Discuss it/);
  });
  it("Use in a document adds the source to the locked document's To place list, once, and says so", async () => {
    await boot("/library", () => { lockDoc(); });
    await stepIn(/Pump room/);
    await openSource(1);
    fireEvent.click(screen.getByTestId("dv-act-use"));
    await waitFor(() => expect(screen.getByTestId("dv-use-result").textContent).toMatch(/Added 1 to/));
    const posts = seen.filter((r) => r.method === "POST" && r.url.includes("pending-refs"));
    expect(posts).toHaveLength(1);
    expect(posts[0].body).toMatchObject({ path: CPU, source_id: SRC(1) });
    expect(lib.pendingRows()).toHaveLength(1);
  });
  it("with no document locked, Use in a document asks which one through the ItemPicker, and writes nothing until one is chosen", async () => {
    await boot();
    await stepIn(/Pump room/);
    await openSource(1);
    fireEvent.click(screen.getByTestId("dv-act-use"));
    await waitFor(() => expect(screen.getByTestId("picker")).toBeTruthy());
    expect(seen.some((r) => r.method === "POST" && r.url.includes("pending-refs"))).toBe(false);
    fireEvent.click(within(screen.getByTestId("picker")).getAllByRole("button", { name: /cancel/i })[0]);
    await waitFor(() => expect(Q("picker")).toBeNull());
    expect(lib.pendingRows()).toHaveLength(0);
  });
  it("a hidden source offers no add, no research and no tab to open from here", async () => {
    await boot();
    await stepIn(/Flange/);
    fireEvent.click(all("dv-member").find((m) => m.getAttribute("data-id") === `content/source/${SRC_HIDDEN}`)!);
    await waitFor(() => expect(Q("dv-centre")).toBeTruthy());
    expect(Q("dv-act-use")).toBeNull();
    expect(Q("dv-act-research")).toBeNull();
  });
});

describe("800 nodes", () => {
  it("draws all 795 sources of 800 pages on the map, and a step in, a zoom and a click each finish inside the unit-test budget (the e2e holds the real one)", async () => {
    await boot("/library", planted800);
    expect(document.querySelectorAll("[data-testid=dv-map] .dv-dot").length).toBe(795); // every source is a dot in its topic's bubble (5 topics: 195 x 4 + 15)
    expect(Q("dv-truncated")).toBeNull();
    const big = bubbleWith(/Big topic 0/);
    expect(Number(big.getAttribute("data-material"))).toBe(195);
    const t0 = cpuMs(); // CPU time, not wall time: a budget on the wall clock measures how busy the machine is (see cpu-budget.ts)
    fireEvent.click(big);
    await pictureIn(); // the bubble click is the picture; the 800-node overview is its "Show all pages" (the budgets below time that step)
    const tPic = cpuMs();
    fireEvent.click(screen.getByTestId("dv-hood-all"));
    await waitFor(() => expect(Q("dv-hood")).toBeTruthy());
    await waitFor(() => expect(all("dv-node").length).toBe(196)); // the topic page and its 195 sources
    const t1 = cpuMs();
    fireEvent.click(screen.getByTestId("dv-zoom-in"));
    const t2 = cpuMs();
    expect(tPic - t0).toBeLessThan(5000); // the picture step
    expect(t1 - tPic).toBeLessThan(5000); // the overview step on its own (rwr-discover-bubble fix round 1: t1 - t0 spans both steps)
    expect(t1 - t0).toBeLessThan(5000);
    expect(t2 - t1).toBeLessThan(1000);
  });
});

describe("the live shape (attempt 1, Case 10): a library of thousands of topics, a topic of hundreds of sources", () => {
  // content/entities on the live library links ~5,000 of ~57,000 entity pages; a page-graph walk keeps an arbitrary 200 per step. Here: 1,500
  // entities with 3 sources each and one with 500, all linked from the one hub page, and a fake whose step keeps a seeded arbitrary 200.
  const plantLive = () => {
    const list: { slug: string; title: string; page_class: string; links: string[] }[] = [];
    const entities: string[] = [];
    const leafOf = (i: number) => `content/source/b5000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
    let n = 0;
    for (let e = 0; e < 1500; e++) {
      const links: string[] = [];
      for (let k = 0; k < 3; k++, n++) { links.push(leafOf(n)); list.push({ slug: leafOf(n), title: `SRC-LIVE ${n}`, page_class: "source", links: [] }); }
      entities.push(`content/person/e${String(e).padStart(4, "0")}`);
      list.push({ slug: entities[e], title: `Person ${e}`, page_class: "entity", links });
    }
    const big: string[] = [];
    for (let k = 0; k < 500; k++, n++) { big.push(leafOf(n)); list.push({ slug: leafOf(n), title: `SRC-LIVE ${n}`, page_class: "source", links: [] }); }
    list.push({ slug: "content/tool/zzz-big", title: "The big topic", page_class: "entity", links: big });
    list.push({ slug: "content/entities", title: "Entities", page_class: "root", links: [...entities, "content/tool/zzz-big"] });
    lib.plantPages(list);
  };
  it("the map is the 120 topics with the most sources and says 'N of M'; the biggest is first, whatever its slug", async () => {
    await boot("/library", plantLive);
    expect(bubbles().length).toBe(120);
    expect(bubbles()[0].getAttribute("aria-label")).toMatch(/The big topic: 500 sources/);
    expect(screen.getByTestId("dv-truncated").textContent).toBe("Showing the 120 topics with the most sources, of 1,501 topics in the library.");
    expect(document.querySelectorAll("[data-testid=dv-map] .dv-dot").length).toBeLessThanOrEqual(808);
    expect(Q("dv-hoods")!.querySelectorAll("li").length).toBe(120);
  });
  it("stepping into the big topic shows 200 of its 500 sources and says so; the 200 are whatever the server's step kept, not the first by slug", async () => {
    await boot("/library", plantLive);
    await stepIn(/The big topic/);
    await waitFor(() => expect(Q("dv-hood-cap")).toBeTruthy());
    expect(screen.getByTestId("dv-hood-cap").textContent).toMatch(/^Showing (199|200) of 500 sources/); // 200 neighbours, one of them may be the hub page that links the topic (not material)
    const ids = all("dv-node").filter((x) => x.getAttribute("data-cls") === "source").map((x) => x.getAttribute("data-id")!);
    expect(ids.length).toBeGreaterThanOrEqual(199);
    expect(ids.length).toBeLessThanOrEqual(200);
    const alphabetical = Array.from({ length: 500 }, (_, k) => `content/source/b5000000-0000-4000-8000-${String(4500 + k).padStart(12, "0")}`).sort().slice(0, 200);
    expect(new Set(ids)).not.toEqual(new Set(alphabetical)); // the fake does not hand out the alphabetical first 200 (the real step has no order)
    expect(screen.getByTestId("dv-hood-count").textContent).toMatch(/^500 sources/);
  });
  it("the screen holds whichever 200 the server kept: another step order gives another 200 and the same words", async () => {
    await boot("/library", () => { plantLive(); lib.setStepSeed("seed-A"); });
    await stepIn(/The big topic/);
    await waitFor(() => expect(Q("dv-hood-cap")).toBeTruthy());
    const first = all("dv-node").map((x) => x.getAttribute("data-id")).sort();
    const words = screen.getByTestId("dv-hood-cap").textContent!.replace(/\d+ of 500/, "N of 500");
    await boot("/library", () => { plantLive(); lib.setStepSeed("seed-B"); });
    await stepIn(/The big topic/);
    await waitFor(() => expect(Q("dv-hood-cap")).toBeTruthy());
    const second = all("dv-node").map((x) => x.getAttribute("data-id")).sort();
    expect(second).not.toEqual(first);
    expect(screen.getByTestId("dv-hood-cap").textContent!.replace(/\d+ of 500/, "N of 500")).toBe(words);
    expect(Math.abs(second.length - first.length)).toBeLessThanOrEqual(1);
  });
  it("a small topic (3 sources) is shown whole, with no 'N of M' note", async () => {
    await boot("/library", plantLive);
    fireEvent.click(all("dv-bubble").find((b) => /Person 0:/.test(b.getAttribute("aria-label") ?? "")) ?? bubbles()[5]);
    await showAllPages();
    expect(Q("dv-hood-wait")).toBeNull();
    expect(Q("dv-hood-cap")).toBeNull();
  });
});

describe("the reads", () => {
  it("a failed map read says so and offers a retry; it does not show an empty map as if the library were empty", async () => {
    cleanup(); clearRequestLog(); resetState(); titles.clear(); lib.reset(); docs.reset(); saved.reset(); who = "alice"; seen = [];
    window.history.pushState({}, "", "/library");
    wire();
    const base = (await import("../src/lib/api")) as any;
    let fail = true;
    base.setFetcher(async (url: string, init?: RequestInit) => {
      if (fail && url.includes("/contract/library/topics")) return new Response(JSON.stringify({ error: "down" }), { status: 500, headers: { "content-type": "application/json" } });
      const method = (init?.method ?? "GET").toUpperCase();
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      const me = PEOPLE[who];
      const j = (status: number, b: unknown) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
      const p = url.split("?")[0];
      if (p === "/workbench/workspace/whoami") return j(200, { subject_sub: me.sub, actor_sub: me.sub, name: me.name });
      if (p === "/workbench/auth/me") return j(200, { mode: "forward-auth", signed_in: true, kind: "user", subject_sub: me.sub, name: me.name });
      const r = lib.handle(who, method, url, body) ?? saved.handle(me, method, url, body) ?? docs.handle(who, method, url, body);
      return r ? j(r.status, r.body) : j(404, { error: "none" });
    });
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("dv-error")).toBeTruthy());
    expect(Q("dv-map")).toBeNull();
    fail = false;
    fireEvent.click(screen.getByTestId("dv-retry"));
    await waitFor(() => expect(screen.getByTestId("dv-map")).toBeTruthy());
    expect(bubbles().length).toBeGreaterThan(0);
  });
  it("a failed topics read at a source's centre shows the R4 failure (what happened, Retry, Show details with allow-listed text), never an empty topics list; Retry reads again", async () => {
    await boot();
    await stepIn(/Pump room/);
    failTopicsRead = "500";
    await openSource(1);
    await waitFor(() => expect(Q("dv-topics-error")).toBeTruthy());
    const box = screen.getByTestId("dv-topics-error");
    expect(box.getAttribute("role")).toBe("alert");
    expect(box.textContent).toMatch(/could not be read just now/);
    expect(box.textContent).toMatch(/you can try again/);
    expect(Q("dv-topic")).toBeNull(); // not an empty list that reads as "no topics"
    expect(document.body.textContent).not.toMatch(/Topics it sits in/);
    expect(Q("dv-topics-details")).toBeNull();
    // the claims, which were read fine, are still there: the failure is the topics read's own
    expect(all("dv-conn").length).toBeGreaterThan(0);
    // Show details: a fixed sentence by status class, never the server's own text
    fireEvent.click(screen.getByTestId("dv-topics-details-toggle"));
    expect(screen.getByTestId("dv-topics-details").textContent).toMatch(/HTTP 500/);
    expect(document.body.textContent).not.toContain(SERVER_TEXT);
    expect(document.body.textContent).not.toMatch(/db\.internal|SECRET/);
    expect(screen.getByTestId("dv-topics-details-toggle").textContent).toBe("Hide details");
    // Retry while it still fails: the failure stays, honestly
    fireEvent.click(screen.getByTestId("dv-topics-retry"));
    await waitFor(() => expect(Q("dv-topics-error")).toBeTruthy());
    expect(Q("dv-topic")).toBeNull();
    // Retry once it works: the topics appear and the failure is gone
    failTopicsRead = false;
    fireEvent.click(screen.getByTestId("dv-topics-retry"));
    await waitFor(() => expect(all("dv-topic").length).toBeGreaterThan(0));
    expect(Q("dv-topics-error")).toBeNull();
    expect(all("dv-topic").some((t) => /Pump room/.test(t.textContent ?? ""))).toBe(true);
  });
  it("the map is ONE topics read (the 120 with the most sources); no page-graph walk happens until a neighbourhood is stepped into", async () => {
    await boot();
    const urls = seen.map((r) => r.url);
    expect(urls.filter((u) => u.includes("/contract/library/topics"))).toEqual(["/workbench/contract/library/topics?limit=120"]);
    expect(urls.some((u) => u.includes("/contract/neighbours"))).toBe(false);
    fireEvent.click(bubbleWith(/Gasket/)); // the bubble opens the picture: ONE walk (its neighbours), the picture's own read
    await pictureIn();
    expect(seen.map((r) => r.url).filter((u) => u.includes("/contract/neighbours"))).toHaveLength(1);
    await showAllPages(); // "Show all pages" is the overview's own 800-page read
    const walks = seen.map((r) => r.url).filter((u) => u.includes("/contract/neighbours"));
    expect(walks).toHaveLength(2);
    expect(decodeURIComponent(walks[1])).toMatch(/id=content\/tool\/gasket&depth=1&limit=800/);
  });
  it("no Library tab says it is not built yet any more: For my document is built (rwr-lib-fordoc, test/fordoc.test.tsx)", async () => {
    await boot();
    act(() => navigate("/library/for-document"));
    await waitFor(() => expect(screen.getByTestId("tab-fordoc").getAttribute("aria-current")).toBe("page"));
    expect(screen.queryByTestId("panel-coming")).toBeNull();
  });
});

// ── rwr-discover-focus: the centre is a picture of its REAL neighbours (canvas v95 Library.dc.html :887-903, :1007-1019) ──
// plantFocus (e2e/library-fake.mjs): a source with 14 neighbours (8 typed claims, 3 other sources, 3 topics) and topics of 18, 7, 3 and 1.
describe("the centre as a picture of its real neighbours (rwr-discover-focus)", () => {
  let F: ReturnType<typeof lib.plantFocus>;
  const nodes = () => all("dv-fnode");
  const focusTopic = async (re: RegExp) => {
    await boot("/library", () => { F = lib.plantFocus(); });
    fireEvent.click(bubbleWith(re));
    await waitFor(() => expect(Q("dv-centre")).toBeTruthy());
    await waitFor(() => expect(Q("dv-centre-wait")).toBeNull());
    await waitFor(() => expect(Q("dv-focus")).toBeTruthy());
  };
  const focusSource = async () => {
    await boot("/library", () => { F = lib.plantFocus(); });
    await stepIn(/Focus mid topic/);
    fireEvent.click(all("dv-member").find((m) => m.getAttribute("data-id") === `content/source/${F.F}`)!);
    await waitFor(() => expect(Q("dv-centre")).toBeTruthy());
    await waitFor(() => expect(Q("dv-centre-wait")).toBeNull());
    await waitFor(() => expect(Q("dv-topics-wait")).toBeNull());
    await waitFor(() => expect(nodes().length).toBeGreaterThan(0));
  };
  const drawn = (n: number) => `${Math.min(n, 12)} drawn`;

  for (const [name, re, count] of [["one", /Focus one topic/, 1], ["three", /Focus three topic/, 3], ["mid", /Focus mid topic/, 7], ["big", /Focus big topic/, 18]] as const) {
    it(`a topic with ${count} real neighbour${count === 1 ? "" : "s"} draws ${drawn(count)}${count > 12 ? ` and says '+${count - 12} more'` : ""}`, async () => {
      await focusTopic(re);
      expect(nodes().length).toBe(Math.min(count, 12));
      expect(screen.getByTestId("dv-focus").getAttribute("data-total")).toBe(String(count));
      expect(all("dv-fedge").length).toBe(nodes().length);
      if (count > 12) expect(screen.getByTestId("dv-fmore").textContent).toMatch(new RegExp(`^\\+${count - 12} more`));
      else expect(Q("dv-fmore")).toBeNull();
      // the angle follows the count: the first spoke is 12 o'clock and each next is 360/n further
      const step = 360 / nodes().length;
      nodes().forEach((n, i) => expect(Number(n.getAttribute("data-angle"))).toBeCloseTo(-90 + i * step, 0));
      expect(F.counts[name]).toBe(count);
    });
  }
  it("n = 3 puts the spokes at -90, 30 and 150 degrees on screen", async () => {
    await focusTopic(/Focus three topic/);
    expect(nodes().map((n) => Number(n.getAttribute("data-angle")))).toEqual([-90, 30, 150]);
  });
  it("two different centres give different pictures (different counts, different angles, different keys)", async () => {
    await focusTopic(/Focus one topic/);
    const one = nodes().map((n) => [n.getAttribute("data-key"), n.getAttribute("data-angle")].join("@"));
    await focusTopic(/Focus mid topic/);
    const mid = nodes().map((n) => [n.getAttribute("data-key"), n.getAttribute("data-angle")].join("@"));
    expect(one.length).toBe(1); expect(mid.length).toBe(7);
    expect(one).not.toEqual(mid.slice(0, 1));
  });
  it("a topic's lines are grey links (a page link has no type) and the screen says so; its sources are 'in this topic', its topics 'related topic'", async () => {
    await focusTopic(/Focus big topic/);
    expect(nodes().every((n) => n.getAttribute("data-edge") === "link")).toBe(true);
    expect(all("dv-fedge").every((e) => e.getAttribute("data-edge") === "link")).toBe(true);
    expect(screen.getByTestId("dv-fnote").textContent).toMatch(/not typed connections/);
    expect([...new Set(nodes().map((n) => n.getAttribute("data-rel")))].sort()).toEqual(["in this topic"]); // the first 12 are all members; the related topics are the +N
    expect(screen.getByTestId("dv-centre-title").textContent).toBe("Focus big topic");
  });
  it("a source's picture: each claim line is styled by its contract edge_type, other sources are 'same claim', topics are grey links", async () => {
    await focusSource();
    expect(screen.getByTestId("dv-focus").getAttribute("data-total")).toBe(String(F.counts.F));
    expect(nodes().length).toBe(12);
    expect(screen.getByTestId("dv-fmore").textContent).toMatch(/^\+2 more/);
    const want: Record<string, string> = { states: "supports", corroborates: "supports", contradicts: "contradicts", inferred_from: "link" };
    F.claims.forEach((id, i) => {
      const n = nodes().find((x) => x.getAttribute("data-key") === `claim:${id}`)!;
      expect(n.getAttribute("data-kind")).toBe("claim");
      expect(n.getAttribute("data-edge")).toBe(want[F.kinds[i]]);
      const line = all("dv-fedge").find((e) => e.getAttribute("data-key") === `claim:${id}`)!;
      expect(line.getAttribute("data-edge")).toBe(want[F.kinds[i]]);
      expect(line.classList.contains(`dv-fe-${want[F.kinds[i]]}`)).toBe(true);
    });
    const others = nodes().filter((n) => n.getAttribute("data-kind") === "source");
    expect(others.length).toBe(3);
    expect(others.every((n) => n.getAttribute("data-edge") === "same" && /^same claim/.test(n.getAttribute("data-rel")!))).toBe(true);
    expect(nodes().filter((n) => n.getAttribute("data-kind") === "topic").every((n) => n.getAttribute("data-edge") === "link" && n.getAttribute("data-rel") === "topic")).toBe(true);
    // the legend names every kind of line
    expect(screen.getByTestId("dv-legend").textContent).toMatch(/supports.*contradicts.*same claim.*gap.*links/);
  });
  it("a hidden source on a claim is drawn by its state, never its title, and keeps its place in the picture", async () => {
    await focusSource();
    const hidden = nodes().find((n) => n.getAttribute("data-state") === "suppressed")!;
    expect(hidden).toBeTruthy();
    expect(hidden.textContent).toMatch(/Hidden source/);
    expect(document.body.textContent).not.toMatch(/SRC-SHARED Hidden/);
  });
  it("clicking a neighbour makes it the centre, the previous centre gets the ring, and the breadcrumbs go back", async () => {
    await focusSource();
    const crumbsBefore = crumbs();
    const claimNode = nodes().find((n) => n.getAttribute("data-key") === `claim:${F.claims[0]}`)!;
    fireEvent.click(claimNode);
    await waitFor(() => expect(screen.getByTestId("dv-centre").getAttribute("data-kind")).toBe("claim"));
    await waitFor(() => expect(Q("dv-focus")).toBeTruthy());
    expect(screen.getByTestId("dv-claim-text").textContent).toBe("FOCUS-CLAIM 1");
    const ringed = nodes().filter((n) => n.getAttribute("data-from") === "true");
    expect(ringed.length).toBe(1);
    expect(ringed[0].getAttribute("data-key")).toBe(`source:${F.F}`);
    expect(all("dv-fring").length).toBe(1);
    expect(ringed[0].getAttribute("data-rel")).toBeTruthy();
    expect(crumbs().length).toBe(crumbsBefore.length + 1);
    // a claim's picture: its sources, typed (F states it and the others corroborate it)
    expect(nodes().length).toBe(2);
    expect(new Set(nodes().map((n) => n.getAttribute("data-edge")))).toEqual(new Set(["supports"]));
    // step back lands on the source's picture again
    fireEvent.click(screen.getByTestId("dv-back"));
    await waitFor(() => expect(screen.getByTestId("dv-centre").getAttribute("data-kind")).toBe("source"));
    await waitFor(() => expect(nodes().length).toBe(12));
  });
  it("from a topic, clicking a source makes it the centre and the topic you came from is the ringed neighbour", async () => {
    await focusTopic(/Focus mid topic/);
    const src = nodes().find((n) => n.getAttribute("data-key") === `source:${F.F}`)!;
    fireEvent.click(src);
    await waitFor(() => expect(screen.getByTestId("dv-centre").getAttribute("data-kind")).toBe("source"));
    await waitFor(() => expect(Q("dv-topics-wait")).toBeNull());
    await waitFor(() => expect(all("dv-fring").length).toBe(1));
    expect(nodes().find((n) => n.getAttribute("data-from") === "true")!.getAttribute("data-key")).toBe(`topic:${F.topics.mid}`);
  });
  it("a neighbour is a button for the keyboard: Enter makes it the centre", async () => {
    await focusSource();
    fireEvent.keyDown(nodes().find((n) => n.getAttribute("data-key") === `claim:${F.claims[1]}`)!, { key: "Enter" });
    await waitFor(() => expect(screen.getByTestId("dv-centre").getAttribute("data-kind")).toBe("claim"));
  });
  it("the lists below still hold every neighbour, including the ones cut from the picture", async () => {
    await focusSource();
    expect(all("dv-conn").length).toBe(8); // all 8 claims
    expect(all("dv-topic").length).toBe(3); // all 3 topics, though only 1 of them is in the first 12
  });
});

// ── rwr-discover-focus round 2: what the tester found (the artboard's circles, claim text, plum, range dimming, Highlight chips, one crumb, the aside,
//    the accessible name, a source reached only through an untyped claim) ──
describe("the centre picture, round 2 (artboard fidelity, accessibility, the neighbour rule)", () => {
  let F: ReturnType<typeof lib.plantFocus>;
  const nodes = () => all("dv-fnode");
  const settle = async () => {
    await waitFor(() => expect(Q("dv-centre")).toBeTruthy());
    await waitFor(() => expect(Q("dv-centre-wait")).toBeNull());
    await waitFor(() => expect(Q("dv-topics-wait")).toBeNull());
    await waitFor(() => expect(Q("dv-focus")).toBeTruthy());
  };
  const toSource = async (plant?: () => void, range?: { from: number; to: number }) => {
    if (range) {
      cleanup(); clearRequestLog(); resetState(); titles.clear(); lib.reset(); docs.reset(); saved.reset(); who = "alice"; seen = []; failTopicsRead = false;
      F = lib.plantFocus(); plant?.(); wire();
      render(<Discover subject="alice-sub" whoAnswered range={range} />);
      await waitFor(() => expect(screen.getByTestId("dv-map")).toBeTruthy());
    } else await boot("/library", () => { F = lib.plantFocus(); plant?.(); });
    await stepIn(/Focus mid topic/);
    const mem = () => all("dv-member").find((m) => m.getAttribute("data-id") === `content/source/${F.F}`)!;
    await waitFor(() => expect(mem()).toBeTruthy()); // under a range a source is drawn only once its join date has been read
    fireEvent.click(mem());
    await settle();
  };
  const toTopic = async (re: RegExp) => {
    await boot("/library", () => { F = lib.plantFocus(); });
    fireEvent.click(bubbleWith(re));
    await settle();
  };

  it("a topic is a circle (30 px on the canvas, r 15 here), a source a smaller circle, a claim a diamond; the topic centre is a circle too", async () => {
    await toSource();
    const topic = nodes().find((n) => n.getAttribute("data-kind") === "topic")!;
    expect(topic.querySelector(".dv-fshape")!.tagName.toLowerCase()).toBe("circle");
    expect(Number(topic.querySelector(".dv-fshape")!.getAttribute("r"))).toBe(15);
    const src = nodes().find((n) => n.getAttribute("data-kind") === "source")!;
    expect(src.querySelector(".dv-fshape")!.tagName.toLowerCase()).toBe("circle");
    expect(Number(src.querySelector(".dv-fshape")!.getAttribute("r"))).toBe(8);
    const clm = nodes().find((n) => n.getAttribute("data-kind") === "claim")!;
    expect(clm.querySelector(".dv-fshape")!.getAttribute("transform")).toMatch(/^rotate\(45/);
    await toTopic(/Focus mid topic/);
    expect(screen.getByTestId("dv-fcentre").querySelector(".dv-fshape")!.tagName.toLowerCase()).toBe("circle");
    expect(Number(screen.getByTestId("dv-fcentre").querySelector(".dv-fshape")!.getAttribute("r"))).toBe(15);
  });
  it("a claim at the centre is labelled with the claim's own text, not 'Claim'", async () => {
    await toSource();
    fireEvent.click(nodes().find((n) => n.getAttribute("data-key") === `claim:${F.claims[0]}`)!);
    await waitFor(() => expect(screen.getByTestId("dv-centre").getAttribute("data-kind")).toBe("claim"));
    await waitFor(() => expect(Q("dv-focus")).toBeTruthy());
    const c = screen.getByTestId("dv-fcentre");
    expect(c.textContent).toMatch(/^FOCUS-CLAIM 1in the centre$/);
    expect(c.getAttribute("aria-label")).toBe("FOCUS-CLAIM 1, in the centre");
  });
  it("the claim and 'same claim' colour is the plum token, never indigo", () => {
    const css = readFileSync("src/screens/discover/discover.css", "utf8");
    expect(css).toMatch(/\.dv-fk-claim \{ fill: var\(--plum\)/);
    expect(css).toMatch(/\.dv-fe-same \{ stroke: var\(--plum\)/);
    expect(css).toMatch(/\.dv-lg-same \{ border-top: 2px dotted var\(--plum\)/);
    expect(css).not.toMatch(/swatch-indigo/);
    expect(readFileSync("src/theme/tokens.css", "utf8")).toMatch(/--plum: #7d3a72;/);
  });
  it("every neighbour's accessible name is its own visible text (WCAG 2.5.3): no aria-label that could differ from what is drawn", async () => {
    await toSource();
    for (const n of nodes()) {
      expect(n.getAttribute("aria-label")).toBeNull();
      expect(n.getAttribute("role")).toBe("button");
      expect(n.textContent!.length).toBeGreaterThan(3);
      for (const t of n.querySelectorAll("text")) expect(t.getAttribute("aria-hidden")).toBeNull();
    }
    const first = nodes()[0];
    expect(first.textContent).toContain("FOCUS-CLAIM 1");
    expect(first.textContent).toContain("states");
  });
  it("a source on a claim where this source's edge has no type is not drawn and not counted: 14 stays 14", async () => {
    await toSource(() => {
      lib.plantClaim("c6000000-0000-4000-8000-0000000000e1", "FOCUS-UNTYPED claim");
      lib.plantEdge("c6000000-0000-4000-8000-0000000000e1", F.F, "");
      lib.plantEdge("c6000000-0000-4000-8000-0000000000e1", SRC(9), "corroborates");
    });
    expect(screen.getByTestId("dv-focus").getAttribute("data-total")).toBe("14");
    expect(screen.getByTestId("dv-fmore").textContent).toMatch(/^\+2 more/);
    expect(nodes().some((n) => n.getAttribute("data-key") === `source:${SRC(9)}`)).toBe(false);
    expect(Q("dv-untyped")!.textContent).toMatch(/1 connection/);
  });
  it("the Highlight chips (Sources, Claims, Gaps, Topics, Reports) dim a kind in the picture and bring it back", async () => {
    await toSource();
    const chips = all("dv-kchip");
    expect(chips.map((c) => c.textContent)).toEqual(["Sources", "Claims", "Gaps", "Topics", "Reports"]);
    expect(screen.getByTestId("dv-kinds").textContent).toMatch(/^Highlight:/);
    expect(nodes().every((n) => n.getAttribute("data-dim") === "")).toBe(true);
    fireEvent.click(chips.find((c) => c.getAttribute("data-kind") === "claim")!);
    expect(nodes().filter((n) => n.getAttribute("data-kind") === "claim").every((n) => n.getAttribute("data-dim") === "kind" && n.getAttribute("opacity") === "0.15")).toBe(true);
    expect(nodes().filter((n) => n.getAttribute("data-kind") !== "claim").every((n) => n.getAttribute("data-dim") === "")).toBe(true);
    expect(all("dv-kchip").find((c) => c.getAttribute("data-kind") === "claim")!.getAttribute("aria-pressed")).toBe("false");
    expect(nodes().length).toBe(12); // dimming changes no count and no place
    fireEvent.click(all("dv-kchip").find((c) => c.getAttribute("data-kind") === "claim")!);
    expect(nodes().every((n) => n.getAttribute("data-dim") === "")).toBe(true);
  });
  it("neighbours that joined outside the time range are dimmed (and said so); with no range nothing is dimmed", async () => {
    const today = todayNum();
    const dayIso = (d: number) => new Date(d * 86400e3 + 9 * 3600e3).toISOString();
    await toSource(() => {
      for (const id of F.claims) lib.setJoined(id, dayIso(today));
      lib.setJoined(F.claims[0], dayIso(today - 20)); // out of range
      lib.setJoined(F.claims[3], dayIso(today - 20)); // out of range
      lib.setJoined(SRC(2), dayIso(today - 20));      // an active other source, out of range
      lib.setJoined(SRC(3), dayIso(today));
      lib.setJoined(F.F, dayIso(today));
    }, { from: today - 2, to: today });
    await waitFor(() => expect(nodes().some((n) => n.getAttribute("data-dim") === "range")).toBe(true));
    const dimmed = nodes().filter((n) => n.getAttribute("data-dim") === "range").map((n) => n.getAttribute("data-key")).sort();
    expect(dimmed).toEqual([`claim:${F.claims[0]}`, `claim:${F.claims[3]}`, `source:${SRC(2)}`].sort());
    expect(nodes().length).toBe(12); // dimmed, not removed: the count and the places do not change
    expect(all("dv-fedge").filter((e) => e.getAttribute("data-dim") === "range").every((e) => e.getAttribute("opacity") === "0.15")).toBe(true);
    expect(screen.getByTestId("dv-frange").textContent).toMatch(/^3 of the 12 drawn joined outside the time range/);
    await toSource(() => { lib.setJoined(F.claims[0], dayIso(today - 20)); });
    expect(nodes().every((n) => n.getAttribute("data-dim") === "")).toBe(true);
  });
  it("a bubble click (was: 'Focus on this topic') leaves ONE crumb for the topic, and Step back goes to the map", async () => {
    await toTopic(/Focus mid topic/);
    expect(crumbs()).toEqual(["Library map"]);
    expect(screen.getByTestId("dv-here").textContent).toBe("Focus mid topic");
    fireEvent.click(screen.getByTestId("dv-back"));
    await waitFor(() => expect(Q("dv-centre")).toBeNull());
    expect(bubbles().length).toBeGreaterThan(0);
  });
  it("the picture comes first (chips, picture, legend), then the centre's own card and the connected list below it: R1, the growing list last", async () => {
    await toSource();
    const pane = Q("dv-focus")!.closest(".dv-fpane")!, side = Q("dv-centre-title")!.closest(".dv-fside")!;
    expect(pane && side && pane !== side).toBeTruthy();
    expect(pane.compareDocumentPosition(side) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(side.contains(all("dv-conn")[0])).toBe(true);
    expect(side.contains(Q("dv-act-open"))).toBe(true);
    expect(pane.contains(Q("dv-legend"))).toBe(true);
    expect(pane.contains(Q("dv-kinds"))).toBe(true);
    const css = readFileSync("src/screens/discover/discover.css", "utf8");
    expect(css).toMatch(/\.dv-centre-grid \{ display: flex; flex-direction: column;/); // one column: the picture is never squeezed beside the aside
    expect(css).not.toMatch(/grid-template-columns: minmax\(0, 1fr\) 340px/);
    expect(css).toMatch(/\.dv-focus \{[^}]*max-height: none/);
  });
  it("at phone width the picture uses the narrow board with larger type; wide it is the canvas's 820 x 660", async () => {
    await toSource();
    expect(screen.getByTestId("dv-focus").getAttribute("data-board")).toBe("wide");
    expect([screen.getByTestId("dv-focus").getAttribute("data-w"), screen.getByTestId("dv-focus").getAttribute("data-h")]).toEqual(["820", "660"]);
    const real = window.matchMedia;
    window.matchMedia = ((q: string) => ({ matches: /max-width: 700px/.test(q), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
    try {
      await toSource();
      expect(screen.getByTestId("dv-focus").getAttribute("data-board")).toBe("narrow");
      expect(Number(screen.getAllByTestId("dv-fnode")[0].querySelector("text")!.style.fontSize.replace("px", ""))).toBeGreaterThanOrEqual(18);
      expect(nodes().length).toBe(12);
    } finally { window.matchMedia = real; }
  });
  for (const [re, count] of [[/Focus one topic/, 1], [/Focus three topic/, 3], [/Focus mid topic/, 7], [/Focus big topic/, 18]] as const) {
    it(`for a topic of ${count} neighbours: circles, chips, aside, accessible names all hold`, async () => {
      await toTopic(re);
      expect(nodes().length).toBe(Math.min(count, 12));
      expect(nodes().every((n) => n.getAttribute("aria-label") === null && n.querySelector(".dv-fshape")!.tagName.toLowerCase() === "circle")).toBe(true);
      expect(all("dv-kchip").length).toBe(5);
      expect(Q("dv-focus")!.closest(".dv-fpane")).toBeTruthy();
      expect(crumbs()).toEqual(["Library map"]);
    });
  }
});

// ── rwr-discover-bubble: a topic bubble opens the focus picture straight away (canvas v116 Library.dc.html: bubble click into the focus view) ──
describe("a topic bubble opens the focus picture (rwr-discover-bubble)", () => {
  let F: ReturnType<typeof lib.plantFocus>;
  const nodes = () => all("dv-fnode");
  const picture = async () => {
    await waitFor(() => expect(Q("dv-centre")).toBeTruthy());
    await waitFor(() => expect(Q("dv-centre-wait")).toBeNull());
    await waitFor(() => expect(Q("dv-focus")).toBeTruthy());
  };
  const here = () => screen.getByTestId("dv-here").textContent;
  const open = async (re: RegExp) => { await boot("/library", () => { F = lib.plantFocus(); }); fireEvent.click(bubbleWith(re)); await picture(); };

  for (const [name, re, count] of [["one", /Focus one topic/, 1], ["three", /Focus three topic/, 3], ["mid", /Focus mid topic/, 7], ["twelve", /Focus twelve topic/, 12], ["big", /Focus big topic/, 18]] as const) {
    it(`a click on a topic of ${count} neighbour${count === 1 ? "" : "s"} opens the picture: the board, the centre ring and ${Math.min(count, 12)} nodes from the data${count > 12 ? ", '+" + (count - 12) + " more'" : ""}`, async () => {
      await open(re);
      expect(Q("dv-hood")).toBeNull(); // not the sunflower overview of the topic's pages
      expect(Q("dv-members")).toBeNull();
      expect(screen.getByTestId("dv-centre").getAttribute("data-kind")).toBe("topic");
      expect(Q("dv-focus-box")).toBeTruthy();
      expect(Q("dv-fcentre")).toBeTruthy();
      expect(nodes().length).toBe(Math.min(count, 12));
      expect(screen.getByTestId("dv-focus").getAttribute("data-total")).toBe(String(count));
      expect(F.counts[name]).toBe(count);
      if (count > 12) expect(screen.getByTestId("dv-fmore").textContent).toMatch(new RegExp(`^\\+${count - 12} more`)); else expect(Q("dv-fmore")).toBeNull();
      const step = 360 / nodes().length;
      nodes().forEach((n, i) => expect(Number(n.getAttribute("data-angle"))).toBeCloseTo(-90 + i * step, 0));
    });
  }
  it("the topic list under the map opens the picture too (same step as a bubble)", async () => {
    await boot("/library", () => { F = lib.plantFocus(); });
    fireEvent.click(all("dv-hood-open").find((b) => /Focus mid topic/.test(b.textContent ?? ""))!);
    await picture();
    expect(Q("dv-hood")).toBeNull();
    expect(nodes().length).toBe(7);
    expect(crumbs()).toEqual(["Library map"]);
  });
  it("Enter and Space on a focused bubble open the picture too", async () => {
    await open(/Focus mid topic/); // plant + a first open
    cleanup(); await boot("/library", () => { F = lib.plantFocus(); });
    fireEvent.keyDown(bubbleWith(/Focus mid topic/), { key: "Enter" });
    await picture();
    expect(nodes().length).toBe(7);
    cleanup(); await boot("/library", () => { F = lib.plantFocus(); });
    fireEvent.keyDown(bubbleWith(/Focus three topic/), { key: " " });
    await picture();
    expect(nodes().length).toBe(3);
  });
  it("the topic is named once in the breadcrumbs (Map > topic); Step back returns to the map", async () => {
    await open(/Focus mid topic/);
    expect(crumbs()).toEqual(["Library map"]);
    expect(here()).toBe("Focus mid topic");
    expect(all("dv-crumb").length + all("dv-here").length).toBe(2);
    expect(screen.getByTestId("dv-trail").textContent!.match(/Focus mid topic/g)!.length).toBe(1);
    fireEvent.click(screen.getByTestId("dv-back"));
    await waitFor(() => expect(Q("dv-map")).toBeTruthy());
    expect(Q("dv-focus")).toBeNull();
    expect(here()).toBe("Library map");
    expect(bubbles().length).toBeGreaterThan(0);
  });
  it("'Show all pages' on the picture opens the overview of the topic's pages; no second crumb for the same topic; 'Focus on this topic' is gone everywhere", async () => {
    await open(/Focus mid topic/);
    expect(Q("dv-hood-focus")).toBeNull();
    const all_ = screen.getByTestId("dv-hood-all");
    expect(all_.textContent).toBe("Show all pages");
    fireEvent.click(all_);
    await waitFor(() => expect(Q("dv-hood")).toBeTruthy());
    await membersIn();
    expect(Q("dv-focus")).toBeNull();
    expect(crumbs()).toEqual(["Library map"]);
    expect(screen.getByTestId("dv-trail").textContent!.match(/Focus mid topic/g)!.length).toBe(1);
    expect(Q("dv-hood-focus")).toBeNull();
    fireEvent.click(screen.getByTestId("dv-back"));
    await waitFor(() => expect(Q("dv-map")).toBeTruthy());
  });
  it("Enter and Space on a focused bubble are default-prevented (Space must not scroll the page)", async () => {
    await boot("/library", () => { F = lib.plantFocus(); });
    expect(fireEvent.keyDown(bubbleWith(/Focus mid topic/), { key: " " })).toBe(false);
    await picture();
    cleanup(); await boot("/library", () => { F = lib.plantFocus(); });
    expect(fireEvent.keyDown(bubbleWith(/Focus mid topic/), { key: "Enter" })).toBe(false);
    await picture();
    cleanup(); await boot("/library", () => { F = lib.plantFocus(); });
    expect(fireEvent.keyDown(bubbleWith(/Focus mid topic/), { key: "a" })).toBe(true); // any other key is left alone
  });
  it("'Show all pages' is absent when the picture's centre is a topic that is NOT on the map (a related-topic neighbour)", async () => {
    await boot("/library", () => { F = lib.plantFocus(); });
    expect(bubbles().some((b) => b.getAttribute("data-key") === "content/tool/focus-rel-a")).toBe(false); // the fixture's premise: not a map topic
    fireEvent.click(bubbleWith(/Focus big topic/));
    await picture();
    fireEvent.click(screen.getAllByText("Related topic A")[0].closest("button")!);
    await waitFor(() => expect(screen.getByTestId("dv-centre").getAttribute("data-id")).toBe("content/tool/focus-rel-a"));
    await picture();
    expect(screen.getByTestId("dv-centre").getAttribute("data-kind")).toBe("topic");
    expect(Q("dv-hood-all")).toBeNull();
  });
  it("'Show all pages' fits the overview to its pages: the viewport is the topic's own home view, not the map's", async () => {
    await boot("/library", () => { F = lib.plantFocus(); });
    const mapVp = vp();
    fireEvent.click(bubbleWith(/Focus mid topic/));
    await showAllPages();
    expect(vp()).not.toBe(mapVp);
    expect(vp()).toBe("5.930|505.6|318.4"); // fit() of the 8 nodes of "Focus mid topic" (the topic page and its 7 neighbours) (deterministic for this fixture)
  });
  it("a topic reached by clicking a neighbour is drawn as before, and 'Show all pages' is offered only for a topic the map holds", async () => {
    await open(/Focus big topic/);
    expect(Q("dv-hood-all")).toBeTruthy();
    fireEvent.click(nodes().find((n) => n.getAttribute("data-kind") === "source")!);
    await waitFor(() => expect(screen.getByTestId("dv-centre").getAttribute("data-kind")).toBe("source"));
    expect(Q("dv-hood-all")).toBeNull();
  });
});
