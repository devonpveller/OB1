// Settings pickers in words and human units (rwr-set-pickers-r2, V13 fidelity; audit E-settings-6, E-settings-7, E-settings-8): every enum
// row shows the registry's WORDS (validation.labels), every number its unit and its choices (validation.options, unit, unit_divisor), a
// number with no choice list a field that says its unit and limits, 0 reads "Never" where the registry says so, a stored value the labels do
// not know still shows (and can be changed), and podcast.default_format is a picker of the person's own formats with their cast. Writes go
// through the existing guarded Settings write (checkSignedIn + sameWho in Field.apply): a mutant per new control kind.
// The fake back end: the settings routes as the real server answers them (versions, 409, the limits in words, 400 for a value outside the
// options) and the Cast routes from e2e/voices-fake.mjs (the module test/voices-drift.test.ts holds to the real server).
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { render, screen, fireEvent, cleanup, waitFor, within, act } from "@testing-library/react";
import { Settings } from "../src/screens/settings/Settings";
import { resetAppearance, getAppearance } from "../src/lib/appearance";
import { setFetcher, requestLog, clearRequestLog } from "../src/lib/api";
import { resetState, stateEpoch } from "../src/lib/state";
import { numberProblem, limitsText, valueWords, type Setting } from "../src/screens/settings/settings-data";
import { createFake } from "../e2e/voices-fake.mjs";

const row = (o: Partial<Setting> & Pick<Setting, "key" | "type" | "section" | "label">): Setting => ({
  tier: "user", position: 10, help: "", default: null, env: null, validation: {}, editable: true, tag: "only_you", value: null, is_default: true, version: 0, unit: null, unit_divisor: 1, ...o,
});
const J = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });

// ---- the registry rows slot 811 ships (init-settings-labels.sql section 3), as the settings route answers them ----
const DEPTH = row({ key: "research.default_depth", type: "enum", section: "research", position: 10, label: "How deep a run goes", default: "standard",
  validation: { enum: ["quick", "standard", "deep"], labels: { quick: "Quick", standard: "Standard", deep: "Deep" } } });
const STRICT = row({ key: "research.strictness", type: "enum", section: "research", position: 15, label: "How strict a run is", default: "balanced",
  validation: { enum: ["loose", "balanced", "strict"], labels: { loose: "Loose", balanced: "Balanced", strict: "Strict" } } });
const SOURCES = row({ key: "research.sources_default", type: "enum", section: "research", position: 18, label: "Sources for my research", default: "credible",
  validation: { enum: ["credible", "community"], labels: { credible: "Credible sources only", community: "Credible and community sources" } } });
const ASK = row({ key: "research.ask_over_fetch", type: "integer", section: "research", position: 20, label: "Ask me before a run reads more than", unit: "pages", validation: { min: 1, max: 200 } });
const REST = row({ key: "refinery.dormancy_days", type: "integer", section: "research", position: 30, label: "A quiet idea rests after", default: 14, unit: "days",
  validation: { min: 0, max: 365, labels: { "0": "Never" } } });
const WALL = row({ key: "research.max_wall_ms", type: "integer", section: "research", position: 40, label: "Time limit per run", default: 600000, unit: "minutes", unit_divisor: 60000,
  validation: { min: 60000, max: 1800000 } });
const RECENT = row({ key: "library.recent_size", type: "integer", section: "ui", position: 50, label: "Recently viewed keeps", default: 8, unit: "items",
  validation: { min: 5, max: 15, options: [5, 8, 10, 15], labels: { "5": "5 items", "8": "8 items", "10": "10 items", "15": "15 items" } } });
const FAR = row({ key: "library.how_far_out", type: "integer", section: "ui", position: 60, label: "How far out the Library looks", default: 2, unit: "steps",
  validation: { min: 1, max: 2, options: [1, 2], labels: { "1": "1 step", "2": "2 steps" } } });
const FORMAT = row({ key: "podcast.default_format", type: "string", section: "research", position: 70, label: "Starting format for a new episode", tag: "on_server",
  validation: { max_len: 120, ref: "podcast_format", picker: "podcast_format" } });
const TYPICAL = (): Setting[] => [DEPTH, STRICT, SOURCES, ASK, REST, WALL].map((r) => ({ ...r })); // 6 rows of the "Research defaults" pane
const LIBRARY = (): Setting[] => [RECENT, FAR].map((r) => ({ ...r })); // the screen groups library.* keys into their own pane, "Library"

