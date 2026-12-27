import { it, describe, expect } from "vitest";
it("passes", () => { expect(1).toBe(1); });
it.skip("is skipped", () => {});
it.todo("is todo");
describe.skipIf(true)("skipIf suite", () => { it("child of a skipIf suite", () => {}); });
describe.skip("skipped suite", () => { it("child of a skipped suite", () => {}); });
it("skips itself", (ctx) => { ctx.skip(); });
describe("suite with one pass", () => { it("child pass", () => {}); });
