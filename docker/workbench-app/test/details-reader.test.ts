// The Details reader (details-reader.ts) against a rule written apart from it: a generated walk of answers, failures, hangs, saves, polls, Retry and resets
// on a virtual clock, with a small server that answers with the version it had when the request was SENT. The oracle below keeps its own books (which
// request is out, what the last good answer was, whether a failure came after it) and never calls the machine's own helpers.
import { describe, it, expect } from "vitest";
import { init, step, type Ev, type Machine } from "../src/screens/document-editor/details-reader";

const KINDS = ["a", "b", "c", "d", "e", "f", "g"];
const LIMIT = 12_000;
const TICK = 250;

function rng(seed: number) { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; }

type Mode = "ok" | "fail" | "hang";
type Req = { kind: string; token: number; sentAt: number; doneAt: number | null; res: "answer" | "fail"; v: number };

class Sim {
  m: Machine = init(KINDS);
  now = 0;
  version = 0;                                  // the server's value (a save moves it)
  mode: Record<string, Mode> = Object.fromEntries(KINDS.map((k) => [k, "ok"]));
  latency: Record<string, number> = Object.fromEntries(KINDS.map((k, i) => [k, 200 + i * 400]));
  reqs: Req[] = [];
  // the oracle's own books
  outOf: Record<string, number | null> = Object.fromEntries(KINDS.map((k) => [k, null]));
  good: Record<string, boolean> = Object.fromEntries(KINDS.map((k) => [k, false]));
  failedAfter: Record<string, boolean> = Object.fromEntries(KINDS.map((k) => [k, false]));
  noAnswerSince: Record<string, number | null> = Object.fromEntries(KINDS.map((k) => [k, 0]));
  retrying: Record<string, boolean> = Object.fromEntries(KINDS.map((k) => [k, false])); // Retry on a card: "Reading ..." until that read ends
  violations: string[] = [];
  sent: Record<string, number> = Object.fromEntries(KINDS.map((k) => [k, 0]));

  dispatch(ev: Ev) {
    const before = this.m;
    const wasOut = ev.t === "answer" || ev.t === "fail" || ev.t === "timeout" ? this.outOf[ev.kind] === ev.token : false; // the oracle's own test of "this is the read that is out", before this step sends anything
    if (ev.t === "ask" && ev.explicit && !this.good[ev.kind] && this.failedAfter[ev.kind] && before.recs[ev.kind].state === "idle") this.retrying[ev.kind] = true, this.noAnswerSince[ev.kind] = this.now;
    const r = step(this.m, ev);
    this.m = r.m;
    for (const f of r.fx) {
      if (f.type === "send") {
        const mode = this.mode[f.kind];
        this.reqs.push({ kind: f.kind, token: f.token, sentAt: this.now, doneAt: mode === "hang" ? null : this.now + (mode === "fail" ? 20 : this.latency[f.kind]), res: mode === "fail" ? "fail" : "answer", v: this.version });
        this.outOf[f.kind] = f.token; this.sent[f.kind]++;
      } else if (this.outOf[f.kind] === f.token) this.outOf[f.kind] = null;
    }
    if (ev.t === "reset") {
      for (const k of KINDS) { this.retrying[k] = false; this.outOf[k] = null; this.good[k] = false; this.failedAfter[k] = false; this.noAnswerSince[k] = this.now; }
    } else if (ev.t === "answer" || ev.t === "fail" || ev.t === "timeout") {
      if (wasOut) {
        this.retrying[ev.kind] = false;
        if (!r.fx.some((f) => f.type === "send" && f.kind === ev.kind)) this.outOf[ev.kind] = null;
        if (ev.t === "answer") { this.good[ev.kind] = true; this.failedAfter[ev.kind] = false; this.noAnswerSince[ev.kind] = null; }
        else this.failedAfter[ev.kind] = true;
      } else if (before.recs[ev.kind].v !== this.m.recs[ev.kind].v) this.violations.push(`${ev.t} of a read that was not out changed the answer of ${ev.kind}`);
    }
    this.check();
  }

