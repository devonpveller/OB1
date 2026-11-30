// Join an upload's pieces and hash the file from a WORKER, never on the request thread (rwr-upload-sessions, on
// rw-upload-store-offthread's pattern: util/upload_store.ts). The hash is plain JavaScript; 500 MB of it on the one
// server thread would hold every other request for tens of seconds. One short-lived worker per finish.
import type { AssembleResult } from "./assemble_core.ts";
import type { AssembleReply, AssembleRequest } from "./assemble_worker.ts";
export type { AssembleResult };

// What a test reads to know a join really ran in a Worker (the worker's own reply says so).
export const assembleStats = { workerJoins: 0, lastInWorker: false, lastHashedInWorker: 0 };

export function assembleInWorker(dir: string, pieces: { offset: number; length: number }[]): Promise<AssembleResult> {
  return new Promise<AssembleResult>((ok, fail) => {
    const w = new Worker(new URL("./assemble_worker.ts", import.meta.url).href, { type: "module" });
    w.onmessage = (ev: MessageEvent<AssembleReply>) => {
      w.terminate();
      assembleStats.workerJoins++;
      assembleStats.lastInWorker = ev.data.inWorker === true;
      assembleStats.lastHashedInWorker = ev.data.hashedHere;
      if (ev.data.error !== undefined || !ev.data.result) fail(new Error(ev.data.error ?? "the upload join worker answered nothing"));
      else ok(ev.data.result);
    };
    w.onerror = (ev) => {
      ev.preventDefault?.();
      w.terminate();
      fail(new Error(`the upload join worker failed: ${ev.message}`));
    };
    const req: AssembleRequest = { dir, pieces };
    w.postMessage(req);
  });
}
