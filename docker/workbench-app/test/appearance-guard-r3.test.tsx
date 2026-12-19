// rwr-appearance-guard-r3: (1) the write guard is REQUIRED on all five appearance writes (a theme or look can never be written under the wrong
// person's name by a caller that forgot it), (2) R2: when a guard answers "other" the page is told once (onStale), drops the unsaved look and says nothing
// about the earlier person, (3) R3: a look reset that answers false does NOT go on to reset the start screen, and says its sentence once.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, act } from "@testing-library/react";
import { Appearance } from "../src/screens/settings/Appearance";
import { setFetcher, clearRequestLog, requestLog } from "../src/lib/api";
import { resetState, stateEpoch } from "../src/lib/state";
import {
  resetAppearance, syncAppearanceSubject, getAppearance, chooseLook, saveTheme, deleteSavedTheme, applySavedTheme, resetToWorkbenchDefault, APPEARANCE_OTHER_PERSON,
} from "../src/lib/appearance";
import { NOT_CONFIRMED, type Setting } from "../src/screens/settings/settings-data";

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
const THEME_ROW = { name: "Work", theme: "dark", accent: "rose", density: "compact", text_size: "18" };

let who: Person;
const store = new Map<string, { value: unknown; version: number }>();
let sent: { who: Person; method: string; url: string }[] = [];
let whoamiCalls = 0;
let flipAtWhoami: number | null = null; // the person becomes bob when this whoami call arrives (answered as bob)
let whoamiOutAt: number | null = null; // this whoami call (1-based) and the later ones answer 401
let whoamiSeq: Person[] | null = null; // whoami answers these people in order (then `who`), whatever the data reads say
let onRead: (() => void) | null = null; // runs when the settings list is read (the person changes while the read is out)
let flipOnThemePut = false; // the theme PUT answers 409 and the server person becomes bob while it is in flight
let failDelete: string | null = null; // a DELETE of this key answers 500 (hostile body)

const outRow = (k: Row, p: Person): Row => { const s = store.get(p + "|" + k.key); return { ...k, value: s ? s.value : null, is_default: !s, version: s?.version ?? 0, updated_at: null }; };
const plant = (p: Person, key: string, value: unknown) => { store.set(p + "|" + key, { value, version: (store.get(p + "|" + key)?.version ?? 0) + 1 }); };

async function fetchFake(url: any, init?: any): Promise<Response> {
  const method = (init?.method ?? "GET").toUpperCase();
  const [path] = String(url).split("?");
  const j = (status: number, b: unknown) => new Response(JSON.stringify(b), { status });
  if (path === "/workbench/workspace/whoami") {
    whoamiCalls++;
    if (whoamiSeq && whoamiSeq.length) { const p = whoamiSeq.shift()!; return j(200, { subject_sub: SUBS[p], actor_sub: SUBS[p], name: p }); }
    if (flipAtWhoami !== null && whoamiCalls === flipAtWhoami) who = "bob";
    if (whoamiOutAt !== null && whoamiCalls >= whoamiOutAt) return j(401, { error: "database says: relation user_settings does not exist" });
    return j(200, { subject_sub: SUBS[who], actor_sub: SUBS[who], name: who });
  }
  if (path === "/workbench/settings" && method === "GET") { onRead?.(); }
  if (path === "/workbench/settings" && method === "GET") return j(200, { settings: REGISTRY.map((k) => outRow(k, who)) });
  const m = path.match(/^\/workbench\/settings\/([^/]+)$/);
  if (!m) return j(404, {});
  const key = decodeURIComponent(m[1]);
  sent.push({ who, method, url: path });
  if (method === "DELETE" && failDelete === key) return j(500, { error: "database says: relation user_settings does not exist" });
  const id = who + "|" + key;
  const cur = store.get(id)?.version ?? 0;
  const k = REGISTRY.find((r) => r.key === key)!;
  if (method === "PUT" && key === "ui.theme" && flipOnThemePut) { who = "bob"; return j(409, { error: "stale" }); }
  if (method === "PUT" && JSON.parse(String(init.body)).version !== cur) return j(409, { error: "stale" }); // the real server refuses a wrong row version
  if (method === "PUT") { store.set(id, { value: JSON.parse(String(init.body)).value, version: cur + 1 }); return j(200, outRow(k, who)); }
  store.delete(id);
  return j(200, outRow(k, who));
}

const settle = (ms = 300) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const writes = () => sent.filter((s) => s.method !== "GET");
const startDeletes = () => writes().filter((w) => w.method === "DELETE" && w.url.endsWith("/ui.start_screen"));
const page = () => ({ turn: 0, epoch: stateEpoch(), subject: SUBS.alice as string | null });
let stale = 0;

