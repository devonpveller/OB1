// rwr-voices-pickers-r2: the person guard, one failing test per write, both checks, table-driven. Every write of the Cast and voices screen
// (16 call sites) is in the table below. For each, a scenario that reaches it runs three times: free (the full sequence of writes is recorded),
// then with ANOTHER PERSON signed in from the k-th "who is signed in" answer on, then with the page's STATE EPOCH moving from the k-th answer on.
// The k-th write (and every write after it) must not be sent: the writes sent are exactly the first k-1 of the free run. A write whose guard is
// removed sends its request in both runs, so its row goes red twice. A source scan fails when a write call in Voices.tsx is not inside
// ctx.guard(...) or when the table does not list exactly the call sites the source has, so a new write cannot be added without a row here.
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within, act } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { Voices } from "../src/screens/voices/Voices";
import { ToastProvider } from "../src/shell/Toast";
import { setFetcher, requestLog, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { createFake } from "../e2e/voices-fake.mjs";

let fake = createFake();
let who: "alice" | "bob" = "alice";
let whoamiN = 0;
let blockFrom = Infinity;
let blockKind: "person" | "epoch" = "person";
let beforeWrite: Scenario["before"] = undefined;
const A = () => fake.people.alice.sub;

function stub() {
  setFetcher(async (u, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (u === "/workbench/workspace/whoami") {
      whoamiN++;
      if (whoamiN >= blockFrom) {
        if (blockKind === "epoch") resetState();
        else return new Response(JSON.stringify(fake.handle("GET", u, undefined, "bob").body), { status: 200 });
      }
      return new Response(JSON.stringify(fake.handle("GET", u, undefined, who).body), { status: 200 });
    }
    if (method !== "GET") beforeWrite?.(method, u, body);
    const a = fake.handle(method, u, body, who);
    return new Response(JSON.stringify(a.body), { status: a.status });
  });
}
const writes = () => requestLog().filter((r) => r.method !== "GET").map((r) => r.method + " " + r.url.replace("/workbench/contract/cast", "").replace(/\/[A-Za-z]+-[0-9a-f-]{8,}.*$/, "/<id>"));
const pick = async (name: string) => {
  fireEvent.click(screen.queryAllByTestId("row").find((r) => r.querySelector(".row-name")!.textContent === name)!);
  await waitFor(() => expect(screen.getByTestId("editor-name").textContent).toBe(name));
};
const tab = async (k: string) => { fireEvent.click(screen.getByTestId("tab-" + k)); await waitFor(() => expect(screen.getByTestId("tab-" + k).getAttribute("aria-selected")).toBe("true")); };
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label, { selector: "input,textarea" }), { target: { value } });
const open = async (rows: number) => { render(<ToastProvider><Voices subject="u-alice" whoAnswered /></ToastProvider>); await waitFor(() => expect(screen.queryByTestId("voices-loading")).toBeNull()); await waitFor(() => expect(screen.queryAllByTestId("row").length).toBeGreaterThanOrEqual(rows)); };
const choose = (label: string, text: string) => {
  fireEvent.click(screen.getByRole("button", { name: new RegExp("^" + label + ":") }));
  fireEvent.click(within(screen.getByTestId("choice-panel")).getAllByTestId("choice").find((b) => b.querySelector(".mi-t")!.textContent === text)!);
};
const segPick = (label: string, text: string) => fireEvent.click(within(screen.getByRole("radiogroup", { name: label })).getByLabelText(text));
const del = async () => { fireEvent.click(screen.getByTestId("delete")); fireEvent.change(screen.getByTestId("typed-input"), { target: { value: "delete" } }); fireEvent.click(screen.getByTestId("typed-ok")); };
const voice = (v: string) => fake.seed.voice(A(), { voice: v, speed: 1 });

