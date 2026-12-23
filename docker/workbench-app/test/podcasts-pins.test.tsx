// rwr-pod-pins-ui: "Pin this moment" (the rail's big button and the mini player's Pin; a toast "Pinned at 12:40" with "Add a note"), pin markers on the
// chapter strip, the per-episode pin list (one control per pin: "Play 12:40", "Pause" while that moment plays, the active row tinted), the Pinned tab
// (pin rows that Play at their moment; the tab's count is the row icons' sum), the R4 card for a failed pin, and the guards on every write that follows an
// await (the pin, the note): the click's state epoch AND the signed-in person are checked again before each write - with and without the shell's reset.
// The back end is e2e/podcasts-fake.mjs (the module the headless-Chromium lab serves; test/podcasts-drift.test.ts holds it to the server source): a pin is
// the pinner's alone, also on a shared episode (two identities).
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within, act } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { App } from "../src/App";
import { setFetcher, requestLog, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { navigate } from "../src/lib/router";
import { getPlayer, playEpisode, resetPlayerForTests, setPlayerSubject } from "../src/lib/player";
import { forgetToastSubject, setToastSubject } from "../src/shell/Toast";
import { pinThisMoment, resetPinsForTests } from "../src/screens/podcasts/pin-actions";
import { activePinId, PIN_WINDOW_S } from "../src/screens/podcasts/pins-data";
import { UNCONFIRMED } from "../src/screens/podcasts/podcasts-data";
import { createFake, PAST_END_MESSAGE, TOO_MANY_MESSAGE, type Who } from "../e2e/podcasts-fake.mjs";
import type { ShellData } from "../src/lib/shell-data";

let fake = createFake();
let who: Who = "alice";
const ids: Record<string, string> = {};
const HOSTILE = "<img src=x onerror=alert(1)>HOSTILE-NOTE-3c3c";
const SECONDS = [4, 5, 6, 3, 4, 5];
const startOf = (i: number) => Math.round((SECONDS.slice(0, i).reduce((a, b) => a + b, 0) + i * 0.35) * 1000) / 1000;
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
function stub() {
  setFetcher(async (u, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (u === "/workbench/workspace/whoami" && whoamiMode === "500") return new Response(JSON.stringify({ error: "WHOAMI-SERVER-TEXT" }), { status: 500 });
    if (u === "/workbench/workspace/whoami" && whoamiMode === "nobody") return new Response(JSON.stringify({}), { status: 200 });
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
const loaded = async () => { await waitFor(() => expect(screen.getAllByTestId("np-line").length).toBeGreaterThan(0)); };
const page = () => document.body.innerHTML;
const posts = () => requestLog().filter((r) => r.method === "POST" && /\/pins$/.test(r.url));
const patches = () => requestLog().filter((r) => r.method === "PATCH");
const myPins = (sub = "u-alice") => [...fake.t.pins.values()].filter((p) => p.owner_sub === sub);
const pinRows = () => screen.queryAllByTestId("np-pin-row");
const pinAt = (sub: string, episode: string, position: number, note = "") => fake.seed.pin(sub, { episode_id: episode, position, note });
const miniPin = () => screen.getByTestId("mp-pin");

beforeEach(() => {
  cleanup(); seed(); who = "alice"; held = []; holdRe = null; whoamiMode = "normal"; stub(); resetPlayerForTests(); resetPinsForTests(); resetState(); forgetToastSubject(); clearRequestLog();
  window.localStorage.clear(); window.sessionStorage.clear(); document.documentElement.removeAttribute("data-theme");
  plays = pauses = 0;
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function () { plays++; return Promise.resolve(); });
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(function () { pauses++; });
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(function () { /* no media engine */ });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("Pin on the mini player", () => {
  it("is there while an episode is loaded and not before; it is named for a screen reader", async () => {
    await mount();
    expect(screen.queryByTestId("mp-pin")).toBeNull();
    await playRow("ALPHA private one");
    expect(miniPin().getAttribute("aria-label")).toBe("Pin this moment");
    expect(miniPin().textContent).toBe("Pin");
  });
  it("one tap pins the moment the player is at: one POST of that position, a toast 'Pinned at 0:15' with 'Add a note', and the pin is the caller's", async () => {
    await mount();
    await playRow("ALPHA private one");
    tick(15.2344);
    fireEvent.click(miniPin());
    const t = await screen.findByTestId("toast");
    expect(t.textContent).toContain("Pinned at 0:15");
    expect(within(t).getByRole("button", { name: "Add a note" })).toBeTruthy();
    expect(posts()).toHaveLength(1);
    expect(posts()[0].url).toBe(`/workbench/contract/podcasts/${ids.epA1}/pins`);
    expect(myPins()).toHaveLength(1);
    expect(myPins()[0]).toMatchObject({ episode_id: ids.epA1, position: 15.234, note: "" });
    expect(myPins("u-bob")).toHaveLength(0);
  });
  it("it pins the moment of the TAP, not of the answer; and a burst of taps is one pin", async () => {
    await mount();
    await playRow("ALPHA private one");
    holdRe = /^POST .*\/pins$/;
    tick(20);
    fireEvent.click(miniPin()); fireEvent.click(miniPin()); fireEvent.click(miniPin());
    await waitFor(() => expect(held).toHaveLength(1));
    tick(33);
    holdRe = null;
    await act(async () => { held[0].release(); await Promise.resolve(); });
    await screen.findByTestId("toast");
    expect(posts()).toHaveLength(1);
    expect(myPins()[0].position).toBe(20);
  });
  it("the module itself lets one pin through at a time (not only the disabled button): three calls in one tick are one write", async () => {
    await mount();
    await playRow("ALPHA private one");
    tick(11);
    const toast = vi.fn();
    await act(async () => { void pinThisMoment("u-alice", toast); void pinThisMoment("u-alice", toast); void pinThisMoment("u-alice", toast); await new Promise((r) => setTimeout(r, 50)); });
    await waitFor(() => expect(posts().length).toBeGreaterThan(0)); // rw-app-gate-under-load: wait for the event itself
    expect(posts()).toHaveLength(1);
    expect(toast).toHaveBeenCalledTimes(1);
  });
  it("works from another screen too (the player goes on there): the toast shows, and the pin is counted when the person comes back", async () => {
    await mount();
    await playRow("ALPHA private one");
    act(() => navigate("/what-moved-where"));
    await waitFor(() => expect(screen.queryByTestId("podcasts")).toBeNull());
    tick(7);
    fireEvent.click(miniPin());
    expect((await screen.findByTestId("toast")).textContent).toContain("Pinned at 0:07");
    act(() => navigate("/podcasts"));
    await waitFor(() => expect(screen.getByTestId("tab-pinned").textContent).toBe("Pinned 1"));
  });
  it("the toast names no episode, and nothing private is kept in the browser or put in the page title", async () => {
    await mount();
    const t0 = document.title;
    await playRow("ALPHA private one");
    tick(9);
    fireEvent.click(miniPin());
    const t = await screen.findByTestId("toast");
    expect(t.textContent).not.toMatch(/ALPHA|private/);
    expect(document.title).toBe(t0);
    expect(Object.keys(window.localStorage).filter((k) => k !== "workbench.theme")).toEqual([]);
    expect(window.sessionStorage.length).toBe(0);
    expect(document.cookie).toBe("");
  });
});

describe("the note, from the toast", () => {
  it("'Add a note' opens a field (at most 500 characters); Save writes it to that pin (PATCH {note}); the toast says it is saved; the pin shows its note", async () => {
    await mount();
    await playRow("ALPHA private one");
    await goNow(); await loaded();
    tick(12);
    fireEvent.click(screen.getByTestId("np-pin"));
    const t = await screen.findByTestId("toast");
    fireEvent.click(within(t).getByRole("button", { name: "Add a note" }));
    const input = within(t).getByLabelText("Note for this pin") as HTMLInputElement;
    expect(input.maxLength).toBe(500);
    expect((within(t).getByRole("button", { name: "Save note" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(input, { target: { value: "  check this against the report  " } });
    fireEvent.click(within(t).getByRole("button", { name: "Save note" }));
    await waitFor(() => expect(within(screen.getByTestId("toast")).getByTestId("pin-note-saved")).toBeTruthy());
    expect(patches()).toHaveLength(1);
    expect(patches()[0].url).toBe(`/workbench/contract/podcast-pins/${myPins()[0].id}`);
    expect(myPins()[0].note).toBe("check this against the report");
    await waitFor(() => expect(within(pinRows()[0]).getByTestId("np-pin-note").textContent).toBe("Note: check this against the report"));
  });
  it("Enter saves too; a note carrying markup is shown as text and nothing else", async () => {
    await mount();
    await playRow("ALPHA private one");
    await goNow(); await loaded();
    fireEvent.click(screen.getByTestId("np-pin"));
    const t = await screen.findByTestId("toast");
    fireEvent.click(within(t).getByRole("button", { name: "Add a note" }));
    const input = within(t).getByLabelText("Note for this pin");
    fireEvent.change(input, { target: { value: HOSTILE } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(patches()).toHaveLength(1));
    await waitFor(() => expect(within(pinRows()[0]).getByTestId("np-pin-note").textContent).toBe("Note: " + HOSTILE));
    expect(document.querySelector("img")).toBeNull();
  });
  it("a failed save says so in the app's own words, keeps what was typed, and Save again works once the server does", async () => {
    await mount();
    await playRow("ALPHA private one");
    fireEvent.click(miniPin());
    const t = await screen.findByTestId("toast");
    fireEvent.click(within(t).getByRole("button", { name: "Add a note" }));
    fireEvent.change(within(t).getByLabelText("Note for this pin"), { target: { value: "my note" } });
    fake.state.failPinWrite = true;
    fireEvent.click(within(t).getByRole("button", { name: "Save note" }));
    const err = await within(screen.getByTestId("toast")).findByRole("alert");
    expect(err.textContent).toBe("Could not save the note. Nothing was changed. Try again.");
    expect(screen.getByTestId("toast").textContent).not.toMatch(/internal|500/);
    expect((within(screen.getByTestId("toast")).getByLabelText("Note for this pin") as HTMLInputElement).value).toBe("my note");
    fake.state.failPinWrite = false;
    fireEvent.click(within(screen.getByTestId("toast")).getByRole("button", { name: "Save note" }));
    await waitFor(() => expect(within(screen.getByTestId("toast")).getByTestId("pin-note-saved")).toBeTruthy());
    expect(myPins()[0].note).toBe("my note");
  });
  it("guards: the person who is signed in changed before Save (whoami says someone else) -> nothing is sent", async () => {
    await mount();
    await playRow("ALPHA private one");
    fireEvent.click(miniPin());
    const t = await screen.findByTestId("toast");
    fireEvent.click(within(t).getByRole("button", { name: "Add a note" }));
    fireEvent.change(within(t).getByLabelText("Note for this pin"), { target: { value: "alice's note" } });
    who = "bob";
    fireEvent.click(within(t).getByRole("button", { name: "Save note" }));
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect(patches()).toHaveLength(0);
    expect(myPins()[0].note).toBe("");
  });
  it("guards: the state was reset (a sign-out, a person change) between the tap and the write -> nothing is sent", async () => {
    await mount();
    await playRow("ALPHA private one");
    fireEvent.click(miniPin());
    const t = await screen.findByTestId("toast");
    fireEvent.click(within(t).getByRole("button", { name: "Add a note" }));
    fireEvent.change(within(t).getByLabelText("Note for this pin"), { target: { value: "x" } });
    holdRe = /whoami/;
    fireEvent.click(within(t).getByRole("button", { name: "Save note" }));
    await waitFor(() => expect(held).toHaveLength(1));
    holdRe = null;
    act(() => resetState());
    await act(async () => { held[0].release(); await new Promise((r) => setTimeout(r, 30)); });
    expect(patches()).toHaveLength(0);
  });
  it("guards: a failed who-is-signed-in check writes nothing and says so", async () => {
    await mount();
    await playRow("ALPHA private one");
    fireEvent.click(miniPin());
    const t = await screen.findByTestId("toast");
    fireEvent.click(within(t).getByRole("button", { name: "Add a note" }));
    fireEvent.change(within(t).getByLabelText("Note for this pin"), { target: { value: "x" } });
    whoamiMode = "500";
    fireEvent.click(within(t).getByRole("button", { name: "Save note" }));
    expect((await within(screen.getByTestId("toast")).findByRole("alert")).textContent).toBe(UNCONFIRMED);
    expect(patches()).toHaveLength(0);
    expect(page()).not.toContain("WHOAMI-SERVER-TEXT");
  });
});

describe("Now playing: Pin this moment, the markers and the pins of this episode", () => {
  it("the big button pins the moment; the list shows 'Play 0:12' with no note; the strip has a marker at that place", async () => {
    await mount();
    await playRow("ALPHA private one");
    await goNow(); await loaded();
    expect(screen.getByTestId("np-pins-empty").textContent).toBe("No pins here yet.");
    tick(12); fire("pause"); // paused at 0:12: the moment is not "playing"
    fireEvent.click(screen.getByTestId("np-pin"));
    await waitFor(() => expect(pinRows()).toHaveLength(1));
    expect(within(pinRows()[0]).getByRole("button").textContent).toBe("Play 0:12");
    expect(within(pinRows()[0]).getByTestId("np-pin-note").textContent).toBe("no note");
    expect(screen.getByTestId("np-pins-head").textContent).toBe("Pins in this episode · 1");
    const m = screen.getAllByTestId("np-pin-marker");
    expect(m).toHaveLength(1);
    expect(m[0].getAttribute("title")).toBe("Pin at 0:12");
    expect(m[0].getAttribute("style")).toMatch(/left: 20%/); // 12 s of 60 s
    expect(screen.queryByTestId("np-pins-empty")).toBeNull();
    expect(screen.getByTestId("np-pin").textContent).toBe("Pin this moment");
  });
  it("each row tells what was being said (chapter and the start of the line at that moment), as text", async () => {
    pinAt("u-alice", ids.epA1, startOf(4) + 1, "");
    await mount();
    await playRow("ALPHA private one");
    await goNow(); await loaded();
    await waitFor(() => expect(pinRows()).toHaveLength(1));
    expect(within(pinRows()[0]).getByTestId("np-pin-said").textContent).toBe("Power draw: Line number 4 of the script.");
  });
  it("one control per pin and no 'More' overflow: a row has exactly one button", async () => {
    pinAt("u-alice", ids.epA1, 5, "a note"); pinAt("u-alice", ids.epA1, 30);
    await mount();
    await playRow("ALPHA private one");
    await goNow(); await loaded();
    await waitFor(() => expect(pinRows()).toHaveLength(2));
    for (const r of pinRows()) { expect(within(r).getAllByRole("button")).toHaveLength(1); expect(r.textContent).not.toMatch(/more|…\s*$|delete|remove/i); }
  });
  it("Play jumps to the moment and plays; the control reads 'Pause' and the row is tinted while that moment plays; Pause pauses", async () => {
    pinAt("u-alice", ids.epA1, 40, "later"); pinAt("u-alice", ids.epA1, 12);
    await mount();
    await playRow("ALPHA private one");
    await goNow(); await loaded();
    await waitFor(() => expect(pinRows()).toHaveLength(2));
    expect(pinRows().map((r) => within(r).getByRole("button").textContent)).toEqual(["Play 0:12", "Play 0:40"]); // by moment
    expect(pinRows().every((r) => !r.classList.contains("on"))).toBe(true);
    fireEvent.click(within(pinRows()[1]).getByRole("button"));
    expect(audioEl().currentTime).toBe(40);
    fire("play");
    await waitFor(() => expect(within(pinRows()[1]).getByRole("button").textContent).toBe("Pause"));
    expect(pinRows()[1].classList.contains("on")).toBe(true);
    expect(within(pinRows()[0]).getByRole("button").textContent).toBe("Play 0:12");
    expect(pinRows()[0].classList.contains("on")).toBe(false);
    pauses = 0;
    fireEvent.click(within(pinRows()[1]).getByRole("button"));
    expect(pauses).toBe(1);
    fire("pause");
    await waitFor(() => expect(within(pinRows()[1]).getByRole("button").textContent).toBe("Play 0:40"));
    // the playhead moves past the moment: it no longer 'plays that moment'
    fire("play"); tick(40 + PIN_WINDOW_S + 1);
    await waitFor(() => expect(within(pinRows()[1]).getByRole("button").textContent).toBe("Play 0:40"));
  });
  it("two pins close together: only the later one that has begun is 'playing'", () => {
    const P = (id: string, position: number) => ({ id, episodeId: "e", episodeTitle: "", episodeSeconds: 60, position, note: "", createdAt: "" });
    const pins = [P("a", 10), P("b", 14)];
    const pl = (time: number, status: "playing" | "paused" = "playing", id: string | null = "e") => ({ id, title: "t", status, time, duration: 60, code: null });
    expect(activePinId(pins, "e", pl(10))).toBe("a");
    expect(activePinId(pins, "e", pl(13.8))).toBe("a");
    expect(activePinId(pins, "e", pl(14))).toBe("b");
    expect(activePinId(pins, "e", pl(14 + PIN_WINDOW_S))).toBeNull();
    expect(activePinId(pins, "e", pl(9))).toBeNull();
    expect(activePinId(pins, "e", pl(12, "paused"))).toBeNull();
    expect(activePinId(pins, "e", pl(12, "playing", "other"))).toBeNull();
  });
  it("pin, then reload: the pin is there with its note (read back from the server, not from this page)", async () => {
    await mount();
    await playRow("ALPHA private one");
    await goNow(); await loaded();
    tick(21);
    fireEvent.click(screen.getByTestId("np-pin"));
    const t = await screen.findByTestId("toast");
    fireEvent.click(within(t).getByRole("button", { name: "Add a note" }));
    fireEvent.change(within(t).getByLabelText("Note for this pin"), { target: { value: "kept across a reload" } });
    fireEvent.click(within(t).getByRole("button", { name: "Save note" }));
    await waitFor(() => expect(myPins()[0].note).toBe("kept across a reload"));
    cleanup(); resetPlayerForTests(); resetPinsForTests(); resetState(); forgetToastSubject();
    await mount();
    await playRow("ALPHA private one");
    await goNow(); await loaded();
    await waitFor(() => expect(pinRows()).toHaveLength(1));
    expect(within(pinRows()[0]).getByRole("button").textContent).toBe("Play 0:21");
    expect(within(pinRows()[0]).getByTestId("np-pin-note").textContent).toBe("Note: kept across a reload");
    fireEvent.click(within(pinRows()[0]).getByRole("button"));
    expect(audioEl().currentTime).toBe(21);
  });
  it("the list holds only the person's OWN pins: bob's pin on alice's shared episode is bob's alone (two identities)", async () => {
    pinAt("u-bob", ids.epA2, 5, "BRAVO-PIN-NOTE-private"); pinAt("u-alice", ids.epA2, 9, "my own");
    await mount();
    act(() => playEpisode(ids.epA2, "ALPHA shared two"));
    await goNow();
    await waitFor(() => expect(pinRows()).toHaveLength(1));
    expect(pinRows()[0].textContent).toContain("my own");
    expect(page()).not.toContain("BRAVO-PIN-NOTE");
    expect(screen.getByTestId("np-pins-head").textContent).toBe("Pins in this episode · 1");
  });
  it("an episode no longer openable gives no list and says nothing of whose it is", async () => {
    await mount();
    act(() => playEpisode(ids.epB1, "A title"));
    await goNow();
    expect(await screen.findByTestId("np-pins-failed")).toBeTruthy();
    expect(screen.getByTestId("np-pins-failed").textContent).not.toMatch(/Bob|u-bob|BRAVO|private|shared|not yours/i);
  });
  it("a failed read of the list is the R4 card with Retry", async () => {
    pinAt("u-alice", ids.epA1, 5);
    holdRe = null;
    const real = fake.handle;
    let failNext = true;
    setFetcher(async (u, init) => {
      const method = (init?.method ?? "GET").toUpperCase();
      if (failNext && method === "GET" && /\/pins$/.test(u)) return new Response(JSON.stringify({ error: "PINS-SERVER-TEXT" }), { status: 500 });
      const a = real(method, u, init?.body ? JSON.parse(String(init.body)) : undefined, who);
      return new Response(JSON.stringify(a.body ?? {}), { status: a.status, headers: a.headers });
    });
    await mount();
    await playRow("ALPHA private one");
    await goNow();
    const card = await screen.findByTestId("np-pins-failed");
    expect(within(card).getByTestId("fc-what").textContent).toMatch(/pins for this episode could not be loaded/);
    expect(card.textContent).not.toContain("PINS-SERVER-TEXT");
    failNext = false;
    fireEvent.click(within(card).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(pinRows()).toHaveLength(1));
  });
});

describe("the Pinned tab", () => {
  it("a pin row Plays at its moment and opens Now playing there; back on the list it reads 'Pause' (tinted) while that moment plays; the tab's count is the row icons' sum", async () => {
    pinAt("u-alice", ids.epA1, 12, "n1"); pinAt("u-alice", ids.epA1, 30); pinAt("u-alice", ids.epA2, 5);
    pinAt("u-bob", ids.epA2, 7, "BRAVO-PIN-NOTE"); pinAt("u-bob", ids.epB1, 8);
    await mount();
    await waitFor(() => expect(screen.getByTestId("tab-pinned").textContent).toBe("Pinned 3"));
    // row icons across the episodes: 2 + 1 (the others' pins are not hers)
    const icons = screen.getAllByTestId("pin-count").map((e) => Number(e.textContent!.trim()));
    expect(icons.reduce((a, b) => a + b, 0)).toBe(3);
    fireEvent.click(screen.getByTestId("tab-pinned"));
    await waitFor(() => expect(screen.getAllByTestId("pin-row")).toHaveLength(3));
    expect(screen.queryAllByTestId("episode")).toHaveLength(0);
    const row = screen.getAllByTestId("pin-row").find((r) => r.textContent!.includes("0:30"))!;
    expect(row.textContent).toContain("Play opens Now playing at this moment.");
    fireEvent.click(within(row).getByTestId("pin-play"));
    expect(audioEl().getAttribute("src")).toBe(`/workbench/contract/podcasts/${ids.epA1}/audio`);
    fire("loadedmetadata");
    expect(audioEl().currentTime).toBe(30);
    fire("play");
    await waitFor(() => expect(window.location.search).toBe("?view=now")); // it opens Now playing at that moment
    await waitFor(() => expect(screen.getByTestId("now")).toBeTruthy());
    await loaded();
    await waitFor(() => expect(within(pinRows()[1]).getByRole("button").textContent).toBe("Pause")); // the same pin, in the rail
    act(() => navigate("/podcasts")); // back to the list: the tab the person chose is still the Pinned tab
    await waitFor(() => expect(screen.getAllByTestId("pin-row")).toHaveLength(3));
    await waitFor(() => expect(within(screen.getAllByTestId("pin-row").find((r) => r.textContent!.includes("ALPHA private one") && r.textContent!.includes("0:30"))!).getByTestId("pin-play").textContent).toBe("Pause"));
    const on = screen.getAllByTestId("pin-row").filter((r) => r.classList.contains("on"));
    expect(on).toHaveLength(1);
    expect(page()).not.toContain("BRAVO-PIN-NOTE");
    pauses = 0;
    fireEvent.click(within(on[0]).getByTestId("pin-play")); // pausing from the row
    expect(pauses).toBe(1);
    expect(window.location.search).toBe("");
  });
  it("the Pinned tab lists only episodes with pins: an episode unshared by its owner takes the other person's pins out at once", async () => {
    pinAt("u-alice", ids.epB2, 3, "on bob's shared one");
    await mount();
    await waitFor(() => expect(screen.getByTestId("tab-pinned").textContent).toBe("Pinned 1"));
    fake.hook("unshare-all");
    act(() => navigate("/podcasts?x=1"));
    await waitFor(() => expect(screen.getByTestId("tab-pinned").textContent).toBe("Pinned 0"));
    expect(screen.queryAllByTestId("pin-count")).toHaveLength(0);
  });
});

describe("R4: a failed pin is the card with Retry (and says what happened and what happens next)", () => {
  async function pinFailing() {
    await mount();
    await playRow("ALPHA private one");
    tick(14);
    fake.state.failPinWrite = true;
    fireEvent.click(miniPin());
    return await screen.findByTestId("pin-problem");
  }
  it("a server failure: the card in the Listen player card, a toast with Retry, no server word; Retry pins it ONCE when the server is back", async () => {
    const card = await pinFailing();
    expect(within(card).getByTestId("fc-what").textContent).toMatch(/Could not pin this moment/);
    expect(card.getAttribute("data-fixable")).toBe("no");
    expect(within(card).getByTestId("fc-next").textContent).toMatch(/Retry asks again/);
    expect(card.textContent).toMatch(/Show details/);
    expect(page()).not.toMatch(/internal|WHOAMI|500/);
    expect(screen.getByTestId("toast").textContent).toContain("Could not pin this moment");
    expect(myPins()).toHaveLength(0);
    fake.state.failPinWrite = false;
    tick(40); // the playhead moves on: the retry pins the moment of the tap
    fireEvent.click(within(card).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(myPins()).toHaveLength(1));
    expect(myPins()[0].position).toBe(14);
    await waitFor(() => expect(screen.queryByTestId("pin-problem")).toBeNull());
    expect(posts()).toHaveLength(2);
  });
  it("the same card shows on Now playing, in the rail, and Retry there works", async () => {
    await mount();
    await playRow("ALPHA private one");
    await goNow(); await loaded();
    tick(8);
    fake.state.failPinWrite = true;
    fireEvent.click(screen.getByTestId("np-pin"));
    const card = await screen.findByTestId("pin-problem");
    expect(screen.getByTestId("np-rail").contains(card)).toBe(true);
    fake.state.failPinWrite = false;
    fireEvent.click(within(card).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(pinRows()).toHaveLength(1));
    expect(screen.queryByTestId("pin-problem")).toBeNull();
  });
  it("the toast's own Retry pins it too", async () => {
    await pinFailing();
    fake.state.failPinWrite = false;
    fireEvent.click(within(screen.getByTestId("toast")).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(myPins()).toHaveLength(1));
  });
  it("a moment past the end of the episode: the app's sentence (equal to the server's), no Retry (it would fail the same way)", async () => {
    await mount();
    await playRow("ALPHA private one"); // 60 s
    tick(75);
    fireEvent.click(miniPin());
    const card = await screen.findByTestId("pin-problem");
    expect(within(card).getByTestId("fc-what").textContent).toContain("That moment is after the end of this episode.");
    expect(PAST_END_MESSAGE).toBe("That moment is after the end of this episode.");
    expect(within(card).queryByRole("button", { name: "Retry" })).toBeNull();
    expect(myPins()).toHaveLength(0);
  });
  it("rwr-list-reload-r2 fix 2: stored 60 s, decoded audio 60.4 s, pin at 60.3 -> the server's 400 is the past-end sentence with NO Retry (the length is the stored one, not the audio's)", async () => {
    await mount();
    await playRow("ALPHA private one"); // stored 60 s
    media(60.4);
    fire("durationchange");
    tick(60.3); // inside the decoded audio, past the stored length
    fireEvent.click(miniPin());
    const card = await screen.findByTestId("pin-problem");
    expect(within(card).getByTestId("fc-what").textContent).toContain("That moment is after the end of this episode.");
    expect(within(card).queryByRole("button", { name: "Retry" })).toBeNull();
    expect(myPins()).toHaveLength(0);
  });
  it("rwr-list-reload-r2: a 400 that is NOT past the end shows the generic 'Could not pin' sentence, with Retry, and never the past-end one", async () => {
    await mount();
    await playRow("ALPHA private one"); // 60 s
    tick(20); // well inside the episode
    const real = fake.handle;
    setFetcher(async (u, init) => {
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "POST" && /\/pins$/.test(u)) return new Response(JSON.stringify({ error: "BAD-BODY-SERVER-TEXT" }), { status: 400 });
      const a = real(method, u, init?.body ? JSON.parse(String(init.body)) : undefined, who);
      return new Response(JSON.stringify(a.body ?? {}), { status: a.status, headers: a.headers });
    });
    fireEvent.click(miniPin());
    const card = await screen.findByTestId("pin-problem");
    expect(within(card).getByTestId("fc-what").textContent).toContain("Could not pin this moment.");
    expect(card.textContent).not.toContain("after the end of this episode");
    expect(card.textContent).not.toContain("BAD-BODY-SERVER-TEXT");
    expect(within(card).queryByRole("button", { name: "Retry" })).not.toBeNull();
  });
  it("as many pins as one person can keep (409): the app's sentence, no Retry", async () => {
    await mount();
    await playRow("ALPHA private one");
    for (let i = 0; i < 500; i++) fake.seed.pin("u-alice", { episode_id: ids.epA1, position: 1, note: "" });
    fireEvent.click(miniPin());
    const card = await screen.findByTestId("pin-problem");
    expect(within(card).getByTestId("fc-what").textContent).toContain("as many pins as one person can keep");
    expect(TOO_MANY_MESSAGE).toContain("as many pins as one person can keep");
    expect(card.textContent).not.toMatch(/Remove one first/); // the server's sentence points at a button this screen does not have
    expect(within(card).queryByRole("button", { name: "Retry" })).toBeNull();
  });
  it("an episode that is not there any more (the one 404): says so, names no one, no Retry", async () => {
    await mount();
    act(() => playEpisode(ids.epB1, "Whatever"));
    fire("loadedmetadata"); fire("play");
    fireEvent.click(miniPin());
    const card = await screen.findByTestId("pin-problem");
    expect(card.textContent).toMatch(/not available any more/);
    expect(card.textContent).not.toMatch(/Bob|u-bob|BRAVO|private|shared|not found/i);
    expect(within(card).queryByRole("button", { name: "Retry" })).toBeNull();
  });
  it("a failed who-is-signed-in check: nothing is sent and the card says so in the literal sentence", async () => {
    await mount();
    await playRow("ALPHA private one");
    whoamiMode = "500";
    fireEvent.click(miniPin());
    const card = await screen.findByTestId("pin-problem");
    expect(card.textContent).toContain(UNCONFIRMED);
    expect(posts()).toHaveLength(0);
    expect(page()).not.toContain("WHOAMI-SERVER-TEXT");
  });
  it("Dismiss puts the card away; closing the player does too", async () => {
    const card = await pinFailing();
    fireEvent.click(within(card.parentElement as HTMLElement).getByTestId("pin-problem-dismiss"));
    expect(screen.queryByTestId("pin-problem")).toBeNull();
    fireEvent.click(miniPin());
    await screen.findByTestId("pin-problem");
    fireEvent.click(screen.getByTestId("player-close"));
    expect(screen.queryByTestId("pin-problem")).toBeNull();
  });
});

describe("guards: the person changes (with and without the shell's reset)", () => {
  it("whoami says someone else at the tap: nothing is sent, and nothing is said", async () => {
    await mount();
    await playRow("ALPHA private one");
    who = "bob";
    fireEvent.click(miniPin());
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect(posts()).toHaveLength(0);
    expect(screen.queryByTestId("pin-problem")).toBeNull();
    expect(screen.queryByTestId("toast")).toBeNull();
    expect(myPins("u-alice")).toHaveLength(0);
  });
  it("the state is reset between the tap and the write (a sign-out): nothing is sent", async () => {
    await mount();
    await playRow("ALPHA private one");
    holdRe = /whoami/;
    fireEvent.click(miniPin());
    await waitFor(() => expect(held).toHaveLength(1));
    holdRe = null;
    act(() => resetState());
    await act(async () => { held[0].release(); await new Promise((r) => setTimeout(r, 30)); });
    expect(posts()).toHaveLength(0);
    expect(screen.queryByTestId("toast")).toBeNull();
  });
  it("the page's person changed with NO resetState between the tap and the write: the player closed, so nothing is shown to the next person, and nothing private is left", async () => {
    await mount();
    await playRow("ALPHA private one");
    holdRe = /^POST .*\/pins$/;
    fireEvent.click(miniPin());
    await waitFor(() => expect(held).toHaveLength(1));
    act(() => setPlayerSubject("u-bob")); // a different person is on the page now
    holdRe = null;
    await act(async () => { held[0].release(); await new Promise((r) => setTimeout(r, 30)); });
    expect(screen.queryByTestId("toast")).toBeNull();
    expect(screen.queryByTestId("pin-problem")).toBeNull();
    expect(getPlayer().id).toBeNull();
  });
  it("the state is reset while the write is in flight: no toast and no card reach the next person", async () => {
    await mount();
    await playRow("ALPHA private one");
    holdRe = /^POST .*\/pins$/;
    fireEvent.click(miniPin());
    await waitFor(() => expect(held).toHaveLength(1));
    act(() => resetState());
    holdRe = null;
    await act(async () => { held[0].release(); await new Promise((r) => setTimeout(r, 30)); });
    expect(screen.queryByTestId("toast")).toBeNull();
    expect(screen.queryByTestId("pin-problem")).toBeNull();
  });
  it("a failed pin's card is gone when a different person is on the page", async () => {
    await mount();
    await playRow("ALPHA private one");
    fake.state.failPinWrite = true;
    fireEvent.click(miniPin());
    await screen.findByTestId("pin-problem");
    act(() => { setPlayerSubject("u-bob"); setToastSubject("u-bob"); }); // what the shell does (App.tsx) when a different person is on the page
    await waitFor(() => expect(screen.queryByTestId("pin-problem")).toBeNull());
    expect(page()).not.toContain("Could not pin this moment");
  });
  it("a failed pin's moment is not offered to the NEXT person who plays the same (shared) episode", async () => {
    await mount();
    act(() => playEpisode(ids.epA2, "ALPHA shared two"));
    fire("loadedmetadata"); fire("play");
    fake.state.failPinWrite = true;
    fireEvent.click(miniPin());
    await screen.findByTestId("pin-problem");
    act(() => { setPlayerSubject("u-bob"); setToastSubject("u-bob"); });
    await waitFor(() => expect(getPlayer().id).toBeNull());
    who = "bob";
    act(() => playEpisode(ids.epA2, "ALPHA shared two")); // bob plays the same episode
    await goNow();
    expect(screen.queryByTestId("pin-problem")).toBeNull();
    expect(page()).not.toContain("Could not pin this moment");
  });
  it("the pins of one person never reach the list of the next: a person change drops the list and the markers", async () => {
    pinAt("u-alice", ids.epA2, 5, "ALPHA-ONLY-NOTE");
    await mount();
    act(() => playEpisode(ids.epA2, "ALPHA shared two"));
    await goNow();
    await waitFor(() => expect(pinRows()).toHaveLength(1));
    act(() => setPlayerSubject("u-bob"));
    await waitFor(() => expect(screen.getByTestId("np-empty")).toBeTruthy());
    expect(page()).not.toContain("ALPHA-ONLY-NOTE");
    expect(screen.queryAllByTestId("np-pin-marker")).toHaveLength(0);
  });
  it("a late list answer for the episode played before, or after the person changed, is not shown", async () => {
    pinAt("u-alice", ids.epA1, 5, "NOTE-OF-FIRST");
    await mount();
    await playRow("ALPHA private one");
    holdRe = /^GET .*\/pins$/;
    await goNow();
    await waitFor(() => expect(held).toHaveLength(1));
    act(() => playEpisode(ids.epA2, "ALPHA shared two"));
    await waitFor(() => expect(held).toHaveLength(2));
    holdRe = null;
    await act(async () => { held[0].release(); await Promise.resolve(); });
    expect(page()).not.toContain("NOTE-OF-FIRST");
    act(() => setPlayerSubject("u-bob"));
    await act(async () => { held[1].release(); await Promise.resolve(); });
    expect(screen.queryAllByTestId("np-pin-row")).toHaveLength(0);
  });
});

describe("structure", () => {
  const src = (f: string) => readFileSync(f, "utf8");
  const files = ["src/screens/podcasts/pins-data.ts", "src/screens/podcasts/pin-actions.tsx", "src/screens/podcasts/PinToast.tsx", "src/screens/podcasts/PinsPanel.tsx", "src/screens/podcasts/PinProblem.tsx"];
  it("no <select> or <datalist>, no browser storage and no page title in the files this item adds (R2)", () => {
    for (const f of files) {
      expect(src(f), f).not.toMatch(/<select|<datalist/i);
      expect(src(f), f).not.toMatch(/localStorage|sessionStorage|indexedDB|document\.cookie|document\.title/);
    }
  });
  it("the mini player keeps its Pin at 700 px (only the title and the time go)", () => {
    const css = readFileSync("src/styles.css", "utf8");
    expect(css).toMatch(/@media \(max-width: 700px\) \{[^}]*\.mp-t, \.mp-time \{ display: none; \}/);
    expect(css).not.toMatch(/@media \(max-width: 700px\) \{[^}]*\.mp-pin[^}]*display: none/);
    expect(css).toMatch(/\.mp-pin \{/);
  });
  it("every note and every pin text is drawn as text (no dangerouslySetInnerHTML)", () => {
    for (const f of [...files, "src/screens/podcasts/NowPlaying.tsx"]) expect(src(f), f).not.toMatch(/dangerouslySetInnerHTML|innerHTML/);
  });
});
