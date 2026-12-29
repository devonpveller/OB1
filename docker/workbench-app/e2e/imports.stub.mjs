// Stub workbench for the Imports e2e lab: the shell's reads plus the intake routes, answered by the SAME fake the vitest
// suite uses (imports-fake.mjs, which copies the real server's answers). Planted data: ALPHA / alpha.example are alice's,
// BRAVO / bravo.example are bob's. Control (test only):
//   POST /__mode/<alice|bob|nobody>             who the next requests belong to
//   POST /__set/<alice|bob>/<url part>/<status>?error=...   the pipeline's own move of one job (the real one runs in the server)
//   POST /__land/<who>/<url part>?decision=shared|kept_private|kept_checks&little=N   the pipeline finishes one job
//   GET  /__log                                 every request seen (method, url, mode, door key present, body keys)
import http from "node:http";
import { createFake } from "./imports-fake.mjs";

const KEY = process.env.LAB_KEY || "";
const H = 3600 * 1000, D = 24 * H;
const fake = createFake();
const SUB = { alice: "u-alice", bob: "u-bob", nobody: "u-nobody", mixed: "u-mixed", few: "u-few", many: "u-many" };
const NAME = { alice: "Alice Lab", bob: "Bob Builder", nobody: "Nina Nobody", mixed: "Mia Mixed", few: "Fay Few", many: "Max Many" };
const IDEA_A = "11111111-1111-4111-8111-111111111111";
const LONG = "https://alpha.example/" + "a".repeat(180) + "/unbroken-address-that-must-not-widen-the-screen";
fake.docs.push({ owner: "u-alice", path: "documents/k-a/alpha-plan.md", title: "ALPHA plan", refinery: true }, { owner: "u-alice", path: "documents/k-a/alpha-bare.md", title: "ALPHA bare", refinery: false },
  { owner: "u-bob", path: "documents/k-b/bravo.md", title: "BRAVO doc", refinery: true });
fake.ideas.push({ owner: "u-alice", id: IDEA_A, title: "ALPHA pantry idea", status: "researched" }, { owner: "u-bob", id: "33333333-3333-4333-8333-333333333333", title: "BRAVO idea", status: "open" });
const ago = (ms) => Date.now() - ms;
fake.seed("u-alice", { url: "https://alpha.example/held-article", status: "held", doc_path: "documents/k-a/alpha-plan.md", held_source_id: "aaaaaaaa-0000-4000-8000-000000000001", created: ago(3 * H) });
fake.seed("u-alice", { url: "https://alpha.example/refused", status: "failed", error: "the page answered with an error", doc_path: "documents/k-a/alpha-plan.md", created: ago(2 * H) });
fake.seed("u-alice", { url: "https://alpha.example/chat-link", status: "fetching", origin: "owui", refinery_id: IDEA_A, created: ago(H) });
fake.seed("u-alice", { filename: "ALPHA-notes.pdf", status: "failed", error: "the file could not be read", attempts: 2, doc_path: "documents/k-a/alpha-plan.md", created: ago(5 * H) });
fake.seed("u-alice", { mode: "import", url: LONG, status: "done", source_id: "aaaaaaaa-0000-4000-8000-000000000002", created: ago(9 * D) });
fake.seed("u-bob", { url: "https://bravo.example/own", status: "held", doc_path: "documents/k-b/bravo.md", created: ago(H) });

// rwr-import-joinup: what the held article turned into (a held add: passages and a gap of its document), and what bob's own import turned into (kept as text).
// alice's long-address import has NO outcome row: the fake answers 500, so the screen must show its fixed sentence, never the server's words.
const jobOf = (owner, part) => [...fake.jobs.values()].find((x) => x.owner === owner && String(x.url ?? x.filename).includes(part));
fake.outcomes.set(jobOf("u-alice", "held-article").id, { job_id: jobOf("u-alice", "held-article").id, status: "held", batch: null, who_sees: null,
  landed: { kind: "held", id: "aaaaaaaa-0000-4000-8000-000000000001", title: "Held article" }, reading: null, passages: 5, claims: null, topics: null, names: null, matched: null, links: null, duplicates: 1,
  quality: null, connections: { gaps: [{ id: "dddddddd-0000-4000-8000-000000000001", text: "how the ALPHA pump seal is replaced", state: "open" }], sources: [{ kind: "own_private", id: "cccccccc-0000-4000-8000-000000000001", title: "ALPHA field notes" }], topics: [] } });
fake.outcomes.set(jobOf("u-bob", "bravo.example/own").id, { job_id: jobOf("u-bob", "bravo.example/own").id, status: "held", batch: null, who_sees: null,
  landed: { kind: "held", id: "bbbbbbbb-0000-4000-8000-000000000001", title: "BRAVO held page" }, reading: null, passages: 2, claims: null, topics: null, names: null, matched: null, links: null, duplicates: 0,
  quality: null, connections: { gaps: [], sources: [], topics: [] } });