// `before` runs just before a write reaches the fake: a refusal the server really gives (404 no such voice) is made by taking the voice link away at that moment
type Scenario = { id: string; sites: string[]; seed: () => void; rows: number; run: () => Promise<void>; before?: (method: string, url: string, body: any) => void };
const SCENARIOS: Scenario[] = [
  { id: "new presenter", sites: ["createVoice (new presenter)", "createPresenter"], rows: 0, seed: () => {}, run: async () => {
    fireEvent.click(screen.getByTestId("new")); type("Name", "Fresh"); fireEvent.click(screen.getByTestId("save")); } },
  { id: "new presenter refused", sites: ["createVoice (new presenter)", "createPresenter", "deleteVoice (new presenter cleanup)"], rows: 0, seed: () => {}, before: (m, u, b) => { if (m === "POST" && u.endsWith("/presenters")) fake.t.voices.delete(b.voice_id); }, run: async () => {
    fireEvent.click(screen.getByTestId("new")); type("Name", "Fresh"); fireEvent.click(screen.getByTestId("save")); } },
  { id: "presenter with its own voice link", sites: ["updatePresenter", "updateVoice"], rows: 1, seed: () => { fake.seed.presenter(A(), { name: "Solo", voice_id: voice("bm_george") }); }, run: async () => {
    await pick("Solo"); segPick("Tone", "Sharp"); choose("Voice", "Emma"); fireEvent.click(screen.getByTestId("save")); } },
  { id: "presenter with a shared voice link", sites: ["createVoice (shared link)", "updatePresenter"], rows: 2, seed: () => { const v = voice("af_bella"); fake.seed.presenter(A(), { name: "Sam", voice_id: v }); fake.seed.presenter(A(), { name: "Alex", voice_id: v }); }, run: async () => {
    await pick("Sam"); segPick("Tone", "Sharp"); choose("Voice", "Emma"); fireEvent.click(screen.getByTestId("save")); } },
  { id: "shared link, presenter write refused", sites: ["createVoice (shared link)", "updatePresenter", "deleteVoice (shared link cleanup)"], rows: 2, seed: () => { const v = voice("af_bella"); fake.seed.presenter(A(), { name: "Sam", voice_id: v }); fake.seed.presenter(A(), { name: "Alex", voice_id: v }); }, run: async () => {
    await pick("Sam"); choose("Voice", "Emma"); fireEvent.click(screen.getByTestId("save")); },
    before: (m, u, b) => { if (m === "PATCH" && /\/presenters\//.test(u) && b.voice_id) fake.t.voices.delete(b.voice_id); } },
  { id: "delete a presenter", sites: ["deletePresenter", "deleteVoice (after a presenter delete)"], rows: 1, seed: () => { fake.seed.presenter(A(), { name: "Gone", voice_id: voice("bm_george") }); }, run: async () => { await pick("Gone"); await del(); } },
  { id: "clear the notes from last episode", sites: ["clearLastEpisodeNotes"], rows: 1, seed: () => { fake.seed.presenter(A(), { name: "Noted", voice_id: voice("bm_george"), last_episode_notes: "a note", last_episode_notes_at: "2026-11-27T09:30:00.000Z" }); }, run: async () => {
    await pick("Noted"); fireEvent.click(screen.getByTestId("last-episode-clear")); } },
  { id: "new team", sites: ["createTeam"], rows: 1, seed: () => { fake.seed.presenter(A(), { name: "P", voice_id: voice("bm_george") }); }, run: async () => {
    await tab("teams"); fireEvent.click(screen.getByTestId("new")); type("Name", "Crew"); fireEvent.click(screen.getByRole("button", { name: "Add P" })); fireEvent.click(screen.getByTestId("save")); } },
  { id: "change a team", sites: ["updateTeam"], rows: 1, seed: () => { const p = fake.seed.presenter(A(), { name: "P", voice_id: voice("bm_george") }); fake.seed.team(A(), { name: "Crew", members: [p], user_seat: 0 }); }, run: async () => {
    await tab("teams"); await pick("Crew"); type("Name", "Crew 2"); fireEvent.click(screen.getByTestId("save")); } },
  { id: "delete a team", sites: ["deleteTeam"], rows: 1, seed: () => { const p = fake.seed.presenter(A(), { name: "P", voice_id: voice("bm_george") }); fake.seed.team(A(), { name: "Crew", members: [p], user_seat: 0 }); }, run: async () => {
    await tab("teams"); await pick("Crew"); await del(); } },
  { id: "new format", sites: ["createFormat"], rows: 1, seed: () => { const p = fake.seed.presenter(A(), { name: "P", voice_id: voice("bm_george") }); fake.seed.team(A(), { name: "Crew", members: [p], user_seat: 0 }); }, run: async () => {
    await tab("formats"); fireEvent.click(screen.getByTestId("new")); type("Name", "Fmt"); choose("Team", "Crew"); fireEvent.click(screen.getByTestId("save")); } },
  { id: "change a format", sites: ["updateFormat"], rows: 1, seed: () => { const p = fake.seed.presenter(A(), { name: "P", voice_id: voice("bm_george") }); const t = fake.seed.team(A(), { name: "Crew", members: [p], user_seat: 0 }); fake.seed.format(A(), { name: "Fmt", team_id: t }); }, run: async () => {
    await tab("formats"); await pick("Fmt"); type("Name", "Fmt 2"); fireEvent.click(screen.getByTestId("save")); } },
  { id: "delete a format", sites: ["deleteFormat"], rows: 1, seed: () => { const p = fake.seed.presenter(A(), { name: "P", voice_id: voice("bm_george") }); const t = fake.seed.team(A(), { name: "Crew", members: [p], user_seat: 0 }); fake.seed.format(A(), { name: "Fmt", team_id: t }); }, run: async () => {
    await tab("formats"); await pick("Fmt"); await del(); } },
];

async function runIt(sc: Scenario, kind: "person" | "epoch" | "free", from: number): Promise<string[]> {
  cleanup(); clearRequestLog(); resetState(); who = "alice"; whoamiN = 0; beforeWrite = sc.before; blockFrom = kind === "free" ? Infinity : from; blockKind = kind === "epoch" ? "epoch" : "person";
  fake = createFake(); fake.seed.voice(fake.people.bob.sub, { voice: "am_adam", speed: 1 }); sc.seed(); stub();
  (URL as any).createObjectURL = vi.fn(() => "blob:x"); (URL as any).revokeObjectURL = vi.fn();
  await open(sc.rows);
  await sc.run();
  // the answers settle: the fake answers at once, so nothing new is sent while the queue of pending work is run through again and again (no number of milliseconds)
  let last = -1, quiet = 0;
  for (let i = 0; i < 4000 && quiet < 40; i++) {
    await act(async () => { await new Promise<void>((r) => setImmediate(r)); });
    const n = writes().length + whoamiN;
    if (n === last) quiet++; else quiet = 0;
    last = n;
  }
  return writes();
}

describe("the person guard has a test for each of the 16 writes", () => {
  const src = readFileSync("src/screens/voices/Voices.tsx", "utf8");
  const calls = [...src.matchAll(/\b(createVoice|updateVoice|deleteVoice|createPresenter|updatePresenter|clearLastEpisodeNotes|deletePresenter|createTeam|updateTeam|deleteTeam|createFormat|updateFormat|deleteFormat)\(/g)]
    .filter((m) => !/^\s*(import|export)/.test(src.slice(src.lastIndexOf("\n", m.index!) + 1, m.index!)) && !/\} from|^\s+[A-Za-z, ]+,$/.test(src.slice(src.lastIndexOf("\n", m.index!) + 1, src.indexOf("\n", m.index!))));
  it("every write call in the screen is inside ctx.guard(), and the table lists exactly those call sites", () => {
    const guarded = [...src.matchAll(/ctx\.guard\(\(\) => (createVoice|updateVoice|deleteVoice|createPresenter|updatePresenter|clearLastEpisodeNotes|deletePresenter|createTeam|updateTeam|deleteTeam|createFormat|updateFormat|deleteFormat)\(/g)];
    const sites = new Set(SCENARIOS.flatMap((s) => s.sites));
    expect(guarded.length, "guarded write call sites in Voices.tsx").toBe(16);
    expect(sites.size, "sites in this table").toBe(16);
    expect(calls.length, "every write call is guarded").toBe(guarded.length);
  });
  for (const sc of SCENARIOS) {
    it(`${sc.id}: ${sc.sites.length} write(s); another person or a moved epoch from the k-th check stops the k-th write and every one after it`, async () => {
      const full = await runIt(sc, "free", 0);
      expect(full.length, `the free run of "${sc.id}" sends its ${sc.sites.length} write(s): ${JSON.stringify(full)}`).toBe(sc.sites.length);
      for (let k = 1; k <= sc.sites.length; k++) {
        for (const kind of ["person", "epoch"] as const) {
          const got = await runIt(sc, kind, k);
          expect(got, `${kind} check from write ${k} (${sc.sites[k - 1]})`).toEqual(full.slice(0, k - 1));
        }
      }
    }, 120000);
  }
});
