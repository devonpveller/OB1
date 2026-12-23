// The edit model of the Cast and voices forms (src/screens/voices/draft-model.ts), tested against an ORACLE that shares none of its code: what the
// person last did to each field, what the server holds, and the order things reached the form. A generated walk throws the acts of one person, a
// second device, late and out-of-order reads, lost answers, refusals and answers that come before a read, at the model, and checks after EVERY step:
//   P1  no act of the person is lost: a field the person acted on and has not yet seen answered shows their last act
//   P2  a field the person has not acted on shows the newest row that reached the form (newest by the stamp it was taken with)
//   P3  an untouched field is never sent, and what is sent is the person's last act
//   P4  Save is on exactly when no save is out and a field of the person's differs from the row the form knows
//   P5  "nothing left unsaved" is said only when it is true: the server holds the person's act (unless something unseen can explain it)
// and at the end, after everything is delivered and one more fresh read, the form shows what the server holds, and a field still touched holds the
// person's last act on the server.
import { describe, expect, it } from "vitest";
import { begin, confirm, edit, editsAfter, editsOf, failed, make, note, read, sendable, shown, status, unknownOutcome, type Form, type Vals } from "../src/screens/voices/draft-model";

const FIELDS = ["x", "y", "z"];
const VALUES = ["A", "B", "C", "D"];

// the walk checks millions of facts: a plain comparison that builds its message only when it fails (expect() with an eager message is far too slow)
const eq = (got: unknown, want: unknown, msg: () => string) => { if (got !== want) throw new Error(`${msg()}: expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}`); };

// a small deterministic random source
function rng(seed: number) { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; }

type W = { id: number; body: Vals; applyAt: number; applied: boolean; ansSnap: Vals | null; state: "out" | "answered" | "timedout" | "refused"; acts: Record<string, number> };
type Rd = { stamp: number; row: Vals | null; copyAt: number; arrived: boolean };

class World {
  truth: Vals = { x: "A", y: "A", z: "A" };
  form: Form;
  clock = 0;        // one clock for the harness: every event takes the next tick
  stampN = 0;       // the counter the screen shares (reads take theirs when they start, a confirmed write when it is confirmed)
  writes: W[] = [];
  reads: Rd[] = [];
  // the oracle
  act: Record<string, { value: string; n: number; at: number }> = {};
  touched: Record<string, boolean> = {};
  actN = 0;
  best = { stamp: 0, row: { x: "A", y: "A", z: "A" } as Vals, copyAt: 0 };
  lastOther: Record<string, number> = {};
  reordered: Record<string, boolean> = {};
  lastApplyAct: Record<string, number> = {};
  trail: string[] = [];
  constructor() { this.form = make({ ...this.truth }, 0); }

  tick() { return ++this.clock; }
  log(s: string) { this.trail.push(s); }
  deliver(stamp: number, row: Vals, copyAt: number) { if (stamp >= this.best.stamp) this.best = { stamp, row: { ...row }, copyAt }; }

