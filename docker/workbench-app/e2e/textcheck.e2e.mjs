// Headless-Chromium e2e for the text check window (rw-research-text-check), driven over CDP, in the built app behind its own server.
// Env: APP (origin), STUB (origin), CH (host of Chrome's port 9222), CHP (that port), MOCK (the approved picture as a URL Chrome can
// open: plan store research-text-check/mock.html; without it the fidelity part FAILS), OUT (a folder for screenshots, optional).
// /axe/axe.min.js or AXE is axe-core. Every check prints PASS/FAIL; exit 1 on any failure.
//   A  fidelity: every state the picture shows, at 1440 and 400 px: each element's computed style and box against the PICTURE's own,
//      measured in the same Chrome (never against numbers taken from this build)
//   B  behaviour with real keys and real focus: into the window, round it, back to the button; Escape; the caret on the drawn letters
//   C  slow, failed, unanswered checks and starts; the person changing; signing out and back in as the same person
//   D  axe, overflow, nothing private in the title, address or storage; dark
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { uid } from "./docs-fake.mjs";

const APP = process.env.APP, STUB = process.env.STUB || "http://stub:9000", CH = process.env.CH || "127.0.0.1", CHP = process.env.CHP || "9222", MOCK = process.env.MOCK, OUT = process.env.OUT;
let fails = 0;
const ok = (c, m) => { console.log((c ? "PASS " : "FAIL ") + m); if (!c) fails++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (OUT) mkdirSync(OUT, { recursive: true });

const tgt = await (await fetch(`http://${CH}:${CHP}/json/new?about:blank`, { method: "PUT" })).json();
const ws = new WebSocket(tgt.webSocketDebuggerUrl.replace(/^ws:\/\/[^/]+/, `ws://${CH}:${CHP}`));
await new Promise((r) => (ws.onopen = r));
let id = 0; const waiting = new Map(); let events = [];
ws.onmessage = (e) => {
  const d = JSON.parse(e.data);
  if (d.id && waiting.has(d.id)) { waiting.get(d.id)(d); waiting.delete(d.id); return; }
  events.push(d);
  if (d.method === "Page.javascriptDialogOpening") ws.send(JSON.stringify({ id: ++id, method: "Page.handleJavaScriptDialog", params: { accept: true } }));
};
const send = (method, params = {}) => new Promise((r) => { const i = ++id; waiting.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (x) => { const r = await send("Runtime.evaluate", { expression: x, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) console.log("  (page error: " + (r.result.exceptionDetails.exception?.description ?? "").split("\n")[0] + ")"); return r.result?.result?.value; };
for (const m of ["Network.enable", "Page.enable", "Log.enable", "Runtime.enable"]) await send(m);
await send("Emulation.setFocusEmulationEnabled", { enabled: true });
await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "light" }] });
const viewport = (w, h) => send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: false });
const stub = async (p, method = "POST") => (await fetch(STUB + p, { method })).json();
const starts = () => stub("/__starts", "GET");
const until = async (x, n = 60) => { for (let i = 0; i < n; i++) { if (await ev(x)) return true; await sleep(100); } return false; };
const shot = async (name) => {
  if (!OUT) return;
  const r = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(`${OUT}/${name}.png`, Buffer.from(r.result.data, "base64"));
};
const KEYS = { Enter: 13, Escape: 27, Tab: 9, " ": 32, End: 35 };
const key = async (k, modifiers = 0) => {
  const p = { key: k, code: k === " " ? "Space" : k, windowsVirtualKeyCode: KEYS[k], modifiers, ...(k === "Enter" ? { text: "\r" } : k === " " ? { text: " " } : {}) };
  await send("Input.dispatchKeyEvent", { type: p.text ? "keyDown" : "rawKeyDown", ...p });
  await send("Input.dispatchKeyEvent", { type: "keyUp", ...p });
  await sleep(40);
};
const T = (t) => `document.querySelector('[data-testid="${t}"]')`;
const click = (t) => ev(`(()=>{const e=${T(t)}; if(!e) return false; e.focus(); e.click(); return true})()`);
const active = () => ev(`(()=>{const a=document.activeElement; return a.dataset.testid||a.id||a.tagName})()`);
const isOpen = `!!${T("tc-window")}`, closed = `!${T("tc-window")}`;