  check() {
    const out = KINDS.filter((k) => this.m.recs[k].state === "out");
    if (this.m.active > this.m.max || this.m.active !== out.length) this.violations.push(`at ${this.now}: active ${this.m.active}, out ${out.length}`);
    if (new Set(this.m.queue).size !== this.m.queue.length) this.violations.push(`at ${this.now}: a kind queued twice`);
    for (const k of this.m.queue) if (this.m.recs[k].state !== "waiting") this.violations.push(`at ${this.now}: ${k} queued but ${this.m.recs[k].state}`);
    for (const k of KINDS) {
      const r = this.m.recs[k];
      // an old value is always marked, a fresh one never is
      const want = !this.good[k] ? (this.failedAfter[k] && !this.retrying[k] ? "failed" : "never") : this.failedAfter[k] ? "old" : "fresh";
      if (r.read !== want) this.violations.push(`at ${this.now}: ${k} reads ${r.read}, the books say ${want}`);
      // no kind is left without an answer or a card longer than its wait plus the limit
      if (r.read === "never") {
        const since = this.noAnswerSince[k] ?? this.now;
        if (this.now - since > LIMIT * Math.ceil(KINDS.length / 3) + LIMIT + 2 * TICK && (r.state !== "idle")) this.violations.push(`at ${this.now}: ${k} has no answer and no card for ${this.now - since} ms`);
      }
    }
  }

  tick() {
    this.now += TICK;
    // answers and failures that are due, in the order they fall due
    const due = this.reqs.filter((q) => q.doneAt !== null && q.doneAt <= this.now).sort((a, b) => a.doneAt! - b.doneAt!);
    this.reqs = this.reqs.filter((q) => !due.includes(q));
    for (const q of due) this.dispatch(q.res === "answer" ? { t: "answer", kind: q.kind, token: q.token, v: q.v } : { t: "fail", kind: q.kind, token: q.token, status: 500, at: String(this.now) });
    // a read that was SENT and has not ended by the limit
    for (const k of KINDS) { const r = this.m.recs[k]; const q = this.reqs.find((x) => x.kind === k && x.token === r.token); if (r.state === "out" && q && this.now - q.sentAt >= LIMIT) { this.reqs = this.reqs.filter((x) => x !== q); this.dispatch({ t: "timeout", kind: k, token: r.token, at: String(this.now) }); } }
    this.check();
  }
}

