// rwr-pod-player: the ONE audio element above the router and the store that drives it (src/lib/player.ts, src/shell/PlayerHost.tsx).
// happy-dom has no media engine, so the element's events (loadedmetadata, timeupdate, play, pause, ended, error) are dispatched by hand,
// exactly as a browser would, and the element's own play/pause/load are spied on.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, cleanup, act } from "@testing-library/react";
import { PlayerHost } from "../src/shell/PlayerHost";
import { audioUrl, closePlayer, getPlayer, playEpisode, resetPlayerForTests, retryPlayer, seekTo, setPlayerSubject, togglePlay } from "../src/lib/player";
import { resetState } from "../src/lib/state";

const EP = "e7000000-0000-4000-8000-000000000001", EP2 = "e7000000-0000-4000-8000-000000000002";
const audioEl = () => document.querySelector("audio") as HTMLAudioElement;
const fire = (type: string) => act(() => { audioEl().dispatchEvent(new Event(type)); });
function media(el: HTMLAudioElement, o: { duration?: number; time?: number; ready?: number } = {}) {
  let ct = o.time ?? 0;
  Object.defineProperty(el, "currentTime", { configurable: true, get: () => ct, set: (v: number) => { ct = v; } });
  Object.defineProperty(el, "duration", { configurable: true, get: () => o.duration ?? NaN });
  Object.defineProperty(el, "readyState", { configurable: true, get: () => o.ready ?? 0 });
}
let plays = 0, pauses = 0, loads = 0;
beforeEach(() => {
  cleanup(); resetPlayerForTests(); resetState(); window.localStorage.clear(); window.sessionStorage.clear();
  plays = pauses = loads = 0;
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (this: HTMLMediaElement) { plays++; return Promise.resolve(); });
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(function () { pauses++; });
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(function () { loads++; });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("one audio element, above the router", () => {
  it("the host renders exactly one audio element, with no browser controls, and keeps it across re-renders", () => {
    const { rerender } = render(<PlayerHost />);
    const first = audioEl();
    expect(document.querySelectorAll("audio")).toHaveLength(1);
    expect(first.hasAttribute("controls")).toBe(false);
    rerender(<PlayerHost />);
    expect(audioEl()).toBe(first);
    expect(first.getAttribute("src")).toBeNull();
  });
  it("playing asks the audio route for that episode (and nothing else) and starts it", async () => {
    render(<PlayerHost />);
    media(audioEl());
    act(() => playEpisode(EP, "A title"));
    expect(audioEl().getAttribute("src")).toBe(`/workbench/contract/podcasts/${EP}/audio`);
    expect(plays).toBe(1);
    expect(getPlayer()).toMatchObject({ id: EP, title: "A title", status: "loading" });
    fire("play"); fire("playing");
    expect(getPlayer().status).toBe("playing");
  });
  it("time, length, pause and resume follow the element", () => {
    render(<PlayerHost />);
    media(audioEl(), { duration: 65, ready: 1 });
    act(() => playEpisode(EP, "T"));
    fire("loadedmetadata");
    expect(getPlayer().duration).toBe(65);
    audioEl().currentTime = 12.5; fire("timeupdate");
    expect(getPlayer().time).toBe(12.5);
    fire("play");
    act(() => togglePlay());
    expect(pauses).toBe(1);
    fire("pause");
    expect(getPlayer().status).toBe("paused");
    act(() => togglePlay());
    expect(plays).toBe(2);
    fire("ended");
    expect(getPlayer().status).toBe("paused");
    expect(getPlayer().time).toBe(65);
  });
  it("another episode replaces the source and starts at zero; the same one is not loaded again", () => {
    render(<PlayerHost />);
    media(audioEl(), { duration: 65, ready: 1 });
    act(() => playEpisode(EP, "One")); fire("loadedmetadata");
    audioEl().currentTime = 30; fire("timeupdate");
    act(() => playEpisode(EP, "One"));
    expect(audioEl().getAttribute("src")).toBe(`/workbench/contract/podcasts/${EP}/audio`);
    expect(loads).toBe(1);
    expect(audioEl().currentTime).toBe(30);
    Object.defineProperty(audioEl(), "duration", { configurable: true, get: () => NaN }); // a browser resets the length when the source changes
    act(() => playEpisode(EP2, "Two"));
    expect(audioEl().getAttribute("src")).toBe(`/workbench/contract/podcasts/${EP2}/audio`);
    expect(getPlayer()).toMatchObject({ id: EP2, title: "Two", time: 0, duration: null });
  });
  it("a seek asked for before the metadata is there is held and applied when it arrives; the time is kept inside the episode", () => {
    render(<PlayerHost />);
    media(audioEl(), { duration: 65, ready: 0 });
    act(() => playEpisode(EP, "T", { at: 40 }));
    expect(audioEl().currentTime).toBe(0);
    Object.defineProperty(audioEl(), "readyState", { configurable: true, get: () => 1 });
    fire("loadedmetadata");
    expect(audioEl().currentTime).toBe(40);
    act(() => seekTo(-5)); expect(audioEl().currentTime).toBe(0);
    act(() => seekTo(9999)); expect(audioEl().currentTime).toBe(65);
    act(() => seekTo(Number.NaN)); expect(audioEl().currentTime).toBe(65);
  });
  it("playing an episode that is already loaded, with a moment, seeks and plays", () => {
    render(<PlayerHost />);
    media(audioEl(), { duration: 600, ready: 1 });
    act(() => playEpisode(EP, "T")); fire("loadedmetadata");
    act(() => playEpisode(EP, "T", { at: 160 }));
    expect(audioEl().currentTime).toBe(160);
    expect(plays).toBe(2);
    expect(loads).toBe(1);
  });
  it("a failed load is an error state, not silence; Try again loads it again and clears the error", () => {
    render(<PlayerHost />);
    media(audioEl(), { duration: 65 });
    act(() => playEpisode(EP, "T"));
    fire("error");
    expect(getPlayer().status).toBe("error");
    act(() => retryPlayer());
    expect(getPlayer().status).toBe("loading");
    expect(loads).toBe(2);
    expect(plays).toBe(2);
  });
  it("an error that arrives after Close, and a pause that follows an error, change nothing", () => {
    render(<PlayerHost />);
    media(audioEl());
    act(() => playEpisode(EP, "T"));
    act(() => closePlayer());
    expect(getPlayer().id).toBeNull();
    expect(audioEl().getAttribute("src")).toBeNull();
    fire("error"); fire("timeupdate"); fire("play");
    expect(getPlayer()).toMatchObject({ id: null, status: "idle", time: 0 });
    act(() => playEpisode(EP, "T")); fire("error"); fire("pause");
    expect(getPlayer().status).toBe("error");
  });
  it("an id that cannot be an episode is never given to the audio element", () => {
    render(<PlayerHost />);
    act(() => playEpisode("../x", "Bad"));
    expect(audioEl().getAttribute("src")).toBeNull();
    expect(getPlayer().status).toBe("error");
    expect(audioUrl("a b")).toBe("/workbench/contract/podcasts/a%20b/audio");
    expect(audioUrl("a/../../b")).toBeNull();
  });
  it("a play() refused by the browser (no gesture) is paused, not an error", async () => {
    vi.mocked(HTMLMediaElement.prototype.play).mockImplementation(() => Promise.reject(Object.assign(new Error("x"), { name: "NotAllowedError" })));
    render(<PlayerHost />);
    media(audioEl());
    await act(async () => { playEpisode(EP, "T"); });
    expect(getPlayer().status).toBe("paused");
  });
});

describe("the player belongs to the person", () => {
  it("a different known person closes it at once, WITHOUT resetState; a missing answer does not", () => {
    render(<PlayerHost />);
    media(audioEl());
    act(() => setPlayerSubject("u-alice"));
    act(() => playEpisode(EP, "Alice's private title"));
    act(() => setPlayerSubject(null)); act(() => setPlayerSubject(undefined)); act(() => setPlayerSubject(""));
    expect(getPlayer().id).toBe(EP);
    act(() => setPlayerSubject("u-alice"));
    expect(getPlayer().id).toBe(EP);
    act(() => setPlayerSubject("u-bob"));
    expect(getPlayer()).toMatchObject({ id: null, title: null, status: "idle" });
    expect(audioEl().getAttribute("src")).toBeNull();
    expect(pauses).toBeGreaterThan(0);
  });
  it("the shell's reset (a person changed on the page, a sign-out) closes it", () => {
    render(<PlayerHost />);
    media(audioEl());
    act(() => playEpisode(EP, "T"));
    act(() => resetState());
    expect(getPlayer().id).toBeNull();
    expect(audioEl().getAttribute("src")).toBeNull();
  });
  it("keeps nothing in the browser and never puts a title in the page title", () => {
    const before = document.title;
    render(<PlayerHost />);
    media(audioEl(), { duration: 10 });
    act(() => playEpisode(EP, "PRIVATE-TITLE-77"));
    fire("play"); audioEl().currentTime = 3; fire("timeupdate");
    expect(document.title).toBe(before);
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
    expect(document.cookie).toBe("");
  });
});
