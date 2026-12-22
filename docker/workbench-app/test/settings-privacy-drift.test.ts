// rwr-set-account-privacy: the privacy stance says only what the code still does, and the lab's /auth/me is the server's.
//  1. every sentence of the stance (privacy-data.ts) lists its proof; each proof file must still hold its text (a line that loses its proof fails here);
//  2. the fake GET /auth/me (e2e/auth-me-fake.mjs) carries exactly the fields routes/auth.ts `me()` answers, with the same sign-in rules;
//  3. nothing in the stance names a model provider, a host or a port (the page is read by every signed-in person).
// Like the other drift tests it runs in the repo checkout (the server source is beside the app) and is skipped in the app image build (whose context holds only the app).
import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { CARDS, LOCKED, STANCE, type Proof } from "../src/screens/settings/privacy-data";
import { authMe, AUTH_ME_KEYS } from "../e2e/auth-me-fake.mjs";

const DOCKER = resolve(__dirname, "../..");
const ROOT = resolve(DOCKER, "../..");
const AUTH = resolve(DOCKER, "workbench/src/routes/auth.ts");
const have = existsSync(AUTH);
const at = (f: string) => (f.startsWith("root:") ? resolve(ROOT, f.slice(5)) : resolve(DOCKER, f));
const read = (f: string) => readFileSync(f, "utf8").replace(/\r\n/g, "\n");

const ALL: { what: string; proof: Proof[] }[] = [
  ...CARDS.map((c) => ({ what: "card " + c.id, proof: c.proof })),
  ...STANCE.map((r) => ({ what: "row " + r.where, proof: r.proof })),
  { what: "locked local", proof: LOCKED.local.proof }, { what: "locked question", proof: LOCKED.question.proof },
];

describe("the stance is only what the code does", () => {
  it("has five rows, three cards and every line lists at least one proof", () => {
    expect(STANCE.map((r) => r.where)).toEqual(["Chat", "Research", "Podcasts", "Embeddings and search", "Insights"]);
    expect(CARDS.map((c) => c.id)).toEqual(["private", "shared", "cloud"]);
    for (const a of ALL) expect(a.proof.length, a.what).toBeGreaterThan(0);
  });
  it.skipIf(!have)("every proof file still holds its text", () => {
    for (const a of ALL) for (const p of a.proof) {
      const f = at(p.file);
      expect(existsSync(f), `${a.what}: ${p.file} exists`).toBe(true);
      expect(read(f).includes(p.has), `${a.what}: ${p.file} holds ${JSON.stringify(p.has)}`).toBe(true);
    }
  });
  it("names no host, port, address or key in any sentence (the page is read by every signed-in person)", () => {
    const text = [...CARDS.map((c) => c.text), ...STANCE.flatMap((r) => [r.where, r.uses, r.priv]), LOCKED.local.help, LOCKED.question.help].join("\n");
    expect(text).not.toMatch(/https?:\/\/|:\d{2,5}\b|\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b|llama-cpp|llm-gateway|litellm|openrouter|searxng|mullvad|\.env|sk-[A-Za-z0-9]/i);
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
