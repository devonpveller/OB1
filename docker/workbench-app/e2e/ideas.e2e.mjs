// Headless-Chromium e2e for the Ideas screen (rwr-ideas), driven over CDP. Run by run-ideas-e2e.ps1 inside an
// --internal lab network with the stub in ideas.stub.mjs. Env: APP_IP, CH (Chrome host), LAB_KEY. /axe/axe.min.js is axe-core.
// Every check prints PASS/FAIL; the exit code is 1 on any failure.
import { readFileSync, writeFileSync } from "node:fs";
import { overflowExpr } from "./overflow.mjs";

const APP = process.env.APP_IP, CH = process.env.CH || "127.0.0.1";
const origin = `http://${APP}:8080`;
let fails = 0;
const ok = (c, m) => { console.log((c ? "PASS " : "FAIL ") + m); if (!c) fails++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const tgt = await (await fetch(`http://${CH}:9222/json/new?about:blank`, { method: "PUT" })).json();
const ws = new WebSocket(tgt.webSocketDebuggerUrl.replace(/^ws:\/\/[^/]+/, `ws://${CH}:9222`));
await new Promise((r) => (ws.onopen = r));
let id = 0; const waiting = new Map(); const events = [];
ws.onmessage = (e) => { const d = JSON.parse(e.data); if (d.id && waiting.has(d.id)) { waiting.get(d.id)(d); waiting.delete(d.id); } else events.push(d); };
const send = (method, params = {}) => new Promise((r) => { const i = ++id; waiting.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (x) => { const r = await send("Runtime.evaluate", { expression: x, awaitPromise: true, returnByValue: true }); return r.result?.result?.value; };
for (const m of ["Network.enable", "Page.enable", "Log.enable", "Runtime.enable"]) await send(m);
await send("Network.setCacheDisabled", { cacheDisabled: false });
const viewport = (w, h) => send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: false });
await viewport(1440, 900);

const stub = async (p, method = "GET") => (await fetch(`http://stub:9000${p}`, { method })).json();
const setMode = (m) => stub(`/__mode/${m}`, "POST");
const scheme = (v) => send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: v }] });
const key = async (k, code, vk, modifiers = 0) => {
  await send("Input.dispatchKeyEvent", { type: k === "Enter" ? "keyDown" : "rawKeyDown", key: k, code, windowsVirtualKeyCode: vk, modifiers, ...(k === "Enter" ? { text: String.fromCharCode(13) } : {}) });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk, modifiers });
};
const reqs = () => events.filter((e) => e.method === "Network.requestWillBeSent").map((e) => ({ method: e.params.request.method, url: e.params.request.url }));
const LAB_NOISE = /Cross-Origin-Opener-Policy header has been ignored/;
const problems = () => events.filter((e) => !LAB_NOISE.test(JSON.stringify(e.params)) && ((e.method === "Log.entryAdded" && ["error", "warning"].includes(e.params.entry.level))
  || e.method === "Runtime.exceptionThrown" || (e.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(e.params.type))));
const AXE = readFileSync("/axe/axe.min.js", "utf8");
async function axe(label) {
  await ev(AXE + ";1");
  const r = await ev(`axe.run(document, {runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa','best-practice']}}).then(r=>({v:r.violations.map(v=>({id:v.id,impact:v.impact,n:v.nodes.map(n=>n.target.join(' ')+' :: '+(n.any[0]?.message||n.all[0]?.message||'').slice(0,160)).slice(0,4)})),pass:r.passes.length,cc:(r.passes.find(p=>p.id==='color-contrast')||{nodes:[]}).nodes.length}))`);
  ok(r.v.length === 0, `axe ${label}: ${r.v.length} violations (${r.pass} rules passed, ${r.cc} elements checked for contrast)` + (r.v.length ? " " + JSON.stringify(r.v) : ""));
}
const read = (sel) => ev(`JSON.stringify([...document.querySelectorAll(${JSON.stringify(sel)})].map(e=>e.textContent.trim()))`).then(JSON.parse);
// open a path and wait until the Ideas screen has finished loading (or the page, for any other path)
const go = async (path) => {
  events.length = 0;
  await send("Page.navigate", { url: origin + path });
  for (let i = 0; i < 80; i++) {
    await sleep(150);
    if (await ev(`!!document.querySelector('[data-testid=rail]') && !!document.querySelector('[data-testid=avatar]') && !document.querySelector('[data-testid=ideas-loading],[data-testid=idea-loading],[data-testid=ideas-waiting]')`)) break;
  }
  await sleep(200);
};
const ids = await stub("/__ids");
const rowTitles = () => read("[data-testid=idea-row] .idea-pick-title");
const click = (sel) => ev(`document.querySelector(${JSON.stringify(sel)}).click()`);
const clickRow = (title) => ev(`[...document.querySelectorAll('[data-testid=idea-row]')].find(r=>r.querySelector('.idea-pick-title').textContent===${JSON.stringify(title)}).click()`);
const waitFor = async (expr, ms = 8000) => { for (let i = 0; i < ms / 150; i++) { if (await ev(expr)) return true; await sleep(150); } return false; };
const hook = (name, o = {}) => fetch(`http://stub:9000/__hook/${name}`, { method: "POST", body: JSON.stringify(o) }).then((r) => r.json());
const idState = (id) => stub(`/__state/${id}`);
const A_TITLES = ["ALPHA Move the wiki to the cluster", "ALPHA Plan the CPU upgrade"];