  // --- events -----------------------------------------------------------------------------------------------------------
  person(k: string, v: string) {
    this.log(`person sets ${k}=${v}`);
    this.form = edit(this.form, { [k]: v });
    this.act[k] = { value: v, n: ++this.actN, at: this.tick() };
    this.touched[k] = true;
  }
  save() {
    const r = begin(this.form);
    const outstanding = this.writes.some((w) => w.state === "out");
    if (outstanding) { expect(r, "Save while a save is out").toBeNull(); return; }
    if (!r) { expect(this.expectedCanSave(), "begin refused but Save was on").toBe(false); return; }
    expect(this.expectedCanSave(), "begin sent but Save was off").toBe(true);
    // P3: only acts are sent, and the last act
    for (const k of Object.keys(r.send)) {
      expect(this.touched[k], `P3 ${k} was sent but the person had not acted on it (or it was settled)`).toBe(true);
      expect(r.send[k], `P3 ${k} sent a value that is not the person's last act`).toBe(this.act[k].value);
    }
    this.form = r.form;
    const acts: Record<string, number> = {};
    for (const k of Object.keys(r.send)) acts[k] = this.act[k].n;
    this.writes.push({ id: this.writes.length, body: { ...r.send }, applyAt: 0, applied: false, ansSnap: null, state: "out", acts });
    this.log(`Save sends ${JSON.stringify(r.send)}`);
  }
  apply(w: W) {
    if (w.applied) return;
    w.applied = true;
    for (const k of Object.keys(w.body)) {
      if ((this.lastApplyAct[k] ?? 0) > w.acts[k]) this.reordered[k] = true; // an older write lands after a newer one: no form can see that
      this.lastApplyAct[k] = Math.max(this.lastApplyAct[k] ?? 0, w.acts[k]);
      this.truth[k] = w.body[k];
    }
    w.ansSnap = { ...this.truth };
    w.applyAt = this.tick();
    for (const k of Object.keys(w.body)) this.lastOther[k] = w.applyAt; // a write that lands is a server change the form may not have seen (a late one most of all)
    this.log(`write ${w.id} lands on the server`);
  }
  answer(w: W) {
    if (!w.applied || w.state !== "out") return; // a late answer of a write the screen gave up on is dropped
    w.state = "answered";
    const stamp = ++this.stampN;
    this.form = confirm(this.form, Object.keys(w.body), w.ansSnap!, stamp);
    this.deliver(stamp, w.ansSnap!, w.applyAt);
    for (const k of Object.keys(w.body)) if (this.act[k].n === w.acts[k]) this.touched[k] = false;
    this.tick();
    this.log(`answer of write ${w.id}`);
  }
  refuse(w: W) {
    if (w.applied || w.state !== "out") return;
    w.state = "refused";
    this.form = failed(this.form);
    this.tick();
    this.log(`write ${w.id} refused`);
  }
  timeout(w: W) {
    if (w.state !== "out") return;
    w.state = "timedout";
    this.form = unknownOutcome(this.form, ++this.stampN);
    this.tick();
    this.log(`write ${w.id} gets no answer in time`);
  }
  startRead() { const r: Rd = { stamp: ++this.stampN, row: null, copyAt: 0, arrived: false }; this.reads.push(r); this.tick(); this.log(`read ${r.stamp} starts`); }
  copyRead(r: Rd) { if (r.row) return; r.row = { ...this.truth }; r.copyAt = this.tick(); this.log(`read ${r.stamp} copies ${JSON.stringify(r.row)}`); }
  arriveRead(r: Rd) {
    if (!r.row || r.arrived) return;
    r.arrived = true;
    this.form = read(this.form, r.row, r.stamp);
    this.deliver(r.stamp, r.row, r.copyAt);
    this.tick();
    this.log(`read ${r.stamp} arrives`);
  }
  other(k: string, v: string) { this.truth[k] = v; this.lastOther[k] = this.tick(); this.log(`OTHER DEVICE sets ${k}=${v}`); }

