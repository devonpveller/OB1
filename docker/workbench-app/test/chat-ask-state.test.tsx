// rwr-r4-home-chat round 2 (the first independent test's faults, all on the Ask): the question that was sent is ONE value with a state (ask-state.ts). These
// are the tester's reproductions (X1-X4) and the cases that follow from the rules, on the screen, then random sequences of steps (fixed seeds).
//   - a MAYBE (the answer was lost) ends only by finding the question, by the person pressing Send knowingly, or by leaving; a failing whoami, being signed out or
//     a failed read only add a note; its card has no send action; it never says "not sent";
//   - the box belongs to the person: cleared only when it still holds exactly the words that landed; Retry of a refusal sends what the box holds or is not offered;
//   - HOW it was lost has its own true line; a landing is only a NEW entry of kind user with these words.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within, act } from "@testing-library/react";
import { App } from "../src/App";
import { setFetcher, requestLog, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { SETTLE_DELAYS } from "../src/lib/lost-answer";
import { ASK_LIMIT_MS } from "../src/screens/chat/chat-data";
import { WHOAMI_LIMIT } from "../src/screens/document-editor/editor-data";
import { navigate } from "../src/lib/router";
import { ASK_UNSURE } from "../src/screens/chat/AskFailure";
import { createChatFake, plant, type Who } from "../e2e/chat-fake.mjs";

let fake = createChatFake();
let who: Who = "alice";
let ids: Record<string, string> = {};
type Ov = (u: string, init?: RequestInit) => Response | Promise<Response> | null;
let override: Ov | null = null;
const J = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
const isChat = (u: string) => /^\/workbench\/rooms\/[^/]+\/chat$/.test(u.split("?")[0]);
const CHAT = () => `/workbench/rooms/${ids.rLibrary}/chat`;
const posts = () => requestLog().filter((r) => r.method === "POST" && isChat(r.url));
const nPosts = () => posts().length;
const WHO = (sub: string) => J({ subject_sub: sub, actor_sub: sub, name: "x" });
const LOSE: Ov = (u, init) => (init?.method === "POST" && isChat(u) ? J({ error: "bad gateway" }, 502) : null);
const whoFails = (status = 500): Ov => (u) => (u === "/workbench/workspace/whoami" ? J({ error: "x" }, status) : null);
const both = (a: Ov, b: Ov): Ov => (u, init) => a(u, init) ?? b(u, init);

function seed() { resetState(); fake = createChatFake(); ids = plant(fake); override = null; }
function stub() {
  setFetcher(async (u, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const o = override?.(u, init);
    if (o) return o;
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const a = fake.handle(method, u, body, who);
    if (a.drop) throw new TypeError("Failed to fetch");
    return new Response(JSON.stringify(a.body), { status: a.status });
  });
}
const room = async () => {
  window.history.pushState({}, "", "/chat");
  render(<App />);
  await screen.findByTestId("chat-list");
  await waitFor(() => expect(screen.queryByTestId("chat-loading")).toBeNull());
  fireEvent.click(screen.queryAllByTestId("chat-row").find((r) => r.getAttribute("data-room") === ids.rLibrary)!);
  await screen.findByTestId("chat-open");
};
const box = () => screen.getByTestId("compose-text") as HTMLInputElement;
const type = (q: string) => fireEvent.change(box(), { target: { value: q } });
const press = () => fireEvent.click(screen.getByTestId("compose-send"));
const send = (q: string) => { type(q); press(); };
const card = () => screen.queryByTestId("ask-failure");
const cardText = () => card()?.textContent ?? "";
const retryBtn = () => within(card()!).queryByTestId("fc-retry") as HTMLButtonElement | null;
const idle = () => waitFor(() => { expect(box().disabled).toBe(false); expect(document.querySelector('[aria-busy="true"]')).toBeNull(); });
const settle = async () => { await new Promise((r) => setTimeout(r, 60)); await idle(); };
const landLate = (words: string) => fake.handle("POST", CHAT(), { text: words }, who);
const msgs = () => screen.queryAllByTestId("msg").length;

beforeEach(() => {
  cleanup(); clearRequestLog(); resetState(); who = "alice"; seed(); stub();
  SETTLE_DELAYS.ms = [0, 5, 5];
  window.localStorage.clear(); window.sessionStorage.clear(); window.history.pushState({}, "", "/");
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); SETTLE_DELAYS.ms = [0, 2500, 6000]; ASK_LIMIT_MS.ms = 150000; WHOAMI_LIMIT.ms = 10000; });