async function mountPage(planted: () => void = () => {}) {
  who = "alice"; planted();
  syncAppearanceSubject(SUBS.alice);
  await waitFor(() => expect(getAppearance().status).toBe("ready"));
  const rows = REGISTRY.map((k) => outRow(k, "alice")) as unknown as Setting[];
  render(<Appearance rows={rows} onRow={() => {}} who={page} onStale={() => { stale++; }} />);
  await screen.findByTestId("appearance");
  sent = []; clearRequestLog(); whoamiCalls = 0; stale = 0;
}

beforeEach(() => {
  cleanup(); clearRequestLog(); resetState(); resetAppearance();
  store.clear(); sent = []; whoamiCalls = 0; flipAtWhoami = null; whoamiOutAt = null; failDelete = null; stale = 0; whoamiSeq = null; onRead = null; flipOnThemePut = false;
  window.localStorage.clear(); window.sessionStorage.clear();
  setFetcher(fetchFake);
});
afterEach(() => { cleanup(); });

describe("the guard is required on the five appearance writes", () => {
  it("type level: a call with no guard does not compile (tsc is the primary gate)", () => {
    // @ts-expect-error the guard is required
    const a = () => chooseLook({ theme: "dark" });
    // @ts-expect-error the guard is required
    const b = () => saveTheme("x");
    // @ts-expect-error the guard is required
    const c = () => deleteSavedTheme("x");
    // @ts-expect-error the guard is required
    const d = () => applySavedTheme("x");
    // @ts-expect-error the guard is required
    const e = () => resetToWorkbenchDefault();
    expect([a, b, c, d, e].length).toBe(5);
  });
  it("runtime (a JS caller or a cast): each is REFUSED LOUDLY, before any local change or request", async () => {
    who = "alice"; // the shell's own load is bound (rwr-appear-sync-bound): the server person must be the one it hears
    syncAppearanceSubject(SUBS.alice);
    await waitFor(() => expect(getAppearance().status).toBe("ready"));
    sent = [];
    const look = getAppearance().look;
    const g = undefined as any;
    expect(() => chooseLook({ theme: "dark" }, g)).toThrow(/guard is required/);
    await expect(saveTheme("Mine", g)).rejects.toThrow(/guard is required/);
    await expect(deleteSavedTheme("Mine", g)).rejects.toThrow(/guard is required/);
    await expect(applySavedTheme("Mine", g)).rejects.toThrow(/guard is required/);
    await expect(resetToWorkbenchDefault(g)).rejects.toThrow(/guard is required/);
    expect(writes()).toEqual([]);
    expect(getAppearance().look).toEqual(look);
  });
});

describe("R3: a look reset that did not finish does not go on to the start screen", () => {
  const PLANT = () => { plant("alice", "ui.theme", "dark"); plant("alice", "ui.start_screen", "documents"); };
  it("the look delete fails (500): the start-screen DELETE is NOT sent and the failure sentence is on the page once", async () => {
    await mountPage(PLANT);
    failDelete = "ui.theme";
    fireEvent.click(screen.getByRole("button", { name: "Workbench default" }));
    await screen.findByTestId("ap-error");
    await settle();
    expect(writes().map((w) => w.url)).toEqual(["/workbench/settings/ui.theme"]);
    expect(startDeletes()).toEqual([]);
    const text = screen.getByTestId("ap-error").textContent ?? "";
    expect(text.length).toBeGreaterThan(5);
    expect((document.body.textContent ?? "").split(text).length - 1).toBe(1);
    expect(document.body.textContent).not.toMatch(/database says|user_settings/);
  });
  it("the look reset is refused as 'unknown' by the store's own whoami: no start-screen DELETE, the sentence is shown ONCE", async () => {
    await mountPage(PLANT);
    whoamiOutAt = 2; // the page-level whoami (1) is fine; the store's per-write whoami (2) and every later one is not readable
    fireEvent.click(screen.getByRole("button", { name: "Workbench default" }));
    await settle(500);
    expect(writes()).toEqual([]);
    expect(((document.body.textContent ?? "").split(NOT_CONFIRMED).length) - 1).toBe(1);
  });
  it("the same person, every write succeeds: the look keys and the start screen both reset", async () => {
    await mountPage(PLANT);
    fireEvent.click(screen.getByRole("button", { name: "Workbench default" }));
    await waitFor(() => expect(writes().length).toBe(2));
    expect(writes().map((w) => [w.who, w.url])).toEqual([["alice", "/workbench/settings/ui.theme"], ["alice", "/workbench/settings/ui.start_screen"]]);
    expect(screen.queryByTestId("ap-error")).toBeNull();
    expect(screen.queryByTestId("ap-guard")).toBeNull();
  });
});

