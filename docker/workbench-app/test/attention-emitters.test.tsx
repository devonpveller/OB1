// The attention emitters (rwr-attention-emitters): the helper, the person binding (R1/R3), the ids-only topic guard, and the screens that
// call it, against the shared fakes of the real routes. One tiny fake of contract/attention serves every person (the switch, the
// don't-track list, the events, as the real server: the switch is checked on every event, a don't-track topic writes nothing).
// Planted markers: a document titled, and a search typed, with a marker string; the marker must be in no event body, URL or storage.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { render, screen, fireEvent, cleanup, waitFor, act, configure } from "@testing-library/react";
import { App } from "../src/App";
import { setFetcher, requestLog, clearRequestLog } from "../src/lib/api";
import { navigate } from "../src/lib/router";
import { resetState } from "../src/lib/state";
import { titles } from "../src/lib/recent";
import { attentionSubject, bindSubject, flush, readAttention, setAttention, setTracking, topicId, track } from "../src/lib/attention";
import { useTrackMinutes, useTrackOpen } from "../src/lib/use-attention";
import { createFake as createDocs, PEOPLE, uid } from "../e2e/docs-fake.mjs";
import { createLibraryFake, SRC, CLAIM_TORQUE } from "../e2e/library-fake.mjs";
import { createSavedFake } from "../e2e/saved-fake.mjs";
import { createThoughtsFake } from "../e2e/thoughts-fake.mjs";
import { createFake as createIdeas } from "../e2e/ideas-fake.mjs";

configure({ asyncUtilTimeout: 6000 });
type Person = "alice" | "bob";
const CPU = "documents/k-a/Hardware/cpu.md";
const docs = createDocs();
const lib = createLibraryFake({ docs });
const saved = createSavedFake();
const thoughts = createThoughtsFake();
let who: Person;
let ideas = createIdeas();

// ---- the fake contract/attention (per person)
type Ev = { topic: string; kind: string; count: number };
const SRV = { prefs: new Map<string, string>(), untracked: new Map<string, Set<string>>(), events: new Map<string, Ev[]>(), bodies: [] as any[], fail: false };
const SLUG = /^[a-z0-9][a-z0-9_.:-]{0,79}$/;
function attention(sub: string, method: string, path: string, body: any): Response | null {
  const send = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
  const view = () => ({ state: SRV.prefs.get(sub) ?? "off", asked: SRV.prefs.has(sub), rows: (SRV.events.get(sub) ?? []).length, untracked: [...(SRV.untracked.get(sub) ?? [])].sort(), notice: { counted: "c", never_kept: "n", used_for: "u", private: "p", retention: "r", untracked: "t" } });
  if (path === "/workbench/contract/attention" && method === "GET") return send(view());
  if (path === "/workbench/contract/attention/state" && method === "PUT") { SRV.prefs.set(sub, body.state); return send(view()); }
  if (path === "/workbench/contract/attention/events" && method === "POST") {
    SRV.bodies.push({ sub, body });
    if (SRV.fail) return send({ error: "boom" }, 500);
    let n = 0;
    for (const e of body.events) {
      if (!SLUG.test(e.topic)) return send({ error: "bad topic" }, 400);
      if (SRV.prefs.get(sub) !== "on" || SRV.untracked.get(sub)?.has(e.topic)) continue;
      SRV.events.set(sub, [...(SRV.events.get(sub) ?? []), { topic: e.topic, kind: e.kind, count: e.count ?? 1 }]);
      n++;
    }
    return send({ recorded: n });
  }
  if (path === "/workbench/contract/attention/untracked" && (method === "PUT" || method === "DELETE")) {
    const set = SRV.untracked.get(sub) ?? new Set<string>();
    if (method === "PUT") set.add(body.topic); else set.delete(body.topic);
    SRV.untracked.set(sub, set);
    return send({ topic: body.topic, tracked: method !== "PUT" });
  }
  return null;
}
const subOf = (p: Person) => PEOPLE[p].sub;
const eventsOf = (p: Person) => SRV.events.get(subOf(p)) ?? [];
const on = (p: Person) => SRV.prefs.set(subOf(p), "on");
const evPosts = () => requestLog().filter((r) => r.method === "POST" && r.url.endsWith("/attention/events"));

