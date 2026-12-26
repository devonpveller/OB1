// rw-wiki-compile-portions lab helpers, run inside the lab's network (catch-up-lab.sh). One file, its roles:
//   llm            the fake model: answers a page that repeats the version and the source titles it was given, and keeps a list
//                  of every page it was asked for. POST /mode {delayMs, fail, hang}; GET /calls
//   seed <n>       a vault whose n pages exist already, at version=1, with their rows
//   verify         every entity's page (file and row) shows the entity's present version; how many pages were asked for
//   get <url>      print an answer;   token   the lab's REST token
import http from "node:http";
import fs from "node:fs";
import crypto from "node:crypto";

const OB = "http://openbrain-rest/rest/v1";
const role = process.argv[2];
// the REST door wants a token; this one is made from the lab's own fixed secret (catch-up-lab.sh gives it to PostgREST)
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const head = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ role: "service_role" })}`;
const TOKEN = `${head}.${crypto.createHmac("sha256", "lab-only-lab-only-lab-only-lab-only").update(head).digest("base64url")}`;
const auth = { authorization: `Bearer ${TOKEN}` };
const json = async (u) => { const r = await fetch(u, { headers: auth }); if (!r.ok) throw new Error(`${u}: ${r.status} ${await r.text()}`); return r.json(); };
async function all(q, key) {
  const out = [];
  for (let last = null; ;) {
    const p = await json(`${OB}/${q}&order=${key}.asc&limit=1000${last === null ? "" : `&${key}=gt.${last}`}`);
    if (!p.length) return out;
    out.push(...p); last = p[p.length - 1][key];
  }
}

if (role === "llm") {
  const st = { delayMs: 0, fail: false, hang: "" };
  let calls = [];
  http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", () => {
      const send = (code, o) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
      if (req.url === "/mode") { Object.assign(st, JSON.parse(raw)); return send(200, st); }
      if (req.url === "/calls") return send(200, calls);
      if (req.url === "/reset") { calls = []; return send(200, {}); }
      if (!/chat/.test(req.url)) return send(st.fail ? 503 : 200, { data: [{ id: "stub-model" }] });
      const user = String(JSON.parse(raw).messages.at(-1).content);
      const name = /(Lab \d+) is at version=/.exec(user)?.[1] || "other";
      const version = Number(/version=(\d+)/.exec(user)?.[1] || 0);
      calls.push({ i: Number(name.slice(4)) || 0, version, at: Date.now() });
      if (st.hang === name) return undefined;
      setTimeout(() => {
        if (st.fail) return send(503, { error: { message: "stub: down" } });
        const titles = [...new Set(user.match(/LABSOURCE\d+ title/g) || [])].join(", ");
        send(200, { id: "s", object: "chat.completion", choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: `# ${name}\n\n## Summary\n\n${name} shows version=${version}. ${titles}\n\n## Key Facts\n\n- One fact.\n` } }] });
      }, st.delayMs);
    });
  }).listen(8080, () => console.log("fake model up"));
} else if (role === "seed") {
  const n = Number(process.argv[3]);
  fs.mkdirSync("/wiki/content/person", { recursive: true });
  const rows = [];
  const old = new Date("2026-12-20T00:00:00Z");
  for (let i = 1; i <= n; i++) {
    const body = `# Lab ${i}\n\nLab ${i} shows version=1.\n`;
    const f = `/wiki/content/person/person-lab-${i}.md`;
    fs.writeFileSync(f, `---\ntitle: "Lab ${i}"\nentity_id: ${10000 + i}\n---\n${body}`);
    fs.utimesSync(f, old, old);
    rows.push({ slug: `content/person/person-lab-${i}`, page_class: "entity", entity_type: "person", title: `Lab ${i}`, body, tags: [], links: [], frontmatter: { entity_id: 10000 + i }, updated_at: "2026-12-20T00:00:01Z" });
  }
  for (let i = 0; i < rows.length; i += 500) {
    const r = await fetch(`${OB}/wiki_pages`, { method: "POST", headers: { "content-type": "application/json", ...auth }, body: JSON.stringify(rows.slice(i, i + 500)) });
    if (!r.ok) throw new Error(await r.text());
  }
  // the progress mark of the last good compile: before the first change of the day
  if (process.argv[4] !== "nomark") fs.writeFileSync("/wiki/.wikistate.json", JSON.stringify({ last_compile_iso: "2026-12-23T08:00:00.000Z", last_commit: null, mode: "incremental" }));
  console.log(`seeded ${n} pages at version=1`);
} else if (role === "verify") {
  const ents = await all("entities?select=id", "id");
  const thoughts = new Map((await all("thoughts?select=id,content", "id")).map((t) => [t.id, Number(/version=(\d+)/.exec(t.content)[1])]));
  const rows = new Map((await all("wiki_pages?select=slug,body&page_class=eq.entity", "slug")).map((r) => [r.slug, r.body]));
  const sources = (await all("wiki_pages?select=slug&page_class=eq.source", "slug")).length;
  const calls = await json("http://llm-stub:8080/calls");
  const bad = [];
  let current = 0;
  for (const e of ents) {
    const i = e.id - 10000;
    const want = `version=${thoughts.get(e.id)}`;
    let file = "";
    try { file = fs.readFileSync(`/wiki/content/person/person-lab-${i}.md`, "utf8"); } catch { /* none */ }
    if (file.includes(`${want}.`) && (rows.get(`content/person/person-lab-${i}`) || "").includes(`${want}.`)) current++;
    else bad.push(i);
  }
  const per = new Map();
  for (const c of calls) { const k = `${c.i}@${c.version}`; per.set(k, (per.get(k) || 0) + 1); }
  const first = []; const seen = new Set();
  for (const c of calls) if (c.i && c.version === 2 && !seen.has(c.i)) { seen.add(c.i); first.push(c.i); }
  const ordered = first.every((x, k) => k === 0 || x > first[k - 1]);
  let state = {}; try { state = JSON.parse(fs.readFileSync("/wiki/.wikistate.json", "utf8")); } catch { /* none */ }
  const max = Math.max(...bad, 0);
  console.log(JSON.stringify({ entities: ents.length, current, not_current: bad.length, first_not_current: bad.slice(0, 5), last_not_current: max,
    source_pages: sources, model_calls: calls.length, repeated_calls: calls.length - per.size, oldest_change_first: ordered,
    mark: state.last_compile_iso, on_record: Object.keys(state.failed || {}).length, unfinished: state.unfinished, done: Object.keys(state.done || {}).length }));
} else if (role === "token") {
  console.log(TOKEN);
} else if (role === "get") {
  const [url, method, body] = process.argv.slice(3);
  const r = await fetch(url, { method: method || "GET", body, headers: { "x-brain-key": "lab-key", ...auth } });
  console.log(await r.text());
}
