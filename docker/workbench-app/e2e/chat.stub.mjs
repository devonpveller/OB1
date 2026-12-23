// Stub workbench for the Chat e2e lab (rwr-chat): the fake of chat-fake.mjs (the SAME module the vitest suite uses) behind an HTTP door
// that, like the real one, answers only a request carrying the lab's door key.
//   POST /__mode/<alice|bob|nobody>   who the next requests belong to
//   POST /__hook/<name>   {json}      a test hook of the fake (chat, locality, actas, fail-list, answer-cites)
//   GET  /__ids                       the planted ids
//   GET  /__state                     what the screen's actions did: steers per run, idea revisions, the to-place queue, saved and flagged rows, the rooms and their entries
//   GET  /__log                       every request seen (method, url, who, whether the door key was present)
import http from "node:http";
import { createChatFake, plant } from "./chat-fake.mjs";

const KEY = process.env.LAB_KEY || "";
const fake = createChatFake();
const ids = plant(fake);
// a source with a title that has no break points (the 400 px checks)
fake.refs.state().sources.get(fake.S_COOL).title = "ALPHA " + "Unbroken".repeat(14) + " paper";

const log = [];
http.createServer((req, res) => {
  const json = (o, s = 200) => { res.writeHead(s, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(o)); };
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    const p = req.url.split("?")[0];
    if (p === "/__log") return json(log);
    if (p === "/__ids") return json(ids);
    let m = p.match(/^\/__mode\/(\w+)$/);
    if (m && fake.people[m[1]]) { fake.state.mode = m[1]; return json({ mode: m[1] }); }
    m = p.match(/^\/__hook\/([\w-]+)$/);
    if (m) return json(fake.hook(m[1], raw ? JSON.parse(raw) : {}));
    if (p === "/__state") {
      return json({
        steers: Object.fromEntries([ids.run, ids.choice, ids.runBob].map((r) => [r, fake.runs.find(r).nodes.filter((n) => n.kind === "steer").length])),
        revisions: Object.fromEntries([ids.idea, ids.ideaBob].map((i) => [i, fake.ideas.ideas.get(i).revisions.length])),
        pending: [...fake.refs.state().pending.values()].filter((r) => r.added_from === "chat" && (r.source_id || r.claim_id)).map((r) => ({ path: r.path, source: r.source_id || r.claim_id, kind: r.source_id ? "source" : "claim", owner: r.owner })),
        saved: fake.saved.rows().length,
        flags: fake.flags.rows().length,
        flagReasons: [...new Set(fake.flags.rows().map((r) => r.reason))],
        gaps: fake.gaps.rows().length,
        rooms: [...fake.rooms.values()].map((r) => ({ id: r.id, owner: r.owner, kind: r.kind, entries: r.entries.length })),
      });
    }
    const keyOk = req.headers["x-brain-key"] === KEY;
    log.push({ method: req.method, url: req.url, who: fake.state.mode, keyOk });
    if (!keyOk) return json({ error: "unauthorized" }, 401);
    let body; try { body = raw ? JSON.parse(raw) : undefined; } catch { return json({ error: "bad json" }, 400); }
    const a = fake.handle(req.method, req.url, body, fake.state.mode);
    if (a.drop) return req.socket.destroy(); // a dropped connection
    if (a.hang) return; // never answers
    json(a.body, a.status);
  });
}).listen(9000, () => console.log("stub up"));
