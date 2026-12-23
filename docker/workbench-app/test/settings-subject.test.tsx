// rwr-settings-subject: the settings reads and writes of the look (lib/appearance.ts) and of the Settings screen (settings-data.ts) carry the
// page's subject (x-ob-expect-subject = the whoami subject_sub, percent-encoded); the server refuses with 412 subject_changed when the session
// is someone else's, before it reads or writes anything. The app treats that refusal as "other": nothing of the answer is merged or shown, the
// page is told once (onStale), and nothing is written to anybody. This closes the window no whoami check can: whoami says alice, the request
// itself goes out with bob's session (rwr-appearance-guard-r3 tester X1; review 1 F-A for the writes).
// The back end is e2e/appearance-fake.mjs (the vitest suite and the e2e stub share it), which ports the server's check; the session person is
// `who` at the moment a request arrives; whoami may answer a scripted sequence instead (the X1 shape: alice, the read served as bob, alice).
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, act, within } from "@testing-library/react";
import { Appearance } from "../src/screens/settings/Appearance";
import { Settings } from "../src/screens/settings/Settings";
import { setFetcher, clearRequestLog, EXPECT_SUBJECT_HEADER } from "../src/lib/api";
import { resetState, stateEpoch } from "../src/lib/state";
import { readSettings, forgetSettingsRead } from "../src/lib/settings-read";
import { resetAppearance, syncAppearanceSubject, getAppearance, loadAppearance, APPEARANCE_OTHER_PERSON } from "../src/lib/appearance";
import { type Setting, guardedWrite, saveSetting, loadSettings } from "../src/screens/settings/settings-data";
import { Notifications } from "../src/screens/settings/Notifications";
import { createFake, type Fake } from "../e2e/appearance-fake.mjs";

const SUBS = { alice: "u-alice", bob: "u-bob" } as const;
type Person = keyof typeof SUBS;
const ALICE_THEME = { name: "Work", theme: "dark", accent: "rose", density: "compact", text_size: "18" };
const BOB_THEME = { name: "BobsSecretTheme", theme: "light", accent: "amber", density: "compact", text_size: "13" };

let FAKE: Fake;
let who: Person; // the session's person when a request arrives
let whoamiSeq: Person[] | null = null; // whoami answers these first, whatever the session is
type Req = { method: string; url: string; headers: Record<string, string>; status: number };
let reqs: Req[] = [];
let stale = 0;

async function fetchFake(url: any, init?: any): Promise<Response> {
  const method = (init?.method ?? "GET").toUpperCase();
  const headers: Record<string, string> = { ...(init?.headers ?? {}) };
  const [path] = String(url).split("?");
  const j = (status: number, b: unknown) => { reqs.push({ method, url: String(url), headers, status }); return new Response(JSON.stringify(b), { status }); };
  if (path === "/workbench/workspace/whoami") {
    const p = whoamiSeq && whoamiSeq.length ? whoamiSeq.shift()! : who;
    return j(200, { subject_sub: SUBS[p], actor_sub: SUBS[p], name: p });
  }
  if (path === "/workbench/auth/me") return j(200, { mode: "forward-auth", signed_in: true, kind: "user", subject_sub: SUBS[who], name: who });
  if (path.startsWith("/workbench/settings")) {
    const r = FAKE.handle({ method, url: String(url), sub: SUBS[who], body: init?.body ? JSON.parse(String(init.body)) : undefined, expect: headers[EXPECT_SUBJECT_HEADER] });
    if (r) return j(r.status, r.body);
  }
  return j(404, {});
}

const settle = (ms = 300) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const writes = () => reqs.filter((r) => r.method !== "GET");
const settingsReqs = () => reqs.filter((r) => r.url.startsWith("/workbench/settings"));
const page = () => ({ turn: 0, epoch: stateEpoch(), subject: SUBS.alice as string | null });
const names = () => getAppearance().saved.map((t) => t.name);
const bobsOwn = () => FAKE.store.get("u-bob|ui.theme");