describe("X1: a maybe survives a failing whoami and never offers to send", () => {
  for (const [name, ov] of [["whoami 500", whoFails(500)], ["whoami 401 (signed out)", whoFails(401)], ["another person", ((u, init) => (u === "/workbench/workspace/whoami" && init?.signal ? WHO("u-bob") : null)) as Ov]] as [string, Ov][]) {
    it(name + ": Check again keeps the maybe card, adds why, has only a reading button; nothing is posted twice, not even after signing back in", async () => {
      override = LOSE;
      await room();
      send("what fits?");
      await screen.findByTestId("ask-failure");
      expect(nPosts()).toBe(1);
      const lose = override;
      override = both(ov, lose);
      fireEvent.click(retryBtn()!);
      await waitFor(() => expect(screen.getByTestId("ask-check-note").textContent).toMatch(/chat was not read/));
      expect(cardText()).toContain("may or may not have been saved");
      expect(cardText()).not.toMatch(/this press sent nothing|Retry/);
      expect(retryBtn()!.textContent).toBe("Check again");
      expect(nPosts()).toBe(1);
      fireEvent.click(retryBtn()!);
      await settle();
      expect(nPosts()).toBe(1);
      override = lose; // signed back in
      fireEvent.click(retryBtn()!);
      await waitFor(() => expect(screen.getByTestId("ask-check-note").textContent).toMatch(/not in it yet/));
      expect(nPosts()).toBe(1);
      expect(box().value).toBe("what fits?");
    });
  }
});

describe("X2: the box belongs to the person", () => {
  it("a late landing does not clear a different draft typed meanwhile; it does clear the same words", async () => {
    override = LOSE;
    await room();
    send("what fits?");
    await screen.findByTestId("ask-failure");
    landLate("what fits?");
    type("a different draft I am writing");
    fireEvent.click(retryBtn()!);
    await waitFor(() => expect(card()).toBeNull());
    expect(box().value).toBe("a different draft I am writing");
    expect(msgs()).toBe(2);
    // the same words in the box are cleared
    cleanup(); seed(); stub(); clearRequestLog(); override = LOSE;
    await room();
    send("what fits?");
    await screen.findByTestId("ask-failure");
    landLate("what fits?");
    fireEvent.click(retryBtn()!);
    await waitFor(() => expect(card()).toBeNull());
    expect(box().value).toBe("");
  });
  it("an answer that arrives does not clear a draft typed while it was out", async () => {
    let release!: () => void;
    override = (u, init) => (init?.method === "POST" && isChat(u) ? new Promise<Response>((r) => { release = () => { override = null; r(J({ entries: [] }, 201)); }; }) : null);
    await room();
    send("what fits?");
    await waitFor(() => expect(release).toBeTypeOf("function"));
    type("my next thought");
    release();
    await settle();
    expect(box().value).toBe("my next thought");
  });
});

describe("X3: Retry of a refusal sends what the box holds, or is not offered", () => {
  const OFF: Ov = (u, init) => (init?.method === "POST" && isChat(u) ? J({ error: "x", code: "chat-off" }, 503) : null);
  it("box unchanged: 'still in the box' and Retry sends that text", async () => {
    override = OFF;
    await room();
    send("first question");
    await screen.findByTestId("ask-failure");
    expect(cardText()).toMatch(/still in the box/);
    const bodies: string[] = [];
    override = (u, init) => { if (init?.method === "POST" && isChat(u)) bodies.push(JSON.parse(String(init.body)).text); return null; };
    fireEvent.click(retryBtn()!);
    await waitFor(() => expect(msgs()).toBe(2));
    expect(bodies).toEqual(["first question"]);
  });
  it("box changed: the card does NOT say it is still in the box, Retry is not offered; typed back, it is offered again", async () => {
    override = OFF;
    await room();
    send("first question");
    await screen.findByTestId("ask-failure");
    type("second question");
    await waitFor(() => expect(retryBtn()).toBeNull());
    expect(cardText()).not.toMatch(/still in the box/);
    expect(cardText()).toMatch(/box holds something else now/);
    expect(nPosts()).toBe(1);
    type("first question");
    await waitFor(() => expect(retryBtn()).toBeTruthy());
    expect(cardText()).toMatch(/still in the box/);
  });
  it("a blocked send says this press sent nothing, and Retry follows the box the same way", async () => {
    await room();
    override = whoFails(500);
    send("first question");
    await screen.findByTestId("ask-failure");
    expect(cardText()).toMatch(/This press sent nothing/);
    expect(nPosts()).toBe(0);
    type("another");
    await waitFor(() => expect(retryBtn()).toBeNull());
    expect(cardText()).toMatch(/This press sent nothing\. The box holds something else now/);
  });
});

