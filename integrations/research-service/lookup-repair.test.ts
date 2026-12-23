/** rw-link-lookup-repair: what the table (lookup-cases.test.ts) does not say - the time limit when the first service
 *  hangs, every request through the proxy-bound fetch and never a bare one, the ordered list's setting, the three
 *  outcomes up to the refusal reason (a failed lookup is its own reason, never "not public", never stored as a verdict
 *  on the link), the intake fetch's own code, and a log that holds no name.
 *  Run: deno test --allow-read lookup-repair.test.ts */
import { assert, assertEquals, assertFalse, assertRejects } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { DEFAULT_DOH_URLS, dohResolver, IntakeRefused, intakeFetch, LookupUnavailable, parseDohList } from "./intake-fetch.ts";
import { formDerivedRequest, lookupAddress, publicAddress, type PersonalItem, recheckLink } from "./boundary.ts";
import { proxiedFetch } from "./scholarly.ts";
import { CASES, CLIENT, fakeDoh, reply, urlOf } from "./lookup-fakes.ts";

const OWNER = "user:owner-1";
const PAGE = { title: "Community solar roofs cut winter bills", text: "Community solar roofs cut winter bills by 18 percent, a survey found." };
const deps = (resolve: (h: string) => Promise<string[]>) => ({
  propose: () => Promise.resolve([] as string[]),
  fetchPublic: () => Promise.resolve(PAGE),
  identity: () => Promise.resolve([] as string[]),
  resolve,
});
const item = (links: string[]): PersonalItem => ({ kind: "gmail", id: "m1", owner_sub: OWNER, fields: { subject: "weekly roundup" }, links });
const failing = () => Promise.reject(new LookupUnavailable());

// ── the whole lookup stays within the limit when the first service hangs ──────────────────────────────────────
Deno.test("time: a first service that never answers (and ignores the abort) leaves the second its share, the whole lookup within the limit", async () => {
  const limit = 1_000;
  const hang = new Promise<Response>(() => {}); // never settles, whatever the signal says
  const raw = (url: string, init: RequestInit = {}) => {
    if (url.startsWith("https://slow.test/")) return hang;
    const b64 = new URL(url).searchParams.get("dns")!.replace(/-/g, "+").replace(/_/g, "/");
    const q = Uint8Array.from(atob(b64 + "=".repeat((4 - b64.length % 4) % 4)), (c) => c.charCodeAt(0));
    void init;
    return Promise.resolve(new Response(reply(q, { addrs: q[q.length - 3] === 1 ? ["93.184.216.34"] : [] }) as BodyInit, { status: 200 }));
  };
  const f = proxiedFetch(raw, CLIENT);
  const t0 = Date.now();
  assertEquals(await dohResolver(f, ["https://slow.test/dns-query", "https://fast.test/dns-query"], limit)("example.org"), ["93.184.216.34"]);
  const took = Date.now() - t0;
  assert(took >= limit / 2 - 50 && took < limit, `the first got half (${took} ms), the second answered at once`);
  const t1 = Date.now();
  await assertRejects(() => dohResolver(f, ["https://slow.test/dns-query", "https://slow.test/other"], limit)("example.org"), LookupUnavailable);
  assert(Date.now() - t1 < limit + 250, `both hang: refused within the limit (${Date.now() - t1} ms)`);
});

Deno.test("time: the default limit is the present 8 seconds", async () => {
  const src = await Deno.readTextFile(new URL("./intake-fetch.ts", import.meta.url));
  assert(/timeoutMs = 8_000\)/.test(src), "dohResolver's default total is 8 s");
  const idx = await Deno.readTextFile(new URL("./index.ts", import.meta.url));
  assert(idx.includes("INTAKE_DOH.urls, 8_000)"), "the service asks within 8 s in all");
});

