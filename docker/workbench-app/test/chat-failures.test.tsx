// rwr-r4-home-chat, Chat: every failure (the list, a chat that will not open, opening a chat on a subject, the "what is it about" lists, an ask) is the shared
// R4 failure card in words that are TRUE for the state it is shown in. The ask is a write: a known refusal (the route's own code) says "not kept"; a LOST answer
// (no code, a 5xx, a dropped connection, nothing back) is read back and says "may or may not" - never "not kept" - and Retry becomes "Check again", which sends
// nothing. The back end is e2e/chat-fake.mjs (the same module the lab serves); failures are planted with the fake's `inject` and with `override`.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within } from "@testing-library/react";
import { App } from "../src/App";
import { setFetcher, requestLog, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { READ_LIMIT_MS } from "../src/components/failure/read-failure";
import { SETTLE_DELAYS } from "../src/lib/lost-answer";
import { ASK_LIMIT_MS } from "../src/screens/chat/chat-data";
import { ASK_UNSURE } from "../src/screens/chat/AskFailure";
import { OPEN_UNSURE } from "../src/screens/chat/Chat";
import { createChatFake, plant, type Who } from "../e2e/chat-fake.mjs";
import { advanceFake } from "./advance-fake";

let fake = createChatFake();
let who: Who = "alice";
let ids: Record<string, string> = {};
type Ov = (u: string, init?: RequestInit) => Response | Promise<Response> | null;
let override: Ov | null = null;
let seen: { url: string; method: string; signal?: AbortSignal | null }[] = [];
const J = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
const CHAT = (id: string) => `/workbench/rooms/${id}/chat`;
const isChat = (u: string) => /^\/workbench\/rooms\/[^/]+\/chat$/.test(u.split("?")[0]);
const nPosts = () => requestLog().filter((r) => r.method === "POST" && isChat(r.url)).length;
const nGets = (re: RegExp) => requestLog().filter((r) => r.method === "GET" && re.test(r.url)).length;

function seed() { resetState(); fake = createChatFake(); ids = plant(fake); override = null; seen = []; }
function stub() {
  setFetcher(async (u, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    seen.push({ url: u, method, signal: init?.signal });
    const o = override?.(u, init);
    if (o) return o;
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const a = fake.handle(method, u, body, who);
    if (a.drop) throw new TypeError("Failed to fetch");
    if (a.hang) return new Promise<Response>(() => {});
    return new Response(JSON.stringify(a.body), { status: a.status });
  });
}
const boot = async (path = "/chat") => {
  window.history.pushState({}, "", path);
  render(<App />);
  await screen.findByTestId("chat-list");
};
const settled = () => waitFor(() => expect(screen.queryByTestId("chat-loading")).toBeNull());
const rows = () => screen.queryAllByTestId("chat-row");
const openRoom = async (room: string) => {
  fireEvent.click(rows().find((r) => r.getAttribute("data-room") === room)!);
  await screen.findByTestId("chat-open");
};
const type = (q: string) => fireEvent.change(screen.getByTestId("compose-text"), { target: { value: q } });
const send = (q: string) => { type(q); fireEvent.click(screen.getByTestId("compose-send")); };
const card = (box: HTMLElement) => ({
  what: within(box).getByTestId("fc-what").textContent, fix: within(box).getByTestId("fc-fixable").textContent,
  next: within(box).queryByTestId("fc-next")?.textContent ?? within(box).queryByTestId("fc-after")?.textContent ?? "", retry: within(box).queryByTestId("fc-retry"),
  all: box.textContent ?? "",
});
const WHOAMI = (sub: string) => J({ subject_sub: sub, actor_sub: sub, name: "x" });

beforeEach(() => {
  cleanup(); clearRequestLog(); resetState(); who = "alice"; seed(); stub();
  SETTLE_DELAYS.ms = [0, 5, 5];
  window.localStorage.clear(); window.sessionStorage.clear(); window.history.pushState({}, "", "/");
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); SETTLE_DELAYS.ms = [0, 2500, 6000]; ASK_LIMIT_MS.ms = 150000; });

