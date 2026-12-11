// deno test --allow-env --allow-read --allow-net src/rooms/actas_test.ts - rwr-chat-actas-refuse (V8): while an administrator acts as another
// person, a chat about that person's DOCUMENT or CHOICE is refused by the server on every route with the same 404 as a room that is not
// theirs, and the list hides those rooms in SQL before the LIMIT. Pure: a fake database that models the room table's visibility clause
// by the SQL text it is sent (a mutant that drops the clause from the SQL sees the rows come back). The real database half, with a real
// audited impersonation, is src/rooms/subjects_integration_test.ts (cases AS1-AS8). Mutants: contract-test/chat-subjects-mutants.json (AS*).
import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1";
import { Hono } from "hono";
import type { Db } from "../contracts/db.ts";
import type { Identity } from "../middleware/identity.ts";
import { chatConfigFromEnv } from "./chat.ts";
import { actingAsAnother, checkSubject, contextForSubject, type Eligibility, LIBRARY_ID, SubjectRefused } from "./subjects.ts";
import { roomsRouter } from "../routes/rooms.ts";
import { appendExchange, entries, history, listRooms, roomOf } from "./repo.ts";

const ALICE = "alice-sub";
const base = { name: "n", key: "k", admin: false, impersonating: null } as const;
// A: the person, signed in. B: another ordinary user. C: an admin impersonating A (the real shape: sub = A, actor = C, impersonating set).
const A: Identity = { ...base, sub: ALICE, actor: ALICE, kind: "user" };
const B: Identity = { ...base, sub: "bob-sub", actor: "bob-sub", kind: "user" };
const C: Identity = { ...base, sub: ALICE, actor: "carol-admin", kind: "user", admin: true, impersonating: { reason: "lab", since: "2026-12-10T00:00:00Z" } };
// the two facts alone, each on its own: impersonating set with actor === sub; actor !== sub with nothing in impersonating (an on-behalf call)
const C_IMP_ONLY: Identity = { ...base, sub: ALICE, actor: ALICE, kind: "user", impersonating: { reason: "x", since: "y" } };
const C_ACTOR_ONLY: Identity = { ...base, sub: ALICE, actor: "service:mcp", kind: "on-behalf" };
// NOT acting as another person, whatever their kind: a header identity, the default identity, a service key, each acting as themselves
const SELF_HEADER: Identity = { ...base, sub: ALICE, actor: ALICE, kind: "header" };
const SELF_DEFAULT: Identity = { ...base, sub: ALICE, actor: ALICE, kind: "default" };
const SELF_SERVICE: Identity = { ...base, sub: "service:x", actor: "service:x", kind: "service" };
// acting as another person with a kind that is NOT "user": the act-as test is never keyed on the kind
const C_HEADER_KIND: Identity = { ...base, sub: ALICE, actor: "carol-admin", kind: "header" };

const DOC = "d1000000-0000-4000-8000-000000000001";
const RUN = "e1000000-0000-4000-8000-000000000002";
const MARK = "ACTASMARK-planted-in-the-transcript";
const NO_EL: Eligibility = { privateSources: false, thoughts: false };

Deno.test("AS1 actingAsAnother: impersonating set OR actor !== sub; never keyed on the kind", () => {
  for (const [who, want] of [[A, false], [B, false], [C, true], [C_IMP_ONLY, true], [C_ACTOR_ONLY, true], [C_HEADER_KIND, true],
    [SELF_HEADER, false], [SELF_DEFAULT, false], [SELF_SERVICE, false]] as [Identity, boolean][]) {
    assertEquals(actingAsAnother(who), want, JSON.stringify([who.kind, who.sub, who.actor, !!who.impersonating]));
  }
});

// a database that fails the test when ANY query reaches it
function noQueries(): Db & { n: number } {
  const db = {
    n: 0,
    query: () => { db.n++; return Promise.reject(new Error("a query was issued for an acting-as caller")); },
    tx: () => { db.n++; return Promise.reject(new Error("a transaction was opened for an acting-as caller")); },
  };
  return db as never;
}

