/**
 * state-file - the compile watermark file (.wikistate.json), written atomically and read closed (rw-wiki-hidden-source,
 * round 6, review 5). No file = no baseline (a first run); an UNREADABLE file throws, so the compile fails closed (and the
 * change watch retries) instead of reading it as "no baseline", which skipped the hidden-source prelude and ran a
 * batch-limited full rebuild that left pages built before a hide serving hidden content.
 */
import { readFile, writeFile, rename } from "node:fs/promises";

export async function readStateFile(file) {
  let raw;
  try {
    raw = await readFile(file, "utf8");
  } catch (e) {
    if (e?.code === "ENOENT") return {};
    throw e;
  }
  try {
    const j = JSON.parse(raw);
    if (!j || typeof j !== "object" || Array.isArray(j)) throw new Error("not an object");
    return j;
  } catch (e) {
    throw new Error(`${file} is unreadable (${e?.message || e}); the compile fails closed and retries - repair it, or delete it to force a full rebuild`);
  }
}

// atomic: write beside it, then rename (a kill during the write can no longer truncate the watermark file)
export async function writeStateFile(file, s) {
  const tmp = `${file}.tmp-${process.pid}`;
  await writeFile(tmp, JSON.stringify(s, null, 2) + "\n");
  await rename(tmp, file);
}
