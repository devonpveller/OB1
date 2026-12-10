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
    throw new Error(`${file} is unreadable (${e?.message || e}); the compile fails closed and retries - repair it, or delete it: with no file the next compile withdraws every hidden source first, then rebuilds in full`);
  }
}

// atomic: write beside it, then rename (a kill during the write can no longer truncate the watermark file)
export async function writeStateFile(file, s) {
  const tmp = `${file}.tmp-${process.pid}`;
  await writeFile(tmp, JSON.stringify(s, null, 2) + "\n");
  await rename(tmp, file);
}

/**
 * Read the watermark; when it is UNREADABLE, withdraw EVERYTHING hidden before failing (coordinator decision, round 6): run the
 * hidden-source prelude with an epoch baseline - every source with a committed retraction, not only those since the last
 * compile (cheap: the page read is a GIN containment) - and only THEN rethrow the read error, so the compile fails and the
 * watch retries. A corrupt state file must never leave hidden content served with no bound. A failing prelude also fails the
 * compile (its error is thrown; the unreadable-file error is logged with it).
 */
export const EPOCH_ISO = "1970-01-01T00:00:00.000Z";
// No watermark (an ABSENT state file, a first run) is not "nothing to withdraw": the prelude gets the epoch baseline, so every hidden
// source's leaf, citing entities and referencing hubs are withdrawn before the batch-limited full rebuild. A real watermark is kept.
export const preludeBaseline = (prevIso) => prevIso || EPOCH_ISO;
export async function readStateWithdrawingOnFailure({ read, prelude, log = () => {} }) {
  try {
    return await read();
  } catch (e) {
    log(`state file unreadable (${e?.message || e}); withdrawing every hidden source's pages before failing the compile`);
    await prelude(EPOCH_ISO);
    throw e;
  }
}
