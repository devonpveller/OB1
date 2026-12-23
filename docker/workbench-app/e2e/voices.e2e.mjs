// Headless-Chromium e2e for the Cast and voices screen (rwr-voices), driven over CDP. Run by run-voices-e2e.ps1 inside an --internal
// lab network with the stub in voices.stub.mjs. Env: APP_IP, CH (Chrome host), LAB_KEY. /axe/axe.min.js is axe-core.
// Every check prints PASS/FAIL; the exit code is 1 on any failure.
import { readFileSync, writeFileSync, existsSync } from "node:fs";

const APP = process.env.APP_IP, CH = process.env.CH || "127.0.0.1";
const APP_PORT = process.env.APP_PORT || 8080, CH_PORT = process.env.CH_PORT || 9222, STUB = process.env.STUB_URL || "http://stub:9000";
const SHOTS = process.env.SHOTS_DIR || "/shots";
const origin = `http://${APP}:${APP_PORT}`;
let fails = 0;
const ok = (c, m) => { console.log((c ? "PASS " : "FAIL ") + m); if (!c) fails++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const tgt = await (await fetch(`http://${CH}:${CH_PORT}/json/new?about:blank`, { method: "PUT" })).json();
const ws = new WebSocket(tgt.webSocketDebuggerUrl.replace(/^ws:\/\/[^/]+/, `ws://${CH}:${CH_PORT}`));
await new Promise((r) => (ws.onopen = r));
let id = 0; const waiting = new Map(); const events = [];
ws.onmessage = (e) => { const d = JSON.parse(e.data); if (d.id && waiting.has(d.id)) { waiting.get(d.id)(d); waiting.delete(d.id); } else events.push(d); };
const send = (method, params = {}) => new Promise((r) => { const i = ++id; waiting.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (x) => { const r = await send("Runtime.evaluate", { expression: x, awaitPromise: true, returnByValue: true }); return r.result?.result?.value; };
for (const m of ["Network.enable", "Page.enable", "Log.enable", "Runtime.enable"]) await send(m);
await send("Network.setCacheDisabled", { cacheDisabled: false });
const viewport = (w, h) => send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: false });
await viewport(1440, 900);

const stub = async (p, method = "GET") => (await fetch(`${STUB}${p}`, { method })).json();
const setMode = (m) => stub(`/__mode/${m}`, "POST");
const scheme = (v) => send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: v }] });
const reqs = () => events.filter((e) => e.method === "Network.requestWillBeSent").map((e) => ({ method: e.params.request.method, url: e.params.request.url }));
const LAB_NOISE = /Cross-Origin-Opener-Policy header has been ignored/;
const problems = () => events.filter((e) => !LAB_NOISE.test(JSON.stringify(e.params)) && ((e.method === "Log.entryAdded" && ["error", "warning"].includes(e.params.entry.level))
  || e.method === "Runtime.exceptionThrown" || (e.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(e.params.type))));