// a registry of n enum rows of `opts` options each (labelled), and n number rows with a choice list (n/2 each way)
const enumRow = (i: number, opts: number): Setting => {
  const tokens = Array.from({ length: opts }, (_, k) => `tok${i}x${k}`);
  return row({ key: `fx.enum_${i}`, type: "enum", section: "research", position: 100 + i, label: `Enum row ${i}`, default: tokens[0],
    validation: { enum: tokens, labels: Object.fromEntries(tokens.map((t, k) => [t, `Word ${i}-${k}`])) } });
};
const optRow = (i: number): Setting => row({ key: `fx.opt_${i}`, type: "integer", section: "research", position: 300 + i, label: `Choice number ${i}`, default: 20, unit: "pages",
  validation: { min: 20, max: 80, options: [20, 40, 80], labels: { "20": "20 pages", "40": "40 pages", "80": "80 pages" } } });
const large = (): Setting[] => [...Array.from({ length: 30 }, (_, i) => enumRow(i, i === 0 ? 7 : 3)), ...Array.from({ length: 30 }, (_, i) => optRow(i))];

type Srv = { who: string; reg: Setting[]; stored: Map<string, { value: unknown; version: number }>; puts: { path: string; body: any }[]; fake: ReturnType<typeof createFake>; castReads: string[] };
let srv: Srv;
const SUB: Record<string, "alice" | "bob"> = { "u-alice": "alice", "u-bob": "bob" };
// `at`: the held answer belongs to the first whoami the page asked AFTER the hold was set (by its place in the request log), not to one the page asked earlier
// that a slow host has only now delivered (the look's own whoami on opening): otherwise the hold goes to that one and the guarded save is not held at all
let holdWhoami: { at: number; gate: Promise<void>; answer: () => string } | null = null;
const whoamiLogged = () => requestLog().filter((r) => /\/whoami$/.test(r.url ?? "")).length;

// rw-app-gate-under-load: how many fake answers are still owed. The page's own reads (the look's whoami and settings read, the sources option) are late
// on a loaded host; a test that holds ONE whoami answer for its guarded save must start after they have landed, or the held answer goes to them instead.
let inflight = 0;
let whoamiIdx = -1;
let whoamiArrived = 0; // whoami requests that have reached the fake (one the page has logged but a slow host has not delivered yet is not counted)
let generation = 0; // bumped by every start(): an answer owed to an earlier test must not change this test's count
function connect() {
  setFetcher(async (url, init) => { const g = generation; inflight++; try { return await answer(url, init); } finally { if (g === generation) inflight--; } });
}
async function answer(url: string, init?: any): Promise<Response> {
  if (url.split("?")[0] === "/workbench/workspace/whoami") { whoamiIdx = whoamiArrived++; }
  {
    const method = (init?.method ?? "GET").toUpperCase();
    const [path] = url.split("?");
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const me = srv.who;
    if (path === "/workbench/workspace/whoami") {
      if (holdWhoami && whoamiIdx >= holdWhoami.at) { const h = holdWhoami; holdWhoami = null; await h.gate; const sub = h.answer(); return J({ subject_sub: sub, actor_sub: sub, name: sub }); }
      return J({ subject_sub: me, actor_sub: me, name: me });
    }
    if (path === "/workbench/auth/me") return J({ mode: "forward-auth", kind: "user", subject_sub: me, name: me });
    if (path.startsWith("/workbench/contract/cast/")) {
      srv.castReads.push(url);
      const a = srv.fake.handle(method, url, body, SUB[me] ?? "alice");
      return J(a.body, a.status);
    }
    if (path === "/workbench/settings" && method === "GET") {
      return J({ admin: false, settings: srv.reg.map((k) => { const st = srv.stored.get(me + "|" + k.key); return { ...k, value: st ? st.value : null, is_default: !st, version: st?.version ?? 0 }; }) });
    }
    const m = path.match(/^\/workbench\/settings\/([^/]+)$/);
    if (m) {
      const key = decodeURIComponent(m[1]);
      const k = srv.reg.find((r) => r.key === key);
      if (!k) return J({ error: `${key} is not a setting` }, 404);
      const id = me + "|" + key;
      const cur = srv.stored.get(id)?.version ?? 0;
      if (method === "PUT") {
        srv.puts.push({ path: "PUT " + path, body });
        if (body.version !== undefined && body.version !== cur) return J({ error: "the setting changed since it was read" }, 409);
        const opts = (k.validation.options as number[] | undefined) ?? [];
        if (opts.length && !opts.includes(body.value)) return J({ error: `${key}: must be ${opts.join(", ")} ${k.unit} (${body.value} is not allowed)` }, 400);
        if (typeof k.validation.max === "number" && body.value > k.validation.max) return J({ error: `${key}: must be at most ${k.validation.max}` }, 400);
        srv.stored.set(id, { value: body.value, version: cur + 1 });
        return J({ ...k, value: body.value, is_default: false, version: cur + 1 });
      }
      if (method === "DELETE") {
        srv.puts.push({ path: "DELETE " + path, body });
        srv.stored.delete(id);
        return J({ ...k, value: null, is_default: true, version: cur + 1 });
      }
    }
    return J({}, 404);
  }
}
const start = (reg: Setting[]) => { srv = { who: "u-alice", reg, stored: new Map(), puts: [], fake: createFake(), castReads: [] }; holdWhoami = null; generation++; inflight = 0; whoamiArrived = 0; connect(); };
const open = async (subject = "u-alice", pane?: string) => {
  render(<Settings subject={subject} whoAnswered />);
  await screen.findByTestId("spanel");
  if (pane) { fireEvent.click(await screen.findByTestId("sec-" + pane)); await screen.findByTestId("section-title"); }
  else { fireEvent.click(within(screen.getByTestId("snav")).getAllByRole("button")[2]); await screen.findByTestId("section-title"); } // rwr-set-account-privacy: the screen opens on Account; these cases are about the first registry section
  // the look's own load (whoami, the settings read, whoami again) is over: its second whoami would otherwise be asked after a test has set its hold
  await waitFor(() => expect(["ready", "failed"]).toContain(getAppearance().status));
  // every read the page itself made on opening has been answered and drawn, and what it asked for because of an answer has been asked and answered too
  for (let i = 0, seen = -1; i < 20 && seen !== requestLog().length; i++) { seen = requestLog().length; await act(async () => {}); await waitFor(() => { expect(inflight).toBe(0); }); }
};
const openLibrary = () => open("u-alice", "user-library");
// rw-app-gate-under-load: the guarded save has ENDED (the held whoami answered and the row left "Saving..."), whatever the answers' delay; the fixed wait after it only proves nothing more follows
const ended = (key: string) => waitFor(() => expect(screen.queryByTestId("saved-" + key)?.textContent ?? "").not.toBe("Saving..."));
const settle = (ms = 60) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const rowOf = (key: string) => screen.getByTestId("setting-" + key);
const radios = (key: string) => within(rowOf(key)).getAllByRole("radio") as HTMLInputElement[];
const words = (key: string) => radios(key).map((r) => r.closest("label")!.textContent);
const checked = (key: string) => radios(key).filter((r) => r.checked).map((r) => r.closest("label")!.textContent);

