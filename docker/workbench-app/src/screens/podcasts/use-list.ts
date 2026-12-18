// One list of Podcasts (rwr-pod-listen; ordered reads: rwr-pod-pins-ui fix round 3): loads on mount and on reload(); a failed RE-read keeps what is on screen
// (never an empty list). `cached` names a list kept in memory for the box (rwr-r3-memory): shown at once on the next open, then read again.
//
// READS ARE ORDERED: every read takes the next sequence number and the hook remembers the last APPLIED one. A success is kept when its number is above the applied
// one (so an older, slower read that answers after a newer success can never put old data back, yet a good older answer is not lost when the newer read failed:
// rwr-list-reload-r2); a failure is kept only when it is the LATEST read and nothing newer was applied (and it never replaces a list that is on screen).
// An unmount takes every number issued so far, so nothing arrives after it.
import { useCallback, useEffect, useRef, useState } from "react";
import { peekCached, rememberCached } from "../../lib/kept-query";

export type Load<T> = { state: "loading" } | { state: "failed" } | { state: "ok"; data: T };

export function useList<T>(read: () => Promise<T>, cached?: string): [Load<T>, () => void] {
  const [s, setS] = useState<Load<T>>(() => { const c = cached ? peekCached<T>("podcasts", cached) : undefined; return c !== undefined ? { state: "ok", data: c } : { state: "loading" }; });
  const seq = useRef(0);
  const applied = useRef(0);
  const go = useCallback(() => {
    const mine = ++seq.current;
    read().then(
      (data) => { if (mine > applied.current) { applied.current = mine; if (cached) rememberCached("podcasts", cached, data); setS({ state: "ok", data }); } },
      () => { if (mine === seq.current && mine > applied.current) setS((x) => (x.state === "ok" ? x : { state: "failed" })); },
    );
  }, [read, cached]);
  useEffect(() => { go(); return () => { applied.current = ++seq.current; }; }, [go]);
  return [s, go];
}
