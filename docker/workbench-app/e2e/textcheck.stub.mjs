// Stub workbench for the text check's e2e lab (rw-research-text-check). Two worlds behind one door, each the SAME fake modules the
// vitest suites use: "doc" (docs-fake + gaps-fake: the document screen and its Coverage tab) and "chat" (chat-fake).
//   POST /__world/<doc|chat>            which back end answers
//   POST /__mode/<alice|bob|nobody>     who the next requests belong to
//   POST /__check/<ok|500|hang>         what /workbench/text-check does
//   POST /__start/<ok|unknown|once|hang|404> what the next starts are answered with (unknown / once / hang: the start WAS taken)
//   POST /__reset                       the planted data again
//   GET  /__starts                      the starts that arrived: { url, body, taken }
//   GET  /__log                         every request (method, url, who, door key present)
import http from "node:http";
import { createFake, PEOPLE } from "./docs-fake.mjs";
import { createGapsFake } from "./gaps-fake.mjs";
import { createChangesFake } from "./changes-fake.mjs";
import { createChatFake, plant } from "./chat-fake.mjs";

const KEY = process.env.LAB_KEY || "";
const CPU = "documents/k-a/Hardware/cpu.md";
export const DOC = "My neighbour Marisol Featherstone at 14 Elm Street, Springfield, IL 62704, wants to put a heat pump next to our fence. How loud may it be at night, and does the flood zone change where it can stand?";
const GAPS = ["What does a ground survey cost for a small extension?", "Can my neighbour Mrs Okonkwo refuse access to the shared drain? Her number is +44 7700 900123.", "Do building rules differ for a flat roof?"];
export const ANSWER = `Your notes and the two reports agree that a heat pump can replace the gas boiler, but they differ on the cost.

The first report puts the price at 11,400 to 16,900 pounds before the grant, and says that older houses need larger radiators in about half of the rooms. The second report looked at 742 homes and found that only 1 in 5 needed more than two new radiators. It measured a mean seasonal performance of 2.9, against 3.4 in the maker's own figures.

In your notes, the survey for Chloe Marchetti, 9 Orchard Way, Bath, lists a heat loss of 7.8 kW, single glazing and no wall insulation. It advised new windows first. The reports don't support that order: both find that loft insulation and larger radiators pay back sooner than new windows.

Noise is the open point. The rules allow 42 dB at the neighbour's nearest window. The unit in the quote is rated at 54 dB at one metre, so the distance to the fence decides whether it needs permission. Neither report measured noise at night or in frost, when the fan runs faster.

What would settle it: measured noise at night for units of 7 to 9 kW, the share of homes that needed permission after an objection, and running costs for homes with a heat loss above 7 kW where only the loft was insulated. It would also help to know whether the grant covers new radiators, because the two reports disagree: one counts them as part of the installation and the other leaves them out. That difference alone explains about 1,800 pounds of the gap between their totals.`;

let docs, chg, gaps, chat, ids, account, world = "doc", mode = "alice", check = "ok", start = "ok", starts = [], log = [];
function reset() {
  docs = createFake(); chg = createChangesFake({ docs });
  docs.db().docs.get(CPU).raw = `---\ntitle: "Heating"\n---\n${DOC}`;
  gaps = createGapsFake({ ownsDocument: (w, p) => docs.db().docs.get(p)?.owner === w.sub, isListed: (_w, p) => docs.db().docs.has(p) });
  gaps.reset();
  const at = new Date().toISOString(); // one time for all: the list then keeps this order, also when the clock ticks in between
  for (const text of GAPS) gaps.plantGap(PEOPLE.alice, { path: CPU, text, created_at: at });
  chat = createChatFake(); ids = plant(chat);
  const room = chat.rooms.get(ids.rSession);
  chat.addEntry(room, "user", "What do the reports say about the cost and the noise?");
  chat.addEntry(room, "assistant", ANSWER);
  account = { alice: new Map(), bob: new Map(), nobody: new Map() };
  mode = "alice"; check = "ok"; start = "ok"; starts = []; log = [];
}
reset();
const START = [/^\/workbench\/documents\/research$/, /^\/workbench\/contract\/gaps\/research$/, /^\/workbench\/contract\/sessions\/[^/]+\/steer$/];
const UI_KEYS = ["ui.locked_document", "ui.last_document", "ui.start_screen", "library.recent"];