  // --- the oracle's expectations ----------------------------------------------------------------------------------------
  expectedCanSave(): boolean {
    if (this.writes.some((w) => w.state === "out")) return false;
    return FIELDS.some((k) => this.touched[k] && this.act[k].value !== this.best.row[k]);
  }
  check(where: string) {
    const s = shown(this.form);
    const why = () => `${where}\n  ${this.trail.slice(-14).join("\n  ")}\n  truth ${JSON.stringify(this.truth)} best ${JSON.stringify(this.best.row)} shown ${JSON.stringify(s)} acts ${JSON.stringify(this.act)} touched ${JSON.stringify(this.touched)}`;
    for (const k of FIELDS) {
      if (this.touched[k]) eq(s[k], this.act[k].value, () => "P1 an act of the person is lost: " + why());
      else eq(s[k], this.best.row[k], () => "P2 an untouched field does not follow the newest row: " + why());
    }
    const st = status(this.form);
    eq(st.canSave, this.expectedCanSave(), () => "P4 Save: " + why());
    eq(st.saving, this.writes.some((w) => w.state === "out"), () => "saving: " + why());
    // the sentence and Save come from one state
    if (st.canSave) eq(note(this.form) !== "", true, () => "Save is on but nothing is said: " + why());
    // P5: nothing is said to be unsaved and nothing is out: the server must hold what the person did, unless something unseen explains it
    if (st.unsaved.length === 0 && !st.saving && st.unknown.length === 0 && !this.writes.some((w) => !w.applied && w.state !== "refused")) {
      for (const k of FIELDS) {
        if (!this.touched[k] || this.reordered[k]) continue;
        if ((this.lastOther[k] ?? 0) > this.best.copyAt) continue; // another device wrote after the row the form knows was taken
        eq(this.truth[k], this.act[k].value, () => "P5 nothing is left unsaved but the server does not hold the act: " + why());
      }
    }
  }
}

function step(w: World, r: () => number) {
  const pick = <T,>(a: T[]) => a[Math.floor(r() * a.length)];
  const roll = r();
  const cur = w.writes.find((x) => x.state === "out");
  if (roll < 0.28) w.person(pick(FIELDS), pick(VALUES));
  else if (roll < 0.40) w.save();
  else if (roll < 0.48) { const u = w.writes.filter((x) => !x.applied && x.state !== "refused"); if (u.length) w.apply(pick(u)); }
  else if (roll < 0.58) { if (cur) w.answer(cur); }
  else if (roll < 0.62) { if (cur) w.timeout(cur); }
  else if (roll < 0.64) { if (cur) w.refuse(cur); }
  else if (roll < 0.72) w.startRead();
  else if (roll < 0.80) { const u = w.reads.filter((x) => !x.row); if (u.length) w.copyRead(pick(u)); }
  else if (roll < 0.90) { const u = w.reads.filter((x) => x.row && !x.arrived); if (u.length) w.arriveRead(pick(u)); }
  else w.other(pick(FIELDS), pick(VALUES));
}

function settle(w: World) {
  // everything still in flight lands and is delivered, in the order the harness chose
  for (const x of w.writes) if (!x.applied && x.state !== "refused") w.apply(x);
  for (const x of w.writes) if (x.state === "out") w.answer(x);
  for (const rd of w.reads) { w.copyRead(rd); }
  for (const rd of w.reads) w.arriveRead(rd);
  for (let i = 0; i < 6; i++) {
    w.startRead(); const rd = w.reads[w.reads.length - 1]; w.copyRead(rd); w.arriveRead(rd);
    w.check("settle read");
    if (!status(w.form).canSave) break;
    w.save(); const cur = w.writes[w.writes.length - 1];
    w.apply(cur); w.answer(cur);
    w.check("settle save");
  }
  w.startRead(); const last = w.reads[w.reads.length - 1]; w.copyRead(last); w.arriveRead(last);
  w.check("after the last read");
}

describe("the edit model against an independent oracle (generated walks)", () => {
  for (const [name, runs, steps, seed] of [["short walks", 1500, 40, 11], ["long walks", 120, 600, 29], ["medium walks", 800, 120, 53]] as const) {
    it(`${name}: ${runs} runs x ${steps} steps, every property after every step, and the end state equals the oracle`, () => {
      for (let run = 0; run < runs; run++) {
        const r = rng(seed * 100003 + run);
        const w = new World();
        for (let i = 0; i < steps; i++) { step(w, r); w.check(`run ${run} step ${i}`); }
        settle(w);
        // the end state
        const s = shown(w.form);
        for (const k of FIELDS) {
          expect(s[k], `end: the form shows what the server holds (${k}) run ${run}\n  ${w.trail.slice(-12).join("\n  ")}`).toBe(w.truth[k]);
          if (w.touched[k] && !w.reordered[k]) expect(w.truth[k], `end: a field still touched holds the person's act (${k})`).toBe(w.act[k].value);
        }
        expect(status(w.form).unsaved, "end: nothing is left unsaved").toEqual([]);
      }
    });
  }
});

