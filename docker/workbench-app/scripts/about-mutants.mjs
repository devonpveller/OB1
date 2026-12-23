// Mutation proofs for the shared About dialog (rwr-pod-about): each mutant removes or flips ONE condition in the shipped source (or in the fake the
// tests and the lab share) and the dialog's own tests (test/about*.test.*) must fail. The file is restored after each one, pass or fail.
//   node scripts/about-mutants.mjs            run every mutant
//   node scripts/about-mutants.mjs <name>     run one
// Exit 0 only if EVERY mutant is killed (a test failed) and every file is back as it was.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { judge, baselineProblem, vitestJson, refuseIfNoneSelected, markMutation, clearMutation, restoreHint } from "./mutant-verdict.mjs";

const S = "src/components/about/PodAbout.tsx", D = "src/components/about/about-data.ts", C = "src/components/about/about.css", F = "e2e/podcasts-fake.mjs", P = "src/screens/podcasts/Podcasts.tsx", E = "src/screens/document-editor/DocEditor.tsx";
export const MUTANTS = [
  // the ordered reader
  { name: "reader-keeps-an-older-answer", file: S, from: "if (my === seq.current && epoch === stateEpoch()) setS({ state: \"ok\", data });", to: "if (epoch === stateEpoch()) setS({ state: \"ok\", data });" },
  { name: "reader-keeps-an-answer-for-another-person", file: S, from: "if (my === seq.current && epoch === stateEpoch()) setS({ state: \"ok\", data });", to: "if (my === seq.current) setS({ state: \"ok\", data });" },
  { name: "reader-never-bumps", file: S, edits: [["const my = ++seq.current;", "const my = seq.current;"], ["return () => { seq.current++; };", "return () => {};"]] },
  { name: "reader-keeps-an-older-failure", file: S, from: "(e) => { if (my === seq.current && epoch === stateEpoch()) setS({ state: \"failed\"", to: "(e) => { if (epoch === stateEpoch()) setS({ state: \"failed\"" },
  { name: "reader-drops-nothing-on-a-new-key", equivalent: true, file: S, from: "const my = ++seq.current;", to: "const my = seq.current;" },
  { name: "scope-change-does-not-re-read", file: S, from: "const askedKey = (a: Asked) => a.scope + \"|\" +", to: "const askedKey = (a: Asked) => \"\" + \"|\" +" },
  { name: "make-ready-while-a-read-is-pending", file: S, from: "const canMake = !!pv && !pending && !!team", to: "const canMake = !!pv && !!team" },
  { name: "pending-is-never-seen", file: S, from: "const pending = pv !== null && askedKey(pv.asked) !== key;", to: "const pending = false;" },
  { name: "make-ready-while-busy", file: S, from: "const ready = canMake && !busy;", to: "const ready = canMake;" },
  { name: "make-ready-without-a-team", file: S, from: "const canMake = !!pv && !pending && !!team && ", to: "const canMake = !!pv && !pending && " },
  // the person
  { name: "no-who-check-before-the-write", file: S, from: "if (who === \"other\") { onClose(); return; }", to: "" },
  { name: "unknown-who-still-sends", file: S, from: "if (who === \"unknown\") { setBusy(false); setFail({ unconfirmed: true }); return; }", to: "" },
  { name: "epoch-not-rechecked-after-the-who-check", file: S, from: "if (!live.current || epoch !== stateEpoch()) return; // a different person is on the page: nothing is sent, nothing is said", to: "if (!live.current) return;" },
  { name: "epoch-not-rechecked-after-the-write", file: S, from: `const out = await makePodcast(body);
      if (!live.current || epoch !== stateEpoch()) return;`, to: `const out = await makePodcast(body);
      if (!live.current) return;` },
  { name: "dialog-stays-for-the-next-person", file: S, from: "if (stateEpoch() !== epoch0.current) closeRef.current();", to: "if (false) { live.current = false; closeRef.current(); }" },
  { name: "toast-names-the-thing", file: S, from: "toast({ message: \"Podcast requested. It appears under Podcasts › In progress.\" });", to: "toast({ message: `Podcast about ${label} requested. It appears under Podcasts › In progress.` });" },
  // the tick list and the request
  { name: "tick-always-adds", file: S, from: "if (has) keys.delete(keyOf(i)); else keys.add(keyOf(i));", to: "keys.add(keyOf(i));" },
  { name: "tick-keeps-the-old-scope", file: S, from: "    setTicks(next);\n    setScope(\"chosen\");", to: "    setTicks(next);" },
  { name: "chosen-from-everything-starts-empty", file: S, from: "const start = s === \"chosen\" && scope === \"all\" && pv && pv.asked.scope === \"all\" ? chosenFrom(pv.items, includedKeys(pv)) : [];", to: "const start: Chosen[] = [];" },
  { name: "ids-sent-when-the-scope-is-not-chosen", file: D, from: "if (a.scope === \"chosen\") o.chosen =", to: "if (a.chosen.length) o.chosen =" },
  { name: "passage-sent-with-every-scope", file: D, from: "if (needsPassage(a.scope) && a.passage !== null) o.passage = a.passage;", to: "if (a.passage !== null) o.passage = a.passage;" },
  { name: "request-sends-an-id-the-preview-did-not-list", file: D, from: "const asked: Asked = { ...p.asked, chosen: p.asked.chosen.filter((c) => listed.has(keyOf(c))) };", to: "const asked: Asked = { ...p.asked };" },
  { name: "request-always-sends-a-focus", file: D, from: "if (f) options.focus = f;", to: "options.focus = f;" },
  { name: "request-drops-the-length", file: D, from: "if (minutes !== null) options.length_minutes = minutes;", to: "" },
  { name: "title-not-capped", file: D, from: "title: title.trim().slice(0, TITLE_MAX) || \"A new episode\"", to: "title: title.trim() || \"A new episode\"" },
  { name: "preview-answer-for-another-scope-is-trusted", file: D, from: "if (data.kind !== kind || data.id !== id || data.scope !== asked.scope) throw bad();", to: "if (data.kind !== kind || data.id !== id) throw bad();" },
  { name: "preview-answer-for-another-thing-is-trusted", file: D, from: "if (data.kind !== kind || data.id !== id || data.scope !== asked.scope) throw bad();", to: "if (data.scope !== asked.scope) throw bad();" },
  { name: "unknown-marker-reads-as-cloud", file: D, from: ': "private", included: i?.included', to: ': "cloud", included: i?.included' },
  // the words
  { name: "other-statuses-are-told", file: D, from: "export const meaningOf = (status: number): 400 | 404 | 409 | 0 => (status === 400 || status === 404 || status === 409 ? status : 0);", to: "export const meaningOf = (status: number): 400 | 404 | 409 | 0 => (status === 400 || status === 404 || status === 409 || status === 403 ? (status === 403 ? 404 : status) : 0);" },
  { name: "preview-refusal-says-whose-it-was", file: D, from: "404: \"This is not available any more. Close this and open it again from where it is.\",", to: "404: \"That belongs to someone else.\"," },
  { name: "scopes-offer-connections", file: D, from: "  idea: [\n    { key: \"this\", label: \"This idea\"", to: "  idea: [\n    { key: \"connections\", label: \"Its connections\", note: \"x\" },\n    { key: \"this\", label: \"This idea\"" },
  { name: "document-offers-chosen", file: D, from: "{ key: \"whole\", label: \"Whole document\"", to: "{ key: \"chosen\", label: \"Chosen claims\", note: \"x\" },\n    { key: \"whole\", label: \"Whole document\"" },
  { name: "custom-length-unbounded", file: D, from: "return n >= lim.lengthMin && n <= lim.lengthMax ? n : null;", to: "return n >= 1 ? n : null;" },
  { name: "custom-length-allows-a-fraction", file: D, from: "if (!/^\\d{1,3}$/.test(t)) return null;", to: "if (!/^[\\d.]{1,5}$/.test(t)) return null;" },
  { name: "section-is-the-first-heading", file: D, from: "for (let i = upTo.length - 1; i >= 0; i--) {", to: "for (let i = 0; i < upTo.length; i++) {" },
  { name: "dialog-offers-a-select", file: S, from: "<fieldset className=\"about-len\" data-testid=\"about-length\">", to: "<select aria-label=\"x\"><option>x</option></select><fieldset className=\"about-len\" data-testid=\"about-length\">" },
  { name: "dialog-names-a-title-in-the-page-title", file: S, from: "useEffect(() => { document.getElementById(heading)?.focus(); }, [heading]);", to: "useEffect(() => { document.getElementById(heading)?.focus(); document.title = given; }, [heading]);" },
  { name: "dialog-writes-the-focus-to-storage", file: S, from: "onChange={(e) => { moved(); setFocus(oneLine(e.target.value, lim.focusChars)); }} />", to: "onChange={(e) => { moved(); window.localStorage.setItem(\"f\", e.target.value); setFocus(oneLine(e.target.value, lim.focusChars)); }} />" },
  { name: "escape-closes-while-asking", file: S, from: "if (!busy) onClose(); return; }", to: "onClose(); return; }" },
  { name: "focus-not-given-back", file: S, from: "if (o && typeof o.focus === \"function\" && document.contains(o)) o.focus();", to: "" },
  { name: "failure-card-says-fixable", file: S, from: "<FailureCard testid=\"about-failure\" what={words(\"The episode could not be asked for.\")} fixable={false}", to: "<FailureCard testid=\"about-failure\" what={words(\"The episode could not be asked for.\")} fixable fixes={[{ label: words(\"Open settings\"), to: \"/settings\" }]}" },
  // the stylesheet
  { name: "limit-binds-every-scope", file: S, from: 'const atMax = scope === "chosen" && ticks.length >= lim.chosenMax;', to: 'const atMax = ticks.length >= lim.chosenMax;' },
  { name: "retry-asks-again-without-looking", file: S, from: "if (!made) { setBusy(false); await makeRef.current(); return; }", to: "{ setBusy(false); await makeRef.current(); return; }" },
  { name: "retry-with-an-unreadable-list-asks-again", file: S, from: "if (live.current && epoch === stateEpoch()) { setBusy(false); setFail({ unchecked: true }); }", to: "await makeRef.current();" },
  { name: "card-claims-nothing-was-sent", file: S, from: "The request may or may not have reached the server. Retry first looks", to: "Nothing was sent. Retry first looks" },
  { name: "footer-is-plain-text", file: S, from: '<Link to="/podcasts" onClick={() => { if (!busy) onClose(); }}>Podcasts › In progress</Link>', to: "Podcasts › In progress" },
  { name: "focus-cut-through-a-pair", file: D, from: String.raw`for (const ch of s.replace(/[\r\n\t]+/g, " ").replace(CONTROL, "")) {
    if (out.length + ch.length > max) break;
    out += ch;
  }`, to: String.raw`out = s.replace(/[\r\n\t]+/g, " ").replace(CONTROL, "").slice(0, max);` },
  { name: "presenters-without-speakers", file: "src/screens/podcasts/podcasts-data.ts", from: "name: str(t?.name), who: who(t) }", to: 'name: str(t?.name), who: "" }' },
  { name: "css-group-label-borrows-the-host", file: C, from: ".about .lab { font-family: var(--font-mono);", to: ".about .labx { font-family: var(--font-mono);" },
  { name: "focus-not-cut", file: D, from: "if (out.length + ch.length > max) break;", to: "" },
  { name: "focus-keeps-control-characters", file: D, from: String.raw`for (const ch of s.replace(/[\r\n\t]+/g, " ").replace(CONTROL, "")) {`, to: String.raw`for (const ch of s.replace(/[\r\n\t]+/g, " ")) {` },
  { name: "retry-matches-by-time-window", file: S, from: "!before.has(r.id) && r.teamId === a.team", to: "Date.parse(r.createdAt) >= Date.now() - 120000 && r.teamId === a.team" },
  { name: "retry-does-not-hold-busy", file: S, from: `    going.current = true;
    setBusy(true);
    let made = false;`, to: `    going.current = true;
    let made = false;` },
  { name: "send-has-no-single-flight-guard", file: S, from: "if (!canMake || !pv || going.current) return;", to: "if (!canMake || !pv) return;" },
  { name: "retry-has-no-single-flight-guard", file: S, from: `if (going.current) return;
    const a = attempt.current;`, to: `const a = attempt.current;` },
  { name: "retry-guesses-without-a-snapshot", file: S, from: 'if (!a.before) throw new Error("no snapshot");', to: "" },
  { name: "css-bare-rule", file: C, from: ".about { min-width: 0; }", to: ".about { min-width: 0; }\n.about-item { gap: 1px; }" },
  { name: "css-item-does-not-wrap", file: C, from: ".about .about-item { display: flex; flex-wrap: wrap;", to: ".about .about-item { display: flex;" },
  { name: "css-dialog-scrolls-sideways", file: C, from: "padding: 18px; display: flex; flex-direction: column; gap: 14px; overflow-x: hidden; }", to: "padding: 18px; display: flex; flex-direction: column; gap: 14px; }" },
  { name: "css-label-cannot-break", file: C, from: ".about .about-label { font-weight: 500; font-size: 13px; overflow-wrap: anywhere; }", to: ".about .about-label { font-weight: 500; font-size: 13px; }" },
  // round 5: the person AND the dialog are re-checked before EACH awaited write (one condition removed at a time)
  { name: "live-not-rechecked-after-the-who-check", file: S, from: "if (!live.current || epoch !== stateEpoch()) return; // a different person is on the page: nothing is sent, nothing is said", to: "if (epoch !== stateEpoch()) return;" },
  { name: "epoch-not-rechecked-after-the-snapshot-read", file: S, from: `const again = await whoIsSignedIn(subject);
      if (!live.current || epoch !== stateEpoch()) return;`, to: `const again = await whoIsSignedIn(subject);
      if (!live.current) return;` },
  { name: "live-not-rechecked-after-the-snapshot-read", file: S, from: `const again = await whoIsSignedIn(subject);
      if (!live.current || epoch !== stateEpoch()) return;`, to: `const again = await whoIsSignedIn(subject);
      if (epoch !== stateEpoch()) return;` },
  { name: "snapshot-read-recheck-removed", file: S, from: `const again = await whoIsSignedIn(subject);
      if (!live.current || epoch !== stateEpoch()) return;`, to: "const again = await whoIsSignedIn(subject);" },
  { name: "live-not-rechecked-after-the-write", file: S, from: `const out = await makePodcast(body);
      if (!live.current || epoch !== stateEpoch()) return;`, to: `const out = await makePodcast(body);
      if (epoch !== stateEpoch()) return;` },
  { name: "epoch-not-rechecked-after-retrys-list-read", file: S, from: `    going.current = false;
    if (!live.current || epoch !== stateEpoch()) return;
    if (!made)`, to: `    going.current = false;
    if (!live.current) return;
    if (!made)` },
  { name: "live-not-rechecked-after-retrys-list-read", file: S, from: `    going.current = false;
    if (!live.current || epoch !== stateEpoch()) return;
    if (!made)`, to: `    going.current = false;
    if (epoch !== stateEpoch()) return;
    if (!made)` },
  { name: "retrys-list-read-recheck-removed", file: S, from: `    going.current = false;
    if (!live.current || epoch !== stateEpoch()) return;
    if (!made)`, to: `    going.current = false;
    if (!made)` },
  // round 6: the signed-in person is asked again before EACH write, with no reset signal needed
  { name: "person-not-asked-again-before-the-write", file: S, from: `const again = await whoIsSignedIn(subject);
      if (!live.current || epoch !== stateEpoch()) return;`, to: `const again = "same" as string;
      if (!live.current || epoch !== stateEpoch()) return;` },
  { name: "other-person-not-stopped-before-the-write", file: S, from: 'if (again === "other") { onClose(); return; }', to: "" },
  { name: "unknown-person-still-sends-before-the-write", file: S, from: 'if (again === "unknown") { setBusy(false); setFail({ unconfirmed: true }); return; }', to: "" },
  { name: "person-not-asked-again-after-retrys-list-read", file: S, from: "const whoNow = await whoIsSignedIn(subject);", to: 'const whoNow = "same" as string;' },
  { name: "other-person-not-stopped-after-retrys-list-read", file: S, from: 'if (whoNow === "other") { onClose(); return; }', to: "" },
  { name: "unknown-person-still-toasted-after-retrys-list-read", file: S, from: 'if (whoNow === "unknown") { setBusy(false); setFail({ unchecked: true }); return; }', to: "" },
  { name: "hash-heading-offered-as-a-section", file: D, from: "if (/^#/.test(name.trim())) return true;", to: "" },
  // round 5: only a highlight the server will accept is sent; a repeated heading is not one section
  { name: "selection-sent-as-it-is", file: E, from: "sel && !sel.empty ? snapToWords(text, sel.from, sel.to) :", to: "sel && !sel.empty ? text.slice(sel.from, sel.to).trim() :" },
  { name: "snap-keeps-a-half-word-at-the-end", file: D, from: "while (b < body.length && /\\S/.test(body[b])) b++;", to: "" },
  { name: "snap-keeps-a-half-word-at-the-start", file: D, from: "while (a > 0 && /\\S/.test(body[a - 1])) a--;", to: "" },
  { name: "repeated-heading-not-looked-for", file: E, from: "repeats: section !== null && sectionRepeats(text, section),", to: "repeats: false," },
  { name: "dialog-ignores-a-repeated-heading", file: S, from: "section.length <= passageMax && !sectionRepeats ? section : null;", to: "section.length <= passageMax ? section : null;" },
  { name: "repeat-count-says-one-is-many", file: D, from: "headKey(m.title) === want && ++n > 1) return true;", to: "headKey(m.title) === want && ++n > 0) return true;" },
  { name: "fake-highlight-found-anywhere", file: F, from: 'const found = findPassage(p.document, o.passage ?? "");', to: 'const found = wsKey(p.document).includes(wsKey(o.passage ?? "")) ? o.passage : null;' },
  { name: "fake-section-is-the-heading-name", file: F, from: 'const found = findSection(p.document, o.passage ?? "");', to: 'const found = findSection(p.document, o.passage ?? "") === null ? null : o.passage;' },
  // the entry points
  { name: "ideas-button-removed", file: "src/screens/ideas/Ideas.tsx", from: "data-testid=\"act-podcast\">Discuss it as a podcast</button>", to: "data-testid=\"act-podcast-x\">Discuss it as a podcast</button>" },
  { name: "research-offers-it-for-a-running-run", file: "src/screens/research/Research.tsx", from: "{d.run.group === \"done\" && !d.run.archived && <button", to: "{<button" },
  { name: "address-names-a-document", file: "src/screens/podcasts/podcasts-data.ts", from: "const m = v === null ? null : /^(run|idea|report):(.+)$/.exec(v);\n  return m && UUID.test(m[2]) ? { kind: m[1] as \"idea\" | \"run\" | \"report\", id: m[2] } : null;", to: "const m = v === null ? null : /^(run|idea|report|document):(.+)$/.exec(v);\n  return m && UUID.test(m[2]) ? { kind: m[1] as \"idea\" | \"run\" | \"report\", id: m[2] } : null;" },
  { name: "about-stays-in-the-address", file: P, from: "if (u.searchParams.has(\"about\")) { u.searchParams.delete(\"about\"); window.history.replaceState(window.history.state, \"\", u.pathname + u.search + u.hash); }", to: "" },
  { name: "podcasts-list-not-refreshed", file: P, from: "onMade={reloadReqs} />", to: "onMade={() => {}} />" },
  // the fake the tests and the lab share is held to the server's rules
  { name: "fake-lists-another-persons-claim", file: F, from: "c.thing === from.id && c.owner_sub === sub)", to: "c.thing === from.id)" },
  { name: "fake-lists-a-hidden-source", file: F, from: "x.thing === from.id && !x.hidden)", to: "x.thing === from.id)" },
  { name: "fake-accepts-an-unknown-chosen-id", file: F, from: "if (unknown.length) return { m: null, unknown };", to: "" },
  { name: "fake-this-scope-includes-claims", file: F, from: "else if (scope === \"this\") picked = [];", to: "else if (scope === \"this\") picked = p.candidates;" },
  // rwr-pod-about-save: a refusal of unsaved text says to save first
  { name: "editor-does-not-pass-unsaved", file: E, from: "unsaved={() => dirty.current} ", to: "" },
  { name: "editor-says-unsaved-never", file: E, from: "unsaved={() => dirty.current}", to: "unsaved={() => false}" },
  { name: "editor-says-unsaved-always", file: E, from: "unsaved={() => dirty.current}", to: "unsaved={() => true}" },
  { name: "flag-read-at-open-only", file: S, edits: [["    const unsavedNow = typeof unsaved === \"function\" ? unsaved() : unsaved;", "    const unsavedNow = atOpen.current;"], ["  const key = askedKey(asked);\n", "  const key = askedKey(asked);\n  const atOpen = useRef(typeof unsaved === \"function\" ? unsaved() : unsaved);\n"]] },
  { name: "flag-read-at-render-not-at-send", file: S, edits: [["e.saveFirst = unsavedNow && reads;", "e.saveFirst = (typeof unsaved === \"function\" ? unsaved() : unsaved) && reads;"], ["saveFirst={prev.saveFirst}", "saveFirst={(typeof unsaved === \"function\" ? unsaved() : unsaved) && (scope === \"highlight\" || scope === \"section\")}"]] },
  { name: "flag-read-at-response-not-at-send", file: S, edits: [["    const unsavedNow = typeof unsaved === \"function\" ? unsaved() : unsaved;\n", ""], ["e.saveFirst = unsavedNow && reads;", "e.saveFirst = (typeof unsaved === \"function\" ? unsaved() : unsaved) && reads;"]] },
  { name: "editor-says-unsaved-by-status", file: E, from: "unsaved={() => dirty.current}", to: "unsaved={() => status === \"dirty\"}" },
  { name: "save-first-said-without-unsaved", file: S, from: "e.saveFirst = unsavedNow && reads;", to: "e.saveFirst = reads;" },
  { name: "save-first-said-for-any-scope", file: S, from: "e.saveFirst = unsavedNow && reads;", to: "e.saveFirst = unsavedNow;" },
  { name: "save-first-said-for-any-status", file: S, from: "status === 400 && saveFirst ?", to: "saveFirst ?" },
  { name: "save-first-sentence-reworded", file: D, from: "Save the document first, then choose this scope again.", to: "That scope cannot be used with this text. Choose another scope." },
];

