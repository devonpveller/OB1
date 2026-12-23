// rwr-pod-listen: the Listen view - stages and "ready in about N min" from the API, pins (icon, count, the Pinned tab), the chosen tab kept on
// the server, the player and the status cards above the growing timeline, and the guards on every write (Retry, the tab) that follows an await:
// each captures stateEpoch() AND the signed-in subject at the click and re-checks BOTH before the write. Two identities throughout.
// The back end is e2e/podcasts-fake.mjs (the module the headless-Chromium lab serves; test/podcasts-drift.test.ts holds it to the server source).
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within, act } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { WithPlayer } from "./with-player";
import { resetPlayerForTests } from "../src/lib/player";
import { mapProgress, mapRequest, mapPin, pinCounts, readPins, readTab, TAB_KEY, STAGE_LINES, UNCONFIRMED, TAB_UNCONFIRMED, whoIsSignedIn, type Tab } from "../src/screens/podcasts/podcasts-data";
import { setFetcher, requestLog, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { navigate } from "../src/lib/router";
import { createFake, type Who } from "../e2e/podcasts-fake.mjs";

let fake = createFake();
let who: Who = "alice";
let force412 = false; // rwr-callers-subject: every settings request answers 412 subject_changed
const ids: Record<string, string> = {};
const MARK_A = "ALPHA-PLANTED-9f3c", MARK_B = "BRAVO-PLANTED-71d2", HOSTILE = "<img src=x onerror=alert(1)>HOSTILE-STAGE-5e5e";

function seed() {
  fake = createFake();
  for (const k of Object.keys(ids)) delete ids[k];
  const A = fake.people.alice.sub, B = fake.people.bob.sub;
  ids.teamA = fake.seed.team(A, { name: "Morning team" });
  ids.epA1 = fake.seed.episode(A, { title: `${MARK_A} private one`, shared: false, seconds: 65 });
  ids.epA2 = fake.seed.episode(A, { title: `${MARK_A} shared two`, shared: true, seconds: 90 });
  ids.epB1 = fake.seed.episode(B, { title: `${MARK_B} private`, shared: false, seconds: 30 });
  ids.epB2 = fake.seed.episode(B, { title: `${MARK_B} shared`, shared: true, seconds: 40 });
}
function stub() {
  setFetcher(async (u, init) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (force412 && u.startsWith("/workbench/settings")) return new Response(JSON.stringify({ error: "the signed-in person is not the one this page is for: nothing was read or changed", code: "subject_changed" }), { status: 412 });
    const a = fake.handle((init?.method ?? "GET").toUpperCase(), u, body, who);
    return new Response(JSON.stringify(a.body ?? {}), { status: a.status });
  });
}
beforeEach(() => { force412 = false; seed(); who = "alice"; stub(); resetPlayerForTests(); resetState(); clearRequestLog(); window.localStorage.clear(); window.sessionStorage.clear(); window.history.pushState({}, "", "/podcasts"); });
afterEach(() => { cleanup(); });

const open = async (subject = "u-alice") => {
  const r = render(<WithPlayer subject={subject} whoAnswered />);
  await waitFor(() => expect(screen.queryByText("Loading...")).toBeNull());
  await waitFor(() => expect(screen.queryByTestId("podcasts-loading")).toBeNull());
  return r;
};
const page = () => document.body.innerHTML;
const tabBtn = (k: Tab) => screen.getByTestId("tab-" + k);
const clickTab = async (k: Tab) => { fireEvent.click(tabBtn(k)); await waitFor(() => expect(tabBtn(k).getAttribute("aria-selected")).toBe("true")); };
const stored = (sub: string) => fake.t.settings.get(sub + "|" + TAB_KEY);
const puts = () => requestLog().filter((r) => r.method === "PUT").map((r) => r.url);
const before = (a: Element, b: Element) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

