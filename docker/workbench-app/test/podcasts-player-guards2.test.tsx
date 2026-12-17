// rwr-pod-player fix round 2: probe adopted from tester attempt 2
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
import { useLayoutEffect } from "react";
import { usePlayer, retryPlayer } from "../src/lib/player";

// a probe in the SAME root: its layout effect runs after the commit's DOM writes and before any passive effect (so before useScript can replace a stale read)
const seen2: { session: number; bravo: boolean; lines: number }[] = [];
function Probe() {
  const p = usePlayer();
  useLayoutEffect(() => { seen2.push({ session: p.session, bravo: document.body.innerHTML.includes("BRAVO-SECRET"), lines: document.querySelectorAll("[data-testid=np-line]").length }); }, [p.session]);
  return null;
}
const mountProbe = async (sub: string) => {
  window.history.pushState({}, "", "/podcasts");
  render(<><App load={shell(sub)} /><Probe /></>);
  await waitFor(() => expect(screen.getByTestId("avatar")).toBeTruthy());
  await waitFor(() => expect(screen.queryByTestId("podcasts-waiting")).toBeNull());
  media();
};
const scriptReads = () => requestLog().filter((r: { url: string }) => /\/script$/.test(r.url)).length;

describe("tester attempt 2: the session counter", () => {
  it("U1 hang input (T2/T3): reset + replay of the same episode in one batch re-reads, shows alice's answer, never bob's", async () => {
    holdScripts = true; who = "bob";
    await mount("/podcasts", "u-bob"); act(() => setPlayerSubject("u-bob"));
    await playRow(`${MARK_B} shared`); await goNow();
    await waitFor(() => expect(held).toHaveLength(1));
    who = "alice";
    act(() => { resetState(); playEpisode(ids.epB2, "shared"); });
    await waitFor(() => expect(held).toHaveLength(2));
    await act(async () => { held[0].release(); await Promise.resolve(); await Promise.resolve(); });
    expect(page()).not.toContain("BRAVO-SECRET");
    await act(async () => { held[1].release(); await Promise.resolve(); });
    await loaded();
    expect(page()).not.toContain("BRAVO-SECRET");
    expect(screen.getAllByTestId("np-drawn-hidden")).toHaveLength(1);
  });
  it("U2 fast double reset (two resets, then a replay, all in one batch) and a second double reset with no replay", async () => {
    holdScripts = true; who = "bob";
    await mount("/podcasts", "u-bob"); act(() => setPlayerSubject("u-bob"));
    await playRow(`${MARK_B} shared`); await goNow();
    await waitFor(() => expect(held).toHaveLength(1));
    who = "alice";
    act(() => { resetState(); resetState(); playEpisode(ids.epB2, "shared"); });
    await waitFor(() => expect(held).toHaveLength(2));
    await act(async () => { held[0].release(); await Promise.resolve(); await Promise.resolve(); });
    expect(page()).not.toContain("BRAVO-SECRET");
    await act(async () => { held[1].release(); await Promise.resolve(); });
    await loaded(); expect(page()).not.toContain("BRAVO-SECRET");
    act(() => { resetState(); resetState(); });
    expect(getPlayer().id).toBeNull();
    await waitFor(() => expect(screen.getByTestId("np-empty")).toBeTruthy());
  });
  it("U3 close and reopen of the same episode in one batch: a new read; the old held answer is dropped; the new one is shown", async () => {
    holdScripts = true;
    await mount(); await playRow("ALPHA private one"); await goNow();
    await waitFor(() => expect(held).toHaveLength(1));
    act(() => { closePlayer(); playEpisode(ids.epA1, "ALPHA private one"); });
    await waitFor(() => expect(held).toHaveLength(2));
    await act(async () => { held[0].release(); await Promise.resolve(); await Promise.resolve(); });
    expect(screen.queryAllByTestId("np-line")).toHaveLength(0);
    expect(screen.getByTestId("np-loading")).toBeTruthy();
    await act(async () => { held[1].release(); await Promise.resolve(); });
    await loaded();
  });
  it("U4 a person change mid-read of a DIFFERENT episode, then a switch back: bob's late reads never show, the screen settles on alice's read", async () => {
    holdScripts = true; who = "bob";
    await mount("/podcasts", "u-bob"); act(() => setPlayerSubject("u-bob"));
    await playRow(`${MARK_B} shared`); await goNow();
    await waitFor(() => expect(held).toHaveLength(1));
    await act(async () => { held[0].release(); await Promise.resolve(); });  // bob sees his own script
    await loaded(); expect(page()).toContain("BRAVO-SECRET");
    act(() => playEpisode(ids.epB1, "bob private")); // bob switches to his private episode, read held
    await waitFor(() => expect(held).toHaveLength(2));
    act(() => setPlayerSubject("u-alice")); who = "alice"; // person change mid-read
    act(() => playEpisode(ids.epB2, "shared")); // alice switches back to the first (shared) episode
    await waitFor(() => expect(held).toHaveLength(3));
    expect(page()).not.toContain("BRAVO-SECRET");
    await act(async () => { held[1].release(); await Promise.resolve(); await Promise.resolve(); }); // bob's late read of the other episode
    expect(page()).not.toContain("BRAVO-SECRET"); /* run 2: the strip is the shell-subject (bob) list; check only the player parts */ const player = () => (screen.queryByTestId("np-rail")?.outerHTML ?? "") + (screen.queryByTestId("np-main")?.outerHTML ?? ""); expect(player()).not.toContain(MARK_B + " private"); expect(player()).not.toContain("Line number");
    await act(async () => { held[2].release(); await Promise.resolve(); });
    await loaded();
    expect(page()).not.toContain("BRAVO-SECRET");
    expect(screen.getAllByTestId("np-drawn-hidden")).toHaveLength(1);
  });
});

