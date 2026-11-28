// The worker half of assemble_client.ts (rwr-upload-sessions): one join-and-hash per worker, then the worker exits.
import { assemble, type AssembleResult, work } from "./assemble_core.ts";

export type AssembleRequest = { dir: string; pieces: { offset: number; length: number }[] };
export type AssembleReply = { result?: AssembleResult; error?: string; inWorker: boolean; hashedHere: number };

(self as unknown as { onmessage: (ev: MessageEvent<AssembleRequest>) => void }).onmessage = async (ev) => {
  let reply: AssembleReply;
  try {
    const result = await assemble(ev.data.dir, ev.data.pieces);
    reply = { result, inWorker: true, hashedHere: work.hashedBytes };
  } catch (e) {
    reply = { error: (e as Error).message ?? String(e), inWorker: true, hashedHere: work.hashedBytes };
  }
  (self as unknown as { postMessage(m: unknown): void }).postMessage(reply);
  self.close();
};