// rw-app-gate-under-load: the look store is module-wide: its pending retry timer and state from an earlier test must not run inside this one
beforeEach(() => { cleanup(); clearRequestLog(); resetState(); resetAppearance(); });
afterEach(() => { cleanup(); });

describe("every enum row says its words, every number its unit (E-settings-6, E-settings-7)", () => {
  it("a typical pane: the enum shows Quick / Standard / Deep, never 'quick'; the one in force is checked, with no separate Default chip", async () => {
    start(TYPICAL());
    await open();
    expect(words("research.default_depth")).toEqual(["Quick", "Standard", "Deep"]);
    expect(words("research.strictness")).toEqual(["Loose", "Balanced", "Strict"]);
    expect(checked("research.default_depth")).toEqual(["Standard"]);
    expect(rowOf("research.default_depth").textContent).not.toMatch(/\bquick\b/); // the token; "Quick" is the word
    expect(rowOf("research.default_depth").textContent).toMatch(/Using the default: Standard/);
    expect(rowOf("research.default_depth").className).toMatch(/\bwide\b/);
  });

  it("a number with a choice list draws only those choices in the registry's words; the default is the checked one", async () => {
    start(LIBRARY());
    await openLibrary();
    expect(words("library.recent_size")).toEqual(["5 items", "8 items", "10 items", "15 items"]);
    expect(checked("library.recent_size")).toEqual(["8 items"]);
    expect(words("library.how_far_out")).toEqual(["1 step", "2 steps"]);
    expect(checked("library.how_far_out")).toEqual(["2 steps"]);
    expect(rowOf("library.recent_size").querySelector("input[type=number]")).toBeNull();
    expect(rowOf("library.recent_size").textContent).toMatch(/Using the default: 8 items/);
  });

  it("choosing a choice writes the stored number through the guarded write (version, whoami first), and 'Saved' shows", async () => {
    start(LIBRARY());
    await openLibrary();
    fireEvent.click(radios("library.recent_size")[3]);
    await waitFor(() => expect(screen.getByTestId("saved-library.recent_size").textContent).toBe("Saved"));
    expect(srv.puts).toEqual([{ path: "PUT /workbench/settings/library.recent_size", body: { value: 15, version: 0 } }]);
    expect(checked("library.recent_size")).toEqual(["15 items"]);
    expect(rowOf("library.recent_size").textContent).toMatch(/Set by you/);
    expect(requestLog().some((r) => /whoami/.test(r.url ?? ""))).toBe(true);
  });

  it("an enum choice writes its token, not its words", async () => {
    start(TYPICAL());
    await open();
    fireEvent.click(radios("research.default_depth")[2]);
    await waitFor(() => expect(srv.puts.length).toBe(1));
    expect(srv.puts[0].body).toEqual({ value: "deep", version: 0 });
    await waitFor(() => expect(checked("research.default_depth")).toEqual(["Deep"]));
  });

  it("a number with no choice list keeps a bare field that says its unit and its limits", async () => {
    start(TYPICAL());
    await open();
    const f = within(rowOf("research.ask_over_fetch")).getByTestId("control") as HTMLInputElement;
    expect(f.type).toBe("number");
    expect(screen.getByTestId("unit-research.ask_over_fetch").textContent).toBe("1 to 200 pages");
    expect(f.min).toBe("1");
    expect(f.max).toBe("200");
    fireEvent.change(f, { target: { value: "60" } });
    fireEvent.blur(f);
    await waitFor(() => expect(srv.puts.length).toBe(1));
    expect(srv.puts[0].body).toEqual({ value: 60, version: 0 });
  });

  it("a number stored in milliseconds is shown and typed in minutes, and written back in milliseconds", async () => {
    start([WALL]);
    await open();
    const f = within(rowOf("research.max_wall_ms")).getByTestId("control") as HTMLInputElement;
    expect(f.value).toBe("10");
    expect(screen.getByTestId("unit-research.max_wall_ms").textContent).toBe("1 to 30 minutes");
    expect(rowOf("research.max_wall_ms").textContent).toMatch(/Using the default: 10 minutes/);
    fireEvent.change(f, { target: { value: "12" } });
    fireEvent.blur(f);
    await waitFor(() => expect(srv.puts.length).toBe(1));
    expect(srv.puts[0].body).toEqual({ value: 720000, version: 0 });
    await waitFor(() => expect((within(rowOf("research.max_wall_ms")).getByTestId("control") as HTMLInputElement).value).toBe("12"));
  });

  it("a typed number outside the limits is refused in the unit the person reads, before anything is sent", async () => {
    start([WALL]);
    await open();
    const f = within(rowOf("research.max_wall_ms")).getByTestId("control") as HTMLInputElement;
    fireEvent.change(f, { target: { value: "45" } });
    fireEvent.blur(f);
    await waitFor(() => expect(screen.getByTestId("error-research.max_wall_ms").textContent).toBe("Not saved: research.max_wall_ms: must be at most 30 minutes"));
    expect(srv.puts).toEqual([]);
  });

  it("0 reads 'Never' where the registry says so: a choice of its own beside the field, stored as 0", async () => {
    start([REST]);
    await open();
    expect(rowOf("refinery.dormancy_days").textContent).toMatch(/Using the default: 14 days/);
    expect(screen.getByTestId("unit-refinery.dormancy_days").textContent).toBe("0 to 365 days");
    const never = within(screen.getByTestId("specials")).getByRole("radio", { name: "Never" }) as HTMLInputElement;
    expect(never.checked).toBe(false);
    fireEvent.click(never);
    await waitFor(() => expect(srv.puts.length).toBe(1));
    expect(srv.puts[0].body).toEqual({ value: 0, version: 0 });
    await waitFor(() => expect((within(screen.getByTestId("specials")).getByRole("radio", { name: "Never" }) as HTMLInputElement).checked).toBe(true));
    expect((within(rowOf("refinery.dormancy_days")).getByTestId("control") as HTMLInputElement).value).toBe("");
    // blurring the empty field of a stored Never is not "empty = back to default"
    fireEvent.blur(within(rowOf("refinery.dormancy_days")).getByTestId("control"));
    await settle();
    expect(srv.puts.length).toBe(1);
  });

  it("a stored 0 shows as Never in the words of the row", async () => {
    start([REST]);
    srv.stored.set("u-alice|refinery.dormancy_days", { value: 0, version: 3 });
    await open();
    expect(rowOf("refinery.dormancy_days").textContent).toMatch(/Set by you/);
    expect((within(screen.getByTestId("specials")).getByRole("radio", { name: "Never" }) as HTMLInputElement).checked).toBe(true);
  });
});

