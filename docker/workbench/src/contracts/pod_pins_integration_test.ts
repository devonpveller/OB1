// deno test src/contracts/pod_pins_integration_test.ts - rwr-pod-pins-api over a REAL workbench and database, as TWO users
// (A owns the episodes, B is the other account). SKIPPED unless PPA_TEST_BASE and CONTRACT_TEST_DB_HOST are set;
// contract-test/run-pod-pins-tests.ps1 runs it in its disposable lab (the real initdb chain incl. slot 810, fixtures.sql, the :wt workbench
// logged in as ob_workbench with WORKSPACE_IDENTITY_HEADER=X-Test-Sub). Never point it at a live stack.
//
// P1..P9 are over HTTP (the whole route); R1..R7 call repo/pod_pins.ts and the export catalog directly over a Db logged in as ob_workbench
// (PPA_WB_DB_USER / PPA_WB_DB_PASSWORD) - they are the cases the lab's MUTANTS run (a mutated copy of the repo or the catalog mounted over
// the file in the test image; no image is rebuilt). D1..D2 are the database's own rights (the rights of service_role, anon, ob_app_memory and
// a plain login are asked of the database as those roles), run against the lab database as the superuser with SET ROLE.
// Environment: PPA_TEST_BASE, PPA_TEST_KEY, PPA_TEST_SUB_HEADER (default X-Test-Sub), PPA_TEST_MARKER_OUT (a file the run writes its planted
// markers to, so the runner can search the lab's logs), PPA_WB_DB_*, CONTRACT_TEST_DB_HOST/_PORT/_USER/_PASSWORD.
import { assert, assertEquals, assertNotEquals } from "jsr:@std/assert@1";
import { Pool } from "postgres";
import { poolDb } from "./db.ts";
import type { Identity } from "../middleware/identity.ts";
// loaded when an R case runs (so that before the item's code exists each R case fails on its own, instead of the whole file failing to load)
// @ts-ignore: the module is absent in the red run
type Pins = typeof import("./repo/pod_pins.ts");
interface Pn { id: string; note: string }
const loadPins = (): Promise<Pins> => import("./repo/pod_pins.ts");
import { EXPORT_KINDS } from "../data_export/catalog.ts";

const BASE = (Deno.env.get("PPA_TEST_BASE") ?? "").replace(/\/+$/, "");
const KEY = Deno.env.get("PPA_TEST_KEY") ?? "";
const HOST = Deno.env.get("CONTRACT_TEST_DB_HOST");
const SUB_HEADER = Deno.env.get("PPA_TEST_SUB_HEADER") ?? "X-Test-Sub";
const MARKER_OUT = Deno.env.get("PPA_TEST_MARKER_OUT") ?? "";
const WB_USER = Deno.env.get("PPA_WB_DB_USER") ?? "";
const WB_PW = Deno.env.get("PPA_WB_DB_PASSWORD") ?? "";
const ignore = !BASE || !HOST;
const mk = (user: string, password: string) =>
  new Pool({ hostname: HOST!, port: Number(Deno.env.get("CONTRACT_TEST_DB_PORT") ?? 5432), database: "openbrain", user, password }, 3, true);
const pool = !ignore ? mk(Deno.env.get("CONTRACT_TEST_DB_USER") ?? "postgres", Deno.env.get("CONTRACT_TEST_DB_PASSWORD") ?? "") : null;
const wbPool = !ignore && WB_USER ? mk(WB_USER, WB_PW) : null;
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
const A = `lab-ppa-a-${RUN}`;
const B = `lab-ppa-b-${RUN}`;
const C = `lab-ppa-c-${RUN}`;
// planted markers: a pin note of A's and of B's, and text in a title. None may reach another user, a shared table or a log.
const M = { noteA: `PpaNoteSecretA${rnd()}`, noteB: `PpaNoteSecretB${rnd()}`, noteEdit: `PpaNoteEdited${rnd()}`, noteC: `PpaNoteSecretC${rnd()}` };
const who = (sub: string): Identity => ({ sub, actor: sub, name: sub, key: sub, kind: "user" });

