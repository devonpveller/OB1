// deno test --allow-read --allow-write --allow-env src/contracts/pod_pins_test.ts
// rwr-pod-pins-api, no database: a person pins a moment of an episode and finds their pins again; nobody else can see them.
//   - the logic (position in whole milliseconds, the refusal past the end, the note);
//   - the routes behind the REAL identity seam over an in-memory stand-in for the two tables (the SQL's own predicates run in the lab:
//     pod_pins_integration_test.ts), with two identities, a shared episode, an episode unshared later, and one 404 for every "not yours,
//     missing or malformed" request;
//   - the statements: every one over podcast_pins is parameterised and filters (or writes) by the CALLER's subject, never by the episode's owner.
// Case ids (U1..) are the ones test-plans/rwr-pod-pins-api.md names.
import { assert, assertEquals, assertNotEquals } from "jsr:@std/assert@1";
import { Hono } from "hono";
import { createContractApp } from "./app.ts";
import { RegistryReader } from "./registry.ts";
import { unavailableScorer } from "./logic/reopen.ts";
import type { Db } from "./db.ts";
import { identitySeam, seamDeps, USER_ONLY } from "../middleware/identity.ts";
import { checkPosition, cleanNote, msOf, NOT_FOUND_BODY, NOTE_MAX, PAST_END_MESSAGE, PINS_PER_EPISODE_MAX, POSITION_CAP_SECONDS, TOO_MANY_MESSAGE } from "./logic/pod_pins.ts";
import { EXPORT_KINDS } from "../data_export/catalog.ts";

const A = "pins-owner-a";
const B = "pins-viewer-b";
const EP_SHARED = "e7000000-0000-4000-8000-0000000000d1"; // A's, shared, 100 s
const EP_PRIVATE = "e7000000-0000-4000-8000-0000000000d2"; // A's, NOT shared, 100 s
const EP_B = "e7000000-0000-4000-8000-0000000000d3"; // B's own, not shared
const EP_NOLEN = "e7000000-0000-4000-8000-0000000000d4"; // A's, shared, length unknown
const EP_NONE = "e7000000-0000-4000-8000-0000000000ff";
const MARK = "PinNoteSecret-Zq91";

interface Ep { id: string; owner_sub: string; shared: boolean; title: string; seconds: number | null; origin: string }
interface Pin { id: string; owner_sub: string; episode_id: string; position_ms: number; note: string; created_at: string; updated_at: string }

