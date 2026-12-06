// deno test --allow-read --allow-env src/contracts/private_cursor_forged_test.ts - rw-private-sources-list, tester attempt 1 F2: a cursor whose
// timestamp has the SHAPE but is not a real instant (month 13, +99 offset, February 30th, 24:00:00, second 60, year 0000) never reaches the database
// (Postgres answers 22008 / 22009: a 400 or a 500). It is "a cursor that does not parse": the FIRST page, for all three paged private routes
// (claims, jobs, sources/list), which share one cursor() helper. 'infinity', 'epoch' and a 7-digit fraction do not even have the shape. A real stamp
// is passed on exactly as written, microseconds kept, so tied rows still page exactly.
import { assert, assertEquals } from "jsr:@std/assert@1";
import { Hono } from "hono";
import { createContractApp } from "./app.ts";
import { RegistryReader } from "./registry.ts";
import { unavailableScorer } from "./logic/reopen.ts";
import type { Db } from "./db.ts";
import type { Identity } from "../middleware/identity.ts";

const A = "lab-owner-aaaa-0001";
const ID = "f5000000-0000-4000-8000-000000000001";
const b64u = (s: string) => btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const ROUTES: [string, number][] = [["claims", 5], ["jobs", 1], ["sources/list", 2]]; // [route, index of the `before` stamp in the query's arguments]

function rig() {
  const calls: { sql: string; args: unknown[] }[] = [];
  const db: Db = {
    query: <T>(sql: string, args: unknown[] = []) => {
      calls.push({ sql, args });
      return Promise.resolve([] as T[]);
    },
    tx: () => Promise.reject(new Error("no tx here")),
  };
  const app = createContractApp({
    db, registry: new RegistryReader(db), scorer: unavailableScorer, embed: () => Promise.reject(new Error("never")),
    chunk: () => [], mountsRoot: "/mounts", streamPollMs: 1000, log: () => {}, privateEmbed: null, privateView: { signIn: true, defaultSub: "" },
  });
  const who: Identity = { sub: A, actor: A, name: "a", key: A, kind: "user", admin: false, impersonating: null };
  const outer = new Hono();
  outer.use("*", async (c, next) => { c.set("identity" as never, who as never); await next(); });
  outer.route("/", app);
  return { outer, calls };
}

const FORGED = [
  "2026-13-45 99:99:99+00", "2026-13-01 00:00:00+00", "2026-07-01 08:00:00+99", "2026-02-30 00:00:00+00", "2026-04-31 12:00:00Z", "2026-07-01 24:00:00+00",
  "2026-07-01 12:60:00+00", "2026-07-01 12:00:60+00", "0000-01-01 00:00:00+00", "2026-00-10 00:00:00+00", "2026-07-00 00:00:00+00", "2026-07-01 12:00:00+16",
  "2025-02-29 00:00:00+00", "1900-02-29 00:00:00+00", "2100-02-29 00:00:00+00", "2026-07-01 12:00:00+05:99",
  // no shape at all
  "infinity", "-infinity", "epoch", "now", "2026-07-01 12:00:00.1234567+00", "2026-07-01", "9999999999",
];

for (const [route, idx] of ROUTES) {
  Deno.test(`${route}: a forged cursor stamp never reaches the database; the first page is answered (200, no-store)`, async () => {
    for (const at of FORGED) {
      const r = rig();
      const res = await r.outer.request(`/workbench/contract/private/${route}?limit=3&before=${encodeURIComponent(b64u(`${at}|${ID}`))}`);
      assertEquals(res.status, 200, `${at}: ${res.status}`);
      assertEquals(res.headers.get("cache-control"), "no-store, private", at);
      assert(r.calls.length === 1, `${at}: one query (the first page)`);
      assertEquals(r.calls[0].args[idx], null, `${at}: the stamp was not passed on`);
      assertEquals(r.calls[0].args[idx + 1], null, `${at}: nor its id`);
    }
  });

  Deno.test(`${route}: a real stamp (microseconds, an offset, 29 February of a leap year, +15:59) is passed on exactly as written`, async () => {
    for (const at of ["2026-07-01 08:00:00.123456+00", "2026-07-01T08:00:00Z", "2024-02-29 23:59:59.999999+15:59", "2026-12-31 23:59:59-12", "2000-02-29 00:00:00+00", "2400-02-29 00:00:00+00", "0001-01-01 00:00:00+00"]) {
      const r = rig();
      const res = await r.outer.request(`/workbench/contract/private/${route}?limit=3&before=${encodeURIComponent(b64u(`${at}|${ID}`))}`);
      assertEquals(res.status, 200, at);
      assertEquals(r.calls[0].args[idx], at, `${at}: passed on unchanged`);
      assertEquals(r.calls[0].args[idx + 1], ID);
    }
  });
}
