// rw-lost-answers-honest: the shared rule itself (src/lib/lost-answer.ts) and the places that call it, as a table, so that a change of the rule shows in every caller.
import { describe, it, expect, afterEach } from "vitest";
import { ApiError, setFetcher } from "../src/lib/api";
import { isLost, outcomeOf, readBack, sameValue, untilKnown, SETTLE_DELAYS, READ_BACK_MS } from "../src/lib/lost-answer";
import { outOfError } from "../src/screens/chat/used-data";
import { deleteVoice } from "../src/screens/voices/voices-data";
import { outcomeOf as startOutcome } from "../src/components/textcheck/known";
import { UnreadableAnswer, failureText } from "../src/lib/failure-text";

const api = (s: number, body: Record<string, unknown> = {}) => new ApiError(s, body);

describe("outcomeOf: refused only when the workbench itself answered 4xx (or the app's own door refused the address)", () => {
  for (const s of [0, 400, 401, 403, 404, 409, 413, 422, 429]) it(`status ${s}: refused`, () => expect(outcomeOf(api(s))).toBe("refused"));
  for (const s of [408, 499, 500, 501, 502, 503, 504, 599]) it(`status ${s}: unknown`, () => expect(outcomeOf(api(s))).toBe("unknown"));
  it("a thrown error that is not an ApiError is unknown (a dropped connection, an abort, an unreadable answer)", () => {
    for (const e of [new TypeError("Failed to fetch"), new DOMException("aborted", "AbortError"), new UnreadableAnswer("not JSON"), new Error("unexpected answer"), "x", null, undefined]) expect(isLost(e)).toBe(true);
  });
  it("408 and 499 are lost answers (a proxy's time-out does not prove the request was not processed); their neighbours are refusals", () => {
    expect(outcomeOf(api(408))).toBe("unknown");
    expect(outcomeOf(api(499))).toBe("unknown");
    for (const s of [407, 409, 498, 400]) expect(outcomeOf(api(s))).toBe("refused");
  });
});

describe("the callers read the one rule the same way", () => {
  it("Chat: status 0 is a refusal ('failed'), 4xx is by status, 5xx and thrown errors are 'maybe'", () => {
    expect(outOfError(api(0))).toEqual({ ok: false, why: "failed" });
    expect(outOfError(api(403))).toEqual({ ok: false, why: "forbidden" });
    expect(outOfError(api(422))).toEqual({ ok: false, why: "refused" });
    expect(outOfError(api(404))).toEqual({ ok: false, why: "failed" });
    for (const e of [api(408), api(499), api(500), api(502), api(503), api(504), new TypeError("x")]) expect(outOfError(e)).toEqual({ ok: false, why: "maybe" });
  });
  it("Voices: status 0 is a refusal (the plain fallback), 409 keeps the server's words, 5xx and a thrown error are the lost-answer words", async () => {
    const run = async (e: unknown) => { setFetcher(async () => { throw e; }); return deleteVoice("v1"); };
    expect(await run(api(0))).toEqual({ ok: false, message: "Could not remove the voice." });
    expect(await run(api(409, { error: "a presenter uses it" }))).toMatchObject({ ok: false, message: "A presenter uses it." });
    for (const e of [api(408), api(499), api(502), api(500), new TypeError("Failed to fetch")]) expect(await run(e)).toMatchObject({ ok: false, unknown: true });
  });
  it("Start text (components/textcheck/known.ts): the same rule, with 0, 408 and 499 read as unknown, as before", () => {
    expect(startOutcome(api(400)).kind).toBe("refused");
    expect(startOutcome(api(429)).kind).toBe("refused");
    expect(startOutcome(api(0)).kind).toBe("unknown");
    expect(startOutcome(api(408)).kind).toBe("unknown");
    expect(startOutcome(api(499)).kind).toBe("unknown");
    expect(startOutcome(api(500)).kind).toBe("unknown");
    expect(startOutcome(new TypeError("x")).kind).toBe("unknown");
    expect(startOutcome(api(400, { code: "start_unknown" })).kind).toBe("unknown");
    expect(startOutcome(api(500, { code: "text_refused" })).kind).toBe("refused");
    expect(startOutcome(api(500, { code: "start_not_noted", once_for_s: 5 }))).toEqual({ kind: "started", again: true });
  });
});

describe("failureText gives the lost-answer cause for every lost answer", () => {
  const msg = (e: unknown) => failureText(e).message;
  it("408 and 499 say the server could not complete this; other 4xx say it did not accept this; 403 and the registry's words are as before", () => {
    expect(msg(api(408))).toBe("the server could not complete this");
    expect(msg(api(499))).toBe("the server could not complete this");
    expect(msg(api(422))).toBe("the server did not accept this");
    expect(msg(api(403))).toBe("you are not allowed to do this");
    expect(msg(api(400, { error: "must be true or false" }))).toBe("must be true or false");
    expect(msg(api(502))).toBe("the server could not complete this");
    expect(msg(new TypeError("x"))).toBe("could not reach the server");
  });
});

describe("readBack, untilKnown, sameValue", () => {
  afterEach(() => { SETTLE_DELAYS.ms = [0, 2500, 6000]; READ_BACK_MS.ms = 12000; });
  it("readBack answers with the value, or {ok:false} when the read throws", async () => {
    expect(await readBack(async () => 7)).toEqual({ ok: true, value: 7 });
    expect(await readBack(async () => { throw new Error("x"); })).toEqual({ ok: false });
  });
  it("readBack cuts a read that never answers at the limit and aborts its request", async () => {
    let aborted = false;
    const t0 = Date.now();
    const r = await readBack((signal) => new Promise<never>(() => { signal.addEventListener("abort", () => { aborted = true; }); }), 40);
    expect(r).toEqual({ ok: false });
    expect(aborted).toBe(true);
    expect(Date.now() - t0).toBeLessThan(2000);
  });
  it("readBack's default limit is READ_BACK_MS", async () => {
    READ_BACK_MS.ms = 30;
    expect(await readBack(() => new Promise<never>(() => {}))).toEqual({ ok: false });
  });
  it("untilKnown tries again after an unknown, stops at the first answer, and gives up after the last delay", async () => {
    SETTLE_DELAYS.ms = [0, 5, 10];
    let n = 0;
    expect(await untilKnown(async () => (++n < 3 ? { kind: "unknown" } : { kind: "landed" }))).toEqual({ kind: "landed" });
    expect(n).toBe(3);
    n = 0;
    expect(await untilKnown(async () => { n++; return { kind: "unknown" }; })).toEqual({ kind: "unknown" });
    expect(n).toBe(3);
    n = 0;
    expect(await untilKnown(async () => { n++; return { kind: "not-landed" }; })).toEqual({ kind: "not-landed" });
    expect(n).toBe(1);
  });
  it("sameValue compares objects by content, whatever the order of their keys", () => {
    expect(sameValue({ a: 1, b: [1, { c: 2, d: 3 }] }, { b: [1, { d: 3, c: 2 }], a: 1 })).toBe(true);
    expect(sameValue({ a: 1 }, { a: 2 })).toBe(false);
    expect(sameValue([1, 2], [2, 1])).toBe(false);
  });
});