describe("R2: the person changed in another tab and the shell has not heard", () => {
  // Apply: bob holds the same theme too, so the pre-read finds it and the guard is what stops the write.
  const SITES: { name: string; plant?: () => void; go: () => void }[] = [
    { name: "a pick", go: () => { fireEvent.click(screen.getByRole("radio", { name: "Light" })); } },
    { name: "Save as theme", go: () => { fireEvent.change(screen.getByLabelText("Name for this theme"), { target: { value: "Mine" } }); fireEvent.click(screen.getByRole("button", { name: "Save as theme" })); } },
    { name: "Apply", plant: () => { plant("alice", "ui.saved_themes", [THEME_ROW]); plant("bob", "ui.saved_themes", [THEME_ROW]); }, go: () => { fireEvent.click(screen.getByRole("button", { name: "Apply Work" })); } },
    { name: "Delete", plant: () => plant("alice", "ui.saved_themes", [THEME_ROW]), go: () => { fireEvent.click(screen.getByRole("button", { name: "Delete Work" })); } },
    { name: "Workbench default", plant: () => { plant("alice", "ui.theme", "dark"); plant("alice", "ui.start_screen", "documents"); }, go: () => { fireEvent.click(screen.getByRole("button", { name: "Workbench default" })); } },
  ];
  describe.each(SITES)("$name", (s) => {
    it("the person is already bob at the click: nothing is sent, onStale once, no sentence, the buttons work again", async () => {
      await mountPage(s.plant);
      who = "bob";
      s.go();
      await settle(500);
      expect(writes()).toEqual([]);
      expect(stale).toBe(1);
      expect(screen.queryByTestId("ap-guard")).toBeNull();
      // no sentence about the refused write; the bound re-read for alice (the shell has not heard bob yet) may say, once, that someone else is signed in
      // (rwr-appear-other-heals): that is the only text allowed here, and the shell's reset (onStale -> bob heard) clears it
      const err = screen.queryByTestId("ap-error");
      if (err) expect(err.textContent).toContain(APPEARANCE_OTHER_PERSON);
      expect((screen.getByRole("button", { name: "Workbench default" }) as HTMLButtonElement).disabled).toBe(false);
      expect((screen.getByRole("button", { name: "Save as theme" }) as HTMLButtonElement).disabled).toBe(false);
    });
  });
  it("a pick: the page no longer keeps the unsaved look (it shows bob's)", async () => {
    await mountPage();
    who = "bob";
    fireEvent.click(screen.getByRole("radio", { name: "Light" }));
    await waitFor(() => expect(stale).toBe(1));
    await waitFor(() => expect(getAppearance().look.theme).toBe("system"));
    expect((screen.getByRole("radio", { name: "Light" }) as HTMLInputElement).checked).toBe(false);
    expect(writes()).toEqual([]);
  });
  it("the person changes between the page check and the store's own check of the look reset: nothing sent, ONE onStale", async () => {
    await mountPage(() => { plant("alice", "ui.theme", "dark"); plant("alice", "ui.start_screen", "documents"); });
    flipAtWhoami = 2; // call 1 = the page's whoami (alice); call 2 = the store's, answered by bob
    fireEvent.click(screen.getByRole("button", { name: "Workbench default" }));
    await settle(500);
    expect(writes()).toEqual([]);
    expect(stale).toBe(1);
    expect(screen.queryByTestId("ap-guard")).toBeNull();
    expect((screen.getByRole("button", { name: "Workbench default" }) as HTMLButtonElement).disabled).toBe(false);
  });
  it("the person changes before the start-screen write (the SECOND check): that DELETE is not sent, one onStale", async () => {
    await mountPage(() => { plant("alice", "ui.start_screen", "documents"); }); // no stored look key: the look step sends nothing
    flipAtWhoami = 2; // call 1 = the look step's page check; call 2 = the start screen's, answered by bob
    fireEvent.click(screen.getByRole("button", { name: "Workbench default" }));
    await settle(500);
    expect(writes()).toEqual([]);
    expect(stale).toBe(1);
    expect(screen.queryByTestId("ap-guard")).toBeNull();
  });
});