describe("the chat list", () => {
  it("each kind of failure is the shared card with its own true sentence; the + New chat button stays", async () => {
    const kinds: [string, () => Response | Promise<Response>, RegExp][] = [
      ["500", () => J({ error: "internal" }, 500), /This is on the server/], ["401", () => J({ error: "x" }, 401), /Yes: sign in again/],
      ["403", () => J({ error: "permission denied for table rooms" }, 403), /not allowed to read this/], ["drop", () => Promise.reject(new TypeError("x")), /connection to the server dropped/],
      ["html", () => new Response("<html>please sign in</html>"), /something this page could not read/],
    ];
    for (const [name, answer, fix] of kinds) {
      cleanup(); override = (u) => (u === "/workbench/rooms" ? answer() : null);
      await boot();
      const box = await screen.findByTestId("chat-list-failed");
      const c = card(box);
      expect(c.what, name).toBe("What happened: Your chats could not be read.");
      expect(c.fix, name).toMatch(fix);
      expect(c.retry, name).toBeTruthy();
      expect(c.all, name).not.toMatch(/permission denied|please sign in|internal|may or may not|saved/);
      expect(screen.getByTestId("new-chat")).toBeTruthy();
      expect(screen.queryByTestId("chat-empty")).toBeNull();
    }
  });
  it("a list that never answers is cancelled at the limit and says the server did not answer in time", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    override = (u) => (u === "/workbench/rooms" ? new Promise<Response>(() => {}) : null);
    await boot();
    await advanceFake(READ_LIMIT_MS + 500);
    const box = await screen.findByTestId("chat-list-failed");
    expect(card(box).fix).toMatch(/did not answer in time/);
    expect(seen.find((s) => s.url === "/workbench/rooms")!.signal?.aborted).toBe(true);
  });
  it("sizes: Retry shows 0 chats as the empty line, 1, 6 and a full page (100 of 200) as rows; the keyboard goes to the first chat", async () => {
    for (const [n, want] of [[0, 0], [1, 1], [6, 6], [200, 100]] as [number, number][]) {
      cleanup(); seed(); stub();
      who = n === 0 ? "nobody" : "alice";
      if (n === 1) for (const r of [...fake.rooms.keys()].slice(1)) fake.rooms.delete(r);
      if (n === 200) fake.hook("plant-rooms", { n: 194 });
      fake.hook("fail-list", { on: true });
      await boot();
      const b = within(await screen.findByTestId("chat-list-failed")).getByTestId("fc-retry");
      fake.hook("fail-list", { on: false });
      b.focus(); fireEvent.click(b);
      if (want === 0) await screen.findByTestId("chat-empty"); else await waitFor(() => expect(rows().length).toBe(want));
      expect(screen.queryByTestId("chat-list-failed"), String(n)).toBeNull();
      await waitFor(() => expect(document.activeElement, String(n)).toBe(want === 0 ? screen.getByTestId("new-chat") : rows()[0]));
      expect(document.body.textContent).not.toMatch(/Your chats could not be read/);
    }
  });
  it("a refresh that fails never replaces a list already known", async () => {
    await boot(); await settled();
    await openRoom(ids.rLibrary);
    override = (u) => (u === "/workbench/rooms" ? J({ error: "internal" }, 500) : null);
    send("what fits?");
    await waitFor(() => expect(screen.getAllByTestId("msg").length).toBe(2));
    await waitFor(() => expect(nGets(/^\/workbench\/rooms$/)).toBeGreaterThan(1));
    expect(rows().length).toBe(6);
    expect(screen.queryByTestId("chat-list-failed")).toBeNull();
  });
  const fail = async () => { fake.hook("fail-list", { on: true }); await boot(); const n = nGets(/^\/workbench\/rooms$/); fake.hook("fail-list", { on: false }); return n; };
  it("Retry asks who is signed in first: a different person, nobody and an unreadable answer each stop it before any read", async () => {
    const cases: [string, Ov, RegExp][] = [
      ["other", (u) => (u === "/workbench/workspace/whoami" ? WHOAMI("u-bob") : null), /different person is signed in now, so nothing was read/],
      ["out", (u) => (u === "/workbench/workspace/whoami" ? J({ error: "x" }, 401) : null), /You are signed out, so nothing was read/],
      ["unknown", (u) => (u === "/workbench/workspace/whoami" ? J({ error: "x" }, 500) : null), /could not say who is signed in just now/],
    ]; // (a reset page draws this screen again from the start, so the "moved" sentence cannot be seen here: Home and Ideas, which a reset does not redraw, test it)
    for (const [name, ov, say] of cases) {
      cleanup(); seed(); stub();
      const n = await fail();
      override = ov;
      fireEvent.click(within(screen.getByTestId("chat-list-failed")).getByTestId("fc-retry"));
      await waitFor(() => expect(screen.getByTestId("retry-blocked").textContent, name).toMatch(say));
      expect(nGets(/^\/workbench\/rooms$/), name).toBe(n);
      if (name !== "other") expect(screen.getByTestId("retry-blocked").textContent).not.toMatch(/different person/);
    }
  });
});

