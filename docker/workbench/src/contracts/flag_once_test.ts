// deno test src/contracts/flag_once_test.ts - rw-flag-once (slot 823): one OPEN flag per person, kind and item. No database.
// The REAL rule (the unique partial index, the race of two flags at the same moment) is the database's and is proved in the lab
// (flags_integration_test.ts F9-F14, run-flags-tests.ps1, rehearse-flag-once.ps1). These tests pin what the repository SENDS and
// how it reads the answers, the contract document, and the migration files.
import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1";
import { createContractApp, openApiDocument } from "./app.ts";
import { RegistryReader } from "./registry.ts";
import { unavailableScorer } from "./logic/reopen.ts";
import type { Db } from "./db.ts";
import { createFlag, listFlags, MAX_ITEM_IDS, onceIndex, parseItemIds, updateFlag } from "./repo/flags.ts";
import { BadRequest } from "./logic/scope.ts";
import { Conflict, NotFound } from "./repo/lifecycle.ts";
import type { Identity } from "../middleware/identity.ts";

const WHO: Identity = { sub: "user-a", actor: "user-a", name: "A", key: "user-a" };
const SRC = "11111111-1111-4111-8111-111111111111";
const entry = (registry: string, key: string) => ({ registry, key, version: 1, label: key, definition: {}, retired_at: null, superseded_by: null });
const REG = [
  ...["wrong_claim", "low_quality", "duplicate", "outdated", "broken_link", "other"].map((k) => entry("flag_reasons", k)),
  ...["source", "claim", "reference"].map((k) => entry("flag_item_kinds", k)),
  ...["document", "source"].map((k) => entry("flag_from_kinds", k)),
  ...["open", "withdrawn"].map((k) => entry("flag_states", k)),
];
function reader(db: Db) {
  const r = new RegistryReader(db);
  // deno-lint-ignore no-explicit-any
  (r as any).all = () => Promise.resolve(REG);
  return r;
}

const GONE = "99999999-9999-4999-8999-999999999999";
const FIRST = {
  id: "f1a90000-0000-4000-8000-0000000000aa", item_kind: "source", item_id: SRC, reason: "wrong_claim", note: "FIRST-NOTE",
  from_kind: "document", from_ref: `documents/${WHO.key}/first.md`, state: "open", created_at: "t1", updated_at: "t1", owner_sub: "user-a",
};
interface Script {
  insert: (n: number) => unknown[] | Error;
  select?: (n: number) => unknown[];
  exists?: (args: unknown[]) => boolean;
}
function scripted(sc: Script) {
  const log: { sql: string; args: unknown[] }[] = [];
  let ins = 0, sel = 0;
  const db: Db = {
    query: <T>(sql: string, args: unknown[] = []) => {
      const q = sql.replace(/\s+/g, " ").trim();
      log.push({ sql: q, args });
      if (/contract_registry_view/.test(q)) return Promise.resolve([] as T[]);
      if (/^SELECT EXISTS/.test(q)) return Promise.resolve([{ ok: sc.exists ? sc.exists(args) : true }] as T[]);
      if (/^INSERT INTO public\.user_flags/.test(q)) {
        const r = sc.insert(ins++);
        return r instanceof Error ? Promise.reject(r) : Promise.resolve(r as T[]);
      }
      if (/^SELECT .* FROM public\.user_flags/.test(q)) return Promise.resolve((sc.select?.(sel++) ?? []) as T[]);
      return Promise.resolve([] as T[]);
    },
    tx: (fn) => fn(db),
  };
  return { db, log, inserts: () => log.filter((l) => /^INSERT/.test(l.sql)) };
}
const noIndexError = () => Object.assign(new Error("there is no unique or exclusion constraint matching the ON CONFLICT specification"), { fields: { code: "42P10" } });
const INPUT = { item_kind: "source", item_id: SRC, reason: "low_quality", note: "SECOND-NOTE", from: { kind: "source", ref: SRC } };
const reset = () => {
  onceIndex.absentUntil = 0;
  onceIndex.now = () => Date.now();
};

Deno.test("FO1: the insert is ONE statement with ON CONFLICT on the partial index, owner first in the key", async () => {
  reset();
  const s = scripted({ insert: () => [FIRST] });
  const r = await createFlag(s.db, reader(s.db), WHO, INPUT);
  assertEquals(r.already, false);
  assertEquals(s.inserts().length, 1);
  assert(/ON CONFLICT \(owner_sub, item_kind, item_id\) WHERE state = 'open' DO NOTHING RETURNING/.test(s.inserts()[0].sql), s.inserts()[0].sql);
  assertEquals(s.inserts()[0].args[0], WHO.sub);
});

