// rwr-r4-home-chat: the table of sentences a failed READ can show (components/failure/read-failure.ts) and how a failure is told apart; and the drift
// tests that keep the app's reading of the chat route's answers in step with the real server's code and the fake the labs serve.
import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ApiError } from "../src/lib/api";
import { UnreadableAnswer } from "../src/lib/failure-text";
import { READ_FIX, READ_NEXT, ReadTimeout, readDetails, readKindOf, type ReadKind } from "../src/components/failure/read-failure";
import { safeDetails } from "../src/components/failure/failure-data";
import { ASK_SAY, LOST_FIX } from "../src/screens/chat/AskFailure";

const KINDS: ReadKind[] = ["signed-out", "not-allowed", "refused", "server", "unreachable", "unreadable", "timeout"];

describe("which kind a failed read is", () => {
  it("is picked from what came back, never from a server's text", () => {
    const e = (s: number, error = "x") => new ApiError(s, { error });
    expect(readKindOf(e(401))).toBe("signed-out");
    expect(readKindOf(e(403, "permission denied for table x"))).toBe("not-allowed");
    for (const s of [400, 404, 409, 412, 422, 429]) expect(readKindOf(e(s)), String(s)).toBe("refused");
    for (const s of [408, 499, 500, 502, 503, 504]) expect(readKindOf(e(s)), String(s)).toBe("server");
    expect(readKindOf(e(0))).toBe("unreachable");
    expect(readKindOf(new TypeError("Failed to fetch"))).toBe("unreachable");
    expect(readKindOf(new DOMException("aborted", "AbortError"))).toBe("unreachable");
    expect(readKindOf(new ReadTimeout(20000))).toBe("timeout");
    expect(readKindOf(new UnreadableAnswer("no rooms"))).toBe("unreadable");
    expect(readKindOf(new Error("unexpected answer: no runs"))).toBe("unreadable"); // the older reads throw this text
  });
});

describe("the sentences", () => {
  it("every kind has its own, in the app's words, and a read never says anything about a save", () => {
    expect(new Set(KINDS.map((k) => READ_FIX[k])).size).toBe(KINDS.length);
    for (const k of KINDS) {
      for (const t of [READ_FIX[k], READ_NEXT[k]]) {
        expect(t, k).not.toMatch(/may or may not|saved|\$\{|undefined|\[object/);
        expect(t.length, k).toBeLessThan(300);
      }
      expect(READ_NEXT[k], k).toMatch(/^Nothing was changed/);
      expect(READ_NEXT[k], k).toMatch(/Retry/);
    }
    expect(READ_FIX["signed-out"]).toMatch(/^Yes/);
    for (const k of KINDS.filter((x) => x !== "signed-out")) expect(READ_FIX[k], k).toMatch(/^No\./);
  });
  it("the details lines are the allow-listed shapes, whole", () => {
    const at = new Date(2026, 11, 26, 7, 5, 9);
    expect(readDetails(new ApiError(503, {}), at)).toEqual(["07:05:09  the server answered with status 503"]);
    expect(readDetails(new TypeError("x"), at)).toEqual(["07:05:09  the connection dropped"]);
    expect(readDetails(new ReadTimeout(20000), at)).toEqual(["07:05:09  no answer after 20 s"]);
    expect(readDetails(new UnreadableAnswer("x"), at)).toEqual([]);
    for (const e of [new ApiError(503, {}), new ApiError(404, {}), new TypeError("x"), new ReadTimeout(12000)]) {
      const lines = readDetails(e, at);
      expect(safeDetails(lines), String(e)).toEqual({ lines, omitted: 0 });
    }
  });
});

describe("the ask's sentences", () => {
  it("'not kept' and 'nothing was asked' are said only where the server itself refused; a lost answer says what the shared rule says, with a true line for how", () => {
    for (const [why, s] of Object.entries(ASK_SAY)) {
      expect(`${s.what} ${s.next} ${s.nextOther ?? ""}`, why).not.toMatch(/may or may not/);
      expect(s.next.length, why).toBeLessThan(300);
      if (s.retry) expect(s.nextOther, why + ": Retry is offered, so the box-changed sentence exists").toBeTruthy();
    }
    for (const [how, t] of Object.entries(LOST_FIX)) {
      expect(t, how).not.toMatch(/not kept|nothing was (asked|sent)|was not saved|not saved|sent to no one/);
      expect(t, how).toMatch(/^No\./);
    }
    expect(new Set(Object.values(LOST_FIX)).size).toBe(4);
    expect(LOST_FIX.dropped).toMatch(/connection dropped/);
    for (const how of ["limit", "not-chat", "status"] as const) expect(LOST_FIX[how], how).not.toMatch(/connection dropped/);
  });
});

// the server source exists in this checkout (the app image does not carry it: the server cases then stand down, as the other drift tests do)
const here = existsSync(resolve(__dirname, "../../workbench/src/routes/rooms.ts"));
describe.skipIf(!here)("drift: the chat route's own codes and the app's reading of them", () => {
  const SERVER = resolve(__dirname, "../../workbench/src"), APP = resolve(__dirname, "..");
  const rd = (p: string) => readFileSync(p, "utf8").split("\r\n").join("\n");
  const routes = here ? rd(resolve(SERVER, "routes/rooms.ts")) : "", chat = here ? rd(resolve(SERVER, "rooms/chat.ts")) : "";
  const app = rd(resolve(APP, "src/screens/chat/chat-data.ts"));
  it("every code the ask route can answer with is read by the app (else it would be a lost answer)", () => {
    const codes = new Set<string>([...(routes + chat).matchAll(/"(chat-[a-z-]+|refinery-archived)"/g)].map((m) => m[1]));
    for (const c of ["chat-off", "chat-misrouted", "chat-key-shared", "chat-not-local", "chat-unavailable", "chat-context-unavailable", "refinery-archived"]) expect(codes.has(c), "server: " + c).toBe(true);
    for (const c of codes) expect(app.includes(c), "app reads " + c).toBe(true);
  });
  it("the statuses are the route's: 502 for the model and the context, 503 for off and not local, 409 for archived", () => {
    expect(chat).toMatch(/ChatRefused\(502, "chat-unavailable"/);
    expect(chat).toMatch(/ChatRefused\(503, "chat-not-local"/);
    expect(routes).toMatch(/refinery-archived" }, 409\)/);
    expect(routes).toMatch(/chat-context-unavailable" }, 502\)/);
    expect(routes).toMatch(/code: "chat-off" }, 503\)/);
  });
  it("the server writes the question and the answer together AFTER the model call (so a known refusal wrote nothing)", () => {
    const a = routes.indexOf("chatCall(cfg");
    const b = routes.indexOf("rooms.appendExchange(");
    expect(a).toBeGreaterThan(0);
    expect(b).toBeGreaterThan(a);
  });
});

describe("drift: the fake the labs serve", () => {
  const fake = readFileSync(resolve(__dirname, "../e2e/chat-fake.mjs"), "utf8");
  it("the fake the labs serve answers the codes it can with the same status", () => {
    expect(fake).toMatch(/code: "chat-off" \}\)?/);
    expect(fake).toMatch(/status: 503, body: \{ error: "chat is off[^}]*code: "chat-off"/);
    expect(fake).toMatch(/status: 503, body: \{ error: "chat is refused[^}]*code: "chat-not-local"/);
    expect(fake).toMatch(/status: 409, body: \{ error: "this idea's refinery is archived[^}]*code: "refinery-archived"/);
  });
});
