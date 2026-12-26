import { it } from "vitest";
// a worker that goes away before it has reported this file
it("kills its own worker", () => { process.exit(0); });
