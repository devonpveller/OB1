// Stub workbench for the Review screen's e2e lab (rwr-doc-review; built from history.stub.mjs): the shell's reads, the account's UI state keys, the documents back end
// from docs-fake.mjs, the versions back end from versions-fake.mjs (the same two fakes the vitest suite, test/history.test.tsx,
// drives) and the gaps back end from gaps-fake.mjs (the document screen's Coverage tab reads it). Records every request.
//   POST /__mode/<alice|bob>   who the next requests belong to
//   POST /__reset              the planted data again (three versions, one snapshot), empty accounts and log
//   GET  /__log                every request seen (method, url, mode, whether the door key was present, body)
//   GET  /__db                 the fake's documents (path, owner, history, raw file once saved) and trail, for the driver's checks
import http from "node:http";
import { withLoss } from "./lost-switches.mjs"; // rw-lost-answers-honest: /__lose, /__readdown (an answer that is lost, reads that are down, a late landing, a second person)
import { createFake, PEOPLE, uid } from "./docs-fake.mjs";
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
  plantInline();
};

// rwr-review-inline-diff: the inline diff's own fixtures. The gateway document has headings, paragraphs, a list, a table and code; five changes
// on it (0 parts, 1 part, 4 parts of different shapes, hostile text, hidden characters). A second document holds 60 parts and one
// 1,500-character sentence. The ids are found by title (the driver reads /__db).
export const GW = "documents/k-a/Stack/gateway.md";
const GBODY = [
  "# Power and cooling", "", "Intro paragraph before the first section.", "", "## Cooling", "",
  "The 10980XE draws far more than the 7820X under all-core load [3].", "",
  "The current cooler and the board's power stages need checking before buying.", "",
  "- item one", "- item two", "",
  "| board | phases |", "| --- | --- |", "| A | 8 |", "",
  "```", "# not a heading", "code line", "```", "",
  "## Focus", "", "Last paragraph.", "",
];
const MANY = "documents/k-a/alpha-many-parts.md";
export const LONG_SENTENCE = ("A very long sentence about power stages " + "that goes on and on without stopping ".repeat(40)).slice(0, 1500).trim() + ".";
function commitText(path, body, title) {
  const g = fake.handle("alice", "GET", `/workbench/documents/file?path=${encodeURIComponent(path)}`);
  fake.handle("alice", "PUT", `/workbench/documents/file?path=${encodeURIComponent(path)}&commit=1`, { content: fm2(title, body), if_match: g.body.hash });
}
const fm2 = (title, t) => `---\ntitle: ${JSON.stringify(title)}\n---\n${t}`;
function plantInline() {
  commitText(GW, GBODY.join("\n"), "ALPHA One gateway");
  const at = (l) => GBODY.indexOf(l) + 3; // 0-based line of a body line in the file (3 front matter lines)
  const P = (title, parts) => chg.plant({ owner: "alice", path: GW, title, origin_kind: "chat", origin_class: "local", parts });
  P("INLINE-0 nothing", []);
  P("INLINE-1 one part", [{ start: at("The 10980XE draws far more than the 7820X under all-core load [3]."), old: ["The 10980XE draws far more than the 7820X under all-core load [3]."],
    neu: ["Under all-core load the 10980XE draws about 165 W more than the 7820X [3][4], and two reviews now agree on the figure."] }]);
  P("INLINE-4 four parts", [
    { start: at("The 10980XE draws far more than the 7820X under all-core load [3]."), old: ["The 10980XE draws far more than the 7820X under all-core load [3]."],
      neu: ["Under all-core load the 10980XE draws about 165 W more than the 7820X [3][4], and two reviews now agree on the figure."] },
    { start: at("The current cooler and the board's power stages need checking before buying."), old: ["The current cooler and the board's power stages need checking before buying."],
      neu: ["The current cooler and the board's power stages need checking before buying. A 280 mm liquid cooler or larger is the usual advice for this part [4]."] },
    { start: at("- item two"), old: ["- item two"], neu: ["- item two", "- item three"] },
    { start: at("## Focus"), old: [], neu: ["Boards with an 8-phase or weaker power stage throttle the 10980XE in long runs, which matters for overnight inference jobs.", ""] },
  ]);
  P("INLINE-HOSTILE markup", [{ start: at("Last paragraph."), old: ["Last paragraph."], neu: ["<img src=x onerror=\"window.__pwned=1\"> <script>window.__pwned=1</script> </ins><del>forged</del> &amp; &lt;b&gt;"] }]);
  P("INLINE-HIDDEN characters", [
    { start: at("Intro paragraph before the first section."), old: ["Intro paragraph before the first section."], neu: ["Intro paragraph before the  first section."] },
    { start: at("| A | 8 |"), old: ["| A | 8 |"], neu: ["| A |  8 |"] },
    { start: at("code line"), old: ["code line"], neu: ["code​ line"] },
  ]);
  // round 3: the shapes the coordinator asked to see: a nested list item, a code change that only moves the indentation, a cite taken out
  P("INLINE-R3 nested, indent, cite", [
    { start: at("The 10980XE draws far more than the 7820X under all-core load [3]."), old: ["The 10980XE draws far more than the 7820X under all-core load [3]."], neu: ["The 10980XE draws far more than the 7820X under all-core load."] },
    { start: at("- item two"), old: ["- item two"], neu: ["- item two", "    - a nested item"] },
    { start: at("code line"), old: ["code line"], neu: ["    code line"] },
  ]);
  // round 5: line breaks added beside a reworded paragraph (they must be drawn), a blank line put into a paragraph
  P("INLINE-BREAKS line breaks", [
    { start: at("Intro paragraph before the first section."), old: ["Intro paragraph before the first section."], neu: ["Opening words", "", "", ""] },
    { start: at("- item one"), old: ["- item one", "- item two"], neu: ["- item uno", "", "- item two"] },
  ]);
  // round 4: 60 parts on a 100 KB document (1,100 paragraphs): the cost of opening and of a decision
  const BIG = "documents/k-a/alpha-big.md";
  fake.handle("alice", "POST", "/workbench/documents", { title: "ALPHA Big" });
  fake.db().docs.get(BIG).id = uid(BIG);
  const paras = Array.from({ length: 1100 }, (_, i) => `Paragraph ${i} of the long document is a sentence long enough to matter, and so on and on and on.`);
  commitText(BIG, paras.join("\n\n") + "\n", "ALPHA Big");
  chg.plant({ owner: "alice", path: BIG, title: "INLINE-BIG 60 parts", origin_kind: "chat", origin_class: "local",
    parts: Array.from({ length: 60 }, (_, i) => ({ start: 3 + 2 * (i * 18), old: [paras[i * 18]], neu: [paras[i * 18].replace(" is a ", " was a ")] })) });
  // 60 parts on a document of 130 short paragraphs; part 7 carries the 1,500-character sentence
  fake.handle("alice", "POST", "/workbench/documents", { title: "ALPHA Many parts" });
  const rows = Array.from({ length: 130 }, (_, i) => `Row ${i} is here.`);
  fake.db().docs.get(MANY).id = uid(MANY); // the driver opens it by the id of its path, as it does the others
  commitText(MANY, rows.join("\n\n") + "\n", "ALPHA Many parts");
  const parts = Array.from({ length: 60 }, (_, i) => ({ start: 3 + 2 * (i * 2), old: [`Row ${i * 2} is here.`], neu: [i === 7 ? LONG_SENTENCE : `Row ${i * 2} is here, now changed.`] }));
  chg.plant({ owner: "alice", path: MANY, title: "INLINE-60 many parts", origin_kind: "research", origin_ref: "run-7", origin_class: "local", parts });
}
plant();
let mode = "alice";
let fileMode = "ok"; // rwr-review-inline-diff: how GET /documents/file answers (ok | 500 | never): the Review screen reads it only to name where a part is
let log = [];
let account = { alice: new Map(), bob: new Map() };
const UI_KEYS = ["ui.locked_document", "ui.last_document", "ui.start_screen", "library.recent"];

