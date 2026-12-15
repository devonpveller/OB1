import { vi } from "vitest";

// rw-load-flakes-v9. A test about "what the page does when its periodic read comes round" used to run the page on a FAKE clock and let 30.5 s of fake
// time pass (vi.useFakeTimers({ shouldAdvanceTime: true }) + advanceFake). That clock only moves as fast as the process gets to run (it is ticked by a real
// interval, one 20 ms step per firing, and every wait of Testing Library now runs on it too), so on a starved machine one case hung for the whole
// 600 s limit in 3 runs of 5. holdInterval(ms) takes the other road: the interval armed with exactly `ms` is NOT started, its callback is kept, and the
// test runs it with fire() when it wants the period to have passed. Same callback, same page, no clock; every other timer is the real one.
// Call it BEFORE the page is rendered (the interval is armed when the page mounts). The returned function puts setInterval back.
export const holdInterval = (ms: number) => {
  const real = globalThis.setInterval;
  const held: Array<() => unknown> = [];
  const spy = vi.spyOn(globalThis, "setInterval").mockImplementation(((fn: any, delay?: number, ...rest: any[]) => { if (delay === ms) { held.push(fn); return 0 as any; } return real(fn, delay, ...rest); }) as any);
  const release = () => spy.mockRestore();
  release.fire = async () => { for (const f of [...held]) await f(); };
  release.armed = () => held.length;
  return release;
};