Deno.test("FO2: a conflict returns the flag that exists, already=true, and writes nothing else (the first note, reason and place stand)", async () => {
  reset();
  const s = scripted({ insert: () => [], select: () => [FIRST] });
  const r = await createFlag(s.db, reader(s.db), WHO, INPUT);
  assertEquals(r.already, true);
  assertEquals(r.flag.note, "FIRST-NOTE");
  assertEquals(r.flag.reason, "wrong_claim");
  assertEquals(r.flag.from, { kind: "document", ref: `documents/${WHO.key}/first.md` });
  assertEquals(s.log.filter((l) => /^(UPDATE|DELETE)/.test(l.sql)).length, 0, "no write to the first flag");
  const readBack = s.log.find((l) => /^SELECT .* FROM public\.user_flags/.test(l.sql))!;
  assert(/owner_sub = \$1 AND item_kind = \$2 AND item_id = \$3 AND state = 'open'/.test(readBack.sql), readBack.sql);
  assertEquals(readBack.args, [WHO.sub, "source", SRC], "the read-back is the caller's own, never another person's");
});

Deno.test("FO3: a flag withdrawn between the conflict and the read-back: the insert is tried again; a database that never settles ends in a plain refusal", async () => {
  reset();
  const s = scripted({ insert: (n) => n === 0 ? [] : [FIRST], select: () => [] });
  const r = await createFlag(s.db, reader(s.db), WHO, INPUT);
  assertEquals([r.already, s.inserts().length], [false, 2]);
  const s2 = scripted({ insert: () => [], select: () => [] });
  await assertRejects(() => createFlag(s2.db, reader(s2.db), WHO, INPUT), Conflict);
  assertEquals(s2.inserts().length, 4);
});

Deno.test("FO4: before slot 823 (42P10) the flag is made as before, the refusal is remembered, and the rule starts by itself later", async () => {
  reset();
  let clock = 1_000_000;
  onceIndex.now = () => clock;
  let hasIndex = false;
  const s = scripted({ insert: () => [FIRST] });
  const base = s.db.query.bind(s.db);
  const tried: string[] = [];
  const db: Db = {
    query: <T>(sql: string, a?: unknown[]) => {
      if (/ON CONFLICT/.test(sql)) {
        tried.push("on-conflict");
        if (!hasIndex) return Promise.reject(noIndexError());
      }
      return base<T>(sql, a);
    },
    tx: (fn) => fn(db),
  };
  const r1 = await createFlag(db, reader(db), WHO, INPUT);
  assertEquals([r1.already, tried.length], [false, 1]);
  assertEquals(s.inserts().filter((l) => !/ON CONFLICT/.test(l.sql)).length, 1, "the plain insert made the flag");
  await createFlag(db, reader(db), WHO, INPUT);
  await createFlag(db, reader(db), WHO, INPUT);
  assertEquals(tried.length, 1, "no second ON CONFLICT attempt inside the window: no query per flag");
  clock += onceIndex.retryMs - 1;
  await createFlag(db, reader(db), WHO, INPUT);
  assertEquals(tried.length, 1);
  hasIndex = true; // the operator applied the slot
  clock += 1;
  const r2 = await createFlag(db, reader(db), WHO, INPUT);
  assertEquals(tried.length, 2, "after the window the rule is tried again, with no restart");
  assertEquals(r2.already, false);
  clock += 10 * onceIndex.retryMs;
  await createFlag(db, reader(db), WHO, INPUT);
  assertEquals(tried.length, 3, "once the index is there every flag uses it");
  reset();
});

Deno.test("FO8: the slot is applied INSIDE the window: the plain insert is refused by the new index (23505) and the flag is settled the real way, not a 500", async () => {
  reset();
  let clock = 1_000_000;
  onceIndex.now = () => clock;
  let indexThere = false;
  const uniq = Object.assign(new Error("duplicate key value violates unique constraint"), { fields: { code: "23505" } });
  const s = scripted({ insert: () => [FIRST], select: () => [FIRST] });
  const base = s.db.query.bind(s.db);
  const db: Db = {
    query: <T>(sql: string, a?: unknown[]) => {
      if (/^\s*INSERT/.test(sql) && /ON CONFLICT/.test(sql) && !indexThere) return Promise.reject(noIndexError());
      if (/^\s*INSERT/.test(sql) && !/ON CONFLICT/.test(sql) && indexThere) return Promise.reject(uniq);
      if (/^\s*INSERT/.test(sql) && /ON CONFLICT/.test(sql) && indexThere) return Promise.resolve([] as T[]); // the flag is there: conflict
      return base<T>(sql, a);
    },
    tx: (fn) => fn(db),
  };
  const r1 = await createFlag(db, reader(db), WHO, INPUT);
  assertEquals(r1.already, false);
  indexThere = true; // applied now; the server still remembers "no index" for retryMs
  clock += 5_000;
  const r2 = await createFlag(db, reader(db), WHO, INPUT);
  assertEquals(r2.already, true, "settled as 'already flagged', not an error");
  assertEquals(onceIndex.absentUntil, 0, "and the rule is on again at once");
  // a second 23505 is not looped on
  onceIndex.absentUntil = clock + 1000;
  const always: Db = { query: <T>(sql: string) => /^\s*INSERT/.test(sql) && !/ON CONFLICT/.test(sql) ? Promise.reject(uniq) : Promise.resolve([] as T[]), tx: (fn) => fn(always) };
  await assertRejects(() => createFlag(always, reader(always), WHO, INPUT));
  reset();
});