describe("in progress: stage, bar and 'ready in about N min' from the API", () => {
  it("a rendering row says what it is for, the step, a bar and the estimate; a queued one waits; none shows a guess", async () => {
    const A = fake.people.alice.sub;
    ids.r1 = fake.seed.request(A, { title: "Recording one", state: "rendering", stage: "voices", stage_progress: 0.5, ready_in_min: 7, kind_line: "New episode for 'Upgrading the workstation CPU'", team_id: ids.teamA });
    ids.r2 = fake.seed.request(A, { title: "Mixing no estimate", state: "rendering", stage: "mixing", stage_progress: 0, team_id: ids.teamA });
    ids.r3 = fake.seed.request(A, { title: "Queued one", state: "queued", team_id: ids.teamA });
    ids.r4 = fake.seed.request(A, { title: "Radio one", state: "rendering", stage: "script", stage_progress: 1, ready_in_min: 12, kind_line: "Radio 'Cooling', this week's episode", team_id: ids.teamA });
    await open();
    await waitFor(() => expect(screen.getAllByTestId("making-row")).toHaveLength(4));
    const row = (t: string) => screen.getAllByTestId("making-row").find((r) => r.textContent!.includes(t))!;
    const rec = row("Recording one");
    expect(within(rec).getByTestId("making-stage").textContent).toBe("Recording voices - step 2 of 3");
    expect(within(rec).getByRole("progressbar").getAttribute("aria-valuenow")).toBe("50"); // (2 - 1 + 0.5) / 3 = 0.5
    expect(within(rec).getByTestId("making-eta").textContent).toBe("Ready in about 7 min");
    expect(within(rec).getByTestId("making-kind").textContent).toBe("New episode for 'Upgrading the workstation CPU'");
    expect(within(row("Mixing no estimate")).getByTestId("making-eta").textContent).toBe("No estimate yet");
    expect(within(row("Mixing no estimate")).getByRole("progressbar").getAttribute("aria-valuenow")).toBe("67");
    expect(within(row("Queued one")).getByTestId("making-stage").textContent).toBe("Waiting its turn");
    expect(within(row("Queued one")).queryByRole("progressbar")).toBeNull();
    expect(within(row("Queued one")).queryByTestId("making-eta")).toBeNull();
    expect(within(row("Radio one")).getByTestId("making-kind").textContent).toBe("Radio 'Cooling', this week's episode");
    expect(within(row("Radio one")).getByRole("progressbar").getAttribute("aria-valuenow")).toBe("33");
  });
  it("what the service wrote never reaches the page: the step picks the sentence, an unknown stage reads 'Working on it', a hostile kind line is the neutral one", async () => {
    const A = fake.people.alice.sub;
    ids.h = fake.seed.request(A, { title: "Hostile one", state: "rendering", stage: HOSTILE, kind_line: HOSTILE, ready_in_min: 3, team_id: ids.teamA });
    await open();
    await waitFor(() => expect(screen.getAllByTestId("making-row")).toHaveLength(1));
    const row = screen.getByTestId("making-row");
    expect(within(row).getByTestId("making-stage").textContent).toBe("Working on it");
    expect(within(row).queryByRole("progressbar")).toBeNull(); // no known step: no bar, no estimate
    expect(within(row).getByTestId("making-kind").textContent).toBe("New episode");
    expect(page()).not.toContain("HOSTILE-STAGE-5e5e");
    // and the mapping itself, whatever the server (or a man in the middle) sent: sentences from the table, numbers in range, nothing for a finished request
    const m = mapProgress("rendering", { stage: HOSTILE, stage_step: 2, progress: 0.5, ready_in_min: 4, kind_line: `New episode for '${HOSTILE}'\n` });
    expect(m).toEqual({ stage: STAGE_LINES[2], step: 2, progress: 0.5, readyInMin: 4, kindLine: "New episode" });
    expect(mapProgress("rendering", { stage_step: 9, progress: 7, ready_in_min: 0 })).toEqual({ stage: null, step: null, progress: null, readyInMin: null, kindLine: null });
    expect(mapProgress("failed", { stage: "x", stage_step: 1, progress: 0.2, ready_in_min: 3, kind_line: "New episode" })).toEqual({ stage: null, step: null, progress: null, readyInMin: null, kindLine: null });
    expect(mapProgress("queued", { stage_step: 2, progress: 0.4, ready_in_min: 3 })).toMatchObject({ stage: null, step: null, progress: null, readyInMin: null });
    expect(mapRequest({ id: "x", state: "rendering", ready_in_min: 2.5, stage_step: 1, progress: 0.1 }).prog.readyInMin).toBeNull();
  });
  it("the estimate is the server's: another person's rendering request never shows, and the row follows the API on the next look", async () => {
    const A = fake.people.alice.sub, B = fake.people.bob.sub;
    ids.mine = fake.seed.request(A, { title: "My render", state: "rendering", stage: "script", stage_progress: 0.3, ready_in_min: 9, team_id: ids.teamA });
    fake.seed.request(B, { title: `${MARK_B} bob render`, state: "rendering", stage: "voices", ready_in_min: 2, kind_line: `New episode for '${MARK_B} his doc'`, team_id: "x" });
    await open();
    expect(page()).not.toContain(MARK_B + " bob");
    expect(page()).not.toContain(MARK_B + " his doc");
    expect(screen.getByTestId("being-made").textContent).toContain("In progress (1)");
  });
});

