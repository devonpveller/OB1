// The note's parse, cleaning and write-back (render.ts prepareDocument) in a WORKER, so its time is
// bounded (rw-p6a-resolve attempt 3). The parser is linear on ordinary text but not on every shape:
// a paragraph of thousands of unmatched emphasis or strikethrough delimiters costs it quadratic time,
// and a synchronous parse in the workbench's own thread would stall every request meanwhile. The
// limits before the parser (markdown.ts checkSourceLimits) refuse the known shapes by name; this
// worker is the backstop for any other: past its time it is terminated and the export refused 422
// `too-complex` ("the parser's time").
// rw-export-no-fetch: it also reads what pandoc parsed (pandoc_read.ts; megabytes for a large note).
import { unpreparedImage } from "./pandoc_read.ts";
import { prepareDocument } from "./prepare.ts";

self.onmessage = (e: MessageEvent) => {
  try {
    if ("tree" in e.data) {
      return self.postMessage({ ok: true, answer: unpreparedImage(Deno.readTextFileSync(e.data.tree), new Set(e.data.prepared)) });
    }
    const [md, refs, format, limits, leaveOut] = e.data;
    self.postMessage({ ok: true, answer: prepareDocument(md, refs, format, limits, leaveOut) });
  } catch (err) {
    const x = err as Error & { limit?: string; value?: number; max?: number };
    self.postMessage({ ok: false, name: x?.constructor?.name ?? "Error", message: String(x?.message ?? err), limit: x.limit, value: x.value, max: x.max });
  }
};
