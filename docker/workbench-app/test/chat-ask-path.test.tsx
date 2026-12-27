// rwr-r4-home-chat round 3 (the second independent test's faults): EVERY AWAIT between "the person presses Send / Retry / Check again" and the end, against
// every event that can happen while it is out. Points: the who-am-I before a send, the POST, the read back after a lost answer, the who-am-I and the read of
// "Check again", and the who-am-I and the read of a Send with the same words while a maybe stands. Events: never answers, fails, another person, signed out and
// in, change of chat (and back), the screen left (and back), the text changed. Each cell says how many POSTs leave the page and what the person sees.
// Also: nothing is read between the person check and the POST, and a sent question and a draft survive a change of chat without appearing in another one.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within, act } from "@testing-library/react";
import { App } from "../src/App";
import { setFetcher, requestLog, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { navigate } from "../src/lib/router";
import { READ_BACK_MS, SETTLE_DELAYS } from "../src/lib/lost-answer";
import { WHOAMI_LIMIT } from "../src/screens/document-editor/editor-data";
import { ASK_LIMIT_MS } from "../src/screens/chat/chat-data";
import { createChatFake, plant, type Who } from "../e2e/chat-fake.mjs";

let fake = createChatFake();
let who: Who = "alice";
let ids: Record<string, string> = {};
const J = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
const isChat = (u: string) => /^\/workbench\/rooms\/[^/]+\/chat$/.test(u.split("?")[0]);
const nPosts = () => requestLog().filter((r) => r.method === "POST" && isChat(r.url)).length;
type Kind = "who" | "post" | "read";
const kindOf = (u: string, method: string): Kind | null =>
  u === "/workbench/workspace/whoami" ? "who" : method === "POST" && isChat(u) ? "post" : method === "GET" && u === "/workbench/rooms/" + ids.rLibrary ? "read" : null;

// the gate: the first request of a kind after it is armed is held until the test lets it go (or for ever)
type Gate = { kind: Kind; hit: boolean; go: (answer?: Response) => void; stick: boolean };
let gate: Gate | null = null;
let lose = false;                 // every POST is lost and not applied (a 502 with no code)
const serve = (u: string, method: string, init?: RequestInit) => {
  if (lose && method === "POST" && isChat(u)) return J({ error: "bad gateway" }, 502);
  const a = fake.handle(method, u, init?.body ? JSON.parse(String(init.body)) : undefined, u === "/workbench/workspace/whoami" && !init?.signal ? "alice" : who);
  return J(a.body, a.status);
};
const arm = (kind: Kind): Gate => (gate = { kind, hit: false, stick: false, go: () => {} });
function stub() {
  setFetcher((u, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const g = gate;
    // the shell's own 30 s who-am-I poll (it sends no abort signal) is never held and never answered as another person: a slow builder reaches it
    if (g && kindOf(u, method) === g.kind && (g.kind !== "who" || init?.signal) && (!g.hit || g.stick)) {
      g.hit = true;
      return new Promise<Response>((res) => { g.go = (answer) => { gate = null; res(answer ?? serve(u, method, init)); }; });
    }
    return Promise.resolve(serve(u, method, init));
  });
}

const rows = () => screen.queryAllByTestId("chat-row");
const openRoom = async (room: string) => {
  fireEvent.click(rows().find((r) => r.getAttribute("data-room") === room)!);
  await waitFor(() => expect(window.location.search).toContain(room));
  await screen.findByTestId("chat-open");
};
const boot = async () => {
  window.history.pushState({}, "", "/chat");
  render(<App />);
  await screen.findByTestId("chat-list");
  await waitFor(() => expect(screen.queryByTestId("chat-loading")).toBeNull());
  await openRoom(ids.rLibrary);
};
const box = () => screen.getByTestId("compose-text") as HTMLInputElement;
const type = (q: string) => fireEvent.change(box(), { target: { value: q } });
const press = () => fireEvent.click(screen.getByTestId("compose-send"));
const card = () => screen.queryByTestId("ask-failure");
const cardText = () => card()?.textContent ?? "";
const note = () => screen.queryByTestId("ask-check-note")?.textContent ?? "";
const button = () => within(card()!).getByTestId("fc-retry") as HTMLButtonElement;
const msgs = () => screen.queryAllByTestId("msg").length;
const idle = () => waitFor(() => { expect(box().disabled).toBe(false); expect(document.querySelector('[aria-busy="true"]')).toBeNull(); });
const hit = (g: Gate) => waitFor(() => expect(g.hit).toBe(true));
const tick = () => act(async () => { await new Promise((r) => setTimeout(r, 40)); });

beforeEach(() => {
  cleanup(); clearRequestLog(); resetState(); who = "alice"; fake = createChatFake(); ids = plant(fake); gate = null; lose = false; stub();
  SETTLE_DELAYS.ms = [0, 5, 5];
  window.localStorage.clear(); window.sessionStorage.clear(); window.history.pushState({}, "", "/");
});
afterEach(() => { SETTLE_DELAYS.ms = [0, 2500, 6000]; WHOAMI_LIMIT.ms = 10000; ASK_LIMIT_MS.ms = 150000; READ_BACK_MS.ms = 12000; vi.restoreAllMocks(); });

describe("nothing is asynchronous between the person check and the POST", () => {
  it("a Send makes the who-am-I and then the POST, with no read of the chat between them", async () => {
    await boot();
    clearRequestLog();
    type("what fits?"); press();
    await waitFor(() => expect(msgs()).toBe(2));
    const log = requestLog().map((r) => r.method + " " + r.url);
    const post = log.findIndex((l) => l.startsWith("POST ") && l.endsWith("/chat"));
    expect(log.slice(0, post)).toEqual(["GET /workbench/workspace/whoami"]);
  });
});

describe("a Check again whose read fails never says the chat was read", () => {
  it("every try fails: the note says it could not be read", async () => {
    await boot();
    lose = true;
    type("what fits?"); press();
    await screen.findByTestId("ask-failure");
    await idle();
    const inner = serve;
    setFetcher(async (u, init) => (u === "/workbench/rooms/" + ids.rLibrary ? J({ error: "internal" }, 500) : inner(u, (init?.method ?? "GET").toUpperCase(), init)));
    fireEvent.click(button());
    await waitFor(() => expect(note()).toMatch(/could not be read just now/));
    expect(note()).not.toMatch(/was read just now|not in it yet/);
    expect(nPosts()).toBe(1);
  });
});

// the server wrote the question (its answer never reached the page)
const land = () => fake.handle("POST", "/workbench/rooms/" + ids.rLibrary + "/chat", { text: "what fits?" }, who);

describe("a lost question that landed while the person was elsewhere: on return there is no card and the box is clear", () => {
  const lost = async () => { await boot(); lose = true; type("what fits?"); press(); await screen.findByTestId("ask-failure"); await idle(); };
  const other = () => openRoom(rows().find((r) => r.getAttribute("data-room") !== ids.rLibrary)!.getAttribute("data-room")!);
  const leave = async () => { await act(async () => { navigate("/ideas"); }); await screen.findByTestId("ideas"); await act(async () => { navigate("/chat?room=" + ids.rLibrary); }); await screen.findByTestId("chat-open"); };
  for (const [how, away, back] of [["another chat and back", other, () => openRoom(ids.rLibrary)], ["another screen and back", async () => { await act(async () => { navigate("/ideas"); }); await screen.findByTestId("ideas"); }, async () => { await act(async () => { navigate("/chat?room=" + ids.rLibrary); }); await screen.findByTestId("chat-open"); }]] as const) {
    it(how, async () => {
      await lost();
      await away();
      land();
      await back();
      await waitFor(() => expect(msgs()).toBe(2));
      expect(card()).toBeNull();
      expect(box().value).toBe("");
      expect(nPosts()).toBe(1);
    });
  }
  it("a draft typed after the question stays when it is found on return", async () => {
    await lost();
    type("my next thought");
    await other(); land(); await openRoom(ids.rLibrary);
    await waitFor(() => expect(msgs()).toBe(2));
    expect(card()).toBeNull();
    expect(box().value).toBe("my next thought");
  });
  it("not landed: on return the card stands but no longer says the chat was 'read just now'", async () => {
    await lost();
    fireEvent.click(button());
    await waitFor(() => expect(note()).toMatch(/not in it yet/));
    await leave();
    await waitFor(() => expect(card()).toBeTruthy());
    expect(note()).toBe("");
    expect(box().value).toBe("what fits?");
  });
});

// ---------- the table ----------
type Point = "send.who" | "send.post" | "send.back" | "check.who" | "check.read" | "same.who" | "same.read";
type Event = "never" | "fails" | "person" | "reset" | "chat" | "page" | "text" | "reread";
const EVENTS: Event[] = ["never", "fails", "person", "reset", "chat", "page", "text", "reread"];
// "reread": while the await is out the person leaves the chat and comes back, so the chat is read again; where a POST had been made it has landed by then

// bring the screen to the await: returns the gate that is holding it
// `short` shortens the limit of the wait the point is about, just before the action that starts it (a limit is read when its wait starts)
async function reach(p: Point, short: () => void): Promise<Gate> {
  await boot();
  if (p === "send.who" || p === "send.post") {
    short();
    const g = arm(p === "send.who" ? "who" : "post");
    type("what fits?"); press();
    await hit(g);
    return g;
  }
  lose = true;
  if (p === "send.back") {
    short();
    const g = arm("read");
    type("what fits?"); press();
    await hit(g);
    return g;
  }
  type("what fits?"); press();
  await screen.findByTestId("ask-failure");
  await idle();
  if (p === "check.who" || p === "check.read") {
    short();
    const g = arm(p === "check.who" ? "who" : "read");
    fireEvent.click(button());
    await hit(g);
    return g;
  }
  lose = false; // the second send would go through
  short();
  const g = arm(p === "same.who" ? "who" : "read");
  press();
  await hit(g);
  return g;
}

type Want = { posts: number; see?: RegExp; note?: RegExp; box?: string; msgs?: number; none?: boolean };
const SENT = 2; // a question and its answer
const W: Record<Point, Record<Event, Want>> = {
  "send.who": {
    never: { posts: 0, see: /could not say who is signed in just now, so this press sent nothing/, box: "what fits?" },
    fails: { posts: 0, see: /could not say who is signed in just now, so this press sent nothing/, box: "what fits?" },
    person: { posts: 0, see: /A different person is signed in now, so this press sent nothing/, box: "what fits?" },
    reset: { posts: 0, none: true, box: "" },
    chat: { posts: 1, msgs: SENT, box: "", none: true },
    page: { posts: 1, msgs: SENT, box: "", none: true },
    text: { posts: 1, msgs: SENT, box: "my next thought", none: true },
    reread: { posts: 1, msgs: SENT, box: "", none: true },
  },
  "send.post": {
    never: { posts: 1, see: /may or may not[\s\S]*did not answer within the time/, note: /not in it yet/, box: "what fits?" },
    fails: { posts: 1, see: /may or may not[\s\S]*answered with an error/, note: /not in it yet/, box: "what fits?" },
    person: { posts: 1, see: /This chat is not available to you/, box: "what fits?" }, // the server refused the other person's session
    reset: { posts: 1, none: true, box: "" },
    chat: { posts: 1, msgs: SENT, box: "", none: true },
    page: { posts: 1, msgs: SENT, box: "", none: true },
    text: { posts: 1, msgs: SENT, box: "my next thought", none: true },
    reread: { posts: 1, msgs: SENT, box: "", none: true },
  },
  "send.back": {
    never: { posts: 1, see: /may or may not/, note: /not in it yet/, box: "what fits?" },        // the first read is given up, the next one answers
    fails: { posts: 1, see: /may or may not/, note: /not in it yet/, box: "what fits?" },
    person: { posts: 1, see: /may or may not/, note: /not in it yet|could not be read/, box: "what fits?" },
    reset: { posts: 1, none: true, box: "" },
    chat: { posts: 1, see: /may or may not/, note: /^$/, box: "what fits?" }, // the chat was read again on return: that note is out of date
    page: { posts: 1, see: /may or may not/, note: /^$/, box: "what fits?" }, // the chat was read again on return: that note is out of date
    text: { posts: 1, see: /may or may not/, note: /not in it yet/, box: "my next thought" },
    reread: { posts: 1, msgs: SENT, box: "", none: true },
  },
  "check.who": {
    never: { posts: 1, see: /may or may not/, note: /could not say who is signed in just now, so the chat was not read/, box: "what fits?" },
    fails: { posts: 1, see: /may or may not/, note: /could not say who is signed in just now, so the chat was not read/, box: "what fits?" },
    person: { posts: 1, see: /may or may not/, note: /different person is signed in now, so the chat was not read/, box: "what fits?" },
    reset: { posts: 1, none: true, box: "" },
    chat: { posts: 1, see: /may or may not/, note: /^$/, box: "what fits?" }, // the chat was read again on return: that note is out of date
    page: { posts: 1, see: /may or may not/, note: /^$/, box: "what fits?" }, // the chat was read again on return: that note is out of date
    text: { posts: 1, see: /may or may not/, note: /not in it yet/, box: "my next thought" },
    reread: { posts: 1, msgs: SENT, box: "", none: true },
  },
  "check.read": {
    never: { posts: 1, see: /may or may not/, note: /not in it yet/, box: "what fits?" },
    fails: { posts: 1, see: /may or may not/, note: /not in it yet/, box: "what fits?" },        // one failed try of three: a later one reads it
    person: { posts: 1, see: /may or may not/, note: /could not be read just now, so it is still not known/, box: "what fits?" }, // every try is refused: it was NOT read
    reset: { posts: 1, none: true, box: "" },
    chat: { posts: 1, see: /may or may not/, note: /^$/, box: "what fits?" }, // the chat was read again on return: that note is out of date
    page: { posts: 1, see: /may or may not/, note: /^$/, box: "what fits?" }, // the chat was read again on return: that note is out of date
    text: { posts: 1, see: /may or may not/, note: /not in it yet/, box: "my next thought" },
    reread: { posts: 1, msgs: SENT, box: "", none: true },
  },
  "same.who": {
    never: { posts: 1, see: /may or may not/, note: /could not say who is signed in just now, so nothing new was sent/, box: "what fits?" },
    fails: { posts: 1, see: /may or may not/, note: /could not say who is signed in just now, so nothing new was sent/, box: "what fits?" },
    person: { posts: 1, see: /may or may not/, note: /different person is signed in now, so nothing new was sent/, box: "what fits?" },
    reset: { posts: 1, none: true, box: "" },
    chat: { posts: 2, msgs: SENT, box: "", none: true },
    page: { posts: 2, msgs: SENT, box: "", none: true },
    text: { posts: 2, msgs: SENT, box: "my next thought", none: true },
    reread: { posts: 1, msgs: SENT, box: "", none: true },   // found by the read: nothing more is sent
  },
  "same.read": {
    never: { posts: 2, msgs: SENT, box: "", none: true },   // not found (or not readable): they pressed Send, so it is sent once
    fails: { posts: 2, msgs: SENT, box: "", none: true },
    person: { posts: 1, see: /may or may not/, note: /different person is signed in now, so nothing new was sent/, box: "what fits?" },
    reset: { posts: 1, none: true, box: "" },
    chat: { posts: 2, msgs: SENT, box: "", none: true },
    page: { posts: 2, msgs: SENT, box: "", none: true },
    text: { posts: 2, msgs: SENT, box: "my next thought", none: true },
    reread: { posts: 1, msgs: SENT, box: "", none: true },
  },
};

describe("every await on the way, against every event", () => {
  for (const p of Object.keys(W) as Point[]) {
    for (const ev of EVENTS) {
      it(`${p} x ${ev}`, async () => {
        const want = W[p][ev];
        const g = await reach(p, () => {
          if (ev !== "never") return;
          if (p === "send.who" || p === "check.who" || p === "same.who") WHOAMI_LIMIT.ms = 80;
          else if (p === "send.post") ASK_LIMIT_MS.ms = 80;
          else READ_BACK_MS.ms = 80;
        });
        if (ev === "never") { WHOAMI_LIMIT.ms = 10000; READ_BACK_MS.ms = 12000; ASK_LIMIT_MS.ms = 150000; } // only the wait under test is short
        if (ev === "fails") g.go(J({ error: "x" }, g.kind === "post" ? 502 : 500));
        else if (ev === "person") { who = "bob"; g.go(); }
        else if (ev === "reset") { await act(async () => { resetState(); }); g.go(); }
        else if (ev === "chat") {
          await openRoom(rows().find((r) => r.getAttribute("data-room") !== ids.rLibrary)!.getAttribute("data-room")!);
          g.go(); await tick();
          expect(card(), "nothing of chat A is shown in chat B").toBeNull();
          expect(box().value, "nothing of chat A is in chat B's box").toBe("");
          await openRoom(ids.rLibrary);
        } else if (ev === "page") {
          await act(async () => { navigate("/ideas"); });
          await screen.findByTestId("ideas");
          g.go(); await tick();
          await act(async () => { navigate("/chat?room=" + ids.rLibrary); });
          await screen.findByTestId("chat-open");
        } else if (ev === "reread") {
          await openRoom(rows().find((r) => r.getAttribute("data-room") !== ids.rLibrary)!.getAttribute("data-room")!);
          if (p !== "send.who" && p !== "send.post") land();
          await openRoom(ids.rLibrary);
          if (p === "send.post") { land(); g.go(J({ error: "bad gateway" }, 502)); } // the server wrote it and the answer was lost
          else { if (p !== "send.who") await waitFor(() => expect(card()).toBeNull()); g.go(); }
        } else if (ev === "text") {
          // the box is disabled while the action runs: the draft changes through the same store the screen writes (a paste before the lock, a restored draft)
          fireEvent.change(box(), { target: { value: "my next thought" } });
          g.go();
        }
        await screen.findByTestId("chat-open");
        await idle();
        await tick();
        await idle();
        expect(nPosts(), "POSTs").toBe(want.posts);
        if (want.see) await waitFor(() => expect(cardText()).toMatch(want.see!));
        if (want.note) await waitFor(() => expect(note()).toMatch(want.note!));
        if (want.none) await waitFor(() => expect(card()).toBeNull());
        if (want.box !== undefined) expect(box().value, "the box").toBe(want.box);
        if (want.msgs !== undefined) await waitFor(() => expect(msgs()).toBe(want.msgs));
      });
    }
  }
});