const only = process.argv[2];
const FILES = ["test/about.test.tsx", "test/about-data.test.ts", "test/about-css-scope.test.ts", "test/about-drift.test.ts", "test/about-entry.test.tsx", "test/podcasts.test.tsx"];
const run = () => vitestJson([...FILES], process.cwd());  // vitest's json report, judged by mutant-verdict.mjs (run to the end, not bailing at the first failure: the test count must equal the baseline's)
if (process.argv[1] && process.argv[1].endsWith("about-mutants.mjs")) {
  refuseIfNoneSelected(MUTANTS.filter((x) => !only || x.name === only).length, "about-mutants.mjs");
  const base = run();
  const problem = baselineProblem(base.exit, base.timedOut, base.report);
  if (problem) { console.log(`REFUSED: ${problem}; stop`); console.log(base.text.slice(-2000)); console.log(restoreHint("about-mutants.mjs")); process.exit(2); }
  clearMutation("about-mutants.mjs");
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
      markMutation("about-mutants.mjs", resolve(m.file));
      writeFileSync(m.file, text);
      const r = run();
      // rw-mutant-runner-align: killed = a non-zero exit AND a named failing test; a crash or a timeout (no failing test) is a MUTANT ERROR, never a kill
      const verdict = judge(r.exit, r.timedOut, r.report, baselineRan, "", baselineInc);
      const killed = verdict === "killed";
      if (verdict === "error") { console.log(`MUTANT ERROR ${m.name}: the run broke, a suite did not load or a test did not finish, or the test count differs from the baseline (exit ${r.exit}, ${r.report ? JSON.stringify({ ran: r.report.ran, failed: r.report.failed.length, incomplete: r.report.incomplete }) : "no report"}); not a kill`); survived++; continue; }
      const by = killed ? r.report.failed.slice(0, 2).join(" | ") : "";
      console.log(`${killed ? "KILLED  " : "SURVIVED"} ${m.name}${killed ? "  (" + by + ")" : m.equivalent ? "  (equivalent: recorded, not a gap)" : ""}`);
      if (!killed && !m.equivalent) survived++;
    } finally { writeFileSync(m.file, orig); clearMutation("about-mutants.mjs"); }
  }
  console.log(survived ? `${survived} mutant(s) survived or did not apply` : "all mutants killed");
  process.exit(survived ? 1 : 0);
}
