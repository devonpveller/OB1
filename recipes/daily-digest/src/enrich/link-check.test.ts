// rw-link-lookup-repair: the nightly link check - the count, the DEGRADED mark, the words, and what link-enrich.ts and
// the renderers do with them.   Run: deno test --allow-read src/enrich/link-check.test.ts
import { assert, assertEquals, assertFalse } from "jsr:@std/assert@1";
import { DEGRADED_MIN_TRIED, linkCheckLine, LinkCheckTally, LOOKUP_REFUSAL, noteBoundaryAnswer, resultWith } from "./link-check.ts";
import { HtmlRenderer } from "../renderers/html.ts";
import { MarkdownRenderer } from "../renderers/markdown.ts";
import type { EmailEnrichment } from "../podcast/enrichment.ts";

const tally = (...answers: (string | null)[]) => { const t = new LinkCheckTally(); for (const a of answers) t.answered(a); return t.value; };
const L = LOOKUP_REFUSAL;

Deno.test("the reason is the research service's (boundary.ts Refusal)", async () => {
  assertEquals(LOOKUP_REFUSAL, "link_lookup_failed");
  const src = await Deno.readTextFile(new URL("../../../../integrations/research-service/boundary.ts", import.meta.url)).catch(() => "");
  if (src) assert(src.includes(`"${LOOKUP_REFUSAL}"`), "boundary.ts names the same reason");
});

Deno.test("tally: counted per boundary answer; DEGRADED needs at least 3 tried and none looked up", () => {
  assertEquals(tally(), { tried: 0, couldNotCheck: 0, degraded: false });
  assertEquals(tally(L), { tried: 1, couldNotCheck: 1, degraded: false });
  assertEquals(tally(L, L), { tried: 2, couldNotCheck: 2, degraded: false }, "two is not enough");
  assertEquals(tally(L, L, L), { tried: 3, couldNotCheck: 3, degraded: true });
  assertEquals(DEGRADED_MIN_TRIED, 3);
  assertEquals(tally(L, L, L, L, L).degraded, true);
  assertEquals(tally(L, L, null).degraded, false, "one link was looked up (accepted)");
  assertEquals(tally(L, L, "link_not_public").degraded, false, "a judged refusal means the lookup worked");
  assertEquals(tally(L, L, L, "no_public_evidence"), { tried: 4, couldNotCheck: 3, degraded: false });
  assertEquals(tally("link_not_public", "link_not_public", "link_not_public"), { tried: 3, couldNotCheck: 0, degraded: false }, "refused as not public is not a lookup fault");
});

Deno.test("words: empty when every link could be checked; the count otherwise; DEGRADED says nothing was researched", () => {
  assertEquals(linkCheckLine(undefined), "");
  assertEquals(linkCheckLine(tally(null, null, null)), "");
  assertEquals(linkCheckLine(tally("link_not_public")), "");
  assertEquals(linkCheckLine(tally(L, null)), "1 of 2 article links could not be checked tonight (the name lookup service did not answer); they are tried again tomorrow night.");
  assertEquals(linkCheckLine(tally(L)), "1 of 1 article link could not be checked tonight (the name lookup service did not answer); they are tried again tomorrow night.");
  const d = linkCheckLine(tally(L, L, L));
  assert(d.startsWith("DEGRADED: 3 of 3 article links could not be checked tonight") && d.includes("no article was researched"), d);
});

const brief = (over: Partial<EmailEnrichment> = {}): EmailEnrichment => ({
  generatedAt: "2026-12-23T10:00:00Z", date: "2026-12-23", episode: null, followUps: [],
  segments: [{ label: "brain/ai/news", items: [
    { title: "Solar roofs", url: "https://news.example.org/a", keyPoints: [], preliminary: [], gaps: [], emailOnly: true, lookupFailed: true },
    { title: "Heat pumps", url: "https://news.example.org/b", keyPoints: [], preliminary: [], gaps: [], emailOnly: true },
  ] }],
  ...over,
});
const data = (b: EmailEnrichment) => [{ kind: "podcast_brief", payload: b }] as never;

Deno.test("mail: the brief carries the count and the DEGRADED mark, in HTML and in the markdown copy; an item says its address could not be checked", () => {
  const b = brief({ linkCheck: tally(L, L, L) });
  const html = new HtmlRenderer().render(data(b), { generatedAt: b.generatedAt });
  assert(html.includes("DEGRADED: 3 of 3 article links could not be checked tonight"));
  assert(html.includes("#d32f2f"), "the degraded block is red");
  assert(html.includes("the article's address could not be checked tonight; it is tried again tomorrow."), "the lookup-failed item's own words");
  assert(html.includes("couldn't open the linked article."), "the other email-only item keeps today's words");
  const md = new MarkdownRenderer().render(data(b), { subject: "s" });
  assert(md.includes("> DEGRADED: 3 of 3 article links could not be checked tonight"));
  assert(md.includes("the article's address could not be checked tonight"));
  const some = new HtmlRenderer().render(data(brief({ linkCheck: tally(L, null, null) })), { generatedAt: b.generatedAt });
  assert(some.includes("1 of 3 article links could not be checked tonight") && !some.includes("DEGRADED") && !some.includes("#d32f2f"));
});

Deno.test("mail: no link check, no line (no visible change on a normal night)", () => {
  const b = brief();
  b.segments[0].items[0].lookupFailed = undefined;
  assertFalse(/could not be checked|DEGRADED/.test(new HtmlRenderer().render(data(b), { generatedAt: b.generatedAt })));
  assertFalse(/could not be checked|DEGRADED/.test(new MarkdownRenderer().render(data(b), { subject: "s" })));
});

Deno.test("link-enrich wiring, run not read: each boundary answer is counted and a lookup refusal is told apart from the others", () => {
  const t = new LinkCheckTally();
  assertEquals(noteBoundaryAnswer(t, { jobId: "j1" }), { refused: false });
  assertEquals(noteBoundaryAnswer(t, { refused: "link_lookup_failed" }), { refused: true, note: "boundary: link_lookup_failed", lookupFailed: true });
  assertEquals(noteBoundaryAnswer(t, { refused: "link_not_public" }), { refused: true, note: "boundary: link_not_public", lookupFailed: false });
  assertEquals(t.value, { tried: 3, couldNotCheck: 1, degraded: false });
  noteBoundaryAnswer(t, { refused: "link_lookup_failed" });
  assertEquals(noteBoundaryAnswer(new LinkCheckTally(), { refused: "x" }).refused, true);
  const d = new LinkCheckTally();
  for (let i = 0; i < 3; i++) noteBoundaryAnswer(d, { refused: "link_lookup_failed" });
  assertEquals(d.value.degraded, true);
});

Deno.test("the result file carries the night's check; link-enrich.ts calls both helpers", async () => {
  const t = new LinkCheckTally();
  for (let i = 0; i < 4; i++) noteBoundaryAnswer(t, { refused: "link_lookup_failed" });
  assertEquals(resultWith({ date: "2026-12-23", at: "x", outcome: "produced" }, t).links, { tried: 4, couldNotCheck: 4, degraded: true });
  const src = await Deno.readTextFile(new URL("../../link-enrich.ts", import.meta.url));
  for (const needle of ["noteBoundaryAnswer(linkTally, a)", "resultWith({", "linkCheck: linkTally.value", "report.degraded = true"]) assert(src.includes(needle), needle);
});
