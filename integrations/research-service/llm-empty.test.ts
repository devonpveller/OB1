/**
 * llm-empty.test.ts - an answer without text is not a good answer (rw-report-never-empty).
 *
 * On 2026-12-23 a run ended `done` with findings of 10,800 characters and a report of 0: llm.ts took a missing message
 * content as "" (`content ?? ""`) and handed it to the report step as if it were an answer. These cases drive the REAL
 * chat() against a stand-in gateway (an injected fetch that answers as the gateway would, on a virtual clock) with every
 * way an answer has no text, and pin that an answer WITH text comes back byte for byte as before.
 *
 * Run: deno test --allow-net --allow-env --allow-read llm-empty.test.ts
 */
import { assert, assertEquals, assertInstanceOf, assertRejects } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { createChat, EmptyAnswerError, hasReadableText, isEmptyAnswerError, mergeAnswerStats, ModelHealth, textOutsideThinking } from "./llm.ts";

const MIN = 60_000;

/** The body a gateway sends for one answer. */
const body = (message: Record<string, unknown> | null, finish: string | null = "stop", extra: Record<string, unknown> = {}) =>
  JSON.stringify({ choices: message === null ? [] : [{ message, ...(finish === null ? {} : { finish_reason: finish }) }], ...extra });

function make(answer: () => Response, over: { timeoutSeen?: number[] } = {}) {
  let t = 1_760_000_000_000;
  const requests: Array<{ model: string; messages: Array<{ content: string }> }> = [];
  const llm = createChat({
    base: "http://stand-in/v1", apiKey: "k", model: "local-large", nothinkSuffix: ":nothink",
    retryBudgetMs: 25 * MIN, downBudgetMs: 3 * MIN, fetchTimeoutMs: 45 * MIN, probeTimeoutMs: 30_000,
    health: new ModelHealth(() => {}), now: () => t, sleep: (ms) => { t += ms; return Promise.resolve(); }, log: () => {},
    fetch: ((_u: string, init: RequestInit) => {
      requests.push(JSON.parse(String(init.body)));
      return Promise.resolve(answer());
    }) as unknown as typeof fetch,
  });
  return { llm, requests };
}

const ok = (b: string) => () => new Response(b, { status: 200, headers: { "content-type": "application/json" } });

Deno.test("an answer WITH text comes back exactly as it came, with or without a think block around it", async () => {
  for (const text of ["# Report\nBody [Source 1].", "  padded \n", "<think>hm</think>The answer.", "reasoning</think>answer"]) {
    const { llm } = make(ok(body({ content: text })));
    assertEquals(await llm.chat("s", "u"), text);
  }
});

Deno.test("empty: content missing, null, blank, whitespace - each is an EmptyAnswerError, never ''", async () => {
  const cases: Array<[string, Record<string, unknown>]> = [
    ["missing", {}], ["null", { content: null }], ["blank", { content: "" }], ["whitespace", { content: " \n\t " }],
  ];
  for (const [name, message] of cases) {
    const { llm } = make(ok(body(message)));
    const e = await assertRejects(() => llm.chat("s", "u"), EmptyAnswerError, "", name);
    assertEquals(e.reason, "no_text", name);
    assertEquals(e.finish, "stop", name);
  }
  // no choices at all
  const { llm } = make(ok(body(null)));
  const e = await assertRejects(() => llm.chat("s", "u"), EmptyAnswerError);
  assertEquals(e.reason, "no_text");
  assertEquals(e.finish, null);
});

Deno.test("empty: only reasoning (reasoning_content, reasoning, a think block, a think block cut off) is reasoning_only", async () => {
  const cases: Array<[string, Record<string, unknown>, string]> = [
    ["reasoning_content", { content: "", reasoning_content: "Let me think about the findings..." }, "stop"],
    ["reasoning field", { content: null, reasoning: "step 1, step 2" }, "stop"],
    ["a closed think block", { content: "<think>all of it was thinking</think>\n" }, "stop"],
    ["a think block cut off", { content: "<think>still thinking when the limit came" }, "length"],
    ["reasoning ate the whole answer", { content: "", reasoning_content: "x".repeat(5000) }, "length"],
  ];
  for (const [name, message, finish] of cases) {
    const { llm } = make(ok(body(message, finish)));
    const e = await assertRejects(() => llm.chat("s", "u"), EmptyAnswerError, "", name);
    assertEquals(e.reason, "reasoning_only", name);
    assertEquals(e.finish, finish, name);
  }
});