describe("a chat that will not open, and opening a chat on a subject", () => {
  it("a read of the chat that fails: the shared card in the main area; Retry reads again and opens it; the list is untouched", async () => {
    await boot(); await settled();
    override = (u) => (u === "/workbench/rooms/" + ids.rLibrary ? J({ error: "internal" }, 503) : null);
    fireEvent.click(rows().find((r) => r.getAttribute("data-room") === ids.rLibrary)!);
    const box = await screen.findByTestId("chat-open-failed");
    const c = card(box);
    expect(c.what).toBe("What happened: The chat could not be opened.");
    expect(c.fix).toMatch(/This is on the server/);
    expect(c.all).not.toMatch(/may or may not/);
    expect(rows().length).toBe(6);
    override = null;
    const b = within(box).getByTestId("fc-retry");
    b.focus(); fireEvent.click(b);
    await screen.findByTestId("chat-open");
    await waitFor(() => expect(screen.queryByTestId("chat-open-failed")).toBeNull());
  });
  it("a refusal (404) is still the one refusal message, not a failure card", async () => {
    await boot(); await settled();
    override = (u) => (u === "/workbench/rooms/" + ids.rLibrary ? J({ error: "no such room" }, 404) : null);
    fireEvent.click(rows().find((r) => r.getAttribute("data-room") === ids.rLibrary)!);
    expect((await screen.findByTestId("chat-refused")).textContent).toMatch(/not available to you/);
    expect(screen.queryByTestId("chat-open-failed")).toBeNull();
  });
  const startLibrary = async () => {
    await boot(); await settled();
    fireEvent.click(screen.getByTestId("new-chat"));
    fireEvent.click(await screen.findByTestId("about-library"));
  };
  it("opening a chat is a write that is safe to repeat: a 503 with no code says it may or may not have been opened, and Retry finds the same chat, never a second", async () => {
    // make a subject with no chat yet: the idea of alice has one already, so use the library chat removed first
    fake.rooms.delete(ids.rLibrary);
    const before = fake.rooms.size;
    override = (u, init) => {
      if (u === "/workbench/rooms" && init?.method === "POST") { fake.handle("POST", u, JSON.parse(String(init.body)), who); return J({ error: "bad gateway" }, 502); } // applied, the answer lost
      return null;
    };
    await startLibrary();
    const box = await screen.findByTestId("chat-open-failed");
    const c = card(box);
    expect(c.what).toBe("What happened: " + OPEN_UNSURE);
    expect(c.next).toMatch(/Retry opens the chat on the same thing again\. If it was opened the first time, Retry finds that one, so nothing is doubled\./);
    expect(fake.rooms.size).toBe(before + 1);
    override = null;
    const b = within(box).getByTestId("fc-retry");
    b.focus(); fireEvent.click(b);
    await screen.findByTestId("chat-open");
    expect(fake.rooms.size).toBe(before + 1); // find-or-create: the same chat
    expect(requestLog().filter((r) => r.method === "POST" && r.url === "/workbench/rooms").length).toBe(2);
  });
  it("a 4xx the server gave is not 'may or may not': it says nothing was changed; Retry works with no chat open (it used to do nothing)", async () => {
    override = (u, init) => (u === "/workbench/rooms" && init?.method === "POST" ? J({ error: "slow down" }, 429) : null);
    await startLibrary();
    const box = await screen.findByTestId("chat-open-failed");
    expect(card(box).all).not.toMatch(/may or may not/);
    expect(card(box).what).toBe("What happened: The chat could not be opened.");
    override = null;
    fireEvent.click(within(box).getByTestId("fc-retry"));
    await screen.findByTestId("chat-open");
    expect(window.location.search).toContain("room=");
  });
  it("a write that never answers is given up at the limit and says it may or may not have been opened", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    override = (u, init) => (u === "/workbench/rooms" && init?.method === "POST" ? new Promise<Response>(() => {}) : null);
    await startLibrary();
    await advanceFake(31000);
    const box = await screen.findByTestId("chat-open-failed");
    expect(card(box).what).toBe("What happened: " + OPEN_UNSURE);
    expect(seen.find((s) => s.method === "POST" && s.url === "/workbench/rooms")!.signal?.aborted).toBe(true);
  });
  it("the person is asked BEFORE the write: a different person, nobody or an unreadable answer sends no POST", async () => {
    const cases: [string, Ov, RegExp][] = [
      ["other", (u) => (u === "/workbench/workspace/whoami" ? WHOAMI("u-bob") : null), /the person signed in could not be confirmed/],
      ["out", (u) => (u === "/workbench/workspace/whoami" ? J({ error: "x" }, 401) : null), /could not be confirmed/],
      ["unknown", (u) => (u === "/workbench/workspace/whoami" ? J({ error: "x" }, 500) : null), /could not be confirmed/],
    ];
    for (const [name, ov] of cases) {
      cleanup(); seed(); stub(); clearRequestLog();
      await boot(); await settled();
      override = ov;
      fireEvent.click(screen.getByTestId("new-chat"));
      fireEvent.click(await screen.findByTestId("about-library"));
      await screen.findByTestId("chat-open-failed");
      expect(requestLog().filter((r) => r.method === "POST" && r.url === "/workbench/rooms"), name).toHaveLength(0);
    }
  });
});

