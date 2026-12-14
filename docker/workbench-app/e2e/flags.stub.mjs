// Stub workbench for the Flag for cleanup e2e lab (rwr-flag-buttons): the shell's reads, the account's UI state keys, the
// documents back end from docs-fake.mjs and the flags back end from flags-fake.mjs - the same two fakes the vitest suite
// (test/flag-buttons.test.tsx) drives, so the two cannot drift. Alice's CPU document carries citations to two references.
//   POST /__mode/<alice|bob>      who the next requests belong to
//   POST /__admin/<alice|bob|none>  who the flags back end treats as an admin (scope=all)
//   POST /__behave/<ok|fail|slow>   how a flag POST answers (fail = 500 once with database text; slow = a held answer)
//   POST /__reset                 the planted data again, empty accounts, no flags, empty log
//   GET  /__log                   every request seen (method, url, mode, whether the door key was present, raw body)
//   GET  /__db                    the flags (all owners), the flagged items as planted and the documents' file text, for the driver's checks
import http from "node:http";
import { createChangesFake } from "./changes-fake.mjs";
import { createFake, PEOPLE, REF_A, REF_B, REF_P, uid } from "./docs-fake.mjs";
import { createFlagsFake, ITEMS } from "./flags-fake.mjs";
import { createGapsFake } from "./gaps-fake.mjs";

const KEY = process.env.LAB_KEY || "";
const docs = createFake();
const CPU = "documents/k-a/Hardware/cpu.md";
const BRAVO = "documents/k-b/bravo.md";
const OLD = "documents/k-a/Old notes/cpu.md"; // a folder with a space: the real flags route refuses it today (server item rw-doc-path-spaces)
const plant = () => {
  docs.db().docs.get(CPU).raw = `---\ntitle: "ALPHA Upgrading the CPU"\n---\nThe board supports it [@ref:${REF_A}] as stated, and also [@ref:${REF_B}]. A private one [@ref:${REF_P}].`;
  docs.db().docs.set(OLD, { ...docs.db().docs.get(CPU), id: uid(OLD), title: "ALPHA Old notes CPU", raw: `---
title: "ALPHA Old notes CPU"
---
The board [@ref:${REF_A}] as stated.` });
  docs.db().docs.get(BRAVO).raw = `---\ntitle: "BRAVO plan"\n---\nBravo cites the same shared reference [@ref:${REF_A}].`;
};
plant();
// the document screen's History tab reads the proposed changes of the open document (V8): nothing planted
const chg = createChangesFake({ docs });
const flags = createFlagsFake({ ownsDocument: (w, p) => docs.db().docs.get(p)?.owner === w.sub });
// The document screen's References and Coverage tabs read three routes on every open (the pending references, the document's
// references, its gaps): gaps-fake.mjs answers them with nothing planted. Without them the run's console held three 404s (rw-e2e-sronly-404).
const ownsDoc = (who, path) => docs.db().docs.get(path)?.owner === who.sub;
const gaps = createGapsFake({ ownsDocument: ownsDoc, isListed: ownsDoc });
let mode = "alice";
let behave = "ok";
let log = [];
let account = { alice: new Map(), bob: new Map() };
const UI_KEYS = ["ui.locked_document", "ui.last_document", "ui.start_screen", "library.recent"];