async function mountAppearance() {
  who = "alice";
  FAKE.plant("u-alice", "ui.saved_themes", [ALICE_THEME]);
  FAKE.plant("u-bob", "ui.saved_themes", [BOB_THEME]);
  FAKE.plant("u-bob", "ui.theme", "light");
  syncAppearanceSubject(SUBS.alice);
  await waitFor(() => expect(getAppearance().status).toBe("ready"));
  const rows = FAKE.handle({ method: "GET", url: "/workbench/settings", sub: SUBS.alice })!.body.settings as Setting[];
  render(<Appearance rows={rows} onRow={() => {}} who={page} onStale={() => { stale++; }} />);
  await screen.findByTestId("appearance");
  reqs = []; clearRequestLog(); stale = 0;
}

beforeEach(() => {
  cleanup(); clearRequestLog(); resetState(); resetAppearance();
  FAKE = createFake(); who = "alice"; whoamiSeq = null; reqs = []; stale = 0;
  window.localStorage.clear(); window.sessionStorage.clear(); window.history.pushState({}, "", "/");
  setFetcher(fetchFake);
});
afterEach(() => { cleanup(); });

describe("the look (lib/appearance.ts): a read or a write answered subject_changed is 'other'", () => {
  it("X1 (red first): whoami says bob at the click, then alice, the re-read is served under bob's session, whoami alice: nothing of bob's is merged, onStale once", async () => {
    await mountAppearance();
    who = "bob";
    whoamiSeq = ["bob", "alice", "alice"];
    fireEvent.click(screen.getByRole("radio", { name: "Light" }));
    await settle(500); // (no waitFor here: a waitFor that times out on base hangs the worker while it prints the DOM)
    await settle(400);
    expect(names()).not.toContain("BobsSecretTheme");
    expect(document.body.textContent).not.toContain("BobsSecretTheme");
    expect(stale).toBe(1);
    expect(writes()).toEqual([]);
    // the re-read went out FOR alice and was refused; nothing else was asked of the settings
    const gets = settingsReqs().filter((r) => r.method === "GET");
    expect(gets.length).toBeGreaterThan(0);
    for (const g of gets) expect(g.headers[EXPECT_SUBJECT_HEADER]).toBe(encodeURIComponent(SUBS.alice));
    expect(gets.some((g) => g.status === 412)).toBe(true);
    // V12 landing fix (rwr-appear-other-heals): a refused read is "other" = failed with the fixed sentence and a bound retry, never a silent idle
    expect(getAppearance().error).toBe(APPEARANCE_OTHER_PERSON);
    expect(getAppearance().status).toBe("failed");
  });

  it("W1 (red first): whoami says alice, the PUT goes out with bob's session: nothing lands in bob's account, the pick is dropped, onStale once", async () => {
    await mountAppearance();
    who = "bob"; whoamiSeq = ["alice"]; // the guard's whoami says alice; the request itself is bob's
    const bobBefore = structuredClone(bobsOwn());
    fireEvent.click(screen.getByRole("radio", { name: "Dark" }));
    await settle(500); // (no waitFor here: a waitFor that times out on base hangs the worker while it prints the DOM)
    await settle(400);
    expect(bobsOwn()).toEqual(bobBefore); // review 1 F-A: alice's choice never lands in bob's account
    expect(writes().map((w) => [w.method, w.status, w.headers[EXPECT_SUBJECT_HEADER]])).toEqual([["PUT", 412, encodeURIComponent(SUBS.alice)]]);
    expect(stale).toBe(1);
    expect(document.body.textContent).not.toContain("BobsSecretTheme");
    expect(getAppearance().error).toBe(APPEARANCE_OTHER_PERSON); // the re-read for alice is refused too: failed, the fixed sentence, a bound retry
    expect(getAppearance().status).toBe("failed");
    expect(document.body.textContent).not.toMatch(/Not saved/);
  });

  it("W2: Save a theme under the same window: no saved-themes write lands for bob, onStale once, no sentence", async () => {
    await mountAppearance();
    who = "bob"; whoamiSeq = ["alice"];
    fireEvent.change(screen.getByLabelText(/name/i), { target: { value: "Mine" } });
    fireEvent.click(screen.getByRole("button", { name: /^Save/ }));
    await settle(500); // (no waitFor here: a waitFor that times out on base hangs the worker while it prints the DOM)
    await settle(400);
    expect(FAKE.store.get("u-bob|ui.saved_themes")?.value).toEqual([BOB_THEME]);
    expect(FAKE.store.get("u-alice|ui.saved_themes")?.value).toEqual([ALICE_THEME]);
    expect(stale).toBe(1);
    expect(document.body.textContent).not.toContain("BobsSecretTheme");
  });

  it("W3: Workbench default under the same window (alice has a stored theme): no DELETE lands for bob, his theme stays, onStale once", async () => {
    FAKE.plant("u-alice", "ui.theme", "dark");
    await mountAppearance();
    who = "bob"; whoamiSeq = ["alice", "alice"];
    fireEvent.click(screen.getByRole("button", { name: "Workbench default" }));
    await settle(500); // (no waitFor here: a waitFor that times out on base hangs the worker while it prints the DOM)
    await settle(400);
    expect(bobsOwn()?.value).toBe("light");
    expect(FAKE.tomb.has("u-bob|ui.theme")).toBe(false);
    expect(writes().every((w) => w.status === 412)).toBe(true);
    expect(stale).toBe(1);
  });

  it("A1: Apply, whoami alice before and after, the pre-read served under bob's session: nothing applied, no write, bob's names never shown, onStale once", async () => {
    await mountAppearance();
    who = "bob"; whoamiSeq = ["alice", "alice", "alice"];
    fireEvent.click(screen.getByRole("button", { name: "Apply Work" }));
    await settle(500); // (no waitFor here: a waitFor that times out on base hangs the worker while it prints the DOM)
    await settle(400);
    expect(writes()).toEqual([]);
    expect(names()).not.toContain("BobsSecretTheme");
    expect(document.body.textContent).not.toContain("BobsSecretTheme");
    expect(stale).toBe(1);
  });

  it("S1: the shell's own load for alice while the session is already bob's: nothing of bob's is merged; it says the fixed other-person sentence and retries (failed, never a silent idle)", async () => {
    FAKE.plant("u-bob", "ui.saved_themes", [BOB_THEME]);
    who = "bob";
    syncAppearanceSubject(SUBS.alice);
    await settle(200);
    expect(names()).not.toContain("BobsSecretTheme");
    expect(getAppearance().status).toBe("failed");
    expect(getAppearance().error).toBe(APPEARANCE_OTHER_PERSON); // fixed sentence (rwr-appear-other-heals), not the server's words
    // and the same person loads as before
    who = "alice"; FAKE.plant("u-alice", "ui.saved_themes", [ALICE_THEME]);
    await act(async () => { await loadAppearance(); });
    expect(names()).toEqual(["Work"]);
  });

  it("the same person, no switch: a pick saves once under alice, carrying only her subject id", async () => {
    await mountAppearance();
    fireEvent.click(screen.getByRole("radio", { name: "Dark" }));
    await waitFor(() => expect(writes().length).toBeGreaterThan(0)); // rw-app-gate-under-load: the thing happened (an event), then the wait proves nothing more follows
    await settle(300);
    expect(writes().map((w) => [w.method, w.status])).toEqual([["PUT", 200]]);
    expect(FAKE.store.get("u-alice|ui.theme")?.value).toBe("dark");
    expect(stale).toBe(0);
  });
});

