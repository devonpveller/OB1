/**
 * rw-boundary-ideas (plan 09 PD0b): the idea drain and the owner's approval over a FAKE database (no DB, no network,
 * no model) - what the research service WRITES for an idea. Every personal field carries a marker; the HOSTILE proposer
 * returns every field verbatim. The derived job's insert (query, anchor, options, boundary) must carry none of them;
 * the private hand-back's review data may (owner-only).   deno test --allow-read boundary-ideas.test.ts
 */
import { assert, assertEquals, assertFalse } from "https://deno.land/std@0.224.0/assert/mod.ts";
import type { BoundaryDeps, Q } from "./boundary.ts";
import { approveIdeaQuestion, AUTO_PRIVATE_ACTOR, drainIdeaHandbacks, type IdeaHandbackItem, ideaItem, ideaLinks } from "./boundary-ideas.ts";
import { MK, OWNER } from "./fixtures/boundary-markers.ts";

const PAGE = { title: "Community solar roofs cut winter bills", text: "Community solar roofs cut winter bills by 18 percent in 2024, a survey found." };
const MARKERS = Object.values(MK).filter((m) => m !== MK.PUB);
const hits = (s: string) => MARKERS.filter((m) => s.toLowerCase().includes(m.toLowerCase()));

function hostile(): BoundaryDeps {
  return {
    propose: (it) => Promise.resolve([...Object.values(it.fields), Object.values(it.fields).join(" "), `What is known about ${Object.values(it.fields).join(" and ")}?`]),
    // rw-idea-topics-first: the same HOSTILE model on the raw path - every line of the note as a "topic", every topic back
    // verbatim as its "question"
    ask: (_system, user) => {
      if (user.startsWith("TOPIC:")) return Promise.resolve(JSON.stringify({ questions: [`${user.slice(6).trim()} ${user}`] }));
      const note = user.slice(user.indexOf("PRIVATE NOTE:") + 13, user.indexOf("PUBLIC PAGES:")).trim().split("\n").map((l) => l.replace(/^[^:]+:\s*/, ""));
      return Promise.resolve(JSON.stringify({ topics: [...note, ...note.flatMap((l) => l.split(/\s+/).slice(0, 4).join(" "))] }));
    },
    fetchPublic: (u) => Promise.resolve(u.startsWith("https://news.example.org/solar-roofs") ? PAGE : null),
    identity: () => Promise.resolve([OWNER.name, OWNER.email]),
    resolve: () => Promise.resolve(["203.0.113.10"]),
  };
}
const honest = (q: string): BoundaryDeps => ({
  ...hostile(), propose: () => Promise.resolve([q]),
  ask: (_s, user) => Promise.resolve(user.startsWith("TOPIC:") ? JSON.stringify({ questions: [q] }) : JSON.stringify({ topics: ["solar roof designs"] })),
});

function row(over: Partial<IdeaHandbackItem> = {}): IdeaHandbackItem {
  return {
    id: "11111111-1111-4111-8111-111111111111", owner_sub: OWNER.sub, idea_id: "8b0c4f5e-1d2a-4b3c-9e8f-7a6b5c4d3e2f", inlet_revision: 2,
    state: "pending", title: `${MK.TIT} winter plan`, summary: `${MK.SUM} the cheap solar roof plan for my winter cabin ${MK.REV}`,
    domain: MK.DOMAIN, gone: false, ...over,
  };
}

type Call = { sql: string; args: unknown[] };
/** A fake database: what each statement was called with, and scripted answers. */
function fakeDb(r: IdeaHandbackItem | null, opts: { settle?: boolean; decide?: boolean; privateJob?: string | null } = {}) {
  const calls: Call[] = [];
  const mk = (): Q & { release(): void } => ({
    queryObject: <T>(sql: string, args: unknown[] = []) => {
      calls.push({ sql, args });
      let rows: unknown[] = [];
      if (sql.includes("handback_pending")) rows = r ? [{ id: r.id }] : [];
      else if (sql.includes("idea_handback_item")) rows = r && (args.length < 2 || args[1] === r.owner_sub) ? [r] : [];
      else if (sql.includes("INSERT INTO public.research_jobs")) rows = [{ id: "22222222-2222-4222-8222-222222222222" }];
      else if (sql.includes("idea_handback_settle")) rows = [{ ok: opts.settle ?? true }];
      else if (sql.includes("idea_handback_decide")) rows = [{ ok: opts.decide ?? true }];
      else if (sql.includes("idea_handback_add_jobs")) rows = [{ ok: opts.settle ?? true }];
      else if (sql.includes("idea_handback_run_private")) rows = [{ j: opts.privateJob === undefined ? "33333333-3333-4333-8333-333333333333" : opts.privateJob }];
      else if (sql.includes("UPDATE public.research_jobs")) rows = [{ id: String(args[0]) }];
      return Promise.resolve({ rows: rows as T[] });
    },
    release: () => {},
  });
  return { connect: () => Promise.resolve(mk()), client: mk(), calls };
}
const jobInsert = (calls: Call[]) => calls.filter((c) => c.sql.includes("INSERT INTO public.research_jobs"));
const quiet = { log: () => {} };

