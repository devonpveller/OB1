// Stub workbench for the Library time strip e2e lab (rwr-lib-timeline): the Saved stub (below) plus the Insights days read (timeline-fake.mjs) and the
// account's library.timeline_span key (library-fake.mjs), so the strip's four tabs, its remembered span and two people can be driven by a real browser.
//   POST /__saved-at                      body {person, item, kind, daysAgo}: a saved row made N UTC days ago (the strip counts saves per day)
//   POST /__days/<person>                 body {day, points}: attention for one day (the Insights days read); POST /__days-state/<person> body {state}
//   POST /__nokey                         body {off}: the account has no library.timeline_span key (slot 807 not applied)
//   POST /__fail                          body {what: "settings"|"days"|"span-put"|null}: that read / write answers 500 until cleared
//   GET  /__account/<person>              the person's account keys (the span lives here, never in the browser)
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
import { createDaysFake } from "./timeline-fake.mjs";
import { createInsightsFake } from "./insights-fake.mjs"; // V8 landing R8: the Insights tab's own reads (rwr-ins-ui-a gates the strip on them)
import { createLibraryFake, SPAN_KEY, SRC, SRC_HIDDEN, SRC_CUT, SRC_GONE, SRC_HELD_A, CLAIM_SHARED, CLAIM_PRIVATE_A, PRIVATE_MARKER } from "./library-fake.mjs";

const KEY = process.env.LAB_KEY || "";
const docs = createFake();
const lib = createLibraryFake({ docs });
const saved = createSavedFake();
const days = createDaysFake();
// V8 landing R8: the Insights tab (rwr-ins-ui-a) reads the strip's days only once the person has answered its first-run question
// (GET .../attention/insights/tracked); here both people have answered and tracking follows /__days-state. The days read itself stays
// the days fake's (it answers first); every other .../attention/insights/* read is the insights fake's.
const ins = createInsightsFake();
const insAnswered = () => { ins.reset(); for (const person of ["alice", "bob"]) ins.setState(person, "on"); };
insAnswered();
let failing = null;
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
    m = /^\/__days\/(\w+)$/.exec(p);
    if (m && PEOPLE[m[1]]) { const d = new Date((Math.floor(Date.now() / 86400000) - Number(body.daysAgo ?? 0)) * 86400000).toISOString().slice(0, 10); days.plant(m[1], d, Number(body.points)); return json({ ok: true }); }
    m = /^\/__days-state\/(\w+)$/.exec(p);
    if (m && PEOPLE[m[1]]) { days.setState(m[1], String(body.state)); ins.setState(m[1], String(body.state)); return json({ ok: true }); }
    if (p === "/__nokey") { lib.setNoSpanKey(!!body.off); return json({ ok: true }); }
    if (p === "/__fail") { failing = body.what ?? null; return json({ ok: true }); }
    m = /^\/__account\/(\w+)$/.exec(p);
    if (m && PEOPLE[m[1]]) return json(lib.account(m[1]));
    if (p === "/__reset") { docs.reset(); lib.reset(); saved.reset(); days.reset(); lib.setNoSpanKey(false); failing = null; log = []; mode = "alice"; insAnswered(); return json({ ok: true }); }
    m = /^\/__mode\/(\w+)$/.exec(p);
    if (m && PEOPLE[m[1]]) { mode = m[1]; return json({ mode }); }
    m = /^\/__lifecycle\/([^/]+)\/(\w+)$/.exec(p);
    if (m) { if (m[2] === "erased") { lib.erase(m[1]); saved.erase(m[1]); } else { lib.setLifecycle(m[1], m[2]); if (m[2] !== "active") saved.hide(m[1], "wrong source"); } return json({ ok: true }); }
    m = /^\/__rename\/([^/]+)$/.exec(p);
    if (m) { lib.rename(m[1], String(body.title ?? "")); return json({ ok: true }); }
    m = /^\/__plant\/(\w+)\/(.+)$/.exec(p);
    if (m && PEOPLE[m[1]]) { lib.plantAccount(m[1], decodeURIComponent(m[2]), body.value); return json({ ok: true }); }
    log.push({ method: req.method, url: req.url, mode, keyOk: req.headers["x-brain-key"] === KEY });
    const me = PEOPLE[mode];
    if (p === "/workbench/workspace/whoami") return json({ subject_sub: me.sub, actor_sub: me.sub, name: me.name });
    if (p === "/workbench/contract/attention" && req.method === "GET") return json({ state: "off", asked: false, rows: 0, untracked: [], notice: { counted: "", never_kept: "", used_for: "", private: "", retention: "", untracked: "" } }); // rwr-attention-emitters: the shell reads the person's own switch once; off = never answered
    if (p === "/workbench/auth/me") return json({ mode: "forward-auth", signed_in: true, kind: "user", subject_sub: me.sub, name: me.name });
    if (p === "/workbench/contract/sessions") return json({ sessions: [] });
    if (p === "/workbench/intake/jobs") return json({ jobs: [] });
    if (p === "/workbench/contract/cleanup/sources") return json({ sources: [], total: 0 });
    if (p === "/workbench/contract/cleanup/reopen-candidates") return json({ candidates: [] });
    if (p === "/workbench/contract/library/recent") return json({ sources: [], total: 0 });
    if (p === "/workbench/contract/library/waiting-claims") return json({ claims: [], total: 0 });
    if (failing === "settings" && p === "/workbench/settings" && req.method === "GET") return json({ error: "database says: relation user_settings does not exist" }, 500);
    if (failing === "days" && p.endsWith("/insights/days")) return json({ error: "database says: relation attention_events does not exist" }, 500);
    if (failing === "span-put" && req.method === "PUT" && p.endsWith(SPAN_KEY)) return json({ error: "down" }, 500);
    if (p === "/workbench/contract/ideas" && req.method === "GET") return json({ ideas: [] }); // the Insights tab names topics from the person's ideas
    const r = days.handle(mode, req.method, req.url) ?? ins.handle(mode, req.method, req.url, body) ?? lib.handle(mode, req.method, req.url, body) ?? saved.handle(PEOPLE[mode], req.method, req.url, body) ?? docs.handle(mode, req.method, req.url, body);
    if (r) return json(r.body, r.status, r.headers);
    json({ error: "not found" }, 404);
  });
}).listen(9000, () => console.log("stub up"));
