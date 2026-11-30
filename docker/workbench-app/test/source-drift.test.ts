// The fake's copy of the server's reader derivations (e2e/source-logic.mjs) must not drift from the real files: this runs both on the
// same texts and claims and compares. It runs in the repo checkout, where the server source is beside the app; inside the app's image
// build (whose context holds only the app) the server files are absent and the cases are skipped.
import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";
import { chunkText, placeClaim, sectionsFor } from "../e2e/source-logic.mjs";
import { TEXT_1, TEXT_2, TEXT_PRIVATE } from "../e2e/library-fake.mjs";

const SERVER = resolve(__dirname, "../../workbench/src");
const REAL_CHUNK = resolve(SERVER, "util/chunk.ts");
const REAL_READER = resolve(SERVER, "contracts/logic/source_reader.ts");
const have = existsSync(REAL_CHUNK) && existsSync(REAL_READER);
// the real file, compiled in place (both are import-free): what the server runs, not a copy
function load(path: string): Record<string, any> {
  const js = ts.transpileModule(readFileSync(path, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const mod = { exports: {} as Record<string, any> };
  new Function("exports", "module", js)(mod.exports, mod);
  return mod.exports;
}

const TEXTS = [TEXT_1, TEXT_2, TEXT_PRIVATE, "", "no headings at all, just one paragraph.", "# Title\n\n```\n# not a heading\n```\n\n## Real\n\nBody text here.",
  "A".repeat(2600) + "\n\n## After a hard slice\n\nwords after.", "Para one.\n\nPara two with a longer line.\r\nline two.\n\n### Deep\n\nEnd."];
const CLAIMS = ["The flange needs 12 Nm of torque at assembly.", "A wet gasket creeps under heat, loses its seal, and a dry gasket seats", "Titanium bolts never fatigue in service",
  "Stage 4 alone allows a retorque after twenty hours.", "two words", "Body text here.", "words after"];

describe.skipIf(!have)("the fake derives what the server derives", () => {
  it("chunkText, sectionsFor and placeClaim agree with the real files on the same inputs", () => {
    const real = load(REAL_CHUNK);
    const reader = load(REAL_READER);
    for (const t of TEXTS) {
      expect(chunkText(t), JSON.stringify(t.slice(0, 40))).toEqual(real.chunkText(t));
      const rows = real.chunkText(t).map((content: string, idx: number) => ({ idx, content }));
      expect(sectionsFor(t, rows)).toEqual(reader.sectionsFor(t, rows));
      for (const c of CLAIMS) expect(placeClaim(c, rows), c).toEqual(reader.placeClaim(c, rows));
    }
  });
  it("the real route's own limits and the page agree: the queue's section and quote caps", () => {
    const schema = readFileSync(resolve(SERVER, "contracts/schemas/pending_refs.ts"), "utf8");
    expect(schema).toMatch(/SECTION = z\.string\(\)\.refine\(CODEPOINTS\(200\)/);
    expect(schema).toMatch(/QUOTE = z\.string\(\)\.refine\(CODEPOINTS\(4000\)/);
  });
});