describe("the header carries the opaque subject id only, and only the settings callers send it", () => {
  it("every settings request of the look carries exactly encodeURIComponent(subject); no other header is added; the URL and body never carry it", async () => {
    await mountAppearance();
    fireEvent.click(screen.getByRole("radio", { name: "Dark" }));
    await waitFor(() => expect(settingsReqs().some((r) => r.method !== "GET")).toBe(true)); // rw-app-gate-under-load: the thing happened (an event), then the wait proves nothing more follows
    await settle(300);
    for (const r of settingsReqs()) {
      expect(r.headers[EXPECT_SUBJECT_HEADER]).toBe("u-alice");
      expect(Object.keys(r.headers).filter((h) => h !== EXPECT_SUBJECT_HEADER && h !== "content-type")).toEqual([]);
      expect(r.url).not.toContain("u-alice");
    }
  });
  it("a subject with characters a header cannot hold is percent-encoded and still matches the server's", async () => {
    const odd = "ak:ümlaut user/1";
    let seen = "";
    setFetcher(async (_u, i) => { seen = (i?.headers as Record<string, string>)[EXPECT_SUBJECT_HEADER]; return new Response(JSON.stringify({ settings: [] }), { status: 200 }); });
    await readSettings(odd);
    expect(seen).toBe(encodeURIComponent(odd));
    expect(decodeURIComponent(seen)).toBe(odd);
  });
  it("an unbound read (the account state, the other screens) sends no header, as before, and is never handed to a bound caller", async () => {
    const sent: Record<string, string>[] = [];
    let release: () => void = () => {};
    const held = new Promise<void>((r) => { release = r; });
    setFetcher(async (_u, i) => { sent.push({ ...(i?.headers as Record<string, string>) }); await held; return new Response(JSON.stringify({ settings: [] }), { status: 200 }); });
    forgetSettingsRead();
    const a = readSettings(); const b = readSettings(); // shared, unbound
    const c = readSettings("u-alice"); const d = readSettings("u-alice"); // a bound caller never takes the unbound read: its own, shared between the two
    expect(sent.length).toBe(2);
    expect(sent[0][EXPECT_SUBJECT_HEADER]).toBeUndefined();
    expect(sent[1][EXPECT_SUBJECT_HEADER]).toBe("u-alice");
    release();
    await Promise.all([a, b, c, d]);
  });
  it("an unbound caller rides a bound read in flight (the boot sends one read); if that read is refused as subject_changed it asks again unbound and gets what an unbound read answers", async () => {
    const sent: (string | undefined)[] = [];
    setFetcher(async (_u, i) => {
      const h = (i?.headers as Record<string, string>)[EXPECT_SUBJECT_HEADER];
      sent.push(h);
      return h === undefined ? new Response(JSON.stringify({ settings: [{ key: "k", value: "unbound" }] }), { status: 200 })
        : new Response(JSON.stringify({ error: "x", code: "subject_changed" }), { status: 412 });
    });
    forgetSettingsRead();
    const bound = readSettings("u-alice");
    const rider = readSettings();
    await expect(bound).rejects.toMatchObject({ status: 412 });
    await expect(rider).resolves.toEqual({ settings: [{ key: "k", value: "unbound" }] });
    expect(sent).toEqual(["u-alice", undefined]);
  });
});

