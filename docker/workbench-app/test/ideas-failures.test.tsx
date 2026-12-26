// rwr-r4-home-chat, the Ideas list: a failed read is the shared R4 failure card in words that are true for the kind of failure; Retry asks who is signed in
// first, never replaces a list already known with a failure, keeps the card while it reads, and hands the keyboard on when it works.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within } from "@testing-library/react";
import { App } from "../src/App";
import { setFetcher, requestLog, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { IDEAS_READ_MS } from "../src/screens/ideas/Ideas";
import { WHOAMI_LIMIT } from "../src/screens/document-editor/editor-data";
import { createFake, type Who } from "../e2e/ideas-fake.mjs";
import { advanceFake } from "./advance-fake";

let fake = createFake();
let who: Who = "alice";
type Ov = (u: string, init?: RequestInit) => Response | Promise<Response> | null;
let override: Ov | null = null;
let signals: { url: string; signal?: AbortSignal | null }[] = [];
const J = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
const LIST = (u: string) => u.split("?")[0] === "/workbench/contract/ideas";
const nList = () => requestLog().filter((r) => r.method === "GET" && LIST(r.url)).length;
const PRIVATE = "PRIVATE-TITLE-5521";

function stub() {
  setFetcher(async (u, init) => {
    signals.push({ url: u, signal: init?.signal });
    const o = override?.(u, init);
    if (o) return o;
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const a = fake.handle((init?.method ?? "GET").toUpperCase(), u, body, who);
    return new Response(JSON.stringify(a.body), { status: a.status });
  });
}
const WHO = (sub: string) => J({ subject_sub: sub, actor_sub: sub, name: "x" });
const boot = async () => { window.history.pushState({}, "", "/ideas"); render(<App />); };
const box = () => screen.findByTestId("ideas-failed");
const retryBtn = () => within(screen.getByTestId("ideas-failed")).getByTestId("fc-retry") as HTMLButtonElement;
const add = (n: number) => { for (let i = 0; i < n; i++) fake.addIdea(fake.people.alice.sub, { title: "Idea number " + i, summary: "s", status: "new", created: fake.iso(i * fake.H) }); };

beforeEach(() => {
  cleanup(); clearRequestLog(); resetState(); who = "alice"; fake = createFake(); override = null; signals = [];
  window.localStorage.clear(); window.sessionStorage.clear(); window.history.pushState({}, "", "/");
  stub();
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe("the Ideas list failure card", () => {
  it("each kind of failure says its own true sentence; no server text, no 'saved'", async () => {
    const kinds: [string, () => Response | Promise<Response>, RegExp, RegExp][] = [
      ["500", () => J({ error: "internal" }, 500), /This is on the server/, /status 500/], ["401", () => J({ error: "x" }, 401), /Yes: sign in again/, /status 401/],
      ["403", () => J({ error: "permission denied for table ideas" }, 403), /not allowed to read this/, /status 403/], ["drop", () => Promise.reject(new TypeError("x")), /connection to the server dropped/, /the connection dropped/],
      ["html", () => new Response("<html>please sign in</html>"), /something this page could not read/, /nothing more to show/],
    ];
    for (const [name, answer, fix, detail] of kinds) {
      cleanup(); override = (u) => (LIST(u) ? answer() : null);
      await boot();
      const b = await box();
      expect(within(b).getByTestId("fc-what").textContent, name).toBe("What happened: Your ideas could not be read.");
      expect(within(b).getByTestId("fc-fixable").textContent, name).toMatch(fix);
      expect(within(b).getByTestId("fc-retry").textContent).toBe("Retry");
      fireEvent.click(within(b).getByText("Show details"));
      expect(within(b).getByTestId("fc-details").textContent, name).toMatch(detail);
      expect(b.textContent, name).not.toMatch(/permission denied|please sign in|internal|saved|may or may not/);
      expect(screen.queryByTestId("ideas-empty")).toBeNull();
    }
  });
  it("never answers: cancelled at the limit, the request is aborted, and the card says the server did not answer in time", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    override = (u) => (LIST(u) ? new Promise<Response>(() => {}) : null);
    await boot();
    await advanceFake(IDEAS_READ_MS + 500);
    expect(within(await box()).getByTestId("fc-fixable").textContent).toMatch(/did not answer in time/);
    expect(signals.find((s) => LIST(s.url))!.signal?.aborted).toBe(true);
  });
  it("sizes: Retry shows 0, 1, 3 and 200 ideas; the card goes; the keyboard goes to the first idea (or to Capture when there are none)", async () => {
    for (const n of [0, 1, 3, 200]) {
      cleanup(); fake = createFake(); stub(); clearRequestLog(); who = "alice";
      if (n === 0) who = "nobody"; else add(n);
      override = (u) => (LIST(u) ? J({ error: "internal" }, 500) : null);
      await boot();
      await box();
      override = null;
      const b = retryBtn();
      b.focus(); fireEvent.click(b);
      if (n === 0) await screen.findByTestId("ideas-empty"); else await waitFor(() => expect(screen.queryAllByTestId("idea-row").length).toBeGreaterThan(0));
      expect(screen.queryByTestId("ideas-failed"), String(n)).toBeNull();
      await waitFor(() => expect(document.activeElement, String(n)).toBe(n === 0 ? screen.getByTestId("capture-open") : screen.queryAllByTestId("idea-row")[0]));
      expect(document.body.textContent).not.toMatch(/Your ideas could not be read/);
    }
  });
  it("the card stays while Retry reads (it is not blanked), and a second failure keeps it with the keyboard back on Retry", async () => {
    override = (u) => (LIST(u) ? J({ error: "internal" }, 500) : null);
    await boot(); await box();
    let release!: () => void;
    override = (u) => (LIST(u) ? new Promise<Response>((r) => { release = () => r(J({ error: "internal" }, 502)); }) : null);
    const b = retryBtn();
    b.focus(); fireEvent.click(b);
    await waitFor(() => expect(retryBtn().textContent).toBe("Retrying..."));
    expect(screen.queryByTestId("ideas-loading")).toBeNull();
    await waitFor(() => expect(release).toBeTypeOf("function"));
    release();
    await waitFor(() => expect(retryBtn().textContent).toBe("Retry"));
    await waitFor(() => expect(document.activeElement).toBe(retryBtn()));
    expect(within(screen.getByTestId("ideas-failed")).getByTestId("fc-fixable").textContent).toMatch(/This is on the server/);
  });
  it("the button is locked from the first click: two clicks make one read", async () => {
    override = (u) => (LIST(u) ? J({ error: "internal" }, 500) : null);
    await boot(); await box();
    const n = nList();
    override = null;
    const b = retryBtn();
    fireEvent.click(b); fireEvent.click(b);
    await waitFor(() => expect(screen.queryByTestId("ideas-failed")).toBeNull());
    expect(nList()).toBe(n + 1);
  });
  it("a read that fails after a list is known (a re-read after a capture) never replaces the list", async () => {
    add(2);
    await boot();
    await waitFor(() => expect(screen.queryAllByTestId("idea-row").length).toBe(2));
    override = (u) => (LIST(u) ? J({ error: "internal" }, 500) : null);
    fireEvent.click(screen.getByTestId("capture-open"));
    fireEvent.change(await screen.findByTestId("capture-text"), { target: { value: "a new idea" } });
    fireEvent.click(screen.getByTestId("capture-save"));
    await waitFor(() => expect(nList()).toBeGreaterThan(1));
    expect(screen.queryByTestId("ideas-failed")).toBeNull();
    expect(screen.queryAllByTestId("idea-row").length).toBeGreaterThanOrEqual(2);
  });
});

describe("a who-am-I that never answers", () => {
  it("Save the idea: after the limit the panel says the server did not answer, the words stay, nothing is written", async () => {
    await boot();
    await waitFor(() => expect(screen.getByTestId("capture-open")).toBeTruthy());
    await waitFor(() => expect(screen.queryByTestId("ideas-loading")).toBeNull());
    fireEvent.click(screen.getByTestId("capture-open"));
    fireEvent.change(await screen.findByTestId("capture-text"), { target: { value: "a new idea" } });
    WHOAMI_LIMIT.ms = 80;
    override = (u) => (u === "/workbench/workspace/whoami" ? new Promise<Response>(() => {}) : null);
    fireEvent.click(screen.getByTestId("capture-save"));
    const f = await screen.findByTestId("capture-failed");
    expect(f.textContent).toMatch(/the server did not answer/);
    expect((screen.getByTestId("capture-text") as HTMLTextAreaElement).value).toBe("a new idea");
    expect(requestLog().filter((r) => r.method === "POST")).toHaveLength(0);
    WHOAMI_LIMIT.ms = 10000;
  });
});

describe("Retry asks who is signed in first (the person and the page's epoch)", () => {
  const failFirst = async () => {
    override = (u) => (LIST(u) ? J({ error: "internal" }, 500) : null);
    await boot(); await box();
    const n = nList();
    return n;
  };
  const cases: [string, (sub: string) => Ov, RegExp][] = [
    ["other", () => (u) => (u === "/workbench/workspace/whoami" ? WHO("u-bob") : LIST(u) ? J({ ideas: [] }) : null), /different person is signed in now, so nothing was read/],
    ["out", () => (u) => (u === "/workbench/workspace/whoami" ? J({ error: "x" }, 401) : LIST(u) ? J({ ideas: [] }) : null), /You are signed out, so nothing was read/],
    ["unknown", () => (u) => (u === "/workbench/workspace/whoami" ? J({ error: "x" }, 500) : LIST(u) ? J({ ideas: [] }) : null), /could not say who is signed in just now/],
    ["moved", (sub) => (u) => (u === "/workbench/workspace/whoami" ? (resetState(), WHO(sub)) : LIST(u) ? J({ ideas: [] }) : null), /page was reset while you waited/],
  ];
  for (const [name, mk, say] of cases) {
    it(`${name}: nothing is read and the card says why`, async () => {
      const n = await failFirst();
      override = mk(fake.people.alice.sub);
      fireEvent.click(retryBtn());
      await waitFor(() => expect(screen.getByTestId("retry-blocked").textContent).toMatch(say));
      expect(nList()).toBe(n);
      if (name !== "other") expect(screen.getByTestId("retry-blocked").textContent).not.toMatch(/different person/);
      expect(retryBtn().disabled).toBe(false);
    });
  }
});

describe("nothing private in the page title or the browser's storage", () => {
  it("a planted private title is never in document.title or any storage, working or failing", async () => {
    fake.addIdea(fake.people.alice.sub, { title: PRIVATE, summary: "s", status: "new", created: fake.iso(1000) });
    await boot();
    await waitFor(() => expect(document.body.textContent).toContain(PRIVATE));
    const look = () => { expect(document.title).not.toContain(PRIVATE); expect(JSON.stringify({ ...window.localStorage, ...window.sessionStorage })).not.toContain(PRIVATE); };
    look();
    cleanup(); override = (u) => (LIST(u) ? J({ error: "internal" }, 500) : null); await boot(); await box(); look();
    expect(document.body.textContent).not.toContain(PRIVATE);
  });
});