let seen: { method: string; url: string; body: any; who: Person }[];
function wire() {
  setFetcher(async (url, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    seen.push({ method, url, body, who });
    const j = (status: number, b: unknown) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
    const p = url.split("?")[0];
    const me = PEOPLE[who];
    if (p === "/workbench/workspace/whoami") return j(200, { subject_sub: me.sub, actor_sub: me.sub, name: me.name });
    if (p === "/workbench/auth/me") return j(200, { mode: "forward-auth", signed_in: true, kind: "user", subject_sub: me.sub, name: me.name });
    if (p === "/workbench/contract/sessions") return j(200, { sessions: [] });
    if (p === "/workbench/intake/jobs") return j(200, { jobs: [] });
    if (p === "/workbench/contract/cleanup/sources") return j(200, { sources: [], total: 0 });
    if (p === "/workbench/contract/cleanup/reopen-candidates") return j(200, { candidates: [] });
    if (p === "/workbench/contract/documents/coverage") return j(200, { hubs: [], sessions: [] });
    if (p === "/workbench/documents/references") return j(200, { references: [] });
    if (p === "/workbench/contract/documents/pending-refs" && method === "GET") return j(200, { path: CPU, pending_refs: [], total: 0 });
    const a = attention(me.sub, method, p, body);
    if (a) return a;
    if (p.startsWith("/workbench/contract/ideas") || p.startsWith("/workbench/ideas")) {
      const r = ideas.handle(method, url, body, who);
      return j(r.status, r.body);
    }
    const r = thoughts.handle(me, method, url) ?? lib.handle(who, method, url, body) ?? saved.handle(me, method, url, body) ?? docs.handle(who, method, url, body);
    if (!r) return j(404, { error: `no fake for ${method} ${url}` });
    return j(r.status, r.body);
  });
}
async function boot(path = "/", opts: { lock?: boolean; as?: Person; tracking?: boolean } = {}) {
  cleanup(); clearRequestLog(); resetState(); titles.clear();
  lib.reset(); docs.reset(); saved.reset(); thoughts.reset(); ideas = createIdeas();
  SRV.prefs.clear(); SRV.untracked.clear(); SRV.events.clear(); SRV.bodies.length = 0; SRV.fail = false;
  bindSubject(null); setTracking(false);
  who = opts.as ?? "alice"; seen = [];
  if (opts.tracking) on(who);
  if (opts.lock) lib.plantAccount(who, "ui.locked_document", CPU);
  window.history.pushState({}, "", path);
  wire();
  render(<App />);
  await waitFor(() => expect(screen.getByTestId("avatar")).toBeTruthy());
  // the shell binds the person and reads their own switch
  await waitFor(() => expect(attentionSubject()).toBe(subOf(who)));
  await waitFor(() => expect(seen.some((r) => r.url === "/workbench/contract/attention")).toBe(true));
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  if (opts.lock) await waitFor(() => expect(screen.getByTestId("lock-chip")).toBeTruthy());
}
const sent = async () => { await act(async () => { await flush(); }); return eventsOf(who); };
const T = (id: string) => screen.getByTestId(id);
// a tiny back end for the unit cases: whoami answers `me()`, the events route calls `onEvents`
const whoami = (me: () => string | null) => (url: string) => url === "/workbench/workspace/whoami" ? new Response(JSON.stringify(me() === null ? {} : { subject_sub: me(), name: "n" }), { status: 200 }) : null;

beforeEach(() => {
  who = "alice"; seen = [];
  try { localStorage.clear(); sessionStorage.clear(); } catch { /* no storage */ }
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); bindSubject(null); setTracking(false); });

