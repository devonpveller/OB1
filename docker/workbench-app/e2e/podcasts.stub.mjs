// Stub workbench for the Podcasts e2e lab (rwr-podcasts): the fake of podcasts-fake.mjs (the SAME module the vitest suite uses) behind an
// HTTP door that, like the real one, answers only a request carrying the lab's door key. The audio route answers a real (silent, 300 s) WAV, with the
// fake's own status and range headers (200 / 206 / 416), so the browser plays and seeks it; every audio request is recorded with its Range.
//   POST /__mode/<alice|bob|nobody>     who the next requests belong to
//   POST /__hook/<name>   {json}        a test hook of the fake (render, share, fail-list, retry-fail ...)
//   GET  /__state                       the fake's own record: episodes, requests (with the options and the stored input of one made from the About dialog), who the renderer was handed
//   GET  /__ids                         the seeded ids
//   GET  /__log                         every request seen (method, url, who, range, status, whether the door key was present)
import http from "node:http";
import { createFake } from "./podcasts-fake.mjs";

const KEY = process.env.LAB_KEY || "";
const fake = createFake();
const A = fake.people.alice.sub, B = fake.people.bob.sub;
const LONG = "Unbroken" + "x".repeat(200);
const ids = {};
ids.teamA = fake.seed.team(A, { name: "ALPHA Morning team", presenters: ["Mara", "Dev"] });
ids.teamB = fake.seed.team(B, { name: "BRAVO Bob's team" });
ids.epA1 = fake.seed.episode(A, { title: "ALPHA private one", shared: false, seconds: 300 }); // the lab's audio is 300 s long: an episode's length is its audio's (a pin past it is refused, as on the server)
ids.epA2 = fake.seed.episode(A, { title: "ALPHA shared two", shared: true, seconds: 300 });
ids.epLong = fake.seed.episode(A, { title: "ALPHA " + LONG, shared: false, seconds: 300 });
ids.epB1 = fake.seed.episode(B, { title: "BRAVO private", shared: false });
ids.epB2 = fake.seed.episode(B, { title: "BRAVO shared", shared: true, seconds: 300 });
ids.reqQ = fake.seed.request(A, { title: "ALPHA waiting", state: "queued", team_id: ids.teamA });
// rwr-pod-failed: three failed requests of alice's, one per class; the server one's stored error carries a planted marker, a path and a key
ids.reqF = fake.seed.request(A, { title: "ALPHA broke", state: "failed", error: "Error: ALPHA-ERR-MARK at /srv/app.py:12 key sk-lab-123", stage: "voices", team_id: ids.teamA });
ids.reqT = fake.seed.request(A, { title: "ALPHA team broke", state: "failed", error: 'Error: presenter gone-presenter is not in team "ALPHA Morning team"', stage: null, team_id: ids.teamA });
ids.reqG = fake.seed.request(A, { title: "ALPHA gone broke", state: "failed", error: "Error: team gone-team is not the requester's", stage: "script", team_id: "foreign-team-id" });
ids.reqS = fake.seed.request(A, { title: "ALPHA sections broke", state: "failed", error: "Error: too many sections (61 of at most 40)", stage: "script", team_id: ids.teamA });
ids.reqBF = fake.seed.request(B, { title: "BRAVO broke", state: "failed", error: "Error: BRAVO-ERR-MARK", stage: "mixing", team_id: ids.teamB });
// rwr-pod-listen: an episode in progress (stage, bar, estimate), pins of both people (the pin note is private text), a pin on a shared episode
ids.reqR = fake.seed.request(A, { title: "ALPHA recording", state: "rendering", stage: "voices", stage_progress: 0.5, ready_in_min: 7, kind_line: "New episode for 'ALPHA plan'", team_id: ids.teamA });
ids.pinA1 = fake.seed.pin(A, { episode_id: ids.epA1, position: 12, note: "ALPHA-PIN-NOTE check the figure" });
ids.pinA2 = fake.seed.pin(A, { episode_id: ids.epA1, position: 41, note: "" });
ids.pinA3 = fake.seed.pin(A, { episode_id: ids.epB2, position: 3, note: "" });
ids.pinB1 = fake.seed.pin(B, { episode_id: ids.epA2, position: 5, note: "BRAVO-PIN-NOTE private to bob" });
ids.pinB2 = fake.seed.pin(B, { episode_id: ids.epB1, position: 8, note: "" });
// rwr-pod-player: the scripts of two episodes (12 lines of 24.65 s + the 0.35 s pause = 25 s a line = the 300 s of audio), the things they were drawn from
// (alice's own idea, bob's private idea, a topic every signed-in person may read) and a chapter cut for alice's episode
const LINES = (who) => Array.from({ length: 12 }, (_, i) => ({ speaker: i % 2 ? "Jamie" : "Alex", text: `${who} line ${i}: the script, one sentence of a spoken episode.`, seconds: 24.65 }));
ids.thIdeaA = fake.seed.thing("idea", "11111111-1111-4111-8111-111111111111", { owner_sub: A, title: "ALPHA own idea" });
ids.thIdeaB = fake.seed.thing("idea", "22222222-2222-4222-8222-222222222222", { owner_sub: B, title: "BRAVO-SECRET-IDEA" });
ids.thTopic = fake.seed.thing("topic", "retrieval", { owner_sub: null, shared: true, title: "Retrieval" });
fake.seed.script(ids.epA1, { lines: LINES("ALPHA"), segments: [{ title: "Intro", start_turn: 0 }, { title: "Power draw", start_turn: 6, drawn_from: [{ type: "idea", id: ids.thIdeaA }, { type: "topic", id: "retrieval" }] }], refs: [{ type: "idea", id: ids.thIdeaA }, { type: "topic", id: "retrieval" }] });
fake.seed.script(ids.epB2, { lines: LINES("BRAVO"), refs: [{ type: "topic", id: "retrieval" }, { type: "idea", id: ids.thIdeaB }] });
fake.seed.script(ids.epA2, { lines: LINES("ALPHA2"), untimed: true, refs: [] });
ids.runA = fake.seed.run(A, { question: "ALPHA run question" });
ids.runB = fake.seed.run(B, { question: "BRAVO run question" });
ids.ideaA = fake.seed.idea(A, { title: "ALPHA idea" });
ids.ideaB = fake.seed.idea(B, { title: "BRAVO idea" });
ids.docA = fake.seed.document(A, { path: "documents/k-a/Plan.md", title: "ALPHA plan", body: "ALPHA plan intro.\n\n## Power\nthe board draws 380 W under load." });
ids.docB = fake.seed.document(B, { path: "documents/k-b/Secret.md", title: "BRAVO secret" });
// rwr-pod-about: what could be ticked for alice's idea: her own claims (one already cloud-readable), an active source and a hidden one; bob's claim on the same
// idea and bob's own idea's claim are planted markers that must never reach alice's page or her request
ids.c1 = fake.seed.claim(ids.ideaA, A, { text: "ALPHA claim one: the board needs a BIOS update", marker: "private" });
ids.c2 = fake.seed.claim(ids.ideaA, A, { text: "ALPHA claim two: stock coolers throttle", marker: "cloud" });
ids.c3 = fake.seed.claim(ids.ideaA, A, { text: "ALPHA claim three: the part draws 380 W", marker: "private" });
ids.cBonA = fake.seed.claim(ids.ideaA, B, { text: "BRAVO-CLAIM-ON-ALPHAS-IDEA" });
ids.cB = fake.seed.claim(ids.ideaB, B, { text: "BRAVO-CLAIM-OF-BOBS-IDEA" });
ids.s1 = fake.seed.source(ids.ideaA, { title: "ALPHA vendor CPU support list", marker: "cloud" });
ids.sHidden = fake.seed.source(ids.ideaA, { title: "ALPHA-HIDDEN-SOURCE", hidden: true });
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
      return json({ episodes: rows(fake.t.episodes), requests: rows(fake.t.requests), pins: rows(fake.t.pins), handedOff: fake.state.handedOff, settings: Object.fromEntries(fake.t.settings) });
    }
    if (req.url === "/__ids") return json(ids);
    const keyOk = req.headers["x-brain-key"] === KEY;
    const entry = { method: req.method, url: req.url, who: fake.state.mode, keyOk, range: req.headers.range ?? null, status: 0 };
    log.push(entry);
    if (!keyOk) { entry.status = 401; return json({ error: "unauthorized" }, 401); }
    let body; try { body = raw ? JSON.parse(raw) : undefined; } catch { entry.status = 400; return json({ error: "bad json" }, 400); }
    const p = req.url.split("?")[0];
    if (p === "/workbench/contract/attention" && req.method === "GET") return json({ state: "off", asked: false, rows: 0, untracked: [], notice: { counted: "", never_kept: "", used_for: "", private: "", retention: "", untracked: "" } }); // rwr-attention-emitters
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
