// Settings > Library "Show suggestions" (rwr-suggest-key, slot 815): library.show_suggestions, a boolean kept on the server (default true).
// The back end is the shared fake of the real routes (e2e/library-fake.mjs: settingProblem mirrors setting_problem's boolean branch, the listing mirrors
// keyOut with the migration's own words) and the Insights fake, so the switch, what it writes and what Insights then shows are one chain.
//   - the switch: its words and help, on by default, a flip writes the key once at the version read, a reload shows the same, nothing in the browser
//   - Insights: with the key false neither suggestion card is drawn or read; true or unset, both are
//   - two people: alice's choice is not bob's, and alice's version reaches no answer given to bob
//   - the person guard: a write is judged for the person who clicked (state epoch AND subject), before it is sent and before each thing it changes
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createRoot } from "react-dom/client";
import { useLayoutEffect } from "react";
import { render, screen, fireEvent, cleanup, waitFor, within, act } from "@testing-library/react";
import { Settings } from "../src/screens/settings/Settings";
import { Insights } from "../src/screens/insights/Insights";
import { setFetcher, requestLog, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { createInsightsFake } from "../e2e/insights-fake.mjs";
import { createFake, PEOPLE } from "../e2e/docs-fake.mjs";
import { createLibraryFake, SRC, SUGGEST_KEY } from "../e2e/library-fake.mjs";
import { createSavedFake } from "../e2e/saved-fake.mjs";
import { SUGGESTIONS_KEY } from "../src/screens/insights/insights-b-data";

type Person = "alice" | "bob";
const SUB = (p: Person) => PEOPLE[p].sub;
const ins = createInsightsFake();
const docs = createFake();
const lib = createLibraryFake({ docs });
const saved = createSavedFake();
let who: Person;
let hold: { frag: string; method: string; gate: Promise<void>; release: () => void } | null = null; // answers a matching request only once released
let failPath: { frag: string; method: string; count: number; status?: number; text?: string } | null = null;
let answered: { who: Person; url: string; body: any }[] = []; // every answer given, by the person it was given to
let sent: { who: Person; method: string; url: string; body: any }[] = []; // every write the page sent, by the person the server saw

const fetchBase = async (url: any, init?: any): Promise<Response> => {
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const j = (status: number, b: unknown) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
    const p = url.split("?")[0];
    const me = PEOPLE[who];
    const asked = who; // the person the server saw at the moment the request arrived
    if (method !== "GET") sent.push({ who: asked, method, url: p, body });
    if (failPath && failPath.count > 0 && p.includes(failPath.frag) && failPath.method === method) { failPath.count--; return j(failPath.status ?? 500, { error: failPath.text ?? "database says: relation user_settings does not exist" }); }
    if (p === "/workbench/workspace/whoami") { // the answer is the person at the moment of asking; a held answer lands later
      const a = j(200, { subject_sub: me.sub, actor_sub: me.sub, name: me.name });
      if (hold && method === hold.method && p.includes(hold.frag)) await hold.gate;
      return a;
    }
    if (p === "/workbench/auth/me") return j(200, { mode: "forward-auth", signed_in: true, kind: "user", subject_sub: me.sub, name: me.name });
    if (p === "/workbench/contract/sessions") return j(200, { sessions: [] });
    if (p === "/workbench/intake/jobs") return j(200, { jobs: [] });
    if (p === "/workbench/contract/cleanup/sources") return j(200, { sources: [], total: 0 });
    if (p === "/workbench/contract/cleanup/reopen-candidates") return j(200, { candidates: [] });
    if (p === "/workbench/contract/ideas") return j(200, { ideas: [] });
    const r = lib.handle(who, method, url, body) ?? ins.handle(who, method, url, body) ?? saved.handle(me, method, url, body) ?? docs.handle(who, method, url, body);
    if (hold && method === hold.method && p.includes(hold.frag)) await hold.gate; // the write reached the server (and was applied) before the page hears of it
    if (!r) return j(404, { error: `no fake for ${method} ${url}` });
    answered.push({ who: asked, url: p, body: r.body });
    return j(r.status, r.body);
};
function wire() { setFetcher(fetchBase); }
function start() {
  cleanup(); clearRequestLog(); resetState(); ins.reset(); docs.reset(); lib.reset(); saved.reset();
  who = "alice"; hold = null; failPath = null; answered = []; sent = [];
  window.localStorage.clear(); window.sessionStorage.clear(); window.history.pushState({}, "", "/");
  wire();
}
const mkHold = (frag: string, method: string) => { let release = () => {}; const gate = new Promise<void>((r) => { release = r; }); hold = { frag, method, gate, release }; return release; };
const mountSettings = (p: Person) => render(<Settings subject={SUB(p)} whoAnswered />);
const mountInsights = (p: Person) => render(<Insights subject={SUB(p)} range={null} />);
const openLibrary = async () => { fireEvent.click(await screen.findByRole("button", { name: "Library and Recently viewed" })); return await screen.findByTestId("setting-" + SUGGEST_KEY); };
const box = (row: HTMLElement) => within(row).getByTestId("control") as HTMLInputElement;
const RAW = /database says|relation|user_settings/i;
const writes = () => sent.filter((r) => r.url.includes(SUGGEST_KEY));
const stored = (p: Person) => lib.account(p)[SUGGEST_KEY];
afterEach(() => cleanup());

describe("the switch", () => {
  beforeEach(start);
  it("is the Library section's one row, 'Show suggestions' with its help, on for a person who never set it, and says nothing about being kept for later", async () => {
    mountSettings("alice");
    const row = await openLibrary();
    expect(within(row).getByText("Show suggestions")).toBeTruthy();
    expect(row.textContent).toMatch(/Insights offers Next to your interests and Edges warming up/);
    expect(row.textContent).toMatch(/Off: both are hidden and Insights says so/);
    expect(box(row).type).toBe("checkbox");
    expect(box(row).checked).toBe(true);
    expect(row.textContent).toMatch(/Using the default: on/);
    expect(row.textContent).not.toMatch(/Kept now/); // it is applied now (Insights reads it)
    expect(screen.getByTestId("spanel").querySelectorAll("select, datalist").length).toBe(0);
    expect(writes()).toEqual([]);
  });
  it("flipping it writes the key once, at the version read, as false; the page then says Saved and the box is off", async () => {
    mountSettings("alice");
    const row = await openLibrary();
    fireEvent.click(box(row));
    await waitFor(() => expect(within(row).getByTestId("saved-" + SUGGEST_KEY).textContent).toBe("Saved"));
    expect(writes().map((w) => [w.who, w.method, w.url, w.body])).toEqual([["alice", "PUT", `/workbench/settings/${SUGGEST_KEY}`, { value: false, version: 0 }]]);
    expect(box(row).checked).toBe(false);
    expect(row.textContent).toMatch(/Set by you/);
    expect(stored("alice")).toMatchObject({ value: false, version: 1 });
  });
  it("stays off across a reload and a new session as the same person; nothing is kept in the browser", async () => {
    mountSettings("alice");
    fireEvent.click(box(await openLibrary()));
    await waitFor(() => expect(stored("alice")?.value).toBe(false));
    cleanup(); resetState(); clearRequestLog(); sent = []; // the page is gone: a new session, the same person, only the server remembers
    mountSettings("alice");
    const row = await openLibrary();
    expect(box(row).checked).toBe(false);
    expect(row.textContent).toMatch(/Set by you/);
    expect(writes()).toEqual([]);
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
    expect(document.cookie).toBe("");
  });
  it("turning it back on writes true; 'Back to default' removes the stored choice (the default is on)", async () => {
    lib.plantAccount("alice", SUGGEST_KEY, false);
    mountSettings("alice");
    const row = await openLibrary();
    expect(box(row).checked).toBe(false);
    fireEvent.click(box(row));
    await waitFor(() => expect(stored("alice")?.value).toBe(true));
    await waitFor(() => expect(box(row).checked).toBe(true));
    fireEvent.click(within(row).getByRole("button", { name: "Back to default" }));
    await waitFor(() => expect(stored("alice")).toBeUndefined());
    await waitFor(() => expect(row.textContent).toMatch(/Using the default: on/));
  });
  it("a write the server refuses puts the box back and says so in the server's words; a stale version is read again", async () => {
    mountSettings("alice");
    const row = await openLibrary();
    failPath = { frag: SUGGEST_KEY, method: "PUT", count: 1 };
    fireEvent.click(box(row));
    const err = await within(row).findByTestId("error-" + SUGGEST_KEY);
    expect(err.textContent).toMatch(/Not saved/);
    expect(err.textContent).not.toMatch(RAW); // a server error says a fixed sentence, never the server's text
    expect(document.body.textContent).not.toMatch(RAW);
    expect(box(row).checked).toBe(true);
    expect(stored("alice")).toBeUndefined();
    lib.plantAccount("alice", SUGGEST_KEY, false); // another browser turned it off meanwhile (the page still holds version 0)
    fireEvent.click(box(row));
    await waitFor(() => expect(within(row).getByTestId("error-" + SUGGEST_KEY).textContent).toMatch(/Changed on another browser/));
    await waitFor(() => expect(box(screen.getByTestId("setting-" + SUGGEST_KEY)).checked).toBe(false));
    expect(stored("alice")).toMatchObject({ value: false, version: 1 }); // the other browser's choice stands
  });
  it("a server without slot 815 does not list the key: no switch, and a write would be refused as 'not a setting'", async () => {
    lib.setNoSuggestKey(true);
    mountSettings("alice");
    await waitFor(() => expect(screen.queryByTestId("spanel")).not.toBeNull(), { timeout: 3000 }).catch(() => {});
    await new Promise((r) => setTimeout(r, 200));
    expect(screen.queryByTestId("setting-" + SUGGEST_KEY)).toBeNull();
    const r = lib.handle("alice", "PUT", `/workbench/settings/${SUGGEST_KEY}`, { value: false });
    expect(r?.status).toBe(404);
    expect(String(r?.body.error)).toMatch(/is not a setting/);
  });
});

describe("what the server's registry accepts (the fake mirrors setting_problem's boolean branch)", () => {
  beforeEach(start);
  const put = (value: unknown, version?: number) => lib.handle("alice", "PUT", `/workbench/settings/${SUGGEST_KEY}`, version === undefined ? { value } : { value, version })!;
  it("true and false are stored; null, the text 'false', a number, an object and a list are the registry's own 400 and store nothing", () => {
    expect(put(true).status).toBe(200);
    expect(put(false).status).toBe(200);
    for (const bad of [null, "false", "true", "yes", 0, 1, { a: 1 }, [true]]) {
      const r = put(bad);
      expect(r.status, JSON.stringify(bad)).toBe(400);
      expect(String(r.body.error)).toMatch(new RegExp(`^${SUGGEST_KEY.replace(".", "\\.")}: `));
    }
    expect(stored("alice")).toMatchObject({ value: false, version: 2 });
  });
  it("a stale version is 409; the default read is true (and unset) for a person who never set it", () => {
    put(false);
    expect(put(true, 0).status).toBe(409);
    expect(put(true, 1).status).toBe(200);
    const row = (lib.handle("bob", "GET", "/workbench/settings", undefined)!.body.settings as any[]).find((s) => s.key === SUGGEST_KEY);
    expect(row).toMatchObject({ default: true, value: null, is_default: true, version: 0, type: "boolean", label: "Show suggestions" });
  });
});

describe("Insights follows the switch", () => {
  beforeEach(() => {
    start();
    ins.setState("alice", "on"); ins.setState("bob", "on");
    for (const p of ["alice", "bob"] as Person[]) {
      ins.plant(p, `source:${SRC(7)}`, "open", 9, 2);
      ins.plantAdjacent(p, { topic: `source:${SRC(1)}`, place: { kind: "source", id: SRC(1) }, interests: [`source:${SRC(7)}`], shared_claims: 2 });
    }
  });
  it("alice turns it off in Settings: her Insights draws neither card and reads neither list, says how to turn them on, and stays so on a new session", async () => {
    mountSettings("alice");
    fireEvent.click(box(await openLibrary()));
    await waitFor(() => expect(stored("alice")?.value).toBe(false));
    cleanup(); resetState(); clearRequestLog();
    mountInsights("alice");
    await screen.findByTestId("ins-shifted");
    await waitFor(() => expect(screen.getByTestId("ins-suggest-line").textContent).toMatch(/Suggestions are off\. Turn them on in Settings > Library/));
    expect(screen.queryByTestId("ins-next")).toBeNull();
    expect(screen.queryByTestId("ins-warming")).toBeNull();
    expect(document.body.textContent).not.toMatch(/Edges warming up|Next to your interests/);
    expect(requestLog().filter((r) => /\/(adjacent|warming)/.test(r.url))).toEqual([]);
  });
  it("two identities: alice off leaves bob's Insights showing both cards and bob's Settings on the default; alice's version reaches no answer given to bob", async () => {
    lib.plantAccount("alice", SUGGEST_KEY, false); lib.plantAccount("alice", SUGGEST_KEY, false); lib.plantAccount("alice", SUGGEST_KEY, false); // alice is at version 3
    who = "bob";
    mountInsights("bob");
    await screen.findByTestId("ins-next");
    expect(screen.getByTestId("ins-suggest-line").textContent).toMatch(/Turn suggestions off in Settings > Library/);
    cleanup(); resetState();
    mountSettings("bob");
    const row = await openLibrary();
    expect(box(row).checked).toBe(true);
    expect(row.textContent).toMatch(/Using the default: on/);
    const mine = answered.filter((a) => a.who === "bob" && a.url === "/workbench/settings");
    expect(mine.length).toBeGreaterThan(0);
    for (const a of mine) {
      const r = (a.body.settings as any[]).find((s) => s.key === SUGGEST_KEY);
      expect(r, "the key is listed for bob").toBeTruthy();
      expect(r.value).toBeNull();
      expect(r.version).toBe(0);
    }
    expect(JSON.stringify(answered.filter((a) => a.who === "bob").map((a) => a.body))).not.toMatch(new RegExp(`"${SUGGEST_KEY.replace(".", "\\.")}","value":false`));
    expect(stored("bob")).toBeUndefined();
    expect(stored("alice")).toMatchObject({ value: false, version: 3 });
    expect(SUGGESTIONS_KEY).toBe(SUGGEST_KEY); // the screen reads the very key the registry holds
  });
});

describe("the person guard: one person's choice never lands on another", () => {
  beforeEach(start);
  it("the person is NOT the one on the page any more but the page has not heard (no resetState, the subject prop is still alice's): a click sends nothing and changes nobody", async () => {
    mountSettings("alice");
    const row = await openLibrary();
    who = "bob"; // the server already answers bob; the shell has not told the page
    clearRequestLog();
    fireEvent.click(box(row));
    await new Promise((r) => setTimeout(r, 400));
    expect(writes()).toEqual([]);
    expect(stored("alice")).toBeUndefined();
    expect(stored("bob")).toBeUndefined();
    expect(within(row).queryByTestId("saved-" + SUGGEST_KEY)?.textContent ?? "").toBe("");
  });
  it("the state epoch moves while the write is in flight (another sign-in, same subject prop): its answer is dropped, nothing says Saved, and the page reads again", async () => {
    mountSettings("alice");
    const row = await openLibrary();
    const release = mkHold(SUGGEST_KEY, "PUT");
    fireEvent.click(box(row));
    await waitFor(() => expect(writes().length).toBe(1));
    act(() => { resetState(); });
    clearRequestLog();
    release();
    await new Promise((r) => setTimeout(r, 400));
    expect(within(screen.getByTestId("setting-" + SUGGEST_KEY)).getByTestId("saved-" + SUGGEST_KEY).textContent).toBe("");
    expect(requestLog().filter((r) => r.method === "GET" && r.url === "/workbench/settings").length).toBeGreaterThan(0); // a fresh read, not alice's answer
  });
  it("the shell hands the page to bob while alice's write is in flight: bob's page shows bob's default (on), never alice's choice, and her answer changes no row of his", async () => {
    const view = mountSettings("alice");
    const row = await openLibrary();
    const release = mkHold(SUGGEST_KEY, "PUT");
    fireEvent.click(box(row));
    await waitFor(() => expect(writes().length).toBe(1));
    who = "bob"; resetState();
    view.rerender(<Settings subject={SUB("bob")} whoAnswered />);
    release();
    const bobRow = await openLibrary();
    await new Promise((r) => setTimeout(r, 300));
    expect(box(bobRow).checked).toBe(true);
    expect(bobRow.textContent).toMatch(/Using the default: on/);
    expect(within(bobRow).getByTestId("saved-" + SUGGEST_KEY).textContent).toBe("");
    expect(stored("bob")).toBeUndefined();
    expect(stored("alice")).toMatchObject({ value: false }); // the write was alice's own and landed on alice
  });
  it("a failed identity check is not a person change: nothing is written, the page says so and a second click, once the check works, saves", async () => {
    mountSettings("alice");
    const row = await openLibrary();
    failPath = { frag: "/workbench/workspace/whoami", method: "GET", count: 1 };
    fireEvent.click(box(row));
    const err = await within(row).findByTestId("error-" + SUGGEST_KEY);
    expect(err.textContent).toMatch(/could not confirm who is signed in/i);
    expect(err.textContent).not.toMatch(/database says|relation|user_settings/i); // the server's own text is never shown to the person
    expect(document.body.textContent).not.toMatch(/database says/i);
    expect(writes()).toEqual([]);
    expect(box(row).checked).toBe(true);
    fireEvent.click(box(row));
    await waitFor(() => expect(stored("alice")?.value).toBe(false));
  });
});

describe("the person guard: no subject, and a subject that changes without a state reset", () => {
  beforeEach(start);
  it("a page with no subject (null) cannot save: the server's person is bob, but nothing is sent and the page says it could not confirm who is signed in", async () => {
    who = "bob";
    render(<Settings subject={null} whoAnswered />);
    const row = await openLibrary();
    clearRequestLog(); sent = [];
    fireEvent.click(box(row));
    const err = await within(row).findByTestId("error-" + SUGGEST_KEY);
    expect(err.textContent).toMatch(/could not confirm who is signed in/i);
    await new Promise((r) => setTimeout(r, 300));
    expect(sent.filter((r) => r.method !== "GET")).toEqual([]);
    expect(stored("bob")).toBeUndefined();
    expect(stored("alice")).toBeUndefined();
  });
  it("the subject changes while whoami is in flight, with no resetState: nothing is sent for the person who clicked", async () => {
    const view = mountSettings("alice");
    const row = await openLibrary();
    const release = mkHold("/workbench/workspace/whoami", "GET");
    clearRequestLog(); sent = [];
    fireEvent.click(box(row));
    await new Promise((r) => setTimeout(r, 100));
    who = "bob";
    view.rerender(<Settings subject={SUB("bob")} whoAnswered />); // no resetState: only the subject prop moves
    release();
    await new Promise((r) => setTimeout(r, 400));
    expect(sent.filter((r) => r.method !== "GET")).toEqual([]);
    expect(stored("alice")).toBeUndefined();
    expect(stored("bob")).toBeUndefined();
  });
  it("the subject changes while the write is in flight, with no resetState: the answer is dropped and shows no Saved on bob's page", async () => {
    const view = mountSettings("alice");
    const row = await openLibrary();
    const release = mkHold(SUGGEST_KEY, "PUT");
    fireEvent.click(box(row));
    await waitFor(() => expect(writes().length).toBe(1));
    who = "bob";
    view.rerender(<Settings subject={SUB("bob")} whoAnswered />);
    release();
    const bobRow = await openLibrary();
    await new Promise((r) => setTimeout(r, 300));
    expect(within(bobRow).getByTestId("saved-" + SUGGEST_KEY).textContent).toBe("");
    expect(box(bobRow).checked).toBe(true);
  });
});

describe("no raw server text on any save error path", () => {
  beforeEach(start);
  it("PUT answering 500: the page says a fixed sentence, never the server's body; the box goes back", async () => {
    mountSettings("alice");
    const row = await openLibrary();
    failPath = { frag: SUGGEST_KEY, method: "PUT", count: 1 };
    fireEvent.click(box(row));
    const err = await within(row).findByTestId("error-" + SUGGEST_KEY);
    expect(err.textContent).toMatch(/Not saved: the server could not complete this/);
    expect(document.body.textContent).not.toMatch(RAW);
    expect(box(row).checked).toBe(true);
  });
  it("DELETE ('Back to default') answering 500: the same fixed sentence, never the body", async () => {
    lib.plantAccount("alice", SUGGEST_KEY, false);
    mountSettings("alice");
    const row = await openLibrary();
    failPath = { frag: SUGGEST_KEY, method: "DELETE", count: 1 };
    fireEvent.click(within(row).getByRole("button", { name: "Back to default" }));
    const err = await within(row).findByTestId("error-" + SUGGEST_KEY);
    expect(err.textContent).toMatch(/Not saved: the server could not complete this/);
    expect(document.body.textContent).not.toMatch(RAW);
    expect(stored("alice")?.value).toBe(false);
  });
  it("a save that cannot reach the server (a thrown fetch) says it could not reach the server, nothing else", async () => {
    mountSettings("alice");
    const row = await openLibrary();
    setFetcher(async (url, init) => {
      const m = (init?.method ?? "GET").toUpperCase();
      if (m === "PUT" && String(url).includes(SUGGEST_KEY)) throw new TypeError("fetch failed: ECONNREFUSED 10.1.2.3:5432 database says no");
      return fetchBase(url, init);
    });
    fireEvent.click(box(row));
    const err = await within(row).findByTestId("error-" + SUGGEST_KEY);
    expect(err.textContent).toMatch(/could not reach the server/);
    expect(document.body.textContent).not.toMatch(/ECONNREFUSED|10\.1\.2\.3|database says/i);
  });
  it("the registry's own 4xx wording is kept (it is the person's to read): a 400 shows its words", async () => {
    mountSettings("alice");
    const row = await openLibrary();
    failPath = { frag: SUGGEST_KEY, method: "PUT", count: 1, status: 400, text: "library.show_suggestions: must be true or false" };
    fireEvent.click(box(row));
    const err = await within(row).findByTestId("error-" + SUGGEST_KEY);
    expect(err.textContent).toMatch(/must be true or false/);
  });
  it("the page turns (whoAnswered false) while the write is in flight, same person: the answer is dropped and says no Saved (the turn term of the person guard)", async () => {
    const view = mountSettings("alice");
    const row = await openLibrary();
    const release = mkHold(SUGGEST_KEY, "PUT");
    fireEvent.click(box(row));
    await waitFor(() => expect(writes().length).toBe(1));
    view.rerender(<Settings subject={SUB("alice")} whoAnswered={false} />);
    release();
    await new Promise((r) => setTimeout(r, 400));
    expect(screen.queryByTestId("saved-" + SUGGEST_KEY)?.textContent ?? "").toBe("");
  });
});

// The window the subject term closes (tester attempt 3, m9): `turn` is bumped in a PASSIVE effect cleanup, `subjectRef` is set at render. A rerender
// outside act() (a shell update from an async callback) commits first and flushes passive effects in a LATER task, so for a moment the page has the new
// subject and the OLD turn; a held whoami that answers "alice" inside that window must still say "other", because the subject differs.
let armed: null | (() => void) = null;
const Probe = () => { useLayoutEffect(() => { if (armed) { const f = armed; armed = null; f(); } }); return null; };
describe("the person guard: the subject term (the commit-to-passive-effect window)", () => {
  beforeEach(start);
  it("alice clicks, whoami is held; the page is handed to bob outside act() and whoami is released during that commit: nothing is sent under bob", async () => {
    const el = document.createElement("div"); document.body.appendChild(el);
    const root = createRoot(el);
    await act(async () => { root.render(<><Probe /><Settings subject={SUB("alice")} whoAnswered /></>); });
    const row = await openLibrary();
    const release = mkHold("whoami", "GET");
    await act(async () => { fireEvent.click(box(row)); });
    armed = release; who = "bob";
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = false;
    try {
      root.render(<><Probe /><Settings subject={SUB("bob")} whoAnswered /></>);
      await new Promise((r) => setTimeout(r, 400));
    } finally { (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true; }
    expect(armed).toBeNull(); // the release did fire inside the commit (the window was reached)
    expect(writes()).toEqual([]);
    expect(stored("alice")).toBeUndefined();
    expect(stored("bob")).toBeUndefined();
    root.unmount(); el.remove();
  });
});
