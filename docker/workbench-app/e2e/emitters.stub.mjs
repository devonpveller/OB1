// Stub for the attention EMITTERS e2e lab (rwr-attention-emitters): the search stub plus contract/attention per person (the real rules:
// the switch checked on every event, a don't-track topic writes nothing, the topic in a body), GET /__att (every person's state and rows),
// POST /__fail/<on|off> (the events route answers 500). Based on the Ctrl+K search stub (rwr-search), the Saved stub (rwr-saved) with the own-thoughts search, the locked document's holdings and topics added: the shell's reads and the two shared fakes the vitest suite
// (test/library.test.tsx) drives - the documents back end (docs-fake.mjs) and the Library's own routes (library-fake.mjs:
// the account's UI keys, source-states, search, the to-place queue) - so the two cannot drift.
//   POST /__mode/<alice|bob>              who the next requests belong to
//   POST /__reset                         the planted data again, empty accounts, empty log
//   POST /__lifecycle/<source id>/<state> change a shared source's state (active, suppressed, unlinked) or erase it ("erased")
//   POST /__rename/<source id>            body {title}: the shared source's title (a long one, to try the layout)
//   POST /__plant/<person>/<key>          body {value}: set one of that person's account keys, as another browser would
//   GET  /__log                           every request seen (method, url, mode, whether the door key was present)
//   GET  /__saved                         every saved row (all owners), for the driver's checks
//   POST /__held                          body {sources:[ids], claims:[ids]}: what the locked document already cites / has waiting (alice)
//   POST /__topics                        body {topics:[names]}: the locked document's topics
//   GET  /__thoughts                      every thought (all owners)
//   GET  /__db                            the to-place rows (all owners), both accounts, and the planted ids
import http from "node:http";
import { createFake, PEOPLE } from "./docs-fake.mjs";
import { createSavedFake } from "./saved-fake.mjs";
import { createThoughtsFake } from "./thoughts-fake.mjs";
import { createLibraryFake, SRC, SRC_HIDDEN, SRC_CUT, SRC_GONE, SRC_HELD_A, CLAIM_SHARED, CLAIM_PRIVATE_A, PRIVATE_MARKER } from "./library-fake.mjs";

const KEY = process.env.LAB_KEY || "";
const docs = createFake();
const lib = createLibraryFake({ docs });
const saved = createSavedFake();
const thoughts = createThoughtsFake();
let held = { sources: [], claims: [] };
let topics = [];
const plantThoughts = () => {
  thoughts.reset();
  thoughts.plant(PEOPLE.alice.sub, "THOUGHT-ALICE compost tea on the beans\nsecond line");
  thoughts.plant(PEOPLE.alice.sub, "THOUGHT-ALICE-TWO a second private note about hardware");
  thoughts.plant(PEOPLE.bob.sub, "THOUGHT-BOB tomato feed notes");
};
plantThoughts();
let mode = "alice";
let log = [];
const ATT = {}; // sub -> { state, untracked:Set, events:[] }
let failEvents = false;
const att = (sub) => (ATT[sub] ??= { state: null, untracked: new Set(), events: [] });
const SLUG = /^[a-z0-9][a-z0-9_.:-]{0,79}$/;

