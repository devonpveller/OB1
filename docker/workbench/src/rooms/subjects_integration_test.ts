// deno test src/rooms/subjects_integration_test.ts - rwr-chat-subjects-api (slot 800) over a REAL workbench, a REAL database (the real initdb
// chain, slot 800 included) and a STUB gateway named llama-cpp: chats about a document, the library, a choice and a source, with two
// identities and planted markers. SKIPPED unless SUBJ_TEST_BASE is set; contract-test/run-chat-subjects-tests.ps1 sets it for the :wt
// workbench on a DISPOSABLE internal network. Never point it at a live stack: it writes documents, rooms and planted rows.
//
// Identities: A = the workbench's DEFAULT identity (no header; its subject is SUBJ_TEST_A_SUB = WORKSPACE_DEFAULT_SUB, so it may see its
// private views - identity/private_view.ts), B = a header identity (X-Test-Sub), which never may.
// Environment: SUBJ_TEST_BASE (chat ON), SUBJ_TEST_MIS_BASE (chat URL = the upstream host: a bypass), SUBJ_TEST_STUB (the gateway's /_log),
// SUBJ_TEST_KEY, SUBJ_TEST_A_SUB, CONTRACT_TEST_DB_HOST/_USER/_PASSWORD (superuser).
// S1..S12 name the cases of test-plans/rwr-chat-subjects-api.md. AL1..AL7 (rwr-chat-actas-refuse, V8) run against a SIGN-IN workbench (forward-auth,
// a lab HS256 signer): SUBJ_TEST_FA_BASE/_DOOR/_ISSUER/_CLIENT/_SECRET; an admin starts a REAL audited impersonation of A (POST /workbench/auth/impersonate).
import { assert, assertEquals, assertNotEquals } from "jsr:@std/assert@1";
import { Pool } from "postgres";

const BASE = (Deno.env.get("SUBJ_TEST_BASE") ?? "").replace(/\/+$/, "");
const MIS = (Deno.env.get("SUBJ_TEST_MIS_BASE") ?? "").replace(/\/+$/, "");
const STUB = (Deno.env.get("SUBJ_TEST_STUB") ?? "").replace(/\/+$/, "");
const KEY = Deno.env.get("SUBJ_TEST_KEY") ?? "";
const A_SUB = Deno.env.get("SUBJ_TEST_A_SUB") ?? "";
const HOST = Deno.env.get("CONTRACT_TEST_DB_HOST");
const FA_BASE = (Deno.env.get("SUBJ_TEST_FA_BASE") ?? "").replace(/\/+$/, "");
const FA_DOOR = Deno.env.get("SUBJ_TEST_FA_DOOR") ?? "";
const FA_ISSUER = Deno.env.get("SUBJ_TEST_FA_ISSUER") ?? "";
const FA_CLIENT = Deno.env.get("SUBJ_TEST_FA_CLIENT") ?? "";
const FA_SECRET = Deno.env.get("SUBJ_TEST_FA_SECRET") ?? "";
const ignore = !BASE || !MIS || !STUB || !HOST || !A_SUB;
const pool = !ignore
  ? new Pool({
    hostname: HOST!, port: 5432, database: "openbrain",
    user: Deno.env.get("CONTRACT_TEST_DB_USER") ?? "postgres", password: Deno.env.get("CONTRACT_TEST_DB_PASSWORD") ?? "",
  }, 3, true)
  : null;