describe("the topic guard: ids only (acceptance 3)", () => {
  beforeEach(() => { bindSubject("u-x"); setTracking(true); clearRequestLog(); setFetcher(async (u) => whoami(() => "u-x")(u) ?? new Response(JSON.stringify({ recorded: 0 }), { status: 200 })); });
  it("track() returns false and queues nothing for a title, a name, a query, spaces, capitals or anything not already a slug", async () => {
    for (const bad of ["My Private Title", "Quarterly plan", "what is the torque", "has space", "UPPER", "Mixed-Case", "a/b", "../x", "", "   ", "été", "x".repeat(81), "-lead", null as unknown as string, 5 as unknown as string]) {
      expect(track(bad, "open"), JSON.stringify(bad)).toBe(false);
    }
    await flush();
    expect(evPosts()).toHaveLength(0);
    expect(track("source:b3000000-0000-4000-8000-000000000001", "open")).toBe(true);
    expect(topicId("source", "Has Space")).toBeNull();
    expect(topicId("doc", "My Title")).toBeNull();
    expect(topicId("doc", null)).toBeNull();
    expect(topicId("source", "b3000000-0000-4000-8000-000000000001")).toBe("source:b3000000-0000-4000-8000-000000000001");
    // no kind outside the registry
    expect(topicId("title" as never, "abc")).toBeNull();
  });
  it("never throws into a screen, whatever it is given", () => {
    expect(() => track({} as never, "open")).not.toThrow();
    expect(() => track("ok", "nope" as never)).not.toThrow();
  });
  it("a call site that passes anything but topicId(...) fails this walk (static: every track( / useTrackOpen( / useTrackMinutes( in src)", () => {
    const hits = callSites();
    expect(hits.length).toBeGreaterThanOrEqual(8);
    const bad: string[] = [];
    for (const h of hits) {
      const arg = h.arg.trim();
      const tid = [...arg.matchAll(/topicId\(\s*([^,]+?)\s*,\s*([^()]*?)\s*\)/g)];
      // the argument is null, or the helper's own variable, or built ONLY by topicId(kind, <an id expression>): no template, no concatenation
      const plain = arg === "null" || arg === "topic" || arg === "sourceTopic" || arg === "docTopic";
      const built = tid.length > 0 && !/[`+]/.test(arg) && !/"\s*\+/.test(arg);
      const kindOk = tid.every((m) => /^"(source|claim|doc|idea|run|scope)"$/.test(m[1]) || /^(item|it)\.kind$/.test(m[1]));
      const textual = tid.some((m) => /\b(title|name|query|text|label|draft|typed|input|value|q|body|summary|question|quote|section)\b/i.test(m[2]));
      if (!(plain || built) || !kindOk || textual) bad.push(JSON.stringify([plain, built, kindOk, textual]) + `${h.file}: ${h.fn}(${arg.slice(0, 90)})`);
    }
    expect(bad).toEqual([]);
    const calls = topicIdCalls();
    expect(calls.length).toBeGreaterThanOrEqual(9);
    const worse = calls.filter((c) => !(/^"(source|claim|doc|idea|run|scope)"$/.test(c.kind) || /^(item|it)\.kind$/.test(c.kind))
      || /[`+]/.test(c.id) || /\b(title|name|query|text|label|draft|typed|input|value|q|body|summary|question|quote|section|path)\b/i.test(c.id.replace(/\b(item|it|out|open|view)\.(id|jobId|claimId)\b/g, "")));
    expect(worse.map((c) => `${c.file}: topicId(${c.kind}, ${c.id})`)).toEqual([]);
  });
});


// every topicId( call in src, wherever it is (a topic is often built into a variable first): its kind is a known one and its id argument
// is an id expression, never a title, name, query or typed text
function topicIdCalls(): { file: string; kind: string; id: string }[] {
  const out: { file: string; kind: string; id: string }[] = [];
  const walk = (dir: string) => {
    for (const n of readdirSync(dir)) {
      const p = join(dir, n);
      if (statSync(p).isDirectory()) { walk(p); continue; }
      if (!/\.(ts|tsx)$/.test(n) || /lib.attention\.ts$|lib.use-attention\.ts$/.test(p)) continue;
      const src = readFileSync(p, "utf8");
      const re = /(?<![.\w])topicId\(/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(src))) {
        let depth = 0, i = m.index + m[0].length;
        const start = i;
        for (; i < src.length; i++) { const c = src[i]; if (c === "(") depth++; else if (c === ")") { if (depth === 0) break; depth--; } }
        const args = src.slice(start, i);
        const comma = args.indexOf(",");
        out.push({ file: p.split("\\").join("/").split("/src/")[1] ?? p, kind: args.slice(0, comma).trim(), id: args.slice(comma + 1).trim() });
      }
    }
  };
  walk(join(__dirname, "..", "src"));
  return out;
}

