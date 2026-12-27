// rwr-r4-home-chat round 2: the pure module that holds THE QUESTION THAT WAS SENT as one value with a state (screens/chat/ask-state.ts). The rules are driven with
// random sequences (fixed seeds, a few thousand steps): a maybe ends only by landing, a knowing press or leaving; nothing else turns it into "not sent" or
// offers to send; the box is cleared only when it holds exactly the words that landed; a landing is only a NEW user entry with these words.
import { describe, it, expect } from "vitest";
import { boxAfterLanding, boxVs, landedIn, SINCE_SLACK_MS, NONE, offersSend, saysNotSent, step, type AskState, type Ev, type Why } from "../src/screens/chat/ask-state";
import type { AskWhy } from "../src/screens/chat/chat-data";

const rng = (seed: number) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
const WORDS = ["what fits?", "what fits? ", "other words", "third"];
const WHYS: Why[] = ["other", "out", "unknown", "moved"];
const REFUSALS: AskWhy[] = ["refused", "off", "not-local", "archived", "unavailable", "context", "bad", "rejected", "signed-out"];
function randomEv(r: () => number): Ev {
  const pick = <T,>(a: readonly T[]) => a[Math.floor(r() * a.length)];
  const ENTRY = (id: string, kind: string, body: string, at: number) => ({ id, kind, body, at: new Date(at).toISOString() });
  switch (Math.floor(r() * 9)) {
    case 0: return { t: "begin", words: pick(WORDS).trim(), known: ["e1", "e2"], since: 1000 };
    case 1: return { t: "answered" };
    case 2: return { t: "refused", why: pick(REFUSALS), status: 503 };
    case 3: return { t: "lost", how: pick(["dropped", "limit", "not-chat", "status"] as const), status: 502 };
    case 4: return { t: "entries", entries: r() < 0.5 ? [ENTRY("new", "user", pick(WORDS), 1500)] : [ENTRY("e1", "user", pick(WORDS), 1500), ENTRY("x", "assistant", pick(WORDS), 1500)] };
    case 5: return { t: "blocked", act: "read", why: pick(WHYS), words: pick(WORDS).trim() };
    case 6: return { t: "blocked", act: "send", why: pick(WHYS), words: pick(WORDS).trim() };
    case 7: return r() < 0.5 ? { t: "leave" } : { t: "typed" };
    default: return { t: "checked", r: pick(["not-seen", "unread"] as const) };
  }
}

describe("the state of the question that was sent", () => {
  it("the happy and the lost paths", () => {
    let s: AskState = NONE;
    s = step(s, { t: "begin", words: "q", known: ["a"], since: 1000 });
    expect(s).toEqual({ k: "sending", words: "q", known: ["a"], since: 1000 });
    expect(step(s, { t: "answered" })).toEqual({ k: "landed", words: "q" });
    expect(step(s, { t: "refused", why: "off", status: 503 })).toEqual({ k: "refused", words: "q", why: "off", status: 503 });
    const m = step(s, { t: "lost", how: "limit", status: -1 });
    expect(m).toEqual({ k: "maybe", words: "q", known: ["a"], since: 1000, how: "limit", status: -1, note: null });
    expect(step(m, { t: "entries", entries: [{ id: "n", kind: "user", body: "q", at: new Date(1500).toISOString() }] })).toEqual({ k: "landed", words: "q" });
    // a note about what a read showed goes with anything later: entries arriving, the person typing
    const noted = step(m, { t: "checked", r: "not-seen" });
    expect(noted).toMatchObject({ k: "maybe", note: { kind: "not-seen" } });
    expect(step(noted, { t: "entries", entries: [] })).toMatchObject({ k: "maybe", note: null });
    expect(step(noted, { t: "typed" })).toMatchObject({ k: "maybe", note: null });
    expect(step(m, { t: "leave" })).toEqual(NONE);
  });
  it("a maybe survives a failing whoami, a failed read and a read that shows nothing yet, and gets a note; it never offers to send", () => {
    const m: AskState = { k: "maybe", words: "q", known: [], since: 0, how: "dropped", status: -1, note: null };
    for (const e of [{ t: "blocked", act: "read", why: "unknown", words: "q" }, { t: "blocked", act: "send", why: "out", words: "q" }, { t: "blocked", act: "send", why: "other", words: "zzz" },
      { t: "checked", r: "unread" }, { t: "checked", r: "not-seen" }, { t: "answered" }, { t: "refused", why: "off", status: 503 }, { t: "lost", how: "status", status: 500 }] as Ev[]) {
      const n = step(m, e);
      expect(n.k, JSON.stringify(e)).toBe("maybe");
      expect(saysNotSent(n)).toBe(false);
      expect(offersSend(n, "q")).toBe(false);
    }
  });
  it("a refusal and a blocked send offer Retry only while the box still holds the sent words", () => {
    const r: AskState = { k: "refused", words: "q", why: "off", status: 503 };
    expect(offersSend(r, "q")).toBe(true);
    expect(offersSend(r, " q ")).toBe(true);
    expect(offersSend(r, "q2")).toBe(false);
    expect(offersSend(r, "")).toBe(false);
    expect(offersSend({ k: "blocked", words: "q", why: "out" }, "other")).toBe(false);
  });
  it("RANDOM SEQUENCES (fixed seeds): the invariants hold after every step", () => {
    for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
      const r = rng(seed);
      let s: AskState = NONE;
      for (let i = 0; i < 2500; i++) {
        const e = randomEv(r), prev = s;
        s = step(s, e);
        const at = `seed ${seed} step ${i} ${JSON.stringify(prev)} + ${JSON.stringify(e)}`;
        if (prev.k === "maybe") {
          // a maybe ends only by landing, a knowing press (begin) or leaving
          if (s.k !== "maybe") expect((s.k === "landed" && e.t === "entries") || (s.k === "sending" && e.t === "begin") || (s.k === "none" && e.t === "leave"), at).toBe(true);
          if (s.k === "maybe") expect(s.words, at).toBe(prev.words);
        }
        // nothing says "not sent" except a blocked state, which only a send that was stopped BEFORE the write can make, never over a sending or a maybe
        if (saysNotSent(s) && s !== prev) expect(prev.k !== "sending" && prev.k !== "maybe" && e.t === "blocked" && e.act === "send", at).toBe(true);
        // after entries have been judged, a maybe never stands beside entries that hold its question
        if (s.k === "maybe" && e.t === "entries") expect(landedIn(e.entries, s.known, s.words, s.since), at).toBe(false);
        // a send action never exists on a maybe card
        if (s.k === "maybe") expect(offersSend(s, s.words), at).toBe(false);
        // one at a time
        if (prev.k === "sending" && e.t === "begin") expect(s, at).toBe(prev);
        // answers only mean something while sending
        if (prev.k !== "sending" && (e.t === "answered" || e.t === "refused" || e.t === "lost")) expect(s, at).toBe(prev);
        if (prev.k !== "maybe" && (e.t === "checked" || e.t === "entries" || e.t === "typed")) expect(s, at).toBe(prev);
      }
    }
  });
});

