// Stub workbench for the rwr-r4-home-chat lab: Home, Chat and Ideas behind one HTTP door that, like the real one, answers only a request carrying the lab's key.
// Chat, Ideas, whoami and sessions are the fake of chat-fake.mjs (the SAME module the vitest suites use); Home's other reads (documents, podcasts, requests, the
// library cards) are answered here in the real routes' shapes (contracts/routes: documents, podcasts, library recent / waiting-claims).
//   POST /__mode/<alice|bob|nobody>      who the next requests belong to
//   POST /__hook/<name> {json}           a hook of the fake (inject, fail-list, chat, ...)
//   POST /__fail {path, method?, mode}   mode: status:<n> | drop | hang | html | after:<n> (the fake RUNS the request, then answers <n>)   - exact path, query ignored
//                                        slow:<ms> answers after <ms> as usual; with "once": true the planted failure serves one request
//   POST /__fail-clear                   remove every planted failure
//   POST /__plant {docs, claims}         how many documents Home lists (default 3) and how many claims wait (default 14292)
//   GET  /__ids  /__log  /__rooms        planted ids, every request seen, the rooms and their entries
import http from "node:http";
import { createChatFake, plant } from "./chat-fake.mjs";

const KEY = process.env.LAB_KEY || "";
const fake = createChatFake();
const ids = plant(fake);
const H = 3600 * 1000;
const ago = (ms) => new Date(Date.now() - ms).toISOString();
let docsN = 3, claimsN = 14292;
const fails = [];
const log = [];
const docs = () => Array.from({ length: docsN }, (_, i) => ({ id: `a0000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`, title: "ALPHA document number " + (i + 1), path: `documents/alpha-${i + 1}.md`, updated: ago((i + 1) * H), outbound_links: i % 2 ? [{}] : [] }));
const homeRead = (p) => {
  if (p === "/workbench/contract/documents") return { documents: docs() };
  if (p === "/workbench/contract/podcasts") return { podcasts: [{ id: "e1", title: "ALPHA digest episode", seconds: 840, shared: false, mine: true, created_at: ago(H) }] };
  if (p === "/workbench/contract/podcasts/requests") return { requests: [{ id: "r1", title: "ALPHA rendering now", state: "rendering", episode_id: null, created_at: ago(H) }] };
  if (p === "/workbench/contract/library/recent") return { days: 7, sources_total: 2, claims_total: 682, sources: [{ id: "a", title: "Shared source first", url: null, content_type: "web_article", created_at: ago(H) }, { id: "b", title: "Shared source second", url: null, content_type: "pdf", created_at: ago(2 * H) }] };
  if (p === "/workbench/contract/library/waiting-claims") return { total: claimsN, claims: [1, 2, 3, 4, 5].map((i) => ({ id: "k" + i, text: "Shared claim with one source " + i, created_at: ago(i * H) })) };
  return null;
};

http.createServer((req, res) => {
  const json = (o, s = 200) => { res.writeHead(s, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(o)); };
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    const p = req.url.split("?")[0];
    if (p === "/__log") return json(log);
    if (p === "/__ids") return json(ids);
    if (p === "/__rooms") return json([...fake.rooms.values()].map((r) => ({ id: r.id, owner: r.owner, kind: r.kind, entries: r.entries.length })));
    let m = p.match(/^\/__mode\/(\w+)$/);
    if (m && fake.people[m[1]]) { fake.state.mode = m[1]; return json({ mode: m[1] }); }
    m = p.match(/^\/__hook\/([\w-]+)$/);
    if (m) return json(fake.hook(m[1], raw ? JSON.parse(raw) : {}));
    if (p === "/__fail") { fails.push(JSON.parse(raw)); return json({ n: fails.length }); }
    if (p === "/__fail-clear") { fails.length = 0; return json({}); }
    if (p === "/__plant") { const b = JSON.parse(raw || "{}"); if (b.docs !== undefined) docsN = b.docs; if (b.claims !== undefined) claimsN = b.claims; return json({ docsN, claimsN }); }
    const keyOk = req.headers["x-brain-key"] === KEY;
    log.push({ method: req.method, url: req.url, who: fake.state.mode, keyOk });
    if (!keyOk) return json({ error: "unauthorized" }, 401);
    let body; try { body = raw ? JSON.parse(raw) : undefined; } catch { return json({ error: "bad json" }, 400); }
    const f = fails.find((x) => x.path === p && (!x.method || x.method === req.method));
    if (f?.once) fails.splice(fails.indexOf(f), 1);
    const answer = () => {
      // the look-up of a document by its path (a chat about a document): the first Home document is the fake's planted one
      if (req.method === "GET" && p === "/workbench/documents/state") return { status: 200, body: { id: req.url.includes("alpha-1.md") ? ids.doc : "bbbbbbbb-0000-4000-8000-000000000002", path: "x.md" } };
      const h = req.method === "GET" ? homeRead(p) : null;
      if (h) return { status: 200, body: h };
      return fake.handle(req.method, req.url, body, fake.state.mode);
    };
    if (f) {
      if (f.mode === "drop") return req.socket.destroy();
      if (f.mode === "hang") return;
      if (f.mode === "html") { res.writeHead(200, { "content-type": "text/html" }); return res.end("<html>please sign in</html>"); }
      if (f.mode.startsWith("status:")) return json({ error: "internal" }, Number(f.mode.slice(7)));
      if (f.mode.startsWith("after:")) { answer(); return json({ error: "bad gateway" }, Number(f.mode.slice(6))); }
      if (f.mode.startsWith("slow:")) return void setTimeout(() => { const a = answer(); json(a.body, a.status); }, Number(f.mode.slice(5)));
    }
    const a = answer();
    if (a.drop) return req.socket.destroy();
    if (a.hang) return;
    json(a.body, a.status);
  });
}).listen(Number(process.env.STUB_PORT || 9000), process.env.STUB_HOST || "127.0.0.1");
