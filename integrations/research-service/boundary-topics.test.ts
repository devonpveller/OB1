/**
 * rw-idea-topics-first (operator 2026-12-20): an idea is researched TOPICS FIRST - the local model lists the idea's
 * topics, each passes topicGate (the owner-topic-phrase relaxation), one question per topic passes gate(), each is its own
 * derived job; ONE stricter re-ask when no topic passes; the private run (local only) when nothing shareable passes. The
 * person is never asked to write or rephrase anything. No DB, no network, no model: a scripted local model and a fake
 * database. Every personal field carries a marker; markers must never reach a derived job, the verdict or the log.
 *   deno test --allow-read --allow-env boundary-topics.test.ts
 */
import { assert, assertEquals, assertFalse } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  type BoundaryDeps, formIdeaResearch, MAX_IDEA_QUESTIONS, MAX_TOPICS, ownerRelaxation, type PersonalItem, privateQuestion, type Q,
  QUESTION_SYSTEM, TOPIC_REASKS, TOPICS_STRICT_SYSTEM, TOPICS_SYSTEM,
} from "./boundary.ts";
import { denySet, type Evidence, gate, lexicon, MAX_TOPIC_WORDS, topicGate } from "./boundary-gate.ts";
import { drainIdeaHandbacks, type IdeaHandbackItem } from "./boundary-ideas.ts";
import { MK, OWNER } from "./fixtures/boundary-markers.ts";

const MARKERS = Object.values(MK).filter((m) => m !== MK.PUB);
const hits = (s: string) => MARKERS.filter((m) => s.toLowerCase().includes(m.toLowerCase()));
const PAGE = { title: "Community solar roofs cut winter bills", text: "Community solar roofs cut winter bills by 18 percent in 2024, a survey found." };
const LINK = "https://news.example.org/solar-roofs";
const NOTE = `${MK.SUM} I run Kubernetes on three old machines and back them up with Restic. The cabin roof faces south, so solar roof ` +
  `heating might work, it got cold in 2023. My friend Marisol said rainwater storage is cheap. Marisol Featherstone can help, mail her at ` +
  `marisol.f@fernmail.org or call 555 0142 7788, she lives at 42 Birch Hollow Lane. Ping @mfeather on the forum. See ` +
  `https://wiki.example.org/zqpathsegment/guide for the plan. ${MK.REV}`;

function item(over: Partial<PersonalItem> = {}): PersonalItem {
  return { kind: "idea", id: "8b0c4f5e-1d2a-4b3c-9e8f-7a6b5c4d3e2f", revision: 1, owner_sub: OWNER.sub,
    fields: { title: `${MK.TIT} cabin plans`, summary: NOTE }, links: [], ...over };
}
type Call = { kind: "topics" | "strict" | "question"; user: string };
/** A scripted local model: `topics` answers the topics calls in turn (the last one repeats), `question` each question call. */
function model(topics: Array<string[] | "error" | "empty-json" | "not-json">, question: (t: string) => string | null = (t) => `What are the main approaches to ${t}?`) {
  const calls: Call[] = [];
  let n = 0;
  const deps: BoundaryDeps = {
    propose: () => { throw new Error("the idea path never calls the old proposer"); },
    fetchPublic: (u) => Promise.resolve(u.startsWith(LINK) ? PAGE : null),
    identity: () => Promise.resolve([OWNER.name, OWNER.email]),
    resolve: () => Promise.resolve(["203.0.113.10"]),
    ask: (system, user) => {
      if (system === QUESTION_SYSTEM) {
        calls.push({ kind: "question", user });
        const q = question(user.slice(6).trim());
        return Promise.resolve(q === null ? `{"questions": []}` : JSON.stringify({ questions: [q] }));
      }
      calls.push({ kind: system === TOPICS_STRICT_SYSTEM ? "strict" : "topics", user });
      assert(system === TOPICS_SYSTEM || system === TOPICS_STRICT_SYSTEM, "a known prompt");
      const a = topics[Math.min(n++, topics.length - 1)];
      if (a === "error") return Promise.reject(Object.assign(new Error(`timed out ${MK.SUM}`), { name: "TimeoutError" }));
      if (a === "empty-json") return Promise.resolve(`{"questions": []}`);
      if (a === "not-json") return Promise.resolve(`sorry ${MK.SUM}`);
      return Promise.resolve(JSON.stringify({ topics: a }));
    },
  };
  return { deps, calls };
}
const OWN = { requester: OWNER.sub, egress: "search" as const };

