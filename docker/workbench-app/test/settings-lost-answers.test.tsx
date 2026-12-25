// rw-lost-answers-honest: Settings after a LOST answer. Every kind of row (a typed number, a choice, a switch, the hidden-suggestions row, a notification switch, an
// admin limits group, a reset) is saved with the answer lost (dropped connection, 502, 503, 504, a 200 that is an HTML page, no answer) in four states of the
// server: the write landed; it did not; another browser wrote a different value meanwhile; and the read that follows fails too. The screen reads the state again and says
// what it shows ("Saved", "Not saved: ...", "Changed on another browser. ...", or "may or may not"), never "Not saved" for a write that landed. Real refusals say what they said.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within } from "@testing-library/react";
import { App } from "../src/App";
import { Settings } from "../src/screens/settings/Settings";
import { setFetcher, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { READ_BACK_MS, SETTLE_DELAYS, WRITE_LIMIT } from "../src/lib/lost-answer";
import { afterLost, type Setting } from "../src/screens/settings/settings-data";

const j = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
const row = (o: Partial<Setting> & Pick<Setting, "key" | "type" | "section" | "label">): Setting => ({
  tier: "user", position: 10, help: "", default: null, env: null, validation: {}, editable: true, tag: "only_you", value: null, is_default: true, version: 0, ...o,
});
const KEYS = (): Setting[] => [
  row({ key: "ui.start_screen", type: "enum", section: "ui", label: "Start screen", validation: { enum: ["home", "library"] } }),
  row({ key: "refinery.brainstorm", type: "boolean", section: "refinery", label: "Brainstorm on my ideas", default: true, tag: "on_server" }),
  row({ key: "research.default_depth", type: "enum", section: "research", label: "Default research depth", default: "standard", validation: { enum: ["quick", "standard", "deep"] } }),
  row({ key: "research.ask_over_fetch", type: "integer", section: "research", position: 20, label: "Ask me before a run reads more than this many pages", validation: { min: 1, max: 200 } }),
  row({ key: "library.hidden_suggestions", type: "ref_list", section: "ui", position: 140, label: "Hidden suggestions", validation: { max_items: 100 } }),
  row({ key: "notify.informational", type: "boolean", section: "ui", position: 100, label: "Events about your work", default: true }),
];
type Group = { group: string; label: string; help: string; current: string; presets: { preset: string; label: string; help: string; values: unknown[] }[]; values: any[] };
const GROUPS = (): Group[] => [{
  group: "run_size", label: "How big a research run is", help: "", current: "standard",
  presets: ["small", "standard", "large"].map((p) => ({ preset: p, label: p[0].toUpperCase() + p.slice(1), help: "", values: [] })),
  values: [{ key: "research.max_fetch", label: "Pages retrieved per run", value: 24, is_default: true, min: 6, max: 60 }],
}];

type How = "drop" | "502" | "503" | "504" | "html200" | "hang";
type Plan = { method: string; path: RegExp; how: How; apply: boolean; elseWrites?: unknown; readDown?: boolean };
let stored: Map<string, { value: unknown; version: number }>;
let groups: Group[];
let plan: Plan | null = null;
let readDown = false;
let refuseNext: { status: number; body: unknown } | null = null;
let writes: string[] = [];
let admin = false;
let WHO = "u-alice";
let holdReads: Promise<void> | null = null;
let failFirstReads = 0; let hangReads = false;

function settingsList() {
  return KEYS().map((k) => { const st = stored.get(k.key); return { ...k, value: st ? st.value : null, is_default: !st, version: st?.version ?? 0 }; });
}
function applyWrite(method: string, path: string, body: any): Response {
  const lm = path.match(/^\/workbench\/settings\/admin\/limits\/([a-z_]+)$/);
  if (lm) {
    const g = groups.find((x) => x.group === lm[1])!;
    if (method === "PUT") { g.current = body.preset; g.values = g.values.map((v) => ({ ...v, value: body.preset === "small" ? 12 : 40, is_default: false })); }
    else { g.current = "standard"; g.values = g.values.map((v) => ({ ...v, value: 24, is_default: true })); }
    return j(g);
  }
  const key = decodeURIComponent(path.match(/^\/workbench\/settings\/([^/]+)$/)![1]);
  const k = KEYS().find((x) => x.key === key)!;
  const cur = stored.get(key)?.version ?? 0;
  if (method === "PUT") {
    stored.set(key, { value: body.value, version: cur + 1 });
    return j({ ...k, value: body.value, is_default: false, version: cur + 1 });
  }
  stored.delete(key);
  return j({ ...k, value: null, is_default: true, version: cur + 1 });
}
function connect() {
  setFetcher(async (url, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const [path] = url.split("?");
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (path === "/workbench/workspace/whoami") return j({ subject_sub: WHO, actor_sub: WHO, name: WHO });
    if (path === "/workbench/auth/me") return j({ mode: "forward-auth", kind: "user", subject_sub: WHO, name: WHO });
    if (method === "GET" && path === "/workbench/settings" && failFirstReads > 0 && writes.length > 0) { failFirstReads--; return j({ error: "bad gateway" }, 502); }
    if (method === "GET" && path === "/workbench/settings" && hangReads && writes.length > 0) return new Promise<Response>((_, no) => { init?.signal?.addEventListener("abort", () => no(new DOMException("aborted", "AbortError"))); });
    if (method === "GET" && holdReads && path === "/workbench/settings") await holdReads;
    if (method === "GET" && readDown && (path === "/workbench/settings" || path === "/workbench/settings/admin" || path === "/workbench/settings/admin/limits")) return j({ error: "bad gateway" }, 502);
    if (path === "/workbench/settings" && method === "GET") return j({ admin, settings: settingsList() });
    if (path === "/workbench/settings/admin" && method === "GET") return j({ settings: [row({ key: "research.max_fetch", tier: "admin", type: "integer", section: "research", label: "ADMINONLY Pages", default: 24, editable: false, tag: "admin_all" })] });
    if (path === "/workbench/settings/admin/limits" && method === "GET") return j({ groups });
    if (path === "/workbench/settings/admin/limits/log") return j({ log: [] });
    if ((method === "PUT" || method === "DELETE") && path.startsWith("/workbench/settings")) {
      writes.push(`${method} ${path}`);
      if (refuseNext) { const r = refuseNext; refuseNext = null; return j(r.body, r.status); }
      if (plan && plan.method === method && plan.path.test(path)) {
        const p = plan; plan = null;
        if (p.apply) applyWrite(method, path, body);
        if (p.elseWrites) { const [key, v] = p.elseWrites as [string, unknown]; stored.set(key, { value: v, version: (stored.get(key)?.version ?? 0) + 1 }); }
        if (p.readDown) readDown = true;
        if (p.how === "drop") throw new TypeError("Failed to fetch");
        if (p.how === "html200") return new Response("<html><body>Sign in</body></html>", { status: 200, headers: { "content-type": "text/html" } });
        if (p.how === "hang") return new Promise<Response>((_, no) => { init?.signal?.addEventListener("abort", () => no(new DOMException("aborted", "AbortError"))); });
        return j({ error: "gateway" }, Number(p.how));
      }
      return applyWrite(method, path, body);
    }
    return j({}, 404);
  });
}
const open = async (as: boolean, nav: string | number) => {
  admin = as; connect();
  window.history.pushState({}, "", "/settings");
  render(<App />);
  await screen.findByTestId("settings"); await screen.findByTestId("spanel");
  if (typeof nav === "number") fireEvent.click(within(screen.getByTestId("snav")).getAllByRole("button")[nav]);
  else fireEvent.click(await screen.findByRole("button", { name: nav }));
};
beforeEach(() => {
  cleanup(); clearRequestLog(); resetState();
  stored = new Map(); groups = GROUPS(); WHO = "u-alice"; holdReads = null; failFirstReads = 0; hangReads = false; READ_BACK_MS.ms = 12000; plan = null; readDown = false; refuseNext = null; writes = []; SETTLE_DELAYS.ms = [0, 5, 10]; WRITE_LIMIT.ms = 60;
  document.documentElement.removeAttribute("data-theme");
  window.localStorage.clear(); window.sessionStorage.clear(); window.history.pushState({}, "", "/");
});
afterEach(() => { cleanup(); SETTLE_DELAYS.ms = [0, 2500, 6000]; WRITE_LIMIT.ms = 30000; });

const HOWS: How[] = ["drop", "502", "503", "504", "html200", "hang"];
const NOT_SAVED_CLAIM = /Not saved/;

// one kind of row: how to open it, what the person does, what the row shows, what the server must hold
type Kind = { name: string; nav: string; admin?: boolean; method: "PUT" | "DELETE"; path: RegExp; seed?: () => void; act: () => void; saved: () => HTMLElement; err: () => HTMLElement | null; holds: () => boolean; other: [string, unknown] };
const field = (key: string) => screen.getByTestId("setting-" + key);
const KINDS: Kind[] = [
  { name: "a typed number", nav: "Research defaults", method: "PUT", path: /ask_over_fetch$/,
    act: () => { const i = within(field("research.ask_over_fetch")).getByTestId("control") as HTMLInputElement; fireEvent.change(i, { target: { value: "50" } }); fireEvent.blur(i); },
    saved: () => screen.getByTestId("saved-research.ask_over_fetch"), err: () => screen.queryByTestId("error-research.ask_over_fetch"), holds: () => stored.get("research.ask_over_fetch")?.value === 50, other: ["research.ask_over_fetch", 77] },
  { name: "a choice", nav: "Research defaults", method: "PUT", path: /default_depth$/,
    act: () => { fireEvent.click(within(field("research.default_depth")).getByLabelText("deep")); },
    saved: () => screen.getByTestId("saved-research.default_depth"), err: () => screen.queryByTestId("error-research.default_depth"), holds: () => stored.get("research.default_depth")?.value === "deep", other: ["research.default_depth", "quick"] },
  { name: "a switch", nav: "Research defaults", method: "PUT", path: /brainstorm$/,
    act: () => fireEvent.click(within(field("refinery.brainstorm")).getByTestId("control")),
    saved: () => screen.getByTestId("saved-refinery.brainstorm"), err: () => screen.queryByTestId("error-refinery.brainstorm"), holds: () => stored.get("refinery.brainstorm")?.value === false, other: ["refinery.brainstorm", true] },
  { name: "a reset to the default", nav: "Research defaults", method: "DELETE", path: /ask_over_fetch$/,
    seed: () => stored.set("research.ask_over_fetch", { value: 50, version: 4 }),
    act: () => fireEvent.click(within(field("research.ask_over_fetch")).getByText("Back to default")),
    saved: () => screen.getByTestId("saved-research.ask_over_fetch"), err: () => screen.queryByTestId("error-research.ask_over_fetch"), holds: () => !stored.has("research.ask_over_fetch"), other: ["research.ask_over_fetch", 61] },
  { name: "the hidden-suggestions row", nav: "Library and Recently viewed", method: "DELETE", path: /hidden_suggestions$/,
    seed: () => stored.set("library.hidden_suggestions", { value: [{ kind: "topic", id: "t" }], version: 3 }),
    act: () => fireEvent.click(screen.getByTestId("hidden-show-again")),
    saved: () => screen.getByTestId("saved-library.hidden_suggestions"), err: () => screen.queryByTestId("error-library.hidden_suggestions"), holds: () => !stored.has("library.hidden_suggestions"), other: ["library.hidden_suggestions", [{ kind: "gap", id: "x" }]] },
  { name: "a notification switch", nav: "Notifications", method: "PUT", path: /notify\.informational$/,
    act: () => fireEvent.click(within(field("notify.informational")).getByTestId("control")),
    saved: () => screen.getByTestId("saved-notify.informational"), err: () => screen.queryByTestId("error-notify.informational"), holds: () => stored.get("notify.informational")?.value === false, other: ["notify.informational", true] },
];
const ready = async (k: Kind) => { k.seed?.(); await open(!!k.admin, k.nav); await waitFor(() => expect(screen.getByTestId("spanel")).toBeTruthy()); };

describe("every kind of row: the write landed and the answer was lost", () => {
  for (const k of KINDS) for (const how of HOWS) {
    it(`${k.name}, ${how}: Saved, the server holds it, no Not saved, one write`, async () => {
      await ready(k);
      plan = { method: k.method, path: k.path, how, apply: true };
      k.act();
      await waitFor(() => expect(k.saved().textContent).toBe("Saved"), { timeout: 4000 });
      expect(k.err()).toBeNull();
      expect(document.body.textContent).not.toMatch(NOT_SAVED_CLAIM);
      expect(k.holds()).toBe(true);
      expect(writes.length).toBe(1);
    });
  }
});

describe("every kind of row: the write did not land and the answer was lost", () => {
  for (const k of KINDS) for (const how of ["drop", "502", "html200"] as How[]) {
    it(`${k.name}, ${how}: Not saved after reading, never Saved`, async () => {
      await ready(k);
      plan = { method: k.method, path: k.path, how, apply: false };
      k.act();
      await waitFor(() => expect(k.err()).toBeTruthy(), { timeout: 4000 });
      expect(k.err()!.textContent).toMatch(/^Not saved: (could not reach the server|the server could not complete this|the answer could not be read)$/);
      expect(k.saved().textContent).toBe("");
      expect(k.holds()).toBe(false);
    });
  }
});

describe("another browser wrote a different value before the answer was lost", () => {
  for (const k of KINDS) {
    it(`${k.name}: says it changed on another browser, not Saved and not Not saved`, async () => {
      await ready(k);
      plan = { method: k.method, path: k.path, how: "502", apply: false, elseWrites: k.other };
      k.act();
      await waitFor(() => expect(k.err()).toBeTruthy(), { timeout: 4000 });
      expect(k.err()!.textContent).toBe("Changed on another browser. Showing the latest value.");
      expect(k.saved().textContent).toBe("");
    });
  }
});

describe("the read that follows fails too: may or may not, never a flat Not saved", () => {
  for (const k of KINDS) for (const apply of [true, false]) {
    it(`${k.name}, landed=${apply}: says may or may not`, async () => {
      await ready(k);
      plan = { method: k.method, path: k.path, how: "502", apply, readDown: true };
      k.act();
      await waitFor(() => expect(k.err()).toBeTruthy(), { timeout: 4000 });
      expect(k.err()!.textContent).toBe("The answer did not come back, so this may or may not have been saved. Reload the page to see what is saved.");
      expect(k.saved().textContent).toBe("");
      expect(document.body.textContent).not.toMatch(NOT_SAVED_CLAIM);
    });
  }
});

describe("the page is handed to another person while the read-back is out", () => {
  it("a typed number: alice's lost answer is read back for alice; bob's page shows nothing of it and sends nothing", async () => {
    admin = false; connect();
    const view = render(<Settings subject="u-alice" whoAnswered />);
    await screen.findByTestId("spanel");
    fireEvent.click(await screen.findByRole("button", { name: "Research defaults" }));
    plan = { method: "PUT", path: /ask_over_fetch$/, how: "502", apply: true };
    let release!: () => void;
    const act1 = () => { const i = within(field("research.ask_over_fetch")).getByTestId("control") as HTMLInputElement; fireEvent.change(i, { target: { value: "50" } }); fireEvent.blur(i); };
    holdReads = new Promise<void>((r) => { release = r; });
    act1();
    await waitFor(() => expect(writes.length).toBe(1));
    WHO = "u-bob"; stored.clear(); resetState();
    view.rerender(<Settings subject="u-bob" whoAnswered />);
    release(); holdReads = null;
    await new Promise((r) => setTimeout(r, 300));
    expect(document.body.textContent).not.toMatch(/may or may not|Not saved|Changed on another browser/);
    expect(writes.length).toBe(1);
    expect(document.body.textContent).not.toMatch(/Set by you/); // alice's stored 50 was not merged into the page that is now bob's
  });
});

describe("afterLost judges the person after the read-back too", () => {
  it("another person on the page by the time the read answers: nothing is judged", async () => {
    connect();
    const w = { turn: 1, epoch: 1, subject: "u-alice" };
    let now = w;
    const p = afterLost(KEYS()[3], { value: 50 }, w, () => now);
    now = { ...w, turn: 2 };
    expect(await p).toEqual({ kind: "other" });
    expect(await afterLost(KEYS()[3], { value: 50 }, w, () => w)).toMatchObject({ kind: "refused" });
  });
});

describe("a real refusal says what it said before", () => {
  it("a 409 on a typed number: Changed on another browser", async () => {
    const k = KINDS[0]; await ready(k);
    refuseNext = { status: 409, body: { error: "the setting changed since it was read" } };
    k.act();
    await waitFor(() => expect(k.err()!.textContent).toBe("Changed on another browser. Showing the latest value."));
  });
  it("a 400 on a typed number keeps the server's own words and does not read again", async () => {
    const k = KINDS[0]; await ready(k);
    refuseNext = { status: 400, body: { error: "research.ask_over_fetch: must be at most 24" } };
    k.act();
    await waitFor(() => expect(k.err()!.textContent).toBe("Not saved: research.ask_over_fetch: must be at most 24"));
    expect(writes.length).toBe(1);
  });
  it("a 403 on a switch says you are not allowed", async () => {
    const k = KINDS[5]; await ready(k);
    refuseNext = { status: 403, body: { error: "permission denied for table user_settings" } };
    k.act();
    await waitFor(() => expect(k.err()!.textContent).toBe("Not saved: you are not allowed to do this"));
    expect(document.body.textContent).not.toMatch(/permission denied/);
  });
});

describe("the admin research limits", () => {
  const lim = () => screen.getByTestId("limits-saved-run_size");
  const limErr = () => screen.queryByTestId("limits-error-run_size");
  const preset = () => fireEvent.click(screen.getByTestId("preset-run_size-small"));
  const resetGroup = () => { fireEvent.click(screen.getByTestId("limits-reset-run_size")); fireEvent.click(screen.getByTestId("limits-confirm-yes-run_size")); };
  const openLimits = async () => { await open(true, "Research limits"); await screen.findByTestId("limits"); await screen.findByTestId("limits-now-run_size"); };
  for (const how of HOWS) {
    it(`a preset, ${how}, landed: Saved and the group shows it`, async () => {
      await openLimits();
      plan = { method: "PUT", path: /limits\/run_size$/, how, apply: true };
      preset();
      await waitFor(() => expect(lim().textContent).toBe("Saved"), { timeout: 4000 });
      expect(limErr()).toBeNull();
      expect(screen.getByTestId("limits-now-run_size").textContent).toMatch(/In force: Small/);
      expect(writes.length).toBe(1);
    });
  }
  it("a preset, 502, not landed: Not saved after reading", async () => {
    await openLimits();
    plan = { method: "PUT", path: /limits\/run_size$/, how: "502", apply: false };
    preset();
    await waitFor(() => expect(limErr()!.textContent).toBe("Not saved: the server could not complete this"), { timeout: 4000 });
    expect(lim().textContent).toBe("");
  });
  it("a preset, 502, the read fails too: may or may not", async () => {
    await openLimits();
    plan = { method: "PUT", path: /limits\/run_size$/, how: "502", apply: true, readDown: true };
    preset();
    await waitFor(() => expect(limErr()!.textContent).toBe("The answer did not come back, so this may or may not have been saved. Reload the page to see what is saved."), { timeout: 4000 });
  });
  it("a reset to the deployed defaults, drop, landed: Saved", async () => {
    groups[0].current = "small"; groups[0].values = groups[0].values.map((v) => ({ ...v, value: 12, is_default: false }));
    await openLimits();
    plan = { method: "DELETE", path: /limits\/run_size$/, how: "drop", apply: true };
    resetGroup();
    await waitFor(() => expect(lim().textContent).toBe("Saved"), { timeout: 4000 });
    expect(screen.getByTestId("limits-now-run_size").textContent).toMatch(/In force: Standard/);
  });
  it("a reset, 504, not landed: Not saved", async () => {
    groups[0].current = "small"; groups[0].values = groups[0].values.map((v) => ({ ...v, value: 12, is_default: false }));
    await openLimits();
    plan = { method: "DELETE", path: /limits\/run_size$/, how: "504", apply: false };
    resetGroup();
    await waitFor(() => expect(limErr()!.textContent).toBe("Not saved: the server could not complete this"), { timeout: 4000 });
  });
  it("another admin chose another preset meanwhile: Changed on another browser", async () => {
    await openLimits();
    plan = { method: "PUT", path: /limits\/run_size$/, how: "502", apply: false };
    groups[0].current = "large";
    preset();
    await waitFor(() => expect(limErr()!.textContent).toBe("Changed on another browser. Showing the latest value."), { timeout: 4000 });
  });
});

describe("a 408 or 499 is a lost answer: the cause text is the server's trouble, not 'did not accept'", () => {
  for (const code of ["408", "499"]) {
    it(`a typed number answered ${code}, the read shows the old value: "Not saved: the server could not complete this"`, async () => {
      const k = KINDS[0];
      await ready(k);
      plan = { method: k.method, path: k.path, how: code as never, apply: false };
      k.act();
      await waitFor(() => expect(k.err()?.textContent).toBe("Not saved: the server could not complete this"), { timeout: 4000 });
    });
    it(`a typed number answered ${code}, it landed: Saved`, async () => {
      const k = KINDS[0];
      await ready(k);
      plan = { method: k.method, path: k.path, how: code as never, apply: true };
      k.act();
      await waitFor(() => expect(k.saved().textContent).toBe("Saved"), { timeout: 4000 });
    });
  }
});

describe("late and flaky read-backs", () => {
  const k = KINDS[0];
  it("landed, the read fails once then answers: Saved, not may-or-may-not (untilKnown tries again)", async () => {
    await ready(k);
    plan = { method: k.method, path: k.path, how: "502", apply: true };
    failFirstReads = 1;
    k.act();
    await waitFor(() => expect(k.saved().textContent).toBe("Saved"), { timeout: 4000 });
    expect(k.err()).toBeNull();
  });
  it("landed, the read fails twice then answers: Saved", async () => {
    await ready(k);
    plan = { method: k.method, path: k.path, how: "502", apply: true };
    failFirstReads = 2;
    k.act();
    await waitFor(() => expect(k.saved().textContent).toBe("Saved"), { timeout: 4000 });
  });
  it("landed, the read fails three times: may or may not (three tries, then it stops)", async () => {
    await ready(k);
    plan = { method: k.method, path: k.path, how: "502", apply: true };
    failFirstReads = 3;
    k.act();
    await waitFor(() => expect(k.err()?.textContent).toMatch(/may or may not/), { timeout: 4000 });
  });
  it("landed, the read never answers: cut at the read limit, may or may not; the row is not stuck on saving", async () => {
    await ready(k);
    READ_BACK_MS.ms = 40;
    plan = { method: k.method, path: k.path, how: "502", apply: true };
    hangReads = true;
    k.act();
    await waitFor(() => expect(k.err()?.textContent).toBe("The answer did not come back, so this may or may not have been saved. Reload the page to see what is saved."), { timeout: 4000 });
    expect(k.saved().textContent).toBe("");
  });
});