describe("the Settings screen (settings-data.ts): load, save and reset carry the subject; subject_changed is 'other'", () => {
  const field = () => screen.getByTestId("setting-refinery.brainstorm");
  async function openRefinery() {
    who = "alice";
    render(<Settings subject={SUBS.alice} whoAnswered />);
    await screen.findByTestId("spanel");
    fireEvent.click(await screen.findByRole("button", { name: "Research defaults" }));
    await waitFor(() => field());
    reqs = [];
  }

  it("L1 (red first): the screen's read for alice under bob's session shows nothing of bob's and fails with a sentence that names nobody", async () => {
    FAKE.plant("u-bob", "refinery.brainstorm", false);
    who = "bob"; whoamiSeq = ["alice", "alice", "alice", "alice"];
    render(<Settings subject={SUBS.alice} whoAnswered />);
    await settle(600);
    expect(screen.queryByTestId("settings-failed")).not.toBeNull();
    expect(document.body.textContent).not.toMatch(/u-bob|bob/i);
    const gets = settingsReqs().filter((r) => r.method === "GET" && r.url === "/workbench/settings");
    expect(gets.length).toBeGreaterThan(0);
    for (const g of gets) expect([g.headers[EXPECT_SUBJECT_HEADER], g.status]).toEqual(["u-alice", 412]);
  });

  it("F1 (red first): whoami says alice, the save goes out with bob's session: nothing lands for bob, the page reads again (onStale), no 'Saved'", async () => {
    await openRefinery();
    who = "bob"; whoamiSeq = ["alice"];
    fireEvent.click(within(field()).getByTestId("control"));
    await settle(400);
    expect(FAKE.store.has("u-bob|refinery.brainstorm")).toBe(false);
    expect(writes().map((w) => [w.method, w.status, w.headers[EXPECT_SUBJECT_HEADER]])).toEqual([["PUT", 412, "u-alice"]]);
    expect(document.body.textContent).not.toMatch(/Saved(?! themes)/);
    expect(document.body.textContent).not.toMatch(/Not saved/);
    // onStale = the screen read again for alice (refused again while bob holds the session: nothing of his is shown)
    expect(settingsReqs().filter((r) => r.method === "GET" && r.url === "/workbench/settings").length).toBeGreaterThan(0);
  });

  it("F2: the same person saves as before, with her subject on the PUT", async () => {
    await openRefinery();
    fireEvent.click(within(field()).getByTestId("control"));
    await waitFor(() => expect(writes().length).toBeGreaterThan(0)); // rw-app-gate-under-load: the thing happened (an event), then the wait proves nothing more follows
    await settle(300);
    expect(writes().map((w) => [w.method, w.status, w.headers[EXPECT_SUBJECT_HEADER]])).toEqual([["PUT", 200, "u-alice"]]);
    expect(FAKE.store.get("u-alice|refinery.brainstorm")?.value).toBe(false);
  });
});