Deno.test("empty: cut off by the length limit with nothing written is cut_off, and the stop reason is kept", async () => {
  const { llm } = make(ok(body({ content: "" }, "length")));
  const e = await assertRejects(() => llm.chat("s", "u"), EmptyAnswerError);
  assertEquals([e.reason, e.finish], ["cut_off", "length"]);
});

Deno.test("an error in the stream: a 200 whose body is an error object or a stop reason of error is EMPTY (as on the base it was \"\"); a body cut off or not JSON is an ERROR, as on the base", async () => {
  const cases: Array<[string, string]> = [
    ["error object", JSON.stringify({ error: { message: "llama-server: slot released", type: "server_error" } })],
    ["finish_reason error", body({ content: "" }, "error")],
    ["error beside empty choice", body({ content: "" }, "stop", { error: { message: "stream broke" } })],
  ];
  for (const [name, b] of cases) {
    const { llm } = make(ok(b));
    const e = await assertRejects(() => llm.chat("s", "u"), EmptyAnswerError, "", name);
    assertEquals(e.reason, "model_error", name);
  }
  for (const b of ['{"choices":[{"message":{"content":"The rep', "<html>502</html>"]) {
    const { llm } = make(ok(b));
    const e = await assertRejects(() => llm.chat("s", "u"), SyntaxError);
    assert(!isEmptyAnswerError(e), "an unreadable body is an error, not an empty answer: the base's own path");
  }
});

Deno.test("text then a stop reason of length is still text: the answer is returned as it came (counted, not changed)", async () => {
  const { llm } = make(ok(body({ content: "The report begins and is cut mid-sen" }, "length")));
  assertEquals(await llm.chat("s", "u"), "The report begins and is cut mid-sen");
  assertEquals(llm.stats().finish, { length: 1 });
  assertEquals(llm.stats().empty, 0);
});

Deno.test("the stop reason of every answer is counted; an empty one is counted by reason", async () => {
  const bodies = [body({ content: "a" }), body({ content: "b" }, "length"), body({ content: "" }, "length"), body({ content: "", reasoning_content: "r" }),
    body({ content: "" }, null), '{"choices":[{"message":{"conte']; // none finish
  let i = 0;
  const { llm } = make(() => new Response(bodies[i++], { status: 200 }));
  for (let k = 0; k < bodies.length; k++) await llm.chat("s", "u").catch(() => {});
  const s = llm.stats();
  assertEquals(s.answers, 5); // the cut body is an error, not an answer
  assertEquals(s.empty, 3);
  assertEquals(s.empty_by_reason, { reasoning_only: 1, cut_off: 1, model_error: 0, no_text: 1 });
  assertEquals(s.finish, { stop: 2, length: 2, none: 1 });
  const m = mergeAnswerStats(s, s);
  assertEquals([m.answers, m.empty, m.empty_by_reason.cut_off, m.finish.length], [10, 6, 2, 4]);
});

Deno.test("an empty answer proves the model is reachable (markUp): it is not a down signal", async () => {
  let t = 0;
  const health = new ModelHealth(() => {});
  const llm = createChat({
    base: "http://stand-in/v1", apiKey: "k", model: "m", nothinkSuffix: ":nothink", retryBudgetMs: MIN, downBudgetMs: MIN,
    fetchTimeoutMs: MIN, probeTimeoutMs: MIN, health, now: () => t, sleep: (ms) => { t += ms; return Promise.resolve(); }, log: () => {},
    fetch: (() => Promise.resolve(new Response(body({ content: "" }), { status: 200 }))) as unknown as typeof fetch,
  });
  await assertRejects(() => llm.chat("s", "u"), EmptyAnswerError);
  assertEquals(health.isDown, false);
});