// the two tables and the statements repo/pod_pins.ts runs, each found by its `/* pins:<name> */` tag, with the same predicates as the SQL
function fakeDb(eps: Ep[], pins: Pin[]): Db & { statements: { tag: string; sql: string; args: unknown[] }[]; eps: Ep[]; pins: Pin[] } {
  let n = 0;
  const visible = (e: Ep, sub: string) => e.origin === "render" && (e.owner_sub === sub || e.shared);
  const out = (p: Pin, e: Ep) => ({
    id: p.id, episode_id: p.episode_id, episode_title: e.title, episode_seconds: e.seconds, position_ms: p.position_ms, note: p.note,
    created_at: p.created_at, updated_at: p.updated_at,
  });
  const d = {
    eps, pins,
    statements: [] as { tag: string; sql: string; args: unknown[] }[],
    query: <T>(sql: string, args: unknown[] = []): Promise<T[]> => {
      const tag = /\/\* pins:([a-z-]+) \*\//.exec(sql)?.[1] ?? "";
      d.statements.push({ tag, sql, args });
      const ep = (id: string) => eps.find((e) => e.id === id);
      const rows: unknown[] = (() => {
        if (tag === "episode") {
          const [sub, id] = args as [string, string];
          return eps.filter((e) => e.id === id && visible(e, sub)).map((e) => ({ id: e.id, title: e.title, seconds: e.seconds }));
        }
        if (tag === "count") {
          const [sub, id] = args as [string, string];
          return [{ n: pins.filter((p) => p.owner_sub === sub && p.episode_id === id).length }];
        }
        if (tag === "create") {
          const [sub, id, ms, note] = args as [string, string, number, string];
          const e = ep(id);
          if (!e || !visible(e, sub)) return [];
          const now = new Date(Date.UTC(2026, 11, 1, 12, 0, n++)).toISOString();
          const p: Pin = { id: `5d000000-0000-4000-8000-${String(n).padStart(12, "0")}`, owner_sub: sub, episode_id: id, position_ms: ms, note, created_at: now, updated_at: now };
          pins.push(p);
          return [out(p, e)];
        }
        if (tag === "of-episode") {
          const [sub, id] = args as [string, string];
          return pins.filter((p) => p.owner_sub === sub && p.episode_id === id && visible(ep(id)!, sub))
            .sort((a, b) => a.position_ms - b.position_ms || a.created_at.localeCompare(b.created_at)).map((p) => out(p, ep(p.episode_id)!));
        }
        if (tag === "all") {
          const [sub, limit, offset] = args as [string, number, number];
          return pins.filter((p) => p.owner_sub === sub && visible(ep(p.episode_id)!, sub))
            .sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id)).slice(offset, offset + limit).map((p) => out(p, ep(p.episode_id)!));
        }
        if (tag === "all-total") {
          const [sub] = args as [string];
          return [{ n: pins.filter((p) => p.owner_sub === sub && visible(ep(p.episode_id)!, sub)).length }];
        }
        if (tag === "edit") {
          const [sub, id, note] = args as [string, string, string];
          const p = pins.find((x) => x.id === id && x.owner_sub === sub && visible(ep(x.episode_id)!, sub));
          if (!p) return [];
          p.note = note;
          p.updated_at = new Date(Date.UTC(2026, 11, 2, 12, 0, n++)).toISOString();
          return [out(p, ep(p.episode_id)!)];
        }
        if (tag === "remove") {
          const [sub, id] = args as [string, string];
          const i = pins.findIndex((x) => x.id === id && x.owner_sub === sub && visible(ep(x.episode_id)!, sub));
          if (i < 0) return [];
          const [gone] = pins.splice(i, 1);
          return [{ id: gone.id }];
        }
        throw new Error(`unexpected statement: ${sql.slice(0, 80)}`);
      })();
      return Promise.resolve(rows as T[]);
    },
    tx: <T>(fn: (t: Db) => Promise<T>): Promise<T> => fn(d as Db),
  };
  return d;
}

const episodes = (): Ep[] => [
  { id: EP_SHARED, owner_sub: A, shared: true, title: "A shared episode", seconds: 100, origin: "render" },
  { id: EP_PRIVATE, owner_sub: A, shared: false, title: "A private episode", seconds: 100, origin: "render" },
  { id: EP_B, owner_sub: B, shared: false, title: "B's episode", seconds: 100, origin: "render" },
  { id: EP_NOLEN, owner_sub: A, shared: true, title: "No length", seconds: null, origin: "render" },
];

function served(over: { eps?: Ep[]; pins?: Pin[]; log?: (m: string) => void } = {}) {
  const db = fakeDb(over.eps ?? episodes(), over.pins ?? []);
  const logs: string[] = [];
  const app = createContractApp({
    db, registry: new RegistryReader(db), scorer: unavailableScorer, embed: () => Promise.reject(new Error("x")),
    chunk: () => [], mountsRoot: "/nonexistent", streamPollMs: 10, log: (m) => logs.push(m),
  });
  const env = (k: string) => ({ WORKSPACE_IDENTITY_HEADER: "X-Test-Sub", WORKSPACE_SERVICE_KEYS: "svc=pins-test-service-key-0123" } as Record<string, string>)[k];
  const front = new Hono();
  front.use("*", identitySeam(seamDeps(null, env)));
  front.route("/", app);
  const call = async (method: string, path: string, opts: { as?: string; body?: unknown; service?: boolean } = {}) => {
    const res = await front.request(`/workbench/contract${path}`, {
      method,
      headers: {
        ...(opts.as ? { "X-Test-Sub": opts.as } : {}), ...(opts.service ? { "x-brain-key": "pins-test-service-key-0123" } : {}),
        ...(opts.body !== undefined ? { "content-type": "application/json" } : {}),
      },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });
    const text = await res.text();
    return { status: res.status, headers: res.headers, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })() };
  };
  return { call, db, logs };
}
type Served = ReturnType<typeof served>;
const pin = (s: Served, as: string, ep: string, position: number, note?: string) =>
  s.call("POST", `/podcasts/${ep}/pins`, { as, body: { position, ...(note === undefined ? {} : { note }) } });

