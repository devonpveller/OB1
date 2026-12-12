// The read-slot hook and the R4 failure cards of Library > Insights (shared by Insights.tsx and InsightsMore.tsx).
// every sentence is a literal in words(...) (test/fixlink.test.tsx scans for a variable); the server's own text is only ever in `details`
import { useCallback, useEffect, useRef, useState } from "react";
import { FailureCard, words } from "../../components/failure";
import { failureLines } from "./insights-data";

export type Slot<T> = { state: "loading" } | { state: "ready"; data: T } | { state: "failed"; lines: string[] };
export const loading = { state: "loading" } as const;

export function useSlot<T>(read: () => Promise<T>, deps: unknown[], enabled = true): [Slot<T>, () => Promise<void>] {
  const [slot, setSlot] = useState<Slot<T>>(loading);
  const [tries, setTries] = useState(0);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    read().then((data) => { if (live && alive.current) setSlot({ state: "ready", data }); }, (e) => { if (live && alive.current) setSlot({ state: "failed", lines: failureLines(e) }); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tries, enabled]);
  const retry = useCallback(async () => { setSlot(loading); setTries((n) => n + 1); }, []);
  return [slot, retry];
}

export type Which = "tracked" | "read" | "lib" | "change" | "optin" | "drifting" | "adjacent" | "shifted" | "inlets" | "warming" | "act" | "who";
export function Failed({ which, lines, onRetry, id }: { which: Which; lines: string[]; onRetry: () => Promise<unknown>; id: string }) {
  const next = words("Nothing was changed. Try again; if it keeps failing the server is not answering and an admin can see why.");
  if (which === "tracked") return <FailureCard testid={id} what={words("Your Insights could not be read.")} fixable={false} next={next} onRetry={onRetry} details={lines} />;
  if (which === "read") return <FailureCard testid={id} what={words("Your interests could not be read.")} fixable={false} next={next} onRetry={onRetry} details={lines} />;
  if (which === "lib") return <FailureCard testid={id} what={words("The library's numbers could not be read.")} fixable={false} next={next} onRetry={onRetry} details={lines} />;
  if (which === "optin") return <FailureCard testid={id} what={words("Your choice was not saved, so tracking is still off.")} fixable={false} next={next} onRetry={onRetry} details={lines} />;
  if (which === "drifting") return <FailureCard testid={id} what={words("The topics you have drifted from could not be read.")} fixable={false} next={next} onRetry={onRetry} details={lines} />;
  if (which === "adjacent") return <FailureCard testid={id} what={words("What sits next to your interests could not be read.")} fixable={false} next={next} onRetry={onRetry} details={lines} />;
  if (which === "shifted") return <FailureCard testid={id} what={words("What shifted in your interests could not be read.")} fixable={false} next={next} onRetry={onRetry} details={lines} />;
  if (which === "inlets") return <FailureCard testid={id} what={words("Your inlets could not be compared with your interests.")} fixable={false} next={next} onRetry={onRetry} details={lines} />;
  if (which === "warming") return <FailureCard testid={id} what={words("The edges warming up could not be read.")} fixable={false} next={next} onRetry={onRetry} details={lines} />;
  if (which === "who") return <FailureCard testid={id} what={words("We could not confirm who is signed in, so nothing was changed.")} fixable={false} next={next} onRetry={onRetry} details={lines} />;
  if (which === "act") return <FailureCard testid={id} what={words("That did not go through.")} fixable={false} next={next} onRetry={onRetry} details={lines} />;
  return <FailureCard testid={id} what={words("That change was not saved.")} fixable={false} next={next} onRetry={onRetry} details={lines} />;
}