// ── every request through the proxy; never a bare fetch ───────────────────────────────────────────────────
Deno.test("proxy: every lookup request goes out through the proxy-bound fetch; a bare fetch is never called (the whole table)", async () => {
  const real = globalThis.fetch;
  let bare = 0;
  globalThis.fetch = (() => { bare++; return Promise.reject(new Error("a bare fetch")); }) as typeof fetch;
  try {
    for (const c of CASES) {
      const net = fakeDoh(c.services);
      await lookupAddress("https://example.org/", { resolve: dohResolver(net.fetch, c.services.map((_, i) => urlOf(i)), 300) });
      assert(net.requests.length > 0 && net.requests.every((r) => r.client === CLIENT), c.name);
    }
  } finally { globalThis.fetch = real; }
  assertEquals(bare, 0);
  const src = await Deno.readTextFile(new URL("./intake-fetch.ts", import.meta.url));
  const resolver = src.slice(src.indexOf("async function dohOne"), src.indexOf("export function parseDohList"));
  assertFalse(/[^.\w]fetch\(/.test(resolver.replace(/\bf\(/g, "")), "the resolver calls only the fetch it was given");
  const idx = await Deno.readTextFile(new URL("./index.ts", import.meta.url));
  assert(idx.includes("dohResolver(intakeProxiedFetch, INTAKE_DOH.urls"), "index.ts hands the resolver the proxy-bound fetch");
  assert(/intakeProxiedFetch\.egress === "proxy"\s*\?\s*async/.test(idx), "the DoH resolver is the proxy-egress resolver");
});

// ── the list, and its setting ─────────────────────────────────────────────────────────────────────────────
Deno.test("setting: the default is Cloudflare then Mullvad; a set list replaces it; bad entries are dropped; none left falls back", () => {
  assertEquals([...DEFAULT_DOH_URLS], ["https://cloudflare-dns.com/dns-query", "https://dns.mullvad.net/dns-query"]);
  assertEquals(parseDohList(undefined, DEFAULT_DOH_URLS), { urls: [...DEFAULT_DOH_URLS], dropped: 0 });
  assertEquals(parseDohList("", DEFAULT_DOH_URLS).urls, [...DEFAULT_DOH_URLS]);
  assertEquals(parseDohList("https://dns.quad9.net/dns-query, https://dns.mullvad.net/dns-query", DEFAULT_DOH_URLS).urls,
    ["https://dns.quad9.net/dns-query", "https://dns.mullvad.net/dns-query"]);
  assertEquals(parseDohList("https://a.test/q https://a.test/q", DEFAULT_DOH_URLS).urls, ["https://a.test/q"], "twice is once");
  const bad = parseDohList("http://plain.test/q, ftp://x, https://u:p@cred.test/q, not a url, https://ok.test/q", DEFAULT_DOH_URLS);
  assertEquals([bad.urls, bad.dropped], [["https://ok.test/q"], 6]);
  assertEquals(parseDohList("http://only-plain.test/q", DEFAULT_DOH_URLS).urls, [...DEFAULT_DOH_URLS], "nothing usable: the default, never an empty list (an empty list would refuse every link)");
  assertEquals(parseDohList("https://a.test https://b.test https://c.test https://d.test https://e.test", DEFAULT_DOH_URLS).urls.length, 4);
});

// the research image holds this folder only (Dockerfile COPY *.ts, fixtures): the repository files below are not in it
const IN_REPO = await Deno.stat(new URL("../../docker/docker-compose.yml", import.meta.url)).then(() => true, () => false);
Deno.test({ name: "setting: the compose file, the env example and the README say the same default as the code", ignore: !IN_REPO, fn: async () => {
  const def = DEFAULT_DOH_URLS.join(",");
  const root = new URL("../../", import.meta.url);
  for (const f of ["docker/docker-compose.yml", "docker/.env.example"]) {
    const text = await Deno.readTextFile(new URL(f, root));
    assert(text.includes(`RESEARCH_INTAKE_DOH_URLS:-${def}`) || text.includes(`RESEARCH_INTAKE_DOH_URLS=${def}`), `${f} carries the same default list, in the same order`);
  }
  const compose = await Deno.readTextFile(new URL("docker/docker-compose.yml", root));
  assert(compose.includes("INTAKE_DOH_URLS: ${RESEARCH_INTAKE_DOH_URLS:-"), "the research service reads INTAKE_DOH_URLS from the compose file");
  const readme = await Deno.readTextFile(new URL("integrations/research-service/README.md", root));
  assert(readme.includes(`\`https://cloudflare-dns.com/dns-query,https://dns.mullvad.net/dns-query\``) && readme.includes("INTAKE_DOH_URLS"), "the README says the same");
}});

// ── the three outcomes up to the refusal reason ───────────────────────────────────────────────────────────
Deno.test("outcome: a failed lookup is neither public nor not_public; publicAddress stays false (fail closed)", async () => {
  assertEquals(await lookupAddress("https://news.example.org/a", { resolve: failing }), "lookup_failed");
  assertEquals(await lookupAddress("https://news.example.org/a", { resolve: () => Promise.reject(new Error("anything")) }), "lookup_failed");
  assertEquals(await lookupAddress("https://news.example.org/a", { resolve: () => Promise.resolve([]) }), "not_public");
  assertEquals(await lookupAddress("https://news.example.org/a", { resolve: () => Promise.resolve(["10.0.0.5"]) }), "not_public");
  assertEquals(await lookupAddress("https://news.example.org/a", { resolve: () => Promise.resolve(["93.184.216.34"]) }), "public");
  assertEquals(await lookupAddress("http://127.0.0.1/", { resolve: failing }), "not_public", "an IP literal is judged without a lookup");
  assertFalse(await publicAddress("https://news.example.org/a", { resolve: failing }));
});

Deno.test("digest: a link whose name could not be looked up is refused as link_lookup_failed, counted, and not fetched", async () => {
  let fetched = 0;
  const d = { ...deps(failing), fetchPublic: () => { fetched++; return Promise.resolve(PAGE); } };
  const v = await formDerivedRequest(item(["https://news.example.org/solar-roofs"]), "digest-article", d);
  assertFalse(v.ok);
  assertEquals(!v.ok && v.refusal, "link_lookup_failed");
  assertEquals([v.record.lookup_failed, v.record.links_dropped, fetched], [1, 1, 0]);
});

Deno.test("digest: a private answer is link_not_public (no lookup_failed count); a public one is accepted; no memory between tries", async () => {
  const priv = await formDerivedRequest(item(["https://news.example.org/solar-roofs"]), "digest-article", deps(() => Promise.resolve(["10.0.0.5"])));
  assertEquals(!priv.ok && priv.refusal, "link_not_public");
  assertEquals(priv.record.lookup_failed, undefined);
  const nx = await formDerivedRequest(item(["https://news.example.org/solar-roofs"]), "digest-article", deps(() => Promise.resolve([])));
  assertEquals(!nx.ok && nx.refusal, "link_not_public", "no such name is a judged answer");
  // the same link tried again once a service answers: accepted - the failed try left no verdict on the link
  let up = false;
  const flaky = deps(() => up ? Promise.resolve(["93.184.216.34"]) : Promise.reject(new LookupUnavailable()));
  const first = await formDerivedRequest(item(["https://news.example.org/solar-roofs"]), "digest-article", flaky);
  up = true;
  const second = await formDerivedRequest(item(["https://news.example.org/solar-roofs"]), "digest-article", flaky);
  assertEquals([!first.ok && first.refusal, second.ok], ["link_lookup_failed", true]);
});

Deno.test("digest: two links, one not public and one not looked up: the lookup that failed decides the reason (it can be retried)", async () => {
  const d = deps((h) => h === "private.example.org" ? Promise.resolve(["10.0.0.5"]) : Promise.reject(new LookupUnavailable()));
  const v = await formDerivedRequest(item(["https://private.example.org/a", "https://news.example.org/b"]), "digest-article", d);
  assertEquals([!v.ok && v.refusal, v.record.lookup_failed, v.record.links_dropped], ["link_lookup_failed", 1, 2]);
});

Deno.test("other purposes: no candidate and no page because a lookup failed is link_lookup_failed, not no_public_evidence", async () => {
  const v = await formDerivedRequest(item(["https://news.example.org/solar-roofs"]), "digest-gap", deps(failing));
  assertFalse(v.ok);
  assertEquals(!v.ok && v.refusal, "link_lookup_failed");
  const none = await formDerivedRequest(item([]), "digest-gap", deps(failing));
  assertEquals(!none.ok && none.refusal, "no_public_evidence", "no link at all is still no public evidence");
});

// ── the intake fetch (a link a person adds) ───────────────────────────────────────────────────────────────
function web(resolve: (h: string) => Promise<string[]>) {
  let calls = 0;
  const raw = () => { calls++; return Promise.resolve(new Response("<title>x</title><p>text</p>", { headers: { "content-type": "text/html" } })); };
  return { resolve, fetch: proxiedFetch(raw, CLIENT), calls: () => calls };
}
Deno.test("intake: a lookup that failed is its own code (lookup_failed, 503), nothing fetched; private and no-such-name stay refused_target", async () => {
  const w = web(failing);
  const e = await assertRejects(() => intakeFetch("https://example.org/a", { fetch: w.fetch, resolve: w.resolve }), IntakeRefused);
  assertEquals([e.code, e.status, w.calls()], ["lookup_failed", 503, 0]);
  assertFalse(e.message.includes("example.org"), "the message names no link");
  for (const answer of [["10.0.0.5"], []]) {
    const p = web(() => Promise.resolve(answer));
    const r = await assertRejects(() => intakeFetch("https://example.org/a", { fetch: p.fetch, resolve: p.resolve }), IntakeRefused);
    assertEquals([r.code, p.calls()], ["refused_target", 0]);
  }
  const ok = web(() => Promise.resolve(["93.184.216.34"]));
  assertEquals((await intakeFetch("https://example.org/a", { fetch: ok.fetch, resolve: ok.resolve })).content_type, "web_article");
});

// ── a log with no name in it ──────────────────────────────────────────────────────────────────────────────
Deno.test("logs: the resolver and the boundary write nothing on a failed lookup; the service's one line holds no name or link", async () => {
  const lines: string[] = [];
  const saved = { log: console.log, warn: console.warn, error: console.error, info: console.info, debug: console.debug };
  for (const k of Object.keys(saved) as (keyof typeof saved)[]) console[k] = (...a: unknown[]) => { lines.push(a.join(" ")); };
  try {
    const net = fakeDoh([{ a: "timeout", aaaa: "timeout" }]);
    await lookupAddress("https://secret-newsletter.example.org/x?u=me@example.com", { resolve: dohResolver(net.fetch, [urlOf(0)], 200) });
    await formDerivedRequest(item(["https://secret-newsletter.example.org/x"]), "digest-article", deps(failing));
  } finally { Object.assign(console, saved); }
  assertEquals(lines, []);
  const idx = await Deno.readTextFile(new URL("./index.ts", import.meta.url));
  const own = idx.split("\n").filter((l) => l.includes("[lookup]") || l.includes("intake name lookup:"));
  assert(own.length >= 3);
  for (const l of own) assertFalse(/\$\{(host|link|url|name|subject|u)\b/.test(l.replace("new URL(u).hostname", "")), l);
});

// ── attempt 2 ────────────────────────────────────────────────────────────────────────────────────────────────
Deno.test("D2: the record counts the names really looked up; a link refused before any lookup adds none", async () => {
  let asked = 0;
  const counting = (h: string) => { asked++; void h; return Promise.resolve(["10.0.0.5"]); };
  // refused by its path (an id-shaped token) before any lookup
  const byPath = await formDerivedRequest(item(["https://blog.example.org/p/a1b2c3d4e5f6a7b8c9d0"]), "digest-article", deps(counting));
  assertEquals([!byPath.ok && byPath.refusal, asked, byPath.record.lookups], ["link_not_public", 0, undefined]);
  // a private name: a real lookup judged it
  const priv = await formDerivedRequest(item(["https://news.example.org/solar-roofs"]), "digest-article", deps(counting));
  assertEquals([!priv.ok && priv.refusal, asked, priv.record.lookups], ["link_not_public", 1, 1]);
  // an IP literal is judged without asking the resolver
  const lit = await formDerivedRequest(item(["http://93.184.216.34/a"]), "digest-article", deps(counting));
  assertEquals([asked, lit.record.lookups], [1, undefined]);
  // a failed lookup counts as asked
  const failed = await formDerivedRequest(item(["https://news.example.org/solar-roofs"]), "digest-article", deps(failing));
  assertEquals(failed.record.lookups, 1);
  const src = await Deno.readTextFile(new URL("./index.ts", import.meta.url));
  assert(src.includes("lookups: verdict.record.lookups ?? 0"), "the door says how many lookups it asked");
});

Deno.test("D4: the run-time re-check lets a link through only when its name still resolves to public addresses", async () => {
  assertEquals(await recheckLink("https://news.example.org/a", { resolve: () => Promise.resolve(["93.184.216.34"]) }), { use: true });
  assertEquals(await recheckLink("https://news.example.org/a", { resolve: () => Promise.resolve(["10.0.0.5"]) }), { use: false, why: "not_public" });
  assertEquals(await recheckLink("https://news.example.org/a", { resolve: () => Promise.resolve([]) }), { use: false, why: "not_public" });
  assertEquals(await recheckLink("https://news.example.org/a", { resolve: failing }), { use: false, why: "lookup_failed" }, "a page let through after a failed lookup is the defect");
  const src = await Deno.readTextFile(new URL("./index.ts", import.meta.url));
  const at = src.indexOf("recheckLink(fin.url");
  assert(at > 0, "index.ts re-checks every seed link with recheckLink");
  assert(/if \(!chk\.use\) \{[\s\S]{0,400}?continue;/.test(src.slice(at, at + 700)), "a link that does not pass is skipped, not used");
});

Deno.test("M2: an entry that cannot even be parsed is dropped, never an error; the old single name is not read", async () => {
  assertEquals(parseDohList("https://[bad https://ok.test/q", DEFAULT_DOH_URLS), { urls: ["https://ok.test/q"], dropped: 1 });
  assertEquals(parseDohList("https://[bad", DEFAULT_DOH_URLS).urls, [...DEFAULT_DOH_URLS]);
  const src = await Deno.readTextFile(new URL("./index.ts", import.meta.url));
  assert(!/env\("INTAKE_DOH_URL"[,)]/.test(src.replace(/env\("INTAKE_DOH_URL", ""\)\) console\.warn/, "")), "INTAKE_DOH_URL is only named in the ignore warning");
  assert(src.includes("INTAKE_DOH_URL is ignored"), "its presence is said at start-up (the name, never a value)");
});

Deno.test("size: a body that never ends is cut at 64 KiB, not read until the time runs out (and the service after it is asked)", async () => {
  let pulled = 0;
  const endless = () => new Response(new ReadableStream({ pull(c) { pulled++; c.enqueue(new Uint8Array(1024)); } }), { status: 200 });
  const good = fakeDoh([{ a: { addrs: ["93.184.216.34"] }, aaaa: { addrs: [] } }]);
  const raw = (url: string, init: RequestInit & { client?: unknown } = {}) =>
    url.startsWith("https://endless.test/") ? Promise.resolve(endless()) : good.fetch(url.replace("https://doh2.test/", urlOf(0).replace("/dns-query", "/dns-query")), init as never);
  const f = proxiedFetch(raw as never, CLIENT);
  const out = await dohResolver(f, ["https://endless.test/dns-query", urlOf(0)], 800)("example.org");
  assertEquals(out, ["93.184.216.34"]);
  assert(pulled < 300, `read ${pulled} KiB of an endless body`);
});