Deno.test("U1: logic - a position is whole milliseconds; past the end is refused with a plain message; a note is trimmed and bounded", () => {
  assertEquals(msOf(12.3456), 12346);
  assertEquals(msOf(0), 0);
  assertEquals(checkPosition(100, 100), null); // exactly the end is the last moment
  assertEquals(checkPosition(100.0004, 100), null); // within the same millisecond
  assertEquals(checkPosition(100.002, 100), PAST_END_MESSAGE);
  assertEquals(checkPosition(5000, null), null); // length unknown: only the sanity cap
  assertEquals(checkPosition(POSITION_CAP_SECONDS + 1, null), PAST_END_MESSAGE);
  assertEquals(cleanNote("  hello \u0000there  "), "hello there");
  assertEquals(cleanNote(undefined), "");
  assertEquals(NOTE_MAX, 500);
  assert(PINS_PER_EPISODE_MAX >= 100);
  assert(/^[A-Z][^]*\.$/.test(PAST_END_MESSAGE) && !/\d/.test(PAST_END_MESSAGE), "a plain sentence with no number (nothing about the episode's length)");
});

Deno.test("U2: the owner pins, lists for the episode, lists across episodes, edits the note and deletes; every answer is private and never cached", async () => {
  const s = served();
  const made = await pin(s, A, EP_SHARED, 12.5, "my note");
  assertEquals(made.status, 201, made.text);
  assertEquals(made.json.position, 12.5);
  assertEquals(made.json.note, "my note");
  assertEquals(made.json.episode_id, EP_SHARED);
  assertEquals(made.json.episode_title, "A shared episode");
  assertEquals(Object.keys(made.json).sort(), ["created_at", "episode_id", "episode_seconds", "episode_title", "id", "note", "position", "updated_at"]);
  await pin(s, A, EP_SHARED, 3);
  await pin(s, A, EP_PRIVATE, 7, "");
  const ep = await s.call("GET", `/podcasts/${EP_SHARED}/pins`, { as: A });
  assertEquals(ep.status, 200);
  assertEquals(ep.json.total, 2);
  assertEquals(ep.json.pins.map((p: { position: number }) => p.position), [3, 12.5]); // by moment
  const all = await s.call("GET", `/podcast-pins`, { as: A });
  assertEquals(all.json.total, 3);
  assertEquals(all.json.pins.length, 3);
  const page = await s.call("GET", `/podcast-pins?limit=1&offset=1`, { as: A });
  assertEquals(page.json.pins.length, 1);
  assertEquals(page.json.total, 3);
  const edited = await s.call("PATCH", `/podcast-pins/${made.json.id}`, { as: A, body: { note: "changed" } });
  assertEquals(edited.status, 200, edited.text);
  assertEquals(edited.json.note, "changed");
  assertEquals(edited.json.position, 12.5);
  const gone = await s.call("DELETE", `/podcast-pins/${made.json.id}`, { as: A });
  assertEquals(gone.status, 200);
  assertEquals(gone.json, { id: made.json.id });
  assertEquals((await s.call("GET", `/podcasts/${EP_SHARED}/pins`, { as: A })).json.total, 1);
  for (const r of [made, ep, all, page, edited, gone]) assertEquals(r.headers.get("cache-control"), "private, no-store");
});

