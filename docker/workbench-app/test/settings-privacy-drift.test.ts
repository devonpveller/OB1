// rwr-set-account-privacy: the privacy stance says only what a test of the behaviour backs, and the lab's /auth/me is the server's.
//  1. every sentence of the pane (privacy-data.ts) lists its proof: a server or app test that must be DECLARED in the named file, a read-only SQL check that
//     must hold its assertion, or a configuration the compose files must hold (parsed here, not searched for as a comment). A proof that stops holding
//     fails this test; the checker itself is shown to notice an edited proof;
//  2. no sentence names a model provider, a host or a port, and none is an absolute ("never", "always", "everything", "only you");
//  3. the fake GET /auth/me (e2e/auth-me-fake.mjs) carries exactly the fields routes/auth.ts `me()` answers, with the same sign-in rules.
// What this file does NOT do is run the server tests: it proves they exist where the page says. They are run by the server's own suites
// (deno test, pytest, the SQL checks); the findings record the ones run at the time. It runs in the repo checkout (the server source is beside the app)
// and is skipped in the app image build (whose context holds only the app).
import { describe, it, expect } from "vitest";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { allSentences, textOf, RESEARCH_SCREEN_CALLERS, RESEARCH_SERVER_CALLERS, type Proof, type Mode } from "../src/screens/settings/privacy-data";
import { authMe, AUTH_ME_KEYS } from "../e2e/auth-me-fake.mjs";

