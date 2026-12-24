// deno test --allow-env --allow-read --allow-net src/db/start_wait_test.ts - rw-wb-db-pool-reconnect, review 1 B2 and B3.
// waitForDatabase (src/db/start_wait.ts), the reason it logs, and the ORDER of the start-up path in src/main.ts. The whole path (the real main.ts against a
// database that is down at start, then comes back) is run by the lab: contract-test/run-pool-reconnect-lab.ps1 -Phases startdown.
import { assert, assertEquals } from "jsr:@std/assert@1";
import { reasonOf, waitForDatabase } from "./start_wait.ts";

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

Deno.test("a database that can be used later: one line when the wait starts, one when it ends, a probe after every sleep", async () => {
  const { c, opts } = clock();
  let probes = 0;
  const waited = await waitForDatabase({ ...opts, probe: () => Promise.resolve(++probes >= 5 ? true : "connection refused") });
  assertEquals(c.sleeps, [2000, 2000, 2000, 2000]);
  assertEquals(waited, 8000);
  assertEquals(c.lines.length, 2, JSON.stringify(c.lines));
  assert(c.lines[0].includes("the database cannot be used yet: connection refused; waiting for it before the start-up clean-up and before listening"));
  assert(c.lines[0].includes("the container turns unhealthy if this lasts"));
  assert(!c.lines[0].includes("does not answer"), "a running database that refuses a login does answer");
  assert(c.lines[1].includes("can be used after 8 s"));
});

Deno.test("a database that never answers: it keeps waiting, says so once a minute, and never gives up or throws", async () => {
  const { c, opts } = clock();
  let probes = 0;
  const stopAt = 40 * 60 * 1000 / 2000; // forty minutes of probes, then the database comes back
  const waited = await waitForDatabase({ ...opts, probe: () => Promise.resolve(++probes > stopAt ? true : "connection refused") });
  assert(waited >= 40 * 60 * 1000, `waited ${waited}`);
  const reminders = c.lines.filter((l) => l.includes("still waiting"));
  assertEquals(reminders.length, 39, "one reminder a minute, not one per probe");
  assertEquals(c.lines.length, 41);
});

Deno.test("B3: the reason is in the first line and in every reminder, and it is the CURRENT reason", async () => {
  const { c, opts } = clock();
  let probes = 0;
  const reasons = ['28P01: password authentication failed for user "workbench"', 'connection refused', '3D000: database "openbrain" does not exist'];
  // 2 s per probe: the reason is wrong-password for the first 70 s, then the database goes away (refused) for 70 s, then the name is wrong for 70 s, then it works
  const waited = await waitForDatabase({
    ...opts,
    probe: () => {
      const s = ++probes * 2;
      return Promise.resolve(s <= 70 ? reasons[0] : s <= 140 ? reasons[1] : s <= 210 ? reasons[2] : true);
    },
  });
  assert(waited > 200_000);
  assert(c.lines[0].includes(reasons[0]), c.lines[0]);
  const reminders = c.lines.filter((l) => l.includes("still waiting"));
  assert(reminders.length >= 3, JSON.stringify(c.lines));
  assert(reminders[0].includes(reasons[0]), reminders[0]); // the first reminder, at 60 s: still the wrong password
  assert(reminders.some((l) => l.includes(reasons[1])), "a reminder carries the later reason (refused)");
  assert(reminders[reminders.length - 1].includes(reasons[2]), reminders[reminders.length - 1]);
  assert(!reminders[reminders.length - 1].includes("password authentication"), "an old reason is not repeated");
});

Deno.test("B3: reasonOf keeps the driver's message and code, and never a password or a connection string", () => {
  const pw = "s3cr3t-Passw0rd";
  const pgErr = { message: 'password authentication failed for user "workbench"', fields: { code: "28P01" } };
  assertEquals(reasonOf(pgErr, [pw]), '28P01: password authentication failed for user "workbench"');
  assertEquals(reasonOf(new Error("Connection refused (os error 111)"), [pw]), "Connection refused (os error 111)");
  const leaky = reasonOf(new Error(`could not connect with postgres://workbench:${pw}@openbrain-db:5432/openbrain (password=${pw}) using ${pw}`), [pw]);
  assert(!leaky.includes(pw), leaky);
  assert(!leaky.includes("postgres://"), leaky);
  assert(!/password=\S*s3cr3t/i.test(leaky), leaky);
  assert(reasonOf(new Error("x".repeat(1000)), [pw]).length <= 203);
  assertEquals(reasonOf("just a string", []), "just a string");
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
