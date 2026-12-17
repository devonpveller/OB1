// The Podcasts screen (rwr-podcasts): the three tabs and what each lists, being made, failed with Try again, the player, Make an episode
// from each kind of thing, the two-identity planted-marker test, a person switch without a reload, and nothing kept in the browser.
// The back end is e2e/podcasts-fake.mjs, the SAME module the headless-Chromium lab serves (test/podcasts-drift.test.ts holds it to the
// server's own source).
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within, act } from "@testing-library/react";
import { POLL_MS } from "../src/screens/podcasts/Podcasts";
import { WithPlayer } from "./with-player";
import { resetPlayerForTests } from "../src/lib/player";
import { audioUrl, fromSearch, makeBody, mapRequest, makeEpisode, retryRequest, readEpisodes, readRequests, matches, beingMade, failed as failedOf, lengthText, tabCounts, timeline, dayLabel, type Episode, type Tab } from "../src/screens/podcasts/podcasts-data";
import { App } from "../src/App";
import { setFetcher, requestLog, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { createFake, type Who } from "../e2e/podcasts-fake.mjs";

let fake = createFake();
let who: Who = "alice";
const ids: Record<string, string> = {};
const MARK_A = "ALPHA-PLANTED-9f3c", MARK_B = "BRAVO-PLANTED-71d2";

function seed() {
  fake = createFake();
  for (const k of Object.keys(ids)) delete ids[k];
  const A = fake.people.alice.sub, B = fake.people.bob.sub;
  ids.teamA = fake.seed.team(A, { name: "Morning team" });
  ids.teamA2 = fake.seed.team(A, { name: "Evening team" });
  ids.teamB = fake.seed.team(B, { name: `${MARK_B} team` });
  ids.epA1 = fake.seed.episode(A, { title: `${MARK_A} private one`, shared: false, seconds: 65 });
  ids.epA2 = fake.seed.episode(A, { title: `${MARK_A} shared two`, shared: true });
  ids.epB1 = fake.seed.episode(B, { title: `${MARK_B} private`, shared: false });
  ids.epB2 = fake.seed.episode(B, { title: `${MARK_B} shared`, shared: true });
  ids.reqQ = fake.seed.request(A, { title: `${MARK_A} waiting`, state: "queued", team_id: ids.teamA });
  ids.reqR = fake.seed.request(A, { title: `${MARK_A} rendering`, state: "rendering", team_id: ids.teamA });
  ids.reqF = fake.seed.request(A, { title: `${MARK_A} broke`, state: "failed", error: "engine down", team_id: ids.teamA });
  ids.reqD = fake.seed.request(A, { title: `${MARK_A} finished`, state: "done", episode_id: ids.epA1, team_id: ids.teamA });
  ids.reqBF = fake.seed.request(B, { title: `${MARK_B} broke`, state: "failed", error: "engine down", team_id: ids.teamB });
  ids.runA = fake.seed.run(A, { question: `${MARK_A} run question` });
  ids.runB = fake.seed.run(B, { question: `${MARK_B} run question` });
  ids.ideaA = fake.seed.idea(A, { title: `${MARK_A} idea` });
  ids.ideaB = fake.seed.idea(B, { title: `${MARK_B} idea` });
  ids.docA = fake.seed.document(A, { path: "documents/k-a/Plan.md", title: `${MARK_A} plan` });
  ids.docB = fake.seed.document(B, { path: "documents/k-b/Secret.md", title: `${MARK_B} secret` });
  ids.reportA = fake.seed.report(A);
  ids.reportB = fake.seed.report(B);
  fake.seed.page("retrieval", "Retrieval");
}

function stub(subject?: () => Who) {
  setFetcher(async (u, init) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const a = fake.handle((init?.method ?? "GET").toUpperCase(), u, body, (subject ?? (() => who))());
    return new Response(JSON.stringify(a.body ?? {}), { status: a.status });
  });
}

beforeEach(() => { seed(); who = "alice"; stub(); resetPlayerForTests(); resetState(); clearRequestLog(); window.localStorage.clear(); window.sessionStorage.clear(); window.history.pushState({}, "", "/podcasts"); });
afterEach(() => { cleanup(); });

