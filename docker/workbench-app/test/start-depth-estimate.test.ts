// rwr-deep-estimate: the usual-time words on Start research never promise more than the depth's own wall (the server's
// depth presets stop a run there). Text only; the cap values are not changed.
import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { DEPTHS, WALL_MINUTES, ADMIN_LIMIT, limitsText } from "../src/screens/research-start/start-data";

// The server's walls in minutes (integrations/research-service/depth.ts: 300_000, 600_000, 900_000 ms).
const SERVER_WALL_MIN = { quick: 5, standard: 10, deep: 15 } as const;

// The upper end of the usual-time words: "usually 10 to 15 minutes" -> 15, "usually about 5 minutes" -> 5.
export function usualUpper(estimate: string): number {
  const m = /usually (?:about )?(\d+)(?: to (\d+))? minutes/.exec(estimate);
  if (!m) throw new Error(`no usual-time words in: ${estimate}`);
  return Number(m[2] ?? m[1]);
}

describe("the usual-time words against each depth's wall", () => {
  for (const d of DEPTHS) {
    it(`${d.id}: the upper end of the usual time is not above its ${SERVER_WALL_MIN[d.id]}-minute wall`, () => {
      expect(usualUpper(d.estimate)).toBeLessThanOrEqual(SERVER_WALL_MIN[d.id]);
    });
  }
});

describe("the cap has one home, and the words that name the cap did not move", () => {
  it("WALL_MINUTES is the server's table", () => {
    expect(WALL_MINUTES).toEqual(SERVER_WALL_MIN);
  });
  // e2e/ is not in the image build context (.dockerignore): the stub's walls are checked on the host run only.
  it.skipIf(!existsSync("e2e/start.stub.mjs"))("the e2e stub serves the same walls", () => {
    const stub = readFileSync("e2e/start.stub.mjs", "utf8");
    for (const [k, v] of Object.entries(SERVER_WALL_MIN)) expect(stub).toContain(`${k}: { name: "${k}", rounds`), expect(stub).toMatch(new RegExp(String.raw`${k}: \{[^}]*wall_ms: ${v * 60000}\b`));
  });
  // Present in the OB1 checkout only (the image's build context is this app's directory): then it is the real depth.ts.
  const depthTs = "../../integrations/research-service/depth.ts";
  it.skipIf(!existsSync(depthTs))("WALL_MINUTES equals integrations/research-service/depth.ts", () => {
    const src = readFileSync(depthTs, "utf8");
    for (const [k, v] of Object.entries(WALL_MINUTES)) expect(src).toMatch(new RegExp(String.raw`${k}: \{[^}]*wall_ms: ${v * 60}_000\b`));
  });
  it("Deep says usually 10 to 15 minutes, every estimate keeps its admin-limit words, and the stops-after line is unchanged", () => {
    const e = Object.fromEntries(DEPTHS.map((d) => [d.id, d.estimate]));
    expect(e.deep).toBe("Deep: usually 10 to 15 minutes, at most the admin limit (1 to 30 minutes). It follows up what is missing.");
    expect(e.standard).toBe("Standard: usually 5 to 10 minutes. It never runs past the admin limit (1 to 30 minutes). You can steer it while it runs.");
    expect(e.quick).toBe("Quick: usually about 5 minutes. A run never takes longer than the admin limit (1 to 30 minutes).");
    expect(ADMIN_LIMIT).toBe("(1 to 30 minutes)");
    expect(limitsText({ name: "deep", rounds: 3, max_fetch: 80, wall_ms: 900000 } as never)).toBe("Up to 3 rounds of searching, up to 80 pages read, and it stops after 15 minutes.");
  });
});
