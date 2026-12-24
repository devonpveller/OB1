// rw-link-lookup-repair: where the operator sees the night's link check. VIRTUAL clock, the real routine, the real digest
// build and send (harness.ts says what is real); the podcast runner is the fixture (it writes the result file and the brief
// exactly as link-enrich.ts does when its links could not be looked up).
//
// Run: deno test --allow-all src/routine/link-check.e2e.test.ts
import { assert, assertEquals, assertFalse, assertMatch } from "jsr:@std/assert@1";
import { DATE, harness, Z } from "./harness.ts";
import { until } from "./testing.ts";

const opts = { sanitizeOps: false, sanitizeResources: false };

async function night(mode: "produce" | "produce-degraded" | "produce-some-unchecked") {
  const h = await harness({ start: Z("04:59"), gateway: "up", runnerMode: mode });
  await h.clock.advanceTo(Z("05:00"));
  await h.cron();
  await h.clock.advanceTo(Z("11:20"));
  await until(() => h.gmail.sent.length === 1);
  return h;
}

Deno.test({
  name: "L1 a degraded night (4 links tried, none looked up): the digest mail says so at the top and in the brief, the routine's row and /health carry it",
  ...opts,
  async fn() {
    const h = await night("produce-degraded");
    try {
      const [mail] = h.gmail.sent;
      assertMatch(mail.html, /Research degraded: the article links could not be checked/);
      assertMatch(mail.html, /4 of 4 article links could not be checked when the digest tried them/);
      assertMatch(mail.html, /DEGRADED/);
      const row = await h.store.load(DATE);
      assertEquals(row.chain.links, { tried: 4, couldNotCheck: 4, degraded: true });
      assert(row.history.some((n) => /link check: DEGRADED: 4 of 4/.test(n.note)), "the day record's history says it");
      const st = await h.routine.status();
      assertEquals(st.link_check, { tried: 4, couldNotCheck: 4, degraded: true });
    } finally {
      await h.close();
    }
  },
});

Deno.test({
  name: "L2 some links unchecked (1 of 4): the brief says how many; the night is NOT marked degraded",
  ...opts,
  async fn() {
    const h = await night("produce-some-unchecked");
    try {
      const [mail] = h.gmail.sent;
      assertMatch(mail.html, /1 of 4 article links could not be checked when the digest tried them/);
      assertFalse(/Research degraded/.test(mail.html));
      const row = await h.store.load(DATE);
      assertEquals(row.chain.links?.degraded, false);
    } finally {
      await h.close();
    }
  },
});

Deno.test({
  name: "L3 a normal night: nothing about link checks appears anywhere (no visible change)",
  ...opts,
  async fn() {
    const h = await night("produce");
    try {
      const [mail] = h.gmail.sent;
      assertFalse(/could not be checked|degraded/i.test(mail.html));
      const row = await h.store.load(DATE);
      assertEquals(row.chain.links, undefined);
      assertEquals((await h.routine.status()).link_check, null);
    } finally {
      await h.close();
    }
  },
});