const A = () => fake.people.alice.sub;
const open = async (subject = "u-alice") => {
  const r = render(<WithPlayer subject={subject} whoAnswered />);
  await waitFor(() => expect(screen.queryByText("Loading the episodes...")).toBeNull());
  await waitFor(() => expect(screen.queryByTestId("podcasts-loading")).toBeNull());
  return r;
};
const titles = () => screen.queryAllByTestId("episode").map((r) => r.querySelector(".pc-title")!.textContent);
const tab = async (k: Tab) => { fireEvent.click(screen.getByTestId("tab-" + k)); await waitFor(() => expect(screen.getByTestId("tab-" + k).getAttribute("aria-selected")).toBe("true")); };
const writes = () => requestLog().filter((r) => r.method !== "GET").map((r) => r.method + " " + r.url.replace("/workbench/contract/podcasts", ""));
const page = () => document.body.innerHTML;
const retryBtn = () => within(screen.getAllByTestId("failed-row")[0]).getByRole("button", { name: "Retry" });
// a control that offers to share something (the Shared tab is a filter, not an offer)
const shareControls = () => [...document.querySelectorAll("button, a, input")].filter((b) => b.getAttribute("role") !== "tab" && /share/i.test((b.textContent ?? "") + (b.getAttribute("aria-label") ?? ""))).map((b) => b.textContent);

describe("the tabs and the timeline", () => {
  it("the six tabs, in the canvas's order, with a count each; Mine and Shared are labels on the rows, not tabs", async () => {
    await open();
    expect([...screen.getByTestId("tabs").querySelectorAll("[role=tab]")].map((t) => t.textContent)).toEqual(["All 6", "Radios 0", "Episodes 3", "In progress 2", "Failed 1", "Pinned 0"]);
    expect(screen.queryByTestId("tab-mine")).toBeNull();
    expect(screen.queryByTestId("tab-shared")).toBeNull();
  });
  it("All is one list of what can be heard and what is waited for; Episodes only episodes; In progress and Failed their own; none lists another person's unshared episode", async () => {
    await open();
    const all = () => [...screen.getByTestId("timeline").querySelectorAll("[data-testid=episode], [data-testid=making-row], [data-testid=failed-row]")].map((r) => r.querySelector(".pc-title")!.textContent);
    expect(all().sort()).toEqual([`${MARK_A} private one`, `${MARK_A} shared two`, `${MARK_B} shared`, `${MARK_A} waiting`, `${MARK_A} rendering`, `${MARK_A} broke`].sort());
    await tab("episodes");
    await waitFor(() => expect(titles().sort()).toEqual([`${MARK_A} private one`, `${MARK_A} shared two`, `${MARK_B} shared`].sort()));
    expect(screen.queryAllByTestId("making-row")).toHaveLength(0);
    await tab("progress");
    expect(screen.getAllByTestId("making-row").map((r) => r.querySelector(".pc-title")!.textContent).sort()).toEqual([`${MARK_A} rendering`, `${MARK_A} waiting`].sort());
    expect(titles()).toEqual([]);
    await tab("failed");
    expect(screen.getAllByTestId("failed-row").map((r) => r.querySelector(".pc-title")!.textContent)).toEqual([`${MARK_A} broke`]);
    expect(page()).not.toContain(`${MARK_B} private`); // bob's unshared one: in no tab, no count, no search
    expect(page()).not.toContain(`${MARK_B} broke`);
  });
  it("one vertical timeline, newest first, with a date separator before each new day", async () => {
    fake = createFake({ now: () => Date.parse("2026-11-01T00:00:00Z") });
    const A1 = fake.people.alice.sub;
    const day = (n: number) => new Date(Date.parse("2026-11-13T09:00:00Z") - n * 86400_000).toISOString();
    fake.seed.episode(A1, { title: "Old one", created_at: day(2) });
    fake.seed.episode(A1, { title: "Newer one", created_at: day(0) });
    fake.seed.request(A1, { title: "Waiting thing", state: "queued", created_at: day(0), team_id: "t" });
    fake.seed.episode(A1, { title: "Middle one", created_at: day(1) });
    stub();
    await open();
    const lis = [...screen.getByTestId("timeline").children].map((li) => li.getAttribute("data-testid") === "day-sep" ? "SEP " + li.textContent : li.querySelector(".pc-title")!.textContent);
    expect(lis[0]).toBe("SEP Friday \u00b7 13 Nov");
    expect(lis.indexOf("Newer one")).toBeLessThan(lis.indexOf("SEP Thursday \u00b7 12 Nov"));
    expect(lis.indexOf("Waiting thing")).toBeLessThan(lis.indexOf("SEP Thursday \u00b7 12 Nov"));
    expect(lis.filter((x) => x.startsWith("SEP "))).toEqual(["SEP Friday \u00b7 13 Nov", "SEP Thursday \u00b7 12 Nov", "SEP Wednesday \u00b7 11 Nov"]);
    expect(lis.indexOf("Middle one")).toBeLessThan(lis.indexOf("Old one"));
    expect(dayLabel("")).toBe("Earlier");
  });
  it("the tab counts and the search count only what the server sent the caller", async () => {
    await open();
    expect(screen.getByTestId("tab-all").textContent).toBe("All 6");
    fireEvent.change(screen.getByTestId("search"), { target: { value: "private" } });
    await waitFor(() => expect(titles()).toEqual([`${MARK_A} private one`])); // bob's "private" episode is not in the list to be found
    fireEvent.change(screen.getByTestId("search"), { target: { value: MARK_B } });
    await waitFor(() => expect(titles()).toEqual([`${MARK_B} shared`]));
    fireEvent.change(screen.getByTestId("search"), { target: { value: "nothing like this" } });
    await waitFor(() => expect(screen.getByTestId("eps-empty").textContent).toMatch(/No episode has that/));
  });
  it("a row says whose it is as a label (Mine, Mine shared, Shared) and whether it is private, without naming anyone", async () => {
    await open();
    const rows = screen.getAllByTestId("episode");
    const row = (t: string) => rows.find((r) => r.textContent!.includes(t))!;
    expect(row("private one").querySelector("[data-testid=owner-label]")!.textContent).toBe("Mine");
    expect(row("private one").textContent).toMatch(/private to you · 1:05/);
    expect(row("shared two").querySelector("[data-testid=owner-label]")!.textContent).toBe("Mine, shared");
    expect(row(MARK_B).querySelector("[data-testid=owner-label]")!.textContent).toBe("Shared");
    expect(row(MARK_B).textContent).toMatch(/shared with everyone/);
    expect(page()).not.toMatch(/Bob|u-bob/);
  });
  it("Radios is a plain empty state (no radio exists yet), and the Studio switch and Open Studio are the only way to make anything", async () => {
    await open();
    await tab("radios");
    expect(screen.getByTestId("eps-empty").textContent).toMatch(/no radios yet/i);
    expect(screen.queryAllByTestId("episode")).toHaveLength(0);
    expect(screen.queryAllByRole("button", { name: /pause|resume|steer|edit/i })).toHaveLength(0);
    expect(screen.getByTestId("switch-studio").getAttribute("href")).toBe("/podcasts?make=1");
    expect(screen.getByTestId("switch-listen").getAttribute("aria-current")).toBe("page");
    expect(screen.getByTestId("open-studio").textContent).toBe("Open Studio");
  });
  it("the Notebook-archive hint is in the header", async () => {
    await open();
    expect(screen.getByTestId("pc-hint").textContent).toMatch(/Notebook archive/);
  });
  it("pure rules: tabCounts / timeline / matches / lengthText", () => {
    const e = (o: Partial<Episode>): Episode => ({ id: "x", title: "T", shared: false, mine: false, seconds: null, format: "mp3", createdAt: "2026-11-13T00:00:00Z", ...o });
    expect(tabCounts([e({})], [mapRequest({ id: "1", state: "queued" }), mapRequest({ id: "2", state: "failed" })], [])).toEqual({ all: 3, radios: 0, episodes: 1, progress: 1, failed: 1, pinned: 0 });
    expect(timeline("radios", [e({})], [], [], "")).toEqual([]);
    expect(timeline("pinned", [e({})], [], [], "")).toEqual([]);
    expect(matches(e({ title: "Hello World" }), " world ")).toBe(true);
    expect(lengthText(65)).toBe("1:05");
    expect(lengthText(null)).toBe("");
  });
});

