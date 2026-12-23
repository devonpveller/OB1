// ONE small reader for every read of the Details panel (rwr-doc-details-fid, attempt 4): a pure state machine. The rules, all in one place:
//   - ONE read of a kind is out at a time. A refresh asked for meanwhile (a save, the poll, a change of identity, Retry) only sets that kind's
//     "again" mark; ten saves make ONE further read. There are no superseded reads, so there is no order problem.
//   - At most `max` reads are out in all (first come, first served); the others wait their turn. While a read waits its record says nothing but
//     "never read" (the panel says "Reading ..."): a read that was not sent is never reported as unanswered.
//   - The time limit starts when the request is SENT (the `timeout` event is raised for a sent read only). A read that hangs gives its place back
//     at the limit.
//   - Every end is handled alike. An answer replaces the record and clears its mark. A failure or a time-out keeps the last good answer and marks
//     it old; with no good answer it is a failure (the card). The mark goes only with a newer good answer. After an end an "again" mark starts the
//     next read.
//   - A reset (another document, another person, the tool closing) forgets everything and gives every request up.
// The machine does no I/O and no timing: the hook that runs it (DetailsTab.tsx) sends the requests it asks for and raises the events.
export type Read = "never" | "fresh" | "old" | "failed";
export type Why = { status: number; at: string } | null;
export type Rec = {
  v: unknown | null;           // the last good answer
  read: Read;                  // never: no answer and no failure yet; fresh: the last read answered; old: the last read failed or timed out, v is the answer before it; failed: it failed and there is no answer
  why: Why;
  state: "idle" | "waiting" | "out"; // waiting: asked, not sent; out: sent, not ended
  token: number;               // the read that is out
  again: boolean;              // asked for while waiting or out: read again after this one
};
export type Machine = { recs: Record<string, Rec>; queue: string[]; active: number; max: number; next: number };
export type Effect = { type: "send"; kind: string; token: number } | { type: "abort"; kind: string; token: number };
export type Ev =
  | { t: "ask"; kind: string; explicit?: boolean }
  | { t: "answer"; kind: string; token: number; v: unknown }
  | { t: "fail"; kind: string; token: number; status: number; at: string }
  | { t: "timeout"; kind: string; token: number; at: string }
  | { t: "reset" };

const blank = (): Rec => ({ v: null, read: "never", why: null, state: "idle", token: 0, again: false });

export function init(kinds: string[], max = 3): Machine {
  return { recs: Object.fromEntries(kinds.map((k) => [k, blank()])), queue: [], active: 0, max, next: 0 };
}

export function step(m0: Machine, ev: Ev): { m: Machine; fx: Effect[] } {
  const m: Machine = { ...m0, recs: { ...m0.recs }, queue: [...m0.queue] };
  const fx: Effect[] = [];
  const put = (kind: string, o: Partial<Rec>) => { m.recs[kind] = { ...m.recs[kind], ...o }; };
  const pump = () => {
    while (m.active < m.max && m.queue.length) {
      const kind = m.queue.shift()!;
      const token = ++m.next;
      put(kind, { state: "out", token });
      m.active++;
      fx.push({ type: "send", kind, token });
    }
  };
  const enqueue = (kind: string) => { put(kind, { state: "waiting", again: false }); m.queue.push(kind); };
  // an end: the slot is given back; an "again" mark starts the next read
  const ended = (kind: string, o: Partial<Rec>) => {
    const again = m.recs[kind].again;
    put(kind, { ...o, state: "idle", again: false });
    m.active--;
    if (again) enqueue(kind);
    pump();
  };
  const live = (kind: string, token: number) => { const r = m.recs[kind]; return !!r && r.state === "out" && r.token === token; };

  switch (ev.t) {
    case "ask": {
      const r = m.recs[ev.kind];
      if (!r) break;
      if (r.state === "out") { put(ev.kind, { again: true }); break; } // one read of a kind at a time: one more after this one
      if (r.state === "waiting") break;                                 // it has not been sent yet: it will already read the newest
      if (ev.explicit && r.v === null) put(ev.kind, { read: "never" }); // Retry on a card: "Reading ..." again until it ends
      enqueue(ev.kind);
      pump();
      break;
    }
    case "answer":
      if (live(ev.kind, ev.token)) ended(ev.kind, { v: ev.v, read: "fresh", why: null });
      break;
    case "fail":
    case "timeout":
      if (live(ev.kind, ev.token)) {
        const keep = m.recs[ev.kind].v !== null;
        ended(ev.kind, { read: keep ? "old" : "failed", why: { status: ev.t === "timeout" ? -1 : ev.status, at: ev.at } });
        if (ev.t === "timeout") fx.unshift({ type: "abort", kind: ev.kind, token: ev.token }); // the hung request is given up BEFORE the next is sent: never more than max open
      }
      break;
    case "reset":
      for (const [kind, r] of Object.entries(m.recs)) { if (r.state === "out") fx.push({ type: "abort", kind, token: r.token }); }
      for (const kind of Object.keys(m.recs)) m.recs[kind] = blank();
      m.queue = []; m.active = 0;
      break;
  }
  return { m, fx };
}
