// deno test src/rooms/subjects_test.ts - the chat subjects, pure (rwr-chat-subjects-api, slot 800). A fake database stands in for the
// real one: it answers each query by what the SQL names (the subject it is keyed by), so these tests prove the CODE asks for the caller's
// rows only and never reads past a refusal. The lab half (the real database, two identities, the stub gateway) is
// src/rooms/subjects_integration_test.ts. Runs in the image's build test gate.
import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1";
import type { Db } from "../contracts/db.ts";
import type { Identity } from "../middleware/identity.ts";
import {
  CHAT_NOT_LOCAL, chatCall, chatConfigFromEnv, ChatRefused, type ContextPassage, isPrivateContext,
} from "./chat.ts";
import { parseSubject, RoomError, setScope, SCOPE_KINDS } from "./repo.ts";
import {
  checkSubject, citationsGoTo, contextForSubject, documentReferences, type Eligibility, keywordsOf, LIBRARY_ID, NEW_KINDS, NO_SUCH, pickWindows,
  SUBJECT_KINDS, SubjectRefused, windowsOf,
} from "./subjects.ts";

const A: Identity = { sub: "alice", actor: "alice", name: "A", key: "ka", kind: "default", admin: false, impersonating: null };
const B: Identity = { sub: "bob", actor: "bob", name: "B", key: "kb", kind: "header", admin: false, impersonating: null };
const ID = "a1000000-0000-4000-8000-000000000001";
const MARK = "PrivateMarkerA7731";

// A fake database: `rules` are tried in order; the first whose `when` matches the SQL answers. Every query is recorded.
interface Rule { when: RegExp; rows: (args: unknown[], sql: string) => unknown[] }
function fakeDb(rules: Rule[]): Db & { log: { sql: string; args: unknown[] }[] } {
  const log: { sql: string; args: unknown[] }[] = [];
  const db = {
    log,
    query: (sql: string, args: unknown[] = []) => {
      log.push({ sql, args });
      for (const r of rules) if (r.when.test(sql)) return Promise.resolve(r.rows(args, sql) as never[]);
      return Promise.resolve([] as never[]);
    },
    tx: (fn: (d: Db) => Promise<unknown>) => fn(db),
  };
  return db as never;
}
const NO_EL: Eligibility = { privateSources: false, thoughts: false };
const YES_EL: Eligibility = { privateSources: true, thoughts: true };
const emb = () => Promise.resolve([1, 0, 0]);

Deno.test("S0 subject kinds: six, the new four are the slot-800 kinds, the library is one nil-uuid room per person", () => {
  assertEquals([...SUBJECT_KINDS], ["idea", "session", "document", "library", "choice", "source"]);
  assertEquals([...NEW_KINDS], ["document", "library", "choice", "source"]);
  assertEquals(parseSubject({ subject_kind: "library", subject_id: ID }), { kind: "library", id: LIBRARY_ID }, "the library's id is fixed whatever the request says");
  assertEquals(parseSubject({ subject_kind: "library" }), { kind: "library", id: LIBRARY_ID });
  for (const k of ["document", "choice", "source"]) assertEquals(parseSubject({ subject_kind: k, subject_id: ID.toUpperCase() }), { kind: k, id: ID });
  for (const b of [{ subject_kind: "document" }, { subject_kind: "source", subject_id: "nope" }, { subject_kind: "page", subject_id: ID }, { subject_kind: 5, subject_id: ID }]) {
    let e: unknown;
    try { parseSubject(b as never); } catch (x) { e = x; }
    assert(e instanceof RoomError && e.status === 400, JSON.stringify(b));
  }
});

