// rw-flag-once: the new server before and just after slot 823 is applied (driven by run-flags-tests.ps1 step 5d, which drops and
// re-applies the index under the running workbench). SKIPPED unless FLAGS_TEST_BASE, CONTRACT_TEST_DB_HOST and PRESLOT_PHASE are set.
//   PRESLOT_PHASE=before  the index is NOT there: a flag is made as before (201), a repeat is a second flag (201, no rule), nothing fails
//   PRESLOT_PHASE=inside  the slot was applied a moment ago (the server still remembers "no index"): a repeat is the existing flag
//                         (200, already_flagged), never a 500; a new item is a new flag (201)
//   PRESLOT_PHASE=after   the window has passed: the same, through the normal path
import { assert, assertEquals } from "jsr:@std/assert@1";
import { Pool } from "postgres";

const BASE = (Deno.env.get("FLAGS_TEST_BASE") ?? "").replace(/\/+$/, "");
const KEY = Deno.env.get("FLAGS_TEST_KEY") ?? "";
const HOST = Deno.env.get("CONTRACT_TEST_DB_HOST");
const PHASE = Deno.env.get("PRESLOT_PHASE") ?? "";
const ignore = !BASE || !HOST || !PHASE;
const SRC = "11111111-1111-4111-8111-111111111111";
const CLAIM = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const REF = "f2000000-0000-4000-8000-000000000001";
const WHO = Deno.env.get("PRESLOT_WHO") ?? "preslot-person";
const FL = "/workbench/contract/flags";
const flag = async (item_kind: string, item_id: string) => {
  const r = await fetch(BASE + FL, {
    method: "POST", headers: { "x-brain-key": KEY, "X-Test-Sub": WHO, "content-type": "application/json" },
    body: JSON.stringify({ item_kind, item_id, reason: "other", note: "n", from: { kind: "source", ref: SRC } }),
  });
  const text = await r.text();
  return { status: r.status, json: (() => { try { return JSON.parse(text); } catch { return {}; } })(), text };
};
async function open(kind: string, id: string) {
  const pool = new Pool({ hostname: HOST!, port: Number(Deno.env.get("CONTRACT_TEST_DB_PORT") ?? 5432), database: "openbrain", user: Deno.env.get("CONTRACT_TEST_DB_USER") ?? "postgres", password: Deno.env.get("CONTRACT_TEST_DB_PASSWORD") ?? "" }, 1, true);
  const c = await pool.connect();
  try {
    return (await c.queryObject<{ n: number }>(`SELECT count(*)::int AS n FROM public.user_flags WHERE owner_sub = $1 AND item_kind = $2 AND item_id = $3 AND state = 'open'`, [WHO, kind, id])).rows[0].n;
  } finally {
    c.release();
    await pool.end();
  }
}

Deno.test({ name: `preslot (${PHASE})`, ignore, sanitizeOps: false, sanitizeResources: false, fn: async () => {
  if (PHASE === "before") {
    const a = await flag("claim", CLAIM);
    const b = await flag("claim", CLAIM);
    assertEquals([a.status, b.status], [201, 201], `${a.text} ${b.text}`);
    assert(a.json.id !== b.json.id);
    assertEquals(await open("claim", CLAIM), 2, "without the slot there is no rule: two open flags, as today");
  } else if (PHASE === "inside" || PHASE === "after") {
    const again = await flag("claim", CLAIM);
    assertEquals(again.status, 200, again.text);
    assertEquals(again.json.already_flagged, true);
    // a new item per phase (the person is the same in both): REF inside the window, the source itself after it
    const [kind, id] = PHASE === "inside" ? ["reference", REF] : ["source", SRC];
    const fresh = await flag(kind, id);
    assertEquals(fresh.status, 201, fresh.text);
    assertEquals((await flag(kind, id)).status, 200);
    assertEquals(await open("claim", CLAIM), 1);
    assertEquals(await open(kind, id), 1);
  } else throw new Error(`unknown phase ${PHASE}`);
} });