// ---- 1. alice: the list by state, every idea private, the first idea open; no console problems; the door
await scheme("light"); await setMode("alice"); await go("/ideas");
ok((await ev(`document.querySelector('h1')?.textContent`)) === "Ideas" && (await ev(`document.title`)) === "Ideas - Research workbench", "the Ideas screen opens with its heading and a title that names no idea");
const groups = JSON.parse(await ev(`JSON.stringify([...document.querySelectorAll('[data-testid^=group-] h2')].map(h=>h.textContent))`));
ok(JSON.stringify(groups) === JSON.stringify(["New · 1", "Refining · 2", "Archived · 1"]), `the list is grouped by state: ${JSON.stringify(groups)}`);
ok((await rowTitles()).length === 4 && (await rowTitles())[0] === A_TITLES[0], "alice's four ideas are listed, none of bob's");
ok((await read("[data-testid=idea-row] .meta")).every((t) => /private to you/.test(t)), "every idea row says it is private to you");
ok((await ev(`document.querySelector('[data-testid=idea-private]')?.textContent`)) === "private to you", "the open idea says private to you");
ok(!/Refine it in chat/.test(await ev(`document.body.innerText`)), "Refine it in chat is not shown (rwr-idea-work-panel; \"Discuss it as a podcast\" is shown since V11, so this check no longer lists it)");
ok(problems().length === 0, `no console errors/warnings/exceptions (${problems().length})` + JSON.stringify(problems().map((e) => e.params?.entry?.text || e.params?.exceptionDetails?.text)));
const rq1 = reqs().filter((r) => /\/workbench\//.test(r.url));
ok(rq1.every((r) => r.url.startsWith(origin + "/") && r.method === "GET"), `opening the screen made only same-origin GET reads (${rq1.length})`);
ok((await stub("/__log")).every((x) => x.keyOk), "the stub saw the door key on every request");
for (const sch of ["light", "dark"]) { await scheme(sch); await axe(`${sch} Ideas, first idea open`); }
await scheme("light");

// ---- 2. the open idea: wording, from, when, what belongs to it, how it changed
await clickRow("ALPHA Plan the CPU upgrade");
await waitFor(`document.querySelector('[data-testid=idea-title]')?.textContent==='ALPHA Plan the CPU upgrade'`);
const view = await ev(`document.querySelector('[data-testid=idea-view]').innerText`);
ok(/researched/.test(view) && /captured 14 days ago · from a thought you captured/.test(view), "state, when and from are shown");
const mem = await read("[data-testid=belongs] [data-testid=mem]");
ok(mem.length === 4 && /^Research/.test(mem[0]) && /Which LGA2066/.test(mem[0]), `what belongs to it: ${JSON.stringify(mem)}`);
const revs = JSON.parse(await ev(`JSON.stringify([...document.querySelectorAll('[data-testid=rev]')].map(r=>[r.dataset.revision,r.dataset.runId||null]))`));
ok(JSON.stringify(revs) === JSON.stringify([["2", null], ["1", "job-old"]]), `how it changed: ${JSON.stringify(revs)}`);
for (const sch of ["light", "dark"]) { await scheme(sch); await axe(`${sch} Ideas, an idea with members and revisions`); }
await scheme("light");

// ---- 3. Revise (by keyboard), earlier runs stay with their wording
await ev(`document.querySelector('[data-testid=act-revise]').focus()`);
await key("Enter", "Enter", 13);
ok(await waitFor(`document.activeElement?.dataset?.testid==='revise-text'`), "Revise opens the form with the cursor in the wording");
await send("Input.insertText", { text: " ALPHA and also check the cooler" });
await axe("light Ideas with the Revise form open"); await scheme("dark"); await axe("dark Ideas with the Revise form open"); await scheme("light");
await ev(`document.querySelector('[data-testid=revise-save]').focus()`);
await key("Enter", "Enter", 13);
ok(await waitFor(`document.querySelectorAll('[data-testid=rev]').length===3`), "Save adds a third revision to the log");
const st = await idState(ids.cpu);
ok(JSON.stringify(st.revisions.map((r) => [r.revision, r.research_job_id])) === JSON.stringify([[1, "job-old"], [2, null], [3, null]]), "server side: the run still belongs to revision 1; revisions 2 and 3 have none (by id)");
ok(JSON.stringify(JSON.parse(await ev(`JSON.stringify([...document.querySelectorAll('[data-testid=rev]')].map(r=>[r.dataset.revision,r.dataset.runId||null]))`))) === JSON.stringify([["3", null], ["2", null], ["1", "job-old"]]), "the screen agrees: the old run hangs on its own wording");
const toastText = await ev(`document.querySelector('[data-testid=toasts]').textContent`);
ok(/Saved as revision 3/.test(toastText), `a toast says so: "${toastText}"`);
const focusAt = await ev(`(()=>{const e=document.activeElement;return (e&&(e.dataset.testid||e.tagName))+' disabled='+(e&&e.disabled)})()`);
ok(/^act-revise/.test(focusAt), `the cursor is back on Revise: ${focusAt}`);
if (process.env.ONLY === "revise") { console.log(fails ? "E2E FAIL (partial)" : "E2E PASS (partial)"); process.exit(fails ? 1 : 0); }
await hook("form-run", { id: ids.cpu, query: "the question for the third wording" });
await clickRow("ALPHA Move the wiki to the cluster"); await clickRow("ALPHA Plan the CPU upgrade");
await waitFor(`document.querySelectorAll('[data-testid=rev]').length===3`);
ok(JSON.stringify(JSON.parse(await ev(`JSON.stringify([...document.querySelectorAll('[data-testid=rev]')].map(r=>[r.dataset.revision,!!r.dataset.runId]))`))) === JSON.stringify([["3", true], ["2", false], ["1", true]]), "the boundary's run for the new wording joins revision 3 only");

// ---- 4. Research this idea: the idea's own research-now, never Start research
const before = (await stub("/__log")).length;
await click("[data-testid=act-research]");
ok(await waitFor(`document.querySelector('[data-testid=research-state]')?.dataset.state`), "Research this idea shows the state of the request");
const after = (await stub("/__log")).slice(before);
const posts = after.filter((x) => x.method === "POST").map((x) => x.url);
ok(JSON.stringify(posts) === JSON.stringify([`/workbench/ideas/${ids.cpu}/research-now`]), `exactly one write: ${JSON.stringify(posts)}`);
ok(!after.some((x) => /^\/workbench\/research(\/|\?|$)/.test(x.url)) && (await ev(`location.pathname`)) === "/ideas", "no call to /workbench/research and the screen did not leave Ideas");

// ---- 5. Archive, then Reopen, by keyboard and with Undo
const wasState = (await idState(ids.cpu)).status;
await ev(`document.querySelector('[data-testid=act-archive]').focus()`);
await key("Enter", "Enter", 13);
ok(await waitFor(`!!document.querySelector('[data-testid=act-reopen]')`), "Archive: the idea shows Reopen");
ok((await idState(ids.cpu)).status === "archived", "server side: archived");
ok(/Archived · 2/.test(await ev(`document.querySelector('[data-testid=group-archived] h2').textContent`)), "it moved to Archived");
ok(await ev(`document.querySelector('[data-testid=act-research]').disabled && document.querySelector('[data-testid=act-revise]').disabled`), "while archived, Research and Revise are off");
ok(!/Plan the CPU|ALPHA/.test(await ev(`document.querySelector('[data-testid=toasts]').textContent`)), "the toast carries none of the idea's words");
await axe("light Ideas, an archived idea"); await scheme("dark"); await axe("dark Ideas, an archived idea"); await scheme("light");
await click("[data-testid=toast-undo]");
ok(await waitFor(`!!document.querySelector('[data-testid=act-archive]')`), "Undo reopened it");
ok((await idState(ids.cpu)).status === wasState, "server side: back in the state it was archived from");
await click("[data-testid=act-archive]"); await waitFor(`!!document.querySelector('[data-testid=act-reopen]')`);
await click("[data-testid=act-reopen]"); await waitFor(`!!document.querySelector('[data-testid=act-archive]')`);
const back = await idState(ids.cpu);
ok(back.status === wasState && back.revisions.length === 3 && back.summary.includes("check the cooler"), "Reopen brings it back exactly as it was: same state, same wording, same revisions");

// ---- 6. rw-idea-topics-first: the research line (canvas Ideas, research line states 2026-12-20) - never a question box
const Q12 = Array.from({ length: 12 }, (_, i) => ({ status: "done", question: `What is publicly known about topic number ${i + 1} of the CPU upgrade?` }));
const RL_STATES = [
  ["queued 1", [{ status: "queued", question: "What is publicly known about CPU power draw?" }], "queued", "1 topic found in your idea. Research starts on your schedule."],
  ["queued 3", [0, 1, 2].map((i) => ({ status: "queued", question: `What is publicly known about CPU part ${i + 1}?` })), "queued", "3 topics found in your idea. Research starts on your schedule."],
  ["researching 2", [{ status: "done", question: "Which LGA2066 CPUs fit a 7820X board?" }, { status: "running", question: "What cooling does a 165 W part need?" }], "researching", "1 finished, 1 running"],
  ["private", [{ status: "queued", run: "private" }], "private", "Nothing shareable could be taken from the idea, so it is researched on this server only."],
  ["done 3", [0, 1, 2].map((i) => ({ status: "done", question: `Which part ${i + 1} fits?` })), "done", "3 reports ready"],
  ["done 12", Q12, "done", "12 reports ready"],
  ["failed", [{ status: "done", question: "Which part fits?" }, { status: "error", question: "What cooling?" }, { status: "cancelled", question: "What power?" }], "failed", "2 of 3 questions were not answered"],
];
for (const [label, jobs, phase, lineText] of RL_STATES) {
  await hook("research-jobs", { id: ids.cpu, jobs });
  await clickRow("ALPHA Move the wiki to the cluster"); await clickRow("ALPHA Plan the CPU upgrade");
  ok(await waitFor(`document.querySelector('[data-testid=research-state]')?.dataset.phase===${JSON.stringify(phase)}`), `research line ${label}: phase ${phase}`);
  ok((await ev(`document.querySelector('[data-testid=rl-line]')?.textContent`)) === lineText, `research line ${label}: "${lineText}"`);
  ok(!(await ev(`!!document.querySelector('[data-testid=research-state] textarea, [data-testid=research-state] input')`)) && !/edit the question|rephrase/i.test(await ev(`document.body.innerText`)), `research line ${label}: no question box, no rewrite prompt`);
  await axe(`light research line ${label}`); await scheme("dark"); await axe(`dark research line ${label}`); await scheme("light");
}
// R1: twelve reports scroll inside the line; the idea's "What belongs to it" stays right below it
await hook("research-jobs", { id: ids.cpu, jobs: Q12 });
await clickRow("ALPHA Move the wiki to the cluster"); await clickRow("ALPHA Plan the CPU upgrade");
await waitFor(`document.querySelectorAll('[data-testid=rl-report]').length===12`);
const r1 = JSON.parse(await ev(`(()=>{const l=document.querySelector('[data-testid=rl-topics]');const rl=document.querySelector('[data-testid=research-state]').getBoundingClientRect();const b=document.querySelector('[data-testid=belongs]').getBoundingClientRect();return JSON.stringify({sh:l.scrollHeight,ch:l.clientHeight,gap:b.top-rl.bottom})})()`));
ok(r1.ch <= 240 && r1.sh > r1.ch && r1.gap < 60, `R1: twelve report links scroll inside their own region (${JSON.stringify(r1)})`);
for (const w of [1440, 400]) {
  await viewport(w, 900); await sleep(300);
  if (process.env.SHOTS) { const shot = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true }); writeFileSync(`${process.env.SHOTS}/ideas-research-line-${w}.png`, Buffer.from(shot.result.data, "base64")); }
  const o = JSON.parse(await ev(`(()=>{const m=document.querySelector('main');const r=m.getBoundingClientRect();const bad=[...m.querySelectorAll('*')].filter(e=>{const b=e.getBoundingClientRect();return b.width>0&&(b.right>r.right+1||b.left<r.left-1)}).map(e=>(e.dataset.testid||e.className||e.tagName).toString().slice(0,40));return JSON.stringify({sw:m.scrollWidth,cw:m.clientWidth,bad:bad.slice(0,6)})})()`));
  ok(o.sw <= o.cw && o.bad.length === 0, `research line with 12 reports at ${w}px: nothing sticks out of main (${JSON.stringify(o)})`);
}
await viewport(1440, 900);
// Failed: Retry restarts the same automatic pipeline (the idea's own research-now)
await hook("research-jobs", { id: ids.cpu, jobs: RL_STATES[6][1] });
await clickRow("ALPHA Move the wiki to the cluster"); await clickRow("ALPHA Plan the CPU upgrade");
await waitFor(`!!document.querySelector('[data-testid=fc-retry]')`);
const nBefore = (await stub("/__log")).length;
await click("[data-testid=fc-retry]");
ok(await waitFor(`document.querySelector('[data-testid=research-state]')?.dataset.state==='pending'`), "Retry asks for research again (pending)");
const retryPosts = (await stub("/__log")).slice(nBefore).filter((r) => r.method === "POST").map((r) => r.url);
ok(retryPosts.length === 1 && /\/research-now$/.test(retryPosts[0]), `Retry posted the idea's research-now only (${JSON.stringify(retryPosts)})`);
// an older hand-back that waits for its owner: the private line, no box
await hook("await-owner", { id: ids.cpu, candidate: "", failing: [] });
await clickRow("ALPHA Move the wiki to the cluster"); await clickRow("ALPHA Plan the CPU upgrade");
ok(await waitFor(`document.querySelector('[data-testid=research-state]')?.dataset.phase==='private'`) && !(await ev(`!!document.querySelector('[data-testid=research-state] textarea')`)), "an older awaiting_owner hand-back: the private line, never an empty box");

