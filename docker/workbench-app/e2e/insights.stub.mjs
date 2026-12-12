// Stub workbench for the Library > Insights e2e lab (rwr-ins-ui-a): the library stub (rwr-lib-shell) and the saved back end behind the shared Insights fake
// (insights-fake.mjs: the real attention and Insights routes of rwr-ins-api-a). Test hooks:
//   POST /__ins-plant/<person>   body {topic, kind, n, daysAgo}: attention for one topic     POST /__ins-state/<person>   body {state, asked}
//   POST /__ins-library/<person> body {documents, ...}   POST /__ins-ideas   body {person, id, title}: a title the Ideas list answers with
//   (rwr-ins-ui-b) POST /__ins-place/<person> {topic, place}   /__ins-newsince/<person> {topic, v}   /__ins-warming/<person> {pair}   /__ins-shifted/<person> {topic}
//                  /__ins-inlets/<person> {inlets, interests}   /__ins-adjacent/<person> {row}   /__ins-ideas-made: the ideas captured through POST /workbench/ideas
//   POST /__fail                 body {what: "interests"|"tracked"|null}: that read answers 500 until cleared
// (the Saved stub:) Stub workbench for the Saved e2e lab (rwr-saved), the library stub (rwr-lib-shell) with the saved back end in front of it: the shell's reads and the two shared fakes the vitest suite
// (test/library.test.tsx) drives - the documents back end (docs-fake.mjs) and the Library's own routes (library-fake.mjs:
// the account's UI keys, source-states, search, the to-place queue) - so the two cannot drift.
//   POST /__mode/<alice|bob>              who the next requests belong to
//   POST /__reset                         the planted data again, empty accounts, empty log
//   POST /__lifecycle/<source id>/<state> change a shared source's state (active, suppressed, unlinked) or erase it ("erased")
//   POST /__rename/<source id>            body {title}: the shared source's title (a long one, to try the layout)
//   POST /__plant/<person>/<key>          body {value}: set one of that person's account keys, as another browser would
//   GET  /__log                           every request seen (method, url, mode, whether the door key was present)
//   GET  /__saved                         every saved row (all owners), for the driver's checks
//   GET  /__db                            the to-place rows (all owners), both accounts, and the planted ids
import http from "node:http";
import { createFake, PEOPLE } from "./docs-fake.mjs";
import { createSavedFake } from "./saved-fake.mjs";
import { createInsightsFake } from "./insights-fake.mjs";
import { createLibraryFake, SPAN_KEY, SRC, SRC_HIDDEN, SRC_CUT, SRC_GONE, SRC_HELD_A, CLAIM_SHARED, CLAIM_PRIVATE_A, PRIVATE_MARKER } from "./library-fake.mjs";

const KEY = process.env.LAB_KEY || "";
const docs = createFake();
const lib = createLibraryFake({ docs });
const saved = createSavedFake();
const ins = createInsightsFake();
let failing = null;
const ideas = { alice: [], bob: [] };
let mode = "alice";
let log = [];

