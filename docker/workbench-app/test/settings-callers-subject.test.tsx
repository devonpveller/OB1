// rwr-callers-subject: every settings caller outside the look and the Settings screen sends the page's subject (x-ob-expect-subject) once the
// shell knows who is signed in, and treats the server's 412 subject_changed as "other": nothing of the answer is merged or shown, nothing is
// written, no sentence names anybody. The back end is a small stand-in that ports the server's router-wide check (appearance-fake's
// expectedSubject, pinned to routes.ts by settings-subject-drift.test.ts): the session person is `who` when a request arrives.
// Groups: account state (lib/state.ts) | kept queries | timeline span | documents sort | podcasts tab | insights, for-document, start data |
// admin limits | callers with nobody signed in send no header.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { renderHook, waitFor, act, cleanup } from "@testing-library/react";
import { setFetcher, clearRequestLog, EXPECT_SUBJECT_HEADER } from "../src/lib/api";
import { setPageSubject } from "../src/lib/page-subject";
import { forgetSettingsRead } from "../src/lib/settings-read";
import {
  resetState, loadAccountState, refreshStripPrefs, setStartScreenSaved, getStartScreen, getAccountError, isAccountLoaded, stateEpoch, clearForSignOut, getRecent,
} from "../src/lib/state";
import { resetKept, loadKept, keepQuery, isKeptLoaded, keptOf } from "../src/lib/kept-query";
import { useRememberedSpan } from "../src/lib/timeline-span";
import { readSort, writeSort } from "../src/screens/documents/docs-data";
import { readTab, writeTab } from "../src/screens/podcasts/podcasts-data";
import { readSuggestionsOn } from "../src/screens/insights/insights-b-data";
import { readSteps } from "../src/screens/library/fordoc-data";
import { readStartDefaults } from "../src/screens/research-start/start-data";
import { loadLimits, applyPreset, resetGroup, loadLog, guardedWrite, loadSettings, saveSetting, resetSetting } from "../src/screens/settings/settings-data";
import { render, screen } from "@testing-library/react";
import { App } from "../src/App";
import { resetAppearance, syncAppearanceSubject, loadAppearance, chooseLook, saveTheme, applySavedTheme, resetToWorkbenchDefault } from "../src/lib/appearance";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { expectedSubject, SUBJECT_CHANGED, SUBJECT_CHANGED_STATUS } from "../e2e/appearance-fake.mjs";

const SUBS = { alice: "u-alice", bob: "u-bob" } as const;
type Person = keyof typeof SUBS;
type Req = { method: string; url: string; headers: Record<string, string>; status: number };
let who: Person;
let reqs: Req[] = [];
let store: Map<string, { value: unknown; version: number }>;
const A = encodeURIComponent(SUBS.alice);

const KEYS = ["ui.last_document", "ui.locked_document", "ui.start_screen", "library.recent", "library.recent_size", "library.clear_on_signout",
  "ui.documents_sort", "ui.podcasts_tab", "library.timeline_span", "library.show_suggestions", "library.how_far_out", "research.default_depth", "research.ask_over_fetch",
  "ui.kept_query.library", "ui.theme", "ui.accent", "ui.density", "ui.text_size", "ui.saved_themes"];
