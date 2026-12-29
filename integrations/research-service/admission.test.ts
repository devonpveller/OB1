/**
 * The pre-ingestion credibility stage, leads and found_via, held sources and the scoped pass, driven
 * through the REAL runResearch with every seam stubbed (research-workbench P3a, rw-p3a-entail).
 * The DB is a recording stub: every statement and its arguments are logged, so "never a sources
 * row" is checked against what the run actually asked the database to write.
 * Run: deno test --allow-read admission.test.ts
 */
import { assert, assertEquals, assertRejects } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { type Deps, type FetchResult, OWN_REPORT, type QueryClient, runResearch, type SearchHit } from "./harness.ts";
import { credibilityRows, seedSet } from "./fixtures/credibility-seeds.ts";
import { fixtureResolver } from "./fixtures/scholarly-network.ts";
import { CredibilityGateError } from "./credibility.ts";

const ENTITY = "vestibular motion sickness";
const QUERY = "Research on the mechanism of vestibular motion sickness: what do studies show?";
const PAPER = "https://www.frontiersin.org/journals/human-neuroscience/articles/10.3389/fnhum.2021.757735/full";
const NEWS = "https://www.reuters.com/health/vestibular-motion-sickness-2026";
const LEAD = "https://blog.example.com/vestibular-motion-sickness-explained";
const VIA = "https://www.nature.com/articles/s44172-025-00417-2";      // a paper the lead links
const JUNK = "https://shop.example.com/vestibular-motion-sickness-band"; // also linked; never credible

interface Logged { sql: string; args: unknown[] }

function recordingDb(o: {
  held?: Array<{ id: string; url: string | null; title: string; content: string; content_type?: string }>;
  context?: Array<{ id: string; url: string | null; title: string }>;
  tombstoned?: Set<string>;
  registry?: unknown[];
} = {}) {
  const log: Logged[] = [];
  const client: QueryClient = {
    queryObject<T>(sql: string, args: unknown[] = []): Promise<{ rows: T[] }> {
      log.push({ sql: sql.replace(/\s+/g, " ").trim(), args });
      const rows = (r: unknown[]) => Promise.resolve({ rows: r as T[] });
      if (o.registry && /FROM public\.contract_registry_entries/i.test(sql)) return rows(o.registry);
      const cred = credibilityRows(sql);
      if (cred) return rows(cred);
      if (/INSERT INTO public\.sessions/i.test(sql)) return rows([{ id: "00000000-0000-4000-8000-0000000000a1" }]);
      if (/find_or_create_source/i.test(sql)) return rows([{ id: `src:${args[0]}`, was_duplicate: false }]);
      if (/FROM public\.held_sources h/i.test(sql)) return rows((o.held ?? []).map((h) => ({ content_type: "manual", metadata: {}, ...h })));
      if (/FROM public\.refinery_user_sources u/i.test(sql)) return rows(o.context ?? []);
      if (/fold_held_source/i.test(sql)) {
        const id = String(args[0]);
        const h = (o.held ?? []).find((x) => x.id === id);
        if (h?.url && o.tombstoned?.has(h.url)) return Promise.reject(new Error(`tombstoned url refused: tombstone=t1 reason=debunked url=${h.url}`));
        return rows([{ id }]);
      }
      return rows([]);
    },
  };
  return { client, log };
}

const page = (url: string, content: string, links: string[] = []): FetchResult => ({
  page: { url, title: `${ENTITY} - ${new URL(url).hostname}`, content, domain: new URL(url).hostname, links }, outcome: "ok",
});

