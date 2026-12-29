// rw-imports-any-place: every text the add, the many-at-once, the upload and the fetch code of the server can give has a sentence of the app's own.
// The texts are TAKEN FROM THE SERVER'S SOURCE with the TypeScript compiler (not a list kept by hand), so a new one fails here until it has a row
// in SAID (src/screens/imports/imports-words.ts). Skipped where the server's source is not beside the app (the app's own image build).
import { describe, expect, it } from "vitest";
import ts from "typescript";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { CHECKED, GENERIC, KEPT, lineOf, LITTLE, SAID, saidOf, withoutRetry } from "../src/screens/imports/imports-words";

const SRC = resolve(__dirname, "../../workbench/src");
const have = existsSync(resolve(SRC, "intake/pipeline.ts"));
const INTERNAL = /(?<!:\/\/)\b(refiner(y|ies)|held|tethered|tombston\w*|gate|gateway|inlets?|batch(es)?|admission|admitted|RESEARCH_\w+|WORKBENCH_\w+|sha256|bytes|API|job|queue)\b/i;

// where a person's import can get a text from; `only`: the functions of a bigger file that an import goes through
const FILES: { file: string; only?: string[] }[] = [
  { file: "intake/routes.ts" }, { file: "intake/pipeline.ts" }, { file: "intake/repo.ts" }, { file: "intake/research_fetch.ts" },
  { file: "batch/lines.ts" }, { file: "batch/plan.ts" }, { file: "batch/runner.ts" }, { file: "batch/service.ts" }, { file: "batch/repo.ts" }, { file: "batch/target.ts" }, { file: "batch/after_share.ts" }, { file: "util/upload_store.ts" }, { file: "db/outcome.ts" },
  { file: "uploads/sessions.ts" }, { file: "fetch-gate/client.ts" }, { file: "middleware/body_limit.ts" }, { file: "outcome/repo.ts" },
  { file: "documents/refinery.ts", only: ["tetherRefinery", "importDocument", "preparedRefinery", "holdImport", "attachImport", "addFromDocument"] },
  { file: "contracts/repo/ideas.ts", only: ["addHeld", "requireIdea", "attachUserSource"] },
];
// Tables of those files that no import reads: the actions on a finished item (judge it again; share it on an administrator's request) are other
// routes, which this screen does not call.
const OTHER_ACTIONS = ["RESCORE", "OVERRIDE_TEXT"];
const sampleOf = (e: ts.Expression): string => {
  const t = e.getText();
  if (ts.isConditionalExpression(e)) return literal(e.whenTrue) ?? "";
  if (/status$/.test(t) && !/state/.test(t)) return /job/.test(t) ? "failed" : "503";
  if (/state$/.test(t)) return "failed";
  if (/kind$/.test(t)) return "add";
  if (/sha/.test(t)) return "ab12";
  return "7";
};
function literal(e: ts.Expression | undefined): string | null {
  if (!e) return null;
  if (ts.isParenthesizedExpression(e)) return literal(e.expression);
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return e.text;
  if (ts.isTemplateExpression(e)) return e.head.text + e.templateSpans.map((s) => sampleOf(s.expression) + s.literal.text).join("");
  if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.PlusToken) { const a = literal(e.left), b = literal(e.right); return a !== null && b !== null ? a + b : null; }
  if (ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression) && e.expression.name.text === "slice") return literal(e.expression.expression);
  return null;
}
// both branches of a conditional, and each side of `a ?? "b"`
const literals = (e: ts.Expression | undefined): string[] =>
  !e ? [] : ts.isConditionalExpression(e) ? [...literals(e.whenTrue), ...literals(e.whenFalse)]
  : ts.isBinaryExpression(e) && [ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken].includes(e.operatorToken.kind) ? [...literals(e.left), ...literals(e.right)]
  : ((x) => (x === null ? [] : [x]))(literal(e));
const ERRORS = /^(DocError|UploadRefused|BatchRefused|Conflict|NotFound|ActionRefused|GateUnavailable|IntakeError)$/;
const isText = (s: string) => /\s/.test(s) && !/^\s*(SELECT|UPDATE|INSERT|WITH|DELETE|AND|FROM|WHERE)\b|::(text|int|boolean)\b|\bIS NULL\b|^jsonb_|^CASE WHEN\b/.test(s); // a sentence, not SQL

