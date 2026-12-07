// Stub workbench for the Review screen's e2e lab (rwr-doc-review; built from history.stub.mjs): the shell's reads, the account's UI state keys, the documents back end
// from docs-fake.mjs, the versions back end from versions-fake.mjs (the same two fakes the vitest suite, test/history.test.tsx,
// drives) and the gaps back end from gaps-fake.mjs (the document screen's Coverage tab reads it). Records every request.
//   POST /__mode/<alice|bob>   who the next requests belong to
//   POST /__reset              the planted data again (three versions, one snapshot), empty accounts and log
//   GET  /__log                every request seen (method, url, mode, whether the door key was present, body)
//   GET  /__db                 the fake's documents (path, owner, history, raw file once saved) and trail, for the driver's checks
import http from "node:http";
import { createFake, PEOPLE } from "./docs-fake.mjs";
import { createGapsFake } from "./gaps-fake.mjs";
import { createVersionsFake } from "./versions-fake.mjs";
import { createChangesFake } from "./changes-fake.mjs";

const KEY = process.env.LAB_KEY || "";
const fake = createFake();
const gaps = createGapsFake({ ownsDocument: (w, p) => fake.db().docs.get(p)?.owner === w.sub, isListed: (_w, p) => fake.db().docs.has(p) });
const vers = createVersionsFake({ docs: fake });
const chg = createChangesFake({ docs: fake });
const CPU = "documents/k-a/Hardware/cpu.md";
const fm = (t) => `---\ntitle: "ALPHA Upgrading the CPU"\n---\n${t}`;
const MARK = "PRIVATE-REVIEW-MARKER-5521";
const BODY = ["ALPHA line one", "ALPHA line two", "ALPHA line three", "ALPHA line four", "ALPHA line five", "ALPHA line six", "ALPHA line seven", "ALPHA line eight"];
const LONGWORD = "ALPHA a title with one long unbroken word " + "w".repeat(60);
// alice's CPU document at v2 (eight body lines) and one change of three parts (a rewrite, a deletion, an insertion) with the marker in it;
// bob's own document has a change of his own, every word of it BRAVO
const plant = () => {
  gaps.reset(); vers.reset(); chg.reset();
  const g = fake.handle("alice", "GET", `/workbench/documents/file?path=${encodeURIComponent(CPU)}`);
  fake.handle("alice", "PUT", `/workbench/documents/file?path=${encodeURIComponent(CPU)}&commit=1`, { content: fm(BODY.join("\n")), if_match: g.body.hash });
  chg.plant({ owner: "alice", path: CPU, title: LONGWORD, origin_kind: "research", origin_ref: "run-7", origin_class: "local", parts: [
    { start: 4, old: ["ALPHA line two"], neu: [`ALPHA line two, rewritten ${MARK}`] },
    { start: 7, old: ["ALPHA line five"], neu: [] },
    { start: 9, old: [], neu: ["ALPHA inserted line " + "q".repeat(70)] },
  ] });
  chg.plant({ owner: "bob", path: "documents/k-b/bravo.md", title: "BRAVO tidy the text", origin_kind: "chat", parts: [{ start: 3, old: ["BRAVO text."], neu: ["BRAVO text, tidied."] }] });
};
plant();
let mode = "alice";
let log = [];
let account = { alice: new Map(), bob: new Map() };
const UI_KEYS = ["ui.locked_document", "ui.last_document", "ui.start_screen", "library.recent"];

http.createServer((req, res) => {
  const json = (o, s = 200) => { res.writeHead(s, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(o)); };
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    const u = new URL(req.url, "http://x");
    const p = u.pathname;
    if (p === "/__log") return json(log);
    if (p === "/__db") {
      const db = fake.db();
      return json({ docs: [...db.docs].map(([path, d]) => ({ path, owner: d.owner, title: d.title, history: d.history, raw: d.raw ?? null })), trail: db.trail, research: db.research, snapshots: vers.snapshots(), changes: chg.all() });
    }
    if (p === "/__reset") { fake.reset(); plant(); log = []; account = { alice: new Map(), bob: new Map() }; mode = "alice"; return json({ ok: true }); }
    const m = /^\/__mode\/(\w+)$/.exec(p);
    if (m && PEOPLE[m[1]]) { mode = m[1]; return json({ mode }); }
    log.push({ method: req.method, url: req.url, mode, keyOk: req.headers["x-brain-key"] === KEY, body: raw });
    let body = {};
    try { body = raw ? JSON.parse(raw) : {}; } catch { return json({ error: "bad json" }, 400); }
    const me = PEOPLE[mode];
    if (p === "/workbench/workspace/whoami") return json({ subject_sub: me.sub, actor_sub: me.sub, name: me.name });
    if (p === "/workbench/contract/attention" && req.method === "GET") return json({ state: "off", asked: false, rows: 0, untracked: [], notice: { counted: "", never_kept: "", used_for: "", private: "", retention: "", untracked: "" } }); // rwr-attention-emitters: the shell reads the person's own switch once; off = never answered
    if (p === "/workbench/auth/me") return json({ mode: "forward-auth", signed_in: true, kind: "user", subject_sub: me.sub, name: me.name });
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
    // the lifecycle routes take JSON only (documents_lifecycle.ts jsonOnly)
    if (["/workbench/documents/unarchive", "/workbench/documents/delete-forever", "/workbench/documents/empty-trash"].includes(p)
      && !/^application\/json/.test(req.headers["content-type"] || "")) return json({ error: "this route takes application/json" }, 415);
    // the gaps routes take JSON only when they carry a body (routes/gaps.ts jsonBody)
    if (p.startsWith("/workbench/contract/gaps") && ["POST", "PATCH"].includes(req.method) && !/^application\/json/.test(req.headers["content-type"] || "")) return json({ error: "invalid request: the body must be a JSON object" }, 400);
    const gr = gaps.handle(me, req.method, req.url, body);
    if (gr) {
      return json(gr.body, gr.status);
    }
    // the changes routes take JSON only on a POST (routes/documents_changes.ts jsonOnly)
    if (p.startsWith("/workbench/documents/changes") && req.method === "POST" && /\/(decide)$/.test(p) && !/^application\/json/.test(req.headers["content-type"] || "")) return json({ error: "this route takes application/json" }, 415);
    const cr = chg.handle(mode, req.method, req.url, body);
    if (cr) return json(cr.body, cr.status);
    const vr = vers.handle(mode, req.method, req.url, body);
    if (vr) return json(vr.body, vr.status);
    // the versions routes take JSON only (routes/documents_versions.ts jsonOnly)
    const r = fake.handle(mode, req.method, req.url, body);
    if (r) return json(r.body, r.status);
    json({ error: "not found" }, 404);
  });
}).listen(9000, () => console.log("stub up"));