function deps(o: {
  hits?: SearchHit[];
  verdictFor?: (line: string) => string;
  synthesis?: (sourcesBlock: string) => string;
} = {}) {
  const seen = { fetched: [] as string[], curatorPkgs: [] as Record<string, unknown>[] };
  const d: Deps = {
    embed: () => Promise.resolve(new Array(1024).fill(0)),
    chat: (sys, user) => {
      if (sys.includes("ENTAILMENT JUDGE")) {
        const claim = (user.match(/^CLAIM \(tagged \[[A-Z]+\]\): (.*)$/m) ?? [])[1] ?? "";
        return Promise.resolve(JSON.stringify({ verdict: o.verdictFor ? o.verdictFor(claim) : "supports", rationale: "stub" }));
      }
      if (sys.includes("research planner")) return Promise.resolve(JSON.stringify({ needs: ["What mechanism causes vestibular motion sickness?"] }));
      if (sys.includes("web-search queries")) return Promise.resolve(JSON.stringify({ entity: ENTITY, queries: ["mechanism studies"] }));
      if (sys.includes("already covered by KNOWN CLAIMS")) return Promise.resolve(JSON.stringify({ gaps: [0] }));
      if (sys.includes("GATHERED SOURCES")) return Promise.resolve(JSON.stringify({ open: [] }));
      if (sys.includes("research strategist")) return Promise.resolve(JSON.stringify({ queries: [] }));
      if (sys.includes("You screen a fetched web page")) return Promise.resolve("RELEVANT");
      if (sys.includes("You screen fetched web content")) return Promise.resolve("CLEAN");
      if (sys.includes("grounded synthesizer")) {
        const block = user.slice(user.indexOf("SOURCES:"));
        return Promise.resolve(o.synthesis ? o.synthesis(block) : defaultSynthesis(block));
      }
      return Promise.resolve("{}");
    },
    searchWeb: () => Promise.resolve(o.hits ?? [
      { url: LEAD, title: `${ENTITY} explained simply`, snippet: `${ENTITY} blog` },
      { url: PAPER, title: `${ENTITY}: an EEG study`, snippet: `${ENTITY} EEG` },
      { url: NEWS, title: `${ENTITY} is common, say doctors`, snippet: `${ENTITY} news` },
    ]),
    fetchPage: (url) => {
      seen.fetched.push(url);
      if (url === LEAD) return Promise.resolve(page(LEAD, `By Some Blogger. ${ENTITY} is about the inner ear. `.repeat(20), [VIA, JUNK]));
      if (url === VIA) return Promise.resolve(page(VIA, `Galvanic vestibular stimulation changed ${ENTITY} by 26% in 10 participants. `.repeat(20)));
      if (url === PAPER) return Promise.resolve(page(PAPER, `Visually induced ${ENTITY} follows a visual-vestibular mismatch. `.repeat(20)));
      if (url === NEWS) return Promise.resolve(page(NEWS, `Doctors say ${ENTITY} is common among travellers. `.repeat(20)));
      return Promise.resolve(page(url, `${ENTITY} misc `.repeat(40)));
    },
    delegateToCurator: (pkg) => {
      seen.curatorPkgs.push(pkg);
      const sources = pkg.sources as Array<{ url: string }>;
      return Promise.resolve({ thread_id: null, persist: { source_ids: sources.map((s) => `src:${s.url}`) }, claims: {} });
    },
    scholarly: fixtureResolver(),
  };
  return { d, seen };
}

/** The synthesizer cites each pool page by the [Source N] the prompt gave it. */
function defaultSynthesis(block: string): string {
  const n = (host: string) => {
    const m = block.match(new RegExp(`\\[Source (\\d+)\\][^\\n]*\\(${host.replace(/\./g, "\\.")}\\)`));
    return m ? Number(m[1]) : 0;
  };
  const lines: string[] = [];
  if (n("www.frontiersin.org")) lines.push(`[SOURCED] Visually induced ${ENTITY} follows a visual-vestibular mismatch. [Source ${n("www.frontiersin.org")}]`);
  if (n("www.nature.com")) lines.push(`[SOURCED] Galvanic vestibular stimulation changed ${ENTITY} by 26% in 10 participants. [Source ${n("www.nature.com")}]`);
  if (n("www.reuters.com")) lines.push(`[SOURCED] Doctors say ${ENTITY} is common among travellers. [Source ${n("www.reuters.com")}]`);
  if (n("held.example.gov")) lines.push(`[SOURCED] The held report says ${ENTITY} is vestibular. [Source ${n("held.example.gov")}${n("www.frontiersin.org") ? `, ${n("www.frontiersin.org")}` : ""}]`);
  if (n("held-blog.example.com")) lines.push(`[SOURCED] A held blog says ${ENTITY} is vestibular. [Source ${n("held-blog.example.com")}]`);
  if (n("held-erased.example.edu")) lines.push(`[SOURCED] An erased page says ${ENTITY} is vestibular. [Source ${n("held-erased.example.edu")}]`);
  return lines.join("\n");
}