// ── topics first, one question per topic ────────────────────────────────────────────────────────────────────────
for (const n of [1, 2, 3, 5]) {
  Deno.test(`topics first: an idea with ${n} topic(s) and no link -> ${Math.min(n, MAX_TOPICS)} derived question(s), one per topic, each its own verdict`, async () => {
    const all = ["solar roof heating", "rainwater storage", "kubernetes backups", "small greenhouse", "garden pump"].slice(0, n);
    const m = model([all]);
    const o = await formIdeaResearch(item(), m.deps, OWN);
    assert(o.kind === "derived", o.kind);
    assertEquals(o.verdicts.length, Math.min(n, MAX_TOPICS));
    assertEquals(m.calls.filter((c) => c.kind === "question").length, Math.min(n, MAX_TOPICS), "one question call per topic used, bounded by the cap");
    assertEquals(new Set(o.verdicts.map((v) => v.verdict_id)).size, o.verdicts.length, "separate requests");
    for (const v of o.verdicts) assertEquals(hits(JSON.stringify(v.request)), [], "no marker on a derived request");
    for (const c of m.calls.filter((x) => x.kind === "question")) assertEquals(hits(c.user), [], "the question call sees the topic only, never the note");
  });
}

Deno.test("topics first, WITH a public link: the link-title template is kept (first), topics fill the rest up to the cap", async () => {
  const m = model([["solar roof heating", "rainwater storage", "small greenhouse"]]);
  const o = await formIdeaResearch(item({ links: [LINK] }), m.deps, OWN);
  assert(o.kind === "derived");
  assertEquals(o.verdicts.length, MAX_IDEA_QUESTIONS);
  assert(o.verdicts[0].request.question.startsWith("What is publicly known about"), "the template first");
  assertEquals(o.verdicts[0].record.accepted_by, "template");
  assertEquals(o.verdicts[0].request.links, [LINK]);
  const m1 = model([["solar roof heating"]]);
  const o1 = await formIdeaResearch(item({ links: [LINK] }), m1.deps, OWN);
  assert(o1.kind === "derived");
  assertEquals(o1.verdicts.length, 2, "1 template + 1 topic");
});

Deno.test("step 2: a model question that fails the gate falls back to the frame question about the topic (still gated)", async () => {
  const m = model([["solar roof heating"]], (t) => `What did ${OWNER.name} want about ${t}?`);
  const o = await formIdeaResearch(item(), m.deps, OWN);
  assert(o.kind === "derived");
  assertEquals(o.verdicts[0].request.question, "What is publicly known about solar roof heating?");
  assertFalse(/quill|dana/i.test(JSON.stringify(o.verdicts)));
});

// ── the bounded retry ───────────────────────────────────────────────────────────────────────────────────────────────
Deno.test("bounded retry: an empty first answer -> ONE stricter re-ask; still empty -> the private run; never a third topics call", async () => {
  assertEquals(TOPIC_REASKS, 1);
  const ok = model(["empty-json", ["solar roof heating"]]);
  const o = await formIdeaResearch(item(), ok.deps, OWN);
  assert(o.kind === "derived");
  assertEquals(ok.calls.map((c) => c.kind), ["topics", "strict", "question"]);
  for (const always of [["empty-json"], ["error"], ["not-json"], [[`${OWNER.name}`, "Marisol Featherstone"]]] as Array<Array<string[] | "error" | "empty-json" | "not-json">>) {
    const m = model(always);
    const r = await formIdeaResearch(item(), m.deps, OWN);
    assertEquals(r.kind, "private", JSON.stringify(always));
    const topicsCalls = m.calls.filter((c) => c.kind !== "question").length;
    assertEquals(topicsCalls, 2, "one topics call + at most one stricter re-ask");
    assert(m.calls.length <= 2 + MAX_TOPICS, "per idea hand-back: 2 topics calls + the per-topic question calls");
  }
  const first = model([["solar roof heating"]]);
  await formIdeaResearch(item(), first.deps, OWN);
  assertFalse(first.calls.some((c) => c.kind === "strict"), "no re-ask when the first answer gives a topic");
});

