// The sentences of the "Used in this chat" panel live in used-say.ts (rwr-chat-used-panel): the panel hands it facts and prints what it answers.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { docFact, goesToText, type DocFact, type IdeaDocState, type Room } from "../src/screens/chat/chat-data";
import { cardFor, CERTAINTY, claimsEmpty, hintFor, maybeDone, notDone, type Last } from "../src/screens/chat/used-say";
import type { Action, Why } from "../src/screens/chat/used-data";

const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

describe("the panel chooses no sentence of its own", () => {
  it("UsedPanel.tsx holds no string that is a sentence (a word, a space, more words and a full stop); used-say.ts does", () => {
    const panel = strip(readFileSync("src/screens/chat/UsedPanel.tsx", "utf8"));
    const sentence = /["'`][^"'`\n]*[A-Za-z]{2,} [A-Za-z][^"'`\n]*[.?][ "'`][^\n]*/g;
    const found = [...panel.matchAll(sentence)].map((m) => m[0].slice(0, 90));
    expect(found).toEqual([]);
    expect(strip(readFileSync("src/screens/chat/used-say.ts", "utf8")).match(sentence)?.length ?? 0).toBeGreaterThan(40);
  });
  it("used-say.ts is pure: no React, no api, no storage, no clock", () => {
    const say = strip(readFileSync("src/screens/chat/used-say.ts", "utf8"));
    expect(say).not.toMatch(/from "react"|lib\/api|localStorage|sessionStorage|Date\.now|fetch\(/);
  });
});

// ── the combination test: the header and the panel are read from the same facts, and no pair of sentences may contradict each other ──
const ROOM = (kind: string, o: { gone?: boolean; path?: string } = {}) => ({ kind, scopeOn: false, scopeCount: 0, subject: { id: "x", title: "SUBJECT", path: o.path ?? (kind === "document" ? "docs/a.md" : ""), gone: !!o.gone } }) as unknown as Room;
const IDEA_STATES: IdeaDocState[] = ["loading", "failed", "gone", { path: "docs/i.md", title: "IDEA DOC" }, null];
type Case = { room: Room; doc: DocFact; ticked: number; claims: number; locked: string | null };
function cases(): Case[] {
  const out: Case[] = [];
  const add = (room: Room, ideaDoc: IdeaDocState, vanished: boolean) => {
    const doc = docFact(room, ideaDoc, vanished);
    for (const ticked of [0, 1, 3]) for (const claims of [0, 1]) { if (claims > ticked) continue; for (const locked of [null, "LOCKED"]) out.push({ room, doc, ticked, claims, locked }); }
  };
  for (const gone of [false, true]) for (const vanished of [false, true]) { add(ROOM("document", { gone }), null, vanished); add(ROOM("document", { path: "" }), null, vanished); }
  for (const st of IDEA_STATES) for (const vanished of [false, true]) add(ROOM("idea"), st, vanished);
  for (const kind of ["library", "choice", "source", "session"]) add(ROOM(kind), null, false);
  return out;
}
describe("the header and the panel never contradict each other about the document or the idea", () => {
  const all = cases();
  it(`every combination of room, document fact, ticks and lock (${all.length})`, () => {
    for (const c of all) {
      const covTarget = c.doc.kind === "present" || (c.room.kind === "library" && !!c.locked);
      const hint = hintFor({ nTicked: c.ticked, nClaims: c.claims, roomKind: c.room.kind, doc: c.doc, hasCoverageTarget: covTarget });
      const goes = goesToText(c.room, { lockedTitle: c.locked, doc: c.doc });
      const bound = c.room.kind === "document" && c.doc.kind === "present";
      const where = JSON.stringify({ kind: c.room.kind, doc: c.doc, ticked: c.ticked });
      if (c.doc.kind === "gone") { expect(goes, where).toMatch(/^nowhere: .*no longer available/); expect(bound, where).toBe(false); if (c.ticked) expect(hint, where).toMatch(/no longer available/); }
      else if (c.ticked) expect(hint, where).not.toMatch(/no longer available/);
      if (c.doc.kind === "present") { if (c.room.kind === "idea") expect(goes, where).toContain((c.doc as { title: string }).title); expect(goes, where).not.toMatch(/nowhere|no longer|could not be read|looking up/); }
      if (c.doc.kind === "loading") { expect(goes, where).toMatch(/looking up/); if (c.ticked) expect(hint, where).toMatch(/Looking up/); }
      if (c.doc.kind === "unreadable") { expect(goes, where).toMatch(/could not be read/); if (c.ticked) expect(hint, where).toMatch(/could not be read/); }
      if (c.ticked === 0) expect(hint, where).toMatch(/^Tick sources or claims/); else expect(hint, where).not.toMatch(/^Tick sources or claims/);
      if (/^Ready: acting on/.test(hint)) { expect(c.ticked, where).toBeGreaterThan(0); expect(hint, where).toBe(`Ready: acting on ${c.ticked} ticked.`); }
      expect(hint.includes("Add to Coverage works on ticked claims.") ? c.claims === 0 : true, where).toBe(true);
    }
    console.log(`COMBINATIONS (header x panel hint): ${all.length}`);
  });
});

describe("a sentence about what was NOT done can only be built from a cause the page is sure about", () => {
  const ACTIONS: Action[] = ["refs", "coverage", "save", "flag"];
  const WHYS = Object.keys(CERTAINTY) as Why[];
  const UNSURE_FREE = /(were|was|are|is) not (added|saved|flagged|accepted|sent)|nothing (was|more was) sent|did not take/i;
  it("every action x cause x origin x bound x partial: unknown says 'may or may not' and nothing else; a certain one never does", () => {
    let n = 0;
    for (const action of ACTIONS) for (const why of WHYS) for (const from of ["ticks", "row"] as const) for (const bound of [false, true]) for (const partial of [false, true]) {
      if (from === "row" && action !== "flag") continue;
      const l: Last = { action, why, bound, idea: false, from, partial };
      const c = cardFor(l, undefined);
      const t = `${c.what} ${c.noFixLine} ${c.next}`;
      const where = JSON.stringify(l);
      n++;
      if (CERTAINTY[why] === "unknown") { expect(String(c.what), where).toMatch(/may or may not/); expect(t, where).not.toMatch(UNSURE_FREE); }
      else expect(t, where).not.toMatch(/may or may not/);
      if (/nothing (was|more was) sent/i.test(t)) expect(CERTAINTY[why] !== "unknown", where).toBe(true); // only a refused or a not-sent cause
      if (from === "row") expect(t, where).not.toMatch(/ticked|the rest|rows/i);
      if (partial && why === "no-document" && from === "ticks" && (action === "refs" || action === "coverage")) expect(String(c.what), where).toMatch(/the rest of/);
    }
    console.log(`COMBINATIONS (cards): ${n}`);
    expect(n).toBeGreaterThan(300);
  });
  it("the types refuse a 'not added' sentence for an unknown outcome", () => {
    const o = { bound: false, idea: false, from: "ticks" as const, partial: false };
    // @ts-expect-error "maybe" is an unknown outcome: only a refused or not-sent cause can be built into a "not added / not saved / not flagged / nothing was sent" sentence
    notDone("refs", "maybe", o);
    expect(String(maybeDone("refs", o).what)).toMatch(/may or may not/);
  });
  it("'No claim used yet.' needs a complete read", () => {
    const f = { nClaims: 0, reading: 0, unread: 0, failedReads: 0, statesPending: 0, statesUnknown: 0 };
    expect(claimsEmpty(f)).toBe("none");
    expect(claimsEmpty({ ...f, reading: 1 })).toBeNull();
    expect(claimsEmpty({ ...f, unread: 2 })).toBeNull();
    expect(claimsEmpty({ ...f, statesPending: 1 })).toBe("checking");
    expect(claimsEmpty({ ...f, failedReads: 1 })).toBeNull();
    expect(claimsEmpty({ ...f, statesUnknown: 1 })).toBeNull();
    expect(claimsEmpty({ ...f, nClaims: 2 })).toBeNull();
  });
});