// ---- 7. no tab stop without a focus ring; every control reachable by keyboard
await go("/ideas");
await ev(`document.activeElement.blur()`);
const stops = [];
for (let i = 0; i < 50; i++) {
  await key("Tab", "Tab", 9);
  stops.push(JSON.parse(await ev(`(()=>{const e=document.activeElement;const cs=getComputedStyle(e);return JSON.stringify({t:e.dataset.testid||e.textContent.trim().slice(0,24),inMain:!!e.closest('main'),ow:parseFloat(cs.outlineWidth),os:cs.outlineStyle,fv:e.matches(':focus-visible')})})()`)));
}
const mainStops = stops.filter((s) => s.inMain);
for (const need of ["idea-row", "act-research", "act-document", "act-revise", "act-archive"]) ok(mainStops.some((s) => s.t === need), `Tab reaches ${need}`);
ok(mainStops.every((s) => s.fv && s.os !== "none" && s.ow >= 2), `all ${mainStops.length} Tab stops on the screen show a focus ring of at least 2px`);

// ---- 8. narrow screens: nothing scrolls sideways, nothing sticks out, with a 220-character unbroken title
await clickRow("ALPHA Unbroken" + "x".repeat(220));
await waitFor(`/Unbroken/.test(document.querySelector('[data-testid=idea-title]')?.textContent||'')`);
for (const w of [800, 400]) {
  await viewport(w, 900); await sleep(300);
  const o = JSON.parse(await ev(`(()=>{const m=document.querySelector('main');const r=m.getBoundingClientRect();const bad=[...m.querySelectorAll('*')].filter(e=>{const b=e.getBoundingClientRect();return b.width>0&&(b.right>r.right+1||b.left<r.left-1)}).map(e=>(e.dataset.testid||e.className||e.tagName).toString().slice(0,40));return JSON.stringify({sw:m.scrollWidth,cw:m.clientWidth,bad:bad.slice(0,6),dw:document.documentElement.scrollWidth,vw:innerWidth})})()`));
  ok(o.sw <= o.cw && o.bad.length === 0 && o.dw <= o.vw, `at ${w}px: no horizontal scroll (${o.sw}/${o.cw}), no element outside the screen ${JSON.stringify(o.bad)}`);
  await axe(`light Ideas at ${w}px`);
  await scheme("dark"); await axe(`dark Ideas at ${w}px`); await scheme("light");
}
await ev(`document.querySelector('[data-testid=act-revise]').click()`);
await sleep(200);
const ov = JSON.parse(await ev(`(()=>{const m=document.querySelector('main');const r=m.getBoundingClientRect();const bad=[...m.querySelectorAll('*')].filter(e=>{const b=e.getBoundingClientRect();return b.width>0&&b.right>r.right+1}).length;return JSON.stringify({bad,sw:m.scrollWidth,cw:m.clientWidth})})()`));
ok(ov.bad === 0 && ov.sw <= ov.cw, `at 400px with the Revise form open: nothing sticks out (${JSON.stringify(ov)})`);
await viewport(1440, 900);