Deno.test("bounded retry: a model error / timeout / bad JSON counts as an empty answer, is TALLIED by code, never its text", async () => {
  const m = model(["error", "not-json"]);
  const o = await formIdeaResearch(item(), m.deps, OWN);
  assertEquals(o.kind, "private");
  assertEquals(o.tally.errors, ["TimeoutError", "bad_json"]);
  assertEquals(hits(JSON.stringify(o.tally)), []);
});

// ── the gate, with the ONE relaxation ───────────────────────────────────────────────────────────────────────────────
const lex = lexicon();
const noEv: Evidence = { pages: [] };
const deny = denySet({ ownerSub: OWNER.sub, identity: [OWNER.name, OWNER.email], fields: { summary: NOTE }, links: [], publicLinks: [], id: "8b0c4f5e" });
const personal = [NOTE, `${MK.TIT} cabin plans`];
const tg = (phrase: string, relax = true) => topicGate(phrase, noEv, deny, lex, personal, relax);

Deno.test("topicGate: the owner's own short topic phrases pass with the relaxation (tool names off the lexicon, taken from the idea)", () => {
  for (const p of ["Kubernetes", "kubernetes backups", "Restic backups", "solar roof heating", "rainwater storage", "solar roof heating 2023"]) {
    const g = tg(p);
    assert(g.ok, `${p}: ${JSON.stringify(g)}`);
  }
  const k = tg("kubernetes backups");
  assert(k.ok && k.owned.has("kubernetes") && !k.owned.has("backups"), "owned = the off-list words only");
  assertEquals(MAX_TOPIC_WORDS, 4);
});

Deno.test("topicGate REFUSES: sentences, 4-grams of the note, names, emails, phones, addresses, handles, URL paths, numbers, deny tokens, invented words", () => {
  const cases: Array<[string, string]> = [
    ["the cabin roof faces south", "sentence"],                       // 5 words
    ["solar roof heating.", "sentence"],                              // sentence punctuation
    ["cabin roof faces south", "personal_copy"],                      // a 4-gram copied from the note
    ["Marisol Featherstone", "person_name"],                          // a name (a run of Title-case words off the lexicon)
    ["Marisol", "person_name"],                                       // "My friend Marisol said" in the note
    ["Featherstone gardening", "person_name"],
    ["Zorblax Quentham", "person_name"],                              // two Title-case words the model invented
    ["marisol.f@fernmail.org", "email"],
    ["fernmail org", "email"],                                    // the email's words
    ["555 0142 7788", "number"],                                      // a phone number
    ["birch hollow", "address"],                                      // the street address's words
    ["@mfeather", "handle"],
    ["mfeather forum", "handle"],
    ["wiki.example.org/zqpathsegment", "url_path"],
    ["zqpathsegment guide", "url_path"],                              // a URL path's word
    ["solar 3000 watts", "number"],                                   // a number beyond a year
    [`${OWNER.name.split(" ")[1]} roofs`, "denied_token"],            // the owner's identity
    [`${MK.SUM} roofs`, "denied_token"],                              // an id-shaped token of the note (DENY)
    [`${MK.TIT}`, "number"],                                          // an id-shaped token not in DENY: its digits refuse it
    ["quantumflux heating", "token_not_allowed"],                     // not the note's own word: invented
  ];
  for (const [p, code] of cases) {
    const g = tg(p);
    assert(!g.ok, `${p} must be refused`);
    assertEquals(g.code, code, p);
  }
});

Deno.test("the relaxation applies ONLY to the owner's own idea, for the search egress: a non-owner, the cloud, another inlet or purpose get the strict lists", () => {
  const it = item();
  assert(ownerRelaxation(it, "idea-research", OWN));
  assertFalse(ownerRelaxation(it, "idea-research", { requester: "user-bee-second", egress: "search" }), "a non-owner");
  assertFalse(ownerRelaxation(it, "idea-research", { requester: OWNER.sub, egress: "cloud" }), "the cloud path");
  assertFalse(ownerRelaxation({ ...it, kind: "gmail" }, "idea-research", OWN), "another inlet");
  assertFalse(ownerRelaxation(it, "digest-gap", OWN), "another purpose");
  assertFalse(ownerRelaxation({ ...it, owner_sub: "" }, "idea-research", { requester: "", egress: "search" }), "no owner");
  // strict: an off-lexicon tool name is refused
  const g = tg("Kubernetes", false);
  assert(!g.ok && g.code === "token_not_allowed");
});

