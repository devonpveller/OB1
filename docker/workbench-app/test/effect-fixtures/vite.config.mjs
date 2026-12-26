// rw-app-gate-under-load: a small REAL React + Testing Library project for test/effect-flush.test.ts. It uses the item's two setup files, like the app's own suite.
import { defineConfig } from "vitest/config";
export default defineConfig({
  esbuild: { jsx: "automatic" },
  test: { environment: "happy-dom", globals: true, include: ["*.case.tsx"], maxWorkers: 1, testTimeout: 20000, setupFiles: ["../setup-late-effects.ts", "../setup-load-tolerance.ts"] },
});
