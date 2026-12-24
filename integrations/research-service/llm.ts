/**
 * llm.ts — the research engine's chat seam, with an upstream-DOWN fast path
 * (mr-research-failfast, 2026-10-13).
 *
 * Why this exists. On 2026-10-13 the model container was stopped for ~7 h. Every
 * chat() call treated the gateway's 502 ("llm-queue: [Errno -3] Temporary failure
 * in name resolution") as backpressure and retried for the full 25-minute
 * CHAT_RETRY_BUDGET_MS. An article job makes three calls, so each job took ~77
 * minutes to fail, serially, while its caller had long given up.
 *
 * Two different conditions were sharing one budget:
 *
 *   OVERLOAD  429 / 503 / 504, or a 502 that does not name an unreachable upstream:
 *             the queue is saturated or the model is swapping. The request WILL
 *             be served if we come back - keep riding it out for the long budget.
 *   DOWN      the gateway answered, but says the model upstream cannot be reached
 *             (name resolution, all connection attempts failed, LiteLLM's
 *             "Connection error." when llm-queue is gone), or the
 *             gateway itself cannot be reached. Waiting 25 minutes per call does
 *             not make it come back - a short budget (CHAT_DOWN_BUDGET_MS), then
 *             a process-wide DOWN latch so every later call fails at once.
 *
 * The latch (ModelHealth) is the "model down" signal for the job layer: a job
 * whose call hit it is PAUSED (requeued), the dispatcher stops claiming, and a
 * single probe re-checks the model on an interval; the first success clears it.
 *
 * Everything time-shaped (fetch, sleep, now) is injectable so tests drive the
 * REAL retry loop against a real stub HTTP gateway on a virtual clock.
 */

export type FailureClass = "down" | "overload" | "fatal";

/** Bodies that mean "the model cannot be reached", matched on 500/502/503 only.
 *  Derived from bodies CAPTURED through the real chain (llm-queue:local + the
 *  gateway's LiteLLM image, offline; table + provenance in
 *  fixtures/gateway-bodies.ts, every row asserted in llm.test.ts):
 *    502 "llm-queue: [Errno -3] Temporary failure in name resolution"  upstream container gone
 *    502 "llm-queue: All connection attempts failed"                   upstream not listening
 *    500 "OpenAIException - Connection error."                         llm-queue gone / refusing
 *  NOT down (deliberately): an EMPTY "llm-queue: ." (upstream reset or read timeout -
 *  ambiguous, the next attempt tells), "Server disconnected without sending a
 *  response" (one dropped request), llama-swap's 500 "health check timed out" (a
 *  cold load, still fatal as at base), and 429s. LiteLLM strips llm-queue's
 *  `upstream_error` envelope, so that word never reaches this engine. */
const DOWN_BODY =
  /name resolution|name or service not known|nodename nor servname|all connection attempts failed|connection refused|connection error\.|apiconnectionerror|cannot connect to host|no route to host|host is unreachable|network is unreachable|\[errno -[23]\]|\[errno 111\]/i;

/** A FIXED, text-free reason code for a down condition - what /health and the
 *  job read expose (never the raw gateway text). */
export type DownCode = "upstream_unresolvable" | "upstream_refused" | "queue_unreachable" | "gateway_unreachable" | "model_unreachable";

export function downCode(status: number, detail: string): DownCode {
  if (status === 0) return "gateway_unreachable";
  if (/name resolution|name or service not known|nodename nor servname|\[errno -[23]\]/i.test(detail)) return "upstream_unresolvable";
  if (/all connection attempts failed|connection refused|\[errno 111\]/i.test(detail)) return "upstream_refused";
  if (/connection error\.|apiconnectionerror/i.test(detail)) return "queue_unreachable";
  return "model_unreachable";
}

export function classifyChatFailure(status: number, body: string): FailureClass {
  if ((status === 500 || status === 502 || status === 503) && DOWN_BODY.test(body)) return "down";
  if (status === 429 || status === 502 || status === 503 || status === 504) return "overload";
  return "fatal";
}

/** Thrown when the model is DOWN (short budget exhausted, latch already set, or
 *  the latch was already set). `code` is the machine-readable signal; `reason` is
 *  the raw detail for logs and authenticated job reads; `downCode` is text-free. */