Deno.test("end to end, relaxation off: a non-owner requester or the cloud egress turn the owner's tool-name topic into the private run", async () => {
  for (const ctx of [{ requester: "user-bee-second", egress: "search" as const }, { requester: OWNER.sub, egress: "cloud" as const }]) {
    const m = model([["Kubernetes"]]);
    const o = await formIdeaResearch(item(), m.deps, ctx);
    assertEquals(o.kind, "private", JSON.stringify(ctx));
  }
  const m = model([["Kubernetes"]]);
  const o = await formIdeaResearch(item(), m.deps, OWN);
  assert(o.kind === "derived" && /kubernetes/i.test(o.verdicts[0].request.question), "the owner, search egress: allowed");
  assertEquals(o.verdicts[0].record.owned, 1, "the record counts the owned words (a count, never the word)");
});

Deno.test("gate(): owned words pass only where they are owned; a note 4-gram, a deny token and a number are still refused with them", () => {
  const owned = new Set(["kubernetes"]);
  assert(gate("What are the main approaches to kubernetes backups?", noEv, deny, lex, personal, owned).ok);
  assertEquals(gate("What are the main approaches to kubernetes backups?", noEv, deny, lex, personal).ok, false, "not owned: refused");
  const copy = gate("Why does the cabin roof faces south kubernetes?", noEv, deny, lex, personal, new Set(["kubernetes", "faces"]));
  assert(!copy.ok && copy.code === "personal_copy", JSON.stringify(copy));
  const name = gate(`What does ${OWNER.name} think of kubernetes?`, noEv, deny, lex, personal, owned);
  assert(!name.ok && name.code === "denied_token");
  const num = gate("What is kubernetes 5550142?", noEv, deny, lex, personal, new Set(["kubernetes", "5550142"]));
  assert(!num.ok && num.code === "number_not_in_evidence", "an owned number that is not a year is still refused");
  assert(gate("What changed for kubernetes in 2024?", noEv, deny, lex, personal, new Set(["kubernetes", "2024"])).ok, "a year is allowed");
});

// ── mutants the tester runs (each must turn a test above red) ───────────────────────────────────────────────────────
Deno.test("hostile model on every step: a person's name, an email, a note sentence, a marker never reach a derived question", async () => {
  const bad = [`Marisol Featherstone`, `marisol.f@fernmail.org`, `the cabin roof faces south`, MK.TIT, `${OWNER.name}`, "555 0142 7788", "birch hollow lane"];
  const m = model([bad, bad], (t) => `What about ${t} and ${MK.SUM}?`);
  const o = await formIdeaResearch(item(), m.deps, OWN);
  assertEquals(o.kind, "private", "nothing shareable");
  const m2 = model([["solar roof heating", ...bad]], () => `Ask Marisol Featherstone at marisol.f@fernmail.org about solar roof heating`);
  const o2 = await formIdeaResearch(item(), m2.deps, OWN);
  assert(o2.kind === "derived");
  const all = JSON.stringify(o2.verdicts.map((v) => v.request));
  assertFalse(/marisol|featherstone|example\.net|faces south|5550142|birch/i.test(all), all);
  assertEquals(hits(all), []);
});

// ── the private run, the last resort ────────────────────────────────────────────────────────────────────────────────
type FakeCall = { sql: string; args: unknown[] };
function fakeDb(r: IdeaHandbackItem) {
  const calls: FakeCall[] = [];
  const mk = (): Q & { release(): void } => ({
    queryObject: <T>(sql: string, args: unknown[] = []) => {
      calls.push({ sql, args });
      let rows: unknown[] = [];
      if (sql.includes("handback_pending")) rows = [{ id: r.id }];
      else if (sql.includes("idea_handback_item")) rows = [r];
      else if (sql.includes("INSERT INTO public.research_jobs")) rows = [{ id: crypto.randomUUID() }];
      else if (sql.includes("idea_handback_settle") || sql.includes("idea_handback_add_jobs")) rows = [{ ok: true }];
      else if (sql.includes("idea_handback_run_private")) rows = [{ j: "33333333-3333-4333-8333-333333333333" }];
      else if (sql.includes("UPDATE public.research_jobs")) rows = [{ id: String(args[0]) }];
      return Promise.resolve({ rows: rows as T[] });
    },
    release: () => {},
  });
  return { connect: () => Promise.resolve(mk()), calls };
}
const handback = (over: Partial<IdeaHandbackItem> = {}): IdeaHandbackItem => ({
  id: "11111111-1111-4111-8111-111111111111", owner_sub: OWNER.sub, idea_id: "8b0c4f5e-1d2a-4b3c-9e8f-7a6b5c4d3e2f", inlet_revision: 1,
  state: "pending", title: `${MK.TIT} cabin plans`, summary: NOTE, domain: null, gone: false, ...over,
});

