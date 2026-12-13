// Stub workbench for the shell e2e lab: answers the six reads the shell makes from a fixed fixture, per
// "mode" (the person the stub pretends the request belongs to), and records every request it gets.
//   POST /__mode/<alice|bob|default>   switch who the next requests belong to
//   GET  /__log                        every request seen (method, url, whether the door key was present)
import http from "node:http";

const KEY = process.env.LAB_KEY || "";
const FX = {
  alice: {
    whoami: { subject_sub: "u-alice", actor_sub: "u-alice", name: "Alice Lab" },
    me: { mode: "forward-auth", signed_in: true, kind: "user", subject_sub: "u-alice", name: "Alice Lab" },
    sessions: 2, foreign: 1, jobs: [["retry"], ["cancel"], ["cancel"], []], total: 3, candidates: [true, false],
  },
  bob: {
    whoami: { subject_sub: "u-bob", actor_sub: "u-bob", name: "Bob Builder" },
    me: { mode: "forward-auth", signed_in: true, kind: "user", subject_sub: "u-bob", name: "Bob Builder" },
    sessions: 0, foreign: 3, jobs: [["retry"], ["retry"]], total: 7, candidates: [],
  },
  default: {
    whoami: { subject_sub: "operator", actor_sub: "operator", name: "operator" },
    me: { mode: "default", signed_in: true, kind: "default", subject_sub: "operator", name: "operator" },
    sessions: 1, foreign: 0, jobs: [], total: 0, candidates: [],
  },
  // header mode, no identity header on the request: the default subject, kind "default", mode "header"
  header: {
    whoami: { subject_sub: "operator", actor_sub: "operator", name: "operator", kind: "default" },
    me: { mode: "header", signed_in: true, kind: "default", subject_sub: "operator", name: "operator" },
    sessions: 0, foreign: 2, jobs: [], total: 0, candidates: [],
  },
};
// The account (rwr-ui-state-keys): the four per-person UI state keys, per mode, versioned (a delete is a version).
const ACCOUNT = {
  alice: new Map([["ui.locked_document", { value: "documents/k-7f3a/plan.md", version: 1 }]]),
  bob: new Map(), default: new Map(), header: new Map(),
};
const TOMBS = { alice: new Map(), bob: new Map(), default: new Map(), header: new Map() };
const UI_KEYS = ["ui.locked_document", "ui.last_document", "ui.start_screen", "library.recent"];
const ver = (m, k) => ACCOUNT[m].get(k)?.version ?? TOMBS[m].get(k) ?? 0;
const PLAN_ID = "e0000000-0000-4000-8000-0000000000e1";
const DOCS = { "documents/k-7f3a/plan.md": "Alice plan" };
let mode = "alice";
const log = [];
http.createServer((req, res) => {
  const json = (o, s = 200) => { res.writeHead(s, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
  if (req.url === "/__log") return json(log);
  const am = req.url.match(/^\/__account\/(\w+)$/);
  if (am && ACCOUNT[am[1]]) return json(Object.fromEntries([...ACCOUNT[am[1]]].map(([k, v]) => [k, v])));
  const m = req.url.match(/^\/__mode\/(\w+)$/);
  if (m && FX[m[1]]) { mode = m[1]; return json({ mode }); }
  log.push({ method: req.method, url: req.url, mode, keyOk: req.headers["x-brain-key"] === KEY });
  const f = FX[mode];
  const p = req.url.split("?")[0];
  const body = () => new Promise((r) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => r(b ? JSON.parse(b) : {})); });
  if (p === "/workbench/contract/attention" && req.method === "GET") return json({ state: "off", asked: false, rows: 0, untracked: [], notice: { counted: "", never_kept: "", used_for: "", private: "", retention: "", untracked: "" } }); // rwr-attention-emitters: the shell reads the person's own switch once; off = never answered
  if (p === "/workbench/settings" && req.method === "GET") {
    return json({ admin: false, settings: UI_KEYS.map((k) => ({ key: k, value: ACCOUNT[mode].get(k)?.value ?? null, version: ver(mode, k) })) });
  }
  const sm = p.match(/^\/workbench\/settings\/(.+)$/);
  if (sm) {
    const k = decodeURIComponent(sm[1]);
    if (!UI_KEYS.includes(k)) return json({ error: "not a setting" }, 404);
    const q = new URL(req.url, "http://x").searchParams.get("version");
    if (req.method === "DELETE") {
      if (q !== null && Number(q) !== ver(mode, k)) return json({ error: `the setting changed since it was read (version ${ver(mode, k)}, not ${q})` }, 409);
      if (ACCOUNT[mode].has(k)) { const n = ver(mode, k) + 1; ACCOUNT[mode].delete(k); TOMBS[mode].set(k, n); }
      return json({ key: k, value: null, version: ver(mode, k) });
    }
    if (req.method === "PUT") return body().then((b) => {
      if (b.version !== undefined && b.version !== ver(mode, k)) return json({ error: `the setting changed since it was read (version ${ver(mode, k)}, not ${b.version})` }, 409);
      const n = ver(mode, k) + 1; ACCOUNT[mode].set(k, { value: b.value, version: n }); TOMBS[mode].delete(k);
      return json({ key: k, value: b.value, version: n });
    });
  }
  // the Documents screen's two reads (rwr-docs-list; its own e2e is docs.e2e.mjs): nothing listed in this lab
  if (p === "/workbench/contract/documents") return json({ documents: [] });
  // the Cast and voices screen (rwr-voices) is a real screen: empty lists so the shell run can open it (its own e2e is voices.e2e.mjs)
  const cast = p.match(/^\/workbench\/contract\/cast\/(voices|presenters|teams|formats)$/);
  if (cast) return json({ [cast[1]]: [], total: 0 });
  if (p === "/workbench/contract/uploads") return json({ uploads: [], unfinished_bytes: 0, limits: { max_file_bytes: 500 * 1024 * 1024, max_unfinished_bytes: 1024 * 1024 * 1024, max_piece_bytes: 16 * 1024 * 1024, piece_bytes: 8 * 1024 * 1024, abandon_hours: 24 } }); // the Imports screen's own read of the caller's upload sessions (rw-upload-sessions-imports)
  if (p === "/workbench/contract/research/runs") return json({ runs: [], counts: { running: 0, queued: 0, done: 0, stopped: 0, archived: 0, total: 0 } }); // the Research screen's read (rwr-research-runs)
  // V6 landing fix 8: the integrated screens' own reads, answered as the real routes answer a person with none (the shell run opens each screen):
  // the Research screen's private jobs (rwr-lib-private; contracts/routes/private.ts privateJobs: private, no-store, a page of the caller's own),
  // the Podcasts screen's episodes, requests and teams (rwr-podcasts; contracts/routes/podcasts.ts). Their own e2e: private.e2e.mjs, podcasts.e2e.mjs
  if (p === "/workbench/contract/private/jobs") { res.setHeader("cache-control", "no-store, private"); return json({ private: true, jobs: [], next: null }); }
  if (p === "/workbench/contract/podcasts") return json({ podcasts: [] });
  if (p === "/workbench/contract/podcasts/requests") return json({ requests: [] });
  if (p === "/workbench/contract/teams") return json({ teams: [] });
  // V8 landing R8: the V8 screens' own first reads, each empty for this lab (their content is checked in their own e2e): Chat's list
  // (rwr-chat, chat.e2e.mjs), the Podcasts pins (rwr-pod-pins-api, podcasts.e2e.mjs), the Library's Discover topics (rwr-lib-discover) and
  // its strip's join days (rwr-lib-discover-fid; discover.e2e.mjs)
  if (p === "/workbench/rooms" && req.method === "GET") return json({ rooms: [] });
  if (p === "/workbench/contract/podcast-pins") return json({ pins: [], total: 0 });
  if (p === "/workbench/contract/library/topics") return json({ topics: [], total: 0 });
  if (p === "/workbench/contract/library/joined-days") { const s = new URL(req.url, "http://x").searchParams; return json({ from: s.get("from"), to: s.get("to"), sources_total: 0, claims_total: 0, days: [] }); }
  if (p === "/workbench/documents/folders") return json({ root: "documents/k-7f3a", folders: [""] });
  if (p === "/workbench/documents/state") {
    const path = new URL(req.url, "http://x").searchParams.get("path");
    return DOCS[path] && mode === "alice" ? json({ id: PLAN_ID, path, listed: true, trashed: false }) : json({ error: "no such document" }, 404);
  }
  if (p === "/workbench/documents/resolve") { // the owner's document by its opaque id; any other id is the one 404
    const id = new URL(req.url, "http://x").searchParams.get("id");
    return id === PLAN_ID && mode === "alice" ? json({ id, path: "documents/k-7f3a/plan.md", listed: true, trashed: false, archived: false }) : json({ error: "no such document" }, 404);
  }
  if (p === "/workbench/documents/file") {
    const path = new URL(req.url, "http://x").searchParams.get("path");
    return DOCS[path] && mode === "alice" ? json({ path, content: `---
title: ${JSON.stringify(DOCS[path])}
---

private body` }) : json({ error: "no such document" }, 404);
  }
  if (p === "/workbench/workspace/whoami") return json(f.whoami);
  if (p === "/workbench/auth/me") return json(f.me);
  if (p === "/workbench/contract/sessions") return json({ sessions: [...Array.from({ length: f.sessions }, (_, i) => ({ id: "s" + i, mine: true, can_act: true })), ...Array.from({ length: f.foreign }, (_, i) => ({ id: "f" + i, mine: false, can_act: false }))] });
  if (p === "/workbench/contract/ideas") return json({ ideas: [] }); // the Ideas screen (rwr-ideas): this lab has no ideas
  if (p === "/workbench/intake/jobs") return json({ jobs: f.jobs.map((a, i) => ({ id: "j" + i, detail: { actions: a } })) });
  if (p === "/workbench/contract/cleanup/sources") return json({ sources: [], total: f.total });
  if (p === "/workbench/contract/cleanup/reopen-candidates") return json({ candidates: f.candidates.map((e) => ({ evidence: e ? [{}] : [] })) });
  // the Removals screen (rwr-removals) is a real screen: empty answers so the shell run can open it (its own e2e is removals.e2e.mjs)
  if (p === "/workbench/contract/trail") return json({ entries: [], leads: [] });
  if (p === "/workbench/contract/cleanup/actions") return json({ actions: [] });
  if (p === "/workbench/contract/documents") return json({ documents: [] });
  if (p === "/workbench/contract/ideas") return json({ ideas: [] });
  if (p === "/workbench/documents/trail") return json({ lines: [], total: 0 });
  // the Cleanup screen (rwr-cleanup) is a real screen: empty answers so the shell run can open it (its own e2e is cleanup.e2e.mjs)
  if (p === "/workbench/contract/cleanup/dismissals") return json({ dismissals: [], total: 0 });
  if (p === "/workbench/contract/registries/flag_reasons") return json({ name: "flag_reasons", version: 1, owner: "lab", description: "", entries: [] });
  json({ error: "not found" }, 404);
}).listen(9000, () => console.log("stub up"));