describe("the reader against a generated walk (virtual clock; a server that answers with the version it had when the request was SENT)", () => {
  it("holds its invariants over 400 random walks, and after a quiet time every kind equals the server", () => {
    const bad: string[] = [];
    for (let seed = 1; seed <= 400; seed++) {
      const rnd = rng(seed), pick = <T,>(a: T[]) => a[Math.floor(rnd() * a.length)];
      const sim = new Sim();
      for (const k of KINDS) sim.dispatch({ t: "ask", kind: k });                      // the panel opens
      for (let i = 0; i < 500; i++) {
        const x = rnd();
        if (x < 0.07) { sim.version++; for (const k of ["a", "b", "c", "e"]) sim.dispatch({ t: "ask", kind: k }); }                  // a save
        else if (x < 0.12) { for (const k of ["d", "e"]) sim.dispatch({ t: "ask", kind: k }); }                                    // the poll
        else if (x < 0.15) sim.dispatch({ t: "ask", kind: pick(KINDS), explicit: true });                                          // Retry
        else if (x < 0.20) sim.mode[pick(KINDS)] = pick<Mode>(["ok", "ok", "fail", "hang"]);                                         // the server changes
        else if (x < 0.205) { sim.version++; sim.dispatch({ t: "reset" }); for (const k of KINDS) sim.dispatch({ t: "ask", kind: k }); } // another document or person
        sim.tick();
      }
      // a quiet time against a healthy server: no events, 120 s
      for (const k of KINDS) { sim.mode[k] = "ok"; }
      for (let i = 0; i < 60; i++) sim.tick();                                         // what is out ends (a hang gives its place back at the limit)
      for (const k of KINDS) sim.dispatch({ t: "ask", kind: k, explicit: true });       // the person presses "Read again"
      for (let i = 0; i < 480; i++) sim.tick();
      for (const k of KINDS) {
        const r = sim.m.recs[k];
        if (r.read !== "fresh" || r.state !== "idle" || r.v !== sim.version) bad.push(`seed ${seed}: after a quiet time ${k} is ${r.read}/${r.state}, holds ${String(r.v)}, the server has ${sim.version}`);
      }
      if (sim.m.active !== 0 || sim.m.queue.length) bad.push(`seed ${seed}: something is left out or waiting`);
      bad.push(...sim.violations.slice(0, 3).map((v) => `seed ${seed}: ${v}`));
    }
    expect(bad.slice(0, 5)).toEqual([]);
  }, 60_000);

  it("a hanging server: the card is there 12 s after the first read WAS SENT, however often the person saves, and nothing is called unanswered before it was sent", () => {
    const sim = new Sim();
    for (const k of KINDS) sim.mode[k] = "hang";
    for (const k of KINDS) sim.dispatch({ t: "ask", kind: k });
    // three go out; the other four wait and are NOT blamed
    expect(sim.m.active).toBe(3);
    for (let t = 0; t < 11_000; t += TICK) { sim.tick(); if (t % 1000 === 0) sim.dispatch({ t: "ask", kind: "a" }); }
    for (const k of KINDS) expect(sim.m.recs[k].read).toBe("never"); // not one of them has been blamed yet
    for (let t = 0; t < 2_000; t += TICK) { sim.tick(); sim.dispatch({ t: "ask", kind: "a" }); }
    expect(sim.m.recs.a.read).toBe("failed");                       // a card 12 s after it was sent, saves or no saves
    expect(sim.m.recs.d.state).toBe("out");                         // the waiting ones took the places that were given back
    expect(sim.m.recs.d.read).toBe("never");
    expect(sim.violations).toEqual([]);
  });

  it("ten saves while a read is out make ONE further read; a save while it waits makes none", () => {
    const sim = new Sim();
    sim.dispatch({ t: "ask", kind: "a" });
    for (let i = 0; i < 10; i++) sim.dispatch({ t: "ask", kind: "a" });
    expect(sim.sent.a).toBe(1);                                     // still the one read
    for (let i = 0; i < 12; i++) sim.tick();                        // it answers (200 ms), the one further read goes and answers
    expect(sim.sent.a).toBe(2);                                     // ten saves, one further read
    const w = init(["x", "y", "z", "w"], 1);
    let r = step(w, { t: "ask", kind: "x" }); r = step(r.m, { t: "ask", kind: "y" });
    r = step(r.m, { t: "ask", kind: "y" }); r = step(r.m, { t: "ask", kind: "y" });
    expect(r.m.recs.y.again).toBe(false);                           // y is waiting: it will read the newest anyway
    expect(r.m.recs.y.state).toBe("waiting");
  });

  it("an answer or a failure of a read that is not the one out (a late one, one from before a reset) changes nothing", () => {
    let r = step(init(["a"]), { t: "ask", kind: "a" });
    const token = r.fx[0].type === "send" ? r.fx[0].token : -1;
    r = step(r.m, { t: "timeout", kind: "a", token, at: "t" });
    expect(r.m.recs.a.read).toBe("failed");
    const late = step(r.m, { t: "answer", kind: "a", token, v: 5 });
    expect(late.m.recs.a.v).toBeNull();
    expect(late.m.recs.a.read).toBe("failed");
    let q = step(init(["a"]), { t: "ask", kind: "a" });
    const t2 = q.fx[0].type === "send" ? q.fx[0].token : -1;
    q = step(q.m, { t: "reset" });
    expect(q.fx.some((f) => f.type === "abort")).toBe(true);
    expect(step(q.m, { t: "answer", kind: "a", token: t2, v: 9 }).m.recs.a.v).toBeNull();
  });

  it("a failure or a time-out keeps the last good answer and marks it old; only a newer good answer clears the mark", () => {
    let r = step(init(["a"]), { t: "ask", kind: "a" });
    let tok = (r.fx[0] as { token: number }).token;
    r = step(r.m, { t: "answer", kind: "a", token: tok, v: 1 });
    r = step(r.m, { t: "ask", kind: "a" }); tok = (r.fx[0] as { token: number }).token;
    r = step(r.m, { t: "fail", kind: "a", token: tok, status: 500, at: "t" });
    expect(r.m.recs.a).toMatchObject({ v: 1, read: "old" });
    r = step(r.m, { t: "ask", kind: "a" }); tok = (r.fx[0] as { token: number }).token;
    r = step(r.m, { t: "timeout", kind: "a", token: tok, at: "t" });
    expect(r.m.recs.a).toMatchObject({ v: 1, read: "old" });
    r = step(r.m, { t: "ask", kind: "a" }); tok = (r.fx[0] as { token: number }).token;
    r = step(r.m, { t: "answer", kind: "a", token: tok, v: 2 });
    expect(r.m.recs.a).toMatchObject({ v: 2, read: "fresh", why: null });
  });
});
