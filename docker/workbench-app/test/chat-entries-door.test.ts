// rwr-r4-home-chat: a chat's entries reach the screen through ONE door, the chat's store (`take`), which judges every arrival against the question that was
// sent. These are source scans: they fail when a second way to get entries, or to put them on the screen, is written.
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const SRC = resolve(__dirname, "../src");
const files = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(d, e.name)) : /\.tsx?$/.test(e.name) ? [join(d, e.name)] : []));
const code = (f: string) => readFileSync(f, "utf8").split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");
const name = (f: string) => f.slice(SRC.length + 1).split("\\").join("/");
const where = (re: RegExp) => files(SRC).filter((f) => re.test(code(f))).map(name).sort();

describe("one door for a chat's entries", () => {
  it("only chat-data.ts asks the server for a room or an answer", () => {
    expect(where(/["'`]\/workbench\/rooms\//)).toEqual(["screens/chat/chat-data.ts"]);
    expect(where(/\bentryOf\b/)).toEqual(["screens/chat/chat-data.ts"]);
  });
  it("what a room read returns holds no entries: they only go to the caller's `take`", () => {
    const d = code(join(SRC, "screens/chat/chat-data.ts"));
    expect(d.match(/export type Room = \{[\s\S]*?\n\};/)![0]).not.toMatch(/entries|Entry/);
    expect(d.match(/export type AskOutcome =[\s\S]*?;\nexport/)![0]).not.toMatch(/entries|Entry/);
    expect(where(/\broom\.entries\b/).filter((f) => f.startsWith("screens/chat/"))).toEqual([]); // (the Ideas screen counts a room's entries: a number)
  });
  it("the store sets entries in one place, `take`, and `take` hands them to the reducer; the screen draws the store's", () => {
    const s = code(join(SRC, "screens/chat/ask-store.ts"));
    expect(s.match(/set\(\{[^}]*\bentries\b/g)).toHaveLength(1);
    expect(s).toMatch(/take: Take = [\s\S]*?this\.set\(\{ entries: all \}\);\s*\n\s*this\.dispatch\(\{ t: "entries", entries: all \}\);/);
    const c = code(join(SRC, "screens/chat/Chat.tsx"));
    expect(c).toMatch(/const entries = view\.entries;/);
    expect(c).not.toMatch(/setEntries|useState<Entry/);
  });
});