Deno.test("ideaItem: the idea's fields and the links it names (transient), its id as the private inlet id", () => {
  const it = ideaItem(row({ summary: `see https://news.example.org/solar-roofs. and ${MK.SUM}` }));
  assertEquals([it.kind, it.id, it.revision, it.owner_sub], ["idea", "8b0c4f5e-1d2a-4b3c-9e8f-7a6b5c4d3e2f", 2, OWNER.sub]);
  assertEquals(it.links, ["https://news.example.org/solar-roofs"]);
  assertEquals(Object.keys(it.fields).sort(), ["domain", "summary", "title"]);
  assertEquals(ideaLinks("a http://x.example.org/a, b", "c https://y.example.org/b)"), ["http://x.example.org/a", "https://y.example.org/b"]);
});

Deno.test("drain, HOSTILE model, no link (rw-idea-topics-first): no topic passes -> the PRIVATE run, in one transaction; NO derived job; nothing of the idea in the verdict or the log", async () => {
  const db = fakeDb(row());
  const lines: string[] = [];
  const o = await drainIdeaHandbacks(db.connect, hostile(), { log: (l) => lines.push(l) });
  assertEquals(o, { formed: 0, awaiting: 0, refused: 0, superseded: 0, private: 1 });
  assertEquals(jobInsert(db.calls).length, 0, "no derived (shared) job");
  const order = db.calls.map((c) => c.sql === "BEGIN" ? "BEGIN" : c.sql.includes("idea_handback_settle") ? "settle" : c.sql.includes("idea_handback_run_private") ? "private"
    : c.sql.includes("UPDATE public.research_jobs") ? "no-web" : c.sql === "COMMIT" ? "COMMIT" : "").filter(Boolean);
  assertEquals(order, ["BEGIN", "settle", "private", "no-web", "COMMIT"], "settled, run privately and kept off the web in ONE transaction");
  const settle = settleOf(db.calls);
  assertEquals(settle.args[1], 2, "settled against the revision it was formed from");
  assertEquals(hits(String(settle.args[2])), [], "the verdict holds hashes and codes, never the text");
  assertEquals(JSON.parse(String(settle.args[2])).fallback, "private");
  const priv = db.calls.find((c) => c.sql.includes("idea_handback_run_private"))!;
  assertEquals([priv.args[0], priv.args[1]], [OWNER.sub, AUTO_PRIVATE_ACTOR], "the owner's run, started by the service (the person typed nothing)");
  assert(hits(String(priv.args[3])).length > 0, "the private question is the idea's own wording (it stays local)");
  assert(String(db.calls.find((c) => c.sql.includes("UPDATE public.research_jobs"))!.sql).includes('"disable_web_search": true'), "no web search");
  assertEquals(hits(lines.join("\n")), [], `the log carries counts and codes only: ${lines.join(" | ").slice(0, 300)}`);
});

Deno.test("drain, HOSTILE proposer, a public link: the template decides; the derived insert carries NO marker in any column", async () => {
  const db = fakeDb(row({ summary: `${MK.SUM} https://news.example.org/solar-roofs?u=${MK.QRY} ${MK.REV}` }));
  const o = await drainIdeaHandbacks(db.connect, hostile(), quiet);
  assertEquals(o.formed, 1);
  const ins = jobInsert(db.calls);
  assertEquals(ins.length, 1);
  const shared = JSON.stringify(ins[0].args);
  assertEquals(hits(shared), [], `no marker on the shared row: ${shared.slice(0, 300)}`);
  assert(String(ins[0].args[0]).startsWith("What is publicly known about"), String(ins[0].args[0]));
  assertFalse(shared.includes("?u="), "the link's query string never rides");
  assertFalse(shared.includes("8b0c4f5e"), "the idea's id never rides on the job");
  const order = db.calls.map((c) => c.sql === "BEGIN" ? "BEGIN" : c.sql.includes("INSERT INTO public.research_jobs") ? "job"
    : c.sql.includes("idea_handback_settle") ? "settle" : c.sql === "COMMIT" ? "COMMIT" : "").filter(Boolean);
  assertEquals(order, ["BEGIN", "job", "settle", "COMMIT"], "the job and its hand-back in one transaction");
});

