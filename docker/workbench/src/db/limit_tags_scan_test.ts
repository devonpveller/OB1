// NOTE: this helper is named *_test.ts on purpose. The static inventory tests of other folders (hidden_inventory_test, private_claim_reads_test, attention A11) read every
// non-test .ts file as text and fail on a file that merely NAMES the large tables; this file and the allow-list must name them, so they are test files that hold no test.
// rw-db-query-timeout (test 1, D1 and D2): the check that keeps the class from coming back. A statement that reads a large table and has no limit tag has the
// 10 s default; D1 (a note save, links x 74,000 pages) and D2 (a hidden-reports read beside two tagged twins) were such statements. Two rules, found by reading
// the source text of every non-test file under src/ (the statements are template literals starting with SELECT or WITH):
//   R1  a statement that uses HIDDEN_RUN_SETS_CTE starts with a limit tag (the CTE reads every research job's result: 1 to 7 s at live size)
//   R2  a statement that reads one of the large tables without a condition on a key is either tagged or on the allow-list (limit_tags_allowlist_test.ts), which gives a
//       reason for every entry
// A statement is identified by its file and the first 70 characters of its normalised text, never by a line number (lines move).
// WHAT THIS CHECK DOES NOT SEE (test 2 tried 13 forms; only a plain new SELECT/WITH template over a listed table with no key-looking WHERE is caught):
//   - SQL that is not a template literal: a string literal or a concatenation;
//   - a template that does not START with SELECT or WITH (it starts with `${...}`, a parenthesis, INSERT, UPDATE or DELETE): writes, INSERT ... SELECT, UPDATE ... FROM a big table;
//   - a table that is not in BIG_TABLES (inlet_owner_withheld_chunks, 911,000 rows, is not), a comma join, a quoted or upper-case schema name, a call of a SQL function that reads a table;
//   - a "key" that is only looked for as text: `WHERE c.id = $1 OR c.text LIKE $2` and a key condition in a subquery elsewhere in the statement count as keyed, so they pass;
//   - tags in the middle of a statement do not count (correctly) but a tag on a different statement of the same file is not checked against this one.
// What the code has in those forms was looked at by hand in test 2 (a looser scan: 325 untagged statements name a large table; 69 allow-listed, 132 keyed, 124 not seen: writes bound to an id
// or a path and fragments inside tagged parent statements). A new form is added here only when it costs a line or two.
export const BIG_TABLES = [
  "sources", "source_chunks", "source_entities", "edges", "entities", "wiki_pages", "research_job_events", "research_jobs", "claims", "claim_sources", "thoughts",
  "session_sources", "sessions", "thread_sources", "research_admission_trail", "source_trail_events", "attention_events", "source_revisions", "source_dependence",
  "import_jobs", "user_document_listings", "held_sources", "library_private_items",
];
const BIG = new RegExp(`\\b(FROM|JOIN|LATERAL)\\s+(public\\.)?(${BIG_TABLES.join("|")})\\b`, "i");
const KEYED = /WHERE\s+(\w+\.)?(id|source_id|job_id|slug|path|root_job_id|claim_id|session_id|entity_id|thread_id|holder_ref|url_key|idea_id|refinery_id|content_hash)\s*(::text|::uuid)?\s*=\s*(ANY\s*\()?\$/i;

export interface Found { file: string; line: number; key: string; tagged: boolean; usesHiddenCte: boolean; keyed: boolean; reads: boolean }

// every template literal of a TypeScript text, with `${ ... }` nesting; returns [start offset, body]
export function templates(t: string): [number, string][] {
  const out: [number, string][] = [];
  let i = 0;
  for (;;) {
    const s = t.indexOf("`", i);
    if (s < 0) break;
    let j = s + 1, depth = 0;
    while (j < t.length) {
      const c = t[j];
      if (c === "\\") { j += 2; continue; }
      if (c === "$" && t[j + 1] === "{") { depth++; j += 2; continue; }
      if (depth && c === "}") { depth--; j++; continue; }
      if (c === "`" && depth === 0) break;
      j++;
    }
    const body = t.slice(s + 1, j);
    i = j + 1;
    if (body.length > 30000) { i = s + 1; continue; }
    out.push([s, body]);
  }
  return out;
}
const norm = (q: string) => q.replace(/\s+/g, " ").trim();

export function scanText(file: string, text: string): Found[] {
  const found: Found[] = [];
  for (const [s, q] of templates(text)) {
    const n = norm(q);
    const m = /^(\/\*limit:[a-z]+\*\/ ?)?(SELECT|WITH)\b/i.exec(n);
    if (!m) continue;
    const tagged = !!m[1];
    const usesHiddenCte = /HIDDEN_RUN_SETS_CTE\s*\(/.test(q);
    const reads = BIG.test(n);
    if (!reads && !usesHiddenCte) continue;
    found.push({ file, line: text.slice(0, s).split("\n").length, key: n.replace(/^\/\*limit:[a-z]+\*\/ ?/, "").slice(0, 70), tagged, usesHiddenCte, keyed: KEYED.test(n), reads });
  }
  return found;
}

export async function scanTree(root: string): Promise<Found[]> {
  const all: Found[] = [];
  async function walk(dir: string, rel: string) {
    for await (const e of Deno.readDir(dir)) {
      const p = `${dir}/${e.name}`, r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory) await walk(p, r);
      else if (e.name.endsWith(".ts") && !e.name.endsWith("_test.ts") && !r.startsWith("textcheck/")) {
        all.push(...scanText(r, await Deno.readTextFile(p)));
      }
    }
  }
  await walk(root, "");
  return all;
}