Deno.test("S1 a library chat never cites another person's private item: the private reads are keyed by the caller, and only when the caller may see private views", async () => {
  // the database holds A's private source chunk and A's thought; a call keyed by anyone else gets nothing, as the real functions do
  const mine = (sub: unknown) => sub === "alice";
  const db = fakeDb([
    { when: /owner_private_has_sources/, rows: (a) => [{ yes: mine(a[0]) }] },
    { when: /owner_private_source_knn/, rows: (a) => mine(a[0]) ? [{ source_id: "b0000000-0000-4000-8000-000000000001", title: "mine", kind: "email", created_at: "", idx: 0, snippet: MARK, score: 0.9 }] : [] },
    { when: /owner_private_thoughts_search/, rows: (a) => mine(a[0]) ? [{ thought_id: "7", title: "my thought", snippet_src: MARK + " thought", created_at: "" }] : [] },
    { when: /FROM public\.source_chunks/, rows: () => [{ source_id: "c0000000-0000-4000-8000-000000000001", chunk: 0, held: false, title: "shared", text: "shared text" }] },
  ]);
  const deps = { db, embed: emb, privateEmbed: emb };
  const room = { subject_kind: "library" as const, subject_id: LIBRARY_ID, scope_enabled: false, scope_sources: [] };
  const forA = await contextForSubject(deps, room, "anything at all", A, YES_EL);
  assert(forA.some((p) => p.text.includes(MARK) && p.private && p.kind === "private_source"), "A sees their own private source");
  assert(forA.some((p) => p.kind === "thought" && p.private), "A sees their own thought");
  const forB = await contextForSubject(deps, room, "anything at all", B, YES_EL);
  assert(!JSON.stringify(forB).includes(MARK), "B's context never carries A's marker: " + JSON.stringify(forB));
  assertEquals(forB.map((p) => p.kind), ["source"], "B reads shared knowledge only");
  const askedFor = db.log.filter((q) => /owner_private/.test(q.sql)).map((q) => q.args[0]);
  assert(askedFor.every((s) => s === "alice" || s === "bob"), "every private read names the caller's subject: " + askedFor);
  assert(db.log.every((q) => !/WHERE[^;]*owner_sub\s*<>/.test(q.sql)), "no query reads other people's rows to filter them afterwards");
});

Deno.test("S1b a caller who may not see private views (a header identity, a service, no sign-in rules met) never has private context, and the private functions are not even called", async () => {
  const db = fakeDb([
    { when: /FROM public\.source_chunks/, rows: () => [{ source_id: "c0000000-0000-4000-8000-000000000001", chunk: 0, held: false, title: "shared", text: "shared text" }] },
  ]);
  const room = { subject_kind: "library" as const, subject_id: LIBRARY_ID, scope_enabled: false, scope_sources: [] };
  const out = await contextForSubject({ db, embed: emb, privateEmbed: emb }, room, "q q q", B, NO_EL);
  assertEquals(out.map((p) => [p.kind, p.private]), [["source", false]]);
  assertEquals(db.log.filter((q) => /owner_private|inlet_private/.test(q.sql)).length, 0);
  // a service identity is never an owner even when eligible by mode
  const svc: Identity = { ...A, sub: "service:mcp", actor: "service:mcp", kind: "service" };
  const o2 = await contextForSubject({ db, embed: emb, privateEmbed: emb }, room, "q q q", svc, YES_EL);
  assertEquals(o2.every((p) => !p.private), true);
  assertEquals(db.log.filter((q) => /owner_private|inlet_private/.test(q.sql)).length, 0);
});

Deno.test("S1c library scope: ON with an EMPTY list reads nothing (not the library, not the person's own items); a list reads only the listed sources and no thoughts", async () => {
  const db = fakeDb([
    { when: /owner_private_has_sources/, rows: () => [{ yes: true }] },
    { when: /owner_private_source_knn/, rows: () => [
      { source_id: "b0000000-0000-4000-8000-000000000001", title: "listed", kind: "email", created_at: "", idx: 0, snippet: "listed one", score: 1 },
      { source_id: "b0000000-0000-4000-8000-000000000002", title: "other", kind: "email", created_at: "", idx: 0, snippet: "not listed", score: 1 },
    ] },
    { when: /owner_private_thoughts_search/, rows: () => [{ thought_id: "7", title: "t", snippet_src: "thought", created_at: "" }] },
    { when: /FROM public\.source_chunks/, rows: () => [] },
  ]);
  const base = { subject_kind: "library" as const, subject_id: LIBRARY_ID };
  const none = await contextForSubject({ db, embed: () => Promise.reject(new Error("embedded")), privateEmbed: () => Promise.reject(new Error("embedded")) },
    { ...base, scope_enabled: true, scope_sources: [] }, "q q q", A, YES_EL);
  assertEquals(none, []);
  assertEquals(db.log.length, 0, "nothing was read");
  const some = await contextForSubject({ db, embed: emb, privateEmbed: emb }, { ...base, scope_enabled: true, scope_sources: ["b0000000-0000-4000-8000-000000000001"] }, "composting notes", A, YES_EL); // a 4+ character word, so a thought search WOULD run if scope did not stop it
  assertEquals(some.map((p) => p.text), ["listed one"]);
});

