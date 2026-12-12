// Library > Insights (rwr-ins-ui-a). The back end is the shared fake of the real routes (e2e/insights-fake.mjs; the e2e stub drives the same).
// Planted marks: alice's ideas carry ALPHA-IDEA, bob's BRAVO-IDEA; no title of either may reach the page title or the browser's storage.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within, act } from "@testing-library/react";
import { Insights } from "../src/screens/insights/Insights";
import { App } from "../src/App";
import { setFetcher, requestLog, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { createInsightsFake } from "../e2e/insights-fake.mjs";
import { createFake, PEOPLE } from "../e2e/docs-fake.mjs";
import { createLibraryFake } from "../e2e/library-fake.mjs";
import { createSavedFake } from "../e2e/saved-fake.mjs";
import { createDaysFake } from "../e2e/timeline-fake.mjs";

type Person = "alice" | "bob";
const IDEA_A = "3f2a6c1e-0000-4000-8000-00000000000a";
const IDEA_B = "3f2a6c1e-0000-4000-8000-00000000000b";
const DAY = 86_400_000;
const today = () => Math.floor(Date.now() / DAY);
const ins = createInsightsFake();
const docs = createFake();
const lib = createLibraryFake({ docs });
const saved = createSavedFake();
let who: Person;
let failRead: string | null = null; // a path fragment that answers 500 once
let failCount = 0;
let ideas: Record<Person, { id: string; title: string }[]>;

function wire() {
  setFetcher(async (url, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const j = (status: number, b: unknown) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
    const p = url.split("?")[0];
    const me = PEOPLE[who];
    if (p === "/workbench/workspace/whoami") return j(200, { subject_sub: me.sub, actor_sub: me.sub, name: me.name });
    if (p === "/workbench/auth/me") return j(200, { mode: "forward-auth", signed_in: true, kind: "user", subject_sub: me.sub, name: me.name });
    if (p === "/workbench/contract/sessions") return j(200, { sessions: [] });
    if (p === "/workbench/intake/jobs") return j(200, { jobs: [] });
    if (p === "/workbench/contract/cleanup/sources") return j(200, { sources: [], total: 0 });
    if (p === "/workbench/contract/cleanup/reopen-candidates") return j(200, { candidates: [] });
    if (p === "/workbench/contract/ideas") return j(200, { ideas: ideas[who].map((i) => ({ ...i, status: "new", summary: "", current_revision: 1, updated_at: "2026-12-01T00:00:00Z" })) });
    if (failRead && failCount > 0 && p.includes(failRead)) { failCount--; return j(500, { error: "database says: relation attention_events does not exist" }); }
    const r = ins.handle(who, method, url, body) ?? lib.handle(who, method, url, body) ?? saved.handle(me, method, url, body) ?? docs.handle(who, method, url, body);
    if (!r) return j(404, { error: `no fake for ${method} ${url}` });
    return j(r.status, r.body);
  });
}
const SUB = (w: Person) => PEOPLE[w].sub;
function plantAlice() {
  ins.setState("alice", "on");
  ins.plant("alice", `idea:${IDEA_A}`, "open", 10, 2); ins.plant("alice", `idea:${IDEA_A}`, "cite", 3, 2); ins.plant("alice", `idea:${IDEA_A}`, "minutes", 40, 1);
  ins.plant("alice", "scope:workstation-hardware", "open", 8, 3); ins.plant("alice", "scope:workstation-hardware", "search", 2, 3);
  ins.plant("alice", "scope:old-topic", "open", 4, 20);
  ins.plant("alice", "source:s-old", "save", 1, 40);
}
function start(o: { person?: Person; range?: { from: number; to: number } | null } = {}) {
  cleanup(); clearRequestLog(); resetState(); ins.reset(); docs.reset(); lib.reset(); saved.reset();
  who = o.person ?? "alice"; failRead = null; failCount = 0;
  ideas = { alice: [{ id: IDEA_A, title: "ALPHA-IDEA cooling" }], bob: [{ id: IDEA_B, title: "BRAVO-IDEA gateways" }] };
  wire();
}
const mount = (subject: string | null, range: { from: number; to: number } | null = null) => render(<Insights subject={subject} range={range} />);
const urls = () => requestLog().map((r) => r.url);
const asked = (frag: string) => urls().filter((u) => u.includes(frag));
afterEach(() => cleanup());

describe("first run: asked once, nothing counted before the answer", () => {
  beforeEach(() => start());
  it("shows the opt-in card with the server's own words and reads no interests, heatmap or days", async () => {
    mount(SUB("alice"));
    await screen.findByTestId("ins-optin");
    expect(screen.getByTestId("ins-optin").textContent).toMatch(/Counted:.*what you open and for how long/);
    expect(screen.getByTestId("ins-optin").textContent).toMatch(/never sent to any model/);
    expect(screen.getByRole("button", { name: "Switch on" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Keep off" })).toBeTruthy();
    expect(asked("/interests") .concat(asked("/heatmap"), asked("/days"))).toEqual([]);
    expect(screen.queryByTestId("ins-heat")).toBeNull();
  });
  it("Switch on writes state on, then the interests appear", async () => {
    plantAlice(); ins.setState("alice", "off", false);
    mount(SUB("alice"));
    fireEvent.click(await screen.findByTestId("ins-switch-on"));
    await screen.findByTestId("ins-heat");
    expect(requestLog().some((r) => r.method === "PUT" && r.url.endsWith("/attention/state"))).toBe(true);
    expect(screen.getByTestId("ins").getAttribute("data-state")).toBe("on");
  });
  it("Keep off records the answer, stays off, and the question is not asked again", async () => {
    plantAlice(); ins.setState("alice", "off", false);
    const { unmount } = mount(SUB("alice"));
    fireEvent.click(await screen.findByTestId("ins-keep-off"));
    await screen.findByTestId("ins-off");
    expect(asked("/interests")).toEqual([]);
    unmount(); clearRequestLog();
    mount(SUB("alice"));
    await screen.findByTestId("ins-off");
    expect(screen.queryByTestId("ins-optin")).toBeNull();
    expect(screen.queryByTestId("ins-heat")).toBeNull();
    expect(asked("/interests").concat(asked("/heatmap"))).toEqual([]);
  });
});

describe("paused and off say so and show no learning", () => {
  for (const s of ["paused", "off"] as const) {
    it(`${s}: the tab says ${s}, no interests or heatmap are read or shown, though rows are held`, async () => {
      start(); plantAlice(); ins.setState("alice", s);
      mount(SUB("alice"));
      const off = await screen.findByTestId("ins-off");
      expect(off.textContent).toMatch(new RegExp(`Attention tracking is ${s}`));
      expect(screen.queryByTestId("ins-row")).toBeNull();
      expect(screen.queryByTestId("ins-heat")).toBeNull();
      expect(document.body.textContent).not.toMatch(/ALPHA-IDEA|workstation|Workstation/);
      expect(asked("/interests").concat(asked("/heatmap"))).toEqual([]);
    });
  }
  it("Resume turns learning back on", async () => {
    start(); plantAlice(); ins.setState("alice", "paused");
    mount(SUB("alice"));
    fireEvent.click(await screen.findByTestId("ins-resume"));
    await screen.findByTestId("ins-heat");
  });
});

describe("the heatmap and the interests are one ranking", () => {
  beforeEach(() => { start(); plantAlice(); });
  it("same names, same order, numbered '1. Name'; the list is numbered with tabular numbers and what was done", async () => {
    mount(SUB("alice"));
    await screen.findByTestId("ins-heat");
    await waitFor(() => expect(screen.getAllByTestId("ins-heat-label")[0].textContent).toMatch(/^1\. ALPHA-IDEA cooling$/));
    const labels = screen.getAllByTestId("ins-heat-label").map((b) => b.textContent!.replace(/^\d+\. /, ""));
    const rows = screen.getAllByTestId("ins-row").map((r) => within(r).getByTestId("ins-pick").querySelector("strong")!.textContent);
    expect(labels).toEqual(rows);
    expect(screen.getAllByTestId("ins-heat-label").map((b) => b.textContent!.match(/^\d+/)![0])).toEqual(rows.map((_, i) => String(i + 1)));
    expect(screen.getAllByTestId("ins-row")[0].textContent).toMatch(/opened 10 · 40 m reading · cited 3/);
    expect(screen.getAllByTestId("ins-row")[0].textContent).not.toContain(IDEA_A); // the opaque reference is never printed
    expect(screen.getAllByTestId("ins-cell").length).toBe(8 * rows.length);
  });
  it("clicking an interest highlights its heatmap row and dims the rest; clicking a heatmap row does the reverse; a second click clears", async () => {
    mount(SUB("alice"));
    await screen.findByTestId("ins-heat");
    const rows = () => screen.getAllByTestId("ins-row");
    fireEvent.click(within(rows()[1]).getByTestId("ins-pick"));
    expect(screen.getAllByTestId("ins-heat-label").map((b) => b.getAttribute("data-hl"))).toEqual(["false", "true", "false", "false"]);
    expect(screen.getAllByTestId("ins-heat-label").map((b) => b.getAttribute("data-dim"))).toEqual(["true", "false", "true", "true"]);
    expect(rows().map((r) => r.getAttribute("data-dim"))).toEqual(["true", "false", "true", "true"]);
    expect(screen.getAllByTestId("ins-cell").filter((c) => c.getAttribute("data-hl") === "true").length).toBe(8);
    fireEvent.click(screen.getAllByTestId("ins-heat-label")[2]);
    expect(rows().map((r) => r.getAttribute("data-hl"))).toEqual(["false", "false", "true", "false"]);
    fireEvent.click(screen.getAllByTestId("ins-heat-label")[2]);
    expect(rows().map((r) => r.getAttribute("data-dim"))).toEqual(["false", "false", "false", "false"]);
  });
  it("a range re-ranks (from and to are sent), says 'Ranked for', shows each row's in-range points and dims the weeks outside it", async () => {
    const t = today();
    mount(SUB("alice"), { from: t - 25, to: t - 15 }); // only the 20-days-ago topic is inside
    await waitFor(() => expect(screen.getAllByTestId("ins-row").length).toBeGreaterThan(0));
    expect(asked("/interests")[0]).toMatch(/from=\d{4}-\d{2}-\d{2}&to=\d{4}-\d{2}-\d{2}/);
    expect(screen.getByTestId("ins-ranked").textContent).toMatch(/^Ranked for /);
    expect(screen.getAllByTestId("ins-row").length).toBe(1);
    expect(screen.getAllByTestId("ins-row")[0].textContent).toMatch(/Old topic.*in this range: 4 points/);
    expect(screen.getAllByTestId("ins-week").some((w) => w.getAttribute("data-out") === "true")).toBe(true);
    expect(screen.getAllByTestId("ins-week").some((w) => w.getAttribute("data-out") === "false")).toBe(true);
  });
  it("no range says 'the whole span shown' and sends no from or to", async () => {
    mount(SUB("alice"));
    await screen.findByTestId("ins-heat");
    expect(screen.getByTestId("ins-ranked").textContent).toMatch(/whole span/);
    expect(asked("/interests")[0]).not.toMatch(/from=/);
  });
});

describe("what's tracked, don't track, pause and switch off", () => {
  beforeEach(() => { start(); plantAlice(); });
  it("the panel names what is counted and not, lists don't-track topics with Track again, and Pause / Switch tracking off act", async () => {
    mount(SUB("alice"));
    await screen.findByTestId("ins-heat");
    fireEvent.click(screen.getByTestId("ins-tracked-btn"));
    expect(screen.getByTestId("ins-tracked").textContent).toMatch(/Not tracked:.*never sent to a cloud model/s);
    expect(screen.getByTestId("ins-untracked-empty")).toBeTruthy();
    fireEvent.click(within(screen.getAllByTestId("ins-row")[1]).getByTestId("ins-dont-track"));
    await waitFor(() => expect(ins.untracked("alice")).toEqual(["scope:workstation-hardware"]));
    const body = requestLog().filter((r) => r.method === "PUT" && r.url.endsWith("/untracked"));
    expect(body.length).toBe(1);
    await waitFor(() => expect(within(screen.getByTestId("ins-tracked")).getByTestId("ins-untracked").textContent).toMatch(/Workstation hardware/));
    await waitFor(() => expect(screen.getAllByTestId("ins-trend").map((x) => x.textContent)).toContain("not tracked"));
    expect(screen.getAllByTestId("ins-row").map((r) => r.textContent).join("|")).toMatch(/not tracked: nothing new is recorded for this topic/);
    const hatched = screen.getAllByTestId("ins-cell").filter((c) => c.getAttribute("data-null") === "true");
    expect(hatched.length).toBe(8);
    fireEvent.click(within(screen.getByTestId("ins-tracked")).getByTestId("ins-track-again"));
    await waitFor(() => expect(ins.untracked("alice")).toEqual([]));
    fireEvent.click(screen.getByTestId("ins-pause"));
    await screen.findByTestId("ins-off");
    expect(screen.getByTestId("ins-off").textContent).toMatch(/paused/);
    fireEvent.click(screen.getByTestId("ins-switch-off"));
    await waitFor(() => expect(screen.getByTestId("ins").getAttribute("data-state")).toBe("off"));
    expect(screen.queryByTestId("ins-heat")).toBeNull();
  });
  it("a one-line 'Tracking is on · Pause' links to Settings > Attention", async () => {
    mount(SUB("alice"));
    await screen.findByTestId("ins-heat");
    expect(screen.getByTestId("ins-line").textContent).toMatch(/Tracking is on/);
    expect(screen.getByTestId("ins-pause-link").getAttribute("href")).toMatch(/^\/settings\?pane=user-attention-tracking/);
  });
  it("the library in numbers answers whatever the switch says, and is the caller's own", async () => {
    ins.setState("alice", "paused"); ins.setLibrary("alice", { documents: 7 }); ins.setLibrary("bob", { documents: 99 });
    mount(SUB("alice"));
    fireEvent.click(await screen.findByTestId("ins-tab-lib"));
    await screen.findByTestId("ins-library");
    expect(screen.getByTestId("n-documents").textContent).toBe("7");
    expect(screen.getByTestId("n-sources").textContent).toBe("120");
  });
});

describe("a failed read is the R4 card", () => {
  it("says what happened, that it is not fixable here, with Retry and Show details (allow-listed lines only); Retry reads again", async () => {
    start(); plantAlice();
    failRead = "/insights/interests"; failCount = 1;
    mount(SUB("alice"));
    const card = await screen.findByTestId("ins-read-failed");
    expect(card.textContent).toMatch(/What happened:.*could not be read/);
    expect(card.textContent).toMatch(/Can you fix it\?/);
    fireEvent.click(within(card).getByRole("button", { name: /Show details/ }));
    expect(card.textContent).toMatch(/the server answered with status 500/);
    expect(card.textContent).not.toMatch(/relation|database says/); // the server's own text never rides along
    fireEvent.click(within(card).getByRole("button", { name: /Retry/ }));
    await screen.findByTestId("ins-heat");
  });
  it("a failed first read (the tracking state) is the card too, and nothing else is shown", async () => {
    start(); failRead = "/insights/tracked"; failCount = 1;
    mount(SUB("alice"));
    await screen.findByTestId("ins-failed");
    expect(screen.queryByTestId("ins-optin")).toBeNull();
    expect(screen.queryByTestId("ins-heat")).toBeNull();
  });
});

describe("two identities", () => {
  it("bob never sees alice's interests, counts or names, and alice's notes are gone when the person changes", async () => {
    start(); plantAlice(); ins.setState("bob", "on"); ins.plant("bob", `idea:${IDEA_B}`, "open", 2, 1); ins.setLibrary("alice", { documents: 7 });
    const view = mount(SUB("alice"));
    await screen.findByTestId("ins-heat");
    fireEvent.click(screen.getByTestId("ins-tracked-btn"));
    fireEvent.click(within(screen.getAllByTestId("ins-row")[0]).getByTestId("ins-dont-track"));
    await screen.findByTestId("ins-note");
    who = "bob";
    view.rerender(<Insights subject={SUB("bob")} range={null} />);
    await waitFor(() => expect(screen.getAllByTestId("ins-row").length).toBe(1));
    const text = document.body.textContent!;
    expect(text).toMatch(/BRAVO-IDEA/);
    expect(text).not.toMatch(/ALPHA-IDEA|Workstation hardware|Old topic/);
    expect(screen.queryByTestId("ins-note")).toBeNull();
    expect(screen.queryByTestId("ins-tracked")).toBeNull(); // the panel and the highlight of the last person are gone
    fireEvent.click(screen.getByTestId("ins-tab-lib"));
    await waitFor(() => expect(screen.getByTestId("n-documents").textContent).toBe("0"));
  });
  it("no person is known yet: nothing is read", () => {
    start();
    mount(null);
    expect(screen.getByTestId("ins-waiting")).toBeTruthy();
    expect(requestLog().filter((r) => r.url.includes("/insights"))).toEqual([]);
  });
});

describe("the strip and the buttons", () => {
  it("Switch on in the tab makes the strip read its days again (it no longer says tracking is off); a button's accessible name starts with its visible text", async () => {
    start(); plantAlice(); ins.setState("alice", "off", false);
    window.history.pushState({}, "", "/library/insights");
    render(<App />);
    fireEvent.click(await screen.findByTestId("ins-switch-on"));
    await screen.findByTestId("ins-heat");
    await waitFor(() => expect(screen.getByTestId("timeline").getAttribute("data-feed")).toBe("ready"));
    expect(document.body.textContent).not.toMatch(/Attention tracking is off, so there is nothing to draw/);
    for (const b of screen.getAllByTestId("ins-dont-track")) expect(b.getAttribute("aria-label")!.startsWith(b.textContent!)).toBe(true);
  });
});

describe("page hygiene", () => {
  it("no select or datalist; nothing private in the title or the browser's storage; the controls sit above the lists", async () => {
    start(); plantAlice();
    localStorage.clear();
    mount(SUB("alice"));
    await screen.findByTestId("ins-heat");
    expect(document.querySelector("select, datalist")).toBeNull();
    expect(document.title).not.toMatch(/ALPHA|Workstation/);
    expect(Object.keys(localStorage).filter((k) => k !== "workbench.theme")).toEqual([]);
    expect(Object.keys(sessionStorage)).toEqual([]);
    const head = screen.getByTestId("ins-tracked-btn"), list = screen.getAllByTestId("ins-row")[0], heat = screen.getByTestId("ins-heat");
    for (const el of [head, screen.getByTestId("ins-tab-you")]) {
      expect(el.compareDocumentPosition(heat) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(el.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });
});

describe("in the Library", () => {
  it("the Insights tab renders this screen (not the 'not built yet' card), with the time strip above it", async () => {
    start(); plantAlice();
    window.history.pushState({}, "", "/library/insights");
    render(<App />);
    await screen.findByTestId("ins-heat");
    expect(screen.queryByTestId("panel-coming")).toBeNull();
    const strip = screen.getByTestId("timeline");
    expect(strip.compareDocumentPosition(screen.getByTestId("ins")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(asked("/insights/days").length).toBeGreaterThan(0);
    expect(screen.getByTestId("tl-ranked").textContent).toMatch(/^Ranked for the whole span shown$/); // the strip says what the list is ranked for
    act(() => undefined);
  });
});
void createDaysFake;
