import { it, expect } from "vitest";
// the error vitest raises in a worker whose call to the main process takes more than 60 s, raised here at once (same name and message as the real one)
it("passes while the tolerated error happens", async () => {
  setTimeout(() => { Promise.reject(new Error('[vitest-worker]: Timeout calling "onTaskUpdate"')); }, 50);
  await new Promise((r) => setTimeout(r, 300));
  expect(1).toBe(1);
});