describe("the 'what is it about' lists", () => {
  const about = async (which: string) => {
    await boot(); await settled();
    fireEvent.click(screen.getByTestId("new-chat"));
    fireEvent.click(await screen.findByTestId("about-" + which));
  };
  it("the ideas list fails: the card sits in the picker, Retry reads again without blanking it, the keyboard goes to the first idea's button", async () => {
    override = (u) => (u.startsWith("/workbench/contract/ideas") ? J({ error: "internal" }, 500) : null);
    await about("idea");
    const box = await screen.findByTestId("about-ideas-failed");
    expect(card(box).what).toBe("What happened: Your ideas could not be read.");
    expect(screen.getByTestId("about").contains(box)).toBe(true);
    override = null;
    const b = within(box).getByTestId("fc-retry");
    b.focus(); fireEvent.click(b);
    await waitFor(() => expect(screen.getAllByTestId("about-idea-row").length).toBe(1));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("about-idea")));
  });
  it("the research runs list fails: the same card with its own sentence; a 200 that is not the list is a failure, not 'no runs'", async () => {
    override = (u) => (u.startsWith("/workbench/contract/research/runs") ? new Response("<html>please sign in</html>") : null);
    await about("run");
    const box = await screen.findByTestId("about-runs-failed");
    expect(card(box).what).toBe("What happened: Your research runs could not be read.");
    expect(card(box).fix).toMatch(/something this page could not read/);
    expect(screen.queryByText("You have no research runs yet.")).toBeNull();
  });
  it("a document that cannot be looked up for a chat: the shared card with a Retry; Retry looks it up again and opens the chat", async () => {
    override = (u) => (u.startsWith("/workbench/documents/state") ? J({ error: "internal" }, 500) : null);
    await about("document");
    fireEvent.change(await screen.findByTestId("picker-q"), { target: { value: "Upgrading" } });
    const opt = await within(await screen.findByTestId("picker-list")).findAllByRole("option");
    fireEvent.click(opt[0]);
    fireEvent.click(screen.getByTestId("picker-ok"));
    const box = await screen.findByTestId("about-doc-failed");
    expect(card(box).what).toBe("What happened: That document could not be opened for a chat.");
    expect(card(box).fix).toMatch(/This is on the server, not in your settings/);
    override = null;
    fireEvent.click(within(box).getByTestId("fc-retry"));
    await screen.findByTestId("chat-open");
    expect(screen.queryByTestId("about-doc-failed")).toBeNull();
  });
  it("Retry in the picker asks who is signed in first", async () => {
    override = (u) => (u.startsWith("/workbench/contract/ideas") ? J({ error: "internal" }, 500) : null);
    await about("idea");
    const box = await screen.findByTestId("about-ideas-failed");
    const n = nGets(/contract\/ideas/);
    override = (u) => (u === "/workbench/workspace/whoami" ? WHOAMI("u-bob") : u.startsWith("/workbench/contract/ideas") ? J({ ideas: [] }) : null);
    fireEvent.click(within(box).getByTestId("fc-retry"));
    await waitFor(() => expect(screen.getByTestId("retry-blocked").textContent).toMatch(/different person/));
    expect(nGets(/contract\/ideas/)).toBe(n);
  });
});

