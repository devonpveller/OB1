// pandoc's own reading, asked for by two checks and only READ (D9 rule 4: this is the one file that asks pandoc for its
// parsed form; it comes OUT, for a yes or no; nothing of it reaches an output, nothing is ever handed back to pandoc,
// and no filter runs, so there is no round trip):
//   - of the text it is about to convert (treeArgs, unpreparedImage): every image must be one the export prepared;
//   - of the MD export's bytes before they are served (readBack): nothing active, for four readers.
// Both answers are files a worker reads (megabytes for a large note): they never pass through the workbench's thread.
import type { Session } from "./judge_pool.ts";
import { PANDOC_RTS, runPandoc } from "./pandoc_run.ts";
import { INLINE_IMAGE } from "./targets.ts";

const AS_TREE = "--to=json";
// The most of a parsed form that is read (about 13 MB for the densest 1 MB note measured); more is refused.
export const MAX_TREE_BYTES = 128 * 1024 * 1024;

// ── the text going in ────────────────────────────────────────────────────────────────────────────
// What pandoc's own reader makes of the text it is about to convert (rw-export-no-fetch, the second layer).
// The cleaning (markdown.ts) is meant to leave no image but the prepared ones; this does not rely on it: pandoc
// PARSES the prepared text, in the input format of the conversion and with the metadata file, and every image it
// found must be one the export prepared (exactly that name) or an inline raster. Raw markup, which the input
// format has off, is refused too. Anything but a complete, readable answer is a refusal.
// It runs with --sandbox: pandoc itself reads nothing but the files named here and has no network.
export const treeArgs = (dir: string, from: string) =>
  ["--sandbox", "--from", from, AS_TREE, "--metadata-file", `${dir}/meta.json`, "--output", `${dir}/tree.json`, `${dir}/in.md`];

// The first image (or raw markup) the export did not prepare, or null. Throws when the form is not one pandoc writes.
export function unpreparedImage(json: string, prepared: Set<string>): string | null {
  const doc = JSON.parse(json);
  if (!Array.isArray(doc?.["pandoc-api-version"]) || !Array.isArray(doc.blocks) || !doc.meta || typeof doc.meta !== "object") throw new Error("not pandoc's form");
  const todo: unknown[] = [doc.meta, doc.blocks];
  while (todo.length) {
    const v = todo.pop();
    if (!v || typeof v !== "object") continue;
    const { t, c } = v as { t?: string; c?: unknown[] };
    if (t === "RawInline" || t === "RawBlock") return "raw markup";
    if (t === "Image") {
      const target = (c?.[2] as unknown[] | undefined)?.[0];
      if (typeof target !== "string") throw new Error("an image without a target");
      if (!prepared.has(target) && !INLINE_IMAGE.test(target)) return target;
    }
    for (const x of Object.values(v)) todo.push(x);
  }
  return null;
}

