// The MD export's last check, the reading (rw-md-fence-linebreaks): the very bytes that will be served,
// given to pandoc's own markdown readers, and what they parsed judged by pandoc_tree.ts. Anything but a
// complete, understood, clean answer from EVERY reader refuses the export.
//
// D9: pandoc stays a separate, unmodified process; its parsed form comes OUT and is only read. Nothing is
// ever handed back to pandoc in that form, and no filter runs, so there is no round trip.
//
// The readers are the two a recipient's pandoc would use that give text attributes: `markdown` (its
// default) and `commonmark_x`. Neither covers the other: a table's caption and a heading take attributes in
// `markdown`, any text does in `commonmark_x`. The other dialects (gfm, commonmark, markdown_mmd,
// markdown_phpextra, markdown_strict) keep raw HTML and links but read them where these two do (fuzzed:
// findings rw-md-fence-linebreaks). auto_identifiers is off so that a header's id is one that was WRITTEN.
//
// Bounds: runPandoc's (one capability, -M2g, prlimit, killed with its children at the deadline), the tree's
// size (MAX_TREE_BYTES), and the caller's time: what is left of the export's one verification budget. It
// runs only inside a verification (verify.ts Budget.check with the slot held), so however many exports run,
// at most READERS.length of these processes exist in the workbench.
import type { Session } from "./judge_pool.ts";
import { PANDOC_RTS, runPandoc } from "./pandoc_run.ts";

export const READERS = ["markdown", "commonmark_x"] as const;
const WITHOUT_AUTO_IDS = { markdown: "-auto_identifiers", commonmark_x: "-gfm_auto_identifiers" };
// The most of a parsed form that is read (about 13 MB for the densest 1 MB note measured); more is refused.
export const MAX_TREE_BYTES = 128 * 1024 * 1024;

export const readArgs = (reader: typeof READERS[number]) => [...PANDOC_RTS, "--sandbox", `--from=${reader}${WITHOUT_AUTO_IDS[reader]}`, "--to=json"];

// The first reader's offence, in READERS order; `late` when the time ran out before every reader answered.
export type ReadBack = { offence: string } | { late: string } | null;

export async function readBack(bytes: Uint8Array, msLeft: () => number, session: Session): Promise<ReadBack> {
  const one = async (reader: typeof READERS[number]): Promise<ReadBack> => {
    const ms = msLeft();
    const late = { late: `reading the file back with pandoc (${reader}) did not finish` };
    if (ms <= 0) return late;
    const wrong = (why: string) => ({ offence: `a file pandoc's ${reader} reader could not be shown to read safely (${why})` });
    let r;
    try {
      r = await runPandoc(readArgs(reader), { timeoutMs: ms, stdin: bytes, maxStdout: MAX_TREE_BYTES });
    } catch (e) {
      console.error("[export] pandoc read-back could not start:", (e as Error)?.message ?? e);
      return wrong("pandoc did not start");
    }
    if (r.timedOut) return late;
    if (r.overflow) return wrong("its parsed form is too large");
    if (r.code !== 0) {
      // killed by its CPU-time limit (prlimit: the same number of seconds) is the time running out too
      if (msLeft() <= 0) return late;
      console.error(`[export] pandoc read-back failed (${reader}, exit ${r.code}):`, r.stderr.slice(0, 2000));
      return wrong("pandoc failed");
    }
    try {
      const o = await session.tree(r.stdout);
      return o ? { offence: `${o}, as pandoc's ${reader} reader reads it` } : null;
    } catch (e) {
      console.error(`[export] pandoc read-back not understood (${reader}):`, (e as Error)?.message ?? e);
      return wrong("its answer was not understood");
    }
  };
  const got = await Promise.all(READERS.map(one));
  return got.find((g) => g && "offence" in g) ?? got.find((g) => g) ?? null;
}