Deno.test("S2 a document chat reads that document's listing for its OWNER only; another person's id is the one refusal", async () => {
  const mineRow = { id: ID, path: "documents/ka/x.md", title: "X", updated_at: "", refinery_id: null, owner_sub: "alice" };
  const db = fakeDb([{ when: /FROM public\.user_document_listings WHERE id/, rows: () => [mineRow] }]);
  const info = await checkSubject(db, "document", ID, A, NO_EL);
  assertEquals([info.title, info.private], ["X", true]);
  const e = await assertRejects(() => checkSubject(db, "document", ID, B, NO_EL), SubjectRefused);
  const gone = await assertRejects(() => checkSubject(fakeDb([]), "document", ID, A, NO_EL), SubjectRefused);
  const bad = await assertRejects(() => checkSubject(db, "document", "not-a-uuid", A, NO_EL), SubjectRefused);
  assertEquals([e.message, gone.message, bad.message], [NO_SUCH.document, NO_SUCH.document, NO_SUCH.document], "not yours, missing and malformed read the same");
  assertEquals(e.kind, gone.kind);
});

Deno.test("S2b a document's references: hidden sources and other people's held sources are left out; the person's own held source is private", async () => {
  const S = (n: number) => `d000000${n}-0000-4000-8000-000000000000`;
  const refs = [S(1), S(2), S(3), S(4)].map((s, i) => ({ source_id: s, quote: `quote ${i + 1}`, chunk_idx: i }));
  const db = fakeDb([
    { when: /FROM public\.reference_holders/, rows: () => refs },
    { when: /retraction_committed_at IS NOT NULL/, rows: () => [{ id: S(2) }] }, // hiddenSourceIds: source 2 is suppressed
    // the row filter alone is not trusted: the fake answers the hidden source's row too, so the hidden check must drop it
    { when: /FROM public\.sources s WHERE s\.id = ANY/, rows: () => [{ id: S(1), title: "shared one" }, { id: S(2), title: "hidden one" }] },
    // the fake honours the SQL's own owner clause: without `i.owner_sub = $2` it would answer every caller (as the real table would)
    { when: /FROM public\.held_sources h JOIN public\.ideas i/, rows: (a, sql) => (/i\.owner_sub = \$2/.test(sql) ? a[1] === "alice" : true) ? [{ id: S(3), title: "my held" }] : [] },
  ]);
  const forA = await documentReferences(db, "documents/ka/x.md", A, 8);
  assertEquals(forA.map((p) => [p.text, p.private ?? false, p.held]), [["quote 1", false, false], ["quote 3", true, true]], "2 is hidden, 4 is nobody's we may read");
  const forB = await documentReferences(db, "documents/ka/x.md", B, 8);
  assertEquals(forB.map((p) => p.text), ["quote 1"], "B never gets A's held source");
  assertEquals(await documentReferences(db, "p", A, 0), []);
});

