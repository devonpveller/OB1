// The edit model (src/screens/voices/draft-model.ts) against a simulated server: random sequences of edit, revert, save (confirmed, refused, timed out
// and landed, timed out and not landed, landing late), the answer arriving after other steps, re-reads (the newest row or an older one that was
// read earlier), a change made on another device, and switching to another item / another person. After EVERY step:
//   1. no value the person did not choose is ever sent, and what is sent for a field is the person's latest choice for it;
//   2. no confirmed value goes back (an older row arriving later does not undo it; the form's base never shows the value before a confirmed write);
//   3. no edit disappears without a reason in the log (landed, theirs, or the person's own revert / switch);
//   4. shown = what the person chose for every field in mine, the newest server row for every other field;
//   5. Save's state and the sentence about what is open are one function of the state and agree with each other and with it.
import { describe, it, expect } from "vitest";
import { begin, confirm, edit, failed, make, note, reread, resolve, same, sendable, shown, status, unknownOutcome, type Form, type Vals } from "../src/screens/voices/draft-model";

const FIELDS = ["a", "b", "c", "d"];
function rng(seed: number) { let t = seed >>> 0; return () => { t += 0x6d2b79f5; let x = Math.imul(t ^ (t >>> 15), 1 | t); x ^= x + Math.imul(x ^ (x >>> 7), 61 | x); return ((x ^ (x >>> 14)) >>> 0) / 4294967296; }; }

type Answer = { mode: "confirm" | "fail" | "timeout"; fields: string[]; row: Vals; idx: number };