async function fetchFake(url: any, init?: any): Promise<Response> {
  const method = (init?.method ?? "GET").toUpperCase();
  const headers: Record<string, string> = { ...(init?.headers ?? {}) };
  const [path, qs] = String(url).split("?");
  const j = (status: number, b: unknown) => { reqs.push({ method, url: String(url), headers, status }); return new Response(JSON.stringify(b), { status }); };
  const sub = SUBS[who];
  if (path === "/workbench/workspace/whoami") return j(200, { subject_sub: sub, name: who });
  if (!path.startsWith("/workbench/settings")) return j(404, {});
  const raw = headers[EXPECT_SUBJECT_HEADER];
  if (raw !== undefined) {
    const v = expectedSubject(String(raw), sub);
    if (v === "bad") return j(400, { error: "bad" });
    if (v === "other") return j(SUBJECT_CHANGED_STATUS, SUBJECT_CHANGED);
  }
  if (path === "/workbench/settings" && method === "GET") {
    const hook = afterSettingsGet; afterSettingsGet = null; if (hook) hook(); // the person changes while this answer is on its way back
    return j(200, { admin: true, settings: KEYS.map((k) => { const s = store.get(sub + "|" + k); return { key: k, value: s?.value ?? null, version: s?.version ?? 0, is_default: !s }; }) });
  }
  if (path === "/workbench/settings/admin" && method === "GET") return j(200, { settings: [] });
  if (path === "/workbench/settings/admin/limits" && method === "GET") return j(200, { groups: [] });
  if (path === "/workbench/settings/admin/limits/log" && method === "GET") return j(200, { log: [] });
  if (path.startsWith("/workbench/settings/admin/limits/")) {
    LIMIT_WRITES.push(sub);
    return j(200, { group: "g", label: "G", help: "", current: "x", presets: [], values: [] });
  }
  const m = path.match(/^\/workbench\/settings\/([^/]+)$/);
  if (m && method === "PUT" && conflicts > 0 && decodeURIComponent(m[1]) === conflictKey) { conflicts--; return j(409, { error: "the setting changed since it was read" }); }
  if (m && (method === "PUT" || method === "DELETE")) {
    const id = sub + "|" + decodeURIComponent(m[1]);
    const cur = store.get(id)?.version ?? 0;
    if (method === "PUT") { const body = JSON.parse(String(init.body)); store.set(id, { value: body.value, version: cur + 1 }); return j(200, { version: cur + 1 }); }
    void qs; store.delete(id); return j(200, { version: cur + 1 });
  }
  return j(404, {});
}
let LIMIT_WRITES: string[] = [];
let conflicts = 0; // the next PUTs of the key `conflictKey` answer 409 (another browser wrote first)
let conflictKey = "library.timeline_span"; // any setting key the test asks the fake to answer 409 for
let afterSettingsGet: (() => void) | null = null; // runs once, after a settings GET was answered (the person changes during the 409 re-read)
const settle = (ms = 150) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const settings = () => reqs.filter((r) => r.url.startsWith("/workbench/settings"));
const gets = () => settings().filter((r) => r.method === "GET");
const bobsRows = () => [...store.keys()].filter((k) => k.startsWith("u-bob|"));

beforeEach(() => {
  cleanup(); clearRequestLog(); resetState(); resetKept(); forgetSettingsRead();
  who = "alice"; reqs = []; store = new Map(); LIMIT_WRITES = []; conflicts = 0; conflictKey = "library.timeline_span"; afterSettingsGet = null;
  store.set("u-alice|ui.start_screen", { value: "library", version: 1 });
  store.set("u-bob|ui.start_screen", { value: "documents", version: 1 });
  store.set("u-bob|library.recent", { value: [{ id: "bobs-private-doc" }], version: 1 });
  setPageSubject(SUBS.alice);
  setFetcher(fetchFake);
});
afterEach(() => { cleanup(); setPageSubject(null); });

describe("account state (lib/state.ts)", () => {
  it("S1 (red first): the account read and a write carry the page's subject", async () => {
    await loadAccountState();
    expect(gets().map((g) => g.headers[EXPECT_SUBJECT_HEADER])).toEqual([A]);
    expect(getStartScreen()).toBe("library");
    reqs = [];
    await setStartScreenSaved("documents");
    const w = reqs.filter((r) => r.method === "PUT");
    expect(w.map((r) => r.headers[EXPECT_SUBJECT_HEADER])).toEqual([A]);
  });
  it("S2 (red first): a read served under bob's session answers 412: nothing of bob's is merged, no error sentence, the account is not 'loaded'", async () => {
    who = "bob";
    await loadAccountState();
    expect(gets().map((g) => g.status)).toEqual([412]);
    expect(getStartScreen()).toBeNull();
    expect(getRecent()).toEqual([]);
    expect(getAccountError()).toBeNull();
    expect(isAccountLoaded()).toBe(false);
    expect(document.body.textContent).not.toContain("bobs-private-doc");
  });
  it("S3: a write served under bob's session lands nowhere, answers false, and says nothing", async () => {
    await loadAccountState();
    who = "bob";
    const before = structuredClone([...store.entries()]);
    const ok = await setStartScreenSaved("podcasts");
    expect(ok).toBe(false);
    expect([...store.entries()]).toEqual(before);
    expect(reqs.filter((r) => r.method === "PUT").map((r) => r.status)).toEqual([412]);
    expect(getAccountError()).toBeNull();
  });
  it("S4: the sign-out clear for alice, with the session now bob's, is 'changed' (nothing written, nobody signed out), not 'failed'", async () => {
    store.set("u-alice|library.clear_on_signout", { value: true, version: 1 });
    store.set("u-alice|library.recent", { value: [{ id: "x" }], version: 1 });
    who = "bob";
    store.set("u-bob|library.clear_on_signout", { value: true, version: 1 });
    const r = await clearForSignOut(SUBS.alice, stateEpoch(), async () => SUBS.alice);
    expect(r).toBe("changed");
    expect(reqs.filter((q) => q.method !== "GET")).toEqual([]);
    expect(store.get("u-bob|library.recent")?.value).toEqual([{ id: "bobs-private-doc" }]);
  });
});