http.createServer(withLoss((req, res) => {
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
    const fm_ = /^\/__file\/(ok|500|never)$/.exec(p);
    if (fm_) { fileMode = fm_[1]; return json({ fileMode }); }
    if (p === "/__moveon") { commitText(GW, GBODY.join("\n").replace("## Cooling", "## Renamed since"), "ALPHA One gateway"); return json({ ok: true }); }
    if (p === "/__reset") { fileMode = "ok"; fake.reset(); plant(); log = []; account = { alice: new Map(), bob: new Map() }; mode = "alice"; return json({ ok: true }); }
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
    if (p === "/workbench/documents/file" && req.method === "GET" && fileMode === "500") return json({ error: "internal" }, 500);
    if (p === "/workbench/documents/file" && req.method === "GET" && fileMode === "never") return; // never answers
    const cr = chg.handle(mode, req.method, req.url, body);
    if (cr) return json(cr.body, cr.status);
    const vr = vers.handle(mode, req.method, req.url, body);
    if (vr) return json(vr.body, vr.status);
    // the versions routes take JSON only (routes/documents_versions.ts jsonOnly)
    const r = fake.handle(mode, req.method, req.url, body);
    if (r) return json(r.body, r.status);
    json({ error: "not found" }, 404);
  });
})).listen(Number(process.env.STUB_PORT || 9000), () => console.log("stub up"));