Deno.test("U3: two identities - B's pins on A's SHARED episode are B's alone; neither sees, counts or lists the other's", async () => {
  const s = served();
  const a1 = await pin(s, A, EP_SHARED, 10, `a ${MARK}`);
  const b1 = await pin(s, B, EP_SHARED, 20, "b's own");
  assertEquals(b1.status, 201, b1.text);
  const b2 = await pin(s, B, EP_SHARED, 30);
  const lists = {
    bEpisode: await s.call("GET", `/podcasts/${EP_SHARED}/pins`, { as: B }),
    bAll: await s.call("GET", `/podcast-pins`, { as: B }),
    aEpisode: await s.call("GET", `/podcasts/${EP_SHARED}/pins`, { as: A }),
    aAll: await s.call("GET", `/podcast-pins`, { as: A }),
  };
  assertEquals(lists.bEpisode.json.total, 2);
  assertEquals(lists.bAll.json.total, 2);
  assertEquals(lists.aEpisode.json.total, 1);
  assertEquals(lists.aAll.json.total, 1);
  assertEquals(lists.aAll.json.pins[0].id, a1.json.id);
  for (const r of [lists.bEpisode, lists.bAll, b1, b2]) assert(!r.text.includes(MARK) && !r.text.includes(a1.json.id), "nothing of A's reaches B");
  for (const r of [lists.aEpisode, lists.aAll]) assert(!r.text.includes(b1.json.id) && !r.text.includes("b's own"), "nothing of B's reaches A");
  // the owner of the shared episode did not become the owner of B's pin (the hazard of resolving as the episode's owner)
  for (const p of s.db.pins) assertEquals(p.owner_sub, p.id === a1.json.id ? A : B);
  // B cannot read, edit or remove A's pin by its id, and cannot tell it from a missing one
  assertEquals((await s.call("PATCH", `/podcast-pins/${a1.json.id}`, { as: B, body: { note: "x" } })).status, 404);
  assertEquals((await s.call("DELETE", `/podcast-pins/${a1.json.id}`, { as: B })).status, 404);
  assertEquals(s.db.pins.find((p) => p.id === a1.json.id)?.note, `a ${MARK}`);
});

Deno.test("U4: every 404 - not yours, missing, malformed, on an unshared episode - has the same body and the same headers", async () => {
  const s = served();
  const a1 = await pin(s, A, EP_PRIVATE, 5, `private ${MARK}`);
  const sharedA = await pin(s, A, EP_SHARED, 5);
  const idOfA = a1.json.id;
  assertEquals((await s.call("GET", `/podcast-pins`, { as: A })).status, 200); // control: the owner's own list answers 200
  const misses = [
    ["B create on A's unshared episode", await pin(s, B, EP_PRIVATE, 5, "x")],
    ["B list A's unshared episode", await s.call("GET", `/podcasts/${EP_PRIVATE}/pins`, { as: B })],
    ["create on a missing episode", await pin(s, B, EP_NONE, 5)],
    ["list a missing episode", await s.call("GET", `/podcasts/${EP_NONE}/pins`, { as: B })],
    ["create on a malformed id", await pin(s, B, "not-a-uuid", 5)],
    ["list a malformed id", await s.call("GET", `/podcasts/not-a-uuid/pins`, { as: B })],
    ["B edits A's pin", await s.call("PATCH", `/podcast-pins/${idOfA}`, { as: B, body: { note: "x" } })],
    ["B edits A's pin on a shared episode", await s.call("PATCH", `/podcast-pins/${sharedA.json.id}`, { as: B, body: { note: "x" } })],
    ["B deletes A's pin", await s.call("DELETE", `/podcast-pins/${idOfA}`, { as: B })],
    ["edit a missing pin", await s.call("PATCH", `/podcast-pins/5d000000-0000-4000-8000-0000000000ff`, { as: B, body: { note: "x" } })],
    ["delete a missing pin", await s.call("DELETE", `/podcast-pins/5d000000-0000-4000-8000-0000000000ff`, { as: B })],
    ["edit a malformed pin id", await s.call("PATCH", `/podcast-pins/zzz`, { as: B, body: { note: "x" } })],
    ["delete a malformed pin id", await s.call("DELETE", `/podcast-pins/zzz`, { as: B })],
    ["A on B's unshared episode", await pin(s, A, EP_B, 5)],
  ] as const;
  const first = misses[0][1];
  assertEquals(first.status, 404);
  assertEquals(JSON.parse(first.text), NOT_FOUND_BODY);
  const sig = (r: typeof first) => JSON.stringify([...r.headers.entries()].sort());
  for (const [what, r] of misses) {
    assertEquals(r.status, 404, what);
    assertEquals(r.text, first.text, what);
    assertEquals(sig(r), sig(first), `${what}: headers`);
  }
  assert(!first.text.includes(MARK) && !first.text.includes(idOfA));
  assertEquals(s.db.pins.length, 2, "no refused call wrote anything");
  // the owner is refused a position past the end only AFTER the door: B on an unshared episode is the 404 even with a bad position
  const bad = await s.call("POST", `/podcasts/${EP_PRIVATE}/pins`, { as: B, body: { position: 99999 } });
  assertEquals(bad.text, first.text);
});