describe("kept queries (lib/kept-query.ts)", () => {
  it("K1 (red first): the kept-queries read and a kept write carry the page's subject", async () => {
    await loadKept();
    expect(gets().map((g) => g.headers[EXPECT_SUBJECT_HEADER])).toEqual([A]);
    reqs = [];
    await keepQuery("library", "general", "my question");
    expect(reqs.filter((r) => r.method === "PUT").map((r) => r.headers[EXPECT_SUBJECT_HEADER])).toEqual([A]);
  });
  it("K2 (red first): a read served under bob's session answers 412: nothing is merged and the box is not loaded; a write under bob's lands nowhere", async () => {
    store.set("u-bob|ui.kept_query.library", { value: { slots: { general: { q: "bobs secret query", recent: [] } } }, version: 3 });
    who = "bob";
    await loadKept();
    expect(gets().map((g) => g.status)).toEqual([412]);
    expect(isKeptLoaded("library")).toBe(false);
    expect(JSON.stringify(keptOf("library", "general"))).not.toContain("bobs secret query");
    reqs = [];
    const before = structuredClone(store.get("u-bob|ui.kept_query.library"));
    expect(await keepQuery("library", "general", "alice typed this")).toBe(false);
    expect(reqs.filter((r) => r.method === "PUT").map((r) => r.status)).toEqual([412]);
    expect(store.get("u-bob|ui.kept_query.library")).toEqual(before);
  });
});

describe("timeline span (lib/timeline-span.ts)", () => {
  it("T1 (red first): the read and a choice carry the subject", async () => {
    const h = renderHook(() => useRememberedSpan(true));
    await waitFor(() => expect(h.result.current.phase).toBe("ready"));
    expect(gets().map((g) => g.headers[EXPECT_SUBJECT_HEADER])).toEqual([A]);
    reqs = [];
    act(() => h.result.current.set({ span: { kind: "week" }, hidden: false } as any));
    await settle();
    expect(reqs.filter((r) => r.method === "PUT").map((r) => r.headers[EXPECT_SUBJECT_HEADER])).toEqual([A]);
  });
  it("T2 (red first): a read answered 412 fails with a sentence that names nobody and merges nothing", async () => {
    who = "bob";
    const h = renderHook(() => useRememberedSpan(true));
    await waitFor(() => expect(h.result.current.phase).toBe("failed"));
    expect(h.result.current.failure?.what).toBe("the signed-in person changed");
    expect(JSON.stringify(h.result.current)).not.toMatch(/bob/i);
  });
  it("T3: a choice whose write is refused 412 lands nowhere and says it was not written", async () => {
    const h = renderHook(() => useRememberedSpan(true));
    await waitFor(() => expect(h.result.current.phase).toBe("ready"));
    who = "bob"; reqs = [];
    const before = bobsRows().length;
    act(() => h.result.current.set({ span: { kind: "week" }, hidden: false } as any));
    await settle();
    expect(reqs.filter((r) => r.method === "PUT").map((r) => r.status)).toEqual([412]);
    expect(bobsRows().length).toBe(before);
    expect(h.result.current.saveNote).toMatch(/signed-in person changed/);
  });
  it("T4: the page's person changes before the queued write runs: nothing is sent", async () => {
    const h = renderHook(() => useRememberedSpan(true));
    await waitFor(() => expect(h.result.current.phase).toBe("ready"));
    reqs = [];
    act(() => h.result.current.set({ span: { kind: "week" }, hidden: false } as any));
    setPageSubject(SUBS.bob); // the shell now has bob (the run is queued behind a microtask)
    await settle();
    expect(reqs.filter((r) => r.method === "PUT")).toEqual([]);
  });
});