function docWorld(method, url, body) {
  const p = url.split("?")[0], me = PEOPLE[mode], a = (b, status = 200) => ({ status, body: b });
  if (!me) return a({ error: "sign in" }, 401);
  if (p === "/workbench/workspace/whoami") return a({ subject_sub: me.sub, actor_sub: me.sub, name: me.name });
  if (p === "/workbench/auth/me") return a({ mode: "forward-auth", signed_in: true, kind: "user", subject_sub: me.sub, name: me.name });
  if (p === "/workbench/contract/saved/of-item") return a({ saved: [] });
  if (p === "/workbench/contract/sessions") return a({ sessions: [] });
  if (p === "/workbench/intake/jobs") return a({ jobs: [] });
  if (p === "/workbench/contract/cleanup/sources") return a({ sources: [], total: 0 });
  if (p === "/workbench/contract/cleanup/reopen-candidates") return a({ candidates: [] });
  if (p === "/workbench/contract/attention" && method === "GET") return a({ state: "off", asked: false, rows: 0, untracked: [], notice: { counted: "", never_kept: "", used_for: "", private: "", retention: "", untracked: "" } });
  const acct = account[mode];
  if (p === "/workbench/settings" && method === "GET") return a({ admin: false, settings: UI_KEYS.map((k) => ({ key: k, value: acct.get(k)?.value ?? null, version: acct.get(k)?.version ?? 0 })) });
  const sm = /^\/workbench\/settings\/(.+)$/.exec(p);
  if (sm) {
    const k = decodeURIComponent(sm[1]), n = (acct.get(k)?.version ?? 0) + 1;
    acct.set(k, { value: method === "DELETE" ? null : body.value, version: n });
    return a({ key: k, value: acct.get(k).value, version: n });
  }
  if (p.startsWith("/workbench/documents/changes")) { const r = chg.handle(mode, method, url); if (r) return r; }
  return gaps.handle(me, method, url, body) ?? docs.handle(mode, method, url, body) ?? a({ error: "not found" }, 404);
}

http.createServer((req, res) => {
  const json = (o, s = 200) => { res.writeHead(s, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(o)); };
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    const p = req.url.split("?")[0];
    let m;
    if (p === "/__reset") { reset(); return json({ ok: true }); }
    if (p === "/__starts") return json(starts);
    if (p === "/__log") return json(log);
    if (p === "/__ids") return json(ids);
    if ((m = /^\/__world\/(doc|chat)$/.exec(p))) { world = m[1]; return json({ world }); }
    if ((m = /^\/__mode\/(\w+)$/.exec(p))) { mode = m[1]; return json({ mode }); }
    if ((m = /^\/__check\/(\w+)$/.exec(p))) { check = m[1]; return json({ check }); }
    if ((m = /^\/__start\/(\w+)$/.exec(p))) { start = m[1]; return json({ start }); }
    const keyOk = req.headers["x-brain-key"] === KEY;
    log.push({ method: req.method, url: req.url, who: mode, keyOk });
    if (!keyOk) return json({ error: "unauthorized" }, 401);
    let body; try { body = raw ? JSON.parse(raw) : {}; } catch { return json({ error: "bad json" }, 400); }
    if (p === "/workbench/text-check" && check !== "ok") return check === "hang" ? undefined : json({ error: "internal" }, 500);
    const answer = () => (world === "chat" ? chat.handle(req.method, req.url, body, mode) : docWorld(req.method, req.url, body));
    if (req.method === "POST" && START.some((r) => r.test(p))) {
      if (start === "404") { starts.push({ url: p, body, taken: false }); return json({ error: "no such document" }, 404); }
      const a = answer();
      starts.push({ url: p, body, taken: a.status < 300 });
      if (start === "hang") return undefined;
      if (start !== "ok") return json({ error: "no clear answer to the start", code: "start_unknown" }, 502);
      return json(a.body, a.status);
    }
    const a = answer();
    json(a.body, a.status);
  });
}).listen(Number(process.env.PORT || 9000), () => console.log("stub up"));