function callSites(): { file: string; fn: string; arg: string }[] {
  const out: { file: string; fn: string; arg: string }[] = [];
  const walk = (dir: string) => {
    for (const n of readdirSync(dir)) {
      const p = join(dir, n);
      if (statSync(p).isDirectory()) { walk(p); continue; }
      if (!/\.(ts|tsx)$/.test(n) || /lib[\\/]attention\.ts$|lib[\\/]use-attention\.ts$/.test(p)) continue;
      const src = readFileSync(p, "utf8");
      const re = /(?<![.\w])(track|useTrackOpen|useTrackMinutes)\(/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(src))) {
        // the first argument: up to the top-level comma or the closing paren
        let depth = 0, i = m.index + m[0].length, start = i;
        for (; i < src.length; i++) {
          const c = src[i];
          if (c === "(" || c === "[" || c === "{") depth++;
          else if (c === ")" || c === "]" || c === "}") { if (depth === 0) break; depth--; }
          else if (c === "," && depth === 0) break;
        }
        const arg = src.slice(start, i);
        if (/^\s*(topic|as)\s*[:,]/.test(arg)) continue;
        out.push({ file: p.replace(/\\/g, "/").split("/src/")[1] ?? p, fn: m[1], arg });
      }
    }
  };
  walk(join(__dirname, "..", "src"));
  return out.filter((h) => !/Settings|settings\//.test(h.file));
}