describe("a value the labels do not know still shows, and can be changed (E-settings-7)", () => {
  it("an enum holding an old token: shown as the token with 'not in the list', checked, and a note; picking a word changes it", async () => {
    start(TYPICAL());
    srv.stored.set("u-alice|research.default_depth", { value: "exhaustive", version: 4 });
    await open();
    expect(checked("research.default_depth")).toEqual(["exhaustive (not in the list)"]);
    expect(screen.getByTestId("notinlist-research.default_depth").textContent).toMatch(/exhaustive.*not one of the choices/);
    fireEvent.click(radios("research.default_depth").find((r) => r.closest("label")!.textContent === "Deep")!);
    await waitFor(() => expect(srv.puts.length).toBe(1));
    expect(srv.puts[0].body).toEqual({ value: "deep", version: 4 });
    await waitFor(() => expect(checked("research.default_depth")).toEqual(["Deep"]));
    expect(screen.queryByTestId("notinlist-research.default_depth")).toBeNull();
  });

  it("a number outside the choice list (an old 24) shows as '24 items (not in the list)' and can be changed", async () => {
    start(LIBRARY());
    srv.stored.set("u-alice|library.recent_size", { value: 24, version: 2 });
    await openLibrary();
    expect(words("library.recent_size")).toEqual(["24 items (not in the list)", "5 items", "8 items", "10 items", "15 items"]);
    expect(checked("library.recent_size")).toEqual(["24 items (not in the list)"]);
    expect(screen.getByTestId("notinlist-library.recent_size")).toBeTruthy();
    fireEvent.click(radios("library.recent_size")[3]);
    await waitFor(() => expect(srv.puts.length).toBe(1));
    expect(srv.puts[0].body).toEqual({ value: 10, version: 2 });
    await waitFor(() => expect(checked("library.recent_size")).toEqual(["10 items"]));
  });

  it("a registry that ships no labels (an older server) draws the tokens as they were", async () => {
    start([row({ key: "research.default_depth", type: "enum", section: "research", label: "Depth", default: "standard", validation: { enum: ["quick", "standard"] } })]);
    await open();
    expect(words("research.default_depth")).toEqual(["quick", "standard"]);
  });
});

