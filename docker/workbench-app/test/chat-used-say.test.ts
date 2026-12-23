// The sentences of the "Used in this chat" panel live in used-say.ts (rwr-chat-used-panel): the panel hands it facts and prints what it answers.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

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