Deno.test("S2d thought search is asked per distinctive word, never with the whole question", async () => {
  const asked: string[] = [];
  const db = fakeDb([
    { when: /owner_private_thoughts_search/, rows: (a) => { asked.push(String(a[1])); return [{ thought_id: String(asked.length), title: "t", snippet_src: "s " + a[1], created_at: "" }]; } },
    { when: /FROM public\.source_chunks/, rows: () => [] },
  ]);
  const room = { subject_kind: "library" as const, subject_id: LIBRARY_ID, scope_enabled: false, scope_sources: [] };
  const out = await contextForSubject({ db, embed: emb }, room, "what did I write about composting gardens in spring?", A, { privateSources: false, thoughts: true });
  assertEquals(asked, ["composting", "gardens", "spring"]);
  assertEquals(out.filter((p) => p.kind === "thought").length, 3);
  assertEquals(keywordsOf("a an of to", 3), []);
});

Deno.test("S2c document windows: the most relevant windows in order, the first ones when nothing matches, none longer than the cap", () => {
  const text = ["# Title", "", "alpha beta gamma", "", "delta epsilon", "", "needle haystack needle", "x".repeat(3000)].join("\n");
  const w = windowsOf(text, 1200);
  assert(w.length >= 3 && w.every((x) => x.length <= 1200));
  assertEquals(pickWindows(["alpha", "needle here", "gamma"], "the needle please", 1).map((x) => x.text), ["needle here"]);
  assertEquals(pickWindows(["a1", "b2", "c3"], "zzzz", 2).map((x) => x.idx), [0, 1]);
  assertEquals(pickWindows([], "q", 3), []);
});

Deno.test("S3 a choice chat is the run's OWNER's: the prompt join names the caller; another person, a run with no choice and a malformed id are one refusal", async () => {
  const ev = { payload: { question: "Which way?", options: [{ label: "Left", looks_into: "the left", pick_if: "you like left" }, { label: "Right", looks_into: "r", pick_if: "p" }] } };
  const db = fakeDb([
    { when: /JOIN public\.research_prompts p/, rows: (a, sql) => (/p\.owner_sub = \$2/.test(sql) ? a[1] === "alice" : true) ? [{ status: "running", prompt: "the question " + MARK }] : [] },
    { when: /research_job_events e WHERE e\.job_id/, rows: () => [ev] },
  ]);
  const info = await checkSubject(db, "choice", ID, A, NO_EL);
  assertEquals([info.title, info.private], ["Which way?", true]);
  const cs = await assertRejects(() => checkSubject(db, "choice", ID, B, NO_EL), SubjectRefused);
  const none = await assertRejects(() => checkSubject(fakeDb([{ when: /JOIN public\.research_prompts p/, rows: () => [{ status: "x", prompt: "y" }] }]), "choice", ID, A, NO_EL), SubjectRefused);
  const bad = await assertRejects(() => checkSubject(db, "choice", "zzz", A, NO_EL), SubjectRefused);
  assertEquals(new Set([cs.message, none.message, bad.message]).size, 1);
  const ctx = await contextForSubject({ db, embed: emb }, { subject_kind: "choice", subject_id: ID, scope_enabled: false, scope_sources: [] }, "q", A, NO_EL);
  assertEquals(ctx.length, 4, "the run, the choice and two options");
  assert(ctx.every((p) => p.private && p.kind === "choice"), "a choice is private context");
  assert(ctx[3].text.includes("Pick this if"));
  await assertRejects(() => contextForSubject({ db, embed: emb }, { subject_kind: "choice", subject_id: ID, scope_enabled: false, scope_sources: [] }, "q", B, NO_EL), SubjectRefused);
});