describe("fixtures of varying size (acceptance: 0, 1, typical, large)", () => {
  it("0 settings in the pane: no control, a plain empty state", async () => {
    start([]);
    render(<Settings subject="u-alice" whoAnswered />);
    // rwr-set-account-privacy: the screen always has Account and Privacy (and Attention), so it opens on Account; with no registry row there is no section and no control
    await screen.findByTestId("spanel");
    expect(screen.getByTestId("section-title").textContent).toBe("Account and sign-in");
    expect(within(screen.getByTestId("snav")).getAllByRole("button").map((b) => b.textContent)).toEqual(["Account and sign-in", "Privacy defaults", "Attention"]);
    expect(document.querySelectorAll("[data-testid=control]").length).toBe(0);
  });

  it("1 enum row: words, not the token", async () => {
    start([DEPTH]);
    await open();
    expect(words("research.default_depth")).toEqual(["Quick", "Standard", "Deep"]);
    expect(document.querySelectorAll("[data-testid^=setting-]").length).toBe(1);
  });

  it("a long label ('Credible and community sources') is a choice of its own, not cut to its token", async () => {
    start([SOURCES]);
    await open();
    expect(words("research.sources_default")).toEqual(["Credible sources only", "Credible and community sources"]);
  });

  it.each([2, 5, 7])("an enum of %i options shows %i words and a default choice", async (n) => {
    start([enumRow(0, n)]);
    await open();
    expect(words("fx.enum_0")).toEqual(Array.from({ length: n }, (_, k) => `Word 0-${k}`));
    expect(screen.getByTestId("setting-fx.enum_0").textContent).not.toMatch(/tok0x/);
  });

  it("6 typical rows: every enum row shows words and every integer row its unit choices", async () => {
    start(TYPICAL());
    await open();
    const rows = Array.from(document.querySelectorAll<HTMLElement>("[data-testid^=setting-]"));
    expect(rows.length).toBe(6);
    for (const r of rows) {
      const k = r.getAttribute("data-key")!;
      const def = TYPICAL().find((x) => x.key === k)!;
      if (def.type === "enum") {
        const shown = Array.from(r.querySelectorAll("label.seg-o")).map((l) => l.textContent);
        for (const t of def.validation.enum as string[]) expect(shown, k).not.toContain(t); // the raw token is never a choice
      }
      expect(r.querySelector("select, datalist")).toBeNull();
    }
    expect(Array.from(rowOf("research.default_depth").querySelectorAll("label")).map((l) => l.textContent)).not.toContain("quick");
  });

  it("60 rows (30 enums, one of 7 options, and 30 choice numbers): every enum shows words, every number its unit choices", async () => {
    start(large());
    await open();
    for (let i = 0; i < 30; i++) {
      const w = words(`fx.enum_${i}`);
      expect(w.length).toBe(i === 0 ? 7 : 3);
      expect(w.every((t) => /^Word \d+-\d+$/.test(t!))).toBe(true);
      expect(words(`fx.opt_${i}`)).toEqual(["20 pages", "40 pages", "80 pages"]);
    }
    expect(document.querySelectorAll("input[type=number]").length).toBe(0);
  });
});

