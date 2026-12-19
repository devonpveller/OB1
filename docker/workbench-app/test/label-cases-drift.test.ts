// rwr-label-drift-gate: the source-label case table has TWO copies because the workbench and the app are separate Docker build contexts:
//   ../workbench/src/contracts/own_thoughts_label_cases.json   (the route's test, own_thoughts_test.ts, and the DB lab)
//   e2e/own_thoughts_label_cases.json                           (the fake's test, test/search-label.test.ts)
// A case added to one copy alone would leave the route or the fake unpinned. Until now only run-own-thoughts-tests.ps1 [7] (a DB lab run
// by hand) compared them. This runs wherever the app's vitest runs in the repo checkout: it fails when the copies differ by one byte.
// Inside the app's image build (whose context holds only the app) the server copy is absent and the check is skipped, visibly, as
// source-drift.test.ts does.
import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const APP_COPY = resolve(__dirname, "../e2e/own_thoughts_label_cases.json");
const SERVER_COPY = resolve(__dirname, "../../workbench/src/contracts/own_thoughts_label_cases.json");
const have = existsSync(SERVER_COPY);

describe("the app's label case table is present", () => {
  it("the app copy exists (the fake's test reads it)", () => expect(existsSync(APP_COPY)).toBe(true));
});

describe.skipIf(!have)("the two copies of the source-label case table are byte-equal (skipped in the app image build: ../../workbench is absent there)", () => {
  it("workbench/src/contracts/own_thoughts_label_cases.json equals workbench-app/e2e/own_thoughts_label_cases.json byte for byte", () => {
    const a = readFileSync(APP_COPY);
    const b = readFileSync(SERVER_COPY);
    expect(a.length, "sizes differ: edit both copies together").toBe(b.length);
    expect(a.equals(b), "the copies differ: edit both copies together").toBe(true);
  });
});