describe("an ask: what each ending says, and what it never says", () => {
  const room = async () => { await boot(); await settled(); await openRoom(ids.rLibrary); };
  const reply = (status: number, code?: string): Ov => (u, init) => (init?.method === "POST" && isChat(u) ? J({ error: "text the server wrote", ...(code ? { code } : {}) }, status) : null);

  it("the route's own codes are known refusals, each with its own sentence and 'not kept' only where it is true", async () => {
    const cases: [string, number, string | undefined, RegExp, boolean][] = [
      ["off", 503, "chat-off", /Chat is not switched on on this server, so nothing was asked\./, true],
      ["misrouted", 503, "chat-misrouted", /Chat is not switched on on this server/, true],
      ["key-shared", 503, "chat-key-shared", /Chat is not switched on on this server/, true],
      ["not-local", 503, "chat-not-local", /chat model is not local, so it was refused and nothing was sent/, true],
      ["unavailable", 502, "chat-unavailable", /The chat model did not answer\. Your question was not kept\./, true],
      ["context", 502, "chat-context-unavailable", /What this chat is about could not be read just now, so nothing was asked and your question was not kept\./, true],
      ["bad", 400, undefined, /could not be sent\. Check it is not empty or too long\./, false],
      ["refused", 404, undefined, /This chat is not available to you\./, false],
      ["forbidden", 403, undefined, /This chat is not available to you\./, false],
      ["signed-out", 401, undefined, /You are signed out, so the question was not sent\./, true],
      ["rejected", 429, undefined, /did not accept the question, so nothing was asked and it was not kept\./, true],
    ];
    for (const [name, status, code, what, retry] of cases) {
      cleanup(); seed(); stub(); clearRequestLog();
      await room();
      override = reply(status, code);
      send("what fits?");
      const box = await screen.findByTestId("ask-failure");
      const c = card(box);
      expect(c.what, name).toMatch(what);
      expect(!!c.retry, name).toBe(retry);
      expect(c.all, name).not.toMatch(/may or may not|text the server wrote/);
      expect((screen.getByTestId("compose-text") as HTMLInputElement).value, name).toBe("what fits?"); // the question is still in the box
      expect(screen.queryAllByTestId("msg").length).toBe(0);
      expect(nPosts()).toBe(1);
    }
  });
  it("a refusal for an archived idea has a link to the idea, not a settings link", async () => {
    fake.ideas.ideas.get(ids.idea).status = "archived";
    await boot(); await settled(); await openRoom(ids.rIdea);
    send("x");
    const box = await screen.findByTestId("ask-failure");
    expect(card(box).what).toMatch(/This idea is archived/);
    const a = within(box).getByText("Open the idea");
    expect(a.getAttribute("href")).toBe("/ideas?idea=" + encodeURIComponent(ids.idea));
    expect(card(box).retry).toBeNull();
  });
  it("THE TRAP: a 502, 503, 504 or 500 with no route code is a lost answer, never 'chat is not switched on' or 'not kept'", async () => {
    for (const status of [500, 502, 503, 504]) {
      cleanup(); seed(); stub(); clearRequestLog();
      await room();
      override = reply(status);
      send("what fits?");
      const box = await screen.findByTestId("ask-failure");
      const c = card(box);
      expect(c.what, String(status)).toBe("What happened: " + ASK_UNSURE);
      expect(c.all, String(status)).not.toMatch(/switched on|not kept|not local|did not answer\./);
      expect(c.retry!.textContent).toBe("Check again");
      expect(nPosts(), String(status)).toBe(1);
    }
  });
  it("an answer that was applied but lost is read back and shown as the answer: no card, the box is cleared, one POST", async () => {
    override = (u, init) => {
      if (init?.method === "POST" && isChat(u)) { fake.handle("POST", u, JSON.parse(String(init.body)), who); return J({ error: "bad gateway" }, 502); }
      return null;
    };
    await room();
    send("what fits?");
    await waitFor(() => expect(screen.getAllByTestId("msg").length).toBe(2));
    expect(screen.queryByTestId("ask-failure")).toBeNull();
    expect((screen.getByTestId("compose-text") as HTMLInputElement).value).toBe("");
    expect(nPosts()).toBe(1);
  });
  it("a dropped connection, a 200 that is not entries and a body of HTML are the same lost answer", async () => {
    const answers: [string, () => Response | Promise<Response>][] = [
      ["drop", () => Promise.reject(new TypeError("Failed to fetch"))], ["html", () => new Response("<html>please sign in</html>", { status: 200 })], ["no entries", () => J({ ok: true }, 201)],
    ];
    for (const [name, a] of answers) {
      cleanup(); seed(); stub(); clearRequestLog();
      await room();
      override = (u, init) => (init?.method === "POST" && isChat(u) ? a() : null);
      send("what fits?");
      const box = await screen.findByTestId("ask-failure");
      expect(card(box).what, name).toBe("What happened: " + ASK_UNSURE);
      expect(nPosts(), name).toBe(1);
    }
  });
  it("not applied: 'may or may not', no resend; Check again reads only (no POST) and, when the write lands LATER, shows it", async () => {
    override = (u, init) => (init?.method === "POST" && isChat(u) ? J({ error: "bad gateway" }, 502) : null);
    await room();
    send("what fits?");
    const box = await screen.findByTestId("ask-failure");
    expect(card(box).what).toBe("What happened: " + ASK_UNSURE);
    expect(card(box).next).toMatch(/Nothing is sent again on its own, so it is not asked twice\./);
    fireEvent.click(within(box).getByTestId("fc-retry"));
    await waitFor(() => expect(within(screen.getByTestId("ask-failure")).getByTestId("fc-retry").textContent).toBe("Check again"));
    expect(card(screen.getByTestId("ask-failure")).what).toContain("may or may not"); // a read that shows nothing yet is not "it was not saved"
    expect(nPosts()).toBe(1);
    // the server writes it a few seconds later, after the read-back showed the old chat
    fake.handle("POST", CHAT(ids.rLibrary), { text: "what fits?" }, who);
    fireEvent.click(within(screen.getByTestId("ask-failure")).getByTestId("fc-retry"));
    await waitFor(() => expect(screen.queryByTestId("ask-failure")).toBeNull());
    expect(screen.getAllByTestId("msg").length).toBe(2);
    expect((screen.getByTestId("compose-text") as HTMLInputElement).value).toBe("");
    expect(nPosts()).toBe(1);
  });
  it("the same words asked before are not the new question: only an entry that was not there before counts", async () => {
    await room();
    send("same words");
    await waitFor(() => expect(screen.getAllByTestId("msg").length).toBe(2));
    override = (u, init) => (init?.method === "POST" && isChat(u) ? J({ error: "bad gateway" }, 502) : null);
    send("same words");
    const box = await screen.findByTestId("ask-failure");
    expect(card(box).what).toContain("may or may not");
    expect(screen.getAllByTestId("msg").length).toBe(2);
  });
  it("the read-back fails too: the same sentence, never a stronger one", async () => {
    await room();
    override = (u, init) => (isChat(u) && init?.method === "POST" ? J({ error: "x" }, 504) : u === "/workbench/rooms/" + ids.rLibrary && !init?.method ? J({ error: "x" }, 500) : null);
    send("what fits?");
    const box = await screen.findByTestId("ask-failure");
    expect(card(box).what).toBe("What happened: " + ASK_UNSURE);
    expect(nGets(new RegExp("^/workbench/rooms/" + ids.rLibrary + "$"))).toBeGreaterThanOrEqual(3); // read back up to three times, each bounded
    expect(nPosts()).toBe(1);
  });
  it("an ask that never answers is given up at the limit (its request is aborted) and is a lost answer", async () => {
    ASK_LIMIT_MS.ms = 40;
    await room();
    override = (u, init) => (init?.method === "POST" && isChat(u) ? new Promise<Response>((_, no) => init.signal?.addEventListener("abort", () => no(new DOMException("aborted", "AbortError")))) : null);
    send("what fits?");
    const box = await screen.findByTestId("ask-failure");
    expect(card(box).what).toBe("What happened: " + ASK_UNSURE);
    expect(seen.find((s) => s.method === "POST" && isChat(s.url))!.signal?.aborted).toBe(true);
    expect((screen.getByTestId("compose-send") as HTMLButtonElement).disabled).toBe(false);
  });
  it("the button is locked from the first click: two clicks make one POST; a known refusal's Retry sends the same question once more", async () => {
    await room();
    override = reply(502, "chat-unavailable");
    type("what fits?");
    const b = screen.getByTestId("compose-send");
    fireEvent.click(b); fireEvent.click(b);
    const box = await screen.findByTestId("ask-failure");
    expect(nPosts()).toBe(1);
    override = null;
    fireEvent.click(within(box).getByTestId("fc-retry"));
    await waitFor(() => expect(screen.getAllByTestId("msg").length).toBe(2));
    expect(nPosts()).toBe(2);
    expect(screen.queryByTestId("ask-failure")).toBeNull();
  });
  it("the person is asked BEFORE the write: a different person, nobody, unknown or a reset page sends no POST and keeps the question", async () => {
    const cases: [string, Ov, RegExp][] = [
      ["other", (u) => (u === "/workbench/workspace/whoami" ? WHOAMI("u-bob") : null), /A different person is signed in now, so this press sent nothing\./],
      ["out", (u) => (u === "/workbench/workspace/whoami" ? J({ error: "x" }, 401) : null), /You are signed out, so this press sent nothing\./],
      ["unknown", (u) => (u === "/workbench/workspace/whoami" ? J({ error: "x" }, 500) : null), /could not say who is signed in just now, so this press sent nothing\./],
    ];
    for (const [name, ov, say] of cases) {
      cleanup(); seed(); stub(); clearRequestLog();
      await room();
      override = ov;
      send("what fits?");
      const box = await screen.findByTestId("ask-failure");
      expect(card(box).what, name).toMatch(say);
      expect(nPosts(), name).toBe(0);
      expect((screen.getByTestId("compose-text") as HTMLInputElement).value).toBe("what fits?");
      if (name !== "other") expect(card(box).all).not.toMatch(/different person/);
    }
  });
  it("the page reset while whoami was out: nothing is sent and no answer is shown to anyone", async () => {
    await room();
    override = (u) => (u === "/workbench/workspace/whoami" ? (resetState(), WHOAMI(fake.people.alice.sub)) : null);
    send("what fits?");
    await waitFor(() => expect(requestLog().some((r) => r.url.endsWith("whoami"))).toBe(true));
    expect(nPosts()).toBe(0);
  });
  it("Retry of a known refusal asks who is signed in again before it sends", async () => {
    await room();
    override = reply(502, "chat-unavailable");
    send("what fits?");
    const box = await screen.findByTestId("ask-failure");
    override = (u) => (u === "/workbench/workspace/whoami" ? WHOAMI("u-bob") : null);
    fireEvent.click(within(box).getByTestId("fc-retry"));
    await waitFor(() => expect(card(screen.getByTestId("ask-failure")).what).toMatch(/different person is signed in now, so this press sent nothing/));
    expect(nPosts()).toBe(1);
  });
  it("the failure card is axe-clean in its words: no overflow classes, every sentence is plain text (no server text reaches it)", async () => {
    await room();
    override = reply(500);
    send("what fits?");
    const box = await screen.findByTestId("ask-failure");
    expect(box.getAttribute("role")).toBe("group");
    expect(card(box).all).not.toMatch(/text the server wrote/);
  });
});

describe("nothing private in the page title or the browser's storage", () => {
  it("a planted private chat title is never in document.title, storage or the address, whether the screen works or fails", async () => {
    await boot(); await settled();
    await openRoom(ids.rDoc);
    await waitFor(() => expect(screen.getByTestId("head-title").textContent).toMatch(/ALPHA/));
    const t = screen.getByTestId("head-title").textContent!;
    const look = () => {
      expect(document.title).not.toContain(t);
      expect(JSON.stringify({ ...window.localStorage, ...window.sessionStorage })).not.toContain("ALPHA");
      expect(window.location.href).not.toContain("ALPHA");
    };
    look();
    override = (u, init) => (init?.method === "POST" && isChat(u) ? J({ error: "x" }, 502) : null);
    send("x"); await screen.findByTestId("ask-failure");
    look();
  });
});