describe("podcast.default_format: a picker of the person's own formats, with their cast (E-settings-8)", () => {
  const seedFormats = () => {
    const f = srv.fake;
    const mara = f.seed.presenter("u-alice", { name: "Mara" }), dev = f.seed.presenter("u-alice", { name: "Dev" }), quinn = f.seed.presenter("u-alice", { name: "Quinn" });
    const t1 = f.seed.team("u-alice", { name: "Workbench team", members: [mara, dev, quinn] });
    const t2 = f.seed.team("u-alice", { name: "Duo", members: [mara, dev] });
    const a = f.seed.format("u-alice", { name: "Workbench discussion", team_id: t1, kind: "conversation" });
    const b = f.seed.format("u-alice", { name: "Daily digest", team_id: t2, kind: "briefing" });
    const bobP = f.seed.presenter("u-bob", { name: "Bobs presenter" });
    const bobT = f.seed.team("u-bob", { name: "Bobs team", members: [bobP] });
    f.seed.format("u-bob", { name: "Bobs private format", team_id: bobT });
    return { a, b };
  };

  it("lists only the person's own formats, each with its cast; none of another person's", async () => {
    start([FORMAT]);
    const { a, b } = seedFormats();
    await open();
    await screen.findByTestId("format-picker");
    expect(screen.getByTestId("format-" + a).textContent).toMatch(/Workbench discussion.*· Mara, Dev, Quinn/);
    expect(screen.getByTestId("format-" + b).textContent).toMatch(/Daily digest.*· Mara, Dev/);
    expect(document.body.textContent).not.toMatch(/Bobs/);
    expect(srv.castReads.every((u) => /scope=mine/.test(u))).toBe(true);
    expect(rowOf("podcast.default_format").querySelector("select, datalist, input[type=text], input[type=search]")).toBeNull();
  });

  it("choosing a format writes its id through the guarded write; the chosen format is checked", async () => {
    start([FORMAT]);
    const { b } = seedFormats();
    await open();
    await screen.findByTestId("format-picker");
    fireEvent.click(within(screen.getByTestId("format-" + b)).getByRole("radio"));
    await waitFor(() => expect(srv.puts.length).toBe(1));
    expect(srv.puts[0]).toEqual({ path: "PUT /workbench/settings/podcast.default_format", body: { value: b, version: 0 } });
    await waitFor(() => expect((within(screen.getByTestId("format-" + b)).getByRole("radio") as HTMLInputElement).checked).toBe(true));
  });

  it("a stored format name (the server accepts a name too) checks that format", async () => {
    start([FORMAT]);
    const { a } = seedFormats();
    srv.stored.set("u-alice|podcast.default_format", { value: "Workbench discussion", version: 1 });
    await open();
    await screen.findByTestId("format-picker");
    expect((within(screen.getByTestId("format-" + a)).getByRole("radio") as HTMLInputElement).checked).toBe(true);
    expect(screen.queryByTestId("format-unknown")).toBeNull();
  });

  it("a stored value that is none of the person's formats still shows, as itself, and can be changed", async () => {
    start([FORMAT]);
    const { a } = seedFormats();
    srv.stored.set("u-alice|podcast.default_format", { value: "deleted-format-id", version: 7 });
    await open();
    await screen.findByTestId("format-picker");
    expect(screen.getByTestId("format-unknown").textContent).toMatch(/deleted-format-id.*Not in the list/);
    fireEvent.click(within(screen.getByTestId("format-" + a)).getByRole("radio"));
    await waitFor(() => expect(srv.puts.length).toBe(1));
    expect(srv.puts[0].body).toEqual({ value: a, version: 7 });
    await waitFor(() => expect(screen.queryByTestId("format-unknown")).toBeNull());
  });

  it("0 formats says how to make one, with a link to Cast and voices", async () => {
    start([FORMAT]);
    await open();
    const none = await screen.findByTestId("format-none");
    expect(none.textContent).toMatch(/no formats yet/i);
    expect(within(none).getByRole("link", { name: /Cast and voices/ }).getAttribute("href")).toBe("/cast");
  });

  it("a failed read of the formats says so and offers another try (nothing is shown as empty)", async () => {
    start([FORMAT]);
    srv.fake.state.failList = true;
    await open();
    await screen.findByTestId("format-failed");
    expect(screen.queryByTestId("format-none")).toBeNull();
  });

  it("30 formats (a large list) all draw, in a list that scrolls", async () => {
    start([FORMAT]);
    const t = srv.fake.seed.team("u-alice", { name: "T", members: [] });
    for (let i = 0; i < 30; i++) srv.fake.seed.format("u-alice", { name: `Format ${i}`, team_id: t });
    await open();
    await screen.findByTestId("format-picker");
    expect(within(rowOf("podcast.default_format")).getAllByRole("radio").length).toBe(30);
  });
});

