// rwr-r4-home-chat, Home: every card that fails shows the shared R4 failure card INSIDE itself; the others are not touched; Retry reads that card's own read
// only; Retry asks who is signed in first (the person AND the page's epoch). Sizes: 0, 1, a typical number and all of the cards failing.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within, act } from "@testing-library/react";
import { App } from "../src/App";
import { setFetcher, requestLog, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { READ_TIMEOUT_MS } from "../src/screens/home/home-data";
import { WHOAMI_LIMIT } from "../src/screens/document-editor/editor-data";
import { holdTimer } from "./hold-autosave";
import { advanceFake } from "./advance-fake";

type Rule = { match: string; answer: () => Response | Promise<Response> };
const J = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
const iso = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();
const PRIVATE = "PRIVATE-TITLE-7731";
let docs: any[] = [], ideas: any[] = [];
let rules: Rule[] = [];     // first match wins, matched on the path (no query)
let whoami: () => Response | Promise<Response> = () => J({ subject_sub: "u-alice", actor_sub: "u-alice", name: "alice" });
let signals: { url: string; signal?: AbortSignal | null }[] = [];

function stub() {
  setFetcher(async (u, init) => {
    const path = u.split("?")[0];
    signals.push({ url: path, signal: init?.signal });
    const r = rules.find((x) => path.endsWith(x.match));
    if (r) return r.answer();
    if (path === "/workbench/workspace/whoami") return whoami();
    if (path === "/workbench/auth/me") return J({ mode: "forward-auth" });
    if (path === "/workbench/contract/documents") return J({ documents: docs });
    if (path === "/workbench/contract/ideas") return J({ ideas });
    if (path === "/workbench/contract/podcasts") return J({ podcasts: [] });
    if (path === "/workbench/contract/podcasts/requests") return J({ requests: [] });
    if (path === "/workbench/contract/sessions") return J({ sessions: [] });
    if (path === "/workbench/contract/library/recent") return J({ days: 7, sources_total: 0, claims_total: 0, sources: [] });
    if (path === "/workbench/contract/library/waiting-claims") return J({ total: 0, claims: [] });
    return J({}, 404);
  });
}
const CARDS = ["docs", "research", "podcasts", "ideas", "library", "claims"] as const;
const READ_OF: Record<string, string> = {
  docs: "/contract/documents", research: "/contract/sessions", podcasts: "/contract/podcasts", ideas: "/contract/ideas", library: "/library/recent", claims: "/library/waiting-claims",
};
const fail = (ids: readonly string[], status = 500) => { for (const id of ids) rules.push({ match: READ_OF[id], answer: () => J({ error: "internal" }, status) }); };
const count = (suffix: string) => requestLog().filter((r) => r.method === "GET" && r.url.split("?")[0].endsWith(suffix)).length;

const boot = async () => {
  if (!vi.isFakeTimers()) holdTimer(READ_TIMEOUT_MS);
  render(<App />);
  await waitFor(() => expect(screen.queryByTestId("card-research")).toBeTruthy());
  await waitFor(() => expect(document.querySelectorAll('[data-testid^="loading-"]').length).toBe(0));
  await waitFor(() => expect(screen.queryAllByText("Loading...").length).toBe(0));
};
const failedBox = (id: string) => screen.getByTestId("failed-" + id);
const press = (id: string) => fireEvent.click(within(failedBox(id)).getByTestId("fc-retry"));

beforeEach(() => {
  cleanup(); clearRequestLog(); resetState(); rules = []; signals = []; docs = []; ideas = [];
  whoami = () => J({ subject_sub: "u-alice", actor_sub: "u-alice", name: "alice" });
  window.localStorage.clear(); window.sessionStorage.clear();
  window.history.pushState({}, "", "/");
  stub();
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe("a failing card says what happened, whether you can fix it, what happens next, with Retry and Show details", () => {
  it("one card failing (podcasts): the shared card is inside THAT card; the other five are drawn and nothing moved", async () => {
    docs = [1, 2, 3].map((i) => ({ id: "a" + i, title: "ALPHA doc " + i, path: "documents/d" + i + ".md", updated: iso(i * 3600000), outbound_links: [] }));
    fail(["podcasts"]);
    await boot();
    const box = await screen.findByTestId("failed-podcasts");
    expect(screen.getByTestId("card-podcasts").contains(box)).toBe(true);
    expect(within(box).getByTestId("fc-what").textContent).toBe("What happened: Your podcast episodes could not be read.");
    expect(within(box).getByTestId("fc-fixable").textContent).toMatch(/^Can you fix it\? No\. This is on the server, not in your settings\.$/);
    expect(within(box).getByTestId("fc-next").textContent).toMatch(/What happens next: Nothing was changed and nothing is retried on its own\. Retry reads it again/);
    expect(within(box).getByTestId("fc-retry").textContent).toBe("Retry");
    expect(within(box).getByText("Show details")).toBeTruthy();
    expect(within(screen.getByTestId("card-docs")).getAllByTestId("row-doc")).toHaveLength(3);
    for (const id of CARDS.filter((c) => c !== "podcasts")) expect(screen.queryByTestId("failed-" + id), id).toBeNull();
    expect(screen.queryByTestId("card-library")).toBeTruthy();
  });
  it("sizes: 0 cards failing, 1, 3 and all six; every card keeps its title link and no card is blanked by another", async () => {
    for (const set of [[], ["ideas"], ["docs", "research", "ideas"], [...CARDS]] as string[][]) {
      cleanup(); rules = []; fail(set);
      await boot();
      for (const id of CARDS) expect(!!screen.queryByTestId("failed-" + id), `${set.length} failing: ${id}`).toBe(set.includes(id));
      for (const t of ["docs", "research", "podcasts", "ideas", "library"]) expect(screen.getByTestId("title-" + t)).toBeTruthy();
      expect(screen.getByTestId("title-claims")).toBeTruthy();
      expect(document.querySelectorAll('[data-testid^="failed-"] [data-testid="failure-card"]').length).toBe(set.length);
    }
  });
  it("each kind of failure has its own true sentence: 401, 403, 404, 500, 503, a dropped connection, a 200 that is not the list", async () => {
    const cases: [string, () => Response | Promise<Response>, RegExp, RegExp, RegExp][] = [
      ["401", () => J({ error: "x" }, 401), /^Can you fix it\? Yes: sign in again\./, /After you sign in again, Retry reads it again\./, /the server answered with status 401/],
      ["403", () => J({ error: "permission denied for table x" }, 403), /not allowed to read this/, /once an administrator has allowed it/, /status 403/],
      ["404", () => J({ error: "x" }, 404), /did not accept the request/, /Retry reads it again\./, /status 404/],
      ["500", () => J({ error: "internal" }, 500), /This is on the server/, /tell an administrator/, /status 500/],
      ["503", () => J({ error: "x" }, 503), /This is on the server/, /tell an administrator/, /status 503/],
      ["drop", () => Promise.reject(new TypeError("Failed to fetch")), /connection to the server dropped/, /when the connection is back/, /the connection dropped/],
      ["html", () => new Response("<html>please sign in</html>", { status: 200 }), /something this page could not read/, /tell an administrator/, null as never],
    ];
    for (const [name, answer, fix, next, detail] of cases) {
      cleanup(); rules = [{ match: "/contract/ideas", answer }];
      await boot();
      const box = await screen.findByTestId("failed-ideas");
      expect(within(box).getByTestId("fc-fixable").textContent, name).toMatch(fix);
      expect(within(box).getByTestId("fc-next").textContent, name).toMatch(next);
      fireEvent.click(within(box).getByText("Show details"));
      const d = within(box).getByTestId("fc-details").textContent ?? "";
      if (detail) expect(d, name).toMatch(detail); else expect(d, name).toMatch(/nothing more to show/);
      // a read changes nothing, and says nothing about a save
      expect(box.textContent, name).not.toMatch(/may or may not|not saved|saved/i);
      // no service text: a server's own words never reach the card
      expect(box.textContent, name).not.toMatch(/permission denied|please sign in|internal/);
    }
  });
  it("a read that never answers: its request is aborted at the limit (it holds no connection) and the card says the server did not answer in time", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    rules = [{ match: "/contract/ideas", answer: () => new Promise<Response>(() => {}) }];
    render(<App />);
    await waitFor(() => expect(screen.queryByTestId("card-research")).toBeTruthy());
    await advanceFake(READ_TIMEOUT_MS + 1000);
    const box = await screen.findByTestId("failed-ideas");
    expect(within(box).getByTestId("fc-fixable").textContent).toMatch(/did not answer in time/);
    const s = signals.filter((x) => x.url.endsWith("/contract/ideas")).map((x) => x.signal);
    expect(s.length).toBe(1);
    expect(s[0]?.aborted).toBe(true);
    fireEvent.click(within(box).getByText("Show details"));
    expect(within(box).getByTestId("fc-details").textContent).toMatch(/no answer after 20 s/);
  });
});

describe("Retry reads only that card, once, and keeps the card where it is", () => {
  it("Retry on one of three failing cards reads exactly that card's read again", async () => {
    fail(["docs", "ideas", "podcasts"]);
    await boot();
    const before = Object.fromEntries(Object.entries(READ_OF).map(([k, v]) => [k, count(v)]));
    rules = rules.filter((r) => r.match !== READ_OF.ideas);
    press("ideas");
    await waitFor(() => expect(screen.queryByTestId("failed-ideas")).toBeNull());
    for (const [k, v] of Object.entries(READ_OF)) expect(count(v) - before[k], k).toBe(k === "ideas" ? 1 : 0);
    expect(screen.getByTestId("failed-docs")).toBeTruthy();
    expect(screen.getByTestId("failed-podcasts")).toBeTruthy();
  });
  it("the button is locked from the first click: two clicks in one tick make one read", async () => {
    fail(["ideas"]);
    await boot();
    const b = within(failedBox("ideas")).getByTestId("fc-retry");
    const n = count(READ_OF.ideas);
    fireEvent.click(b); fireEvent.click(b);
    await waitFor(() => expect(count(READ_OF.ideas)).toBe(n + 1));
    await waitFor(() => expect((within(failedBox("ideas")).getByTestId("fc-retry") as HTMLButtonElement).disabled).toBe(false));
    expect(count(READ_OF.ideas)).toBe(n + 1);
  });
  it("the card stays while Retry reads (it says Retrying, it is not blanked to Loading) and a second failure keeps it, with the keyboard back on Retry", async () => {
    fail(["ideas"]);
    await boot();
    let release!: () => void;
    rules = [{ match: READ_OF.ideas, answer: () => new Promise<Response>((r) => { release = () => r(J({ error: "internal" }, 500)); }) }];
    const b = within(failedBox("ideas")).getByTestId("fc-retry");
    b.focus();
    fireEvent.click(b);
    await waitFor(() => expect(within(failedBox("ideas")).getByTestId("fc-retry").textContent).toBe("Retrying..."));
    expect(screen.queryByTestId("loading-ideas")).toBeNull();
    await waitFor(() => expect(release).toBeTypeOf("function"));
    release();
    await waitFor(() => expect(within(failedBox("ideas")).getByTestId("fc-retry").textContent).toBe("Retry"));
    await waitFor(() => expect(document.activeElement).toBe(within(failedBox("ideas")).getByTestId("fc-retry")));
  });
  it("when Retry works the keyboard goes to the card's title (the button it was on is gone)", async () => {
    ideas = [{ id: "i1", title: "ALPHA idea", status: "new", updated_at: iso(1000) }];
    fail(["ideas"]);
    await boot();
    rules = [];
    const b = within(failedBox("ideas")).getByTestId("fc-retry");
    b.focus();
    fireEvent.click(b);
    await waitFor(() => expect(within(screen.getByTestId("card-ideas")).getAllByTestId("row-idea")).toHaveLength(1));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("title-ideas")));
  });
  it("the claims sub-block of the library card fails and retries on its own, keyboard to its heading link", async () => {
    fail(["claims"]);
    await boot();
    expect(screen.getByTestId("card-library").contains(failedBox("claims"))).toBe(true);
    expect(within(failedBox("claims")).getByTestId("fc-what").textContent).toMatch(/claims that wait for a second source could not be read/);
    expect(screen.queryByTestId("failed-library")).toBeNull();
    rules = [];
    const b = within(failedBox("claims")).getByTestId("fc-retry");
    b.focus(); fireEvent.click(b);
    await waitFor(() => expect(screen.queryByTestId("failed-claims")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("title-claims")));
  });
});

