/**
 * rwr-research-sources - the community classifier (TS twin of slot 750's source_class_of), driven by the
 * registry rows the migration seeds (fixtures/credibility-registry.json, proven equal to the SQL by
 * credibility.test.ts) and the shared case table.
 * Run: deno test --allow-read source-class.test.ts
 */
import { assert, assertEquals, assertThrows } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { buildSourceClasses, classifySource, SourceClassError, unwrapUrl } from "./source-class.ts";
import { seedSet } from "./fixtures/credibility-seeds.ts";

const entries = buildSourceClasses(seedSet().rows);
const cases: Array<[string, string | null, string | null]> =
  JSON.parse(Deno.readTextFileSync(new URL("./fixtures/source-class-cases.json", import.meta.url))).cases;

Deno.test("the seeded class list has the five community kinds the operator confirmed, plus the credible exception kind", () => {
  assertEquals([...new Set(entries.map((e) => e.kind))].sort(), ["code_discussion", "credible", "forum", "qa", "self_published", "social"]);
});

// rw-source-class-except (slot 760)
Deno.test("the credible exceptions are read before every community entry", () => {
  const credible = entries.filter((e) => e.kind === "credible");
  assert(credible.length >= 1);
  const firstCommunity = Math.min(...entries.filter((e) => e.kind !== "credible").map((e) => e.order));
  for (const c of credible) assert(c.order < firstCommunity, `${c.key} order ${c.order} is not before ${firstCommunity}`);
});

Deno.test("an exception overrides a community host rule (weforum.org), and only an exact host does", () => {
  assertEquals(classifySource(entries, "https://www.weforum.org/agenda/x"), null);
  assertEquals(classifySource(entries, "https://weforum.org/"), null);
  assertEquals(classifySource(entries, "https://weforum.org.evil.example/agenda/x")?.kind, "forum");
  assertEquals(classifySource(entries, "", "weforum.org"), null);
});

Deno.test("the /u/ and /c/ path rule applies only on known community hosts", () => {
  for (const u of ["https://www.nist.gov/c/x", "https://www.nist.gov/u/x", "https://example.org/u/someone", "https://example.org/c/general"]) {
    assertEquals(classifySource(entries, u), null, u);
  }
  for (const u of ["https://www.reddit.com/u/x", "https://lemm.ee/c/linux", "https://programming.dev/u/x", "https://feddit.de/c/x"]) {
    assertEquals(classifySource(entries, u)?.kind, "forum", u);
  }
});

Deno.test("a credible exception entry is accepted by buildSourceClasses; an unknown kind still is not", () => {
  const row = (definition: Record<string, unknown>) => [{ registry: "source_classes", key: "x", definition }];
  assertEquals(buildSourceClasses(row({ order: 0, kind: "credible", host_patterns: ["^a\.b$"] }))[0].kind, "credible");
  assertThrows(() => buildSourceClasses(row({ order: 0, kind: "trusted", host_patterns: ["a"] })), SourceClassError, "kind");
});

for (const [url, kind, key] of cases) {
  Deno.test(`classify ${url} -> ${kind ?? "not community"}`, () => {
    const c = classifySource(entries, url);
    assertEquals(c?.kind ?? null, kind);
    assertEquals(c?.key ?? null, key);
  });
}

Deno.test("classification reads the URL only: a credible URL stays credible whatever the page says", () => {
  // the classifier takes no content at all - a forum page cannot claim to be a journal, nor a journal be called a forum
  assertEquals(classifySource.length, 3);
  assertEquals(classifySource(entries, "https://www.nature.com/articles/x"), null);
});

Deno.test("the domain is used when the URL names no host", () => {
  assertEquals(classifySource(entries, "", "www.reddit.com")?.kind, "forum");
  assertEquals(classifySource(entries, null, null), null);
});

Deno.test("wrappers unwrap to the URL they stand for", () => {
  assertEquals(unwrapUrl("https://web.archive.org/web/1/https://news.ycombinator.com/item?id=1"), "https://news.ycombinator.com/item?id=1");
  assertEquals(unwrapUrl("https://example.com/a"), "https://example.com/a");
});

Deno.test("a malformed registry row is refused loudly, never skipped", () => {
  const row = (definition: Record<string, unknown>) => [{ registry: "source_classes", key: "x", definition }];
  assertThrows(() => buildSourceClasses(row({ order: 1, kind: "blog", host_patterns: ["a"] })), SourceClassError, "kind");
  assertThrows(() => buildSourceClasses(row({ order: 1, kind: "forum", host_patterns: [] })), SourceClassError, "host_patterns");
  assertThrows(() => buildSourceClasses(row({ order: 1, kind: "forum", host_patterns: ["("] })), SourceClassError, "compile");
  assertThrows(() => buildSourceClasses(row({ order: 1.5, kind: "forum", host_patterns: ["a"] })), SourceClassError, "order");
  assert(buildSourceClasses([{ registry: "source_classes", key: "x", definition: { order: 1, kind: "forum", host_patterns: ["a"] }, retired_at: "2026-01-01" }]).length === 0);
});
