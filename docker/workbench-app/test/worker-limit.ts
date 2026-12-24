// rw-app-gate-under-load: the number of test workers the image gate may use. TEST_MAX_WORKERS is an UPPER limit: it can lower vitest's own
// default (every processor but one, at least 1) and never raise it, so on a small host the limit changes nothing. Unset, empty, not a whole
// number or below 1: no limit (undefined = vitest's default).
export function workerLimit(raw: string | undefined, processors: number): number | undefined {
  const text = (raw ?? "").trim();
  if (!/^\d+$/.test(text)) return undefined;
  const limit = Number(text);
  if (!Number.isSafeInteger(limit) || limit < 1) return undefined;
  const own = Math.max(Math.floor(processors) - 1, 1);
  return Math.min(limit, own);
}