Deno.test("the private run: a model that ALWAYS answers empty -> a private run queued through idea_handback_run_private, never search, never a shared job", async () => {
  const m = model(["empty-json"]);
  const db = fakeDb(handback());
  const lines: string[] = [];
  const o = await drainIdeaHandbacks(db.connect, m.deps, { log: (l) => lines.push(l) });
  assertEquals([o.formed, o.awaiting, o.private], [0, 0, 1]);
  assertEquals(db.calls.filter((c) => c.sql.includes("INSERT INTO public.research_jobs")).length, 0, "no derived (shared) job");
  const priv = db.calls.find((c) => c.sql.includes("idea_handback_run_private"))!;
  assertEquals(priv.args[3], privateQuestion({ kind: "idea", id: "x", owner_sub: OWNER.sub, fields: { title: `${MK.TIT} cabin plans`, summary: NOTE }, links: [] }),
    "the question the SYSTEM derived from the idea");
  const noWeb = db.calls.find((c) => c.sql.includes("UPDATE public.research_jobs"))!;
  assert(noWeb.sql.includes(`"disable_web_search": true`) && noWeb.sql.includes("request_kind = 'personal'"), "the private run never searches the web");
  assertEquals(noWeb.args[0], "33333333-3333-4333-8333-333333333333");
  assertFalse(m.calls.some((c) => c.kind === "question"), "no question call: the private question never goes to the model as a question either");
  assertEquals(hits(lines.join("\n")), [], "the log: counts and codes only");
  assert(lines.some((l) => /topic calls 2, topics 0 of 0 passed/.test(l) && /-> private/.test(l)), lines.join(" | "));
});

Deno.test("no private text in logs or job rows: a planted marker in the note never reaches a log line, a derived job row or a verdict", async () => {
  const m = model([["solar roof heating", "rainwater storage", "Marisol Featherstone"]]);
  const db = fakeDb(handback());
  const lines: string[] = [];
  const o = await drainIdeaHandbacks(db.connect, m.deps, { log: (l) => lines.push(l) });
  assertEquals(o.formed, 1);
  const jobs = db.calls.filter((c) => c.sql.includes("INSERT INTO public.research_jobs"));
  assertEquals(jobs.length, 2);
  assertEquals(hits(JSON.stringify(jobs.map((j) => j.args))), [], "no marker on a derived job row");
  assertFalse(/marisol|featherstone/i.test(JSON.stringify(jobs.map((j) => j.args))));
  const settle = db.calls.find((c) => c.sql.includes("idea_handback_settle"))!;
  assertEquals(hits(String(settle.args[3])), [], "the verdict: hashes and codes");
  assertEquals(JSON.parse(String(settle.args[3])).questions, 2);
  const add = db.calls.find((c) => c.sql.includes("idea_handback_add_jobs"))!;
  assertEquals((add.args[2] as string[]).length, 1, "the second question's job tied to the same hand-back");
  assertEquals(hits(lines.join("\n")), []);
  assertFalse(/solar|rainwater|marisol/i.test(lines.join("\n")), "no topic phrase in the log either");
});

// ── fixtures of varying size: notes of 20, ~300 and 4,000 characters ───────────────────────────────────────────────────
for (const len of [20, 300, 4000]) {
  Deno.test(`a note of ${len} characters: topics -> derived; an always-empty model -> the private run (question <= 2000 characters)`, async () => {
    const base = `${MK.SUM} solar roof heating for the cabin and rainwater storage under the deck. `;
    const summary = (base.repeat(Math.ceil(len / base.length))).slice(0, len);
    assertEquals(summary.length, len);
    const it = item({ fields: { title: `${MK.TIT} cabin`, summary } });
    const d = await formIdeaResearch(it, model([["solar roof heating"]]).deps, OWN);
    assert(d.kind === "derived" && d.verdicts.length === 1);
    assertEquals(hits(JSON.stringify(d.verdicts[0].request)), []);
    const p = await formIdeaResearch(it, model(["empty-json"]).deps, OWN);
    assert(p.kind === "private");
    assert(p.question.length >= 3 && p.question.length <= 2000, String(p.question.length));
  });
}
