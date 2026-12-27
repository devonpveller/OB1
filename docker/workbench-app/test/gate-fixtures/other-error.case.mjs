import { it, expect } from "vitest";
it("passes while another unhandled error happens", async () => {
  setTimeout(() => { Promise.reject(new Error("something else broke")); }, 50);
  await new Promise((r) => setTimeout(r, 300));
  expect(1).toBe(1);
});
