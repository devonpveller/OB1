// Settings person guards, round 2 (rwr-settings-guards-r2): the five Settings writes that were judged only by the turn epoch() - HiddenSuggestions
// "Show them again", the admin research limits (LimitsPanel), a Notifications switch, the Attention panel and the Appearance "Workbench default"
// chain (two awaited writes) - now follow the person guard of Field: ask whoami before the write, and judge the page again (turn, state epoch,
// subject) after EACH awaited write, before anything is shown or merged. A different or signed-out person gets nothing.
// One fake back end for all five (the person is whoever `who` says AT THE MOMENT A REQUEST ARRIVES, so a request that goes out under the next person
// is seen in `sent`). Per site: a person who changed before the click was heard, a whoami answered late with another person, a write whose answer lands
// after the state moved, a hand-over to bob, a signed-out whoami with a hostile body, and the same-person happy path (409 included).
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within, act } from "@testing-library/react";
import { Settings } from "../src/screens/settings/Settings";
import { setFetcher, requestLog, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { resetAppearance, chooseLook } from "../src/lib/appearance";
import { checkSignedIn } from "../src/screens/settings/settings-data";

type Row = Record<string, any>;
const R = (o: Row): Row => ({ position: 10, help: "", default: null, env: null, validation: {}, editable: true, tag: o.tier === "admin" ? "admin_all" : "only_you", read_by: "test", ...o });
const REGISTRY: Row[] = [
  R({ key: "ui.theme", tier: "user", type: "enum", section: "ui", position: 5, label: "Theme", default: "system", validation: { enum: ["light", "dark", "system"] } }),
  R({ key: "ui.accent", tier: "user", type: "enum", section: "ui", position: 6, label: "Accent colour", default: "teal", validation: { enum: ["teal", "indigo", "amber", "rose", "slate"] } }),
  R({ key: "ui.density", tier: "user", type: "enum", section: "ui", position: 7, label: "Density", default: "comfortable", validation: { enum: ["comfortable", "compact"] } }),
  R({ key: "ui.text_size", tier: "user", type: "enum", section: "ui", position: 8, label: "Text size", default: "14", validation: { enum: ["13", "14", "15", "16", "18"] } }),
  R({ key: "ui.saved_themes", tier: "user", type: "theme_list", section: "ui", position: 50, label: "Saved themes", validation: { max_items: 10 } }),
  R({ key: "ui.start_screen", tier: "user", type: "enum", section: "ui", position: 30, label: "Start screen", validation: { enum: ["home", "documents", "research"] } }),
  R({ key: "notify.new_result", tier: "user", type: "boolean", section: "ui", position: 10, label: "New result", default: true }),
  R({ key: "library.hidden_suggestions", tier: "user", type: "ref_list", section: "ui", position: 20, label: "Hidden suggestions" }),
  R({ key: "research.community_allowed", tier: "admin", type: "boolean", section: "research", position: 10, label: "Community sources", default: true }),
];
const SUBS = { alice: "u-alice", bob: "u-bob" } as const;
type Person = keyof typeof SUBS;
const HOSTILE = "database says: relation user_settings does not exist at 10.1.2.3";
const SENTENCE = /could not confirm who is signed in/i;

let who: Person;
let isAdmin: boolean;
const store = new Map<string, { value: unknown; version: number }>();
const tomb = new Map<string, number>();
const attn = new Map<string, string>();
const limitsNow = new Map<string, string>();
let sent: { who: Person; method: string; url: string; body: any }[] = [];
let holds: { frag: string; method: string; gate: Promise<void>; release: () => void }[] = [];
let whoamiOut: { status: number } | null = null;
let failAfterHold: number | null = null; // a held write answers this status once released (the server refused it after the page had gone on)

const keyOwner = (k: Row, p: Person) => (k.tier === "admin" ? "*" : p);
const outRow = (k: Row, p: Person) => {
  const id = keyOwner(k, p) + "|" + k.key;
  const s = store.get(id);
  return { ...k, value: s ? s.value : null, is_default: !s, version: s?.version ?? tomb.get(id) ?? 0, updated_at: null };
};
const plant = (p: Person | "*", key: string, value: unknown) => { const id = p + "|" + key; store.set(id, { value, version: (store.get(id)?.version ?? tomb.get(id) ?? 0) + 1 }); };
const notice = { counted: "c", never_kept: "n", used_for: "u", private: "p", retention: "r", untracked: "" };
const attnBody = (p: Person) => ({ state: attn.get(p) ?? "off", asked: attn.has(p), rows: 0, untracked: [], notice });
const limitGroup = (cur: string) => ({ group: "run_size", label: "Run size", help: "", current: cur, presets: [{ preset: "small", label: "Small", help: "", values: [] }, { preset: "standard", label: "Standard", help: "", values: [] }], values: [] });

async function fetchFake(url: any, init?: any): Promise<Response> {
  const method = (init?.method ?? "GET").toUpperCase();
  const body = init?.body ? JSON.parse(String(init.body)) : undefined;
  const [path] = String(url).split("?");
  const j = (status: number, b: unknown) => new Response(JSON.stringify(b), { status });
  const arrived = who; // the person the server saw when the request arrived
  if (method !== "GET") sent.push({ who: arrived, method, url: path, body });
  const gate = async () => { for (const h of holds) if (method === h.method && path.includes(h.frag)) await h.gate; };
  if (path === "/workbench/workspace/whoami") {
    await gate(); // a held whoami answers with the person at the moment it is released: "answered late with another person"
    if (whoamiOut) return j(whoamiOut.status, { error: HOSTILE });
    return j(200, { subject_sub: SUBS[who], actor_sub: SUBS[who], name: who });
  }
  if (method === "GET" && path !== "/workbench/auth/me") await gate(); // a held read answers late (the Attention re-read)
  if (path === "/workbench/auth/me") return j(200, { mode: "forward-auth", signed_in: true, kind: "user", subject_sub: SUBS[who], name: who });
  const out = (status: number, b: unknown) => j(status, b);
  let res: Response | null = null;
  if (path === "/workbench/settings" && method === "GET") res = out(200, { admin: isAdmin, settings: REGISTRY.filter((k) => k.tier === "user").map((k) => outRow(k, arrived)) });
  else if (path === "/workbench/settings/admin" && method === "GET") res = isAdmin ? out(200, { settings: REGISTRY.filter((k) => k.tier === "admin").map((k) => outRow(k, arrived)) }) : out(403, { error: "no" });
  else if (path === "/workbench/settings/admin/limits" && method === "GET") res = out(200, { groups: [limitGroup(limitsNow.get("g") ?? "standard")] });
  else if (path === "/workbench/settings/admin/limits/run_size" && (method === "PUT" || method === "DELETE")) {
    limitsNow.set("g", method === "PUT" ? body.preset : "standard");
    res = out(200, limitGroup(limitsNow.get("g")!));
  } else if (path === "/workbench/contract/attention" && method === "GET") res = out(200, attnBody(arrived));
  else if (path === "/workbench/contract/attention/state" && method === "PUT") { attn.set(arrived, body.state); res = out(200, attnBody(arrived)); }
  else {
    const m = path.match(/^\/workbench\/settings\/(?:admin\/)?([^/]+)$/);
    if (m) {
      const key = decodeURIComponent(m[1]);
      const k = REGISTRY.find((r) => r.key === key && (path.includes("/admin/") ? r.tier === "admin" : r.tier === "user"));
      if (!k) return j(404, { error: "not a setting" });
      const id = keyOwner(k, arrived) + "|" + key;
      const cur = store.get(id)?.version ?? tomb.get(id) ?? 0;
      if (method === "PUT") {
        if (k.tier === "user" && body.version !== undefined && body.version !== cur) res = out(409, { error: "stale" });
        else { store.set(id, { value: body.value, version: cur + 1 }); res = out(200, outRow(k, arrived)); }
      } else if (method === "DELETE") {
        const q = new URLSearchParams(String(url).split("?")[1] ?? "");
        if (q.has("version") && Number(q.get("version")) !== cur) res = out(409, { error: "stale" });
        else { store.delete(id); tomb.set(id, cur + 1); res = out(200, outRow(k, arrived)); }
      }
    }
  }
  if (!res) return j(404, {});
  if (method !== "GET") await gate(); // the write reached the server (and was applied) before the page hears of it
  if (failAfterHold && method !== "GET") return j(failAfterHold, { error: HOSTILE });
  return res;
}

const hold = (frag: string, method: string) => { let release = () => {}; const gate = new Promise<void>((r) => { release = r; }); holds.push({ frag, method, gate, release }); return release; };
const settle = (ms = 350) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const ui = (p: Person) => <Settings subject={SUBS[p]} whoAnswered />;
const nav = async (name: string | RegExp) => { fireEvent.click(await screen.findByRole("button", { name })); };
const writes = () => sent.filter((s) => s.method !== "GET");

type Site = {
  name: string;
  admin?: boolean;
  plant: () => void;
  open: () => Promise<void>;
  go: () => Promise<void> | void;
  isWrite: (s: { method: string; url: string }) => boolean;
  holdOn: [string, string];
  shown: () => string; // what the page says about the answer (Saved, a message): must stay empty for an answer that is dropped
  okText: RegExp;
};
const row = (key: string) => screen.getByTestId("setting-" + key);
const SITES: Site[] = [
  {
    name: "HiddenSuggestions show again", plant: () => plant("alice", "library.hidden_suggestions", ["a", "b"]),
    open: async () => { await nav("Library and Recently viewed"); await screen.findByTestId("hidden-show-again"); },
    go: () => { fireEvent.click(screen.getByTestId("hidden-show-again")); },
    isWrite: (s) => s.method === "DELETE" && s.url.endsWith("/library.hidden_suggestions"), holdOn: ["library.hidden_suggestions", "DELETE"],
    shown: () => within(row("library.hidden_suggestions")).getByTestId("saved-library.hidden_suggestions").textContent ?? "", okText: /(?<!as )Saved(?! themes)/ /* the Library blurb (the canvas's words) says "not the same as Saved" */,
  },
  {
    name: "LimitsPanel preset", admin: true, plant: () => {},
    open: async () => { await nav(/Research limits/); await screen.findByTestId("limits-run_size"); },
    go: () => { fireEvent.click(screen.getByTestId("preset-run_size-small")); },
    isWrite: (s) => s.url.endsWith("/admin/limits/run_size"), holdOn: ["/admin/limits/run_size", "PUT"],
    shown: () => (screen.getByTestId("limits-saved-run_size").textContent ?? "") + (screen.queryByTestId("limits-error-run_size")?.textContent ?? ""), okText: /(?<!as )Saved(?! themes)/ /* the Library blurb (the canvas's words) says "not the same as Saved" */,
  },
  {
    name: "Notifications switch", plant: () => {},
    open: async () => { await nav("Notifications"); await screen.findByTestId("notifications"); },
    go: () => { fireEvent.click(within(row("notify.new_result")).getByTestId("control")); },
    isWrite: (s) => s.method === "PUT" && s.url.endsWith("/notify.new_result"), holdOn: ["notify.new_result", "PUT"],
    shown: () => (within(row("notify.new_result")).getByTestId("saved-notify.new_result").textContent ?? "") + (screen.queryByTestId("error-notify.new_result")?.textContent ?? ""), okText: /(?<!as )Saved(?! themes)/ /* the Library blurb (the canvas's words) says "not the same as Saved" */,
  },
  {
    name: "Attention switch on", plant: () => {},
    open: async () => { await nav("Attention"); await screen.findByTestId("attention-ask"); },
    go: () => { fireEvent.click(screen.getByTestId("attention-yes")); },
    isWrite: (s) => s.url.endsWith("/contract/attention/state"), holdOn: ["/contract/attention/state", "PUT"],
    shown: () => screen.queryByTestId("attention-msg")?.textContent ?? "", okText: /Attention tracking is on/,
  },
];
const APPEARANCE: Site = {
  name: "Appearance Workbench default", plant: () => { plant("alice", "ui.theme", "dark"); plant("alice", "ui.start_screen", "documents"); },
  open: async () => { await nav("Appearance"); await screen.findByTestId("appearance"); await waitFor(() => expect((screen.getByRole("button", { name: "Workbench default" }) as HTMLButtonElement).disabled).toBe(false)); },
  go: () => { fireEvent.click(screen.getByRole("button", { name: "Workbench default" })); },
  isWrite: (s) => s.method === "DELETE", holdOn: ["ui.theme", "DELETE"],
  shown: () => screen.queryByTestId("ap-error")?.textContent ?? "", okText: /^$/,
};
const ALL = [...SITES, APPEARANCE];

beforeEach(() => {
  cleanup(); clearRequestLog(); resetState(); resetAppearance();
  store.clear(); tomb.clear(); attn.clear(); limitsNow.clear();
  who = "alice"; isAdmin = false; sent = []; holds = []; whoamiOut = null; failAfterHold = null;
  window.localStorage.clear(); window.sessionStorage.clear(); window.history.pushState({}, "", "/");
  setFetcher(fetchFake);
});
afterEach(() => { holds.forEach((h) => h.release()); cleanup(); });

async function mount(site: Site, p: Person = "alice") {
  isAdmin = site.admin === true;
  site.plant();
  const view = render(ui(p));
  await screen.findByTestId("spanel");
  await site.open();
  sent = []; clearRequestLog();
  return view;
}

describe.each(ALL)("$name", (site) => {
  it("the person is already bob but the page has not heard (a sign-in in another tab): nothing is sent, nothing changes", async () => {
    await mount(site);
    who = "bob";
    await site.go();
    await settle();
    expect(writes()).toEqual([]);
    expect([...store.keys()].filter((k) => k.startsWith("u-bob") || k.startsWith("bob"))).toEqual([]);
  });

  it("whoami is answered late with another person: nothing is sent for the click that was made as alice", async () => {
    await mount(site);
    const release = hold("/workbench/workspace/whoami", "GET");
    await site.go();
    await settle(100);
    who = "bob"; // the held answer will say bob
    release();
    await settle();
    expect(writes()).toEqual([]);
  });

  it("the signed-out person (whoami refused, hostile body): nothing is sent and one plain sentence says why, never the server's text", async () => {
    await mount(site);
    whoamiOut = { status: 401 };
    await site.go();
    await settle();
    expect(writes()).toEqual([]);
    expect(document.body.textContent).toMatch(SENTENCE);
    expect(document.body.textContent).not.toMatch(/database says|user_settings|10\.1\.2\.3/);
  });
});

describe.each(SITES)("$name (one awaited write)", (site) => {
  it("the state moves while the write is in flight (another sign-in, same subject): its answer is dropped, nothing says Saved or is merged", async () => {
    await mount(site);
    const release = hold(site.holdOn[0], site.holdOn[1]);
    await site.go();
    await waitFor(() => expect(writes().filter(site.isWrite).length).toBe(1));
    act(() => { resetState(); });
    release();
    await settle();
    expect(document.body.textContent ?? "").not.toMatch(site.okText);
  });

  it("the page is handed to bob while alice's write is in flight: bob's page shows nothing of her answer and no second write goes out", async () => {
    const view = await mount(site);
    const release = hold(site.holdOn[0], site.holdOn[1]);
    await site.go();
    await waitFor(() => expect(writes().filter(site.isWrite).length).toBe(1));
    who = "bob"; resetState();
    view.rerender(ui("bob"));
    release();
    await settle();
    expect(writes().filter(site.isWrite).map((w) => w.who)).toEqual(["alice"]);
    expect(document.body.textContent ?? "").not.toMatch(site.okText);
  });

  it("the same person, no switch: it saves once, under alice, and says so", async () => {
    await mount(site);
    await site.go();
    await waitFor(() => expect(writes().filter(site.isWrite).length).toBe(1));
    expect(writes().filter(site.isWrite).map((w) => w.who)).toEqual(["alice"]);
    await waitFor(() => expect(document.body.textContent ?? "").toMatch(site.okText));
  });
});

describe("a stale version is still 'Changed on another browser' for the same person", () => {
  it("HiddenSuggestions", async () => {
    await mount(SITES[0]);
    plant("alice", "library.hidden_suggestions", ["a", "b", "c"]); // another browser changed it meanwhile
    SITES[0].go();
    await waitFor(() => expect(screen.getByTestId("error-library.hidden_suggestions").textContent).toMatch(/Changed on another browser/));
  });
  it("Notifications", async () => {
    await mount(SITES[2]);
    plant("alice", "notify.new_result", false);
    SITES[2].go();
    await waitFor(() => expect(screen.getByTestId("error-notify.new_result").textContent).toMatch(/Changed on another browser/));
  });
});

describe("Appearance Workbench default: the chain of two writes", () => {
  it("the person changes between resetToWorkbenchDefault and the start-screen reset: the second write is NOT sent", async () => {
    await mount(APPEARANCE);
    const release = hold("ui.theme", "DELETE"); // the look-key write is applied, its answer held
    APPEARANCE.go();
    await waitFor(() => expect(writes().filter((w) => w.url.endsWith("/ui.theme")).length).toBe(1));
    who = "bob"; // a sign-in elsewhere; the page was not told (no new subject, no reset of the appearance)
    release();
    await settle(500);
    expect(writes().map((w) => [w.who, w.method, w.url])).toEqual([["alice", "DELETE", "/workbench/settings/ui.theme"]]);
    expect(requestLog().filter((r) => r.method === "DELETE" && r.url.includes("ui.start_screen"))).toEqual([]);
  });
  it("the same person: both writes go out under alice, the look first and the start screen second", async () => {
    await mount(APPEARANCE);
    APPEARANCE.go();
    await waitFor(() => expect(writes().length).toBe(2));
    expect(writes().map((w) => [w.who, w.url])).toEqual([["alice", "/workbench/settings/ui.theme"], ["alice", "/workbench/settings/ui.start_screen"]]);
  });
});


// ---- fix round 1 (tester attempt 1) ----
// F1: resetToWorkbenchDefault queues its DELETEs behind an in-flight theme pick; the queued write is judged (whoami + page) right before it LEAVES.
describe("Appearance: a look-key DELETE queued behind an in-flight theme pick (F1)", () => {
  it("the server person becomes bob (page not told) while the DELETE waits: nothing goes out under bob", async () => {
    plant("bob", "ui.theme", "light"); plant("bob", "ui.theme", "dark"); // bob's version 2 = alice's after her pick
    await mount(APPEARANCE);
    const release = hold("ui.theme", "PUT");
    act(() => { void chooseLook({ theme: "light" }, async () => null); }); // the radio's own call
    await waitFor(() => expect(writes().filter((w) => w.method === "PUT").length).toBe(1));
    APPEARANCE.go(); // Workbench default while the pick is in flight: whoami says alice, the DELETE waits behind the held PUT
    await settle(200);
    who = "bob";
    release();
    await settle(500);
    expect(writes().filter((w) => w.who === "bob")).toEqual([]);
    expect(store.get("bob|ui.theme")?.value).toBe("dark");
  });
  it("the state moves (resetState, same subject) while the DELETE waits: it is not sent", async () => {
    await mount(APPEARANCE);
    const release = hold("ui.theme", "PUT");
    act(() => { void chooseLook({ theme: "light" }, async () => null); });
    await waitFor(() => expect(writes().filter((w) => w.method === "PUT").length).toBe(1));
    APPEARANCE.go();
    await settle(200);
    act(() => { resetState(); });
    release();
    await settle(500);
    expect(writes().filter((w) => w.method === "DELETE")).toEqual([]);
  });
});

// F2: the four other Appearance writes (a pick, Save theme, Apply, Delete) are judged the same way.
const THEME_ROW = { name: "Work", theme: "dark", accent: "rose", density: "compact", text_size: "18" };
type AWrite = { name: string; plantMore?: () => void; go: () => Promise<void> | void; isWrite: (w: { method: string; url: string }) => boolean };
const AW: AWrite[] = [
  { name: "a theme pick", go: () => { fireEvent.click(screen.getByRole("radio", { name: "Light" })); }, isWrite: (w) => w.url.endsWith("/ui.theme") },
  {
    name: "Save as theme", go: () => { fireEvent.change(screen.getByLabelText("Name for this theme"), { target: { value: "Mine" } }); fireEvent.click(screen.getByRole("button", { name: "Save as theme" })); },
    isWrite: (w) => w.url.endsWith("/ui.saved_themes"),
  },
  { name: "Apply a saved theme", plantMore: () => { plant("alice", "ui.saved_themes", [THEME_ROW]); plant("bob", "ui.saved_themes", [THEME_ROW]); }, go: () => { fireEvent.click(screen.getByRole("button", { name: "Apply Work" })); }, isWrite: (w) => w.method === "PUT" },
  { name: "Delete a saved theme", plantMore: () => { plant("alice", "ui.saved_themes", [THEME_ROW]); plant("bob", "ui.saved_themes", [THEME_ROW]); }, go: () => { fireEvent.click(screen.getByRole("button", { name: "Delete Work" })); }, isWrite: (w) => w.url.endsWith("/ui.saved_themes") },
];
describe.each(AW)("Appearance $name (F2)", (aw) => {
  const open = async () => {
    aw.plantMore?.();
    await mount({ ...APPEARANCE, plant: () => {} });
    await waitFor(() => expect(screen.getByRole("radio", { name: "Light" })).toBeTruthy());
    await settle(100);
    sent = []; clearRequestLog();
  };
  it("the person is already bob but the page has not heard: nothing is sent", async () => {
    await open();
    who = "bob";
    await aw.go();
    await settle();
    expect(writes()).toEqual([]);
  });
  it("whoami is answered late with another person: nothing is sent", async () => {
    await open();
    const release = hold("/workbench/workspace/whoami", "GET");
    await aw.go();
    await settle(100);
    who = "bob";
    release();
    await settle();
    expect(writes()).toEqual([]);
  });
  it("the state moves while whoami is out (still alice): nothing is sent", async () => {
    await open();
    const release = hold("/workbench/workspace/whoami", "GET");
    await aw.go();
    await settle(100);
    act(() => { resetState(); });
    release();
    await settle();
    expect(writes()).toEqual([]);
  });
  it("a signed-out whoami (hostile body): nothing is sent, one plain sentence, none of the server's text", async () => {
    await open();
    whoamiOut = { status: 401 };
    await aw.go();
    await settle();
    expect(writes()).toEqual([]);
    expect(document.body.textContent).toMatch(SENTENCE);
    expect(document.body.textContent).not.toMatch(/database says|user_settings|10\.1\.2\.3/);
  });
  it("the same person: it is sent under alice", async () => {
    await open();
    await aw.go();
    await waitFor(() => expect(writes().filter(aw.isWrite).length).toBeGreaterThan(0));
    expect(writes().every((w) => w.who === "alice")).toBe(true);
  });
});
describe("Appearance: a second pick queued behind a held first pick (F2)", () => {
  it("the server person becomes bob while the second waits: only alice's first write goes out", async () => {
    await mount({ ...APPEARANCE, plant: () => {} });
    await waitFor(() => expect(screen.getByRole("radio", { name: "Light" })).toBeTruthy());
    await settle(100); sent = []; clearRequestLog();
    const release = hold("ui.theme", "PUT");
    fireEvent.click(screen.getByRole("radio", { name: "Light" }));
    await waitFor(() => expect(writes().length).toBe(1));
    fireEvent.click(screen.getByRole("radio", { name: "Dark" })); // queued on the same key
    await settle(100);
    who = "bob";
    release();
    await waitFor(() => expect(writes().length).toBeGreaterThan(0)); // rw-app-gate-under-load: the thing happened (an event), then the wait proves nothing more follows
    await settle(500);
    expect(writes().map((w) => [w.who, w.body?.value])).toEqual([["alice", "light"]]);
  });
});

// F3: guards that no test killed. (a) Attention's re-read, (b) Attention's catch path, (c) checkSignedIn's page check after whoami.
describe("Attention: the guards around the re-read and the failure path (F3)", () => {
  it("the state moves while the re-read is out: its answer is not merged (the page still asks)", async () => {
    await mount(SITES[3]);
    const release = hold("/contract/attention", "GET");
    await SITES[3].go();
    await waitFor(() => expect(writes().length).toBe(1));
    await settle(100); // the PUT answered, the re-read GET is held
    act(() => { resetState(); });
    release();
    await settle();
    expect(screen.queryByTestId("attention-controls")).toBeNull();
    expect(screen.queryByTestId("attention-ask")).not.toBeNull();
  });
  it("the state moves while the write is in flight and the server then refuses it: no failure sentence is shown", async () => {
    await mount(SITES[3]);
    const release = hold("/contract/attention/state", "PUT");
    failAfterHold = 500;
    await SITES[3].go();
    await waitFor(() => expect(writes().length).toBe(1));
    act(() => { resetState(); });
    release();
    await settle();
    expect(screen.queryByTestId("attention-msg")?.textContent ?? "").toBe("");
  });
});
describe("checkSignedIn: the page is looked at again after whoami answers (F3, M8)", () => {
  it("whoami names the same person but the state epoch moved while it was out: 'other'", async () => {
    const w = { turn: 0, epoch: 5, subject: "u-alice" };
    let cur = { ...w };
    let release = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    setFetcher(async () => { await gate; return new Response(JSON.stringify({ subject_sub: "u-alice" }), { status: 200 }); });
    const p = checkSignedIn(w, () => cur);
    cur = { ...w, epoch: 6 };
    release();
    expect(await p).toBe("other");
  });
  it("and when nothing moved it is 'same'; an unreadable whoami with nothing moved is 'unknown'", async () => {
    const w = { turn: 0, epoch: 5, subject: "u-alice" };
    setFetcher(async () => new Response(JSON.stringify({ subject_sub: "u-alice" }), { status: 200 }));
    expect(await checkSignedIn(w, () => w)).toBe("same");
    setFetcher(async () => new Response("{}", { status: 401 }));
    expect(await checkSignedIn(w, () => w)).toBe("unknown");
  });
});
