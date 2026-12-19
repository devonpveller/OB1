// rwr-appear-other-heals: a bound appearance load that gets "other" from whoami is treated like "unknown": failed, one fixed sentence, the same
// 2/5/15 s bound retry; nothing of the other person is merged. When the retries run out the sentence says to reload and no timer is left (A6/A7 of rwr-appear-sync-bound).
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, act } from "@testing-library/react";
import { Appearance } from "../src/screens/settings/Appearance";
import { setFetcher, clearRequestLog } from "../src/lib/api";
import { resetState, stateEpoch } from "../src/lib/state";
import {
  resetAppearance, syncAppearanceSubject, getAppearance, APPEARANCE_NOT_CONFIRMED, APPEARANCE_OTHER_PERSON, APPEARANCE_RELOAD,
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
const plant = (p: Person, key: string, value: unknown) => { store.set(p + "|" + key, { value, version: 1 }); };
const outRow = (k: Row, p: Person): Row => { const s = store.get(p + "|" + k.key); return { ...k, value: s ? s.value : null, is_default: !s, version: s?.version ?? 0, updated_at: null }; };

async function fetchFake(url: any, init?: any): Promise<Response> {
  const method = (init?.method ?? "GET").toUpperCase();
  const [path] = String(url).split("?");
  const j = (status: number, b: unknown) => new Response(JSON.stringify(b), { status });
  if (path === "/workbench/workspace/whoami") {
    whoamiCalls++;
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

beforeEach(() => {
  cleanup(); clearRequestLog(); resetState(); resetAppearance();
  store.clear(); sent = []; settingsReads = 0; whoamiCalls = 0; whoamiOut = false; whoamiOutCalls = 0; onRead = null; readDelay = 0;
  window.localStorage.clear(); window.sessionStorage.clear();
  setFetcher(fetchFake);
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

const text = () => document.body.textContent ?? "";
const mountPage = async () => {
  const rows = REGISTRY.map((k) => outRow(k, "alice")) as unknown as Setting[];
  render(<Appearance rows={rows} onRow={() => {}} who={() => ({ turn: 0, epoch: stateEpoch(), subject: SUBS.alice as string | null })} onStale={() => {}} />);
  screen.getByTestId("appearance");
};
const adv = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

describe("A7: a bound load that gets 'other' heals", () => {
  it("whoami says bob while the shell heard alice, then alice by the retry: alice's own look loads with no reload, nothing of bob reaches the store or the page", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    plant("bob", "ui.saved_themes", [themeRow("Bob day")]); plant("bob", "ui.theme", "dark");
    plant("alice", "ui.saved_themes", [themeRow("Alice night")]); plant("alice", "ui.accent", "rose");
    who = "bob";
    syncAppearanceSubject(SUBS.alice);
    await adv(50);
    expect(getAppearance().status).toBe("failed");
    expect(getAppearance().error).toBe(APPEARANCE_OTHER_PERSON);
    expect(getAppearance().saved).toEqual([]);
    expect(settingsReads).toBe(0);
    who = "alice";
    await adv(2100);
    expect(getAppearance().status).toBe("ready");
    expect(getAppearance().error).toBeNull();
    expect(getAppearance().saved.map((t) => t.name)).toEqual(["Alice night"]);
    expect(getAppearance().look.accent).toBe("rose");
    expect(document.documentElement.getAttribute("data-theme")).toBeNull();
    expect(JSON.stringify(getAppearance())).not.toContain("Bob");
    expect(vi.getTimerCount()).toBe(0);
  });
  it("the fixed sentence shows on the page while it is trying again", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    who = "bob";
    syncAppearanceSubject(SUBS.alice);
    await mountPage();
    await adv(50);
    expect(text()).toContain(APPEARANCE_OTHER_PERSON);
    expect(vi.getTimerCount()).toBe(1);
  });
  it("the shell hears bob during the 'other' state: the retry is cancelled and bob's look loads", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    plant("bob", "ui.saved_themes", [themeRow("Bob day")]);
    who = "bob";
    syncAppearanceSubject(SUBS.alice);
    await adv(50);
    expect(getAppearance().status).toBe("failed");
    syncAppearanceSubject(SUBS.bob);
    await adv(100);
    expect(getAppearance().status).toBe("ready");
    expect(getAppearance().saved.map((t) => t.name)).toEqual(["Bob day"]);
    expect(vi.getTimerCount()).toBe(0);
    const calls = whoamiCalls;
    await adv(30000);
    expect(whoamiCalls).toBe(calls);
  });
  it("'other' after the read (the person flips while it is out) also fails and retries, nothing merged", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    plant("bob", "ui.saved_themes", [themeRow("Bob day")]);
    who = "alice";
    onRead = () => { who = "bob"; };
    syncAppearanceSubject(SUBS.alice);
    await adv(50);
    expect(getAppearance().status).toBe("failed");
    expect(getAppearance().error).toBe(APPEARANCE_OTHER_PERSON);
    expect(getAppearance().saved).toEqual([]);
    onRead = null; who = "alice";
    await adv(2100);
    expect(getAppearance().status).toBe("ready");
  });
  it("a person change cancels the pending 'other' retry", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    who = "bob";
    syncAppearanceSubject(SUBS.alice);
    await adv(50);
    expect(vi.getTimerCount()).toBe(1);
    resetAppearance();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("A6: when the retries run out the sentence says to reload", () => {
  for (const kind of ["unknown", "other"] as const) {
    it(`after the third failed retry (${kind}): the reload sentence shows, 'Trying again.' is not in the page, no timer is pending`, async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      if (kind === "unknown") { who = "alice"; whoamiOut = true; } else who = "bob";
      syncAppearanceSubject(SUBS.alice);
      await mountPage();
      await adv(50);
      expect(text()).toContain(kind === "unknown" ? APPEARANCE_NOT_CONFIRMED : APPEARANCE_OTHER_PERSON);
      expect(text()).toContain("Trying again.");
      await adv(2000 + 5000 + 15000 + 100);
      expect(whoamiCalls).toBe(4);
      expect(getAppearance().status).toBe("failed");
      expect(getAppearance().error).toBe(APPEARANCE_RELOAD);
      expect(text()).toContain(APPEARANCE_RELOAD);
      expect(text()).not.toContain("Trying again.");
      expect(vi.getTimerCount()).toBe(0);
      await adv(60000);
      expect(whoamiCalls).toBe(4);
    });
  }
  it("after the reload sentence, hearing the same person again still retries (the existing path)", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    plant("alice", "ui.saved_themes", [themeRow("Alice night")]);
    who = "bob";
    syncAppearanceSubject(SUBS.alice);
    await adv(23000);
    expect(getAppearance().error).toBe(APPEARANCE_RELOAD);
    who = "alice";
    syncAppearanceSubject(SUBS.alice);
    await adv(100);
    expect(getAppearance().status).toBe("ready");
    expect(getAppearance().saved.map((t) => t.name)).toEqual(["Alice night"]);
  });
});