fake.inlets.push({ owner: "u-alice", kind: "gmail", created: Date.now() - 5 * D }, { owner: "u-alice", kind: "vault", created: Date.now() - 4 * D }, { owner: "u-bob", kind: "gmail", created: Date.now() - D });
const UI_KEYS = ["ui.locked_document", "ui.last_document", "ui.start_screen", "library.recent"];
// rw-imports-any-place: what a finished item can say (mixed), and lists of 12 and 200 documents and jobs (few, many)
{
  const doc = "documents/k-m/pump-overhaul.md";
  fake.docs.push({ owner: "u-mixed", path: doc, title: "Pump overhaul", refinery: false }, { owner: "u-mixed", path: "documents/k-m/seals.md", title: "Seals", refinery: true });
  fake.ideas.push({ owner: "u-mixed", id: "44444444-4444-4444-8444-444444444444", title: "A quieter pump", status: "open" });
  const send = (path, json, form = null) => fake.handle({ who: "u-mixed", method: "POST", path, json, form }).body.items.map((i) => i.job?.id).filter(Boolean);
  fake.known.set("https://pumps.example/start", "already a source there");
  const five = send("/workbench/intake/batch", { who_sees: "everyone", path: doc, text: ["roundup", "seal-types", "start", "bearing-noise", "impeller"].map((x) => "https://pumps.example/" + x).join("\n") });
  fake.land(five[0], { decision: "shared" }); fake.land(five[1], { decision: "shared" }); fake.land(five[2], { decision: "kept_private", score: 0.41 }); fake.set(five[3], "failed", "error: the site answered with an HTTP error status");
  const [scan] = send("/workbench/intake/batch/files", {}, { who_sees: "everyone", files: { name: "pump-manual-scan.pdf", head: "%PDF-1.7" } });
  fake.land(scan, { decision: "kept_private", little: 71, score: 0.22 });
  const [own] = send("/workbench/intake/batch/files", {}, { who_sees: "only_me", files: { name: "service-notes.pdf", head: "%PDF-1.7" } });
  fake.land(own);
  const [run] = send("/workbench/intake/batch", { who_sees: "everyone", text: "https://pumps.example/still-reading" });
  fake.set(run, "extracting");
  const [all] = send("/workbench/intake/batch", { who_sees: "everyone", text: "https://pumps.example/standard" });
  fake.land(all, { decision: "shared" });
  let k = 0;
  for (const j of fake.jobs.values()) if (j.owner === "u-mixed") { j.created = j.updated = ago((++k) * 20 * 60 * 1000); }
  const TOPICS = [{ name: "Pump maintenance", links: 6 }, { name: "Pump seals", links: 4 }, { name: "Bearing noise", links: 1 }];
  const b0 = fake.jobs.get(five[0]).batch_id;
  fake.batchOutcomes.set(b0, { id: b0, kind: "links", who_sees: "everyone", created_at: new Date().toISOString(), items: [],
    totals: { lines: 5, shared: 2, kept_private: 1, skipped: 1, left_out: 0, passages: 74, claims: 9, topics: 14, names: 18, matched: 23, links: 31, duplicates: 1 } });
  const fakeOutcome = (jid, over = {}) => ({ job_id: jid, status: "done", batch: null, who_sees: "everyone", landed: { kind: "shared", id: "aaaaaaaa-0000-4000-8000-000000000009", title: "Pump standard" }, reading: "complete",
    passages: 74, claims: 9, topics: 14, names: 18, matched: 23, links: 31, duplicates: 1, quality: { outcome: "shared", reason_code: "cleared", reason: "x", score: 0.81, floor: 0.6, version: "v7", factors: [], rescored: 0, can_rescore: false },
    connections: { gaps: [], sources: [{ kind: "shared", id: "bbbbbbbb-0000-4000-8000-000000000009", title: "Pump maintenance guide" }], topics: TOPICS }, ...over });
  const one = (jid, over) => fake.outcomes.set(jid, fakeOutcome(jid, over));
  fake.batchOutcomes.get(b0).items = five.slice(0, 3).map((jid, i) => ({ position: i + 1, input: "https://pumps.example/" + i, outcome: "job", reason: null, existing: null,
    result: { ...fakeOutcome(jid), ...(i === 2 ? { landed: { kind: "own_private", id: "aaaaaaaa-0000-4000-8000-000000000007", title: "Bearing noise" }, quality: { outcome: "kept_private", reason_code: "kept_private", reason: "x", score: 0.41, floor: 0.6, version: "v7", factors: [], rescored: 0, can_rescore: true }, connections: { gaps: [], sources: [], topics: [] } } : {}) } }));
  one(all, {}); one(five[0], {}); one(five[1], {});
  one(scan, { landed: { kind: "own_private", id: "aaaaaaaa-0000-4000-8000-000000000008", title: "x" }, reading: null, passages: null, claims: null, topics: null, names: null, matched: null, links: null, duplicates: 0, connections: { gaps: [], sources: [], topics: [] },
    quality: { outcome: "kept_private", reason_code: "kept_private", reason: "x", score: 0.22, floor: 0.6, version: "v7", factors: [], rescored: 0, can_rescore: true } });
  for (const [w, n] of [["u-few", 12], ["u-many", 200]]) for (let i = 0; i < n; i++) {
    const p = `documents/k-${w}/doc-${i}.md`;
    fake.docs.push({ owner: w, path: p, title: `Document ${String(i + 1).padStart(3, "0")}`, refinery: i % 2 === 0 });
    fake.seed(w, { url: `https://list.example/${i}`, status: ["held", "failed", "extracting", "held"][i % 4], error: i % 4 === 1 ? "the page did not answer in time" : null, doc_path: p, created: ago((i + 1) * 60 * 1000) });
  }
}
let mode = "alice";
const log = [];
const body = (req) => new Promise((res) => { const c = []; req.on("data", (x) => c.push(x)); req.on("end", () => res(Buffer.concat(c))); });

