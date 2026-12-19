// rwr-pin-length-player: the stored length a pin is judged against travels WITH the player (playEpisode's `seconds`), so a pin works for any episode that
// is playing - whichever list or slot it came from, also one the episodes cache does not hold - and a decoded length longer than the stored one is the
// past-end sentence without Retry (never the generic card with a Retry that fails the same way every time). The back end is e2e/podcasts-fake.mjs
// (held to the server source by podcasts-drift.test.ts), which refuses a moment past the STORED seconds like the real route.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act, render, screen, fireEvent, cleanup, waitFor, within } from "@testing-library/react";
import { App } from "../src/App";
import type { ShellData } from "../src/lib/shell-data";
import { setFetcher, requestLog, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { resetKept, rememberCached } from "../src/lib/kept-query";
import { closePlayer, getPlayer, playEpisode, resetPlayerForTests } from "../src/lib/player";
import { pinThisMoment, resetPinsForTests, storedLength } from "../src/screens/podcasts/pin-actions";
import { getPinProblem as getPinProblemForTests } from "../src/screens/podcasts/pins-store";
import { createFake } from "../e2e/podcasts-fake.mjs";
import type { ToastSpec } from "../src/shell/Toast";

let fake = createFake();
const ids: Record<string, string> = {};
const SUB = "u-alice";
let toasts: ToastSpec[] = [];
const toast = (t: ToastSpec) => { toasts.push(t); };
const pinPosts = () => requestLog().filter((r) => r.method === "POST" && /\/pins$/.test(r.url));
const pin = async () => { await act(async () => { await pinThisMoment(SUB, toast); }); };
const ep = (id: string, seconds: number | null) => ({ id, title: "t", shared: false, mine: true, seconds, format: "mp3", createdAt: "" });

afterEach(() => { cleanup(); vi.restoreAllMocks(); });
beforeEach(() => {
  cleanup();
  fake = createFake();
  ids.short = fake.seed.episode(fake.people.alice.sub, { title: "SHORT", shared: false, seconds: 60 });
  ids.long = fake.seed.episode(fake.people.alice.sub, { title: "LONG", shared: false, seconds: 90 });
  setFetcher(async (u, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const a = fake.handle(method, u, init?.body ? JSON.parse(String(init.body)) : undefined, "alice");
    return new Response(JSON.stringify(a.body ?? {}), { status: a.status, headers: a.headers });
  });
  resetPlayerForTests(); resetPinsForTests(); resetState(); resetKept(false); clearRequestLog(); toasts = [];
});

describe("the stored length travels with the player", () => {
  it("an episode the episodes cache does NOT hold: stored 60 s, moment 60.3 s -> the past-end card, no Retry (on base: the generic card WITH Retry)", async () => {
    act(() => playEpisode(ids.short, "t", { at: 60.3, seconds: 60 })); // e.g. a pin-panel Play for an episode past the list limit; nothing cached
    await pin();
    expect(pinPosts()).toHaveLength(1);
    expect(getPinProblemForTests()).toMatchObject({ episodeId: ids.short, kind: "past_end", status: 400 });
    expect(toasts.map((t) => t.undoLabel)).toEqual([undefined]);
  });
  it("a pin inside the stored length is made (the length changes no good pin)", async () => {
    act(() => playEpisode(ids.short, "t", { at: 20, seconds: 60 }));
    await pin();
    expect(getPinProblemForTests()).toBeNull();
    expect([...fake.t.pins.values()]).toHaveLength(1);
  });
  it("two episodes of different lengths: after the player moved to another one, the length used is THAT episode's", async () => {
    act(() => playEpisode(ids.long, "t", { at: 70, seconds: 90 }));
    await pin();
    expect(getPinProblemForTests()).toBeNull(); // 70 s is inside 90 s
    act(() => playEpisode(ids.short, "t", { at: 70, seconds: 60 }));
    await pin();
    expect(getPinProblemForTests()).toMatchObject({ episodeId: ids.short, kind: "past_end" }); // 70 s is past 60 s: not judged against 90
    expect(storedLength(ids.short)).toBe(60);
    expect(storedLength(ids.long)).toBeNull(); // the player is not on it and nothing is cached
  });
  it("the second play of the loaded episode keeps the stored seconds, and fills them in when they were missing", () => {
    playEpisode(ids.short, "t", { seconds: 60 });
    playEpisode(ids.short, "t"); // second play: no seconds given
    expect(getPlayer().storedSeconds).toBe(60);
    playEpisode(ids.short, "t", { seconds: null }); // a null never wipes a known value
    expect(getPlayer().storedSeconds).toBe(60);
    closePlayer();
    playEpisode(ids.long, "t"); // loaded without them
    expect(getPlayer().storedSeconds).toBeNull();
    playEpisode(ids.long, "t", { at: 5, seconds: 90 }); // the already-loaded branch fills the gap
    expect(getPlayer().storedSeconds).toBe(90);
    playEpisode(ids.long, "t", { seconds: 10 }); // and does not replace one it has
    expect(getPlayer().storedSeconds).toBe(90);
  });
  it("a new episode takes ITS seconds (never the earlier one's); a closed player forgets them", () => {
    playEpisode(ids.short, "t", { seconds: 60 });
    playEpisode(ids.long, "t");
    expect(getPlayer().storedSeconds).toBeNull();
    playEpisode(ids.short, "t", { seconds: 60 });
    closePlayer();
    expect(getPlayer().storedSeconds).toBeNull();
  });
  it("unknown length: nothing carried and nothing cached is null; a cached null-seconds episode takes the day (86 400); a non-finite or negative seconds is not carried", () => {
    playEpisode(ids.short, "t", { seconds: Number.NaN });
    expect(getPlayer().storedSeconds).toBeNull();
    playEpisode(ids.long, "t", { seconds: -5 });
    expect(getPlayer().storedSeconds).toBeNull();
    expect(storedLength(ids.long)).toBeNull();
    rememberCached("podcasts", "episodes", [ep(ids.long, null)]);
    expect(storedLength(ids.long)).toBe(86_400);
  });
  it("the player's value wins only while the player is on that episode; the cache answers for every other episode", () => {
    rememberCached("podcasts", "episodes", [ep(ids.short, 11), ep(ids.long, 22)]);
    playEpisode(ids.short, "t", { seconds: 60 });
    expect(storedLength(ids.short)).toBe(60); // the player is on it
    expect(storedLength(ids.long)).toBe(22); // not on it: the cache
    playEpisode(ids.long, "t"); // the player is on it but carries nothing
    expect(storedLength(ids.long)).toBe(22);
    expect(storedLength(ids.short)).toBe(11);
  });
});

// the call sites: each row that plays an episode hands the player the stored seconds of ITS row
describe("every Play hands the player the row's stored seconds", () => {
  const shell = (): Promise<ShellData> => Promise.resolve({ loaded: true, who: { subject: SUB, name: "Lab" }, defaultSubject: false });
  const mountApp = async () => {
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function () { return Promise.resolve(); });
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(function () { /* none */ });
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(function () { /* none */ });
    window.history.pushState({}, "", "/podcasts");
    render(<App load={shell} />);
    await waitFor(() => expect(screen.getByTestId("avatar")).toBeTruthy());
    await waitFor(() => expect(screen.getAllByTestId("episode").length).toBe(2));
  };
  it("an episode row on the list", async () => {
    await mountApp();
    const row = screen.getAllByTestId("episode").find((r) => r.textContent!.includes("LONG"))!;
    fireEvent.click(within(row).getByTestId("play"));
    expect(getPlayer()).toMatchObject({ id: ids.long, storedSeconds: 90 });
  });
  it("a pin row of the Pinned tab (the pin's own episode_seconds)", async () => {
    fake.seed.pin(SUB, { episode_id: ids.short, position: 12, note: "" });
    await mountApp();
    await waitFor(() => expect(screen.getByTestId("tab-pinned").textContent).toBe("Pinned 1"));
    fireEvent.click(screen.getByTestId("tab-pinned"));
    await waitFor(() => expect(screen.getAllByTestId("pin-row")).toHaveLength(1));
    fireEvent.click(within(screen.getAllByTestId("pin-row")[0]).getByTestId("pin-play"));
    expect(getPlayer()).toMatchObject({ id: ids.short, storedSeconds: 60 });
  });
  it("an episode in the Timeline strip of Now playing", async () => {
    await mountApp();
    fireEvent.click(within(screen.getAllByTestId("episode").find((r) => r.textContent!.includes("SHORT"))!).getByTestId("play"));
    act(() => { window.history.pushState({}, "", "/podcasts?view=now"); window.dispatchEvent(new PopStateEvent("popstate")); });
    await waitFor(() => expect(screen.getAllByTestId("np-strip-ep").length).toBe(2));
    fireEvent.click(screen.getAllByTestId("np-strip-ep").find((b) => b.textContent!.includes("LONG"))!);
    expect(getPlayer()).toMatchObject({ id: ids.long, storedSeconds: 90 });
  });
  // rwr-pin-length-player round 2 (tester evidence test1): the error-state replay and the two sites no test touched
  const fireAudio = (type: string) => act(() => { (document.querySelector("audio") as HTMLAudioElement).dispatchEvent(new Event(type)); });
  const toNow = async () => {
    act(() => { window.history.pushState({}, "", "/podcasts?view=now"); window.dispatchEvent(new PopStateEvent("popstate")); });
    await waitFor(() => expect(screen.getByTestId("now")).toBeTruthy());
  };
  it("a replay of the SAME episode after an error (a fresh load) keeps the carried seconds when the caller passes none (the chapter button's call)", async () => {
    await mountApp();
    act(() => playEpisode(ids.short, "t", { seconds: 60 }));
    fireAudio("error");
    expect(getPlayer().status).toBe("error");
    act(() => playEpisode(ids.short, "t", { at: 5 }));
    expect(getPlayer()).toMatchObject({ id: ids.short, status: "loading", storedSeconds: 60 });
    act(() => playEpisode(ids.long, "t", { seconds: 90 })); // ANOTHER episode never inherits it
    act(() => playEpisode(ids.short, "t"));
    expect(getPlayer().storedSeconds).toBeNull();
  });
  it("the rail's pin row fills the seconds in when the player had none, and keeps them after an error replay", async () => {
    fake.seed.pin(SUB, { episode_id: ids.short, position: 12, note: "" });
    await mountApp();
    act(() => playEpisode(ids.short, "t")); // no seconds carried
    await toNow();
    await waitFor(() => expect(screen.getAllByTestId("np-pin-row").length).toBe(1));
    fireEvent.click(screen.getByTestId("np-pin-play"));
    expect(getPlayer().storedSeconds).toBe(60); // the pin's own episode_seconds (kills: the rail drops `seconds`)
    fireAudio("error");
    fireEvent.click(screen.getByTestId("np-pin-play"));
    expect(getPlayer()).toMatchObject({ status: "loading", storedSeconds: 60 });
  });
  it("a line pick of Now playing fills the seconds in from the script when the player had none", async () => {
    const lines = [4, 5, 6].map((seconds, i) => ({ speaker: "Alex", text: `Line ${i}`, seconds }));
    fake.seed.script(ids.short, { lines, segments: [{ title: "Intro", start_turn: 0 }], refs: [] });
    await mountApp();
    act(() => playEpisode(ids.short, "t")); // no seconds carried
    await toNow();
    await waitFor(() => expect(screen.getAllByTestId("np-line").length).toBeGreaterThan(0));
    fireEvent.click(screen.getAllByTestId("np-line")[1]);
    expect(getPlayer().storedSeconds).toBe(60); // kills: the line pick drops `seconds`
  });
  it("a stored length of 0 is a length: the carried null, then an error, then the same episode replayed with {seconds: 0} holds 0 (not null) and a later replay without seconds keeps it", async () => {
    await mountApp();
    act(() => playEpisode(ids.short, "t")); // started with no seconds (e.g. the chapter button), not in the cache
    fireAudio("error");
    expect(getPlayer()).toMatchObject({ status: "error", storedSeconds: null });
    act(() => playEpisode(ids.short, "t", { seconds: 0 })); // fresh-load branch; kills: `stored || ...` / `?? -> ||`
    expect(getPlayer().storedSeconds).toBe(0);
    expect(storedLength(ids.short)).toBe(0);
    fireAudio("error");
    act(() => playEpisode(ids.short, "t", { at: 1 }));
    expect(getPlayer().storedSeconds).toBe(0);
  });
});
