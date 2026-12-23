// rwr-chat: every rule of the Chat screen's stylesheet applies only inside .chat (a bare .chat-row or .btn rule never reaches another
// screen), nothing can push main sideways at 400 px: the list stacks over the chat, rows, actions, citations and the confirmation wrap, and text
// breaks anywhere.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

export function violations(raw: string, root: string): string[] {
  const c = raw.replace(/\/\*[\s\S]*?\*\//g, "");
  const out: string[] = [];
  for (const m of c.matchAll(/@([a-zA-Z-]+)/g)) if (m[1] !== "media") out.push(`@${m[1]} is not allowed`);
  const selectors = [...c.matchAll(/(?:^|[}{;])\s*([^{}@;]+)\{/g)].flatMap((m) => m[1].split(",").map((x) => x.trim())).filter(Boolean);
  const rx = new RegExp(`^\\.${root}(\\s+\\S|$)`);
  for (const sel of selectors) {
    const flat = sel.replace(/\[[^\]]*\]/g, "[]").replace(/\([^)]*\)/g, "()");
    if (!rx.test(flat)) out.push(`not .${root} + descendant: ${sel}`);
    else if (new RegExp(`^\\.${root}\\s+[>+~]`).test(flat)) out.push(`a combinator right after .${root}: ${sel}`);
    if (/[+~]/.test(flat)) out.push(`sibling combinator: ${sel}`);
  }
  return out;
}

const css = readFileSync("src/screens/chat/chat.css", "utf8");
const strip = (c: string) => c.replace(/\/\*[\s\S]*?\*\//g, "");

describe("chat.css is scoped and cannot overflow", () => {
  it("the shipped stylesheet has no way out of .chat", () => {
    expect(violations(css, "chat")).toEqual([]);
  });
  it("mutants: a bare rule, a sibling, an @import and a compound root are each caught", () => {
    const base = ".chat .ok { color: red; }\n";
    for (const m of [".chat-row { gap: 4px; }", ".chat ~ .x { gap: 4px; }", '@import url("x.css");', ".chat.x { gap: 4px; }"]) {
      expect(violations(base + m, "chat").length, m).toBeGreaterThan(0);
    }
  });
  it("the grid, rows, actions, citations and the confirmation wrap and can shrink; the list stacks under 800 px", () => {
    expect(css).toMatch(/\.chat \.chat-grid\s*\{[^}]*minmax\(0,\s*1fr\)/);
    expect(css).toMatch(/\.chat \.conv\s*\{[^}]*min-width:\s*0/);
    expect(css).toMatch(/\.chat \.conv\s*\{[^}]*white-space:\s*normal/);
    expect(css).toMatch(/\.chat \.used-row\s*\{[^}]*min-width:\s*0/);
    expect(css).toMatch(/\.chat \.used-main\s*\{[^}]*overflow-wrap:\s*anywhere/);
    expect(css).toMatch(/\.chat \.used\s*\{[^}]*width:\s*340px/);
    expect(css).toMatch(/\.chat \.used-scroll\s*\{[^}]*flex:\s*1;[^}]*overflow-y:\s*auto/); // everything under the bar scrolls as one
    expect(css).toMatch(/\.chat \.chat-msgs\s*\{[^}]*overflow:\s*auto;[^}]*position:\s*relative/); // the sr-only headings of the messages are positioned against the list, not the page
    expect(css).toMatch(/\.chat \.used-stop\s*\{[^}]*align-self:\s*flex-start/); // Stop is as wide as its text
    expect(css).not.toMatch(/\.chat \.used-body\s*\{[^}]*overflow/); // the bar and the hint above it never scroll away
    expect(css).not.toMatch(/\.chat \.used-lists\s*\{[^}]*overflow/); // one scrollbar, not two
    expect(css).toMatch(/@media \(max-width: 800px\)[\s\S]*\.chat \.used\s*\{[^}]*order:\s*-1/);
    expect(css).toMatch(/\.chat \.msg-actions[^{]*\{[^}]*flex-wrap:\s*wrap/);
    expect(css).toMatch(/\.chat \.cite\s*\{[^}]*overflow-wrap:\s*anywhere/);
    expect(css).toMatch(/\.chat \.chat-text\s*\{[^}]*overflow-wrap:\s*anywhere/);
    expect(css).toMatch(/\.chat \.chat-title\s*\{[^}]*overflow-wrap:\s*anywhere/);
    expect(css).toMatch(/\.chat \.confirm p\s*\{[^}]*overflow-wrap:\s*anywhere/);
    expect(css).toMatch(/@media \(max-width: 800px\)\s*\{\s*\.chat \.chat-grid\s*\{[^}]*minmax\(0,\s*1fr\)/);
  });
  it("colour only through the app's tokens (no literal colour)", () => {
    expect(strip(css)).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);
  });
});