Deno.test("timeoutMs bounds ONE call: its request and its retry budget; absent = the configured budgets", async () => {
  // a gateway that never answers within the bound: the call ends at the caller's bound, not at the 25 minutes
  let t = 0;
  const asked: number[] = [];
  const llm = createChat({
    base: "http://stand-in/v1", apiKey: "k", model: "m", nothinkSuffix: ":nothink", retryBudgetMs: 25 * MIN, downBudgetMs: 3 * MIN,
    fetchTimeoutMs: 45 * MIN, probeTimeoutMs: MIN, health: new ModelHealth(() => {}), now: () => t,
    sleep: (ms) => { t += ms; return Promise.resolve(); }, log: () => {},
    fetch: ((_u: string, init: RequestInit) => {
      // the request's own abort signal: record how soon it would fire, then let the clock jump past it
      asked.push(1);
      t += 10 * MIN;
      return Promise.resolve(new Response(`{"error":{"message":"busy"}}`, { status: 429, headers: { "x-t": String(init.signal?.aborted) } }));
    }) as unknown as typeof fetch,
  });
  const started = t;
  await assertRejects(() => llm.chat("s", "u", { timeoutMs: 5 * MIN }), Error, "chat 429");
  assertEquals(asked.length, 1, "past the caller's bound no second request is made");
  assert(t - started <= 11 * MIN);
});

Deno.test("isEmptyAnswerError and textOutsideThinking", () => {
  assert(isEmptyAnswerError(new EmptyAnswerError("no_text", null, 0)));
  assert(isEmptyAnswerError({ code: "empty_answer" }));
  assert(!isEmptyAnswerError(new Error("chat 500")));
  assertInstanceOf(new EmptyAnswerError("cut_off", "length", 0), Error);
  assertEquals(textOutsideThinking("<think>a</think>b<think>c"), "b");
  assertEquals(textOutsideThinking("plain"), "plain");
});

Deno.test("timeoutMs also bounds the REQUEST: a gateway that never answers is cut at the caller's bound, not at the configured 45 minutes", async () => {
  let t = 0;
  let requests = 0;
  const llm = createChat({
    base: "http://stand-in/v1", apiKey: "k", model: "m", nothinkSuffix: ":nothink", retryBudgetMs: 25 * MIN, downBudgetMs: 3 * MIN,
    fetchTimeoutMs: 45 * MIN, probeTimeoutMs: MIN, health: new ModelHealth(() => {}), now: () => t,
    sleep: (ms) => { t += ms; return Promise.resolve(); }, log: () => {},
    // a gateway that holds the request open until the caller's abort signal fires
    fetch: ((_u: string, init: RequestInit) => new Promise((_res, rej) => {
      requests++;
      init.signal!.addEventListener("abort", () => rej(new DOMException("aborted", "AbortError")), { once: true });
    })) as unknown as typeof fetch,
  });
  let guard: ReturnType<typeof setTimeout> | undefined;
  const never = new Promise<string>((_r, rej) => { guard = setTimeout(() => rej(new Error("the request was not bounded by timeoutMs")), 15_000); });
  try {
    await assertRejects(() => Promise.race([llm.chat("s", "u", { timeoutMs: 40 }), never]), Error, "no response within 40ms");
  } finally { clearTimeout(guard); }
  assertEquals(requests >= 1, true);
});

