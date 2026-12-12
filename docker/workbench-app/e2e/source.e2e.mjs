// Headless-Chromium e2e for the one-source screen (rwr-source), driven over CDP. Run by run-source-e2e.ps1 inside an --internal lab
// network with the stub in source.stub.mjs (the same shared fakes the vitest suite drives). Env: APP_IP, CH (Chrome host), LAB_KEY.
// /axe/axe.min.js is axe-core. Every check prints PASS/FAIL; the exit code is 1 on any failure.
import { readFileSync } from "node:fs";

const APP = process.env.APP_IP, CH = process.env.CH || "127.0.0.1";
const origin = `http://${APP}:8080`;
let fails = 0, passes = 0;
const ok = (c, m) => { console.log((c ? "PASS " : "FAIL ") + m); if (c) passes++; else fails++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const tgt = await (await fetch(`http://${CH}:9222/json/new?about:blank`, { method: "PUT" })).json();
const ws = new WebSocket(tgt.webSocketDebuggerUrl.replace(/^ws:\/\/[^/]+/, `ws://${CH}:9222`));
await new Promise((r) => (ws.onopen = r));
let id = 0; const waiting = new Map(); const events = [];
ws.onmessage = (e) => { const d = JSON.parse(e.data); if (d.id && waiting.has(d.id)) { waiting.get(d.id)(d); waiting.delete(d.id); } else events.push(d); };
const send = (method, params = {}) => new Promise((r) => { const i = ++id; waiting.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (x) => { const r = await send("Runtime.evaluate", { expression: x, awaitPromise: true, returnByValue: true }); return r.result?.result?.value; };
for (const m of ["Network.enable", "Page.enable", "Log.enable", "Runtime.enable"]) await send(m);
const view = (width, height = 1000) => send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
await view(1440);

const stub = async (p, method = "GET", body) => (await fetch(`http://stub:9000${p}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) })).json();
const setMode = (m) => stub(`/__mode/${m}`, "POST");
const scheme = (v) => send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: v }] });
const T = (id) => `document.querySelector('[data-testid=${id}]')`;
const click = (sel) => ev(`(()=>{const e=${sel};if(!e||e.disabled)return false;e.click();return true})()`);
const read = (sel) => ev(`JSON.stringify([...document.querySelectorAll(${JSON.stringify(sel)})].map(e=>e.textContent.trim()))`).then(JSON.parse);
const attr = (sel, a) => ev(`JSON.stringify([...document.querySelectorAll(${JSON.stringify(sel)})].map(e=>e.getAttribute(${JSON.stringify(a)})))`).then(JSON.parse);
const keys = () => attr("[data-testid=chip]", "data-key");
const LAB_NOISE = /Cross-Origin-Opener-Policy header has been ignored/;
const problems = () => events.filter((e) => !LAB_NOISE.test(JSON.stringify(e.params)) && ((e.method === "Log.entryAdded" && ["error", "warning"].includes(e.params.entry.level))
  || e.method === "Runtime.exceptionThrown" || (e.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(e.params.type))));
// the page is idle when the strip is ready, the person is known and no source chip is still being checked
const idle = async (strip = true) => {
  for (let i = 0; i < 80; i++) {
    await sleep(150);
    if (await ev(`!!document.querySelector('[data-testid=avatar]') && (${strip ? `document.querySelector('[data-testid=strip][data-ready=true]') !== null && ![...document.querySelectorAll('[data-testid=chip]')].some(c=>c.getAttribute('data-state')==='checking')` : "true"})`)) break;
  }
  await sleep(200);
};
const go = async (path = "/library") => { events.length = 0; await send("Page.navigate", { url: origin + path }); await idle(path.startsWith("/library")); };
const AXE = readFileSync("/axe/axe.min.js", "utf8");
async function axe(label) {
  await ev(AXE + ";1");
  const r = await ev(`axe.run(document, {runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa','best-practice']}}).then(r=>({v:r.violations.map(v=>({id:v.id,impact:v.impact,n:v.nodes.map(n=>n.target.join(' ')+' :: '+(n.any[0]?.message||n.all[0]?.message||'').slice(0,160)).slice(0,4)})),pass:r.passes.length,cc:(r.passes.find(p=>p.id==='color-contrast')||{nodes:[]}).nodes.length}))`);
  ok(r.v.length === 0, `axe ${label}: ${r.v.length} violations (${r.pass} rules passed, ${r.cc} elements checked for contrast)` + (r.v.length ? " " + JSON.stringify(r.v) : ""));
}
// nothing inside main may reach past main's own edge (the inner overflow, not only the page's width)
const inner = async (label) => { await sleep(300); return ev(`(()=>{const m=document.querySelector('[data-testid=main]');const mr=m.getBoundingClientRect();const bad=[];
  if(m.scrollWidth>m.clientWidth+1)bad.push('main scrollWidth '+m.scrollWidth+' > '+m.clientWidth);
  for(const e of m.querySelectorAll('*')){const r=e.getBoundingClientRect();if(r.width===0&&r.height===0)continue;if(r.right>mr.right+0.5||r.left<mr.left-0.5)bad.push(e.tagName+'.'+String(e.className).slice(0,30)+' '+Math.round(r.left)+'..'+Math.round(r.right)+' (main '+Math.round(mr.left)+'..'+Math.round(mr.right)+')');}
  return JSON.stringify({bad:bad.slice(0,6),page:document.documentElement.scrollWidth,vw:innerWidth});})()`).then((j) => {
  const r = JSON.parse(j);
  ok(r.bad.length === 0 && r.page <= r.vw, `no overflow inside main at ${r.vw} px (${label}): ${r.bad.length ? r.bad.join("; ") : "ok"}, page ${r.page}`);
}); };
const db = () => stub("/__db");
const posts = async (needle) => (await stub("/__log")).filter((x) => x.method === "POST" && x.url.includes(needle)).length;
const waitFor = async (f, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await ev(f)) return true; await sleep(150); } return false; };

const D = await (async () => { await stub("/__reset", "POST"); return (await db()).ids; })();
const S = (n) => D.SRC[n - 1];
const CPU = "documents/k-a/Hardware/cpu.md";
const reset = async (person = "alice", { lock = false } = {}) => { await stub("/__reset", "POST"); await setMode(person); if (lock) await stub(`/__plant/alice/ui.locked_document`, "POST", { value: CPU }); };
const ready = () => waitFor(`!!document.querySelector('[data-testid=source][data-ready=true]')`);
const openSource = async (id, extra = "") => { await go(`/library?source=${id}${extra}`); await ready(); };
const count0 = (sel) => ev(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
const text = () => ev(`document.body.innerText`);
const noStore = async (label) => ok((await ev(`localStorage.length + sessionStorage.length`)) === 0, `nothing in the browser's storage (${label})`);
const used = async () => { await waitFor(`document.querySelector('[data-testid=used-in]')?.dataset.ready==='true'`); return read("[data-testid=used-in] li"); };

// ---- 1. the screen: header, reader, underlines, marker, unplaced
await reset(); await scheme("light");
await openSource(S(1));
ok((await ev(`document.title`)) === "Library - Research workbench", "the page title is the screen's, never the source's: " + (await ev(`document.title`)));
ok(/SRC-SHARED Source 1/.test((await read("[data-testid=item-title]"))[0]), "the title is the source's");
ok(await waitFor(`/0\\.82/.test(document.querySelector('[data-testid=badge-credibility]').textContent)`), "the header shows kind, type, quality, byline, origin and where it was opened from: " + JSON.stringify(await read("[data-testid=source-head] dd")));
ok((await read("[data-testid=underline]")).join("|") === "The flange needs 12 Nm of torque at assembly.", "the claim whose words are in the text is underlined exactly there");
ok((await read("[data-testid=chunk-mark]")).length === 1 && (await read("[data-testid=unplaced-claim]")).length === 2, "the overlap claim is marked on its part (no span) and two claims are listed as not found (one is alice's private-report claim)");
ok((await ev(`getComputedStyle(document.querySelector('[data-testid=underline]')).textDecorationLine`)) === "underline", "the underline is a real underline, not colour alone");
await click(T("underline"));
ok(/states/i.test((await read("[data-testid=claim-edge]"))[0] ?? "") && (await read("[data-testid=claim-words]"))[0] === "The flange needs 12 Nm of torque at assembly.", "the claim view shows how the source stands to it and its own words");
for (const w of [400, 760, 1440]) { await view(w); await inner("a source with its claim view open"); }
await view(1440);
await axe("a source, light"); await scheme("dark"); await axe("a source, dark"); await scheme("light");
ok(!(await ev(`!!document.querySelector('select, datalist')`)), "no <select> or <datalist> on the screen");
await openSource(S(2));
ok((await attr("[data-testid=chunk]", "data-idx")).join() === "0,1,2" && (await ev(`document.querySelectorAll('[data-testid=chunk]')[1].querySelectorAll('.sr-dim').length`)) >= 1, "a long source shows every part in order, the repeated start dim");
for (const w of [400, 1440]) { await view(w); await inner("a long source"); }
await view(1440);
await noStore("reading");

// ---- 2. acceptance 1: a section cite placed in a document pins the same quote
await reset("alice", { lock: true });
await openSource(S(1));
await ev(`(()=>{const r=[...document.querySelectorAll('[data-testid=section]')].find(x=>x.dataset.section==='Gasket');r.querySelector('[data-testid=cite-section]').click()})()`);
ok(await waitFor(`/Added 1/.test(document.querySelector('[data-testid=source-cite-note]')?.textContent||'')`), "the cite is added to the locked document: " + (await read("[data-testid=source-cite-note]"))[0]);
let d = await db();
const row = d.pending[0];
ok(d.pending.length === 1 && row.section === "Gasket" && row.quote === "Seat the gasket dry." && row.source_id === S(1) && row.added_from === "source", "'to place' holds the section and the quote cited: " + JSON.stringify({ s: row?.section, q: row?.quote }));
const placed = await (await fetch(`http://stub:9000/__place/alice/${row.id}`, { method: "POST" })).json();
ok(placed.record?.selectors?.quote?.exact === row.quote && D.TEXT_1.slice(placed.record.selectors.position.start, placed.record.selectors.position.end) === row.quote, "the placed reference pins the very quote that was cited, at its place in the source text");
// a real browser selection, cited as selected
await openSource(S(2));
const sel = await ev(`(()=>{const t=document.querySelectorAll('[data-chunk-text]')[0];const n=t.querySelector('span').firstChild;const w='Paragraph 1.1 covers the bolt torque table for stage 1.';const a=n.data.indexOf(w);const r=document.createRange();r.setStart(n,a);r.setEnd(n,a+w.length);const s=getSelection();s.removeAllRanges();s.addRange(r);return w})()`);
ok(await waitFor(`!!document.querySelector('[data-testid=sel-cite]')`), "a selection inside one part offers 'Cite the selected part'");
ok((await read("[data-testid=sel-words]"))[0] === sel, "it shows the very words selected");
await click(T("sel-cite-go"));
await waitFor(`/Added 1/.test(document.querySelector('[data-testid=source-cite-note]')?.textContent||'')`);
d = await db();
ok(d.pending.some((r) => r.quote === sel && r.section === "Part 1"), "the selected words went to 'to place' as selected, with their section");
await ev(`(()=>{const t=document.querySelectorAll('[data-chunk-text]');const a=t[0].querySelector('span').firstChild,b=t[1].querySelector('span').firstChild;getSelection().setBaseAndExtent(a,2,b,10)})()`);
ok(await waitFor(`/one part/.test(document.querySelector('[data-testid=sel-note]')?.textContent||'')`) && !(await ev(`!!document.querySelector('[data-testid=sel-cite-go]')`)), "a selection across two parts is refused in words");
await noStore("citing");

// section cites are told apart by position, and one claim with two edges is one claim
await openSource(S(3));
ok(await waitFor(`document.querySelectorAll('[data-testid=section-quote]').length===9`), "a source with repeated and prefix headings lists nine sections with a cite each");
const q3 = await read("[data-testid=section-quote]");
ok(/First notes/.test(q3[1]) && /Second notes/.test(q3[3]) && /Pull the old ring/.test(q3[4]) && /Seat the gasket dry/.test(q3[5]) && /Empty/.test(q3[6]), "the second Notes, the prefix heading and the heading above a sub-heading each cite their own words: " + JSON.stringify(q3));
ok((await read("[data-testid=section-dup]")).length === 2, "the words that occur twice in the source (Gasket, Again) say so");
await openSource(S(1));
ok(/^4 claims/.test((await read("[data-testid=claims-count]"))[0]), "a claim that reaches the source by two edges is counted once: " + (await read("[data-testid=claims-count]"))[0]);

// ---- 3. acceptance 3: a suppressed source shows its state and reason, never blank
await reset();
await openSource(D.SRC_HIDDEN);
const hid = await text();
ok(/hidden/i.test((await read("[data-testid=source-state]"))[0] ?? "") && /retracted by the operator: spam/.test(hid), "a suppressed source shows that it is hidden and the reason");
ok(!hid.includes(D.HIDDEN_TEXT) && !/SRC-SHARED Hidden/.test(hid) && (await ev(`!document.querySelector('[data-testid=reader]')`)), "and none of its text or title");
await openSource(D.SRC_CUT);
ok(/cut loose/i.test((await read("[data-testid=source-state]"))[0] ?? "") && /cut loose by the operator/.test(await text()), "a cut-loose source shows that and its reason");

// ---- 4. acceptance 4: a private source is its owner's alone
await reset("alice");
await openSource(D.SRC_PRIVATE_A);
const mine = await text();
ok(mine.includes("PRIVATE-NOTE-BODY") && /yours alone/i.test(mine), "the owner reads her own private source");
ok(await ev(`!document.querySelector('[data-testid=act-second], [data-testid=cite-section], [data-testid=sel-cite]') && document.querySelector('[data-testid=item-add]').disabled`), "and it offers no cite, no second-source search, and no share");
ok(!/share/i.test(await ev(`[...document.querySelectorAll('button, a')].map(e=>e.textContent).join(' ')`)), "no button or link says share");
const aliceLog = (await stub("/__log")).filter((x) => x.mode === "alice" && x.url.includes(D.SRC_PRIVATE_A)).map((x) => x.url.replace(D.SRC_PRIVATE_A, "<id>").split("?")[0]);
ok(aliceLog.every((u) => /reader/.test(u)) || aliceLog.every((u) => /reader|source-states/.test(u)), "only the reader and the source states were asked about it: " + JSON.stringify([...new Set(aliceLog)]));
ok(!(await ev(`document.title`)).includes("PRIVATE") && (await db()).accounts.alice["library.recent"] === undefined, "its title is not in the page title and it is not put in Recently viewed");
await setMode("bob");
await go(`/library?source=${D.SRC_PRIVATE_A}`); await ready();
const bobPriv = (await ev(`document.querySelector('[data-testid=item]').innerText`)).replace(D.SRC_PRIVATE_A.slice(0, 8), "<id>");
const missingId = "b3000000-0000-4000-8000-0000000000ee";
await go(`/library?source=${missingId}`); await ready();
const bobMissing = (await ev(`document.querySelector('[data-testid=item]').innerText`)).replace(missingId.slice(0, 8), "<id>");
ok(bobPriv === bobMissing && !(await text()).includes("PRIVATE"), "another person gets exactly the page a missing source gets: " + JSON.stringify(bobPriv.slice(0, 90)));
const wire = async (id) => { const r = await fetch(`http://${APP}:8080/workbench/contract/sources/${id}/reader`); return [r.status, await r.text()]; };
ok(JSON.stringify(await wire(D.SRC_PRIVATE_A)) === JSON.stringify(await wire(missingId)), "and on the wire the answers are the same");
// a private-report claim: alice sees it, bob sees none of it
await setMode("alice"); await openSource(S(1));
ok((await text()).includes(D.PRIVATE_MARKER), "the owner sees her private-report claim in the source");
await setMode("bob"); await openSource(S(1));
ok(!(await text()).includes(D.PRIVATE_MARKER) && (await read("[data-testid=unplaced-claim]")).length === 1 && /^3 claims/.test((await read("[data-testid=claims-count]"))[0]), "bob sees none of it, and counts three claims, not four");

// ---- 5. acceptance 2 and 5: used in is the caller's own, two identities
await reset("alice");
await stub("/__link/alice/1", "POST"); await stub("/__link/bob/1", "POST");
await openSource(S(1));
let u = await used();
ok(u.length === 1 && /ALPHA/.test(u[0]) && !/BRAVO/.test(await text()) && /\b1\b/.test((await read("[data-testid=used-in-count]"))[0]), "alice's used-in lists her own document only: " + JSON.stringify(u));
await setMode("bob"); await openSource(S(1));
u = await used();
ok(u.length === 1 && /BRAVO/.test(u[0]) && !/ALPHA/.test(await text()), "bob's lists his own and shows nothing of alice's, counts included: " + JSON.stringify(u));
ok(/^\/documents\/d\/[0-9a-f-]{36}$/.test(await ev(`document.querySelector('[data-testid=used-in] a').getAttribute('href')`)), "a used-in link carries the document's opaque id, never its path");

// ---- 6. connections and topics
await reset("alice"); await openSource(S(1)); await waitFor(`document.querySelector('[data-testid=connections]')?.dataset.ready==='true'`);
const conns = await read("[data-testid=connection]");
ok(conns.length === 2 && /SRC-SHARED Source 2/.test(conns[0]) && /hidden/i.test(conns[1]) && !/SRC-SHARED Hidden/.test(conns[1]), "connections list the next source by title and a hidden one by its state only: " + JSON.stringify(conns));
ok(JSON.stringify(await read("[data-testid=topic]")) === JSON.stringify(["Flange", "Pump room notebook"]) && !(await text()).includes("THOUGHT-MARKER"), "topics are the entities and notebooks, and a thought is not shown");
await click(`document.querySelector('[data-testid=connection] a')`);
ok(await waitFor(`location.search==='?source=${S(2)}&from=source'`) && (await ready()) && /another source/.test((await read("[data-testid=head-opened]"))[0] ?? ""), "clicking a connection steps to that source, opened from 'another source'");

// ---- 7. actions
await reset("alice"); await openSource(S(1));
ok((await ev(`(()=>{const a=document.querySelector('[data-testid=act-original]');return a.getAttribute('href')+'|'+a.rel+'|'+a.target})()`)) === "https://example.org/s1|noopener noreferrer|_blank", "Open the original opens the source's own address in a new tab without the opener");
ok((await ev(`document.querySelector('[data-testid=act-second]').getAttribute('href')`)) === `/research/start?source=${S(1)}`, "Find a second source opens Start research with the source");
await click(T("act-second"));
ok(await waitFor(`document.querySelector('[data-testid=start-question]')?.value==='A second source for: SRC-SHARED Source 1'`), "the dialog is prefilled with the source's title");
await go(`/research/start?source=${D.SRC_PRIVATE_A}`);
ok(await waitFor(`/not available/.test(document.querySelector('[data-testid=start-from-source]')?.textContent||'')`) && (await ev(`document.querySelector('[data-testid=start-question]').value`)) === "", "a private source prefills nothing");
await noStore("the dialog");

// ---- 8. a different person on the page: nothing of the one before
await reset("alice"); await openSource(S(1));
ok((await text()).includes("The flange needs 12 Nm") && (await text()).includes(D.PRIVATE_MARKER), "alice reads the source, with her private-report claim");
await setMode("bob");
ok(await waitFor(`document.querySelector('[data-testid=avatar]')?.textContent==='BB'`, 45000), "bob arrives on the page without a reload (the shell's 30 s refresh)");
await sleep(1000);
ok(!(await text()).includes(D.PRIVATE_MARKER), "nothing of alice's is left on the page");

// ---- 8b. rwr-lib-saved-fid: the canvas's source page - two badges, dotted underline with its legend, Pin, Add to references..., Flag it
await reset("alice"); await scheme("light");
await openSource(S(1));
ok(await waitFor(`/0\.82/.test(document.querySelector('[data-testid=badge-credibility]')?.textContent||'')`), "Credibility is its own badge and carries the rating");
const bc = await ev(`(()=>{const c=document.querySelector('[data-testid=badge-credibility]'),u=document.querySelector('[data-testid=badge-currency]');return JSON.stringify({sep:c!==u&&!c.contains(u)&&!u.contains(c),cur:u.textContent,ct:c.title,ut:u.title,note:document.querySelector('[data-testid=badges-note]').textContent})})()`).then(JSON.parse);
ok(bc.sep && bc.cur === "Currency: Current" && bc.ct && bc.ut && bc.ct !== bc.ut && /Credibility is about the source/.test(bc.note), "Currency is a second badge, reads Current (the server returned an active source), each with its own reason");
ok((await ev(`getComputedStyle(document.querySelector('[data-testid=underline]')).textDecorationStyle`)) === "dotted", "the claim underline is dotted");
ok(/dotted underline/.test((await read("[data-testid=underline-legend]"))[0] ?? "") && await ev(`(()=>{const l=document.querySelector('[data-testid=underline-legend]'),c=document.querySelector('[data-testid=chunk]');return !!(l.compareDocumentPosition(c)&Node.DOCUMENT_POSITION_FOLLOWING)})()`), "a legend above the text says what the dotted underline is");
ok((await read("[data-testid=item-add]"))[0] === "Add to references…", "with no document locked the button reads Add to references…");
await click(T("item-add"));
ok(await waitFor(`document.querySelector('[data-testid=picker]') !== null`) && (await db()).pending.length === 0, "it asks which document and adds nothing until one is chosen");
await click("[...document.querySelectorAll('[data-testid=picker] button')].find(b=>b.textContent==='Cancel')"); await sleep(300);
await waitFor(`document.querySelector('[data-testid=item-pin]') && !document.querySelector('[data-testid=item-pin]').disabled`);
ok((await read("[data-testid=item-pin]"))[0] === "Pin", "Pin is offered");
await click(T("item-pin"));
ok(await waitFor(`document.querySelector('[data-testid=item-pin]')?.textContent==='Unpin' && document.querySelector('[data-testid=chip][data-key="source:${S(1)}"]')?.dataset.locked==='true'`), "Pin keeps the source's chip in Recently viewed (the chip's pin)");
await click(T("item-pin"));
ok(await waitFor(`document.querySelector('[data-testid=item-pin]')?.textContent==='Pin'`), "Unpin lets it drop off again");
await click(T("flag-open"));
ok(await waitFor(`/Nothing changes until it is decided/.test(document.querySelector('[data-testid=flag-dialog]')?.textContent||'')`) && (await stub("/__log")).filter((x) => x.url.includes("/flags")).length === 0, "Flag it opens the dialog and sends nothing yet");
await click(T("flag-reason-low_quality")); await click(T("flag-send"));
ok(await waitFor(`document.querySelector('[data-testid=flag-done]') !== null`) && (await stub("/__log")).filter((x) => x.method === "POST" && x.url.includes("/flags")).length === 1, "Flag it sends one flag for this source");
await view(400); await inner("source page with every button, the badges and the legend"); await view(1440);
await axe("source page, light"); await scheme("dark"); await axe("source page, dark"); await scheme("light");
await reset("alice", { lock: true });
await openSource(S(1));
await waitFor(`document.querySelector('[data-testid=item-add]') && !document.querySelector('[data-testid=item-add]').disabled`);
ok((await read("[data-testid=item-add]"))[0] === "Add to references" && /ALPHA Upgrading the CPU/.test((await attr("[data-testid=item-add]", "title"))[0]), "with a document locked it reads Add to references and names the document");
await click(T("item-add"));
ok(await waitFor(`/Added 1/.test(document.querySelector('[data-testid=source-cite-note]')?.textContent||'')`) && !(await ev(`!!document.querySelector('[data-testid=picker]')`)), "and adds at once, without asking");
await go(`/library?claim=${D.CLAIM_SHARED}`);
ok(await waitFor(`document.querySelector('[data-testid=item-add]') !== null`) && (await read("[data-testid=item-add]"))[0] === "Add to references", "a claim in the Library has the very same button");
await reset("alice"); await openSource(D.SRC_PRIVATE_A);
ok((await count0("[data-testid=flag-open]")) === 0 && (await read("[data-testid=badge-credibility]"))[0] === "Credibility: Not rated", "a private source offers no Flag it and says Not rated");
await noStore("the new buttons");

// ---- 9. no noise
ok(problems().length === 0, "no console error, warning or exception" + (problems().length ? " " + JSON.stringify(problems().slice(0, 3)) : ""));
console.log(`\n${passes} passed, ${fails} failed`);
ws.close();
process.exit(fails ? 1 : 0);
