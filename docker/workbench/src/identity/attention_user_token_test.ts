// deno test --allow-env --allow-read src/identity/attention_user_token_test.ts - rwr-attention-emitters R4: attention is the person's
// own and goes to no model, so openbrain-mcp's user-token GETs cannot read contract/attention; a service identity, and openbrain-mcp
// with or without a user token, gets the one refusal body on every attention route (GET included); the other contract reads that
// userTokenRoute admits still pass. (Written to fail on the V6 seam, where userTokenRoute admitted every GET contract/*.)
import { assert, assertEquals } from "jsr:@std/assert@1";
import { Hono } from "hono";
import { identityOf, identitySeam, seamDeps, userTokenRoute } from "../middleware/identity.ts";

const ISS = "https://auth.lab.invalid/application/o/open-webui/";
const AUD = "owui-client";
const WB = "internal-key-0123456789abcdef";
const MCPK = "mcp-svc-key-0123456789abcdef";
const OWUIK = "owui-svc-key-0123456789abcdef";
const OP = "ak-operator-1";
const b64 = (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
const enc = (o: unknown) => b64(new TextEncoder().encode(JSON.stringify(o)));
const kp = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
const pub = { ...(await crypto.subtle.exportKey("jwk", kp.publicKey)), kid: "k1", use: "sig", alg: "RS256" };
async function tok(sub: string) {
  const now = Math.floor(Date.now() / 1000);
  const si = `${enc({ alg: "RS256", kid: "k1" })}.${enc({ iss: ISS, aud: AUD, azp: AUD, sub, iat: now, exp: now + 300 })}`;
  return `${si}.${b64(await crypto.subtle.sign({ name: "RSASSA-PKCS1-v1_5" }, kp.privateKey, new TextEncoder().encode(si)))}`;
}
const ENV: Record<string, string> = {
  WORKBENCH_KEY: WB, WORKSPACE_DEFAULT_SUB: OP, WORKSPACE_SERVICE_KEYS: `mcp=${MCPK};owui=${OWUIK}`,
  MCP_OWUI_OIDC_ISSUER: ISS, MCP_OWUI_OIDC_AUDIENCE: AUD, MCP_OWUI_OIDC_JWKS: JSON.stringify({ keys: [pub] }),
};
function app() {
  const a = new Hono();
  a.use("*", identitySeam(seamDeps(null, (k) => ENV[k])));
  const who = async (c: Parameters<typeof identityOf>[0]) => { const w = await identityOf(c); return c.json({ sub: w.sub, kind: w.kind }); };
  const AT = "/workbench/contract/attention";
  a.get(AT, who);
  a.put(`${AT}/state`, who);
  a.post(`${AT}/events`, who);
  a.put(`${AT}/untracked`, who);
  a.delete(`${AT}/untracked`, who);
  a.post(`${AT}/history/clear`, who);
  a.get("/workbench/contract/ideas", who);
  a.get("/workbench/contract/sessions", who);
  a.post("/workbench/contract/diff-check", who);
  return a;
}
async function call(a: Hono, method: string, path: string, h: Record<string, string>) {
  const r = await a.request(path, { method, headers: { host: "workbench", ...h } });
  return { status: r.status, text: await r.text() };
}
const ROUTES: [string, string][] = [
  ["GET", "/workbench/contract/attention"], ["PUT", "/workbench/contract/attention/state"], ["POST", "/workbench/contract/attention/events"],
  ["PUT", "/workbench/contract/attention/untracked"], ["DELETE", "/workbench/contract/attention/untracked"], ["POST", "/workbench/contract/attention/history/clear"],
];

Deno.test("R4: a service identity, and openbrain-mcp with or without a user token, gets the one refusal body on every attention route", async () => {
  const a = app();
  const bodies = new Set<string>();
  const userTok = await tok("ak-user-b");
  for (const [m, p] of ROUTES) {
    for (const h of [{ "x-brain-key": OWUIK }, { "x-brain-key": MCPK }, { "x-brain-key": MCPK, "x-ob-user-token": userTok }] as Record<string, string>[]) {
      const r = await call(a, m, p, h);
      assertEquals(r.status, 403, `${m} ${p} ${JSON.stringify(Object.keys(h))}: ${r.text}`);
      assert(!r.text.includes("ak-user-b"));
      bodies.add(r.text);
    }
  }
  assertEquals([...bodies], [JSON.stringify({ error: "a service has no user front end; sign in as a user" })], "one refusal body");
});

Deno.test("R4: userTokenRoute no longer admits contract/attention (GET, with or without a query), and still admits other contract reads", async () => {
  for (const p of ["/workbench/contract/attention", "/workbench/contract/attention/state", "/workbench/contract/attention/untracked"]) {
    assertEquals(userTokenRoute("GET", p), false, p);
  }
  assertEquals(userTokenRoute("GET", "/workbench/contract/attention?x=1"), false);
  assertEquals(userTokenRoute("GET", "/workbench/contract/ideas"), true);
  assertEquals(userTokenRoute("GET", "/workbench/contract/sessions"), true);
  assertEquals(userTokenRoute("POST", "/workbench/contract/diff-check"), true);
  const a = app();
  const userTok = await tok("ak-user-b");
  for (const p of ["/workbench/contract/ideas", "/workbench/contract/sessions"]) {
    const r = await call(a, "GET", p, { "x-brain-key": MCPK, "x-ob-user-token": userTok });
    assertEquals(r.status, 200, `${p}: ${r.text}`);
    assertEquals(JSON.parse(r.text).sub, "ak-user-b");
  }
  assertEquals((await call(a, "POST", "/workbench/contract/diff-check", { "x-brain-key": MCPK, "x-ob-user-token": userTok })).status, 200);
});

Deno.test("R4: a signed-in person (the operator's own key) still reaches attention", async () => {
  const r = await call(app(), "GET", "/workbench/contract/attention", { "x-brain-key": WB });
  assertEquals(r.status, 200, r.text);
});