describe("the artboard's \"Your cast\" card heads the pane that holds the starting format", () => {
  const seedCast = (isDefault: boolean) => {
    const f = srv.fake;
    const vo = f.seed.voice("u-alice", { voice: "bm_george" });
    const mara = f.seed.presenter("u-alice", { name: "Mara", role: "Host", focus: "Keeps it moving", voice_id: vo }), dev = f.seed.presenter("u-alice", { name: "Dev", role: "Engineer", focus: "How it is built", voice_id: vo });
    const team = f.seed.team("u-alice", { name: "Workbench discussion", members: [mara, dev] });
    const other = f.seed.team("u-alice", { name: "Solo", members: [mara] });
    return { a: f.seed.format("u-alice", { name: "Main format", team_id: team, is_default: isDefault }), b: f.seed.format("u-alice", { name: "Solo format", team_id: other }) };
  };
  it("shows the team of the default format with each presenter's role, focus and voice, and a link to Cast and voices", async () => {
    start([FORMAT]);
    seedCast(true);
    await open();
    const card = await screen.findByTestId("cast-card");
    expect(card.textContent).toMatch(/Your cast.*Workbench discussion.*used by your default format/);
    const cells = within(card).getAllByTestId("cast-member").map((c) => c.textContent);
    expect(cells).toHaveLength(2);
    expect(cells[0]).toMatch(/Mara.*Host.*Keeps it moving.*Voice: bm_george/);
    expect(within(card).getByRole("link", { name: "Edit cast and voices" }).getAttribute("href")).toBe("/cast");
  });
  it("follows the format the person chose; no default and nothing chosen: no card", async () => {
    start([FORMAT]);
    const { b } = seedCast(true);
    srv.stored.set("u-alice|podcast.default_format", { value: b, version: 1 });
    await open();
    expect((await screen.findByTestId("cast-card")).textContent).toMatch(/Solo.*used by your chosen format/);
    expect(within(screen.getByTestId("cast-card")).getAllByTestId("cast-member")).toHaveLength(1);
    cleanup();
    start([FORMAT]);
    seedCast(false);
    await open();
    await screen.findByTestId("format-picker");
    expect(screen.queryByTestId("cast-card")).toBeNull();
  });
});

describe("person guard on every new control kind (mutants: remove the whoami check, or the sameWho check, and these go red)", () => {
  const kinds: { name: string; reg: () => Setting[]; pick: () => Promise<void> | void; key: string; pane?: string; before?: () => void }[] = [
    { name: "enum word", reg: () => [DEPTH], key: "research.default_depth", pick: () => void fireEvent.click(radios("research.default_depth")[2]) },
    { name: "number choice", reg: () => [RECENT], key: "library.recent_size", pane: "user-library", pick: () => void fireEvent.click(radios("library.recent_size")[3]) },
    { name: "Never", reg: () => [REST], key: "refinery.dormancy_days", pick: () => void fireEvent.click(within(screen.getByTestId("specials")).getByRole("radio", { name: "Never" })) },
    { name: "unit field", reg: () => [WALL], key: "research.max_wall_ms", pick: () => { const f = within(rowOf("research.max_wall_ms")).getByTestId("control"); fireEvent.change(f, { target: { value: "12" } }); fireEvent.blur(f); } },
    { name: "format", reg: () => [FORMAT], key: "podcast.default_format", pick: async () => { await screen.findByTestId("format-picker"); fireEvent.click(within(rowOf("podcast.default_format")).getAllByRole("radio")[0]); },
      before: () => { const t = srv.fake.seed.team("u-alice", { name: "T", members: [] }); srv.fake.seed.format("u-alice", { name: "F", team_id: t }); } },
  ];
  for (const k of kinds) {
    it(`${k.name}: whoami names another person: nothing is written, nothing is saved or shown`, async () => {
      start(k.reg());
      k.before?.();
      await open("u-alice", k.pane);
      let release = () => {};
      holdWhoami = { at: whoamiLogged(), gate: new Promise<void>((r) => { release = r; }), answer: () => "u-bob" };
      await k.pick();
      await settle();
      release();
      await ended(k.key);
      await settle(150);
      expect(srv.puts).toEqual([]);
      expect(screen.queryByTestId("saved-" + k.key)?.textContent ?? "").toBe("");
    });
    it(`${k.name}: the state epoch moved while whoami was out: nothing is written`, async () => {
      start(k.reg());
      k.before?.();
      await open("u-alice", k.pane);
      let release = () => {};
      holdWhoami = { at: whoamiLogged(), gate: new Promise<void>((r) => { release = r; }), answer: () => "u-alice" };
      await k.pick();
      await settle();
      const e0 = stateEpoch();
      resetState(); // another sign-in resets the account state: the epoch moves
      expect(stateEpoch()).not.toBe(e0);
      release();
      await ended(k.key);
      await settle(150);
      expect(srv.puts).toEqual([]);
    });
    it(`${k.name}: the same person is written (the guard lets a real save through)`, async () => {
      start(k.reg());
      k.before?.();
      await open("u-alice", k.pane);
      await k.pick();
      await waitFor(() => expect(srv.puts.length).toBe(1));
    });
  }
});