describe("timeline span: a write never goes out for a person other than the one who chose (the 409 re-read path)", () => {
  const choose = (h: { result: { current: { set: (r: any) => void } } }) => act(() => h.result.current.set({ span: { kind: "week" }, hidden: false } as any));
  const putsNow = () => reqs.filter((r) => r.method === "PUT");
  it("T5 (red first): the person changes DURING the 409 re-read: no retry is sent, nothing lands for the new person", async () => {
    const h = renderHook(() => useRememberedSpan(true));
    await waitFor(() => expect(h.result.current.phase).toBe("ready"));
    reqs = []; conflicts = 1;
    afterSettingsGet = () => { who = "bob"; setPageSubject(SUBS.bob); };
    choose(h);
    await settle(400);
    expect(putsNow().map((r) => r.status)).toEqual([409]); // the first write only: the retry was not sent
    expect(bobsRows().some((k) => k.endsWith("library.timeline_span"))).toBe(false);
    expect(store.has("u-alice|library.timeline_span")).toBe(false);
  });
  it("T6 (red first): the account-state epoch changes DURING the 409 re-read (another sign-in reset the page): no retry is sent", async () => {
    const h = renderHook(() => useRememberedSpan(true));
    await waitFor(() => expect(h.result.current.phase).toBe("ready"));
    reqs = []; conflicts = 1;
    afterSettingsGet = () => { resetState(); };
    choose(h);
    await settle(400);
    expect(putsNow().map((r) => r.status)).toEqual([409]);
    expect(store.has("u-alice|library.timeline_span")).toBe(false);
  });
  it("T7 (red first): every span write carries the subject captured at the click, not the live page's: a write that does go out after the person changed is refused 412", async () => {
    const h = renderHook(() => useRememberedSpan(true));
    await waitFor(() => expect(h.result.current.phase).toBe("ready"));
    reqs = []; conflicts = 1;
    // the session changes (not the page's subject yet): the retry would go out under bob's session, and must say it is for alice
    afterSettingsGet = () => { who = "bob"; };
    choose(h);
    await settle(400);
    const ps = putsNow();
    for (const p of ps) expect(p.headers[EXPECT_SUBJECT_HEADER]).toBe(A);
    // the 409 re-read GET itself names the person who chose, not an unbound read
    expect(gets().length).toBeGreaterThanOrEqual(1);
    for (const g of gets()) expect(g.headers[EXPECT_SUBJECT_HEADER]).toBe(A);
    expect(ps.filter((p) => p.status === 200)).toEqual([ps[0]].filter(() => false));
    expect(bobsRows().some((k) => k.endsWith("library.timeline_span"))).toBe(false);
    expect(h.result.current.saveNote).toMatch(/signed-in person changed/);
  });
});

describe("documents sort, podcasts tab", () => {
  it("D1 (red first): readSort and writeSort carry the subject; under bob's session both are refused 412", async () => {
    await readSort(); await writeSort("title", 0);
    expect(settings().map((r) => r.headers[EXPECT_SUBJECT_HEADER])).toEqual([A, A]);
    who = "bob"; reqs = [];
    await expect(readSort()).rejects.toMatchObject({ status: 412 });
    await expect(writeSort("folder", 0)).rejects.toMatchObject({ status: 412 });
    expect(store.get("u-bob|ui.documents_sort")).toBeUndefined();
  });
  it("P1 (red first): readTab and writeTab carry the subject; under bob's session both are refused 412", async () => {
    await readTab(); await writeTab("mine" as any, 0);
    expect(settings().map((r) => r.headers[EXPECT_SUBJECT_HEADER])).toEqual([A, A]);
    who = "bob"; reqs = [];
    await expect(readTab()).rejects.toMatchObject({ status: 412 });
    await expect(writeTab("all" as any, 0)).rejects.toMatchObject({ status: 412 });
    expect(store.get("u-bob|ui.podcasts_tab")).toBeUndefined();
  });
});

