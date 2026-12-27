// rwr-pod-pins-ui fix round 1: single-condition guard cases adopted from tester attempt 1 (T1-T15): the person changes while whoami is in flight (with and
// without a reset), a failed who-is-signed-in answer arriving after the person changed, the note's person and unmount guards, a late pin list for the same
// shared episode, Retry bursts, no raw error text. Each is red against its mutant (see the test plan).
// rwr-pod-pins-ui: "Pin this moment" (the rail's big button and the mini player's Pin; a toast "Pinned at 12:40" with "Add a note"), pin markers on the
// chapter strip, the per-episode pin list (one control per pin: "Play 12:40", "Pause" while that moment plays, the active row tinted), the Pinned tab
// (pin rows that Play at their moment; the tab's count is the row icons' sum), the R4 card for a failed pin, and the guards on every write that follows an
// await (the pin, the note): the click's state epoch AND the signed-in person are checked again before each write - with and without the shell's reset.
// The back end is e2e/podcasts-fake.mjs (the module the headless-Chromium lab serves; test/podcasts-drift.test.ts holds it to the server source): a pin is
// the pinner's alone, also on a shared episode (two identities).
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within, act } from "@testing-library/react";
import { App } from "../src/App";
import { setFetcher, requestLog, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { navigate } from "../src/lib/router";
import { playEpisode, resetPlayerForTests, setPlayerSubject } from "../src/lib/player";
import { forgetToastSubject } from "../src/shell/Toast";
import { resetPinsForTests } from "../src/screens/podcasts/pin-actions";
import { createFake, type Who } from "../e2e/podcasts-fake.mjs";
import type { ShellData } from "../src/lib/shell-data";

let fake = createFake();
let who: Who = "alice";
const ids: Record<string, string> = {};
const SECONDS = [4, 5, 6, 3, 4, 5];
const A = () => fake.people.alice.sub, B = () => fake.people.bob.sub;

function seed() {
  fake = createFake();
  for (const k of Object.keys(ids)) delete ids[k];
  ids.epA1 = fake.seed.episode(A(), { title: "ALPHA private one", shared: false, seconds: 60 });
  ids.epA2 = fake.seed.episode(A(), { title: "ALPHA shared two", shared: true, seconds: 90 });
  ids.epB1 = fake.seed.episode(B(), { title: "BRAVO private", shared: false, seconds: 30 });
  ids.epB2 = fake.seed.episode(B(), { title: "BRAVO shared", shared: true, seconds: 40 });
  const lines = SECONDS.map((seconds, i) => ({ speaker: i % 2 ? "Jamie" : "Alex", text: `Line number ${i} of the script.`, seconds }));
  fake.seed.script(ids.epA1, { lines, segments: [{ title: "Intro", start_turn: 0 }, { title: "Power draw", start_turn: 3 }], refs: [] });
  fake.seed.script(ids.epB2, { lines, refs: [] });
}
// `hold(re)` parks the answers of the requests whose URL matches until released (a slow answer); `whoamiAnswer` overrides who-am-I
let held: { url: string; method: string; release: () => void }[] = [];
let holdRe: RegExp | null = null;
let whoamiMode: "normal" | "500" | "nobody" = "normal";
let listFail = false;
function stub() {
  setFetcher(async (u, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (u === "/workbench/workspace/whoami" && whoamiMode === "500") return new Response(JSON.stringify({ error: "WHOAMI-SERVER-TEXT" }), { status: 500 });
    if (u === "/workbench/workspace/whoami" && whoamiMode === "nobody") return new Response(JSON.stringify({}), { status: 200 });
    if (listFail && method === "GET" && /\/podcasts\/[^/]+\/pins$/.test(u)) return new Response(JSON.stringify({ error: "LIST-SERVER-TEXT" }), { status: 500 });
    const a = fake.handle(method, u, body, who);
    const make = () => new Response(JSON.stringify(a.body ?? {}), { status: a.status, headers: a.headers });
    if (holdRe && holdRe.test(method + " " + u)) return new Promise<Response>((res) => { held.push({ url: u, method, release: () => res(make()) }); });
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
let plays = 0, pauses = 0;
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
const page = () => document.body.innerHTML;
const posts = () => requestLog().filter((r) => r.method === "POST" && /\/pins$/.test(r.url));
const patches = () => requestLog().filter((r) => r.method === "PATCH");
const myPins = (sub = "u-alice") => [...fake.t.pins.values()].filter((p) => p.owner_sub === sub);
const pinRows = () => screen.queryAllByTestId("np-pin-row");
const pinAt = (sub: string, episode: string, position: number, note = "") => fake.seed.pin(sub, { episode_id: episode, position, note });
const miniPin = () => screen.getByTestId("mp-pin");

beforeEach(() => {
  cleanup(); seed(); who = "alice"; held = []; holdRe = null; whoamiMode = "normal"; listFail = false; stub(); resetPlayerForTests(); resetPinsForTests(); resetState(); forgetToastSubject(); clearRequestLog();
  window.localStorage.clear(); window.sessionStorage.clear(); document.documentElement.removeAttribute("data-theme");
  plays = pauses = 0;
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function () { plays++; return Promise.resolve(); });
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(function () { pauses++; });
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(function () { /* no media engine */ });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });


// ===== TESTER (wt-pod-pins-t1) cases: D1/D2-style guards where the state changes while whoami is in flight, Retry bursts, raw error text, count = icons
describe("guards (adopted from tester attempt 1): guards: the person changes while whoami is in flight", () => {
  it("T1 pin: page person changes (setPlayerSubject only, NO reset) while whoami is in flight and whoami still says alice -> nothing is sent", async () => {
    await mount();
    await playRow("ALPHA private one");
    tick(10);
    holdRe = /whoami/;
    fireEvent.click(miniPin());
    await waitFor(() => expect(held).toHaveLength(1));
    holdRe = null;
    act(() => setPlayerSubject("u-bob"));
    await act(async () => { held[0].release(); await new Promise((r) => setTimeout(r, 30)); });
    expect(posts()).toHaveLength(0);
    expect(screen.queryByTestId("toast")).toBeNull();
    expect(screen.queryByTestId("pin-problem")).toBeNull();
  });
  it("T2 pin: reset while whoami is in flight, whoami says alice -> nothing is sent, nothing is shown", async () => {
    await mount();
    await playRow("ALPHA private one");
    holdRe = /whoami/;
    fireEvent.click(miniPin());
    await waitFor(() => expect(held).toHaveLength(1));
    holdRe = null;
    act(() => resetState());
    await act(async () => { held[0].release(); await new Promise((r) => setTimeout(r, 30)); });
    expect(posts()).toHaveLength(0);
    expect(screen.queryByTestId("pin-problem")).toBeNull();
  });
  it("T3 pin: whoami in flight answers 500 AFTER the person changed (no reset) -> no 'unconfirmed' card for the next person", async () => {
    await mount();
    act(() => playEpisode(ids.epA2, "ALPHA shared two"));
    fire("loadedmetadata"); fire("play");
    whoamiMode = "500";
    holdRe = /whoami/;
    // the 500 branch returns before the hold, so hold by overriding fetcher instead
    holdRe = null;
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    const base = (await import("../src/lib/api"));
    base.setFetcher(async (u) => { if (u === "/workbench/workspace/whoami") { await gate; return new Response("{}", { status: 500 }); } return new Response("{}", { status: 200 }); });
    fireEvent.click(miniPin());
    act(() => setPlayerSubject("u-bob"));
    await act(async () => { release(); await new Promise((r) => setTimeout(r, 30)); });
    stub();
    who = "bob";
    act(() => playEpisode(ids.epA2, "ALPHA shared two"));
    fire("loadedmetadata"); fire("play");
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect(screen.queryByTestId("pin-problem")).toBeNull();
    expect(posts()).toHaveLength(0);
  });
  it("T4 note: page person changes (setPlayerSubject only, no reset, toast subject untouched) while whoami is in flight, whoami says alice -> no PATCH", async () => {
    await mount();
    await playRow("ALPHA private one");
    fireEvent.click(miniPin());
    const t = await screen.findByTestId("toast");
    fireEvent.click(within(t).getByRole("button", { name: "Add a note" }));
    fireEvent.change(within(t).getByLabelText("Note for this pin"), { target: { value: "alice note" } });
    holdRe = /whoami/;
    fireEvent.click(within(t).getByRole("button", { name: "Save note" }));
    await waitFor(() => expect(held).toHaveLength(1));
    holdRe = null;
    act(() => setPlayerSubject("u-bob"));
    await act(async () => { held[0].release(); await new Promise((r) => setTimeout(r, 30)); });
    expect(patches()).toHaveLength(0);
    expect(myPins()[0].note).toBe("");
  });
  it("T5 note: page person changes (setPlayerSubject only) while the PATCH is in flight -> 'Note saved.' is not shown", async () => {
    await mount();
    await playRow("ALPHA private one");
    fireEvent.click(miniPin());
    const t = await screen.findByTestId("toast");
    fireEvent.click(within(t).getByRole("button", { name: "Add a note" }));
    fireEvent.change(within(t).getByLabelText("Note for this pin"), { target: { value: "alice note" } });
    holdRe = /^PATCH /;
    fireEvent.click(within(t).getByRole("button", { name: "Save note" }));
    await waitFor(() => expect(held).toHaveLength(1));
    holdRe = null;
    act(() => setPlayerSubject("u-bob"));
    await act(async () => { held[0].release(); await new Promise((r) => setTimeout(r, 30)); });
    expect(screen.queryByTestId("pin-note-saved")).toBeNull();
  });
  it("T6 pin: the player switches episode while whoami is in flight -> the pin goes to the episode and moment of the TAP", async () => {
    await mount();
    await playRow("ALPHA private one");
    tick(20);
    holdRe = /whoami/;
    fireEvent.click(miniPin());
    await waitFor(() => expect(held).toHaveLength(1));
    holdRe = null;
    act(() => playEpisode(ids.epA2, "ALPHA shared two"));
    await act(async () => { held[0].release(); await new Promise((r) => setTimeout(r, 30)); });
    expect(posts()).toHaveLength(1);
    expect(posts()[0].url).toBe(`/workbench/contract/podcasts/${ids.epA1}/pins`);
    expect(myPins()[0]).toMatchObject({ episode_id: ids.epA1, position: 20 });
  });
});

describe("guards (adopted from tester attempt 1): Retry bursts and raw error text", () => {
  async function failing() {
    await mount();
    await playRow("ALPHA private one");
    tick(14);
    fake.state.failPinWrite = true;
    fireEvent.click(miniPin());
    return await screen.findByTestId("pin-problem");
  }
  it("T7 card Retry pressed three times in one task -> exactly one more POST, one pin", async () => {
    const card = await failing();
    fake.state.failPinWrite = false;
    const btn = within(card).getByRole("button", { name: "Retry" });
    act(() => { fireEvent.click(btn); fireEvent.click(btn); fireEvent.click(btn); });
    await waitFor(() => expect(myPins()).toHaveLength(1));
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(posts()).toHaveLength(2);
    expect(myPins()).toHaveLength(1);
  });
  it("T8 toast Retry double-clicked -> exactly one more POST", async () => {
    await failing();
    fake.state.failPinWrite = false;
    const btn = within(screen.getByTestId("toast")).getByRole("button", { name: "Retry" });
    act(() => { fireEvent.click(btn); fireEvent.click(btn); });
    await waitFor(() => expect(myPins()).toHaveLength(1));
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(posts()).toHaveLength(2);
  });
  it("T9 card Retry and toast Retry pressed in the same task -> one pin", async () => {
    const card = await failing();
    fake.state.failPinWrite = false;
    const a = within(card).getByRole("button", { name: "Retry" });
    const b = within(screen.getByTestId("toast")).getByRole("button", { name: "Retry" });
    act(() => { fireEvent.click(a); fireEvent.click(b); });
    await waitFor(() => expect(myPins().length).toBeGreaterThan(0)); // rw-app-gate-under-load: the thing happened (an event), then the wait proves nothing more follows
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(myPins()).toHaveLength(1);
    expect(posts()).toHaveLength(2);
  });
  for (const [status, body] of [[403, { error: "FORBIDDEN-SECRET-403" }], [502, { error: "UPSTREAM-SECRET-502", detail: "stack at x.ts:1" }], [503, "PLAIN-SECRET-503"]] as const) {
    it(`T10 a ${status} on the pin write with a hostile body: no body text, no e.message anywhere`, async () => {
      await mount();
      await playRow("ALPHA private one");
      const { setFetcher: sf } = await import("../src/lib/api");
      const prev = (u: string, init?: RequestInit) => { const method = (init?.method ?? "GET").toUpperCase(); const b = init?.body ? JSON.parse(String(init.body)) : undefined; const a = fake.handle(method, u, b, who); return new Response(JSON.stringify(a.body ?? {}), { status: a.status, headers: a.headers }); };
      sf(async (u, init) => { if ((init?.method ?? "GET").toUpperCase() === "POST" && /\/pins$/.test(u)) return new Response(typeof body === "string" ? body : JSON.stringify(body), { status }); return prev(u, init); });
      fireEvent.click(miniPin());
      const card = await screen.findByTestId("pin-problem");
      fireEvent.click(within(card).getByText("Show details"));
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
      expect(page()).not.toMatch(/SECRET|stack at|Forbidden|Bad Gateway|Service Unavailable|HTTP|Error:/);
      expect(within(card).queryByRole("button", { name: "Retry" })).toBeTruthy();
    });
  }
  it("T11 a 403/500 on the note PATCH with a hostile body: the app's sentence only, the typed text kept", async () => {
    await mount();
    await playRow("ALPHA private one");
    fireEvent.click(miniPin());
    const t = await screen.findByTestId("toast");
    const { setFetcher: sf } = await import("../src/lib/api");
    const prev = (u: string, init?: RequestInit) => { const method = (init?.method ?? "GET").toUpperCase(); const b = init?.body ? JSON.parse(String(init.body)) : undefined; const a = fake.handle(method, u, b, who); return new Response(JSON.stringify(a.body ?? {}), { status: a.status, headers: a.headers }); };
    sf(async (u, init) => { if ((init?.method ?? "GET").toUpperCase() === "PATCH") return new Response(JSON.stringify({ error: "PATCH-SECRET-403" }), { status: 403 }); return prev(u, init); });
    fireEvent.click(within(t).getByRole("button", { name: "Add a note" }));
    fireEvent.change(within(t).getByLabelText("Note for this pin"), { target: { value: "kept text" } });
    fireEvent.click(within(t).getByRole("button", { name: "Save note" }));
    const err = await within(screen.getByTestId("toast")).findByTestId("pin-note-error");
    expect(err.textContent).toBe("Could not save the note. Nothing was changed. Try again.");
    expect(page()).not.toMatch(/SECRET|403/);
    expect((within(screen.getByTestId("toast")).getByLabelText("Note for this pin") as HTMLInputElement).value).toBe("kept text");
  });
});

describe("guards (adopted from tester attempt 1): the Pinned tab count equals the row icons; privacy across people", () => {
  const sumIcons = () => screen.queryAllByTestId("pin-count").map((e) => Number(e.textContent!.trim())).reduce((a, b) => a + b, 0);
  const tabN = () => Number(screen.getByTestId("tab-pinned").textContent!.replace(/\D+/g, ""));
  it("T12 after a pin, after a reload (remount) and for the next person (remount as bob) the tab count equals the icon sum, and bob sees none of alice's", async () => {
    pinAt("u-alice", ids.epA2, 5, "ALICE-NOTE-ON-SHARED");
    pinAt("u-bob", ids.epA2, 7, "BOB-NOTE-ON-SHARED");
    pinAt("u-bob", ids.epB2, 2);
    const r = await mount();
    await waitFor(() => expect(tabN()).toBe(1));
    expect(sumIcons()).toBe(1);
    await playRow("ALPHA private one");
    tick(9);
    fireEvent.click(miniPin());
    await screen.findByTestId("toast");
    await waitFor(() => expect(tabN()).toBe(2));
    await waitFor(() => expect(sumIcons()).toBe(2));
    expect(page()).not.toContain("BOB-NOTE-ON-SHARED");
    r.unmount(); cleanup(); resetPlayerForTests(); resetPinsForTests(); resetState(); forgetToastSubject();
    await mount();
    await waitFor(() => expect(tabN()).toBe(2));
    expect(sumIcons()).toBe(2);
    cleanup(); resetPlayerForTests(); resetPinsForTests(); resetState(); forgetToastSubject();
    who = "bob";
    await mount("/podcasts", "u-bob");
    await waitFor(() => expect(tabN()).toBe(2));
    expect(sumIcons()).toBe(2);
    expect(page()).not.toContain("ALICE-NOTE-ON-SHARED");
    fireEvent.click(screen.getByTestId("tab-pinned"));
    await waitFor(() => expect(screen.getAllByTestId("pin-row")).toHaveLength(2));
    expect(page()).not.toContain("ALICE-NOTE-ON-SHARED");
    // bob plays alice's shared episode: the rail shows only his pin, markers only his
    act(() => playEpisode(ids.epA2, "ALPHA shared two"));
    fire("loadedmetadata"); fire("play");
    await goNow();
    await waitFor(() => expect(pinRows()).toHaveLength(1));
    expect(page()).not.toContain("ALICE-NOTE-ON-SHARED");
    expect(screen.queryAllByTestId("np-pin-marker")).toHaveLength(0); // epA2 has no script in this seed: no strip, no markers
  });
});

describe("guards (adopted from tester attempt 1): survivors: distinguishing inputs for T-M8, T-M11, T-M12", () => {
  it("T13 note: a reset lands in the SAME task as the whoami answer (before React unmounts the toast) -> no PATCH", async () => {
    await mount();
    await playRow("ALPHA private one");
    fireEvent.click(miniPin());
    const t = await screen.findByTestId("toast");
    fireEvent.click(within(t).getByRole("button", { name: "Add a note" }));
    fireEvent.change(within(t).getByLabelText("Note for this pin"), { target: { value: "alice note" } });
    holdRe = /whoami/;
    fireEvent.click(within(t).getByRole("button", { name: "Save note" }));
    await waitFor(() => expect(held).toHaveLength(1));
    holdRe = null;
    await act(async () => { resetState(); held[0].release(); await new Promise((r) => setTimeout(r, 30)); });
    expect(patches()).toHaveLength(0);
  });
  it("T14 note: the toast is closed (its X) while whoami is in flight -> no PATCH and no error after it is gone", async () => {
    await mount();
    await playRow("ALPHA private one");
    fireEvent.click(miniPin());
    const t = await screen.findByTestId("toast");
    fireEvent.click(within(t).getByRole("button", { name: "Add a note" }));
    fireEvent.change(within(t).getByLabelText("Note for this pin"), { target: { value: "alice note" } });
    holdRe = /whoami/;
    fireEvent.click(within(t).getByRole("button", { name: "Save note" }));
    await waitFor(() => expect(held).toHaveLength(1));
    holdRe = null;
    const x = t.querySelector(".toast-x") as HTMLElement;
    act(() => { fireEvent.click(x); });
    await waitFor(() => expect(screen.queryByTestId("toast")).toBeNull());
    await act(async () => { held[0].release(); await new Promise((r) => setTimeout(r, 30)); });
    expect(patches()).toHaveLength(0);
  });
  it("T15 list: alice's late pin list for a shared episode is not shown to bob who replays the SAME episode in the same batch", async () => {
    pinAt("u-alice", ids.epA2, 5, "ALICE-LATE-NOTE");
    await mount();
    act(() => playEpisode(ids.epA2, "ALPHA shared two"));
    fire("loadedmetadata"); fire("play");
    holdRe = /^GET .*\/pins$/;
    await goNow();
    await waitFor(() => expect(held).toHaveLength(1));
    holdRe = null;
    who = "bob";
    act(() => { setPlayerSubject("u-bob"); playEpisode(ids.epA2, "ALPHA shared two"); });
    await act(async () => { held[0].release(); await new Promise((r) => setTimeout(r, 30)); });
    expect(page()).not.toContain("ALICE-LATE-NOTE");
  });
});

describe("guards (tester attempt 2): out-of-order re-reads of the pin list within ONE player session (T-M12)", () => {
  it("T16 a re-read after a new pin (same session) answers first; the OLDER read answering last must not overwrite the list", async () => {
    pinAt("u-alice", ids.epA1, 5, "OLD-ONE");
    await mount();
    await playRow("ALPHA private one");
    holdRe = /^GET .*\/podcasts\/[^/]+\/pins$/;
    await goNow();
    await waitFor(() => expect(held).toHaveLength(1)); // R1: the list before the pin (1 pin), answer computed now
    tick(20);
    fireEvent.click(screen.getByTestId("np-pin")); // POST passes; version++ -> R2
    await waitFor(() => expect(held).toHaveLength(2));
    holdRe = null;
    await act(async () => { held[1].release(); await new Promise((r) => setTimeout(r, 30)); }); // R2 (2 pins) first
    await waitFor(() => expect(pinRows()).toHaveLength(2));
    await act(async () => { held[0].release(); await new Promise((r) => setTimeout(r, 30)); }); // R1 (1 pin) late
    expect(pinRows()).toHaveLength(2);
  });
  it("T17 same input, seen on the markers and the head count: an older read answering last in the same session must not shrink them", async () => {
    pinAt("u-alice", ids.epA1, 5, "ONE");
    await mount();
    await playRow("ALPHA private one");
    holdRe = /^GET .*\/podcasts\/[^/]+\/pins$/;
    await goNow();
    await waitFor(() => expect(held).toHaveLength(1));
    tick(30);
    fireEvent.click(screen.getByTestId("np-pin"));
    await waitFor(() => expect(held).toHaveLength(2));
    holdRe = null;
    await act(async () => { held[1].release(); await new Promise((r) => setTimeout(r, 30)); });
    await waitFor(() => expect(pinRows()).toHaveLength(2));
    const markersBefore = screen.queryAllByTestId("np-pin-marker").length;
    await act(async () => { held[0].release(); await new Promise((r) => setTimeout(r, 30)); });
    expect(screen.queryAllByTestId("np-pin-marker").length).toBe(markersBefore);
    expect(screen.getByTestId("np-pins-head").textContent).toContain("· 2");
  });
  it("T18 a note save re-reads the list (third read): the two older reads answering last must not bring the note back to empty", async () => {
    pinAt("u-alice", ids.epA1, 5, "ONE");
    await mount();
    await playRow("ALPHA private one");
    holdRe = /^GET .*\/podcasts\/[^/]+\/pins$/;
    await goNow();
    await waitFor(() => expect(held).toHaveLength(1)); // R1 (1 pin)
    tick(25);
    fireEvent.click(screen.getByTestId("np-pin")); // POST passes -> R2
    await waitFor(() => expect(held).toHaveLength(2));
    const toast = await screen.findByTestId("toast");
    fireEvent.click(within(toast).getByRole("button", { name: "Add a note" }));
    fireEvent.change(within(toast).getByLabelText("Note for this pin"), { target: { value: "NEWEST-NOTE" } });
    fireEvent.click(within(toast).getByRole("button", { name: "Save note" })); // PATCH passes -> R3
    await waitFor(() => expect(held).toHaveLength(3));
    holdRe = null;
    await act(async () => { held[2].release(); await new Promise((r) => setTimeout(r, 30)); });
    await waitFor(() => expect(page()).toContain("NEWEST-NOTE"));
    await act(async () => { held[1].release(); held[0].release(); await new Promise((r) => setTimeout(r, 30)); });
    expect(page()).toContain("NEWEST-NOTE");
    expect(pinRows()).toHaveLength(2);
  });
  it("T19 Retry on a failed list, then a pin: the Retry's older read answering last must not overwrite the newer list", async () => {
    pinAt("u-alice", ids.epA1, 5, "ONE");
    listFail = true;
    await mount();
    await playRow("ALPHA private one");
    await goNow();
    await screen.findByTestId("np-pins-failed");
    listFail = false;
    holdRe = /^GET .*\/podcasts\/[^/]+\/pins$/;
    fireEvent.click(within(screen.getByTestId("np-pins-failed")).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(held).toHaveLength(1)); // the Retry's read (1 pin)
    tick(35);
    fireEvent.click(screen.getByTestId("np-pin")); // -> a newer read
    await waitFor(() => expect(held).toHaveLength(2));
    holdRe = null;
    await act(async () => { held[1].release(); await new Promise((r) => setTimeout(r, 30)); });
    await waitFor(() => expect(pinRows()).toHaveLength(2));
    await act(async () => { held[0].release(); await new Promise((r) => setTimeout(r, 30)); });
    expect(pinRows()).toHaveLength(2);
  });
});

describe("guards (tester attempt 3): the Listen view's pin list (useList) re-read on a pin, an older slow read answering last (T20)", () => {
  it("T20 the first /podcast-pins read is slow; a pin from the mini player re-reads it; the OLDER read answering last must not take the new pin out of the Pinned tab", async () => {
    holdRe = /^GET \/workbench\/contract\/podcast-pins/;
    await mount();
    await waitFor(() => expect(held.length).toBeGreaterThanOrEqual(1)); // R1: 0 pins, answer computed now
    await playRow("ALPHA private one");
    tick(12);
    fireEvent.click(miniPin()); // POST, then pinsChanged -> reloadPins -> R2
    await screen.findByTestId("toast");
    await waitFor(() => expect(held.length).toBeGreaterThanOrEqual(2));
    holdRe = null;
    await act(async () => { held[held.length - 1].release(); await new Promise((r) => setTimeout(r, 30)); }); // R2 (1 pin) first
    await waitFor(() => expect(screen.getByTestId("tab-pinned").textContent).toBe("Pinned 1"));
    await act(async () => { for (const h of held.slice(0, -1)) h.release(); await new Promise((r) => setTimeout(r, 30)); }); // R1 (0 pins) late
    expect(myPins()).toHaveLength(1);
    expect(screen.getByTestId("tab-pinned").textContent).toBe("Pinned 1");
  });
});
