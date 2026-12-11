import { vi } from "vitest";

// rw-gate-load-flakes. `vi.advanceTimersByTimeAsync(30500)` in ONE call runs 30 s of fake time back to back, with only microtask turns between
// timers. On a starved machine one such call in library.test.tsx "bob never sees alice's strip" did not come back in 600 s. This runs the same total
// in 1 s steps and, between steps, gives the REAL event loop a turn (the setImmediate captured here, before any fake clock replaces it), so
// answers that arrive through real timers/IO are not starved by the fake clock. Same fake time, same timers fired, in order.
const realImmediate = globalThis.setImmediate;
export const advanceFake = async (ms: number) => {
  for (let left = ms; left > 0; left -= 1000) {
    await vi.advanceTimersByTimeAsync(Math.min(1000, left));
    await new Promise<void>((r) => realImmediate(r));
  }
};
