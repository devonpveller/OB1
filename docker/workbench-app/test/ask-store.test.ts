// rwr-r4-home-chat round 3: a page that was reset (the person signed out, or another one is here) has a DEAD store: whatever was out when it happened changes
// nothing in it and sends nothing more. Driven on the store itself (ask-store.ts), one await at a time; the screen cannot see a dropped store, so these are
// the cases that fail when a check of the page's epoch is taken out.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { setFetcher, requestLog, clearRequestLog } from "../src/lib/api";
import { resetState } from "../src/lib/state";
import { SETTLE_DELAYS } from "../src/lib/lost-answer";
import { chatAskStore } from "../src/screens/chat/ask-store";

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
const until = async (f: () => boolean) => { for (let i = 0; i < 400 && !f(); i++) await new Promise((r) => setTimeout(r, 5)); expect(f()).toBe(true); };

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
    expect(s.get().arrived).toEqual([]);
    expect(s.get().text).toBe("q");
    expect(s.get().landings).toBe(0);
  });
  it("reset during the read back after a lost answer: nothing is landed", async () => {
    const s = start(); postStatus = 502; hold = "read";
    const done = s.send("q", []);
    await until(() => !!held);
    resetState(); held!.go(); await done;
    expect(s.get().ask.k).toBe("maybe");
    expect(s.get().arrived).toEqual([]);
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
    hold = "read";
    const done = s.send("q", []);
    await until(() => !!held);
    resetState(); held!.go(); await done;
    expect(posts()).toBe(1);
    expect(s.get().arrived).toEqual([]);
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