// deno-lint-ignore no-explicit-any
interface Res { status: number; json: any; text: string; headers: Headers }
async function call(method: string, path: string, body: unknown, sub: string | null): Promise<Res> {
  const headers: Record<string, string> = { "x-brain-key": KEY };
  if (sub) headers[SUB_HEADER] = sub;
  if (body !== undefined) headers["content-type"] = "application/json";
  const r = await fetch(`${BASE}/workbench/contract${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch { /* not json */ }
  return { status: r.status, json, text, headers: r.headers };
}
const asA = (m: string, p: string, b?: unknown) => call(m, p, b, A);
const asB = (m: string, p: string, b?: unknown) => call(m, p, b, B);
const pinOn = (sub: string, ep: string, position: number, note?: string) => call("POST", `/podcasts/${ep}/pins`, { position, ...(note === undefined ? {} : { note }) }, sub);
const sig = (r: Res) => JSON.stringify([...r.headers.entries()].filter(([k]) => !["date", "content-length"].includes(k)).sort());

const EP: Record<string, string> = {};
let setupOnce: Promise<void> | undefined;
const setup = () => (setupOnce ??= doSetup());
async function episode(owner: string, key: string, shared: boolean, seconds: number | null = 120) {
  const id = crypto.randomUUID();
  await sql(`INSERT INTO public.podcast_episodes (id, owner_sub, shared, title, team_id, audio_format, seconds, archive_dir) VALUES ($1, $2, $3, $4, NULL, 'mp3', $5, $6)`,
    [id, owner, shared, `Episode ${key} ${RUN}`, seconds, `/mounts/podcast-archive/renders/${key}-${RUN}`]);
  EP[key] = id;
}
async function doSetup() {
  if (MARKER_OUT) await Deno.writeTextFile(MARKER_OUT, Object.values(M).join("\n") + "\n");
  await episode(A, "shared", true);
  await episode(A, "private", false);
  await episode(B, "bown", false);
  await episode(A, "nolen", true, null);
  await episode(A, "later", true); // shared now, unshared (and shared again) by the tests
}

// ============ over HTTP ============

t("P1: A pins, lists the episode's pins and the Pinned tab's, edits the note and deletes - a real database, real rights", async () => {
  await setup();
  const made = await pinOn(A, EP.shared, 12.5, M.noteA);
  assertEquals(made.status, 201, made.text);
  assertEquals(made.json.position, 12.5);
  assertEquals(made.json.note, M.noteA);
  assertEquals(made.json.episode_id, EP.shared);
  assertEquals(made.headers.get("cache-control"), "private, no-store");
  const second = await pinOn(A, EP.shared, 3);
  const third = await pinOn(A, EP.private, 7.25);
  const ep = await asA("GET", `/podcasts/${EP.shared}/pins`);
  assertEquals(ep.json.pins.map((p: { position: number }) => p.position), [3, 12.5]);
  assertEquals(ep.json.total, 2);
  const all = await asA("GET", `/podcast-pins`);
  assertEquals(all.json.total, 3);
  assertEquals(all.json.pins[0].id, third.json.id); // newest first
  const edited = await asA("PATCH", `/podcast-pins/${made.json.id}`, { note: M.noteEdit });
  assertEquals(edited.status, 200, edited.text);
  assertEquals(edited.json.note, M.noteEdit);
  assertEquals(edited.json.position, 12.5);
  assertEquals((await asA("DELETE", `/podcast-pins/${second.json.id}`)).json, { id: second.json.id });
  assertEquals((await asA("GET", `/podcasts/${EP.shared}/pins`)).json.total, 1);
  const rows = await sql(`SELECT owner_sub, position_ms, note FROM public.podcast_pins WHERE id = $1`, [made.json.id]);
  assertEquals(rows[0].owner_sub, A);
  assertEquals(rows[0].position_ms, 12500);
});

t("P2: two identities - B's pin on A's SHARED episode is B's alone; neither lists, counts or reads the other's; the episode list says nothing of pins", async () => {
  await setup();
  const a = await pinOn(A, EP.shared, 40, M.noteA);
  const b = await pinOn(B, EP.shared, 50, M.noteB);
  assertEquals(b.status, 201, b.text);
  const bEp = await asB("GET", `/podcasts/${EP.shared}/pins`);
  const bAll = await asB("GET", `/podcast-pins`);
  const aEp = await asA("GET", `/podcasts/${EP.shared}/pins`);
  const aAll = await asA("GET", `/podcast-pins`);
  assertEquals(bEp.json.pins.map((p: { id: string }) => p.id), [b.json.id]);
  assertEquals(bEp.json.total, 1);
  assertEquals(bAll.json.total, 1);
  assert(!aEp.json.pins.some((p: { id: string }) => p.id === b.json.id) && !aAll.json.pins.some((p: { id: string }) => p.id === b.json.id));
  for (const r of [bEp, bAll, b]) assert(!r.text.includes(M.noteA) && !r.text.includes(M.noteEdit) && !r.text.includes(a.json.id), "nothing of A's pins reaches B");
  for (const r of [aEp, aAll]) assert(!r.text.includes(M.noteB) && !r.text.includes(b.json.id), "nothing of B's pins reaches A");
  const owners = await sql<{ id: string; owner_sub: string }>(`SELECT id::text AS id, owner_sub FROM public.podcast_pins WHERE id = ANY($1::uuid[])`, [[a.json.id, b.json.id]]);
  assertEquals(owners.find((o) => o.id === b.json.id)?.owner_sub, B, "B's pin on A's episode is B's, not the episode owner's");
  assertEquals(owners.find((o) => o.id === a.json.id)?.owner_sub, A);
  // the episode lists carry nothing of pins to B (no count, no flag, no id)
  for (const path of ["/podcasts", "/podcasts?limit=200"]) {
    const l = await asB("GET", path);
    assertEquals(l.status, 200);
    assert(!l.text.includes(a.json.id) && !l.text.includes(M.noteA) && !/"pin/i.test(l.text), `${path}: nothing that tells B A's pins exist`);
  }
  // B cannot edit or remove A's pin, by id
  assertEquals((await asB("PATCH", `/podcast-pins/${a.json.id}`, { note: "x" })).status, 404);
  assertEquals((await asB("DELETE", `/podcast-pins/${a.json.id}`)).status, 404);
  assertEquals((await sql(`SELECT note FROM public.podcast_pins WHERE id = $1`, [a.json.id]))[0].note, M.noteA);
});