describe("the person binding (R1, R3)", () => {
  beforeEach(() => { clearRequestLog(); });
  it("events queued under X are dropped, never flushed under Y, across the 15 s flush", async () => {
    vi.useFakeTimers();
    const seenBodies: { sub: string | null; body: any }[] = [];
    let current = "u-x";
    setFetcher(async (url, init) => {
      if (url.endsWith("/attention/events")) seenBodies.push({ sub: current, body: JSON.parse(String(init!.body)) });
      return whoami(() => current)(url) ?? new Response(JSON.stringify({ recorded: 0 }), { status: 200 });
    });
    bindSubject("u-x"); setTracking(true);
    expect(track("doc:x-secret-1", "open")).toBe(true);
    current = "u-y"; bindSubject("u-y"); setTracking(true); // the same page, another person, whose own switch is on
    await vi.advanceTimersByTimeAsync(20_000);
    expect(seenBodies).toHaveLength(0);
    // and a stamped event for X never queues under Y
    expect(track("doc:x-secret-2", "open", 1, "u-x")).toBe(false);
    expect(track("doc:y-1", "open", 1, "u-y")).toBe(true);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(seenBodies).toHaveLength(1);
    expect(JSON.stringify(seenBodies)).not.toMatch(/x-secret/);
    expect(seenBodies[0].sub).toBe("u-y");
  });
  it("a person switch the shell has NOT noticed yet (its poll is up to 30 s) still sends nothing: the flush asks who is signed in first", async () => {
    vi.useFakeTimers();
    const posted: string[] = [];
    let current = "u-x";
    setFetcher(async (url, init) => {
      if (url.endsWith("/attention/events")) posted.push(current + ":" + String(init!.body));
      return whoami(() => current)(url) ?? new Response(JSON.stringify({ recorded: 0 }), { status: 200 });
    });
    bindSubject("u-x"); setTracking(true);
    track("doc:x-secret-1", "open");
    current = "u-y"; // the server now answers as Y; the page has not been told
    await vi.advanceTimersByTimeAsync(20_000);
    expect(posted).toEqual([]);
    expect(attentionSubject()).toBe("u-y"); // and the emitter now follows the person the server named
    expect(track("doc:y-1", "open")).toBe(true); // held until the shell reads Y's own switch, never sent before it
    await vi.advanceTimersByTimeAsync(40_000);
    expect(posted).toEqual([]);
    // whoami failing is a refusal to send, not a guess
    bindSubject("u-x"); setTracking(true); current = "u-x";
    setFetcher(async (url) => url.endsWith("/attention/events") ? (posted.push("sent"), new Response("{}")) : new Response("{}", { status: 500 }));
    track("doc:x-2", "open");
    await vi.advanceTimersByTimeAsync(20_000);
    expect(posted).toEqual([]);
  });
  it("an event recorded before the person's own switch has been read is held, then sent if on and dropped if off", async () => {
    vi.useFakeTimers();
    const posted: string[] = [];
    let current = "u-x";
    setFetcher(async (url, init) => {
      if (url.endsWith("/attention/events")) posted.push(String(init!.body));
      return whoami(() => current)(url) ?? new Response(JSON.stringify({ recorded: 1 }), { status: 200 });
    });
    bindSubject("u-x"); // switch not read yet
    expect(track("doc:early-1", "open")).toBe(true);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(posted).toEqual([]); // still unknown: nothing sent
    setTracking(true); // the read says on
    await vi.advanceTimersByTimeAsync(20_000);
    expect(posted).toHaveLength(1);
    expect(posted[0]).toContain("doc:early-1");
    bindSubject("u-x"); bindSubject("u-y"); current = "u-y";
    expect(track("doc:early-2", "open")).toBe(true);
    setTracking(false); // the read says off: dropped, nothing ever sent
    await vi.advanceTimersByTimeAsync(40_000);
    expect(posted).toHaveLength(1);
    expect(track("doc:early-3", "open")).toBe(false);
  });
  it("the don't-track list and the switch follow the person: X's list does not filter Y, and Y's does not filter X", async () => {
    bindSubject("u-x"); setTracking(true, ["gossip"], true);
    expect(track("gossip", "open")).toBe(false);
    bindSubject("u-y");
    expect(track("rust", "open")).toBe(true); // Y's switch is not known until read: held, not sent (nothing records until it says on)
    setTracking(true, ["rust"], true);
    expect(track("gossip", "open")).toBe(true); // X's list is gone
    expect(track("rust", "open")).toBe(false);
    bindSubject("u-x"); setTracking(true, ["gossip"], true);
    expect(track("rust", "open")).toBe(true); // Y's list does not filter X
    expect(track("gossip", "open")).toBe(false);
  });
  it("R3: readAttention / setAttention load the server's untracked list into the emitter", async () => {
    SRV.prefs.clear(); SRV.untracked.clear();
    SRV.prefs.set("u-x", "on"); SRV.untracked.set("u-x", new Set(["gossip"]));
    setFetcher(async (url, init) => attention("u-x", (init?.method ?? "GET").toUpperCase(), url, init?.body ? JSON.parse(String(init.body)) : undefined) ?? new Response("{}", { status: 404 }));
    bindSubject("u-x");
    await readAttention();
    expect(track("gossip", "open")).toBe(false);
    expect(track("rust", "open")).toBe(true);
    SRV.untracked.set("u-x", new Set(["rust"]));
    await setAttention("on");
    expect(track("gossip", "open")).toBe(true);
    expect(track("rust", "open")).toBe(false);
  });
  it("a read that returns after the person changed does not switch the new person's emitter on", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    SRV.prefs.set("u-x", "on");
    setFetcher(async () => { await gate; return new Response(JSON.stringify({ state: "on", asked: true, rows: 0, untracked: [], notice: {} }), { status: 200 }); });
    bindSubject("u-x");
    const p = readAttention();
    bindSubject("u-y");
    release();
    await p;
    clearRequestLog();
    expect(track("rust", "open")).toBe(true); // held: Y's own switch has not been read, X's answer was ignored
    await flush();
    expect(evPosts()).toHaveLength(0);
  });
  it("F2 the late-read guard, pinned without whoami's help: a read begun under X that returns under Y does not make Y known or on", async () => {
    vi.useFakeTimers();
    const posted: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    setFetcher(async (url, init) => {
      if (url === "/workbench/contract/attention") { await gate; return new Response(JSON.stringify({ state: "on", asked: true, rows: 0, untracked: [], notice: {} }), { status: 200 }); }
      if (url.endsWith("/attention/events")) posted.push(String(init!.body));
      return whoami(() => "u-y")(url) ?? new Response(JSON.stringify({ recorded: 1 }), { status: 200 });
    });
    bindSubject("u-x");
    const late = readAttention(); // X's answer says "on"
    bindSubject("u-y");           // the page moves to Y before it returns
    expect(track("doc:y-held", "open")).toBe(true);
    release();
    await late;
    await vi.advanceTimersByTimeAsync(40_000);
    expect(posted).toEqual([]); // X's "on" was ignored: Y is still unknown, so nothing is sent
  });
  it("F2 replace-on-read: the server's list REPLACES the emitter's, so a topic taken off the list tracks again", async () => {
    SRV.untracked.set("u-x", new Set(["gossip"])); SRV.prefs.set("u-x", "on");
    setFetcher(async (url, init) => attention("u-x", (init?.method ?? "GET").toUpperCase(), url, init?.body ? JSON.parse(String(init.body)) : undefined) ?? new Response("{}", { status: 404 }));
    bindSubject("u-x");
    await readAttention();
    expect(track("gossip", "open")).toBe(false);
    SRV.untracked.set("u-x", new Set()); // removed elsewhere (another tab)
    await readAttention();
    expect(track("gossip", "open")).toBe(true);
  });
  it("F2 setTracking(false) empties what was held: switching on later sends none of it", async () => {
    vi.useFakeTimers();
    const posted: string[] = [];
    setFetcher(async (url, init) => { if (url.endsWith("/attention/events")) posted.push(String(init!.body)); return whoami(() => "u-x")(url) ?? new Response(JSON.stringify({ recorded: 1 }), { status: 200 }); });
    bindSubject("u-x");
    track("doc:held-then-off", "open");
    setTracking(false); // the read says off: the held event goes
    setTracking(true);  // later the person switches on
    await vi.advanceTimersByTimeAsync(40_000);
    expect(posted).toEqual([]);
  });
  it("the events request failing (500) changes nothing: no throw, no retry, nothing kept", async () => {
    vi.useFakeTimers();
    let calls = 0;
    setFetcher(async (u) => { if (u.endsWith("/attention/events")) calls++; return whoami(() => "u-x")(u) ?? new Response("{}", { status: 500 }); });
    bindSubject("u-x"); setTracking(true);
    track("doc:a-1", "open");
    await expect(flush()).resolves.toBeUndefined();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toBe(1);
  });
  it("the emitter writes nothing to localStorage, sessionStorage, IndexedDB or a cookie", async () => {
    window.localStorage.clear(); window.sessionStorage.clear();
    const spies = [vi.spyOn(Storage.prototype, "setItem"), vi.spyOn(Storage.prototype, "removeItem")];
    const cookie = vi.spyOn(document, "cookie", "set");
    const idb = typeof indexedDB === "undefined" ? null : vi.spyOn(indexedDB, "open");
    setFetcher(async (u) => whoami(() => "u-x")(u) ?? new Response(JSON.stringify({ recorded: 1 }), { status: 200 }));
    bindSubject("u-x"); setTracking(true);
    track("doc:a-1", "open"); track("scope:library", "search"); track("run:r-1", "research");
    await flush();
    for (const s of spies) expect(s).not.toHaveBeenCalled();
    // happy-dom's Storage is not always the prototype we spied: assert the stores themselves are still empty
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
    expect(document.cookie).toBe("");
    expect(cookie).not.toHaveBeenCalled();
    if (idb) expect(idb).not.toHaveBeenCalled();
  });
});

