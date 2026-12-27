// The workbench app (rwr-app-scaffold): a Vite + React 19 app served at the ROOT by serve.mjs
// (not under a prefix: the app's own routes are /documents/x, /research, ...). Built in the image's
// build stage from package-lock.json (`npm ci`).
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";
import { availableParallelism } from "node:os";
import { workerLimit } from "./test/worker-limit";

// rwr-picker: the picker's dev-only test harness page is a second HTML entry, built ONLY with PICKER_HARNESS=1
// (the lab image); the production build is the one index.html.
const harness = process.env.PICKER_HARNESS === "1";
// rwr-flag-buttons: the same for /flag-harness.html (Flagged by you's read and link builder, which Cleanup will use), built ONLY with FLAG_HARNESS=1
const flagHarness = process.env.FLAG_HARNESS === "1";
const entries: Record<string, string> = {
  ...(harness ? { "picker-harness": resolve(__dirname, "picker-harness.html") } : {}),
  ...(flagHarness ? { "flag-harness": resolve(__dirname, "flag-harness.html") } : {}),
};

// rw-app-gate-under-load: an UPPER LIMIT for the test workers, set per host (the image build passes --build-arg TEST_MAX_WORKERS=<n>; the Dockerfile's default
// is 6, for a 14-processor host that other work shares). It can only LOWER vitest's own default (every processor but one): on a small host it changes nothing
// (test/worker-limit.ts, tested). Unset or not a whole number of 1 or more: vitest's own default. It changes how many files run side by side, never what a test waits for.
const maxWorkers = workerLimit(process.env.TEST_MAX_WORKERS, availableParallelism());

export default defineConfig({
  base: "/",
  plugins: [react()],
  build: {
    outDir: "dist", sourcemap: false, modulePreload: { polyfill: false },
    ...(Object.keys(entries).length ? { rollupOptions: { input: { index: resolve(__dirname, "index.html"), ...entries } } } : {}),
  },
  test: {
    environment: "happy-dom",
    globals: true,
    include: ["test/**/*.test.{ts,tsx}"],
    // the structural scans (test/picker-single.test.ts) read the whole of src/ for every case; with the editor in src/ and the
    // image build running the suites in parallel a case can pass 5 s, so the limit is 20 s (a hang still fails)
    // rw-gate-load-flakes: and 600 s under a starved CPU (measured at --cpus 0.5: single cases took 20-30 s); a real hang still fails
    testTimeout: 600000,
    // the same bound for hooks (afterEach cleanup of a large page took >10 s under a CPU cap: 'Hook timed out in 10000ms'); and for the runner's teardown
    hookTimeout: 600000,
    teardownTimeout: 600000,
    // awaited conditions (waitFor/findBy*) get a generous bound instead of Testing Library's 1 s; see the file
    setupFiles: ["test/setup-late-effects.ts", "test/setup-load-tolerance.ts"],
    ...(maxWorkers ? { maxWorkers } : {}),
  },
});
