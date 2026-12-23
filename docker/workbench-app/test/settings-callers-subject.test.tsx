// rwr-callers-subject: every settings caller outside the look and the Settings screen sends the page's subject (x-ob-expect-subject) once the
// shell knows who is signed in, and treats the server's 412 subject_changed as "other": nothing of the answer is merged or shown, nothing is
// written, no sentence names anybody. The back end is a small stand-in that ports the server's router-wide check (appearance-fake's
// expectedSubject, pinned to routes.ts by settings-subject-drift.test.ts): the session person is `who` when a request arrives.
// Groups: account state (lib/state.ts) | kept queries | timeline span | documents sort | podcasts tab | insights, for-document, start data |
// admin limits | callers with nobody signed in send no header.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { renderHook, waitFor, act, cleanup } from "@testing-library/react";
import { api, apiForm, putBytes, raw, blob, apiStream, isSettingsPath, setFetcher, clearRequestLog, EXPECT_SUBJECT_HEADER } from "../src/lib/api";
import { setPageSubject } from "../src/lib/page-subject";
import { forgetSettingsRead, readSettings } from "../src/lib/settings-read";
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
    if (method === "PUT" && typeof init?.body !== "string") return j(400, { error: "not json" }); // putBytes: the request is recorded, the fake takes no bytes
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
    await waitFor(() => expect(putsNow().length).toBeGreaterThan(0)); // rw-app-gate-under-load: the thing happened (an event), then the wait proves nothing more follows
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
    await waitFor(() => expect(putsNow().length).toBeGreaterThan(0)); // rw-app-gate-under-load: the thing happened (an event), then the wait proves nothing more follows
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
    await waitFor(() => expect(putsNow().length).toBeGreaterThan(0)); // rw-app-gate-under-load: the thing happened (an event), then the wait proves nothing more follows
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
// The class is closed at the choke point, lib/api.ts: every request under /workbench/settings carries the subject by itself (an explicit string wins,
// else the page's subject, none when nobody is signed in), so a new caller has nothing to remember. These tests are the new-caller shapes a source scan
// cannot see; the table below still proves each existing caller names the RIGHT subject.
const SRC = join(__dirname, "..", "src");
const srcFiles = (d = SRC): string[] => readdirSync(d).flatMap((n) => {
  const f = join(d, n);
  return statSync(f).isDirectory() ? srcFiles(f) : /\.(ts|tsx|js|mjs)$/.test(n) ? [f] : [];
});
// The network is reachable ONLY through lib/api.ts: no other src file may contain these identifiers in any form (a comment too, so the words stay out
// of the code), nor a computed lookup on the global object, an alias of it or a destructuring from it (which could rebuild one), nor an Image, eval or the
// Function constructor. Operator decision 2026-12-19 (the bar for this scan): it must catch accidental and lightly varied network calls (aliases, computed
// names, other request APIs, allow-list abuse). Deliberately obfuscated tricks (Reflect.get with built names, Blob Workers, string setTimeout, descriptor
// lookups, document.defaultView) are out of scope and are code review's job; a bypass of that obfuscated kind is not a FAIL.
export const bannedNetwork = (text: string): string[] => [
  ...["fetch", "XMLHttpRequest", "sendBeacon", "EventSource", "WebSocket"].filter((t) => text.split(/[^A-Za-z0-9_$]+/).includes(t)),
  ...(/\bnew\s+(?:Request|Image)\b/.test(text) ? ["new Request/Image"] : []),
  ...(/\b(?:window|self|globalThis|top|parent)\s*\[/.test(text) ? ["computed global lookup"] : []),
  ...(/[=(,:{]\s*(?:window|globalThis|self)\b(?!\s*\??\.)/.test(text) ? ["alias of / destructuring from the global object"] : []),
  ...(/\beval\b|\bFunction\s*\(/.test(text) ? ["eval/Function"] : []),
];
// Exceptions are allowed by EXACT LINE (trimmed), never by file: any other line of these files is scanned. file under src -> { line -> why }
const NETWORK_ALLOWED_LINES: Record<string, Record<string, string>> = {
  "lib/grammar.ts": {
    "//                                       record, held in the file so opening needs no fetch; the": "a comment in a byte-identical twin of the server's documents grammar (grammar-twin test); the server file is out of scope",
  },
  "screens/imports/imports-data.ts": {
    '"the research service is not answering": "server", "the research service could not fetch it": "server", "it could not be held in the refinery": "server",': "the server's own sentence is a map key in a string, not a call",
  },
  "screens/library/fordoc-model.ts": {
    "const seg = (globalThis as { Intl?: { Segmenter?: new (l?: string, o?: object) => { segment(x: string): Iterable<{ segment: string }> } } }).Intl?.Segmenter;": "reads the Intl.Segmenter feature, not a network API",
  },
};
// what a file hits once its exactly-allowed lines are set aside (every other line is scanned, file-level, whatever the line shape)
export const scanNetwork = (rel: string, text: string): string[] => {
  const allowed = NETWORK_ALLOWED_LINES[rel] ?? {};
  return bannedNetwork(text.split(/\r?\n/).filter((l) => !(l.trim() in allowed)).join("\n"));
};
describe("the choke point (lib/api.ts): every /workbench/settings request carries the subject by itself", () => {
  it("C1 (red first): a new caller that passes NO subject sends the page's subject (PUT, GET, DELETE; a query string too)", async () => {
    await api("PUT", "/workbench/settings/x", { value: 1, version: 0 });
    await api("DELETE", "/workbench/settings/x?version=1");
    await api("GET", "/workbench/settings");
    await api("GET", "/workbench/settings/admin/limits/log?limit=30");
    const rs = settings();
    expect(rs.length).toBe(4);
    for (const r of rs) expect(r.headers[EXPECT_SUBJECT_HEADER], `${r.method} ${r.url}`).toBe(A);
  });
  it("C2: with nobody signed in (page subject null) it sends none; a non-settings path never carries one", async () => {
    setPageSubject(null);
    await api("PUT", "/workbench/settings/x", { value: 1, version: 0 });
    for (const r of settings()) expect(r.headers[EXPECT_SUBJECT_HEADER]).toBeUndefined();
    setPageSubject(SUBS.alice); reqs = [];
    await api("GET", "/workbench/workspace/whoami");
    await api("GET", "/workbench/settingsx").catch(() => null); // 404 from the fake: only its header matters
    expect(reqs.length).toBe(2);
    for (const r of reqs) expect(r.headers[EXPECT_SUBJECT_HEADER]).toBeUndefined();
  });
  it("C3 (red first): an explicit subject beats the page's (a captured subject must win); an explicit null falls back to the page's", async () => {
    await api("PUT", "/workbench/settings/x", { value: 1, version: 0 }, { expectSubject: SUBS.bob }).catch(() => null); // the fake refuses it 412 (the session is alice): only the header matters
    await api("PUT", "/workbench/settings/x", { value: 1, version: 0 }, { expectSubject: null });
    expect(settings().map((r) => r.headers[EXPECT_SUBJECT_HEADER])).toEqual([encodeURIComponent(SUBS.bob), A]);
  });
  it("C4 (red first): the four probe shapes (multi-line api(, a method in a variable, readSettings aliased, a base + path url) all send the header", async () => {
    const rs = readSettings; // `import { readSettings as rs }` then rs()
    forgetSettingsRead();
    await rs();
    const method = "PUT";
    const base = "/workbench/settings/";
    await api(
      "PUT",
      base + "probe",
      { value: 1, version: 0 },
    );
    await api(method, `${base}probe2`, { value: 1, version: 0 });
    const get = "GET";
    await api(get, base.slice(0, -1));
    expect(settings().length).toBe(4);
    for (const r of settings()) expect(r.headers[EXPECT_SUBJECT_HEADER], `${r.method} ${r.url}`).toBe(A);
  });
  it("C5: no src file outside lib/api.ts holds a network identifier in any form (exact-line allow-list only); the matcher sees the tester's shapes and the lightly varied forms; an allow-listed file does not hide a new call", () => {
    const rel = (f: string) => relative(SRC, f).split("\\").join("/");
    const bad = srcFiles().filter((f) => !f.endsWith(join("lib", "api.ts"))).map((f) => [rel(f), scanNetwork(rel(f), readFileSync(f, "utf8"))] as const).filter(([, hits]) => hits.length > 0);
    expect(bad).toEqual([]);
    // every allowed line still exists exactly once in its file (an allowance that no longer applies is removed)
    for (const [f, lines] of Object.entries(NETWORK_ALLOWED_LINES)) {
      const have = readFileSync(join(SRC, f), "utf8").split(/\r?\n/).map((l) => l.trim());
      for (const l of Object.keys(lines)) { expect(have.filter((x) => x === l).length, `${f}: ${l.slice(0, 50)}`).toBe(1); expect(bannedNetwork(l).length, `${f}: ${l.slice(0, 50)}`).toBeGreaterThan(0); }
    }
    // allow-list abuse: appending a call to an allow-listed file, or putting one on a different line, is still caught
    for (const [f] of Object.entries(NETWORK_ALLOWED_LINES)) {
      const t = readFileSync(join(SRC, f), "utf8");
      expect(scanNetwork(f, t), f).toEqual([]);
      expect(scanNetwork(f, t + '\nfetch("/workbench/settings/x");\n').length, f).toBeGreaterThan(0);
      expect(scanNetwork(f, t + "\nconst x = new Image(); x.src = \"/workbench/settings\";\n").length, f).toBeGreaterThan(0);
    }
    const shapes = [
      'fetch("/workbench/settings")', 'const f = fetch; f("/workbench/settings/x")', 'globalThis["fetch"]("/workbench/settings")', "const x = new XMLHttpRequest()",
      'navigator.sendBeacon("/workbench/settings", "")', 'new EventSource("/workbench/settings")', 'fetch(new Request("/workbench/settings"))',
      'window["fet"+"ch"]("/workbench/settings")', "new WebSocket(u)", "eval(code)",
      'const w = window; w[k]("/workbench/settings")', "const { [k]: f } = globalThis;", "const { a } = window;", "const g = self;", "foo(globalThis)", 'const i = new Image(); i.src = "/workbench/settings/x";',
    ];
    for (const sh of shapes) expect(bannedNetwork(sh).length, sh).toBeGreaterThan(0);
    for (const ok of ["const fetcher = 1", "refetch(x)", 'api("GET", url)', "window.location.search", "typeof window === \"undefined\"", "const s = window.localStorage.getItem(K)"]) expect(bannedNetwork(ok), ok).toEqual([]);
  });
  it("C6 (red first): a path the server routes to settings is judged DECODED: %73ettings, an encoded or doubled slash, //, double encoding all carry the header (or are refused before leaving)", async () => {
    const paths = ["/workbench/%73ettings", "/workbench/%2573ettings", "/workbench/settings%2Fx", "/workbench//settings", "/workbench/settings//x", "/workbench/%73ettings/%78",
      "/workbench/settings%252Fx", "/workbench/%53ettings".replace("%53", "%73") + "?a=1"];
    let sent = 0;
    for (const u of paths) {
      reqs = [];
      try { await api("GET", u); } catch { /* refused or 404 from the fake: only what left the page matters */ }
      for (const r of reqs.filter((q) => q.url.startsWith("/workbench/") && !q.url.includes("whoami"))) { sent++; expect(r.headers[EXPECT_SUBJECT_HEADER], u).toBe(A); }
    }
    expect(sent).toBeGreaterThan(0);
    reqs = [];
    await api("GET", "/workbench/%73ettings").catch(() => null); // the fake only routes the literal path; the header is what is asserted
    expect(reqs.length).toBe(1);
    expect(reqs[0].headers[EXPECT_SUBJECT_HEADER]).toBe(A);
  });
  it("C6b (red first): isSettingsPath judges the decoded, slash-collapsed path (the guard refuses some of these before they leave; the check must not depend on that)", () => {
    for (const u of ["/workbench/settings", "/workbench/settings/x?v=1", "/workbench//settings", "/workbench/%73ettings", "/workbench/%2573ettings", "/workbench/%2Fsettings", "/workbench/%2f%2fsettings/x", "/workbench/settings%2Fadmin"])
      expect(isSettingsPath(u), u).toBe(true);
    for (const u of ["/workbench/settingsx", "/workbench/workspace/whoami", "/workbench/x/settings", "/workbench/%73ettingsx"]) expect(isSettingsPath(u), u).toBe(false);
  });
  it("C8 (red first): every api.ts helper sends the subject on a settings path: apiForm, putBytes, raw, blob, apiStream (and api)", async () => {
    await apiForm("/workbench/settings/x", new FormData()).catch(() => null); // the fake answers 404: the request is what counts
    await putBytes("/workbench/settings/x", new Blob(["a"])).catch(() => null);
    await raw("/workbench/settings");
    await blob("GET", "/workbench/settings").catch(() => null); // the fake answers JSON; the request is what counts
    await blob("POST", "/workbench/settings/x").catch(() => null);
    await apiStream("/workbench/settings", () => undefined, new AbortController().signal);
    const rs = settings();
    expect(rs.map((r) => r.method)).toEqual(["POST", "PUT", "GET", "GET", "POST", "GET"]);
    for (const r of rs) expect(r.headers[EXPECT_SUBJECT_HEADER], `${r.method} ${r.url}`).toBe(A);
    reqs = []; setPageSubject(null);
    await raw("/workbench/settings"); await putBytes("/workbench/settings/x", new Blob(["a"])).catch(() => null);
    for (const r of settings()) expect(r.headers[EXPECT_SUBJECT_HEADER]).toBeUndefined();
    setPageSubject(SUBS.alice); reqs = [];
    await raw("/workbench/workspace/whoami");
    for (const r of reqs) expect(r.headers[EXPECT_SUBJECT_HEADER]).toBeUndefined();
  });
  it("C9 (red first): a bare % ends the decoding and what is left is judged (the %25 a caller sends for a literal %): settings/a%25 is settings and carries the header", async () => {
    expect(isSettingsPath("/workbench/settings/a%25")).toBe(true);
    expect(isSettingsPath("/workbench/settings/100%")).toBe(true); // a lone % cannot be decoded at all: still settings
    expect(isSettingsPath("/workbench/other/a%25")).toBe(false);
    await api("PUT", "/workbench/settings/a%25", { value: 1, version: 0 });
    expect(settings().map((r) => r.headers[EXPECT_SUBJECT_HEADER])).toEqual([A]);
  });
  it("C7 (red first): an explicit empty string is 'not given' like null: it falls back to the page's subject", async () => {
    await api("PUT", "/workbench/settings/x", { value: 1, version: 0 }, { expectSubject: "" });
    expect(settings().map((r) => r.headers[EXPECT_SUBJECT_HEADER])).toEqual([A]);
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
    await waitFor(() => expect(gets().length).toBeGreaterThan(0)); // rw-app-gate-under-load: the thing happened (an event), then the wait proves nothing more follows
    await settle(500);
    expect(gets().length).toBe(1);
    expect(gets()[0].headers[EXPECT_SUBJECT_HEADER]).toBe(A);
    // a screen opened AFTER the person is known: its own mount effect (which runs before the shell's effects) already sends the subject
    reqs = [];
    act(() => { window.history.pushState({}, "", "/documents"); window.dispatchEvent(new PopStateEvent("popstate")); });
    await waitFor(() => expect(gets().length).toBeGreaterThan(0)); // rw-app-gate-under-load: the thing happened (an event), then the wait proves nothing more follows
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
