/** rw-link-lookup-repair: the ONE table of name-lookup cases (fixtures/lookup-cases.json), run against the research service's
 *  resolver (dohResolver + lookupAddress). The search gate runs the same rows in Python (search/gateway/tests/
 *  test_lookup_cases.py) against its own copy; test_lookup_table_parity.py fails when the two files differ.
 *  Run: deno test --allow-read lookup-cases.test.ts */
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { dnsQuery, dohResolver } from "./intake-fetch.ts";
import { CASES, CLIENT, fakeDoh, urlOf } from "./lookup-fakes.ts";
import { lookupAddress } from "./boundary.ts";

Deno.test("the table has the cases the anchor names (private, loopback, link-local, carrier, mixed, empty, IPv6, no such name, timeout, bad status, garbage)", () => {
  const names = CASES.map((c) => c.name).join(" | ").toLowerCase();
  for (const w of ["private", "loopback", "link-local", "carrier", "mixed", "empty", "ipv6", "no such name", "times out", "bad status", "garbage"]) {
    assert(names.includes(w), `a case for: ${w}`);
  }
  assert(new Set(CASES.map((c) => c.name)).size === CASES.length, "case names are unique");
});

for (const c of CASES) {
  Deno.test(`lookup table: ${c.name}`, async () => {
    const net = fakeDoh(c.services);
    const resolve = dohResolver(net.fetch, c.services.map((_, i) => urlOf(i)), 600);
    const t0 = Date.now();
    const outcome = await lookupAddress("https://example.org/page", { resolve });
    assertEquals(outcome, c.expect.outcome);
    assertEquals(net.asked, c.expect.asked, "the services contacted, in order");
    assert(Date.now() - t0 < 600 + 300, "the whole lookup stays within its time limit");
    assert(net.requests.every((r) => r.client === CLIENT), "every request went out through the proxy-bound fetch");
  });
}

Deno.test("dnsQuery helper sanity (the table's replies are parsed from real query bytes)", () => {
  assertEquals(dnsQuery("example.org", 28)[dnsQuery("example.org", 28).length - 3], 28);
});