const sourceRowsFor = (log: Logged[]) => log.filter((l) => /find_or_create_source/i.test(l.sql)).map((l) => String(l.args[0]));
const stamps = (log: Logged[]) => log.filter((l) => /^UPDATE public\.sources SET metadata/i.test(l.sql))
  .map((l) => ({ id: String(l.args[0]), meta: JSON.parse(String(l.args[1])) }));
const trailRows = (log: Logged[]) => log.filter((l) => /INSERT INTO public\.research_admission_trail/i.test(l.sql))
  .map((l) => ({ id: String(l.args[0]), url: String(l.args[3]), kind: String(l.args[4]), found_via: l.args[13], path: JSON.parse(String(l.args[14])), source_id: l.args[15] }));

Deno.test("a below-floor hit is never written to sources; the credible source it links carries found_via; the trail shows the path", async () => {
  const db = recordingDb();
  const { d, seen } = deps();
  const r = await runResearch(d, db.client, QUERY, { origin: "owui", jobId: "00000000-0000-4000-8000-00000000j001" });
  assertEquals(r.metrics.admission?.claim_kind, "general_theory");
  // the lead was fetched only to read its links ...
  assert(seen.fetched.includes(LEAD), "the lead's links were never read");
  // ... and never became a sources row, a curator source, or a stamped source
  assert(!sourceRowsFor(db.log).includes(LEAD), "a below-floor page was staged into sources");
  for (const p of seen.curatorPkgs) assert(!(p.sources as Array<{ url: string }>).some((s) => s.url === LEAD), "a lead reached the curator");
  assert(!stamps(db.log).some((s) => s.id === `src:${LEAD}`), "a lead got a credibility stamp");
  assert(!sourceRowsFor(db.log).includes(JUNK), "a below-floor link was staged");
  // the credible paper it links was admitted on its own score, and carries found_via
  assert(sourceRowsFor(db.log).includes(VIA), "the credible linked source was not admitted");
  const leadTrail = r.admissionTrail.find((t) => t.url === LEAD)!;
  assertEquals(leadTrail.kind, "lead_path");
  assert(leadTrail.total! < leadTrail.floor!, "the lead was below its floor");
  const via = stamps(db.log).find((s) => s.id === `src:${VIA}`)!;
  assertEquals(via.meta.found_via, leadTrail.id);
  assertEquals(via.meta.credibility.admission.path, "found_via");
  // the trail persisted the path lead -> target -> credible source, and the lead has no source id
  const persisted = trailRows(db.log).find((t) => t.url === LEAD)!;
  assertEquals(persisted.kind, "lead_path");
  assertEquals(persisted.source_id, null);
  assert(persisted.path.some((p: { url: string; role: string }) => p.url === VIA && p.role === "credible source"), JSON.stringify(persisted.path));
  const viaTrail = trailRows(db.log).find((t) => t.url === VIA)!;
  assertEquals(viaTrail.found_via, leadTrail.id);
  assertEquals(viaTrail.source_id, `src:${VIA}`);
});

Deno.test("a lead whose links reach nothing credible leaves only a trail entry", async () => {
  const db = recordingDb();
  const { d } = deps({
    hits: [{ url: LEAD, title: `${ENTITY} explained simply`, snippet: ENTITY },
      { url: NEWS, title: `${ENTITY} is common, say doctors`, snippet: ENTITY }],
  });
  const fetchPage = d.fetchPage;
  d.fetchPage = (url) => url === LEAD
    ? Promise.resolve(page(LEAD, `${ENTITY} blog text `.repeat(40), [JUNK]))
    : fetchPage(url);
  const r = await runResearch(d, db.client, QUERY, { origin: "owui" });
  const lead = r.admissionTrail.find((t) => t.url === LEAD)!;
  assertEquals(lead.kind, "lead_dropped");
  assert(!sourceRowsFor(db.log).includes(LEAD) && !sourceRowsFor(db.log).includes(JUNK));
  assert(stamps(db.log).every((s) => !s.meta.found_via), "found_via set with no credible path");
  assertEquals(trailRows(db.log).find((t) => t.url === LEAD)?.kind, "lead_dropped");
});