// A target as pandoc's reader gives it back (its escapeURI): what the MD and TXT exports, which open no image, keep.
export const asPandocReads = (target: string) => target.replace(/[\s<>|"{}[\]^`]/gu, encodeURIComponent);

// ── the MD export coming out ─────────────────────────────────────────────────────────────────────
// The MD export's last check, the reading (rw-md-fence-linebreaks): the very bytes that will be served,
// given to pandoc's own markdown readers, and what they parsed judged by pandoc_tree.ts. Anything but a
// complete, understood, clean answer from EVERY reader refuses the export.
//
// THE CONTRACT (round 4): the readers are these four, and an export that was served carries nothing active for
// any of them, however the note is written. None covers another: `markdown` (pandoc's default) gives attributes
// to a table's caption and a heading; `commonmark_x` to any text; `commonmark`, the base of most viewers, has no
// maths, tables or footnotes, so what the others read as maths or a footnote is text and TAGS to it; `gfm` makes
// links of bare addresses, which swallow the backslash that escaped the next character.
// NOT COVERED: markdown_strict, markdown_phpextra, markdown_github, any other pandoc dialect, and any tool that is
// not pandoc. The first two are looked at in md_readback_test.ts, but nothing here depends on them.
// auto_identifiers is off so that a header's id is one that was WRITTEN (commonmark has none).
//
// Bounds: runPandoc's (one capability, -M2g, prlimit, killed with its children at the deadline), the tree's
// size (MAX_TREE_BYTES), and the caller's time: what is left of the limit for reading back (verify.ts
// READ_LIMIT_MS), one for all four and for the worker that reads their answers. It
// runs only inside a verification (verify.ts Budget.check with the slot held), so however many exports run,
// at most READERS.length of these processes exist in the workbench. Each writes its answer (megabytes for a large
// export) to a file that a worker of the pool reads: it never passes through the workbench's own thread, where
// taking it in held up every other request (round 5, F-b2).
export const READERS = ["markdown", "commonmark_x", "commonmark", "gfm"] as const;
const WITHOUT_AUTO_IDS = { markdown: "-auto_identifiers", commonmark_x: "-gfm_auto_identifiers", commonmark: "", gfm: "-gfm_auto_identifiers" };
export const readArgs = (reader: typeof READERS[number]) => [...PANDOC_RTS, "--sandbox", `--from=${reader}${WITHOUT_AUTO_IDS[reader]}`, AS_TREE];

// What `p` answers, or LATE after `ms` (the session's close ends a worker that is still at it).
export const LATE = Symbol("late");
export async function within<T>(p: Promise<T>, ms: number): Promise<T | typeof LATE> {
  let timer: number | undefined;
  try {
    return await Promise.race([p, new Promise<typeof LATE>((r) => timer = setTimeout(() => r(LATE), Math.max(0, ms)))]);
  } finally {
    clearTimeout(timer);
  }
}

// The first offence found, by whichever reader (they run together, and the others are stopped at once); `late`
// when none found one but the time ran out before every reader answered. null only when ALL have answered.
export type ReadBack = { offence: string } | { late: string } | null;

export async function readBack(bytes: Uint8Array, msLeft: () => number, session: Session): Promise<ReadBack> {
  const dir = await Deno.makeTempDir({ prefix: "ob-readback-" });
  try {
    return await readBackIn(dir, bytes, msLeft, session);
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}
async function readBackIn(dir: string, bytes: Uint8Array, msLeft: () => number, session: Session): Promise<ReadBack> {
  const stop = new AbortController();
  // the answers are read one at a time, so by one worker (judge_pool.ts): starting one holds the thread, too
  let turn: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(f: () => Promise<T>): Promise<T> => {
    const mine = turn.then(f);
    turn = mine.catch(() => {});
    return mine;
  };
  let first: { offence: string } | null = null;
  const one = async (reader: typeof READERS[number]): Promise<ReadBack> => {
    const ms = msLeft();
    const late = { late: `reading the file back with pandoc (${reader}) did not finish` };
    if (ms <= 0) return late;
    const wrong = (why: string) => ({ offence: `a file pandoc's ${reader} reader could not be shown to read safely (${why})` });
    const answer = `${dir}/${reader}.json`;
    let r;
    try {
      r = await runPandoc([...readArgs(reader), `--output=${answer}`], { timeoutMs: ms, stdin: bytes, maxFile: MAX_TREE_BYTES, signal: stop.signal });
    } catch (e) {
      console.error("[export] pandoc read-back could not start:", (e as Error)?.message ?? e);
      return wrong("pandoc did not start");
    }
    if (first) return first; // stopped: another reader has refused the export
    if (r.timedOut) return late;
    const size = await Deno.stat(answer).then((s) => s.size, () => 0);
    if (size >= MAX_TREE_BYTES) return wrong("its parsed form is too large"); // stopped by its limit, or just there
    if (r.code !== 0) {
      // killed by its CPU-time limit (prlimit: the same number of seconds) is the time running out too
      if (msLeft() <= 0) return late;
      console.error(`[export] pandoc read-back failed (${reader}, exit ${r.code}):`, r.stderr.slice(0, 2000));
      return wrong("pandoc failed");
    }
    try {
      const o = await within(inTurn(() => session.tree(answer, size)), msLeft());
      if (o === LATE) return late;
      return o ? { offence: `${o}, as pandoc's ${reader} reader reads it` } : null;
    } catch (e) {
      console.error(`[export] pandoc read-back not understood (${reader}):`, (e as Error)?.message ?? e);
      return wrong("its answer was not understood");
    }
  };
  // started one after the other, with the event loop between: a start holds the workbench's thread
  const got = await Promise.all(READERS.map(async (reader, k) => {
    for (let n = 0; n < k; n++) await new Promise((r) => setTimeout(r, 0));
    const g = first ?? await one(reader);
    if (g && "offence" in g && !first) {
      first = g;
      stop.abort();
    }
    return g;
  }));
  return first ?? got.find((g) => g) ?? null;
}