t("P3: every 404 - not yours, missing, malformed, an unshared episode, a pin on an episode B cannot open - is byte-identical, headers included", async () => {
  await setup();
  const aPrivate = await pinOn(A, EP.private, 5, M.noteA);
  const aShared = await pinOn(A, EP.shared, 6);
  const ghost = "5d000000-0000-4000-8000-0000000000ff";
  const cases: [string, Res][] = [
    ["create on A's unshared episode", await pinOn(B, EP.private, 5, "x")],
    ["list A's unshared episode", await asB("GET", `/podcasts/${EP.private}/pins`)],
    ["create on a missing episode", await pinOn(B, ghost, 5)],
    ["list a missing episode", await asB("GET", `/podcasts/${ghost}/pins`)],
    ["create on a malformed id", await pinOn(B, "not-a-uuid", 5)],
    ["list a malformed id", await asB("GET", `/podcasts/not-a-uuid/pins`)],
    ["edit A's pin", await asB("PATCH", `/podcast-pins/${aPrivate.json.id}`, { note: "x" })],
    ["edit A's pin on a shared episode", await asB("PATCH", `/podcast-pins/${aShared.json.id}`, { note: "x" })],
    ["delete A's pin", await asB("DELETE", `/podcast-pins/${aPrivate.json.id}`)],
    ["edit a missing pin", await asB("PATCH", `/podcast-pins/${ghost}`, { note: "x" })],
    ["delete a missing pin", await asB("DELETE", `/podcast-pins/${ghost}`)],
    ["edit a malformed pin id", await asB("PATCH", `/podcast-pins/zzz`, { note: "x" })],
    ["delete a malformed pin id", await asB("DELETE", `/podcast-pins/zzz`)],
    ["a bad position on an unshared episode is still the 404", await call("POST", `/podcasts/${EP.private}/pins`, { position: 99999 }, B)],
  ];
  const [, first] = cases[0];
  assertEquals(first.status, 404);
  for (const [what, r] of cases) {
    assertEquals(r.status, 404, what);
    assertEquals(r.text, first.text, `${what}: body`);
    assertEquals(sig(r), sig(first), `${what}: headers`);
  }
  assert(!first.text.includes(M.noteA) && !first.text.includes(aPrivate.json.id));
  // A's own pins were not touched by any of it
  assertEquals((await sql(`SELECT count(*)::int AS n FROM public.podcast_pins WHERE id = ANY($1::uuid[])`, [[aPrivate.json.id, aShared.json.id]]))[0].n, 2);
});

