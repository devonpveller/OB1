// rwr-settings-subject: the expected-subject check lives in three places that must agree: the server (workbench/src/settings/routes.ts), the
// fake both the vitest suite and the e2e stub drive (e2e/appearance-fake.mjs), and the app's door (src/lib/api.ts). This reads the server's own
// source and pins the header name, the refusal status and body, and the decoding rule. In the app's image build (whose context holds only the
// app) the server file is absent and the server cases are skipped; the fake-vs-app cases always run.
import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { EXPECT_SUBJECT_HEADER as FAKE_HEADER, SUBJECT_CHANGED, SUBJECT_CHANGED_STATUS as FAKE_STATUS, expectedSubject, createFake } from "../e2e/appearance-fake.mjs";
import { EXPECT_SUBJECT_HEADER, SUBJECT_CHANGED_CODE, SUBJECT_CHANGED_STATUS } from "../src/lib/api";

const ROUTES = resolve(__dirname, "../../workbench/src/settings/routes.ts");
const have = existsSync(ROUTES);
const src = () => readFileSync(ROUTES, "utf8");

describe("the app's door and the fake agree", () => {
  it("one header name, one status, one code", () => {
    expect(FAKE_HEADER).toBe(EXPECT_SUBJECT_HEADER);
    expect(FAKE_STATUS).toBe(SUBJECT_CHANGED_STATUS);
    expect(SUBJECT_CHANGED.code).toBe(SUBJECT_CHANGED_CODE);
  });
  it("the fake refuses before anything is read or written, and its refusal names nobody", () => {
    const f = createFake();
    f.plant("u-bob", "ui.theme", "light");
    const r = f.handle({ method: "PUT", url: "/workbench/settings/ui.theme", sub: "u-bob", body: { value: "dark", version: 1 }, expect: "u-alice" })!;
    expect([r.status, r.body]).toEqual([412, SUBJECT_CHANGED]);
    expect(f.store.get("u-bob|ui.theme")?.value).toBe("light");
    expect(JSON.stringify(r.body)).not.toMatch(/u-alice|u-bob/);
    expect(f.handle({ method: "GET", url: "/workbench/settings", sub: "u-bob", expect: "u-bob" })!.status).toBe(200);
    expect(f.handle({ method: "GET", url: "/workbench/settings", sub: "u-bob" })!.status).toBe(200);
    expect(f.handle({ method: "GET", url: "/workbench/settings", sub: "u-bob", expect: "%E0%A4%A" })!.status).toBe(400);
  });
});

describe.skipIf(!have)("the fake matches the server's routes.ts", () => {
  it("the header, the status and the refusal body are the server's, byte for byte", () => {
    const s = src();
    expect(s).toContain(`export const EXPECT_SUBJECT_HEADER = ${JSON.stringify(FAKE_HEADER)};`);
    expect(s).toContain(`export const SUBJECT_CHANGED_STATUS = ${FAKE_STATUS};`);
    expect(s).toContain(`export const SUBJECT_CHANGED = { error: ${JSON.stringify(SUBJECT_CHANGED.error)}, code: ${JSON.stringify(SUBJECT_CHANGED.code)} } as const;`);
  });
  it("the decoding rule is the server's (expectedSubject, line for line)", () => {
    const body = (text: string) => {
      const m = text.match(/export function expectedSubject\([^)]*\)[^{]*\{([\s\S]*?)\n\}/);
      return m ? m[1].split("\n").map((l) => l.trim()).filter(Boolean).map((l) => l.replace(/: [A-Za-z]+(\s*[;=])/g, "$1")) : null;
    };
    const server = body(src());
    const fake = body(readFileSync(resolve(__dirname, "../e2e/appearance-fake.mjs"), "latin1"));
    expect(server).not.toBeNull();
    expect(fake).toEqual(server!.map((l) => l.replace("let v: string;", "let v;")));
  });
  it("the check is router-wide and runs before every handler (registered right after the no-store middleware)", () => {
    const s = src();
    const noStore = s.indexOf('c.header("cache-control", "no-store");');
    const check = s.indexOf("const raw = c.req.header(EXPECT_SUBJECT_HEADER);");
    const firstRoute = s.search(/\n {2}r\.(get|put|delete)\(/);
    expect(noStore).toBeGreaterThan(0);
    expect(check).toBeGreaterThan(noStore);
    expect(check).toBeLessThan(firstRoute);
  });
  it("the fake's decoding agrees with a sample of values", () => {
    for (const [raw, sub, want] of [["u-alice", "u-alice", "same"], ["u-alice", "u-bob", "other"], ["", "x", "bad"], ["%ZZ", "x", "bad"], ["a%0Ab", "a\nb", "bad"], [encodeURIComponent("ak:ü"), "ak:ü", "same"]] as const) {
      expect(expectedSubject(raw, sub)).toBe(want);
    }
  });
});
