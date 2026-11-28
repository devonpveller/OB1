// The join-and-hash of an upload's pieces (rwr-upload-sessions). Pure file work with no config: it runs in a Worker
// (assemble_worker.ts) in production, and a test may call it directly. Counted per module instance, as
// upload_store_worker.ts does: the request thread's count stays 0 while the work really runs in the worker.
import { Sha256 } from "./sha256.ts";

export interface AssembleResult {
  bytes: number;
  sha256: string;
  // the first piece whose file is not the length its row records (a damaged or truncated piece), else null
  damaged: { offset: number; expected: number; found: number } | null;
}

export const work = { assembles: 0, hashedBytes: 0 };

const sizeOf = async (p: string) => {
  try {
    return (await Deno.stat(p)).size;
  } catch {
    return -1;
  }
};

export async function assemble(d: string, pieces: { offset: number; length: number }[]): Promise<AssembleResult> {
  work.assembles++;
  const out = `${d}/assembled.part`;
  const hash = new Sha256();
  const w = await Deno.open(out, { write: true, create: true, truncate: true });
  let bytes = 0;
  try {
    for (const p of pieces) {
      const path = `${d}/p-${p.offset}`;
      const found = await sizeOf(path);
      if (found !== p.length) {
        w.close();
        await Deno.remove(out).catch(() => {});
        return { bytes, sha256: "", damaged: { offset: p.offset, expected: p.length, found: Math.max(0, found) } };
      }
      const r = await Deno.open(path, { read: true });
      try {
        const buf = new Uint8Array(1024 * 1024);
        while (true) {
          const n = await r.read(buf);
          if (n === null) break;
          const chunk = buf.subarray(0, n);
          hash.update(chunk);
          work.hashedBytes += n;
          let off = 0;
          while (off < n) off += await w.write(chunk.subarray(off));
          bytes += n;
        }
      } finally {
        r.close();
      }
    }
    w.close();
  } catch (e) {
    try { w.close(); } catch { /* closed */ }
    await Deno.remove(out).catch(() => {});
    throw e;
  }
  await Deno.rename(out, `${d}/assembled`);
  for (const p of pieces) await Deno.remove(`${d}/p-${p.offset}`).catch(() => {});
  return { bytes, sha256: hash.hex(), damaged: null };
}