const passed = new Set<string>();
function textsOf(file: string, only?: string[]): string[] {
  const sf = ts.createSourceFile(file, readFileSync(resolve(SRC, file), "utf8"), ts.ScriptTarget.Latest, true);
  const out = new Set<string>();
  const add = (e: ts.Expression | undefined) => { for (const t of literals(e)) if (isText(t)) out.add(t); };
  const inTable = (n: ts.Node) => {
    if (ts.isPropertyAssignment(n)) { if (ts.isObjectLiteralExpression(n.initializer)) n.initializer.properties.forEach(inTable); else if (ts.isArrowFunction(n.initializer) && !ts.isBlock(n.initializer.body)) add(n.initializer.body); else add(n.initializer); }
    if (ts.isMethodDeclaration(n) || ts.isGetAccessor(n)) walk(n);
  };
  const walk = (n: ts.Node): void => {
    if (ts.isNewExpression(n) && ERRORS.test(n.expression.getText())) n.arguments?.forEach(add);
    if (ts.isCallExpression(n) && /(^|\.)(refuse|refused|leftOut|recordLeftOutFile|fail|failJob|finish|end)$/.test(n.expression.getText())) n.arguments.slice(-1).forEach(add); // the reason is the last argument
    if (ts.isPropertyAssignment(n) && /^"?(error|reason|why|refusal)"?$/.test(n.name.getText())) add(n.initializer);
    if (ts.isVariableDeclaration(n) && n.initializer) {
      const name = n.name.getText();
      let v: ts.Expression = n.initializer;
      while (ts.isAsExpression(v) || ts.isSatisfiesExpression(v)) v = v.expression;
      if (OTHER_ACTIONS.includes(name)) { passed.add(name); return; }
      if (/^[A-Z][A-Z0-9_]+$/.test(name)) { if (ts.isObjectLiteralExpression(v)) v.properties.forEach(inTable); else if (ts.isNewExpression(v) && v.arguments?.[0] && ts.isArrayLiteralExpression(v.arguments[0])) v.arguments[0].elements.forEach(add); else add(v); }
      if (/^(why|reason|error|said)$/.test(name)) add(v);
    }
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && /(^|\.)(why|reason|error)$/.test(n.left.getText())) add(n.right);
    ts.forEachChild(n, walk);
  };
  if (!only) walk(sf);
  else {
    const seen = new Set<string>();
    const pick = (n: ts.Node): void => { if (ts.isFunctionDeclaration(n) && n.name && only.includes(n.name.text)) { seen.add(n.name.text); walk(n); } else ts.forEachChild(n, pick); };
    pick(sf);
    if (seen.size !== only.length) throw new Error(`${file}: ${only.filter((o) => !seen.has(o)).join(", ")} is not there any more`);
  }
  return [...out];
}

describe.skipIf(!have)("every text the server can give about an import has a sentence", () => {
  const all = have ? FILES.flatMap(({ file, only }) => textsOf(file, only).map((t) => ({ file, t }))) : [];
  it("the reader finds the texts it must (the known ones of each file), so an empty list cannot pass", () => {
    const has = (t: string) => all.some((x) => x.t.includes(t));
    for (const t of ["the page answered with an error", "error: the site answered with an HTTP error status", "not a web link: a link starts with", "already a source there", "it could not be scored just now", "no such upload", "a refinery or a document, not both",
      "the request is too large", "this job was already retried once", "a file add is a PDF or a saved web page", "no such document", "the document or idea it was to land in", "cannot be retried"]) expect(has(t), t).toBe(true);
    expect(all.length).toBeGreaterThan(90);
  });
  it("each of them is a row of SAID", () => {
    // `${text} (gate HTTP 503)`: the client's two refusals with the status behind them; the texts themselves are in the list, the suffix is tried on each
    const suffix = "7 (gate HTTP 503)";
    expect(all.some((x) => x.t === suffix)).toBe(true);
    for (const x of all.filter((y) => /^fetch gate (unavailable: the search gate did not|refused)/.test(y.t))) expect(saidOf(x.t + suffix.slice(1)), x.t).toEqual(saidOf(x.t));
    // the same two actions' own refusals and audit lines, written where they are used
    const missing = all.filter(({ t }) => t !== suffix && !saidOf(t) && !/your reason|not judged again|re-judging|sharing is not configured|^import override: /.test(t));
    expect(missing.map((x) => x.file + ": " + x.t.slice(0, 170))).toEqual([]);
  });
  it("the tables left out are still there (so the list cannot hide a new one)", () => { expect([...passed].sort()).toEqual([...OTHER_ACTIONS].sort()); });
  it("the reason codes of the check are the server's, and nothing else", () => {
    const m = /DECISION_TEXT = \{([\s\S]*?)\} as const/.exec(readFileSync(resolve(SRC, "batch/file_score.ts"), "utf8"))![1];
    expect([...m.matchAll(/^ {2}([a-z_]+):/gm)].map((x) => x[1]).sort()).toEqual(Object.keys(CHECKED).sort());
  });
});