describe("the words and units themselves (settings-data)", () => {
  it("valueWords: a label first, then a number with its unit (singular for one), else the plain value", () => {
    expect(valueWords(REST, 0)).toBe("Never");
    expect(valueWords(REST, 14)).toBe("14 days");
    expect(valueWords(REST, 1)).toBe("1 day");
    expect(valueWords(WALL, 600000)).toBe("10 minutes");
    expect(valueWords(DEPTH, "deep")).toBe("Deep");
    expect(valueWords(DEPTH, "old")).toBe("old");
    expect(valueWords(row({ key: "k", type: "integer", section: "s", label: "L" }), 5)).toBe("5");
    expect(valueWords(DEPTH, null)).toBe("not set");
  });
  it("limitsText agrees with the phrase the server ships (setting_limits_phrase) for the same rows, and follows the admin ceiling", () => {
    expect(limitsText(WALL)).toBe("1 to 30 minutes");
    expect(limitsText(ASK)).toBe("1 to 200 pages");
    expect(limitsText({ ...ASK, ceiling: 80 })).toBe("1 to 80 pages");
    expect(limitsText(row({ key: "k", type: "integer", section: "s", label: "L", unit: "days", validation: { min: 1 } }))).toBe("at least 1 days");
    expect(limitsText(DEPTH)).toBeNull();
  });
  it("numberProblem words a limit in the unit shown, and a number outside the choices lists them", () => {
    expect(numberProblem(WALL, 30000)).toBe("must be at least 1 minute");
    expect(numberProblem(WALL, 1800001)).toBe("must be at most 30 minutes");
    expect(numberProblem(WALL, 600000)).toBeNull();
    expect(numberProblem(RECENT, 24)).toBe("must be 5, 8, 10, 15 items");
    expect(numberProblem(RECENT, 10)).toBeNull();
  });
});

describe("R2 and the lane: no native select or datalist anywhere outside ItemPicker; no storage; no private title", () => {
  const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : /\.(tsx?|jsx?|mjs)$/.test(e.name) ? [join(d, e.name)] : []));
  const code = (f: string) => readFileSync(f, "utf8").split(/\r?\n/).filter((l) => !/^\s*(\/\/|\/\*|\*)/.test(l)).join("\n");
  it("a source scan of src/: no <select>, <datalist>, list=, createElement('select') or role=combobox on a native select", () => {
    const hits = walk("src").filter((f) => !/components[\\/]picker[\\/]/.test(f)).filter((f) => /<select[\s>]|<datalist[\s>]|createElement\(\s*["'](select|datalist)["']|\blist=\{?["']/.test(code(f)));
    expect(hits).toEqual([]);
  });
  it("the scan itself is live: planted sources are caught", () => {
    const re = /<select[\s>]|<datalist[\s>]|createElement\(\s*["'](select|datalist)["']|\blist=\{?["']/;
    for (const bad of ["<select value={x}>", "<datalist id='d'>", 'createElement("select", {})', '<input list="opts" />']) expect(re.test(bad), bad).toBe(true);
    expect(re.test('<div role="radiogroup">')).toBe(false);
  });
  it("opening every pane of the largest fixture writes nothing to the browser's storage and leaves document.title alone", async () => {
    window.localStorage.clear(); window.sessionStorage.clear();
    start([...large(), FORMAT]);
    const t0 = document.title;
    srv.fake.seed.format("u-alice", { name: "PRIVATE-FORMAT-TITLE", team_id: srv.fake.seed.team("u-alice", { name: "PRIVATE-TEAM", members: [] }) });
    await open();
    await screen.findByTestId("format-picker");
    fireEvent.click(within(rowOf("podcast.default_format")).getAllByRole("radio")[0]);
    await waitFor(() => expect(srv.puts.length).toBe(1));
    expect(document.title).toBe(t0);
    expect(document.title).not.toMatch(/PRIVATE/);
    const store = JSON.stringify({ ...window.localStorage }) + JSON.stringify({ ...window.sessionStorage });
    expect(store).not.toMatch(/PRIVATE/);
    expect(window.localStorage.length + window.sessionStorage.length).toBe(0);
  });
});