function run(seed: number, steps: number) {
  const R = rng(seed);
  const pick = <T,>(xs: T[]) => xs[Math.floor(R() * xs.length)];
  let n = 0;
  let server: Vals = Object.fromEntries(FIELDS.map((k) => [k, "s0"]));
  const history: Vals[] = [{ ...server }];
  const setServer = (patch: Vals) => { server = { ...server, ...patch }; history.push({ ...server }); };
  let f: Form = make(server);
  let lastChoice: Record<string, string> = {};
  let unresolved = new Set<string>();
  let answer: Answer | null = null;
  let late: Vals | null = null;
  let delivered = 0;
  const reads: number[] = [];
  const after: Record<string, { old: unknown; neu: unknown }> = {}; // confirmed writes whose old value must never come back while the server still holds the new one
  let logSeen = 0;
  const trace: string[] = [];
  const fail = (m: string) => { throw new Error(`seed ${seed}: ${m}\n  trace: ${trace.slice(-12).join(" > ")}\n  echo ${JSON.stringify(f.echo)} base ${JSON.stringify(f.base)} server ${JSON.stringify(server)} after ${JSON.stringify(after)}`); };

  const check = () => {
    // 3: what the log says happened to the person's edits
    for (const e of f.log.slice(logSeen)) {
      if (e.kind === "landed") { if (!history.some((h) => same(h[e.k], e.value))) fail(`landed ${e.k}=${String(e.value)} but the server never held it`); if (e.value === lastChoice[e.k]) unresolved.delete(e.k); }
      if (e.kind === "theirs") unresolved.delete(e.k);
    }
    logSeen = f.log.length;
    for (const k of unresolved) if (!(k in f.mine)) fail(`the edit of ${k} (${lastChoice[k]}) disappeared without a reason`);
    // 4
    const sh = shown(f);
    for (const k of FIELDS) {
      if (k in f.mine) { if (sh[k] !== lastChoice[k]) fail(`shown ${k}=${String(sh[k])} is not the person's choice ${lastChoice[k]}`); if (same(f.mine[k], f.base[k])) fail(`${k} is in mine with the server's own value`); }
      else if (!same(sh[k], f.base[k])) fail(`${k} is not mine and not the base`);
    }
    // 2
    for (const [k, e] of Object.entries(f.echo)) if (!same(f.base[k], e.neu)) fail(`the confirmed value of ${k} went back: base ${String(f.base[k])}, confirmed ${String(e.neu)}`);
    for (const [k, e] of Object.entries(after)) if (!same(e.old, e.neu) && same(f.base[k], e.old) && same(server[k], e.neu)) fail(`the value before a confirmed write came back for ${k}: base ${String(f.base[k])} while the server holds ${String(e.neu)}`);
    // 5
    const s = status(f), nt = note(f);
    if (s.canSave !== (Object.keys(sendable(f)).length > 0 && f.sent === null)) fail("Save's state is not a function of the state");
    if (s.saving !== (f.sent !== null)) fail("saving disagrees with sent");
    if ((nt.includes("may or may not")) !== (s.unknown.length > 0)) fail(`the unknown sentence and the unknown set disagree: "${nt}"`);
    if ((nt.includes("not saved yet")) !== (s.unsaved.length > 0 && !s.saving && s.unknown.length === 0)) fail(`the unsaved sentence and the unsaved set disagree: "${nt}" / ${JSON.stringify(s)}`);
    if (nt === "" && (s.unknown.length || (s.unsaved.length && !s.saving))) fail("an open edit with nothing said");
    for (const k of s.unknown) if (!(k in f.mine) && !(f.sent && k in f.sent)) fail(`${k} is unknown but not mine`);
  };

  for (let i = 0; i < steps; i++) {
    const op = R();
    if (op < 0.24) { // edit
      const k = pick(FIELDS); const v = `p${n++}`;
      f = edit(f, { [k]: v }); lastChoice[k] = v; unresolved.add(k); trace.push(`edit ${k}=${v}`);
    } else if (op < 0.29) { // the person types the server's own value back
      const k = pick(FIELDS); f = edit(f, { [k]: f.base[k] }); unresolved.delete(k); delete lastChoice[k]; trace.push(`revert ${k}`);
    } else if (op < 0.47) { // save
      const r = begin(f); if (!r) { trace.push("save (nothing)"); check(); continue; }
      for (const [k, v] of Object.entries(r.send)) {
        if (typeof v !== "string" || !/^p\d+$/.test(v)) fail(`sent ${k}=${String(v)}, which the person never chose`);
        if (v !== lastChoice[k]) fail(`sent ${k}=${v} but the person's latest choice is ${lastChoice[k]}`);
        if (k in f.conflicts) fail(`sent ${k} while it is in conflict`);
      }
      f = r.form;
      const mode = pick(["confirm", "confirm", "fail", "landed", "notlanded", "late"]);
      const fields = Object.keys(r.send);
      if (mode === "confirm" || mode === "landed") setServer(r.send);
      for (const k of Object.keys(r.send)) delete after[k];
      if (mode === "late") late = r.send;
      answer = { mode: mode === "confirm" ? "confirm" : mode === "fail" ? "fail" : "timeout", fields, row: { ...server }, idx: history.length - 1 };
      trace.push(`save ${fields.join("")} ${mode}`);
    } else if (op < 0.62) { // the answer arrives
      if (answer) {
        if (answer.mode === "confirm") { const before = f.base; f = confirm(f, answer.fields, answer.row); delivered = Math.max(delivered, answer.idx); for (const k of answer.fields) after[k] = { old: before[k], neu: answer.row[k] }; }
        else if (answer.mode === "fail") f = failed(f);
        else f = unknownOutcome(f);
        trace.push(`answer ${answer.mode}`); answer = null;
      }
    } else if (op < 0.68) { // a late write lands
      if (late) { setServer(late); late = null; trace.push("late lands"); }
    } else if (op < 0.84) { // reads: one starts now and arrives later (in order, but it may arrive AFTER a confirmed write that came later), or the newest row is read at once
      const r = R();
      if (r < 0.45) { reads.push(history.length - 1); trace.push("read starts"); }
      else if (r < 0.8 && reads.length) { const idx = reads.shift()!; f = reread(f, history[idx]); delivered = Math.max(delivered, idx); trace.push(`read arrives (${idx === history.length - 1 ? "new" : "older"})`); }
      else { while (reads.length) { const idx = reads.shift()!; f = reread(f, history[idx]); } f = reread(f, history[history.length - 1]); delivered = history.length - 1; trace.push("reread new"); }
    } else if (op < 0.93) { // changed on another device
      const k = pick(FIELDS); setServer({ [k]: `x${n++}` }); delete after[k]; trace.push(`elsewhere ${k}`);
    } else if (op < 0.96) { // the person resolves a conflict
      const ks = Object.keys(f.conflicts);
      if (ks.length) { const k = pick(ks); const c = pick(["mine", "theirs"] as const); f = resolve(f, k, c); if (c === "theirs") unresolved.delete(k); trace.push(`resolve ${k} ${c}`); }
    } else { // another item or another person: the form starts again from the server
      f = make(server); for (const k of Object.keys(after)) delete after[k]; reads.length = 0; unresolved = new Set(); lastChoice = {}; logSeen = 0; answer = answer && answer.mode === "confirm" ? null : null; trace.push("switch");
    }
    check();
  }
  // settle: every answer, the late write, then a read of the newest row, then Save what is left until nothing is: nothing the person chose is missing
  if (answer) { f = answer.mode === "confirm" ? confirm(f, answer.fields, answer.row) : answer.mode === "fail" ? failed(f) : unknownOutcome(f); answer = null; }
  if (late) { setServer(late); late = null; }
  f = reread(f, server); check();
  for (const k of Object.keys(f.conflicts)) f = resolve(f, k, "mine");
  for (let guard = 0; guard < 6 && Object.keys(sendable(f)).length; guard++) {
    const r = begin(f)!; f = r.form; setServer(r.send); f = confirm(f, Object.keys(r.send), { ...server }); f = reread(f, server); check();
  }
  for (const k of unresolved) if (server[k] !== lastChoice[k] && k in f.mine) fail(`${k}: the person's choice never reached the server`);
  return { sent: 0 };
}

