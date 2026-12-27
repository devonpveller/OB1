// rwr-pin-retry-length: a Retry of a failed pin is judged against the stored length known when the person TAPPED Pin (read once, before any await, and carried
// in the failed-pin record and the toast's Retry), not re-read when the Retry runs: by then the player may be on another episode and the episodes list may no
// longer hold the row. The pin POST is scripted here (`script`: the next statuses to answer, else the fake back end answers) so a refused pin can be made to fail
// the same way every time; the lengths come from the player (playEpisode's seconds) and the episodes cache.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act, render, screen, fireEvent, cleanup, within, waitFor } from "@testing-library/react";
import { setFetcher, requestLog, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { resetKept, rememberCached } from "../src/lib/kept-query";
import { playEpisode, resetPlayerForTests } from "../src/lib/player";
import { pinThisMoment, resetPinsForTests } from "../src/screens/podcasts/pin-actions";
import { PinProblemCard } from "../src/screens/podcasts/PinProblem";
import { getPinProblem } from "../src/screens/podcasts/pins-store";
import { createFake } from "../e2e/podcasts-fake.mjs";
import type { ToastSpec } from "../src/shell/Toast";

let fake = createFake();
const ids: Record<string, string> = {};
const SUB = "u-alice";
let toasts: ToastSpec[] = [];
let script: { pin: number[]; whoami: number[]; onWhoami?: () => void } = { pin: [], whoami: [] };
const toast = (t: ToastSpec) => { toasts.push(t); };
const pinPosts = () => requestLog().filter((r) => r.method === "POST" && /\/pins$/.test(r.url));
const tap = async (at?: number) => { await act(async () => { await pinThisMoment(SUB, toast, undefined); }); void at; };
const retryFromToast = async () => { await act(async () => { toasts[toasts.length - 1].onUndo!(); await new Promise((r) => setTimeout(r, 0)); }); };
const ep = (id: string, seconds: number | null) => ({ id, title: "t", shared: false, mine: true, seconds, format: "mp3", createdAt: "" });

afterEach(() => { cleanup(); vi.restoreAllMocks(); });
beforeEach(() => {
  cleanup();
  fake = createFake();
  ids.a60 = fake.seed.episode(fake.people.alice.sub, { title: "A", shared: false, seconds: 60 });
  ids.b90 = fake.seed.episode(fake.people.alice.sub, { title: "B", shared: false, seconds: 90 });
  ids.a90 = fake.seed.episode(fake.people.alice.sub, { title: "A2", shared: false, seconds: 90 });
  ids.b60 = fake.seed.episode(fake.people.alice.sub, { title: "B2", shared: false, seconds: 60 });
  ids.z = fake.seed.episode(fake.people.alice.sub, { title: "Z", shared: false, seconds: 0 });
  script = { pin: [], whoami: [] };
  setFetcher(async (u, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    if (/whoami/.test(u)) script.onWhoami?.();
    const scripted = method === "POST" && /\/pins$/.test(u) ? script.pin.shift() : /whoami/.test(u) ? script.whoami.shift() : undefined;
    if (scripted !== undefined) return new Response("{}", { status: scripted, headers: { "content-type": "application/json" } });
    const a = fake.handle(method, u, init?.body ? JSON.parse(String(init.body)) : undefined, "alice");
    return new Response(JSON.stringify(a.body ?? {}), { status: a.status, headers: a.headers });
  });
  resetPlayerForTests(); resetPinsForTests(); resetState(); resetKept(false); clearRequestLog(); toasts = [];
});

describe("a Retry is judged against the length known at the tap", () => {
  it("pin A (60 s) at 70 s, a 500, the player moves to B, the toast's Retry: refused again -> past-end card, NO Retry (on base: the generic card with a futile Retry)", async () => {
    act(() => playEpisode(ids.a60, "t", { at: 70, seconds: 60 }));
    script.pin = [500, 400];
    await tap();
    expect(getPinProblem()).toMatchObject({ episodeId: ids.a60, kind: "failed", status: 500, knownLength: 60 });
    expect(toasts[0].undoLabel).toBe("Retry");
    act(() => playEpisode(ids.b90, "t", { at: 1, seconds: 90 })); // the player moved on; the cache holds nothing
    await retryFromToast();
    expect(pinPosts()).toHaveLength(2);
    expect(getPinProblem()).toMatchObject({ episodeId: ids.a60, kind: "past_end", status: 400, knownLength: 60 });
    expect(toasts.map((t) => t.undoLabel)).toEqual(["Retry", undefined]);
  });
  it("the length a Retry uses is A's, never B's: A is 90 s, B is 60 s, the moment 70 s is refused again -> NOT past-end (kills: the retry re-reads the player)", async () => {
    act(() => playEpisode(ids.a90, "t", { at: 70, seconds: 90 }));
    script.pin = [500, 400];
    await tap();
    act(() => playEpisode(ids.b60, "t", { at: 1, seconds: 60 }));
    await retryFromToast();
    expect(getPinProblem()).toMatchObject({ episodeId: ids.a90, kind: "failed", status: 400, knownLength: 90 });
    expect(toasts[toasts.length - 1].undoLabel).toBe("Retry");
  });
  it("the cache dropping the row between the tap and the Retry changes nothing (the length came from the cache at the tap)", async () => {
    rememberCached("podcasts", "episodes", [ep(ids.a60, 60)]);
    act(() => playEpisode(ids.a60, "t", { at: 70 })); // the player carries no seconds: the cache answered at the tap
    script.pin = [500, 400];
    await tap();
    expect(getPinProblem()).toMatchObject({ knownLength: 60 });
    rememberCached("podcasts", "episodes", []);
    act(() => playEpisode(ids.b90, "t", { at: 1, seconds: 90 }));
    await retryFromToast();
    expect(getPinProblem()).toMatchObject({ kind: "past_end", knownLength: 60 });
  });
  it("a stored length of 0 is a length: captured at the tap, kept in the record, used by the Retry (kills: knownLength 0 treated as missing)", async () => {
    act(() => playEpisode(ids.z, "t", { at: 5, seconds: 0 }));
    script.pin = [500, 400];
    await tap();
    expect(getPinProblem()).toMatchObject({ episodeId: ids.z, knownLength: 0 });
    act(() => playEpisode(ids.b90, "t", { at: 1, seconds: 90 }));
    await retryFromToast();
    expect(getPinProblem()).toMatchObject({ episodeId: ids.z, kind: "past_end", knownLength: 0 });
  });
  it("a Retry from the 'unconfirmed' card uses the length captured at the original tap (the card's Retry, the length changed under it)", async () => {
    rememberCached("podcasts", "episodes", [ep(ids.a60, 120)]);
    act(() => playEpisode(ids.a60, "t", { at: 100 })); // no seconds from the player: the cache's 120 is known at the tap
    script.whoami = [500];
    await tap();
    expect(getPinProblem()).toMatchObject({ kind: "unconfirmed", knownLength: 120 });
    act(() => playEpisode(ids.a60, "t", { seconds: 60 })); // the player now carries 60 and would win a fresh read
    render(<PinProblemCard subject={SUB} />);
    script.pin = [400];
    await act(async () => { fireEvent.click(within(screen.getByTestId("pin-problem")).getByTestId("fc-retry")); await new Promise((r) => setTimeout(r, 0)); });
    await waitFor(() => expect(pinPosts().length).toBeGreaterThan(0)); // rw-app-gate-under-load: wait for the event itself
    expect(pinPosts()).toHaveLength(1);
    expect(getPinProblem()).toMatchObject({ kind: "failed", status: 400, knownLength: 120 }); // judged against 120 (100 s is inside), not the fresh 60
  });
  it("the failed card's own Retry passes the problem's knownLength (kills: PinProblem.tsx drops it)", async () => {
    rememberCached("podcasts", "episodes", [ep(ids.a60, 120)]);
    act(() => playEpisode(ids.a60, "t", { at: 100 }));
    script.pin = [500];
    await tap();
    act(() => playEpisode(ids.a60, "t", { seconds: 60 }));
    render(<PinProblemCard subject={SUB} />);
    script.pin = [400];
    await act(async () => { fireEvent.click(within(screen.getByTestId("pin-problem")).getByTestId("fc-retry")); await new Promise((r) => setTimeout(r, 0)); });
    expect(getPinProblem()).toMatchObject({ kind: "failed", status: 400, knownLength: 120 });
  });
  it("the length is read at the TAP, before the who-is-signed-in await: the player moving on during that await does not change it (kills: the read moved after the await)", async () => {
    act(() => playEpisode(ids.a60, "t", { at: 70, seconds: 60 }));
    script.onWhoami = () => { act(() => playEpisode(ids.b90, "t", { at: 1, seconds: 90 })); };
    script.pin = [500];
    await tap();
    expect(getPinProblem()).toMatchObject({ episodeId: ids.a60, kind: "failed", knownLength: 60 });
  });
  it("a null captured at the tap is not frozen: tap on A with no length known, a 500, the player goes to B and back to A from a row that knows 60 s, Retry at 70 s -> past-end, no Retry (on e7b73f2b: failed with Retry again)", async () => {
    act(() => playEpisode(ids.a60, "t", { at: 70 })); // nothing carried, nothing cached
    script.pin = [500, 400];
    await tap();
    expect(getPinProblem()).toMatchObject({ episodeId: ids.a60, kind: "failed", knownLength: null });
    act(() => playEpisode(ids.b90, "t", { at: 1, seconds: 90 }));
    act(() => playEpisode(ids.a60, "t", { at: 2, seconds: 60 })); // back on A, now with its stored length
    await retryFromToast();
    expect(getPinProblem()).toMatchObject({ episodeId: ids.a60, kind: "past_end", status: 400, knownLength: 60 });
    expect(toasts.map((t) => t.undoLabel)).toEqual(["Retry", undefined]);
  });
  it("a first tap with no retry behaves as before: unknown length is null (no past-end), the player's value wins over the cache, a cached null-seconds row is a day", async () => {
    act(() => playEpisode(ids.a60, "t", { at: 70 }));
    script.pin = [400];
    await tap();
    expect(getPinProblem()).toMatchObject({ kind: "failed", knownLength: null }); // nothing known: the generic card
    resetPinsForTests();
    rememberCached("podcasts", "episodes", [ep(ids.a60, 500)]);
    act(() => playEpisode(ids.a60, "t", { seconds: 60 }));
    script.pin = [400];
    await tap();
    expect(getPinProblem()).toMatchObject({ kind: "past_end", knownLength: 60 }); // the player wins over the cache's 500
    resetPinsForTests();
    rememberCached("podcasts", "episodes", [ep(ids.b90, null)]);
    act(() => { playEpisode(ids.b90, "t", { at: 90_000 }); });
    script.pin = [400];
    await tap();
    expect(getPinProblem()).toMatchObject({ kind: "past_end", knownLength: 86_400 });
  });
});
