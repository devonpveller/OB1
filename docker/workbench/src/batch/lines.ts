// Many links in one paste (rwr-import-batch-api): the per-line check, and nothing else. PURE: no database, no network.
//
// A pasted block is split into lines; a blank line is nothing (it is not counted). Every other line is either a link to
// fetch or LEFT OUT with one fixed reason. A link here is one http or https address with a host and no password in it:
// the search gate (fetch-gate/client.ts) is the only thing that ever decides whether the address may be fetched, so
// this check is about the line's SHAPE alone. Repeats and links already imported are decided against the database
// (batch/plan.ts), not here.

// the most links one batch takes, and the longest line: a proposal recorded in findings/rwr-import-batch-api.md
export const MAX_BATCH_LINES = 100;
export const MAX_LINE_CHARS = 2048;

export const LEFT_OUT = {
  notALink: "not a web link: a link starts with http:// or https://",
  tooLong: "too long to be a link",
  oneLink: "one link to a line (this line has more than one thing in it)",
  password: "a link with a name or password in it is not taken",
  noHost: "not a web link: it has no site name",
} as const;

export type Line = { n: number; text: string };
export type Checked = { n: number; text: string; ok: true; url: string } | { n: number; text: string; ok: false; reason: string };

// the non-blank lines, numbered from 1 in the order pasted (a blank line is not a line)
export function splitLines(block: string): Line[] {
  const out: Line[] = [];
  for (const raw of String(block ?? "").split(/\r\n|\r|\n/)) {
    const text = raw.trim();
    if (text) out.push({ n: out.length + 1, text });
  }
  return out;
}

export function checkLine(l: Line): Checked {
  const bad = (reason: string): Checked => ({ ...l, ok: false, reason });
  if (l.text.length > MAX_LINE_CHARS) return bad(LEFT_OUT.tooLong);
  if (!/^https?:\/\//i.test(l.text)) return bad(LEFT_OUT.notALink);
  if (/\s/.test(l.text)) return bad(LEFT_OUT.oneLink);
  let u: URL;
  try {
    u = new URL(l.text);
  } catch {
    return bad(LEFT_OUT.notALink);
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return bad(LEFT_OUT.notALink);
  if (!u.hostname) return bad(LEFT_OUT.noHost);
  if (u.username || u.password) return bad(LEFT_OUT.password);
  return { ...l, ok: true, url: l.text };
}

export const checkAll = (block: string): Checked[] => splitLines(block).map(checkLine);
