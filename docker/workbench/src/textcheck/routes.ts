// POST /workbench/text-check { from: document | gaps | chat, texts: [..] } -> { items: [{ parts: [{ start, end, kind, word }] }] }
// (rw-research-text-check). The page asks this before one of the three doors; it reads, starts and stores nothing, so it can be
// asked again at any time. The answer holds places and neutral words, never the text. Whatever it cannot check is an error,
// never an empty list: the page then opens the window and says that the text could not be checked.
import { Hono } from "hono";
import { identityOf } from "../middleware/identity.ts";
import { check, RESEARCH_CAP } from "./rule.ts";

export function textCheckRouter() {
  const r = new Hono();
  r.post("/", async (c) => {
    const b = await c.req.json().catch(() => null) as { from?: unknown; texts?: unknown } | null;
    if (!b || typeof b !== "object" || !["document", "gaps", "chat"].includes(String(b.from)) || !Array.isArray(b.texts) || !b.texts.length) {
      return c.json({ error: "the text could not be checked", code: "text_not_checked" }, 400);
    }
    const who = await identityOf(c);
    const got = await check(b.texts as string[], { ownName: who.name, cut: b.from === "document" ? RESEARCH_CAP : undefined });
    if (!got.ok) return c.json({ error: "the text could not be checked", code: "text_not_checked" }, 422);
    return c.json({ items: got.items.map((parts) => ({ parts })) });
  });
  return r;
}
