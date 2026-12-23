// rwr-appear-sync-bound: the shell's own appearance load (syncAppearanceSubject) is BOUND to the person it heard: whoami before and after the read must
// name that person, or none of the read is merged (tester Y1 of rwr-appearance-guard-r3). A whoami that cannot be read says one fixed sentence and
// retries; "Workbench default" in a store that never loaded sends nothing, says one sentence and leaves the start screen alone.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, act } from "@testing-library/react";
import { Appearance } from "../src/screens/settings/Appearance";
import { setFetcher, clearRequestLog } from "../src/lib/api";
import { resetState, stateEpoch } from "../src/lib/state";
import {
  loadAppearance, resetAppearance, syncAppearanceSubject, getAppearance, resetToWorkbenchDefault, APPEARANCE_NOT_CONFIRMED, APPEARANCE_NOT_LOADED,
} from "../src/lib/appearance";
import type { Setting } from "../src/screens/settings/settings-data";

type Row = Record<string, any>;
const R = (o: Row): Row => ({ position: 10, help: "", default: null, env: null, validation: {}, editable: true, tag: "only_you", read_by: "test", tier: "user", section: "ui", ...o });
const REGISTRY: Row[] = [
  R({ key: "ui.theme", type: "enum", label: "Theme", default: "system", validation: { enum: ["light", "dark", "system"] } }),
  R({ key: "ui.accent", type: "enum", label: "Accent colour", default: "teal", validation: { enum: ["teal", "indigo", "amber", "rose", "slate"] } }),
  R({ key: "ui.density", type: "enum", label: "Density", default: "comfortable", validation: { enum: ["comfortable", "compact"] } }),
  R({ key: "ui.text_size", type: "enum", label: "Text size", default: "14", validation: { enum: ["13", "14", "15", "16", "18"] } }),
  R({ key: "ui.saved_themes", type: "theme_list", label: "Saved themes", validation: { max_items: 10 } }),
  R({ key: "ui.start_screen", type: "enum", label: "Start screen", validation: { enum: ["home", "documents", "research"] } }),
];
const SUBS = { alice: "u-alice", bob: "u-bob" } as const;
type Person = keyof typeof SUBS;
const themeRow = (name: string) => ({ name, theme: "dark", accent: "rose", density: "compact", text_size: "18" });

let who: Person; // the server's signed-in person
const store = new Map<string, { value: unknown; version: number }>();
let sent: { who: Person; method: string; url: string }[] = [];
let settingsReads = 0;
let whoamiCalls = 0;
let whoamiOut = false; // whoami answers 401 while true
let whoamiOutCalls = 0; // the first N whoami calls answer 401, then the person is readable again
let onRead: (() => void) | null = null;
let readDelay = 0; // the settings read answers this many ms late
let whoamiDelay = 0; // whoami answers this many ms late (a starved host: the step a fixed wait did not wait for)
const plant = (p: Person, key: string, value: unknown) => { store.set(p + "|" + key, { value, version: 1 }); };
const outRow = (k: Row, p: Person): Row => { const s = store.get(p + "|" + k.key); return { ...k, value: s ? s.value : null, is_default: !s, version: s?.version ?? 0, updated_at: null }; };

async function fetchFake(url: any, init?: any): Promise<Response> {
  const method = (init?.method ?? "GET").toUpperCase();
  const [path] = String(url).split("?");
  const j = (status: number, b: unknown) => new Response(JSON.stringify(b), { status });
  if (path === "/workbench/workspace/whoami") {
    whoamiCalls++;
    if (whoamiDelay) await new Promise((r) => setTimeout(r, whoamiDelay));
    if (whoamiOut || whoamiCalls <= whoamiOutCalls) return j(401, { error: "database says: relation user_settings does not exist" });
    return j(200, { subject_sub: SUBS[who], actor_sub: SUBS[who], name: who });
  }
  if (path === "/workbench/settings" && method === "GET") { settingsReads++; onRead?.(); if (readDelay) await new Promise((r) => setTimeout(r, readDelay)); return j(200, { settings: REGISTRY.map((k) => outRow(k, who)) }); }
  const m = path.match(/^\/workbench\/settings\/([^/]+)$/);
  if (!m) return j(404, {});
  const key = decodeURIComponent(m[1]);
  sent.push({ who, method, url: path });
  store.delete(who + "|" + key);
  return j(200, outRow(REGISTRY.find((r) => r.key === key)!, who));
}
const writes = () => sent.filter((s) => s.method !== "GET");

