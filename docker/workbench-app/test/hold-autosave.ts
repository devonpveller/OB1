import { vi } from "vitest";
import { AUTOSAVE_MS } from "../src/screens/document-editor/editor-data";

// rw-gate-load-flakes. Some scenarios are "before this REAL-time timer ends": the editor's autosave pause (1.5 s), a toast's lifetime (8 s).
// On a starved machine the timer can end between two steps of the test, and the test then asserts a different scenario. holdTimer(ms)
// swallows only the timers armed with exactly that delay (the callbacks are kept); every other timer runs as usual. The result is the
// function that puts setTimeout back; its .fire() runs the callbacks that were held, when the test chooses (what the timer ending would have done).
export const holdTimer = (ms: number) => {
  const real = globalThis.setTimeout;
  const held: Array<() => void> = [];
  const spy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: any, delay?: number, ...rest: any[]) => { if (delay === ms) { held.push(fn); return 0 as any; } return real(fn, delay, ...rest); }) as any);
  const release = () => spy.mockRestore();
  release.fire = () => { for (const f of held.splice(0)) f(); };
  return release;
};
export const holdAutosave = () => holdTimer(AUTOSAVE_MS);