Deno.test("drain, honest proposer: a public question is accepted; an edit during forming (settle=false) rolls the job back", async () => {
  const q = "What is known about cheap solar roof designs for cold towns?";
  const ok = fakeDb(row());
  assertEquals((await drainIdeaHandbacks(ok.connect, honest(q), quiet)).formed, 1);
  assertEquals(jobInsert(ok.calls)[0].args[0], q);
  const raced = fakeDb(row(), { settle: false });
  const o = await drainIdeaHandbacks(raced.connect, honest(q), quiet);
  assertEquals([o.formed, o.superseded], [0, 1]);
  assert(raced.calls.some((c) => c.sql === "ROLLBACK") && !raced.calls.some((c) => c.sql === "COMMIT"), "the formed job is rolled back, never committed");
});

Deno.test("drain: an archived / deleted idea is refused (not re-read every pass); the model is never asked", async () => {
  let asked = 0;
  const deps = { ...hostile(), propose: () => { asked++; return Promise.resolve([] as string[]); } };
  const db = fakeDb(row({ gone: true }));
  const o = await drainIdeaHandbacks(db.connect, deps, quiet);
  assertEquals([o.refused, asked, jobInsert(db.calls).length], [1, 0, 0]);
});

Deno.test("approve (D7): the owner's identity / a marker is refused; a clean edit runs DERIVED with no marker; another owner is 404", async () => {
  const waiting = row({ state: "awaiting_owner" });
  const deps = hostile();
  for (const q of [`What does ${OWNER.name} want for a cabin roof?`, `What is ${MK.TIT} about?`]) {
    const db = fakeDb(waiting);
    const o = await approveIdeaQuestion(db.client, OWNER.sub, waiting.id, q, deps);
    assertEquals(o.status, 200, q);
    assertEquals(jobInsert(db.calls).length, 0);
  }
  const db = fakeDb(waiting);
  const o = await approveIdeaQuestion(db.client, OWNER.sub, waiting.id, "Which cheap roof designs suit a small cold cabin?", deps);
  assertEquals(o.status, 202);
  assertEquals(hits(JSON.stringify(jobInsert(db.calls)[0].args)), []);
  const decide = db.calls.find((c) => c.sql.includes("idea_handback_decide"))!;
  assertEquals(JSON.parse(String(decide.args[3])).accepted_by, "owner");
  const other = fakeDb(waiting);
  assertEquals((await approveIdeaQuestion(other.client, "user-bee-second", waiting.id, "Which roofs suit a cabin?", deps)).status, 404);
  const decided = fakeDb(row({ state: "queued" }));
  assertEquals((await approveIdeaQuestion(decided.client, OWNER.sub, waiting.id, "Which roofs suit a cabin?", deps)).status, 409);
});

Deno.test("drain (rw-private-report-claims, slot 570): a derived question refused by the database (23514: it carries a private report's claim) is never queued - the idea is researched PRIVATELY instead (rw-idea-topics-first)", async () => {
  const q = "What is known about cheap solar roof designs for cold towns?";
  const db = fakeDb(row());
  const base = db.connect;
  const connect = async () => {
    const c = await base();
    const inner = c.queryObject.bind(c);
    c.queryObject = (<T>(sql: string, args: unknown[] = []) => sql.includes("INSERT INTO public.research_jobs")
      ? (db.calls.push({ sql, args }), Promise.reject(Object.assign(new Error("guard"), { fields: { code: "23514" } })))
      : inner<T>(sql, args)) as typeof c.queryObject;
    return c;
  };
  const o = await drainIdeaHandbacks(connect, honest(q), quiet);
  assertEquals([o.formed, o.awaiting, o.private], [0, 0, 1]);
  const settles = db.calls.filter((c) => c.sql.includes("idea_handback_settle"));
  assertEquals(settles.length, 1);
  assert(String(settles[0].args[3]).includes("private_claim"), "refusal private_claim, recorded as a code");
  assert(db.calls.some((c) => c.sql.includes("idea_handback_run_private")), "the private run");
  assertEquals(db.calls.filter((c) => c.sql === "COMMIT").length, 1, "only the private run is committed");
});

