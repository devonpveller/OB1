// rw-db-query-timeout (test 7): the table of every route that writes, the statement that commits it and the client wait it gets - made from the source, not from memory.
//   deno run --allow-read --config deno.json contract-test/route-write-waits.ts            (markdown on stdout; exit 1 if any writing statement gets the short wait)
// How it reads src/ (non-test files): comments and string contents are blanked by a small lexer, then
//   - a ROUTE is `<name>.get|post|put|patch|delete|all("/...", ...)` (or `(<x>Route.path, ...)`) with its whole call; its prefix comes from `app.route("...", x)` / `x.route("...", y)`;
//   - a UNIT is a top-level declaration (function / const / class) with its body;
//   - a route REACHES a unit when its code names it (same file, or a file its file imports), transitively. By NAME, so it over-approximates: it can list a statement a route never runs,
//     it cannot drop one that is called by name (a call through an injected object, deps.x(), is seen only where the object is built by a named unit);
//   - a WRITING STATEMENT is a string / template literal that is SQL and either mayBeCommitting() says so or it contains INSERT INTO / UPDATE .. SET / DELETE FROM / MERGE INTO (a second,
//     independent detector). Its wait is what the pool does with that text outside a transaction; inside one, the COMMIT waits the write wait whatever the statement says.
// The proof does not rest on the graph: the last section lists EVERY writing statement of src/, reached or not, with its wait.
import { limitOf, mayBeCommitting, WRITE_ANSWER_MS } from "../src/db/limits.ts";

const SRC = new URL("../src/", import.meta.url);
const Q = String.fromCharCode(34, 39, 96); // " ' `
const BS = String.fromCharCode(92);
const NL = String.fromCharCode(10);

async function walk(dir: URL, out: URL[] = []): Promise<URL[]> {
  for await (const e of Deno.readDir(dir)) {
    const u = new URL(e.name + (e.isDirectory ? "/" : ""), dir);
    if (e.isDirectory) await walk(u, out);
    else if (e.name.endsWith(".ts") && !e.name.endsWith("_test.ts")) out.push(u);
  }
  return out;
}

type Lit = { at: number; text: string };
// code with comments and literal contents replaced by spaces (same length), and the literals with their positions
function lex(src: string): { code: string; lits: Lit[] } {
  const code = src.split("");
  const lits: Lit[] = [];
  const blank = (a: number, b: number) => {
    for (let k = a; k < b; k++) if (code[k] !== NL) code[k] = " ";
  };
  let i = 0;
  let last = "";
  const stringEnd = (from: number, q: string): number => {
    let j = from + 1;
    while (j < src.length) {
      if (src[j] === BS) j += 2;
      else if (q === Q[2] && src[j] === "$" && src[j + 1] === "{") {
        let d = 1;
        j += 2;
        while (j < src.length && d) {
          if (Q.includes(src[j])) j = stringEnd(j, src[j]) + 1;
          else {
            if (src[j] === "{") d++;
            else if (src[j] === "}") d--;
            j++;
          }
        }
      } else if (src[j] === q) return j;
      else j++;
    }
    return j;
  };
  while (i < src.length) {
    const c = src[i], n = src[i + 1];
    if (c === "/" && n === "/") {
      const e = src.indexOf(NL, i);
      const to = e < 0 ? src.length : e;
      blank(i, to);
      i = to;
    } else if (c === "/" && n === "*") {
      const e = src.indexOf("*/", i + 2);
      blank(i, e + 2);
      i = e + 2;
    } else if (c === "/" && (last === "" || "(,=:[!&|?{};+-*%<>~^".includes(last))) {
      let j = i + 1, cls = false;
      while (j < src.length && src[j] !== NL) {
        if (src[j] === BS) j++;
        else if (src[j] === "[") cls = true;
        else if (src[j] === "]") cls = false;
        else if (src[j] === "/" && !cls) break;
        j++;
      }
      blank(i + 1, j);
      i = j + 1;
      last = "/";
    } else if (Q.includes(c)) {
      const e = stringEnd(i, c);
      lits.push({ at: i, text: src.slice(i + 1, e) });
      blank(i + 1, e);
      i = e + 1;
      last = c;
    } else {
      if (c.trim()) last = c;
      i++;
    }
  }
  return { code: code.join(""), lits };
}

