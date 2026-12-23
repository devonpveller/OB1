// rwr-voices-pickers-r2: the Cast and voices screen uses segmented sets and menus for everything with a fixed set, names voices in
// words, keeps every saved value (odd, empty, very long), writes exactly what the free-text boxes wrote, and judges every awaited
// write for the person who clicked. The back end is e2e/voices-fake.mjs (held to the server source by test/voices-drift.test.ts).
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, renderHook, screen, fireEvent, cleanup, waitFor, within, act } from "@testing-library/react";
import { readFileSync, readdirSync } from "node:fs";
import { Voices, GUARD_MS, usePending } from "../src/screens/voices/Voices";
import { make } from "../src/screens/voices/draft-model";
import { ToastProvider } from "../src/shell/Toast";
import { ChoiceMenu } from "../src/components/ChoiceMenu";
import { Segmented } from "../src/components/Segmented";
import { setFetcher, requestLog, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import {
  KOKORO_VOICES, LANGUAGES, ROLES, SEGMENT_CHOICES, SPEAKING_STYLES, SPEEDS, STANCES, TONES, FOCUS_CHOICES, FOCUS_MAX, SEGMENTS_HINT, focusAdd, focusChips, focusKey, focusLeft, focusProblem, focusRemove, focusStore, usedFocuses, modelChoices, segmentsWord,
  speedKey, speedWord, unknownVoices, voiceChoices, voiceName, voiceWords, VOICE_ACCENTS,
} from "../src/screens/voices/voices-data";
import { createFake, type Who } from "../e2e/voices-fake.mjs";

let fake = createFake();
let who: Who = "alice";
let ids: Record<string, string> = {};
let hooks: { whoami?: () => void; before?: (method: string, url: string) => void; after?: (method: string, url: string) => void; whoamiAs?: () => Who | "down" | "out" | undefined } = {};
const sent: { method: string; url: string; body: Record<string, unknown> }[] = [];
let holdGets = false; const heldGets: (() => void)[] = [];
let fetchHold = false; const held: (() => void)[] = []; const releaseHeld = () => held.splice(0).forEach((f) => f());
const LONG = "A very long role that goes on and on ".repeat(12).slice(0, 480); // within the server's 500
// a fetcher whose first presenter PATCH lands at once but is answered late (or never answers), and holds for the reads the test chooses to hold
const lateAnswers: (() => void)[] = []; const releaseLate = () => lateAnswers.splice(0).forEach((f) => f());
const flush = async () => { await act(async () => { for (let i = 0; i < 8; i++) await new Promise<void>((r) => setImmediate(r)); }); }; // lets answers that are already on their way be taken in: no number of milliseconds
const slowPatch = (landed: boolean, ms = 600, re: RegExp = /\/presenters\//) => {
  let first = true;
  setFetcher(async (u, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (u === "/workbench/workspace/whoami") return new Response(JSON.stringify(fake.handle("GET", u, undefined, who).body), { status: 200 });
    if (method === "GET") { const a = fake.handle(method, u, body, who); if (holdGets) await new Promise<void>((r) => heldGets.push(r)); return new Response(JSON.stringify(a.body), { status: a.status }); }
    if (method !== "GET") { sent.push({ method, url: u, body }); requestLog(); }
    const isIt = method === "PATCH" && re.test(u) && first;
    if (isIt) { first = false; if (!landed) return new Promise<Response>(() => {}); const a = fake.handle(method, u, body, who); return new Promise<Response>((r) => { const go = () => r(new Response(JSON.stringify(a.body), { status: a.status })); if (ms < 0) lateAnswers.push(go); else setTimeout(go, ms); }); }
    const a = fake.handle(method, u, body, who);
    return new Response(JSON.stringify(a.body), { status: a.status });
  });
};
const holdReads = () => { holdGets = true; };
const releaseReads = () => { holdGets = false; heldGets.splice(0).forEach((f) => f()); };

function seed(extra?: (A: string) => void) {
  fake = createFake();
  ids = {};
  const A = fake.people.alice.sub, B = fake.people.bob.sub;
  ids.v1 = fake.seed.voice(A, { voice: "bm_george", speed: 1 });
  ids.v2 = fake.seed.voice(A, { voice: "af_bella", speed: 1 });
  ids.vb = fake.seed.voice(B, { voice: "am_adam", speed: 1 });
  ids.bobP = fake.seed.presenter(B, { name: "Bobbie", voice_id: ids.vb });
  ids.bobTeam = fake.seed.team(B, { name: "Bob's team", members: [ids.bobP], user_seat: 0 });
  ids.bobFmt = fake.seed.format(B, { name: "Bob's format", team_id: ids.bobTeam, script_route: "bobs-private-model" });
  extra?.(A);
}
function stub() {
  setFetcher(async (u, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (u === "/workbench/workspace/whoami") {
      hooks.whoami?.();
      const w = hooks.whoamiAs?.();
      if (w === "down") return new Response("{}", { status: 500 });
      if (w === "out") return new Response("{}", { status: 401 });
      return new Response(JSON.stringify(fake.handle("GET", u, undefined, w ?? who).body), { status: 200 });
    }
    if (method === "GET") { const a = fake.handle(method, u, body, who); if (holdGets) await new Promise<void>((r) => heldGets.push(r)); return new Response(JSON.stringify(a.body), { status: a.status }); }
    if (method !== "GET") { sent.push({ method, url: u, body }); hooks.before?.(method, u); }
    if (method !== "GET" && fetchHold) await new Promise<void>((r) => held.push(r));
    const a = fake.handle(method, u, body, who);
    if (method !== "GET") hooks.after?.(method, u);
    return new Response(JSON.stringify(a.body), { status: a.status });
  });
}
const ui = () => render(<ToastProvider><Voices subject="u-alice" whoAnswered /></ToastProvider>);
const pick = async (name: string) => {
  fireEvent.click(screen.queryAllByTestId("row").find((r) => r.querySelector(".row-name")!.textContent === name)!);
  await waitFor(() => expect(screen.getByTestId("editor-name").textContent).toBe(name));
};
const tab = async (k: "presenters" | "teams" | "formats") => { fireEvent.click(screen.getByTestId("tab-" + k)); await waitFor(() => expect(screen.getByTestId("tab-" + k).getAttribute("aria-selected")).toBe("true")); };
const writes = () => requestLog().filter((r) => r.method !== "GET").map((r) => r.method + " " + r.url.replace("/workbench/contract/cast", ""));
const bodies = () => sent.map((r) => r.body);
const seg = (label: string) => screen.getByRole("radiogroup", { name: label });
const segPick = (label: string, text: string) => fireEvent.click(within(seg(label)).getByLabelText(text));
const segOn = (label: string) => within(seg(label)).queryAllByRole("radio").filter((r) => (r as HTMLInputElement).checked).map((r) => r.closest("label")!.textContent!.replace(/ \(saved value.*$/, ""));
const menuBtn = (label: string) => screen.getByRole("button", { name: new RegExp("^" + label + ":") });
const choose = (label: string, text: string) => {
  fireEvent.click(menuBtn(label));
  const hit = within(screen.getByTestId("choice-panel")).getAllByTestId("choice").find((b) => b.querySelector(".mi-t")!.textContent === text);
  expect(hit, `${label} / ${text}`).toBeTruthy();
  fireEvent.click(hit!);
};
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const open = async (n = 1) => { ui(); await waitFor(() => expect(screen.queryByTestId("voices-loading")).toBeNull()); await waitFor(() => expect(screen.queryAllByTestId("row").length).toBeGreaterThanOrEqual(n)); };

beforeEach(() => {
  cleanup(); clearRequestLog(); sent.length = 0; resetState(); who = "alice"; hooks = {}; seed(); stub();
  (URL as any).createObjectURL = vi.fn(() => "blob:fake"); (URL as any).revokeObjectURL = vi.fn();
  window.localStorage.clear(); window.sessionStorage.clear();
});
afterEach(() => { vi.restoreAllMocks(); });

describe("voices in words: one table, unknown ids shown as themselves and listed", () => {
  it("names every voice the engine list holds, and the voices the fakes and fixtures use", () => {
    const all = KOKORO_VOICES.flatMap((g) => g.ids);
    expect(all.length).toBeGreaterThanOrEqual(28);
    expect(unknownVoices(all)).toEqual([]); // the test that lists the unknowns: none today
    expect(unknownVoices(["bm_george", "af_bella", "am_adam", "af_heart", "bf_emma", "am_michael"])).toEqual([]);
    expect(voiceName("af_heart")).toEqual({ name: "Heart", accent: "US", gender: "female", note: "US female" });
    expect(voiceName("bm_george")).toMatchObject({ name: "George", note: "British male" });
    expect(voiceWords("bf_emma")).toBe("Emma (British female)");
    for (const c of voiceChoices()) { expect(c.text).not.toMatch(/_/); expect(c.note).toMatch(/ (female|male)$/); }
  });
  it("an id that does not fit is shown as its id and is listed; a prefix the table does not know is listed too", () => {
    expect(voiceName("zz_custom")).toBeNull();
    expect(voiceName("xf_voice")).toBeNull(); // accent letter x is not in the table
    expect(voiceName("af_")).toBeNull();
    expect(voiceName("AF_HEART")).toBeNull();
    expect(voiceWords("zz_custom")).toBe("zz_custom");
    expect(unknownVoices(["af_heart", "zz_custom", "xf_voice", "plain"])).toEqual(["zz_custom", "xf_voice", "plain"]);
    expect(Object.keys(VOICE_ACCENTS)).toContain("a");
  });
});

describe("the helpers keep a saved value byte for byte", () => {
  it("focus: split and join on the same separator give the stored text back; only an add or a remove changes it", () => {
    for (const s of ["", "Risks", "Risks, Costs", "supply chain; pricing", " odd , spaces ", "a, , b", "trailing, ", "x".repeat(1000)]) {
      expect(focusChips(s).map((c) => c.text)).toEqual(s === "" ? [] : s.split(", ").filter((t) => t.trim() !== ""));
    }
    expect(focusRemove("a, b, c", 1)).toBe("a, c");
    expect(focusRemove("only", 0)).toBe("");
    expect(focusAdd("", "Risks")).toBe("Risks");
    expect(focusAdd("a", "Risks")).toBe("a, Risks");
    expect(focusAdd("a, ", "Risks")).toBe("a, Risks");
  });
  it("speed: 1 and 1.0 are the same speed; a number off the segments reads with its unit; a non-number stays as it is", () => {
    expect(speedKey("1.0")).toBe("1"); expect(speedKey("1.25")).toBe("1.25"); expect(speedKey("")).toBe(""); expect(speedKey("abc")).toBe("abc");
    expect(speedWord("1.05")).toBe("1.05×"); expect(speedWord("abc")).toBe("abc");
    expect(SPEEDS.map((s) => s.text)).toEqual(["0.8×", "0.9×", "1.0×", "1.1×", "1.25×"]);
    expect(segmentsWord("1")).toBe("1 segment"); expect(segmentsWord("4")).toBe("4 segments");
  });
  it("the script models offered are only the ones the person's formats already hold", () => {
    expect(modelChoices([])).toEqual([]);
    expect(modelChoices([{ scriptRoute: "b" }, { scriptRoute: "a" }, { scriptRoute: "b" }, { scriptRoute: "" }])).toEqual(["a", "b"]);
  });
});

describe("Segmented: a fixed set as one joined radio group", () => {
  const c = ["Host", "Guest", "Solo"].map((v) => ({ v, text: v }));
  it("is one named group, one name for every radio (one tab stop, arrow keys), each choice spoken with its text", () => {
    render(<><span id="l">Role</span><Segmented labelledBy="l" value="Guest" choices={c} onPick={() => {}} /></>);
    const g = screen.getByRole("radiogroup", { name: "Role" });
    const r = within(g).getAllByRole("radio") as HTMLInputElement[];
    expect(r.map((x) => x.checked)).toEqual([false, true, false]);
    expect(new Set(r.map((x) => x.name)).size).toBe(1); // native radios sharing a name: one tab stop, arrows move inside
    expect(r.map((x) => x.closest("label")!.textContent)).toEqual(["Host", "Guest", "Solo"]);
    expect(document.querySelectorAll("select, datalist").length).toBe(0);
  });
  it("empty: nothing is checked and nothing is added; odd: the saved value is its own checked choice with a note; very long: kept whole", () => {
    const picked: string[] = [];
    const { rerender } = render(<Segmented label="Role" value="" choices={c} onPick={(v) => picked.push(v)} />);
    expect(within(screen.getByRole("radiogroup")).getAllByRole("radio").filter((x) => (x as HTMLInputElement).checked)).toEqual([]);
    expect(screen.queryByTestId("seg-odd")).toBeNull();
    rerender(<Segmented label="Role" value="co-host" choices={c} onPick={(v) => picked.push(v)} />);
    const odd = screen.getByTestId("seg-odd");
    expect((odd.querySelector("input") as HTMLInputElement).checked).toBe(true);
    expect(odd.textContent).toContain("co-host");
    expect(screen.getByTestId("seg-odd-note").textContent).toMatch(/not one of these/);
    fireEvent.click(screen.getByLabelText("Solo"));
    expect(picked).toEqual(["Solo"]);
    rerender(<Segmented label="Role" value={LONG} choices={c} onPick={() => {}} />);
    expect(screen.getByTestId("seg-odd").textContent).toContain(LONG);
    rerender(<Segmented label="Role" value="Host" choices={[]} onPick={() => {}} />); // no choices at all
    expect(screen.getByTestId("seg-odd").textContent).toContain("Host");
  });
  it("a disabled set takes no pick", () => {
    const picked: string[] = [];
    render(<Segmented label="Role" value="Host" choices={c} disabled onPick={(v) => picked.push(v)} />);
    fireEvent.click(screen.getByLabelText("Solo"));
    expect(picked).toEqual([]);
  });
});

describe("ChoiceMenu: a menu for a closed list", () => {
  const sixty = Array.from({ length: 60 }, (_, i) => ({ v: "v" + i, text: "Voice " + i, note: i % 2 ? "odd" : "even", group: i < 30 ? "First" : "Second" }));
  it("opens on the chosen row, groups its rows, filters long lists, says when nothing matches, and picks with Enter / click", async () => {
    const got: string[] = [];
    render(<ChoiceMenu label="Voice" value="v7" choices={sixty} onPick={(v) => got.push(v)} testId="m" />);
    expect(screen.getByTestId("m").textContent).toContain("Voice 7");
    fireEvent.click(screen.getByTestId("m"));
    const panel = screen.getByTestId("choice-panel");
    expect(within(panel).getAllByTestId("choice").length).toBe(60);
    expect(within(panel).getAllByTestId("choice-head").map((h) => h.textContent)).toEqual(["First", "Second"]);
    expect(within(panel).getAllByTestId("choice").filter((b) => b.getAttribute("aria-pressed") === "true").map((b) => b.getAttribute("data-v"))).toEqual(["v7"]);
    fireEvent.change(within(panel).getByTestId("choice-filter"), { target: { value: "voice 5" } });
    expect(within(panel).getAllByTestId("choice").length).toBe(11); // 5, 50..59
    fireEvent.change(within(panel).getByTestId("choice-filter"), { target: { value: "zzz" } });
    expect(within(panel).getByTestId("choice-none").textContent).toBe("Nothing matches.");
    fireEvent.change(within(panel).getByTestId("choice-filter"), { target: { value: "voice 59" } });
    fireEvent.click(within(panel).getByTestId("choice"));
    expect(got).toEqual(["v59"]);
    expect(screen.queryByTestId("choice-panel")).toBeNull();
  });
  it("keyboard: Down opens, arrows / Home / End move between rows, Esc closes and returns to the button, only one row is a tab stop", async () => {
    render(<ChoiceMenu label="Language" value="en-US" choices={[{ v: "en-US", text: "en-US" }, { v: "en-GB", text: "en-GB" }, { v: "fr-FR", text: "fr-FR" }]} onPick={() => {}} testId="m" />);
    const b = screen.getByTestId("m");
    b.focus();
    fireEvent.keyDown(b, { key: "ArrowDown" });
    const panel = await screen.findByTestId("choice-panel");
    const rows = within(panel).getAllByTestId("choice");
    expect(rows.filter((r) => r.tabIndex === 0).length).toBe(1);
    await waitFor(() => expect(document.activeElement).toBe(rows[0]));
    fireEvent.keyDown(panel, { key: "ArrowDown" });
    await waitFor(() => expect(document.activeElement).toBe(rows[1]));
    fireEvent.keyDown(panel, { key: "End" });
    await waitFor(() => expect(document.activeElement).toBe(rows[2]));
    fireEvent.keyDown(panel, { key: "Home" });
    await waitFor(() => expect(document.activeElement).toBe(rows[0]));
    fireEvent.keyDown(panel, { key: "Escape" });
    expect(screen.queryByTestId("choice-panel")).toBeNull();
    expect(document.activeElement).toBe(b);
  });
  it("a saved value outside the list is the first row and the button's text; a click outside closes; a disabled menu does not open", () => {
    render(<div><ChoiceMenu label="Language" value="fr-FR" choices={LANGUAGES.map((l) => ({ v: l, text: l }))} onPick={() => {}} testId="m" /><p data-testid="away">elsewhere</p></div>);
    expect(screen.getByTestId("m").textContent).toContain("fr-FR");
    expect(screen.getByRole("button", { name: /^Language: fr-FR/ })).toBeTruthy();
    fireEvent.click(screen.getByTestId("m"));
    const rows = within(screen.getByTestId("choice-panel")).getAllByTestId("choice");
    expect(rows.map((r) => r.getAttribute("data-v"))).toEqual(["fr-FR", "en-US", "en-GB"]);
    expect(rows[0].getAttribute("aria-pressed")).toBe("true");
    expect(rows[0].textContent).toMatch(/not in the list/);
    fireEvent.mouseDown(screen.getByTestId("away"));
    expect(screen.queryByTestId("choice-panel")).toBeNull();
    cleanup();
    render(<ChoiceMenu label="Team" value="" choices={[]} disabled onPick={() => {}} testId="m" />);
    fireEvent.click(screen.getByTestId("m"));
    expect(screen.queryByTestId("choice-panel")).toBeNull();
  });
});

describe("a presenter with saved values outside the sets (odd, empty, very long) opens and saves without losing them", () => {
  const ODD = { role: LONG, stance: "Cautious, but curious", tone: "", speaking_style: "dry, with the odd pun", language: "fr-FR", focus: "supply chain, pricing", notes: "keep" };
  beforeEach(() => {
    seed((A) => {
      const v = fake.seed.voice(A, { voice: "zz_custom", speed: 1.05 });
      fake.seed.presenter(A, { name: "Odd", ...ODD, voice_id: v });
    });
  });
  it("each saved value is its own checked choice and Save stays off until something is changed", async () => {
    await open();
    await pick("Odd");
    await waitFor(() => expect(segOn("Role in a discussion")).toEqual([LONG]));
    expect(segOn("Stance")).toEqual(["Cautious, but curious"]);
    expect(segOn("Tone")).toEqual([]); // empty stays empty: nothing chosen
    expect(segOn("Speed")).toEqual(["1.05×"]);
    expect(menuBtn("Speaking style").textContent).toContain("dry, with the odd pun");
    expect(menuBtn("Language").textContent).toContain("fr-FR");
    expect(menuBtn("Voice").textContent).toContain("zz_custom");
    expect(within(screen.getByTestId("pick-focus")).getAllByTestId("focus-chip").map((c) => c.textContent!.replace("×", ""))).toEqual(["supply chain", "pricing"]);
    expect((screen.getByTestId("save") as HTMLButtonElement).disabled).toBe(true);
  });
  it("changing only the name writes only the name: every odd, empty and long value is untouched on the server", async () => {
    await open();
    await pick("Odd");
    await waitFor(() => expect(segOn("Role in a discussion")).toEqual([LONG]));
    type("Name", "Odd one");
    fireEvent.click(screen.getByTestId("save"));
    await screen.findByTestId("saved");
    expect(bodies()).toEqual([{ name: "Odd one" }]);
    const p = [...fake.t.presenters.values()].find((x) => x.name === "Odd one")!;
    expect(p).toMatchObject(ODD);
    expect(fake.t.voices.get(p.voice_id)).toMatchObject({ voice: "zz_custom", speed: 1.05 });
    expect(writes()).toEqual([`PATCH /presenters/${p.id}`]);
  });
  it("picking another value replaces it; the odd one is then gone from the set and the empty one gets the choice", async () => {
    await open();
    await pick("Odd");
    await waitFor(() => expect(segOn("Role in a discussion")).toEqual([LONG]));
    segPick("Role in a discussion", "Host"); segPick("Stance", "Neutral"); segPick("Tone", "Calm"); choose("Speaking style", "Storyteller"); choose("Language", "en-GB");
    for (const l of ["Role in a discussion", "Stance"]) expect(within(seg(l)).queryByTestId("seg-odd"), l).toBeNull();
    expect(within(seg("Speed")).getByTestId("seg-odd")).toBeTruthy(); // the speed was not touched: its saved value is still its own choice
    fireEvent.click(screen.getByTestId("save"));
    await screen.findByTestId("saved");
    expect(bodies()).toEqual([{ role: "Host", stance: "Neutral", tone: "Calm", speaking_style: "Storyteller", language: "en-GB" }]);
  });
  it("focus: a chip is removed or one added; nothing else changes the stored text", async () => {
    await open();
    await pick("Odd");
    const chips = () => within(screen.getByTestId("pick-focus")).getAllByTestId("focus-chip").map((c) => c.querySelector(".chip-t")!.textContent);
    fireEvent.click(screen.getByRole("button", { name: "Remove supply chain" }));
    expect(chips()).toEqual(["pricing"]);
    fireEvent.click(screen.getByTestId("pick-focus-add"));
    const names = within(screen.getByTestId("choice-panel")).getAllByTestId("choice").map((b) => b.querySelector(".mi-t")!.textContent);
    expect(names).toEqual([...FOCUS_CHOICES, "supply chain"]); // the canvas's eight, then a focus already used on this person's presenters
    fireEvent.click(within(screen.getByTestId("choice-panel")).getByText("Risks"));
    expect(chips()).toEqual(["pricing", "Risks"]);
    fireEvent.click(screen.getByTestId("save"));
    await screen.findByTestId("saved");
    expect(bodies()).toEqual([{ focus: "pricing, Risks" }]);
  });
});

describe("what a save writes is what it wrote before for the same choice", () => {
  it("a new presenter with every picker set: the same fields and values the boxes wrote, nothing for what was left empty or default", async () => {
    await open(0);
    fireEvent.click(screen.getByTestId("new"));
    type("Name", "Riley");
    segPick("Role in a discussion", "Argues the other side"); segPick("Stance", "Sceptical"); segPick("Tone", "Sharp");
    choose("Speaking style", "Asks questions"); choose("Language", "en-GB"); choose("Voice", "Emma"); segPick("Speed", "1.25×");
    fireEvent.click(screen.getByTestId("pick-focus-add")); fireEvent.click(within(screen.getByTestId("choice-panel")).getByText("Costs"));
    fireEvent.click(screen.getByTestId("save"));
    await screen.findByTestId("saved");
    expect(writes().map((w) => w.replace(/^(\w+ \/\w+).*/, "$1"))).toEqual(["POST /voices", "POST /presenters"]);
    const b = bodies();
    expect(b[0]).toEqual({ route: "local-tts", voice: "bf_emma", speed: 1.25 });
    expect(b[1]).toMatchObject({ name: "Riley", role: "Argues the other side", stance: "Sceptical", tone: "Sharp", speaking_style: "Asks questions", language: "en-GB", focus: "Costs" });
    expect(Object.keys(b[1]).sort()).toEqual(["focus", "language", "name", "role", "speaking_style", "stance", "tone", "voice_id"]);
  });
  it("a new presenter left on the defaults writes the name and the voice link only (en-US and the default voice send no field)", async () => {
    await open(0);
    fireEvent.click(screen.getByTestId("new"));
    type("Name", "Plain");
    fireEvent.click(screen.getByTestId("save"));
    await screen.findByTestId("saved");
    expect(bodies()[0]).toEqual({ route: "local-tts", voice: "af_heart", speed: 1 });
    expect(Object.keys(bodies()[1]).sort()).toEqual(["name", "voice_id"]);
  });
});

describe("formats: segments, language, kind, team and the script model", () => {
  beforeEach(() => {
    seed((A) => {
      const a = fake.seed.presenter(A, { name: "P", voice_id: fake.seed.voice(A, {}) });
      ids.team = fake.seed.team(A, { name: "Crew", members: [a], user_seat: 1 });
      ids.team2 = fake.seed.team(A, { name: "Other crew", members: [a], user_seat: 0 });
      ids.fOdd = fake.seed.format(A, { name: "Odd format", team_id: ids.team, segments: 4, language: "de-DE", script_route: "my-gateway-model:fast", kind: "debate" });
      ids.fOne = fake.seed.format(A, { name: "One seg", team_id: ids.team, segments: 1, script_route: "local-large:nothink" });
    });
  });
  it("shows the stored count, language and model as their own choices; a save of the name alone writes only the name", async () => {
    await open();
    await tab("formats");
    await pick("Odd format");
    await waitFor(() => expect(menuBtn("Segments").textContent).toContain("4 segments"));
    expect(menuBtn("Language").textContent).toContain("de-DE");
    expect(menuBtn("Model that writes the script").textContent).toContain("my-gateway-model:fast");
    expect(segOn("Kind")).toEqual(["Debate"]);
    expect(menuBtn("Team").textContent).toContain("Crew");
    type("Name", "Odd format 2");
    fireEvent.click(screen.getByTestId("save"));
    await screen.findByTestId("saved");
    expect(bodies()).toEqual([{ name: "Odd format 2" }]);
    expect(fake.t.formats.get(ids.fOdd)).toMatchObject({ segments: 4, language: "de-DE", script_route: "my-gateway-model:fast", kind: "debate" });
  });
  it("1 segment reads as '1 segment'; the canvas's four counts carry their minutes; picking one writes the number", async () => {
    await open();
    await tab("formats");
    await pick("One seg");
    await waitFor(() => expect(menuBtn("Segments").textContent).toContain("1 segment"));
    fireEvent.click(menuBtn("Segments"));
    const rows = within(screen.getByTestId("choice-panel")).getAllByTestId("choice");
    expect(rows.map((r) => r.textContent)).toEqual(["1 segmentnot in the list", ...SEGMENT_CHOICES.map((o) => segmentsWord(String(o.v)))]);
    fireEvent.click(rows[3]);
    fireEvent.click(screen.getByTestId("save"));
    await screen.findByTestId("saved");
    expect(bodies()).toEqual([{ segments: 7 }]);
  });
  it("the script model menu offers only gateway names the person's own formats already hold (never another person's, never an invented one)", async () => {
    await open();
    await tab("formats");
    await pick("Odd format");
    fireEvent.click(menuBtn("Model that writes the script"));
    const names = within(screen.getByTestId("choice-panel")).getAllByTestId("choice").map((b) => b.getAttribute("data-v"));
    expect(names.sort()).toEqual(["local-large:nothink", "my-gateway-model:fast"]);
    expect(document.body.textContent).not.toContain("bobs-private-model");
    fireEvent.click(within(screen.getByTestId("choice-panel")).getByText("local-large:nothink"));
    fireEvent.click(screen.getByTestId("save"));
    await screen.findByTestId("saved");
    expect(bodies()).toEqual([{ script_route: "local-large:nothink" }]);
  });
  it("a new format may leave the model to the server (no script_route is sent) and picks a team from a menu of its own teams", async () => {
    await open();
    await tab("formats");
    fireEvent.click(screen.getByTestId("new"));
    type("Name", "Fresh");
    fireEvent.click(menuBtn("Team"));
    expect(within(screen.getByTestId("choice-panel")).getAllByTestId("choice").map((b) => b.querySelector(".mi-t")!.textContent)).toEqual(["Crew", "Other crew"]);
    fireEvent.click(within(screen.getByTestId("choice-panel")).getByText("Other crew"));
    expect(menuBtn("Model that writes the script").textContent).toContain("The server's default");
    segPick("Kind", "Interview");
    fireEvent.click(screen.getByTestId("save"));
    await screen.findByTestId("saved");
    expect(bodies()[0]).toMatchObject({ name: "Fresh", team_id: ids.team2, kind: "interview" });
    expect(bodies()[0]).not.toHaveProperty("script_route");
  });
  it("with no teams the team menu is off and says to make a team first", async () => {
    who = "nobody";
    fake.seed.presenter(fake.people.nobody.sub, { name: "Solo person", voice_id: fake.seed.voice(fake.people.nobody.sub, {}) });
    await open();
    await tab("formats");
    fireEvent.click(screen.getByTestId("new"));
    expect((menuBtn("Team") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("editor").textContent).toMatch(/make a team first/);
  });
});

describe("sizes: 0, 1, 6 and 40 presenters and formats; every fixed-set field is a picker", () => {
  for (const n of [0, 1, 6, 40]) {
    it(`${n} presenters and ${n} formats`, async () => {
      seed((A) => {
        const t = n ? fake.seed.team(A, { name: "T", members: [fake.seed.presenter(A, { name: "Seed", voice_id: fake.seed.voice(A, {}) })], user_seat: 0 }) : null;
        for (let i = 0; i < n; i++) {
          fake.seed.presenter(A, { name: "P " + String(i).padStart(2, "0"), role: i % 3 === 0 ? "Host" : "co-host", tone: i % 2 ? "Calm" : "", voice_id: fake.seed.voice(A, { voice: i % 5 === 0 ? "zz_x" + i : "af_heart" }) });
          if (t) fake.seed.format(A, { name: "F " + String(i).padStart(2, "0"), team_id: t, segments: 1 + (i % 12), script_route: "m" + (i % 4) });
        }
      });
      stub();
      ui();
      await waitFor(() => expect(screen.queryByTestId("voices-loading")).toBeNull());
      if (n === 0) { await waitFor(() => expect(screen.getByTestId("voices-empty-presenters")).toBeTruthy()); fireEvent.click(screen.getByTestId("new")); }
      else await waitFor(() => expect(screen.queryAllByTestId("row").length).toBe(n + 1));
      await waitFor(() => expect(screen.getByTestId("editor")).toBeTruthy());
      for (const l of ["Role in a discussion", "Stance", "Tone", "Speed"]) expect(seg(l), l).toBeTruthy();
      for (const l of ["Language", "Speaking style", "Voice"]) expect(menuBtn(l), l).toBeTruthy();
      for (const l of ["Role in a discussion", "Stance", "Tone", "Language", "Speaking style", "Voice", "Speed"]) expect(screen.queryByRole("textbox", { name: l }), l).toBeNull();
      await tab("formats");
      if (n === 0) { fireEvent.click(screen.getByTestId("new")); }
      else await waitFor(() => expect(screen.queryAllByTestId("row").length).toBe(n));
      await waitFor(() => expect(screen.getByTestId("editor")).toBeTruthy());
      for (const l of ["Kind"]) expect(seg(l), l).toBeTruthy();
      for (const l of ["Team", "Segments", "Language", "Model that writes the script"]) expect(menuBtn(l), l).toBeTruthy();
      for (const l of ["Segments", "Language", "Script model route", "Model that writes the script"]) expect(screen.queryByRole("textbox", { name: l }), l).toBeNull();
      expect(screen.getByTestId("editor").querySelectorAll("input[type=number]").length).toBe(0);
      expect(document.querySelectorAll("select, datalist").length).toBe(0);
    });
  }
});

describe("person guard: every awaited write is judged for the person who clicked, before EACH write", () => {
  const dirty = async () => { await open(); await pick("Odd"); segPick("Role in a discussion", "Host"); };
  beforeEach(() => { seed((A) => { fake.seed.presenter(A, { name: "Odd", role: "co-host", voice_id: fake.seed.voice(A, {}) }); }); stub(); });

  it("another person signed in: nothing is sent, and the sentence says so", async () => {
    await dirty();
    hooks.whoamiAs = () => "bob";
    fireEvent.click(screen.getByTestId("save"));
    await waitFor(() => expect(screen.getByTestId("form-error").textContent).toBe("The person signed in changed, so nothing was saved."));
    expect(writes()).toEqual([]);
  });
  it("signed out, and a whoami that cannot be read, are not the same as another person: each has its own sentence and sends nothing", async () => {
    await dirty();
    hooks.whoamiAs = () => "out";
    fireEvent.click(screen.getByTestId("save"));
    await waitFor(() => expect(screen.getByTestId("form-error").textContent).toMatch(/signed out/));
    hooks.whoamiAs = () => "down";
    fireEvent.click(screen.getByTestId("save"));
    await waitFor(() => expect(screen.getByTestId("form-error").textContent).toMatch(/Could not check who is signed in/));
    expect(screen.getByTestId("form-error").textContent).not.toMatch(/person signed in changed/);
    expect(writes()).toEqual([]);
  });
  it("the state epoch moving while the whoami answer is out: nothing is sent", async () => {
    await dirty();
    hooks.whoami = () => resetState(); // the shell reset the page for another person; whoami still says the same one
    fireEvent.click(screen.getByTestId("save"));
    await waitFor(() => expect(screen.getByTestId("form-error")).toBeTruthy());
    expect(writes()).toEqual([]);
  });
  it("the epoch moving while the write is in flight: its answer is dropped, never shown as saved", async () => {
    await dirty();
    hooks.after = () => resetState();
    fireEvent.click(screen.getByTestId("save"));
    await waitFor(() => expect(screen.getByTestId("form-error").textContent).toMatch(/changed while this was saving/));
    expect(screen.queryByTestId("saved")).toBeNull();
  });
  it("a chain of writes asks again before each: a new presenter whose second write finds another person leaves nothing but the first", async () => {
    await open();
    fireEvent.click(screen.getByTestId("new"));
    type("Name", "Chain");
    let calls = 0;
    hooks.whoamiAs = () => (++calls >= 2 ? "bob" : undefined); // the first check says alice, the second says bob
    fireEvent.click(screen.getByTestId("save"));
    await waitFor(() => expect(screen.getByTestId("form-error").textContent).toMatch(/person signed in changed/));
    expect(writes().map((w) => w.replace(/^(\w+ \/\w+).*/, "$1"))).toEqual(["POST /voices"]); // not the presenter, and not a delete under bob
  });
  it("a whoami that never answers and a write that never answers each end in a sentence (no spinner for ever), and a late answer is never shown as saved", async () => {
    const was = { ...GUARD_MS };
    GUARD_MS.who = 80; GUARD_MS.write = 120;
    try {
      await dirty();
      let hold = true;
      setFetcher(async (u, init) => {
        if (hold && u === "/workbench/workspace/whoami") return new Promise<Response>(() => {});
        const method = (init?.method ?? "GET").toUpperCase();
        if (method === "PATCH") return new Promise<Response>((res) => { lateAnswers.push(() => res(new Response(JSON.stringify({ id: "x" }), { status: 200 }))); });
        const a = fake.handle(method, u, init?.body ? JSON.parse(String(init.body)) : undefined, who);
        return new Response(JSON.stringify(a.body), { status: a.status });
      });
      fireEvent.click(screen.getByTestId("save"));
      await waitFor(() => expect(screen.getByTestId("form-error").textContent).toMatch(/Could not check who is signed in/));
      expect((screen.getByTestId("save") as HTMLButtonElement).disabled).toBe(false); // the button is live again
      hold = false;
      fireEvent.click(screen.getByTestId("save"));
      await waitFor(() => expect(screen.getByTestId("form-error").textContent).toMatch(/did not answer in time/), { timeout: 3000 });
      releaseLate(); await flush(); // the late answer arrives, and is taken in (or dropped) before the next line looks
      expect(screen.queryByTestId("saved")).toBeNull();
    } finally { Object.assign(GUARD_MS, was); }
  });
  it("Save locks from the first click: a second click while the first is out sends one request", async () => {
    await dirty();
    const save = screen.getByTestId("save") as HTMLButtonElement;
    act(() => { save.click(); save.click(); }); // both clicks land before React re-renders the button as disabled
    await screen.findByTestId("saved");
    expect(writes().length).toBe(1);
  });
  it("teams and formats use the same guard (a save under another person sends nothing)", async () => {
    seed((A) => { const p = fake.seed.presenter(A, { name: "P", voice_id: fake.seed.voice(A, {}) }); const t = fake.seed.team(A, { name: "Crew", members: [p], user_seat: 0 }); fake.seed.format(A, { name: "Fmt", team_id: t }); });
    stub();
    await open();
    await tab("teams"); await pick("Crew"); type("Name", "Crew 2");
    hooks.whoamiAs = () => "bob";
    fireEvent.click(screen.getByTestId("save"));
    await waitFor(() => expect(screen.getByTestId("form-error").textContent).toMatch(/person signed in changed/));
    await tab("formats"); await pick("Fmt"); type("Name", "Fmt 2");
    fireEvent.click(screen.getByTestId("save"));
    await waitFor(() => expect(screen.getByTestId("form-error").textContent).toMatch(/person signed in changed/));
    expect(writes()).toEqual([]);
  });
});


describe("focus: type your own or search for an existing one (one field)", () => {
  const NB = " ";
  it("a typed focus holding the separator is stored so it comes back as ONE chip; odd punctuation, other scripts, emoji and very long text", () => {
    expect(focusStore("  supply chain, pricing ")).toBe(`supply chain,${NB}pricing`);
    expect(focusChips(focusAdd("a", focusStore("x, y"))).map((c) => c.text)).toEqual(["a", `x,${NB}y`]); // two chips, not three
    for (const t of ["x, y, z", "a,b", "a ,b", "a,  b", ",", "a,", "Q: why? (really), yes!", "日本語, ключ, مرحبا", "😀, ok", "é, é"]) {
      const stored = focusAdd("first", focusStore(t));
      expect(focusChips(stored).length, t).toBe(2);
      expect(focusChips(stored)[1].text, t).toBe(focusStore(t));
      expect(focusRemove(stored, 1), t).toBe("first");
    }
    expect(focusKey("É")).toBe(focusKey("É")); // the same letter, composed or not
    expect(focusKey(`Supply,${NB}Chain`)).toBe(focusKey("supply, chain"));
  });
  it("what is refused, and why: empty, a line break, a duplicate in another letter case, and the 1,000-character limit (stated before it is reached)", () => {
    expect(focusProblem("", "   ")).toMatch(/Type a focus/);
    expect(focusProblem("", "a\nb")).toMatch(/one line/);
    expect(focusProblem("", "a\u0000b")).toMatch(/one line/);
    expect(focusProblem("Risks, Costs", "COSTS")).toMatch(/already there/);
    expect(focusProblem(`Supply,${NB}chain`, "supply, CHAIN")).toMatch(/already there/);
    expect(focusProblem("", "x".repeat(FOCUS_MAX))).toBeNull();
    expect(focusProblem("", "x".repeat(FOCUS_MAX + 1))).toMatch(/does not fit/);
    const cur = "a".repeat(990);
    expect(focusLeft(cur)).toBe(10);
    expect(focusProblem(cur, "b".repeat(7))).toBeNull(); // 990 + 2 + 7 = 999
    expect(focusProblem(cur, "b".repeat(8))).toBeNull(); // exactly 1000
    expect(focusProblem(cur, "b".repeat(9))).toMatch(/10 are left/);
    expect(focusProblem("日".repeat(500), "本".repeat(497))).toBeNull(); // counted in UTF-16 units; stricter than the server for emoji (each is two here)
  });
  it("the focuses already used: once each ignoring case, without the canvas's eight, in order", () => {
    expect(usedFocuses([])).toEqual([]);
    expect(usedFocuses([{ focus: "Quality, risks, Zebra" }, { focus: "quality, Alpha" }, { focus: "" }, { focus: `my,${NB}own` }])).toEqual(["Alpha", `my,${NB}own`, "Quality", "Zebra"]);
  });
  const two = () => {
    seed((A) => {
      fake.seed.presenter(A, { name: "First", focus: "Quality, Alpha thing", voice_id: fake.seed.voice(A, {}) });
      fake.seed.presenter(A, { name: "Second", focus: "", voice_id: fake.seed.voice(A, {}) });
      fake.seed.presenter(fake.people.bob.sub, { name: "Bobs", focus: "BOB-SECRET-FOCUS", voice_id: fake.seed.voice(fake.people.bob.sub, {}) });
    });
    stub();
  };
  const chipsOf = () => within(screen.getByTestId("pick-focus")).queryAllByTestId("focus-chip").map((c) => c.querySelector(".chip-t")!.textContent);
  const typeIn = (v: string) => fireEvent.change(screen.getByTestId("choice-filter"), { target: { value: v } });
  it("typing filters the canvas's eight and the focuses already used (never another person's); a click adds the row", async () => {
    two();
    await open();
    await pick("Second");
    fireEvent.click(screen.getByTestId("pick-focus-add"));
    const rows = () => within(screen.getByTestId("choice-panel")).getAllByTestId("choice").map((b) => b.querySelector(".mi-t")!.textContent);
    expect(rows()).toEqual([...FOCUS_CHOICES, "Alpha thing", "Quality"]);
    expect(within(screen.getByTestId("choice-panel")).getAllByTestId("choice-head").map((h) => h.textContent)).toEqual(["Suggested", "Already on your presenters"]);
    expect(document.body.textContent).not.toContain("BOB-SECRET-FOCUS");
    typeIn("alp");
    expect(rows()).toEqual(["Alpha thing"]);
    expect(screen.getByTestId("choice-count").textContent).toMatch(/1 match\./);
    fireEvent.click(within(screen.getByTestId("choice-panel")).getByText("Alpha thing"));
    expect(chipsOf()).toEqual(["Alpha thing"]);
  });
  it("Enter adds what was typed as a new chip (one chip even with a comma and a space), and what is saved comes back as that one chip", async () => {
    two();
    await open();
    await pick("Second");
    fireEvent.click(screen.getByTestId("pick-focus-add"));
    typeIn("my own, thing");
    expect(screen.getByTestId("choice-add").textContent).toContain("my own, thing");
    expect(screen.getByTestId("choice-count").textContent).toMatch(/Nothing matches\. Press Enter to add it\./);
    fireEvent.keyDown(screen.getByTestId("choice-filter"), { key: "Enter" });
    expect(chipsOf()).toEqual([`my own,${NB}thing`]);
    fireEvent.click(screen.getByTestId("save"));
    await screen.findByTestId("saved");
    expect(bodies()).toEqual([{ focus: `my own,${NB}thing` }]);
    await pick("First"); await pick("Second");
    await waitFor(() => expect(chipsOf()).toEqual([`my own,${NB}thing`])); // one chip after a re-read, not two
  });
  it("what is typed and already a row is picked, not added twice; a duplicate in another letter case is refused with its reason and Enter adds nothing", async () => {
    two();
    await open();
    await pick("Second");
    fireEvent.click(screen.getByTestId("pick-focus-add"));
    typeIn("risks");
    expect(screen.queryByTestId("choice-add")).toBeNull();
    fireEvent.keyDown(screen.getByTestId("choice-filter"), { key: "Enter" });
    expect(chipsOf()).toEqual(["Risks"]);
    fireEvent.click(screen.getByTestId("pick-focus-add"));
    typeIn("RISKS");
    expect(screen.queryByTestId("choice-add")).toBeNull();
    expect(screen.getByTestId("choice-reason").textContent).toMatch(/already there/);
    fireEvent.keyDown(screen.getByTestId("choice-filter"), { key: "Enter" });
    expect(chipsOf()).toEqual(["Risks"]);
    typeIn("a\u0001b");
    expect(screen.getByTestId("choice-reason").textContent).toMatch(/one line/);
  });
  it("the characters left are said, and a focus that would pass 1,000 is refused with the number left", async () => {
    seed((A) => { fake.seed.presenter(A, { name: "Full", focus: "a".repeat(990), voice_id: fake.seed.voice(A, {}) }); });
    stub();
    await open();
    await pick("Full");
    expect(screen.getByTestId("focus-left").textContent).toBe("10 of 1000 characters left.");
    fireEvent.click(screen.getByTestId("pick-focus-add"));
    expect(within(screen.getByTestId("choice-panel")).getAllByTestId("choice").map((b) => b.getAttribute("data-v")).sort()).toEqual(["Costs", "Hardware", "Privacy", "Risks", "Software"]); // only what fits in 10 characters is offered
    typeIn("z".repeat(20));
    expect(screen.getByTestId("choice-reason").textContent).toMatch(/10 are left/);
    expect(screen.queryByTestId("choice-add")).toBeNull();
    typeIn("z".repeat(8));
    expect(screen.getByTestId("choice-add")).toBeTruthy(); // 990 + 2 + 8 = 1000
    fireEvent.keyDown(screen.getByTestId("choice-filter"), { key: "Enter" });
    expect(screen.getByTestId("focus-left").textContent).toBe("Focus is full (1000 characters).");
    fireEvent.click(screen.getByTestId("save"));
    await screen.findByTestId("saved");
    expect(String(bodies()[0].focus).length).toBe(1000); // the server's own limit accepted it
  });
  it("keyboard: Down from the box reaches the rows, a row picks, Esc closes and returns to the button; the box and the status line are named", async () => {
    two();
    await open();
    await pick("Second");
    const b = screen.getByTestId("pick-focus-add");
    expect(b.getAttribute("aria-label")).toBe("Add a focus: + Add a focus");
    fireEvent.click(b);
    expect(screen.getByTestId("choice-filter").getAttribute("aria-label")).toMatch(/Search or type your own focus/);
    typeIn("c");
    const panel = screen.getByTestId("choice-panel");
    expect(within(panel).getByRole("status").textContent).toMatch(/matches\./);
    fireEvent.keyDown(screen.getByTestId("choice-filter"), { key: "ArrowDown" });
    const first = within(panel).getAllByTestId("choice")[0];
    await waitFor(() => expect(document.activeElement).toBe(first));
    fireEvent.click(first);
    expect(chipsOf().length).toBe(1);
    expect(document.activeElement).toBe(screen.getByTestId("pick-focus-add"));
    fireEvent.click(screen.getByTestId("pick-focus-add"));
    fireEvent.keyDown(screen.getByTestId("choice-panel"), { key: "Escape" });
    expect(screen.queryByTestId("choice-panel")).toBeNull();
    expect(document.activeElement).toBe(screen.getByTestId("pick-focus-add"));
  });
});

describe("a create that got no answer in time may still have made the row: the lists decide, and the editor becomes the row", () => {
  type Kind = "presenters" | "teams" | "formats" | "voices"; // "voices": the voice link made before a presenter (only lateCreate takes it)
  // The first POST of the kind is made by the fetcher below: "lands" = the server makes the row at once and never answers; "held" = nothing is made until
  // the test calls land() (and it never answers either). Everything else goes to the fake as usual (reads can be held with holdReads()).
  const lateCreate = (kind: Kind, mode: "lands" | "held") => {
    let first = true; let land: () => void = () => {};
    setFetcher(async (u, init) => {
      const method = (init?.method ?? "GET").toUpperCase();
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      if (u === "/workbench/workspace/whoami") return new Response(JSON.stringify(fake.handle("GET", u, undefined, who).body), { status: 200 });
      if (method === "GET") { const a = fake.handle(method, u, body, who); if (holdGets) await new Promise<void>((r) => heldGets.push(r)); return new Response(JSON.stringify(a.body), { status: a.status }); }
      sent.push({ method, url: u, body }); requestLog();
      if (method === "POST" && u.endsWith("/" + kind) && first) {
        first = false;
        if (mode === "lands") fake.handle(method, u, body, who);
        else land = () => { fake.handle(method, u, body, who); };
        return new Promise<Response>(() => {}); // the answer never comes
      }
      const a = fake.handle(method, u, body, who);
      return new Response(JSON.stringify(a.body), { status: a.status });
    });
    return { land: () => land() };
  };
  const seedAll = (extra?: (A: string) => void) => seed((A) => {
    const p = fake.seed.presenter(A, { name: "Alex", voice_id: fake.seed.voice(A, {}) });
    ids.team = fake.seed.team(A, { name: "Crew", members: [p], user_seat: 0 });
    extra?.(A);
  });
  const creates = (kind: Kind) => sent.filter((x) => x.method === "POST" && x.url.endsWith("/" + kind)).length;
  const line = () => screen.queryByTestId("form-error")?.textContent ?? "";
  const note = () => screen.queryByTestId("draft-note")?.textContent ?? "";
  // fills a new row of the kind with the name and one more thing, and presses Create
  const fill = async (kind: Exclude<Kind, "voices">, name: string) => {
    if (kind !== "presenters") await tab(kind);
    fireEvent.click(screen.getByTestId("new"));
    type("Name", name);
    if (kind === "presenters") segPick("Tone", "Sharp");
    if (kind === "teams") fireEvent.click(screen.getByRole("button", { name: "Add Alex" }));
    if (kind === "formats") choose("Team", "Crew");
  };
  const shownThing = (kind: Kind) => (kind === "presenters" ? segOn("Tone")[0] : kind === "teams" ? screen.getAllByTestId("team-order")[0].textContent : menuBtn("Team").textContent);

  for (const kind of ["presenters", "teams", "formats"] as Exclude<Kind, "voices">[]) {
    it(`${kind}: after a create without an answer the lists show the row, and the editor becomes it (no "not saved yet", no second row)`, async () => {
      const was = { ...GUARD_MS }; GUARD_MS.write = 150;
      try {
        seedAll(); stub();
        await open();
        await fill(kind, "Fresh");
        lateCreate(kind, "lands");
        holdReads(); // so the sentence of the moment of the time-out can be looked at before the lists answer
        fireEvent.click(screen.getByTestId("save"));
        await waitFor(() => expect(line()).toMatch(/may still have been saved/), { timeout: 3000 });
        expect(note()).toMatch(/may or may not have been saved/);
        expect(note()).not.toMatch(/not saved yet/);
        expect((screen.getByTestId("save") as HTMLButtonElement).disabled).toBe(false); // Create stays on
        releaseReads(); // the lists now hold the row
        await waitFor(() => expect(screen.getByTestId("editor-name").textContent).toBe("Fresh"), { timeout: 3000 });
        expect(screen.getByRole("button", { name: /^Delete / })).toBeTruthy(); // an existing row's editor
        expect(note()).not.toMatch(/not saved yet/);
        expect(line()).toBe("");
        expect((screen.getByTestId("save") as HTMLButtonElement).disabled).toBe(true); // nothing is left to save
        expect(creates(kind)).toBe(1);
        expect([...fake.t[kind].values()].filter((r) => r.name === "Fresh").length).toBe(1);
        expect(shownThing(kind)).toBeTruthy();
        if (kind === "presenters") expect(segOn("Tone")).toEqual(["Sharp"]); // its server values
      } finally { Object.assign(GUARD_MS, was); }
    });
  }
  it("only what the person did after the press of Create stays: a new name typed meanwhile is an unsaved change of the row that was made", async () => {
    const was = { ...GUARD_MS }; GUARD_MS.write = 150;
    try {
      seedAll(); stub();
      await open();
      await fill("teams", "Fresh");
      type("Description", "d-before"); // before the press: it is sent with the create
      lateCreate("teams", "lands");
      holdReads();
      fireEvent.click(screen.getByTestId("save"));
      type("Name", "Fresh two"); // after the press
      await waitFor(() => expect(line()).toMatch(/may still have been saved/), { timeout: 3000 });
      releaseReads();
      await waitFor(() => expect(screen.getByTestId("editor-name").textContent).toBe("Fresh"), { timeout: 3000 });
      expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Fresh two");
      expect(note()).toMatch(/One change not saved yet \(the name\)/); // only the name: the order was sent with the create
      expect(creates("teams")).toBe(1);
      // what was done before the press is not carried as an edit: another device's change to it shows, and the next Save sends only the name
      [...fake.t.teams.values()].find((t) => t.name === "Fresh").description = "d-other";
      sent.length = 0;
      fireEvent.click(screen.getByTestId("save"));
      await waitFor(() => expect(bodies()).toEqual([{ name: "Fresh two" }]));
      await waitFor(() => expect((screen.getByLabelText("Description") as HTMLTextAreaElement).value).toBe("d-other"));
    } finally { Object.assign(GUARD_MS, was); }
  });
  it("a row of that name that was there before the create is not taken for the new one: the line stays and the editor stays", async () => {
    const was = { ...GUARD_MS }; GUARD_MS.write = 150;
    try {
      seedAll((A) => { const p = fake.seed.presenter(A, { name: "Sam", voice_id: fake.seed.voice(A, {}) }); fake.seed.team(A, { name: "Fresh", members: [p], user_seat: 0 }); }); stub();
      await open();
      await fill("teams", "Fresh");
      lateCreate("teams", "held"); // nothing is made
      holdReads();
      fireEvent.click(screen.getByTestId("save"));
      await waitFor(() => expect(line()).toMatch(/may still have been saved/), { timeout: 3000 });
      releaseReads(); await flush();
      expect(screen.getByTestId("editor-name").textContent).toBe("New team");
      expect(line()).toMatch(/may still have been saved/);
      expect(note()).toMatch(/may or may not/);
      expect((screen.getByTestId("save") as HTMLButtonElement).disabled).toBe(false);
    } finally { Object.assign(GUARD_MS, was); }
  });
  it("presenter names are not unique on the server: a second row of that name made elsewhere during the wait means nothing is chosen (the line stays, the person looks at the list)", async () => {
    const was = { ...GUARD_MS }; GUARD_MS.write = 150;
    try {
      seedAll(); stub();
      await open();
      await fill("presenters", "Fresh");
      lateCreate("presenters", "lands");
      holdReads();
      fireEvent.click(screen.getByTestId("save"));
      fake.seed.presenter(fake.people.alice.sub, { name: "Fresh", tone: "Sharp", voice_id: fake.seed.voice(fake.people.alice.sub, {}) }); // made from another tab, meanwhile, with the same words
      await waitFor(() => expect(line()).toMatch(/may still have been saved/), { timeout: 3000 });
      releaseReads(); await flush();
      expect(screen.getByTestId("editor-name").textContent).toBe("New presenter"); // two new rows of that name: not chosen
      expect(line()).toMatch(/may still have been saved/);
      expect(note()).toMatch(/may or may not/);
      expect((screen.getByTestId("save") as HTMLButtonElement).disabled).toBe(false);
      expect([...fake.t.presenters.values()].filter((r) => r.name === "Fresh").length).toBe(2);
    } finally { Object.assign(GUARD_MS, was); }
  });
  it("a presenter of that name that was there before is not the new one: the editor becomes the row this create made", async () => {
    const was = { ...GUARD_MS }; GUARD_MS.write = 150;
    try {
      seedAll((A) => { fake.seed.presenter(A, { name: "Fresh", tone: "Calm", voice_id: fake.seed.voice(A, {}) }); }); stub();
      await open(2);
      await fill("presenters", "Fresh");
      lateCreate("presenters", "lands");
      fireEvent.click(screen.getByTestId("save"));
      await waitFor(() => expect(screen.getByRole("button", { name: /^Delete / })).toBeTruthy(), { timeout: 3000 });
      expect(screen.getByTestId("editor-name").textContent).toBe("Fresh");
      expect(segOn("Tone")).toEqual(["Sharp"]); // ours, not the old Calm one
      expect(creates("presenters")).toBe(1);
    } finally { Object.assign(GUARD_MS, was); }
  });
  it("Create pressed twice quickly on a new presenter makes one presenter (and one voice link)", async () => {
    seedAll(); stub();
    await open();
    await fill("presenters", "Twice");
    const save = screen.getByTestId("save") as HTMLButtonElement;
    act(() => { save.click(); save.click(); }); // both clicks land before React shows the button as busy
    await waitFor(() => expect(screen.getByTestId("editor-name").textContent).toBe("Twice"));
    expect(creates("presenters")).toBe(1);
    expect(sent.filter((x) => x.method === "POST" && x.url.endsWith("/voices")).length).toBe(1);
    expect([...fake.t.presenters.values()].filter((r) => r.name === "Twice").length).toBe(1);
  });
  for (const kind of ["presenters", "teams", "formats"] as Exclude<Kind, "voices">[]) {
    const noun = kind === "presenters" ? "New presenter" : kind === "teams" ? "New team" : "New format";
    it(`${kind}: the row appears only at a second read: the line stays, Create reads the list first, finds the row and opens it; no second create is sent`, async () => {
      const was = { ...GUARD_MS }; GUARD_MS.write = 150;
      try {
        seedAll(); stub();
        await open();
        await fill(kind, "Fresh");
        const late = lateCreate(kind, "held");
        fireEvent.click(screen.getByTestId("save"));
        await waitFor(() => expect(line()).toMatch(/may still have been saved/), { timeout: 3000 });
        await flush(); // the first read did not hold the row (it was not made yet)
        expect(screen.getByTestId("editor-name").textContent).toBe(noun);
        expect(line()).toMatch(/may still have been saved/);
        expect(note()).toMatch(/may or may not/);
        late.land(); // now the server makes it
        fireEvent.click(screen.getByTestId("save")); // Create again: the list is read first
        await waitFor(() => expect(screen.getByTestId("editor-name").textContent).toBe("Fresh"), { timeout: 3000 });
        expect(creates(kind)).toBe(1);
        expect([...fake.t[kind].values()].filter((r) => r.name === "Fresh").length).toBe(1);
      } finally { Object.assign(GUARD_MS, was); }
    });
    it(`${kind}: a list that cannot be read: Create sends nothing, says so, and the line stays`, async () => {
      const was = { ...GUARD_MS }; GUARD_MS.write = 150;
      try {
        seedAll(); stub();
        await open();
        await fill(kind, "Fresh");
        lateCreate(kind, "held");
        fireEvent.click(screen.getByTestId("save"));
        await waitFor(() => expect(line()).toMatch(/may still have been saved/), { timeout: 3000 });
        setFetcher(async (u, init) => {
          const method = (init?.method ?? "GET").toUpperCase();
          if (u === "/workbench/workspace/whoami") return new Response(JSON.stringify(fake.handle("GET", u, undefined, who).body), { status: 200 });
          if (method === "GET") return new Response("{}", { status: 500 });
          sent.push({ method, url: u, body: undefined as never }); return new Response("{}", { status: 500 });
        });
        sent.length = 0;
        fireEvent.click(screen.getByTestId("save"));
        await waitFor(() => expect(line()).toMatch(/could not be read, so nothing was sent/));
        expect(sent).toEqual([]);
        expect(note()).toMatch(/may or may not/);
      } finally { Object.assign(GUARD_MS, was); }
    });
    it(`${kind}: a row of the sent name that does NOT hold what was sent is not taken (the create did not land, the same name was made elsewhere): the line and the typed words stay`, async () => {
      const was = { ...GUARD_MS }; GUARD_MS.write = 150;
      try {
        seedAll((A) => {
          const v = fake.seed.voice(A, {});
          ids.sam = fake.seed.presenter(A, { name: "Sam", voice_id: v });
          ids.team2 = fake.seed.team(A, { name: "Other crew", members: [ids.sam], user_seat: 0 });
        }); stub();
        await open(2);
        await fill(kind, "Fresh");
        lateCreate(kind, "held"); // the create is never made
        holdReads();
        fireEvent.click(screen.getByTestId("save"));
        const A = fake.people.alice.sub;
        // made elsewhere meanwhile: the same name with other words, and a new row with another name
        if (kind === "presenters") { fake.seed.presenter(A, { name: "Fresh", tone: "Calm", voice_id: fake.seed.voice(A, {}) }); fake.seed.presenter(A, { name: "Other", voice_id: fake.seed.voice(A, {}) }); }
        if (kind === "teams") { fake.seed.team(A, { name: "Fresh", members: [ids.sam], user_seat: 0 }); fake.seed.team(A, { name: "Other", members: [ids.sam], user_seat: 0 }); }
        if (kind === "formats") { fake.seed.format(A, { name: "Fresh", team_id: ids.team2 }); fake.seed.format(A, { name: "Other", team_id: ids.team }); }
        await waitFor(() => expect(line()).toMatch(/may still have been saved/), { timeout: 3000 });
        releaseReads(); await flush();
        expect(screen.getByTestId("editor-name").textContent).toBe(noun); // not taken: the words are still here
        expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Fresh");
        expect(line()).toMatch(/may still have been saved/);
        expect(note()).toMatch(/may or may not/);
        if (kind === "presenters") expect(segOn("Tone")).toEqual(["Sharp"]);
      } finally { Object.assign(GUARD_MS, was); }
    });
  }
  it("presenters: the sentence after a create without an answer says what is true (a second try can make a second presenter); teams and formats do not say it", async () => {
    const was = { ...GUARD_MS }; GUARD_MS.write = 150;
    try {
      seedAll(); stub();
      await open();
      await fill("presenters", "Fresh");
      lateCreate("presenters", "held");
      fireEvent.click(screen.getByTestId("save"));
      await waitFor(() => expect(line()).toMatch(/may still have been saved/), { timeout: 3000 });
      expect(line()).toMatch(/Creating it again can make a second presenter/);
      expect(line()).not.toMatch(/is refused/);
      cleanup(); seedAll(); stub();
      await open();
      await fill("teams", "Fresh");
      lateCreate("teams", "held");
      fireEvent.click(screen.getByTestId("save"));
      await waitFor(() => expect(line()).toMatch(/may still have been saved/), { timeout: 3000 });
      expect(line()).not.toMatch(/second presenter|is refused/);
    } finally { Object.assign(GUARD_MS, was); }
  });
  it("Create pressed again after a lost answer, another presenter opened while the list is read: the answer does not move the screen and nothing is sent", async () => {
    const was = { ...GUARD_MS }; GUARD_MS.write = 150;
    try {
      seedAll(); stub();
      await open();
      await fill("presenters", "Fresh");
      lateCreate("presenters", "lands");
      holdReads(); // no list read answers yet
      fireEvent.click(screen.getByTestId("save"));
      await waitFor(() => expect(line()).toMatch(/may still have been saved/), { timeout: 3000 });
      fireEvent.click(screen.getByTestId("save")); // Create again: the list is read first (held)
      await waitFor(() => expect(heldGets.length).toBeGreaterThan(0));
      await pick("Alex"); // the person opens another presenter while that read is out
      type("Backstory", "words typed in Alex");
      releaseReads(); await flush();
      expect(screen.getByTestId("editor-name").textContent).toBe("Alex"); // not moved to the row that was found
      expect((screen.getByLabelText("Backstory") as HTMLTextAreaElement).value).toBe("words typed in Alex");
      expect(creates("presenters")).toBe(1); // and no second create was sent
    } finally { Object.assign(GUARD_MS, was); }
  });
  it("only the voice link's request got no answer: the presenter was never sent, and the screen says that (not 'may or may not have been saved'); Create stays on", async () => {
    const was = { ...GUARD_MS }; GUARD_MS.write = 150;
    try {
      seedAll(); stub();
      await open();
      await fill("presenters", "Fresh");
      lateCreate("voices" as Kind, "held");
      fireEvent.click(screen.getByTestId("save"));
      await waitFor(() => expect(line()).toMatch(/when the voice was made, so nothing was sent and nothing was saved/), { timeout: 3000 });
      expect(note()).not.toMatch(/may or may not/);
      expect(line()).not.toMatch(/may still have been saved/);
      expect(creates("presenters")).toBe(0); // the presenter was never sent
      expect((screen.getByTestId("save") as HTMLButtonElement).disabled).toBe(false);
      expect(screen.getByTestId("editor-name").textContent).toBe("New presenter");
    } finally { Object.assign(GUARD_MS, was); }
  });
  it("a retry after a create that did not land reuses the voice link the first try made (one voice link, one presenter)", async () => {
    const was = { ...GUARD_MS }; GUARD_MS.write = 150;
    try {
      seedAll(); stub();
      await open();
      await fill("presenters", "Fresh");
      lateCreate("presenters", "held"); // the first create is never made and never answers
      fireEvent.click(screen.getByTestId("save"));
      await waitFor(() => expect(line()).toMatch(/may still have been saved/), { timeout: 3000 });
      fireEvent.click(screen.getByTestId("save")); // the list is read first, shows nothing, and the create is sent again (it answers)
      await waitFor(() => expect(screen.getByTestId("editor-name").textContent).toBe("Fresh"), { timeout: 3000 });
      expect(sent.filter((x) => x.method === "POST" && x.url.endsWith("/voices")).length).toBe(1); // the link of the first try
      expect(creates("presenters")).toBe(2);
      const made = [...fake.t.presenters.values()].filter((r) => r.name === "Fresh");
      expect(made.length).toBe(1);
      expect(made[0].voice_id).toBe(JSON.stringify(sent.find((x) => x.method === "POST" && x.url.endsWith("/presenters"))!.body).match(/voice-[0-9a-f-]+/)![0]);
    } finally { Object.assign(GUARD_MS, was); }
  });
  it("usePending: a read that started before the time-out does not decide, one that started after does, and an editor that is gone is not moved", () => {
    const form = { ref: { current: make({ name: "" }, 0) } };
    const found: string[] = [];
    const rows = [{ id: "new1", name: "Fresh" }];
    const { result, rerender } = renderHook(({ at, alive }: { at: number; alive: boolean }) => usePending(rows, at, form, (r) => ({ name: r.name }), () => alive, (id) => { found.push(id); }), { initialProps: { at: 5, alive: true } });
    result.current.ref.current = { name: "Fresh", before: [], rev: 0, lateAt: 10, sent: { name: "Fresh" } };
    rerender({ at: 7, alive: true }); expect(found).toEqual([]); // started before the time-out
    rerender({ at: 12, alive: false }); expect(found).toEqual([]); // the editor is gone: the answer does not move the screen
    rerender({ at: 13, alive: true }); expect(found).toEqual(["new1"]);
  });
});

describe("the shared components say when to use which, and any screen can use them", () => {
  it("the header names ItemPicker, Segmented and ChoiceMenu, and the styles carry only .cc rules", () => {
    const head = readFileSync("src/components/ChoiceMenu.tsx", "utf8").split("\n").slice(0, 20).join("\n");
    expect(head).toMatch(/WHEN TO USE WHICH/); expect(head).toMatch(/ItemPicker/); expect(head).toMatch(/Segmented/); expect(head).toMatch(/Any screen may use/);
    const css = readFileSync("src/components/choice-controls.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const sels = [...css.matchAll(/(?:^|[}{;])\s*([^{}@;]+)\{/g)].flatMap((m) => m[1].split(",").map((x) => x.trim())).filter(Boolean);
    expect(sels.length).toBeGreaterThan(20);
    expect(sels.filter((x) => !/^\.cc(\s|\.|:|$)/.test(x))).toEqual([]);
    expect(SEGMENTS_HINT).toMatch(/one topic, or part of one/);
    expect(SEGMENTS_HINT).not.toMatch(/minute/i);
  });
});


describe("round 3: the canvas's rows, hints, prompt choice, member rows, default button, use-it-for boxes, preview", () => {
  const withAll = () => {
    seed((A) => {
      const v = fake.seed.voice(A, { voice: "af_heart", speed: 1 });
      const m1 = fake.seed.presenter(A, { name: "Mara", role: "Host", voice_id: v, grounded_in: [{ kind: "topic", ref: "r", label: "retrieval" }, { kind: "source", ref: "s", label: "A private note", private: true }] });
      const m2 = fake.seed.presenter(A, { name: "Dev", role: "Builder", voice_id: fake.seed.voice(A, { voice: "zz_custom", speed: 1 }) });
      const t = fake.seed.team(A, { name: "Crew", members: [m1, m2], user_seat: 1 });
      ids.fmtR3 = fake.seed.format(A, { name: "Brief", team_id: t, use_for: ["research"], is_default: false });
    });
    stub();
  };
  const hintOf = (label: string) => {
    const l = screen.getAllByText(label).find((e) => e.classList.contains("f-label"))!;
    return l.closest(".fl")!.querySelector(".fh")?.textContent ?? null;
  };
  it("the labels and hints are the canvas's words, the hint sits under the label (not in the control column), and every spoken name contains its visible text", async () => {
    withAll();
    await open();
    await pick("Mara");
    const want: [string, string][] = [
      ["Role in a discussion", "What they do when the team talks."], ["Personality", "How they come across."], ["Backstory", "Where their knowledge comes from."],
      ["Focus and field", "What they pay attention to."], ["Voice", "Made on this server (Kokoro)."], ["System prompt", "What the model is told before writing their lines."],
      ["Grounded in", "These links are kept with the presenter. They are not used by the show yet."],
    ];
    for (const [l, h] of want) expect(hintOf(l), l).toBe(h);
    expect(within(seg("Role in a discussion")).getAllByRole("radio").length).toBe(5);
    expect(screen.getByLabelText("Personality").getAttribute("aria-describedby")).toBeTruthy();
    expect(screen.getByLabelText("Personality").closest(".f-ctl")!.textContent).not.toContain("How they come across.");
    // the words the person cannot see are not the only name: each control's name contains what is drawn on it
    expect(menuBtn("Voice").getAttribute("aria-label")).toContain(menuBtn("Voice").textContent!.replace("▼", ""));
    expect(screen.getByTestId("sample-play").textContent).toBe("▶ Preview"); // the canvas's playLabel
    await tab("formats"); await pick("Brief");
    expect(hintOf("Briefing")).toBe("The instructions every episode in this format starts from.");
    expect(hintOf("Use it for")).toBeNull(); // the canvas has none: the sentence is the group's tooltip
    expect(screen.getByRole("group", { name: "Use it for" }).getAttribute("title")).toBe("Leave all off to use it for anything.");
    expect(hintOf("Segments")).toBe(SEGMENTS_HINT);
    await tab("teams"); await pick("Crew");
    expect(hintOf("Who's in it, in speaking order")).toMatch(/Up to 25 presenters/);
  });
  it("Grounded in is a two-column row of read-only content: a kind tag, the label, a private tag; no control", async () => {
    withAll();
    await open();
    await pick("Mara");
    const g = screen.getByTestId("grounded");
    expect(g.classList.contains("f")).toBe(true);
    expect(within(g).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["topicretrieval", "sourceA private noteprivate to you"]);
    expect(g.querySelectorAll("input, button, a").length).toBe(0);
    await pick("Dev");
    expect(screen.getByTestId("grounded").textContent).toContain("No links.");
  });
  it("System prompt: the canvas's source line and button; the choice writes system_prompt_mode exactly as the radios did (own, then back to built)", async () => {
    withAll();
    await open();
    await pick("Mara");
    const t = screen.getByTestId("prompt-toggle");
    expect(t.textContent).toBe("Edit it directly");
    expect(screen.getByTestId("prompt-source").textContent).toBe("Built from the fields above; it updates as you change them.");
    fireEvent.click(t);
    expect(screen.getByTestId("prompt-toggle").textContent).toBe("Go back to the built prompt");
    expect(screen.getByTestId("prompt-source").textContent).toBe("Your own prompt. Changes above no longer change it.");
    fireEvent.change(screen.getByLabelText("System prompt, your own"), { target: { value: "You are Mara." } });
    fireEvent.click(screen.getByTestId("save"));
    await screen.findByTestId("saved");
    expect(bodies()).toEqual([{ system_prompt_mode: "own", system_prompt: "You are Mara." }]);
    fireEvent.click(screen.getByTestId("prompt-toggle"));
    fireEvent.click(screen.getByTestId("save"));
    await waitFor(() => expect(bodies().length).toBe(2));
    expect(bodies()[1]).toEqual({ system_prompt_mode: "built" });
    expect(requestLog().some((r) => /built|preview/i.test(r.url))).toBe(false); // no read of a built prompt exists: none is shown
  });
  it("Teams: each member row carries the role, Untested and the voice in words; the arrows and Take out are real buttons that write the same order and seat", async () => {
    withAll();
    await open();
    await tab("teams"); await pick("Crew");
    const rows = within(screen.getByTestId("team-order")).getAllByRole("listitem");
    expect(rows.map((r) => r.querySelector(".seat-name")!.textContent)).toEqual(["Mara", "You", "Dev"]);
    expect(within(rows[0]).getByTestId("member-role").textContent).toBe("Host");
    expect(within(rows[0]).getByTestId("member-untested").textContent).toBe("Untested");
    expect(within(rows[0]).getByTestId("member-voice").textContent).toBe("Heart (US female)");
    expect(within(rows[2]).getByTestId("member-voice").textContent).toBe("zz_custom"); // an unknown voice is its id
    expect(within(rows[1]).queryByTestId("member-role")).toBeNull(); // your own seat has none
    const up = screen.getByRole("button", { name: "Move Dev up" });
    expect(up.textContent).toBe("↑");
    fireEvent.click(up);
    fireEvent.click(screen.getByRole("button", { name: "Take out Mara" }));
    fireEvent.click(screen.getByTestId("save"));
    await screen.findByTestId("saved");
    expect(bodies()).toEqual([{ members: [[...fake.t.presenters.values()].find((p) => p.name === "Dev")!.id], user_seat: 1 }]);
  });
  it("Make it my default is a button (pressed state), writes is_default true with Save as the box did, and the Use it for boxes write the same use_for in registry order", async () => {
    withAll();
    await open();
    await tab("formats"); await pick("Brief");
    const d = screen.getByTestId("make-default");
    expect(d.tagName).toBe("BUTTON"); expect(d.textContent).toBe("Make it my default");
    expect(d.getAttribute("aria-pressed")).toBe("false");
    const boxes = within(screen.getByRole("group", { name: "Use it for" })).getAllByRole("checkbox") as HTMLInputElement[];
    expect(boxes.map((b) => b.closest("label")!.textContent)).toEqual(["the daily episode", "a research run", "a document", "a live discussion"]);
    expect(boxes.map((b) => b.checked)).toEqual([false, true, false, false]);
    fireEvent.click(boxes[3]); fireEvent.click(boxes[0]); fireEvent.click(boxes[1]); // two on, one off
    fireEvent.click(d);
    expect(d.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByTestId("save"));
    await screen.findByTestId("saved");
    expect(bodies()).toEqual([{ use_for: ["daily", "discussion"], is_default: true }]);
    expect(fake.t.formats.get(ids.fmtR3)).toMatchObject({ is_default: true, use_for: ["daily", "discussion"] });
  });
  it("the new writes are guarded: with another person signed in, the default, the prompt choice and a team order each send nothing", async () => {
    withAll();
    await open();
    await pick("Mara"); fireEvent.click(screen.getByTestId("prompt-toggle"));
    hooks.whoamiAs = () => "bob";
    fireEvent.click(screen.getByTestId("save"));
    await waitFor(() => expect(screen.getByTestId("form-error").textContent).toMatch(/person signed in changed/));
    await tab("formats"); await pick("Brief"); fireEvent.click(screen.getByTestId("make-default"));
    fireEvent.click(screen.getByTestId("save"));
    await waitFor(() => expect(screen.getByTestId("form-error").textContent).toMatch(/person signed in changed/));
    await tab("teams"); await pick("Crew"); fireEvent.click(screen.getByRole("button", { name: "Move Dev up" }));
    fireEvent.click(screen.getByTestId("save"));
    await waitFor(() => expect(screen.getByTestId("form-error").textContent).toMatch(/person signed in changed/));
    expect(writes()).toEqual([]);
  });
});


describe("round 4: the shared styles reach their elements, the search finds what is stored, input methods, late saves keep every choice", () => {
  const NB = " ";
  it("every selector of choice-controls.css matches an element the components draw (a rule that matches nothing is a defect: .cc on the root itself)", () => {
    const css = readFileSync("src/components/choice-controls.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const sels = [...css.matchAll(/(?:^|[}{;])\s*([^{}@;]+)\{/g)].flatMap((m) => m[1].split(",").map((x) => x.trim())).filter(Boolean);
    const many = Array.from({ length: 10 }, (_, i) => ({ v: "v" + i, text: "Choice " + i, note: "n" + i, group: i < 5 ? "A" : "B" }));
    render(<div>
      <ChoiceMenu label="One" value="v2" choices={many} onPick={() => {}} testId="m1" />
      <ChoiceMenu label="Two" value="" choices={many} onPick={() => {}} custom={{ validate: () => null }} testId="m2" />
      <ChoiceMenu label="Three" value="" choices={many} onPick={() => {}} custom={{ validate: () => "No." }} testId="m3" />
      <ChoiceMenu label="Four" value="" choices={[]} onPick={() => {}} testId="m4" />
      <Segmented label="Set" value="odd" choices={[{ v: "a", text: "A" }]} onPick={() => {}} />
    </div>);
    for (const id of ["m1", "m2", "m3", "m4"]) fireEvent.click(screen.getByTestId(id));
    const boxes = screen.getAllByTestId("choice-filter");
    fireEvent.change(boxes[1], { target: { value: "brand new" } });
    fireEvent.change(boxes[2], { target: { value: "brand new" } });
    const miss: string[] = [];
    for (const sel of sels) {
      const plain = sel.replace(/::?[a-z-]+(\([^)]*\))?/g, "");
      if (!document.body.querySelector(plain)) miss.push(sel);
    }
    expect(miss, "selectors that match nothing").toEqual([]);
  });
  it("a stored focus with a no-break space is found by a plain-space search, in part and in full; a full match is picked, not added again", async () => {
    seed((A) => {
      fake.seed.presenter(A, { name: "First", focus: `supply chain,${NB}pricing`, voice_id: fake.seed.voice(A, {}) });
      fake.seed.presenter(A, { name: "Second", focus: "", voice_id: fake.seed.voice(A, {}) });
    });
    stub();
    await open();
    await pick("Second");
    fireEvent.click(screen.getByTestId("pick-focus-add"));
    const typeIn = (v: string) => fireEvent.change(screen.getByTestId("choice-filter"), { target: { value: v } });
    typeIn("supply chain, pr");
    expect(within(screen.getByTestId("choice-panel")).getAllByTestId("choice").length).toBe(1);
    typeIn("SUPPLY CHAIN,   PRICING");
    expect(screen.queryByTestId("choice-add")).toBeNull();
    fireEvent.keyDown(screen.getByTestId("choice-filter"), { key: "Enter" });
    expect(within(screen.getByTestId("pick-focus")).getAllByTestId("focus-chip").map((c) => c.querySelector(".chip-t")!.textContent)).toEqual([`supply chain,${NB}pricing`]);
  });
  it("Enter that only confirms an input method's composition adds nothing; the Enter after it does", async () => {
    seed((A) => { fake.seed.presenter(A, { name: "P", voice_id: fake.seed.voice(A, {}) }); }); stub();
    await open();
    await pick("P");
    fireEvent.click(screen.getByTestId("pick-focus-add"));
    fireEvent.change(screen.getByTestId("choice-filter"), { target: { value: "にほ" } });
    fireEvent.keyDown(screen.getByTestId("choice-filter"), { key: "Enter", isComposing: true });
    fireEvent.keyDown(screen.getByTestId("choice-filter"), { key: "Enter", keyCode: 229 });
    expect(screen.queryAllByTestId("focus-chip").length).toBe(0);
    fireEvent.keyDown(screen.getByTestId("choice-filter"), { key: "Enter" });
    expect(screen.getAllByTestId("focus-chip").map((c) => c.querySelector(".chip-t")!.textContent)).toEqual(["にほ"]);
  });
  it("Enter adds what was typed, not the only partial match (Cost, not Costs); a row the person moved to is picked", async () => {
    seed((A) => { fake.seed.presenter(A, { name: "P", voice_id: fake.seed.voice(A, {}) }); }); stub();
    await open();
    await pick("P");
    fireEvent.click(screen.getByTestId("pick-focus-add"));
    fireEvent.change(screen.getByTestId("choice-filter"), { target: { value: "Cost" } });
    expect(within(screen.getByTestId("choice-panel")).getAllByTestId("choice").length).toBe(1); // Costs is the only match
    fireEvent.keyDown(screen.getByTestId("choice-filter"), { key: "Enter" });
    expect(screen.getAllByTestId("focus-chip").map((c) => c.querySelector(".chip-t")!.textContent)).toEqual(["Cost"]);
    fireEvent.click(screen.getByTestId("pick-focus-add"));
    fireEvent.change(screen.getByTestId("choice-filter"), { target: { value: "Cost" } });
    fireEvent.click(within(screen.getByTestId("choice-panel")).getByText("Costs")); // the person chose the row
    expect(screen.getAllByTestId("focus-chip").map((c) => c.querySelector(".chip-t")!.textContent)).toEqual(["Cost", "Costs"]);
  });
  it("a timed-out save of a presenter with a SHARED voice link does not delete the link the write names; a retry reuses it; nothing is lost", async () => {
    const was = { ...GUARD_MS }; GUARD_MS.write = 150;
    try {
      seed((A) => { const v = fake.seed.voice(A, { voice: "af_bella", speed: 1 }); ids.sam = fake.seed.presenter(A, { name: "Sam", voice_id: v }); fake.seed.presenter(A, { name: "Alex", voice_id: v }); });
      stub();
      await open(2);
      await pick("Sam");
      segPick("Tone", "Sharp"); choose("Voice", "Emma");
      slowPatch(true, -1); // lands at once; its answer is given when the test says so
      fireEvent.click(screen.getByTestId("save"));
      await waitFor(() => expect(screen.getByTestId("form-error").textContent).toMatch(/may still have been saved/), { timeout: 3000 });
      releaseLate(); await flush(); // the late answer arrives, and nothing is done with it
      expect(writes().filter((w) => w.startsWith("DELETE"))).toEqual([]); // the link the PATCH names is not deleted
      expect(fake.t.presenters.get(ids.sam)).toMatchObject({ tone: "Sharp" }); // it landed
      expect(fake.t.voices.get(fake.t.presenters.get(ids.sam).voice_id)).toMatchObject({ voice: "bf_emma" });
      expect(writes().filter((w) => w === "POST /voices").length).toBe(1);
    } finally { Object.assign(GUARD_MS, was); }
  });
  it("a late save of a presenter with its OWN link keeps the voice choice as an unsaved edit, says so, and Save finishes it", async () => {
    const was = { ...GUARD_MS }; GUARD_MS.write = 150;
    try {
      seed((A) => { ids.p = fake.seed.presenter(A, { name: "Solo", voice_id: fake.seed.voice(A, { voice: "bm_george", speed: 1 }) }); });
      stub();
      await open();
      await pick("Solo");
      segPick("Tone", "Sharp"); choose("Voice", "Emma");
      slowPatch(true);
      // The lists are read again the moment the save is given up on. That read used to finish before this test looked at the sentence, so the sentence it
      // checked was sometimes already the next one (a race on time, which only showed under load). Now the read is held until the test has seen the sentence
      // of THIS moment, and the test then waits for the next sentence by its own event (the read arriving), never for a number of milliseconds.
      holdReads();
      fireEvent.click(screen.getByTestId("save"));
      await waitFor(() => expect(screen.getByTestId("form-error").textContent).toMatch(/may still have been saved/), { timeout: 3000 });
      expect(screen.getByTestId("draft-note").textContent).toMatch(/the voice may or may not have been saved/);
      releaseReads();
      await waitFor(() => expect(screen.getByTestId("draft-note").textContent).toMatch(/One change not saved yet \(the voice\)/)); // a read that started after the timeout: the tone landed, the voice is still to be written
      expect(menuBtn("Voice").textContent).toContain("Emma"); // not back to the old voice
      expect(segOn("Tone")).toEqual(["Sharp"]);
      await waitFor(() => expect((screen.getByTestId("save") as HTMLButtonElement).disabled).toBe(false)); // the voice is still to be written
      fireEvent.click(screen.getByTestId("save"));
      await screen.findByTestId("saved");
      expect(writes().filter((w) => w.startsWith("PATCH /presenters")).length).toBe(1); // tone was not sent twice
      expect(fake.t.voices.get(fake.t.presenters.get(ids.p).voice_id)).toMatchObject({ voice: "bf_emma" });
    } finally { Object.assign(GUARD_MS, was); }
  });
  it("a second write that fails keeps the chosen voice on screen and says so", async () => {
    seed((A) => { ids.p = fake.seed.presenter(A, { name: "Solo", voice_id: fake.seed.voice(A, { voice: "bm_george", speed: 1 }) }); });
    stub();
    await open();
    await pick("Solo");
    segPick("Tone", "Sharp"); choose("Voice", "Emma");
    hooks.before = (m, u) => { if (m === "PATCH" && /\/voices\//.test(u)) fake.t.voices.delete(fake.t.presenters.get(ids.p).voice_id); };
    fireEvent.click(screen.getByTestId("save"));
    await waitFor(() => expect(screen.getByTestId("form-error").textContent).toMatch(/voice was not changed/));
    expect(screen.getByTestId("draft-note").textContent).toMatch(/One change not saved yet \(the voice\)/); // the sentence comes from the same state Save uses
    expect(menuBtn("Voice").textContent).toContain("Emma");
  });
  it("text typed while a save is out is kept, also after a normal answer (presenter, team and format)", async () => {
    seed((A) => {
      const p = fake.seed.presenter(A, { name: "Solo", voice_id: fake.seed.voice(A, {}) });
      const t = fake.seed.team(A, { name: "Crew", members: [p], user_seat: 0 });
      fake.seed.format(A, { name: "Fmt", team_id: t });
    });
    stub();
    await open();
    for (const [tabName, row, field] of [["presenters", "Solo", "Personality"], ["teams", "Crew", "Description"], ["formats", "Fmt", "Briefing"]] as const) {
      await tab(tabName); await pick(row);
      type("Name", row + " x");
      fetchHold = true;
      fireEvent.click(screen.getByTestId("save"));
      fireEvent.change(screen.getByLabelText(field, { selector: "textarea" }), { target: { value: "typed during the save" } });
      await waitFor(() => expect(held.length).toBe(1));
      fetchHold = false; releaseHeld();
      await waitFor(() => expect(screen.getByTestId("save").textContent).toBe("Save")); // the answer came
      await waitFor(() => expect((screen.getByLabelText(field, { selector: "textarea" }) as HTMLTextAreaElement).value).toBe("typed during the save"));
      expect((screen.getByTestId("save") as HTMLButtonElement).disabled).toBe(false); // it is an unsaved edit
      expect(screen.queryByTestId("saved")).toBeNull(); // so "Saved" is not said
    }
  });
  it("a retry of a new presenter after the voice was CHANGED makes a link with the new voice (never reuses the old one)", async () => {
    const was = { ...GUARD_MS }; GUARD_MS.write = 150;
    try {
      seed(); stub();
      await open(0);
      fireEvent.click(screen.getByTestId("new"));
      type("Name", "Retry2");
      let first = true;
      setFetcher(async (u, init) => {
        const method = (init?.method ?? "GET").toUpperCase();
        const body = init?.body ? JSON.parse(String(init.body)) : undefined;
        if (u === "/workbench/workspace/whoami") return new Response(JSON.stringify(fake.handle("GET", u, undefined, who).body), { status: 200 });
        if (method !== "GET") sent.push({ method, url: u, body });
        if (method === "POST" && u.endsWith("/presenters") && first) { first = false; return new Promise<Response>(() => {}); } // never lands
        const a = fake.handle(method, u, body, who);
        return new Response(JSON.stringify(a.body), { status: a.status });
      });
      fireEvent.click(screen.getByTestId("save"));
      await waitFor(() => expect(screen.getByTestId("form-error").textContent).toMatch(/may still have been saved/), { timeout: 3000 });
      choose("Voice", "Emma");
      fireEvent.click(screen.getByTestId("save"));
      await screen.findByTestId("saved");
      const mine = [...fake.t.presenters.values()].find((p) => p.name === "Retry2")!;
      expect(fake.t.voices.get(mine.voice_id)).toMatchObject({ voice: "bf_emma" });
    } finally { Object.assign(GUARD_MS, was); }
  });
  it("team and format saves are locked from the first click (two clicks in one tick send one request)", async () => {
    seed((A) => { const p = fake.seed.presenter(A, { name: "P", voice_id: fake.seed.voice(A, {}) }); const t = fake.seed.team(A, { name: "Crew", members: [p], user_seat: 0 }); fake.seed.format(A, { name: "Fmt", team_id: t }); });
    stub();
    await open();
    for (const [tabName, row] of [["teams", "Crew"], ["formats", "Fmt"]] as const) {
      await tab(tabName); await pick(row);
      type("Name", row + " 2");
      clearRequestLog();
      const save = screen.getByTestId("save") as HTMLButtonElement;
      act(() => { save.click(); save.click(); });
      await screen.findByTestId("saved");
      expect(writes().length).toBe(1);
    }
  });
});


describe("round 5: the per-field draft on the screen", () => {
  const tone = () => (screen.getByTestId("save") as HTMLButtonElement);
  it("E1: a saved Tone is not turned back when the person types before the lists are read again", async () => {
    seed((A) => { ids.p = fake.seed.presenter(A, { name: "Solo", voice_id: fake.seed.voice(A, {}) }); }); stub();
    await open(); await pick("Solo");
    segPick("Tone", "Calm");
    holdReads();
    fireEvent.click(screen.getByTestId("save"));
    await screen.findByTestId("saved");
    expect(bodies()).toEqual([{ tone: "Calm" }]);
    fireEvent.change(screen.getByLabelText("Backstory"), { target: { value: "new story" } }); // typed before any re-read
    expect(segOn("Tone")).toEqual(["Calm"]);
    fireEvent.click(tone());
    await waitFor(() => expect(bodies().length).toBe(2));
    expect(bodies()[1]).toEqual({ backstory: "new story" }); // never tone ""
    releaseReads();
    await waitFor(() => expect(fake.t.presenters.get(ids.p)).toMatchObject({ tone: "Calm", backstory: "new story" }));
  });
  it("E2: a change made on another device is shown after a re-read and never written back", async () => {
    seed((A) => { ids.p = fake.seed.presenter(A, { name: "Solo", backstory: "old story", voice_id: fake.seed.voice(A, {}), last_episode_notes: "a note", last_episode_notes_at: "2026-11-27T09:30:00.000Z" }); }); stub();
    await open(); await pick("Solo");
    segPick("Tone", "Sharp");
    fake.t.presenters.get(ids.p).backstory = "story from the other device";
    fireEvent.click(screen.getByTestId("last-episode-clear")); // a re-read of the lists
    await waitFor(() => expect((screen.getByLabelText("Backstory") as HTMLTextAreaElement).value).toBe("story from the other device"));
    clearRequestLog(); sent.length = 0;
    fireEvent.click(screen.getByTestId("save"));
    await screen.findByTestId("saved");
    expect(bodies()).toEqual([{ tone: "Sharp" }]);
  });
  it("E6: text typed while a NEW presenter is being created is still there in its own editor, and only it is saved next", async () => {
    seed(); stub();
    await open(0);
    fireEvent.click(screen.getByTestId("new"));
    type("Name", "Brand new");
    fetchHold = true;
    fireEvent.click(screen.getByTestId("save"));
    await waitFor(() => expect(held.length).toBe(1)); // the create is out
    fireEvent.change(screen.getByLabelText("Personality"), { target: { value: "typed during the create" } });
    fetchHold = false; releaseHeld();
    await waitFor(() => expect(screen.getByTestId("editor-name").textContent).toBe("Brand new"));
    await waitFor(() => expect((screen.getByLabelText("Personality") as HTMLTextAreaElement).value).toBe("typed during the create"));
    clearRequestLog(); sent.length = 0;
    fireEvent.click(screen.getByTestId("save"));
    await waitFor(() => expect(bodies().length).toBe(1));
    expect(bodies()[0]).toEqual({ personality: "typed during the create" });
  });
  it("E7: after a late save that DID land, no sentence says the edits are unsaved and Save is off", async () => {
    const was = { ...GUARD_MS }; GUARD_MS.write = 150;
    try {
      seed((A) => { ids.p = fake.seed.presenter(A, { name: "Solo", voice_id: fake.seed.voice(A, {}) }); }); stub();
      await open(); await pick("Solo");
      segPick("Tone", "Sharp");
      slowPatch(true);
      fireEvent.click(screen.getByTestId("save"));
      await waitFor(() => expect(screen.getByTestId("form-error").textContent).toMatch(/may still have been saved/), { timeout: 3000 });
      await waitFor(() => expect(screen.queryByTestId("draft-note")).toBeNull()); // the re-read showed it landed
      expect(document.body.textContent).not.toMatch(/still here, unsaved/);
      expect((screen.getByTestId("save") as HTMLButtonElement).disabled).toBe(true);
      expect(segOn("Tone")).toEqual(["Sharp"]);
    } finally { Object.assign(GUARD_MS, was); }
  });
  it("U5: a re-read refreshes an untouched form (the change made elsewhere is shown)", async () => {
    seed((A) => { ids.p = fake.seed.presenter(A, { name: "Solo", tone: "Calm", voice_id: fake.seed.voice(A, {}), last_episode_notes: "a note", last_episode_notes_at: "2026-11-27T09:30:00.000Z" }); }); stub();
    await open(); await pick("Solo");
    fake.t.presenters.get(ids.p).tone = "Lively";
    fireEvent.click(screen.getByTestId("last-episode-clear"));
    await waitFor(() => expect(segOn("Tone")).toEqual(["Lively"]));
  });
  it("U2 / U3: a retry of an existing presenter's shared-link save makes a link with the CHANGED voice, and with the changed speed (never reuses the first one)", async () => {
    const was = { ...GUARD_MS }; GUARD_MS.write = 150;
    try {
      seed((A) => { const v = fake.seed.voice(A, { voice: "af_bella", speed: 1 }); ids.sam = fake.seed.presenter(A, { name: "Sam", voice_id: v }); fake.seed.presenter(A, { name: "Alex", voice_id: v }); }); stub();
      await open(2); await pick("Sam");
      choose("Voice", "Emma");
      slowPatch(false); // the presenter write never answers and never lands
      fireEvent.click(screen.getByTestId("save"));
      await waitFor(() => expect(screen.getByTestId("form-error").textContent).toMatch(/may still have been saved/), { timeout: 3000 });
      choose("Voice", "Michael"); // changed after the timeout
      fireEvent.click(screen.getByTestId("save"));
      await screen.findByTestId("saved");
      expect(fake.t.voices.get(fake.t.presenters.get(ids.sam).voice_id)).toMatchObject({ voice: "am_michael" });
      expect(writes().filter((w) => w === "POST /voices").length).toBe(2);
    } finally { Object.assign(GUARD_MS, was); }
    const was2 = { ...GUARD_MS }; GUARD_MS.write = 150;
    try {
      cleanup(); clearRequestLog(); sent.length = 0; resetState();
      seed((A) => { const v = fake.seed.voice(A, { voice: "af_bella", speed: 1 }); ids.sam = fake.seed.presenter(A, { name: "Sam", voice_id: v }); fake.seed.presenter(A, { name: "Alex", voice_id: v }); }); stub();
      await open(2); await pick("Sam");
      choose("Voice", "Emma"); segPick("Speed", "0.8×");
      slowPatch(false);
      fireEvent.click(screen.getByTestId("save"));
      await waitFor(() => expect(screen.getByTestId("form-error").textContent).toMatch(/may still have been saved/), { timeout: 3000 });
      segPick("Speed", "1.25×");
      fireEvent.click(screen.getByTestId("save"));
      await screen.findByTestId("saved");
      expect(fake.t.voices.get(fake.t.presenters.get(ids.sam).voice_id)).toMatchObject({ voice: "bf_emma", speed: 1.25 });
    } finally { Object.assign(GUARD_MS, was2); }
  });
  it("U4: a retry of a NEW presenter after the speed was changed makes a link with the new speed", async () => {
    const was = { ...GUARD_MS }; GUARD_MS.write = 150;
    try {
      seed(); stub();
      await open(0);
      fireEvent.click(screen.getByTestId("new")); type("Name", "Speedy");
      let first = true;
      setFetcher(async (u, init) => {
        const method = (init?.method ?? "GET").toUpperCase();
        const body = init?.body ? JSON.parse(String(init.body)) : undefined;
        if (u === "/workbench/workspace/whoami") return new Response(JSON.stringify(fake.handle("GET", u, undefined, who).body), { status: 200 });
        if (method !== "GET") sent.push({ method, url: u, body });
        if (method === "POST" && u.endsWith("/presenters") && first) { first = false; return new Promise<Response>(() => {}); }
        const a = fake.handle(method, u, body, who);
        return new Response(JSON.stringify(a.body), { status: a.status });
      });
      segPick("Speed", "0.8×");
      fireEvent.click(screen.getByTestId("save"));
      await waitFor(() => expect(screen.getByTestId("form-error").textContent).toMatch(/may still have been saved/), { timeout: 3000 });
      segPick("Speed", "1.25×");
      fireEvent.click(screen.getByTestId("save"));
      await screen.findByTestId("saved");
      const mine = [...fake.t.presenters.values()].find((p) => p.name === "Speedy")!;
      expect(fake.t.voices.get(mine.voice_id)).toMatchObject({ speed: 1.25 });
    } finally { Object.assign(GUARD_MS, was); }
  });
  it("U11: a failed voice write keeps both the voice and the speed chosen, and the sentence lists them", async () => {
    seed((A) => { ids.p = fake.seed.presenter(A, { name: "Solo", voice_id: fake.seed.voice(A, { voice: "bm_george", speed: 1 }) }); }); stub();
    await open(); await pick("Solo");
    segPick("Tone", "Sharp"); choose("Voice", "Emma"); segPick("Speed", "1.25×");
    hooks.before = (m, u) => { if (m === "PATCH" && /\/voices\//.test(u)) fake.t.voices.delete(fake.t.presenters.get(ids.p).voice_id); };
    fireEvent.click(screen.getByTestId("save"));
    await waitFor(() => expect(screen.getByTestId("form-error").textContent).toMatch(/voice was not changed/));
    expect(menuBtn("Voice").textContent).toContain("Emma");
    expect(segOn("Speed")).toEqual(["1.25×"]);
    expect(screen.getByTestId("draft-note").textContent).toMatch(/2 changes not saved yet \((the voice, the speed|the speed, the voice)\)/);
  });
  it("U19: 'your default' is shown only on the default format", async () => {
    seed((A) => { const p = fake.seed.presenter(A, { name: "P", voice_id: fake.seed.voice(A, {}) }); const t = fake.seed.team(A, { name: "Crew", members: [p], user_seat: 0 }); ids.f1 = fake.seed.format(A, { name: "First", team_id: t, is_default: true }); ids.f2 = fake.seed.format(A, { name: "Second", team_id: t }); }); stub();
    await open(); await tab("formats");
    await pick("First"); expect(screen.getByTestId("your-default")).toBeTruthy();
    await pick("Second"); expect(screen.queryByTestId("your-default")).toBeNull();
  });
  it("after a save that changed the voice has been answered, Save works again for the next edit and sends only that edit", async () => {
    seed((A) => { ids.p = fake.seed.presenter(A, { name: "Solo", voice_id: fake.seed.voice(A, { voice: "bm_george", speed: 1 }) }); }); stub();
    await open(); await pick("Solo");
    segPick("Tone", "Sharp"); choose("Voice", "Emma");
    holdReads();
    fireEvent.click(screen.getByTestId("save"));
    await screen.findByTestId("saved");
    fireEvent.change(screen.getByLabelText("Backstory"), { target: { value: "next edit" } });
    expect((screen.getByTestId("save") as HTMLButtonElement).disabled).toBe(false); // not stuck on "a save is out" before any read
    expect(menuBtn("Voice").textContent).toContain("Emma");
    clearRequestLog(); sent.length = 0;
    fireEvent.click(screen.getByTestId("save"));
    await waitFor(() => expect(bodies().length).toBe(1));
    expect(bodies()[0]).toEqual({ backstory: "next edit" });
    releaseReads();
  });
  it("Escape while an input method is composing neither closes the focus menu nor drops the text; a plain Escape closes it", async () => {
    seed((A) => { fake.seed.presenter(A, { name: "P", voice_id: fake.seed.voice(A, {}) }); }); stub();
    await open(); await pick("P");
    fireEvent.click(screen.getByTestId("pick-focus-add"));
    fireEvent.change(screen.getByTestId("choice-filter"), { target: { value: "にほ" } });
    fireEvent.keyDown(screen.getByTestId("choice-panel"), { key: "Escape", isComposing: true });
    fireEvent.keyDown(screen.getByTestId("choice-panel"), { key: "Escape", keyCode: 229 });
    expect(screen.getByTestId("choice-panel")).toBeTruthy();
    expect((screen.getByTestId("choice-filter") as HTMLInputElement).value).toBe("にほ");
    fireEvent.keyDown(screen.getByTestId("choice-panel"), { key: "Escape" });
    expect(screen.queryByTestId("choice-panel")).toBeNull();
  });
});

describe("round 6: one model, no conflict handling (an act of the person is an edit; their Save wins)", () => {
  const savedWord = () => screen.queryByTestId("saved");
  const answered = () => waitFor(() => expect(screen.getByTestId("save").textContent).toBe("Save")); // the save that was out has been answered
  const noConflictUi = () => { expect(document.body.textContent).not.toMatch(/Keep mine|Use theirs|another device/); };
  const holdSave = async () => { fetchHold = true; fireEvent.click(screen.getByTestId("save")); await waitFor(() => expect(held.length).toBe(1)); };
  const releaseSave = () => { fetchHold = false; releaseHeld(); };
  const note = () => screen.queryByTestId("draft-note")?.textContent ?? "";
  const NOTE = { last_episode_notes: "a note", last_episode_notes_at: "2026-11-27T09:30:00.000Z" }; // a presenter with this has a button that makes the lists be read again

  it("F1 presenter, a choice: Calm, Sharp saved, Calm put back while the save is out: the screen keeps Calm, says it is not saved, and Save sends Calm", async () => {
    seed((A) => { ids.p = fake.seed.presenter(A, { name: "Solo", tone: "Calm", voice_id: fake.seed.voice(A, {}) }); }); stub();
    await open(); await pick("Solo");
    segPick("Tone", "Sharp");
    await holdSave();
    segPick("Tone", "Calm"); // back to what the server row still holds
    releaseSave(); await answered();
    expect(segOn("Tone")).toEqual(["Calm"]);
    expect(savedWord()).toBeNull();
    expect(note()).toMatch(/One change not saved yet \(the tone\)/);
    expect((screen.getByTestId("save") as HTMLButtonElement).disabled).toBe(false);
    clearRequestLog(); sent.length = 0;
    fireEvent.click(screen.getByTestId("save"));
    await waitFor(() => expect(bodies()).toEqual([{ tone: "Calm" }]));
    await waitFor(() => expect(fake.t.presenters.get(ids.p).tone).toBe("Calm"));
    await screen.findByTestId("saved");
  });
  it("F1 presenter, words: added to the backstory, saved, and taken out again while the save is out", async () => {
    seed((A) => { ids.p = fake.seed.presenter(A, { name: "Solo", backstory: "one", voice_id: fake.seed.voice(A, {}) }); }); stub();
    await open(); await pick("Solo");
    type("Backstory", "one two");
    await holdSave();
    type("Backstory", "one");
    releaseSave(); await answered();
    expect((screen.getByLabelText("Backstory") as HTMLTextAreaElement).value).toBe("one");
    expect(savedWord()).toBeNull();
    expect((screen.getByTestId("save") as HTMLButtonElement).disabled).toBe(false);
    clearRequestLog(); sent.length = 0;
    fireEvent.click(screen.getByTestId("save"));
    await waitFor(() => expect(bodies()).toEqual([{ backstory: "one" }]));
    await waitFor(() => expect(fake.t.presenters.get(ids.p).backstory).toBe("one"));
  });
  it("F1 team description and format segments: the same", async () => {
    seed((A) => { const p = fake.seed.presenter(A, { name: "Solo", voice_id: fake.seed.voice(A, {}) }); ids.t = fake.seed.team(A, { name: "Crew", description: "d0", members: [p], user_seat: 0 }); ids.f = fake.seed.format(A, { name: "Fmt", team_id: ids.t, segments: 3 }); }); stub();
    await open();
    await tab("teams"); await pick("Crew");
    type("Description", "d1");
    await holdSave();
    type("Description", "d0");
    releaseSave(); await answered();
    expect((screen.getByLabelText("Description") as HTMLTextAreaElement).value).toBe("d0");
    expect(savedWord()).toBeNull();
    clearRequestLog(); sent.length = 0;
    fireEvent.click(screen.getByTestId("save"));
    await waitFor(() => expect(bodies()).toEqual([{ description: "d0" }]));
    await screen.findByTestId("saved");
    await tab("formats"); await pick("Fmt");
    choose("Segments", segmentsWord("5"));
    await holdSave();
    choose("Segments", segmentsWord("3"));
    releaseSave(); await answered();
    expect(menuBtn("Segments").textContent).toContain(segmentsWord("3"));
    expect(savedWord()).toBeNull();
    sent.length = 0;
    fireEvent.click(screen.getByTestId("save"));
    await waitFor(() => expect(bodies()).toEqual([{ segments: 3 }]));
    expect(fake.t.formats.get(ids.f).segments).toBe(3);
  });
  it("F2: another device puts a saved value back: every later read shows it, Save is off, nothing is written back, and nothing is said about another device", async () => {
    seed((A) => { ids.p = fake.seed.presenter(A, { name: "Solo", tone: "Calm", voice_id: fake.seed.voice(A, {}), ...NOTE }); }); stub();
    await open(); await pick("Solo");
    segPick("Tone", "Sharp");
    fireEvent.click(screen.getByTestId("save"));
    await screen.findByTestId("saved");
    fake.t.presenters.get(ids.p).tone = "Calm"; // the other device puts it back
    fireEvent.click(screen.getByTestId("last-episode-clear")); // a read
    await waitFor(() => expect(segOn("Tone")).toEqual(["Calm"]));
    type("Name", "Solo too"); // and another one later: a save reads the lists again
    fireEvent.click(screen.getByTestId("save"));
    await screen.findByTestId("saved");
    expect(bodies().slice(-1)).toEqual([{ name: "Solo too" }]); // not the tone
    expect(segOn("Tone")).toEqual(["Calm"]);
    expect((screen.getByTestId("save") as HTMLButtonElement).disabled).toBe(true);
    noConflictUi();
    segPick("Tone", "Lively");
    clearRequestLog(); sent.length = 0;
    fireEvent.click(screen.getByTestId("save"));
    await waitFor(() => expect(bodies()).toEqual([{ tone: "Lively" }]));
  });
  it("a field the person has edited is the person's: another device's change to it is not shown over it, not announced, and Save writes the person's value", async () => {
    seed((A) => { ids.p = fake.seed.presenter(A, { name: "Solo", backstory: "old story", voice_id: fake.seed.voice(A, {}), ...NOTE }); }); stub();
    await open(); await pick("Solo");
    type("Backstory", "my story");
    fake.t.presenters.get(ids.p).backstory = "their story";
    fireEvent.click(screen.getByTestId("last-episode-clear"));
    await waitFor(() => expect(screen.getByTestId("last-episode-empty")).toBeTruthy()); // the lists were read again
    expect((screen.getByLabelText("Backstory") as HTMLTextAreaElement).value).toBe("my story");
    noConflictUi();
    clearRequestLog(); sent.length = 0;
    fireEvent.click(screen.getByTestId("save"));
    await screen.findByTestId("saved");
    expect(bodies()).toEqual([{ backstory: "my story" }]);
  });
  it("F3: changing only the voice sends only the voice: a speed changed on another device is not put back", async () => {
    seed((A) => { ids.v = fake.seed.voice(A, { voice: "bm_george", speed: 1 }); ids.p = fake.seed.presenter(A, { name: "Solo", voice_id: ids.v, ...NOTE }); }); stub();
    await open(); await pick("Solo");
    choose("Voice", "Emma");
    fake.t.voices.get(ids.v).speed = 0.8; // the other device
    fireEvent.click(screen.getByTestId("last-episode-clear"));
    await waitFor(() => expect(screen.getByTestId("last-episode-empty")).toBeTruthy());
    await waitFor(() => expect(segOn("Speed")).toEqual(["0.8×"]));
    clearRequestLog(); sent.length = 0;
    fireEvent.click(screen.getByTestId("save"));
    await screen.findByTestId("saved");
    const voiceWrite = sent.find((x) => x.method === "PATCH" && /\/voices\//.test(x.url));
    expect(voiceWrite!.body).toEqual({ voice: "bf_emma" });
    expect(fake.t.voices.get(ids.v)).toMatchObject({ voice: "bf_emma", speed: 0.8 });
  });
  it("F4: an own system prompt changed here and elsewhere is saved: Save is on and writes the person's text; the profile rows stay on screen", async () => {
    seed((A) => { ids.p = fake.seed.presenter(A, { name: "Solo", voice_id: fake.seed.voice(A, {}), ...NOTE }); }); stub();
    await open(); await pick("Solo");
    segPick("Tone", "Sharp");
    fireEvent.click(screen.getByTestId("prompt-toggle"));
    fireEvent.change(screen.getByLabelText("System prompt, your own"), { target: { value: "my prompt" } });
    fake.t.presenters.get(ids.p).system_prompt = "their prompt";
    fireEvent.click(screen.getByTestId("last-episode-clear"));
    await waitFor(() => expect(screen.getByTestId("last-episode-empty")).toBeTruthy());
    expect(screen.getByTestId("pick-tone")).toBeTruthy(); // the rows are not hidden
    expect((screen.getByTestId("save") as HTMLButtonElement).disabled).toBe(false);
    clearRequestLog(); sent.length = 0;
    fireEvent.click(screen.getByTestId("save"));
    await screen.findByTestId("saved");
    expect(bodies()).toEqual([{ tone: "Sharp", system_prompt_mode: "own", system_prompt: "my prompt" }]); // everything the person did, nothing left out of a "Saved"
  });
  it("F5: a read that shows what was just saved, arriving before the save's answer, is not 'another device': the newer choice is kept and sent", async () => {
    seed((A) => { ids.p = fake.seed.presenter(A, { name: "Solo", tone: "Calm", voice_id: fake.seed.voice(A, {}), ...NOTE }); }); stub();
    await open(); await pick("Solo");
    segPick("Tone", "Sharp");
    slowPatch(true, 700); // lands at once, answered 700 ms later
    fireEvent.click(screen.getByTestId("save"));
    await waitFor(() => expect(fake.t.presenters.get(ids.p).tone).toBe("Sharp"));
    segPick("Tone", "Lively"); // before the answer
    fireEvent.click(screen.getByTestId("last-episode-clear")); // a read that started after the write landed: it shows Sharp
    await waitFor(() => expect(screen.getByTestId("last-episode-empty")).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId("save").textContent).toBe("Save")); // the answer
    expect(segOn("Tone")).toEqual(["Lively"]);
    noConflictUi();
    clearRequestLog(); sent.length = 0;
    fireEvent.click(screen.getByTestId("save"));
    await waitFor(() => expect(bodies()).toEqual([{ tone: "Lively" }]));
  });
  it("a read that started BEFORE the answer was confirmed is dropped when it arrives (a request counter, not a comparison of values)", async () => {
    seed((A) => { ids.p = fake.seed.presenter(A, { name: "Solo", tone: "Calm", voice_id: fake.seed.voice(A, {}), ...NOTE }); }); stub();
    await open(); await pick("Solo");
    segPick("Tone", "Sharp");
    holdReads();
    fireEvent.click(screen.getByTestId("last-episode-clear")); // a read starts now: it holds what the server holds now (Calm)
    await waitFor(() => expect(heldGets.length).toBeGreaterThan(0));
    const first = heldGets.splice(0);
    fireEvent.click(screen.getByTestId("save"));
    await waitFor(() => expect(fake.t.presenters.get(ids.p).tone).toBe("Sharp"));
    await waitFor(() => expect(screen.getByTestId("saved")).toBeTruthy());
    first.forEach((f) => f()); // the old read arrives after the confirmation
    await flush();
    expect(segOn("Tone")).toEqual(["Sharp"]);
    expect(note()).toBe("");
    expect((screen.getByTestId("save") as HTMLButtonElement).disabled).toBe(true);
    releaseReads();
  });
  it("F8: on the format that is your default the button says what it does: the sentence under Save, and pressing it is an unsaved change", async () => {
    seed((A) => { const p = fake.seed.presenter(A, { name: "P", voice_id: fake.seed.voice(A, {}) }); const t = fake.seed.team(A, { name: "Crew", members: [p], user_seat: 0 }); ids.f1 = fake.seed.format(A, { name: "First", team_id: t, is_default: true }); ids.f2 = fake.seed.format(A, { name: "Second", team_id: t }); }); stub();
    await open(); await tab("formats");
    await pick("First");
    expect(screen.getByTestId("make-default").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("save-hint").textContent).toBe("This is your default format. The button turns that off.");
    fireEvent.click(screen.getByTestId("make-default"));
    expect(screen.queryByTestId("save-hint")).toBeNull();
    expect(note()).toMatch(/One change not saved yet \(the default\)/);
    await pick("Second");
    expect(screen.queryByTestId("save-hint")).toBeNull();
  });
  it("a list read that started earlier and arrives after a newer one does not put the older rows back", async () => {
    seed((A) => { ids.p = fake.seed.presenter(A, { name: "Solo", voice_id: fake.seed.voice(A, {}), ...NOTE }); }); stub();
    await open(); await pick("Solo");
    holdReads();
    fireEvent.click(screen.getByTestId("last-episode-clear")); // a read starts: it holds the rows as they are now (Solo)
    await waitFor(() => expect(heldGets.length).toBeGreaterThan(0));
    const older = heldGets.splice(0);
    holdGets = false; // the reads after it are not held
    type("Name", "Renamed");
    fireEvent.click(screen.getByTestId("save"));
    await screen.findByTestId("saved");
    const rowNames = () => screen.getAllByTestId("row").map((r) => r.querySelector(".row-name")!.textContent);
    await waitFor(() => expect(rowNames()).toEqual(["Renamed"])); // the save read the lists again
    older.forEach((f) => f()); // the older read arrives last
    await flush();
    expect(rowNames()).toEqual(["Renamed"]);
  });
  it("a save of the voice alone does not put back what an earlier answer showed before the lists were read again", async () => {
    seed((A) => { ids.p = fake.seed.presenter(A, { name: "Solo", tone: "Calm", voice_id: fake.seed.voice(A, { voice: "bm_george", speed: 1 }) }); }); stub();
    await open(); await pick("Solo");
    segPick("Tone", "Sharp");
    holdReads(); // the lists are not read again for now
    fireEvent.click(screen.getByTestId("save"));
    await screen.findByTestId("saved");
    choose("Voice", "Emma");
    sent.length = 0;
    fireEvent.click(screen.getByTestId("save"));
    await waitFor(() => expect(sent.map((x) => x.method + " " + x.url.replace("/workbench/contract/cast", ""))).toEqual([expect.stringMatching(/^PATCH \/voices\//)]));
    await waitFor(() => expect(screen.getByTestId("saved")).toBeTruthy());
    expect(segOn("Tone")).toEqual(["Sharp"]); // the answer of the first save still stands
    expect(note()).toBe("");
    releaseReads();
  });
  it("changing only the speed sends only the speed", async () => {
    seed((A) => { ids.v = fake.seed.voice(A, { voice: "bm_george", speed: 1 }); ids.p = fake.seed.presenter(A, { name: "Solo", voice_id: ids.v }); }); stub();
    await open(); await pick("Solo");
    segPick("Speed", "1.25\u00D7");
    sent.length = 0;
    fireEvent.click(screen.getByTestId("save"));
    await screen.findByTestId("saved");
    expect(sent.map((x) => x.body)).toEqual([{ speed: 1.25 }]);
    expect(fake.t.voices.get(ids.v)).toMatchObject({ voice: "bm_george", speed: 1.25 });
  });
  it("the 'did not answer in time' line goes when the state settles (the read that started after the timeout shows what landed), and stays until then", async () => {
    const was = { ...GUARD_MS }; GUARD_MS.write = 150;
    try {
      seed((A) => { ids.p = fake.seed.presenter(A, { name: "Solo", tone: "Calm", voice_id: fake.seed.voice(A, {}) }); }); stub();
      await open(); await pick("Solo");
      segPick("Tone", "Sharp");
      slowPatch(true, -1);
      holdReads(); // the lists cannot be read again until the test says so
      fireEvent.click(screen.getByTestId("save"));
      await waitFor(() => expect(screen.getByTestId("form-error").textContent).toMatch(/may still have been saved/), { timeout: 3000 });
      expect(note()).toMatch(/may or may not have been saved/); // still unknown: the line is true
      releaseReads(); // the read that started after the timeout arrives and shows Sharp
      await waitFor(() => expect(screen.queryByTestId("form-error")).toBeNull());
      expect(note()).toBe("");
      expect((screen.getByTestId("save") as HTMLButtonElement).disabled).toBe(true);
      releaseLate(); await flush();
      expect(screen.queryByTestId("form-error")).toBeNull(); // the late answer changes nothing
    } finally { Object.assign(GUARD_MS, was); }
  });
  it("leaving a row while its save is out: when the answer comes the lists are read again, so going back shows the new value (presenter and team)", async () => {
    seed((A) => {
      const v = fake.seed.voice(A, {});
      fake.seed.presenter(A, { name: "One", voice_id: v });
      const two = fake.seed.presenter(A, { name: "Two", tone: "Calm", voice_id: v });
      const t1 = fake.seed.team(A, { name: "T1", members: [two], user_seat: 0, description: "d0" });
      fake.seed.team(A, { name: "T2", members: [two], user_seat: 0 });
      fake.seed.format(A, { name: "F1", team_id: t1, briefing: "b0" });
      fake.seed.format(A, { name: "F2", team_id: t1 });
    }); stub();
    await open(2);
    await pick("Two");
    segPick("Tone", "Sharp");
    fetchHold = true;
    fireEvent.click(screen.getByTestId("save"));
    await waitFor(() => expect(held.length).toBe(1));
    await pick("One"); // leaves the row while its save is out
    fetchHold = false; releaseHeld();
    await waitFor(() => expect([...fake.t.presenters.values()].find((p) => p.name === "Two").tone).toBe("Sharp"));
    await pick("Two");
    await waitFor(() => expect(segOn("Tone")).toEqual(["Sharp"])); // the lists were read again when the answer came
    await tab("teams"); await pick("T1");
    type("Description", "d1");
    fetchHold = true;
    fireEvent.click(screen.getByTestId("save"));
    await waitFor(() => expect(held.length).toBe(1));
    await pick("T2");
    fetchHold = false; releaseHeld();
    await waitFor(() => expect([...fake.t.teams.values()].find((t) => t.name === "T1").description).toBe("d1"));
    await pick("T1");
    await waitFor(() => expect((screen.getByLabelText("Description") as HTMLTextAreaElement).value).toBe("d1"));
    await tab("formats"); await pick("F1");
    fireEvent.change(screen.getByLabelText("Briefing", { selector: "textarea" }), { target: { value: "b1" } });
    fetchHold = true;
    fireEvent.click(screen.getByTestId("save"));
    await waitFor(() => expect(held.length).toBe(1));
    await pick("F2");
    fetchHold = false; releaseHeld();
    await waitFor(() => expect([...fake.t.formats.values()].find((f) => f.name === "F1").briefing).toBe("b1"));
    await pick("F1");
    await waitFor(() => expect((screen.getByLabelText("Briefing", { selector: "textarea" }) as HTMLTextAreaElement).value).toBe("b1"));
  });
  it("a read that started BEFORE the time-out does not settle the unknown fields: the line stays until a read that started after it", async () => {
    const was = { ...GUARD_MS }; GUARD_MS.write = 150;
    try {
      seed((A) => { ids.p = fake.seed.presenter(A, { name: "Solo", tone: "Calm", voice_id: fake.seed.voice(A, {}), ...NOTE }); }); stub();
      await open(); await pick("Solo");
      segPick("Tone", "Sharp");
      holdReads();
      fireEvent.click(screen.getByTestId("last-episode-clear")); // an older read starts (the clear is a PATCH of the presenter too, so it is made before the late fetcher is put in)
      await waitFor(() => expect(heldGets.length).toBeGreaterThan(0));
      const older = heldGets.splice(0);
      slowPatch(true, -1);
      fireEvent.click(screen.getByTestId("save"));
      await waitFor(() => expect(screen.getByTestId("form-error").textContent).toMatch(/may still have been saved/), { timeout: 3000 });
      await waitFor(() => expect(heldGets.length).toBeGreaterThan(0)); // the read the time-out started
      older.forEach((f) => f()); await flush(); // the older read arrives first
      expect(screen.getByTestId("form-error").textContent).toMatch(/may still have been saved/);
      expect(note()).toMatch(/may or may not/);
      releaseReads();
      await waitFor(() => expect(screen.queryByTestId("form-error")).toBeNull());
    } finally { Object.assign(GUARD_MS, was); }
  });
  it("a save that did NOT land: the read that started after the time-out shows the row unchanged, and that settles it (the line goes, the change is said to be unsaved)", async () => {
    const was = { ...GUARD_MS }; GUARD_MS.write = 150;
    try {
      seed((A) => { ids.p = fake.seed.presenter(A, { name: "Solo", tone: "Calm", voice_id: fake.seed.voice(A, {}) }); }); stub();
      await open(); await pick("Solo");
      segPick("Tone", "Sharp");
      slowPatch(false); // never lands, never answers
      holdReads();
      fireEvent.click(screen.getByTestId("save"));
      await waitFor(() => expect(screen.getByTestId("form-error").textContent).toMatch(/may still have been saved/), { timeout: 3000 });
      expect(note()).toMatch(/may or may not/);
      releaseReads(); // the row is the same as before: a read of an unchanged row must still be taken in
      await waitFor(() => expect(screen.queryByTestId("form-error")).toBeNull());
      expect(note()).toMatch(/One change not saved yet \(the tone\)/);
      expect((screen.getByTestId("save") as HTMLButtonElement).disabled).toBe(false);
    } finally { Object.assign(GUARD_MS, was); }
  });
  it("a team's and a format's late save settle the same way (the stamp of the time-out is taken before the lists are read again)", async () => {
    const was = { ...GUARD_MS }; GUARD_MS.write = 150;
    try {
      seed((A) => { const p = fake.seed.presenter(A, { name: "Solo", voice_id: fake.seed.voice(A, {}) }); const t = fake.seed.team(A, { name: "Crew", description: "d0", members: [p], user_seat: 0 }); fake.seed.format(A, { name: "Fmt", team_id: t, briefing: "b0" }); }); stub();
      await open();
      for (const [kind, row, field, re] of [["teams", "Crew", "Description", /\/teams\//], ["formats", "Fmt", "Briefing", /\/formats\//]] as const) {
        await tab(kind); await pick(row);
        fireEvent.change(screen.getByLabelText(field, { selector: "textarea" }), { target: { value: "changed" } });
        slowPatch(true, -1, re);
        holdReads();
        fireEvent.click(screen.getByTestId("save"));
        await waitFor(() => expect(screen.getByTestId("form-error").textContent).toMatch(/may still have been saved/), { timeout: 3000 });
        expect(note()).toMatch(/may or may not/);
        releaseReads();
        await waitFor(() => expect(screen.queryByTestId("form-error")).toBeNull()); // settled: it landed
        expect(note()).toBe("");
        releaseLate(); await flush();
      }
    } finally { Object.assign(GUARD_MS, was); }
  });
  it("the list row keeps the role and the Untested tag apart with the same ' · ' the other lists use", async () => {
    seed((A) => { fake.seed.presenter(A, { name: "Solo", role: "host", voice_id: fake.seed.voice(A, {}) }); }); stub();
    await open();
    const meta = screen.getAllByTestId("row")[0].querySelector(".meta")!.textContent;
    expect(meta).toBe("host · Untested · in no team");
  });
  it("survivors: text typed while a NEW team or a NEW format is created follows it to its own editor, and only it is saved next", async () => {
    seed((A) => { fake.seed.presenter(A, { name: "Alex", voice_id: fake.seed.voice(A, {}) }); }); stub();
    await open();
    await tab("teams");
    fireEvent.click(screen.getByTestId("new"));
    type("Name", "Brand team");
    fireEvent.click(screen.getByRole("button", { name: "Add Alex" }));
    await holdSave();
    type("Description", "typed during the team create");
    releaseSave();
    await waitFor(() => expect(screen.getByTestId("editor-name").textContent).toBe("Brand team"));
    await waitFor(() => expect((screen.getByLabelText("Description") as HTMLTextAreaElement).value).toBe("typed during the team create"));
    clearRequestLog(); sent.length = 0;
    fireEvent.click(screen.getByTestId("save"));
    await waitFor(() => expect(bodies()).toEqual([{ description: "typed during the team create" }]));
    await tab("formats");
    fireEvent.click(screen.getByTestId("new"));
    type("Name", "Brand format");
    choose("Team", "Brand team");
    await holdSave();
    fireEvent.change(screen.getByLabelText("Briefing", { selector: "textarea" }), { target: { value: "typed during the format create" } });
    releaseSave();
    await waitFor(() => expect(screen.getByTestId("editor-name").textContent).toBe("Brand format"));
    await waitFor(() => expect((screen.getByLabelText("Briefing", { selector: "textarea" }) as HTMLTextAreaElement).value).toBe("typed during the format create"));
    sent.length = 0;
    fireEvent.click(screen.getByTestId("save"));
    await waitFor(() => expect(bodies()).toEqual([{ briefing: "typed during the format create" }]));
  });
  it("survivors: the origin line says 'Made by you' only for a row made here; an Open Notebook capture says so; any other origin says nothing", async () => {
    seed((A) => {
      const v = fake.seed.voice(A, {});
      ids.mine = fake.seed.presenter(A, { name: "Mine", voice_id: v, origin: "operator" });
      ids.cap = fake.seed.presenter(A, { name: "Captured", voice_id: v, origin: "on-capture" });
      ids.copy = fake.seed.presenter(A, { name: "Copied", voice_id: v, origin: "copy" });
      ids.t = fake.seed.team(A, { name: "Crew", members: [ids.mine], user_seat: 0 });
      ids.tc = fake.seed.team(A, { name: "CapCrew", members: [ids.mine], user_seat: 0, origin: "on-capture" });
      fake.seed.format(A, { name: "Fmt", team_id: ids.t });
      fake.seed.format(A, { name: "CopyFmt", team_id: ids.t, origin: "copy" });
    }); stub();
    await open(3);
    await pick("Mine"); expect(screen.getByTestId("origin").textContent).toBe("Made by you");
    await pick("Captured"); expect(screen.getByTestId("origin").textContent).toBe("From an Open Notebook capture");
    await pick("Copied"); expect(screen.queryByTestId("origin")).toBeNull();
    await tab("teams");
    await pick("Crew"); expect(screen.getByTestId("origin").textContent).toBe("Made by you");
    await pick("CapCrew"); expect(screen.getByTestId("origin").textContent).toBe("From an Open Notebook capture");
    await tab("formats");
    await pick("Fmt"); expect(screen.getByTestId("origin").textContent).toBe("Made by you");
    await pick("CopyFmt"); expect(screen.queryByTestId("origin")).toBeNull();
  });
  it("survivors: an open menu is placed again when the window is resized (it moves left by the overflow, and back when there is room)", () => {
    let vw = 600;
    Object.defineProperty(document.documentElement, "clientWidth", { configurable: true, get: () => vw });
    const cs = vi.spyOn(window, "getComputedStyle").mockImplementation(() => ({ position: "absolute" }) as unknown as CSSStyleDeclaration);
    const rect = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const left = 400;
      const w = this.getAttribute("data-testid") === "choice-panel" ? 300 : 40;
      return { left, right: left + w, top: 0, bottom: 10, width: w, height: 10, x: left, y: 0, toJSON() {} } as DOMRect;
    });
    try {
      render(<ChoiceMenu label="Pick" value="" choices={[{ v: "a", text: "A" }]} onPick={() => {}} testId="m" />);
      fireEvent.click(screen.getByTestId("m"));
      const panel = screen.getByTestId("choice-panel");
      expect(panel.style.marginLeft).toBe("-108px"); // right edge 700, the window ends at 600 - 8 = 592
      vw = 900; window.dispatchEvent(new Event("resize"));
      expect(panel.style.marginLeft).toBe(""); // room again
      vw = 650; window.dispatchEvent(new Event("resize"));
      expect(panel.style.marginLeft).toBe("-58px");
    } finally { cs.mockRestore(); rect.mockRestore(); delete (document.documentElement as unknown as Record<string, unknown>).clientWidth; }
  });
});

describe("round 9 (review 1): a lost answer is not a refusal; a delete that finishes after the person has moved on moves nothing", () => {
  type K = "presenters" | "teams" | "formats";
  const line = () => screen.queryByTestId("form-error")?.textContent ?? "";
  const note = () => screen.queryByTestId("draft-note")?.textContent ?? "";
  const creates = (kind: K) => sent.filter((x) => x.method === "POST" && x.url.endsWith("/" + kind)).length;
  // The first write matching `method` + `re` is made by the fake (`applied`) or not at all, and its answer is lost: a dropped connection, or 502 / 504 (the
  // app's own forwarder answers these when the workbench goes away during a request).
  const lossy = (method: string, re: RegExp, how: "drop" | 502 | 504, applied = true) => {
    let first = true;
    setFetcher(async (u, init) => {
      const m = (init?.method ?? "GET").toUpperCase();
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      if (m === "GET") { const a = fake.handle(m, u, body, who); if (holdGets && u !== "/workbench/workspace/whoami") await new Promise<void>((r) => heldGets.push(r)); return new Response(JSON.stringify(a.body), { status: a.status }); }
      sent.push({ method: m, url: u, body }); requestLog();
      if (m === method && re.test(u) && first) {
        first = false;
        if (applied) fake.handle(m, u, body, who);
        if (how === "drop") throw new TypeError("Failed to fetch");
        return new Response("bad gateway", { status: how });
      }
      const a = fake.handle(m, u, body, who);
      return new Response(JSON.stringify(a.body), { status: a.status });
    });
  };
  const seedAll = (extra?: (A: string) => void) => seed((A) => {
    const p = fake.seed.presenter(A, { name: "Alex", tone: "Calm", voice_id: fake.seed.voice(A, {}) });
    ids.team = fake.seed.team(A, { name: "Crew", members: [p], user_seat: 0 });
    ids.fmt = fake.seed.format(A, { name: "Fmt", team_id: ids.team });
    extra?.(A);
  });
  const fill = async (kind: K) => {
    if (kind !== "presenters") await tab(kind);
    fireEvent.click(screen.getByTestId("new"));
    type("Name", "Fresh");
    if (kind === "presenters") segPick("Tone", "Sharp");
    if (kind === "teams") fireEvent.click(screen.getByRole("button", { name: "Add Alex" }));
    if (kind === "formats") choose("Team", "Crew");
  };

  for (const kind of ["presenters", "teams", "formats"] as K[]) for (const how of ["drop", 502] as const) {
    it(`B1 ${kind}: the create landed and its answer was lost (${how}): it says it may have been saved, reads the list, and opens the row; a second create is never made`, async () => {
      seedAll(); stub();
      await open();
      await fill(kind);
      lossy("POST", new RegExp("/" + kind + "$"), how);
      holdReads();
      fireEvent.click(screen.getByTestId("save"));
      await waitFor(() => expect(line()).toMatch(/may still have been saved/), { timeout: 3000 });
      expect(note()).toMatch(/may or may not have been saved/);
      expect(note()).toMatch(/Create sends it again/); // the button of a new row is called Create
      expect(note()).not.toMatch(/not saved yet/);
      expect((screen.getByTestId("save") as HTMLButtonElement).disabled).toBe(false);
      releaseReads();
      await waitFor(() => expect(screen.getByTestId("editor-name").textContent).toBe("Fresh"), { timeout: 3000 });
      expect(creates(kind)).toBe(1);
      expect([...fake.t[kind].values()].filter((r) => r.name === "Fresh").length).toBe(1);
    });
  }
  for (const how of ["drop", 502, 504] as const) {
    it(`B1 update: the save landed and its answer was lost (${how}): "may or may not", then the lists settle it (the line goes, nothing is left unsaved)`, async () => {
      seedAll(); stub();
      await open(); await pick("Alex");
      segPick("Tone", "Sharp");
      lossy("PATCH", /\/presenters\//, how);
      holdReads();
      fireEvent.click(screen.getByTestId("save"));
      await waitFor(() => expect(line()).toMatch(/may still have been saved/), { timeout: 3000 });
      expect(line()).not.toMatch(/Could not save/);
      expect(note()).toMatch(/may or may not have been saved/);
      expect(note()).toMatch(/Save sends it again/);
      releaseReads();
      await waitFor(() => expect(screen.queryByTestId("form-error")).toBeNull(), { timeout: 3000 });
      expect(note()).toBe("");
      expect((screen.getByTestId("save") as HTMLButtonElement).disabled).toBe(true);
      expect([...fake.t.presenters.values()].find((p) => p.name === "Alex").tone).toBe("Sharp");
    });
  }
  it("B1: a 4xx the workbench itself answers is still a refusal (a team name that is taken): said as refused, nothing 'may or may not'", async () => {
    seedAll((A) => { fake.seed.team(A, { name: "Evening", members: [], user_seat: 0 }); }); stub();
    await open(); await tab("teams"); await pick("Crew");
    type("Name", "Evening");
    fireEvent.click(screen.getByTestId("save"));
    await waitFor(() => expect(line()).toMatch(/already taken/));
    expect(note()).not.toMatch(/may or may not/);
  });
  it("B1: a delete whose answer was lost and which did not land: the line says so, and goes when the lists have been read again (the row is still there)", async () => {
    seedAll(); stub();
    await open(); await pick("Alex");
    fireEvent.click(screen.getByTestId("delete"));
    fireEvent.change(document.querySelector(".vfoot input") as HTMLInputElement, { target: { value: "delete" } });
    lossy("DELETE", /\/presenters\//, 502, false);
    holdReads();
    fireEvent.click(screen.getByRole("button", { name: "Delete presenter" }));
    await waitFor(() => expect(line()).toMatch(/may still have been saved/), { timeout: 3000 });
    releaseReads();
    await waitFor(() => expect(screen.queryByTestId("form-error")).toBeNull(), { timeout: 3000 }); // "being read again" is no longer true
    expect(fake.t.presenters.size).toBeGreaterThan(0);
  });

  const del = async (kindWord: string) => {
    fireEvent.click(screen.getByTestId("delete"));
    fireEvent.change(document.querySelector(".vfoot input") as HTMLInputElement, { target: { value: "delete" } });
    fetchHold = true;
    fireEvent.click(screen.getByRole("button", { name: "Delete " + kindWord }));
    await flush();
  };
  const threePresenters = () => seed((A) => { for (const n of ["Ann", "Ben", "Cat"]) ids[n] = fake.seed.presenter(A, { name: n, voice_id: fake.seed.voice(A, {}) }); });
  const rowNames = () => screen.queryAllByTestId("row").map((r) => r.querySelector(".row-name")!.textContent);
  it("B2 presenter: the delete finishes after the person opened another presenter and typed: the screen does not move and the words stay; the list is read again", async () => {
    threePresenters(); stub();
    await open(3);
    await pick("Cat"); await del("presenter");
    await pick("Ben"); type("Backstory", "words I typed");
    fetchHold = false; releaseHeld();
    await waitFor(() => expect(rowNames()).toEqual(["Ann", "Ben"]));
    expect(screen.getByTestId("editor-name").textContent).toBe("Ben");
    expect((screen.getByLabelText("Backstory") as HTMLTextAreaElement).value).toBe("words I typed");
  });
  it("B2 presenter: the delete finishes while a NEW team is typed on the Teams tab: the new team is still there", async () => {
    threePresenters(); stub();
    await open(3);
    await pick("Cat"); await del("presenter");
    await tab("teams"); fireEvent.click(screen.getByTestId("new")); type("Name", "My new team"); type("Description", "long words");
    fetchHold = false; releaseHeld();
    await waitFor(() => expect([...fake.t.presenters.values()].some((p) => p.name === "Cat")).toBe(false));
    await flush();
    expect(screen.getByTestId("editor-name").textContent).toBe("New team");
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("My new team");
    expect((screen.getByLabelText("Description") as HTMLTextAreaElement).value).toBe("long words");
  });
  it("B2 team: the delete finishes after the person left: the deleted team is gone from the list and the screen did not move", async () => {
    seed((A) => { const p = fake.seed.presenter(A, { name: "Ann", voice_id: fake.seed.voice(A, {}) }); fake.seed.team(A, { name: "T one", members: [p], user_seat: 0 }); ids.t2 = fake.seed.team(A, { name: "T two", members: [p], user_seat: 0 }); }); stub();
    await open(); await tab("teams"); await pick("T two"); await del("team");
    await pick("T one"); type("Description", "words in T one");
    fetchHold = false; releaseHeld();
    await waitFor(() => expect(rowNames()).toEqual(["T one"]));
    expect(screen.getByTestId("editor-name").textContent).toBe("T one");
    expect((screen.getByLabelText("Description") as HTMLTextAreaElement).value).toBe("words in T one");
  });
  it("B2 format: the delete finishes after the person left: the deleted format is gone from the list and the screen did not move", async () => {
    seed((A) => { const p = fake.seed.presenter(A, { name: "Ann", voice_id: fake.seed.voice(A, {}) }); const t = fake.seed.team(A, { name: "Crew", members: [p], user_seat: 0 }); fake.seed.format(A, { name: "F one", team_id: t }); fake.seed.format(A, { name: "F two", team_id: t }); }); stub();
    await open(); await tab("formats"); await pick("F two"); await del("format");
    await pick("F one"); fireEvent.change(screen.getByLabelText("Briefing", { selector: "textarea" }), { target: { value: "words in F one" } });
    fetchHold = false; releaseHeld();
    await waitFor(() => expect(rowNames()).toEqual(["F one"]));
    expect(screen.getByTestId("editor-name").textContent).toBe("F one");
    expect((screen.getByLabelText("Briefing", { selector: "textarea" }) as HTMLTextAreaElement).value).toBe("words in F one");
  });

  it("sentence: only the voice was changed and the server refused it: no 'other changes are saved'", async () => {
    seedAll(); hooks.before = (m, u) => { if (m === "PATCH" && /voices/.test(u)) fake.t.voices.get([...fake.t.presenters.values()].find((p) => p.name === "Alex").voice_id).owner_sub = "x"; };
    stub();
    await open(); await pick("Alex"); choose("Voice", "Emma"); fireEvent.click(screen.getByTestId("save"));
    await waitFor(() => expect(line()).toBe("The voice was not changed: That is not available any more."));
  });
  it("sentence: the presenter was saved, then the person was signed out before the voice: says what is true, not 'so nothing was saved'", async () => {
    seedAll(); stub();
    await open(); await pick("Alex"); segPick("Tone", "Sharp"); choose("Voice", "Emma");
    let n = 0; hooks.whoamiAs = () => (++n >= 3 ? "out" : undefined); n = 1; // the first write is let through (one whoami read), the second finds nobody
    fireEvent.click(screen.getByTestId("save"));
    await waitFor(() => expect(line()).toBe("The other changes are saved, but the voice was not changed: you are signed out."));
    expect(line()).not.toMatch(/nothing was saved/);
  });
  it("sentence: a person without presenters is not told that all of their presenters are in the team", async () => {
    seed(); who = "nobody"; stub();
    ui(); await waitFor(() => expect(screen.queryByTestId("voices-loading")).toBeNull());
    await tab("teams"); fireEvent.click(screen.getByTestId("new"));
    expect(document.querySelector(".vform")!.textContent).toMatch(/There are no presenters to add: you have none yet, or they could not be loaded\./);
    expect(document.querySelector(".vform")!.textContent).not.toMatch(/All of your presenters are in this team/);
  });
  it("after a create the first row's editor is not shown: 'Opening...' until the lists have been read, then the new row", async () => {
    seedAll(); stub();
    await open();
    fireEvent.click(screen.getByTestId("new")); type("Name", "Zed");
    holdReads();
    fireEvent.click(screen.getByTestId("save"));
    await waitFor(() => expect(screen.queryByText("Opening...")).toBeTruthy());
    expect(screen.queryByTestId("editor")).toBeNull(); // no editor of another row, in which typed words would be lost
    releaseReads();
    await waitFor(() => expect(screen.getByTestId("editor-name").textContent).toBe("Zed"));
  });
  for (const kind of ["presenters", "teams", "formats"] as K[]) {
    it(`${kind}: Create pressed again after a lost answer, another row opened while the list is read: the answer does not move the screen, nothing is sent, the typed words stay`, async () => {
      const was = { ...GUARD_MS }; GUARD_MS.write = 150;
      try {
        seedAll((A) => { const p2 = fake.seed.presenter(A, { name: "Bea", voice_id: fake.seed.voice(A, {}) }); ids.team2 = fake.seed.team(A, { name: "Crew two", members: [p2], user_seat: 0 }); fake.seed.format(A, { name: "Fmt two", team_id: ids.team }); }); stub();
        await open(2);
        await fill(kind);
        lossy("POST", new RegExp("/" + kind + "$"), 502, true);
        holdReads();
        fireEvent.click(screen.getByTestId("save"));
        await waitFor(() => expect(line()).toMatch(/may still have been saved/), { timeout: 3000 });
        fireEvent.click(screen.getByTestId("save")); // Create again: the list is read first (held)
        await waitFor(() => expect(heldGets.length).toBeGreaterThan(0));
        const other = kind === "presenters" ? "Bea" : kind === "teams" ? "Crew two" : "Fmt two";
        await pick(other);
        const field = kind === "presenters" ? "Backstory" : kind === "teams" ? "Description" : "Briefing";
        fireEvent.change(screen.getByLabelText(field, { selector: "textarea" }), { target: { value: "words in " + other } });
        releaseReads(); await flush();
        expect(screen.getByTestId("editor-name").textContent).toBe(other);
        expect((screen.getByLabelText(field, { selector: "textarea" }) as HTMLTextAreaElement).value).toBe("words in " + other);
        expect(creates(kind)).toBe(1);
      } finally { Object.assign(GUARD_MS, was); }
    });
  }
  it("the list read before a repeated Create has a time limit: the button says it is working, then the list 'could not be read' and nothing is sent", async () => {
    const was = { ...GUARD_MS }; GUARD_MS.write = 150;
    try {
      seedAll(); stub();
      await open();
      await fill("presenters");
      lossy("POST", /\/presenters$/, 502, false);
      fireEvent.click(screen.getByTestId("save"));
      await waitFor(() => expect(line()).toMatch(/may still have been saved/), { timeout: 3000 });
      setFetcher(async (u, init) => {
        const m = (init?.method ?? "GET").toUpperCase();
        if (u === "/workbench/workspace/whoami") return new Response(JSON.stringify(fake.handle("GET", u, undefined, who).body), { status: 200 });
        if (m === "GET") return new Promise<Response>(() => {}); // the list never answers
        sent.push({ method: m, url: u, body: undefined as never }); return new Response("{}", { status: 500 });
      });
      sent.length = 0;
      fireEvent.click(screen.getByTestId("save"));
      await waitFor(() => expect(screen.getByTestId("save").textContent).toBe("Saving..."));
      await waitFor(() => expect(line()).toMatch(/could not be read, so nothing was sent/), { timeout: 3000 });
      expect(sent).toEqual([]);
      expect(screen.getByTestId("save").textContent).toBe("Create");
    } finally { Object.assign(GUARD_MS, was); }
  });
  const withNotes = () => seedAll((A) => { Object.assign([...fake.t.presenters.values()].find((x) => x.owner_sub === A && x.name === "Alex"), { last_episode_notes: "old notes", last_episode_notes_at: "2026-11-27T09:30:00.000Z" }); });
  it("N1 clear the notes from last episode: the write landed, the answer was lost: the sentence shows, and goes when the lists have been read again ('None yet.')", async () => {
    withNotes(); stub();
    await open(); await pick("Alex");
    lossy("PATCH", /\/presenters\//, 502);
    holdReads();
    fireEvent.click(screen.getByTestId("last-episode-clear"));
    await waitFor(() => expect(screen.getByTestId("last-episode-error").textContent).toMatch(/may still have been saved/));
    releaseReads();
    await waitFor(() => expect(screen.queryByTestId("last-episode-error")).toBeNull());
    expect(screen.getByTestId("last-episode-empty")).toBeTruthy();
  });
  it("N1 the same when the write did NOT land: the sentence goes when the lists have been read again, and the notes are still shown", async () => {
    withNotes(); stub();
    await open(); await pick("Alex");
    lossy("PATCH", /\/presenters\//, 502, false);
    holdReads();
    fireEvent.click(screen.getByTestId("last-episode-clear"));
    await waitFor(() => expect(screen.getByTestId("last-episode-error").textContent).toMatch(/may still have been saved/));
    releaseReads();
    await waitFor(() => expect(screen.queryByTestId("last-episode-error")).toBeNull());
    expect(screen.getByTestId("last-episode-text").textContent).toMatch(/old notes/);
  });
  const failAfterCreate = () => { hooks.after = (m, u) => { if (m === "POST" && /\/presenters$/.test(u)) fake.state.failList = true; }; };
  const createZed = async () => {
    await open();
    fireEvent.click(screen.getByTestId("new")); type("Name", "Zed");
    fireEvent.click(screen.getByTestId("save"));
    type("Backstory", "typed during the create"); // before the answer comes
    await waitFor(() => expect(screen.getByTestId("opening-failed")).toBeTruthy());
  };
  it("N2 a create is answered and the lists cannot be read after it: it says so and offers Try again; another row can be opened, and the words typed during the create are still there when the new row is opened", async () => {
    seedAll(); failAfterCreate(); stub();
    await createZed();
    expect(screen.getByTestId("opening-failed").textContent).toMatch(/was saved, but the lists could not be read afterwards/);
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    await pick("Alex"); // the person goes elsewhere: nothing is stuck
    fake.state.failList = false;
    type("Name", "Alex 2"); fireEvent.click(screen.getByTestId("save")); await screen.findByTestId("saved"); // a save reads the lists again
    await waitFor(() => expect(rowNames()).toContain("Zed"));
    await pick("Zed");
    expect((screen.getByLabelText("Backstory") as HTMLTextAreaElement).value).toBe("typed during the create");
  });
  it("N2 Try again: a read that fails again says so again; when it works the new row opens with the words typed during the create", async () => {
    seedAll(); failAfterCreate(); stub();
    await createZed();
    fireEvent.click(screen.getByRole("button", { name: "Try again" })); await flush();
    expect(screen.getByTestId("opening-failed")).toBeTruthy(); // the list still cannot be read
    fake.state.failList = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.getByTestId("editor-name").textContent).toBe("Zed"));
    expect((screen.getByLabelText("Backstory") as HTMLTextAreaElement).value).toBe("typed during the create");
  });
});

describe("no private title or value reaches the title, storage or the console; no native select anywhere in the screen's sources", () => {
  it("a planted private name is not in document.title or any storage after opening and saving", async () => {
    const MARK = "PRIVATE-PLANT-77aa";
    seed((A) => { fake.seed.presenter(A, { name: MARK, role: "co-host", voice_id: fake.seed.voice(A, {}) }); });
    stub();
    const spies = (["log", "error", "warn"] as const).map((m) => vi.spyOn(console, m));
    await open();
    await pick(MARK);
    segPick("Role in a discussion", "Host");
    fireEvent.click(screen.getByTestId("save"));
    await screen.findByTestId("saved");
    expect(document.title).not.toContain(MARK);
    expect(JSON.stringify({ ...window.localStorage, ...window.sessionStorage })).not.toContain(MARK);
    expect(JSON.stringify({ ...window.localStorage })).toBe("{}");
    for (const s of spies) expect(s).not.toHaveBeenCalled();
  });
  it("source scan: no <select>, <datalist>, listbox or option role in the Cast and voices screen or the two new components", () => {
    const files = [...readdirSync("src/screens/voices").map((f) => `src/screens/voices/${f}`), "src/components/Segmented.tsx", "src/components/ChoiceMenu.tsx"].filter((f) => /\.(ts|tsx)$/.test(f));
    expect(files.length).toBe(5);
    for (const f of files) {
      const src = readFileSync(f, "utf8");
      expect(src, f).not.toMatch(/<select|<datalist|role=["']?(listbox|option|combobox)|aria-activedescendant/i);
      expect(src, f).not.toMatch(/useLibrarySearch|SEARCH_URL|searchLibrary/);
    }
  });
  it("the sets are the canvas's own words", () => {
    expect(ROLES).toEqual(["Host", "Builder", "Argues the other side", "Guest", "Solo"]);
    expect(STANCES).toEqual(["Supportive", "Neutral", "Sceptical"]);
    expect(TONES).toEqual(["Calm", "Lively", "Sharp"]);
    expect(SPEAKING_STYLES.map((s) => s.v)).toEqual(["Plain and short", "Explains with examples", "Asks questions", "Storyteller"]);
    expect(LANGUAGES).toEqual(["en-US", "en-GB"]);
    expect(SEGMENT_CHOICES.map((s) => s.v)).toEqual([3, 5, 7, 9]);
  });
});
