// Read and discard a refused request's body (rwr-upload-sessions fix round 1, D1). A piece is refused before its body is read
// (another person's id, a bad offset, a length over the limit); a server that answers and closes while the client is still
// writing a multi-megabyte body hands the client a reset ("connection closed", "broken pipe") instead of the status and reason.
// So the refusal reads the body first, BOUNDED: at most `max` bytes and `ms` milliseconds, whichever comes first (a body beyond
// either is cancelled and the connection dropped: that client is not owed a clean answer). Nothing of it is kept or looked at.
export async function drainBody(body: ReadableStream<Uint8Array> | null, max: number, ms = 20_000): Promise<number> {
  if (!body) return 0;
  let n = 0;
  // a body someone still holds (a reader never released) cannot be drained from here and must not turn a refusal into a 500
  if (body.locked) return 0;
  let reader: ReadableStreamDefaultReader<Uint8Array>;
  try { reader = body.getReader(); } catch { return 0; }
  const stop = setTimeout(() => { reader.cancel().catch(() => {}); }, ms);
  try {
    while (n <= max) {
      const r = await reader.read();
      if (r.done) return n;
      n += r.value.byteLength;
    }
    await reader.cancel().catch(() => {});
  } catch { /* the client went away: nothing to drain */ } finally {
    clearTimeout(stop);
  }
  return n;
}
