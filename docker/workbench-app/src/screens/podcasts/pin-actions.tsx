// "Pin this moment" (rwr-pod-pins-ui): ONE action for the rail's big button and the mini player's Pin. It pins the moment the player is at when the person
// TAPS (not when the answer comes back), once per tap (a pin in flight blocks the next), and answers with the toast "Pinned at 12:40" and "Add a note".
//
// The write follows an await (the who-is-signed-in check), so the tap captures the state epoch and the person the page was showing, and BOTH are checked
// again before the write and again before anything is shown: a different person on the page (with or without the shell's reset) gets none of it, and the
// next person is told nothing of this one's pin. A failure is the R4 card (PinProblem) and a toast with Retry; nothing a server wrote is shown.
import { peekCached } from "../../lib/kept-query";
import { getPlayer, getPlayerSubject } from "../../lib/player";
import { stateEpoch } from "../../lib/state";
import type { ToastSpec } from "../../shell/Toast";
import { PinToast } from "./PinToast";
import { createPin, momentOf } from "./pins-data";
import { getPinBusy, pinsChanged, setPinBusy, setPinProblem } from "./pins-store";
import { lengthText, whoIsSignedIn, type Episode } from "./podcasts-data";

export { resetPinsForTests } from "./pins-store";
/** The page is still showing the person this began for (no answer yet from the shell counts as the same: a test, or a page before sign-in resolves). */
export const stillThisPerson = (subject: string): boolean => { const s = getPlayerSubject(); return s === null || s === subject; };

/** The length the SERVER checks a pin against: the episode's stored seconds (not the decoded audio length, which can be longer). The player carries them
 *  from the row that played the episode, and they win while the player is on THAT episode; otherwise the episodes list the page holds is asked.
 *  An episode of unknown length takes a day, like the route; an episode neither the player nor the list knows has no known length (null). */
export function storedLength(episodeId: string): number | null {
  const pl = getPlayer();
  if (pl.id === episodeId && pl.storedSeconds !== null) return pl.storedSeconds;
  const e = peekCached<Episode[]>("podcasts", "episodes")?.find((x) => x.id === episodeId);
  return !e ? null : e.seconds === null ? 86_400 : e.seconds;
}

export async function pinThisMoment(subject: string | null, toast: (t: ToastSpec) => void, again?: { episodeId: string; at: number; knownLength?: number | null }): Promise<void> {
  const pl = getPlayer();
  const episodeId = again?.episodeId ?? pl.id;
  if (!episodeId || !subject || getPinBusy()) return;
  const at = momentOf(again?.at ?? pl.time); // the moment of the tap
  // The length this pin is judged against is read ONCE, here at the tap, before any await (rwr-pin-retry-length): a Retry hands back the length known at the
  // ORIGINAL tap (a 0 is a length), so it is not re-read once the player moved to another episode or the list dropped the row. A null (nothing known at the tap) is not a length: the
  // Retry asks again, by THIS episode's id, so it can never be another episode's length.
  const knownLength = again?.knownLength ?? storedLength(episodeId);
  const epoch = stateEpoch();
  const live = () => epoch === stateEpoch() && stillThisPerson(subject);
  setPinBusy(true);
  try {
    const who = await whoIsSignedIn(subject);
    if (!live() || who === "other") return; // a different person: nothing is sent, and nothing is said to them about this one
    if (who === "unknown") { setPinProblem({ episodeId, at, kind: "unconfirmed", status: null, knownLength }); return; }
    const out = await createPin(episodeId, at, "", knownLength);
    if (!live()) return;
    if (!out.ok) {
      setPinProblem({ episodeId, at, kind: out.kind, status: out.status, knownLength });
      toast({
        message: "Could not pin this moment.",
        ...(out.kind === "failed" ? { undoLabel: "Retry", onUndo: () => { void pinThisMoment(subject, toast, { episodeId, at, knownLength }); } } : {}),
      });
      return;
    }
    setPinProblem(null);
    pinsChanged();
    toast({ message: `Pinned at ${lengthText(at) || "0:00"}`, ms: 12000, content: ({ dismiss }) => <PinToast pin={out.pin} subject={subject} dismiss={dismiss} /> });
  } finally {
    setPinBusy(false);
  }
}