http.createServer((req, res) => {
  const json = (o, s = 200, h = {}) => { res.writeHead(s, { "content-type": "application/json", "cache-control": "no-store", ...h }); res.end(JSON.stringify(o)); };
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    const u = new URL(req.url, "http://x");
    let m0;
    const p = u.pathname;
    let body = {};
    try { body = raw ? JSON.parse(raw) : {}; } catch { return json({ error: "bad json" }, 400); }
    if (p === "/__log") return json(log);
    if (p === "/__db") {
      return json({ pending: lib.pendingRows(), accounts: { alice: lib.account("alice"), bob: lib.account("bob") },
        ids: { SRC: Array.from({ length: 12 }, (_, i) => SRC(i + 1)), SRC_HIDDEN, SRC_CUT, SRC_GONE, SRC_HELD_A, CLAIM_SHARED, CLAIM_PRIVATE_A, PRIVATE_MARKER } });
    }
    if (p === "/__att") return json(Object.fromEntries(Object.entries(ATT).map(([k, v]) => [k, { state: v.state, untracked: [...v.untracked], events: v.events }])));
    m0 = /^\/__fail\/(on|off)$/.exec(p);
    if (m0) { failEvents = m0[1] === "on"; return json({ failEvents }); }
    if (p === "/__saved") return json(saved.rows());
    if (p === "/__thoughts") return json(thoughts.rows());
    if (p === "/__held") { held = { sources: body.sources ?? [], claims: body.claims ?? [] }; return json({ ok: true }); }
    if (p === "/__topics") { topics = body.topics ?? []; return json({ ok: true }); }
    if (p === "/__reset") { for (const k of Object.keys(ATT)) delete ATT[k]; failEvents = false; docs.reset(); lib.reset(); saved.reset(); plantThoughts(); held = { sources: [], claims: [] }; topics = []; log = []; mode = "alice"; return json({ ok: true }); }
    let m = /^\/__mode\/(\w+)$/.exec(p);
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
    if (p === "/workbench/auth/me") return json({ mode: "forward-auth", signed_in: true, kind: "user", subject_sub: me.sub, name: me.name });
    if (p === "/workbench/contract/sessions") return json({ sessions: [] });
    if (p === "/workbench/intake/jobs") return json({ jobs: [] });
    if (p === "/workbench/contract/cleanup/sources") return json({ sources: [], total: 0 });
    if (p === "/workbench/contract/cleanup/reopen-candidates") return json({ candidates: [] });
    if (p === "/workbench/contract/library/recent") return json({ sources: [], total: 0 });
    if (p === "/workbench/contract/library/waiting-claims") return json({ claims: [], total: 0 });
    if (p === "/workbench/contract/documents/coverage") return json({ hubs: topics.map((t) => ({ centre: { slug: "wiki/" + t, title: t }, thin: false, contested: false, sources: 1, why: [], links: [], seeds: [] })), sessions: [] });
    if (p === "/workbench/documents/references") return json({ references: held.sources.map((id, i) => ({ origin: "o", seq: i, reference_id: "r" + i, source_id: id, pinned_revision: 1, scope: "source", title: "t" })) });
    if (p === "/workbench/contract/documents/pending-refs" && req.method === "GET") {
      const mine = lib.pendingRows().filter((x) => x.owner === me.sub);
      return json({ path: u.searchParams.get("path"), pending_refs: [...held.claims.map((id, i) => ({ id: "p" + i, source_id: null, claim_id: id, section: "", quote: "", added_from: "x", created_at: "" })),
        ...mine.map((x) => ({ id: x.id, source_id: x.source_id, claim_id: x.claim_id, section: "", quote: "", added_from: x.added_from, created_at: x.created_at }))], total: 0 });
    }
    if (p.startsWith("/workbench/contract/attention")) {
      const a = att(me.sub);
      const view = () => ({ state: a.state ?? "off", asked: a.state !== null, rows: a.events.length, untracked: [...a.untracked].sort(),
        notice: { counted: "Counted, per topic: opens, minutes, cites, searches, research, discussion, saves.", never_kept: "Never kept: any text, whether from a private source or typed by you.",
          used_for: "Used only for your own Insights and suggestions.", private: "Private to you: it stays on this server, no other person sees it and it goes to no model.",
          retention: "Events older than 12 weeks are removed every night; Clear history removes them all now.", untracked: "Your don't-track list holds the topic references you chose; it is kept until you track a topic again." } });
      if (p === "/workbench/contract/attention" && req.method === "GET") return json(view());
      if (p === "/workbench/contract/attention/state" && req.method === "PUT") { a.state = body.state; return json(view()); }
      if (p === "/workbench/contract/attention/events" && req.method === "POST") {
        if (failEvents) return json({ error: "boom" }, 500);
        let n = 0;
        for (const e of body.events ?? []) { if (!SLUG.test(e.topic)) return json({ error: "bad topic" }, 400); if (a.state === "on" && !a.untracked.has(e.topic)) { a.events.push({ topic: e.topic, kind: e.kind, count: e.count ?? 1 }); n++; } }
        return json({ recorded: n });
      }
      if (p === "/workbench/contract/attention/untracked" && (req.method === "PUT" || req.method === "DELETE")) { if (req.method === "PUT") a.untracked.add(body.topic); else a.untracked.delete(body.topic); return json({ topic: body.topic, tracked: req.method === "DELETE" }); }
      return json({ error: "not found" }, 404);
    }
    const r = thoughts.handle(me, req.method, req.url) ?? lib.handle(mode, req.method, req.url, body) ?? saved.handle(PEOPLE[mode], req.method, req.url, body) ?? docs.handle(mode, req.method, req.url, body);
    if (r) return json(r.body, r.status, r.headers);
    json({ error: "not found" }, 404);
  });
}).listen(9000, () => console.log("stub up"));
