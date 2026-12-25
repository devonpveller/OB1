// rw-db-query-timeout round 6: the SQL of every allow-list entry (src/db/limit_tags_allowlist_test.ts) as the code builds it, with each `${...}` evaluated by the PRODUCT's own
// helpers: the expression is run with the names that module imports (and its own exported names) bound to the real functions and constants. Module-level names that are not
// exported (TOTALS_SQL, IDEA_COLS, ...) are read from a COPY of the tree: beside the module, a twin with `export const __locals = {...}` appended (its relative imports resolve inside
// the copy). A name declared INSIDE a function (a parameter, a local const) cannot be reached: the entry is reported UNRESOLVED with that name, never guessed.
// Output: one JSON object per entry on stdout.
//   docker run ... -v <workbench>:/app:ro -w /app denoland/deno:2.3.3 run --config /app/deno.json --no-check --allow-all /app/contract-test/allow-list-sql.ts
import { ALLOWED } from "/app/src/db/limit_tags_allowlist_test.ts";

const SRC = "/app/src";
const noCast = (x: string) => x.split(" as unknown as Who").join("");
const norm = (q: string) => q.split(/\s+/).join(" ").trim();
const BS = String.fromCharCode(92);

function templates(t: string): [number, string][] {
  const out: [number, string][] = [];
  let i = 0;
  for (;;) {
    const s = t.indexOf("`", i);
    if (s < 0) break;
    let j = s + 1, depth = 0;
    while (j < t.length) {
      const c = t[j];
      if (c === BS) { j += 2; continue; }
      if (c === "$" && t[j + 1] === "{") { depth++; j += 2; continue; }
      if (depth && c === "}") { depth--; j++; continue; }
      if (c === "`" && depth === 0) break;
      j++;
    }
    out.push([s, t.slice(s + 1, j)]);
    i = j + 1;
  }
  return out;
}
// split a template body into literal text and ${...} expressions (the expression keeps nested braces and templates)
function parts(body: string): { lit?: string; expr?: string }[] {
  const out: { lit?: string; expr?: string }[] = [];
  let i = 0, lit = "";
  while (i < body.length) {
    if (body[i] === BS) { lit += body[i + 1] ?? ""; i += 2; continue; }
    if (body[i] === "$" && body[i + 1] === "{") {
      let j = i + 2, d = 1;
      while (j < body.length && d) {
        const c = body[j];
        if (c === "`") {
          let k = j + 1, dd = 0;
          while (k < body.length) {
            const x = body[k];
            if (x === BS) { k += 2; continue; }
            if (x === "$" && body[k + 1] === "{") { dd++; k += 2; continue; }
            if (dd && x === "}") { dd--; k++; continue; }
            if (x === "`" && !dd) break;
            k++;
          }
          j = k + 1;
          continue;
        }
        if (c === "{") d++;
        else if (c === "}") d--;
        j++;
      }
      if (lit) { out.push({ lit }); lit = ""; }
      out.push({ expr: body.slice(i + 2, j - 1) });
      i = j;
      continue;
    }
    lit += body[i];
    i++;
  }
  if (lit) out.push({ lit });
  return out;
}

await new Deno.Command("cp", { args: ["-r", "/app", "/tmp/app"] }).output();
const localsCache = new Map<string, Record<string, unknown>>();
async function localsOf(file: string, names: string[]): Promise<Record<string, unknown>> {
  const key = file + "|" + [...names].sort().join(",");
  const hit = localsCache.get(key);
  if (hit) return hit;
  const copy = file.replace("/app/", "/tmp/app/");
  const twin = copy.replace(/[.]ts$/, `.__x${localsCache.size}.ts`);
  const text = await Deno.readTextFile(copy);
  const tail = names.map((n) => `try { __locals[${JSON.stringify(n)}] = ${n}; } catch { /* not at module level */ }`).join("\n");
  await Deno.writeTextFile(twin, text + "\nexport const __locals: Record<string, unknown> = {};\n" + tail + "\n");
  let out: Record<string, unknown> = {};
  try { out = (await import(twin)).__locals; } catch (e) { console.error("twin", twin, String(e).slice(0, 300)); out = {}; }
  localsCache.set(key, out);
  return out;
}

async function scopeOf(file: string, text: string): Promise<Record<string, unknown>> {
  const scope: Record<string, unknown> = {};
  const dir = file.slice(0, file.lastIndexOf("/"));
  const self = await import(file);
  for (const k of Object.keys(self)) scope[k] = self[k];
  const re = /^import\s+([^;]+?)\s+from\s+"([^"]+)";/gms;
  for (const m of text.matchAll(re)) {
    const spec = m[2];
    if (!spec.startsWith(".")) continue;
    const segs: string[] = [];
    for (const s of (dir + "/" + spec).split("/")) { if (s === "..") segs.pop(); else if (s !== ".") segs.push(s); }
    let ns: Record<string, unknown>;
    try { ns = await import(segs.join("/")); } catch { continue; }
    const clause = m[1].trim();
    const star = /[*]\s+as\s+(\w+)/.exec(clause);
    if (star) scope[star[1]] = ns;
    const br = /[{]([^}]*)[}]/.exec(clause);
    if (br) {
      for (const it of br[1].split(",")) {
        const mm = /^\s*(?:type\s+)?(\w+)(?:\s+as\s+(\w+))?\s*$/.exec(it);
        if (mm && mm[1] in ns) scope[mm[2] ?? mm[1]] = ns[mm[1]];
      }
    }
  }
  return scope;
}

