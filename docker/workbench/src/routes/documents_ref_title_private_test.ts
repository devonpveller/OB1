// deno test -A src/routes/documents_ref_title_private_test.ts - rw-ref-title-private, the parts that need no database.
// The behaviour over a REAL database (cite, cache a hostile CSL title, move the source out of public.sources, read the panel) is
// src/contracts/ref_title_private_integration_test.ts (run-contract-tests.ps1). This file pins what a unit can:
//   A. the row query withholds the cached title of a source that is in none of sources / visible held / tombstones, for EVERY caller
//      (the withholding arm sits inside the title CASE, is not gated on $4, and the existing hidden / erased arm is unchanged);
//   B. `listed` (listedCsl + printedTitle) never prints a cached CSL title for a reference whose source is gone: source_id is NULL there,
//      so the cache is not read and the plain "Untitled source" shows.
import { assert, assertEquals, assertStringIncludes } from "jsr:@std/assert@1";
import { REFERENCE_ROWS_SQL } from "./documents.ts";
import { listedCsl } from "../export/exporter.ts";
import { printedTitle } from "../export/csl.ts";

const MARK = "PRIVATE-TITLE-XYZ";
const flat = (s: string) => s.replace(/--[^\n]*/g, " ").replace(/\s+/g, " ");
const titleCase = () => {
  const q = flat(REFERENCE_ROWS_SQL);
  const i = q.indexOf("END AS title");
  assert(i > 0, "the title column is the one the route names");
  const start = q.lastIndexOf("CASE WHEN", i);
  return q.slice(start, i + "END AS title".length);
};

Deno.test("A1 the title CASE has an arm for a source in none of sources / held / tombstones, answering '' and not gated on the caller", () => {
  const arm = "WHEN s.id IS NULL AND hs.id IS NULL AND NOT EXISTS (SELECT 1 FROM public.source_tombstones tt WHERE tt.source_id = r.source_id) THEN ''";
  assertStringIncludes(titleCase(), arm);
  assert(!arm.includes("$4"), "the arm is the same for an admin");
});

Deno.test("A2 the arm comes before the cached CSL title is read, and the hidden / erased arm for a non-admin is unchanged", () => {
  const c = titleCase();
  const arm = c.indexOf("WHEN s.id IS NULL AND hs.id IS NULL AND NOT EXISTS");
  assert(arm >= 0 && arm < c.indexOf("rr.csl ->> 'title'"), "withheld before the cached title is chosen");
  assertStringIncludes(c, "CASE WHEN NOT $4::boolean AND (s.retraction_committed_at IS NOT NULL OR (s.id IS NULL AND hs.id IS NULL AND EXISTS (SELECT 1 FROM public.source_tombstones tt WHERE tt.source_id = r.source_id))) THEN ''");
  assertStringIncludes(c, "ELSE COALESCE(NULLIF(rr.csl ->> 'title', ''), NULLIF(rv.title, ''), s.title, hs.title, '') END AS title");
});

Deno.test("A3 the held join stays owner-scoped and no table of another person's private rows is read", () => {
  const q = flat(REFERENCE_ROWS_SQL);
  assertStringIncludes(q, "AND NOT EXISTS (SELECT 1 FROM public.ideas own_i");
  assert(!/inlet_private|private_sources|private_reports/.test(q), "the row query reads no private store");
});

const ref = (over: Record<string, unknown>) => ({
  number: 1, cited_ref: "11111111-1111-1111-1111-111111111111", reference_id: "r1", pinned_revision: 1,
  // (the worst case for the source_id guard: a record that still carries an identifier, as if the source row were read)
  source_id: null, suppressed: false, title: null, url: null, metadata: { doi: "10.1/x" }, accessed: null,
  cached: [{ identifier: "doi:10.1/x", csl: { type: "article", title: MARK }, via: "crossref" }], ...over,
}) as never;

Deno.test("B1 listed: a reference whose source is gone (source_id NULL) prints the plain label, never the cached CSL title", () => {
  const kinds = [{ key: "doi", prefixes: ["doi"], pattern: "10\..+", metadata_keys: ["doi"] }] as never;
  const t = printedTitle(listedCsl(ref({}), kinds) as never);
  assertEquals(t, "Untitled source");
  assert(!t.includes(MARK));
});

Deno.test("B2 listed: a source still shared with no identifier keeps its record title (control)", () => {
  const t = printedTitle(listedCsl(ref({ source_id: "s1", title: "A shared title", cached: [] }), [] as never) as never);
  assertEquals(t, "A shared title");
});
