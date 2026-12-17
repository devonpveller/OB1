// One list of Podcasts (rwr-pod-listen; ordered reads: rwr-pod-pins-ui fix round 3): loads on mount and on reload(); a failed RE-read keeps what is on screen
// (never an empty list). `cached` names a list kept in memory for the box (rwr-r3-memory): shown at once on the next open, then read again.
//
// READS ARE ORDERED: every read takes the next sequence number and only the LATEST request's answer (or failure) is kept, so an older, slower read that answers
// after a newer one (a poll, a Retry, a pin, a closed player) can never put old data back. An unmount takes the number too, so nothing arrives after it.
import { useCallback, useEffect, useRef, useState } from "react";
import { peekCached, rememberCached } from "../../lib/kept-query";

export type Load<T> = { state: "loading" } | { state: "failed" } | { state: "ok"; data: T };

export function useList<T>(read: () => Promise<T>, cached?: string): [Load<T>, () => void] {
  const [s, setS] = useState<Load<T>>(() => { const c = cached ? peekCached<T>("podcasts", cached) : undefined; return c !== undefined ? { state: "ok", data: c } : { state: "loading" }; });
  const seq = useRef(0);
  const go = useCallback(() => {
    const mine = ++seq.current;
    read().then(
      (data) => { if (mine === seq.current) { if (cached) rememberCached("podcasts", cached, data); setS({ state: "ok", data }); } },
      () => { if (mine === seq.current) setS((x) => (x.state === "ok" ? x : { state: "failed" })); },
    );
  }, [read, cached]);
  useEffect(() => { go(); return () => { seq.current++; }; }, [go]);
  return [s, go];
}
