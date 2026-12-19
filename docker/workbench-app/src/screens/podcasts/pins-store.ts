// The small shared state of pinning (rwr-pod-pins-ui): the pin in flight, the last failed pin (shown as the R4 card wherever the player is drawn) and a
// counter that moves when a pin was made or changed, so the lists that show pins (the rail's, the Pinned tab's) read again. In memory only; it holds a moment
// (seconds) and an episode id, never a title or a note. It is emptied when the player closes (Close, a different person on the page, a reset).
import { useSyncExternalStore } from "react";
import { getPlayer, subscribePlayer } from "../../lib/player";
import type { PinFailKind } from "./pins-data";

export type PinProblem = { episodeId: string; at: number; kind: PinFailKind; status: number | null; knownLength: number | null }; // knownLength: the stored seconds known at the tap (null: unknown), for Retry
let problem: PinProblem | null = null;
let busy = false;
let version = 0;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());
const on = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };

export const usePinProblem = (): PinProblem | null => useSyncExternalStore(on, () => problem);
export const usePinBusy = (): boolean => useSyncExternalStore(on, () => busy);
export const usePinsVersion = (): number => useSyncExternalStore(on, () => version);
export const getPinBusy = () => busy;
export const getPinProblem = (): PinProblem | null => problem;
export function setPinBusy(b: boolean) { if (busy !== b) { busy = b; emit(); } }
export function setPinProblem(p: PinProblem | null) { problem = p; emit(); }
export const dismissPinProblem = () => setPinProblem(null);
/** A pin was made or its note changed: the lists that show pins read again. */
export function pinsChanged() { version++; emit(); }
export function resetPinsForTests() { problem = null; busy = false; version = 0; emit(); }

// closing the player (Close, a different person on the page, a reset of the per-person state) takes a failed pin's card away with it
subscribePlayer(() => { if (getPlayer().id === null && problem) setPinProblem(null); });