// ---- 9. empty state and a failed read
await setMode("nobody"); await go("/ideas");
ok(!!(await ev(`!!document.querySelector('[data-testid=ideas-empty]')`)) && !(await ev(`!!document.querySelector('[data-testid=ideas-failed]')`)), "a person with no ideas sees an empty state, not an error");
for (const sch of ["light", "dark"]) { await scheme(sch); await axe(`${sch} Ideas, empty`); }
await scheme("light");
await setMode("alice"); await hook("fail-list", { on: true }); await go("/ideas");
ok(!!(await ev(`!!document.querySelector('[data-testid=ideas-failed]')`)), "a failing read says so, with Try again");
await axe("light Ideas, failed read");
await hook("fail-list", { on: false });

// ---- 10. two identities: bob after alice, same browser
await setMode("alice"); await go("/ideas");
const keep = JSON.parse(await ev(`(async()=>JSON.stringify({ls:{...localStorage},ss:{...sessionStorage},ck:document.cookie,caches:(typeof caches!=='undefined'?await caches.keys():[]),idb:(indexedDB.databases?await indexedDB.databases():[]).length}))()`));
ok(!/alpha|alice|ideas/i.test(JSON.stringify(keep)) && keep.caches.length === 0 && keep.idb === 0, `nothing of alice in storage, cookies, Cache API or IndexedDB: ${JSON.stringify(keep)}`);
const aliceStatus = (await idState(ids.cpu)).status;
await setMode("bob"); await go("/ideas");
ok(JSON.stringify(await rowTitles()) === JSON.stringify(["BRAVO Bob's idea"]), "bob sees only his own idea");
ok(!/ALPHA|alice|Alice|Move the wiki|CPU upgrade|weekly podcast|Unbroken/.test(await ev(`document.documentElement.outerHTML`)), "bob's page source holds nothing of alice's: no marker, no title, no count");
const probe = JSON.parse(await ev(`(async()=>{const get=async(id)=>{const r=await fetch('/workbench/contract/ideas/'+id);return [r.status,await r.text()]};const post=async(id,v)=>{const r=await fetch('/workbench/ideas/'+id+'/'+v,{method:'POST',headers:{'content-type':'application/json'},body:'{"summary":"x"}'});return [r.status,await r.text()]};
  const miss='a1000000-0000-4000-8000-0000000000ff';const out={};out.get=[await get(${JSON.stringify(ids.cpu)}),await get(miss)];for(const v of ['edit','research-now','archive','reopen'])out[v]=[await post(${JSON.stringify(ids.cpu)},v),await post(miss,v)];return JSON.stringify(out)})()`));