http.createServer(async (req, res) => {
  const json = (o, s = 200) => { res.writeHead(s, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
  const u = new URL(req.url, "http://x");
  const p = u.pathname;
  if (p === "/__log") return json(log);
  let m = p.match(/^\/__mode\/(\w+)$/);
  if (m && SUB[m[1]]) { mode = m[1]; return json({ mode }); }
  if ((m = p.match(/^\/__set\/(\w+)\/([^/]+)\/(\w+)$/))) {
    const j = [...fake.jobs.values()].find((x) => x.owner === SUB[m[1]] && String(x.url ?? x.filename).includes(decodeURIComponent(m[2])));
    if (!j) return json({ error: "no such job" }, 404);
    fake.set(j.id, m[3], u.searchParams.get("error"));
    return json({ ok: true });
  }
  if ((m = p.match(/^\/__land\/(\w+)\/([^/]+)$/))) {
    const j = [...fake.jobs.values()].find((x) => x.owner === SUB[m[1]] && String(x.url ?? x.filename).includes(decodeURIComponent(m[2])));
    if (!j) return json({ error: "no such job" }, 404);
    fake.land(j.id, { decision: u.searchParams.get("decision"), little: u.searchParams.has("little") ? Number(u.searchParams.get("little")) : null });
    return json({ ok: true });
  }
  const raw = req.method === "POST" || req.method === "PUT" ? await body(req) : Buffer.alloc(0);
  let j = {}, form = null, bytes = null;
  const ct = req.headers["content-type"] || "";
  if (raw.length && ct.startsWith("multipart/form-data")) {
    form = {};
    const fd = await new Request("http://x", { method: "POST", headers: { "content-type": ct }, body: raw }).formData();
    for (const [k, v] of fd.entries()) { const x = typeof v === "string" ? v : { name: v.name, head: (await v.text()).slice(0, 512) }; form[k] = k in form ? [].concat(form[k], x) : x; }
  } else if (raw.length && req.method === "PUT") bytes = { length: raw.length, head: raw.subarray(0, 512).toString("latin1") };
  else if (raw.length) j = JSON.parse(raw.toString("utf8"));
  log.push({ method: req.method, url: req.url, mode, keyOk: req.headers["x-brain-key"] === KEY, keys: Object.keys(form ?? j) });
  if (p === "/workbench/settings" && req.method === "GET") return json({ admin: false, settings: UI_KEYS.map((k) => ({ key: k, value: null, version: 0 })) });
  if (p === "/workbench/workspace/whoami") return json({ subject_sub: SUB[mode], actor_sub: SUB[mode], name: NAME[mode] });
  if (p === "/workbench/contract/attention" && req.method === "GET") return json({ state: "off", asked: false, rows: 0, untracked: [], notice: { counted: "", never_kept: "", used_for: "", private: "", retention: "", untracked: "" } }); // rwr-attention-emitters: the shell reads the person's own switch once; off = never answered
  if (p === "/workbench/auth/me") return json({ mode: "forward-auth", signed_in: true, kind: "user", subject_sub: SUB[mode], name: NAME[mode] });
  const r = fake.handle({ who: SUB[mode], method: req.method, path: p, query: Object.fromEntries(u.searchParams), json: j, form, bytes });
  if (r) return json(r.body, r.status);
  if (p === "/workbench/contract/sessions") return json({ sessions: [] });
  if (p === "/workbench/contract/cleanup/sources") return json({ sources: [], total: 0 });
  if (p === "/workbench/contract/cleanup/reopen-candidates") return json({ candidates: [] });
  json({ error: "not found" }, 404);
}).listen(Number(process.env.PORT) || 9000, () => console.log("stub up"));