Deno.test("U5: an episode unshared later stops returning the pinner's pins, to every route; shared again, they come back; the owner's own are never affected", async () => {
  const s = served();
  const mine = await pin(s, A, EP_SHARED, 1, "a");
  const theirs = await pin(s, B, EP_SHARED, 2, "b");
  assertEquals((await s.call("GET", `/podcast-pins`, { as: B })).json.total, 1);
  s.db.eps.find((e) => e.id === EP_SHARED)!.shared = false;
  const all = await s.call("GET", `/podcast-pins`, { as: B });
  assertEquals(all.json, { pins: [], total: 0 });
  const miss = await s.call("GET", `/podcasts/${EP_NONE}/pins`, { as: B });
  for (const r of [
    await s.call("GET", `/podcasts/${EP_SHARED}/pins`, { as: B }), await pin(s, B, EP_SHARED, 4),
    await s.call("PATCH", `/podcast-pins/${theirs.json.id}`, { as: B, body: { note: "x" } }), await s.call("DELETE", `/podcast-pins/${theirs.json.id}`, { as: B }),
  ]) {
    assertEquals(r.status, 404);
    assertEquals(r.text, miss.text);
  }
  assertEquals((await s.call("GET", `/podcast-pins`, { as: A })).json.total, 1); // A's own episode: still there
  assertEquals((await s.call("GET", `/podcasts/${EP_SHARED}/pins`, { as: A })).json.pins[0].id, mine.json.id);
  s.db.eps.find((e) => e.id === EP_SHARED)!.shared = true;
  assertEquals((await s.call("GET", `/podcast-pins`, { as: B })).json.total, 1);
});

Deno.test("U6: a position past the episode's end is refused with a plain message and writes nothing; the end itself and an unknown length are accepted", async () => {
  const s = served();
  const past = await pin(s, A, EP_SHARED, 100.5, "late");
  assertEquals(past.status, 400);
  assertEquals(past.json, { error: PAST_END_MESSAGE });
  assertEquals(s.db.pins.length, 0);
  assertEquals((await pin(s, A, EP_SHARED, 100)).status, 201);
  assertEquals((await pin(s, A, EP_SHARED, 0)).status, 201);
  assertEquals((await pin(s, A, EP_NOLEN, 5000)).status, 201);
  assertEquals((await pin(s, A, EP_NOLEN, POSITION_CAP_SECONDS + 5)).status, 400);
  assertEquals((await pin(s, A, EP_SHARED, -1)).status, 400);
  assertEquals((await s.call("POST", `/podcasts/${EP_SHARED}/pins`, { as: A, body: {} })).status, 400); // a position is required
  assertEquals((await s.call("POST", `/podcasts/${EP_SHARED}/pins`, { as: A, body: { position: 1, owner_sub: B } })).status, 400); // strict: no user field
  assertEquals((await s.call("POST", `/podcasts/${EP_SHARED}/pins`, { as: A, body: { position: 1, episode_id: EP_PRIVATE } })).status, 400);
  assertEquals((await s.call("PATCH", `/podcast-pins/${s.db.pins[0].id}`, { as: A, body: { note: "x", position: 3 } })).status, 400); // only the note edits
  assertEquals(s.db.pins.every((p) => p.owner_sub === A), true);
});

Deno.test("U7: a pin note is private text - it is not in any log, not in an error answer, and the bounds refuse without echoing it", async () => {
  const logs: string[] = [];
  const errors: string[] = [];
  const orig = console.error;
  const origLog = console.log;
  const origWarn = console.warn;
  console.error = (...a: unknown[]) => { errors.push(a.map(String).join(" ")); };
  console.log = (...a: unknown[]) => { logs.push(a.map(String).join(" ")); };
  console.warn = (...a: unknown[]) => { logs.push(a.map(String).join(" ")); };
  try {
    const s = served();
    const note = `n ${MARK}`;
    const ok = await pin(s, A, EP_SHARED, 1, note);
    assertEquals(ok.status, 201);
    const long = await pin(s, A, EP_SHARED, 1, MARK + "x".repeat(NOTE_MAX));
    assertEquals(long.status, 400);
    assert(!long.text.includes(MARK), "the refusal does not echo the note");
    const wrongType = await s.call("PATCH", `/podcast-pins/${ok.json.id}`, { as: A, body: { note: { [MARK]: 1 } } });
    assertEquals(wrongType.status, 400);
    const seen = [...logs, ...errors, ...s.logs].join("\n");
    assert(!seen.includes(MARK), "the note is in no log line");
    // and nowhere a statement could carry it as text
    for (const st of s.db.statements) assert(!st.sql.includes(MARK), "never spliced into SQL");
  } finally {
    console.error = orig;
    console.log = origLog;
    console.warn = origWarn;
  }
});