describe("the per-field edit model", () => {
  it("holds its rules over random sequences (400 runs of 90 steps)", () => { for (let seed = 1; seed <= 400; seed++) run(seed, 90); });
  it("holds them over long runs too (40 runs of 600 steps)", () => { for (let seed = 1001; seed <= 1040; seed++) run(seed, 600); });

  const base = { tone: "", story: "old", seg: 3 };
  it("E1: a saved Tone is not sent back as '' when the person types before the re-read lands", () => {
    let f = make(base);
    f = edit(f, { tone: "Calm" });
    const s1 = begin(f)!; expect(s1.send).toEqual({ tone: "Calm" });
    f = confirm(s1.form, ["tone"], { tone: "Calm", story: "old", seg: 3 }); // the answer moves base at once
    f = edit(f, { story: "new story" }); // typed before any read
    expect(shown(f).tone).toBe("Calm");
    expect(begin(f)!.send).toEqual({ story: "new story" }); // only what was changed: never tone ""
    f = reread(f, { tone: "", story: "old", seg: 3 }); // an OLDER row arrives late: it does not put the old Tone back
    expect(shown(f).tone).toBe("Calm");
    expect(sendable(f)).toEqual({ story: "new story" });
  });
  it("E2: a change made on another device is not written back; the field the person changed stays theirs", () => {
    let f = edit(make(base), { tone: "Sharp" });
    f = reread(f, { tone: "", story: "story from the other device", seg: 3 });
    expect(shown(f).story).toBe("story from the other device"); // untouched fields follow the read
    expect(begin(f)!.send).toEqual({ tone: "Sharp" });
  });
  it("a field the person changed AND another device changed is flagged, never sent until the person chooses", () => {
    let f = edit(make(base), { story: "mine" });
    f = reread(f, { tone: "", story: "theirs", seg: 3 });
    expect(status(f).conflicts).toEqual(["story"]);
    expect(shown(f).story).toBe("mine");
    expect(begin(f)).toBeNull(); // nothing else to send, and the conflicted field is held back
    const keep = resolve(f, "story", "mine"); expect(begin(keep)!.send).toEqual({ story: "mine" });
    const take = resolve(f, "story", "theirs"); expect(shown(take).story).toBe("theirs"); expect(status(take).canSave).toBe(false);
    expect(take.log.at(-1)).toEqual({ k: "story", kind: "theirs" });
  });
  it("an unknown outcome keeps the fields until a read shows what landed; the sentence and Save follow from the same data", () => {
    let f = edit(make(base), { tone: "Sharp", seg: 5 });
    const r = begin(f)!; f = unknownOutcome(r.form);
    expect(note(f)).toMatch(/may or may not/); expect(status(f).canSave).toBe(true);
    f = reread(f, { tone: "Sharp", story: "old", seg: 3 }); // tone landed, seg did not
    expect(status(f).unsaved).toEqual(["seg"]); expect(status(f).unknown).toEqual([]);
    expect(note(f)).toMatch(/not saved yet \(seg\)/); expect(note(f)).not.toMatch(/may or may not/);
    expect(begin(f)!.send).toEqual({ seg: 5 });
  });
  it("a refused write keeps every field; a second field of a save (the voice link's write) is one more field of the same model", () => {
    let f = edit(make({ tone: "", voice: "bm_george", speed: 1 }), { tone: "Sharp", voice: "bf_emma", speed: 1.25 });
    const r = begin(f)!; expect(Object.keys(r.send).sort()).toEqual(["speed", "tone", "voice"]);
    f = confirm(r.form, ["tone"], { tone: "Sharp", voice: "bm_george", speed: 1 }); // the presenter write landed; the voice write is still out
    expect(status(f).saving).toBe(true); expect(shown(f)).toMatchObject({ tone: "Sharp", voice: "bf_emma", speed: 1.25 });
    f = failed(f); // the voice write was refused
    expect(status(f).unsaved.sort()).toEqual(["speed", "voice"]); expect(status(f).canSave).toBe(true);
    const again = begin(f)!; expect(again.send).toEqual({ voice: "bf_emma", speed: 1.25 });
  });
  it("text typed while a save is out stays, and is not sent as part of it", () => {
    let f = edit(make(base), { tone: "Calm" });
    const r = begin(f)!; f = edit(r.form, { story: "typed during the save", tone: "Sharp" });
    f = confirm(f, ["tone"], { tone: "Calm", story: "old", seg: 3 });
    expect(shown(f)).toMatchObject({ tone: "Sharp", story: "typed during the save" }); // tone was changed again after it was sent: still mine
    expect(sendable(f)).toEqual({ tone: "Sharp", story: "typed during the save" });
  });
  it("a re-read replaces every untouched field, also on an untouched form", () => {
    const f = reread(make(base), { tone: "Lively", story: "newer", seg: 9 });
    expect(shown(f)).toEqual({ tone: "Lively", story: "newer", seg: 9 });
    expect(status(f)).toMatchObject({ canSave: false, unsaved: [] });
  });
  it("a value typed back to the server's own is no change, and a landed value leaves mine when a read shows it", () => {
    let f = edit(make(base), { tone: "Calm" });
    expect(edit(f, { tone: "" }).mine).toEqual({});
    f = reread(f, { tone: "Calm", story: "old", seg: 3 });
    expect(f.mine).toEqual({});
  });
});
