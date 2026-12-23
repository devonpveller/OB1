// deno test --allow-env --allow-read --allow-net src/db/start_wait_test.ts - rw-wb-db-pool-reconnect, review 1 B2.
// waitForDatabase (src/db/start_wait.ts) and the ORDER of the start-up path in src/main.ts. The whole path (the real main.ts against a database that is down at
// start, then comes back) is run by the lab: contract-test/run-pool-reconnect-lab.ps1 -Phases startdown.
import { assert, assertEquals } from "jsr:@std/assert@1";
import { waitForDatabase } from "./start_wait.ts";

function clock() {
  const c = { t: 0, sleeps: [] as number[], lines: [] as string[] };
  return {
    c,
    opts: {
      everyMs: 2000,
      remindMs: 60_000,
      log: (m: string) => c.lines.push(m),
      sleep: (ms: number) => { c.sleeps.push(ms); c.t += ms; return Promise.resolve(); },
      now: () => c.t,
    },
  };
}

Deno.test("a database that answers at once: no wait, no log", async () => {
  const { c, opts } = clock();
  assertEquals(await waitForDatabase({ ...opts, probe: () => Promise.resolve(true) }), 0);
  assertEquals(c.lines.length, 0);
  assertEquals(c.sleeps.length, 0);
});

Deno.test("a database that answers later: one line when the wait starts, one when it ends, a probe after every sleep", async () => {
  const { c, opts } = clock();
  let probes = 0;
  const waited = await waitForDatabase({ ...opts, probe: () => Promise.resolve(++probes >= 5) }); // answers on the 5th probe
  assertEquals(c.sleeps, [2000, 2000, 2000, 2000]);
  assertEquals(waited, 8000);
  assertEquals(c.lines.length, 2, JSON.stringify(c.lines));
  assert(c.lines[0].includes("waiting for it before the start-up clean-up and before listening"));
  assert(c.lines[1].includes("answered after 8 s"));
});

Deno.test("a database that never answers: it keeps waiting, says so once a minute, and never gives up or throws", async () => {
  const { c, opts } = clock();
  let probes = 0;
  const stopAt = 40 * 60 * 1000 / 2000; // forty minutes of probes, then the database comes back
  const waited = await waitForDatabase({ ...opts, probe: () => Promise.resolve(++probes > stopAt) });
  assert(waited >= 40 * 60 * 1000, `waited ${waited}`);
  const reminders = c.lines.filter((l) => l.includes("still waiting"));
  assertEquals(reminders.length, 39, "one reminder a minute, not one per probe");
  assertEquals(c.lines.length, 41);
});

// ---- the start-up path, in the order main.ts runs it ----
Deno.test("main.ts: it waits for the database before the reconcile, the sweep of interrupted jobs and the recovery of uploads, and listens after all of them", async () => {
  const src = await Deno.readTextFile(new URL("../main.ts", import.meta.url));
  const at = (needle: string) => { const i = src.indexOf(needle); assert(i >= 0, `main.ts has no ${needle}`); return i; };
  const wait = at("await waitForDatabase()");
  const reconcile = at("reconcileOnStart(docDeps)");
  const sweep = at("await sweepStaleJobs(docDeps.db)");
  const recover = at("await uploads.recoverOnStart()");
  const serve = at("Deno.serve(");
  assert(wait < reconcile && reconcile < sweep && sweep < recover && recover < serve, "order: wait, reconcile, sweep, recovery, listener");
  assertEquals(src.split("await waitForDatabase()").length - 1, 1, "waited for once");
});