const closing = (code: string, open: number): number => {
  let d = 0;
  for (let i = open; i < code.length; i++) {
    if ("([{".includes(code[i])) d++;
    else if (")]}".includes(code[i]) && --d === 0) return i;
  }
  return code.length;
};

type Unit = { file: string; name: string; from: number; to: number };
type Route = { file: string; router: string; method: string; path: string; from: number; to: number; line: number };
type File = { rel: string; src: string; code: string; lits: Lit[]; units: Unit[]; routes: Route[]; imports: Set<string> };

const files = new Map<string, File>();
for (const u of await walk(SRC)) {
  const rel = u.pathname.slice(SRC.pathname.length);
  const src = (await Deno.readTextFile(u)).split(String.fromCharCode(13)).join("");
  const { code, lits } = lex(src);
  const imports = new Set<string>();
  for (const m of src.matchAll(/(?:from|import\()\s*"(\.{1,2}\/[^"]+)"/g)) imports.add(new URL(m[1], u).pathname.slice(SRC.pathname.length));
  const starts = [...code.matchAll(/^(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function\*?|const|let|class)\s+([A-Za-z_$][\w$]*)/gm)];
  const units = starts.map((m, i) => ({ file: rel, name: m[1], from: m.index!, to: starts[i + 1]?.index ?? code.length }));
  const routes: Route[] = [];
  for (const m of code.matchAll(/\b([A-Za-z_$][\w$]*)\.(get|post|put|patch|delete|all)\(/g)) {
    const open = m.index! + m[0].length - 1;
    const first = src.slice(open + 1, open + 120).trimStart();
    const lit = /^"(\/[^"]*)"|^`(\/[^`]*)`/.exec(first);
    const ref = /^([A-Za-z_$][\w$]*\.path)\b/.exec(first);
    if (!lit && !ref) continue;
    if (lit === null && !/Route|route/.test(ref![1])) continue;
    routes.push({ file: rel, router: m[1], method: m[2].toUpperCase(), path: lit ? (lit[1] ?? lit[2]) : ref![1], from: m.index!, to: closing(code, open), line: src.slice(0, m.index).split(NL).length });
  }
  files.set(rel, { rel, src, code, lits, units, routes, imports });
}