describe("live now, being made, failed", () => {
  it("Live now is empty and says so", async () => {
    await open();
    await waitFor(() => expect(screen.getByTestId("live-empty").textContent).toMatch(/No live discussions/));
  });
  it("Being made lists the caller's queued and rendering requests, not a finished or failed one, not anyone else's", async () => {
    await open();
    const rows = screen.getAllByTestId("making-row");
    expect(rows.map((r) => r.querySelector(".pc-title")!.textContent).sort()).toEqual([`${MARK_A} rendering`, `${MARK_A} waiting`].sort());
    expect(within(screen.getByTestId("being-made")).getByRole("heading").textContent).toBe("In progress (2)");
    expect(page()).not.toContain(`${MARK_B} broke`);
    expect(beingMade([mapRequest({ id: "1", state: "done" })])).toEqual([]);
    expect(failedOf([mapRequest({ id: "1", state: "failed" })])).toHaveLength(1);
  });
  it("a request in a state the screen does not know is listed as being made, never dropped", () => {
    expect(mapRequest({ id: "x", state: "weird" }).state).toBe("queued");
    expect(beingMade([mapRequest({ id: "x", state: "weird" })])).toHaveLength(1);
  });
  it("a render that finishes turns into an episode on the next look (the screen looks again while something is being made)", async () => {
    const { vi } = await import("vitest");
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await open();
      expect(titles()).not.toContain(`${MARK_A} waiting`);
      fake.hook("render", { id: ids.reqQ, to: "done" });
      await act(async () => { vi.advanceTimersByTime(POLL_MS + 50); });
      await waitFor(() => expect(titles()).toContain(`${MARK_A} waiting`));
      await waitFor(() => expect(screen.getAllByTestId("making-row")).toHaveLength(1));
      // and the episode a render makes starts private
      const made = [...fake.t.episodes.values()].find((e) => e.title === `${MARK_A} waiting`)!;
      expect(made.shared).toBe(false);
    } finally { vi.useRealTimers(); }
  });
  it("a failed read says so and offers Try again; it is never an empty list", async () => {
    fake.hook("fail-list", { on: true });
    await open();
    await waitFor(() => expect(screen.getByTestId("eps-failed").textContent).toMatch(/Could not load the episodes/));
    expect(screen.queryByTestId("eps-empty")).toBeNull();
    fake.hook("fail-list", { on: false });
    fireEvent.click(within(screen.getByTestId("eps-failed")).getByText("Try again"));
    await waitFor(() => expect(titles().length).toBe(3));
  });
  it("a 200 that is not the route's JSON is a failed read, not an empty list", async () => {
    setFetcher(async (u) => new Response(u.includes("whoami") ? "{}" : "<html>sign in</html>", { status: 200 }));
    await open();
    await waitFor(() => expect(screen.getByTestId("eps-failed")).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId("reqs-failed")).toBeTruthy());
    await expect(readEpisodes()).rejects.toThrow();
    await expect(readRequests()).rejects.toThrow();
  });
});

