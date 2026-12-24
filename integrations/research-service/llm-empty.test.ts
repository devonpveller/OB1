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
import { createChat, EmptyAnswerError, isEmptyAnswerError, mergeAnswerStats, ModelHealth, textOutsideThinking } from "./llm.ts";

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

Deno.test("an error in the stream: a 200 whose body is an error, a stop reason of error, a body cut off - none is an answer", async () => {
  const cases: Array<[string, string]> = [
    ["error object", JSON.stringify({ error: { message: "llama-server: slot released", type: "server_error" } })],
    ["finish_reason error", body({ content: "" }, "error")],
    ["error beside empty choice", body({ content: "" }, "stop", { error: { message: "stream broke" } })],
    ["body cut off", '{"choices":[{"message":{"content":"The rep'],
    ["not JSON", "<html>502</html>"],
  ];
  for (const [name, b] of cases) {
    const { llm } = make(ok(b));
    const e = await assertRejects(() => llm.chat("s", "u"), EmptyAnswerError, "", name);
    assertEquals(e.reason, "model_error", name);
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
  assertEquals(s.answers, 6);
  assertEquals(s.empty, 4);
  assertEquals(s.empty_by_reason, { reasoning_only: 1, cut_off: 1, model_error: 1, no_text: 1 });
  assertEquals(s.finish, { stop: 2, length: 2, none: 1, unreadable: 1 });
  const m = mergeAnswerStats(s, s);
  assertEquals([m.answers, m.empty, m.empty_by_reason.cut_off, m.finish.length], [12, 8, 2, 4]);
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
  const never = new Promise<string>((_r, rej) => { guard = setTimeout(() => rej(new Error("the request was not bounded by timeoutMs")), 3000); });
  try {
    await assertRejects(() => Promise.race([llm.chat("s", "u", { timeoutMs: 40 }), never]), Error, "no response within 40ms");
  } finally { clearTimeout(guard); }
  assertEquals(requests >= 1, true);
});
