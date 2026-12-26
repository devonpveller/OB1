import { waitFor } from "@testing-library/react";
import { it, expect, vi, afterEach } from "vitest";
afterEach(() => vi.useRealTimers());
// the two ways a test's fake timers met the late-effects mode and the wrapper (both hung: the removals tests under LATE_EFFECTS)
it("a test that fakes setTimeout still gets its setImmediate turns", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await new Promise<void>((r) => setImmediate(r));
}, 5000);
it("a wait that succeeds while setImmediate is faked still returns", async () => {
  vi.useFakeTimers({ toFake: ["setImmediate"] });
  await waitFor(() => expect(1).toBe(1));
}, 5000);