describe("Try again", () => {
  it("calls retry once on the failed request; it goes failed -> queued and is listed as being made", async () => {
    await open();
    await waitFor(() => expect(screen.getAllByTestId("failed-row")).toHaveLength(1));
    expect(fake.t.requests.get(ids.reqF).state).toBe("failed");
    const btn = retryBtn();
    fireEvent.click(btn);
    fireEvent.click(btn); // a second tap while the first is in flight
    await waitFor(() => expect(screen.queryAllByTestId("failed-row")).toHaveLength(0));
    await waitFor(() => expect(writes()).toEqual([`POST /requests/${ids.reqF}/retry`]));
    expect(fake.t.requests.get(ids.reqF).state).toBe("queued");
    expect(fake.state.handedOff.filter((x) => x === ids.reqF)).toHaveLength(1);
    await waitFor(() => expect(screen.getAllByTestId("making-row").map((r) => r.querySelector(".pc-title")!.textContent)).toContain(`${MARK_A} broke`));
  });
  it("a request that has already moved on (409) says so, without the server's words, and the screen looks again", async () => {
    await open();
    fake.t.requests.get(ids.reqF).state = "queued"; // another tab got there first
    fireEvent.click(retryBtn());
    await waitFor(() => expect(screen.queryAllByTestId("failed-row")).toHaveLength(0));
    expect(page()).not.toMatch(/only a failed request/);
  });
  it("a refusal for another person's request looks the same as for one that does not exist", async () => {
    const other = await retryRequest(ids.reqBF);
    const missing = await retryRequest("e8000000-0000-4000-8000-0000000000ff");
    const notUuid = await retryRequest("not-an-id");
    expect(other).toEqual(missing);
    expect(notUuid).toEqual(missing);
    expect(other).toMatchObject({ ok: false, kind: "gone", message: "That is not available any more." }); // says nothing of whose it is
    expect(fake.t.requests.get(ids.reqBF).state).toBe("failed"); // and it was not moved
  });
  it("a request that is not failed (queued) is refused in the screen's own words, never the server's, and is not moved", async () => {
    const moved = await retryRequest(ids.reqQ);
    expect(moved).toEqual({ ok: false, kind: "moved", message: "That one is not failed any more, so there is nothing to try again." });
    expect(JSON.stringify(moved)).not.toMatch(/only a failed request|this one is/);
    expect(fake.t.requests.get(ids.reqQ).state).toBe("queued");
    expect(fake.state.handedOff).toEqual([]);
  });
  it("a server error says to try again, and the request stays failed", async () => {
    fake.hook("retry-fail", { on: true });
    await open();
    fireEvent.click(retryBtn());
    await waitFor(() => expect(screen.getByTestId("retry-msg").textContent).toMatch(/Could not try again/));
    await waitFor(() => expect(screen.getAllByTestId("failed-row")).toHaveLength(1));
  });
});

