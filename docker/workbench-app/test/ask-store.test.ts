// rwr-r4-home-chat round 3: a page that was reset (the person signed out, or another one is here) has a DEAD store: whatever was out when it happened changes
// nothing in it and sends nothing more. Driven on the store itself (ask-store.ts), one await at a time; the screen cannot see a dropped store, so these are
// the cases that fail when a check of the page's epoch is taken out.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { setFetcher, requestLog, clearRequestLog, api, resetServerClock } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { SETTLE_DELAYS } from "../src/lib/lost-answer";
import { chatAskStore } from "../src/screens/chat/ask-store";
import { signedState, WHOAMI_LIMIT } from "../src/screens/document-editor/editor-data";

const J = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
const ROOM = "r1";
const entry = (id: string, kind: string, body: string, seq: number) => ({ id, seq, kind, body, context: [], meta: {}, created_at: new Date().toISOString() });
const roomBody = (entries: unknown[]) => ({ room: { id: ROOM, scope: {}, citations_go_to: {} }, subject: { kind: "library", id: null }, chat: { state: "on" }, entries });
type Point = "who" | "post" | "read";
let held: { point: Point; go: () => void } | null = null;
let hold: Point | null = null;
let postStatus = 201;
const answer = (p: Point): Response =>
  p === "who" ? J({ subject_sub: "u-a" }) : p === "post" ? J(postStatus === 201 ? { entries: [entry("u9", "user", "q", 1), entry("a9", "assistant", "an answer", 2)] } : { error: "x" }, postStatus)
    : J(roomBody([entry("u9", "user", "q", 1)]));
const posts = () => requestLog().filter((r) => r.method === "POST").length;
const until = async (f: () => boolean) => { await vi.waitFor(() => expect(f()).toBe(true), { timeout: 60000, interval: 5 }); };

beforeEach(() => {
  resetState(); clearRequestLog(); held = null; hold = null; postStatus = 201; SETTLE_DELAYS.ms = [0];
  setFetcher((u, init) => {
    const p: Point = u.endsWith("/whoami") ? "who" : (init?.method ?? "GET") === "POST" ? "post" : "read";
    if (hold === p) { hold = null; return new Promise<Response>((res) => { held = { point: p, go: () => res(answer(p)) }; }); }
    return Promise.resolve(answer(p));
  });
});
afterEach(() => { SETTLE_DELAYS.ms = [0, 2500, 6000]; });

const start = () => { const s = chatAskStore("u-a", ROOM); s.setText("q"); return s; };

describe("a reset page's store is dead", () => {
  it("reset during the who-am-I before a send: no POST, nothing changes", async () => {
    const s = start(); hold = "who";
    const done = s.send("q", []);
    await until(() => !!held);
    resetState(); held!.go(); await done;
    expect(posts()).toBe(0);
    expect(s.get().ask.k).toBe("none");
    expect(s.get().text).toBe("q");
  });
  it("reset during the POST: the answer is not landed", async () => {
    const s = start(); hold = "post";
    const done = s.send("q", []);
    await until(() => !!held);
    resetState(); held!.go(); await done;
    expect(s.get().ask.k).toBe("sending");
    expect(s.get().entries).toEqual([]);
    expect(s.get().text).toBe("q");
    expect(s.get().landings).toBe(0);
  });
  it("reset during the read back after a lost answer: nothing is landed", async () => {
    const s = start(); postStatus = 502; hold = "read";
    const done = s.send("q", []);
    await until(() => !!held);
    resetState(); held!.go(); await done;
    expect(s.get().ask).toMatchObject({ k: "maybe", note: null }); // the dead store learns nothing from that read, not even that it failed
    expect(s.get().entries).toEqual([]);
    expect(s.get().text).toBe("q");
  });
  it("reset during the who-am-I of a Check again: nothing is read", async () => {
    const s = start(); postStatus = 502; hold = null;
    const lost = s.send("q", [{ id: "u9", seq: 1, kind: "user", body: "q", cites: [], local: null, at: "" }]); // u9 is known: it does not land
    await lost;
    expect(s.get().ask.k).toBe("maybe");
    const reads = () => requestLog().filter((r) => r.url === "/workbench/rooms/" + ROOM).length;
    const before = reads();
    hold = "who";
    const done = s.check();
    await until(() => !!held);
    resetState(); held!.go(); await done;
    expect(reads()).toBe(before);
    expect(s.get().ask).toMatchObject({ k: "maybe", note: { kind: "not-seen" } });
  });
  it("reset during the read of a Send with the same words: nothing is sent, nothing landed", async () => {
    const s = start(); postStatus = 502;
    await s.send("q", [{ id: "u9", seq: 1, kind: "user", body: "q", cites: [], local: null, at: "" }]);
    expect(posts()).toBe(1);
    const before = s.get().entries;
    hold = "read";
    const done = s.send("q", []);
    await until(() => !!held);
    resetState(); held!.go(); await done;
    expect(posts()).toBe(1);
    expect(s.get().entries).toBe(before);
    expect(s.get().ask.k).toBe("maybe");
  });
  it("reset during the who-am-I of a Send with the same words: the dead store is not told anything", async () => {
    const s = start(); postStatus = 502;
    await s.send("q", [{ id: "u9", seq: 1, kind: "user", body: "q", cites: [], local: null, at: "" }]);
    hold = "who";
    const done = s.send("q", []);
    await until(() => !!held);
    resetState(); held!.go(); await done;
    expect(posts()).toBe(1);
    expect(s.get().ask).toMatchObject({ k: "maybe", note: { kind: "not-seen" } });
  });
  it("a new page asks for a new, empty store; another person's words are dropped even without a reset", async () => {
    const s = start();
    resetState();
    expect(chatAskStore("u-a", ROOM)).not.toBe(s);
    expect(chatAskStore("u-a", ROOM).get().text).toBe("");
    const a = chatAskStore("u-a", ROOM); a.setText("alice's words");
    expect(chatAskStore("u-b", ROOM).get().text).toBe("");
    expect(chatAskStore("u-a", ROOM).get().text).toBe("");
  });
});