http.createServer((req, res) => {
  const json = (o, s = 200) => { res.writeHead(s, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(o)); };
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", async () => {
    const u = new URL(req.url, "http://x");
    const p = u.pathname;
    if (p === "/__log") return json(log);
    if (p === "/__db") {
      return json({ flags: flags.rows(), items: ITEMS, docs: [...docs.db().docs].map(([path, d]) => ({ path, owner: d.owner, raw: d.raw ?? null, history: d.history })), refs: [...docs.db().refs] });
    }
    if (p === "/__reset") { docs.reset(); plant(); gaps.reset(); flags.reset(); flags.setAdmins([]); log = []; account = { alice: new Map(), bob: new Map() }; mode = "alice"; behave = "ok"; return json({ ok: true }); }
    let m = /^\/__mode\/(\w+)$/.exec(p);
    if (m && PEOPLE[m[1]]) { mode = m[1]; return json({ mode }); }
    m = /^\/__admin\/(\w+)$/.exec(p);
    if (m) { flags.setAdmins(PEOPLE[m[1]] ? [PEOPLE[m[1]].sub] : []); return json({ admin: m[1] }); }
    m = /^\/__behave\/(\w+)$/.exec(p);
    if (m) { behave = m[1]; return json({ behave }); }
    log.push({ method: req.method, url: req.url, mode, keyOk: req.headers["x-brain-key"] === KEY, body: raw });
    let body = {};
    try { body = raw ? JSON.parse(raw) : {}; } catch { return json({ error: "bad json" }, 400); }
    const me = PEOPLE[mode];
    if (p === "/workbench/workspace/whoami") return json({ subject_sub: me.sub, actor_sub: me.sub, name: me.name });
    if (p === "/workbench/contract/attention" && req.method === "GET") return json({ state: "off", asked: false, rows: 0, untracked: [], notice: { counted: "", never_kept: "", used_for: "", private: "", retention: "", untracked: "" } }); // rwr-attention-emitters: the shell reads the person's own switch once; off = never answered
    if (p === "/workbench/auth/me") return json({ mode: "forward-auth", signed_in: true, kind: "user", subject_sub: me.sub, name: me.name });
    if (p === "/workbench/contract/saved/of-item") return json({ saved: [] }); // rwr-saved: the Save buttons read how this person saved an item (nothing yet)
    if (p === "/workbench/contract/sessions") return json({ sessions: [] });
    if (p === "/workbench/intake/jobs") return json({ jobs: [] });
    if (p === "/workbench/contract/cleanup/sources") return json({ sources: [], total: 0 });
    if (p === "/workbench/contract/cleanup/reopen-candidates") return json({ candidates: [] });
    const acct = account[mode];
    if (p === "/workbench/settings" && req.method === "GET") {
      return json({ admin: false, settings: UI_KEYS.map((k) => ({ key: k, value: acct.get(k)?.value ?? null, version: acct.get(k)?.version ?? 0 })) });
    }
    const sm = /^\/workbench\/settings\/(.+)$/.exec(p);
    if (sm) {
      const k = decodeURIComponent(sm[1]);
      if (!UI_KEYS.includes(k)) return json({ error: "not a setting" }, 404);
      const n = (acct.get(k)?.version ?? 0) + 1;
      if (req.method === "DELETE") { acct.set(k, { value: null, version: n }); return json({ key: k, value: null, version: n }); }
      if (req.method === "PUT") { acct.set(k, { value: body.value, version: n }); return json({ key: k, value: body.value, version: n }); }
    }
    // the flags routes take JSON only when they carry a body (routes/flags.ts jsonBody)
    if (p === "/workbench/contract/flags" && req.method === "POST") {
      if (!/^application\/json/.test(req.headers["content-type"] || "")) return json({ error: "invalid request: the body must be a JSON object" }, 400);
      if (behave === "fail") { behave = "ok"; return json({ error: "internal" }, 500); }
      if (behave === "slow") { behave = "ok"; const r = flags.handle(me, req.method, req.url, body); await new Promise((x) => setTimeout(x, 3000)); return json(r.body, r.status); }
    }
    const gapsRoute = p.startsWith("/workbench/contract/gaps") || p === "/workbench/contract/documents/coverage" || p === "/workbench/contract/documents/pending-refs"
      || (p === "/workbench/documents/references" && req.method === "GET");
    if (gapsRoute) { const g = gaps.handle(me, req.method, req.url, body); if (g) return json(g.body, g.status); }
    const cr = chg.handle(mode, req.method, req.url, body);
    if (cr) return json(cr.body, cr.status);
    const fr = flags.handle(me, req.method, req.url, body);
    if (fr) return json(fr.body, fr.status);
    const r = docs.handle(mode, req.method, req.url, body);
    if (r) return json(r.body, r.status);
    json({ error: "not found" }, 404);
  });
}).listen(9000, () => console.log("stub up"));