ok(Object.values(probe).every(([a, b]) => a[0] === 404 && a[0] === b[0] && a[1] === b[1]), "bob asking for alice's idea (read, edit, research now, archive, reopen) gets the answer a missing idea gets");
ok((await idState(ids.cpu)).status === aliceStatus, "bob's calls changed nothing of alice's");
for (const sch of ["light", "dark"]) { await scheme(sch); await axe(`${sch} Ideas as bob`); }
await scheme("light");

// ---- 11. live switch: alice has a half-typed revision open, the identity changes, the shell's refresh shows bob
await setMode("alice"); await go("/ideas");
// alice archives an idea (its Undo toast is held by focus, as a keyboard user would), then types an unsent revision on another
await click("[data-testid=act-archive]");
ok(await waitFor(`!!document.querySelector('[data-testid=toast-undo]')`), "live switch: alice's archive toast with its Undo is up");
await ev(`document.querySelector('[data-testid=toast-undo]').focus()`);
const wikiId = ids.wiki, logBefore = (await stub("/__log")).length;
await clickRow("ALPHA Plan the CPU upgrade");
await click("[data-testid=act-revise]");
await send("Input.insertText", { text: " ALPHA-UNSENT-DRAFT" });
ok(/ALPHA-UNSENT-DRAFT/.test(await ev(`document.querySelector('[data-testid=revise-text]')?.value||''`)), "live switch: alice has an unsent revision typed");
await setMode("bob");
let sw = false;
for (let i = 0; i < 80 && !sw; i++) { await sleep(500); sw = await ev(`/Bob/.test(document.querySelector('[data-testid=avatar]')?.getAttribute('aria-label')||'')`); }
ok(sw, "live switch: the top bar now says bob (the shell's refresh)");
await waitFor(`!document.querySelector('[data-testid=ideas-loading]')`, 10000);
ok(!/ALPHA|alice|UNSENT/i.test(await ev(`document.documentElement.outerHTML`)) && JSON.stringify(await rowTitles()) === JSON.stringify(["BRAVO Bob's idea"]) && !(await ev(`!!document.querySelector('[data-testid=revise-form]')`)), "live switch: the list, the open idea and the unsent draft are gone; bob's own idea is shown, no ALPHA anywhere");
// the Undo toast of alice's archive, still on screen after the switch, does nothing for bob
const undoLeft = await ev(`!!document.querySelector('[data-testid=toast-undo]')`);
if (undoLeft) await click("[data-testid=toast-undo]");
await sleep(600);
const afterSwitch = (await stub("/__log")).slice(logBefore).filter((x) => x.who === "bob");
ok(!afterSwitch.some((x) => x.method === "POST"), `live switch: the Undo of alice's archive made no write for bob (${undoLeft ? "clicked" : "toast already gone"})`);
ok((await idState(wikiId)).status === "archived", "live switch: alice's idea stays archived");
await scheme("dark"); await axe("dark Ideas after a live switch"); await scheme("light");
await setMode("alice");