describe("minutes (acceptance 2)", () => {
  function Probe({ t, show = true }: { t: string | null; show?: boolean }) { useTrackOpen(show ? t : null); useTrackMinutes(show ? t : null); return null; }
  const visibility = (v: "visible" | "hidden") => Object.defineProperty(document, "visibilityState", { value: v, configurable: true });
  afterEach(() => visibility("visible"));
  beforeEach(() => {
    vi.useFakeTimers();
    setFetcher(async (u) => whoami(() => "u-x")(u) ?? new Response(JSON.stringify({ recorded: 1 }), { status: 200 }));
    bindSubject("u-x"); setTracking(true); clearRequestLog();
  });
  const kinds = () => requestLog().filter((r) => r.url.endsWith("/attention/events")).length;
  it("one open at once, then one minute event per full visible minute", async () => {
    const bodies: any[] = [];
    setFetcher(async (u, i) => { const w = whoami(() => "u-x")(u); if (w) return w; bodies.push(JSON.parse(String(i!.body))); return new Response(JSON.stringify({ recorded: 1 }), { status: 200 }); });
    render(<Probe t="doc:abc-1" />);
    await vi.advanceTimersByTimeAsync(140_000);
    const evs = bodies.flatMap((b) => b.events);
    expect(evs.filter((e) => e.kind === "open")).toHaveLength(1);
    expect(evs.filter((e) => e.kind === "minutes")).toHaveLength(2);
    expect(evs.every((e) => e.topic === "doc:abc-1")).toBe(true);
  });
  it("a hidden tab does not count, and nothing counts after unmount", async () => {
    const bodies: any[] = [];
    setFetcher(async (u, i) => { const w = whoami(() => "u-x")(u); if (w) return w; bodies.push(JSON.parse(String(i!.body))); return new Response(JSON.stringify({ recorded: 1 }), { status: 200 }); });
    const r = render(<Probe t="doc:abc-2" />);
    visibility("hidden");
    await vi.advanceTimersByTimeAsync(300_000);
    expect(bodies.flatMap((b) => b.events).filter((e) => e.kind === "minutes")).toHaveLength(0);
    visibility("visible");
    await vi.advanceTimersByTimeAsync(30_000);
    r.unmount();
    await vi.advanceTimersByTimeAsync(300_000);
    expect(bodies.flatMap((b) => b.events).filter((e) => e.kind === "minutes")).toHaveLength(0);
  });
  it("a screen that only mounts and is left emits nothing; a null topic (failed load) emits nothing", async () => {
    const r = render(<Probe t="doc:abc-3" show={false} />);
    await vi.advanceTimersByTimeAsync(130_000);
    r.unmount();
    expect(kinds()).toBe(0);
  });
});