describe("insights, for-document, start data", () => {
  it("R1 (red first): each read carries the subject", async () => {
    await readSuggestionsOn(); await readSteps(); await readStartDefaults();
    expect(gets().map((g) => g.headers[EXPECT_SUBJECT_HEADER])).toEqual([A, A, A].slice(0, gets().length));
    expect(gets().length).toBeGreaterThanOrEqual(1);
    for (const g of gets()) expect(g.headers[EXPECT_SUBJECT_HEADER]).toBe(A);
  });
  it("R1b (red first): the start-data read itself (it does not share the settings read) carries the subject and is refused 412 under bob's session", async () => {
    await readStartDefaults();
    expect(gets().map((g) => g.headers[EXPECT_SUBJECT_HEADER])).toEqual([A]);
    who = "bob"; reqs = [];
    await expect(readStartDefaults()).rejects.toMatchObject({ status: 412 });
  });
  it("R2: with the session now bob's, for-document steps fall back to the default (2) and the suggestions read is refused 412 (the Insights screen test shows it is 'other'): nothing of bob's is used", async () => {
    store.set("u-bob|library.show_suggestions", { value: false, version: 1 });
    store.set("u-bob|library.how_far_out", { value: 1, version: 1 });
    who = "bob"; forgetSettingsRead();
    expect(await readSteps()).toBe(2);
    forgetSettingsRead();
    await expect(readSuggestionsOn()).rejects.toMatchObject({ status: 412 });
  });
});

describe("admin limits (settings-data.ts)", () => {
  it("L1 (red first): the four limits calls carry the subject they are given", async () => {
    await loadLimits(SUBS.alice); await loadLog(SUBS.alice); await applyPreset("g", "p", SUBS.alice); await resetGroup("g", SUBS.alice);
    expect(settings().map((r) => r.headers[EXPECT_SUBJECT_HEADER])).toEqual([A, A, A, A]);
  });
  it("L2 (red first): a limits write served under bob's session is 'other' (nothing written, no sentence), also through guardedWrite", async () => {
    who = "bob";
    const r = await applyPreset("g", "p", SUBS.alice);
    expect(r).toMatchObject({ ok: false, other: true });
    expect(await resetGroup("g", SUBS.alice)).toMatchObject({ ok: false, other: true });
    expect(LIMIT_WRITES).toEqual([]);
    const page = { turn: 0, epoch: stateEpoch(), subject: SUBS.alice as string | null };
    // whoami says alice (the guard's check), the write itself goes out as bob's
    const w = await guardedWrite(page, () => page, async () => { who = "bob"; return applyPreset("g", "p", SUBS.alice); });
    expect(w.kind).toBe("other");
  });
  it("L3: a limits read served under bob's session is refused (the screen says it could not load; nothing is shown)", async () => {
    who = "bob";
    await expect(loadLimits(SUBS.alice)).rejects.toMatchObject({ status: 412 });
    await expect(loadLog(SUBS.alice)).rejects.toMatchObject({ status: 412 });
  });
});