// -- D6: the ONE line between a report and no report -------------------------------------------------------------------
// A text is something that shows a WORD (a letter or a digit, in any script) to a reader once the reasoning is taken out.
// Anything with a word is a report, even a bad one; nothing without one is.
const NOT_TEXT: Array<[string, string]> = [
  ["empty", ""], ["spaces and newlines", " \n\t "], ["non-breaking spaces", "\u00a0\u00a0"], ["zero-width space / joiner", "\u200b\u200d\u200c"],
  ["word joiner", "\u2060"], ["soft hyphen", "\u00ad\u00ad"], ["byte order mark", "\ufeff"], ["a lone rule", "---"], ["a lone star rule", "***"],
  ["an empty code fence", "```\n```"], ["a lone fence marker", "```"], ["a lone #", "#"], ["a # and a space", "# \n"], ["a lone bullet", "- "],
  ["punctuation only", "...!!!"], ["an emoji only", "\ud83d\ude42"], ["a bare closing think tag", "</think>"], ["a bare closing tag and a blank", " </think> \n"],
  ["a thinking block only", "<thinking>plan the report</thinking>"], ["a think block cut off", "<think>still thinking"], ["a think block, then a rule", "<think>x</think>\n---"],
];
const IS_TEXT: Array<[string, string]> = [
  ["one letter", "A"], ["one digit", "7"], ["a heading with a word", "# Report"], ["a refusal", "I can't help with that."], ["another script", "\u65e5\u672c\u8a9e"],
  ["accented", "\u00c4"], ["a fence with code", "```js\nx\n```"], ["text after a think block", "<think>x</think>y"], ["text after a bare closing tag", "reasoning</think>answer"],
  // E6: a good report followed by a stray closing tag, or ending on the literal tag, is a good report (the base delivered it)
  ["a good report, then a stray closing tag", "# Report\n\nThe lamp lasts a thousand hours.\n</think>"], ["a report that ends on the literal tag", "Stop strings such as </think> are matched literally </think>"],
  ["reasoning closed by a bare tag with nothing readable after", "I should write the report.</think>\n"],
  ["a cut sentence", "The lamp holds its colour for about a thousand ho"], ["words around a rule", "--- ok ---"], ["text after a thinking block", "<thinking>x</thinking>The answer."],
];
Deno.test("D6: hasReadableText draws the line once - table", () => {
  for (const [name, t] of NOT_TEXT) assertEquals(hasReadableText(t), false, `not a report: ${name}`);
  for (const [name, t] of IS_TEXT) assertEquals(hasReadableText(t), true, `a report: ${name}`);
});

Deno.test("D6: chat() uses that line: each non-text answer is an EmptyAnswerError (reasoning_only when reasoning shows), each text is returned as it came", async () => {
  for (const [name, t] of NOT_TEXT) {
    const { llm } = make(ok(body({ content: t })));
    const e = await assertRejects(() => llm.chat("s", "u"), EmptyAnswerError, "", name);
    assertEquals(e.reason, /think/i.test(t) ? "reasoning_only" : "no_text", name);
  }
  for (const [name, t] of IS_TEXT) {
    const { llm } = make(ok(body({ content: t })));
    assertEquals(await llm.chat("s", "u"), t, name);
  }
});

// -- D3: ONE clock for a bounded call: requests, waits and the call's own retries -------------------------------------------
Deno.test("D3: a bounded call ends at its bound whatever it spends the time on: a slow 503, a long wait, a hanging request", async () => {
  for (const [name, backoffMs] of [["short waits", 50], ["a wait much longer than the bound", 10_000]] as const) {
    let n = 0;
    const llm = createChat({
      base: "http://stand-in/v1", apiKey: "k", model: "m", nothinkSuffix: ":nothink", retryBudgetMs: 25 * MIN, downBudgetMs: 3 * MIN,
      fetchTimeoutMs: 45 * MIN, probeTimeoutMs: MIN, health: new ModelHealth(() => {}), backoff: () => backoffMs, log: () => {},
      // the first request is a 503 after 60 ms; every later one hangs until the caller's signal fires
      fetch: ((_u: string, init: RequestInit) => ++n === 1
        ? new Promise((res) => setTimeout(() => res(new Response('{"error":{"message":"loading"}}', { status: 503 })), 60))
        : new Promise((_r, rej) => init.signal!.addEventListener("abort", () => rej(new DOMException("aborted", "AbortError")), { once: true }))) as unknown as typeof fetch,
    });
    const t0 = Date.now();
    let guard: ReturnType<typeof setTimeout> | undefined;
    const never = new Promise<string>((_r, rej) => { guard = setTimeout(() => rej(new Error("NOT BOUNDED: " + name)), 15_000); });
    try { await assertRejects(() => Promise.race([llm.chat("s", "u", { timeoutMs: 400 }), never]), Error, "chat"); } finally { clearTimeout(guard); }
    const took = Date.now() - t0;
    assert(took < 8000, `${name}: took ${took} ms for a 400 ms bound (the point: not 45 minutes; a busy host may be slow)`);
  }
});

