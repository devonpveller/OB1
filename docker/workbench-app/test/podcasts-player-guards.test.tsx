// rwr-pod-player: guard cases adopted from tester attempt 1 (late script answers across a person change for the SAME episode, a reset and a replay in one
// batch, liveness after it, audio after a person change, no raw text on the cards, ONE generic line).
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

describe("guards (adopted from tester attempt 1): late script answers across a person change (same episode id)", () => {
  it("T1 bob's answer for his shared episode, held, then alice plays the SAME episode: bob's private label never shows to alice", async () => {
    holdScripts = true;
    who = "bob";
    await mount("/podcasts", "u-bob");
    act(() => setPlayerSubject("u-bob"));
    await playRow(`${MARK_B} shared`);
    await goNow();
    await waitFor(() => expect(held).toHaveLength(1)); // bob's read: names BRAVO-SECRET-IDEA (bob may read it)
    act(() => setPlayerSubject("u-alice")); // a different person: closes
    who = "alice";
    expect(getPlayer().id).toBeNull();
    act(() => playEpisode(ids.epB2, "shared")); // alice plays the same shared episode
    await waitFor(() => expect(held).toHaveLength(2));
    await act(async () => { held[0].release(); await Promise.resolve(); await Promise.resolve(); }); // bob's late answer
    expect(page()).not.toContain("BRAVO-SECRET");
    await act(async () => { held[1].release(); await Promise.resolve(); });
    await loaded();
    expect(page()).not.toContain("BRAVO-SECRET");
    expect(screen.getAllByTestId("np-drawn-hidden")).toHaveLength(1);
  });
  it("T2 (M3 probe) a reset and a replay of the SAME episode in one batch: the answer read before the reset is not shown", async () => {
    holdScripts = true;
    who = "bob";
    await mount("/podcasts", "u-bob");
    act(() => setPlayerSubject("u-bob"));
    await playRow(`${MARK_B} shared`);
    await goNow();
    await waitFor(() => expect(held).toHaveLength(1));
    who = "alice";
    act(() => { resetState(); playEpisode(ids.epB2, "shared"); });
    expect(getPlayer().id).toBe(ids.epB2);
    await act(async () => { held[0].release(); await Promise.resolve(); await Promise.resolve(); });
    expect(page()).not.toContain("BRAVO-SECRET");
  });
  it("T3 (liveness) after a reset and a replay of the same episode in one batch the script is READ AGAIN and shown (never a stuck 'Loading the script...')", async () => {
    holdScripts = true;
    await mount();
    await playRow("ALPHA private one");
    await goNow();
    await waitFor(() => expect(held).toHaveLength(1));
    act(() => { resetState(); playEpisode(ids.epA1, "ALPHA private one"); });
    await waitFor(() => expect(held).toHaveLength(2)); // a new read was made
    await act(async () => { held[0].release(); await Promise.resolve(); await Promise.resolve(); });
    expect(screen.queryAllByTestId("np-line")).toHaveLength(0); // the old answer is not shown
    await act(async () => { held[1].release(); await Promise.resolve(); });
    await loaded();
    expect(screen.queryByTestId("np-loading")).toBeNull();
  });
  it("T3b (liveness) a person change without a reset and a replay of the same episode: read again and shown", async () => {
    holdScripts = true;
    await mount();
    await playRow("ALPHA private one");
    await goNow();
    await waitFor(() => expect(held).toHaveLength(1));
    act(() => { setPlayerSubject("u-bob"); playEpisode(ids.epA1, "ALPHA private one"); });
    await waitFor(() => expect(held).toHaveLength(2));
    await act(async () => { held[1].release(); held[0].release(); await Promise.resolve(); await Promise.resolve(); });
    await loaded();
  });
});

describe("guards (adopted from tester attempt 1): audio after a person change", () => {
  it("T4 the element is paused and has no src, the mini player is hidden, and its Play cannot resume the old episode", async () => {
    await mount();
    act(() => setPlayerSubject("u-alice"));
    await playRow("ALPHA private one");
    const before = pauses;
    act(() => setPlayerSubject("u-bob"));
    expect(pauses).toBeGreaterThan(before);
    expect(audioEl().getAttribute("src")).toBeNull();
    expect(screen.getByTestId("mini-player-slot").hasAttribute("hidden")).toBe(true);
    // a late 'play' or 'timeupdate' event from the element does not bring it back
    fire("play"); fire("timeupdate"); fire("loadedmetadata"); fire("playing");
    expect(getPlayer().id).toBeNull();
    expect(screen.getByTestId("mini-player-slot").hasAttribute("hidden")).toBe(true);
    expect(screen.getByTestId("mini-player-slot").textContent).toBe("");
  });
  it("T5 a pending seek (pendingAt) from the old person is not applied to the next person's episode", async () => {
    await mount();
    act(() => setPlayerSubject("u-alice"));
    const el = audioEl();
    Object.defineProperty(el, "readyState", { configurable: true, get: () => 0 });
    act(() => playEpisode(ids.epA1, "ALPHA private one", { at: 42 }));
    act(() => setPlayerSubject("u-bob"));
    who = "bob";
    act(() => playEpisode(ids.epB2, "B"));
    fire("loadedmetadata");
    expect(el.currentTime).not.toBe(42);
  });
});

describe("guards (adopted from tester attempt 1): no raw text on the failure cards", () => {
  it("T6 a script read that throws with a message never shows it", async () => {
    setFetcher(async (u) => { if (/\/script$/.test(u)) throw new Error("RAW-EMESSAGE-c0ffee"); const a = fake.handle("GET", u, undefined, who); return new Response(JSON.stringify(a.body ?? {}), { status: a.status, headers: a.headers }); });
    await mount();
    await playRow("ALPHA private one");
    await goNow();
    await waitFor(() => expect(screen.getByTestId("np-script-failed")).toBeTruthy());
    expect(page()).not.toContain("RAW-EMESSAGE");
  });
  it("T7 a 403 with a body is the card, no body text", async () => {
    setFetcher(async (u) => { if (/\/script$/.test(u)) return new Response(JSON.stringify({ error: "FORBIDDEN-BODY-77 owned by u-bob" }), { status: 403 }); const a = fake.handle("GET", u, undefined, who); return new Response(JSON.stringify(a.body ?? {}), { status: a.status, headers: a.headers }); });
    await mount();
    await playRow("ALPHA private one");
    await goNow();
    await waitFor(() => expect(screen.getByTestId("np-script-failed")).toBeTruthy());
    expect(page()).not.toMatch(/FORBIDDEN-BODY|u-bob|403/);
  });
});

describe("guards (adopted from tester attempt 1): generic line count", () => {
  it("T8 many hidden items, including unknown kinds and readable:true without id, are ONE generic line", () => {
    const l = mapDrawnList([{ readable: false }, { readable: false, label: "LEAK-1" }, { readable: true, type: "chunk", id: "x", label: "LEAK-2" }, { readable: true, type: "idea", id: "", label: "LEAK-3" }, { readable: true, type: "idea", id: "i1", label: "ok" }]);
    expect(l.filter((d) => !d.readable)).toHaveLength(1);
    expect(JSON.stringify(l)).not.toMatch(/LEAK/);
    expect(l[l.length - 1].readable).toBe(false);
  });
});

void HIDDEN_LINE; void UNTIMED_NOTE; void HOSTILE; void startOf; void tick;
void mapScript; void drawnHref; void stepLine; void chapterWidths; void scrollIntoBox; void lineAt; void closePlayer; void requestLog; void readFileSync; void readdirSync; void vi;
void GENERIC_LINE;