// ---- fix round 1 (tester attempt 1) ----
const BOB_ROW = { name: "BobsSecretTheme", theme: "light", accent: "amber", density: "compact", text_size: "13" };
describe("fix round 1: another person's account never lands in this page's store", () => {
  it("a pick refused because the server person is bob: bob's saved themes are NOT shown under alice; when alice is back, nothing is written from bob's list", async () => {
    await mountPage(() => { plant("alice", "ui.saved_themes", [THEME_ROW]); plant("bob", "ui.saved_themes", [BOB_ROW]); });
    who = "bob";
    fireEvent.click(screen.getByRole("radio", { name: "Light" }));
    await waitFor(() => expect(stale).toBe(1));
    await settle(400);
    expect(getAppearance().saved.map((t) => t.name)).not.toContain("BobsSecretTheme");
    expect(document.body.textContent).not.toContain("BobsSecretTheme");
    expect(screen.queryByRole("button", { name: "Delete BobsSecretTheme" })).toBeNull();
    who = "alice"; // signed in again in the other tab; the shell never heard of bob
    for (const b of screen.queryAllByRole("button", { name: /^Delete / })) { fireEvent.click(b); await settle(400); }
    expect(writes().filter((w) => w.url.endsWith("/ui.saved_themes"))).toEqual([]);
    expect(store.get("alice|ui.saved_themes")?.value).toEqual([THEME_ROW]);
  });
  it("the pick is dropped (alice's page does not keep the unsaved Light)", async () => {
    await mountPage(() => { plant("alice", "ui.theme", "dark"); });
    who = "bob";
    fireEvent.click(screen.getByRole("radio", { name: "Light" }));
    await waitFor(() => expect(stale).toBe(1));
    await settle(300);
    expect(getAppearance().look.theme).not.toBe("light");
    expect(writes()).toEqual([]);
  });
  it("T-A: reset with all four look keys stored, the person flips at the store's whoami: ONE onStale", async () => {
    await mountPage(() => { plant("alice", "ui.theme", "dark"); plant("alice", "ui.accent", "rose"); plant("alice", "ui.density", "compact"); plant("alice", "ui.text_size", "18"); });
    flipAtWhoami = 2;
    fireEvent.click(screen.getByRole("button", { name: "Workbench default" }));
    await settle(600);
    expect(writes()).toEqual([]);
    expect(stale).toBe(1);
  });
  it("T-F: reset with no guard (cast) and a stored non-default look: the look is NOT changed locally (needGuard comes first)", async () => {
    who = "alice"; plant("alice", "ui.theme", "dark");
    syncAppearanceSubject(SUBS.alice);
    await waitFor(() => expect(getAppearance().status).toBe("ready"));
    expect(getAppearance().look.theme).toBe("dark");
    await expect(resetToWorkbenchDefault(undefined as any)).rejects.toThrow(/guard is required/);
    expect(getAppearance().look.theme).toBe("dark");
  });
  it("T-G: the earlier 'could not confirm' sentence is gone once the next click finds bob (stale clears it)", async () => {
    await mountPage(() => { plant("alice", "ui.theme", "dark"); plant("alice", "ui.start_screen", "documents"); });
    whoamiOutAt = 1;
    fireEvent.click(screen.getByRole("button", { name: "Workbench default" }));
    await screen.findByTestId("ap-guard");
    whoamiOutAt = null; who = "bob";
    fireEvent.click(screen.getByRole("radio", { name: "Light" }));
    await waitFor(() => expect(stale).toBe(1));
    await settle(300);
    expect(screen.queryByTestId("ap-guard")).toBeNull();
  });
  it("the person changes while the re-read is out (whoami says alice before it, bob after): none of the read is merged", async () => {
    await mountPage(() => { plant("alice", "ui.saved_themes", [THEME_ROW]); plant("bob", "ui.saved_themes", [BOB_ROW]); });
    who = "bob"; // the data read answers bob's account
    whoamiSeq = ["bob", "alice", "bob"]; // the guard (other), then the re-read's whoami before it (alice) and after it (bob)
    fireEvent.click(screen.getByRole("radio", { name: "Light" }));
    await waitFor(() => expect(stale).toBe(1));
    await settle(400);
    expect(getAppearance().saved.map((t) => t.name)).not.toContain("BobsSecretTheme");
    expect(document.body.textContent).not.toContain("BobsSecretTheme");
  });
  it("the bound re-read's whoami BEFORE the read is pinned: bob before the read, alice after it (the read answers alice) -> nothing is merged", async () => {
    await mountPage(() => { plant("alice", "ui.saved_themes", [THEME_ROW]); });
    who = "bob";
    onRead = () => { who = "alice"; }; // the person is bob until the read is served; the read and the whoami after it say alice
    fireEvent.click(screen.getByRole("radio", { name: "Light" }));
    await waitFor(() => expect(stale).toBe(1));
    await settle(500);
    expect(getAppearance().saved).toEqual([]);
  });
});

