// rwr-r4-home-chat: the R4 failure card for a READ, with its Retry guarded. Retry first asks who is signed in (signedState) and the page's epoch must
// not have moved: if the person is not the one this screen was drawn for, nothing is read, and the card says why (never as "a different person"
// when the answer was only unknown). Only then does it call `read`. The button is locked from the first click until the answer (FailureCard), so
// one click makes one read.
import { useEffect, useRef, useState } from "react";
import { FailureCard } from "./FailureCard";
import { words, type Words } from "./words";
import { stateEpoch } from "../../lib/state";
import { signedState } from "../../screens/document-editor/editor-data";
import { READ_FIX, READ_NEXT, type ReadKind } from "./read-failure";

export type Blocked = "other" | "out" | "unknown" | "moved";
export const BLOCKED_WORDS: Record<Blocked, Words> = {
  other: words("A different person is signed in now, so nothing was read. Reload the page to see their screen."),
  moved: words("The page was reset while you waited (you signed out and in again), so nothing was read. Reload the page."),
  out: words("You are signed out, so nothing was read. Sign in again, then Retry."),
  unknown: words("The server could not say who is signed in just now, so nothing was read. Retry again in a moment."),
};

/** Ask who is signed in; null = the same person on the same page (go ahead), else why nothing may be read. */
export async function whyNotRead(subject: string, epoch: number): Promise<Blocked | null> {
  const st = await signedState(subject);
  if (stateEpoch() !== epoch) return "moved";
  return st === "same" ? null : st;
}

export function GuardedFailure({ subject, what, kind, read, details, testid, retryLabel, next, fix, retryTimeoutMs }: {
  subject: string; what: Words; kind: ReadKind; read: () => Promise<unknown>; details: readonly string[]; testid?: string; retryLabel?: Words;
  next?: Words; fix?: Words; // a card that says something other than the shared kind table (an open that may have been made)
  retryTimeoutMs?: number; // how long the button stays locked at most: longer than the read or write it starts
}) {
  const [blocked, setBlocked] = useState<Blocked | null>(null);
  const retry = async () => {
    setBlocked(null);
    const epoch = stateEpoch();
    const why = await whyNotRead(subject, epoch);
    if (why) { setBlocked(why); return; }
    await read();
  };
  return (
    <>
      {/* the sentences are typed Words (words("...") or the literal tables): a service's text does not type-check here */}
      <FailureCard {...{ what, noFixLine: fix ?? READ_FIX[kind], next: next ?? READ_NEXT[kind], details, testid, retryLabel, retryTimeoutMs }} fixable={false} onRetry={retry} />
      {blocked && <p className="meta fc-blocked" role="status" data-testid="retry-blocked">{BLOCKED_WORDS[blocked]}</p>}
    </>
  );
}

/** When Retry works the failure card goes, and with it the button the keyboard was on: the keyboard then goes to `target`. `mark()` is called when Retry is pressed. */
export function useRetryFocus(failed: boolean, target: () => HTMLElement | null | undefined) {
  const box = useRef<HTMLDivElement>(null);
  const want = useRef(false);
  const pick = useRef(target);
  pick.current = target;
  useEffect(() => {
    if (failed) return;
    if (!want.current) return;
    want.current = false;
    const el = pick.current();
    const a = document.activeElement;
    if (el && (!a || a === document.body)) el.focus();
  }, [failed]);
  const mark = () => { want.current = !!box.current && (box.current.contains(document.activeElement) || document.activeElement === document.body); };
  return { box, mark };
}