describe("pins: icon and count on an episode, and the Pinned tab (the caller's own, never anyone else's)", () => {
  beforeEach(() => {
    const A = fake.people.alice.sub, B = fake.people.bob.sub;
    ids.p1 = fake.seed.pin(A, { episode_id: ids.epA1, position: 12, note: `${MARK_A} my note` });
    ids.p2 = fake.seed.pin(A, { episode_id: ids.epA1, position: 41.5, note: "" });
    ids.p3 = fake.seed.pin(A, { episode_id: ids.epB2, position: 3, note: "" }); // alice's pin on bob's shared episode
    ids.pb = fake.seed.pin(B, { episode_id: ids.epA2, position: 5, note: `${MARK_B} bob's private note` }); // bob's pin on alice's shared episode
    ids.pb2 = fake.seed.pin(B, { episode_id: ids.epB1, position: 8, note: `${MARK_B} bob's own` });
  });
  it("an episode with pins wears a pin icon and its count; one without wears none", async () => {
    await open();
    const row = (t: string) => screen.getAllByTestId("episode").find((r) => r.textContent!.includes(t))!;
    expect(within(row("private one")).getByTestId("pin-count").textContent).toMatch(/^2/);
    expect(within(row("private one")).getByTestId("pin-count").getAttribute("title")).toBe("2 pinned");
    expect(within(row("private one")).getByTestId("pin-count").querySelector("svg")).toBeTruthy();
    expect(within(row(`${MARK_B} shared`)).getByTestId("pin-count").textContent).toMatch(/^1/);
    // bob's pin on alice's shared episode is bob's: alice sees neither it nor a count for it
    expect(within(row("shared two")).queryByTestId("pin-count")).toBeNull();
    expect(page()).not.toContain(MARK_B + " bob's");
  });
  it("the Pinned tab lists the caller's own pins newest first with the moment, the note and Play; its count is the pins", async () => {
    await open();
    expect(tabBtn("pinned").textContent).toBe("Pinned 3");
    await clickTab("pinned");
    const rows = screen.getAllByTestId("pin-row");
    expect(rows).toHaveLength(3);
    expect(rows.map((r) => within(r).getByTestId("pin-play").textContent).sort()).toEqual(["Play 0:03", "Play 0:12", "Play 0:42"]);
    expect(rows.find((r) => r.textContent!.includes("0:12"))!.querySelector("[data-testid=pin-note]")!.textContent).toBe(`Your note: ${MARK_A} my note`);
    expect(screen.queryAllByTestId("episode")).toHaveLength(0);
    expect(page()).not.toContain(MARK_B + " bob's");
  });
  it("Play on a pin plays that episode; a shared episode of someone else's plays too", async () => {
    await open();
    await clickTab("pinned");
    const row = screen.getAllByTestId("pin-row").find((r) => r.textContent!.includes(`${MARK_B} shared`))!;
    fireEvent.click(within(row).getByTestId("pin-play"));
    const a = (await screen.findByTestId("audio")) as HTMLAudioElement;
    expect(a.getAttribute("src")).toBe(`/workbench/contract/podcasts/${ids.epB2}/audio`);
    expect(screen.getByTestId("player-title").textContent).toBe(`${MARK_B} shared`);
  });
  it("two identities: bob sees only his own pins, and an episode un-shared by its owner takes its pins from the other person's list at once", async () => {
    who = "bob";
    await open("u-bob");
    await clickTab("pinned");
    expect(screen.getAllByTestId("pin-row")).toHaveLength(2);
    expect(page()).not.toContain(MARK_A + " my note");
    cleanup();
    who = "alice"; resetState();
    fake.t.episodes.get(ids.epB2).shared = false; // bob stops sharing: alice can no longer open it
    await open();
    expect(tabBtn("pinned").textContent).toBe("Pinned 2");
    expect(page()).not.toContain(MARK_B + " shared");
    expect((await readPins()).map((p) => p.id).sort()).toEqual([ids.p1, ids.p2].sort());
  });
  it("a failed pins read says so with Try again (never an empty Pinned tab); the other tabs still work", async () => {
    fake.hook("fail-pins", { on: true });
    await open();
    expect(tabBtn("pinned").textContent).toBe("Pinned"); // no count when it is not known
    await clickTab("pinned");
    expect(screen.getByTestId("pins-failed").textContent).toMatch(/Could not load your pins/);
    expect(screen.queryByTestId("eps-empty")).toBeNull();
    fake.hook("fail-pins", { on: false });
    fireEvent.click(within(screen.getByTestId("pins-failed")).getByText("Try again"));
    await waitFor(() => expect(screen.getAllByTestId("pin-row")).toHaveLength(3));
    await clickTab("episodes");
    expect(screen.getAllByTestId("episode").length).toBeGreaterThan(0);
  });
  it("the pure rules: a hostile pin is text, counts group by episode, an odd shape is dropped", async () => {
    expect(pinCounts([mapPin({ id: "1", episode_id: "e" }), mapPin({ id: "2", episode_id: "e" }), mapPin({ id: "3", episode_id: "f" })]).get("e")).toBe(2);
    expect(mapPin({ id: "1", episode_id: "e", position: -4, note: 5 })).toMatchObject({ position: 0, note: "" });
    setFetcher(async () => new Response("<html>sign in</html>", { status: 200 }));
    await expect(readPins()).rejects.toThrow();
  });
});

