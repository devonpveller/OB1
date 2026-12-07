// deno test -A src/contracts/trail_claim_ids_guard_test.ts - no database (rw-trail-score-shared, round 2).
//
// The guard behind /trail's claim-id filter (rw-claim-actas-trail F2): the ONLY trail event kind allowed to carry a claim id is
// 'severed', in its `claims` list, because knowledge.ts trail() filters exactly that list through withKeptClaims. A new event kind
// (or a new field on an old one) that names a claim anywhere else would reach every reader unfiltered.
//
// Scope: EVERY non-test .ts file under workbench/src (read by directory walk, so a new writer file is found), plus - as a plain
// text check - the SQL functions and the research service that also write public.source_trail_events. It FAILS CLOSED: a writer it
// cannot parse (a detail that is not an object literal, a kind that is not a string literal, an unknown spread) is a violation, not
// a skip. A kind not listed in KNOWN_KINDS is a violation: list it only after checking its detail.
import { assert, assertEquals } from "jsr:@std/assert@1";

const SRC = new URL("../", import.meta.url); // workbench/src/
const OB1 = new URL("../../../../", import.meta.url); // the OB1 root

export interface Writer { kind: string; detail: string; where: string }
export interface Scan { writers: Writer[]; unparsed: string[] }
type F = { path: string; text: string };

// The spreads a detail may carry: `extra` (the suppress doors' own detail, scanned at every suppress() call) and `transition`
// ({from, to} built in the same function). Any other spread is unknown and fails closed.
const ALLOWED_SPREADS = new Set(["extra", "transition"]);

function walk(dir: URL, out: F[] = []): F[] {
  for (const e of Deno.readDirSync(dir)) {
    const u = new URL(e.name + (e.isDirectory ? "/" : ""), dir);
    if (e.isDirectory) {
      if (e.name !== "node_modules" && e.name !== "generated") walk(u, out);
      continue;
    }
    if (!/\.tsx?$/.test(e.name) || /(_test|\.test)\.tsx?$/.test(e.name)) continue;
    out.push({ path: u.pathname.slice(SRC.pathname.length), text: Deno.readTextFileSync(u) });
  }
  return out;
}