beforeEach(() => {
  cleanup(); clearRequestLog(); resetState(); resetAppearance();
  store.clear(); sent = []; settingsReads = 0; whoamiCalls = 0; whoamiOut = false; whoamiOutCalls = 0; onRead = null; readDelay = 0; whoamiDelay = 0;
  window.localStorage.clear(); window.sessionStorage.clear();
  setFetcher(fetchFake);
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("Y1: the shell hears one person, the server answers as another", () => {
  it("the server is alice when the shell hears bob: none of alice's saved names or look reach the store or the page", async () => {
    plant("alice", "ui.saved_themes", [themeRow("Alice night")]);
    plant("alice", "ui.theme", "dark");
    who = "alice"; whoamiDelay = 400; // rw-app-gate-under-load: a slow whoami; the test waits for the load to END, not for a time
    syncAppearanceSubject(SUBS.bob);
    await waitFor(() => expect(getAppearance().status).toBe("failed"));
    const s = getAppearance();
    expect(s.saved).toEqual([]);
    expect(s.look.theme).toBe("system");
    expect(s.status).not.toBe("ready");
    expect(settingsReads).toBe(0);
    expect(document.documentElement.getAttribute("data-theme")).toBeNull();
  });
  it("the person flips while the read is out (bob at the first whoami, alice when the read is served): the read is dropped, nothing merged", async () => {
    plant("alice", "ui.saved_themes", [themeRow("Alice night")]);
    who = "bob"; whoamiDelay = 400; // rw-app-gate-under-load: a slow whoami; the test waits for the read and for the load to END, not for a time
    onRead = () => { who = "alice"; };
    syncAppearanceSubject(SUBS.bob);
    await waitFor(() => expect(settingsReads).toBe(1));
    await waitFor(() => expect(getAppearance().status).toBe("failed"));
    expect(settingsReads).toBe(1);
    expect(getAppearance().saved).toEqual([]);
    expect(getAppearance().status).not.toBe("ready");
  });
  it("bob's own load still works (same person before and after)", async () => {
    plant("bob", "ui.saved_themes", [themeRow("Bob day")]);
    plant("bob", "ui.theme", "dark");
    who = "bob";
    syncAppearanceSubject(SUBS.bob);
    await waitFor(() => expect(getAppearance().status).toBe("ready"));
    expect(getAppearance().saved.map((t) => t.name)).toEqual(["Bob day"]);
    expect(getAppearance().look.theme).toBe("dark");
    expect(getAppearance().error).toBeNull();
  });
});

describe("whoami unreadable at sync", () => {
  it("the fixed sentence shows, nothing is read or merged", async () => {
    plant("bob", "ui.saved_themes", [themeRow("Bob day")]);
    who = "bob"; whoamiOut = true;
    syncAppearanceSubject(SUBS.bob);
    await waitFor(() => expect(getAppearance().status).toBe("failed"));
    expect(getAppearance().error).toBe(APPEARANCE_NOT_CONFIRMED);
    expect(getAppearance().error).not.toMatch(/database says|user_settings/);
    expect(getAppearance().saved).toEqual([]);
    expect(settingsReads).toBe(0);
  });
  it("whoami unreadable only AFTER the read: the read is not merged, the sentence shows", async () => {
    plant("bob", "ui.saved_themes", [themeRow("Bob day")]);
    who = "bob";
    onRead = () => { whoamiOut = true; };
    syncAppearanceSubject(SUBS.bob);
    await waitFor(() => expect(getAppearance().status).toBe("failed"));
    expect(getAppearance().error).toBe(APPEARANCE_NOT_CONFIRMED);
    expect(getAppearance().saved).toEqual([]);
  });
  it("a later retry (the page's own timer) loads when whoami answers", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    plant("bob", "ui.saved_themes", [themeRow("Bob day")]);
    who = "bob"; whoamiOut = true;
    syncAppearanceSubject(SUBS.bob);
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    expect(getAppearance().status).toBe("failed");
    whoamiOut = false;
    await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
    expect(getAppearance().status).toBe("ready");
    expect(getAppearance().saved.map((t) => t.name)).toEqual(["Bob day"]);
    expect(getAppearance().error).toBeNull();
  });
  it("hearing the same person again retries at once (well before the timer)", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    plant("bob", "ui.saved_themes", [themeRow("Bob day")]);
    who = "bob"; whoamiOut = true;
    syncAppearanceSubject(SUBS.bob);
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    expect(getAppearance().status).toBe("failed");
    whoamiOut = false;
    syncAppearanceSubject(SUBS.bob);
    await act(async () => { await vi.advanceTimersByTimeAsync(100); }); // the page's own timer (2 s) has not fired
    expect(getAppearance().status).toBe("ready");
    expect(getAppearance().saved.map((t) => t.name)).toEqual(["Bob day"]);
  });
  it("failed, then the same person is heard and loads at once: the old timer (2 s) never fires (nothing pending, no new whoami or read)", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    plant("bob", "ui.saved_themes", [themeRow("Bob day")]);
    who = "bob"; whoamiOut = true;
    syncAppearanceSubject(SUBS.bob);
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    expect(getAppearance().status).toBe("failed");
    const clear = vi.spyOn(globalThis, "clearTimeout");
    whoamiOut = false;
    syncAppearanceSubject(SUBS.bob);
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(getAppearance().status).toBe("ready");
    expect(clear).toHaveBeenCalled(); // leaving "failed" cancelled the pending retry
    clear.mockRestore();
    const reads = settingsReads, calls = whoamiCalls;
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(settingsReads).toBe(reads);
    expect(whoamiCalls).toBe(calls);
    expect(getAppearance().status).toBe("ready");
  });
  it("a person change cancels the pending retry", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    who = "bob"; whoamiOut = true;
    syncAppearanceSubject(SUBS.bob);
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    const before = vi.getTimerCount();
    resetAppearance();
    expect(vi.getTimerCount()).toBe(before - 1);
  });
  it("B1: two bound loads overlap in one epoch, the earlier one's whoami fails after the later one started: the later load ends ready and no timer re-reads it", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    who = "alice"; whoamiOutCalls = 1; readDelay = 500;
    syncAppearanceSubject(SUBS.alice); // A: its whoami answers 401
    const b = loadAppearance(true); // B: the same epoch, started before A's whoami answered
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    await b;
    expect(getAppearance().status).toBe("ready");
    const w0 = whoamiCalls, r0 = settingsReads;
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(whoamiCalls).toBe(w0);
    expect(settingsReads).toBe(r0);
    expect(getAppearance().status).toBe("ready");
  });
  it("B1b: the earlier load's late failure does not change the status while the later load is still reading", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    who = "alice"; whoamiOutCalls = 1; readDelay = 500;
    syncAppearanceSubject(SUBS.alice);
    void loadAppearance(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(getAppearance().status).toBe("loading");
    expect(getAppearance().error).toBeNull();
  });
  it("B2: two overlapping bound loads both fail whoami: only the later load's timer (2 s after IT failed) remains, nothing fires early", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    who = "alice"; whoamiOutCalls = 2;
    syncAppearanceSubject(SUBS.alice);
    void loadAppearance(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    const w0 = whoamiCalls;
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    expect(whoamiCalls).toBe(w0);
    expect(getAppearance().status).toBe("failed");
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); }); // the one timer fires once
    expect(whoamiCalls).toBeGreaterThan(w0);
  });
  it("an earlier person's retry timer fires into a new epoch that is itself failed: it starts nothing (no extra whoami call)", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    who = "bob"; whoamiOut = true;
    syncAppearanceSubject(SUBS.bob); // epoch 1: failed, its timer is due at 2000
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    resetAppearance();
    syncAppearanceSubject(SUBS.bob); // epoch 2: failed too, its own timer is due at 3000
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(getAppearance().status).toBe("failed");
    const calls = whoamiCalls;
    await act(async () => { await vi.advanceTimersByTimeAsync(1200); }); // t = 2300: epoch 1's timer has fired, epoch 2's has not
    expect(whoamiCalls).toBe(calls);
  });
  it("a retry timer of the earlier person does nothing after the person changed (no extra read for the new one)", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    plant("bob", "ui.saved_themes", [themeRow("Bob day")]);
    who = "bob"; whoamiOut = true;
    syncAppearanceSubject(SUBS.bob);
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    expect(getAppearance().status).toBe("failed");
    resetAppearance();
    whoamiOut = false;
    syncAppearanceSubject(SUBS.bob); // the same sub again, a new epoch: it loads once on its own
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    expect(getAppearance().status).toBe("ready");
    const reads = settingsReads, calls = whoamiCalls;
    await act(async () => { await vi.advanceTimersByTimeAsync(20000); });
    expect(settingsReads).toBe(reads);
    expect(whoamiCalls).toBe(calls);
  });
});