Deno.test("a credible source reached through a lead gets NO found_via when its line is only partial", async () => {
  const db = recordingDb();
  const { d } = deps({ verdictFor: (l) => (l.includes("26%") ? "partial" : "supports") });
  const r = await runResearch(d, db.client, QUERY, { origin: "owui" });
  const via = stamps(db.log).find((s) => s.id === `src:${VIA}`);
  assert(via, "the credible source is still a source (it cleared its own floor)");
  assertEquals(via.meta.found_via, undefined);
  assertEquals(r.admissionTrail.find((t) => t.url === LEAD)!.kind, "lead_dropped");
});

Deno.test("every admitted source records its family and the signals of THAT family", async () => {
  const db = recordingDb();
  const { d } = deps();
  await runResearch(d, db.client, QUERY, { origin: "owui" });
  const byId = new Map(stamps(db.log).map((s) => [s.id, s.meta]));
  const paper = byId.get(`src:${PAPER}`)!;
  assertEquals(paper.credibility.family, "scholarly");
  assertEquals(Object.keys(paper.credibility.signals).sort(), ["age_years", "author_works_count", "cited_by"]);
  assertEquals(paper.scholarly.state, "resolved");
  assertEquals(paper.scholarly.cited_by, 21);
  const news = byId.get(`src:${NEWS}`)!;
  assertEquals(news.credibility.family, "general");
  assertEquals(Object.keys(news.credibility.signals).sort(),
    ["author_identity", "domain_class", "entailment_agreement", "link_structure", "primary"]);
  assertEquals(news.credibility.signals.domain_class, "news");
  assertEquals(news.credibility.signals.entailment_agreement.supports, 1);
  assert(news.credibility.model_version.startsWith("d15 weights v1 paper p1"));
});

Deno.test("research_jobs.metrics carries the entailment counts and the report credibility roll-up", async () => {
  const db = recordingDb();
  const { d } = deps({ verdictFor: (l) => (l.includes("travellers") ? "unsupported" : "supports") });
  const r = await runResearch(d, db.client, QUERY, { origin: "owui" });
  assertEquals(r.metrics.entailment?.lines, 3);
  assertEquals(r.metrics.entailment?.demoted, 1);
  assertEquals(r.metrics.credibility?.model_version, "d15 weights v1 paper p1");
  assert(typeof r.metrics.credibility?.value === "number");
  assert(r.prose.includes("entailment: 1 of 3 cited line(s) demoted"), r.prose.slice(-400));
  assertEquals(r.verdicts.length, 3);
});

Deno.test("a claim kind with no weight row stops the run before anything is fetched, naming the kind", async () => {
  const rows = [...seedSet().rows,
    { registry: "claim_kinds", key: "folklore", version: 1, definition: { order: 0, cues: ["\\bmechanism\\b"] } }];
  const db = recordingDb({ registry: rows });
  const { d, seen } = deps();
  const e = await assertRejects(() => runResearch(d, db.client, QUERY, { origin: "owui" }), CredibilityGateError);
  assert(e.message.includes("'folklore'"), e.message);
  assertEquals(seen.fetched.length, 0);
});