const QUOTES = ["\"", "'", "`"];
function skipString(text: string, i: number): number {
  const q = text[i];
  for (i++; i < text.length && text[i] !== q; i++) if (text[i] === "\\") i++;
  return i;
}
// the text between the bracket at `open` and its match, aware of strings and nesting
function balanced(text: string, open: number): { inner: string; end: number } | null {
  const pairs: Record<string, string> = { "(": ")", "[": "]", "{": "}" };
  const stack: string[] = [];
  for (let i = open; i < text.length; i++) {
    const ch = text[i];
    if (QUOTES.includes(ch)) { i = skipString(text, i); continue; }
    if (ch === "/" && text[i + 1] === "/") { while (i < text.length && text[i] !== "\n") i++; continue; }
    if (ch in pairs) stack.push(pairs[ch]);
    else if (ch === ")" || ch === "]" || ch === "}") {
      if (stack.pop() !== ch) return null;
      if (!stack.length) return { inner: text.slice(open + 1, i), end: i };
    }
  }
  return null;
}
function splitTop(inner: string): string[] {
  const parts: string[] = [];
  let depth = 0, start = 0;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (QUOTES.includes(ch)) { i = skipString(inner, i); continue; }
    if (ch === "/" && inner[i + 1] === "/") { while (i < inner.length && inner[i] !== "\n") i++; continue; }
    if ("([{".includes(ch)) depth++;
    else if (")]}".includes(ch)) depth--;
    else if (ch === "," && depth === 0) { parts.push(inner.slice(start, i).trim()); start = i + 1; }
  }
  if (inner.slice(start).trim()) parts.push(inner.slice(start).trim());
  return parts;
}
const lineOf = (text: string, idx: number) => text.slice(0, idx).split("\n").length;
// a match inside a // comment or a "..." string of its own line is prose, not a call
function prose(t: string, idx: number): boolean {
  const prefix = t.slice(t.lastIndexOf("\n", idx - 1) + 1, idx);
  return prefix.includes("//") || (prefix.match(/"/g) ?? []).length % 2 === 1;
}
const strLit = (s: string) => /^(["'])(\w+)\1$/.exec(s.trim())?.[2] ?? null;

export function scanTs(files: F[]): Scan {
  const writers: Writer[] = [], unparsed: string[] = [];
  for (const f of files) {
    const t = f.text;
    // (A) calls of the lifecycle trail() helper: a bare `trail(` that is not a definition and not a member call (kn.trail is the reader)
    for (const m of t.matchAll(/(?<![\w.$])trail\(/g)) {
      if (prose(t, m.index!) || /function\s+$/.test(t.slice(Math.max(0, m.index! - 24), m.index!))) continue;
      const where = `${f.path}:${lineOf(t, m.index!)} trail()`;
      const b = balanced(t, m.index! + m[0].length - 1);
      if (!b) { unparsed.push(`${where}: unbalanced call`); continue; }
      const args = splitTop(b.inner);
      const kind = strLit(args[2] ?? "");
      if (!kind) { unparsed.push(`${where}: the kind is not a string literal`); continue; }
      if (!/^\{[\s\S]*\}$/.test(args[3] ?? "")) { unparsed.push(`${where}: the detail of '${kind}' is not an object literal`); continue; }
      writers.push({ kind, detail: args[3], where });
    }
    // (B) inline INSERTs into source_trail_events
    for (const m of t.matchAll(/INSERT INTO public\.source_trail_events/g)) {
      const where = `${f.path}:${lineOf(t, m.index!)} INSERT`;
      const tickStart = t.lastIndexOf("`", m.index!), tickEnd = t.indexOf("`", m.index!);
      if (tickStart < 0 || tickEnd < 0) { unparsed.push(`${where}: not in a template literal`); continue; }
      const sqlText = t.slice(tickStart + 1, tickEnd);
      const after = t.slice(tickEnd + 1);
      const arr = /^\s*,\s*\[/.exec(after);
      const bal = arr ? balanced(after, arr[0].length - 1) : null;
      const vals = /VALUES\s*\(([^)]*)\)/s.exec(sqlText)?.[1];
      const kindLit = vals ? [...vals.matchAll(/'(\w+)'/g)].map((x) => x[1])[0] : undefined;
      if (!kindLit) {
        // the helper's own INSERT takes its kind as a parameter; it is the one allowed parametric insert
        if (/function\s+trail\(/.test(t.slice(Math.max(0, m.index! - 200), m.index!))) continue;
        unparsed.push(`${where}: the kind is not a literal in VALUES`);
        continue;
      }
      if (!bal) { unparsed.push(`${where}: the bound-values array is not directly after the SQL`); continue; }
      writers.push({ kind: kindLit, detail: bal.inner, where });
    }
    // (B2) the fail-closed backstop: a loose, case-insensitive, whitespace-tolerant, schema-optional count of every INSERT into
    // source_trail_events in the file must equal the strict (B) matches above. A form (B) does not recognise - lowercase, no schema,
    // a line break between INSERT and INTO - is a count mismatch, i.e. a violation, never a silent skip.
    const strictN = [...t.matchAll(/INSERT INTO public\.source_trail_events/g)].length;
    const looseN = [...t.matchAll(/insert\s+into\s+(?:"?\w+"?\s*\.\s*)?"?source_trail_events\b/gi)].length;
    if (looseN !== strictN) unparsed.push(`${f.path}: ${looseN} INSERT INTO source_trail_events forms, ${strictN} recognised`);
    // (C) the suppress doors' extra detail (the 5th argument) rides on the 'suppressed' event through `...extra`
    for (const m of t.matchAll(/(?<![\w$])(?:[\w$]+\.)?suppress\(/g)) {
      if (prose(t, m.index!) || /function\s+$/.test(t.slice(Math.max(0, m.index! - 24), m.index!))) continue;
      const where = `${f.path}:${lineOf(t, m.index!)} suppress() extra`;
      const b = balanced(t, m.index! + m[0].length - 1);
      if (!b) { unparsed.push(`${where}: unbalanced call`); continue; }
      const args = splitTop(b.inner);
      if (args.length > 4) writers.push({ kind: "suppressed", detail: args[4], where });
    }
  }
  return { writers, unparsed };
}

export const KNOWN_KINDS = ["erased", "lifted", "readmitted", "reopen_attempt", "restored", "severed", "suppressed", "unlinked"];

const flat = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 120);

export function violations(s: Scan, known: string[] = KNOWN_KINDS): string[] {
  const bad = s.unparsed.map((u) => `cannot parse a trail writer (fails closed): ${u}`);
  const kinds = [...new Set(s.writers.map((x) => x.kind))].sort();
  if (JSON.stringify(kinds) !== JSON.stringify(known)) bad.push(`the writer kinds are ${kinds.join(",")}, expected ${known.join(",")}`);
  for (const x of s.writers) {
    for (const sp of x.detail.matchAll(/\.\.\.\s*([\w$.]+)/g)) {
      if (!ALLOWED_SPREADS.has(sp[1])) bad.push(`${x.kind} (${x.where}) spreads '${sp[1]}', which the guard cannot see into`);
    }
    if (x.kind !== "severed") {
      if (/claim/i.test(x.detail)) bad.push(`${x.kind} (${x.where}) carries a claim field: ${flat(x.detail)}`);
    } else {
      const stripped = x.detail.replace(/\bclaims\s*:\s*[\w$.]+/g, "");
      if (/claim/i.test(stripped)) bad.push(`severed (${x.where}) carries a claim id outside 'claims': ${flat(x.detail)}`);
      if (!/\bclaims\s*:/.test(x.detail)) bad.push(`severed (${x.where}) no longer lists its claims under 'claims'`);
    }
  }
  return bad;
}

// The writers outside workbench/src: SQL functions and the research service. A .ts file there gets the SAME scan as workbench/src
// (so the bound detail object of integrations/research-service/kb.ts is read, and the loose-count backstop applies); any other file
// (SQL, py, js) gets a text check of each INSERT statement. claim_kind is a label ('descriptive'), not an id. These kinds (found_via,
// folded, the SQL reopen_attempt) are not in KNOWN_KINDS: /trail returns them, and none carries a claim id today.
export function outsideWriters(files: F[]): { where: string; stmt: string }[] {
  const out: { where: string; stmt: string }[] = [];
  for (const f of files) {
    for (const m of f.text.matchAll(/insert\s+into\s+(?:"?\w+"?\s*\.\s*)?"?source_trail_events\b[\s\S]*?(?:;|`\s*,)/gi)) {
      out.push({ where: `${f.path}:${lineOf(f.text, m.index!)}`, stmt: m[0] });
    }
  }
  return out;
}
export const outsideViolations = (w: { where: string; stmt: string }[]) =>
  w.filter((x) => /claim/i.test(x.stmt.replace(/claim_kind/gi, ""))).map((x) => `${x.where}: a trail writer outside workbench/src names a claim`);

export const OUTSIDE_TS_KINDS = ["found_via"];
// the .ts writers outside workbench/src: the full scan, expecting exactly the kinds listed above
export const outsideTsViolations = (files: F[]) => violations(scanTs(files.filter((f) => f.path.endsWith(".ts"))), OUTSIDE_TS_KINDS);

// docker/, integrations/ and recipes/, walked recursively. The workbench image holds only src/ (those directories are not copied
// in): `present` is false there and the outside test is skipped; on the host (and in every tester run) it is true and a scan that
// finds NO writer is a failure, not a pass.
function outsideFiles(): { files: F[]; present: boolean } {
  const files: F[] = [];
  const present = (() => { try { return Deno.statSync(new URL("docker/", OB1)).isDirectory; } catch { return false; } })();
  const walkOut = (dir: URL, rel: string) => {
    let entries: Deno.DirEntry[];
    try { entries = [...Deno.readDirSync(dir)]; } catch { return; }
    for (const e of entries) {
      if (e.isDirectory) { if (!["node_modules", ".git", "generated"].includes(e.name)) walkOut(new URL(e.name + "/", dir), rel + e.name + "/"); continue; }
      if (!/\.(sql|ts|py|js|mjs)$/.test(e.name) || /(_test|\.test|\.e2e\.test)\./.test(e.name) || rel.startsWith("docker/workbench/")) continue;
      const text = Deno.readTextFileSync(new URL(e.name, dir));
      if (/source_trail_events/i.test(text)) files.push({ path: rel + e.name, text });
    }
  };
  if (present) for (const d of ["docker/", "integrations/", "recipes/"]) walkOut(new URL(d, OB1), d);
  return { files, present };
}

Deno.test("trail guard: every non-test file under workbench/src is scanned; every kind is enumerated; only 'severed' names claims, only in 'claims'", () => {
  const s = scanTs(walk(SRC));
  assert(s.writers.length >= 9, `the scan found the writers (${s.writers.length})`);
  assertEquals(violations(s), []);
});

Deno.test("trail guard: the writers outside workbench/src (SQL, research service) name no claim id; on the host the scan finds them", () => {
  const { files, present } = outsideFiles();
  if (!present) return; // inside the workbench image: docker/ is not there (see outsideFiles)
  const w = outsideWriters(files.filter((f) => !f.path.endsWith(".ts")));
  assert(w.some((x) => x.stmt.includes("reopen_attempt")) && w.some((x) => x.stmt.includes("'folded'")), `found the SQL writers reopen_attempt and folded (${w.length}); zero would be a scan that read nothing`);
  assertEquals(outsideViolations(w), []);
  const ts = scanTs(files.filter((f) => f.path.endsWith(".ts")));
  assert(ts.writers.some((x) => x.kind === "found_via" && x.where.includes("kb.ts")), "the research service's found_via writer (kb.ts) was parsed, detail included");
  assertEquals(outsideTsViolations(files), []);
});

// in-memory mutants: the tester's Ga (multi-line detail) and Gc (a new writer in another file with a new kind), and the rest
Deno.test("trail guard: it can fail - a claim field on any kind but 'severed', a multi-line detail, a new writer file, an unparsable writer", () => {
  const base = walk(SRC);
  const withFile = (extra: F) => violations(scanTs([...base, extra]));
  for (const k of ["lifted", "unlinked", "reopen_attempt", "readmitted"]) {
    const text = `await trail(t, id, "${k}", {\n  a: 1,\n  claim_id: r.claims[0],\n}, null);`;
    assert(withFile({ path: "x.ts", text }).some((v) => v.includes(`${k} (x.ts`)), `a multi-line claim_id on ${k} is caught`);
  }
  const ins = (kind: string, detail: string) =>
    "await t.query(`INSERT INTO public.source_trail_events (source_id, kind, detail) VALUES ($1, '" + kind + "', $2::jsonb)`, [id, " + detail + "]);";
  assert(withFile({ path: "contracts/repo/cleanup.ts", text: ins("reclaimed", "JSON.stringify({ claim_id: c })") }).length >= 2, "a new kind with a claim id in another file is caught");
  assert(withFile({ path: "y.ts", text: ins("reclaimed", "'{}'") }).some((v) => v.includes("reclaimed")), "a new, innocent kind still has to be listed");
  assert(withFile({ path: "z.ts", text: 'await trail(t, id, kindVar, { a: 1 }, null);' }).some((v) => v.includes("fails closed")), "a non-literal kind fails closed");
  assert(withFile({ path: "z.ts", text: 'await trail(t, id, "lifted", detailVar, null);' }).some((v) => v.includes("fails closed")), "a non-literal detail fails closed");
  assert(withFile({ path: "z.ts", text: 'await trail(t, id, "lifted", { ...fromCaller, a: 1 }, null);' }).some((v) => v.includes("spreads 'fromCaller'")), "an unknown spread fails closed");
  assert(withFile({ path: "z.ts", text: "await lc.suppress(t, id, r, by, { door: 'x', claim_id: c });" }).some((v) => v.includes("suppressed (z.ts")), "a claim field in a suppress door's extra is caught");
  // the tester's forms that the strict entry pattern does not match: lowercase, no schema, a line break inside the statement
  const form = (head: string) => "await t.query(`" + head + " (source_id, kind, detail) VALUES ($1, 'lifted', $2::jsonb)`, [id, JSON.stringify({ claim_id: c })]);";
  for (const [name, head] of [["lowercase", "insert into public.source_trail_events"], ["schema-less", "INSERT INTO source_trail_events"], ["line-break", "INSERT\n  INTO public.source_trail_events"], ["quoted", 'INSERT INTO "public"."source_trail_events"']]) {
    assert(withFile({ path: "contracts/repo/other.ts", text: form(head) }).some((v) => v.includes("INSERT INTO source_trail_events forms")), `a ${name} INSERT form is a count mismatch, not a silent skip`);
  }
  const lifeless = base.filter((f) => !f.path.endsWith("contracts/repo/lifecycle.ts"));
  const sev = (d: string) => violations(scanTs([...lifeless, { path: "contracts/repo/lifecycle.ts", text: `await trail(t, id, "severed", ${d}, null);` }]));
  assert(sev("{ kind: c.kind, claims: r.claims, claim_ids: r.claims }").some((v) => v.includes("outside 'claims'")), "a second claim field on severed is caught");
  const sql = (d: string) => [{ path: "a.sql", text: "INSERT INTO public.source_trail_events (source_id, kind, detail) VALUES (s, 'x', jsonb_build_object(" + d + "));" }];
  assertEquals(outsideViolations(outsideWriters(sql("'claim_id', c"))).length, 1, "a claim id in an outside writer is caught");
  assertEquals(outsideViolations(outsideWriters(sql("'claim_kind', k"))), [], "claim_kind is a label, not an id");
  // the live research-service writer: a claim id inside the bound JSON.stringify detail (kb.ts) is read and caught
  const { files, present } = outsideFiles();
  if (present) {
    const kb = files.find((f) => f.path.endsWith("research-service/kb.ts"))!;
    assert(kb.text.includes("job_id: jobId })"), "kb.ts still has the shape this mutant edits");
    const mutated = files.map((f) => f === kb ? { ...f, text: f.text.replace("job_id: jobId })", "job_id: jobId, claim_id: c })") } : f);
    assert(outsideTsViolations(mutated).some((v) => v.includes("found_via") && v.includes("claim")), "a claim_id added to kb.ts's found_via detail turns the outside check red");
    const lower = files.map((f) => f === kb ? { ...f, text: f.text.replace("INSERT INTO public.source_trail_events", "insert into source_trail_events") } : f);
    assert(outsideTsViolations(lower).length > 0, "a lowercase, schema-less form in the research service is a count mismatch");
  }
});

Deno.test("trail guard: the trail route filters exactly the 'claims' list", () => {
  const k = Deno.readTextFileSync(new URL("contracts/repo/knowledge.ts", SRC));
  assert(/ctx\?\.claims/.test(k) && /ctx\.claims/.test(k), "claimIdsOf / withKeptClaims read context.claims");
});