describe("X4: how it was lost has its own true line", () => {
  const cases: [string, Ov, RegExp, RegExp | null, () => void][] = [
    ["a dropped connection", (u, init) => (init?.method === "POST" && isChat(u) ? Promise.reject(new TypeError("Failed to fetch")) as never : null), /connection dropped after the question was sent/, /the connection dropped/, () => {}],
    ["an HTML 200", (u, init) => (init?.method === "POST" && isChat(u) ? new Response("<html>sign in</html>", { status: 200 }) : null), /not the chat server's answer/, null, () => {}],
    ["a 502", (u, init) => (init?.method === "POST" && isChat(u) ? J({ error: "x" }, 502) : null), /server answered with an error after the question was sent/, /status 502/, () => {}],
    ["the time limit", (u, init) => (init?.method === "POST" && isChat(u) ? new Promise<Response>((_, no) => init.signal?.addEventListener("abort", () => no(new DOMException("aborted", "AbortError")))) : null), /did not answer within the time this page waits/, /no answer after 150 s/, () => { ASK_LIMIT_MS.ms = 40; }],
  ];
  for (const [name, ov, fix, detail, pre] of cases) {
    it(name, async () => {
      pre();
      override = ov;
      await room();
      send("what fits?");
      await screen.findByTestId("ask-failure");
      expect(within(card()!).getByTestId("fc-fixable").textContent, name).toMatch(fix);
      fireEvent.click(within(card()!).getByText("Show details"));
      const d = within(card()!).getByTestId("fc-details").textContent ?? "";
      if (detail) expect(d, name).toMatch(detail); else expect(d, name).toMatch(/nothing more to show/);
      for (const other of cases) if (other[0] !== name) expect(within(card()!).getByTestId("fc-fixable").textContent, name).not.toMatch(other[2]);
      expect(cardText()).toContain(ASK_UNSURE);
    });
  }
});

describe("what counts as having landed (the two surviving mutants, and the ambiguity)", () => {
  it("an assistant or dossier entry with the same words is not the question (kind user)", async () => {
    override = LOSE;
    await room();
    send("what fits?");
    await screen.findByTestId("ask-failure");
    fake.addEntry(fake.rooms.get(ids.rLibrary), "assistant", "what fits?");
    fake.addEntry(fake.rooms.get(ids.rLibrary), "dossier", "what fits?");
    fireEvent.click(retryBtn()!);
    await waitFor(() => expect(screen.getByTestId("ask-check-note").textContent).toMatch(/not in it yet/));
    expect(card()).toBeTruthy();
  });
  it("another tab's DIFFERENT question is not the first question (the words are compared)", async () => {
    override = LOSE;
    await room();
    send("what fits?");
    await screen.findByTestId("ask-failure");
    fake.addEntry(fake.rooms.get(ids.rLibrary), "user", "a question from another tab");
    fireEvent.click(retryBtn()!);
    await waitFor(() => expect(screen.getByTestId("ask-check-note").textContent).toMatch(/not in it yet/));
    expect(card()).toBeTruthy();
    expect(box().value).toBe("what fits?");
  });
  it("an older identical question, also one another tab added after this page was opened, does not count as the landing", async () => {
    await room();
    fake.addEntry(fake.rooms.get(ids.rLibrary), "user", "what fits?").created = fake.iso(60000); // another tab, after the page read the chat, a minute before this click
    override = LOSE;
    send("what fits?");
    await screen.findByTestId("ask-failure");
    fireEvent.click(retryBtn()!);
    await waitFor(() => expect(screen.getByTestId("ask-check-note").textContent).toMatch(/not in it yet/));
    expect(card()).toBeTruthy();
  });
  it("REMAINING AMBIGUITY (documented): another tab that asks the SAME words while ours is lost makes a new user entry with these words; it is shown as the landing", async () => {
    override = LOSE;
    await room();
    send("what fits?");
    await screen.findByTestId("ask-failure");
    fake.addEntry(fake.rooms.get(ids.rLibrary), "user", "what fits?");
    fireEvent.click(retryBtn()!);
    await waitFor(() => expect(card()).toBeNull());
  });
});

describe("pressing Send with the same words while a maybe stands", () => {
  it("the chat is read first: if the question is in it, it is shown and nothing is sent", async () => {
    override = LOSE;
    await room();
    send("what fits?");
    await screen.findByTestId("ask-failure");
    landLate("what fits?");
    override = null;
    press();
    await waitFor(() => expect(card()).toBeNull());
    expect(nPosts()).toBe(1);
    expect(msgs()).toBe(2);
  });
  it("if it is not in it, it is sent once (they pressed Send)", async () => {
    override = LOSE;
    await room();
    send("what fits?");
    await screen.findByTestId("ask-failure");
    override = null;
    press();
    await waitFor(() => expect(msgs()).toBe(2));
    expect(nPosts()).toBe(2);
  });
  it("with a failing whoami nothing is sent and the maybe stands, with a note that nothing new was sent", async () => {
    override = LOSE;
    await room();
    send("what fits?");
    await screen.findByTestId("ask-failure");
    override = both(whoFails(500), LOSE);
    press();
    await waitFor(() => expect(screen.getByTestId("ask-check-note").textContent).toMatch(/nothing new was sent/));
    expect(nPosts()).toBe(1);
    expect(cardText()).toContain("may or may not");
  });
  it("different words end the maybe knowingly (a new question); with a failing whoami the maybe stands instead", async () => {
    override = LOSE;
    await room();
    send("what fits?");
    await screen.findByTestId("ask-failure");
    override = both(whoFails(500), LOSE);
    send("something else");
    await waitFor(() => expect(screen.getByTestId("ask-check-note").textContent).toMatch(/nothing new was sent/));
    expect(nPosts()).toBe(1);
    expect(box().value).toBe("something else");
    override = null;
    press();
    await waitFor(() => expect(card()).toBeNull());
    expect(nPosts()).toBe(2);
  });
});

describe("the write that opens a chat: the same mix-up looked for", () => {
  it("a lost open is idempotent and keyed by its subject, not by anything typed: the card ends when the person opens another chat, and a Retry opens the SAME subject once", async () => {
    fake.rooms.delete(ids.rLibrary);
    const before = fake.rooms.size;
    override = (u, init) => {
      if (u === "/workbench/rooms" && init?.method === "POST") { fake.handle("POST", u, JSON.parse(String(init.body)), who); return J({ error: "bad gateway" }, 502); }
      return null;
    };
    window.history.pushState({}, "", "/chat");
    render(<App />);
    await screen.findByTestId("chat-list");
    await waitFor(() => expect(screen.queryByTestId("chat-loading")).toBeNull());
    fireEvent.click(screen.getByTestId("new-chat"));
    fireEvent.click(await screen.findByTestId("about-library"));
    const box1 = await screen.findByTestId("chat-open-failed");
    expect(box1.textContent).toContain("may or may not");
    expect(box1.textContent).not.toMatch(/sent to no one|not kept/);
    // the person chooses another chat: the old card is gone (a state replaced, not a second thing beside it)
    fireEvent.click(screen.queryAllByTestId("chat-row")[0]);
    await screen.findByTestId("chat-open");
    expect(screen.queryByTestId("chat-open-failed")).toBeNull();
    // and nothing opens a chat that was not asked for: one POST, one room made
    expect(requestLog().filter((r) => r.method === "POST" && r.url === "/workbench/rooms").length).toBe(1);
    expect(fake.rooms.size).toBe(before + 1);
  });
});

// ---------- random sequences over the screen ----------
const openRoomById = async (id: string) => {
  // (a step that opens a chat is not one of the awaits under test: a pending "another person at the next read" is spent there, or cleared by the caller)
  fireEvent.click(screen.queryAllByTestId("chat-row").find((x) => x.getAttribute("data-room") === id)!);
  await waitFor(() => expect(window.location.search).toContain(id));
  await screen.findByTestId("chat-open");
};
const rng = (seed: number) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
describe("RANDOM SEQUENCES on the screen (fixed seeds): send, lose, land late, fail whoami, sign out and in, type, check, press Send again, change chat, leave the screen, a hanging who-am-I, another person at any await", () => {
  for (const seedN of [101, 202, 303]) {
    it("seed " + seedN, async () => {
      const r = rng(seedN);
      const WORDS = ["what fits?", "other words", "third question"];
      let postMode: "ok" | "lost" | "apply" | "drop" | "html" | "off" = "ok";
      let whoMode: "ok" | "500" | "401" | "bob" | "hang" = "ok";
      let flip: "who" | "post" | "read" | null = null; // another person at the next await of that kind, once
      WHOAMI_LIMIT.ms = 500; // only the "hang" mode is meant to reach it: an answered who-am-I must never be cut on a loaded builder
      const world: Ov = (u, init) => {
        const method = init?.method ?? "GET";
        const asBob = (kind: "who" | "post" | "read") => { if (flip !== kind) return false; flip = null; return true; };
        // only the GUARD's who-am-I (signedState sends an abort signal) is played with: the shell's own 30 s poll is left alone, or a slow machine would switch the whole screen to
        // another person in the middle of a sequence (it did, in the image build)
        if (u === "/workbench/workspace/whoami" && !init?.signal) return null;
        if (u === "/workbench/workspace/whoami" && asBob("who")) return WHO("u-bob");
        if (u === "/workbench/workspace/whoami" && whoMode === "hang") return new Promise<Response>(() => {});
        if (method === "POST" && isChat(u) && asBob("post")) { const a = fake.handle("POST", u, JSON.parse(String(init!.body)), "bob"); return J(a.body, a.status); }
        if (method === "GET" && u === "/workbench/rooms/" + ids.rLibrary && asBob("read")) return J({ error: "no such room" }, 404);
        if (u === "/workbench/workspace/whoami") return whoMode === "500" ? J({ error: "x" }, 500) : whoMode === "401" ? J({ error: "x" }, 401) : whoMode === "bob" ? WHO("u-bob") : null;
        if (init?.method === "POST" && isChat(u)) {
          if (postMode === "lost") return J({ error: "bad gateway" }, 502);
          if (postMode === "apply") { fake.handle("POST", u, JSON.parse(String(init.body)), who); return J({ error: "bad gateway" }, 502); }
          if (postMode === "drop") return Promise.reject(new TypeError("Failed to fetch")) as never;
          if (postMode === "html") return new Response("<html>x</html>", { status: 200 });
          if (postMode === "off") return J({ error: "x", code: "chat-off" }, 503);
        }
        return null;
      };
      override = world;
      await room();
      let presses = 0, draft = "", lastPressPosts = 0, lastBlocked = false, lastOutcome: "none" | "blocked" | "refused" | "posted" = "none", pressed = false;
      const sentWords = new Set<string>(); // every text the person pressed Send (or Retry) on: only these may leave the box by landing
      for (let i = 0; i < 150; i++) {
        const k = [0, 0, 0, 1, 2, 3, 3, 3, 4, 5, 5, 5, 6, 7, 7, 8, 9, 9, 10, 11, 12, 12][Math.floor(r() * 22)]; // weighted: sends, lost modes, whoami flips and checks are the common steps
        const before = nPosts();
        const w = WORDS[Math.floor(r() * WORDS.length)];
        let what = ""; pressed = false;
        if (k === 0) { what = "send " + w; whoMode = r() < 0.7 ? "ok" : (["500", "401", "bob", "hang"] as const)[Math.floor(r() * 4)]; postMode = (["ok", "lost", "apply", "drop", "html", "off"] as const)[Math.floor(r() * 6)]; lastBlocked = whoMode !== "ok" || flip === "who"; type(w); draft = w; sentWords.add(w); presses++; pressed = true; press(); }
        else if (k === 1) { what = "mode"; postMode = (["ok", "lost", "apply", "drop", "html", "off"] as const)[Math.floor(r() * 6)]; }
        else if (k === 2) { what = "land late " + w; landLate(w); }
        else if (k === 3) { what = "who"; whoMode = (["ok", "500", "401", "bob", "hang"] as const)[Math.floor(r() * 5)]; }
        else if (k === 4) { what = "type " + w; draft = w + (r() < 0.5 ? " more" : ""); type(draft); }
        else if (k === 5) { what = "check"; if (card() && retryBtn() && /Check again/.test(retryBtn()!.textContent ?? "")) { lastBlocked = whoMode !== "ok" || flip === "who"; fireEvent.click(retryBtn()!); } }
        else if (k === 6) { what = "retry"; if (card() && retryBtn() && retryBtn()!.textContent === "Retry") { lastBlocked = whoMode !== "ok" || flip === "who"; presses++; pressed = true; sentWords.add(box().value.trim()); fireEvent.click(retryBtn()!); } }
        else if (k === 7) { what = "press send"; if (box().value.trim()) { lastBlocked = whoMode !== "ok" || flip === "who"; presses++; pressed = true; sentWords.add(box().value.trim()); press(); } }
        else if (k === 9 || k === 10) {
          what = k === 9 ? "press send, change chat at once, come back" : "change chat and back";
          if (k === 9 && box().value.trim() && !box().disabled) { lastBlocked = whoMode !== "ok" || flip === "who"; presses++; pressed = true; sentWords.add(box().value.trim()); press(); }
          if (flip === "read") flip = null;
          await openRoomById(screen.queryAllByTestId("chat-row").find((x) => x.getAttribute("data-room") !== ids.rLibrary)!.getAttribute("data-room")!);
          expect(box().value, `seed ${seedN} step ${i}: chat A's words in chat B`).toBe("");
          expect(card(), `seed ${seedN} step ${i}: chat A's card in chat B`).toBeNull();
          await openRoomById(ids.rLibrary);
        }
        else if (k === 11) { what = "leave the screen and come back"; if (flip === "read") flip = null; await act(async () => { navigate("/ideas"); }); await screen.findByTestId("ideas"); await act(async () => { navigate("/chat?room=" + ids.rLibrary); }); await screen.findByTestId("chat-open"); }
        else if (k === 12) { what = "another person at the next await"; flip = (["who", "post", "read"] as const)[Math.floor(r() * 3)]; }
        else { what = "sign out and in"; whoMode = "ok"; postMode = "ok"; flip = null; resetState(); await screen.findByTestId("chat-list"); await waitFor(() => expect(screen.queryByTestId("chat-loading")).toBeNull()); fireEvent.click(screen.queryAllByTestId("chat-row").find((x) => x.getAttribute("data-room") === ids.rLibrary)!); await screen.findByTestId("chat-open"); draft = ""; }
        await settle();
        lastPressPosts = nPosts() - before;
        if (pressed) lastOutcome = lastPressPosts === 0 ? "blocked" : postMode === "off" ? "refused" : "posted"; // the outcome of the latest Send or Retry (a check changes nothing)
        const at = `seed ${seedN} step ${i} (${what}) mode=${postMode}/${whoMode}`;
        expect(nPosts(), at + ": POSTs never above the presses of Send and Retry").toBeLessThanOrEqual(presses);
        const t = cardText();
        // the draft is never lost: the box holds what the person typed, unless those exact words landed
        const now = box().value;
        if (now !== draft) { expect(now === "" && draft.trim() !== "" && sentWords.has(draft.trim()), `${at}: box ${JSON.stringify(now)} draft ${JSON.stringify(draft)}`).toBe(true); draft = ""; }
        if (card() && /this press sent nothing/.test(t)) expect(lastOutcome === "blocked" && lastBlocked, `${at}: a card says nothing was sent but a POST went out: ${t.slice(0, 160)}`).toBe(true);
        if (card() && t.includes("may or may not")) expect(retryBtn()?.textContent ?? "Check again", at).toBe("Check again");
        if (card() && t.includes("may or may not")) expect(t, at).not.toMatch(/this press sent nothing|not kept/i);
      }
    }, 240000);
  }
});