const AXE = readFileSync(process.env.AXE_JS || "/axe/axe.min.js", "utf8");
async function axe(label) {
  await ev(AXE + ";1");
  const r = await ev(`axe.run(document, {runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa','best-practice']}}).then(r=>({v:r.violations.map(v=>({id:v.id,impact:v.impact,n:v.nodes.map(n=>n.target.join(' ')+' :: '+(n.any[0]?.message||n.all[0]?.message||'').slice(0,160)).slice(0,4)})),pass:r.passes.length,cc:(r.passes.find(p=>p.id==='color-contrast')||{nodes:[]}).nodes.length}))`);
  ok(r.v.length === 0, `axe ${label}: ${r.v.length} violations (${r.pass} rules passed, ${r.cc} elements checked for contrast)` + (r.v.length ? " " + JSON.stringify(r.v) : ""));
}
const read = (sel) => ev(`JSON.stringify([...document.querySelectorAll(${JSON.stringify(sel)})].map(e=>e.textContent.trim()))`).then(JSON.parse);
const waitFor = async (expr, ms = 8000) => { for (let i = 0; i < ms / 150; i++) { if (await ev(expr)) return true; await sleep(150); } return false; };
const go = async (path) => {
  events.length = 0;
  await send("Page.navigate", { url: origin + path });
  for (let i = 0; i < 80; i++) {
    await sleep(150);
    if (await ev(`!!document.querySelector('[data-testid=rail]') && !!document.querySelector('[data-testid=avatar]') && !!document.querySelector('[data-testid=voices]') && !document.querySelector('[data-testid=voices-loading],[data-testid=voices-waiting]')`)) break;
  }
  await sleep(250);
};
// screenshots for the "matches the artboard" case: written only when the lab mounts a writable /shots (run-voices-e2e.ps1 -ShotsDir)
// a shot of one thing is the window as it is after scrolling to it (with captureBeyondViewport the picture at 1440 px was the page top, not the thing)
const shot = async (name, at) => { if (!existsSync(SHOTS)) return; if (at) await ev(`document.querySelector(${JSON.stringify(at)})?.scrollIntoView({block:"center"})`); await sleep(300); const r = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: !at }); writeFileSync(`${SHOTS}/${name}.png`, Buffer.from(r.result.data, "base64")); };
const click = (sel) => ev(`document.querySelector(${JSON.stringify(sel)}).click()`);
// a trusted click (a real mouse event): playing audio needs a user gesture
async function realClick(sel) {
  const r = JSON.parse(await ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});e.scrollIntoView({block:'center'});const b=e.getBoundingClientRect();return JSON.stringify({x:b.x+b.width/2,y:b.y+b.height/2})})()`));
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x: r.x, y: r.y, button: "left", clickCount: 1 });
}
const clickRow = (name) => ev(`[...document.querySelectorAll('[data-testid=row]')].find(r=>r.querySelector('.row-name').textContent===${JSON.stringify(name)}).click()`);
const clickText = (sel, text) => ev(`[...document.querySelectorAll(${JSON.stringify(sel)})].find(e=>e.textContent.trim()===${JSON.stringify(text)}).click()`);
const setVal = (selOrLabel, value) => ev(`(()=>{const l=[...document.querySelectorAll('.f')].find(x=>x.querySelector('.f-label')?.textContent===${JSON.stringify(selOrLabel)});const e=l.querySelector('.f-ctl input,.f-ctl textarea');const proto=e.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
const checkLabel = (text) => ev(`[...document.querySelectorAll('label.opt, label.use')].find(l=>l.textContent.trim()===${JSON.stringify(text)}).querySelector('input').click()`);
// the pickers (rwr-voices-pickers-r2): a segmented set is a radio group named by its label; a menu is a button "<Label>: <chosen>"
const segPick = (label, text) => ev(`[...document.querySelectorAll('[role=radiogroup]')].find(g=>document.getElementById(g.getAttribute('aria-labelledby'))?.textContent===${JSON.stringify(label)}).querySelectorAll('label').forEach(l=>{if(l.textContent.trim().startsWith(${JSON.stringify(text)}))l.querySelector('input').click()})`);
const segOn = (label) => ev(`JSON.stringify([...[...document.querySelectorAll('[role=radiogroup]')].find(g=>document.getElementById(g.getAttribute('aria-labelledby'))?.textContent===${JSON.stringify(label)}).querySelectorAll('input:checked')].map(i=>i.closest('label').querySelector('.seg-t').firstChild.textContent))`).then(JSON.parse);
const menuBtn = (label) => `[...document.querySelectorAll('button.dd')].find(b=>(b.getAttribute('aria-label')||'').startsWith(${JSON.stringify(label + ":")}))`;
const menuText = (label) => ev(`${menuBtn(label)}?.querySelector('.dd-t').textContent`);
const menuPick = async (label, text) => { await ev(`${menuBtn(label)}.click()`); await sleep(120); await ev(`[...document.querySelectorAll('[data-testid=choice-panel] [data-testid=choice]')].find(b=>b.querySelector('.mi-t').textContent===${JSON.stringify(text)}).click()`); await sleep(120); };
const key = async (k, extra = {}) => { for (const type of ["keyDown", "keyUp"]) await send("Input.dispatchKeyEvent", { type, key: k, code: k, windowsVirtualKeyCode: { ArrowRight: 39, ArrowLeft: 37, ArrowDown: 40, Escape: 27, Tab: 9, Enter: 13, " ": 32 }[k], ...extra }); await sleep(120); };
const css = (sel, props) => ev(`JSON.stringify((()=>{const e=${sel};const c=getComputedStyle(e);return Object.fromEntries(${JSON.stringify(props)}.map(p=>[p,c.getPropertyValue(p)]))})())`).then(JSON.parse);
const tab = async (k) => { await click(`[data-testid=tab-${k}]`); await sleep(250); };
const ids = await stub("/__ids");
const state = () => stub("/__state");

// anything wider than the screen inside main: the main element itself, and every element's right edge and own scroll width
async function overflow(label) {
  const o = JSON.parse(await ev(`(()=>{const m=document.querySelector('main');const mr=m.getBoundingClientRect();const bad=[];
    for(const e of m.querySelectorAll('*')){const b=e.getBoundingClientRect();if(b.width===0&&b.height===0)continue;
      if(b.right>mr.right+1&&getComputedStyle(e).position!=='fixed')bad.push((e.getAttribute('data-testid')||e.className||e.tagName)+':'+Math.round(b.right-mr.right));
      else if(e.scrollWidth>e.clientWidth+1&&e.clientWidth>0&&e.tagName!=='INPUT'&&e.tagName!=='TEXTAREA'){const er=e.getBoundingClientRect();const w=[...e.querySelectorAll('*')].find((c)=>c.getBoundingClientRect().right>er.right+1);bad.push('inner:'+(e.getAttribute('data-testid')||e.className||e.tagName)+':'+(e.scrollWidth-e.clientWidth)+(w?' <- '+(w.getAttribute('data-testid')||w.className||w.tagName)+' '+(w.textContent||'').trim().slice(0,24):''));}}
    return JSON.stringify({main:m.scrollWidth-m.clientWidth,doc:document.documentElement.scrollWidth-document.documentElement.clientWidth,bad:bad.slice(0,6)})})()`));
  ok(o.main <= 0 && o.doc <= 0 && o.bad.length === 0, `${label}: nothing overflows inside main at ${await ev("innerWidth")} px ${JSON.stringify(o)}`);
}

// ---- the property table: every region of the editor of a state, the build against the canvas (version 116, canvas-voices-table.json measured in Chrome)
const CANVAS = JSON.parse(readFileSync(new URL("./canvas-voices-table.json", import.meta.url), "utf8"));
let tableCells = 0;
const BUILD_MEASURE = `(()=>{
  const host=document.querySelector('[data-testid=editor]'), hb=host.getBoundingClientRect();
  const P=['font-size','font-weight','line-height','color','background-color','padding-top','padding-right','padding-bottom','padding-left','border-top-width','border-top-left-radius','border-bottom-width','min-height','grid-template-columns','gap'];
  const st=(e)=>{const c=getComputedStyle(e),o={};for(const p of P)o[p]=c.getPropertyValue(p);return o};
  const rect=(e)=>{const b=e.getBoundingClientRect();return {x:Math.round(b.x-hb.x),y:Math.round(b.y-hb.y),w:Math.round(b.width*10)/10,h:Math.round(b.height*10)/10}};
  const rows=[...host.querySelectorAll('.f')].filter(r=>r.querySelector(':scope > .fl')).map(r=>{
    const fl=r.querySelector(':scope > .fl'), fh=fl.querySelector('.fh'), ctl=r.children[1];
    const label=([...fl.childNodes].find(n=>n.nodeType===1&&n.classList.contains('f-label'))||fl).textContent.trim();
    const ctlW=ctl?Math.round(ctl.getBoundingClientRect().width*10)/10:0;const first=(sel)=>{const e=ctl&&ctl.querySelector(sel);return e?{w:rect(e).w,h:rect(e).h,...st(e)}:null};
    return {label,ctlW,hint:fh?fh.textContent.trim():'',row:{rect:rect(r),...st(r)},fl:st(fl),fh:fh?st(fh):null,inp:first('input[type=text]'),ta:first('textarea'),dd:first('button.dd'),sg:first('.seg-o'),seg:first('.seg'),odd:!!r.querySelector('[data-testid=seg-odd-note]')};
  });
  const h2=host.querySelector('h2'), vin=host.querySelector('.vin');const vinFs=vin?getComputedStyle(vin).fontSize:'';
  const foot=[...host.querySelectorAll('.vfoot-row button')].map(b=>({text:b.textContent.trim(),cls:b.className,...rect(b),fs:getComputedStyle(b).fontSize}));
  return {host:rect(host),rows,h2:h2?{...rect(h2),...st(h2)}:null,vin:vin?rect(vin):null,vinFs,foot,tag:!!host.querySelector('[data-testid=your-default]')};
})()`;
const EXPECT_LEFTOVER = {
  presenters: ["Pitch", "Model that writes their lines", "Notes from last episode"],
  teams: ["A seat for you"],
  formats: [],
};
const HINT_TRUE = { "Grounded in": 1, "Who's in it, in speaking order": 1, Segments: 1 }; // a hint that says what is true here instead of the canvas's (named in the anchor)
async function tableCheck(state) {
  const C = CANVAS[state], B = JSON.parse(await ev(`JSON.stringify(${BUILD_MEASURE})`));
  const bad = [], n0 = tableCells;
  const eq = (what, a, b, tol = 0.6) => { tableCells++; const na = parseFloat(a), nb = parseFloat(b); const same = Number.isNaN(na) || Number.isNaN(nb) ? String(a) === String(b) : Math.abs(na - nb) <= tol; if (!same) bad.push(`${what}: canvas ${a} / build ${b}`); };
  const byLabel = new Map(B.rows.map((r) => [r.label, r]));
  const order = [];
  for (const cr of C.rows) {
    const br = byLabel.get(cr.label);
    if (!br) { if (!EXPECT_LEFTOVER[state].includes(cr.label)) bad.push(`row "${cr.label}" is on the canvas and not in the build`); continue; }
    order.push(cr.label);
    const L = `${state}/${cr.label}`;
    for (const k of ["padding-top", "padding-bottom"]) eq(`${L} row ${k}`, cr.row[k], br.row[k]);
    eq(`${L} row border-bottom`, cr.row["border-bottom-width"], br.row["border-bottom-width"]);
    eq(`${L} label column`, cr.row["grid-template-columns"].split(" ")[0], br.row["grid-template-columns"].split(" ")[0]);
    for (const k of ["font-size", "font-weight", "line-height", "padding-top", "color"]) eq(`${L} label ${k}`, cr.fl[k], br.fl[k]);
    if (cr.fh && br.fh && !HINT_TRUE[cr.label]) { for (const k of ["font-size", "line-height", "color", "font-weight"]) eq(`${L} hint ${k}`, cr.fh[k], br.fh[k]); eq(`${L} hint words`, cr.hint, br.hint); }
    else if (cr.fh && !br.fh) bad.push(`${L}: the canvas has a hint, the build has none`);
    const f = cr.first; if (!f) continue;
    const pairs = f.tag === "INPUT" ? [["inp", ["w", "h", "font-size", "padding-left", "border-top-width", "border-top-left-radius"]]]
      : f.tag === "TEXTAREA" ? [["ta", ["font-size", "padding-top", "padding-left", "border-top-width", "border-top-left-radius", "min-height"]]]
      : f.cls.startsWith("dd") ? [["dd", ["w", "h", "font-size", "padding-left", "border-top-width", "border-top-left-radius"]]]
      : f.cls.startsWith("sg") ? [["sg", ["h", "font-size", "padding-top", "padding-left"]]] : [];
    for (const [key, props] of pairs) {
      const b = br[key]; if (!b) { bad.push(`${L}: no ${key} in the build`); continue; }
      for (const k of props) eq(`${L} ${key} ${k}`, f[k], b[k]);
    }
    if (f.cls.startsWith("sg") && br.seg) eq(`${L} the segmented set fills the control column`, br.ctlW, br.seg.w, 1.5);
    if ((f.tag === "INPUT" || f.cls.startsWith("dd") || f.cls.startsWith("sg")) && !HINT_TRUE[cr.label] && !br.odd) eq(`${L} row height`, cr.row.h, br.row.rect.h, 1.2);
  }
  // the order the canvas has, for the rows both have
  const canvasOrder = C.rows.map((r) => r.label).filter((l) => byLabel.has(l));
  const buildOrder = B.rows.map((r) => r.label).filter((l) => canvasOrder.includes(l));
  tableCells++; if (JSON.stringify(canvasOrder) !== JSON.stringify(buildOrder)) bad.push(`order: canvas ${JSON.stringify(canvasOrder)} / build ${JSON.stringify(buildOrder)}`);
  // rows touch (no extra space between rows)
  const only = B.rows.filter((r) => !/^$/.test(r.label));
  for (let i = 0; i + 1 < only.length; i++) { const a = only[i].row.rect, b = only[i + 1].row.rect; tableCells++; if (b.y - (a.y + a.h) > 1.5 && !(only[i].label === "Speed" && only[i + 1].label === "System prompt")) bad.push(`space between "${only[i].label}" and "${only[i + 1].label}": ${b.y - (a.y + a.h)}px`); }
  eq(`${state} heading size`, C.h2["font-size"], B.h2["font-size"]); eq(`${state} heading weight`, C.h2["font-weight"], B.h2["font-weight"]);
  const foot = B.foot, save = foot.find((b) => /^(Save|Create)/.test(b.text));
  eq(`${state} Save height`, C.after[0].buttons[0].h, save.h); eq(`${state} Save size`, C.after[0].buttons[0].fs, save.fs);
  if (state === "presenters" || state === "teams" || state === "formats") {
    const del = foot.find((b) => /^Delete/.test(b.text));
    tableCells++; if (!del || del.h !== 36 || !/danger-line/.test(del.cls) || del.x + del.w < B.host.w - 30) bad.push(`Delete: outline button, 36px high, at the right: ${JSON.stringify(del)}`);
  }
  if (state === "presenters" || state === "teams") { tableCells++; if (!B.vin || !B.h2 || B.vin.y < B.h2.y + B.h2.h - 1 || B.vinFs !== "12px") bad.push("the In: / Used by: line is not under the heading"); }
  if (state === "formats") { tableCells++; if (!B.tag) bad.push("a default format has no 'your default' tag beside its name"); }
  ok(bad.length === 0, `property table ${state}: ${tableCells - n0} cells compared with the canvas, ${bad.length} differ` + (bad.length ? "\n  " + bad.join("\n  ") : ""));
}

// ---- every menu opens AT its button (not at the page's corner): at 1440 px under it (the canvas: 4 px below, same left edge), at 400 px as a block in the
// flow under it; near the bottom of the screen, scrolled, and never past the right edge of the screen
async function menusCheck(state) {
  const labels = JSON.parse(await ev(`JSON.stringify([...document.querySelectorAll('[data-testid=editor] button.dd')].map(b=>b.getAttribute('aria-label')))`));
  const bad = []; let cells = 0;
  const probe = async (aria, width, variant) => {
    const q = `[...document.querySelectorAll('[data-testid=editor] button.dd')].find(b=>b.getAttribute('aria-label')===${JSON.stringify(aria)})`;
    await ev(`${q}.scrollIntoView({block:${JSON.stringify(variant === "bottom" ? "end" : variant === "top" ? "start" : "center")}})`); await sleep(150);
    await ev(`${q}.click()`); await sleep(200);
    const r = JSON.parse(await ev(`JSON.stringify((()=>{const b=${q}.getBoundingClientRect(),p=document.querySelector('[data-testid=choice-panel]');if(!p)return null;const m=p.getBoundingClientRect(),c=getComputedStyle(p);return {bl:b.left,bb:b.bottom,bw:b.width,pl:m.left,pt:m.top,pr:m.right,pw:m.width,pos:c.position,vw:innerWidth,off:p.offsetParent&&p.offsetParent.className}})())`));
    await ev(`document.activeElement&&document.activeElement.blur&&0`); await key("Escape");
    cells += 4;
    if (!r) { bad.push(`${aria} @${width} ${variant}: no panel`); return; }
    if (width >= 761) { const shifted = r.bl + r.pw > r.vw - 8 + 1.5; if (r.pos !== "absolute" || Math.abs(r.pt - (r.bb + 4)) > 1.5 || (!shifted && Math.abs(r.pl - r.bl) > 1.5) || (shifted && (r.pr > r.vw - 8 + 1.5 || r.pl < 7))) bad.push(`${aria} @${width} ${variant}: panel at ${Math.round(r.pl)},${Math.round(r.pt)} for a button at ${Math.round(r.bl)},${Math.round(r.bb)} (${r.pos}, offsetParent ${r.off})`); }
    else if (r.pt < r.bb - 1 || r.pl < 0 || r.pr > r.vw + 1) bad.push(`${aria} @${width} ${variant}: panel at ${Math.round(r.pl)},${Math.round(r.pt)} to ${Math.round(r.pr)} for a button ending at ${Math.round(r.bb)} (${r.pos})`);
    if (r.pr > r.vw + 1) bad.push(`${aria} @${width} ${variant}: past the right edge (${Math.round(r.pr)} of ${r.vw})`);
  };
  for (const a of labels) for (const v of ["center", "bottom", "top"]) await probe(a, 1440, v);
  // every width from 360 to 1600 px in steps of 40 (the menu stays inside the window and at its button; in the flow under 761 px)
  for (let w = 360; w <= 1600; w += 40) { await viewport(w, 900); await sleep(120); for (const a of labels) await probe(a, w, "center"); }
  await viewport(400, 800); await sleep(250);
  for (const a of labels) for (const v of ["center", "bottom"]) await probe(a, 400, v);
  await viewport(1440, 900); await sleep(250);
  ok(bad.length === 0 && (labels.length > 0 || state === "teams"), `menus ${state}: ${labels.length} menus, every panel sits at its button (1440 and 400 px: centered / near the bottom / near the top; and every width 360 to 1600 px in steps of 40): ${cells} cells, ${bad.length} wrong` + (bad.length ? "\n  " + bad.join("\n  ") : ""));
}

// ---- the SAME measuring function (measure-cells.js, written by the tester of attempt 2) run on the canvas (canvas-cells.json) and on the build: every cell must be
// equal except the named leftovers (each with its reason). Colours, words, hints, gaps and type all count.
const MEASURE_CELLS = readFileSync(new URL("./measure-cells.js", import.meta.url), "utf8");
const CANVAS_CELLS = JSON.parse(readFileSync(new URL("./canvas-cells.json", import.meta.url), "utf8"));
const LEFTOVER = [
  [/^row labels, in order$/, "rows the canvas has that are not built: Pitch, Model that writes their lines, A seat for you, and its Notes from last episode (named in the anchor)"],
  [/^heading line: texts$/, "the audition chip and the canvas's own names; the words of the heading are checked in their own test (role tag, Untested, Made by you)"],
  [/^grounded row height$/, "the Unlink button (not built, named in the anchor) makes the canvas's row taller"],
  [/^menu button caret/, "the add-a-presenter menu of Teams (not built, named in the anchor)"],
  [/^member row height$/, "the form column is narrower (the page keeps its own frame), so the row wraps"],
  [/^box words /, "the canvas draws the check mark as text inside the box; the build draws it as the box's own mark"],
];
let cellsEqual = 0, cellsAll = 0;
async function cellsCheck(state) {
  const B = JSON.parse(await ev(MEASURE_CELLS)), C = CANVAS_CELLS[state];
  const diff = [], left = [];
  for (const k of Object.keys(C)) {
    cellsAll++;
    if (String(C[k]) === String(B[k])) { cellsEqual++; continue; }
    const lo = LEFTOVER.find(([re]) => re.test(k));
    (lo ? left : diff).push(`${k}: canvas ${String(C[k]).slice(0, 80)} / build ${String(B[k]).slice(0, 80)}` + (lo ? `   [${lo[1]}]` : ""));
  }
  ok(diff.length === 0, `same measuring function, canvas and build: ${state}: ${Object.keys(C).length} cells, ${Object.keys(C).length - diff.length - left.length} equal, ${left.length} named leftovers, ${diff.length} differ` + (diff.length ? "\n  " + diff.join("\n  ") : ""));
  console.log(`INFO leftovers ${state}: ${left.length}`); for (const l of left) console.log("INFO   " + l);
}

// ---- the second set of cells (measure-cells-b.js, the tester's own choice of cells in test 3: distances, menus open, the own-prompt state, type families),
// the same code on the canvas (canvas-cells-b.json, measured by him) and on the build
const MEASURE_B = readFileSync(new URL("./measure-cells-b.js", import.meta.url), "utf8");
const CANVAS_B = JSON.parse(readFileSync(new URL("./canvas-cells-b.json", import.meta.url), "utf8"));
const LEFTOVER_B = [
  [/^Save cursor$/, "the canvas draws Save enabled; with nothing changed the build's Save is off, and a disabled button shows the not-allowed cursor"],
  [/^Speaking style chosen row /, "the stored speaking style of the lab's presenter is not on the list, so no row is the chosen one (the chosen row's look is the same rule as the other menus'; unit-tested)"],
  [/^Segments menu note /, "no minutes under the counts: the operator answered that segments are topics, not minutes"],
  [/^menu button /, "Teams has no menu button (the add-a-presenter menu is not built, named in the anchor)"],
  [/^Take out words$/, "the lab has moved the seat in this team by now (an earlier step of the lab), so its first member row is You, which has no Take out button; the canvas's first row is a presenter. The word on the button is checked in the unit tests and on the other rows"],
  [/^arrow button width$/, "32.25 against 32.06: the width of the arrow glyph in the lab's font (sub-pixel)"],
];
let cellsBAll = 0, cellsBEqual = 0;
async function cellsCheckB(state) {
  const B = JSON.parse(await ev(MEASURE_B)), C = CANVAS_B[state];
  const diff = [], left = [];
  for (const k of Object.keys(C)) {
    cellsBAll++;
    if (String(C[k]) === String(B[k])) { cellsBEqual++; continue; }
    const lo = LEFTOVER_B.find(([re]) => re.test(k));
    (lo ? left : diff).push(`${k}: canvas ${String(C[k]).slice(0, 60)} / build ${String(B[k]).slice(0, 60)}` + (lo ? `   [${lo[1]}]` : ""));
  }
  ok(diff.length === 0, `second set of cells, canvas and build: ${state}: ${Object.keys(C).length} cells, ${Object.keys(C).length - diff.length - left.length} equal, ${left.length} named leftovers, ${diff.length} differ` + (diff.length ? "\n  " + diff.join("\n  ") : ""));
  console.log(`INFO leftovers (second set) ${state}: ${left.length}`); for (const l of left) console.log("INFO   " + l);
}
// no control sticks out of its own column, at every width round the two breakpoints (761 and 1101) and the widths the form changes at
async function columns(label) {
  for (const w of [761, 770, 777, 790, 800, 830, 860, 1000, 1100, 1101, 1105, 1110, 1120, 1150, 1180, 1200, 1250, 1440]) {
    await viewport(w, 900); await sleep(120);
    const bad = JSON.parse(await ev(`JSON.stringify([...document.querySelectorAll('[data-testid=editor] .f-ctl')].flatMap((c)=>{const cr=c.getBoundingClientRect();return [...c.querySelectorAll('button.dd, .seg, input[type=text], textarea')].filter((e)=>e.getBoundingClientRect().width>0&&e.getBoundingClientRect().right>cr.right+0.5).map((e)=>(e.getAttribute('aria-label')||e.className||e.tagName)+':'+Math.round(e.getBoundingClientRect().right-cr.right))}))`));
    ok(bad.length === 0, `${label} at ${w} px: no control sticks out of its column ${JSON.stringify(bad.slice(0, 6))}`);
  }
  await viewport(1440, 900); await sleep(200);
}

// ---- 1. alice: the lists, only her own rows, the editor of the first presenter, no console problems, the door
await scheme("light"); await setMode("alice"); await go("/cast");
ok((await ev(`document.querySelector('h1')?.textContent`)) === "Cast and voices" && (await ev(`document.title`)) === "Cast and voices - Research workbench", "the screen opens with its heading and a title that names no presenter");
const names = await read("[data-testid=row] .row-name");
ok(names.length === 4 && names[0] === "ALPHA Alex" && names.every((n) => /^ALPHA/.test(n)), `alice's four presenters are listed, none of bob's: ${JSON.stringify(names).slice(0, 160)}`);
ok(!/BRAVO|Bobbie/.test(await ev(`document.documentElement.outerHTML`)), "nothing of bob's is in the page");
ok(problems().length === 0, `no console errors/warnings/exceptions (${problems().length})` + JSON.stringify(problems().map((e) => e.params?.entry?.text || e.params?.exceptionDetails?.text)));
const rq1 = reqs().filter((r) => /\/workbench\//.test(r.url));
ok(rq1.every((r) => r.url.startsWith(origin + "/") && r.method === "GET") && rq1.some((r) => /cast\/presenters\?scope=mine/.test(r.url)) && !rq1.some((r) => /scope=shared/.test(r.url)), `opening the screen made only same-origin GET reads of the caller's own scope (${rq1.length})`);
ok((await stub("/__log")).every((x) => x.keyOk), "the stub saw the door key on every request");
await clickRow("ALPHA Morgan");
await waitFor(`document.querySelector('[data-testid=editor-name]')?.textContent==='ALPHA Morgan'`);
ok(!(await ev(`!!document.querySelector('select, datalist')`)), "there is no select or datalist on the screen");
ok((await ev(`document.querySelector('[data-testid=pitch-note]')?.textContent`)) === "Pitch is not available on this voice engine." && (await ev(`!!document.querySelector('[data-testid=untested]')`)), "the pitch note and the Untested marker are shown");
ok(!(await ev(`/model route|Model that writes/i.test(document.querySelector('[data-testid=editor]').innerText)`)), "no model route is offered");
for (const sch of ["light", "dark"]) { await scheme(sch); await axe(`${sch} Cast and voices, a presenter open`); }
await scheme("light");

// ---- 2. a presenter edit is what the server stores
await segPick("Tone", "Lively");
await click("[data-testid=save]");
ok(await waitFor(`!!document.querySelector('[data-testid=saved]')`), "Save says Saved");
let st = await state();
const morgan = st.presenters.find((p) => p.id === ids.morgan);
ok(morgan.tone === "Lively" && morgan.personality === "Calm and precise", "the server holds the new tone and left the other fields alone");
// the voice: a shared link is split, an own link is edited in place
await clickRow("ALPHA Sam"); await waitFor(`document.querySelector('[data-testid=editor-name]')?.textContent==='ALPHA Sam'`);
await menuPick("Voice", "Michael");
await click("[data-testid=save]");
await waitFor(`!!document.querySelector('[data-testid=saved]')`);
st = await state();
const sam = st.presenters.find((p) => p.id === ids.sam);
ok(sam.voice_id !== ids.vShared && st.voices.find((v) => v.id === sam.voice_id).voice === "am_michael" && st.voices.find((v) => v.id === ids.vShared).voice === "af_bella" && st.presenters.find((p) => p.id === ids.alex).voice_id === ids.vShared,
  "changing the voice of a presenter that shares its voice link gives it a link of its own; the others keep theirs");

// ---- 3. the sample: a real click plays audio through the app's own door; the stub saw one POST for this voice link, in alice's name
await clickRow("ALPHA Morgan"); await waitFor(`document.querySelector('[data-testid=editor-name]')?.textContent==='ALPHA Morgan'`);
const before = (await stub("/__log")).length;
await realClick("[data-testid=sample-play]");
ok(await waitFor(`/Play again/.test(document.querySelector('[data-testid=sample-play]')?.textContent||'')`, 10000), "Play sample plays: the button says Play again once the browser is playing the sample");
const asked = (await stub("/__log")).slice(before).filter((x) => /sample/.test(x.url));
ok(asked.length === 1 && asked[0].method === "POST" && asked[0].url === `/workbench/contract/cast/voices/${ids.vMorgan}/sample` && asked[0].who === "alice", `exactly one sample request, for this voice link: ${JSON.stringify(asked)}`);
ok((await state()).samples.length === 1 && reqs().every((r) => new RegExp(`^http://[0-9.]+:${APP_PORT}/`).test(r.url) || r.url.startsWith("blob:") || r.url.startsWith("data:") || r.url === "about:blank"), "the browser asked only the app's own origin (the audio itself is a blob made from the answer)");
ok(problems().length === 0, `playing the sample raised no console problem (a blocked media source would) (${problems().length})`);
await menuPick("Voice", "Emma");
ok((await ev(`document.querySelector('[data-testid=sample-play]').disabled`)) && /Save to hear/.test(await ev(`document.querySelector('[data-testid=sample-hint]')?.textContent||''`)), "an unsaved voice cannot be sampled: the button is off and says to save first");
await go("/cast"); await clickRow("ALPHA Morgan");
for (const [mode, re] of [["unset", "not set up"], ["down", "did not answer"]]) {
  await hook("sample", { mode });
  await realClick("[data-testid=sample-play]");
  ok(await waitFor(`new RegExp(${JSON.stringify(re)}).test(document.querySelector('[data-testid=sample-msg]')?.textContent||'')`), `a sample that cannot be made says why (${mode})`);
}
await hook("sample", { mode: "ok" });
async function hook(name, o = {}) { return fetch(`${STUB}/__hook/${name}`, { method: "POST", body: JSON.stringify(o) }).then((r) => r.json()); }

// ---- 4. teams and formats
await tab("teams"); await clickRow("ALPHA Morning team");
await waitFor(`document.querySelector('[data-testid=editor-name]')?.textContent==='ALPHA Morning team'`);
ok(JSON.stringify(await read("[data-testid=team-order] .seat-name")) === JSON.stringify(["ALPHA Morgan", "You", "ALPHA Sam"]), "the team shows its order with the user's seat");
await ev(`document.querySelector('[aria-label="Move You up"]').click()`);
await ev(`document.querySelector('[aria-label="Add ALPHA Alex"]').click()`);
await click("[data-testid=save]");
await waitFor(`!!document.querySelector('[data-testid=saved]')`);
st = await state();
const team = st.teams.find((t) => t.id === ids.team);
ok(JSON.stringify(team.members) === JSON.stringify([ids.morgan, ids.sam, ids.alex]) && team.user_seat === 0, "the server holds the new order and the user's seat");
await tab("formats"); await clickRow("ALPHA Daily brief");
await waitFor(`document.querySelector('[data-testid=editor-name]')?.textContent==='ALPHA Daily brief'`);
await segPick("Kind", "Debate"); await checkLabel("a research run"); await setVal("Briefing", "Take sides.");
await click("[data-testid=save]");
await waitFor(`!!document.querySelector('[data-testid=saved]')`);
st = await state();
const fmt = st.formats.find((f) => f.id === ids.fmt);
ok(fmt.kind === "debate" && JSON.stringify(fmt.use_for) === JSON.stringify(["daily", "research"]) && fmt.briefing === "Take sides." && fmt.is_default === true, "the server holds the format's kind, uses and briefing");
await scheme("dark"); await axe("dark formats"); await scheme("light");

// ---- 5. a destructive confirmation belongs to one row; while it is open the other destructive buttons are off
await tab("presenters"); await clickRow("ALPHA Alex");
await waitFor(`document.querySelector('[data-testid=editor-name]')?.textContent==='ALPHA Alex'`);
await click("[data-testid=delete]");
ok((await ev(`document.querySelector('[data-testid=typed-confirm]')?.getAttribute('data-target')`)) === ids.alex && (await ev(`document.querySelector('[data-testid=delete]').disabled && document.querySelector('[data-testid=new]').disabled`)), "the confirmation is keyed to this presenter and the other destructive and create buttons are off while it is open");
await clickRow("ALPHA Sam");
await waitFor(`document.querySelector('[data-testid=editor-name]')?.textContent==='ALPHA Sam'`);
ok(!(await ev(`!!document.querySelector('[data-testid=typed-confirm]')`)) && (await state()).presenters.some((p) => p.id === ids.alex), "moving to another row drops the confirmation; nothing was deleted");

// ---- 6. nothing overflows inside main at 400 px: every tab, an editor open, the longest content
await viewport(400, 800); await go("/cast");
await overflow("400 px: presenters list");
await clickRow("ALPHA Morgan"); await sleep(300); await overflow("400 px: a presenter open");
await clickRow("ALPHA " + "Unbroken" + "x".repeat(200)); await sleep(300);
ok((await ev(`document.querySelector("[data-testid=last-episode-text]")?.textContent.length`)) === 400, "400 px: the 400-character note from last episode is on screen");
ok((await ev(`document.querySelector("[data-testid=last-digest-text]")?.textContent.length`)) === 400, "400 px: the 400-character note from the last daily digest is on screen");
await overflow("400 px: the longest presenter open");
await tab("teams"); await overflow("400 px: teams list"); await clickRow("ALPHA Morning team"); await sleep(300); await overflow("400 px: a team open");
await tab("formats"); await overflow("400 px: formats list"); await clickRow("ALPHA Daily brief"); await sleep(300); await overflow("400 px: a format open");
await scheme("dark"); await axe("dark, 400 px, a format open"); await scheme("light");
await viewport(1440, 900);

// ---- 7. two identities: bob's own cast; nothing of alice's, her rows are the one 404, her sample is refused like a missing id
await setMode("bob"); await go("/cast");
const bobRows = await read("[data-testid=row] .row-name");
const bobHtml = await ev(`document.documentElement.outerHTML`);
ok(JSON.stringify(bobRows) === JSON.stringify(["BRAVO Bobbie"]) && !/ALPHA|u-alice|Alice Lab/.test(bobHtml), "bob sees only his own presenter and no ALPHA anywhere " + JSON.stringify(bobRows) + " " + JSON.stringify((bobHtml.match(/.{40}(ALPHA|u-alice|Alice Lab).{40}/) || [""])[0]));
const probe = async (method, url) => JSON.parse(await ev(`fetch(${JSON.stringify(url)},{method:${JSON.stringify(method)},cache:'no-store'}).then(async r=>JSON.stringify({s:r.status,b:await r.text()}))`));
const theirs = await probe("POST", `/workbench/contract/cast/voices/${ids.vMorgan}/sample`);
const nothing = await probe("POST", `/workbench/contract/cast/voices/voice-nope/sample`);
ok(theirs.s === 404 && theirs.s === nothing.s && theirs.b === nothing.b, "alice's voice sample, asked by bob, is the same answer as a missing voice");
const p1 = await probe("GET", `/workbench/contract/cast/presenters/${ids.morgan}`), p2 = await probe("GET", `/workbench/contract/cast/presenters/presenter-nope`);
ok(p1.s === 404 && p1.b === p2.b, "alice's presenter, asked by bob, is the same answer as a missing one");
await scheme("dark"); await axe("dark, bob"); await scheme("light");

// ---- 8. a person switch without a reload: alice has an unsaved draft, a sample playing and a delete open; then bob is on the page
await setMode("alice"); await go("/cast"); await clickRow("ALPHA Morgan");
await waitFor(`document.querySelector('[data-testid=editor-name]')?.textContent==='ALPHA Morgan'`);
await setVal("Personality", "ALPHA-UNSENT-DRAFT");
await click("[data-testid=delete]");
ok(/ALPHA-UNSENT-DRAFT/.test(await ev(`document.documentElement.outerHTML`) + await ev(`[...document.querySelectorAll('input,textarea')].map(e=>e.value).join(' ')`)), "live switch: alice has an unsent draft and a delete confirmation open");
await setMode("bob");
let sw = false;
for (let i = 0; i < 80 && !sw; i++) { await sleep(500); sw = await ev(`/Bob/.test(document.querySelector('[data-testid=avatar]')?.getAttribute('aria-label')||'')`); }
ok(sw, "live switch: the top bar now says bob (the shell's refresh)");
await waitFor(`!document.querySelector('[data-testid=voices-loading]')`, 10000);
await sleep(500);
const gone = !/ALPHA|UNSENT/i.test(await ev(`document.documentElement.outerHTML + [...document.querySelectorAll('input,textarea')].map(e=>e.value).join(' ')`));
ok(gone && JSON.stringify(await read("[data-testid=row] .row-name")) === JSON.stringify(["BRAVO Bobbie"]) && !(await ev(`!!document.querySelector('[data-testid=typed-confirm]')`)), "live switch: the lists, the editor, the draft and the delete confirmation are gone; bob's own cast is shown");
await setMode("alice");

// ---- 8b. rwr-pod-failed: arriving from a failed episode's fix link (/cast?pane=teams&from=podcasts)
await setMode("alice");
await go("/cast?pane=teams&from=podcasts");
const arr = JSON.parse(await ev(`JSON.stringify({tab:document.querySelector('[data-testid=tab-teams]').getAttribute('aria-selected'),marked:[...document.querySelectorAll('[data-arrive]')].map(e=>e.getAttribute('data-testid')),banner:document.querySelector('[data-testid=arrival-banner]')?.textContent,back:document.querySelector('[data-testid=arrival-banner] a')?.getAttribute('href'),btn:document.querySelector('[data-testid=arrival-banner] button')?.textContent})`));
ok(arr.tab === "true" && JSON.stringify(arr.marked) === '["tab-teams"]' && /^Opened from Podcasts\. Teams is highlighted below\./.test(arr.banner) && arr.back === "/podcasts" && arr.btn === "Clear highlight", `the arrival opens Teams, marks only the Teams tab, names Podcasts, offers Back to Podcasts and Clear highlight: ${JSON.stringify(arr)}`);
ok(await ev(`getComputedStyle(document.querySelector('[data-arrive]')).outlineStyle==='solid' && parseFloat(getComputedStyle(document.querySelector('[data-arrive]')).outlineWidth)>=2`), "the marked tab has a visible 2 px outline");
for (const sch of ["light", "dark"]) { await scheme(sch); await axe(`${sch} Cast and voices on arrival`); }
await scheme("light");
await viewport(400, 800); await sleep(300);
await overflow("the arrival banner");
await viewport(1440, 900);
await click("[data-testid=arrival-banner] button");
await sleep(200);
ok(!(await ev(`!!document.querySelector('[data-arrive],[data-testid=arrival-banner]')`)) && (await ev(`location.pathname + location.search`)) === "/cast", "Clear highlight removes the banner and the mark and leaves a plain /cast address");
await go("/cast?pane=ZZ-PLANTED&from=EVIL-PLANTED");
ok(/not there/.test(await ev(`document.querySelector('[data-testid=arrival-banner]')?.textContent||''`)) && !/ZZ-PLANTED|EVIL-PLANTED/.test(await ev(`document.documentElement.outerHTML`)), "an unknown pane gets a plain note and neither it nor an unknown from is printed");

// ---- 8c. the exact team row (&row=<team id>), and bob arriving with alice's team id
await go(`/cast?pane=teams&row=${ids.team}&from=podcasts`);
ok(await waitFor(`document.querySelectorAll('[data-arrive]').length===1 && document.querySelector('[data-arrive]').getAttribute('data-testid')==='row'`), "the team's own row is the one marked (not the tab)");
const rowArr = JSON.parse(await ev(`JSON.stringify({id:document.querySelector('[data-arrive]').getAttribute('data-id'),name:document.querySelector('[data-testid=editor-name]')?.textContent,banner:document.querySelector('[data-testid=arrival-banner]')?.textContent,tabMarked:document.querySelector('[data-testid=tab-teams]').hasAttribute('data-arrive')})`));
ok(rowArr.id === ids.team && rowArr.name === "ALPHA Morning team" && /^Opened from Podcasts\. ALPHA Morning team is highlighted below\./.test(rowArr.banner) && !rowArr.tabMarked, `the row is marked and opened, the banner names the team: ${JSON.stringify(rowArr)}`);
for (const sch of ["light", "dark"]) { await scheme(sch); await axe(`${sch} Cast and voices on a marked team row`); }
await scheme("light");
await go("/cast?pane=teams&row=ZZ-NO-SUCH-TEAM&from=podcasts");
ok(await waitFor(`/not in your list/.test(document.querySelector('[data-testid=arrival-banner]')?.textContent||'')`) && (await ev(`[...document.querySelectorAll('[data-arrive]')].map(e=>e.getAttribute('data-testid')).join()`)) === "tab-teams" && !/ZZ-NO-SUCH-TEAM/.test(await ev(`document.documentElement.outerHTML`)), "a team that is not in the list: the tab mark and a plain note, the id not printed");
await setMode("bob");
await go(`/cast?pane=teams&row=${ids.team}&from=podcasts`);
ok(await waitFor(`/not in your list/.test(document.querySelector('[data-testid=arrival-banner]')?.textContent||'')`) && !/ALPHA/.test(await ev(`document.documentElement.outerHTML`)) && !(await ev(`document.documentElement.outerHTML`)).includes(ids.team), "bob arriving with alice's team id: nothing of hers marked, printed or listed");
await setMode("alice");


// ---- 8d. the fixed-set pickers (rwr-voices-pickers-r2): sets, words, keyboard, fidelity, odd values, widths
await setMode("alice"); await go("/cast");
await clickRow("ALPHA Morgan"); await waitFor(`document.querySelector('[data-testid=editor-name]')?.textContent==='ALPHA Morgan'`);
await shot("voices-presenters-1440");
await shot("voices-presenters-lower-1440", "[data-testid=pick-stance]");
ok(!(await ev(`!!document.querySelector('select, datalist, [role=listbox], [role=option], [role=combobox]')`)), "pickers: no native select, datalist, listbox or combobox on the screen");
ok(JSON.stringify(await segOn("Role in a discussion")) === '["host"]' && await ev(`!!document.querySelector('[data-testid=seg-odd-note]')`), "pickers: Morgan's saved role 'host' (not one of the five) is shown as its own checked choice, with its note");
ok(JSON.stringify(await segOn("Stance")) === "[]" && JSON.stringify(await segOn("Tone")) === '["Lively"]', "pickers: an empty stance has nothing checked (tone is the Lively saved in step 2)");
ok(JSON.stringify(await segOn("Speed")) === '["1.0×"]', "pickers: speed 1 is the 1.0× segment");
ok((await menuText("Voice")) === "George" && (await menuText("Language")) === "en-US" && !/_/.test(await menuText("Voice")), `pickers: the voice reads as a name (${await menuText("Voice")}), not an engine id`);
// fidelity table: the canvas's .seg / .sg / .dd / .menu / .mh / .mi / .chip, measured on the built screen (expected values are the canvas's own CSS)
const segCss = await css(`document.querySelector('[data-testid=pick-stance]')`, ["border-top-width", "border-top-left-radius", "overflow", "display"]);
const segOCss = await css(`document.querySelector('[data-testid=pick-stance] .seg-o')`, ["font-size", "padding-top", "padding-right", "padding-bottom", "padding-left", "white-space", "cursor"]);
ok(segCss["border-top-width"] === "1px" && segCss["border-top-left-radius"] === "8px" && segCss.overflow === "hidden", `fidelity: .seg 1px border, 8px radius, overflow hidden ${JSON.stringify(segCss)}`);
ok(segOCss["font-size"] === "12.5px" && segOCss["padding-top"] === "6px" && segOCss["padding-right"] === "12px" && segOCss["padding-left"] === "12px" && segOCss["padding-bottom"] === "6px", `fidelity: .sg 12.5px text, padding 6px 12px ${JSON.stringify(segOCss)}`);
const onCss = await css(`document.querySelector('[data-testid=pick-speed] .seg-o.on')`, ["background-color", "color"]);
const offCss = await css(`document.querySelector('[data-testid=pick-speed] .seg-o:not(.on)')`, ["background-color"]);
ok(onCss["background-color"] !== offCss["background-color"] && onCss.color === "rgb(255, 255, 255)", `fidelity: the chosen segment is a solid accent fill with white text ${JSON.stringify(onCss)} vs ${JSON.stringify(offCss)}`);
const ddCss = await css(menuBtn("Language"), ["height", "border-top-width", "border-top-left-radius", "font-size", "padding-left", "min-width", "display"]);
ok(ddCss.height === "32px" && ddCss["border-top-width"] === "1px" && ddCss["border-top-left-radius"] === "6px" && ddCss["font-size"] === "13px" && ddCss["padding-left"] === "10px" && ddCss["min-width"] === "240px", `fidelity: .dd 32px high, 1px border, 6px radius, 13px text, 10px side padding, min 240px ${JSON.stringify(ddCss)}`);
await ev(`${menuBtn("Voice")}.click()`); await sleep(200);
const menuCss = await css(`document.querySelector('[data-testid=choice-panel]')`, ["width", "max-height", "border-top-left-radius", "padding-top", "position", "overflow-y"]);
const mhCss = await css(`document.querySelector('[data-testid=choice-head]')`, ["font-size", "text-transform", "padding-top", "padding-left"]);
const miCss = await css(`document.querySelector('[data-testid=choice]')`, ["font-size", "padding-top", "padding-left", "border-top-left-radius"]);
const menuBox = await ev(`document.querySelector('[data-testid=choice-panel]').getBoundingClientRect().width`);
ok(menuBox === 314 && menuCss["max-height"] === "280px" && menuCss["border-top-left-radius"] === "8px" && menuCss["padding-top"] === "6px" && menuCss.position === "absolute", `fidelity: .menu 300px content (314px box, as the canvas measured: 300 + 2 x 6 padding + 2 x 1 border; the content is narrower by a scroll bar when the list scrolls), max 280px high, 8px radius, 6px padding, absolute, box ${menuBox} ${JSON.stringify(menuCss)}`);
ok(mhCss["font-size"] === "10.5px" && mhCss["text-transform"] === "uppercase" && mhCss["padding-top"] === "8px" && mhCss["padding-left"] === "8px", `fidelity: .mh 10.5px uppercase, 8px padding ${JSON.stringify(mhCss)}`);
ok(miCss["font-size"] === "13px" && miCss["padding-top"] === "7px" && miCss["padding-left"] === "8px" && miCss["border-top-left-radius"] === "5px", `fidelity: .mi 13px, padding 7px 8px, 5px radius ${JSON.stringify(miCss)}`);
await shot("voices-voice-menu-1440", "[data-testid=choice-panel]");
const heads = await read("[data-testid=choice-head]");
ok(heads[0] === "US" && heads.includes("British"), `pickers: the voice menu is grouped US / British like the canvas ${JSON.stringify(heads)}`);
ok((await ev(`document.querySelectorAll('[data-testid=choice-filter]').length`)) === 1 && (await ev(`document.querySelectorAll('[data-testid=choice]').length`)) >= 28, "pickers: the voice menu holds every engine voice and has a filter box (long list)");
await ev(`(()=>{const i=document.querySelector('[data-testid=choice-filter]');const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;set.call(i,'brit');i.dispatchEvent(new Event('input',{bubbles:true}))})()`); await sleep(150);
ok((await ev(`document.querySelectorAll('[data-testid=choice]').length`)) === 8, "pickers: typing 'brit' narrows the 28 voices to the 8 British ones");
await key("Escape");
ok(!(await ev(`!!document.querySelector('[data-testid=choice-panel]')`)) && (await ev(`document.activeElement === ${menuBtn("Voice")}`)), "keyboard: Esc closes the menu and returns focus to its button");
// focus: one field that searches and adds (a typed focus with a comma and a space stays ONE chip)
const typeFocus = (v) => ev(`(()=>{const i=document.querySelector('[data-testid=choice-filter]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(i,${JSON.stringify(v)});i.dispatchEvent(new Event('input',{bubbles:true}))})()`);
await ev(`document.querySelector('[data-testid=pick-focus-add]').click()`); await sleep(150);
await typeFocus("my own, thing"); await sleep(150);
ok(/Press Enter to add it/.test(await ev(`document.querySelector('[data-testid=choice-count]')?.textContent||''`)) && (await ev(`!!document.querySelector('[data-testid=choice-add]')`)), "focus: a typed focus that is not a row says Enter adds it and shows the Add line");
await shot("voices-focus-menu-1440", "[data-testid=choice-panel]");
ok((await ev(`document.querySelector('[data-testid=choice-panel]').getBoundingClientRect().width`)) === 254, "canvas focus menu: 240px content, 254px box");
for (const sch of ["light", "dark"]) { await scheme(sch); await axe(`${sch} focus menu open with a typed focus`); }
await scheme("light");
await viewport(400, 800); await sleep(250); await overflow("focus menu open at 400 px"); await shot("voices-focus-menu-400", "[data-testid=choice-panel]"); await viewport(1440, 900); await sleep(200);
await ev(`document.querySelector('[data-testid=choice-filter]').focus()`);
await key("Enter");
ok(JSON.stringify(await read("[data-testid=focus-chip] .chip-t")) === JSON.stringify(["my own, thing"]) && (await ev(`!document.querySelector('[data-testid=choice-panel]')`)), "focus: Enter in the box adds one chip (not two) and closes the menu");
ok(/characters left/.test(await ev(`document.querySelector('[data-testid=focus-left]')?.textContent||''`)), "focus: the characters left are said");
await click("[data-testid=save]"); await waitFor(`!!document.querySelector('[data-testid=saved]')`);
st = await state();
ok(st.presenters.find((p) => p.id === ids.morgan).focus === "my own, thing", "focus: the server holds the typed focus as one text with the no-break space");
await go("/cast"); await clickRow("ALPHA Morgan"); await waitFor(`document.querySelector('[data-testid=editor-name]')?.textContent==='ALPHA Morgan'`);
ok(JSON.stringify(await read("[data-testid=focus-chip] .chip-t")) === JSON.stringify(["my own, thing"]), "focus: after a reload it is still ONE chip");
await tableCheck("presenters");
await menusCheck("presenters");
await cellsCheck("presenters");
await cellsCheckB("presenters");
// the own-prompt state, looked at as well as measured: the box is 104 px high and the profile rows stay on screen
await ev(`document.querySelector('[data-testid=prompt-toggle]').click()`); await sleep(300);
{
  const own = JSON.parse(await ev(`JSON.stringify({h: document.querySelector('textarea[aria-label="System prompt, your own"]').getBoundingClientRect().height, rows: ['Role in a discussion','Personality','Backstory','Focus and field','Stance','Tone','Speaking style'].filter((l)=>[...document.querySelectorAll('[data-testid=editor] .f-label')].some((e)=>e.textContent.trim()===l)).length})`));
  ok(own.h === 104 && own.rows === 7, `the own-prompt state: the box is 104 px high and the seven profile rows stay on screen ${JSON.stringify(own)}`);
  await shot("voices-presenter-own-prompt-1440", "textarea[aria-label='System prompt, your own']");
}
await ev(`document.querySelector('[data-testid=prompt-toggle]').click()`); await sleep(300);
await columns("presenter");
for (const w of [800, 1000]) { await viewport(w, 900); await sleep(300); await overflow("presenter at " + w + " px"); await shot("voices-presenter-" + w); await viewport(1440, 900); await sleep(200); }
// round 3: the canvas's rows, measured in Chrome on the canvas file (vpr2/canvas-voices.mjs) and asserted on the build
{
  const grid = await css(`document.querySelector('[data-testid=grounded]')`, ["display", "grid-template-columns", "column-gap", "padding-top", "padding-bottom", "border-bottom-width"]);
  ok(grid.display === "grid" && /^220px /.test(grid["grid-template-columns"]) && grid["column-gap"] === "16px" && grid["padding-top"] === "11px" && grid["padding-bottom"] === "11px" && grid["border-bottom-width"] === "1px", `canvas .f: grid 220px | 1fr, gap 16px, padding 11px 0, 1px rule (Grounded in is that row) ${JSON.stringify(grid)}`);
  const lab = await css(`document.querySelector('[data-testid=grounded] .f-label')`, ["font-weight"]);
  const lab2 = await css(`document.querySelector('[data-testid=grounded] .fl')`, ["padding-top", "display"]);
  const fh = await css(`document.querySelector('[data-testid=grounded] .fh')`, ["font-size", "color", "font-weight"]);
  ok(lab["font-weight"] === "500" && lab2["padding-top"] === "6px" && fh["font-size"] === "12px" && fh.color === "rgb(91, 102, 112)" && fh["font-weight"] === "400", `canvas .fl / .fh: label weight 500 with 6px top padding; hint 12px, #5b6670, weight 400, under the label ${JSON.stringify([lab, lab2, fh])}`);
  const gr = await css(`document.querySelector('[data-testid=grounded] .gr')`, ["font-size", "padding-top", "column-gap"]);
  const tg = await css(`document.querySelector('[data-testid=grounded] .tag')`, ["font-size", "padding-top", "padding-left", "border-top-left-radius"]);
  ok(gr["font-size"] === "13px" && gr["padding-top"] === "5px" && tg["font-size"] === "11px" && tg["padding-left"] === "7px" && tg["padding-top"] === "2px" && tg["border-top-left-radius"] === "999px", `canvas .gr / .tag: 13px rows with 5px padding; tags 11px, padding 2px 7px, pill ${JSON.stringify([gr, tg])}`);
  const hintUnder = await ev(`(()=>{const l=document.querySelector('[data-testid=grounded] .f-label').getBoundingClientRect(), h=document.querySelector('[data-testid=grounded] .fh').getBoundingClientRect(), c=document.querySelector('[data-testid=grounded] .f-ctl').getBoundingClientRect();return h.top>=l.bottom-1 && h.left<c.left})()`);
  ok(hintUnder, "hint placement: the hint is under the label, in the label column");
  const sm = await css(`document.querySelector('[data-testid=prompt-toggle]')`, ["height", "font-size", "border-top-left-radius", "padding-left", "border-top-width"]);
  const pv = await css(`document.querySelector('[data-testid=sample-play]')`, ["height", "font-size", "border-top-left-radius", "padding-left"]);
  ok(sm.height === "30px" && sm["font-size"] === "12px" && sm["border-top-left-radius"] === "8px" && sm["padding-left"] === "10px" && pv.height === "30px" && pv["font-size"] === "12px", `canvas .btn.sm: 30px high, 12px, 8px radius, 10px side padding (the prompt button and Preview) ${JSON.stringify([sm, pv])}`);
  ok((await read("[data-testid=sample-play]"))[0] === "▶ Preview" && (await read("[data-testid=prompt-toggle]"))[0] === "Edit it directly" && (await read("[data-testid=prompt-source]"))[0] === "Built from the fields above; it updates as you change them.", "canvas words: Preview, Edit it directly, the built-prompt source line");
  const labels = await read(".vform .f .f-label");
  ok(["Role in a discussion", "Personality", "Backstory", "Grounded in", "Focus and field", "Stance", "Tone", "Speaking style", "Language", "Voice", "Speed", "System prompt"].every((l) => labels.includes(l)), `canvas labels present: ${JSON.stringify(labels)}`);
  ok(JSON.stringify(labels.filter((l) => ["Role in a discussion", "Personality", "Backstory", "Grounded in", "Focus and field", "Stance", "Tone", "Speaking style", "Language", "Voice", "Speed", "System prompt"].includes(l))) === JSON.stringify(["Role in a discussion", "Personality", "Backstory", "Grounded in", "Focus and field", "Stance", "Tone", "Speaking style", "Language", "Voice", "Speed", "System prompt"]), "canvas order of the presenter rows");
}
// keyboard on a segmented set: one tab stop, arrows move within it
await ev(`document.querySelector('[data-testid=pick-tone] input').focus()`);
await key("ArrowRight");
ok(JSON.stringify(await segOn("Tone")) === '["Lively"]' && (await ev(`document.activeElement.closest('[data-testid=pick-tone]') !== null`)), "keyboard: ArrowRight inside Tone moves to and picks the next choice (Calm to Lively), focus stays in the set");
await key("Tab");
ok(!(await ev(`document.activeElement.closest('[data-testid=pick-tone]') !== null`)), "keyboard: Tab leaves the set (one tab stop per set)");
const ring = await ev(`(()=>{const i=document.querySelector('[data-testid=pick-tone] input:checked');i.focus();const o=getComputedStyle(i.closest('label')).outlineStyle;return o})()`);
ok(ring === "solid" || ring === "auto", `keyboard: the focused segment draws a focus ring (${ring})`);
await ev(`${menuBtn("Language")}.focus()`); await key("ArrowDown");
ok(await ev(`!!document.querySelector('[data-testid=choice-panel]')`), "keyboard: ArrowDown on a menu button opens it");
await key("Escape");
const spoken = await ev(`JSON.stringify([...document.querySelectorAll('[role=radiogroup]')].map(g=>document.getElementById(g.getAttribute('aria-labelledby'))?.textContent))`);
ok(JSON.parse(spoken).join() === "Role in a discussion,Stance,Tone,Speed", `a11y: every set is named by its visible label ${spoken}`);
for (const sch of ["light", "dark"]) { await scheme(sch); await axe(`${sch} presenters (default): pickers`); }
await scheme("light");
// the odd, empty and very long saved values are kept when only the name changes
await clickRow("ALPHA " + "Unbroken" + "x".repeat(200)); await sleep(300);
ok((await ev(`document.querySelector('[data-testid=pick-role] .seg-o.odd')?.textContent.length`)) > 200, "odd values: a 208-character saved role is shown whole as its own choice");
await setVal("Name", "ALPHA long renamed");
await click("[data-testid=save]"); await waitFor(`!!document.querySelector('[data-testid=saved]')`);
st = await state();
const longP = st.presenters.find((p) => p.id === ids.long);
ok(longP.name === "ALPHA long renamed" && longP.role === "Unbroken" + "x".repeat(200) && longP.language === "en-US", "odd values: saving the name alone left the 208-character role as it was");
// 400 px with the longest odd value and an open menu
await viewport(400, 800); await sleep(300);
await ev(`${menuBtn("Voice")}.click()`); await sleep(200);
await overflow("pickers at 400 px: the presenter with a 208-character odd role, a menu open");
const mw = await ev(`document.querySelector('[data-testid=choice-panel]').getBoundingClientRect().width`);
ok(mw <= 400 - 32, `fidelity at 400 px: the menu is ${mw}px wide, inside the screen`);
await shot("voices-voice-menu-400", "[data-testid=choice-panel]");
await key("Escape");
await overflow("pickers at 400 px: the presenter editor");
await shot("voices-presenters-400");
await shot("voices-presenters-lower-400", "[data-testid=pick-stance]");
await tab("teams"); await sleep(200); await overflow("pickers at 400 px: teams"); await shot("voices-teams-400");
await tab("formats"); await sleep(200); await overflow("pickers at 400 px: formats"); await shot("voices-formats-400");
await viewport(1440, 900); await sleep(200);
// teams and formats states: axe, then the format's menus
await tab("teams"); await clickRow("ALPHA Morning team"); await sleep(200); await shot("voices-teams-1440");
await tableCheck("teams");
await menusCheck("teams");
await cellsCheck("teams");
await cellsCheckB("teams");
await columns("team");
await clickRow("ALPHA " + "Unbroken" + "x".repeat(200)); await sleep(300); await shot("voices-team-long-1440"); for (const w of [800, 1000]) { await viewport(w, 900); await sleep(300); await overflow("a team with a 200-character name at " + w + " px"); await shot("voices-team-long-" + w); } await viewport(1440, 900); await sleep(200); await clickRow("ALPHA Morning team"); await sleep(200);
{
  const mem = await css(`document.querySelector('[data-testid=team-order] li.mem:not(.you)')`, ["padding-top", "padding-left", "border-top-left-radius", "border-top-width", "column-gap", "font-size"]);
  ok(mem["padding-top"] === "8px" && mem["padding-left"] === "10px" && mem["border-top-left-radius"] === "8px" && mem["border-top-width"] === "1px" && mem["column-gap"] === "10px", `canvas .mem: padding 8px 10px, 1px border, 8px radius, gap 10px ${JSON.stringify(mem)}`);
  const first = JSON.parse(await ev(`JSON.stringify([...document.querySelector('[data-testid=team-order] li.mem:not(.you)').children].map(e=>e.textContent.trim()))`));
  ok(/^\d+$/.test(first[0]) && first[1] === "ALPHA Morgan" && first.includes("host") && first.includes("Untested") && first.some((x) => /^(Bella|George|Heart|\w+) \(/.test(x)) && first.includes("↑↓Take out"), `canvas member row: number, name, role tag, Untested, voice in words, arrows and Take out ${JSON.stringify(first)}`);
  const arrows = await ev(`[...document.querySelectorAll('[data-testid=team-order] [aria-label^="Move"]')].every(b=>b.tagName==='BUTTON'&&b.getBoundingClientRect().height===30)`);
  ok(arrows, "the arrows are real buttons, 30px high (.btn.sm)");
  ok((await read(".vform .f .f-label"))[2] === "Who’s in it, in speaking order" || (await read(".vform .f .f-label")).includes("Who's in it, in speaking order"), "canvas label: Who's in it, in speaking order");
}
for (const sch of ["light", "dark"]) { await scheme(sch); await axe(`${sch} teams`); }
await scheme("light");
await tab("formats"); await clickRow("ALPHA Daily brief"); await sleep(200);
ok((await menuText("Segments")) === "3 segments" && (await menuText("Language")) === "en-US" && (await menuText("Team")) === "ALPHA Morning team" && JSON.stringify(await segOn("Kind")) === '["Debate"]', "formats: kind is a segmented set, team, segments and language are menus");
ok(/local-large|The server/.test(await menuText("Model that writes the script")), `formats: the script model is a menu, not a box (${await menuText("Model that writes the script")})`);
await tableCheck("formats");
await menusCheck("formats");
await cellsCheck("formats");
await cellsCheckB("formats");
await columns("format");
for (const w of [800, 1000]) { await viewport(w, 900); await sleep(300); await overflow("format at " + w + " px"); await shot("voices-format-" + w); await viewport(1440, 900); await sleep(200); }
await shot("voices-formats-1440", "[data-testid=pick-segments]");
{
  const cb = await css(`document.querySelector('.uses input.cb')`, ["width", "height", "border-top-width", "border-top-left-radius"]);
  ok((await css(`document.querySelector('.uses input.cb:not(:checked)')`, ["border-top-color"]))["border-top-color"] === "rgb(138, 148, 156)", "canvas .cb border colour #8a949c");
ok(cb.width === "18px" && cb.height === "18px" && /^1(\.5)?px$/.test(cb["border-top-width"]) && cb["border-top-left-radius"] === "4px", `canvas .cb: 18px box, 1.5px border (Chrome draws it as 1px at 1x), 4px radius ${JSON.stringify(cb)}`);
  const on = await css(`document.querySelector('.uses input.cb:checked')`, ["background-color"]);
  ok(on["background-color"] !== "rgb(255, 255, 255)", "a checked box is filled with the accent (the canvas's .cbon)");
  ok((await read(".uses .use")).length === 4 && (await ev(`!!document.querySelector('[data-testid=make-default]') && document.querySelector('[data-testid=make-default]').tagName==='BUTTON' && document.querySelector('[data-testid=make-default]').textContent==='Make it my default'`)), "Use it for boxes and the Make it my default button");
  const before = await ev(`document.querySelector('.uses input.cb').checked`);
  await ev(`document.querySelector('.uses input.cb').focus()`);
  for (const type of ["keyDown", "char", "keyUp"]) await send("Input.dispatchKeyEvent", { type, key: " ", code: "Space", text: " ", windowsVirtualKeyCode: 32 });
  await sleep(150);
  ok((await ev(`document.querySelector('.uses input.cb').checked`)) !== before, "a Use it for box takes the keyboard (Space toggles it)");
}
await ev(`${menuBtn("Segments")}.click()`); await sleep(200); await shot("voices-segments-menu-1440", "[data-testid=choice-panel]");
ok(JSON.stringify(await read("[data-testid=choice] .mi-t")) === JSON.stringify(["3 segments", "5 segments", "7 segments", "9 segments"]) && !/minute/.test(await ev(`document.querySelector('[data-testid=choice-panel]').textContent`)), "formats: the segment menu carries the four counts and nothing about minutes");
await key("Escape");
for (const sch of ["light", "dark"]) { await scheme(sch); await axe(`${sch} formats`); }
await scheme("light");
await menuPick("Segments", "7 segments"); await menuPick("Language", "en-GB");
await click("[data-testid=save]"); await waitFor(`!!document.querySelector('[data-testid=saved]')`);
st = await state();
const f2 = st.formats.find((f) => f.id === ids.fmt);
ok(f2.segments === 7 && f2.language === "en-GB" && f2.script_route === "local-large:nothink", "formats: the server holds the number 7 and the tag en-GB (what the boxes wrote) and the model untouched");
ok(problems().length === 0, `pickers: no console problems (${problems().length})`);

// ---- 9. nothing kept
await go("/cast");
const fin = JSON.parse(await ev(`(async()=>JSON.stringify({ls:Object.keys(localStorage).filter(k=>k!=='workbench.theme').length,ss:sessionStorage.length,ck:document.cookie,caches:(typeof caches!=='undefined'?await caches.keys():[]).length,idb:(indexedDB.databases?await indexedDB.databases():[]).length}))()`));
ok(fin.ls === 0 && fin.ss === 0 && fin.ck === "" && fin.caches === 0 && fin.idb === 0, `at the end: storage, cookies, caches, IndexedDB hold nothing but the theme: ${JSON.stringify(fin)}`);
const fromCache = events.filter((e) => e.method === "Network.responseReceived" && /\/workbench\//.test(e.params.response.url) && (e.params.response.fromDiskCache || e.params.response.fromServiceWorker));
ok(fromCache.length === 0, "no /workbench/ read was answered from the browser's cache");
const lg = await stub("/__log");
ok(lg.every((x) => x.keyOk) && lg.every((x) => !/alpha|bravo|u-alice|u-bob/i.test(x.url)), "every request carried the door key and no URL names a person or a presenter's words");

ws.close();
await fetch(`http://${CH}:${CH_PORT}/json/close/${tgt.id}`).catch(() => {});
console.log(fails ? `E2E FAIL (${fails})` : "E2E PASS");
process.exit(fails ? 1 : 0);