describe("the player", () => {
  it("plays through the audio route: the audio element asks for /podcasts/<id>/audio (the browser seeks with byte ranges)", async () => {
    await open();
    fireEvent.click(screen.getAllByTestId("play")[0]);
    const a = (await screen.findByTestId("audio")) as HTMLAudioElement;
    expect(a.getAttribute("src")).toMatch(/^\/workbench\/contract\/podcasts\/[^/]+\/audio$/);
    expect(a.hasAttribute("controls")).toBe(false); // the shell's one element has no browser controls: the mini player and the card draw them
    await waitFor(() => expect(screen.getByTestId("player-title").textContent).toBeTruthy());
  });
  it("the server's 206 for a range, 416 past the end, and one 404 for another person's unshared episode, a missing one and a bad id", () => {
    const get = (id: string, mode: Who, range?: string) => fake.handle("GET", `/workbench/contract/podcasts/${id}/audio`, undefined, mode, range ? { range } : {});
    const own = get(ids.epA1, "alice", "bytes=100-199");
    expect(own.status).toBe(206);
    expect(own.headers!["content-range"]).toBe("bytes 100-199/4096");
    expect(get(ids.epA1, "alice").status).toBe(200);
    expect(get(ids.epA1, "alice", "bytes=9999-").status).toBe(416);
    expect(get(ids.epB2, "alice").status).toBe(200); // shared by someone else: any signed-in person
    const other = get(ids.epB1, "alice"); // bob's unshared episode
    const missing = get("e7000000-0000-4000-8000-0000000000ff", "alice");
    const bad = get("not-an-id", "alice");
    expect(other).toEqual(missing);
    expect(bad).toEqual(missing);
    expect(other.status).toBe(404);
    expect(other.body).toEqual({ error: "no such episode" });
    expect(get(ids.epA1, "bob").status).toBe(404); // and the other way round
  });
  it("when the audio route says no, the player shows the R4 card (what happened, Retry), naming no one, and Close puts it away", async () => {
    await open();
    fireEvent.click(screen.getAllByTestId("play")[0]);
    const a = await screen.findByTestId("audio");
    fireEvent.error(a);
    const card = await screen.findByTestId("player-failed");
    expect(card.textContent).toMatch(/audio for this episode could not be loaded/);
    expect(card.textContent).not.toMatch(/Bob|u-bob|not yours|private|shared/i);
    expect(within(card).getByRole("button", { name: "Retry" })).toBeTruthy();
    fireEvent.click(screen.getByTestId("player-close"));
    expect(screen.queryByTestId("player")).toBeNull();
    expect(document.querySelector("audio")!.getAttribute("src")).toBeNull();
  });
  it("audioUrl encodes the id and refuses anything that is not a same-origin /workbench path", () => {
    expect(audioUrl("a b")).toBe("/workbench/contract/podcasts/a%20b/audio");
    expect(audioUrl("../x")).toBeNull();
    expect(audioUrl("a/../../b")).toBeNull();
    expect(audioUrl("")).toBeNull();
  });
});