// The tester's shortest failing sequences (test 3, walk.log), each as its own case
describe("the sequences that failed in test 3", () => {
  const base = { tone: "Calm", text: "story" };
  it("F1: a choice put back while a save is out is not lost", () => {
    let f = make(base, 1);
    f = edit(f, { tone: "Sharp" });
    const r = begin(f)!; f = r.form;
    expect(r.send).toEqual({ tone: "Sharp" });
    f = edit(f, { tone: "Calm" }); // put back to what the server row still holds, while the save is out
    expect(shown(f).tone).toBe("Calm");
    expect(status(f).unsaved).toEqual(["tone"]);
    f = confirm(f, ["tone"], { tone: "Sharp", text: "story" }, 5);
    expect(shown(f).tone).toBe("Calm"); // the person's later act is still the person's
    expect(status(f).canSave).toBe(true);
    expect(note(f)).toMatch(/One change not saved yet/);
    expect(sendable(f)).toEqual({ tone: "Calm" });
  });
  it("F1 (words): added and taken out again while the save is out", () => {
    let f = make({ b: "one" }, 1);
    f = edit(f, { b: "one two" });
    f = begin(f)!.form;
    f = edit(f, { b: "one" });
    f = confirm(f, ["b"], { b: "one two" }, 5);
    expect(shown(f).b).toBe("one");
    expect(status(f).canSave).toBe(true);
  });
  it("F2: another device changes it back after the save; every later read shows it, and it is never silently written back", () => {
    let f = make(base, 1);
    f = edit(f, { tone: "Sharp" });
    f = begin(f)!.form;
    f = confirm(f, ["tone"], { tone: "Sharp", text: "story" }, 5);
    expect(shown(f).tone).toBe("Sharp");
    f = read(f, { tone: "Calm", text: "story" }, 9); // a read that started after the confirmation: the other device put it back
    expect(shown(f).tone).toBe("Calm");
    expect(status(f).canSave).toBe(false);
    expect(sendable(f)).toEqual({});
    f = edit(f, { text: "new" });
    expect(sendable(f)).toEqual({ text: "new" }); // an untouched field is never sent
  });
  it("F3: changing only the voice sends only the voice; the speed follows the server", () => {
    let f = make({ voice: "af_heart", speed: "1" }, 1);
    f = edit(f, { voice: "bf_emma" });
    f = read(f, { voice: "af_heart", speed: "0.8" }, 3); // the speed was changed on another device
    expect(sendable(f)).toEqual({ voice: "bf_emma" });
    expect(shown(f).speed).toBe("0.8");
  });
  it("F5: a read that shows what was just saved is not 'another device': the newer choice is sent", () => {
    let f = make(base, 1);
    f = edit(f, { tone: "Sharp" });
    f = begin(f)!.form;
    f = edit(f, { tone: "Lively" });
    f = read(f, { tone: "Sharp", text: "story" }, 4); // started while the save was out; arrives before its answer
    expect(shown(f).tone).toBe("Lively");
    f = confirm(f, ["tone"], { tone: "Sharp", text: "story" }, 6);
    expect(shown(f).tone).toBe("Lively");
    expect(sendable(f)).toEqual({ tone: "Lively" });
  });
  it("a read that started before the answer was confirmed is dropped, one that started after is taken", () => {
    let f = make(base, 1);
    f = edit(f, { tone: "Sharp" });
    f = begin(f)!.form;
    f = confirm(f, ["tone"], { tone: "Sharp", text: "story" }, 10);
    f = read(f, { tone: "Calm", text: "old" }, 7);
    expect(f.server).toEqual({ tone: "Sharp", text: "story" });
    f = read(f, { tone: "Calm", text: "newer" }, 11);
    expect(f.server).toEqual({ tone: "Calm", text: "newer" });
  });
  it("without an answered row the sent value is shown until a read that started after says otherwise", () => {
    let f = make(base, 1);
    f = edit(f, { tone: "Sharp" });
    f = begin(f)!.form;
    f = confirm(f, ["tone"], null, 10);
    expect(shown(f).tone).toBe("Sharp");
    f = read(f, { tone: "Calm", text: "story" }, 8);
    expect(shown(f).tone).toBe("Sharp");
  });
  it("a refused save keeps every edit; no answer in time keeps them and says so until a read that started after shows what landed", () => {
    let f = make(base, 1);
    f = edit(f, { tone: "Sharp", text: "t" });
    f = failed(begin(f)!.form);
    expect(status(f).canSave).toBe(true);
    f = begin(f)!.form;
    f = unknownOutcome(f, 6);
    expect(note(f)).toMatch(/may or may not have been saved/);
    f = read(f, { tone: "Sharp", text: "story" }, 5); // started before the timeout: says nothing yet
    expect(note(f)).toMatch(/may or may not/);
    f = read(f, { tone: "Sharp", text: "story" }, 7);
    expect(note(f)).toMatch(/One change not saved yet \(text\)/);
  });
  it("an edit equal to the server row, with no write out, needs no save; it stays the person's act (the server's later change does not replace it)", () => {
    let f = make(base, 1);
    f = edit(f, { tone: "Calm" });
    expect(status(f).canSave).toBe(false);
    expect(status(f).unsaved).toEqual([]);
    f = read(f, { tone: "Lively", text: "story" }, 3);
    expect(shown(f).tone).toBe("Calm");
    expect(status(f).canSave).toBe(true);
  });
  it("text typed while a new row is made follows it: editsOf carries the acts, and make starts a form with them", () => {
    let f = make({ name: "", text: "" }, 1);
    f = edit(f, { name: "N" });
    f = begin(f)!.form;
    f = edit(f, { text: "typed during" });
    f = confirm(f, ["name"], { name: "N", text: "" }, 5);
    expect(editsOf(f)).toEqual({ text: "typed during" });
    const g = make({ name: "N", text: "" }, 6, editsOf(f));
    expect(sendable(g)).toEqual({ text: "typed during" });
  });
  it("an answered retry settles the 'may or may not' note: editing the field again does not bring it back", () => {
    let f = make(base, 1);
    f = edit(f, { tone: "Sharp" });
    f = unknownOutcome(begin(f)!.form, 5);
    expect(note(f)).toMatch(/may or may not/);
    f = begin(f)!.form; // Save sends it again
    f = confirm(f, ["tone"], { tone: "Sharp", text: "story" }, 9);
    f = edit(f, { tone: "Lively" });
    expect(note(f)).toMatch(/One change not saved yet/);
    expect(note(f)).not.toMatch(/may or may not/);
  });
  it("while a save is out nothing is said to be unsaved (the save is the answer)", () => {
    let f = make(base, 1);
    f = edit(f, { tone: "Sharp" });
    expect(note(f)).toMatch(/One change not saved yet/);
    f = begin(f)!.form;
    expect(status(f).saving).toBe(true);
    expect(note(f)).toBe("");
  });
  it("editsAfter: only what was done after the act counter stood at a value (what follows a row that a create made)", () => {
    let f = make({ name: "", text: "" }, 1);
    f = edit(f, { name: "N" });
    const rev = f.rev;
    f = edit(f, { text: "after" });
    f = edit(f, { name: "N2" });
    expect(editsAfter(f, rev)).toEqual({ text: "after", name: "N2" });
    expect(editsAfter(f, f.rev)).toEqual({});
  });
});