describe("the guard and the screens that sit on it (rwr-settings-subject fix round 1: tester mutants C4 and C10)", () => {
  const NOTIFY_ROW = { key: "notify.digest", tier: "user", type: "boolean", section: "ui", label: "Digest ready", default: true, is_default: true, editable: true, version: 0 } as unknown as Setting;

  it("C4: guardedWrite answers 'other' (not 'ran') for a write the server refused as subject_changed", async () => {
    who = "bob"; whoamiSeq = ["alice"]; // whoami says alice; the PUT itself goes out under bob's session and is refused 412
    const w = page();
    const g = await guardedWrite(w, page, () => saveSetting(NOTIFY_ROW, false, SUBS.alice));
    expect(reqs.filter((r) => r.method === "PUT").map((r) => r.status)).toEqual([412]);
    expect(g.kind).toBe("other");
  });

  it("C4 (screen): a Notifications toggle refused subject_changed shows no 'Not saved:' sentence and tells the page once (onStale)", async () => {
    who = "alice";
    render(<Notifications rows={[NOTIFY_ROW]} onRow={() => {}} onStale={() => { stale++; }} who={page} />);
    who = "bob"; whoamiSeq = ["alice"];
    fireEvent.click(screen.getByTestId("control"));
    await waitFor(() => expect(reqs.some((r) => r.method === "PUT")).toBe(true)); // rw-app-gate-under-load: the thing happened (an event), then the wait proves nothing more follows
    await settle(400);
    expect(reqs.filter((r) => r.method === "PUT").map((r) => r.status)).toEqual([412]);
    expect(document.body.textContent).not.toMatch(/Not saved/);
    expect(screen.queryByTestId("error-notify.digest")).toBeNull();
    expect(stale).toBe(1);
  });

  it("C10: the Settings load sends the page's subject on the admin read too (a session that changed between the two reads is refused, nothing merged)", async () => {
    // the user read answers as an admin's (200); the session is bob's by the time the admin read goes out
    setFetcher(async (url: any, init?: any) => {
      const path = String(url).split("?")[0];
      if (path === "/workbench/settings") { reqs.push({ method: "GET", url: String(url), headers: { ...(init?.headers ?? {}) }, status: 200 }); who = "bob"; return new Response(JSON.stringify({ admin: true, settings: [] }), { status: 200 }); }
      return fetchFake(url, init);
    });
    who = "alice";
    let err: unknown = null;
    try { await loadSettings(SUBS.alice); } catch (e) { err = e; }
    const admin = reqs.filter((r) => r.url === "/workbench/settings/admin");
    expect(admin.length).toBe(1);
    expect(admin[0].headers[EXPECT_SUBJECT_HEADER]).toBe(encodeURIComponent(SUBS.alice));
    expect(admin[0].status).toBe(412);
    expect(err).not.toBeNull(); // refused: nothing of the other session's shared tier comes back
  });
});
