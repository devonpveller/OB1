// Stub workbench for the kept-queries e2e lab (rwr-r3-memory): podcasts-fake.mjs (the SAME module the Podcasts vitest suite uses) behind an HTTP door
// that answers only a request carrying the lab's door key, plus the settings routes the kept search boxes use: ONE store per person (the stub's
// mode, the server's seam in the lab), versioned PUT, the registry's own caps as 400s. It records every settings write, so the driver can say what
// reached the server and what did not.
//   POST /__mode/<alice|bob|nobody>     who the next requests belong to
//   GET  /__settings/<alice|bob>        that person's stored kept-query rows (key -> value)
//   GET  /__log                         every request seen (method, url, who, status, whether the door key was present)
import http from "node:http";
import { createFake } from "./podcasts-fake.mjs";

const KEY = process.env.LAB_KEY || "";
const fake = createFake();
const A = fake.people.alice.sub, B = fake.people.bob.sub;
const LONG = "Unbroken" + "x".repeat(200);
const ids = {};
ids.teamA = fake.seed.team(A, { name: "ALPHA Morning team" });
ids.teamB = fake.seed.team(B, { name: "BRAVO Bob's team" });
ids.epA1 = fake.seed.episode(A, { title: "ALPHA private one", shared: false, seconds: 20 });
ids.epA2 = fake.seed.episode(A, { title: "ALPHA shared two", shared: true, seconds: 20 });
ids.epLong = fake.seed.episode(A, { title: "ALPHA " + LONG, shared: false, seconds: 20 });
ids.epB1 = fake.seed.episode(B, { title: "BRAVO private", shared: false });
ids.epB2 = fake.seed.episode(B, { title: "BRAVO shared", shared: true, seconds: 20 });
ids.reqQ = fake.seed.request(A, { title: "ALPHA waiting", state: "queued", team_id: ids.teamA });
ids.reqF = fake.seed.request(A, { title: "ALPHA broke", state: "failed", error: "engine down", team_id: ids.teamA });
ids.reqBF = fake.seed.request(B, { title: "BRAVO broke", state: "failed", error: "engine down", team_id: ids.teamB });
ids.runA = fake.seed.run(A, { question: "ALPHA run question" });
ids.runB = fake.seed.run(B, { question: "BRAVO run question" });
ids.ideaA = fake.seed.idea(A, { title: "ALPHA idea" });
ids.ideaB = fake.seed.idea(B, { title: "BRAVO idea" });
ids.docA = fake.seed.document(A, { path: "documents/k-a/Plan.md", title: "ALPHA plan" });
ids.docB = fake.seed.document(B, { path: "documents/k-b/Secret.md", title: "BRAVO secret" });
ids.reportA = fake.seed.report(A);
ids.reportB = fake.seed.report(B);
fake.seed.page("retrieval", "Retrieval");