Deno.test("U8: a service key, no identity and an admin acting as another person get no pins (403 / the one 404); the paths are user-only", async () => {
  for (const p of ["/workbench/contract/podcast-pins", `/workbench/contract/podcast-pins/${EP_SHARED}`, `/workbench/contract/podcasts/${EP_SHARED}/pins`]) {
    assert(USER_ONLY.test(p), `${p} must be user-only`);
  }
  assert(!USER_ONLY.test(`/workbench/contract/podcasts/${EP_SHARED}/audio`) && !USER_ONLY.test(`/workbench/contract/podcasts/${EP_SHARED}/script`), "the audio and the script keep their own rule");
  const s = served();
  await pin(s, A, EP_SHARED, 5);
  const svc = await s.call("GET", `/podcast-pins`, { service: true });
  assertEquals(svc.status, 403);
  const svcMake = await s.call("POST", `/podcasts/${EP_SHARED}/pins`, { service: true, body: { position: 1 } });
  assertEquals(svcMake.status, 403);
  assertEquals(s.db.pins.length, 1);
});

Deno.test("U9: the statements - every one over podcast_pins is parameterised and bound to the CALLER's subject; the owner is never taken from the episode", async () => {
  const s = served();
  const a = await pin(s, A, EP_SHARED, 5, "x");
  const b = await pin(s, B, EP_SHARED, 6, "y");
  await s.call("GET", `/podcasts/${EP_SHARED}/pins`, { as: B });
  await s.call("GET", `/podcast-pins`, { as: B });
  await s.call("PATCH", `/podcast-pins/${b.json.id}`, { as: B, body: { note: "z" } });
  await s.call("DELETE", `/podcast-pins/${b.json.id}`, { as: B });
  void a;
  const tags = new Set(s.db.statements.map((x) => x.tag));
  for (const t of ["episode", "count", "create", "of-episode", "all", "all-total", "edit", "remove"]) assert(tags.has(t), `statement ${t} ran`);
  for (const st of s.db.statements) {
    assert(!st.sql.includes(A) && !st.sql.includes(B), `${st.tag}: no value is spliced into SQL`);
    assert(st.args[0] === A || st.args[0] === B, `${st.tag}: $1 is the caller's subject`);
    if (st.tag === "create") {
      assert(/SELECT \$1,/.test(st.sql) && !/e\.owner_sub\s*,/.test(st.sql.replace(/WHERE[^]*/, "")), "create writes owner_sub = $1 (the caller), never the episode's owner");
    } else {
      assert(/p\.owner_sub = \$1|e\.id = \$2::uuid AND e\.origin/.test(st.sql), `${st.tag}: filters by the caller's subject`);
    }
    if (/podcast_pins/.test(st.sql) && st.tag !== "create") assert(/p\.owner_sub = \$1/.test(st.sql), `${st.tag}: p.owner_sub = $1`);
    assert(!/service_role|SET ROLE|SECURITY DEFINER/i.test(st.sql));
    // the door: the episode must be the pinner's own or shared NOW, and a render (the audio route's own rule)
    if (st.tag !== "count") assert(st.sql.includes("e.owner_sub = $1 OR e.shared") && st.sql.includes("e.origin = 'render'"), `${st.tag}: the episode must be openable by the pinner`);
  }
  assertEquals(s.db.statements.filter((x) => x.tag === "create").every((x) => x.args[0] === A || x.args[0] === B), true);
});