describe("Retry asks who is signed in before it reads (the person and the page's epoch)", () => {
  const sameBefore = async () => { fail(["ideas"]); await boot(); const n = count(READ_OF.ideas); rules = []; return n; };
  it("the same person: it reads", async () => {
    const n = await sameBefore();
    press("ideas");
    await waitFor(() => expect(count(READ_OF.ideas)).toBe(n + 1));
  });
  it("a different person is signed in now: nothing is read, and the card says so", async () => {
    const n = await sameBefore();
    whoami = () => J({ subject_sub: "u-bob", actor_sub: "u-bob", name: "bob" });
    press("ideas");
    await waitFor(() => expect(screen.getByTestId("retry-blocked").textContent).toMatch(/different person is signed in now, so nothing was read/));
    expect(count(READ_OF.ideas)).toBe(n);
  });
  it("nobody is signed in (401): nothing is read; it is not worded as a different person", async () => {
    const n = await sameBefore();
    whoami = () => J({ error: "x" }, 401);
    press("ideas");
    await waitFor(() => expect(screen.getByTestId("retry-blocked").textContent).toMatch(/You are signed out, so nothing was read/));
    expect(screen.getByTestId("retry-blocked").textContent).not.toMatch(/different person/);
    expect(count(READ_OF.ideas)).toBe(n);
  });
  it("who is signed in cannot be read (500): nothing is read; it is not worded as a different person", async () => {
    const n = await sameBefore();
    whoami = () => J({ error: "x" }, 500);
    press("ideas");
    await waitFor(() => expect(screen.getByTestId("retry-blocked").textContent).toMatch(/could not say who is signed in just now, so nothing was read/));
    expect(screen.getByTestId("retry-blocked").textContent).not.toMatch(/different person/);
    expect(count(READ_OF.ideas)).toBe(n);
  });
  it("the page was reset while the answer was out (signing out and in again): nothing is read", async () => {
    const n = await sameBefore();
    whoami = async () => { resetState(); return J({ subject_sub: "u-alice", actor_sub: "u-alice", name: "alice" }); };
    press("ideas");
    await waitFor(() => expect(screen.getByTestId("retry-blocked").textContent).toMatch(/page was reset while you waited/));
    expect(count(READ_OF.ideas)).toBe(n);
  });
  it("a who-am-I that never answers: after its limit the button unlocks, nothing is read, and the card says it could not tell who is signed in", async () => {
    const n = await sameBefore();
    WHOAMI_LIMIT.ms = 80;
    whoami = () => new Promise<Response>(() => {});
    press("ideas");
    await waitFor(() => expect(screen.getByTestId("retry-blocked").textContent).toMatch(/could not say who is signed in just now, so nothing was read/));
    await waitFor(() => expect((within(failedBox("ideas")).getByTestId("fc-retry") as HTMLButtonElement).disabled).toBe(false));
    expect(count(READ_OF.ideas)).toBe(n);
    WHOAMI_LIMIT.ms = 10000;
  });
  it("a blocked Retry unlocks the button and a later Retry (same person) reads", async () => {
    const n = await sameBefore();
    whoami = () => J({ error: "x" }, 500);
    press("ideas");
    await waitFor(() => expect(screen.getByTestId("retry-blocked")).toBeTruthy());
    await waitFor(() => expect((within(failedBox("ideas")).getByTestId("fc-retry") as HTMLButtonElement).disabled).toBe(false));
    whoami = () => J({ subject_sub: "u-alice", actor_sub: "u-alice", name: "alice" });
    press("ideas");
    await waitFor(() => expect(count(READ_OF.ideas)).toBe(n + 1));
    await waitFor(() => expect(screen.queryByTestId("retry-blocked")).toBeNull());
  });
});