http.createServer((req, res) => {
  const json = (o, s = 200, h = {}) => { res.writeHead(s, { "content-type": "application/json", "cache-control": "no-store", ...h }); res.end(JSON.stringify(o)); };
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    const u = new URL(req.url, "http://x");
    const p = u.pathname;
    let m;
    let body = {};
    try { body = raw ? JSON.parse(raw) : {}; } catch { return json({ error: "bad json" }, 400); }
    if (p === "/__log") return json(log);
    if (p === "/__db") {
      return json({ pending: lib.pendingRows(), accounts: { alice: lib.account("alice"), bob: lib.account("bob") },
        ids: { SRC: Array.from({ length: 12 }, (_, i) => SRC(i + 1)), SRC_HIDDEN, SRC_CUT, SRC_GONE, SRC_HELD_A, CLAIM_SHARED, CLAIM_PRIVATE_A, PRIVATE_MARKER } });
    }
    if (p === "/__saved") return json(saved.rows());
    if (p === "/__saved-at" && req.method === "POST") {
      const who = PEOPLE[body.person];
      const r = who && saved.handle(who, "POST", "/workbench/contract/saved", { item_kind: "source", item_id: SRC(Number(body.item)), kind: body.kind ?? "reading" });
      if (!r || r.status >= 300) return json({ error: "not planted" }, 400);
      const row = saved.rows().find((x) => x.id === r.body.id);
      const day = Math.floor(Date.now() / 86400000) - Number(body.daysAgo ?? 0);
      row.created_at = new Date(day * 86400000 + 9 * 3600e3).toISOString();
      return json({ ok: true });
    }
    m = /^\/__ins-plant\/(\w+)$/.exec(p);
    if (m && PEOPLE[m[1]]) { ins.plant(m[1], String(body.topic), String(body.kind), Number(body.n ?? 1), Number(body.daysAgo ?? 0)); return json({ ok: true }); }
    m = /^\/__ins-state\/(\w+)$/.exec(p);
    if (m && PEOPLE[m[1]]) { ins.setState(m[1], String(body.state), body.asked !== false); return json({ ok: true }); }
    m = /^\/__ins-library\/(\w+)$/.exec(p);
    if (m && PEOPLE[m[1]]) { ins.setLibrary(m[1], body); return json({ ok: true }); }
    m = /^\/__ins-(place|newsince|warming|shifted|inlets|adjacent)\/(\w+)$/.exec(p);
    if (m && PEOPLE[m[2]]) {
      if (m[1] === "place") ins.setPlace(m[2], String(body.topic), body.place);
      else if (m[1] === "newsince") ins.setNewSince(m[2], String(body.topic), body.v);
      else if (m[1] === "warming") ins.plantWarming(m[2], body.pair);
      else if (m[1] === "shifted") ins.plantShifted(m[2], body.topic);
      else if (m[1] === "inlets") ins.setInlets(m[2], body);
      else ins.plantAdjacent(m[2], body.row);
      return json({ ok: true });
    }
    if (p === "/__ins-ideas-made") return json(ins.ideasMade());
    if (p === "/__ins-ideas") { ideas[body.person].push({ id: body.id, title: body.title }); return json({ ok: true }); }
    if (p === "/__ins-calls") return json(ins.calls());
    m = /^\/__ins-untracked\/(\w+)$/.exec(p);
    if (m && PEOPLE[m[1]]) return json(ins.untracked(m[1]));
    if (p === "/__nokey") { lib.setNoSpanKey(!!body.off); return json({ ok: true }); }
    if (p === "/__fail") { failing = body.what ?? null; return json({ ok: true }); }
    m = /^\/__account\/(\w+)$/.exec(p);
    if (m && PEOPLE[m[1]]) return json(lib.account(m[1]));
    if (p === "/__reset") { docs.reset(); lib.reset(); saved.reset(); ins.reset(); ideas.alice = []; ideas.bob = []; lib.setNoSpanKey(false); failing = null; log = []; mode = "alice"; return json({ ok: true }); }
    m = /^\/__mode\/(\w+)$/.exec(p);
    if (m && PEOPLE[m[1]]) { mode = m[1]; return json({ mode }); }
    m = /^\/__lifecycle\/([^/]+)\/(\w+)$/.exec(p);
    if (m) { if (m[2] === "erased") { lib.erase(m[1]); saved.erase(m[1]); } else { lib.setLifecycle(m[1], m[2]); if (m[2] !== "active") saved.hide(m[1], "wrong source"); } return json({ ok: true }); }
    m = /^\/__rename\/([^/]+)$/.exec(p);
    if (m) { lib.rename(m[1], String(body.title ?? "")); return json({ ok: true }); }
    m = /^\/__plant\/(\w+)\/(.+)$/.exec(p);
    if (m && PEOPLE[m[1]]) { lib.plantAccount(m[1], decodeURIComponent(m[2]), body.value); return json({ ok: true }); }
    log.push({ method: req.method, url: req.url, mode, keyOk: req.headers["x-brain-key"] === KEY, body: req.method === "DELETE" ? { raw: raw.slice(0, 80), ct: req.headers["content-type"], te: req.headers["transfer-encoding"] } : undefined });
    const me = PEOPLE[mode];
    if (p === "/workbench/workspace/whoami") return json({ subject_sub: me.sub, actor_sub: me.sub, name: me.name });
    if (p === "/workbench/auth/me") return json({ mode: "forward-auth", signed_in: true, kind: "user", subject_sub: me.sub, name: me.name });
    if (p === "/workbench/contract/sessions") return json({ sessions: [] });
    if (p === "/workbench/intake/jobs") return json({ jobs: [] });
    if (p === "/workbench/contract/cleanup/sources") return json({ sources: [], total: 0 });
    if (p === "/workbench/contract/cleanup/reopen-candidates") return json({ candidates: [] });
    if (p === "/workbench/contract/library/recent") return json({ sources: [], total: 0 });
    if (p === "/workbench/contract/library/waiting-claims") return json({ claims: [], total: 0 });
    if (failing === "settings" && p === "/workbench/settings" && req.method === "GET") return json({ error: "database says: relation user_settings does not exist" }, 500);
    if (failing && p.endsWith("/insights/" + failing)) return json({ error: "database says: relation attention_events does not exist" }, 500);
    if (p === "/workbench/contract/ideas" && req.method === "GET") return json({ ideas: ideas[mode].map((i) => ({ ...i, status: "new", summary: "", current_revision: 1, updated_at: "2026-12-01T00:00:00Z" })) });
    if (failing === "span-put" && req.method === "PUT" && p.endsWith(SPAN_KEY)) return json({ error: "down" }, 500);
    const r = ins.handle(mode, req.method, req.url, body) ?? lib.handle(mode, req.method, req.url, body) ?? saved.handle(PEOPLE[mode], req.method, req.url, body) ?? docs.handle(mode, req.method, req.url, body);
    if (r) return json(r.body, r.status, r.headers);
    json({ error: "not found" }, 404);
  });
}).listen(9000, () => console.log("stub up"));