describe("the box belongs to the person", () => {
  it("is cleared after a landing only when it holds exactly the words that landed", () => {
    expect(boxAfterLanding("what fits?", "what fits?")).toBe("");
    expect(boxAfterLanding("  what fits?  ", "what fits?")).toBe("");
    expect(boxAfterLanding("a different draft", "what fits?")).toBe("a different draft");
    expect(boxAfterLanding("what fits? and more", "what fits?")).toBe("what fits? and more");
    expect(boxAfterLanding("", "what fits?")).toBe("");
    const r = rng(11);
    for (let i = 0; i < 500; i++) {
      const w = WORDS[Math.floor(r() * 4)], box = r() < 0.4 ? w : WORDS[Math.floor(r() * 4)] + (r() < 0.3 ? "!" : "");
      expect(boxAfterLanding(box, w), `${box}|${w}`).toBe(box.trim() === w.trim() ? "" : box);
      expect(boxVs(box, w)).toBe(box.trim() === w.trim() ? "same" : "changed");
    }
  });
});

describe("what counts as the question having landed", () => {
  const T = Date.parse("2026-12-26T10:00:00.000Z");
  const E = (id: string, kind: string, body: string, msAfter = 500) => ({ id, kind, body, at: new Date(T + msAfter).toISOString() });
  it("only a NEW entry of kind user with these words, stamped no earlier than the click (less the slack)", () => {
    const known = ["u1", "a1"];
    const L = (es: ReturnType<typeof E>[]) => landedIn(es, known, "q", T);
    expect(L([E("u1", "user", "q"), E("a1", "assistant", "an answer")])).toBe(false);       // an identical question the page already had
    expect(L([E("u1", "user", "q"), E("u2", "user", "q")])).toBe(true);
    expect(L([E("a2", "assistant", "q")])).toBe(false);                                       // an assistant or dossier entry with the same words
    expect(L([E("d2", "dossier", "q")])).toBe(false);
    expect(L([E("u2", "user", "another tab asked this")])).toBe(false);                       // another tab's different question
    expect(L([E("u2", "user", " q ")])).toBe(true);
    expect(L([E("u2", "user", "q", -60000)])).toBe(false);                                    // identical, written before the click, unknown to the page
    expect(SINCE_SLACK_MS).toBe(2000); // pinned: 0 brings back the card under a shown question (test 3); more counts an older identical question
    expect(L([E("u2", "user", "q", -1999)])).toBe(true);
    expect(L([E("u2", "user", "q", -2001)])).toBe(false);
    expect(L([E("u2", "user", "q", -SINCE_SLACK_MS - 1)])).toBe(false);
    expect(L([E("u2", "user", "q", -SINCE_SLACK_MS)])).toBe(true);                             // the named ambiguity: within the slack
    expect(landedIn([{ id: "u2", kind: "user", body: "q", at: "" }], known, "q", T)).toBe(false); // no readable stamp never counts
    expect(L([])).toBe(false);
  });
});