// One table: every settings request (GET, PUT, DELETE) each caller group makes carries the right subject while a person is signed in, and none
// carries one when nobody is. A single dropped header anywhere in a group fails its row.
type Group = { name: string; methods: string[]; run: (sub: string | undefined) => Promise<void> };
const settle2 = () => settle(400);
const GROUPS: Group[] = [
  { name: "account state", methods: ["GET", "PUT", "DELETE"], run: async () => {
    await loadAccountState(); await setStartScreenSaved("documents"); await setStartScreenSaved(null as any);
  } },
  { name: "kept queries", methods: ["GET", "PUT"], run: async () => { await loadKept(); await keepQuery("library", "general", "q"); } },
  { name: "kept queries (with the 409 re-read)", methods: ["PUT", "PUT", "GET"], run: async () => {
    await loadKept();
    reqs = []; conflicts = 1; conflictKey = "ui.kept_query.library"; // only the write's own requests count: its PUT (409), the re-read, the retry
    expect(await keepQuery("library", "general", "q2")).toBe(true);
  } },
  { name: "the look and saved themes (appearance.ts)", methods: ["GET", "PUT", "DELETE"], run: async (sub) => {
    const guard = async () => null;
    resetAppearance(); syncAppearanceSubject(sub ?? null); await loadAppearance(); await settle2();
    await chooseLook({ theme: "dark" }, guard); await saveTheme("T1", guard); await settle2();
    await applySavedTheme("T1", guard); await resetToWorkbenchDefault(guard); await settle2();
    resetAppearance();
  } },
  { name: "the look (with the 409 re-read)", methods: ["PUT", "GET"], run: async (sub) => {
    const guard = async () => null;
    resetAppearance(); syncAppearanceSubject(sub ?? null); await loadAppearance(); await settle2();
    reqs = []; conflicts = 1; conflictKey = "ui.theme";
    await chooseLook({ theme: "dark" }, guard); await settle2();
    resetAppearance();
  } },
  { name: "the Settings screen (settings-data.ts)", methods: ["GET", "PUT", "DELETE"], run: async (sub) => {
    const row = { key: "ui.start_screen", tier: "user", version: 1, value: "library" } as any;
    await loadSettings(sub ?? null); await saveSetting(row, "documents", sub ?? null); await resetSetting(row, sub ?? null);
  } },
  { name: "recently viewed prefs refresh (refreshStripPrefs)", methods: ["GET"], run: async () => { await refreshStripPrefs(); } },
  { name: "timeline span (with the 409 re-read)", methods: ["PUT", "PUT", "GET"], run: async () => {
    conflicts = 1;
    const h = renderHook(() => useRememberedSpan(true));
    await waitFor(() => expect(h.result.current.phase).toBe("ready"));
    reqs = []; conflicts = 1; // only the choice's own requests count: its write (409), the re-read, the retry
    act(() => h.result.current.set({ span: { kind: "week" }, hidden: false } as any));
    await settle2();
    h.unmount();
  } },
  { name: "documents sort", methods: ["GET", "PUT"], run: async () => { await readSort(); await writeSort("title", 0); } },
  { name: "podcasts tab", methods: ["GET", "PUT"], run: async () => { await readTab(); await writeTab("mine" as any, 0); } },
  { name: "insights", methods: ["GET"], run: async () => { await readSuggestionsOn(); } },
  { name: "for-document", methods: ["GET"], run: async () => { await readSteps(); } },
  { name: "start data", methods: ["GET"], run: async () => { await readStartDefaults(); } },
  { name: "limits", methods: ["GET", "GET", "PUT", "DELETE"], run: async (sub) => {
    await loadLimits(sub); await loadLog(sub); await applyPreset("g", "p", sub); await resetGroup("g", sub);
  } },
];
// The settings call sites in src, found by scanning the source (this file's drift guard). Every site is one of the rows above or is covered by its own
// screen's suite (the look: appearance.ts; the Settings screen: settings-data.ts's own-setting writes). A site added or removed makes the count for
// its file change and fails here until the new site is given a row (or a reason) and the number is updated.
const KNOWN_SITES: Record<string, { count: number; where: string }> = {
  "lib/appearance.ts": { count: 4, where: "table: the look and saved themes, the look (with the 409 re-read)" },
  "lib/kept-query.ts": { count: 3, where: "table: kept queries, kept queries (with the 409 re-read)" },
  "lib/settings-read.ts": { count: 2, where: "the shared read: every GET row (it takes the subject its caller passes); its 412 retry unbound is settings-subject tests" },
  "lib/state.ts": { count: 4, where: "table: account state (loadUiState, DELETE, PUT), refreshStripPrefs" },
  "lib/timeline-span.ts": { count: 3, where: "table: timeline span (with the 409 re-read)" },
  "screens/documents/docs-data.ts": { count: 2, where: "table: documents sort" },
  "screens/insights/insights-b-data.ts": { count: 1, where: "table: insights" },
  "screens/library/fordoc-data.ts": { count: 1, where: "table: for-document" },
  "screens/podcasts/podcasts-data.ts": { count: 2, where: "table: podcasts tab" },
  "screens/research-start/start-data.ts": { count: 1, where: "table: start data" },
  "screens/settings/settings-data.ts": { count: 8, where: "table: the Settings screen (GET, GET admin, PUT, DELETE), limits (GET, log GET, PUT, DELETE)" },
};
function scanSites(): Record<string, number> {
  const root = join(__dirname, "..", "src");
  const out: Record<string, number> = {};
  const walk = (d: string) => { for (const n of readdirSync(d)) {
    const f = join(d, n);
    if (statSync(f).isDirectory()) { walk(f); continue; }
    if (!/\.(ts|tsx)$/.test(n)) continue;
    const text = readFileSync(f, "utf8");
    if (!/\/workbench\/settings|readSettings\(/.test(text)) continue;
    const lines = text.split(/\r?\n/).filter((l) => !/^\s*\/\//.test(l) && !/^\s*import\b/.test(l) && !/^\s*export function readSettings\b/.test(l));
    // a site = a readSettings( call, or an api( call with a literal method on a settings url, in a file that names the settings routes
    const n2 = lines.filter((l) => /\breadSettings\(/.test(l) || (/\bapi(<.*>)?\(\s*"(GET|PUT|DELETE|POST|PATCH)"/.test(l) && /\/workbench\/settings|settingsUrl|keyUrl|LIMITS|\burl\b|\bURL\b/.test(l) && !/\(url: string/.test(l))).length;
    if (n2 > 0) out[relative(root, f).split("\\").join("/")] = n2;
  } };
  walk(root);
  return out;
}
describe("drift guard: every settings call site in src is known", () => {
  it("the scanned sites equal the known list (a new caller must be added to the table above and to KNOWN_SITES)", () => {
    const found = scanSites();
    const known = Object.fromEntries(Object.entries(KNOWN_SITES).map(([k, v]) => [k, v.count]));
    expect(found).toEqual(known);
  });
});

describe("every settings request of every caller group (table)", () => {
  for (const g of GROUPS) {
    it(`${g.name}: each request carries the signed-in person's subject`, async () => {
      reqs = [];
      await g.run(SUBS.alice);
      const rs = settings();
      for (const m of new Set(g.methods)) expect(rs.some((r) => r.method === m), `${g.name} sent no ${m}`).toBe(true);
      for (const m of ["GET", "PUT", "DELETE"]) expect(rs.filter((r) => r.method === m).length).toBeGreaterThanOrEqual(g.methods.filter((x) => x === m).length);
      for (const r of rs) expect(r.headers[EXPECT_SUBJECT_HEADER], `${g.name}: ${r.method} ${r.url}`).toBe(A);
    });
    it(`${g.name}: with nobody signed in no request carries one`, async () => {
      setPageSubject(null); who = "bob"; reqs = [];
      await g.run(undefined);
      const rs = settings();
      expect(rs.length).toBeGreaterThan(0);
      for (const r of rs) expect(r.headers[EXPECT_SUBJECT_HEADER], `${g.name}: ${r.method} ${r.url}`).toBeUndefined();
    });
  }
});

describe("nobody signed in: no header (service and unauthenticated paths are unchanged)", () => {
  it("N1: with no page subject every caller sends no header and still works", async () => {
    setPageSubject(null); who = "bob";
    await loadAccountState(); await loadKept(); await readSort(); await writeSort("title", 0); await readTab(); await writeTab("all" as any, 0);
    await readSteps(); await readStartDefaults();
    const h = renderHook(() => useRememberedSpan(true));
    await waitFor(() => expect(h.result.current.phase).toBe("ready"));
    await loadLimits(); await applyPreset("g", "p"); await resetGroup("g"); await loadLog();
    expect(settings().length).toBeGreaterThan(8);
    for (const r of settings()) expect(r.headers[EXPECT_SUBJECT_HEADER]).toBeUndefined();
    expect(settings().every((r) => r.status === 200)).toBe(true);
  });
});

describe("the shell (App.tsx) hands the page's subject to the callers", () => {
  it("A1 (red first): once whoami has answered, the boot's account-state and kept-query reads carry the subject, and the page sends ONE settings read", async () => {
    setPageSubject(null);
    window.history.pushState({}, "", "/what-moved-where");
    const load = async () => ({ loaded: true, who: { subject: SUBS.alice, name: "Alice" }, whoDone: true, defaultSubject: false });
    render(<App load={load as any} />);
    await settle(500);
    expect(gets().length).toBe(1);
    expect(gets()[0].headers[EXPECT_SUBJECT_HEADER]).toBe(A);
    // a screen opened AFTER the person is known: its own mount effect (which runs before the shell's effects) already sends the subject
    reqs = [];
    act(() => { window.history.pushState({}, "", "/documents"); window.dispatchEvent(new PopStateEvent("popstate")); });
    await settle(500);
    expect(gets().length).toBeGreaterThanOrEqual(1);
    for (const g of gets()) expect(g.headers[EXPECT_SUBJECT_HEADER]).toBe(A);
    void screen;
  });
  it("A2: while nobody is known the shell sends no settings read at all", async () => {
    setPageSubject(null);
    window.history.pushState({}, "", "/what-moved-where");
    const load = async () => ({ loaded: true, who: null, whoDone: true, defaultSubject: false });
    render(<App load={load as any} />);
    await settle(400);
    expect(gets()).toEqual([]);
  });
});
