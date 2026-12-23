// Mutation proofs for the Podcasts screen (rwr-podcasts): each mutant changes ONE guard or rule in the shipped source and the
// screen's own tests (test/podcasts*.test.*) must fail. The file is restored after each one, pass or fail.
//   node scripts/podcasts-mutants.mjs            run every mutant
//   node scripts/podcasts-mutants.mjs <name>     run one
// Exit 0 only if EVERY mutant is killed (a test failed) and every file is back as it was.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { judge, baselineProblem, vitestJson, refuseIfNoneSelected, markMutation, clearMutation, restoreHint } from "./mutant-verdict.mjs";

const D = "src/screens/podcasts/podcasts-data.ts", S = "src/screens/podcasts/Podcasts.tsx", C = "src/screens/podcasts/podcasts.css", F = "e2e/podcasts-fake.mjs";
export const MUTANTS = [
  { name: "mine-shows-everything", file: D, from: 'tab === "mine" ? e.mine : e.shared', to: 'tab === "mine" ? true : e.shared' },
  { name: "shared-shows-unshared-of-others", file: D, from: 'tab === "mine" ? e.mine : e.shared', to: 'tab === "mine" ? e.mine : (e.shared || !e.mine)' },
  { name: "search-ignores-the-tab", file: S, from: "inTab(e, tab) && matches(e, q)", to: "matches(e, q)" },
  { name: "being-made-lists-failed", file: D, from: 'r.state === "queued" || r.state === "rendering"', to: 'r.state !== "done"' },
  { name: "failed-lists-everything", file: D, from: 'rs.filter((r) => r.state === "failed")', to: 'rs.filter((r) => r.state !== "done")' },
  { name: "retry-double-tap-allowed", file: S, edits: [["if (retrying !== null) return;", ""], ["disabled={retrying !== null} onClick={() => void tryAgain(r)}", "onClick={() => void tryAgain(r)}"]] },
  { name: "retry-409-uses-the-servers-words", file: D, from: 'message: "That one is not failed any more, so there is nothing to try again." }', to: 'message: String((e.body as any)?.error) }' },
  { name: "retry-other-persons-refusal-differs", file: D, from: 'message: "That is not available any more." };\n    if (e instanceof ApiError && e.status === 409)', to: 'message: "That belongs to someone else." };\n    if (e instanceof ApiError && e.status === 409)' },
  { name: "retry-posts-twice", file: D, from: 'await api("POST", `${BASE}/requests/${enc(id)}/retry`);', to: 'await api("POST", `${BASE}/requests/${enc(id)}/retry`); await api("POST", `${BASE}/requests/${enc(id)}/retry`);' },
  { name: "audio-url-unguarded", file: D, from: "return id && isWorkbenchUrl(u) ? u : null;", to: "return id ? u : null;" },
  { name: "audio-url-not-encoded", file: D, from: "const u = `${BASE}/${enc(id)}/audio`;", to: "const u = `${BASE}/${id}/audio`;" },
  { name: "player-ignores-a-refusal", file: S, from: "onError={() => setErr(true)}", to: "onError={() => {}}" },
  { name: "player-reads-the-audio-into-a-blob", file: S, from: 'src={url} data-testid="audio"', to: 'src={url + "?x=1"} data-testid="audio"' },
  { name: "screen-not-keyed-by-subject", file: S, from: 'key={known + "|" + search}', to: 'key={search}' },
  { name: "screen-ignores-the-address-key", file: S, from: 'key={known + "|" + search}', to: 'key={known}' },
  { name: "make-sends-shared-true", file: D, from: "from: { kind, id } });", to: "from: { kind, id }, shared: true } as any);" },
  { name: "make-document-by-id-not-path", file: D, from: "id: d.path, label", to: "id: d.ref, label" },
  { name: "make-always-kind-run", file: D, from: "from: { kind, id } });", to: 'from: { kind: "run" as Kind, id } });' },
  { name: "make-title-not-trimmed-or-capped", file: D, from: "title: title.trim().slice(0, TITLE_MAX)", to: "title" },
  { name: "make-404-says-whose-it-was", file: D, from: 'message: "That is not available any more. Choose again." }', to: 'message: "That belongs to someone else." }' },
  { name: "make-offers-discussion", file: D, from: '{ key: "report", label: "A report", one: "report", listed: false },', to: '{ key: "report", label: "A report", one: "report", listed: false },{ key: "discussion" as Kind, label: "A discussion", one: "discussion", listed: true },' },
  { name: "report-always-offered", file: S, from: "KINDS.filter((k) => k.listed || from?.kind === k.key)", to: "KINDS" },
  { name: "address-names-anything", file: D, from: "/^(run|idea|report):(.+)$/.exec(v)", to: "/^(run|idea|report|document|topic):(.+)$/.exec(v)" },
  { name: "address-id-not-checked", file: D, from: "return m && UUID.test(m[2]) ?", to: "return m ?" },
  { name: "make-button-ready-without-title", file: S, from: 'title.trim() !== "" && !busy', to: "!busy" },
  { name: "make-button-no-busy-guard", file: S, from: 'title.trim() !== "" && !busy', to: 'title.trim() !== ""' },
  { name: "dialog-offers-sharing", file: S, from: "Nothing here shares it.</p>", to: 'Nothing here shares it.</p><button type="button">Share it now</button>' },
  { name: "dialog-private-note-removed", file: S, from: "The episode starts private to you. Nothing here shares it.", to: "Episode." },
  { name: "page-title-names-an-episode", file: S, from: "return (\n    <div className=\"screen podcasts\" data-testid=\"podcasts\">\n      <div className=\"pc-head\">", to: "document.title = episodes[0]?.title ?? 'x';\n  return (\n    <div className=\"screen podcasts\" data-testid=\"podcasts\">\n      <div className=\"pc-head\">" },
  { name: "screen-writes-the-search-to-storage", file: S, from: "onChange={(e) => setQ(e.target.value)}", to: "onChange={(e) => { setQ(e.target.value); window.localStorage.setItem('pc-q', e.target.value); }}" },
  { name: "screen-puts-the-title-in-the-address", file: S, from: "onPlay={() => setPlaying(e.id)}", to: "onPlay={() => { setPlaying(e.id); window.history.replaceState({}, '', '/podcasts?play=' + e.title); }}" },
  { name: "failed-read-shows-an-empty-list", file: S, from: "() => { if (live.current) setS((x) => (x.state === \"ok\" ? x : { state: \"failed\" })); },", to: "() => { if (live.current) setS((x) => (x.state === \"ok\" ? x : { state: \"ok\", data: [] as any })); }," },
  { name: "not-json-read-is-an-empty-list", file: D, from: 'if (!Array.isArray(v)) throw new Error("unexpected answer: no " + key);', to: "if (!Array.isArray(v)) return [];" },
  { name: "no-poll-while-making", file: S, from: "if (busyCount === 0) return;", to: "return;" },
  { name: "unknown-subject-still-reads", file: S, from: "if (!known) {", to: "if (false) {" },
  { name: "request-state-defaults-to-done", file: D, from: 'STATES.includes(r?.state) ? r.state : "queued"', to: 'STATES.includes(r?.state) ? r.state : "done"' },
  { name: "css-bare-rule", file: C, from: ".podcasts { min-width: 0; }", to: ".podcasts { min-width: 0; }\n.pc-row { gap: 1px; }" },
  { name: "css-row-does-not-wrap", file: C, from: ".podcasts .pc-row { display: flex; flex-wrap: wrap;", to: ".podcasts .pc-row { display: flex;" },
  { name: "css-player-can-overflow", file: C, from: ".podcasts .pc-player audio { width: 100%; max-width: 100%;", to: ".podcasts .pc-player audio { width: 480px;" },
  // the fake is held to the server's source: a drift in a rule the screen relies on is caught by test/podcasts-drift.test.ts
  { name: "fake-lets-others-hear-unshared", file: F, from: "(e.owner_sub === sub || e.shared)) return err(404, NO_SUCH_EPISODE);", to: "false) return err(404, NO_SUCH_EPISODE);" },
  { name: "fake-retry-moves-any-state", file: F, from: 'if (r.state !== "failed") return', to: 'if (false) return' },
];

