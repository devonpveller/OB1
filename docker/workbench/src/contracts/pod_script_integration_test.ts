// deno test src/contracts/pod_script_integration_test.ts - rwr-pod-script-api over a REAL workbench and database, as TWO users
// (A owns the planted material and the episodes, B is the other account). SKIPPED unless PSA_TEST_BASE and CONTRACT_TEST_DB_HOST are
// set; contract-test/run-pod-script-tests.ps1 runs it in its disposable lab (the real initdb chain, fixtures.sql, the :wt workbench
// logged in as ob_workbench with WORKSPACE_IDENTITY_HEADER=X-Test-Sub, the archive directory mounted READ-ONLY into the workbench at
// /mounts/podcast-archive and read-write into this test at PSA_ARCHIVE_DIR). Never point it at a live stack.
//
// P1..P11 name the cases of test-plans/rwr-pod-script-api.md. A and B are fresh lab subjects per run.
// Environment: PSA_TEST_BASE, PSA_TEST_KEY, PSA_TEST_SUB_HEADER (default X-Test-Sub), PSA_ARCHIVE_DIR, PSA_TEST_MARKER_OUT (a file the
// run writes its planted markers to, so the runner can search the lab's logs for them), CONTRACT_TEST_DB_HOST/_PORT/_USER/_PASSWORD.
import { assert, assertEquals, assertNotEquals } from "jsr:@std/assert@1";
import { Pool } from "postgres";

const BASE = (Deno.env.get("PSA_TEST_BASE") ?? "").replace(/\/+$/, "");
const KEY = Deno.env.get("PSA_TEST_KEY") ?? "";
const HOST = Deno.env.get("CONTRACT_TEST_DB_HOST");
const SUB_HEADER = Deno.env.get("PSA_TEST_SUB_HEADER") ?? "X-Test-Sub";
const ARCHIVE = (Deno.env.get("PSA_ARCHIVE_DIR") ?? "").replace(/\/+$/, "");
const MARKER_OUT = Deno.env.get("PSA_TEST_MARKER_OUT") ?? "";
const ignore = !BASE || !HOST || !ARCHIVE;
const pool = !ignore
  ? new Pool({
    hostname: HOST!, port: Number(Deno.env.get("CONTRACT_TEST_DB_PORT") ?? 5432), database: "openbrain",
    user: Deno.env.get("CONTRACT_TEST_DB_USER") ?? "postgres", password: Deno.env.get("CONTRACT_TEST_DB_PASSWORD") ?? "",
  }, 3, true)
  : null;
const t = (name: string, fn: () => Promise<void>) => Deno.test({ name, ignore, fn, sanitizeOps: false, sanitizeResources: false });

// deno-lint-ignore no-explicit-any
async function sql<T = Record<string, any>>(text: string, args: unknown[] = []): Promise<T[]> {
  const c = await pool!.connect();
  try {
    return (await c.queryObject<T>(text, args)).rows;
  } finally {
    c.release();
  }
}

const rnd = () => crypto.randomUUID().replace(/-/g, "").slice(0, 12);
const RUN = rnd();
const A = `lab-psa-a-${RUN}`;
const B = `lab-psa-b-${RUN}`;
// planted markers: A's private material, one per kind (and B's own idea). None may reach the other user, a shared table or a log.
const M = {
  idea: `PsaIdeaSecret${rnd()}`, run: `PsaRunSecret${rnd()}`, report: `PsaReportSecret${rnd()}`, doc: `PsaDocSecret${rnd()}`,
  claim: `PsaClaimSecret${rnd()}`, title: `PsaTitleSecret${rnd()}`, bidea: `PsaBIdeaSecret${rnd()}`,
};
const TOPIC_TITLE = `PsaTopicShared${rnd()}`; // a topic is shared knowledge: anyone may see it named

