// A note's own images, read by the EXPORTER and nobody else (rw-export-no-fetch). pandoc is handed copies in
// the scratch directory, under names of our own; it never gets the vault. An image is read when
//   - its target is a plain relative path (imageSource "local", judged here again on the exact string);
//   - the person exporting may read that path (`mayRead`; routes/export.ts wires documents/ownership.ts mayReadImage);
//   - it is a regular file, its real path is that very path (no link anywhere on the way), and its bytes
//     begin as a raster image does.
// Everything else is null, with no reason given: not there, not allowed and not an image are one answer.
// The file is opened ONCE; what was checked is the opened file, and its bytes are what is embedded.
import { isRasterImage } from "./verify.ts";

export const MAX_IMAGES = 200; // different images in one export
export const MAX_IMAGES_BYTES = 64 * 1024 * 1024; // all of them together

export class ImagesTooLarge extends Error {}

// `room`: how many bytes this export may still read; past it, ImagesTooLarge.
export type ImageReader = (target: string, room: number) => Promise<Uint8Array | null>;

// deno-lint-ignore no-control-regex
const PLAIN = /^[^\u0000-\u001f\u007f%:?#&\\]+\.(png|jpe?g|gif|webp)$/i;
const plainPath = (t: string) => PLAIN.test(t) && t.split("/").every((s) => s !== "" && !s.startsWith("."));

// As pandoc looked for them: from the vault's root, then from the note's folder.
export function vaultImages(vaultDir: string, noteDir: string, mayRead: (rel: string) => Promise<boolean>): ImageReader {
  return async (target, room) => {
    if (!plainPath(target)) return null;
    for (const rel of new Set([target, noteDir ? `${noteDir}/${target}` : target])) {
      if (!(await mayRead(rel))) continue;
      const bytes = await readImage(vaultDir, rel, room);
      if (bytes) return bytes;
    }
    return null;
  };
}

async function readImage(vaultDir: string, rel: string, room: number): Promise<Uint8Array | null> {
  let file: Deno.FsFile | null = null;
  try {
    const path = `${(await Deno.realPath(vaultDir)).replace(/\/+$/, "")}/${rel}`;
    const named = await Deno.lstat(path); // before it is opened: opening a pipe would wait for ever
    if (!named.isFile || await Deno.realPath(path) !== path) return null;
    file = await Deno.open(path, { read: true });
    const st = await file.stat();
    if (!st.isFile || st.ino === null || st.ino !== named.ino || st.dev !== named.dev) return null; // swapped in between
    const head = new Uint8Array(12);
    if (!isRasterImage(head.subarray(0, await file.read(head) ?? 0))) return null;
    if (st.size > room) throw new ImagesTooLarge();
    const out = new Uint8Array(st.size); // (a file that grows meanwhile is cut; one that shrinks is no image)
    let at = await file.seek(0, Deno.SeekMode.Start);
    while (at < out.length) {
      const n = await file.read(out.subarray(at));
      if (n === null) return null;
      at += n;
    }
    return out;
  } catch (e) {
    if (e instanceof ImagesTooLarge) throw e;
    return null;
  } finally {
    file?.close();
  }
}
