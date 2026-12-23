/// <reference lib="deno.worker" />
// One credential judging (credentials.ts judgeSecret) off the export's thread (rw-p6a-resolve2 attempt 2:
// judge_pool.ts, verify.ts). The same function, the same text, the same deadline: `left` is the time the
// budget had left when the export's thread sent the job (ms; zero or less is already out of time), and
// the deadline is set from it on this worker's own performance.now() (rw-budget-worker-deadline: no
// absolute time crosses threads); null is no deadline.
// rw-p6a-followups round 2: also the MD output's re-parse (markdown.ts markdownOffence, ~300 ms per MB), so
// concurrent MD exports no longer stack their parses on the export's thread; markdown.ts is loaded only by a
// worker that is given one.
import { judgeSecret } from "./credentials.ts";

self.onmessage = async (e: MessageEvent) => {
  const { op, text, path, secrets, left } = e.data as { op?: "offence" | "tree"; text: string; path?: string; secrets: string[]; left: number | null };
  const deadline = left === null ? Infinity : performance.now() + left;
  try {
    if (op === "offence") {
      const { markdownOffence } = await import("./markdown.ts");
      self.postMessage({ offence: markdownOffence(text) });
      return;
    }
    if (op === "tree") { // rw-md-fence-linebreaks: the MD output as pandoc's own reader parsed it
      const { treeOffence } = await import("./pandoc_tree.ts");
      self.postMessage({ offence: treeOffence(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Deno.readFileSync(path!)))) });
      return;
    }
    self.postMessage({ verdict: judgeSecret(text, secrets, deadline) });
  } catch (err) {
    self.postMessage({ error: String((err as Error)?.message ?? err) });
  }
};