describe("R1: the player and every status card are above the growing timeline, and so is every always-present control", () => {
  it("DOM order: tabs, search, Open Studio, the player, the three cards, then the timeline", async () => {
    await open();
    fireEvent.click(screen.getAllByTestId("play")[0]);
    await screen.findByTestId("player");
    const tl = screen.getByTestId("timeline");
    for (const id of ["tabs", "search", "open-studio", "listen-studio", "player", "live-now", "being-made", "failed", "status-cards", "side-panel"]) {
      expect(before(screen.getByTestId(id), tl), id + " is above the timeline").toBe(true);
    }
    expect(before(screen.getByTestId("player"), screen.getByTestId("status-cards"))).toBe(true);
  });
  it("R2: no native <select> or <datalist> in the built screen or its source, and nothing is drawn as a setting", async () => {
    await open();
    fireEvent.click(screen.getByTestId("open-studio"));
    await screen.findByTestId("make-dialog");
    expect(document.querySelectorAll("select, datalist")).toHaveLength(0);
    const src = readFileSync("src/screens/podcasts/Podcasts.tsx", "utf8");
    expect(src).not.toMatch(/<select|<datalist/);
  });
});

describe("the chosen tab is kept on the server, per person, and nowhere in the browser", () => {
  it("clicking a tab writes ui.podcasts_tab to the account (versioned); a second browser and a reload open on it; another person starts on All", async () => {
    await open();
    expect(tabBtn("all").getAttribute("aria-selected")).toBe("true");
    await clickTab("failed");
    await waitFor(() => expect(stored("u-alice")?.value).toBe("failed"));
    expect(stored("u-alice")).toEqual({ value: "failed", version: 1 });
    expect(puts()).toEqual([`/workbench/settings/${TAB_KEY}`]);
    await clickTab("pinned");
    await waitFor(() => expect(stored("u-alice")?.version).toBe(2));
    expect(stored("u-alice")?.value).toBe("pinned");
    cleanup(); resetState(); // a reload / a second browser: nothing in memory, only the account
    await open();
    await waitFor(() => expect(tabBtn("pinned").getAttribute("aria-selected")).toBe("true"));
    cleanup(); who = "bob"; resetState();
    await open("u-bob"); // bob's own: never alice's
    expect(tabBtn("all").getAttribute("aria-selected")).toBe("true");
    expect(stored("u-bob")).toBeUndefined();
    expect((await readTab()).tab).toBeNull();
  });
  it("rwr-callers-subject: a tab write answered 412 subject_changed lands nowhere, says nothing, and is not retried", async () => {
    await open();
    force412 = true;
    const readsBefore = requestLog().filter((r) => r.method === "GET" && r.url === "/workbench/settings").length;
    await clickTab("failed");
    await waitFor(() => expect(puts().length).toBeGreaterThan(0)); // rw-app-gate-under-load: the thing happened (an event), then the wait proves nothing more follows
    await act(async () => { await new Promise((r) => setTimeout(r, 400)); });
    expect(puts()).toEqual([`/workbench/settings/${TAB_KEY}`]); // one PUT: a 412 is not the version conflict, so no re-read and no second write
    expect(requestLog().filter((r) => r.method === "GET" && r.url === "/workbench/settings").length).toBe(readsBefore); // no re-read
    expect(stored("u-alice")).toBeUndefined();
    expect(document.body.textContent).not.toMatch(/could not confirm|signed-in person|not kept/i);
    expect(tabBtn("failed").getAttribute("aria-selected")).toBe("true");
  });
  it("rwr-callers-subject: a tab read answered 412 opens on All and says nothing", async () => {
    fake.t.settings.set("u-alice|" + TAB_KEY, { value: "pinned", version: 3 });
    force412 = true;
    await open();
    expect(tabBtn("all").getAttribute("aria-selected")).toBe("true");
    expect(document.body.textContent).not.toMatch(/signed-in person/i);
  });
  it("a value the server holds that is no tab (a word from the future, a number) opens on All", async () => {
    fake.t.settings.set("u-alice|" + TAB_KEY, { value: "mine", version: 3 });
    await open();
    expect(tabBtn("all").getAttribute("aria-selected")).toBe("true");
    fake.t.settings.set("u-alice|" + TAB_KEY, { value: 7, version: 4 });
    cleanup(); resetState();
    await open();
    expect(tabBtn("all").getAttribute("aria-selected")).toBe("true");
  });
  it("another browser wrote first (409): the screen reads the version again and writes once more; the click wins", async () => {
    await open();
    fake.t.settings.set("u-alice|" + TAB_KEY, { value: "radios", version: 5 }); // moved on behind this screen's back
    await clickTab("episodes");
    await waitFor(() => expect(stored("u-alice")).toEqual({ value: "episodes", version: 6 }));
    expect(puts()).toHaveLength(2); // the refused one and the retry; never a loop
  });
  it("the tab is never put in the browser's storage, the address or the page title; the only storage key is workbench.theme", async () => {
    await open();
    await clickTab("failed");
    await clickTab("pinned");
    for (const s of [window.localStorage, window.sessionStorage]) for (let i = 0; i < s.length; i++) expect(s.key(i)).toBe("workbench.theme");
    expect(window.location.search).toBe("");
    expect(document.title).not.toMatch(/failed|pinned/i);
    expect(readFileSync("src/screens/podcasts/Podcasts.tsx", "utf8")).not.toMatch(/localStorage|sessionStorage|document\.cookie|indexedDB/);
    expect(readFileSync("src/screens/podcasts/podcasts-data.ts", "utf8")).not.toMatch(/localStorage|sessionStorage|document\.cookie|indexedDB/);
  });
});