Deno.test("D6 (JSON calls): `{}` and `[]` are real structured answers (no gaps, no proposals) and are NOT empty; an answer with nothing visible still is", async () => {
  for (const t of ["{}", "[]", '{"gaps":[]}', ' {} ']) {
    const { llm } = make(ok(body({ content: t })));
    assertEquals(await llm.chat("s", "u", { json: true }), t);
  }
  for (const t of ["", "  ", "\u200b", "\u00ad", "<think>x</think>", "</think>"]) {
    const { llm } = make(ok(body({ content: t })));
    await assertRejects(() => llm.chat("s", "u", { json: true }), EmptyAnswerError, "", JSON.stringify(t));
  }
  // the same `{}` asked for as TEXT is not a report
  const { llm } = make(ok(body({ content: "{}" })));
  await assertRejects(() => llm.chat("s", "u"), EmptyAnswerError);
});

Deno.test("an outage met by a pure-extra call is told to NOBODY: no latch, and another run's call that is waiting out the same outage gets its answer", async () => {
  // The outage is a flag the TEST ends (not the wall clock: a busy host must not matter). Run A's EXTRA call meets it and gives up at its DOWN budget, the place where a call tells the latch;
  // run B's ordinary call then starts, waits its own (long) down budget, and gets its answer once the test says the model is back.
  let down = true;
  const health = new ModelHealth(() => {});
  const chatWith = (downBudgetMs: number) => createChat({
    base: "http://stand-in/v1", apiKey: "k", model: "m", nothinkSuffix: ":nothink", retryBudgetMs: 60_000, downBudgetMs, fetchTimeoutMs: 5000, probeTimeoutMs: 50, health,
    sleep: () => new Promise((r) => setTimeout(r, 10)), backoff: () => 10, log: () => {},
    fetch: (() => Promise.resolve(down
      ? new Response("llm-queue: [Errno -3] Temporary failure in name resolution", { status: 502 })
      : new Response(body({ content: "B's text" }), { status: 200 }))) as unknown as typeof fetch,
  });
  const ra = await chatWith(20).chat("s", "u", { extra: true, timeoutMs: 30_000 }).then(() => "text", (e) => e as Error);
  assertEquals((ra as { code?: string }).code, "model_down", "A's extra call met the outage and gave up at its down budget");
  assertEquals(health.isDown, false, "nobody was told: no latch for anyone to fail fast on");
  const b = chatWith(60_000).chat("s", "u");
  await new Promise((r) => setTimeout(r, 100)); // B has been waiting through several of its own retries
  assertEquals(health.isDown, false, "and B's waiting did not latch it either");
  down = false; // the model is back
  assertEquals(await b, "B's text", "B waited out the outage itself, as on the base");
  assertEquals(health.isDown, false);
});

Deno.test("a REAL call that meets the outage latches it, as before", async () => {
  const health = new ModelHealth(() => {});
  const llm = createChat({
    base: "http://stand-in/v1", apiKey: "k", model: "m", nothinkSuffix: ":nothink", retryBudgetMs: 2000, downBudgetMs: 40, fetchTimeoutMs: 300, probeTimeoutMs: 50, health,
    sleep: () => new Promise((r) => setTimeout(r, 5)), backoff: () => 5, log: () => {},
    fetch: (() => Promise.resolve(new Response("llm-queue: [Errno -3] Temporary failure in name resolution", { status: 502 }))) as unknown as typeof fetch,
  });
  await assertRejects(() => llm.chat("s", "u"), Error);
  assertEquals(health.isDown, true);
});

Deno.test("D3/E7: a bounded call that ends at its bound names what the gateway really said (503, 429), not a bare time-out", async () => {
  const llm = createChat({
    base: "http://stand-in/v1", apiKey: "k", model: "m", nothinkSuffix: ":nothink", retryBudgetMs: 25 * MIN, downBudgetMs: 3 * MIN, fetchTimeoutMs: 45 * MIN, probeTimeoutMs: 50,
    health: new ModelHealth(() => {}), backoff: () => 10_000, log: () => {},
    fetch: (() => Promise.resolve(new Response('{"error":{"message":"loading"}}', { status: 503 }))) as unknown as typeof fetch,
  });
  const e = await assertRejects(() => llm.chat("s", "u", { timeoutMs: 120 }), Error);
  assert(/chat 503/.test(e.message), e.message);
});