describe("the sentences themselves", () => {
  const shown = [...SAID.map(([, s]) => s), GENERIC];
  it("no internal word is in any of them, whichever field, with or without Retry", () => {
    for (const s of [...shown, ...shown.map(withoutRetry)]) for (const t of [s.what, s.fix ?? "", s.next]) expect(t).not.toMatch(INTERNAL);
    for (const t of [...Object.values(KEPT), ...Object.values(LITTLE), ...Object.values(CHECKED).flatMap((c) => [c.pill, c.note])]) expect(t).not.toMatch(INTERNAL);
  });
  it("each says what happened and what comes next, from the app's own fields only", () => {
    for (const [, s] of SAID) {
      expect(s.what.length).toBeGreaterThan(10); expect(s.next.length).toBeGreaterThan(10);
      expect(lineOf(s)).toBe(`${s.what} ${(s.fix ?? s.next).replace(/^(Yes|Often)\. /, "")}`); // only the app's own fields: the text it was matched by is in none of them
    }
  });
  it("the one-line form reads on its own, for every row, with and without Retry: whole sentences, no answer to a question nobody asked", () => {
    for (const s of [...shown, ...shown.map(withoutRetry)]) {
      const line = lineOf(s);
      expect(line).not.toMatch(/(^|[.?!] )(Yes|No|Often|Sometimes|Maybe|Perhaps|Probably)\b[.,]/);
      expect(line).toMatch(/^[A-Z].*\.$/);
      expect(line).not.toMatch(/undefined|null| {2}|\.\.|\. [a-z]/);
      expect(line.startsWith(s.what)).toBe(true);
    }
    expect(lineOf(saidOf("the document or idea it was to land in is no longer there, so nothing was added")!)).toMatch(/\. Choose another place/);
  });
  it("without a Retry button nothing speaks of Retry, and nothing is left empty", () => {
    for (const s of shown.map(withoutRetry)) { expect(`${s.what} ${s.fix} ${s.next}`).not.toMatch(/\bRetry\b/); expect(s.next.length).toBeGreaterThan(10); if (s.fix !== null) expect(s.fix.length).toBeGreaterThan(12); }
  });
  it("a site that answers with an error is said to have done so, with the way round it; only our own fault is called one", () => {
    for (const t of ["the page answered with an error", "error: the site answered with an HTTP error status"]) {
      const s = saidOf(t)!;
      expect(s.what).toMatch(/^The site answered with an error/); expect(s.fix).toMatch(/save it as a file, and import that file/);
    }
    const ours = SAID.filter(([, s]) => /fault here|our side|this server could not|this workbench could not/i.test(s.what) && !/not a fault here/.test(s.what)).map(([m]) => String(m));
    for (const t of ours) expect(t).toMatch(/research service|fetch gate|upload store|could not be held|could not be added to the Library/);
    expect(ours.length).toBeGreaterThan(3);
  });
  it("a text that is not in the table, or only starts like one that is, has no row (the screen then says GENERIC, which blames nobody)", () => {
    for (const t of ["", "boom at http://10.0.0.5 token=x", "the page did not answer in time; host=intranet", "no such document.md"]) expect(saidOf(t)).toBeNull();
  });
});