Deno.test("S4 a source chat: a shared active source is open to anyone; a private source only to its owner; the refusal is one message and never says why", async () => {
  const shared = fakeDb([
    { when: /FROM public\.sources s WHERE s\.id = \$1/, rows: () => [{ title: "Shared" }] },
    { when: /FROM public\.source_chunks/, rows: () => [{ source_id: ID, chunk: 3, held: false, title: "Shared", text: "chunk text" }] },
  ]);
  const i = await checkSubject(shared, "source", ID, B, NO_EL);
  assertEquals([i.title, i.private], ["Shared", false]);
  const ctx = await contextForSubject({ db: shared, embed: emb }, { subject_kind: "source", subject_id: ID, scope_enabled: false, scope_sources: [] }, "q", B, NO_EL);
  assertEquals(ctx.map((p) => [p.kind, p.chunk, p.private]), [["source", 3, false]]);
  // the SQL scopes the chat to the one source
  const sql = shared.log.find((q) => /source_chunks/.test(q.sql))!;
  assertEquals([sql.args[1], sql.args[2]], [true, [ID]]);

  const priv = fakeDb([
    { when: /inlet_private_source\(/, rows: (a) => a[1] === "alice" ? [{ title: "Mine", content: "first line\n" + MARK }] : [] },
  ]);
  const mine = await checkSubject(priv, "source", ID, A, YES_EL);
  assertEquals([mine.title, mine.private], ["Mine", true]);
  const refusals = [
    await assertRejects(() => checkSubject(priv, "source", ID, B, YES_EL), SubjectRefused), // another person's private source
    await assertRejects(() => checkSubject(priv, "source", ID, A, NO_EL), SubjectRefused), // the owner, but not eligible (a header identity)
    await assertRejects(() => checkSubject(fakeDb([]), "source", ID, A, YES_EL), SubjectRefused), // missing
    await assertRejects(() => checkSubject(priv, "source", "zz", A, YES_EL), SubjectRefused), // malformed
  ];
  assertEquals(new Set(refusals.map((e) => e.message)).size, 1);
  const ownCtx = await contextForSubject({ db: priv, embed: emb }, { subject_kind: "source", subject_id: ID, scope_enabled: false, scope_sources: [] }, "first", A, YES_EL);
  assert(ownCtx.length >= 1 && ownCtx.every((p) => p.private && p.kind === "private_source"));
  assert(ownCtx.some((p) => p.text.includes(MARK)));
});

Deno.test("S4c a private source chat takes only THAT source's nearest chunks, not the caller's other private sources'", async () => {
  const other = "b0000000-0000-4000-8000-0000000000ff";
  const db = fakeDb([
    { when: /inlet_private_source\(/, rows: () => [{ title: "Mine", content: "fallback text" }] },
    { when: /owner_private_source_knn/, rows: () => [
      { source_id: other, title: "other", kind: "email", created_at: "", idx: 0, snippet: "OTHER-SOURCE-CHUNK", score: 1 },
      { source_id: ID, title: "Mine", kind: "email", created_at: "", idx: 4, snippet: "MY-CHUNK", score: 1 },
    ] },
  ]);
  const ctx = await contextForSubject({ db, embed: emb, privateEmbed: emb }, { subject_kind: "source", subject_id: ID, scope_enabled: false, scope_sources: [] }, "anything", A, YES_EL);
  assertEquals(ctx.map((p) => [p.text, p.chunk]), [["MY-CHUNK", 4]]);
});

Deno.test("S4d the shared-source row read keeps the retraction filter (a retracted row is not a subject even if the row is returned)", async () => {
  const db = fakeDb([
    // the fake answers the row only when the SQL does NOT filter retracted sources, as the table would
    { when: /FROM public\.sources s WHERE s\.id = \$1/, rows: (_a, sql) => /retraction_committed_at IS NULL/.test(sql) ? [] : [{ title: "retracted" }] },
  ]);
  await assertRejects(() => checkSubject(db, "source", ID, A, NO_EL), SubjectRefused);
});

Deno.test("S3b a choice for an identity with no subject is refused (an empty owner never matches an unowned prompt)", async () => {
  const db = fakeDb([
    { when: /JOIN public\.research_prompts p/, rows: (a) => a[1] === "" ? [{ status: "x", prompt: "unowned" }] : [] },
    { when: /research_job_events e WHERE e\.job_id/, rows: () => [{ payload: { question: "Q?", options: [] } }] },
  ]);
  const nobody: Identity = { ...A, sub: "", actor: "" };
  await assertRejects(() => checkSubject(db, "choice", ID, nobody, NO_EL), SubjectRefused);
});

Deno.test("S4b a hidden (suppressed / cut loose / erased) source is not a subject, for anyone", async () => {
  const db = fakeDb([
    { when: /retraction_committed_at IS NOT NULL/, rows: () => [{ id: ID }] },
    { when: /FROM public\.sources s WHERE s\.id = \$1/, rows: () => [{ title: "was shared" }] },
  ]);
  await assertRejects(() => checkSubject(db, "source", ID, A, YES_EL), SubjectRefused);
});

Deno.test("S5 private context goes only to a local model: a not-local model is refused BEFORE any request, a local one is sent exactly once to the alias", async () => {
  const cfg = chatConfigFromEnv((k) => ({ WORKBENCH_CHAT_KEY: "sk-chat-own", WORKBENCH_CHAT_MODEL: "m" } as Record<string, string>)[k]);
  assertEquals(cfg.locality, "local");
  const priv: ContextPassage[] = [{ source_id: ID, chunk: 0, held: false, title: "t", text: MARK, kind: "document", private: true }];
  const shared: ContextPassage[] = [{ source_id: ID, chunk: 0, held: false, title: "t", text: "public", kind: "source" }];
  let calls = 0;
  const seen: string[] = [];
  const f = (u: string, i: RequestInit) => { calls++; seen.push(u + "\n" + String(i.body)); return Promise.resolve(Response.json({ choices: [{ message: { content: "ok" } }] })); };
  for (const loc of ["cloud", undefined] as const) {
    const e = await assertRejects(() => chatCall({ ...cfg, locality: loc }, [], "q", priv, f), ChatRefused);
    assertEquals([e.status, e.code, e.message], [503, "chat-not-local", CHAT_NOT_LOCAL]);
  }
  // a held source (an idea's room) is private too
  await assertRejects(() => chatCall({ ...cfg, locality: "cloud" }, [], "q", [{ ...shared[0], held: true }], f), ChatRefused);
  assertEquals(calls, 0, "no request left");
  // shared context to a not-local model is allowed (cloud-bound content is share=cloud / shared only)
  await chatCall({ ...cfg, locality: "cloud" }, [], "q", shared, f);
  assertEquals(calls, 1);
  assert(!seen.join("").includes(MARK));
  await chatCall(cfg, [], "q", priv, f);
  assertEquals(calls, 2);
  assert(seen[1].startsWith("http://llama-cpp:8080/v1/chat/completions"), seen[1].slice(0, 80));
  assert(isPrivateContext(priv) && !isPrivateContext(shared));
});

Deno.test("S6 a chat about a document, a choice or a source fixes what it reads: its scope cannot be set; idea, session and library can", async () => {
  assertEquals([...SCOPE_KINDS], ["idea", "session", "library"]);
  const db = fakeDb([{ when: /FROM public\.workspace_rooms r WHERE r\.id/, rows: () => [{ id: ID, subject_kind: "document", subject_id: ID, scope_enabled: false, scope_sources: [], draft: "", draft_updated_at: null, created_at: "", updated_at: "" }] }]);
  const e = await assertRejects(() => setScope(db, ID, { enabled: true, sources: [] }, A), RoomError);
  assertEquals(e.status, 400);
  assert(db.log.every((q) => !/UPDATE/.test(q.sql)), "nothing was written");
});

Deno.test("S7 citations go to the thing the chat is about (the library has no destination until a document is picked)", () => {
  assertEquals(citationsGoTo("document", ID), { kind: "document", id: ID });
  assertEquals(citationsGoTo("choice", ID), { kind: "run", id: ID });
  assertEquals(citationsGoTo("source", ID), { kind: "source", id: ID });
  assertEquals(citationsGoTo("idea", ID), { kind: "idea", id: ID });
  assertEquals(citationsGoTo("session", ID), { kind: "session", id: ID });
  assertEquals(citationsGoTo("library", LIBRARY_ID), { kind: "none", id: null });
});

Deno.test("S8 no subject module logs a passage, a title or a question: the only console calls are fixed strings", async () => {
  for (const f of ["subjects.ts"]) {
    const src = (await Deno.readTextFile(new URL(f, import.meta.url))).split(/\r?\n/).filter((l) => !/^\s*\/\//.test(l)).join("\n");
    assert(!/console\.(log|error|warn|info|debug)/.test(src), `${f} writes to the console`);
  }
});
