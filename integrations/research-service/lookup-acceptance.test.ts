/** rw-link-lookup-repair: the anchor's first lines, written against the PUBLIC API that exists on the base too (dohResolver,
 *  formDerivedRequest, intakeFetch), so the same file is RED on the base (c4abc512) and green on the repair: with a lookup
 *  service that never answers, a public link must not be refused as "not public" - for the digest, and for a link a person
 *  adds - and a second service in the list answers when the first does not.
 *  Run: deno test --allow-read lookup-acceptance.test.ts   (on the base: add --no-check, the list form is not typed there) */
import { assertEquals, assertRejects } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { dohResolver, IntakeRefused, intakeFetch } from "./intake-fetch.ts";
import { formDerivedRequest, type PersonalItem } from "./boundary.ts";
import { proxiedFetch } from "./scholarly.ts";
import { CLIENT, fakeDoh, urlOf } from "./lookup-fakes.ts";

const PUBLIC = { a: { addrs: ["93.184.216.34"] }, aaaa: { addrs: [] as string[] } };
const DEAD = { a: "timeout" as const, aaaa: "timeout" as const };
const item: PersonalItem = { kind: "gmail", id: "m1", owner_sub: "user:o1", fields: { subject: "weekly roundup" }, links: ["https://news.example.org/solar-roofs"] };
const page = { title: "Community solar roofs cut winter bills", text: "Community solar roofs cut winter bills by 18 percent, a survey found." };
// deno-lint-ignore no-explicit-any
const lookup = (net: ReturnType<typeof fakeDoh>, urls: string[]) => (dohResolver as any)(net.fetch, urls.length === 1 ? urls[0] : urls, 400) as (h: string) => Promise<string[]>;
const deps = (resolve: (h: string) => Promise<string[]>) => ({
  propose: () => Promise.resolve([] as string[]), fetchPublic: () => Promise.resolve(page), identity: () => Promise.resolve([] as string[]), resolve,
});

Deno.test("A1 red on the base: a lookup service that never answers does NOT make a public digest link 'not public'", async () => {
  const net = fakeDoh([DEAD]);
  const v = await formDerivedRequest(item, "digest-article", deps(lookup(net, [urlOf(0)])));
  assertEquals(v.ok, false);
  assertEquals(!v.ok && v.refusal, "link_lookup_failed"); // the base says link_not_public
});

Deno.test("A1 red on the base: a link a person adds is refused as 'lookup_failed' (try again), not 'refused_target' (not public)", async () => {
  const net = fakeDoh([DEAD]);
  const web = proxiedFetch(() => Promise.resolve(new Response("<title>x</title><p>text</p>", { headers: { "content-type": "text/html" } })), CLIENT);
  const e = await assertRejects(() => intakeFetch("https://example.org/a", { fetch: web, resolve: lookup(net, [urlOf(0)]) }), IntakeRefused);
  assertEquals(e.code, "lookup_failed"); // the base says refused_target
});

Deno.test("A2 red on the base: with Cloudflare first and Mullvad second, a first service that never answers does not stop the link", async () => {
  const net = fakeDoh([DEAD, PUBLIC]);
  const v = await formDerivedRequest(item, "digest-article", deps(lookup(net, [urlOf(0), urlOf(1)])));
  assertEquals(v.ok, true);
  assertEquals(net.asked, [0, 1]);
});