Deno.test("FO5: any other database error is not swallowed as 'no index'", async () => {
  reset();
  const boom = Object.assign(new Error("deadlock detected"), { fields: { code: "40P01" } });
  const s = scripted({ insert: () => boom });
  await assertRejects(() => createFlag(s.db, reader(s.db), WHO, INPUT), Error, "deadlock");
  assertEquals(s.inserts().length, 1, "no plain fallback insert after a different error");
  assertEquals(onceIndex.absentUntil, 0);
});

Deno.test("FO6: the item is checked BEFORE anything is written or read back: a missing, private or held item is the same 404 whether or not a flag exists", async () => {
  reset();
  for (const kind of ["source", "claim", "reference"]) {
    // the place it was flagged from (SRC) exists; the item (GONE) does not
    const s = scripted({ insert: () => [], select: () => [FIRST], exists: (a) => a[0] !== GONE });
    const e = await assertRejects(() => createFlag(s.db, reader(s.db), WHO, { ...INPUT, item_kind: kind, item_id: GONE }), NotFound);
    assertEquals((e as Error).message, `no such ${kind}`);
    assertEquals(s.log.filter((l) => /user_flags/.test(l.sql)).length, 0, `${kind}: user_flags is not touched`);
  }
});

Deno.test("FO7: reopening a flag into a second open one is a plain 409, not a database error", async () => {
  const uniq = Object.assign(new Error('duplicate key value violates unique constraint "uq_user_flags_one_open"'), { fields: { code: "23505" } });
  const db: Db = { query: <T>(sql: string) => /^UPDATE/.test(sql.trim()) ? Promise.reject(uniq) : Promise.resolve([] as T[]), tx: (fn) => fn(db) };
  const e = await assertRejects(() => updateFlag(db, reader(db), WHO, "f1a90000-0000-4000-8000-000000000001", { state: "open" }), Conflict);
  assert(!/duplicate key|uq_user_flags|violates/.test((e as Error).message), (e as Error).message);
  assertEquals((e as Conflict).detail, { rule: "one_open_flag" });
  const other: Db = { query: () => Promise.reject(Object.assign(new Error("x"), { fields: { code: "XX000" } })), tx: (fn) => fn(other) };
  await assertRejects(() => updateFlag(other, reader(other), WHO, "f1a90000-0000-4000-8000-000000000001", { note: "n" }), Error, "x");
});

function listDb(rows: unknown[]) {
  const log: { sql: string; args: unknown[] }[] = [];
  const db: Db = {
    query: <T>(sql: string, args: unknown[] = []) => {
      const q = sql.replace(/\s+/g, " ").trim();
      log.push({ sql: q, args });
      return Promise.resolve((/count\(\*\)/.test(q) ? [{ n: rows.length }] : rows) as T[]);
    },
    tx: (fn) => fn(db),
  };
  return { db, log };
}
const RAW = (i: number) => ({ ...FIRST, id: `f1a90000-0000-4000-8000-${(0xb0 + i).toString(16).padStart(12, "0")}`, cursor_at: `2026-12-23 10:00:0${i}.123456+00` });

Deno.test("FL1: without item_ids and after the answer is the old one: {flags,total} only, LIMIT = limit, no cursor condition", async () => {
  const { db, log } = listDb([RAW(1), RAW(2)]);
  const r = await listFlags(db, WHO, { limit: 2, all: false, state: "open" }) as Record<string, unknown>;
  assertEquals(Object.keys(r), ["flags", "total"]);
  const page = log[1];
  assert(/WHERE owner_sub = \$1 AND state = \$2 ORDER BY created_at DESC, id LIMIT \$3$/.test(page.sql), page.sql);
  assertEquals(page.args, [WHO.sub, "open", 2]);
  assertEquals(JSON.stringify((r.flags as { flagged_by: unknown }[])[0]).includes("cursor_at"), false, "the page marker column never reaches the answer");
});

