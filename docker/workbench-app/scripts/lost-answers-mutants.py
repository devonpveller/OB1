import json, os, subprocess, sys, time
# rw-lost-answers-honest: the mutants of the lost-answer rule. Run from docker/workbench-app: python scripts/lost-answers-mutants.py [name ...]
# Each mutant edits one source file, runs the tests named for it (WAITFOR_MS=2500, --bail 1) and restores the file; a mutant is killed when the run fails.
# Output: one line per mutant, and a JSON file (MUT_OUT, default mutants.json).
APP = os.environ.get("APP", os.getcwd())
os.chdir(APP)
RV = "src/screens/review/Review.tsx"
ST = "src/screens/settings/settings-data.ts"
SS = "src/screens/settings/Settings.tsx"
NT = "src/screens/settings/Notifications.tsx"
AP = "src/lib/appearance.ts"
LA = "src/lib/lost-answer.ts"
RT = "test/review-lost-answers.test.tsx"
SE = "test/settings-lost-answers.test.tsx"
AT = "test/appearance-lost-answers.test.tsx"
VO = ["test/voices.test.tsx", "test/chat-used-r5.test.tsx"]
M = [
 # ---- the lost answer taken as refused, per action (Review)
 ("R-decide-as-refused", RV, "{ words: LOST.decide, verdict: (b, c) => verdictDecide(b, c, p.id, decision), onLanded: gone }", "undefined", [RT]),
 ("R-all-as-refused", RV, "{ words: LOST.all, verdict: (b, c) => verdictAll(b, c, how), onLanded: () => {} }", "undefined", [RT]),
 ("R-comment-as-refused", RV, "{ words: LOST.comment, verdict: (b, c) => verdictComment(b, c, part, text), onLanded: () => setDraft(null) }", "undefined", [RT]),
 ("R-merge-as-refused", RV, "{ words: LOST.merge, verdict: (_b, c) => verdictMerge(c), onLanded: () => setDraft(null) }", "undefined", [RT]),
 ("R-discard-as-refused", RV, "{ words: LOST.discard, verdict: (_b, c) => verdictDiscard(c), onLanded: () => setAsking(false) }", "undefined", [RT]),
 # ---- the sentence staying after the state is known (Review)
 ("R-unsure-stays-after-read", RV, "adopt(c); setUnsure(null);", "adopt(c);", [RT]),
 ("R-merge-invites-second-merge", RV, "disabled={busy || asking || !!unsure || !mergeReady} onClick={merge}", "disabled={busy || asking || !mergeReady} onClick={merge}", [RT]),
 ("R-discard-open-while-unknown", RV, 'data-testid="rev-discard" disabled={busy || !!unsure}', 'data-testid="rev-discard" disabled={busy}', [RT]),
 ("R-discard-ok-open-while-unknown", RV, 'data-testid="rev-discard-ok" disabled={busy || !!unsure}', 'data-testid="rev-discard-ok" disabled={busy}', [RT]),
 ("R-failed-read-taken-as-not-landed", RV, 'setUnsure(lost); setSaid(""); setErr(lost.words.unsure); return;', 'setSaid(""); setErr(lost.words.notLanded); return;', [RT]),
 ("R-other-said-as-not-landed", RV, 'setErr(v === "other" ? lost.words.other(c) : lost.words.notLanded)', "setErr(lost.words.notLanded)", [RT]),
 ("R-person-check-removed", RV, '|| who === "other") return;', ") return;", [RT]),
 ("R-merge-verdict-always-not-landed", "src/screens/review/review-data.ts", 'c.state === "merged" ? "landed" : c.state === "open" ? "not-landed" : "other";\nexport const verdictDiscard', 'c.state === "merged" ? "not-landed" : c.state === "open" ? "not-landed" : "other";\nexport const verdictDiscard', [RT]),
 ("R-merge-verdict-always-landed", "src/screens/review/review-data.ts", 'export const verdictMerge = (c: Change): Verdict => c.state === "merged" ? "landed" : c.state === "open" ? "not-landed" : "other";', 'export const verdictMerge = (c: Change): Verdict => "landed";', [RT]),
 ("R-decide-verdict-always-landed", "src/screens/review/review-data.ts", 'if (p && p.decision === decision) return "landed";', 'if (p) return "landed";', [RT]),
 ("R-write-limit-not-applied", LA, "setTimeout(() => ctl.abort(), WRITE_LIMIT.ms)", "setTimeout(() => {}, WRITE_LIMIT.ms)", [RT, SE]),
 # ---- the shared rule
 ("RULE-5xx-is-refused", LA, "(e.status >= 400 && e.status < 500)", "(e.status >= 400 && e.status < 600)", [RT, SE, AT] + VO),
 ("RULE-409-is-unknown", LA, "(e.status >= 400 && e.status < 500)", "(e.status >= 410 && e.status < 500)", [RT, SE] + VO),
 ("RULE-nonapierror-is-refused", LA, '? "refused" : "unknown";', '? "refused" : (e instanceof ApiError ? "unknown" : "refused");', [RT, SE, AT] + VO),
 # ---- Settings
 ("S-afterLost-always-refused", ST, 'return t.kind === "landed" ? { kind: "saved", row: t.row } :', 'return { kind: "refused" }; return t.kind === "landed" ? { kind: "saved", row: t.row } :', [SE]),
 ("S-field-lost-branch-removed", SS, "} else if (r.lost) {\n      // the answer was lost: read the row again, then say what it shows (settings-data afterLost); the box", "} else if (false as boolean) {\n      // the answer was lost: read the row again, then say what it shows (settings-data afterLost); the box", [SE]),
 ("S-hidden-lost-branch-removed", SS, "else if (r.lost) {\n      const t = await afterLost(row, { reset: true }, w0, who);", "else if (false as boolean) {\n      const t = await afterLost(row, { reset: true }, w0, who);", [SE]),
 ("S-notifications-lost-branch-removed", NT, "} else if (r.lost) {", "} else if (false as boolean) {", [SE]),
 ("S-limits-lost-branch-removed", SS, "} else if (r.lost) {\n      // the answer was lost: read the groups again", "} else if (false as boolean) {\n      // the answer was lost: read the groups again", [SE]),
 ("S-another-browser-taken-as-not-landed", ST, 'kind: row.version === s.version ? "not-landed" : "changed", row', 'kind: "not-landed", row', [SE]),
 ("S-object-compare-by-reference", ST, "sameValue(row.value, wanted.value)", "row.value === wanted.value", [SE]),
 ("S-known-state-said-unknown", ST, 'return { kind: "landed", row };\n  return { kind: row.version', 'return { kind: "unknown" };\n  return { kind: row.version', [SE]),
 ("S-person-check-removed", ST, 'if (!sameWho(w, now())) return { kind: "other" };\n  return t.kind', 'return t.kind', [SE]),
 ("S-html200-taken-as-saved", ST, "return { ok: true, row: { ...s, ...readable(data) } };", "return { ok: true, row: { ...s, ...data } };", [SE]),
 ("S-limits-landed-never-saved", ST, 'if (preset === null ? group.values.every((v) => v.is_default) : group.current === preset) return { kind: "landed", group };', 'if (false as boolean) return { kind: "landed", group };', [SE]),
 # ---- Appearance and saved themes
 ("A-look-lost-always-failed", AP, 'if (t.kind === "landed") { versions[key] = t.version; return "landed"; }', 'if (false as boolean) { return "landed"; }', [AT]),
 ("A-saved-themes-landed-as-failed", AP, 'if (t.kind !== "landed") {\n        if (t.kind === "changed")', 'if (true as boolean) {\n        if (t.kind === "changed")', [AT]),
 ("A-reset-lost-not-settled", AP, '(await afterLostWrite(my, e, KEY_OF[k], null)) === "landed"', '(await afterLostWrite(my, e, KEY_OF[k], null)) === ("never" as string)', [AT]),
 ("A-html200-taken-as-saved", AP, 'const data = readable((await withLimit((signal) => api<{ version?: number }>("PUT", url, { value, version }, { ...opts, signal }))).data);', 'const data = (await withLimit((signal) => api<{ version?: number }>("PUT", url, { value, version }, { ...opts, signal }))).data;', [AT]),
 ("A-another-browser-taken-as-not-landed", AP, 'if (t.kind === "changed") { await failed(my, new ApiError(409, {}), key); return "failed"; }\n  if (t.kind === "not-landed")', 'if (t.kind === "not-landed" || t.kind === "changed")', [AT]),
 # ---- round 2 (the tester's findings): focus, the words of a verdict, the person guard of the saved themes, the tries and the cut, status 0, the second copy in known.ts
 ("R-recheck-clears-the-sentence", RV, "working.current = true; setBusy(true); toSentence.current = true;", "working.current = true; setBusy(true); setErr(\"\"); toSentence.current = true;", [RT]),
 ("R-focus-not-moved-to-the-sentence", RV, "(saidRef.current ?? sayRef.current)?.focus();", "(saidRef.current ?? sayRef.current);", [RT]),
 ("R-recheck-button-really-disabled", RV, 'aria-disabled={busy} onClick={recheck}', 'disabled={busy} onClick={recheck}', [RT]),
 ("R-comment-words-not-compared", "src/screens/review/review-data.ts", 'if (p && p.decision === "sent_back" && p.comment === text) return "landed";', 'if (p && p.decision === "sent_back") return "landed";', [RT]),
 ("U-untilKnown-tries-once", LA, "for (const d of SETTLE_DELAYS.ms) {", "for (const d of SETTLE_DELAYS.ms.slice(0, 1)) {", [SE, "test/lost-answer.test.ts"]),
 ("U-read-back-never-cut", LA, 'setTimeout(() => { ctl.abort(); no(new Error("read back timed out")); }, ms)', "setTimeout(() => {}, ms)", [SE, "test/lost-answer.test.ts"]),
 ("A-saved-themes-person-guard-removed", AP, 'const t = await settleKey(APPEARANCE_KEYS.saved, toWire(list));\n      if (epoch !== my) return { ok: false, message: "The person changed." };', 'const t = await settleKey(APPEARANCE_KEYS.saved, toWire(list));', [AT]),
 ("A-key-named-by-its-stored-name", AP, '"ui.theme": "Theme"', '"ui.theme": "ui.theme"', [AT]),
 ("RULE-status-0-is-unknown", LA, "(e.status === 0 || (e.status >= 400", "((e.status >= 400", ["test/lost-answer.test.ts"] + VO),
 ("KNOWN-status-0-as-refused", "src/components/textcheck/known.ts", "(e.status !== 0 && ruleOf(e) === \"refused\")", "ruleOf(e) === \"refused\"", ["test/text-check-words.test.ts", "test/lost-answer.test.ts"]),
]
ATT = "src/screens/settings/Attention.tsx"
ATL = "src/lib/attention.ts"
ATT_T = "test/attention-lost-answers.test.tsx"
M += [
 ("R-err-stays-after-known", RV, 'lost.onLanded(c); setErr(""); setSaid(', "lost.onLanded(c); setSaid(", [RT]),
 ("AT-lost-answer-taken-as-refused", ATT, "if (isLost(e)) {", "if (false as boolean) {", [ATT_T]),
 ("AT-read-failure-said-as-known", ATT, "} else setMsg(LOST_UNSURE);", "} else setMsg(ATTENTION_LOST);", [ATT_T]),
 ("AT-html200-taken-as-saved", ATL, 'readable((await withLimit((signal) => api("PUT", "/workbench/contract/attention/untracked", { topic }, { signal }))).data);', '(await withLimit((signal) => api("PUT", "/workbench/contract/attention/untracked", { topic }, { signal }))).data;', [ATT_T]),
 ("AT-write-limit-not-applied", LA, "setTimeout(() => ctl.abort(), WRITE_LIMIT.ms)", "setTimeout(() => {}, WRITE_LIMIT.ms)", [ATT_T]),
 ("AT-person-check-removed", ATT, "        if (sameWho(w, who())) {\n          if (got.ok)", "        if (true as boolean) {\n          if (got.ok)", [ATT_T]),
 # ---- round 3: a late answer must not take the focus from where the person went
 ("R-focus-taken-from-elsewhere", RV, "if (!at || at === document.body) (saidRef", "if (true as boolean) (saidRef", [RT]),
 ("R-focus-lost-to-body-not-moved", RV, "if (!at || at === document.body) (saidRef", "if (false as boolean) (saidRef", [RT]),
 ("AT-sentence-compared-with-itself", "src/screens/settings/Attention.tsx", 'export const ATTENTION_LOST = "The answer did not come back. The panel now shows what is saved.";', 'export const ATTENTION_LOST = "The answer did not come back. The panel shows what is saved.";', [ATT_T]),
 # ---- round 4 (the reviewer's small points)
 ("R-whoami-after-answer-judged-again", RV, '(await signedState(subject)) === "other") return false; // the person changed while it ran', '!(await isSamePerson(subject))) return false; // the person changed while it ran', [RT]),
 ("R-refusal-keeps-unsure", RV, "} else { setUnsure(null); setErr(reviewProblem(e, fallback)); void load(); }", "} else { setErr(reviewProblem(e, fallback)); void load(); }", [RT]),
 ("RULE-408-is-refused", LA, "e.status !== 408 && ", "", ["test/lost-answer.test.ts"] + VO),
 ("RULE-499-is-refused", LA, "e.status !== 499 && ", "", ["test/lost-answer.test.ts"] + VO),
 ("AT-reread-failure-told-as-lost", "src/screens/settings/Attention.tsx", "catch { if (sameWho(w, who())) setMsg(ATTENTION_REREAD_FAILED); }", "catch (e2) { throw e2; }", [ATT_T]),
 ("AT-reread-failure-said-nothing-changed", "src/screens/settings/Attention.tsx", "setMsg(ATTENTION_REREAD_FAILED); }", "setMsg(\"That did not work. Nothing was changed.\"); }", [ATT_T]),
 ("FT-408-and-499-say-did-not-accept", "src/lib/failure-text.ts", 'e.status < 500 && outcomeOf(e) === "refused" ? NOT_ACCEPTED', 'e.status < 500 ? NOT_ACCEPTED', ["test/lost-answer.test.ts", "test/settings-lost-answers.test.tsx", "test/appearance-lost-answers.test.tsx"]),
]
only = sys.argv[1:]
res = []
for name, f, a, b, tests in M:
    if only and name not in only: continue
    s0 = open(f, encoding="utf-8", newline="").read()
    pairs = a if isinstance(a, list) else [(a, b)]
    if any(x not in s0 for x, _ in pairs):
        res.append({"mutant": name, "result": "NOT APPLIED"}); print(name, "NOT APPLIED", flush=True); continue
    s1 = s0
    for x, y in pairs: s1 = s1.replace(x, y, 1)
    open(f, "w", encoding="utf-8", newline="").write(s1)
    t0 = time.time()
    try:
        env = dict(os.environ, WAITFOR_MS="2500")
        p = subprocess.run(["npx", "vitest", "run", *tests, "--bail", "1", "--maxWorkers=2", "--reporter=dot"], capture_output=True, text=True, encoding="utf-8", errors="replace", env=env, timeout=900, shell=True)
        out = p.stdout + p.stderr
        verdict = "KILLED" if p.returncode != 0 else "SURVIVED"
        if "error TS" in out: verdict = "BROKEN (type error)"
    except subprocess.TimeoutExpired:
        verdict = "KILLED (timeout)"
    finally:
        open(f, "w", encoding="utf-8", newline="").write(s0)
    res.append({"mutant": name, "result": verdict, "files": tests, "seconds": round(time.time() - t0)})
    print(name, verdict, round(time.time() - t0), flush=True)
json.dump(res, open(os.environ.get("MUT_OUT", "mutants.json"), "w"), indent=1)