// 300 s of silence (14 MB: more than the browser loads ahead, so a far seek is a new range request): 24 kHz, mono, 16-bit
function wav(seconds = 300) {
  const n = 24000 * 2 * seconds, b = Buffer.alloc(44 + n);
  b.write("RIFF", 0); b.writeUInt32LE(36 + n, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(24000, 24); b.writeUInt32LE(48000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(n, 40);
  return b;
}
const AUDIO = wav();
fake.state.audioBytes = AUDIO.length;

const log = [];
const store = { alice: new Map(), bob: new Map(), nobody: new Map() };
const BAD = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/;
const CRED = /(^|[^A-Za-z0-9])(sk-|sk_|ghp_|gho_|github_pat_|xox[abpr]-|AKIA|AIza|ya29\.|eyJ)|(^|[^a-z0-9])bearer\s/i;
function problem(v) {
  if (!v || typeof v !== "object" || Array.isArray(v) || Object.keys(v).some((k) => k !== "slots") || !v.slots || typeof v.slots !== "object" || Array.isArray(v.slots)) return "must be {slots}";
  const ids = Object.keys(v.slots);
  if (ids.length > 4) return "at most 4 slots";
  for (const id of ids) {
    const x = v.slots[id];
    if (id !== "general" && (!id.startsWith("documents/") || id.length > 200 || BAD.test(id) || id.includes("\\"))) return "slot id";
    if (!x || typeof x !== "object" || Object.keys(x).some((k) => k !== "q" && k !== "recent" && k !== "s") || typeof x.q !== "string" || !Array.isArray(x.recent)) return "slot shape";
    if ("s" in x && (typeof x.s !== "string" || !["document", "library", "library+mine"].includes(x.s))) return "slot scope";
    if (x.recent.length > 5) return "at most 5 recent";
    for (const t of [x.q, ...x.recent]) if (typeof t !== "string" || t.length > 80 || BAD.test(t) || CRED.test(t)) return "query";
  }
  return null;
}
http.createServer((req, res) => {
  const json = (o, s = 200, h = {}) => { res.writeHead(s, { "content-type": "application/json", ...h }); res.end(JSON.stringify(o)); };
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    if (req.url === "/__log") return json(log);
    let m = req.url.match(/^\/__mode\/(\w+)$/);
    if (m && fake.people[m[1]]) { fake.state.mode = m[1]; return json({ mode: m[1] }); }
    m = req.url.match(/^\/__hook\/([\w-]+)$/);
    if (m) return json(fake.hook(m[1], raw ? JSON.parse(raw) : {}));
    if (req.url === "/__state") {
      const rows = (map) => [...map.values()].map((r) => ({ ...r }));
      return json({ episodes: rows(fake.t.episodes), requests: rows(fake.t.requests), handedOff: fake.state.handedOff });
    }
    if (req.url === "/__ids") return json(ids);
    m = req.url.match(/^\/__settings\/(\w+)$/);
    if (m && store[m[1]]) return json(Object.fromEntries(store[m[1]]));
    const keyOk = req.headers["x-brain-key"] === KEY;
    const entry = { method: req.method, url: req.url, who: fake.state.mode, keyOk, range: req.headers.range ?? null, status: 0 };
    log.push(entry);
    if (!keyOk) { entry.status = 401; return json({ error: "unauthorized" }, 401); }
    let body; try { body = raw ? JSON.parse(raw) : undefined; } catch { entry.status = 400; return json({ error: "bad json" }, 400); }
    const p = req.url.split("?")[0];
    if (p === "/workbench/contract/attention" && req.method === "GET") return json({ state: "off", asked: false, rows: 0, untracked: [], notice: { counted: "", never_kept: "", used_for: "", private: "", retention: "", untracked: "" } }); // rwr-attention-emitters
    const mine = store[fake.state.mode] ?? store.nobody;
    if (p === "/workbench/settings" && req.method === "GET") {
      entry.status = 200;
      return json({ admin: false, settings: [...mine].map(([key, v]) => ({ key, value: v.value, version: v.version })) });
    }
    const sm = /^\/workbench\/settings\/(ui\.kept_query\.[a-z_]+)$/.exec(p);
    if (sm && req.method === "PUT") {
      const why = problem(body?.value);
      if (why) { entry.status = 400; return json({ error: `${sm[1]}: ${why}` }, 400); }
      const cur = mine.get(sm[1])?.version ?? 0;
      if (body.version !== undefined && body.version !== cur) { entry.status = 409; return json({ error: `the setting changed since it was read (version ${cur}, not ${body.version})` }, 409); }
      mine.set(sm[1], { value: body.value, version: cur + 1 });
      entry.status = 200;
      return json({ key: sm[1], value: body.value, version: cur + 1 });
    }
    const a = fake.handle(req.method, req.url, body, fake.state.mode, req.headers.range ? { range: req.headers.range } : {});
    entry.status = a.status;
    if (a.audio) {
      const part = AUDIO.subarray(a.audio.start, a.audio.end + 1);
      res.writeHead(a.status, { ...a.headers, "content-type": "audio/wav", "content-length": part.length });
      return res.end(req.method === "HEAD" ? undefined : part);
    }
    json(a.body ?? {}, a.status, a.headers ?? {});
  });
}).listen(9000, () => console.log("stub up"));