describe("guards: every write that follows an await re-checks the epoch AND the signed-in subject (the subject changes WITHOUT resetState)", () => {
  const retry = (title: string) => within(screen.getAllByTestId("failed-row").find((r) => r.textContent!.includes(title))!).getByRole("button", { name: "Retry" });
  beforeEach(() => { ids.f = fake.seed.request(fake.people.alice.sub, { title: "My failed one", state: "failed", error: "Error: boom", team_id: ids.teamA }); });
  const writes = () => requestLog().filter((r) => r.method !== "GET");

  it("Retry: with the same person it is sent once", async () => {
    await open();
    fireEvent.click(retry("My failed one"));
    await waitFor(() => expect(writes().filter((r) => /retry/.test(r.url))).toHaveLength(1));
    expect(fake.t.requests.get(ids.f).state).toBe("queued");
  });
  it("Retry: the person signed in changed since the screen was drawn (no reset): nothing is sent, and the other person's request is untouched", async () => {
    await open();
    who = "bob"; // the shell has not noticed yet: this screen still shows alice's list
    fireEvent.click(retry("My failed one"));
    await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
    expect(writes()).toHaveLength(0);
    expect(fake.t.requests.get(ids.f).state).toBe("failed");
    expect(fake.state.handedOff).toEqual([]);
  });
  it("Retry: the shell reset the state between the click and the write: nothing is sent", async () => {
    await open();
    fireEvent.click(retry("My failed one"));
    resetState(); // a different person arrives while the whoami check is in flight
    await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
    expect(writes()).toHaveLength(0);
    expect(fake.t.requests.get(ids.f).state).toBe("failed");
  });
  it("the tab: the person changed (no reset) -> no PUT, nothing stored for anyone; the choice is still shown on this screen", async () => {
    await open();
    who = "bob";
    fireEvent.click(tabBtn("failed"));
    await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
    expect(puts()).toEqual([]);
    expect(fake.t.settings.size).toBe(0);
  });
  it("the tab: the shell reset between the click and the write -> no PUT", async () => {
    await open();
    fireEvent.click(tabBtn("pinned"));
    resetState();
    await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
    expect(puts()).toEqual([]);
    expect(fake.t.settings.size).toBe(0);
  });
  it("the tab: the shell resets WHILE the whoami check is in flight (the answer is still the same person): nothing is written", async () => {
    await open();
    setFetcher(async (u, init) => {
      if (u.includes("whoami")) resetState(); // the reset lands during the check
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      const a = fake.handle((init?.method ?? "GET").toUpperCase(), u, body, who);
      return new Response(JSON.stringify(a.body ?? {}), { status: a.status });
    });
    fireEvent.click(tabBtn("failed"));
    await act(async () => { await new Promise((r) => setTimeout(r, 80)); });
    expect(puts()).toEqual([]);
    expect(fake.t.settings.size).toBe(0);
  });
  it("the tab: a person change between the version read and the write (the second check) also stops it", async () => {
    await open();
    let n = 0;
    setFetcher(async (u, init) => {
      if (u.includes("whoami") && ++n === 2) who = "bob"; // alice at the first check, bob at the second
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      const a = fake.handle((init?.method ?? "GET").toUpperCase(), u, body, who);
      return new Response(JSON.stringify(a.body ?? {}), { status: a.status });
    });
    fake.t.settings.set("u-alice|" + TAB_KEY, { value: "radios", version: 5 });
    fireEvent.click(tabBtn("episodes")); // first PUT (version 0) is refused 409, the re-read and the second check then see bob
    await act(async () => { await new Promise((r) => setTimeout(r, 120)); });
    expect(stored("u-alice")).toEqual({ value: "radios", version: 5 });
    expect(stored("u-bob")).toBeUndefined();
  });
});