Deno.test("FL2: item_ids needs item_kind, is cut at the stated limit, must be ids; the page asks for one more and says where the next starts", async () => {
  const { db, log } = listDb([RAW(1), RAW(2), RAW(3)]);
  await assertRejects(() => listFlags(db, WHO, { limit: 2, all: false, itemIds: [SRC] }), BadRequest, "item_kind");
  const r = await listFlags(db, WHO, { limit: 2, all: false, itemKind: "source", itemIds: [SRC] });
  assertEquals(r.flags.length, 2);
  assert(typeof (r as { next?: unknown }).next === "string", "a next page exists");
  const q = log.find((l) => /ANY/.test(l.sql) && /LIMIT/.test(l.sql))!;
  assert(/item_id = ANY\(\$3::uuid\[\]\)/.test(q.sql) && /owner_sub = \$1/.test(q.sql), q.sql);
  assertEquals(q.args[q.args.length - 1], 3);
  const next = (r as { next: string }).next;
  const { db: db2, log: log2 } = listDb([RAW(3)]);
  const r2 = await listFlags(db2, WHO, { limit: 2, all: false, itemKind: "source", itemIds: [SRC], after: next });
  assertEquals((r2 as { next: unknown }).next, null);
  const q2 = log2.find((l) => /created_at </.test(l.sql))!;
  assert(/\(created_at < \$\d+::timestamptz OR \(created_at = \$\d+::timestamptz AND id > \$\d+::uuid\)\)/.test(q2.sql), q2.sql);
  assert(!/created_at </.test(log2[0].sql), "the count ignores the page marker");
  assertEquals(parseItemIds(undefined), undefined);
  assertEquals(parseItemIds(`${SRC}, ${SRC.toUpperCase()}`), [SRC]);
  const ids = (n: number) => Array.from({ length: n }, (_, i) => `11111111-1111-4111-8111-${String(i).padStart(12, "0")}`).join(",");
  for (const bad of ["", ",", "not-an-id", `${SRC},x`, ids(MAX_ITEM_IDS + 1)]) {
    let refused = false;
    try {
      parseItemIds(bad);
    } catch (e) {
      refused = e instanceof BadRequest;
    }
    assert(refused, `refused: ${bad.slice(0, 30)}`);
  }
  assertEquals(parseItemIds(ids(MAX_ITEM_IDS))?.length, MAX_ITEM_IDS);
  await assertRejects(() => listFlags(db, WHO, { limit: 2, all: false, after: "!!!" }), BadRequest, "page marker");
  await assertRejects(() => listFlags(db, WHO, { limit: 2, all: false, after: btoa(JSON.stringify(["1; DROP TABLE x", SRC])) }), BadRequest);
});

Deno.test("FL3: after='' starts a paged read of the whole list (next is present, null at the end)", async () => {
  const { db } = listDb([RAW(1)]);
  const r = await listFlags(db, WHO, { limit: 5, all: false, after: "" });
  assertEquals(Object.keys(r), ["flags", "total", "next"]);
  assertEquals((r as { next: unknown }).next, null);
});

Deno.test("FL4: a last page that holds exactly `limit` rows has no next; one row more has one (the look-ahead row is not shown)", async () => {
  // limit 2 asks for 3 rows. Two come back: the page is the last one, exactly `limit` rows, next is null.
  const two = listDb([RAW(1), RAW(2)]);
  const last = await listFlags(two.db, WHO, { limit: 2, all: false, itemKind: "source", itemIds: [SRC] });
  assertEquals(last.flags.length, 2);
  assertEquals((last as { next: unknown }).next, null, "exactly limit rows: no next page");
  assertEquals(two.log.find((l) => /ORDER BY/.test(l.sql))!.args.at(-1), 3, "the page asks for limit + 1");
  // three come back (the third is the look-ahead): two are shown and next points after the second
  const three = listDb([RAW(1), RAW(2), RAW(3)]);
  const more = await listFlags(three.db, WHO, { limit: 2, all: false, after: "" });
  assertEquals(more.flags.map((f) => f.id), [RAW(1).id, RAW(2).id]);
  const next = (more as { next: string }).next;
  assert(typeof next === "string" && JSON.parse(atob(next.replace(/-/g, "+").replace(/_/g, "/")))[1] === RAW(2).id, "next is the marker of the last SHOWN row");
  // one row, limit 1: the last page again
  const one = listDb([RAW(1)]);
  assertEquals(((await listFlags(one.db, WHO, { limit: 1, all: false, after: "" })) as { next: unknown }).next, null);
});

