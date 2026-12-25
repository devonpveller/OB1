// node --test recipes/_shared/wiki-pages.held-and-old.test.mjs
// rw-wiki-compile-portions: rows withheld on purpose leave the retry record and are counted; a saved row that is only OLDER
// than its file stops reading as stale; the drift the reconciliation finds joins the record; which drift is a fault.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, utimesSync, existsSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const rows = new Map();
let posts = [];
let late = null; // { saveMs, answer }: the statement is saved after saveMs (null = never), the answer comes after 3 s
const server = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => { raw += c; });
  req.on("end", () => {
    const url = new URL(req.url, "http://x");
    const q = url.searchParams;
    res.writeHead(200, { "content-type": "application/json" });
    if (req.method === "GET") {
      const cols = q.get("select").split(",");
      const slug = q.get("slug") || "";
      const want = slug.startsWith("in.(") ? JSON.parse(`[${slug.slice(4, -1)}]`) : [...rows.keys()].sort().filter((s) => !slug.startsWith("gt.") || s > slug.slice(3));
      const out = want.filter((s) => rows.has(s)).filter((s) => !q.get("body") || !rows.get(s).body)
        .map((s) => Object.fromEntries(cols.map((c) => [c, rows.get(s)[c] ?? null])));
      return res.end(JSON.stringify(out));
    }
    const list = JSON.parse(raw || "[]");
    posts.push(...list.map((r) => r.slug));
    if (late) {
      if (late.saveMs !== null) setTimeout(() => { for (const r of list) rows.set(r.slug, r); }, late.saveMs);
      return setTimeout(() => res.end("[]"), 3000).unref();
    }
    for (const r of list) rows.set(r.slug, r);
    return res.end(JSON.stringify(list.map((r) => ({ slug: r.slug }))));
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
test.after(() => server.close());
process.env.OPEN_BRAIN_URL = `http://127.0.0.1:${server.address().port}`;
const vault = mkdtempSync(join(tmpdir(), "wp-held-"));
process.env.WIKI_GIT_DIR = vault;
const outDir = join(vault, "content");
mkdirSync(join(outDir, "person"), { recursive: true });
const m = await import("./wiki-pages.mjs");
const { reconcile, judgeDrift, trackDrift, HEAL_MS, HEAL_MAX, compileOwns } = await import("./reconcile-wiki-pages.mjs");
const FILE = join(outDir, m.UNSYNCED_FILE);
const md = (t) => `---\ntitle: ${t}\n---\n# ${t}\n\nA page.\n`;
const put = (slug, t) => { const f = join(vault, `${slug}.md`); writeFileSync(f, md(t)); return f; };
const record = () => JSON.parse(readFileSync(FILE, "utf8")).rows;
const HELD = ["a", "b", "c"].map((x) => `content/person/person-${x}`);

test("three recorded rows a guard withholds: counted as withheld, off the record, nothing sent, their files as they were", async () => {
  const files = HELD.map((s) => put(s, s));
  m.recordWithheldPages(HELD);
  writeFileSync(FILE, JSON.stringify({ rows: Object.fromEntries(HELD.map((s) => [s, { error: "aborted due to timeout", tag: "t", at: "2026-12-20T00:00:00.000Z", attempts: 3, nextAt: 0 }])) }));
  posts = [];
  const logs = [];
  const r = await m.retryUnsyncedRows({ outDir, vaultDir: vault, log: (x) => logs.push(x) });
  assert.deepEqual([r.retried, r.landed, r.failed, r.withheld], [3, 0, 0, 3]);
  assert.match(logs.at(-1), /retried 3 .*3 withheld on purpose/);
  assert.deepEqual(record(), {}, "the record is empty: no later compile retries them");
  assert.deepEqual(posts, []);
  assert.ok(files.every((f) => existsSync(f)));
});

test("a row saved after its request timed out reads as stale for ever: the retry gives the file the row's time", async () => {
  const slug = "content/person/person-late";
  const f = put(slug, "Late");
  const { title, body } = m.parseWikiPage(`${slug}.md`, md("Late"));
  const saved = "2026-12-20T10:00:00.000Z";
  rows.set(slug, { slug, title, body, page_class: "entity", updated_at: saved, links: [] });
  const later = new Date("2026-12-20T10:00:11Z"); // the file went in place 11 s later, when the request gave up
  utimesSync(f, later, later);
  assert.deepEqual((await reconcile({ vault })).stale, [slug]);
  assert.equal(m.recordDriftedRows(outDir, [slug], { vaultDir: vault }), 1);
  assert.equal(m.recordDriftedRows(outDir, [slug], { vaultDir: vault }), 0, "recorded once");
  posts = [];
  const r = await m.retryUnsyncedRows({ outDir, vaultDir: vault, log: () => {} });
  assert.equal(r.landed, 1);
  assert.deepEqual(posts, [], "its content is right: not sent again");
  assert.equal(statSync(f).mtimeMs, Date.parse(saved));
  assert.deepEqual((await reconcile({ vault })).stale, []);
  // a file that is OLDER than its row keeps its time
  const early = new Date("2026-12-19T00:00:00Z");
  utimesSync(f, early, early);
  m.recordDriftedRows(outDir, [slug], { vaultDir: vault });
  await m.retryUnsyncedRows({ outDir, vaultDir: vault, log: () => {} });
  assert.equal(statSync(f).mtimeMs, early.getTime());
});

test("an old row with other content and a missing one are written again; a file from a moment ago waits for the first back-off", async () => {
  const [old, norow, fresh] = ["old", "norow", "fresh"].map((x) => `content/person/person-${x}`);
  for (const s of [old, norow, fresh]) put(s, s);
  const t = new Date(Date.now() - 3600_000);
  for (const s of [old, norow]) utimesSync(join(vault, `${s}.md`), t, t);
  rows.set(old, { slug: old, title: old, body: "older text", page_class: "entity", updated_at: "2026-12-01T00:00:00.000Z", links: [] });
  const rep = await reconcile({ vault });
  assert.deepEqual([rep.stale, rep.missing], [[old], [fresh, norow]]);
  assert.equal(m.recordDriftedRows(outDir, [...rep.stale, ...rep.missing], { vaultDir: vault }), 3);
  posts = [];
  const r = await m.retryUnsyncedRows({ outDir, vaultDir: vault, log: () => {} });
  assert.deepEqual([r.landed, r.waiting], [2, 1]);
  assert.deepEqual(posts.sort(), [norow, old]);
  assert.deepEqual(Object.keys(record()), [fresh]);
  assert.equal((await reconcile({ vault })).drift, 1);
});

test("a page that is written again every hour and whose row never lands is a fault after two hours, not never", () => {
  const s = "content/person/person-0";
  const H = 3600_000;
  let since = {};
  let faults = 0;
  for (let t = 0; t < 30 * 24 * H; t += 300_000) {
    const r = { missing: [], stale: [s], empty: [], orphan: [], failed: [], future: [], fileMs: { [s]: 1e12 + t - (t % H) } };
    since = trackDrift(since, r, { now: 1e12 + t });
    if (judgeDrift(r, { now: 1e12 + t, since }).fault.length) faults++;
    else assert.ok(t <= HEAL_MS);
  }
  assert.ok(faults > 8600);
  const r = { missing: [s], stale: [], empty: [], orphan: [], failed: [], future: [], fileMs: { [s]: 9e12 } };
  assert.equal(trackDrift({}, r, { now: 1e12 })[s], 1e12, "a file dated in the future counts from now");
  assert.equal(trackDrift({}, r, { now: 1e12, recorded: { [s]: 5 } })[s], 5, "the retry record outlives a restart of the viewer");
  assert.deepEqual(trackDrift({ [s]: 1 }, { ...r, missing: [] }, { now: 1e12 }), {}, "a row that landed starts anew");
});

test("the retry record keeps the first time a row did not land, over any number of tries", async () => {
  const s = "content/person/person-since";
  m.rememberUnsyncedRows(outDir, [{ slug: s, error: "timeout" }], "a");
  const t = m.rowsBehindSince(outDir)[s];
  await new Promise((r) => setTimeout(r, 15));
  m.rememberUnsyncedRows(outDir, [{ slug: s, error: "timeout" }], "b");
  assert.ok(Number.isFinite(t));
  assert.equal(m.rowsBehindSince(outDir)[s], t);
});

test("one failed write does not make every later run of the same process report it", async () => {
  const url = process.env.OPEN_BRAIN_URL;
  process.env.OPEN_BRAIN_URL = "http://127.0.0.1:9";
  m.writeWikiPage(join(outDir, "person/person-once.md"), md("Once"));
  assert.notEqual(await m.finishWikiPages("t", { outDir }), 0);
  assert.notEqual(m.unsyncedWikiPages().length, 0);
  process.env.OPEN_BRAIN_URL = url;
  assert.equal(await m.finishWikiPages("t", { outDir }), 0, "the retry record owns it");
  assert.ok("content/person/person-once" in record());
});

test("which drift is a fault: the rule and its numbers", () => {
  const now = Date.parse("2026-12-24T12:00:00Z");
  const rep = (o) => ({ missing: [], stale: [], empty: [], orphan: [], failed: [], future: [], fileMs: {}, ...o });
  const p = (i) => `content/person/person-${i}`;
  const ages = (slugs, ms) => Object.fromEntries(slugs.map((s) => [s, now - ms]));
  const two = [p(1), p(2)];
  assert.deepEqual(judgeDrift(rep({ stale: two, fileMs: ages(two, HEAL_MS) }), { now }), { healing: two, fault: [] });
  assert.deepEqual(judgeDrift(rep({ stale: two, fileMs: ages(two, HEAL_MS + 1) }), { now }), { healing: [], fault: two }, "older than its five tries");
  const many = Array.from({ length: HEAL_MAX + 1 }, (_, i) => p(i));
  assert.equal(judgeDrift(rep({ missing: many, fileMs: ages(many, 0) }), { now }).fault.length, HEAL_MAX + 1);
  assert.equal(judgeDrift(rep({ missing: many.slice(1), fileMs: ages(many, 0) }), { now }).fault.length, 0);
  assert.deepEqual(judgeDrift(rep({ orphan: [p(1)] }), { now }).fault, [p(1)]);
  assert.deepEqual(judgeDrift(rep({ failed: [p(1)] }), { now }).fault, [p(1)]);
  assert.deepEqual(judgeDrift(rep({ stale: [p(1)], future: [p(1)], fileMs: ages([p(1)], 0) }), { now }).fault, [p(1)]);
  const note = "notes/notebooks/x/mine";
  assert.deepEqual(judgeDrift(rep({ missing: [note], fileMs: ages([note], 0) }), { now }).fault, [note], "a person's note is not written by the compile");
  assert.ok(compileOwns("index") && compileOwns("content/entities") && compileOwns("content/source/00000000-0000-4000-8000-000000000001") && !compileOwns(note));
  assert.ok([1, 2, 3, 4, 5].reduce((s, n) => s + m.backoffMs(n), 0) < HEAL_MS, "five tries fit into the time");
});

test("a write that is applied but answered after the time limit has landed; one that is not seen in time is looked up later; neither is a failure", async () => {
  process.env.WIKI_PAGES_SYNC_TIMEOUT_MS = "1000";
  const file = put("content/person/person-late", "Before");
  const slug = "content/person/person-late";
  late = { saveMs: 1600 };
  posts = [];
  m.writeWikiPage(file, md("After"));
  assert.deepEqual(await m.landWikiPages(outDir, "t"), []);
  assert.deepEqual([posts, rows.get(slug)?.title], [[slug], "After"], "sent once, and it is there");
  assert.ok(!(slug in record()), "nothing for the retry to do");
  assert.equal(await m.finishWikiPages("t", { outDir }), 0);
  assert.match(readFileSync(file, "utf8"), /After/);
  assert.ok(statSync(file).mtimeMs <= Date.parse(rows.get(slug).updated_at), "and the page does not read as stale");
  // not seen in time
  process.env.WIKI_PAGES_SETTLE_MS = "600";
  late = { saveMs: 2500 };
  m.writeWikiPage(file, md("Later"));
  assert.deepEqual(await m.landWikiPages(outDir, "t"), [], "not the page's failure");
  assert.ok(slug in record());
  assert.equal(await m.finishWikiPages("t", { outDir }), 0, "and not the compile's");
  await new Promise((r) => setTimeout(r, 2000));
  late = null; posts = [];
  const j = JSON.parse(readFileSync(FILE, "utf8")); j.rows[slug].nextAt = 0; writeFileSync(FILE, JSON.stringify(j));
  assert.equal((await m.retryUnsyncedRows({ outDir, vaultDir: vault, log: () => {} })).landed, 1);
  assert.deepEqual(posts, [], "the retry found it there and sent nothing");
  assert.ok(m.isUnanswered("The operation was aborted due to timeout"));
  assert.ok(!m.isUnanswered('POST wiki_pages: 500 {"message":"canceling statement due to statement timeout"}'), "an answer is an answer");
});