// ── held sources: one person's own, whatever they score (rw-imports-any-place; operator 2026-12-28: "only me imports are only me") ──
// Until then a held source that cleared its floor on a supported line was moved into `sources` (fold_held_source), and one whose URL was
// tombstoned was sent, with its text, to the workbench's admission gate. Neither happens any more.
const OWN = "zqownwords";   // words only the held sources hold
const HELD_OK = { id: "11111111-1111-4111-8111-111111111111", url: "https://held.example.gov/report", title: `held report ${OWN}`, content: `${ENTITY} report ${OWN} `.repeat(40) };
const HELD_LOW = { id: "22222222-2222-4222-8222-222222222222", url: "https://held-blog.example.com/post", title: `held blog ${OWN}`, content: `${ENTITY} blog ${OWN} `.repeat(40) };
const HELD_ERASED = { id: "33333333-3333-4333-8333-333333333333", url: "https://held-erased.example.edu/page", title: `erased ${OWN}`, content: `${ENTITY} erased ${OWN} `.repeat(40) };
const HELD_FILE = { id: "66666666-6666-4666-8666-666666666666", url: null, title: `a file ${OWN}`, content: `${ENTITY} file ${OWN} `.repeat(40) };
const CONTEXT = { id: "44444444-4444-4444-8444-444444444444", url: PAPER, title: "the refinery's curated paper" };
const ALL_HELD = [HELD_OK, HELD_LOW, HELD_ERASED, HELD_FILE];
const REFINERY = "55555555-5555-4555-8555-555555555555", JOB = "00000000-0000-4000-8000-00000000j002";
/** The words, links and ids of the held sources in a text. */
const ownIn = (x: unknown) => { const t = JSON.stringify(x); return [OWN, "held.example.gov", "held-blog.example.com", "held-erased.example.edu", ...ALL_HELD.map((h) => h.id)].filter((w) => t.includes(w)); };
const block = (b: string, host: string) => Number((b.match(new RegExp(`\\[Source (\\d+)\\][^\\n]*\\(${host.replace(/\./g, "\\.")}\\)`)) ?? [])[1] ?? 0);

Deno.test("a held source stays held whatever it scores; the run still reads, scores and cites it, and says why it stays", async () => {
  const db = recordingDb({ held: ALL_HELD, context: [CONTEXT], tombstoned: new Set([HELD_ERASED.url]) });
  const { d } = deps();
  const r = await runResearch(d, db.client, QUERY, { origin: "owui", refineryId: REFINERY, jobId: JOB });
  const row = (id: string) => r.fold!.held.find((h) => h.id === id)!;
  assertEquals(r.fold!.held.map((h) => h.outcome), ["held_kept", "held_kept", "held_kept", "held_kept"]);
  assertEquals(r.metrics.admission?.held_kept, 4);
  // read and scored: two clear the floor and support a line (the base moved the one and sent the other to the gate), one is below it
  for (const h of [HELD_OK, HELD_ERASED]) {
    assert(row(h.id).supports > 0 && row(h.id).total >= row(h.id).floor, "precondition: it clears its floor and supports a line");
    assertEquals(row(h.id).reason, `clears its floor (${row(h.id).floor}) and supports 1 line(s); it stays private to its owner`);
  }
  assert(row(HELD_LOW.id).supports > 0 && row(HELD_LOW.id).total < row(HELD_LOW.id).floor);
  assert(row(HELD_LOW.id).reason.startsWith("below the general_theory floor") && row(HELD_LOW.id).reason.endsWith("; it stays private to its owner"));
  // cited: the owner's report names it
  assertEquals([HELD_OK, HELD_LOW, HELD_ERASED].filter((h) => !r.citedSources.some((c) => c.url === h.url)), []);
  // its entries are on the owner's result, with no source id
  assertEquals(r.admissionTrail.filter((t) => t.kind === "held_kept").map((t) => t.source_url), [null, null, null, null]);
  // the scoped pass reports to the owner and moves no score
  assertEquals(r.fold!.scoped.find((x) => x.held_id === HELD_OK.id && x.context_id === CONTEXT.id)!.relation, "support each other");
});

Deno.test("nothing of a held source is written to the database, sent out as an event, or handed to the curator as knowledge", async () => {
  const db = recordingDb({ held: ALL_HELD, context: [CONTEXT], tombstoned: new Set([HELD_ERASED.url]) });
  const { d, seen } = deps();
  const events: unknown[] = [];
  await runResearch(d, db.client, QUERY, { origin: "owui", refineryId: REFINERY, jobId: JOB, onEvent: (e) => { events.push(e); return Promise.resolve(); } });
  assert(!db.log.some((l) => /fold_held_source/.test(l.sql)), "the database function was called");
  const writes = db.log.filter((l) => /\b(INSERT|UPDATE|DELETE)\b|SELECT[^;]*find_or_create|contract_record/i.test(l.sql));
  assert(writes.length > 5, "the run wrote its own records");
  for (const w of writes) assertEquals(ownIn(w.args), [], w.sql.slice(0, 120));
  assert(events.length >= 3);
  assertEquals(ownIn(events), []);
  // the package: the prose is the report, private to its owner by the job; everything else is knowledge
  assertEquals(seen.curatorPkgs.length, 1);
  const { prose: _prose, ...knowledge } = seen.curatorPkgs[0];
  assertEquals(ownIn(knowledge), []);
  assertEquals((knowledge.sources as { url: string }[]).map((x) => x.url).sort(), [PAPER, NEWS, VIA].sort());
  assertEquals(seen.curatorPkgs[0].job_id, JOB, "the job is named: the database's rule makes its report private");
});