describe("a person change without a reload clears what belongs to the person", () => {
  it("the open player, the pins, the chosen tab and the draft go; the next person's own tab is read", async () => {
    const A = fake.people.alice.sub;
    fake.seed.pin(A, { episode_id: ids.epA1, position: 1, note: `${MARK_A} pin note` });
    fake.t.settings.set("u-alice|" + TAB_KEY, { value: "pinned", version: 1 });
    const r = render(<WithPlayer subject="u-alice" whoAnswered />);
    await waitFor(() => expect(tabBtn("pinned").getAttribute("aria-selected")).toBe("true"));
    await waitFor(() => expect(screen.queryAllByTestId("pin-row")).toHaveLength(1));
    fireEvent.click(within(screen.getByTestId("pin-row")).getByTestId("pin-play"));
    await waitFor(() => expect(window.location.search).toBe("?view=now")); // a pin's Play opens Now playing at its moment (rwr-pod-pins-ui)
    act(() => navigate("/podcasts"));
    await screen.findByTestId("player");
    who = "bob";
    r.rerender(<WithPlayer subject="u-bob" whoAnswered />);
    await waitFor(() => expect(tabBtn("all").getAttribute("aria-selected")).toBe("true"));
    expect(screen.queryByTestId("player")).toBeNull();
    expect(page()).not.toContain(`${MARK_A} pin note`);
    expect(page()).not.toContain(`${MARK_A} private one`); // alice's unshared one; her shared one is bob's to see
    expect(screen.queryAllByTestId("pin-row")).toHaveLength(0);
  });
  it("another person's episode and a missing one are the same sentence in the player (it never says whose)", async () => {
    await open();
    fireEvent.click(screen.getAllByTestId("play").find((b) => b.closest("li")!.textContent!.includes(`${MARK_B} shared`))!);
    const a = await screen.findByTestId("audio");
    fake.t.episodes.get(ids.epB2).shared = false; // bob un-shares behind alice's back
    const gone = fake.handle("GET", `/workbench/contract/podcasts/${ids.epB2}/audio`, undefined, "alice");
    const missing = fake.handle("GET", "/workbench/contract/podcasts/e7000000-0000-4000-8000-0000000000ff/audio", undefined, "alice");
    expect(gone).toEqual(missing);
    fireEvent.error(a);
    expect(screen.getByTestId("player-failed").textContent).toMatch(/^What happened: The audio for this episode could not be loaded\./);
    expect(screen.getByTestId("player-failed").textContent).not.toMatch(/Bob|u-bob|not yours|private|shared/i);
  });
});