// ---- 12. nothing kept
await go("/ideas");
const fin = JSON.parse(await ev(`(async()=>JSON.stringify({ls:Object.keys(localStorage).filter(k=>k!=='workbench.theme').length,ss:sessionStorage.length,ck:document.cookie,caches:(typeof caches!=='undefined'?await caches.keys():[]).length,idb:(indexedDB.databases?await indexedDB.databases():[]).length}))()`));
ok(fin.ls === 0 && fin.ss === 0 && fin.ck === "" && fin.caches === 0 && fin.idb === 0, `at the end: storage, cookies, caches, IndexedDB hold nothing: ${JSON.stringify(fin)}`);
const fromCache = events.filter((e) => e.method === "Network.responseReceived" && /\/workbench\//.test(e.params.response.url) && (e.params.response.fromDiskCache || e.params.response.fromServiceWorker));
ok(fromCache.length === 0, "no /workbench/ read was answered from the browser's cache");
const lgAll = await stub("/__log");
ok(lgAll.every((x) => x.keyOk) && lgAll.every((x) => !/alpha|bravo|u-alice|u-bob/i.test(x.url)), "every request carried the door key and no URL names a person or an idea's words");

// ---- 13. a document link is /documents/d/<id> (rwr-doc-opaque-urls): Create a document, then follow Open its document
// (run last: the document screen's own reads name the document by path, which the check above is about the Ideas screen's own requests)
await setMode("alice"); await go("/ideas");
await clickRow("ALPHA Plan the CPU upgrade");
await waitFor(`document.querySelector('[data-testid=idea-title]')?.textContent==='ALPHA Plan the CPU upgrade'`);
const OPAQUE = "^/documents/d/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$";
const LEAKRE = "u-alice|alpha|plan-the|cpu|[.]md|%2F|documents/u";
await click("[data-testid=act-document]");
ok(await waitFor(`new RegExp(${JSON.stringify(OPAQUE)}).test(location.pathname)`), "Create a document: the address becomes /documents/d/<id>");
ok(!(await ev(`new RegExp(${JSON.stringify(LEAKRE)}, 'i').test(decodeURIComponent(location.pathname + location.search + location.hash))`)), "Create a document: the address holds no owner key, title word, slug or .md");
await go("/ideas"); await clickRow("ALPHA Plan the CPU upgrade");
ok(await waitFor(`document.querySelector('[data-testid=act-document]')?.tagName==='A' && !!document.querySelector('[data-testid=belongs] a[href^="/documents/"]')`), "an idea with a document shows Open its document as a link, and the document under what belongs to it");
const docLinks = JSON.parse(await ev(`JSON.stringify([...document.querySelectorAll('main a[href^="/documents/"]')].map(a=>a.getAttribute('href')))`));
ok(docLinks.length === 2 && docLinks.every((h) => new RegExp(OPAQUE).test(h)) && docLinks[0] === docLinks[1], `both document links are /documents/d/<id>: ${JSON.stringify(docLinks)}`);
await click("[data-testid=act-document]");
ok(await waitFor(`location.pathname===${JSON.stringify(docLinks[0])}`), "following Open its document lands on /documents/d/<id>");
ok(!(await ev(`new RegExp(${JSON.stringify(LEAKRE)}, 'i').test(decodeURIComponent(location.pathname))`)), "the address after following the link names no person, idea word or file");

// ---- 14. "+ Capture an idea" (rwr-idea-capture-ui): the button above the list at every size of list and width, nothing of main sticking out
// at 400 px with the largest list, the panel, a failed save (the R4 card, the text kept), a saved 4,000-character idea selected in New, nothing kept.
// With SHOTS_DIR the screenshots for the artboard comparison are written (ideas-<ideas>-<width>-<normal|capture|failed>.png).
{
  const SHOTS = process.env.SHOTS_DIR;
  const shot = async (name) => { if (!SHOTS) return; const r = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true }); writeFileSync(`${SHOTS}/${name}.png`, Buffer.from(r.result.data, "base64")); };
  const aboveList = `(()=>{const b=document.querySelector('[data-testid=capture-open]');const l=document.querySelector('[data-testid=ideas-list],[data-testid=ideas-empty]');if(!b||!l)return 'missing';const r=b.getBoundingClientRect(),q=l.getBoundingClientRect();return (b.compareDocumentPosition(l)&Node.DOCUMENT_POSITION_FOLLOWING)&&r.bottom<=q.top&&r.left>=0&&r.right<=innerWidth&&r.width>0?'ok':'bad '+JSON.stringify([r.bottom,q.top,r.left,r.right,innerWidth])})()`;
  const typeText = async (t) => { await ev(`document.querySelector('[data-testid=capture-text]').focus()`); await send("Input.insertText", { text: t }); };
  await setMode("alice"); await hook("fail-capture", { status: 0 });
  const sizes = [["nobody", 0], ["bob", 1], ["alice", 4], ["alice", 8], ["alice", 120]];
  for (const [who, n] of sizes) {
    if (n === 8) await hook("bulk", { owner: "alice", count: 4 });
    if (n === 120) await hook("bulk", { owner: "alice", count: 112 });
    await setMode(who);
    for (const w of [1440, 400]) {
      await viewport(w, 900); await go("/ideas");
      ok((await ev(aboveList)) === "ok", `capture: with ${n} ideas at ${w}px the button is on screen above the list`);
      const o1 = await ev(overflowExpr({ edge: "both" }));
      ok(o1.length === 0, `capture: with ${n} ideas at ${w}px nothing in main sticks out (${JSON.stringify(o1)})`);
      await shot(`ideas-${n}-${w}-normal`);
      await click("[data-testid=capture-open]");
      ok(await waitFor(`document.activeElement&&document.activeElement.dataset.testid==='capture-text'`), `capture: with ${n} ideas at ${w}px the panel opens with the cursor in the box`);
      if (n === 120) await typeText("Long idea " + "word ".repeat(790) + "end");
      const o2 = await ev(overflowExpr({ edge: "both" }));
      ok(o2.length === 0, `capture: with ${n} ideas at ${w}px the open panel (${n === 120 ? "4,000 characters typed" : "empty"}) sticks out nowhere (${JSON.stringify(o2)})`);
      await shot(`ideas-${n}-${w}-capture`);
    }
  }
  await viewport(1440, 900); await setMode("alice"); await go("/ideas");
  await click("[data-testid=capture-open]");
  for (const sch of ["light", "dark"]) { await scheme(sch); await axe(`${sch} Ideas, Capture panel open`); }
  await scheme("light");
  // fix round 1: the box is white like the artboard's (light), the panel is stacked, a second press of the button closes the panel
  ok((await ev(`getComputedStyle(document.querySelector('[data-testid=capture-text]')).backgroundColor`)) === "rgb(255, 255, 255)", "capture: the text box is white (the artboard's fill) in light");
  ok(await ev(`(()=>{const p=document.querySelector('[data-testid=capture-panel]');const l=p.querySelector('label').getBoundingClientRect(),t=p.querySelector('textarea').getBoundingClientRect();return t.top>=l.bottom-1})()`), "capture: the panel is stacked (label above the box)");
  await click("[data-testid=capture-open]");
  ok(await waitFor(`!document.querySelector('[data-testid=capture-panel]')&&document.querySelector('[data-testid=capture-open]').getAttribute('aria-expanded')==='false'&&document.activeElement.dataset.testid==='capture-open'`), "capture: pressing the button again closes the panel, focus stays on the button");
  await click("[data-testid=capture-open]");
  // a save that fails: the R4 card, the text kept
  await hook("fail-capture", { status: 500 });
  await typeText("CAPTURE-MARK an idea that will fail");
  await click("[data-testid=capture-save]");
  ok(await waitFor(`!!document.querySelector('[data-testid=capture-failed]')`), "capture: a refused save shows the failure card");
  ok((await ev(`document.querySelector('[data-testid=capture-text]').value`)) === "CAPTURE-MARK an idea that will fail", "capture: the typed text is still in the box");
  ok(/What happened/.test(await ev(`document.querySelector('[data-testid=capture-failed]').textContent`)) && !!(await ev(`!!document.querySelector('[data-testid=capture-failed] [data-testid=fc-retry]')`)), "capture: the card says what happened and offers Retry");
  ok(/Can you fix it\? No\. This is on the server, not in your settings\./.test(await ev(`document.querySelector('[data-testid=capture-failed] [data-testid=fc-fixable]').textContent`)), "capture: a 500 keeps the card's own sentence");
  await shot("ideas-8-1440-failed");
  for (const sch of ["light", "dark"]) { await scheme(sch); await axe(`${sch} Ideas, failed save`); }
  await scheme("light");
  // review D1: a whoami read that fails is not "someone else": 502 says the server did not answer, 401 says signed out (axe on that card too)
  const cardText = `document.querySelector('[data-testid=capture-failed]')?.textContent||''`;
  await hook("fail-capture", { status: 0 }); await hook("fail-whoami", { status: 502 });
  await click("[data-testid=capture-save]");
  ok(await waitFor(`/server did not answer/.test(${cardText})`), "capture: whoami answering 502 shows the 'server did not answer' card");
  ok(!/someone else/.test(await ev(cardText)), "capture: ...and never says someone else");
  await hook("fail-whoami", { status: 401 });
  await click("[data-testid=capture-save]");
  ok(await waitFor(`/you are signed out/.test(${cardText})`), "capture: whoami answering 401 shows the signed-out card");
  ok(!/someone else|on the server/.test(await ev(cardText)), "capture: the signed-out card does not say someone else or on the server");
  for (const sch of ["light", "dark"]) { await scheme(sch); await axe(`${sch} Ideas, signed-out card`); }
  await scheme("light");
  await hook("fail-whoami", { status: 0 });
  ok((await ev(`document.querySelector('[data-testid=capture-text]').value`)) === "CAPTURE-MARK an idea that will fail", "capture: the text is still in the box after the whoami failures");
  // and saved: a 4,000-character text, whole, selected in New
  await hook("fail-capture", { status: 0 });
  const long = "CAPTURE-LONG " + "word ".repeat(790) + "end";
  await ev(`(()=>{const t=document.querySelector('[data-testid=capture-text]');const set=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set;set.call(t,'');t.dispatchEvent(new Event('input',{bubbles:true}))})()`);
  await typeText(long);
  await click("[data-testid=capture-save]");
  ok(await waitFor(`!document.querySelector('[data-testid=capture-panel]')`), "capture: a saved idea closes the panel");
  ok(await waitFor(`document.querySelector('[data-testid=idea-summary]')?.textContent===${JSON.stringify(long)}`), "capture: the new idea is open with its whole 4,000-character text");
  ok(await ev(`(()=>{const r=document.querySelector('[data-testid=idea-row][aria-current=true]');return !!r&&!!r.closest('[data-testid=group-new]')&&r.querySelector('.idea-pick-title').textContent.startsWith('CAPTURE-LONG')})()`), "capture: it is the selected row, in the New group");
  ok(!/CAPTURE-MARK|CAPTURE-LONG/.test(await ev(`document.title`)) && !/CAPTURE/.test(await ev(`location.href`)), "capture: the text is not in the page title or the address");
  const kept = JSON.parse(await ev(`JSON.stringify({ls:Object.keys(localStorage).filter(k=>k!=='workbench.theme').map(k=>localStorage.getItem(k)),ss:{...sessionStorage},ck:document.cookie})`));
  ok(!/CAPTURE/.test(JSON.stringify(kept)), "capture: the text is not in storage or cookies");
  for (const sch of ["light", "dark"]) { await scheme(sch); await axe(`${sch} Ideas after a capture`); }
  await scheme("light");
}

ws.close();
await fetch(`http://${CH}:9222/json/close/${tgt.id}`).catch(() => {});
console.log(fails ? `E2E FAIL (${fails})` : "E2E PASS");
process.exit(fails ? 1 : 0);