export class ModelDownError extends Error {
  readonly code = "model_down";
  constructor(readonly reason: string, readonly latched: boolean, readonly downCode: DownCode = "model_unreachable") {
    super(`model_down: ${reason}`);
    this.name = "ModelDownError";
  }
}

export function isModelDownError(e: unknown): e is ModelDownError {
  return e instanceof ModelDownError || (e as { code?: string })?.code === "model_down";
}

/** Why a call that needs text came back with none. A fixed, text-free code: it is what the run's record and
 *  /health carry (rw-report-never-empty).
 *    reasoning_only  the model sent reasoning (reasoning_content / a think block) and no answer
 *    cut_off         the model stopped at its length limit with no answer text
 *    model_error     the gateway answered 200 but the body is an error, ends in one, or cannot be read
 *    no_text         content missing, null or blank, and nothing said why */
export type EmptyReason = "reasoning_only" | "cut_off" | "model_error" | "no_text";

/** Thrown by chat() when the answer carries no text. An empty answer is never a good answer: before this, `content ?? ""`
 *  handed "" to every caller as if it were one. `finish` is the stop reason the gateway gave (null when it gave none). */
export class EmptyAnswerError extends Error {
  readonly code = "empty_answer";
  constructor(readonly reason: EmptyReason, readonly finish: string | null, readonly reasoningChars: number) {
    super(`empty_answer: ${reason} (finish ${finish ?? "none"})`);
    this.name = "EmptyAnswerError";
  }
}

export function isEmptyAnswerError(e: unknown): e is EmptyAnswerError {
  return e instanceof EmptyAnswerError || (e as { code?: string })?.code === "empty_answer";
}

/** The text of an answer with its reasoning taken out: think / thinking blocks (closed, or cut off inside one). A bare
 *  closing tag (a model that reasons first and closes without opening) makes what is BEFORE it reasoning only if readable
 *  text follows it; otherwise the text stays and only the tag goes (a good report followed by a stray tag is a good report). */
export function textOutsideThinking(content: string): string {
  const s = content.replace(/<(think|thinking)>[\s\S]*?<\/(?:think|thinking)>/gi, "").replace(/<(think|thinking)>[\s\S]*$/i, "");
  const closes = [...s.matchAll(/<\/(?:think|thinking)>/gi)];
  if (!closes.length) return s;
  const last = closes[closes.length - 1];
  const after = s.slice((last.index ?? 0) + last[0].length);
  return /[\p{L}\p{N}]/u.test(after) ? after : s.replace(/<\/(?:think|thinking)>/gi, "");
}

/** THE ONE LINE between "a report" and "no report": after the reasoning is taken out, does ANYTHING that shows a word
 *  (a letter or a digit in any script) remain? Invisible characters, spaces, a lone rule, an empty code fence, a lone `#`
 *  or bullet show no word: not a report. Anything with a word is a report, even a bad one (a refusal, a repeated
 *  prompt, a cut sentence): judging its quality is not this function's job. */
export function hasReadableText(content: string): boolean {
  return /[\p{L}\p{N}]/u.test(textOutsideThinking(content));
}

/** The line for a call that asks for JSON (`opts.json`): `{}` and `[]` are real structured answers ("no gaps", "no proposals"),
 *  so only an answer with NOTHING visible left (after the reasoning, whitespace and invisible characters) is empty. */
export function hasStructuredContent(content: string): boolean {
  return textOutsideThinking(content).replace(/[\s\p{Cf}\p{Zs}\u00ad]/gu, "").length > 0;
}

/** What the service has seen of the model's answers since it started - /health reads it. Counts only. */
export interface AnswerStats {
  answers: number;
  empty: number;
  empty_by_reason: Record<EmptyReason, number>;
  /** the stop reason the gateway gave, for every answer (key "none" = it gave none) */
  finish: Record<string, number>;
}

/** Two lanes' counts as one (the research key and the branch key answer from the same model). */
export function mergeAnswerStats(...all: AnswerStats[]): AnswerStats {
  const out: AnswerStats = { answers: 0, empty: 0, empty_by_reason: { reasoning_only: 0, cut_off: 0, model_error: 0, no_text: 0 }, finish: {} };
  for (const a of all) {
    out.answers += a.answers; out.empty += a.empty;
    for (const k of Object.keys(a.empty_by_reason) as EmptyReason[]) out.empty_by_reason[k] += a.empty_by_reason[k];
    for (const [k, n] of Object.entries(a.finish)) out.finish[k] = (out.finish[k] ?? 0) + n;
  }
  return out;
}

