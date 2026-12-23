// rwr-attention-emitters mutants M-E1..M-E10: each applies ONE change to the product source, runs the tests that must catch it, and
// restores the file. A mutant is KILLED when the run fails. Run from docker/workbench-app:  node scripts/attention-mutants.mjs [E1 E5 ...]
// The app mutants run vitest (test/attention-emitters.test.tsx, test/attention.test.tsx); E5 and E6 run the workbench's Deno tests
// (needs `deno` on PATH; never touches a database).
import { readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { judge, baselineProblem, runTool, refuseIfNoneSelected, markMutation, clearMutation, restoreHint } from "./mutant-verdict.mjs";
import { resolve } from "node:path";

const APP = resolve(import.meta.dirname, "..");
const WB = resolve(APP, "..", "workbench");
const VITEST = ["npx", "vitest", "run", "test/attention-emitters.test.tsx", "test/attention.test.tsx"];
const DENO = (...files) => ["deno", "test", "--allow-env", "--allow-read", "--allow-write", ...files];

const M = [
  { id: "E1", what: "track() slugs titles again (toSlug restored inside track)", cwd: APP, file: "src/lib/attention.ts", run: VITEST,
    from: 'if (typeof topic !== "string" || !SLUG.test(topic) || untracked.has(topic)) return false;',
    to: 'topic = toSlug(String(topic)) as string; if (!topic || untracked.has(topic)) return false;' },
  { id: "E2", what: "the subject-change reset removed (switch, list and queue kept across a person switch)", cwd: APP, file: "src/lib/attention.ts", run: VITEST,
    from: "  subject = sub;\n  on = false;\n  known = false;\n  untracked.clear();\n  queue = [];\n  clearTimer();", to: "  subject = sub;" },
  { id: "E3", what: "readAttention / setAttention drop s.untracked again (R3)", cwd: APP, file: "src/lib/attention.ts", run: VITEST, all: true,
    from: 'setTracking(s.state === "on", s.untracked, true)', to: 'setTracking(s.state === "on")' },
  { id: "E4", what: "the don't-track topic put back in the URL path (R2)", cwd: APP, file: "src/lib/attention.ts", run: VITEST,
    from: 'await api("PUT", "/workbench/contract/attention/untracked", { topic });', to: 'await api("PUT", "/workbench/contract/attention/untracked/" + encodeURIComponent(topic));' },
  { id: "E5", what: "contract/attention readmitted in userTokenRoute (R4)", cwd: WB, file: "src/middleware/identity.ts", run: DENO("src/identity/attention_user_token_test.ts"),
    from: "  if (NO_USER_TOKEN.test(path)) return false;\n", to: "" , also: { from: 'if (who.kind === "service" && NO_USER_TOKEN.test(path)) {', to: 'if (false) {' } },
  { id: "E6", what: "A11 narrowed back to workbench/src (a reader planted in another OB1 service goes unseen)", cwd: WB, file: "src/contracts/attention_scan.ts", run: DENO("src/contracts/attention_test.ts"),
    from: "if (!SKIP_DIR.has(e.name)) await walk(u, rel + e.name + \"/\");", to: "if (!SKIP_DIR.has(e.name) && (rel === \"\" ? e.name === \"docker\" : rel !== \"docker/\" || e.name === \"workbench\")) await walk(u, rel + e.name + \"/\");" },
  { id: "E7", what: "a screen emits before the switch is on (the gate bypassed: the emitter is always on)", cwd: APP, file: "src/lib/attention.ts", run: VITEST,
    from: "  on = isOn;\n  known = true;\n  if (replace)", to: "  on = true;\n  known = true;\n  if (replace)" },
  { id: "E8", what: "a call site passes a document title as the topic", cwd: APP, file: "src/screens/documents/DocumentScreen.tsx", run: VITEST,
    from: 'topicId("doc", docRef)', to: 'topicId("doc", view.state === "open" ? view.title : docRef)' },
  { id: "E9", what: "minutes counted while the tab is hidden", cwd: APP, file: "src/lib/use-attention.ts", run: VITEST,
    from: 'if (typeof document !== "undefined" && document.visibilityState !== "visible") return;', to: "" },
  { id: "E10", what: "the emitter persists the last topic to localStorage", cwd: APP, file: "src/lib/attention.ts", run: VITEST,
    from: "    queue.push({ topic, kind, count: n, sub: subject });", to: '    try { window.localStorage.setItem("attention.last", topic); } catch { /* none */ }\n    queue.push({ topic, kind, count: n, sub: subject });' },
  { id: "E11", what: "F2: the late-read guard removed (a read that returns after a person switch is applied to the new person)", cwd: APP, file: "src/lib/attention.ts", run: VITEST, all: true,
    from: "if (mine === subject) setTracking(", to: "if (true) setTracking(" },
  { id: "E12", what: "F2: setTracking(false) no longer empties the held queue", cwd: APP, file: "src/lib/attention.ts", run: VITEST,
    from: "if (!on) { queue = []; clearTimer(); }", to: "if (!on) { clearTimer(); }" },
  { id: "E13", what: "F2: the server's list merged instead of replacing the emitter's on read", cwd: APP, file: "src/lib/attention.ts", run: VITEST, all: true,
    from: "s.untracked, true)", to: "s.untracked, false)" },
];

const want = process.argv.slice(2).map((x) => x.replace(/^M?-?/, ""));
let survived = 0;
// the structured run of one row's command: vitest (json report) or deno (junit report); the UNMUTATED tree runs first, once per command
const structured = (m) => (m.run[0] === "deno" ? runTool("deno", m.run.slice(2), m.cwd, 600000) : runTool("vitest", m.run.slice(3), m.cwd, 600000));
const baselines = new Map();
refuseIfNoneSelected(M.filter((x) => !want.length || want.includes(x.id)).length, "attention-mutants.mjs");
for (const m of M) {
  if (want.length && !want.includes(m.id)) continue;
  const path = resolve(m.cwd, m.file);
  const orig = readFileSync(path, "utf8");
  const crlf = orig.includes("\r\n");
  const norm = (x) => (crlf ? x.replace(/\r?\n/g, "\r\n") : x);
  if (!orig.includes(norm(m.from))) { console.log(`M-${m.id}: PATTERN NOT FOUND (the mutant did not apply)`); survived++; continue; }
  let mutated = m.all ? orig.split(norm(m.from)).join(norm(m.to)) : orig.replace(norm(m.from), () => norm(m.to));
  if (m.also) mutated = mutated.replace(norm(m.also.from), () => norm(m.also.to));
  const key = m.cwd + "|" + m.run.join(" ");
  if (!baselines.has(key)) {
    const b = structured(m);
    baselines.set(key, { problem: baselineProblem(b.exit, b.timedOut, b.report), ran: b.report?.ran, inc: b.report?.incomplete ?? 0, text: b.text });
  }
  const base = baselines.get(key);
  if (base.problem) { console.log(`M-${m.id}: REFUSED - ${base.problem}; nothing can be judged`); console.log(base.text.slice(-1500)); console.log(restoreHint("attention-mutants.mjs")); survived++; continue; }
  clearMutation("attention-mutants.mjs");
  markMutation("attention-mutants.mjs", path);
  writeFileSync(path, mutated);
  let r;
  try {
    r = structured(m);
  } finally {
    writeFileSync(path, orig);
    clearMutation("attention-mutants.mjs");
  }
  // rw-mutant-runner-align: judged from the tool's structured report: a test ran and failed, as many tests ran as on the baseline
  const verdict = judge(r.exit, r.timedOut, r.report, base.ran, "", base.inc);
  const killed = verdict === "killed";
  const red = (r.report?.failed ?? []).slice(0, 3).map((l) => l.slice(0, 140));
  if (verdict === "error") { console.log(`M-${m.id}: MUTANT ERROR - the run broke, a suite did not load or a test did not finish, or the test count differs from the baseline (exit ${r.exit}); not a kill`); survived++; continue; }
  if (!killed) survived++;
  console.log(`M-${m.id}: ${killed ? "KILLED" : "SURVIVED"} - ${m.what}${killed ? "\n    red: " + red.join(" | ") : ""}`);
}
console.log(survived ? `${survived} mutant(s) not killed` : "all mutants killed");
process.exit(survived ? 1 : 0);