describe("Make an episode", () => {
  const openDialog = async () => { await open(); fireEvent.click(screen.getByTestId("open-studio")); await screen.findByTestId("make-dialog"); await waitFor(() => expect(screen.queryAllByTestId("make-team").length).toBeGreaterThan(0)); };
  const lastRequest = () => [...fake.t.requests.values()].at(-1)!;

  it("from a run: a render request of kind run, queued, for the caller's team; the episode it makes is private and nothing offers to share it", async () => {
    await openDialog();
    await waitFor(() => expect(screen.getByTestId("make-private").textContent).toMatch(/starts private to you/));
    await waitFor(() => expect(screen.queryAllByTestId("make-source").length).toBe(1)); // only alice's run
    fireEvent.click(screen.getByTestId("make-source"));
    expect(shareControls()).toEqual([]); // with the dialog open, too
    await waitFor(() => expect(screen.getAllByTestId("make-team").map((x) => x.parentElement!.textContent)).toEqual(["Evening team", "Morning team"])); // alice's own, by name; not bob's
    fireEvent.click(screen.getByLabelText("Morning team"));
    await waitFor(() => expect((screen.getByTestId("make-title") as HTMLInputElement).value).toBe(`${MARK_A} run question`));
    fireEvent.click(screen.getByTestId("make-go"));
    await waitFor(() => expect(screen.queryByTestId("make-dialog")).toBeNull());
    await waitFor(() => expect(writes()).toEqual(["POST /requests"]));
    const r = lastRequest();
    expect(r.from).toEqual({ kind: "run", id: ids.runA });
    expect(r.state).toBe("queued");
    expect(r.team_id).toBe(ids.teamA);
    await waitFor(() => expect(screen.getByTestId("make-note").textContent).toMatch(/Asked for/));
    await waitFor(() => expect(screen.getAllByTestId("making-row").map((x) => x.textContent).join("|")).toContain(`${MARK_A} run question`));
    // the renderer finishes: the episode is private (shared = false), and no control on the screen offers to share it
    fake.hook("render", { id: r.id, to: "done" });
    expect([...fake.t.episodes.values()].find((e) => e.title === `${MARK_A} run question`)!.shared).toBe(false);
    expect(shareControls()).toEqual([]);
    await waitFor(() => expect(requestLog().some((x) => /share-preview/.test(x.url) || (x.method === "PATCH"))).toBe(false));
  });
  it.each([
    ["document", () => ({ path: "documents/k-a/Plan.md", label: `${MARK_A} plan` })],
    ["idea", () => ({ id: ids.ideaA, label: `${MARK_A} idea` })],
  ] as const)("from a %s: the request has that kind and the caller's own thing (a document by its path), and only the caller's are offered", async (kind, want) => {
    await openDialog();
    fireEvent.click(screen.getByLabelText(kind === "document" ? "A document" : "An idea"));
    await waitFor(() => expect(screen.queryAllByTestId("make-source").length).toBe(1));
    expect(screen.getByTestId("make-sources").textContent).not.toContain(MARK_B);
    fireEvent.click(screen.getByTestId("make-source"));
    fireEvent.click(screen.getByTestId("make-go"));
    await waitFor(() => expect(screen.queryByTestId("make-dialog")).toBeNull());
    const w = want() as { id?: string; path?: string; label: string };
    expect(lastRequest().from).toEqual({ kind, id: kind === "document" ? w.path : w.id });
    expect(lastRequest().title).toBe(w.label);
  });
  it("from a topic: searched in the library (kind page only), then the request has kind topic and the page's id", async () => {
    await openDialog();
    fireEvent.click(screen.getByLabelText("A topic"));
    const q = await screen.findByTestId("picker-q");
    fireEvent.change(q, { target: { value: "retr" } });
    const row = await screen.findByText("Retrieval", {}, { timeout: 150000 });
    fireEvent.click(row.closest("[role=option]") ?? row);
    fireEvent.click(screen.getByText("Use this topic"));
    await screen.findByTestId("make-topic-chosen");
    fireEvent.click(screen.getByTestId("make-go"));
    await waitFor(() => expect(screen.queryByTestId("make-dialog")).toBeNull());
    await waitFor(() => expect(lastRequest().from).toEqual({ kind: "topic", id: "retrieval" }));
  });
  it("from a report: offered only when the address names one of the caller's own (?from=report:<id>)", async () => {
    window.history.pushState({}, "", `/podcasts?from=report:${ids.reportA}`);
    render(<WithPlayer subject="u-alice" whoAnswered />);
    await screen.findByTestId("make-dialog");
    await waitFor(() => expect(screen.queryAllByTestId("make-team").length).toBeGreaterThan(0));
    await waitFor(() => expect(screen.getByLabelText("A report")).toBeTruthy());
    fireEvent.change(screen.getByTestId("make-title"), { target: { value: "My report episode" } });
    fireEvent.click(screen.getByTestId("make-go"));
    await waitFor(() => expect(screen.queryByTestId("make-dialog")).toBeNull());
    await waitFor(() => expect(lastRequest().from).toEqual({ kind: "report", id: ids.reportA }));
    await waitFor(() => expect(lastRequest().title).toBe("My report episode"));
    cleanup();
    window.history.pushState({}, "", "/podcasts");
    await open();
    fireEvent.click(screen.getByTestId("open-studio"));
    await screen.findByTestId("make-dialog");
    expect(screen.queryByLabelText("A report")).toBeNull(); // no address, no report choice
  });
  it("another person's run named in the address reads as a missing one: the same sentence, and nothing is made", async () => {
    const ask = async (id: string) => {
      cleanup(); clearRequestLog();
      window.history.pushState({}, "", `/podcasts?from=run:${id}`);
      render(<WithPlayer subject="u-alice" whoAnswered />);
      await screen.findByTestId("make-dialog");
      await waitFor(() => expect(screen.queryAllByTestId("make-team").length).toBeGreaterThan(0));
      fireEvent.change(screen.getByTestId("make-title"), { target: { value: "x" } });
      fireEvent.click(screen.getByTestId("make-go"));
      return (await screen.findByTestId("make-msg")).textContent;
    };
    const before = fake.t.requests.size;
    const other = await ask(ids.runB);
    const missing = await ask("a2000000-0000-4000-8000-0000000000ff");
    expect(other).toBe(missing);
    expect(other).toMatch(/not available any more/);
    expect(other).not.toMatch(/Bob|u-bob|another/i);
    expect(fake.t.requests.size).toBe(before);
  });
  it("another person's team is the same refusal (the fake's 404), and a discussion is not offered (409 if asked)", async () => {
    expect(await makeEpisode(makeBody(ids.teamB, "x", "run", ids.runA))).toMatchObject({ ok: false, kind: "gone" });
    expect(await makeEpisode(makeBody("a1000000-0000-4000-8000-0000000000ff", "x", "run", ids.runA))).toMatchObject({ ok: false, kind: "gone" });
    expect(await makeEpisode({ team_id: ids.teamA, title: "x", from: { kind: "discussion" as never, id: "d1" } })).toMatchObject({ ok: false, kind: "unavailable" });
    await open();
    fireEvent.click(screen.getByTestId("open-studio"));
    await screen.findByTestId("make-dialog");
    expect(screen.queryByLabelText(/discussion/i)).toBeNull();
  });
  it("the body is the route's shape: team, trimmed title (200 at most), and one from", () => {
    expect(makeBody("t", "  hi  ", "run", "r")).toEqual({ team_id: "t", title: "hi", from: { kind: "run", id: "r" } });
    expect(makeBody("t", "x".repeat(300), "idea", "i").title).toHaveLength(200);
  });
  it("the button stays off until a source, a team and a title are chosen, and one tap makes one request", async () => {
    await openDialog();
    await waitFor(() => expect((screen.getByTestId("make-go") as HTMLButtonElement).disabled).toBe(true));
    await waitFor(() => expect(screen.queryAllByTestId("make-source").length).toBe(1));
    fireEvent.click(screen.getByTestId("make-source"));
    const go = screen.getByTestId("make-go") as HTMLButtonElement;
    expect(go.disabled).toBe(false);
    fireEvent.click(go); fireEvent.click(go);
    await waitFor(() => expect(screen.queryByTestId("make-dialog")).toBeNull());
    await waitFor(() => expect(writes()).toEqual(["POST /requests"]));
  });
  it("with no team it says to set one up in Cast and voices, and cannot ask", async () => {
    for (const k of [...fake.t.teams.keys()]) if (fake.t.teams.get(k).owner_sub === A()) fake.t.teams.delete(k);
    await open();
    fireEvent.click(screen.getByTestId("open-studio"));
    await screen.findByTestId("make-no-team");
    await waitFor(() => expect(screen.getByTestId("make-no-team").querySelector("a")!.getAttribute("href")).toBe("/cast"));
    await waitFor(() => expect((screen.getByTestId("make-go") as HTMLButtonElement).disabled).toBe(true));
  });
  it("an address that arrives while the screen is open opens the dialog on it (a different address is a different screen)", async () => {
    const r = render(<WithPlayer subject="u-alice" whoAnswered />);
    await waitFor(() => expect(titles().length).toBe(3));
    expect(screen.queryByTestId("make-dialog")).toBeNull();
    window.history.pushState({}, "", `/podcasts?from=idea:${ids.ideaA}`);
    r.rerender(<WithPlayer subject="u-alice" whoAnswered />);
    expect(await screen.findByTestId("make-dialog")).toBeTruthy();
    await waitFor(() => expect((screen.getByLabelText("An idea") as HTMLInputElement).checked).toBe(true));
  });
  it("the button is off again when the title is cleared, with a source and a team chosen", async () => {
    await openDialog();
    await waitFor(() => expect(screen.queryAllByTestId("make-source").length).toBe(1));
    fireEvent.click(screen.getByTestId("make-source"));
    await waitFor(() => expect((screen.getByTestId("make-go") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.change(screen.getByTestId("make-title"), { target: { value: "   " } });
    await waitFor(() => expect((screen.getByTestId("make-go") as HTMLButtonElement).disabled).toBe(true));
  });
  it("fromSearch reads only a UUID of a run, idea or report", () => {
    expect(fromSearch(`?from=topic:${ids.runA}`)).toBeNull();
    expect(fromSearch(`?from=document:${ids.runA}`)).toBeNull();
    expect(fromSearch(`?from=discussion:${ids.runA}`)).toBeNull();
    expect(fromSearch(`?from=run:${ids.runA}`)).toEqual({ kind: "run", id: ids.runA });
    expect(fromSearch("?from=document:documents/x.md")).toBeNull();
    expect(fromSearch("?from=topic:retrieval")).toBeNull();
    expect(fromSearch("?from=run:not-a-uuid")).toBeNull();
    expect(fromSearch("")).toBeNull();
  });
});

describe("two identities, and a switch of person", () => {
  it("bob sees alice's SHARED episode and nothing else of hers", async () => {
    who = "bob";
    await open("u-bob");
    await waitFor(() => expect(titles().sort()).toEqual([`${MARK_A} shared two`, `${MARK_B} private`, `${MARK_B} shared`].sort()));
    expect(page()).not.toContain(`${MARK_A} private one`);
    expect(page()).not.toContain(`${MARK_A} waiting`);
    expect(page()).not.toContain(`${MARK_A} broke`);
    expect([...screen.getByTestId("timeline").querySelectorAll("[data-testid=episode]")].map((r) => r.querySelector("[data-testid=owner-label]")!.textContent).sort()).toEqual(["Mine", "Mine, shared", "Shared"]);
    await waitFor(() => expect(screen.getAllByTestId("failed-row").map((r) => r.querySelector(".pc-title")!.textContent)).toEqual([`${MARK_B} broke`]));
  });
  it("the shared row of someone else's carries no team id and the screen shows none", async () => {
    who = "bob";
    await open("u-bob");
    const wire = fake.handle("GET", "/workbench/contract/podcasts", undefined, "bob").body.podcasts.find((p: any) => p.id === ids.epA2);
    expect(wire.team_id).toBeNull();
    expect(wire.mine).toBe(false);
  });
  it("a different person on the page drops the lists, the open player, the open dialog and its draft", async () => {
    const r = render(<WithPlayer subject="u-alice" whoAnswered />);
    await waitFor(() => expect(titles().length).toBe(3));
    fireEvent.click(screen.getAllByTestId("play")[0]);
    await screen.findByTestId("audio");
    fireEvent.click(screen.getByTestId("open-studio"));
    await screen.findByTestId("make-dialog");
    fireEvent.change(screen.getByTestId("make-title"), { target: { value: `${MARK_A} my draft title` } });
    fireEvent.change(screen.getByTestId("search"), { target: { value: MARK_A } });
    who = "bob";
    r.rerender(<WithPlayer subject="u-bob" whoAnswered />);
    await waitFor(() => expect(screen.getByTestId("tab-all").textContent).toBe("All 4"));
    expect(screen.queryByTestId("make-dialog")).toBeNull();
    expect(screen.queryByTestId("player")).toBeNull();
    await waitFor(() => expect((screen.getByTestId("search") as HTMLInputElement).value).toBe(""));
    expect(page()).not.toContain(MARK_A + " my draft");
    expect(page()).not.toContain(`${MARK_A} private one`);
    expect(page()).not.toContain(`${MARK_A} waiting`);
  });
  it("until the shell knows who it is, nothing is shown; a person who did not answer gets a sentence and no lists", () => {
    const r = render(<WithPlayer subject={null} whoAnswered={false} />);
    expect(screen.getByTestId("podcasts-waiting")).toBeTruthy();
    r.rerender(<WithPlayer subject={null} whoAnswered />);
    expect(screen.getByTestId("podcasts-failed-who")).toBeTruthy();
    expect(screen.queryByTestId("episodes")).toBeNull();
    expect(requestLog()).toHaveLength(0);
  });
});

describe("what it asks for and keeps", () => {
  it("every request is a same-origin /workbench/contract read, except the two writes; no model, no sharing, no other person", async () => {
    await open();
    fireEvent.click(retryBtn());
    await waitFor(() => expect(screen.queryAllByTestId("failed-row")).toHaveLength(0));
    const log = requestLog();
    expect(log.every((r) => r.url.startsWith("/workbench/"))).toBe(true);
    expect(log.some((r) => /llm|\/v1\/|chat\/completions|embedding|litellm|llama/i.test(r.url))).toBe(false);
    expect(log.filter((r) => r.method !== "GET").map((r) => r.method + " " + r.url.replace(/[0-9a-f-]{36}/, "<id>"))).toEqual(["POST /workbench/contract/podcasts/requests/<id>/retry"]);
    expect(log.some((r) => /share|PATCH/.test(r.method + r.url))).toBe(false);
    expect(log.filter((r) => r.url.startsWith("/workbench/contract/podcasts")).every((r) => !/owner|sub=|user=/.test(r.url))).toBe(true);
  });
  it("nothing is written to the browser's storage, and the page title is the screen's name only", async () => {
    window.history.pushState({}, "", "/podcasts");
    render(<App />);
    await waitFor(() => expect(screen.queryAllByTestId("episode").length).toBeGreaterThan(0));
    fireEvent.click(screen.getAllByTestId("play")[0]);
    fireEvent.click(screen.getByTestId("open-studio"));
    fireEvent.change(await screen.findByTestId("make-title"), { target: { value: `${MARK_A} typed` } });
    fireEvent.change(screen.getByTestId("search"), { target: { value: `${MARK_A} searched` } });
    fireEvent.change(screen.getByTestId("make-filter"), { target: { value: `${MARK_A} filtered` } });
    await waitFor(() => expect(document.title).toBe("Podcasts - Research workbench"));
    for (const s of [window.localStorage, window.sessionStorage]) {
      for (let i = 0; i < s.length; i++) expect(s.key(i)).toBe("workbench.theme");
    }
    expect(window.location.search).toBe("");
    expect(window.location.pathname).toBe("/podcasts");
  });
  it("the real screen mounts in the app at /podcasts (the route has its screen)", async () => {
    render(<App />);
    expect(await screen.findByTestId("podcasts")).toBeTruthy();
    expect(screen.queryByTestId("coming")).toBeNull();
  });
});