// the whole text of the editor, selected the way a person does it (Ctrl+A)
const selectAll = async () => {
  await ev(`document.querySelector('[data-testid=doc-editor] .cm-content').focus()`);
  const p = { key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2 };
  await send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...p, commands: ["selectAll"] });
  await send("Input.dispatchKeyEvent", { type: "keyUp", ...p });
  await sleep(80);
};
// ── the three places ──
const settled = `!!${T("rail")} && !!${T("avatar")}`;
const go = async (path) => { events = []; await send("Page.navigate", { url: APP + path }); await until(settled, 100); };
const CPU = "/documents/d/" + uid("documents/k-a/Hardware/cpu.md");
const PLACES = {
  document: {
    button: "research-this", world: "doc",
    ready: async () => {
      await go(CPU);
      await until(`!!document.querySelector('[data-testid=doc-editor] .cm-content')`);
      await sleep(200);
      await selectAll();
      await until(`!${T("research-this")}.disabled`);
    },
  },
  gaps: {
    button: "cov-research", world: "doc",
    ready: async () => {
      await go(CPU);
      await until(`!!${T("dtab-coverage")}`);
      await click("dtab-coverage");
      await until(`document.querySelectorAll('[data-testid^="gap-tick-"]').length===3`);
      for (let i = 0; i < 3; i++) { await ev(`document.querySelectorAll('[data-testid^="gap-tick-"]')[${i}].click()`); await sleep(60); }
      await until(`!${T("cov-research")}.disabled`);
    },
  },
  chat: {
    button: "act-steer", world: "chat",
    ready: async () => {
      const ids = await stub("/__ids", "GET");
      await go("/chat");
      await until(`!!document.querySelector('[data-room="${ids.rSession}"]')`);
      await ev(`document.querySelector('[data-room="${ids.rSession}"]').click()`);
      await until(`!!${T("act-steer")}`);
    },
  },
};
const prepare = async (place) => { await stub("/__reset"); await stub("/__world/" + PLACES[place].world); await PLACES[place].ready(); };
const open = async (place) => {
  await prepare(place);
  await click(PLACES[place].button);
  if (await until(isOpen)) return void await sleep(120);
  ok(false, `${place}: no window opened; the page says: ${(await ev("document.querySelector('main')?.innerText.slice(0,400)") ?? "").replace(/\s+/g, " ")}; last requests: ${JSON.stringify((await stub("/__log", "GET")).slice(-6).map((x) => x.method + " " + x.url))}`);
  await shot(`${place}-not-open`);
};
const toggle = (what) => ev(`(()=>{const b=[...document.querySelectorAll('[data-testid=tc-toggle]')].find(x=>x.getAttribute('aria-label')===${JSON.stringify(what)}); if(!b) return false; b.focus(); b.click(); return true})()`);

// ── A. fidelity ──
const PROPS = ["fontFamily", "fontSize", "fontWeight", "lineHeight", "letterSpacing", "color", "backgroundColor", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft",
  "borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth", "borderTopStyle", "borderBottomStyle", "borderTopColor", "borderBottomColor", "borderTopLeftRadius", "borderBottomLeftRadius", "textAlign", "whiteSpace"];
