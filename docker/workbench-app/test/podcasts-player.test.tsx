// rwr-pod-player: the app-wide player. The mini player in the top bar, playback that goes on across screens (ONE audio element above the router),
// Podcasts > Now playing (the transcript, Follow playback, click a line to seek, Prev / Next line, the chapter strip, "Drawn from, at this moment",
// the timeline strip), the R4 card for a failed load, and the guards: the person changes WITHOUT resetState, a late answer, a reset in flight.
// The back end is e2e/podcasts-fake.mjs (the module the headless-Chromium lab serves; test/podcasts-drift.test.ts holds it to the server source), which
// answers the script as the real route does: the same door as the audio, and every drawn-from reference resolved for the CALLER (two identities).
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within, act } from "@testing-library/react";
import { readFileSync, readdirSync } from "node:fs";
import { App } from "../src/App";
import { setFetcher, requestLog, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { navigate } from "../src/lib/router";
import { closePlayer, getPlayer, playEpisode, resetPlayerForTests, setPlayerSubject } from "../src/lib/player";
import { forgetToastSubject } from "../src/shell/Toast";
import { createFake, GENERIC_LINE, type Who } from "../e2e/podcasts-fake.mjs";
import { lineAt, mapScript, drawnHref, stepLine, chapterWidths, scrollIntoBox, mapDrawnList, HIDDEN_LINE, UNTIMED_NOTE } from "../src/screens/podcasts/now-data";
import type { ShellData } from "../src/lib/shell-data";

let fake = createFake();
let who: Who = "alice";
const ids: Record<string, string> = {};
const MARK_B = "BRAVO-PLANTED-71d2", HOSTILE = "<img src=x onerror=alert(1)>HOSTILE-5e5e";
const PAUSE = 0.35;
const SECONDS = [4, 5, 6, 3, 4, 5]; // six lines
const startOf = (i: number) => Math.round((SECONDS.slice(0, i).reduce((a, b) => a + b, 0) + i * PAUSE) * 1000) / 1000;

function lines() { return SECONDS.map((seconds, i) => ({ speaker: i % 2 ? "Jamie" : "Alex", text: `Line number ${i} of the script.`, seconds })); }
function seed() {
  fake = createFake();
  for (const k of Object.keys(ids)) delete ids[k];
  const A = fake.people.alice.sub, B = fake.people.bob.sub;
  ids.teamA = fake.seed.team(A, { name: "Morning team" });
  ids.epA1 = fake.seed.episode(A, { title: "ALPHA private one", shared: false, seconds: 60 });
  ids.epA2 = fake.seed.episode(A, { title: "ALPHA shared two", shared: true, seconds: 90 });
  ids.epB1 = fake.seed.episode(B, { title: `${MARK_B} private`, shared: false, seconds: 30 });
  ids.epB2 = fake.seed.episode(B, { title: `${MARK_B} shared`, shared: true, seconds: 40 });
  // things an episode was drawn from: alice's own idea, bob's private idea, bob's idea he shared, a topic page everyone may read
  ids.ideaA = fake.seed.thing("idea", "11111111-1111-4111-8111-111111111111", { owner_sub: A, title: "ALPHA own idea" });
  ids.ideaBpriv = fake.seed.thing("idea", "22222222-2222-4222-8222-222222222222", { owner_sub: B, title: "BRAVO-SECRET-IDEA" });
  ids.topic = fake.seed.thing("topic", "retrieval", { owner_sub: null, shared: true, title: "Retrieval" });
  ids.runB = fake.seed.thing("run", "33333333-3333-4333-8333-333333333333", { owner_sub: B, title: "BRAVO-SECRET-RUN" });
  ids.doc = fake.seed.thing("document", "documents/k-1/Plan b.md", { owner_sub: A, title: "ALPHA plan" });
  const refs = [{ type: "topic", id: "retrieval" }, { type: "idea", id: ids.ideaBpriv }, { type: "run", id: ids.runB }];
  fake.seed.script(ids.epA1, { lines: lines(), segments: [{ title: "Intro", start_turn: 0 }, { title: "Power draw", start_turn: 3, drawn_from: [{ type: "idea", id: ids.ideaA }, { type: "document", id: "documents/k-1/Plan b.md" }] }], refs: [{ type: "idea", id: ids.ideaA }, { type: "document", id: "documents/k-1/Plan b.md" }] });
  fake.seed.script(ids.epA2, { lines: lines().map((l) => ({ ...l, seconds: undefined })), untimed: true, refs: [] });
  fake.seed.script(ids.epB2, { lines: lines(), refs });
  fake.seed.script(ids.epB1, { lines: lines(), refs });
}
// every call the page makes goes to the fake; `hold` parks the answers of the script route until released (a late answer)
let held: { url: string; release: () => void }[] = [];
let holdScripts = false;
function stub() {
  setFetcher(async (u, init) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const a = fake.handle((init?.method ?? "GET").toUpperCase(), u, body, who);
    const make = () => new Response(JSON.stringify(a.body ?? {}), { status: a.status, headers: a.headers });
    if (holdScripts && /\/script$/.test(u)) return new Promise<Response>((res) => { held.push({ url: u, release: () => res(make()) }); });
    return make();
  });
}
const shell = (sub: string, name = "Lab"): (() => Promise<ShellData>) => async () => ({ loaded: true, who: { subject: sub, name }, defaultSubject: false });
const audioEl = () => document.querySelector("audio") as HTMLAudioElement;
function media(duration = 60) {
  const el = audioEl();
  let ct = 0;
  Object.defineProperty(el, "currentTime", { configurable: true, get: () => ct, set: (v: number) => { ct = v; } });
  Object.defineProperty(el, "duration", { configurable: true, get: () => duration });
  Object.defineProperty(el, "readyState", { configurable: true, get: () => 4 });
  return el;
}
const fire = (type: string) => act(() => { audioEl().dispatchEvent(new Event(type)); });
const tick = (t: number) => { audioEl().currentTime = t; fire("timeupdate"); };
let plays = 0, pauses = 0, loads = 0;
const mount = async (path = "/podcasts", sub = "u-alice") => {
  window.history.pushState({}, "", path);
  const r = render(<App load={shell(sub)} />);
  await waitFor(() => expect(screen.getByTestId("avatar")).toBeTruthy());
  await waitFor(() => expect(screen.queryByTestId("podcasts-waiting")).toBeNull());
  media();
  return r;
};
const rowOf = (title: string) => screen.getAllByTestId("episode").find((r) => r.textContent!.includes(title))!;
const playRow = async (title: string) => {
  await waitFor(() => expect(screen.getAllByTestId("episode").length).toBeGreaterThan(0));
  fireEvent.click(within(rowOf(title)).getByTestId("play"));
  fire("loadedmetadata"); fire("play");
};
const goNow = async () => { act(() => navigate("/podcasts?view=now")); await waitFor(() => expect(screen.getByTestId("now")).toBeTruthy()); };
const loaded = async () => { await waitFor(() => expect(screen.getAllByTestId("np-line").length).toBeGreaterThan(0)); };
const page = () => document.body.innerHTML;