// ---- amendment (operator): the saved-theme pre-read of Apply is bound to the page's person ----
describe("Apply's pre-read never brings another person's saved themes onto the page", () => {
  const plantBoth = () => { plant("alice", "ui.saved_themes", [THEME_ROW]); plant("bob", "ui.saved_themes", [BOB_ROW]); };
  const clean = () => {
    expect(getAppearance().saved.map((t) => t.name)).not.toContain("BobsSecretTheme");
    expect(document.body.textContent).not.toContain("BobsSecretTheme");
    expect(document.body.textContent).not.toMatch(/no longer in your saved themes/);
  };
  it("the server person is bob at the click: no bob names (page text, store), no write, onStale once", async () => {
    await mountPage(plantBoth);
    who = "bob";
    fireEvent.click(screen.getByRole("button", { name: "Apply Work" }));
    await settle(600);
    clean();
    expect(writes()).toEqual([]);
    expect(stale).toBe(1);
    expect(requestLog().filter((r) => r.method === "GET" && r.url.endsWith("/workbench/settings"))).toEqual([]); // the pre-read whoami refuses before any read is made
  });
  it("the person turns bob while the read is out (alice before it, bob after): none of the read is merged, no write, onStale once", async () => {
    await mountPage(plantBoth);
    who = "bob"; // the read answers bob's account
    whoamiSeq = ["alice", "bob", "bob"]; // before the read, after it, then the guard's own check
    fireEvent.click(screen.getByRole("button", { name: "Apply Work" }));
    await settle(600);
    clean();
    expect(writes()).toEqual([]);
    expect(stale).toBe(1);
  });
  it("the same person: the pre-read still works (a theme deleted on another device is reported)", async () => {
    await mountPage(() => { plant("alice", "ui.saved_themes", [THEME_ROW]); });
    store.set("alice|ui.saved_themes", { value: [], version: 5 }); // gone elsewhere
    fireEvent.click(screen.getByRole("button", { name: "Apply Work" }));
    await waitFor(() => expect(document.body.textContent).toMatch(/no longer in your saved themes/));
    expect(writes()).toEqual([]);
    expect(stale).toBe(0);
  });
});

// ---- fix round 3 (tester attempt 2) ----
describe("fix round 3", () => {
  const plantBoth = () => { plant("alice", "ui.saved_themes", [THEME_ROW]); plant("bob", "ui.saved_themes", [BOB_ROW]); };
  it("X2: alice's pick passes the guard, the person becomes bob during the PUT, the PUT answers 409: the 409 re-read merges nothing of bob's", async () => {
    await mountPage(plantBoth);
    flipOnThemePut = true;
    fireEvent.click(screen.getByRole("radio", { name: "Light" }));
    await settle(800);
    expect(getAppearance().saved.map((t) => t.name)).not.toContain("BobsSecretTheme");
    expect(document.body.textContent).not.toContain("BobsSecretTheme");
  });
  it("X2b: the 409 for the same person still re-reads (the page shows the latest values)", async () => {
    await mountPage(() => { plant("alice", "ui.theme", "dark"); plant("alice", "ui.saved_themes", [THEME_ROW]); });
    store.set("alice|ui.theme", { value: "dark", version: 9 }); // another browser wrote first: the page's row version is stale
    fireEvent.click(screen.getByRole("radio", { name: "Light" }));
    await waitFor(() => expect(document.body.textContent).toMatch(/Changed on another browser/));
    expect(getAppearance().look.theme).toBe("dark");
  });
  it("X5: the re-read's whoami is unreadable (401) while the read is served as bob: nothing of bob's is merged", async () => {
    await mountPage(plantBoth);
    who = "bob";
    whoamiOutAt = 2; // call 1 = the guard (bob); the re-read's whoami (2+) is unreadable
    fireEvent.click(screen.getByRole("radio", { name: "Light" }));
    await waitFor(() => expect(stale).toBe(1));
    await settle(500);
    expect(getAppearance().saved.map((t) => t.name)).not.toContain("BobsSecretTheme");
    expect(document.body.textContent).not.toContain("BobsSecretTheme");
  });
  it("X6: refused as bob, but alice is back for the re-read (whoami alice before and after, read served as alice): her own list is loaded again", async () => {
    await mountPage(plantBoth);
    who = "bob";
    whoamiSeq = ["bob", "alice", "alice"];
    onRead = () => { who = "alice"; };
    fireEvent.click(screen.getByRole("radio", { name: "Light" }));
    await waitFor(() => expect(stale).toBe(1));
    await settle(500);
    expect(getAppearance().saved.map((t) => t.name)).toEqual(["Work"]);
  });
});