describe("nothing private reaches the page title or the browser's storage; no native list widget", () => {
  it("a private title planted in a document and an idea is never in document.title or any storage, failing or not", async () => {
    docs = [{ id: "a1", title: PRIVATE, path: "documents/p.md", updated: iso(1000), outbound_links: [] }];
    ideas = [{ id: "i1", title: PRIVATE, status: "new", updated_at: iso(1000) }];
    await boot();
    expect(document.body.textContent).toContain(PRIVATE);
    const look = async () => {
      expect(document.title).not.toContain(PRIVATE);
      expect(JSON.stringify({ ...window.localStorage, ...window.sessionStorage })).not.toContain(PRIVATE);
      const dbs = typeof indexedDB !== "undefined" && (indexedDB as any).databases ? await (indexedDB as any).databases() : [];
      expect(JSON.stringify(dbs)).not.toContain(PRIVATE);
    };
    await look();
    cleanup(); fail(["docs", "ideas"]); await boot(); await look();
  });
  it("no select or datalist in the Home, Chat and Ideas screens or in the failure components", async () => {
    const { readFileSync } = await import("node:fs");
    for (const f of ["screens/home/Home.tsx", "screens/chat/Chat.tsx", "screens/chat/AskFailure.tsx", "screens/ideas/Ideas.tsx", "components/failure/GuardedFailure.tsx", "components/failure/FailureCard.tsx"]) {
      expect(readFileSync(new URL("../src/" + f, import.meta.url), "utf8"), f).not.toMatch(/<select\b|<datalist\b/);
    }
  });
});

void act;