Deno.test("AS2 choice: an acting-as caller is refused BEFORE any query (the fake database fails the test if one is issued); the same refusal as another person", async () => {
  for (const who of [C, C_IMP_ONLY, C_ACTOR_ONLY, C_HEADER_KIND]) {
    const db = noQueries();
    const e = await assertRejects(() => checkSubject(db, "choice", RUN, who, NO_EL), SubjectRefused);
    assertEquals(e.message, "no such choice");
    const ctx = await assertRejects(() => contextForSubject({ db, embed: () => Promise.resolve([1]) }, { subject_kind: "choice", subject_id: RUN, scope_enabled: false, scope_sources: [] }, "q", who, NO_EL), SubjectRefused);
    assertEquals(ctx.message, e.message);
    assertEquals(db.n, 0, "no SQL is sent for an acting-as caller");
  }
});

Deno.test("AS3 document: an acting-as caller is refused BEFORE any query, for the check and for the context", async () => {
  for (const who of [C, C_IMP_ONLY, C_ACTOR_ONLY, C_HEADER_KIND]) {
    const db = noQueries();
    const e = await assertRejects(() => checkSubject(db, "document", DOC, who, NO_EL), SubjectRefused);
    assertEquals(e.message, "no such document");
    await assertRejects(() => contextForSubject({ db, embed: () => Promise.resolve([1]) }, { subject_kind: "document", subject_id: DOC, scope_enabled: false, scope_sources: [] }, "q", who, NO_EL), SubjectRefused);
    assertEquals(db.n, 0);
  }
});