const cache = new Map<string, { text: string; scope: Record<string, unknown> }>();
for (const [n, e] of ALLOWED.entries()) {
  const file = `${SRC}/${e.file}`;
  let c = cache.get(file);
  if (!c) {
    const text = await Deno.readTextFile(file);
    c = { text, scope: await scopeOf(file, text) };
    cache.set(file, c);
  }
  let found: string | null = null, line = 0;
  for (const [st, q] of templates(c.text)) {
    if (norm(q).replace("/*limit:scan*/ ", "").slice(0, 70) === e.key) { found = q; line = c.text.slice(0, st).split("\n").length; break; }
  }
  if (found === null) { console.log(JSON.stringify({ n, file: e.file, key: e.key, line: 0, error: "template not found" })); continue; }
  let sql = "", err = "", stage2 = "";
  for (const p of parts(found)) {
    if (p.lit !== undefined) { sql += p.lit; continue; }
    const evalIn = (scope: Record<string, unknown>) => {
      const names = Object.keys(scope);
      return String(new Function(...names, `return (${noCast(p.expr!)});`)(...names.map((k) => scope[k])));
    };
    try { sql += evalIn(c.scope); continue; } catch (ex) {
      const m = /(\w+) is not defined/.exec(String((ex as Error).message));
      if (m || true) {
        let got: Record<string, unknown> = {};
        try {
          const ids = [...new Set(noCast(p.expr!).match(/[A-Za-z_]\w*/g) ?? [])];
          const loc = await localsOf(file, ids);
          got = Object.fromEntries(Object.entries(loc).filter(([, v]) => v !== undefined));
          sql += evalIn({ ...c.scope, ...got });
          continue;
        } catch { /* falls through to the stated stand-ins */ }
        // A name declared INSIDE a function. Stand-ins, each the value the function gives it for an ordinary caller (not an admin), read from the source line named:
        //   dependence_set.ts: `ids` is "a SQL expression of type uuid[] (a bound parameter or a subquery)" -> $1::uuid[]
        //   ideas.ts:206 mine(jobCol) as written in the function (FOREIGN_JOB with "$2", "$3", admin = false); library.ts:141 clm is the caller-passed "$2"
        //   sessions.ts:158 / trust.ts:249 who = a viewer with a sub and a key, no admin; search.ts:104/109 the two filters as built when a class and a tag are given
        try {
          const S = c.scope as Record<string, (...a: unknown[]) => string>;
          const stand: Record<string, unknown> = {
            ids: "$1::uuid[]",
            clm: "$2",
            src: "$1",
            own: "$6",
            who: { sub: "lab-user-1", key: "lab-key-1" },
            mine: (jobCol: string) => `(${jobCol} IS NULL OR EXISTS (SELECT 1 FROM public.research_jobs j WHERE j.id = ${jobCol} AND NOT ${S.FOREIGN_JOB("j", "$2", "$3", false)}))`,
            hiddenLeaf: typeof S.LEAF_LIFECYCLE === "function" ? `AND COALESCE(${S.LEAF_LIFECYCLE("wiki_pages.slug")}, '') NOT IN ${(c.scope as Record<string, unknown>).HIDDEN_LIFECYCLES_SQL}` : "",
            classFilter: "AND page_class = $3",
            tagFilter: "AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(tags) AS t(v) WHERE lower(t.v) LIKE $4)",
          };
          const ex = noCast(p.expr!);
          const names = Object.keys({ ...c.scope, ...got, ...stand }).filter((k) => /^[A-Za-z_$][\w$]*$/.test(k) && k !== "default");
          const all = { ...c.scope, ...got, ...stand } as Record<string, unknown>;
          sql += String(new Function(...names, `return (${ex});`)(...names.map((k) => all[k])));
          continue;
        } catch (e2) { stage2 = String((e2 as Error).message).slice(0, 80); }
      }
      err = `UNRESOLVED expression ${p.expr!.slice(0, 60)}: ${String((ex as Error).message).slice(0, 80)} / stand-in: ${stage2}`;
      sql += " /*UNRESOLVED*/ ";
      break;
    }
  }
  // line comments are dropped first: once the lines are joined, a `-- ...` would swallow the rest of the statement
  const NL = String.fromCharCode(10);
  const noLineComments = sql.split(NL).map((l) => { const i = l.indexOf(" -- "); return i >= 0 ? l.slice(0, i) : l.trimStart().startsWith("--") ? "" : l; }).join(NL);
  console.log(JSON.stringify({ n, file: e.file, key: e.key, line, sql: norm(noLineComments), error: err }));
}