const DOCKER = resolve(__dirname, "../..");
const ROOT = resolve(DOCKER, "../..");
const APP = resolve(__dirname, "..");
const AUTH = resolve(DOCKER, "workbench/src/routes/auth.ts");
const have = existsSync(AUTH);
const at = (f: string) => (f.startsWith("root:") ? resolve(ROOT, f.slice(5)) : f.startsWith("app:") ? resolve(APP, f.slice(4)) : resolve(DOCKER, f));
const read = (f: string) => readFileSync(f, "utf8").replace(/\r\n/g, "\n");
const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// ---- a small reader for the compose files (indentation, no YAML library)
function childLines(lines: string[], header: RegExp, fromIndent: number): string[] | null {
  const i = lines.findIndex((l) => header.test(l));
  if (i < 0) return null;
  const out: string[] = [];
  for (let j = i + 1; j < lines.length; j++) {
    const l = lines[j];
    if (l.trim() === "" || l.trim().startsWith("#")) { out.push(l); continue; }
    if (l.length - l.trimStart().length <= fromIndent) break;
    out.push(l);
  }
  return out;
}
const serviceBlock = (text: string, name: string) => childLines(text.split("\n"), new RegExp(`^  ${esc(name)}:\\s*$`), 2);
const envValue = (block: string[], key: string): string | null => {
  for (const l of block) {
    const m = new RegExp(`^\\s+${esc(key)}:\\s*(.*?)\\s*(#.*)?$`).exec(l);
    if (m) return m[1].replace(/^["']|["']$/g, "");
  }
  return null;
};
function appFiles(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const full = resolve(dir, e.name);
    if (e.isDirectory()) out.push(...appFiles(full));
    else if (/\.(ts|tsx)$/.test(e.name)) out.push(full);
  }
  return out;
}
function check(p: Proof): string | null {
  if (p.kind === "absent") {
    const root = at(p.dir);
    const only = p.only ? new RegExp(p.only) : null;
    const hits = appFiles(root).filter((f) => (!only || only.test(slash(f).split("/").pop() ?? "")) && !p.except.some((x) => f.split("\\").join("/").includes("/" + x)) && new RegExp(p.pattern).test(read(f))).map((f) => f.replace(root, ""));
    return hits.length ? `${p.dir}: ${hits.join(", ")} match /${p.pattern}/` : null;
  }
  const f = at(p.file);
  if (!existsSync(f)) return `${p.file} does not exist`;
  const text = read(f);
  if (p.kind === "deno") return new RegExp("(Deno\\.test\\(|\\bt\\()\\s*\\{?\\s*(name:\\s*)?[\"'`]" + esc(p.name)).test(text) ? null : `${p.file}: no Deno test named ${JSON.stringify(p.name)}`;
  if (p.kind === "py") return new RegExp(`^def ${esc(p.name)}\\(`, "m").test(text) ? null : `${p.file}: no test function ${p.name}`;
  if (p.kind === "vitest") return new RegExp("\\b(it|describe)\\([\"'`]" + esc(p.name)).test(text) ? null : `${p.file}: no vitest case named ${JSON.stringify(p.name)}`;
  if (p.kind === "sql" || p.kind === "text") return text.includes(p.has) ? null : `${p.file}: does not hold ${JSON.stringify(p.has)}`;
  if (p.kind === "env") {
    const b = serviceBlock(text, p.service);
    if (!b) return `${p.file}: no service ${p.service}`;
    const v = envValue(b, p.key);
    return v === p.equals ? null : `${p.file}: ${p.service} ${p.key} is ${JSON.stringify(v)}, not ${JSON.stringify(p.equals)}`;
  }
  if (p.kind === "net") {
    const lines = text.split("\n");
    const top = lines.findIndex((l) => /^networks:\s*$/.test(l));
    if (top < 0) return `${p.file}: no networks block`;
    const b = childLines(lines.slice(top), new RegExp(`^  ${esc(p.name)}:\\s*$`), 2);
    return b && b.some((l) => /^\s+internal:\s*true\s*$/.test(l)) ? null : `${p.file}: network ${p.name} is not internal: true`;
  }
  const b = serviceBlock(text, p.service);
  const nets = b ? childLines(b, /^    networks:\s*$/, 4) : null;
  if (!nets) return `${p.file}: ${p.service} has no networks block`;
  const names = nets.map((l) => /^ {6}(?:- )?([A-Za-z0-9_-]+):?/.exec(l)?.[1]).filter(Boolean) as string[];
  return JSON.stringify([...new Set(names)].sort()) === JSON.stringify([...p.only].sort()) ? null : `${p.file}: ${p.service} networks are ${JSON.stringify(names)}, not exactly ${JSON.stringify(p.only)}`;
}

const NO_PROOF_NEEDED = new Set(["podcasts-priv"]); // "Not stated here.": it claims nothing
const proofs = () => allSentences().flatMap((s) => s.proof);
const modes: Mode[] = ["on", "off", "header", "unknown"];

describe("the stance is only what a test of the behaviour backs", () => {
  it("every sentence has a proof (a sentence that claims nothing is the only exception)", () => {
    const all = allSentences();
    expect(all.length).toBe(17);
    for (const s of all) if (!NO_PROOF_NEEDED.has(s.id)) expect(s.proof.length, s.id).toBeGreaterThan(0);
  });
  it.skipIf(!have)("every proof holds: the named test is declared, the named check holds its assertion, each configuration is as the sentence says", () => {
    const bad: string[] = [];
    for (const s of allSentences()) for (const p of s.proof) { const why = check(p); if (why) bad.push(`${s.id}: ${why}`); }
    expect(bad).toEqual([]);
  });
  it.skipIf(!have)("the checker notices an edited proof (it is not a rubber stamp)", () => {
    const env = proofs().find((p) => p.kind === "env")!;
    expect(check(env)).toBeNull();
    expect(check({ ...env, equals: "http://somewhere-else:1/v1" } as Proof)).toMatch(/is .*not/);
    const net = proofs().find((p) => p.kind === "net")!;
    expect(check(net)).toBeNull();
    expect(check({ ...net, name: "default" } as Proof)).toMatch(/not internal/);
    const sv = proofs().find((p) => p.kind === "svcnets")!;
    expect(check(sv)).toBeNull();
    expect(check({ ...sv, only: ["llm-net"] } as Proof)).toMatch(/not exactly/);
    const dn = proofs().find((p) => p.kind === "deno")!;
    expect(check(dn)).toBeNull();
    expect(check({ ...dn, name: "no such test" } as Proof)).toMatch(/no Deno test/);
    const ab = proofs().find((p) => p.kind === "absent")!;
    expect(check(ab)).toBeNull();
    expect(check({ ...ab, pattern: "ItemPicker" } as Proof)).toMatch(/match/);
    const tx = proofs().find((p) => p.kind === "text")!;
    expect(check(tx)).toBeNull();
    expect(check({ ...tx, has: "      - http://elsewhere:1" } as Proof)).toMatch(/does not hold/);
    const py = proofs().find((p) => p.kind === "py")!;
    expect(check({ ...py, name: "test_nothing" } as Proof)).toMatch(/no test function/);
  });
  it("names no host, port, address or key in any sentence (the page is read by every signed-in person)", () => {
    const text = allSentences().flatMap((s) => modes.map((m) => textOf(s, m))).join("\n");
    expect(text).not.toMatch(/https?:\/\/|:\d{2,5}\b|\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b|llama-cpp|llm-gateway|litellm|openrouter|searxng|mullvad|\.env|sk-[A-Za-z0-9]/i);
  });
  it("no sentence is an absolute the system cannot keep (never, always, everything, only you, not even)", () => {
    const hits = allSentences().flatMap((s) => modes.map((m) => ({ id: s.id, m, t: textOf(s, m).match(/\bnever\b|\balways\b|\beverything\b|\bonly you\b|\bnot even\b/i)?.[0] }))).filter((x) => x.t);
    expect(hits).toEqual([]);
  });
});


// ---- every caller of research: the Research row states a rule for the text each one sends; a new caller fails here until the row and this list say what it does
function walkFiles(dir: string, ok: (name: string) => boolean, skip = /node_modules|\.git$|[\\/]archive$/): string[] {
  const out: string[] = [];
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const full = resolve(dir, e.name);
    if (e.isDirectory()) { if (!skip.test(full)) out.push(...walkFiles(full, ok, skip)); } else if (ok(e.name)) out.push(full);
  }
  return out;
}
const slash = (x: string) => x.split("\\").join("/");
// every line of a screen's source that writes the text of an address of research, steer or the gap/document research routes: the address itself, in any quoted piece
// (a constant, a template, one half of an address joined with +), unless that line is a plain GET or a comment. A line that holds `/workbench` and a piece "/research" is
// the second half of such an address.
function researchAddressLines(src: string): { line: number; text: string }[] {
  const full = /["'`][^"'`\n]*(?:\/workbench[^"'`\n]*(?:research|steer)|\/steer\b|\/research-now\b|\/gaps\/research|\/documents\/research)[^"'`\n]*["'`]/i;
  const piece = /["'`][^"'`\n]*\/research\b(?!\/start|\?)[^"'`\n]*["'`]/i;
  const out: { line: number; text: string }[] = [];
  src.split("\n").forEach((text, i) => {
    if (/^\s*(\/\/|\*|\/\*)/.test(text) || /"GET"/.test(text)) return;
    if (full.test(text) || (text.includes("/workbench") && piece.test(text))) out.push({ line: i + 1, text });
  });
  return out;
}
describe("every caller of research is accounted for (a new one fails until the Research row and the list say what happens to its text)", () => {
  it("the screens: every place a screen writes an address of research is in RESEARCH_SCREEN_CALLERS (the address text itself is found, wherever it stands)", () => {
    const src = resolve(APP, "src");
    const bad: string[] = [];
    for (const f of walkFiles(src, (n) => /\.(ts|tsx)$/.test(n) && !/\.test\./.test(n))) {
      const rel = slash(f.replace(src, "")).replace(/^\//, "");
      if (rel.startsWith("screens/settings/")) continue;
      for (const x of researchAddressLines(read(f))) if (!RESEARCH_SCREEN_CALLERS.some((c) => c.file === rel && x.text.includes(c.route))) bad.push(`${rel}:${x.line}: ${x.text.trim().slice(0, 110)}`);
    }
    expect(bad).toEqual([]);
    expect(RESEARCH_SCREEN_CALLERS.filter((c) => c.how === "checked" || c.how === "as-is").map((c) => c.how).sort()).toEqual(["as-is", "as-is", "as-is", "checked", "checked"]);
  });
  it("the screen scan is not blind: an address held in a constant, joined from pieces, or a call on another line is found (the tester's gap)", () => {
    const planted = [
      'const SEND_URL = "/workbench/research/notes";\nawait api("POST", SEND_URL, { text });',                   // a constant, the call on another line
      'await api("POST", "/workbench/ideas/" + enc(id) + "/research", { q });',                               // joined from pieces
      'const R = `/workbench/contract/sessions/${id}/steer`;',                                                 // a template
      'const go = (id) => post(`/workbench/documents/research`, { id });',
    ];
    for (const src of planted) expect(researchAddressLines(src).length, src).toBeGreaterThan(0);
    // reads and links are not calls that send text
    expect(researchAddressLines('await api("GET", "/workbench/research/options");\nnavigate("/research?run=" + id);\n<Link to="/research/start">Start research</Link>\n// "/workbench/research"')).toEqual([]);
  });
  it.skipIf(!have)("the code that holds the research service's address is exactly RESEARCH_SERVER_CALLERS", () => {
    const dirs = ["OB1/docker/workbench/src", "OB1/integrations", "OB1/recipes", "agent-org/agent-bridge/app", "frontend/owui/tools", "scripts"];
    const found: string[] = [];
    for (const d of dirs) {
      for (const f of walkFiles(resolve(ROOT, d), (n) => /\.(ts|py|js|mjs|ps1)$/.test(n) && !/test|\.e2e\./.test(n))) {
        if (/RESEARCH_URL|research_url|openbrain-research:8000/.test(read(f))) found.push(slash(f.replace(ROOT, "")).replace(/^\//, ""));
      }
    }
    expect(found.sort()).toEqual([...RESEARCH_SERVER_CALLERS].sort());
  });
});

describe.skipIf(!have)("the fake /auth/me is the server's", () => {
  const src = have ? read(AUTH) : "";
  // the object literal returned by me(): its keys, in order
  const body = src.slice(src.indexOf("function me("), src.indexOf("const noStore"));
  const keys = [...body.matchAll(/^\s{4}([a-z_]+):/gm)].map((m) => m[1]);
  it("answers exactly the fields me() answers", () => {
    expect(keys.length).toBeGreaterThan(8);
    expect(AUTH_ME_KEYS).toEqual(keys);
    expect(Object.keys(authMe("forward-auth", { sub: "s", name: "n", kind: "user" }))).toEqual(keys);
  });
  it("follows the same sign-in rules: signed_in only for a user under forward-auth; the logout address only under forward-auth; no subject for an anonymous request", () => {
    expect(body).toContain('signed_in: fa ? who.kind === "user" : true');
    expect(body).toContain("logout: fa ?");
    expect(body).toContain('subject_sub: who.kind === "anonymous" ? null : who.sub');
    const user = authMe("forward-auth", { sub: "s", name: "n", kind: "user", admin: true }, "/out");
    expect(user).toMatchObject({ signed_in: true, subject_sub: "s", admin: true, logout: "/out", impersonating: null });
    expect(authMe("forward-auth", { sub: "anonymous:", name: "", kind: "anonymous" }, "/out")).toMatchObject({ signed_in: false, subject_sub: null });
    expect(authMe("default", { sub: "operator", name: "Operator", kind: "default" }, "/out")).toMatchObject({ signed_in: true, logout: null, admin: false });
  });
  it("the modes the app understands are the modes the server can answer", () => {
    expect(src).toContain('mode: "forward-auth" | "header" | "default"');
  });
});