describe("Workbench default in a store that never loaded", () => {
  const mount = async () => {
    const rows = REGISTRY.map((k) => outRow(k, "alice")) as unknown as Setting[];
    render(<Appearance rows={rows} onRow={() => {}} who={() => ({ turn: 0, epoch: stateEpoch(), subject: SUBS.alice as string | null })} onStale={() => {}} />);
    await screen.findByTestId("appearance");
  };
  it("sends nothing, shows the sentence once and does not reset the start screen", async () => {
    // rw-app-gate-under-load: the sync's retry is a real 2 s timer; the test used to wait a real 400 ms beside it, and on a starved host the retry came first
    // (whoami readable on the second call: the store loaded and the sentence was gone). The two timers are now the test's: the page's retry cannot fire
    // until the test moves the clock, and the click's own answer is awaited through the same clock, so no host load changes the order.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    plant("alice", "ui.theme", "dark"); plant("alice", "ui.start_screen", "documents");
    who = "alice"; whoamiOutCalls = 1; // the sync's whoami fails (failed state, its retry is seconds away); the click's own check is readable
    syncAppearanceSubject(SUBS.alice);
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    expect(getAppearance().status).toBe("failed");
    const rows = REGISTRY.map((k) => outRow(k, "alice")) as unknown as Setting[];
    render(<Appearance rows={rows} onRow={() => {}} who={() => ({ turn: 0, epoch: stateEpoch(), subject: SUBS.alice as string | null })} onStale={() => {}} />);
    expect(screen.getByTestId("appearance")).toBeTruthy();
    sent = [];
    fireEvent.click(screen.getByRole("button", { name: "Workbench default" }));
    await act(async () => { await vi.advanceTimersByTimeAsync(400); }); // 400 ms of the test's clock: the retry is due at 2000
    expect(getAppearance().status).toBe("failed"); // the retry has not run: this is the state the sentence is about
    expect(writes()).toEqual([]);
    expect((document.body.textContent ?? "").split(APPEARANCE_NOT_LOADED).length - 1).toBe(1);
    expect(store.get("alice|ui.start_screen")).toBeDefined();
    expect(store.get("alice|ui.theme")?.value).toBe("dark");
  });
  it("the store itself refuses (any status but ready), whatever calls it", async () => {
    who = "alice";
    expect(getAppearance().status).toBe("idle");
    expect(await resetToWorkbenchDefault(async () => null)).toBe(false);
    expect(getAppearance().error).toBe(APPEARANCE_NOT_LOADED);
    expect(writes()).toEqual([]);
  });
  it("a loaded store still resets (the same person, every write succeeds)", async () => {
    plant("alice", "ui.theme", "dark"); plant("alice", "ui.start_screen", "documents");
    who = "alice";
    syncAppearanceSubject(SUBS.alice);
    await waitFor(() => expect(getAppearance().status).toBe("ready"));
    await mount();
    sent = [];
    fireEvent.click(screen.getByRole("button", { name: "Workbench default" }));
    await waitFor(() => expect(writes().length).toBe(2));
    expect(writes().map((w) => w.url)).toEqual(["/workbench/settings/ui.theme", "/workbench/settings/ui.start_screen"]);
    expect(screen.queryByTestId("ap-error")).toBeNull();
  });
});