Deno.test("U10: the contract lists the five routes, none an MCP tool; the pin is in the export catalog under the caller's subject alone", async () => {
  const s = served();
  const gen = JSON.parse(await Deno.readTextFile(new URL("./generated/openapi.json", import.meta.url)));
  const ops: Record<string, string> = {};
  for (const [path, item] of Object.entries<Record<string, { operationId?: string; "x-mcp-tool"?: unknown }>>(gen.paths)) {
    for (const [method, o] of Object.entries(item)) if (/pins/.test(path)) { ops[`${method} ${path}`] = o.operationId ?? ""; assert(!o["x-mcp-tool"], `${path} is no MCP tool`); }
  }
  assertEquals(ops, {
    "get /workbench/contract/podcasts/{id}/pins": "podcastPinsOfEpisode",
    "post /workbench/contract/podcasts/{id}/pins": "podcastPinCreate",
    "get /workbench/contract/podcast-pins": "podcastPinsList",
    "patch /workbench/contract/podcast-pins/{id}": "podcastPinEdit",
    "delete /workbench/contract/podcast-pins/{id}": "podcastPinRemove",
  });
  const kind = EXPORT_KINDS.find((k) => k.kind === "podcast_pins");
  assert(kind, "podcast_pins is in the data export catalog (rwr-data-delete finds the table there)");
  assertEquals(kind.scope, "private");
  const seen: { sql: string; args: unknown[] }[] = [];
  const db: Db = { query: <T>(sql: string, args: unknown[] = []) => { seen.push({ sql, args }); return Promise.resolve([] as T[]); }, tx: (f) => f(db) };
  await kind.collect({ db, sub: A });
  assertEquals(seen.length, 1);
  assert(/FROM public\.podcast_pins p WHERE p\.owner_sub = \$1 ORDER BY/.test(seen[0].sql), "the export reads by owner_sub = $1 and nothing else");
  assertEquals(seen[0].args, [A]);
  assertNotEquals(seen[0].args, [B]);
});

Deno.test("U11: a caller who is not the person (an admin acting as them, a service, an on-behalf caller) pins and reads nothing, at the repository too", async () => {
  const s = served();
  const mine = await pin(s, A, EP_SHARED, 5);
  assertEquals(mine.status, 201);
  const { createPin, allPins, pinsOfEpisode, editNote, removePin, pinnerOf } = await import("./repo/pod_pins.ts");
  const base = { sub: A, actor: A, name: A, key: A, kind: "user" as const };
  const acting = { ...base, impersonating: { reason: "r", since: "2026-12-01" } };
  for (const w of [acting, { ...base, kind: "service" as const }, { ...base, kind: "anonymous" as const }, { ...base, kind: "on-behalf" as const }, { ...base, actor: B }, { ...base, sub: "" }]) {
    assertEquals(pinnerOf(w), null);
    assertEquals(await allPins(s.db, w, 10, 0), null);
    assertEquals(await pinsOfEpisode(s.db, w, EP_SHARED), null);
    assertEquals(await editNote(s.db, w, mine.json.id, "x"), null);
    assertEquals(await removePin(s.db, w, mine.json.id), false);
    assertEquals(await createPin(s.db, w, EP_SHARED, 1, "x"), { refused: "not_found" });
  }
  assertEquals(pinnerOf(base), A);
  assertEquals(s.db.pins.length, 1);
});

Deno.test("U12: a person keeps at most PINS_PER_EPISODE_MAX pins on one episode (409, a plain message); another person's count does not matter", async () => {
  const full: Pin[] = Array.from({ length: PINS_PER_EPISODE_MAX }, (_, i) => ({
    id: `5d000000-0000-4000-8000-${String(100000 + i).padStart(12, "0")}`, owner_sub: A, episode_id: EP_SHARED, position_ms: i, note: "", created_at: "2026-12-01T00:00:00.000Z", updated_at: "2026-12-01T00:00:00.000Z",
  }));
  const s = served({ pins: full });
  const over = await pin(s, A, EP_SHARED, 5);
  assertEquals(over.status, 409);
  assertEquals(over.json, { error: TOO_MANY_MESSAGE });
  assertEquals((await pin(s, B, EP_SHARED, 5)).status, 201, "A's pins are no bound on B");
  assertEquals((await pin(s, A, EP_PRIVATE, 5)).status, 201, "the bound is per episode");
  assertEquals(s.db.pins.length, PINS_PER_EPISODE_MAX + 2);
});