export interface ModelHealthSnapshot {
  state: "up" | "down";
  since: string | null;
  reason: DownCode | null;
  last_check: string | null;
}

/** Process-wide model-down latch. One instance per process. */
export class ModelHealth {
  #downSince: number | null = null;
  #reason = "";
  #code: DownCode | null = null;
  #lastCheck: number | null = null;
  #quiet = false;
  constructor(private readonly log: (line: string) => void = console.log) {}

  get isDown(): boolean { return this.#downSince !== null; }
  /** Calls fail fast only on a latch a REAL call set. A "quiet" latch (set by a pure-extra retry, rw-report-never-empty) is the
   *  service's knowledge of an outage - the dispatcher stops claiming and probes - but does not fail the calls of a run that
   *  is going on: its own next call meets the outage itself, exactly as it would on the base. */
  get blocksCalls(): boolean { return this.#downSince !== null && !this.#quiet; }
  get downSince(): number | null { return this.#downSince; }
  get reason(): string { return this.#reason; }
  get code(): DownCode | null { return this.#code; }

  markDown(reason: string, now: number, code: DownCode = "model_unreachable", quiet = false): void {
    this.#quiet = this.#downSince === null ? quiet : this.#quiet && quiet;
    if (this.#downSince === null) {
      this.#downSince = now;
      this.log(`[model] DOWN: ${reason} - pausing research until a probe succeeds`);
    }
    this.#reason = reason;
    this.#code = code;
    this.#lastCheck = now;
  }

  markUp(now: number): void {
    if (this.#downSince !== null) {
      this.log(`[model] UP again after ${Math.round((now - this.#downSince) / 1000)}s down`);
    }
    this.#downSince = null;
    this.#quiet = false;
    this.#reason = "";
    this.#code = null;
    this.#lastCheck = now;
  }

  noteCheck(now: number): void { this.#lastCheck = now; }

  snapshot(): ModelHealthSnapshot {
    return {
      state: this.isDown ? "down" : "up",
      since: this.#downSince === null ? null : new Date(this.#downSince).toISOString(),
      // A fixed code, never the gateway's text: /health is unauthenticated.
      reason: this.isDown ? this.#code : null,
      last_check: this.#lastCheck === null ? null : new Date(this.#lastCheck).toISOString(),
    };
  }
}

export interface ChatOpts {
  json?: boolean;
  nothink?: boolean;
  /** Job cancellation: aborts the in-flight request and the retry loop. */
  signal?: AbortSignal;
  /** rw-boundary-core (plan 09 D9): LiteLLM request tags (`metadata.tags`) - the boundary's proposer calls are
   *  tagged `request-boundary` on the research service's own key (no new consumer). */
  tags?: string[];
  /** rw-report-never-empty: this call is a PURE EXTRA (a retry of an empty answer): a model outage it meets must not pause the run
   *  (the service's latch still learns of it); a person's stop still goes through. */
  extra?: boolean;
  /** rw-report-never-empty: bound this call (its request and its retry budget) to this many ms; absent = the
   *  configured budgets. A caller with a deadline of its own asks for less, never more. */
  timeoutMs?: number;
}

export interface ChatConfig {
  base: string;
  apiKey: string;
  model: string;
  nothinkSuffix: string;
  retryBudgetMs: number; // OVERLOAD budget per call (default 25 min)
  downBudgetMs: number; // DOWN budget per call (default 3 min)
  fetchTimeoutMs: number; // per-attempt bound (a stalled TCP connection)
  probeTimeoutMs: number;
  health: ModelHealth;
  fetch?: typeof fetch;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  now?: () => number;
  backoff?: (attempt: number) => number;
  log?: (line: string) => void;
}

export function realSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason ?? new DOMException("aborted", "AbortError"));
    const t = setTimeout(() => { signal?.removeEventListener("abort", onAbort); resolve(); }, ms);
    const onAbort = () => { clearTimeout(t); reject(signal!.reason ?? new DOMException("aborted", "AbortError")); };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Capped exponential backoff with jitter: ~10s, 15s, 22s … cap 90s. */
export function backoffMs(attempt: number): number {
  const base = Math.min(90_000, 10_000 * Math.pow(1.5, attempt));
  return Math.floor(base * (0.75 + Math.random() * 0.5));
}

function abortError(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException("aborted", "AbortError");
}

/** Builds the per-process chat() and probe() over one ModelHealth latch. */
export function createChat(cfg: ChatConfig) {
  const fetchFn = cfg.fetch ?? fetch;
  const sleep = cfg.sleep ?? realSleep;
  const now = cfg.now ?? Date.now;
  const backoff = cfg.backoff ?? backoffMs;
  const log = cfg.log ?? console.log;
  const url = `${cfg.base}/chat/completions`;
  const headers = { Authorization: `Bearer ${cfg.apiKey}`, "Content-Type": "application/json" };

  const stats: AnswerStats = {
    answers: 0, empty: 0, empty_by_reason: { reasoning_only: 0, cut_off: 0, model_error: 0, no_text: 0 }, finish: {},
  };

  type Attempt =
    | { ok: true; content: string; finish: string | null; reasoningChars: number; errored: boolean }
    | { ok: false; cls: FailureClass; detail: string; status: number };

  async function attempt(body: string, timeoutMs: number, signal?: AbortSignal): Promise<Attempt> {
    const timeout = AbortSignal.timeout(timeoutMs);
    const sig = signal ? AbortSignal.any([timeout, signal]) : timeout;
    let r: Response;
    try {
      r = await fetchFn(url, { method: "POST", headers, body, signal: sig });
    } catch (e) {
      if (signal?.aborted) throw abortError(signal);
      if (timeout.aborted) {
        // Bounded wait (C6): the gateway took the request and never answered.
        // Not evidence the model is gone - count it as overload.
        return { ok: false, cls: "overload", status: 0, detail: `no response within ${timeoutMs}ms` };
      }
      // The gateway itself is unreachable (connection refused, DNS): down.
      return { ok: false, cls: "down", status: 0, detail: `network: ${(e as Error).message}`.slice(0, 300) };
    }
    if (r.ok) {
      // a body that is cut off or not JSON throws here, exactly as before: that is an ERROR, not an empty answer
      const d: { choices?: Array<{ message?: { content?: unknown; reasoning_content?: unknown; reasoning?: unknown }; finish_reason?: unknown }>; error?: unknown } | null = await r.json();
      const choice = d?.choices?.[0];
      const m = choice?.message;
      const content = typeof m?.content === "string" ? m.content : "";
      const reasoning = [m?.reasoning_content, m?.reasoning].find((x) => typeof x === "string" && x.trim()) as string | undefined;
      const finish = typeof choice?.finish_reason === "string" ? choice.finish_reason : null;
      // an error object in a 200 body, or a stop reason of "error": the stream broke after the gateway had said yes
      const errored = d?.error != null || finish === "error";
      return { ok: true, content, finish, reasoningChars: reasoning?.length ?? 0, errored };
    }
    const text = (await r.text()).slice(0, 300);
    return { ok: false, cls: classifyChatFailure(r.status, text), status: r.status, detail: text };
  }

  async function chat(system: string, user: string, opts: ChatOpts = {}, queueUser = ""): Promise<string> {
    const model = opts.nothink ? `${cfg.model}${cfg.nothinkSuffix}` : cfg.model;
    const body = JSON.stringify({
      model, temperature: 0.2,
      ...(queueUser ? { user: queueUser } : {}),
      ...(opts.json ? { response_format: { type: "json_object" } } : {}),
      ...(opts.tags?.length ? { metadata: { tags: opts.tags } } : {}),
      messages: [{ role: "system", content: system }, { role: "user", content: user }],
    });
    const budgetMs = opts.timeoutMs && opts.timeoutMs > 0 ? Math.min(cfg.retryBudgetMs, opts.timeoutMs) : cfg.retryBudgetMs;
    const bounded = Boolean(opts.timeoutMs && opts.timeoutMs > 0);
    const deadline = now() + budgetMs;
    let lastFailure = ""; // the last real answer of the gateway, for the bound's own message
    let downStartedAt: number | null = null;
    for (let i = 0; ; i++) {
      if (opts.signal?.aborted) throw abortError(opts.signal);
      // The latch: once the model is confirmed down, nobody spends a budget on it.
      // Fail-open callers (the injection / relevance screens) get NO shortcut before
      // the latch: a blip is waited out exactly like any other call (round 2).
      if (cfg.health.blocksCalls) throw new ModelDownError(cfg.health.reason, true, cfg.health.code ?? "model_unreachable");
      // ONE clock for a bounded call: each request, each wait and the call's own retries all end at `deadline`
      const left = deadline - now();
      if (bounded && left <= 0) throw new Error(lastFailure || `chat: no response within ${opts.timeoutMs}ms`);
      const a = await attempt(body, bounded ? Math.max(1, Math.min(cfg.fetchTimeoutMs, left)) : cfg.fetchTimeoutMs, opts.signal);
      if (a.ok) {
        cfg.health.markUp(now());
        stats.answers++;
        const fkey = a.finish ?? "none";
        stats.finish[fkey] = (stats.finish[fkey] ?? 0) + 1;
        // An answer with text goes back exactly as it came. One without is NOT a good answer.
        if (opts.json ? hasStructuredContent(a.content) : hasReadableText(a.content)) return a.content;
        const hadThinking = a.reasoningChars > 0 || /<\/?think(ing)?>/i.test(a.content);
        const reason: EmptyReason = a.errored ? "model_error" : hadThinking ? "reasoning_only" : a.finish === "length" ? "cut_off" : "no_text";
        stats.empty++;
        stats.empty_by_reason[reason]++;
        throw new EmptyAnswerError(reason, a.finish, a.reasoningChars);
      }
      const label = a.status ? `chat ${a.status}` : "chat";
      lastFailure = a.status ? `chat ${a.status}: ${a.detail}` : `chat: ${a.detail}`;
      if (a.cls === "fatal") throw new Error(`chat ${a.status}: ${a.detail}`);
      if (a.cls === "down") {
        const reason = `${label}: ${a.detail}`;
        const code = downCode(a.status, a.detail);
        downStartedAt ??= now();
        if (now() - downStartedAt >= cfg.downBudgetMs || now() >= deadline) {
          cfg.health.markDown(reason, now(), code, opts.extra === true);
          throw new ModelDownError(reason, true, code);
        }
        log(`${label} (upstream down); retry in ${Math.round(backoff(i) / 1000)}s [attempt ${i + 1}]`);
      } else {
        downStartedAt = null; // reachable again, just busy
        if (now() >= deadline) throw new Error(a.status ? `chat ${a.status}: ${a.detail}` : `chat: ${a.detail}`);
        log(`${label} (backpressure); retry in ${Math.round(backoff(i) / 1000)}s [attempt ${i + 1}]`);
      }
      await sleep(bounded ? Math.max(0, Math.min(backoff(i), deadline - now())) : backoff(i), opts.signal);
    }
  }

  /** One bounded re-check of the model (single attempt, bypasses the latch).
   *  Returns true when the model answered or is reachable-but-busy; false when
   *  it is still DOWN or did not answer within probeTimeoutMs. */
  async function probe(queueUser = ""): Promise<boolean> {
    const body = JSON.stringify({
      model: `${cfg.model}${cfg.nothinkSuffix}`, temperature: 0, max_tokens: 1,
      ...(queueUser ? { user: queueUser } : {}),
      messages: [{ role: "user", content: "ping" }],
    });
    let a: Attempt;
    try {
      a = await attempt(body, cfg.probeTimeoutMs);
    } catch (e) {
      cfg.health.noteCheck(now());
      log(`[model] probe failed: ${(e as Error).message}`);
      return false;
    }
    if (a.ok || (a.cls !== "down" && a.status !== 0)) {
      cfg.health.markUp(now());
      return true;
    }
    if (a.cls === "down") cfg.health.markDown(`${a.status ? `chat ${a.status}` : "chat"}: ${a.detail}`, now(), downCode(a.status, a.detail));
    else cfg.health.noteCheck(now());
    return false;
  }

  return { chat, probe, stats: (): AnswerStats => structuredClone(stats) };
}