Deno.test("AS4 source-text pin: the act-as refusal is the FIRST statement of choiceFor and of ownDocument (a later choice store cannot reopen it without a red test)", async () => {
  const src = (await Deno.readTextFile(new URL("subjects.ts", import.meta.url))).replace(/\r\n/g, "\n");
  for (const [fn, kind] of [["choiceFor", "choice"], ["ownDocument", "document"]] as const) {
    const m = new RegExp(`async function ${fn}\\([^)]*\\)[^{]*\\{\\n([^\\n]*)\\n`).exec(src);
    assert(m, `${fn} not found`);
    assertEquals(m![1].trim(), `if (actingAsAnother(who)) throw new SubjectRefused("${kind}");`, `${fn}'s first statement`);
  }
  assert(/export function actingAsAnother\(who: Identity\): boolean \{\n\s*return !!who\.impersonating \|\| who\.actor !== who\.sub;\n\}/.test(src), "the one helper, keyed on the two facts only");
  assertEquals((src.match(/actingAsAnother\(/g) ?? []).length >= 3, true);
});

// -- the router, over a fake database that models the visibility clause by the SQL text -----------------------------------------------
interface Room { id: string; owner_sub: string; subject_kind: string; subject_id: string; updated_at: number }
const HIDE_RE = /\$(\d+)::boolean = false OR r\.subject_kind NOT IN \('document', 'choice'\)/;
const hides = (sql: string, args: unknown[]) => {
  const m = HIDE_RE.exec(sql);
  return !!m && args[Number(m[1]) - 1] === true;
};
const PRIVATE = ["document", "choice"];
const rid = (n: number) => `c${String(n).padStart(7, "0")}-0000-4000-8000-000000000000`;

function world() {
  const log: { sql: string; args: unknown[] }[] = [];
  const rooms: Room[] = [
    { id: rid(1), owner_sub: ALICE, subject_kind: "document", subject_id: DOC, updated_at: 1000 },
    { id: rid(2), owner_sub: ALICE, subject_kind: "choice", subject_id: RUN, updated_at: 1001 },
    { id: rid(3), owner_sub: ALICE, subject_kind: "library", subject_id: LIBRARY_ID, updated_at: 1 },
    { id: rid(4), owner_sub: ALICE, subject_kind: "source", subject_id: "f1000000-0000-4000-8000-000000000004", updated_at: 2 },
    { id: rid(5), owner_sub: ALICE, subject_kind: "idea", subject_id: "f1000000-0000-4000-8000-000000000005", updated_at: 3 },
    { id: rid(6), owner_sub: ALICE, subject_kind: "session", subject_id: "f1000000-0000-4000-8000-000000000006", updated_at: 4 },
  ];
  // 105 newer document rooms: a filter applied AFTER the 100-row limit would leave the list empty of the others
  for (let i = 0; i < 105; i++) rooms.push({ id: rid(100 + i), owner_sub: ALICE, subject_kind: "document", subject_id: `d2000000-0000-4000-8000-${String(i).padStart(12, "0")}`, updated_at: 5000 + i });
  const entries: { room_id: string; seq: number; kind: string; body: string }[] = [
    { room_id: rid(1), seq: 1, kind: "user", body: `what is in it? ${MARK}` }, { room_id: rid(1), seq: 2, kind: "assistant", body: `answer ${MARK}` },
    { room_id: rid(2), seq: 1, kind: "user", body: `which branch? ${MARK}` },
  ];
  const visible = (r: Room | undefined, sub: unknown, sql: string, args: unknown[]) => !!r && r.owner_sub === sub && !(hides(sql, args) && PRIVATE.includes(r.subject_kind));
  const roomRow = (r: Room) => ({ id: r.id, subject_kind: r.subject_kind, subject_id: r.subject_id, scope_enabled: false, scope_sources: [], draft: "", draft_updated_at: null, created_at: "t", updated_at: "t" });
  const db: Db = {
    query: (sql: string, args: unknown[] = []) => {
      log.push({ sql, args });
      let out: unknown[] = [];
      if (/FROM public\.workspace_rooms r WHERE r\.owner_sub = \$1[\s\S]*ORDER BY r\.updated_at DESC LIMIT \$(\d+)/.test(sql)) {
        const lim = Number(args[Number(/LIMIT \$(\d+)/.exec(sql)![1]) - 1]);
        out = rooms.filter((r) => visible(r, args[0], sql, args)).sort((a, b) => b.updated_at - a.updated_at).slice(0, lim).map(roomRow);
      } else if (/FROM public\.workspace_rooms r WHERE r\.owner_sub = \$1 AND r\.subject_kind = \$2 AND r\.subject_id = \$3::uuid/.test(sql)) {
        out = rooms.filter((r) => r.owner_sub === args[0] && r.subject_kind === args[1] && r.subject_id === args[2]).map(roomRow);
      } else if (/FROM public\.workspace_rooms r WHERE r\.id = \$1::uuid AND r\.owner_sub = \$2/.test(sql)) {
        const r = rooms.find((x) => x.id === args[0]);
        out = visible(r, args[1], sql, args) ? [roomRow(r!)] : [];
      } else if (/FROM public\.workspace_room_entries e JOIN public\.workspace_rooms r/.test(sql)) {
        const r = rooms.find((x) => x.id === args[0]);
        out = visible(r, args[1], sql, args)
          ? entries.filter((e) => e.room_id === args[0] && (!/e\.kind IN/.test(sql) || e.kind !== "dossier")).map((e) => ({ id: "1", seq: e.seq, kind: e.kind, body: e.body, context: [], meta: {}, created_at: "t", mine: true }))
          : [];
      } else if (/FROM public\.workspace_rooms r WHERE r\.id = \$1::uuid AND r\.owner_sub = \$2[\s\S]*FOR UPDATE/.test(sql)) {
        const r = rooms.find((x) => x.id === args[0]);
        out = visible(r, args[1], sql, args) ? [{ id: r!.id }] : [];
      } else if (/FROM public\.user_document_listings WHERE id/.test(sql)) {
        out = args[0] === DOC ? [{ id: DOC, path: "documents/a/x.md", title: "A's plan", owner_sub: ALICE }] : [];
      }
      return Promise.resolve(out as never[]);
    },
    tx: (fn: (d: Db) => Promise<unknown>) => fn(db),
  } as never;
  return { db, log, rooms };
}

function appFor() {
  const w = world();
  const calls = { chat: 0, propose: 0 };
  const cfg = chatConfigFromEnv((k) => ({ WORKBENCH_CHAT_KEY: "k-chat-own", WORKBENCH_CHAT_MODEL: "m" } as Record<string, string>)[k]);
  const who: Record<string, Identity> = { A, B, C, C_IMP_ONLY, C_ACTOR_ONLY, SELF_HEADER, SELF_DEFAULT, C_HEADER_KIND };
  const app = new Hono();
  app.use("*", async (c, next) => { c.set("identity" as never, who[c.req.header("x-who") ?? "A"] as never); await next(); });
  app.route("/workbench/rooms", roomsRouter({
    db: w.db, embed: () => Promise.resolve([1, 0, 0]), chat: () => cfg,
    fetch: () => { calls.chat++; return Promise.resolve(Response.json({ choices: [{ message: { content: "an answer" } }] })); },
  }));
  const req = async (as: string, method: string, path: string, body?: unknown) => {
    const r = await app.request("http://lab/workbench/rooms" + path, { method, headers: { "x-who": as, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, text: await r.text() };
  };
  return { ...w, calls, req };
}
const writes = (log: { sql: string }[]) => log.filter((q) => /^\s*(INSERT|UPDATE)\b/.test(q.sql));
const ACTING = ["C", "C_IMP_ONLY", "C_ACTOR_ONLY", "C_HEADER_KIND"];

Deno.test("AS5 read by id: an acting-as caller gets the byte-identical body and status of a missing room (for a document and a choice room); the transcript marker appears nowhere", async () => {
  const w = appFor();
  const missing = await w.req("A", "GET", `/${rid(999)}`);
  assertEquals(missing.status, 404);
  for (const who of ACTING) for (const id of [rid(1), rid(2)]) {
    const r = await w.req(who, "GET", `/${id}`);
    assertEquals([r.status, r.text], [missing.status, missing.text], `${who} GET ${id}`);
    assert(!r.text.includes(MARK));
  }
  // B (another ordinary user) gets the same as before this item; C's refusal is byte-identical to B's
  const b = await w.req("B", "GET", `/${rid(1)}`);
  assertEquals([b.status, b.text], [missing.status, missing.text]);
  // the person, and a header / default identity acting as themselves, still read it, entries included
  for (const who of ["A", "SELF_HEADER", "SELF_DEFAULT"]) {
    const ok = await w.req(who, "GET", `/${rid(1)}`);
    assertEquals(ok.status, 200, who);
    assert(ok.text.includes(MARK), `${who} sees the transcript`);
  }
  // a library, source, idea and session room still reads for the acting-as caller (idea / session: the room, whatever the subject says)
  assertEquals((await w.req("C", "GET", `/${rid(3)}`)).status, 200);
});

Deno.test("AS6 open: an acting-as caller cannot open a document or a choice room (the refusal of another person's), nothing is read or written", async () => {
  const w = appFor();
  const bDoc = await w.req("B", "POST", "", { subject_kind: "document", subject_id: DOC });
  const bChoice = await w.req("B", "POST", "", { subject_kind: "choice", subject_id: RUN });
  assertEquals([bDoc.status, bChoice.status], [404, 404]);
  for (const who of ACTING) {
    w.log.length = 0;
    const d = await w.req(who, "POST", "", { subject_kind: "document", subject_id: DOC });
    const c = await w.req(who, "POST", "", { subject_kind: "choice", subject_id: RUN });
    assertEquals([d.status, d.text], [bDoc.status, bDoc.text], `${who} document`);
    assertEquals([c.status, c.text], [bChoice.status, bChoice.text], `${who} choice`);
    assertEquals(w.log.length, 0, `${who}: no SQL for a document or a choice under act-as`);
  }
  // a malformed id stays what it was
  const bad = await w.req("B", "POST", "", { subject_kind: "document", subject_id: "nope" });
  assertEquals(bad.status, 400);
  assertEquals((await w.req("C", "POST", "", { subject_kind: "document", subject_id: "nope" })).status, 400);
  // the library opens for an acting-as caller as before (library chat has its own private-view rule)
  assertEquals((await w.req("C", "POST", "", { subject_kind: "library" })).status, 200);
});

Deno.test("AS7 chat: refused with the missing-room body; no model call, nothing written; the person can still ask", async () => {
  const w = appFor();
  const missing = await w.req("A", "POST", `/${rid(999)}/chat`, { text: "hello" });
  assertEquals(missing.status, 404);
  for (const who of ACTING) for (const id of [rid(1), rid(2)]) {
    w.log.length = 0;
    const r = await w.req(who, "POST", `/${id}/chat`, { text: "hello" });
    assertEquals([r.status, r.text], [missing.status, missing.text], `${who} chat ${id}`);
    assertEquals(w.calls.chat, 0, "no model call");
    assertEquals(writes(w.log).length, 0, "nothing written");
  }
  assertEquals((await w.req("B", "POST", `/${rid(1)}/chat`, { text: "hello" })).text, missing.text);
  const ok = await w.req("A", "POST", `/${rid(1)}/chat`, { text: "hello" });
  assertEquals(ok.status, 201, ok.text);
  assertEquals(w.calls.chat, 1);
});

Deno.test("AS8 propose and scope: refused with the missing-room body; nothing written", async () => {
  const w = appFor();
  const mp = await w.req("A", "POST", `/${rid(999)}/propose`, { title: "t", proposed_text: "x" });
  const ms = await w.req("A", "PUT", `/${rid(999)}/scope`, { enabled: false, sources: [] });
  assertEquals([mp.status, ms.status], [404, 404]);
  for (const who of ACTING) {
    w.log.length = 0;
    for (const id of [rid(1), rid(2)]) {
      const p = await w.req(who, "POST", `/${id}/propose`, { title: "t", proposed_text: "x" });
      assertEquals([p.status, p.text], [mp.status, mp.text], `${who} propose ${id}`);
      const s = await w.req(who, "PUT", `/${id}/scope`, { enabled: false, sources: [] });
      assertEquals([s.status, s.text], [ms.status, ms.text], `${who} scope ${id}`);
    }
    assertEquals(writes(w.log).length, 0);
  }
});

Deno.test("AS9 list: an acting-as caller's list holds no document and no choice room, the filter runs in SQL before the LIMIT (the rest are all there); the person's list is as before", async () => {
  const w = appFor();
  const ids = (t: string) => (JSON.parse(t).rooms as { id: string; subject: { kind: string } }[]);
  const own = ids((await w.req("A", "GET", "")).text);
  assertEquals(own.length, 100, "the person's list is the newest 100: the document rooms");
  assert(own.some((r) => r.subject.kind === "document"));
  for (const who of ACTING) {
    const l = ids((await w.req(who, "GET", "")).text);
    assertEquals(l.map((r) => r.subject.kind).sort(), ["idea", "library", "session", "source"], `${who}: only the rooms that are not document / choice, none lost to the limit`);
  }
  // header / default identities acting as themselves: listed as before
  for (const who of ["SELF_HEADER", "SELF_DEFAULT"]) assertEquals(ids((await w.req(who, "GET", "")).text).length, 100);
  // B has none of A's rooms
  assertEquals(ids((await w.req("B", "GET", "")).text).length, 0);
});

Deno.test("AS10 no refusal logs a subject, title, id or marker: the router and the helper hold no console call of their own for the refusal", async () => {
  const src = (await Deno.readTextFile(new URL("subjects.ts", import.meta.url))).split(/\r?\n/).filter((l) => !/^\s*\/\//.test(l)).join("\n");
  assert(!/console\./.test(src));
});

Deno.test("AS11 the transcript reads and the write lock carry the clause on their own (entries, history, appendExchange, roomOf, listRooms), not only through the route's room lookup", async () => {
  const w = world();
  for (const who of [C, C_IMP_ONLY, C_ACTOR_ONLY]) {
    for (const id of [rid(1), rid(2)]) {
      assertEquals(await entries(w.db, id, who), [], `${who.actor} entries ${id}`);
      assertEquals(await history(w.db, id, who), [], `${who.actor} history ${id}`);
      await assertRejects(() => roomOf(w.db, id, who), Error, "no such room");
      w.log.length = 0;
      await assertRejects(() => appendExchange(w.db, id, who, "q", "a", [], {}), Error, "no such room");
      assertEquals(writes(w.log).length, 0, "nothing written");
    }
    assert((await listRooms(w.db, who)).every((r) => r.subject_kind !== "document" && r.subject_kind !== "choice"));
  }
  // the person: the same calls read the transcript
  assertEquals((await entries(w.db, rid(1), A)).length, 2);
  assertEquals((await history(w.db, rid(1), A)).length, 2);
  assertEquals((await roomOf(w.db, rid(2), A)).subject_kind, "choice");
});