// deno-lint-ignore no-explicit-any
interface Res { status: number; json: any; text: string; type: string }
async function call(method: string, path: string, body: unknown, sub: string | null, prefix = "/workbench/contract"): Promise<Res> {
  const headers: Record<string, string> = { "x-brain-key": KEY };
  if (sub) headers[SUB_HEADER] = sub;
  if (body !== undefined) headers["content-type"] = "application/json";
  const r = await fetch(`${BASE}${prefix}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch { /* not json */ }
  return { status: r.status, json, text, type: r.headers.get("content-type") ?? "" };
}
const asA = (m: string, p: string, b?: unknown) => call(m, p, b, A);
const asB = (m: string, p: string, b?: unknown) => call(m, p, b, B);
const noMarkers = (label: string, text: string, which: (keyof typeof M)[] = Object.keys(M) as (keyof typeof M)[]) => {
  for (const k of which) assert(!text.includes(M[k]), `${label}: carries the ${k} marker`);
};
const GENERIC = [{ readable: false, type: null, id: null, label: "Something you can't open" }];

const W: Record<string, string> = {};
let setupOnce: Promise<void> | undefined;
const setup = () => (setupOnce ??= doSetup());

const SECS = [2, 3, 4, 5, 6, 7];
async function writeArchive(dir: string, opts: { segments?: unknown[]; render?: unknown; transcript?: unknown } = {}) {
  const path = `${ARCHIVE}/renders/${dir}`;
  await Deno.mkdir(path, { recursive: true });
  const turns = SECS.map((_, i) => ({ presenterId: i % 2 ? "p-b" : "p-a", text: `Spoken line ${i} of ${dir}` }));
  await Deno.writeTextFile(`${path}/transcript.json`, JSON.stringify(opts.transcript ?? { title: `Episode ${dir}`, turns, ...(opts.segments ? { segments: opts.segments } : {}) }));
  const render = opts.render === undefined
    ? { team: { id: "t" }, turns: SECS.map((s, i) => ({ index: i, presenterId: i % 2 ? "p-b" : "p-a", presenter: i % 2 ? "Blair" : "Alex", seconds: s })) }
    : opts.render;
  if (render !== null) await Deno.writeTextFile(`${path}/render.json`, typeof render === "string" ? render : JSON.stringify(render));
  await Deno.writeTextFile(`${path}/sidecar.json`, JSON.stringify({ schema: "podcast-archive-sidecar/1", audio: { file: "audio.mp3", format: "mp3" } }));
  await Deno.writeFile(`${path}/audio.mp3`, new TextEncoder().encode("ID3lab-audio"));
  return `/mounts/podcast-archive/renders/${dir}`;
}

async function episodeFor(owner: string, key: string, requestId: string | null, dir: string, shared = false, segments?: unknown[]) {
  const archive = await writeArchive(`${key}-${RUN}`, { segments });
  const id = crypto.randomUUID();
  await sql(`INSERT INTO public.podcast_episodes (id, owner_sub, shared, title, team_id, audio_format, seconds, archive_dir, request_id)
             VALUES ($1, $2, $3, $4, NULL, 'mp3', 27, $5, $6)`, [id, owner, shared, `Episode ${key} ${RUN}`, archive, requestId]);
  void dir;
  return id;
}
const share = (id: string, shared = true) => sql(`UPDATE public.podcast_episodes SET shared = $2 WHERE id = $1`, [id, shared]);

async function doSetup() {
  if (MARKER_OUT) await Deno.writeTextFile(MARKER_OUT, Object.values(M).join("\n") + "\n");
  for (const [who, sub] of [["a", A], ["b", B]] as const) {
    await sql(`INSERT INTO public.podcast_voice_links (id, owner_sub, route, voice) VALUES ($1, $2, 'local-tts', 'bm_george')`, [`psa-v-${who}-${RUN}`, sub]);
    await sql(`INSERT INTO public.podcast_presenters (id, owner_sub, name, voice_link_id) VALUES ($1, $2, $3, $4), ($5, $2, $6, $4)`,
      [`psa-p1-${who}-${RUN}`, sub, `Alex ${who}`, `psa-v-${who}-${RUN}`, `psa-p2-${who}-${RUN}`, `Blair ${who}`]);
    await sql(`INSERT INTO public.podcast_teams (id, owner_sub, name) VALUES ($1, $2, $3)`, [`psa-t-${who}-${RUN}`, sub, `team ${who} ${RUN}`]);
    await sql(`INSERT INTO public.podcast_team_members (team_id, position, presenter_id) VALUES ($1, 0, $2), ($1, 1, $3)`,
      [`psa-t-${who}-${RUN}`, `psa-p1-${who}-${RUN}`, `psa-p2-${who}-${RUN}`]);
    W[`team${who}`] = `psa-t-${who}-${RUN}`;
  }
  W.idea = crypto.randomUUID();
  await sql(`INSERT INTO public.ideas (id, title, summary, owner_sub) VALUES ($1, $2, $3, $4)`, [W.idea, `Idea ${M.title}`, `The idea text ${M.idea}`, A]);
  W.bidea = crypto.randomUUID();
  await sql(`INSERT INTO public.ideas (id, title, summary, owner_sub) VALUES ($1, $2, $3, $4)`, [W.bidea, `BIdea ${M.bidea}`, `B's idea text ${M.bidea}`, B]);
  W.run = crypto.randomUUID();
  await sql(`INSERT INTO public.research_jobs (id, status, origin, query, result, caller, started_at, finished_at) VALUES ($1, 'done', 'workspace', $2, $3::jsonb, 'workbench', now(), now())`,
    [W.run, `question ${M.run}`, JSON.stringify({ claims: [{ text: `claim ${M.claim}` }], cited_sources: [], gaps: [] })]);
  await sql(`INSERT INTO public.research_prompts (job_id, owner_sub, actor_sub, prompt) VALUES ($1, $2, $2, $3)`, [W.run, A, `question ${M.run}`]);
  W.report = crypto.randomUUID();
  await sql(`INSERT INTO public.research_private_reports (id, research_key, owner_sub, idea_id, title, content) VALUES ($1, $2, $3, $4, $5, $6)`,
    [W.report, `psa-${RUN}`, A, W.idea, `Report ${M.title}`, `The report text ${M.report}`]);
  const d = await call("POST", "", { title: `Doc ${RUN}`, body: `# Doc ${M.doc}\n\nThe document text ${M.doc}` }, A, "/workbench/documents");
  assertEquals(d.status, 201, d.text);
  W.doc = d.json.path;
  W.topic = `content/tool/psa-topic-${RUN}`;
  await sql(`INSERT INTO public.wiki_pages (slug, page_class, entity_type, title, body) VALUES ($1, 'entity', 'tool', $2, $3)`, [W.topic, TOPIC_TITLE, `A topic page ${RUN}`]);
  const froms: Record<string, { kind: string; id: string }> = {
    idea: { kind: "idea", id: W.idea }, run: { kind: "run", id: W.run }, report: { kind: "report", id: W.report },
    document: { kind: "document", id: W.doc }, topic: { kind: "topic", id: W.topic },
  };
  for (const [kind, from] of Object.entries(froms)) {
    const r = await asA("POST", "/podcasts/requests", { team_id: W.teama, title: `Episode ${kind} ${RUN}`, from });
    assertEquals(r.status, 202, `${kind}: ${r.text}`);
    W[`req-${kind}`] = r.json.id;
    // the segmented run episode: one segment per thing it is drawn from; the others have the one whole-episode segment
    const segments = kind === "run"
      ? [{ title: "The question", start_turn: 0, drawn_from: [{ type: "run", id: W.run }] }, { title: "What it found", start_turn: 3, drawn_from: [{ type: "claim", id: `${W.run}#0` }] }]
      : undefined;
    W[`ep-${kind}`] = await episodeFor(A, kind, r.json.id, kind, false, segments);
  }
  // B's own episode, made from B's own idea (a second user, the other way round)
  const rb = await asB("POST", "/podcasts/requests", { team_id: W.teamb, title: `B episode ${RUN}`, from: { kind: "idea", id: W.bidea } });
  assertEquals(rb.status, 202, rb.text);
  W["ep-b"] = await episodeFor(B, "b", rb.json.id, "b", false);
  // an episode with an untimed script, one whose render.json is garbage, one with no script file at all
  W["ep-untimed"] = crypto.randomUUID();
  const untimed = await writeArchive(`untimed-${RUN}`, { render: null });
  await sql(`INSERT INTO public.podcast_episodes (id, owner_sub, shared, title, audio_format, archive_dir, request_id) VALUES ($1, $2, false, 'untimed', 'mp3', $3, $4)`,
    [W["ep-untimed"], A, untimed, W["req-topic"]]);
  W["ep-garbage"] = crypto.randomUUID();
  const garbage = await writeArchive(`garbage-${RUN}`, { render: "{not json" });
  await sql(`INSERT INTO public.podcast_episodes (id, owner_sub, shared, title, audio_format, archive_dir, request_id) VALUES ($1, $2, false, 'garbage', 'mp3', $3, $4)`,
    [W["ep-garbage"], A, garbage, W["req-topic"]]);
  W.ready = "1";
}

const itemsOf = async (kind: string) =>
  (await sql<{ items: { type: string; id: string }[] }>(`SELECT input->'source'->'items' AS items FROM public.podcast_render_requests WHERE id = $1`, [W[`req-${kind}`]]))[0].items;
const KINDS = ["idea", "run", "report", "document", "topic"];
const ALL_EPS = () => KINDS.map((k) => W[`ep-${k}`]);
const missing = () => crypto.randomUUID();

t("P1: the owner reads the script of each of their episodes and sees EVERY drawn-from link, named (for their own things)", async () => {
  await setup();
  for (const kind of KINDS) {
    const r = await asA("GET", `/podcasts/${W[`ep-${kind}`]}/script`);
    assertEquals(r.status, 200, `${kind}: ${r.text}`);
    assertEquals(r.json.episode_id, W[`ep-${kind}`]);
    assertEquals(r.json.lines.length, 6);
    const recorded = await itemsOf(kind);
    assert(recorded.length >= 1);
    const names = r.json.segments.flatMap((s: { drawn_from: unknown[] }) => s.drawn_from);
    if (kind === "run") continue; // its segments name only some of the items: checked below
    assertEquals(names.length, recorded.length, `${kind}: one link per recorded item`);
    assert(names.every((n: { readable: boolean }) => n.readable === true), `${kind}: the owner can read every link`);
    for (const it of recorded) assert(names.some((n: { type: string; id: string }) => n.type === it.type && n.id === it.id), `${kind}: ${it.type} ${it.id}`);
  }
  const idea = (await asA("GET", `/podcasts/${W["ep-idea"]}/script`)).text;
  assert(idea.includes(M.title), "the owner sees their idea's title");
  const run = await asA("GET", `/podcasts/${W["ep-run"]}/script`);
  assertEquals(run.json.segments.length, 2);
  assertEquals(run.json.segments[0].drawn_from.map((x: { type: string }) => x.type), ["run"]);
  assertEquals(run.json.segments[1].drawn_from.map((x: { type: string; id: string }) => `${x.type}:${x.id}`), [`claim:${W.run}#0`]);
  assert(run.json.segments[1].drawn_from[0].label.includes(M.claim), "the owner sees the claim's own text as its name");
  const topic = await asA("GET", `/podcasts/${W["ep-topic"]}/script`);
  assertEquals(topic.json.segments[0].drawn_from.map((x: { label: string }) => x.label), [TOPIC_TITLE]);
});

t("P2: B gets 404 for each of A's UNSHARED episodes, with the same status, body and content type as an episode that does not exist", async () => {
  await setup();
  const none = await asB("GET", `/podcasts/${missing()}/script`);
  assertEquals(none.status, 404);
  for (const id of [...ALL_EPS(), W["ep-untimed"], W["ep-garbage"], W["ep-idea"].toUpperCase()]) {
    const r = await asB("GET", `/podcasts/${id}/script`);
    assertEquals(r.status, 404, id);
    assertEquals(r.text, none.text, `${id}: the same body as a missing episode`);
    assertEquals(r.type, none.type);
    noMarkers("refusal", r.text);
  }
  for (const odd of ["not-a-uuid", "..%2F..%2Fetc%2Fpasswd", `${W["ep-idea"]}%00`, `${W["ep-idea"]}/../${W["ep-idea"]}`]) {
    const r = await asB("GET", `/podcasts/${odd}/script`);
    assert(r.status === 404 || r.status === 400, `${odd}: ${r.status}`);
    if (r.status === 404 && !odd.includes("/")) assertEquals(r.text, none.text, odd);
  }
  // no identity at all (the key alone, no subject) is not a listener of anything either
  const anon = await call("GET", `/podcasts/${W["ep-idea"]}/script`, undefined, null);
  assert(anon.status === 404 || anon.status === 401 || anon.status === 403, `no subject: ${anon.status}`);
});

t("P3: once A shares, B reads the lines, and every drawn-from thing of A's private material is ONE generic line: no title, id, kind or count", async () => {
  await setup();
  for (const kind of ["idea", "run", "report", "document"]) await share(W[`ep-${kind}`]);
  const generics: string[] = [];
  for (const kind of ["idea", "run", "report", "document"]) {
    const r = await asB("GET", `/podcasts/${W[`ep-${kind}`]}/script`);
    assertEquals(r.status, 200, `${kind}: ${r.text}`);
    assertEquals(r.json.lines.length, 6, "B reads what the audio says");
    for (const s of r.json.segments) assertEquals(s.drawn_from, GENERIC, `${kind}: segment ${s.index}`);
    noMarkers(`B's ${kind} script`, r.text);
    assert(!r.text.includes(W.idea) && !r.text.includes(W.run) && !r.text.includes(W.report) && !r.text.includes(W.doc), `${kind}: an id of A's thing`);
    assert(!r.text.includes(W.topic) || kind === "x", `${kind}: not even the topic leaks in an episode that is not about it`);
    generics.push(JSON.stringify(r.json.segments.map((s: { drawn_from: unknown }) => s.drawn_from)));
  }
  // the idea episode (4+ things behind it) and the document episode (1 thing) look the same to B: nothing counts
  assertEquals(new Set(generics.map((g) => (g.match(/Something you can't open/g) ?? []).length)).size >= 1, true);
  const idea = await asB("GET", `/podcasts/${W["ep-idea"]}/script`);
  const doc = await asB("GET", `/podcasts/${W["ep-document"]}/script`);
  assertEquals(idea.json.segments[0].drawn_from, doc.json.segments[0].drawn_from);
  assertEquals(Object.keys(idea.json).sort(), Object.keys(doc.json).sort());
});

t("P4: a shared TOPIC episode names the topic to B (B may read it); the viewer-scoped read is by the viewer, so B's own things are B's to see", async () => {
  await setup();
  await share(W["ep-topic"]);
  const r = await asB("GET", `/podcasts/${W["ep-topic"]}/script`);
  assertEquals(r.status, 200, r.text);
  assertEquals(r.json.segments[0].drawn_from.map((x: { readable: boolean; type: string; label: string }) => [x.readable, x.type, x.label]), [[true, "topic", TOPIC_TITLE]]);
  // the other way round: B's shared episode made from B's own idea. B (the owner) sees it named, A (a viewer) sees one generic line.
  await share(W["ep-b"]);
  const own = await asB("GET", `/podcasts/${W["ep-b"]}/script`);
  assertEquals(own.status, 200);
  assert(own.text.includes(M.bidea), "B sees their own idea named");
  const other = await asA("GET", `/podcasts/${W["ep-b"]}/script`);
  assertEquals(other.status, 200);
  assertEquals(other.json.segments[0].drawn_from, GENERIC);
  assert(!other.text.includes(M.bidea), "A never sees B's idea");
  assert(!other.text.includes(W.bidea));
});

t("P5: segments and chapters: the chapter strip is the segments' own cut, in order, with the lines' own times; line times only go forward", async () => {
  await setup();
  for (const who of [asA, asB]) {
    const r = await who("GET", `/podcasts/${W["ep-run"]}/script`);
    assertEquals(r.status, 200);
    const s = r.json;
    assertEquals(s.line_seeking, true);
    assertEquals(s.note, null);
    for (let i = 1; i < s.lines.length; i++) assert(s.lines[i].start > s.lines[i - 1].start, `line ${i}`);
    assertEquals(s.lines[0].start, 0);
    assertEquals(s.segments.map((x: { first_line: number; last_line: number }) => [x.first_line, x.last_line]), [[0, 2], [3, 5]]);
    assertEquals(s.chapters.map((c: { title: string }) => c.title), ["The question", "What it found"]);
    for (const [i, seg] of s.segments.entries()) {
      assertEquals(s.chapters[i], { index: i, title: seg.title, start: seg.start, end: seg.end });
      assertEquals(seg.start, s.lines[seg.first_line].start);
      assertEquals(seg.end, s.lines[seg.last_line].end);
    }
    assertEquals(s.lines.map((l: { segment: number }) => l.segment), [0, 0, 0, 1, 1, 1]);
    assertEquals(s.lines[5].end, 2 + 3 + 4 + 5 + 6 + 7 + 5 * 0.35);
  }
});

t("P6: an episode with no timed script answers 200 with the transcript untimed and says line-seeking is unavailable (also for a render.json that is not JSON)", async () => {
  await setup();
  for (const id of [W["ep-untimed"], W["ep-garbage"]]) {
    const r = await asA("GET", `/podcasts/${id}/script`);
    assertEquals(r.status, 200, r.text);
    assertEquals(r.json.line_seeking, false);
    assert(typeof r.json.note === "string" && r.json.note.length > 0);
    assertEquals(r.json.lines.length, 6);
    for (const l of r.json.lines) assertEquals([l.start, l.end], [null, null]);
    assertEquals([r.json.segments[0].start, r.json.chapters[0].start], [null, null]);
  }
});

t("P7: two identities: B never reaches A's unshared rows by any route of this item; unsharing closes B again (a refusal is a missing episode's)", async () => {
  await setup();
  const ep = W["ep-report"];
  assertEquals((await asB("GET", `/podcasts/${ep}/script`)).status, 200); // shared in P3
  await share(ep, false);
  const none = await asB("GET", `/podcasts/${missing()}/script`);
  const closed = await asB("GET", `/podcasts/${ep}/script`);
  assertEquals(closed.status, 404);
  assertEquals(closed.text, none.text);
  assertEquals((await asA("GET", `/podcasts/${ep}/script`)).status, 200);
  assertEquals((await asA("GET", `/podcasts/${W["ep-b"]}/script`)).status, 200); // B shared this one
  await share(W["ep-b"], false);
  const bClosed = await asA("GET", `/podcasts/${W["ep-b"]}/script`);
  assertEquals(bClosed.status, 404);
  assertEquals(bClosed.text, none.text);
});

t("P8: through the real share step (preview, digest, PATCH), then B reads the script and still sees only the generic line", async () => {
  await setup();
  const ep = W["ep-idea"];
  await share(ep, false);
  const pv = await asA("GET", `/podcasts/${ep}/share-preview`);
  assertEquals(pv.status, 200, pv.text);
  const sh = await asA("PATCH", `/podcasts/${ep}`, { shared: true, share_digest: pv.json.share_digest });
  assertEquals(sh.status, 200, sh.text);
  const r = await asB("GET", `/podcasts/${ep}/script`);
  assertEquals(r.status, 200, r.text);
  for (const s of r.json.segments) assertEquals(s.drawn_from, GENERIC);
  noMarkers("B's script after the real share step", r.text);
  assertEquals((await asA("PATCH", `/podcasts/${ep}`, { shared: false })).status, 200);
  assertEquals((await asB("GET", `/podcasts/${ep}/script`)).status, 404);
});

t("P9: a source the owner no longer has (deleted) is the generic line for the owner too - never an error, never the stored label", async () => {
  await setup();
  const ep = W["ep-idea"];
  await sql(`UPDATE public.ideas SET title = 'changed-after', summary = 'changed-after' WHERE id = $1`, [W.idea]);
  const r = await asA("GET", `/podcasts/${ep}/script`);
  assertEquals(r.status, 200);
  const labels = r.json.segments[0].drawn_from.map((x: { label: string }) => x.label).join("|");
  assert(!labels.includes(M.title), "the title is read now, never from the request row");
  await sql(`DELETE FROM public.ideas WHERE id = $1`, [W.idea]);
  const gone = await asA("GET", `/podcasts/${ep}/script`);
  assertEquals(gone.status, 200, gone.text);
  assertEquals(gone.json.segments[0].drawn_from, GENERIC);
  noMarkers("the owner's answer", gone.text, ["idea", "title"]);
});

t("P10: this item writes nothing and plants nothing: the same tables carry each marker after every read as before, and no request or episode row changed", async () => {
  await setup();
  const tablesWith = async (marker: string): Promise<string[]> => {
    const tables = await sql<{ t: string }>(`SELECT table_name AS t FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1`);
    const out: string[] = [];
    for (const { t: tbl } of tables) {
      const r = await sql<{ n: string }>(`SELECT (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from public.%I x where x::text like %L', $1::text, $2::text), false, true, '')))[1]::text AS n`, [tbl, `%${marker}%`]);
      if (Number(r[0]?.n ?? 0) > 0) out.push(tbl);
    }
    return out;
  };
  const snap = async () => ({
    eps: JSON.stringify(await sql(`SELECT id, owner_sub, shared, title, archive_dir, request_id FROM public.podcast_episodes WHERE owner_sub LIKE 'lab-psa-%' ORDER BY id`)),
    rqs: JSON.stringify(await sql(`SELECT id, requester_sub, state, input FROM public.podcast_render_requests WHERE requester_sub LIKE 'lab-psa-%' ORDER BY id`)),
  });
  const before = { snap: await snap(), tables: await Promise.all(Object.values(M).map(tablesWith)) };
  for (const id of [...ALL_EPS(), W["ep-b"], W["ep-untimed"]]) for (const who of [asA, asB]) await who("GET", `/podcasts/${id}/script`);
  const after = { snap: await snap(), tables: await Promise.all(Object.values(M).map(tablesWith)) };
  assertEquals(after.snap, before.snap, "no row of the model changed");
  assertEquals(after.tables, before.tables, "no marker reached a table it was not in");
  // the markers live only in the tables that held A's material before (equal above): never in a shared surface (the shared search index,
  // the shared knowledge rows, the ops corpus)
  const shared = new Set(["thoughts", "sources", "source_chunks", "chunks", "claims", "wiki_pages", "wiki_links", "threads", "search_documents", "ops_corpus"]);
  for (const tbls of after.tables) for (const tb of tbls) assert(!shared.has(tb), `a marker is in the shared table ${tb}`);
  assertNotEquals(Object.keys(W).length, 0);
});