t("P4: an episode unshared later stops returning the pinner's pins to every route; shared again, they return; the owner's own never change", async () => {
  await setup();
  const mine = await pinOn(A, EP.later, 2, "mine");
  const theirs = await pinOn(B, EP.later, 4, M.noteB);
  assertEquals(theirs.status, 201, theirs.text);
  assert((await asB("GET", `/podcast-pins`)).json.pins.some((p: { id: string }) => p.id === theirs.json.id));
  await sql(`UPDATE public.podcast_episodes SET shared = false WHERE id = $1`, [EP.later]);
  try {
    const all = await asB("GET", `/podcast-pins`);
    assert(!all.json.pins.some((p: { id: string }) => p.id === theirs.json.id), "not in the Pinned tab");
    const ghost = await asB("GET", `/podcasts/5d000000-0000-4000-8000-0000000000fe/pins`);
    for (const r of [await asB("GET", `/podcasts/${EP.later}/pins`), await pinOn(B, EP.later, 1),
      await asB("PATCH", `/podcast-pins/${theirs.json.id}`, { note: "x" }), await asB("DELETE", `/podcast-pins/${theirs.json.id}`)]) {
      assertEquals(r.status, 404);
      assertEquals(r.text, ghost.text);
      assertEquals(sig(r), sig(ghost));
    }
    assertEquals((await asB("GET", `/podcast-pins`)).json.total, all.json.total, "the total does not count it either");
    assert((await asA("GET", `/podcast-pins`)).json.pins.some((p: { id: string }) => p.id === mine.json.id), "A's own pin on A's own episode: still there");
  } finally {
    await sql(`UPDATE public.podcast_episodes SET shared = true WHERE id = $1`, [EP.later]);
  }
  assert((await asB("GET", `/podcast-pins`)).json.pins.some((p: { id: string }) => p.id === theirs.json.id), "shared again: the pin is back");
  assertEquals((await sql(`SELECT note FROM public.podcast_pins WHERE id = $1`, [theirs.json.id]))[0].note, M.noteB, "nothing was rewritten");
});

t("P5: a position beyond the episode's length is refused with a plain message and writes nothing; the end is allowed; an episode of unknown length takes a sane one", async () => {
  await setup();
  const before = (await sql(`SELECT count(*)::int AS n FROM public.podcast_pins WHERE owner_sub = $1`, [A]))[0].n;
  const past = await pinOn(A, EP.shared, 120.5, "late");
  assertEquals(past.status, 400);
  assertEquals(past.json, { error: "That moment is after the end of this episode." });
  assertEquals((await pinOn(A, EP.shared, 120)).status, 201);
  assertEquals((await pinOn(A, EP.shared, 0)).status, 201);
  assertEquals((await pinOn(A, EP.nolen, 3000)).status, 201);
  assertEquals((await pinOn(A, EP.nolen, 90000)).status, 400);
  assertEquals((await pinOn(A, EP.shared, -2)).status, 400);
  assertEquals((await sql(`SELECT count(*)::int AS n FROM public.podcast_pins WHERE owner_sub = $1`, [A]))[0].n, before + 3);
  assertEquals((await call("POST", `/podcasts/${EP.shared}/pins`, { position: 1, owner_sub: B }, A)).status, 400);
  assertEquals((await call("POST", `/podcasts/${EP.shared}/pins`, { position: 1, note: "x".repeat(501) }, A)).status, 400);
});

t("P6: a pin note is private text - a planted marker is in no shared surface, no other table, no list or search B can reach", async () => {
  await setup();
  await pinOn(A, EP.shared, 9, M.noteA);
  await pinOn(C, EP.shared, 9, M.noteC);
  // every table of the public schema but podcast_pins: the marker is in none (shared tables, the research corpus, the ops tables, logs of work)
  const tables = await sql<{ t: string }>(`SELECT table_name AS t FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name <> 'podcast_pins' ORDER BY 1`);
  assert(tables.length > 50, "the whole schema is scanned");
  const hits: string[] = [];
  for (const { t: tb } of tables) {
    for (const mk of [M.noteA, M.noteB, M.noteC, M.noteEdit]) {
      const r = await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public."${tb.replace(/"/g, "")}" x WHERE x::text LIKE $1`, [`%${mk}%`]);
      if (r[0].n) hits.push(`${tb}:${mk}`);
    }
  }
  assertEquals(hits, [], "the marker is in no other table");
  // the shared reads: search, the episode list, a page of the workbench's shared surfaces - as B and as A
  for (const sub of [A, B]) {
    // the search echoes its own query, so the query is the markers' COMMON PREFIX: a whole marker in an answer can only be a leaked result
    for (const path of ["/search?q=PpaNoteSecret", "/search?q=PpaNote", "/podcasts", "/podcasts/requests", "/notifications?limit=200"]) {
      const r = await call("GET", path, undefined, sub);
      for (const mk of sub === B ? [M.noteA, M.noteC] : [M.noteB, M.noteC]) assert(!r.text.includes(mk), `${sub === A ? "A" : "B"} ${path}: no foreign marker`);
    }
  }
  // a refused call echoes nothing
  const refused = await asA("PATCH", `/podcast-pins/${crypto.randomUUID()}`, { note: M.noteA });
  assertEquals(refused.status, 404);
  assert(!refused.text.includes(M.noteA));
});

