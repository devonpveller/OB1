// rw-app-gate-under-load: a small REAL vitest project for test/gate-wrapper.test.ts (the wrapper runs it with this folder as its working directory).
import { defineConfig } from "vitest/config";
export default defineConfig({ test: { include: ["*.case.mjs"], maxWorkers: 2, testTimeout: 20000 } });