Deno.test("FC1: the contract: 200 and 201 on flagCreate, FlagCreated says already_flagged, the list takes item_ids and after, the patch has 409", () => {
  const noDb: Db = { query: () => Promise.reject(new Error("no db")), tx: () => Promise.reject(new Error("no db")) };
  const app = createContractApp({
    db: noDb, registry: new RegistryReader(noDb), scorer: unavailableScorer, embed: () => Promise.reject(new Error("x")),
    chunk: () => [], mountsRoot: "/m", streamPollMs: 1000, log: () => {},
  });
  // deno-lint-ignore no-explicit-any
  const doc = openApiDocument(app) as any;
  const post = doc.paths["/workbench/contract/flags"].post;
  assert(post.responses["200"] && post.responses["201"]);
  assertEquals(post.responses["200"].content["application/json"].schema.$ref, "#/components/schemas/FlagCreated");
  // FlagCreated is every field of Flag plus one required boolean (no allOf: the document has no closed list)
  const fc = doc.components.schemas.FlagCreated;
  assertEquals(fc.properties.already_flagged.type, "boolean");
  assert(fc.required.includes("already_flagged"));
  assertEquals(Object.keys(fc.properties).filter((k) => k !== "already_flagged"), Object.keys(doc.components.schemas.Flag.properties));
  assert(!("already_flagged" in doc.components.schemas.Flag.properties), "GET and PATCH answers keep the old shape");
  const names = doc.paths["/workbench/contract/flags"].get.parameters.map((p: { name: string }) => p.name).sort();
  assertEquals(names, ["after", "item_ids", "item_kind", "limit", "scope", "state"]);
  assert(doc.components.schemas.Flags.properties.next && !(doc.components.schemas.Flags.required ?? []).includes("next"));
  assert(doc.paths["/workbench/contract/flags/{id}"].patch.responses["409"]);
});

Deno.test("FM1: slot 823: mounted once after 822, the forward holds the rule and deletes nothing, the revert drops only the index, a check exists", async () => {
  let compose: string, fwd: string, rev: string, chk: string, attrs: string;
  try {
    const d = new URL("../../../", import.meta.url);
    compose = await Deno.readTextFile(new URL("docker-compose.yml", d));
    fwd = await Deno.readTextFile(new URL("init-flag-once.sql", d));
    rev = await Deno.readTextFile(new URL("revert-flag-once.sql", d));
    chk = await Deno.readTextFile(new URL("check-flag-once.sql", d));
    attrs = await Deno.readTextFile(new URL(".gitattributes", d));
  } catch {
    return; // inside the image the migrations are not in the build context
  }
  assert(compose.includes("./init-flag-once.sql:/docker-entrypoint-initdb.d/823-init-flag-once.sql:ro"));
  assertEquals((compose.match(/\/docker-entrypoint-initdb\.d\/823-/g) ?? []).length, 1);
  assert(compose.indexOf("822-init-idea-topics.sql") < compose.indexOf("823-init-flag-once.sql"));
  assert(/revert: revert-flag-once\.sql/.test(compose) && /check: check-flag-once\.sql/.test(compose) && /fresh-volume/.test(compose) && /live: psql -f/.test(compose));
  const code = fwd.replace(/--.*$/gm, "");
  assert(/CREATE UNIQUE INDEX IF NOT EXISTS uq_user_flags_one_open\s+ON public\.user_flags \(owner_sub, item_kind, item_id\) WHERE state = 'open'/.test(code));
  assert(!/\bDELETE\b|\bTRUNCATE\b|\bDROP\b/i.test(code), "nothing is deleted");
  assert(/SET state = 'withdrawn'/.test(code) && /ORDER BY created_at, id/.test(code), "the oldest stays open, the others are withdrawn");
  assert(/RAISE NOTICE/.test(code) && /LOCK TABLE public\.user_flags/.test(code) && /BEGIN;/.test(code) && /COMMIT;/.test(code));
  assert(/DROP INDEX IF EXISTS public\.uq_user_flags_one_open/.test(rev) && !/DROP TABLE|DELETE|UPDATE/i.test(rev.replace(/--.*$/gm, "")));
  assert(chk.includes("uq_user_flags_one_open") && chk.includes("doubled_open_flags"));
  for (const f of ["init-flag-once.sql", "revert-flag-once.sql", "check-flag-once.sql"]) assert(attrs.includes(`${f} text eol=lf`), f);
});