Deno.test("what a run records of a shared source is the same whatever the held source beside it says", async () => {
  // a line that cites the paper, the press and the held source together: its words and its verdict come from private text
  const run = async (held: typeof ALL_HELD) => {
    const db = recordingDb({ held });
    const { d } = deps({
      synthesis: (b) => [
        `[SOURCED] Visually induced ${ENTITY} follows a visual-vestibular mismatch. [Source ${block(b, "www.frontiersin.org")}]`,
        `[SOURCED] Doctors say ${ENTITY} is common among travellers. [Source ${block(b, "www.reuters.com")}]`,
        ...(held.length ? [`[SOURCED] The paper, the press and ${OWN} agree on ${ENTITY}. [Source ${block(b, "www.frontiersin.org")}, ${block(b, "www.reuters.com")}, ${block(b, "held.example.gov")}]`] : []),
      ].join("\n"),
    });
    const fetchPage = d.fetchPage;   // the press links the paper: the pair corroborates on a line that cites both
    d.fetchPage = async (u) => { const f = await fetchPage(u); return u === NEWS ? { ...f, page: { ...f.page!, links: [PAPER] } } : f; };
    await runResearch(d, db.client, QUERY, { origin: "owui", refineryId: REFINERY, jobId: JOB });
    return { stamps: stamps(db.log).map((x) => ({ id: x.id, c: { ...x.meta.credibility, admission: null } })),
      corr: db.log.filter((l) => /INSERT INTO public\.source_corroborations/.test(l.sql)).length };
  };
  const without = await run([]), beside = await run([HELD_OK]);
  assert(without.stamps.length >= 2);
  assertEquals(beside, without);
  assertEquals(beside.corr, 0);
});

Deno.test("a report that rests on held sources alone is still filed, as its owner's, with no private word outside the report itself", async () => {
  const run = async (jobId?: string) => {
    const db = recordingDb({ held: [HELD_OK] });
    const { d, seen } = deps({ synthesis: (b) => `[SOURCED] The held report says ${ENTITY} is ${OWN}. [Source ${block(b, "held.example.gov")}]` });
    const r = await runResearch(d, db.client, QUERY, { origin: "owui", refineryId: REFINERY, ...(jobId ? { jobId } : {}) });
    return { r, seen };
  };
  const { r, seen } = await run(JOB);
  assert(r.synthesis.includes(OWN) && r.citedSources.some((c) => c.url === HELD_OK.url), "the owner's result has it");
  assertEquals(seen.curatorPkgs.length, 1);
  const { prose: _p, ...rest } = seen.curatorPkgs[0];
  assertEquals([rest.claim, rest.synthesis, rest.sources, rest.job_id], [OWN_REPORT, "", [], JOB]);
  assertEquals(ownIn(rest), []);
  // without a job nothing would tell the database whose report it is: nothing is handed over
  assertEquals((await run()).seen.curatorPkgs.length, 0);
});

Deno.test("no code of the service calls the database's fold or sends a held text to the admission gate", async () => {
  for await (const f of Deno.readDir(new URL(".", import.meta.url))) {
    if (!f.name.endsWith(".ts") || f.name.endsWith(".test.ts")) continue;
    const src = await Deno.readTextFile(new URL(f.name, import.meta.url));
    assert(!/fold_held_source|foldHeld|contract\/admission|INSERT INTO public\.held|UPDATE public\.held/.test(src), f.name);
  }
});