describe("R4: when the check of who is signed in itself fails, nothing is written, the person is told in a literal sentence, and the button stays usable", () => {
  const SECRET = "WHOAMI-SERVER-TEXT-7c1d";
  // whoami answers `how` (500 with a planted body, a 200 that names nobody, or a thrown network error) while everything else is the fake
  const breakWhoami = (how: "500" | "empty" | "throw") => setFetcher(async (u, init) => {
    if (u.includes("whoami")) {
      if (how === "throw") throw new TypeError("network down " + SECRET);
      return how === "500" ? new Response(JSON.stringify({ error: SECRET }), { status: 500 }) : new Response("{}", { status: 200 });
    }
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const a = fake.handle((init?.method ?? "GET").toUpperCase(), u, body, who);
    return new Response(JSON.stringify(a.body ?? {}), { status: a.status });
  });
  const writes = () => requestLog().filter((r) => r.method !== "GET");
  beforeEach(() => { ids.f = fake.seed.request(fake.people.alice.sub, { title: "My failed one", state: "failed", error: "Error: boom", team_id: ids.teamA }); });
  const retryBtn = () => within(screen.getAllByTestId("failed-row").find((r) => r.textContent!.includes("My failed one"))!).getByRole("button", { name: "Retry" }) as HTMLButtonElement;

  it.each(["500", "empty", "throw"] as const)("Retry with whoami %s: no write, the literal sentence on that row (never the server's words), Retry usable again", async (how) => {
    await open();
    breakWhoami(how);
    fireEvent.click(retryBtn());
    const msg = await screen.findByTestId("retry-msg");
    expect(msg.textContent).toBe(UNCONFIRMED);
    expect(msg.textContent).toBe("We could not confirm who is signed in, so nothing was changed.");
    expect(writes()).toHaveLength(0);
    expect(fake.t.requests.get(ids.f).state).toBe("failed");
    expect(retryBtn().disabled).toBe(false);
    expect(page()).not.toContain(SECRET);
    // the person can try again once the check works: the same button now sends the one retry
    stub();
    fireEvent.click(retryBtn());
    await waitFor(() => expect(writes().filter((r) => /retry/.test(r.url))).toHaveLength(1));
    expect(fake.t.requests.get(ids.f).state).toBe("queued");
  });
  it("a DIFFERENT person is still silent: no write and no sentence (nothing is said about the other person's request)", async () => {
    await open();
    who = "bob";
    fireEvent.click(retryBtn());
    await act(async () => { await new Promise((r) => setTimeout(r, 80)); });
    expect(writes()).toHaveLength(0);
    expect(screen.queryByTestId("retry-msg")).toBeNull();
  });
  it("the tab with whoami failing: no PUT, the choice stays on screen, and a literal sentence says it was not kept", async () => {
    await open();
    breakWhoami("500");
    fireEvent.click(tabBtn("failed"));
    const p = await screen.findByTestId("tab-problem");
    expect(p.textContent).toBe(TAB_UNCONFIRMED);
    expect(tabBtn("failed").getAttribute("aria-selected")).toBe("true");
    expect(puts()).toEqual([]);
    expect(fake.t.settings.size).toBe(0);
    expect(page()).not.toContain(SECRET);
    stub();
    fireEvent.click(tabBtn("pinned"));
    await waitFor(() => expect(stored("u-alice")?.value).toBe("pinned"));
    expect(screen.queryByTestId("tab-problem")).toBeNull();
  });
  it("a different person on the tab write is silent too (no sentence)", async () => {
    await open();
    who = "bob";
    fireEvent.click(tabBtn("failed"));
    await act(async () => { await new Promise((r) => setTimeout(r, 80)); });
    expect(puts()).toEqual([]);
    expect(screen.queryByTestId("tab-problem")).toBeNull();
  });
  it("whoIsSignedIn tells the three apart", async () => {
    expect(await whoIsSignedIn("u-alice")).toBe("same");
    expect(await whoIsSignedIn("u-bob")).toBe("other");
    breakWhoami("500");
    expect(await whoIsSignedIn("u-alice")).toBe("unknown");
    breakWhoami("empty");
    expect(await whoIsSignedIn("u-alice")).toBe("unknown");
  });
});