describe("tester attempt 2: survivor probes", () => {
  it("P5 (S5) bob's SHOWN script, then reset + alice's replay of the same episode in one batch: in that commit no BRAVO-SECRET is in the DOM", async () => {
    seen2.length = 0; who = "bob";
    await mountProbe("u-bob"); act(() => setPlayerSubject("u-bob"));
    await playRow(`${MARK_B} shared`); await goNow(); await loaded();
    expect(page()).toContain("BRAVO-SECRET");
    holdScripts = true; who = "alice";
    const s0 = getPlayer().session;
    act(() => { resetState(); playEpisode(ids.epB2, "shared"); });
    const commit = seen2.filter((x) => x.session > s0);
    console.log("P5 commits after the batch:", JSON.stringify(commit));
    expect(commit.length).toBeGreaterThan(0);
    expect(commit.some((x) => x.bravo)).toBe(false);
  });
  it("P6 (S6) an audio error, then Play of the same episode (a fresh load): the script is read again for the new load", async () => {
    await mount(); await playRow("ALPHA private one"); await goNow(); await loaded();
    const before = scriptReads();
    fire("error");
    expect(getPlayer().status).toBe("error");
    act(() => playEpisode(ids.epA1, "ALPHA private one"));
    await loaded();
    console.log("P6 script reads before/after the error replay:", before, scriptReads());
    expect(scriptReads()).toBe(before + 1);
  });
  it("P6b (S6) retryPlayer after an error is the SAME load: no new script read", async () => {
    await mount(); await playRow("ALPHA private one"); await goNow(); await loaded();
    const before = scriptReads();
    fire("error"); act(() => retryPlayer()); await loaded();
    expect(scriptReads()).toBe(before);
  });
});
void fireEvent; void within; void navigate;
void GENERIC_LINE; void HOSTILE; void startOf; void tick; void lineAt; void mapScript; void drawnHref; void stepLine; void chapterWidths; void scrollIntoBox; void mapDrawnList; void HIDDEN_LINE; void UNTIMED_NOTE; void readFileSync; void readdirSync; void vi;