t("P7: a service key (and the seam's refusal) gets no pins; an act-as admin shape is the repository's R5", async () => {
  await setup();
  const SVC = Deno.env.get("PPA_SERVICE_KEY") ?? "";
  assert(SVC, "the lab workbench has a service key");
  const asService = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(`${BASE}/workbench/contract${path}`, {
      method, headers: { "x-brain-key": SVC, ...(body === undefined ? {} : { "content-type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, text: await r.text() };
  };
  const list = await asService("GET", `/podcast-pins`);
  assertEquals(list.status, 403);
  assertEquals((await asService("POST", `/podcasts/${EP.shared}/pins`, { position: 1 })).status, 403);
  assertEquals((await asService("GET", `/podcasts/${EP.shared}/pins`)).status, 403);
  assert(!list.text.includes("note"));
});

// ============ the repository over a Db logged in as ob_workbench (what the mutants run) ============

const rt = (name: string, fn: (db: ReturnType<typeof poolDb>, pins: Pins) => Promise<void>) =>
  Deno.test({ name, ignore: ignore || !wbPool, sanitizeOps: false, sanitizeResources: false, fn: async () => { await setup(); await fn(poolDb(wbPool!), await loadPins()); } });

rt("R1: the lists, the totals and the by-id reads are the caller's own only (owner filter on every statement)", async (db, pins) => {
  const a = await pins.createPin(db, who(A), EP.shared, 61, M.noteA);
  const b = await pins.createPin(db, who(B), EP.shared, 62, M.noteB);
  assert("pin" in a && "pin" in b);
  const aList = await pins.pinsOfEpisode(db, who(A), EP.shared);
  const bList = await pins.pinsOfEpisode(db, who(B), EP.shared);
  assert(aList!.every((p: Pn) => p.note !== M.noteB) && aList!.some((p: Pn) => p.id === a.pin.id));
  assert(bList!.every((p: Pn) => p.note !== M.noteA) && bList!.some((p: Pn) => p.id === b.pin.id));
  const aAll = await pins.allPins(db, who(A), 500, 0);
  const bAll = await pins.allPins(db, who(B), 500, 0);
  assert(aAll!.pins.every((p: Pn) => p.note !== M.noteB));
  assert(bAll!.pins.every((p: Pn) => p.note !== M.noteA));
  const count = (await sql<{ n: number; sub: string }>(`SELECT count(*)::int AS n, p.owner_sub AS sub FROM public.podcast_pins p JOIN public.podcast_episodes e ON e.id = p.episode_id AND e.origin = 'render' AND (e.owner_sub = p.owner_sub OR e.shared) WHERE p.owner_sub IN ($1, $2) GROUP BY p.owner_sub`, [A, B]));
  assertEquals(aAll!.total, count.find((c) => c.sub === A)!.n, "A's total is A's own count");
  assertEquals(bAll!.total, count.find((c) => c.sub === B)!.n, "B's total is B's own count");
  assertEquals(await pins.editNote(db, who(B), a.pin.id, "stolen"), null);
  assertEquals(await pins.removePin(db, who(B), a.pin.id), false);
  assertEquals((await sql(`SELECT note FROM public.podcast_pins WHERE id = $1`, [a.pin.id]))[0].note, M.noteA);
});

rt("R2: a pin on someone else's shared episode is written as the PINNER (never the episode's owner)", async (db, pins) => {
  const b = await pins.createPin(db, who(B), EP.shared, 70, M.noteB);
  assert("pin" in b);
  assertEquals((await sql(`SELECT owner_sub FROM public.podcast_pins WHERE id = $1`, [b.pin.id]))[0].owner_sub, B);
  assert((await pins.pinsOfEpisode(db, who(A), EP.shared))!.every((p: Pn) => p.id !== b.pin.id), "the episode's owner does not see it");
  assertEquals(await pins.editNote(db, who(A), b.pin.id, "x"), null);
  assertEquals(await pins.removePin(db, who(A), b.pin.id), false);
});

rt("R3: the episode must be openable by the pinner: not another person's unshared episode, not a missing one", async (db, pins) => {
  assertEquals(await pins.createPin(db, who(B), EP.private, 5, "x"), { refused: "not_found" });
  assertEquals(await pins.pinsOfEpisode(db, who(B), EP.private), null);
  assertEquals(await pins.createPin(db, who(A), crypto.randomUUID(), 5, "x"), { refused: "not_found" });
  const mine = await pins.createPin(db, who(A), EP.private, 5, "x");
  assert("pin" in mine, "A's own unshared episode");
});

rt("R4: an episode unshared later returns nothing to the pinner (list, total, edit, remove); shared again, it returns", async (db, pins) => {
  const b = await pins.createPin(db, who(B), EP.later, 20, M.noteB);
  assert("pin" in b);
  const before = (await pins.allPins(db, who(B), 500, 0))!.total;
  // every pin of B's on this episode (earlier cases left some) goes out of sight with it
  const onLater = (await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.podcast_pins WHERE owner_sub = $1 AND episode_id = $2`, [B, EP.later]))[0].n;
  await sql(`UPDATE public.podcast_episodes SET shared = false WHERE id = $1`, [EP.later]);
  try {
    const all = await pins.allPins(db, who(B), 500, 0);
    assert(all!.pins.every((p: Pn) => p.id !== b.pin.id));
    assertEquals(all!.total, before - onLater);
    assertEquals(await pins.pinsOfEpisode(db, who(B), EP.later), null);
    assertEquals(await pins.editNote(db, who(B), b.pin.id, "x"), null);
    assertEquals(await pins.removePin(db, who(B), b.pin.id), false);
    assertEquals(await pins.createPin(db, who(B), EP.later, 1, "x"), { refused: "not_found" });
  } finally {
    await sql(`UPDATE public.podcast_episodes SET shared = true WHERE id = $1`, [EP.later]);
  }
  assertEquals((await pins.allPins(db, who(B), 500, 0))!.total, before);
});

rt("R5: a caller who is not the person (an admin acting as them, a service, an on-behalf caller) pins and reads nothing", async (db, pins) => {
  const a = await pins.createPin(db, who(A), EP.shared, 80, "x");
  assert("pin" in a);
  // the real shape of an act-as has actor !== sub (the actor check refuses it); this one has actor === sub and ONLY the impersonation marker
  const acting: Identity = { ...who(A), impersonating: { reason: "r", since: "2026-12-01" } };
  const actingAsOther: Identity = { ...who(B), sub: A, impersonating: { reason: "r", since: "2026-12-01" } };
  const svc: Identity = { ...who(A), kind: "service" };
  for (const w of [acting, actingAsOther, svc, { ...who(A), actor: B }]) {
    assertEquals(await pins.allPins(db, w, 10, 0), null);
    assertEquals(await pins.pinsOfEpisode(db, w, EP.shared), null);
    assertEquals(await pins.editNote(db, w, a.pin.id, "x"), null);
    assertEquals(await pins.removePin(db, w, a.pin.id), false);
    assertEquals(await pins.createPin(db, w, EP.shared, 1, "x"), { refused: "not_found" });
  }
});

rt("R6: the data export holds the caller's own pins (every one, notes included) and nobody else's", async (db, pins) => {
  const kind = EXPORT_KINDS.find((k) => k.kind === "podcast_pins");
  assert(kind, "podcast_pins is in the export catalog");
  const a = await pins.createPin(db, who(A), EP.shared, 90, M.noteA);
  const b = await pins.createPin(db, who(B), EP.shared, 91, M.noteB);
  assert("pin" in a && "pin" in b);
  const outA = JSON.stringify((await kind.collect({ db, sub: A })).rows);
  const outB = JSON.stringify((await kind.collect({ db, sub: B })).rows);
  assert(outA.includes(a.pin.id) && outA.includes(M.noteA));
  assert(!outA.includes(b.pin.id) && !outA.includes(M.noteB), "A's export has none of B's");
  assert(outB.includes(b.pin.id) && !outB.includes(a.pin.id) && !outB.includes(M.noteA), "B's export has none of A's");
  // also a pin on an episode unshared since (their own text)
  await sql(`UPDATE public.podcast_episodes SET shared = false WHERE id = $1`, [EP.later]);
  try {
    const l = await pins.createPin(db, who(A), EP.later, 3, "own");
    assert("pin" in l);
    assert(JSON.stringify((await kind.collect({ db, sub: A })).rows).includes(l.pin.id));
  } finally {
    await sql(`UPDATE public.podcast_episodes SET shared = true WHERE id = $1`, [EP.later]);
  }
});

rt("R7: the per-episode bound and the position rule hold in the repository, not only in the route", async (db, pins) => {
  const past = await pins.createPin(db, who(A), EP.shared, 9999, "x");
  assertEquals(past, { refused: "past_end" });
  const last = await pins.createPin(db, who(A), EP.shared, 120, "x");
  assert("pin" in last);
});

// ============ the database's own rights ============

t("D1: service_role, anon, ob_app_memory and a plain login are refused every right on podcast_pins (also by column); ob_workbench alone holds them", async () => {
  await setup();
  const c = await pool!.connect();
  try {
    const roles = (await c.queryObject<{ rolname: string }>(
      `SELECT rolname FROM pg_roles WHERE rolname IN ('service_role', 'anon', 'authenticated', 'ob_app_memory', 'ob_workbench') ORDER BY 1`)).rows.map((r) => r.rolname);
    assert(roles.includes("service_role") && roles.includes("ob_app_memory") && roles.includes("ob_workbench"), `roles present: ${roles}`);
    await c.queryObject(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ppa_plain') THEN CREATE ROLE ppa_plain NOLOGIN; END IF; END $$`);
    for (const role of [...roles.filter((r) => r !== "ob_workbench"), "ppa_plain"]) {
      for (const stmt of [`SELECT count(*) FROM public.podcast_pins`, `SELECT note FROM public.podcast_pins`, `INSERT INTO public.podcast_pins (owner_sub, episode_id, position_ms) VALUES ('x', '${EP.shared}', 1)`,
        `UPDATE public.podcast_pins SET note = 'x'`, `DELETE FROM public.podcast_pins`]) {
        await c.queryObject("BEGIN");
        let denied = false;
        try {
          await c.queryObject(`SET LOCAL ROLE ${role}`);
          await c.queryObject(stmt);
        } catch (e) {
          denied = /permission denied|row-level security/i.test((e as Error).message);
        }
        await c.queryObject("ROLLBACK");
        assert(denied, `${role} must be refused: ${stmt}`);
      }
      const col = (await c.queryObject<{ ok: boolean }>(
        `SELECT bool_or(has_column_privilege($1, 'public.podcast_pins', attname, 'SELECT')) AS ok FROM pg_attribute WHERE attrelid = 'public.podcast_pins'::regclass AND attnum > 0 AND NOT attisdropped`, [role])).rows[0].ok;
      assertEquals(col, false, `${role}: no column right`);
    }
    // ob_workbench reads and writes, but only as a login that is not the owner
    await c.queryObject("BEGIN");
    await c.queryObject(`SET LOCAL ROLE ob_workbench`);
    const n = (await c.queryObject<{ n: number }>(`SELECT count(*)::int AS n FROM public.podcast_pins`)).rows[0].n;
    assert(n >= 0);
    await c.queryObject("ROLLBACK");
  } finally {
    c.release();
  }
});

t("D2: RLS is enabled and forced and the one policy is the ob_workbench one (the check file itself is run by the runner: check-podcast-pins.sql)", async () => {
  await setup();
  const f = (await sql<{ rls: boolean; force: boolean; pol: number; roles: string }>(
    `SELECT c.relrowsecurity AS rls, c.relforcerowsecurity AS force, (SELECT count(*)::int FROM pg_policy WHERE polrelid = c.oid) AS pol,
            (SELECT string_agg(r::regrole::text, ',') FROM pg_policy p, unnest(p.polroles) r WHERE p.polrelid = c.oid) AS roles
       FROM pg_class c WHERE c.oid = 'public.podcast_pins'::regclass`))[0];
  assertEquals([f.rls, f.force, f.pol, f.roles], [true, true, 1, "ob_workbench"]);
  assertNotEquals(WB_USER, "");
});