beforeEach(() => {
  cleanup(); seed(); who = "alice"; held = []; holdScripts = false; stub(); resetPlayerForTests(); resetState(); forgetToastSubject(); clearRequestLog();
  window.localStorage.clear(); window.sessionStorage.clear(); document.documentElement.removeAttribute("data-theme");
  plays = pauses = loads = 0;
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function () { plays++; return Promise.resolve(); });
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(function () { pauses++; });
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(function () { loads++; });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("the mini player: in the top bar on every screen, hidden until an episode is loaded", () => {
  it("nothing loaded: the slot is empty and hidden", async () => {
    await mount();
    const slot = screen.getByTestId("mini-player-slot");
    expect(slot.hasAttribute("hidden")).toBe(true);
    expect(slot.children.length).toBe(0);
  });
  it("Play on a row loads that episode's audio and shows title, play / pause, elapsed / total and a hairline", async () => {
    await mount();
    await playRow("ALPHA private one");
    expect(audioEl().getAttribute("src")).toBe(`/workbench/contract/podcasts/${ids.epA1}/audio`);
    const slot = screen.getByTestId("mini-player-slot");
    expect(slot.hasAttribute("hidden")).toBe(false);
    expect(within(slot).getByTestId("mp-title").textContent).toContain("ALPHA private one");
    expect(within(slot).getByTestId("mp-toggle").getAttribute("aria-label")).toBe("Pause");
    tick(15);
    expect(within(slot).getByTestId("mp-time").textContent).toBe("0:15 / 1:00");
    expect(within(slot).getByTestId("mp-bar").getAttribute("aria-valuenow")).toBe("25");
    fireEvent.click(within(slot).getByTestId("mp-toggle"));
    expect(pauses).toBe(1);
    fire("pause");
    expect(within(slot).getByTestId("mp-toggle").getAttribute("aria-label")).toBe("Play");
    fireEvent.click(within(slot).getByTestId("mp-toggle"));
    expect(plays).toBe(2);
  });
  it("its title opens Podcasts > Now playing (an address, not a title in the address)", async () => {
    await mount();
    await playRow("ALPHA private one");
    const a = screen.getByTestId("mp-title") as HTMLAnchorElement;
    expect(a.getAttribute("href")).toBe("/podcasts?view=now");
    fireEvent.click(a);
    await waitFor(() => expect(screen.getByTestId("now")).toBeTruthy());
    expect(window.location.search).toBe("?view=now");
    expect(window.location.href).not.toMatch(/ALPHA/);
  });
  it("Pin sits beside the play button (rwr-pod-pins-ui; test/podcasts-pins.test.tsx holds what it does)", async () => {
    await mount();
    await playRow("ALPHA private one");
    expect(within(screen.getByTestId("mini-player-slot")).getByRole("button", { name: "Pin this moment" })).toBeTruthy();
  });
});

describe("playback continues when the person goes to another screen", () => {
  it("the same audio element, never paused, with the mini player still in charge", async () => {
    await mount();
    await playRow("ALPHA private one");
    const el = audioEl();
    tick(20);
    act(() => navigate("/what-moved-where"));
    await waitFor(() => expect(screen.queryByTestId("podcasts")).toBeNull());
    expect(audioEl()).toBe(el);
    expect(document.querySelectorAll("audio")).toHaveLength(1);
    expect(pauses).toBe(0);
    expect(el.getAttribute("src")).toBe(`/workbench/contract/podcasts/${ids.epA1}/audio`);
    expect(screen.getByTestId("mini-player-slot").hasAttribute("hidden")).toBe(false);
    tick(21);
    expect(screen.getByTestId("mp-time").textContent).toBe("0:21 / 1:00");
    fireEvent.click(screen.getByTestId("mp-toggle"));
    expect(pauses).toBe(1);
  });
  it("the element is above the router: a child of the frame, outside main", async () => {
    await mount();
    expect(audioEl().closest("main")).toBeNull();
    expect(audioEl().parentElement!.className).toBe("frame");
    expect(audioEl().hasAttribute("controls")).toBe(false);
  });
  it("the Listen screen's own player card follows the same player (play / pause, time, Open Now playing, Close)", async () => {
    await mount();
    await playRow("ALPHA private one");
    const card = screen.getByTestId("player");
    expect(within(card).getByTestId("player-title").textContent).toBe("ALPHA private one");
    expect(within(card).getByTestId("player-open").getAttribute("href")).toBe("/podcasts?view=now");
    fireEvent.click(within(card).getByTestId("player-toggle"));
    expect(pauses).toBe(1);
    fireEvent.click(within(card).getByTestId("player-close"));
    expect(screen.queryByTestId("player")).toBeNull();
    expect(getPlayer().id).toBeNull();
    expect(screen.getByTestId("mini-player-slot").hasAttribute("hidden")).toBe(true);
  });
  it("R1: the player card sits above the status cards and the timeline", async () => {
    await mount();
    await playRow("ALPHA private one");
    const before = (a: Element, b: Element) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(before(screen.getByTestId("player"), screen.getByTestId("status-cards"))).toBe(true);
    expect(before(screen.getByTestId("player"), screen.getByTestId("timeline"))).toBe(true);
  });
});

describe("a failed audio load is the R4 card, with Retry", () => {
  it("what happened, can you fix it (no), what happens next, Retry and Show details; the words are the app's and never say whose or why", async () => {
    await mount();
    await playRow("ALPHA private one");
    fire("error");
    const card = await screen.findByTestId("player-failed");
    expect(within(card).getByTestId("fc-what").textContent).toMatch(/audio for this episode could not be loaded/);
    expect(card.getAttribute("data-fixable")).toBe("no");
    expect(within(card).getByTestId("fc-next").textContent).toMatch(/Retry asks for the audio again/);
    expect(within(card).getByRole("button", { name: /retry/i })).toBeTruthy();
    expect(card.textContent).toMatch(/Show details/);
    expect(card.textContent).not.toMatch(/Bob|u-bob|not yours|private|shared|404|403/i);
    // the mini player says so too, and offers Try again
    expect(screen.getByTestId("mp-state").textContent).toBe("Could not load the audio");
    expect(screen.getByTestId("mp-toggle").getAttribute("aria-label")).toBe("Try again");
    const loadsBefore = loads;
    fireEvent.click(within(card).getByRole("button", { name: /retry/i }));
    await waitFor(() => expect(loads).toBe(loadsBefore + 1));
    expect(screen.queryByTestId("player-failed")).toBeNull();
    fire("play");
    expect(screen.getByTestId("player-toggle").textContent).toBe("Pause");
  });
  it("Show details holds only a line the allow-list knows: the connection dropped (MediaError 2); any other failure shows nothing more", async () => {
    await mount();
    await playRow("ALPHA private one");
    Object.defineProperty(audioEl(), "error", { configurable: true, get: () => ({ code: 2, message: "SERVER-TEXT-9a9a" }) });
    fire("error");
    const card = await screen.findByTestId("player-failed");
    fireEvent.click(within(card).getByText("Show details"));
    expect(within(card).getByTestId("fc-details").textContent).toMatch(/^\d\d:\d\d:\d\d {2}the connection dropped$/);
    expect(page()).not.toContain("SERVER-TEXT-9a9a");
    cleanup(); resetPlayerForTests();
    await mount();
    await playRow("ALPHA private one");
    Object.defineProperty(audioEl(), "error", { configurable: true, get: () => ({ code: 4 }) });
    fire("error");
    fireEvent.click(within(await screen.findByTestId("player-failed")).getByText("Show details"));
    expect(screen.getByTestId("fc-details").textContent).toBe("There is nothing more to show.");
  });
  it("the mini player's Try again loads it again", async () => {
    await mount();
    await playRow("ALPHA private one");
    fire("error");
    const n = loads;
    fireEvent.click(screen.getByTestId("mp-toggle"));
    expect(loads).toBe(n + 1);
    expect(getPlayer().status).toBe("loading");
  });
  it("on Now playing the same card shows in the rail, and the transcript stays", async () => {
    await mount();
    await playRow("ALPHA private one");
    await goNow(); await loaded();
    fire("error");
    expect(await screen.findByTestId("np-audio-failed")).toBeTruthy();
    expect(screen.getAllByTestId("np-line").length).toBe(6);
    expect((screen.getByTestId("np-toggle") as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("Now playing: the transcript", () => {
  it("shows the script as the main column: speaker, time, text, a heading per chapter, the title and the speakers", async () => {
    await mount();
    await playRow("ALPHA private one");
    await goNow(); await loaded();
    expect(screen.getByTestId("np-title").textContent).toBe("ALPHA private one");
    expect(screen.getByTestId("np-speakers").textContent).toBe("Alex, Jamie");
    const ls = screen.getAllByTestId("np-line");
    expect(ls).toHaveLength(6);
    expect(within(ls[1]).getByTestId("np-speaker").textContent).toBe("Jamie");
    expect(within(ls[1]).getByTestId("np-text").textContent).toBe("Line number 1 of the script.");
    expect(ls[1].textContent).toContain("0:04"); // 4.35 s
    expect(screen.getAllByTestId("np-chead").map((e) => e.textContent)).toEqual(["0:00 · Intro", `0:${String(Math.floor(startOf(3))).padStart(2, "0")} · Power draw`]);
  });
  it("the current line is marked and follows the playhead; the one before the first start is the first line", async () => {
    await mount();
    await playRow("ALPHA private one");
    await goNow(); await loaded();
    const cur = () => screen.getAllByTestId("np-line").findIndex((l) => l.getAttribute("aria-current") === "true");
    expect(cur()).toBe(0);
    tick(startOf(2) + 1); expect(cur()).toBe(2);
    tick(startOf(5) + 0.1); expect(cur()).toBe(5);
    tick(0); expect(cur()).toBe(0);
  });
  it("clicking a line seeks to it and plays (the audio route's own byte ranges do the rest)", async () => {
    await mount();
    await playRow("ALPHA private one");
    await goNow(); await loaded();
    const p = plays;
    fireEvent.click(screen.getAllByTestId("np-line")[4]);
    expect(audioEl().currentTime).toBe(startOf(4));
    expect(plays).toBe(p + 1);
    expect(loads).toBe(1); // the same source: a seek, not a reload
  });
  it("Prev / Next line: Next goes to the next line's start; Prev goes to this line's start, then to the one before", async () => {
    await mount();
    await playRow("ALPHA private one");
    await goNow(); await loaded();
    tick(startOf(1) + 0.5);
    fireEvent.click(screen.getByTestId("np-next"));
    expect(audioEl().currentTime).toBe(startOf(2));
    tick(startOf(2) + 3);
    fireEvent.click(screen.getByTestId("np-prev"));
    expect(audioEl().currentTime).toBe(startOf(2));
    tick(startOf(2) + 0.5);
    fireEvent.click(screen.getByTestId("np-prev"));
    expect(audioEl().currentTime).toBe(startOf(1));
    tick(startOf(5) + 0.5);
    fireEvent.click(screen.getByTestId("np-next")); // already the last line: nothing moves
    expect(audioEl().currentTime).toBe(startOf(5) + 0.5);
  });
  it("the round play / pause button of the rail follows the player and is named for a screen reader", async () => {
    await mount();
    await playRow("ALPHA private one");
    await goNow(); await loaded();
    const b = screen.getByTestId("np-toggle");
    expect(b.getAttribute("aria-label")).toBe("Pause");
    fireEvent.click(b);
    expect(pauses).toBe(1);
    fire("pause");
    expect(screen.getByTestId("np-toggle").getAttribute("aria-label")).toBe("Play");
    fireEvent.click(screen.getByTestId("np-toggle"));
    expect(plays).toBe(2);
  });
  it("an episode with no line times can be read but not jumped in: no line is a button, Prev / Next are off, the note says why", async () => {
    await mount();
    await playRow("ALPHA shared two");
    await goNow(); await loaded();
    expect(screen.getByTestId("np-note").textContent).toBe(UNTIMED_NOTE);
    expect(screen.queryAllByRole("button").filter((b) => b.getAttribute("data-testid") === "np-line")).toHaveLength(0);
    expect((screen.getByTestId("np-prev") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("np-next") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getAllByTestId("np-line").every((l) => l.getAttribute("aria-current") === null)).toBe(true);
    fireEvent.click(screen.getAllByTestId("np-line")[2]);
    expect(audioEl().currentTime).toBe(0);
  });
  it("an episode whose script was never stored says so in the app's words", async () => {
    fake.t.scripts.delete(ids.epA1);
    await mount();
    await playRow("ALPHA private one");
    await goNow();
    expect((await screen.findByTestId("np-noscript")).textContent).toBe("No script is stored for this episode.");
  });
  it("nothing playing: an empty state with a way back to the list", async () => {
    await mount("/podcasts?view=now");
    expect(await screen.findByTestId("np-empty")).toBeTruthy();
    fireEvent.click(screen.getByTestId("np-to-list"));
    await waitFor(() => expect(screen.getByTestId("tabs")).toBeTruthy());
  });
  it("the lines are text: a script (and a speaker) carrying markup draws none of it", async () => {
    fake.seed.script(ids.epA1, { lines: [{ speaker: HOSTILE, text: HOSTILE, seconds: 3 }, { speaker: "Jamie", text: "ok", seconds: 3 }], refs: [] });
    await mount();
    await playRow("ALPHA private one");
    await goNow(); await loaded();
    expect(document.querySelector("img")).toBeNull();
    expect(screen.getAllByTestId("np-text")[0].textContent).toBe(HOSTILE);
  });
});

describe("Follow playback", () => {
  // a box 300 px high with 100 px lines: the element the box is asked to show is centred in it
  function layout() {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const r = (top: number, height: number) => ({ top, height, bottom: top + height, left: 0, right: 100, width: 100, x: 0, y: top, toJSON() { return {}; } }) as DOMRect;
      if (this.classList.contains("np-box")) return r(0, 300);
      if (this.classList.contains("np-li")) {
        const b = this.closest(".np-box") as HTMLElement;
        const i = Number(this.querySelector("[data-index]")?.getAttribute("data-index") ?? 0);
        return r(i * 100 - b.scrollTop, 90);
      }
      return r(0, 0);
    });
    const box = screen.getByTestId("np-transcript");
    Object.defineProperty(box, "clientHeight", { configurable: true, get: () => 300 });
    return box;
  }
  it("keeps the current line in view; a wheel scroll turns it off and shows Back to now, which turns it on again", async () => {
    await mount();
    await playRow("ALPHA private one");
    await goNow(); await loaded();
    const box = layout();
    expect(screen.getByTestId("np-follow").getAttribute("aria-checked")).toBe("true");
    expect(screen.getByTestId("np-follow").textContent).toBe("Follow playback: on");
    tick(startOf(4) + 0.2);
    await waitFor(() => expect(box.scrollTop).toBe(4 * 100 - (300 - 90) / 2));
    expect(screen.queryByTestId("np-back")).toBeNull();
    // the hand scrolls: follow is off
    fireEvent.wheel(box, { deltaY: 120 });
    expect(screen.getByTestId("np-follow").getAttribute("aria-checked")).toBe("false");
    expect(screen.getByTestId("np-follow").textContent).toBe("Follow playback: off");
    const stay = box.scrollTop;
    tick(startOf(5) + 0.2);
    expect(box.scrollTop).toBe(stay);
    expect(screen.getByTestId("np-back").textContent).toBe("Back to now");
    fireEvent.click(screen.getByTestId("np-back"));
    await waitFor(() => expect(box.scrollTop).toBe(5 * 100 - (300 - 90) / 2));
    expect(screen.getByTestId("np-follow").getAttribute("aria-checked")).toBe("true");
    expect(screen.queryByTestId("np-back")).toBeNull();
  });
  it("a touch move and the page keys are hand scrolls too; the switch turns it off and on by hand", async () => {
    await mount();
    await playRow("ALPHA private one");
    await goNow(); await loaded();
    const box = screen.getByTestId("np-transcript");
    const sw = () => screen.getByTestId("np-follow").getAttribute("aria-checked");
    fireEvent.touchMove(box); expect(sw()).toBe("false");
    fireEvent.click(screen.getByTestId("np-follow")); expect(sw()).toBe("true");
    fireEvent.keyDown(box, { key: "PageDown" }); expect(sw()).toBe("false");
    fireEvent.click(screen.getByTestId("np-follow")); expect(sw()).toBe("true");
    fireEvent.keyDown(box, { key: "a" }); expect(sw()).toBe("true");
  });
  it("clicking a line is a deliberate jump: Follow is on again", async () => {
    await mount();
    await playRow("ALPHA private one");
    await goNow(); await loaded();
    fireEvent.wheel(screen.getByTestId("np-transcript"));
    expect(screen.getByTestId("np-follow").getAttribute("aria-checked")).toBe("false");
    fireEvent.click(screen.getAllByTestId("np-line")[3]);
    expect(screen.getByTestId("np-follow").getAttribute("aria-checked")).toBe("true");
  });
  it("scrollIntoBox moves the box only (never the page) and never below zero", () => {
    const box = document.createElement("div"), el = document.createElement("div");
    Object.defineProperty(box, "clientHeight", { configurable: true, get: () => 300 });
    box.getBoundingClientRect = () => ({ top: 100, height: 300 }) as DOMRect;
    el.getBoundingClientRect = () => ({ top: 700, height: 90 }) as DOMRect;
    expect(scrollIntoBox(box, el)).toBe(700 - 100 - 105);
    el.getBoundingClientRect = () => ({ top: 90, height: 90 }) as DOMRect;
    box.scrollTop = 0;
    expect(scrollIntoBox(box, el)).toBe(0);
  });
});

describe("the chapter strip and Drawn from, at this moment", () => {
  it("one button per chapter (named, and it seeks), the playhead, and the chapter line following the playhead", async () => {
    await mount();
    await playRow("ALPHA private one");
    await goNow(); await loaded();
    const chaps = screen.getAllByTestId("np-chapter");
    expect(chaps.map((c) => c.getAttribute("aria-label"))).toEqual(["Chapter: Intro", "Chapter: Power draw"]);
    expect(screen.getByTestId("np-chapter-line").textContent).toBe("Intro · section 1 of 2");
    fireEvent.click(chaps[1]);
    expect(audioEl().currentTime).toBe(startOf(3));
    tick(startOf(3) + 1);
    expect(screen.getByTestId("np-chapter-line").textContent).toBe("Power draw · section 2 of 2");
    expect(chaps[1].getAttribute("aria-current")).toBe("true");
    expect(screen.getByTestId("np-playhead").getAttribute("style")).toMatch(/left: \d/);
  });
  it("lists what the part at the playhead was drawn from, with every link, and moves with the playhead", async () => {
    await mount();
    await playRow("ALPHA private one");
    await goNow(); await loaded();
    // segment 0 (no list of its own): everything the episode recorded, as alice reads it
    expect(screen.getByTestId("np-drawn-at").textContent).toBe("at 0:00 · Intro");
    expect(screen.getAllByTestId("np-drawn-link").map((a) => a.getAttribute("href"))).toEqual([`/ideas?idea=${ids.ideaA}`, `/documents/${encodeURIComponent("documents/k-1/Plan b.md")}`]);
    expect(screen.getAllByTestId("np-drawn-link")[0].textContent).toBe("IdeaALPHA own idea");
    const t = startOf(4) + 1;
    tick(t);
    expect(screen.getByTestId("np-drawn-at").textContent).toBe(`at 0:${String(Math.floor(t)).padStart(2, "0")} · Power draw`);
    expect(screen.getAllByTestId("np-drawn-link").map((a) => a.textContent)).toEqual(["IdeaALPHA own idea", "DocumentALPHA plan"]);
  });
  it("two identities: alice hears bob's shared episode and is told of what she cannot open in ONE generic line, naming nothing of it", async () => {
    await mount();
    await playRow(`${MARK_B} shared`);
    await goNow(); await loaded();
    const links = screen.getAllByTestId("np-drawn-link");
    expect(links.map((a) => a.textContent)).toEqual(["TopicRetrieval"]);
    expect(links[0].getAttribute("href")).toBe("/library?topic=retrieval");
    const hid = screen.getAllByTestId("np-drawn-hidden");
    expect(hid).toHaveLength(1);
    expect(hid[0].textContent).toBe("Something you can't open");
    expect(HIDDEN_LINE).toBe(GENERIC_LINE);
    expect(page()).not.toMatch(/BRAVO-SECRET|3333|2222|u-bob|Bob Builder/);
    // the hidden line comes after the readable ones and carries no link
    expect(hid[0].closest("a")).toBeNull();
  });
  it("the owner (bob) reads the same episode with every reference named", async () => {
    who = "bob";
    await mount("/podcasts", "u-bob");
    await playRow(`${MARK_B} shared`);
    await goNow(); await loaded();
    expect(screen.getAllByTestId("np-drawn-link").map((a) => a.textContent)).toEqual(["TopicRetrieval", "IdeaBRAVO-SECRET-IDEA", "Research runBRAVO-SECRET-RUN"]);
    expect(screen.queryByTestId("np-drawn-hidden")).toBeNull();
  });
  it("an item whose kind the app does not know is the generic line, never a half item or a link", () => {
    const l = mapDrawnList([{ readable: true, type: "javascript:alert(1)", id: "x", label: HOSTILE }, { readable: true, type: "idea", id: "", label: "no id" }, { readable: false, type: null, id: null, label: "BRAVO-SECRET" }, { readable: false }]);
    expect(l).toEqual([{ readable: false }]);
    expect(drawnHref("document", "a b/c")).toBe("/documents/a%20b%2Fc");
    expect(drawnHref("idea", "x?y=1&z")).toBe("/ideas?idea=x%3Fy%3D1%26z");
  });
  it("no sentence of the server's is shown: the untimed and no-script words are the app's", () => {
    const s = mapScript({ episode_id: "e", title: "t", seconds: 1, line_seeking: true, note: "SERVER-NOTE-TEXT", lines: [{ index: 0, speaker: "A", text: "x", start: null, end: null, segment: 0 }], segments: [], chapters: [] });
    expect(s.lineSeeking).toBe(false); // the flag is not believed over the lines
    expect(JSON.stringify(s)).not.toContain("SERVER-NOTE-TEXT");
    expect(() => mapScript({ nope: 1 })).toThrow();
  });
});

describe("the script's failures", () => {
  it("a failed read is the R4 card with Retry, the audio keeps playing, and no server word is shown; Retry reads it again", async () => {
    fake.state.failScript = true;
    await mount();
    await playRow("ALPHA private one");
    await goNow();
    const card = await screen.findByTestId("np-script-failed");
    expect(within(card).getByTestId("fc-what").textContent).toMatch(/script for this episode could not be loaded/);
    expect(within(card).getByTestId("fc-next").textContent).toMatch(/audio keeps playing/);
    expect(card.textContent).not.toMatch(/internal|500|Bob|u-bob/i);
    expect(pauses).toBe(0);
    fake.state.failScript = false;
    fireEvent.click(within(card).getByRole("button", { name: /retry/i }));
    await loaded();
    expect(screen.queryByTestId("np-script-failed")).toBeNull();
  });
  it("another person's unshared episode (the one 404) is the same card, and says nothing of whose it is", async () => {
    await mount();
    act(() => playEpisode(ids.epB1, "A title"));
    await goNow();
    const card = await screen.findByTestId("np-script-failed");
    expect(card.textContent).not.toMatch(/Bob|u-bob|BRAVO|private|shared|not yours/i);
  });
  it("an answer that is not a script (a sign-in page, a wrong shape) is a failed read, never an empty script", async () => {
    setFetcher(async (u) => (/\/script$/.test(u) ? new Response(JSON.stringify({ hello: 1 }), { status: 200 }) : new Response(JSON.stringify(fake.handle("GET", u, undefined, who).body), { status: 200 })));
    await mount();
    act(() => playEpisode(ids.epA1, "T"));
    await goNow();
    expect(await screen.findByTestId("np-script-failed")).toBeTruthy();
    expect(screen.queryByTestId("np-noscript")).toBeNull();
  });
});

describe("the timeline strip", () => {
  it("names the active tab and what it holds, lists that tab's episodes, and plays one on a click", async () => {
    await mount();
    await playRow("ALPHA private one");
    await goNow(); await loaded();
    const strip = screen.getByTestId("np-strip");
    expect(within(strip).getByTestId("np-strip-banner").textContent).toContain("All · 3");
    expect(within(strip).getByTestId("np-strip-banner").textContent).toContain("Every episode.");
    const eps = within(strip).getAllByTestId("np-strip-ep");
    expect(eps.map((e) => e.textContent)).toEqual(expect.arrayContaining([expect.stringContaining("ALPHA shared two"), expect.stringContaining("ALPHA private one")]));
    fireEvent.click(eps.find((e) => e.textContent!.includes("ALPHA shared two"))!);
    expect(audioEl().getAttribute("src")).toBe(`/workbench/contract/podcasts/${ids.epA2}/audio`);
    await waitFor(() => expect(screen.getByTestId("np-title").textContent).toBe("ALPHA shared two"));
  });
  it("hides and shows; the banner follows the chosen tab (kept on the server)", async () => {
    fake.t.settings.set("u-alice|ui.podcasts_tab", { value: "pinned", version: 1 });
    fake.seed.pin("u-alice", { episode_id: ids.epA2, position: 5 });
    await mount();
    act(() => playEpisode(ids.epA2, "ALPHA shared two"));
    await goNow();
    await waitFor(() => expect(screen.getByTestId("np-strip-banner").textContent).toContain("Pinned · 1"));
    expect(screen.getByTestId("np-strip-banner").textContent).toContain("Episodes with pins in them.");
    fireEvent.click(screen.getByTestId("np-strip-hide"));
    expect(screen.queryByTestId("np-strip")).toBeNull();
    fireEvent.click(screen.getByTestId("np-strip-show"));
    expect(screen.getByTestId("np-strip")).toBeTruthy();
  });
  it("R1: the rail and the strip come before the transcript in the DOM, and the Listen tabs are not drawn here", async () => {
    await mount();
    await playRow("ALPHA private one");
    await goNow(); await loaded();
    const before = (a: Element, b: Element) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(before(screen.getByTestId("np-rail"), screen.getByTestId("np-main"))).toBe(true);
    expect(before(screen.getByTestId("np-strip"), screen.getByTestId("np-main"))).toBe(true);
    expect(before(screen.getByTestId("np-rail"), screen.getByTestId("np-transcript"))).toBe(true);
    expect(screen.queryByTestId("tabs")).toBeNull();
    // switching view keeps the screen (its lists are not read again)
    const reads = requestLog().filter((r) => r.url.startsWith("/workbench/contract/podcasts?")).length;
    act(() => navigate("/podcasts"));
    await waitFor(() => expect(screen.getByTestId("tabs")).toBeTruthy());
    expect(requestLog().filter((r) => r.url.startsWith("/workbench/contract/podcasts?")).length).toBe(reads);
  });
});

describe("the player belongs to the person (guards)", () => {
  it("a DIFFERENT person on the page, with NO resetState: the player, the script and the title are gone at once", async () => {
    await mount();
    await playRow("ALPHA private one");
    await goNow(); await loaded();
    expect(page()).toContain("ALPHA private one");
    act(() => setPlayerSubject("u-bob"));
    await waitFor(() => expect(screen.getByTestId("np-empty")).toBeTruthy());
    expect(getPlayer().id).toBeNull();
    expect(audioEl().getAttribute("src")).toBeNull();
    expect(screen.getByTestId("mini-player-slot").hasAttribute("hidden")).toBe(true);
    expect(page()).not.toMatch(/Line number|ALPHA own idea|np-line/);
  });
  it("the shell's own person change (whoami answers someone else: resetState and a new subject) drops it, and the next person starts with nothing playing", async () => {
    let open!: () => void;
    const gate = new Promise<void>((r) => { open = r; });
    const load = async (emit: (p: Partial<ShellData>) => void): Promise<ShellData> => {
      emit({ who: { subject: "u-alice", name: "Alice" } });
      await gate;
      emit({ who: { subject: "u-bob", name: "Bob" } });
      return { loaded: true, who: { subject: "u-bob", name: "Bob" }, defaultSubject: false };
    };
    window.history.pushState({}, "", "/podcasts");
    render(<App load={load} />);
    await waitFor(() => expect(screen.getByTestId("avatar")).toBeTruthy());
    media();
    await playRow("ALPHA private one");
    expect(getPlayer().id).toBe(ids.epA1);
    who = "bob";
    await act(async () => { open(); await Promise.resolve(); });
    await waitFor(() => expect(getPlayer().id).toBeNull());
    expect(audioEl().getAttribute("src")).toBeNull();
    expect(screen.getByTestId("mini-player-slot").hasAttribute("hidden")).toBe(true);
    await waitFor(() => expect(page()).not.toContain("ALPHA private one"));
  });
  it("a script answer that arrives after the person changed is not shown", async () => {
    holdScripts = true;
    await mount();
    await playRow("ALPHA private one");
    await goNow();
    await waitFor(() => expect(held).toHaveLength(1));
    act(() => setPlayerSubject("u-bob"));
    await act(async () => { held[0].release(); await Promise.resolve(); });
    expect(screen.queryByTestId("np-lines")).toBeNull();
    expect(page()).not.toMatch(/Line number|ALPHA own idea/);
    expect(screen.getByTestId("np-empty")).toBeTruthy();
  });
  it("a script answer that arrives after a reset of the state (a sign-out) is not shown", async () => {
    holdScripts = true;
    await mount();
    await playRow("ALPHA private one");
    await goNow();
    await waitFor(() => expect(held).toHaveLength(1));
    act(() => resetState());
    await act(async () => { held[0].release(); await Promise.resolve(); });
    expect(page()).not.toMatch(/Line number|ALPHA own idea/);
  });
  it("a late answer for the episode played BEFORE is not shown over the one playing now", async () => {
    holdScripts = true;
    await mount();
    await playRow("ALPHA private one");
    await goNow();
    await waitFor(() => expect(held).toHaveLength(1));
    act(() => playEpisode(ids.epA2, "ALPHA shared two"));
    await waitFor(() => expect(held).toHaveLength(2));
    await act(async () => { held[1].release(); await Promise.resolve(); });
    await loaded();
    expect(screen.getByTestId("np-note").textContent).toBe(UNTIMED_NOTE); // epA2's script (untimed)
    await act(async () => { held[0].release(); await Promise.resolve(); });
    expect(screen.getByTestId("np-note").textContent).toBe(UNTIMED_NOTE); // still: the first answer was for an episode no longer playing
    expect(screen.getAllByTestId("np-line")[0].tagName).toBe("DIV");
  });
  it("Close, then a late error from the element, changes nothing", async () => {
    await mount();
    await playRow("ALPHA private one");
    act(() => closePlayer());
    fire("error"); fire("play");
    expect(getPlayer().id).toBeNull();
    expect(screen.getByTestId("mini-player-slot").hasAttribute("hidden")).toBe(true);
  });
});

describe("private titles stay out of the page title, the address and the browser's storage", () => {
  it("through a whole listen", async () => {
    await mount();
    const t0 = document.title;
    await playRow("ALPHA private one");
    await goNow(); await loaded();
    tick(10);
    fireEvent.click(screen.getAllByTestId("np-line")[2]);
    expect(document.title).toBe(t0);
    expect(document.title).not.toMatch(/ALPHA|Line number/);
    expect(window.location.href).not.toMatch(/ALPHA|Line number/);
    const keys = Object.keys(window.localStorage).filter((k) => k !== "workbench.theme");
    expect(keys).toEqual([]);
    expect(window.sessionStorage.length).toBe(0);
    expect(document.cookie).toBe("");
  });
  it("the writes of this item: none (the player and the script only read)", async () => {
    await mount();
    await playRow("ALPHA private one");
    await goNow(); await loaded();
    fireEvent.click(screen.getAllByTestId("np-line")[2]);
    fireEvent.wheel(screen.getByTestId("np-transcript"));
    const writes = requestLog().filter((r) => r.method !== "GET");
    expect(writes.map((w) => w.method + " " + w.url)).toEqual([]);
  });
});

describe("the pure helpers", () => {
  const L = (starts: (number | null)[]) => starts.map((s, i) => ({ index: i, speaker: "A", text: "t", start: s, end: s === null ? null : s + 1, segment: 0 }));
  it("lineAt: the last line that started at or before the time; null before the first and when untimed", () => {
    const ls = L([0, 4.35, 9.7]);
    expect([lineAt(ls, 0), lineAt(ls, 4.34), lineAt(ls, 4.35), lineAt(ls, 99), lineAt(ls, -1), lineAt(ls, Number.NaN)]).toEqual([0, 0, 1, 2, null, null]);
    expect(lineAt(L([null, null]), 3)).toBeNull();
    expect(lineAt([], 3)).toBeNull();
    expect(lineAt(L([2, 5]), 1)).toBeNull();
  });
  it("stepLine", () => {
    const ls = L([0, 10, 20]);
    expect(stepLine(ls, 12, 1)).toBe(2); expect(stepLine(ls, 25, 1)).toBeNull(); expect(stepLine(ls, 15, -1)).toBe(1); expect(stepLine(ls, 10.5, -1)).toBe(0); expect(stepLine(ls, 1, -1)).toBe(0);
  });
  it("chapterWidths: by length, never zero, equal when there are no times", () => {
    expect(chapterWidths([{ index: 0, title: "a", start: 0, end: 30 }, { index: 1, title: "b", start: 30, end: 90 }], 90)).toEqual([1 / 3, 2 / 3]);
    expect(chapterWidths([{ index: 0, title: "a", start: null, end: null }, { index: 1, title: "b", start: null, end: null }], null)).toEqual([1, 1]);
  });
});

describe("structure", () => {
  const src = (f: string) => readFileSync(f, "utf8");
  it("no <select> or <datalist> in anything this item draws (R2)", () => {
    for (const f of ["src/screens/podcasts/NowPlaying.tsx", "src/screens/podcasts/PlayerCard.tsx", "src/shell/MiniPlayer.tsx", "src/shell/PlayerHost.tsx", "src/lib/player.ts", "src/screens/podcasts/now-data.ts"]) {
      expect(src(f), f).not.toMatch(/<select|<datalist|createElement\(["'](select|datalist)/i);
    }
  });
  it("nothing the player holds reaches browser storage or the page title", () => {
    for (const f of ["src/lib/player.ts", "src/shell/PlayerHost.tsx", "src/shell/MiniPlayer.tsx", "src/screens/podcasts/NowPlaying.tsx", "src/screens/podcasts/PlayerCard.tsx", "src/screens/podcasts/now-data.ts"]) {
      expect(src(f), f).not.toMatch(/localStorage|sessionStorage|indexedDB|document\.cookie|document\.title/);
    }
  });
  it("the only audio element in the source is the host's", () => {
    const hits: string[] = [];
    const walk = (d: string) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = d + "/" + e.name; if (e.isDirectory()) walk(p); else if (/\.tsx?$/.test(e.name) && /<audio|createElement\(["']audio/.test(src(p))) hits.push(p); } };
    walk("src");
    expect(hits).toEqual(["src/shell/PlayerHost.tsx"]);
  });
  it("the mini player collapses at 700 px: only the button is left", () => {
    const css = readFileSync("src/styles.css", "utf8");
    expect(css).toMatch(/@media \(max-width: 700px\) \{[^}]*\.mp-t, \.mp-time \{ display: none; \}/);
    expect(css).toMatch(/\.mp-slot\[hidden\]\s*\{\s*display:\s*none/);
  });
});