// ── rw-idea-topics-first (operator 2026-12-20): topics first, one question per topic, never the owner's empty box ──────
// THE LIVE SHAPE (journal note idea-research-rephrase-prompt-2026-12-20): an idea with NO link, a note of about 900
// characters, and a local model whose FIRST answer is the empty list {"questions": []} (6 completion tokens). On the base
// that hand-back settled awaiting_owner with an empty candidate (tried 0) - the "write the question yourself" box.
const LIVE_TITLE = `${MK.TIT} plan for the cabin: solar roof heating, rainwater storage and a small greenhouse before next winter arrives`;
const LIVE_NOTE = (`${MK.SUM} I keep thinking about the cabin. The roof faces south, so solar roof heating could carry most of the winter ` +
  `load if the panels are big enough and the storage holds the heat overnight. The second thing is water: rainwater storage ` +
  `in two tanks under the deck, with a simple filter and a pump for the garden in summer. Third, a small greenhouse against ` +
  `the east wall, so the seedlings start early and the compost has somewhere to go. I do not know what any of this costs, ` +
  `which parts I can build myself, or what order makes sense. ${MK.REV} The budget is tight this year and the work has to ` +
  `fit around the job, so the plan should start with whatever pays back first and leave the rest for later. I also want ` +
  `to know what can go wrong with each part in a cold place, what the common mistakes are, and how other people with a ` +
  `small cabin did it without hiring anyone.`);
type Ask = { kind: "topics" | "question"; strict: boolean };
/** The local model as the live idea met it: the FIRST answer is {"questions": []}; then `topics` (a topics call) and one
 *  question per topic (a question call sees `TOPIC:` and nothing of the note). `propose` (the base's one call) is empty. */
function liveModel(topics: string[], over: { firstEmpty?: boolean; question?: (t: string) => string; fail?: boolean } = {}) {
  const asks: Ask[] = [];
  const deps = Object.assign(hostile(), {
    propose: () => Promise.resolve([] as string[]),
    ask: (system: string, user: string) => {
      const kind = user.includes("TOPIC:") ? "question" as const : "topics" as const;
      asks.push({ kind, strict: /empty list is not allowed/i.test(system) });
      if (over.fail && kind === "topics") return Promise.reject(Object.assign(new Error("model timed out"), { name: "TimeoutError" }));
      if (asks.length === 1 && over.firstEmpty !== false) return Promise.resolve(`{"questions": []}`);
      if (kind === "topics") return Promise.resolve(JSON.stringify({ topics }));
      const t = user.slice(user.indexOf("TOPIC:") + 6).trim();
      return Promise.resolve(JSON.stringify({ questions: [over.question ? over.question(t) : `What are the main approaches to ${t}?`] }));
    },
  }) as BoundaryDeps;
  return { deps, asks };
}
const liveRow = (over: Partial<IdeaHandbackItem> = {}) => row({ title: LIVE_TITLE, summary: LIVE_NOTE, domain: null, ...over });
const settleOf = (calls: Call[]) => calls.find((c) => c.sql.includes("idea_handback_settle"))!;

Deno.test("RED FIRST (live shape): no link, ~900-char note, the model answers {\"questions\": []} first -> derived jobs or a private run, NEVER awaiting_owner with an empty candidate", async () => {
  assert(LIVE_NOTE.length >= 850 && LIVE_NOTE.length <= 1000, `the note is about 900 characters (${LIVE_NOTE.length})`);
  const { deps } = liveModel(["solar roof heating", "rainwater storage", "small greenhouse"]);
  const db = fakeDb(liveRow());
  await drainIdeaHandbacks(db.connect, deps, quiet);
  const settle = settleOf(db.calls);
  assert(settle, "the hand-back is settled");
  const state = settle.sql.includes("'awaiting_owner'") ? "awaiting_owner" : String(settle.args[2]);
  const view = settle.args[4] ? JSON.parse(String(settle.args[4])) : null;
  assertFalse(state === "awaiting_owner" && (!view || !view.candidate), `never awaiting_owner with an empty candidate (state ${state})`);
  const jobs = jobInsert(db.calls).length;
  const priv = db.calls.some((c) => c.sql.includes("idea_handback_run_private"));
  assert(jobs >= 1 || priv, `one or more derived jobs, or a private run (jobs ${jobs}, private ${priv})`);
});

Deno.test("RED FIRST (5 topics): the idea is broken into exactly MAX_TOPICS derived jobs (the rest dropped without error)", async () => {
  const { deps } = liveModel(["solar roof heating", "rainwater storage", "small greenhouse", "garden pump", "compost heap"], { firstEmpty: false });
  const db = fakeDb(liveRow());
  const o = await drainIdeaHandbacks(db.connect, deps, quiet);
  assertEquals(jobInsert(db.calls).length, 3, "three separate derived jobs");
  assertEquals(o.formed, 1, "one hand-back formed");
});
