import { waitFor } from "@testing-library/react";
import { it, expect } from "vitest";
it("a wait with its own { timeout } still gives up at it, and throws its own message", async () => {
  const t0 = Date.now();
  await expect(waitFor(() => expect(1).toBe(2), { timeout: 150 })).rejects.toThrow(/expected 1 to be 2/);
  expect(Date.now() - t0).toBeLessThan(1500);
});