describe("a who-am-I that is given up", () => {
  it("is ABORTED at its limit (it holds no connection), and is 'unknown'", async () => {
    let signal: AbortSignal | null | undefined;
    setFetcher((_u, init) => { signal = init?.signal; return new Promise<Response>(() => {}); });
    WHOAMI_LIMIT.ms = 30;
    try {
      expect(await signedState("u-a")).toBe("unknown");
      expect(signal?.aborted).toBe(true);
    } finally { WHOAMI_LIMIT.ms = 10000; }
  });
});

describe("`take`, the one door for a chat's entries", () => {
  const E = (id: string, seq: number, kind: "user" | "assistant", body: string) => ({ id, seq, kind, body, cites: [], local: null, at: new Date().toISOString() });
  const ids = (s: ReturnType<typeof start>) => s.get().entries.map((e) => e.id);
  it("a whole read replaces what was held (an entry the server no longer has goes), but never drops an answer newer than the read", () => {
    const s = start();
    s.take([E("a", 1, "user", "x"), E("b", 2, "assistant", "y")], "all");
    s.take([E("c", 3, "user", "z")], "new");
    expect(ids(s)).toEqual(["a", "b", "c"]);
    s.take([E("b", 2, "assistant", "y")], "all"); // a read made before c, and a is gone on the server
    expect(ids(s)).toEqual(["b", "c"]);
  });
  it("a question that a read brought while the POST was out is found when the answer is lost, also when every read back fails", async () => {
    const s = start(); postStatus = 502; hold = "post";
    const done = s.send("q", []);
    await until(() => !!held);
    s.take([E("u9", 1, "user", "q")], "all"); // the person came back to the chat meanwhile
    expect(s.get().ask.k).toBe("sending");
    setFetcher((u) => Promise.resolve(u.endsWith("/whoami") ? J({ subject_sub: "u-a" }) : J({ error: "x" }, 500)));
    held!.go(); await done;
    expect(s.get().ask).toEqual({ k: "landed", words: "q" });
    expect(s.get().text).toBe("");
  });
});

// review 1: the click time is read from the SERVER's clock (serverNow), since the entry it is compared with is stamped there. With the page's own clock an hour
// ahead, Date.now() would put the question an hour before the click and leave "may or may not" under a question that is in the chat.
describe("the click time is the server's", () => {
  afterEach(() => resetServerClock());
  for (const press of ["send", "retry"] as const) it(`${press}: a page clock an hour ahead still finds the question that landed`, async () => {
    const serverTime = () => new Date(Date.now() - 3600_000);
    let posted = 0;
    setFetcher(async (u, init) => {
      const h = { date: serverTime().toUTCString() };
      const j = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: h });
      if (u.endsWith("/whoami")) return j({ subject_sub: "u-a" });
      if ((init?.method ?? "GET") === "POST") { posted++; return press === "retry" && posted === 1 ? j({ error: "x", code: "chat-unavailable" }, 502) : j({ error: "x" }, 502); }
      return j(roomBody(posted === (press === "retry" ? 2 : 1) ? [{ ...entry("u9", "user", "q", 1), created_at: serverTime().toISOString() }] : []));
    });
    await api("GET", "/workbench/workspace/whoami"); // the page has heard the server's clock
    const s = start();
    await s.send("q", []);
    if (press === "retry") { expect(s.get().ask.k).toBe("refused"); await s.retry([]); }
    expect(s.get().ask).toEqual({ k: "landed", words: "q" });
  });
});

// review 6: the two things the store does that no other test held down
describe("one action at a time for a chat", () => {
  it("two Sends in the same tick make one POST", async () => {
    const s = start();
    await Promise.all([s.send("q", []), s.send("q", [])]);
    expect(posts()).toBe(1);
  });
  it("after a refusal the card's Retry stays pressable while a Send asks who is signed in: pressing both makes one new POST", async () => {
    const s = start(); postStatus = 400;
    await s.send("q", []);
    expect(s.get().ask.k).toBe("refused");
    expect(posts()).toBe(1);
    postStatus = 201; hold = "who";
    const done = s.send("q", []);
    await until(() => !!held);
    expect(s.get().ask.k).toBe("refused"); // the card, and its Retry, are still on the screen
    const second = s.retry([]);
    held!.go(); await done; await second;
    expect(posts()).toBe(2);
  });
});

describe("typing after a Check again", () => {
  it("takes away the note about what that read showed: it is no longer the latest thing", async () => {
    const s = start(); postStatus = 502;
    await s.send("q", [{ id: "u9", seq: 1, kind: "user", body: "q", cites: [], local: null, at: "" }]);
    expect(s.get().ask).toMatchObject({ k: "maybe", note: { kind: "not-seen" } });
    s.setText("q and more");
    expect(s.get().ask).toMatchObject({ k: "maybe", note: null });
    expect(s.get().text).toBe("q and more");
  });
});