// name, the picture's selector (inside its window), the app's, and what is left out for this pair with the reason
const PAIRS = [
  ["window", null, null, []],
  ["heading", "h2", "h2", []],
  ["counting line", "h2 + p", "[data-testid=tc-summary]", []],
  ["'The text that will be used'", "h3", "h3", []],
  ["'You can edit it'", "h3 ~ .meta", "h3 ~ .tc-meta", []],
  ["text box", ".t-box", "[data-testid=tc-box]", ["paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "whiteSpace", "lineHeight"]], // the padding and the lines are the drawing's, checked next
  ["text", ".t-box", "[data-testid=tc-draw]", ["borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth", "borderTopStyle", "borderBottomStyle", "borderTopColor", "borderBottomColor", "borderTopLeftRadius", "borderBottomLeftRadius", "backgroundColor", "whiteSpace"]], // the border is the box's; line breaks are kept
  ["a word taken out", ".t-out", ".tc-out", ["whiteSpace", "paddingLeft", "paddingRight"]], // proposed difference: see textcheck.css
  ["a word put back", ".t-in", ".tc-in", ["whiteSpace", "paddingLeft", "paddingRight"]],
  ["a found detail", ".t-list li", ".tc-list li", []],
  ["its name", ".t-list b", ".tc-list b", []],
  ["what became of it", ".t-list .meta", ".tc-list .tc-meta", []],
  ["Put back", ".t-list .btn", ".tc-list .btn", ["whiteSpace"]],
  ["the note", ".note", "[data-testid=tc-note]", []],
  ["the button row", ".t-foot", ".tc-foot", []],
  ["Start research", ".t-foot .pri", "[data-testid=tc-start]", ["whiteSpace"]],
  ["Cancel", ".t-foot .btn:last-child", "[data-testid=tc-cancel]", ["whiteSpace"]],
];
const measure = (root, pick) => ev(`(()=>{const w=${root}; if(!w) return null; const W=w.getBoundingClientRect(); const P=${JSON.stringify(PROPS)};
  const one=(e)=>{if(!e) return null; const s=getComputedStyle(e), r=e.getBoundingClientRect(); return {css:Object.fromEntries(P.map(p=>[p,s[p]])), box:[r.x-W.x,r.y-W.y,r.width,r.height].map(n=>Math.round(n*10)/10), text:e.innerText?.replace(/\\u200b/g,'').trim()}};
  return ${JSON.stringify(PAIRS.map((p) => p[pick]))}.map(q=>one(q===null?w:w.querySelector(q)))})()`);
async function fidelity(label, board, width) {
  if (!MOCK) return ok(false, "the approved picture was not given (MOCK)");
  const app = await measure(T("tc-window"), 2);
  const text = await ev(`${T("tc-window")}.innerText.replace(/\\u200b/g,'').replace(/\\s+/g,' ').trim()`);
  await shot(`${label}-app`);
  const back = await ev("location.href");
  await send("Page.navigate", { url: MOCK }); await until(`!!document.querySelector('.t-win')`); await sleep(150);
  // the picture draws its windows on boards; the board's window gets the same width as the app's
  const win = `document.querySelectorAll('.board .t-win')[${board}]`;
  await ev(`(()=>{const w=${win}; w.style.width=${JSON.stringify(app[0].box[2] + "px")}; w.style.maxWidth='none'; const b=w.closest('.board'); b.style.width='auto'; b.style.maxWidth='none'; ${width <= 760 ? "b.className='phone';" : ""} b.scrollIntoView()})()`);
  await sleep(80);
  const W = width <= 760 ? `document.querySelector('[data-w]')` : win;
  if (width <= 760) await ev(`document.querySelectorAll('.t-win')[${board}].setAttribute('data-w','')`);
  const pic = await measure(W, 1);
  // the one sentence changed after the approval (coordinator, 2026-12-22): an error is an answer too
  const ptext = (await ev(`${W}.innerText.replace(/\\s+/g,' ').trim()`)).replace("did not answer.", "did not work.").replace("Nothing has started,", "It started nothing,"); // the two sentences changed since the picture
  await shot(`${label}-picture`);
  // the box's text stands twice in the app (the drawing and the real text box): innerText reads the drawing only
  ok(text === ptext, `${label}: the words are the picture's` + (text === ptext ? "" : `\n  app:     ${text}\n  picture: ${ptext}`));
  const bad = [];
  PAIRS.forEach(([name, , , skip], i) => {
    const a = app[i], p = pic[i];
    if (!p && !a) return;
    if (!p || !a) { bad.push(`${name}: only in the ${p ? "picture" : "app"}`); return; }
    const same = (k) => (k === "fontFamily" ? a.css[k].split(",")[0] === p.css[k].split(",")[0] : a.css[k] === p.css[k]); // the fallbacks behind the font are the app's own
    for (const k of PROPS) if (!skip.includes(k) && !same(k)) bad.push(`${name}.${k}: app ${a.css[k]}, picture ${p.css[k]}`);
    const mark = name.includes("word"); // a mark is 2 px narrower on each side than the picture's (textcheck.css says why)
    if (name !== "text") a.box.forEach((n, j) => { if (Math.abs(n + (mark && j === 2 ? 4 : 0) - p.box[j]) > 1.5 && !(j === 0 && mark)) bad.push(`${name} ${["x", "y", "width", "height"][j]}: app ${n}, picture ${p.box[j]}`); });
  });
  ok(bad.length === 0, `${label}: ${PAIRS.length} elements, their style and place as in the picture` + (bad.length ? "\n  " + bad.join("\n  ") : ""));
  return back;
}
const AXE = readFileSync(process.env.AXE || "/axe/axe.min.js", "utf8");
async function axe(label) {
  await ev(AXE + ";1");
  const r = await ev(`axe.run(document,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa','best-practice']}}).then(r=>({n:r.passes.length,v:r.violations.map(v=>v.id+': '+v.nodes.map(n=>n.target.join(' ')).join(' | '))}))`);
  ok(r?.v.length === 0, `axe ${label}: ${r?.v.length} violations (${r?.n} rules passed)` + (r?.v.length ? " " + r.v.join("; ") : ""));
}
const PRIVATE = ["Marisol", "Elm Street", "62704", "Okonkwo", "7700", "Marchetti", "Orchard"];
const clean = async (label) => {
  const s = await ev(`document.title+' '+location.href+' '+JSON.stringify({...localStorage})+JSON.stringify({...sessionStorage})`);
  ok(!PRIVATE.some((x) => s.includes(x)), `${label}: nothing private in the title, the address or the browser's storage`);
};
const overflow = async (label) => {
  const r = await ev(`(()=>{const o=[]; if(document.documentElement.scrollWidth>innerWidth) o.push('page'); for(const e of document.querySelectorAll('.tc *')) if(e.scrollWidth>e.clientWidth+1&&e.clientWidth>0&&getComputedStyle(e).display!=='inline') o.push(e.className||e.tagName); const w=${T("tc-window")}?.getBoundingClientRect(); if(w&&(w.left<0||w.right>innerWidth)) o.push('window'); return o})()`);
  ok(r.length === 0, `${label}: nothing wider than its place` + (r.length ? " " + r.join(", ") : ""));
};
const caretOnLetters = async (label) => {
  // the see-through text box and the drawing wrap alike: same height, and the box never scrolls inside itself
  const r = await ev(`[...document.querySelectorAll('.tc-stack')].map(s=>{const a=s.querySelector('textarea'),d=s.querySelector('.tc-draw'); const A=getComputedStyle(a),D=getComputedStyle(d); return [Math.abs(a.scrollHeight-d.offsetHeight)<=1, a.clientWidth===d.clientWidth, ['fontFamily','fontSize','lineHeight','letterSpacing','wordSpacing','paddingLeft','paddingTop','whiteSpace','overflowWrap','wordBreak'].filter(k=>A[k]!==D[k]).join()]})`);
  ok(r.length > 0 && r.every((x) => x[0] && x[1] && x[2] === ""), `${label}: the letters typed stand under the letters drawn ${JSON.stringify(r)}`);
};

for (const width of [1440, 400]) {
  await viewport(width, width === 400 ? 860 : 1000);
  const at = async (label, board) => { await axe(label); await overflow(label); await clean(label); await caretOnLetters(label); await fidelity(label, board, width); };
  await open("document");
  ok(await toggle("Put back 62704"), "the postcode can be put back");
  await ev(`document.activeElement.blur()`);
  await at(`document-${width}`, 0);
  await open("gaps"); await at(`gaps-${width}`, 1);
  await open("chat"); await at(`chat-${width}`, 2);
  await prepare("document"); await stub("/__check/500");
  // the picture's own text for this state
  await selectAll();
  await send("Input.insertText", { text: "Which grants cover loft insulation in a house from 1930, and can they be combined with a grant for a heat pump?" });
  await sleep(150);
  await selectAll();
  await until(`!${T("research-this")}.disabled`);
  await click("research-this"); await until(isOpen); await sleep(100);
  await at(`failed-${width}`, 3);
  // the quiet lines, by their buttons
  for (const [place, line, words] of [["document", "research-quiet", "Research turns the selected text into internet searches."], ["gaps", "cov-quiet", "Research turns the ticked gaps into internet searches."], ["chat", "steer-quiet", "Steering turns this answer into internet searches."]]) {
    await prepare(place);
    const r = await ev(`(()=>{const l=${T(line)}, b=${T(PLACES[place].button)}; if(!l) return null; const L=l.getBoundingClientRect(), B=b.getBoundingClientRect(), s=getComputedStyle(l); return {t:l.textContent, tied:b.getAttribute('aria-describedby')===l.id, below:Math.round(L.top-B.bottom), size:s.fontSize, color:s.color, right:L.right<=innerWidth}})()`);
    ok(r && r.t === words && r.tied && r.below >= 0 && r.below < 60 && r.size === "12px" && r.color === "rgb(91, 102, 112)" && r.right, `quiet line ${place}-${width}: ${JSON.stringify(r)}`);
    await ev(`${T(line)}.scrollIntoView({block:'center'})`); await sleep(80);
    await shot(`quiet-${place}-${width}`); await overflow(`quiet ${place}-${width}`); await axe(`the page with the quiet line ${place}-${width}`);
  }
}

// ── B, C ──
await viewport(1440, 1000);
for (const place of ["document", "gaps", "chat"]) {
  const btn = PLACES[place].button;
  await open(place);
  ok((await active()).endsWith("h"), `${place}: the focus goes to the window's heading (${await active()})`);
  const round = [];
  for (let i = 0; i < 14; i++) { await key("Tab"); round.push(await ev(`${T("tc-window")}.contains(document.activeElement)`)); }
  await key("Tab", 8);
  ok(round.every(Boolean) && await ev(`${T("tc-window")}.contains(document.activeElement)`), `${place}: Tab and Shift+Tab stay in the window`);
  await key("Escape");
  ok(await until(closed) && await until(`document.activeElement?.dataset.testid===${JSON.stringify(btn)}`, 20), `${place}: Escape closes it and gives the focus back to the button (${await active()})`);
  await click(btn); await until(isOpen); await click("tc-cancel");
  ok(await until(closed) && await until(`document.activeElement?.dataset.testid===${JSON.stringify(btn)}`, 20), `${place}: Cancel does the same`);
  ok((await starts()).length === 0, `${place}: neither started anything`);

  // typing with real keys in the real box, then Start by keyboard: what arrives is what the box shows
  await click(btn); await until(isOpen);
  await ev(`(()=>{const t=${T("tc-text")}; t.focus(); t.setSelectionRange(0,0)})()`);
  await send("Input.insertText", { text: "Please: " });
  await sleep(80);
  const shown = await ev(`[...document.querySelectorAll('[data-testid=tc-text]')].map(t=>t.value)`), drawn = await ev(`[...document.querySelectorAll('[data-testid=tc-draw]')].map(t=>t.textContent.replace(/\\u200b/g,''))`);
  ok(shown[0].startsWith("Please: ") && JSON.stringify(shown) === JSON.stringify(drawn), `${place}: typing shows in the drawing at once`);
  ok(await ev(`${T("tc-text")}.selectionStart`) === 8, `${place}: the caret stays where the person types`);
  // a wrong key inside a coloured word, taken back with Ctrl+Z and with Backspace: the mark, the button and the counting line are back
  const look = () => ev(`JSON.stringify([document.querySelectorAll('[data-testid=tc-mark]').length, document.querySelectorAll('[data-testid=tc-toggle]').length, ${T("tc-summary")}.textContent, [...document.querySelectorAll('[data-testid=tc-text]')].map(t=>t.value)])`);
  const right = await look();
  for (const how of ["Ctrl+Z", "Backspace"]) {
    await ev(`(()=>{const m=${T("tc-mark")}, r=document.createRange(), d=m.closest('[data-testid=tc-draw]'); r.setStart(d,0); r.setEndBefore(m); const t=m.closest('[data-testid=tc-box]').querySelector('textarea'), i=r.toString().length+3; t.focus(); t.setSelectionRange(i,i)})()`);
    await send("Input.insertText", { text: "x" }); await sleep(80);
    const wrong = await look();
    const z = { key: "z", code: "KeyZ", windowsVirtualKeyCode: 90, modifiers: 2 }, b = { key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 };
    await send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...(how === "Ctrl+Z" ? { ...z, commands: ["undo"] } : b) });
    await send("Input.dispatchKeyEvent", { type: "keyUp", ...(how === "Ctrl+Z" ? z : b) }); await sleep(80);
    const back = await look();
    ok(/you changed 1/i.test(wrong) && back === right, `${place}: a wrong key in a coloured word, taken back with ${how}, leaves nothing behind${back === right ? "" : `: ${wrong} -> ${back}`}`);
  }
  await ev(`${T("tc-start")}.focus()`); await key("Enter");
  ok(await until(closed), `${place}: Start closes the window`);
  let s = await starts();
  const words = s[0]?.body.texts ? s[0].body.texts.map((t) => t.text) : [s[0]?.body.query ?? s[0]?.body.text];
  ok(s.length === 1 && s[0].taken && s[0].body.review.state === "shown" && JSON.stringify(words) === JSON.stringify(shown), `${place}: one start, with exactly the words that were shown`);
  ok(!PRIVATE.some((x) => JSON.stringify(s).includes(x)), `${place}: nothing that was taken out left the page`);
  await sleep(200);
  ok(await active() !== "BODY", `${place}: the focus is on something after Start (${await active()})`);

  // the start's answer is lost: the run may exist, the same words carry the same reference
  await open(place); await stub("/__start/once"); await click("tc-start");
  ok(await until(`${T("tc-problem")}?.textContent==='No answer came back, so this may have started. Look in Research before you start it again.'`), `${place}: a lost answer says so`);
  await axe(`${place}, a lost answer`); await shot(`lost-${place}`);
  await stub("/__start/ok"); await click("tc-start"); await sleep(400);
  s = await starts();
  ok(s.length === 2 && JSON.stringify(s[0].body) === JSON.stringify(s[1].body), `${place}: pressed again, the same words for the same place`);
  // a check that never answers: the window, within its time
  await prepare(place); await stub("/__check/hang"); const t0 = Date.now(); await click(btn);
  ok(await until(isOpen, 90) && Date.now() - t0 < 10000 && /could not be checked/.test(await ev(`${T("tc-window")}.innerText`)), `${place}: a check that never answers opens the window after ${Date.now() - t0} ms`);
  ok((await starts()).length === 0, `${place}: and started nothing`);
  await stub("/__check/ok");
  // somebody else is signed in by now
  await open(place); await stub("/__mode/bob"); await click("tc-start");
  ok(await until(closed), `${place}: another person: the window goes`);
  await sleep(300);
  ok((await starts()).length === 0 && !(await ev("document.body.innerText")).includes("Marisol Featherstone, now"), `${place}: and nothing started`);
  await stub("/__mode/alice");
}
// signed out with the window open and back in as the same person, without a reload
await open("document"); await stub("/__mode/nobody"); await click("tc-start"); await sleep(500);
ok((await starts()).length === 0, "signed out: nothing starts");
await stub("/__mode/alice");
if (await ev(isOpen)) { await click("tc-start"); ok(await until(closed), "signed in again as the same person: Start works, without a reload"); ok((await starts()).length === 1, "and starts once"); }
else ok(false, "the window was gone after a failed 'who am I'");
// two quick real clicks on a clean text; the dark theme
await prepare("document");
await selectAll();
await send("Input.insertText", { text: "How loud may a heat pump be at night?" }); await sleep(150);
await selectAll(); await until(`!${T("research-this")}.disabled`);
await ev(`(()=>{const b=${T("research-this")}; b.click(); b.click()})()`); await sleep(700);
{ const s = await starts(); ok(s.length === 1 && s[0].body.review.state === "checked" && await ev(closed), "a clean text: two quick clicks, one start, no window"); }
await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
await open("document"); await toggle("Put back 62704"); await axe("dark"); await shot("dark");
const wrong = events.filter((e) => e.method === "Runtime.exceptionThrown");
ok(wrong.length === 0, "no error in the page");
await fetch(`http://${CH}:${CHP}/json/close/${tgt.id}`);
console.log(fails ? `${fails} FAILED` : "ALL PASSED");
process.exit(fails ? 1 : 0);