// prefixes: `<parent>.route("/prefix", <child>)` anywhere; the child name is matched in the file that declares the route's router, or by the importing name
const mounts: { prefix: string; child: string }[] = [];
for (const f of files.values()) for (const m of f.src.matchAll(/\.route\(\s*"([^"]*)"\s*,\s*([A-Za-z_$][\w$]*)/g)) mounts.push({ prefix: m[1], child: m[2] });
const prefixOf = (router: string): string => mounts.find((m) => m.child === router)?.prefix ?? "";

const SQL_HEAD = /^\s*(?:\/\*[\s\S]*?\*\/\s*|--[^\n]*\n\s*)*(SELECT|WITH|INSERT|UPDATE|DELETE|MERGE|TRUNCATE|CALL|DO|COPY|REFRESH|NOTIFY)\b/i;
const VERB = /\b(?:INSERT\s+INTO|MERGE\s+INTO|DELETE\s+FROM|UPDATE\s+(?:ONLY\s+)?[\w."]+(?:\s+(?:AS\s+)?\w+)?\s+SET)\b/i;
type Stmt = { id: number; file: string; at: number; line: number; text: string; wait: number; short: boolean };
const stmts: Stmt[] = [];
for (const f of [...files.values()].sort((a, b) => a.rel.localeCompare(b.rel))) {
  for (const l of f.lits) {
    const text = l.text.replace(/\$\{[^}]*\}/g, " x ");
    if (!SQL_HEAD.test(text)) continue;
    const classified = mayBeCommitting(text, false);
    if (!classified && !VERB.test(text)) continue;
    const wait = classified ? Math.max(limitOf(text) + 1_500, WRITE_ANSWER_MS) : limitOf(text) + 1_500;
    stmts.push({ id: stmts.length + 1, file: f.rel, at: l.at, line: f.src.slice(0, l.at).split(NL).length, text: text.split(/\s+/).join(" ").trim(), wait, short: wait < WRITE_ANSWER_MS });
  }
}

const unitKey = (u: Unit) => `${u.file}#${u.name}#${u.from}`;
const byName = new Map<string, Unit[]>();
for (const f of files.values()) for (const u of f.units) byName.set(u.name, [...(byName.get(u.name) ?? []), u]);
const refs = (file: string, from: number, to: number): Unit[] => {
  const f = files.get(file)!;
  const out: Unit[] = [];
  for (const m of f.code.slice(from, to).matchAll(/[A-Za-z_$][\w$]*/g)) {
    // `deps.x`: an object handed in from where it is built (app.ts): matched by name in any file
    const injected = /\bdeps\??\.$/.test(f.code.slice(Math.max(0, from + m.index! - 6), from + m.index!));
    for (const u of byName.get(m[0]) ?? []) if (injected || u.file === file || f.imports.has(u.file)) out.push(u);
  }
  return out;
};
const stmtsIn = (file: string, from: number, to: number) => stmts.filter((s) => s.file === file && s.at >= from && s.at < to);

const reached = new Set<number>();
const rows: { route: Route; ids: number[] }[] = [];
for (const f of files.values()) {
  for (const r of f.routes) {
    const ids = new Set(stmtsIn(r.file, r.from, r.to).map((s) => s.id));
    const seen = new Set<string>();
    const todo = refs(r.file, r.from, r.to);
    // the factory the route is registered in: what it sets up outside its routes (const svc = service(...), a local guard) is part of every one of its routes
    for (const u of f.units.filter((u) => u.from <= r.from && u.to > r.from)) {
      let at = u.from;
      for (const x of [...f.routes].filter((x) => x.from >= u.from && x.from < u.to).sort((a, b) => a.from - b.from)) {
        for (const s of stmtsIn(f.rel, at, x.from)) ids.add(s.id);
        todo.push(...refs(f.rel, at, x.from));
        at = x.to + 1;
      }
      for (const s of stmtsIn(f.rel, at, u.to)) ids.add(s.id);
      todo.push(...refs(f.rel, at, u.to));
    }
    while (todo.length) {
      const u = todo.pop()!;
      // the unit that CONTAINS the route (the factory that registers it) is not a callee: its other routes are not this one's
      if (seen.has(unitKey(u)) || (u.file === r.file && u.from <= r.from && u.to > r.from)) continue;
      seen.add(unitKey(u));
      for (const s of stmtsIn(u.file, u.from, u.to)) ids.add(s.id);
      todo.push(...refs(u.file, u.from, u.to));
    }
    for (const id of ids) reached.add(id);
    rows.push({ route: r, ids: [...ids].sort((a, b) => a - b) });
  }
}
rows.sort((a, b) => a.route.file.localeCompare(b.route.file) || a.route.line - b.route.line);

const esc = (s: string) => s.split("|").join(BS + "|");
const waitOf = (ids: number[]) => {
  const w = ids.map((i) => stmts[i - 1].wait);
  return !w.length ? "-" : Math.min(...w) === Math.max(...w) ? `${w[0] / 1000} s` : `${Math.min(...w) / 1000} to ${Math.max(...w) / 1000} s`;
};
const writing = rows.filter((x) => x.ids.length || x.route.method !== "GET");
const short = stmts.filter((s) => s.short);
console.log(`Routes found: ${rows.length}; listed below (every non-GET route, and every GET that reaches a writing statement): ${writing.length}. Writing statements in src/: ${stmts.length}; with less than the write wait: ${short.length}.`);
console.log("The wait is the client's wait for the statement that commits: the statement itself when it is sent on its own, or the COMMIT when it runs inside a transaction (the statement itself then keeps the read bound).");
console.log("A row lists what the route can REACH by name (an over-approximation, most visible on GET rows); 'none' = no writing statement of src/ is reached (files, git or another service only).");
console.log("");
console.log("| route | declared at | statements that commit it (ids of the second table) | wait for the answer |");
console.log("|---|---|---|---|");
for (const x of writing) {
  const r = x.route;
  console.log(`| ${r.method} ${esc(prefixOf(r.router) + r.path)} | ${r.file}:${r.line} | ${x.ids.length ? x.ids.map((i) => "S" + i).join(" ") : "none in src/ reached by name"} | ${waitOf(x.ids)} |`);
}
console.log("");
console.log("| id | statement | at | wait | reached from a route |");
console.log("|---|---|---|---|---|");
for (const s of stmts) console.log(`| S${s.id} | ${esc(s.text.slice(0, 90))} | ${s.file}:${s.line} | ${s.wait / 1000} s | ${reached.has(s.id) ? "yes" : "no (start-up, job or worker)"} |`);
if (short.length) Deno.exit(1);