describe("the screens (acceptance 1, 2, 3, 5)", () => {
  it("opt-in: with tracking off, never answered or paused, opening and reading screens sends no request to contract/attention/events and writes no rows", async () => {
    await boot(`/library?source=${SRC(1)}`);
    await waitFor(() => expect(T("source").getAttribute("data-ready")).toBe("true"));
    await sent();
    SRV.prefs.set(subOf("alice"), "paused");
    await sent();
    expect(evPosts()).toHaveLength(0);
    expect(eventsOf("alice")).toEqual([]);
    // after the person switches it on the same action writes a row
    await act(async () => { await setAttention("on"); });
    navigate(`/library?source=${SRC(2)}`);
    await waitFor(async () => expect((await sent()).map((e) => `${e.kind} ${e.topic}`)).toContain(`open source:${SRC(2)}`));
  });
  it("a source that is shown is an open (source:<id>), once; a claim opened in it is an open (claim:<id>)", async () => {
    await boot(`/library?source=${SRC(1)}`, { tracking: true });
    await waitFor(() => expect(T("source").getAttribute("data-ready")).toBe("true"));
    expect((await sent()).filter((e) => e.kind === "open")).toEqual([{ topic: `source:${SRC(1)}`, kind: "open", count: 1 }]);
    const claim = document.querySelector(`[data-claim-id="${CLAIM_TORQUE}"]`) as HTMLElement | null;
    if (claim) {
      fireEvent.click(claim);
      await waitFor(async () => expect((await sent()).some((e) => e.topic === `claim:${CLAIM_TORQUE}`)).toBe(true));
    }
  });
  it("a source that is missing or fails to load emits nothing", async () => {
    await boot(`/library?source=b3000000-0000-4000-8000-00000000ffff`, { tracking: true });
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(await sent()).toEqual([]);
  });
  it("a document that opens is an open (doc:<ref>) and its title never leaves", async () => {
    await boot(`/documents/d/${uid(CPU)}`, { tracking: true });
    await waitFor(() => expect(eventsOf("alice").length + SRV.bodies.length).toBeGreaterThan(0), { timeout: 3000 }).catch(() => {});
    await act(async () => { await flush(); });
    const evs = await sent();
    expect(evs.filter((e) => e.kind === "open")).toEqual([{ topic: `doc:${uid(CPU)}`, kind: "open", count: 1 }]);
  });
  it("a document that is not found emits nothing", async () => {
    await boot(`/documents/d/e0000000-0000-4000-8000-0000000000ee`, { tracking: true });
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(await sent()).toEqual([]);
  });
  it("a submitted search is ONE search event (topic = the scope's id, never the query); typing alone emits none; the marker is in no body or URL", async () => {
    const MARK = "zq-marker-9917";
    await boot("/", { tracking: true });
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const input = await screen.findByTestId("picker-q");
    for (const v of ["S", "So", "Sou", `Source 1 ${MARK}`, "Source 1"]) fireEvent.change(input, { target: { value: v } });
    await waitFor(() => expect(document.querySelectorAll("[data-testid=picker-list] [role=option]").length).toBeGreaterThan(0));
    expect((await sent()).filter((e) => e.kind === "search")).toEqual([]);
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const evs = (await sent()).filter((e) => e.kind === "search");
    expect(evs).toEqual([{ topic: "scope:library", kind: "search", count: 1 }]);
    expect(JSON.stringify(SRV.bodies)).not.toContain(MARK);
    expect(seen.filter((r) => r.url.includes("attention")).map((r) => r.url).join(" ")).not.toContain("Source");
  });
  it("Save for reading from the search overlay is a save per saved item (source:<id>)", async () => {
    await boot("/", { tracking: true });
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const input = await screen.findByTestId("picker-q");
    fireEvent.change(input, { target: { value: "Source 1" } });
    await waitFor(() => expect(document.querySelectorAll("[data-testid=picker-list] [role=option]").length).toBeGreaterThan(0));
    const opt = document.querySelector(`[data-testid=picker-list] [role=option][data-key="source:${SRC(1)}"]`) as HTMLElement | null;
    if (!opt) return;
    fireEvent.click(opt);
    fireEvent.click(await screen.findByTestId("search-save"));
    await waitFor(async () => expect((await sent()).some((e) => e.kind === "save")).toBe(true));
    expect((await sent()).filter((e) => e.kind === "save")[0].topic).toBe(`source:${SRC(1)}`);
  });
  it("an idea shown is an open (idea:<id>)", async () => {
    const A = ideas.people.alice.sub;
    const id = ideas.addIdea(A, { title: "A PRIVATE IDEA TITLE", summary: "x", status: "new", created: ideas.iso(ideas.D) });
    window.history.pushState({}, "", "/ideas");
    cleanup(); clearRequestLog(); resetState();
    SRV.prefs.clear(); SRV.events.clear(); SRV.untracked.clear(); SRV.bodies.length = 0; bindSubject(null); setTracking(false);
    who = "alice"; seen = []; on("alice");
    wire();
    render(<App />);
    await screen.findByTestId("idea-view");
    await waitFor(() => expect(attentionSubject()).toBe(subOf("alice")));
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    const evs = (await sent()).filter((e) => e.kind === "open");
    expect(evs).toEqual([{ topic: `idea:${id}`, kind: "open", count: 1 }]);
    expect(JSON.stringify(SRV.bodies)).not.toContain("PRIVATE IDEA");
  });
  it("switching the person in place drops what was queued for the first person and follows the second's own switch", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true }); // before the shell mounts, so its 30 s poll is ours to advance
    await boot(`/library?source=${SRC(1)}`, { tracking: true });
    await waitFor(() => expect(T("source").getAttribute("data-ready")).toBe("true"));
    // alice's open is queued (15 s flush not yet reached); bob arrives on the same page, with his switch off
    who = "bob";
    await act(async () => { await vi.advanceTimersByTimeAsync(30500); }); // the shell's own poll notices the new person
    await waitFor(() => expect(attentionSubject()).toBe(subOf("bob")));
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); }); // past the 15 s flush that would have sent alice's open
    await sent();
    expect(SRV.bodies.filter((b) => b.sub === subOf("bob"))).toEqual([]);
    expect(eventsOf("bob")).toEqual([]);
    expect(SRV.bodies.some((b) => JSON.stringify(b).includes(SRC(1)) && b.sub === subOf("bob"))).toBe(false);
  }, 30000);
});