// SUBJ_TEST_SKIP: case ids (S3, AL1, ...) the run leaves out - an ablation switch for a lab that is chasing a failure elsewhere (the sweep); never set in a gate run
const SKIP = (Deno.env.get("SUBJ_TEST_SKIP") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const t = (name: string, fn: () => Promise<void>) =>
  Deno.test({ name, ignore: ignore || SKIP.includes(name.split(" ")[0]), fn, sanitizeOps: false, sanitizeResources: false });
async function sql<T = Record<string, any>>(text: string, args: unknown[] = []): Promise<T[]> {
  const c = await pool!.connect();
  try {
    return (await c.queryObject<T>(text, args)).rows;
  } finally {
    c.release();
  }
}

const run = crypto.randomUUID().replace(/-/g, "").slice(0, 8);
const A: Record<string, string> = {}; // the default identity (eligible for its private views)
const B: Record<string, string> = { "X-Test-Sub": `subj-bob-${run}` };
const NIL = "00000000-0000-0000-0000-000000000000";
const uuid = () => crypto.randomUUID();
async function call(base: string, who: Record<string, string>, method: string, path: string, body?: unknown) {
  const r = await fetch(base + path, {
    method, headers: { "content-type": "application/json", "x-brain-key": KEY, ...who }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  let json: Record<string, any> = {};
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: r.status, json, text };
}
const rooms = (who: Record<string, string>, kind: string, id?: string, base = BASE) => call(base, who, "POST", "/workbench/rooms", { subject_kind: kind, subject_id: id });
const ask = (who: Record<string, string>, room: string, text: string, base = BASE) => call(base, who, "POST", `/workbench/rooms/${room}/chat`, { text });
const stubLog = async () => (await (await fetch(`${STUB}/_log`)).json()) as Record<string, any>[];
const reset = async () => void (await (await fetch(`${STUB}/_reset`, { method: "POST" })).body?.cancel());
const systemOf = (log: Record<string, any>[]) => log.map((l) => String(l.system)).join("\n---\n");

// markers: every one is searched for on shared surfaces and in the workbench log by the runner (SUBJMARK-)
const M = {
  aPriv: `SUBJMARK-A-PRIVSRC-${run}`, bPriv: `SUBJMARK-B-PRIVSRC-${run}`, aThought: `SUBJMARK-A-THOUGHT-${run}`, bThought: `SUBJMARK-B-THOUGHT-${run}`,
  aDoc: `SUBJMARK-A-DOC-${run}`, aDoc2: `SUBJMARK-A-OTHERDOC-${run}`, bDoc: `SUBJMARK-B-DOC-${run}`, sh1: `SUBJMARK-SHARED1-${run}`, sh2: `SUBJMARK-SHARED2-${run}`,
  hidden: `SUBJMARK-HIDDEN-${run}`, choice: `SUBJMARK-A-CHOICE-${run}`, bChoice: `SUBJMARK-B-CHOICE-${run}`, aRun: `SUBJMARK-A-RUNPROMPT-${run}`,
};
const SRC_TEXT = "f1000000-0000-4000-8000-000000000001"; // fixtures.sql: the reference fixture source
const QUOTE = "The quoted span about pinned anchors lives here.";
const onehot = (k: number) => `[${Array.from({ length: 1024 }, (_, i) => (i === k ? 1 : 0)).join(",")}]`;
const NEAR = onehot(7); // the stub embedder's vector for a text containing "nearest probe"
const FAR = onehot(1023); // anything else

const fx: Record<string, string> = {};
async function fixture() {
  if (fx.sh1) return;
  // shared sources: two active, one hidden (retraction committed). Their chunks carry the FAR vector.
  for (const [k, marker, hidden] of [["sh1", M.sh1, false], ["sh2", M.sh2, false], ["hid", M.hidden, true]] as const) {
    fx[k] = (await sql<{ id: string }>(
      `INSERT INTO public.sources (title, content, retraction_committed_at) VALUES ($1, $2, ${hidden ? "now()" : "NULL"}) RETURNING id::text`,
      [`subj shared ${k} ${run}`, marker],
    ))[0].id;
    await sql(`INSERT INTO public.source_chunks (source_id, idx, content, embedding) VALUES ($1, 0, $2, $3::vector)`, [fx[k], `${marker} chunk text`, FAR]);
  }
  // private sources (slot 440's owner store), copied in the shape of a shared row (the store is LIKE the shared table, without defaults)
  for (const [k, owner, marker] of [["pa", A_SUB, M.aPriv], ["pb", `subj-bob-${run}`, M.bPriv]] as const) {
    fx[k] = uuid();
    await sql(
      `INSERT INTO public.inlet_private_sources
       SELECT (jsonb_populate_record(NULL::public.inlet_private_sources, to_jsonb(s) || jsonb_build_object(
          'id', $1::text, 'url', 'https://mail.google.com/mail/u/0/#inbox/' || $4::text, 'title', 'private mail ' || $4::text, 'content', 'nearest probe body ' || $4::text,
          'content_hash', md5($4::text), 'inlet_owner_sub', $2::text, 'inlet_batch', gen_random_uuid()::text))).*
         FROM public.sources s WHERE s.id = $3::uuid`, [fx[k], owner, fx.sh1, marker],
    );
    await sql(
      `INSERT INTO public.inlet_private_source_chunks
       SELECT (jsonb_populate_record(NULL::public.inlet_private_source_chunks, to_jsonb(c) || jsonb_build_object(
          'source_id', $1::text, 'idx', 0, 'content', 'nearest probe chunk ' || $4::text, 'embedding', $5::text,
          'inlet_owner_sub', $2::text, 'inlet_batch', gen_random_uuid()::text))).*
         FROM public.source_chunks c WHERE c.source_id = $3::uuid LIMIT 1`, [fx[k], owner, fx.sh1, marker, NEAR],
    );
  }
  // thoughts of both people (the own-thoughts search reads user_id = the subject)
  for (const [owner, marker] of [[A_SUB, M.aThought], [`subj-bob-${run}`, M.bThought]] as const) {
    await sql(`INSERT INTO public.thoughts (content, metadata, exposure, user_id) VALUES ($1, '{"exposure":"personal"}'::jsonb, 'personal', $2)`, [`composting notes ${marker}\nmore`, owner]);
  }
  // a run of A's with a choice. The choice event type belongs to rwr-choice-point's migration (not yet in the chain): the lab widens the
  // event type check the way that migration will, so the chat's reader has rows to read. LAB ONLY (a disposable database).
  {
    const def = (await sql<{ d: string }>(`SELECT pg_get_constraintdef(c.oid) AS d FROM pg_constraint c WHERE c.conrelid = 'public.research_job_events'::regclass AND c.conname = 'research_job_events_type_check'`))[0]?.d ?? "";
    const kinds = [...def.matchAll(/'([a-z_]+)'::text/g)].map((m) => m[1]);
    assert(kinds.length >= 8, `the event type check was not found: ${def}`);
    if (!kinds.includes("choice")) {
      // every kind the check already has, plus choice (the other items' kinds, e.g. filed, stay)
      await sql(`ALTER TABLE public.research_job_events DROP CONSTRAINT research_job_events_type_check`);
      await sql(`ALTER TABLE public.research_job_events ADD CONSTRAINT research_job_events_type_check CHECK (type IN (${[...kinds, "choice"].map((k) => `'${k}'`).join(",")}))`);
    }
  }
  for (const [k, owner, prompt, marker] of [["runA", A_SUB, M.aRun, M.choice], ["runB", `subj-bob-${run}`, `bob run ${run}`, M.bChoice]] as const) {
    fx[k] = (await sql<{ id: string }>(`INSERT INTO public.research_jobs (status, origin, query) VALUES ('running', 'manual', 'neutral question') RETURNING id::text`))[0].id;
    await sql(`INSERT INTO public.research_prompts (job_id, owner_sub, actor_sub, prompt) VALUES ($1, $2, $2, $3)`, [fx[k], owner, prompt]);
    await sql(
      `INSERT INTO public.research_job_events (job_id, root_job_id, type, kind, payload) VALUES ($1, $1, 'choice', 'steering', $2::jsonb)`,
      [fx[k], JSON.stringify({ question: `Which branch? ${marker}`, options: [
        { label: "Go left", looks_into: `the left cluster ${marker}`, pick_if: "you care about cost" },
        { label: "Go right", looks_into: "the right cluster", pick_if: "you care about speed" }] })],
    );
  }
  // a run of A's WITHOUT a choice
  fx.runNone = (await sql<{ id: string }>(`INSERT INTO public.research_jobs (status, origin, query) VALUES ('done', 'manual', 'neutral') RETURNING id::text`))[0].id;
  await sql(`INSERT INTO public.research_prompts (job_id, owner_sub, actor_sub, prompt) VALUES ($1, $2, $2, 'no choice here')`, [fx.runNone, A_SUB]);
}

// documents are made through the real API, as their person
const D = "/workbench/documents";
const q = encodeURIComponent;
async function docWith(who: Record<string, string>, title: string, text: string) {
  const r = await call(BASE, who, "POST", D, { title, body: "x", folder: "" });
  assertEquals(r.status, 201, r.text);
  const p = r.json.path as string;
  const put = await call(BASE, who, "PUT", `${D}/file?path=${q(p)}&commit=1`, { content: text });
  assert(put.status === 200 || put.status === 207, put.text);
  const id = (await sql<{ id: string }>(`SELECT id::text FROM public.user_document_listings WHERE path = $1`, [p]))[0].id;
  return { path: p, id };
}
const textOf = async (who: Record<string, string>, p: string) => (await call(BASE, who, "GET", `${D}/file?path=${q(p)}`)).json.content as string;
const docs: Record<string, { path: string; id: string }> = {};
async function docFixture() {
  if (docs.a) return;
  docs.a = await docWith(A, `subj-doc-a-${run}`, `# Plan\n\nThe plan mentions the ${M.aDoc} clearly.\n\nSecond paragraph about gardens.\n`);
  docs.a2 = await docWith(A, `subj-doc-a2-${run}`, `# Other\n\nA different document with ${M.aDoc2}.\n`);
  docs.b = await docWith(B, `subj-doc-b-${run}`, `# Bob\n\nBob's document has ${M.bDoc}.\n`);
  // a reference the first document holds (a real pending reference, placed as a chip, saved into the text)
  const add = await call(BASE, A, "POST", "/workbench/contract/documents/pending-refs", { path: docs.a.path, source_id: SRC_TEXT, quote: QUOTE, added_from: "source" });
  assertEquals(add.status, 201, add.text);
  const pl = await call(BASE, A, "POST", `/workbench/contract/documents/pending-refs/${add.json.id}/place`, { form: "chip" });
  assertEquals(pl.status, 201, pl.text);
  const cur = await textOf(A, docs.a.path);
  const put = await call(BASE, A, "PUT", `${D}/file?path=${q(docs.a.path)}&commit=1`, { content: cur + `\nCited here ${pl.json.insert}\n` });
  assert(put.status === 200 || put.status === 207, put.text);
}

t("S0 the migration: the room table takes exactly the six kinds (the check, not the code, holds the line)", async () => {
  const room = (kind: string) => sql(`INSERT INTO public.workspace_rooms (owner_sub, subject_kind, subject_id) VALUES ($1, $2, $3::uuid) RETURNING id`, [`subj-s0-${run}`, kind, uuid()]);
  for (const k of ["idea", "session", "document", "library", "choice", "source"]) await room(k);
  let refused = 0;
  for (const k of ["page", "thought", "", "Document"]) {
    try { await room(k); } catch (e) { if (String((e as Error).message).includes("subject_kind_check")) refused++; }
  }
  assertEquals(refused, 4);
  await sql(`DELETE FROM public.workspace_rooms WHERE owner_sub = $1`, [`subj-s0-${run}`]);
});

t("S1 (acc 1, 6, 7) library: A's own private source and thought are A's context; B's chat never carries A's marker anywhere, nor A's B's", async () => {
  await fixture();
  const ra = await rooms(A, "library");
  assertEquals([ra.status, ra.json.created, ra.json.room.subject.kind, ra.json.room.subject.id], [201, true, "library", NIL]);
  assertEquals(ra.json.room.citations_go_to, { kind: "none", id: null });
  assertEquals((await rooms(A, "library", uuid())).json.room.id, ra.json.room.id, "one library room per person whatever id is sent");
  await reset();
  const a = await ask(A, ra.json.room.id, `what is in the nearest probe about composting ${M.aThought.slice(0, 20)}?`);
  assertEquals(a.status, 201, a.text);
  const sys = systemOf(await stubLog());
  assert(sys.includes(M.aPriv), "A's own private source is in A's context (the local model is given it)");
  assert(sys.includes(M.aThought), "A's own thought is in A's context");
  assert(!sys.includes(M.bPriv) && !sys.includes(M.bThought), "never B's");
  const kinds = new Set((a.json.entries[1].context as { kind?: string }[]).map((c) => c.kind));
  assert(kinds.has("private_source") && kinds.has("thought"), JSON.stringify([...kinds]));

  const rb = await rooms(B, "library");
  assertEquals(rb.status, 201);
  assertNotEquals(rb.json.room.id, ra.json.room.id);
  await reset();
  const b = await ask(B, rb.json.room.id, `what is in the nearest probe about composting ${M.aThought.slice(9, 20)}? ${M.aPriv.slice(9)}`);
  assertEquals(b.status, 201, b.text);
  const sysB = systemOf(await stubLog());
  for (const m of [M.aPriv, M.aThought, M.bPriv, M.bThought]) assert(!sysB.includes(m), `B's context carries ${m}`);
  assert(sysB.includes(M.sh1) || sysB.includes("subj shared"), "B reads shared knowledge");
  const seen = JSON.stringify([b.json, (await call(BASE, B, "GET", `/workbench/rooms/${rb.json.room.id}`, undefined)).json]); // B typed only the marker's tail, never a whole marker
  for (const m of [M.aPriv, M.aThought, fx.pa]) assert(!seen.includes(m), `B's answer / citations / room carry ${m}`);
  // A's room is not B's: the same 404 as a room that does not exist
  const gone = await call(BASE, B, "GET", `/workbench/rooms/${ra.json.room.id}`);
  const none = await call(BASE, B, "GET", `/workbench/rooms/${uuid()}`);
  assertEquals([gone.status, gone.text], [none.status, none.text]);
  assertEquals((await call(BASE, B, "GET", "/workbench/rooms")).json.rooms.every((r: { id: string }) => r.id !== ra.json.room.id), true, "B's list has none of A's rooms");
});

t("S1b library scope: ON with no sources reads nothing; a list reads only the listed shared source and no private item", async () => {
  await fixture();
  const ra = (await rooms(A, "library")).json.room.id;
  assertEquals((await call(BASE, A, "PUT", `/workbench/rooms/${ra}/scope`, { enabled: true, sources: [] })).status, 200);
  await reset();
  assertEquals((await ask(A, ra, "nearest probe composting")).status, 201);
  assertEquals((await stubLog())[0].system.includes("Context: (none"), true, "an empty scope gives the model no context");
  assertEquals((await call(BASE, A, "PUT", `/workbench/rooms/${ra}/scope`, { enabled: true, sources: [fx.sh1] })).status, 200);
  await reset();
  assertEquals((await ask(A, ra, "nearest probe composting")).status, 201);
  const s = String((await stubLog())[0].system);
  assert(s.includes(M.sh1) && !s.includes(M.sh2) && !s.includes(M.aPriv) && !s.includes(M.aThought), s);
  await call(BASE, A, "PUT", `/workbench/rooms/${ra}/scope`, { enabled: false, sources: [] });
});

t("S2 (acc 2) document: the chat sees that document's text and its references and nothing else; a person's other documents and the library are not in it", async () => {
  await fixture();
  await docFixture();
  const r = await rooms(A, "document", docs.a.id);
  assertEquals([r.status, r.json.room.subject.kind, r.json.room.citations_go_to], [201, "document", { kind: "document", id: docs.a.id }]);
  await reset();
  const a = await ask(A, r.json.room.id, `what does the plan say about ${M.aDoc}? and the pinned anchors`);
  assertEquals(a.status, 201, a.text);
  const sys = systemOf(await stubLog());
  assert(sys.includes(M.aDoc), "its own text");
  assert(sys.includes(QUOTE), "its reference's quoted passage");
  for (const m of [M.aDoc2, M.bDoc, M.sh1, M.sh2, M.aPriv, M.aThought, M.bPriv]) assert(!sys.includes(m), `a document chat carries ${m}`);
  const ids = new Set((a.json.entries[1].context as { source_id: string; kind: string }[]).map((c) => `${c.kind}:${c.source_id}`));
  for (const id of ids) assert(id === `document:${docs.a.id}` || id === `reference:${SRC_TEXT}`, `an unexpected citation ${id}`);
  // its scope is fixed by what it is about
  assertEquals((await call(BASE, A, "PUT", `/workbench/rooms/${r.json.room.id}/scope`, { enabled: false, sources: [] })).status, 400);
  // the room reads back with the subject's title and that it is private
  const g = (await call(BASE, A, "GET", `/workbench/rooms/${r.json.room.id}`)).json;
  assertEquals([g.subject.kind, g.subject.private], ["document", true]);
});

t("S3 (acc 3) 'propose a change' makes a proposed change and the document text does not move; only a document chat may; only its owner", async () => {
  await fixture();
  await docFixture();
  const room = (await rooms(A, "document", docs.a.id)).json.room.id;
  const before = await textOf(A, docs.a.path);
  const proposed = before.replace(M.aDoc, "REWRITTEN");
  const p = await call(BASE, A, "POST", `/workbench/rooms/${room}/propose`, { title: "Rewrite the plan line", proposed_text: proposed });
  assertEquals(p.status, 201, p.text);
  assertEquals([p.json.change.state, p.json.change.origin.kind, p.json.change.origin.ref, p.json.change.origin.class, p.json.change.path], ["open", "chat", `room:${room}`, "local", docs.a.path]);
  assertEquals(await textOf(A, docs.a.path), before, "FAILS if the text changes before the change is accepted");
  const list = (await call(BASE, A, "GET", `${D}/changes?path=${q(docs.a.path)}`)).json;
  assert(list.changes.some((c: { id: string }) => c.id === p.json.change.id));
  // the same text again is refused by the changes seam (nothing to change); a missing title is a 400
  assertEquals((await call(BASE, A, "POST", `/workbench/rooms/${room}/propose`, { title: "x", proposed_text: before })).status, 400);
  assertEquals((await call(BASE, A, "POST", `/workbench/rooms/${room}/propose`, { proposed_text: proposed })).status, 400);
  // a library / source / choice / idea chat cannot propose
  const lib = (await rooms(A, "library")).json.room.id;
  assertEquals((await call(BASE, A, "POST", `/workbench/rooms/${lib}/propose`, { title: "t", proposed_text: proposed })).status, 400);
  // B cannot propose on A's room: the same 404 as for a room that does not exist
  const bGone = await call(BASE, B, "POST", `/workbench/rooms/${room}/propose`, { title: "t", proposed_text: proposed });
  const bNone = await call(BASE, B, "POST", `/workbench/rooms/${uuid()}/propose`, { title: "t", proposed_text: proposed });
  assertEquals([bGone.status, bGone.text], [bNone.status, bNone.text]);
  assertEquals(await textOf(A, docs.a.path), before);
  // the change is the owner's alone
  assertEquals((await call(BASE, B, "GET", `${D}/changes/${p.json.change.id}`, undefined)).status, 404);
});

t("S4 choice: the run's owner chats about the run, the choice and its options; anyone else, a run with no choice and a made-up id are one 404", async () => {
  await fixture();
  const r = await rooms(A, "choice", fx.runA);
  assertEquals([r.status, r.json.room.subject.kind, r.json.room.citations_go_to], [201, "choice", { kind: "run", id: fx.runA }]);
  await reset();
  const a = await ask(A, r.json.room.id, "compare the options");
  assertEquals(a.status, 201, a.text);
  const sys = systemOf(await stubLog());
  for (const m of [M.choice, M.aRun, "Go left", "Go right", "Pick this if"]) assert(sys.includes(m), `the choice context lacks ${m}`);
  assert(!sys.includes(M.bChoice), "never B's choice");
  const refusals = [
    await rooms(B, "choice", fx.runA), // another person's run
    await rooms(A, "choice", fx.runNone), // a run with no choice
    await rooms(A, "choice", uuid()), // no such run
    await rooms(A, "choice", fx.runB), // a run that is another person's (A is not its owner)
  ];
  assertEquals(new Set(refusals.map((x) => `${x.status} ${x.text}`)).size, 1, JSON.stringify(refusals.map((x) => x.text)));
  assertEquals(refusals[0].status, 404);
  for (const m of [M.choice, M.aRun, M.bChoice, fx.runA]) assert(!refusals.map((x) => x.text).join("").includes(m), "the refusal names nothing");
});

t("S5 source: a shared source chat reads that source's chunks only; A's own private source is A's; B and a hidden source are one 404", async () => {
  await fixture();
  const r = await rooms(B, "source", fx.sh1);
  assertEquals([r.status, r.json.room.citations_go_to], [201, { kind: "source", id: fx.sh1 }]);
  await reset();
  assertEquals((await ask(B, r.json.room.id, "what does it say?")).status, 201);
  const sys = systemOf(await stubLog());
  assert(sys.includes(M.sh1) && !sys.includes(M.sh2) && !sys.includes(M.hidden), sys);
  // A's private source
  const pa = await rooms(A, "source", fx.pa);
  assertEquals(pa.status, 201, pa.text);
  await reset();
  const a = await ask(A, pa.json.room.id, "nearest probe: what is in it?");
  assertEquals(a.status, 201, a.text);
  assert(systemOf(await stubLog()).includes(M.aPriv));
  assert((a.json.entries[1].context as { private?: boolean }[]).every((c) => c.private === true));
  // refusals: B on A's private source, B on a made-up id, a hidden source, A on B's private source, the shape of a bad id
  const refusals = [
    await rooms(B, "source", fx.pa), await rooms(B, "source", uuid()), await rooms(A, "source", fx.hid), await rooms(A, "source", fx.pb), await rooms(B, "source", fx.hid),
  ];
  assertEquals(new Set(refusals.map((x) => `${x.status} ${x.text}`)).size, 1, JSON.stringify(refusals.map((x) => x.text)));
  assertEquals(refusals[0].status, 404);
  assertEquals((await rooms(B, "source", "not-a-uuid")).status, 400, "a malformed id is a validation error for everyone (it names no row)");
});

t("S6 (acc 6) document refusals: B on A's document, a made-up id and a deleted-looking id are the same 404 bytes; the lists carry none of A's", async () => {
  await fixture();
  await docFixture();
  const refusals = [await rooms(B, "document", docs.a.id), await rooms(B, "document", uuid()), await rooms(A, "document", docs.b.id), await rooms(A, "document", uuid())];
  assertEquals(new Set(refusals.map((x) => `${x.status} ${x.text}`)).size, 1, JSON.stringify(refusals.map((x) => x.text)));
  assertEquals(refusals[0].status, 404);
  const bl = (await call(BASE, B, "GET", "/workbench/rooms")).json;
  assert(!JSON.stringify(bl).includes(docs.a.id) && !JSON.stringify(bl).includes(fx.pa) && !JSON.stringify(bl).includes(fx.runA));
  // the idea and session kinds' own refusals are untouched
  assertEquals((await rooms(B, "idea", uuid())).text, JSON.stringify({ error: "no such idea" }));
  assertEquals((await rooms(B, "session", uuid())).text, JSON.stringify({ error: "no such session" }));
  assertEquals((await rooms(A, "page", uuid())).status, 400);
});

t("S7 (acc 5, 8) every model call goes to the gateway alias with the chat's own key and a private chat reaches no other host; a bypass configuration refuses a private chat before any call", async () => {
  await fixture();
  await docFixture();
  await reset();
  const room = (await rooms(A, "document", docs.a.id)).json.room.id;
  assertEquals((await ask(A, room, "plan?")).status, 201);
  const lib = (await rooms(A, "library")).json.room.id;
  assertEquals((await ask(A, lib, "nearest probe")).status, 201);
  const log = await stubLog();
  assert(log.length >= 2);
  for (const l of log) {
    assertEquals(l.host, "llama-cpp:8080", "every call is addressed to the LiteLLM alias");
    assertEquals(l.path, "/v1/chat/completions");
    assert(String(l.auth).startsWith("Bearer lab-chat-"));
  }
  // a workbench whose chat URL is the upstream host: the private chat is refused with the fixed refusal, and nothing is sent
  await reset();
  const mis = await rooms(A, "document", docs.a.id, MIS);
  assert(mis.status === 200 || mis.status === 201, mis.text); // the room may already exist (the database is shared by both workbenches)
  const refused = await ask(A, mis.json.room.id, "plan?", MIS);
  assertEquals([refused.status, refused.json.code], [503, "chat-misrouted"]);
  assertEquals((await stubLog()).length, 0, "no request left");
});

t("S8 (acc 7) a private marker never reaches a shared surface: shared search, the contract search, shared rows, a room list of another person", async () => {
  await fixture();
  await docFixture();
  const markers = [M.aPriv, M.aThought, M.aDoc, M.choice, M.aRun];
  for (const m of markers) {
    // the query is echoed back, so it carries the marker's tail only; a leaked row would carry the whole marker
    for (const path of [`/workbench/search?q=${q(m.slice(9))}`, `/workbench/contract/search?q=${q(m.slice(9))}`]) {
      for (const who of [A, B]) {
        const r = await call(BASE, who, "GET", path);
        if (who === B) assert(!r.text.includes(m), `${path} as B carries ${m}`);
      }
    }
  }
  const shared = await sql<{ n: number }>(
    `SELECT (SELECT count(*) FROM public.sources WHERE title LIKE '%SUBJMARK-A-%' OR content LIKE '%SUBJMARK-A-%')
          + (SELECT count(*) FROM public.source_chunks WHERE content LIKE '%SUBJMARK-A-%')
          + (SELECT count(*) FROM public.claims WHERE text LIKE '%SUBJMARK-A-%')
          + (SELECT count(*) FROM public.research_jobs WHERE query LIKE '%SUBJMARK-A-%' OR result::text LIKE '%SUBJMARK-A-%') AS n`,
  );
  assertEquals(Number(shared[0].n), 0, "no shared row carries a private marker");
  // the room transcript stores ids and kinds, never the passage text
  const stored = await sql<{ n: number }>(
    `SELECT count(*) AS n FROM public.workspace_room_entries WHERE context::text LIKE '%SUBJMARK-%' OR meta::text LIKE '%SUBJMARK-%'`,
  );
  assertEquals(Number(stored[0].n), 0, "a room entry's context and meta carry no passage text");
});

t("S9 (acc 4) idea and session rooms are as before: the new fields are absent from their entries' context and the kinds still refuse a stranger", async () => {
  await fixture();
  const idea = (await sql<{ id: string }>(`INSERT INTO public.ideas (title, summary, status, owner_sub) VALUES ($1, 's', 'new', $2) RETURNING id::text`, [`subj idea ${run}`, `subj-bob-${run}`]))[0].id;
  const r = await rooms(B, "idea", idea);
  assertEquals(r.status, 201, r.text);
  await reset();
  const a = await ask(B, r.json.room.id, "anything?");
  assertEquals(a.status, 201, a.text);
  assertEquals(a.json.entries[1].meta.subject, undefined, "no subject note on an idea room's entry");
  assert((a.json.entries[1].context as Record<string, unknown>[]).every((c) => c.kind === undefined && c.private === undefined));
  assertEquals((await call(BASE, A, "GET", `/workbench/rooms/${r.json.room.id}`)).status, 404);
  assert(!String((await stubLog())[0].system).includes("This chat is about"), "an idea room's prompt is unchanged");
});

// ── rwr-chat-actas-refuse (V8): acting as another person, document and choice chats are refused by the server ─────────────────────────────
// The sign-in workbench: A is a signed-in user (sub = A_SUB, so A's documents and A's choice run are the ones the cases above made); C is an
// admin (group research-admins) who starts a real, audited impersonation of A; B is another signed-in user. Every call carries the lab's HS256
// token. The case ids are AL1..AL7 (test-plans/rwr-chat-actas-refuse.md).
const b64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const encJ = (o: unknown) => b64u(new TextEncoder().encode(JSON.stringify(o)));
async function faToken(sub: string, groups: string[] = []): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const data = `${encJ({ alg: "HS256", typ: "JWT" })}.${encJ({ iss: FA_ISSUER, aud: FA_CLIENT, sub, iat: now, exp: now + 3600, name: sub, preferred_username: sub, groups })}`;
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(FA_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return `${data}.${b64u(new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(data))))}`;
}
const fa = async (who: string, groups: string[], method: string, path: string, body?: unknown) => {
  const headers: Record<string, string> = { "x-brain-key": FA_DOOR, "x-authentik-jwt": await faToken(who, groups), origin: FA_BASE };
  if (body !== undefined) headers["content-type"] = "application/json";
  const r = await fetch(FA_BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let json: Record<string, any> = {};
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: r.status, json, text };
};
const C_SUB = `subj-carol-admin-${run}`, B_FA = `subj-bob-fa-${run}`, ADMIN_GROUPS = ["research-admins"];
const asA = (m: string, p: string, b?: unknown) => fa(A_SUB, [], m, p, b);
const asB = (m: string, p: string, b?: unknown) => fa(B_FA, [], m, p, b);
const asC = (m: string, p: string, b?: unknown) => fa(C_SUB, ADMIN_GROUPS, m, p, b); // the admin: impersonating A while a session is open
const QM = `SUBJMARK-ASQ-${run}`; // planted in A's question (the transcript of A's document chat and of A's choice chat)
const R = "/workbench/rooms";
const countSql = async (query: string, a: unknown[]) => Number((await sql<{ n: number }>(query, a))[0].n);
const entriesOf = (ids: string[]) => countSql(`SELECT count(*) AS n FROM public.workspace_room_entries WHERE room_id = ANY($1::uuid[])`, [ids]);

// opens the rooms A will be refused: A's document room and A's choice room, each with one planted exchange; returns their ids
async function actasFixture() {
  assert(FA_BASE && FA_DOOR && FA_SECRET, "the sign-in workbench is part of the lab (SUBJ_TEST_FA_*)");
  await fixture();
  await docFixture();
  assertEquals((await asA("GET", "/workbench/auth/me")).json.signed_in, true);
  await asB("GET", "/workbench/auth/me");
  assertEquals((await asC("GET", "/workbench/auth/me")).json.admin, true);
  const doc = await asA("POST", R, { subject_kind: "document", subject_id: docs.a.id });
  assert(doc.status === 200 || doc.status === 201, `A opens her own document room: ${doc.text}`);
  const choice = await asA("POST", R, { subject_kind: "choice", subject_id: fx.runA });
  assert(choice.status === 200 || choice.status === 201, `A opens her own choice room: ${choice.text}`);
  const lib = await asA("POST", R, { subject_kind: "library" });
  assert(lib.status === 200 || lib.status === 201, lib.text);
  // the rooms may already hold the earlier cases' exchanges (the same owner, the same subjects): plant the marker unless it is there
  const planted = async (room: string) => JSON.stringify((await asA("GET", `${R}/${room}`)).json.entries ?? []).includes(QM);
  for (const room of [doc.json.room.id, choice.json.room.id]) {
    if (!await planted(room)) assertEquals((await asA("POST", `${R}/${room}/chat`, { text: `what does this say? ${QM}` })).status, 201);
  }
  return { doc: doc.json.room.id as string, choice: choice.json.room.id as string, lib: lib.json.room.id as string };
}
// C acts as A for the duration of fn; ALWAYS ended (a left-open session would colour the next case)
async function actingAsA<T>(fn: () => Promise<T>): Promise<T> {
  const start = await asC("POST", "/workbench/auth/impersonate", { sub: A_SUB, reason: "rwr-chat-actas-refuse lab: act-as probe" });
  assertEquals(start.status, 200, start.text);
  try {
    const me = await asC("GET", "/workbench/auth/me");
    assert(me.json.impersonating, `C is impersonating: ${me.text}`);
    return await fn();
  } finally {
    await asC("POST", "/workbench/auth/impersonate/end", {});
  }
}

t("AL1 (acc 1, 5) open and read: C acting as A cannot open A's document or choice room nor read them by id; the refusal is B's and a missing room's, byte for byte; the transcript is nowhere in what C is given", async () => {
  const rm = await actasFixture();
  const own = await asA("GET", `${R}/${rm.doc}`);
  assertEquals(own.status, 200, "A, unchanged");
  assert(own.text.includes(QM) && own.json.entries.length >= 2, "A reads her transcript, entries present");
  const missing = await asB("GET", `${R}/${uuid()}`);
  assertEquals(missing.status, 404);
  const bDoc = await asB("POST", R, { subject_kind: "document", subject_id: docs.a.id });
  const bChoice = await asB("POST", R, { subject_kind: "choice", subject_id: fx.runA });
  const bRead = [await asB("GET", `${R}/${rm.doc}`), await asB("GET", `${R}/${rm.choice}`)];
  const seen: string[] = [];
  await actingAsA(async () => {
    const cDoc = await asC("POST", R, { subject_kind: "document", subject_id: docs.a.id });
    const cChoice = await asC("POST", R, { subject_kind: "choice", subject_id: fx.runA });
    assertEquals([cDoc.status, cDoc.text], [bDoc.status, bDoc.text], "open document: B's refusal");
    assertEquals([cChoice.status, cChoice.text], [bChoice.status, bChoice.text], "open choice: B's refusal");
    const cRead = [await asC("GET", `${R}/${rm.doc}`), await asC("GET", `${R}/${rm.choice}`)];
    for (const r of cRead) assertEquals([r.status, r.text], [missing.status, missing.text], "read by id: a missing room's answer");
    for (const r of bRead) assertEquals([r.status, r.text], [missing.status, missing.text], "B reads as before");
    seen.push(cDoc.text, cChoice.text, ...cRead.map((r) => r.text));
    // a malformed id stays what it was
    const badC = await asC("GET", `${R}/not-a-uuid`), badB = await asB("GET", `${R}/not-a-uuid`);
    assertEquals([badC.status, badC.text], [badB.status, badB.text]);
    assertEquals((await asC("POST", R, { subject_kind: "document", subject_id: "nope" })).status, 400);
  });
  const all = seen.join("\n");
  assert(!all.includes(QM) && !all.includes(M.aDoc) && !all.includes(M.choice), "no marker in anything C was given");
  assertEquals((await asA("GET", `${R}/${rm.doc}`)).status, 200, "A still reads after the impersonation ended");
});

t("AL2 (acc 2) ask, propose and scope: refused with a missing room's 404; no model call, nothing written, the document text and A's changes unchanged; A can still ask and propose", async () => {
  const rm = await actasFixture();
  const textBefore = await textOf(A, docs.a.path);
  const changesBefore = (await asA("GET", `${D}/changes?path=${q(docs.a.path)}`)).json.changes?.length ?? 0;
  const entriesBefore = await entriesOf([rm.doc, rm.choice]);
  const missingChat = await asB("POST", `${R}/${uuid()}/chat`, { text: "x" });
  const missingProp = await asB("POST", `${R}/${uuid()}/propose`, { title: "t", proposed_text: "x" });
  const missingScope = await asB("PUT", `${R}/${uuid()}/scope`, { enabled: false, sources: [] });
  assertEquals([missingChat.status, missingProp.status, missingScope.status], [404, 404, 404]);
  await reset();
  await actingAsA(async () => {
    for (const room of [rm.doc, rm.choice]) {
      const c = await asC("POST", `${R}/${room}/chat`, { text: `ask more ${QM}` });
      assertEquals([c.status, c.text], [missingChat.status, missingChat.text], `chat ${room}`);
      const p = await asC("POST", `${R}/${room}/propose`, { title: "Rewrite", proposed_text: "REWRITTEN BY C" });
      assertEquals([p.status, p.text], [missingProp.status, missingProp.text], `propose ${room}`);
      const s = await asC("PUT", `${R}/${room}/scope`, { enabled: false, sources: [] });
      assertEquals([s.status, s.text], [missingScope.status, missingScope.text], `scope ${room}`);
    }
  });
  assertEquals((await stubLog()).length, 0, "the stub gateway's log shows no model call");
  assertEquals(await entriesOf([rm.doc, rm.choice]), entriesBefore, "nothing written to workspace_room_entries");
  assertEquals(await textOf(A, docs.a.path), textBefore, "the document text is unchanged");
  assertEquals((await asA("GET", `${D}/changes?path=${q(docs.a.path)}`)).json.changes?.length ?? 0, changesBefore, "no proposed change was created for A");
  // A, unchanged: asks in both rooms, and proposes
  await reset();
  assertEquals((await asA("POST", `${R}/${rm.doc}/chat`, { text: "and again?" })).status, 201);
  assertEquals((await asA("POST", `${R}/${rm.choice}/chat`, { text: "and again?" })).status, 201);
  assertEquals((await stubLog()).length, 2);
  const proposed = textBefore.replace(M.aDoc, "REWRITTEN-BY-A");
  assertEquals((await asA("POST", `${R}/${rm.doc}/propose`, { title: "A's rewrite", proposed_text: proposed })).status, 201);
  assertEquals(await textOf(A, docs.a.path), textBefore, "a proposal does not move the text");
});

t("AL3 (acc 3) the choice kind: with the lab-only choice fixture, C acting as A is refused the choice room exactly as for a document and A is not (A: its question and options are the context)", async () => {
  const rm = await actasFixture();
  await reset();
  const a = await asA("POST", `${R}/${rm.choice}/chat`, { text: "what are the options?" });
  assertEquals(a.status, 201, a.text);
  assert(String((await stubLog())[0].system).includes(M.choice), "A's choice chat reads A's choice");
  await reset();
  await actingAsA(async () => {
    const r = await asC("POST", `${R}/${rm.choice}/chat`, { text: "what are the options?" });
    assertEquals(r.status, 404);
    assert(!r.text.includes(M.choice));
    const open = await asC("POST", R, { subject_kind: "choice", subject_id: fx.runA });
    assertEquals([open.status, open.json.error], [404, "no such choice"]);
  });
  assertEquals((await stubLog()).length, 0);
});

t("AL4 (acc 4) list: acting as A the list holds no document and no choice room; the filter is in SQL before the limit; A's list holds them; library, idea, session and source rooms are listed to both", async () => {
  const rm = await actasFixture();
  const extra: string[] = [];
  try {
    // 105 NEWER document rooms of A's, and one idea, session and source room: a filter after the 100-row limit would hide everything else
    for (let i = 0; i < 105; i++) {
      extra.push((await sql<{ id: string }>(`INSERT INTO public.workspace_rooms (owner_sub, subject_kind, subject_id, updated_at) VALUES ($1, 'document', $2::uuid, now() + interval '1 day') RETURNING id::text`, [A_SUB, uuid()]))[0].id);
    }
    for (const kind of ["idea", "session", "source"]) {
      extra.push((await sql<{ id: string }>(`INSERT INTO public.workspace_rooms (owner_sub, subject_kind, subject_id) VALUES ($1, $2, $3::uuid) RETURNING id::text`, [A_SUB, kind, uuid()]))[0].id);
    }
    const mine = (await asA("GET", R)).json.rooms as { id: string; subject: { kind: string } }[];
    assertEquals(mine.length, 100);
    assert(mine.some((r) => r.subject.kind === "document"), "A's own list holds document rooms, as before");
    const want = (await sql<{ id: string }>(`SELECT id::text FROM public.workspace_rooms WHERE owner_sub = $1 AND subject_kind NOT IN ('document', 'choice') ORDER BY updated_at DESC LIMIT 100`, [A_SUB])).map((r) => r.id);
    assert(want.length >= 4 && want.includes(rm.lib));
    await actingAsA(async () => {
      const got = (await asC("GET", R)).json.rooms as { id: string; subject: { kind: string } }[];
      assert(got.every((r) => r.subject.kind !== "document" && r.subject.kind !== "choice"), "no document and no choice room");
      assertEquals(got.map((r) => r.id), want, "the rest, count and order unchanged, the limit applied after the filter");
      assert(got.some((r) => r.id === rm.lib), "the library room is listed");
    });
    await sql(`DELETE FROM public.workspace_rooms WHERE id = ANY($1::uuid[]) AND subject_kind = 'document'`, [extra]);
    const mine2 = (await asA("GET", R)).json.rooms as { id: string }[];
    assert(mine2.some((r) => r.id === rm.doc) && mine2.some((r) => r.id === rm.choice), "A lists her document and choice rooms");
  } finally {
    await sql(`DELETE FROM public.workspace_rooms WHERE id = ANY($1::uuid[])`, [extra]);
  }
});

t("AL5 (acc 5) two identities, no tell: B opening, reading, asking in and proposing on A's rooms gets the refusal it got before; C's is byte-identical; a header and the default identity acting as themselves are not refused", async () => {
  const rm = await actasFixture();
  const routes: [string, string, unknown][] = [["GET", `${R}/${rm.doc}`, undefined], ["POST", `${R}/${rm.doc}/chat`, { text: "q" }], ["POST", `${R}/${rm.doc}/propose`, { title: "t", proposed_text: "x" }], ["PUT", `${R}/${rm.doc}/scope`, { enabled: false, sources: [] }]];
  const b = await Promise.all(routes.map(([m, p, body]) => asB(m, p, body)));
  for (const r of b) assertEquals(r.status, 404);
  await actingAsA(async () => {
    for (let i = 0; i < routes.length; i++) {
      const c = await asC(routes[i][0], routes[i][1], routes[i][2]);
      assertEquals([c.status, c.text], [b[i].status, b[i].text], `${routes[i][0]} ${routes[i][1]}`);
    }
  });
  // not acting as another person: the header identity and the default identity read their own document room as before
  const own = await rooms(B, "document", docs.b.id);
  assert(own.status === 200 || own.status === 201, `a header identity's own document room: ${own.text}`);
  assertEquals((await call(BASE, B, "GET", `/workbench/rooms/${own.json.room.id}`)).status, 200);
  assertEquals((await call(BASE, A, "GET", `/workbench/rooms/${(await rooms(A, "document", docs.a.id)).json.room.id}`)).status, 200);
});

t("AL6 (acc 6) the refusal and the impersonation leave nothing private on a shared surface: the marker is in no shared row, no audit row, no stored context; the impersonation is audited", async () => {
  const rm = await actasFixture();
  await actingAsA(async () => {
    await asC("GET", `${R}/${rm.doc}`);
  });
  const n = await countSql(
    `SELECT (SELECT count(*) FROM public.sources WHERE title LIKE '%SUBJMARK-ASQ-%' OR content LIKE '%SUBJMARK-ASQ-%')
          + (SELECT count(*) FROM public.source_chunks WHERE content LIKE '%SUBJMARK-ASQ-%')
          + (SELECT count(*) FROM public.admin_audit WHERE route LIKE '%SUBJMARK-%' OR reason LIKE '%SUBJMARK-%')
          + (SELECT count(*) FROM public.workspace_room_entries WHERE (context::text LIKE '%SUBJMARK-ASQ-%' OR meta::text LIKE '%SUBJMARK-ASQ-%')) AS n`, []);
  assertEquals(n, 0);
  const aud = await countSql(`SELECT count(*) AS n FROM public.admin_audit WHERE actor_sub = $1 AND subject_sub = $2 AND action = 'impersonate.start'`, [C_SUB, A_SUB]);
  assert(aud >= 1, "the impersonation is audited");
});

t("AL7 library chat under act-as is unchanged by this item (the room opens as before)", async () => {
  const rm = await actasFixture();
  await actingAsA(async () => {
    const lib = await asC("POST", R, { subject_kind: "library" });
    assert(lib.status === 200 || lib.status === 201, lib.text);
    assertEquals(lib.json.room.id, rm.lib);
  });
});