const only = process.argv[2];
const run = () => vitestJson(["test/podcasts.test.tsx", "test/podcasts-css-scope.test.ts", "test/podcasts-drift.test.ts"], process.cwd());  // vitest's json report, judged by mutant-verdict.mjs (run to the end, not bailing at the first failure: the test count must equal the baseline's)
if (process.argv[1] && process.argv[1].endsWith("podcasts-mutants.mjs")) {
  refuseIfNoneSelected(MUTANTS.filter((x) => !only || x.name === only).length, "podcasts-mutants.mjs");
  const base = run();
  const problem = baselineProblem(base.exit, base.timedOut, base.report);
  if (problem) { console.log(`REFUSED: ${problem}; stop`); console.log(base.text.slice(-2000)); console.log(restoreHint("podcasts-mutants.mjs")); process.exit(2); }
  clearMutation("podcasts-mutants.mjs");
  const baselineRan = base.report.ran; const baselineInc = base.report.incomplete;
  console.log(`baseline: green, ${baselineRan} test(s) ran`);
  let survived = 0;
  for (const m of MUTANTS.filter((x) => !only || x.name === only)) {
    const orig = readFileSync(m.file, "utf8");
    let text = orig.split(String.fromCharCode(13, 10)).join(String.fromCharCode(10));
    const edits = m.edits ?? [[m.from, m.to]];
    if (edits.some(([f]) => typeof f !== "string" || !text.includes(f))) { console.log(`NOT APPLIED ${m.name}: its target text is not in ${m.file}`); survived++; continue; }
    try {
      for (const [f, t] of edits) text = text.replace(f, () => t);
      markMutation("podcasts-mutants.mjs", resolve(m.file));
      writeFileSync(m.file, text);
      const r = run();
      // rw-mutant-runner-align: killed = a non-zero exit AND a named failing test; a crash or a timeout (no failing test) is a MUTANT ERROR, never a kill
      const verdict = judge(r.exit, r.timedOut, r.report, baselineRan, "", baselineInc);
      const killed = verdict === "killed";
      if (verdict === "error") { console.log(`MUTANT ERROR ${m.name}: the run broke, a suite did not load or a test did not finish, or the test count differs from the baseline (exit ${r.exit}, ${r.report ? JSON.stringify({ ran: r.report.ran, failed: r.report.failed.length, incomplete: r.report.incomplete }) : "no report"}); not a kill`); survived++; continue; }
      const by = killed ? r.report.failed.slice(0, 2).join(" | ") : "";
      console.log(`${killed ? "KILLED  " : "SURVIVED"} ${m.name}${killed ? "  (" + by + ")" : ""}`);
      if (!killed) survived++;
    } finally { writeFileSync(m.file, orig); clearMutation("podcasts-mutants.mjs"); }
  }
  console.log(survived ? `${survived} mutant(s) survived or did not apply` : "all mutants killed");
  process.exit(survived ? 1 : 0);
}
