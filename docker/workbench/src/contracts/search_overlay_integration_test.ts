// deno test src/contracts/search_overlay_integration_test.ts - rwr-search (the Ctrl+K overlay): the THREE reads the overlay makes, over a REAL
// database built from the real initdb chain, for TWO identities.
//   GET /workbench/contract/search              the shared search (documents' topics scope and the whole library): claims, sources, pages
//   GET /workbench/contract/own-thoughts/search the signed-in person's own thoughts ("library and my thoughts" scope)
//   GET /workbench/contract/documents           the person's own documents (the overlay's documents rows)
// Planted: A's thought (both planes), A's document listing, A's claim drawn from A's PRIVATE idea report (research_private_report_claims, private-only:
// no shared synthesis filed it), B's thought and document, and a SHARED claim that nobody owns. What must hold: A finds all of theirs; B searching the very
// same words gets EXACTLY the answer for no words at all (no row, no count, no hint) from each of the three reads; B still sees the shared claim (the
// filter does not over-hide); a non-owner admin, a service key and an anonymous caller get nothing of A's; B's counts (`count`, list lengths) never move
// with what A owns. Counts and pass/fail only are printed; a marker is never printed.
// SKIPPED unless OWN_DB_HOST is set. contract-test/run-search-overlay-tests.ps1 runs it on a DISPOSABLE internal network (the staged compose chain, ob_app_memory,
// ob_workbench, the workbench connecting as ob_workbench - the production shape), with three mutants that must each turn it red. Never point it at a live stack.
import { assert, assertEquals } from "jsr:@std/assert@1";
import { Pool } from "postgres";
import { Hono } from "hono";
import { identitySeam, seamDeps } from "../middleware/identity.ts";
import { ownThoughtsConfig } from "../identity/own_thoughts.ts";
import { privateViewConfig } from "../identity/private_view.ts";
import { poolDb } from "./db.ts";
import { newApp } from "./routes/http.ts";
import { registerAppendix } from "./routes/appendix.ts";
import { registerRefinery } from "./routes/refinery.ts";
import { registerOwnThoughts } from "./routes/own_thoughts.ts";

const HOST = Deno.env.get("OWN_DB_HOST");
const off = !HOST;
const mk = (user: string, password: string) => new Pool({ hostname: HOST!, port: 5432, database: "openbrain", user, password }, 2, true);

const SECRET = "lab-client-secret-0123456789abcdef0123456789abcdef";
const FA = {
  WORKSPACE_FORWARD_AUTH_ISSUER: "https://auth.example/application/o/research/",
  WORKSPACE_FORWARD_AUTH_CLIENT_ID: "research-proxy",
  WORKSPACE_FORWARD_AUTH_CLIENT_SECRET: SECRET,
  WORKBENCH_KEY: "internal-key-0123456789", WORKSPACE_DOOR_KEY: "door-key-0123456789",
  WORKSPACE_SERVICE_KEYS: "digest=service-key-0123456789",
};
const b64url = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const enc = (o: unknown) => b64url(new TextEncoder().encode(JSON.stringify(o)));
async function token(sub: string, groups: string[] = ["users"]) {
  const now = Math.floor(Date.now() / 1000);
  const data = `${enc({ alg: "HS256", typ: "JWT" })}.${enc({ iss: FA.WORKSPACE_FORWARD_AUTH_ISSUER, aud: "research-proxy", sub, exp: now + 300, iat: now, name: sub, email: `${sub}@example`, groups })}`;
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return `${data}.${b64url(new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(data))))}`;
}
const as = async (sub: string, groups?: string[]) => ({ "x-brain-key": FA.WORKSPACE_DOOR_KEY, "x-authentik-jwt": await token(sub, groups) });

const A = "user-a-sub", B = "user-b-sub";
const M = {
  aClaim: "SOVL-A-PRIVCLAIM-4be1c9", aThought: "SOVL-A-THOUGHT-93ac17", aDoc: "SOVL-A-DOC-0d2f4b", bThought: "SOVL-B-THOUGHT-51d0aa", bDoc: "SOVL-B-DOC-7e42c1",
  shared: "SOVL-SHARED-5be6c0",
};

type R = { status: number; text: string };
const J = (r: R) => JSON.parse(r.text);

Deno.test({
  name: "the Ctrl+K overlay's three reads over the real chain: A finds their own; B searching the same words gets the answer for no words; shared stays shared",
  ignore: off, sanitizeOps: false, sanitizeResources: false,
  fn: async () => {
    const su = mk("postgres", Deno.env.get("OWN_SU_PW") ?? "");
    const wb = mk("ob_workbench", Deno.env.get("OWN_WB_PW") ?? "");
    try {
      // ---- plant (superuser; 470's insert guard is switched off around the thoughts load only, as the other labs do)
      const s = await su.connect();
      try {
        await s.queryObject("BEGIN");
        await s.queryObject("ALTER TABLE public.thoughts DISABLE TRIGGER trg_inlet_stamp_thoughts");
        await s.queryObject("DELETE FROM public.thoughts WHERE content LIKE '%SOVL-%'");
        await s.queryObject("DELETE FROM public.user_document_listings WHERE path LIKE '%SOVL-%'");
        const th = (c: string, u: string | null, exp: "ops" | "personal") =>
          s.queryObject(`INSERT INTO public.thoughts (content, metadata, exposure, user_id) VALUES ($1, jsonb_build_object('exposure', $3::text), $3, $2)`, [c, u, exp]);
        await th(`A note: gardens ${M.aThought} compost`, A, "personal");
        await th(`B note: gardens ${M.bThought}`, B, "ops");
        await s.queryObject("ALTER TABLE public.thoughts ENABLE ALWAYS TRIGGER trg_inlet_stamp_thoughts");
        await s.queryObject(`INSERT INTO public.user_document_listings (path, title, owner_sub) VALUES ($1, $2, $3), ($4, $5, $6)`,
          [`documents/k-a/${M.aDoc}.md`, `A document ${M.aDoc}`, A, `documents/k-b/${M.bDoc}.md`, `B document ${M.bDoc}`, B]);
        // A's PRIVATE-report claim, and a shared claim nobody owns (slot 390/570's link model, as prc-scope-plant.sql plants it)
        await s.queryObject(`DO $$
          DECLARE th UUID; src UUID; rep UUID; cl UUID; cs UUID;
          BEGIN
            -- a re-run plants afresh: the earlier run's claims (a claim whose marker is deleted would turn SHARED), their edges, source and thread go first
            DELETE FROM public.research_private_report_claims WHERE report_id IN (SELECT id FROM public.research_private_reports WHERE research_key = 'rk-sovl-a');
            DELETE FROM public.research_private_report_claims WHERE claim_id IN (SELECT id FROM public.claims WHERE text LIKE '%SOVL-%');
            DELETE FROM public.research_private_reports WHERE research_key = 'rk-sovl-a';
            DELETE FROM public.claim_sources WHERE claim_id IN (SELECT id FROM public.claims WHERE text LIKE '%SOVL-%');
            DELETE FROM public.claims WHERE text LIKE '%SOVL-%';
            DELETE FROM public.sources WHERE title = 'SOVL shared source';
            DELETE FROM public.threads WHERE name = 'SOVL thread';
            INSERT INTO public.threads (name, description, status) VALUES ('SOVL thread', 'a shared thread', 'active') RETURNING id INTO th;
            INSERT INTO public.sources (title, content, content_type, url) VALUES ('SOVL shared source', 'shared page text', 'web_article', 'https://example.org/sovl/' || gen_random_uuid()) RETURNING id INTO src;
            INSERT INTO public.research_private_reports (research_key, owner_sub, title, content) VALUES ('rk-sovl-a', '${A}', 'a private report', 'the private report body') RETURNING id INTO rep;
            SELECT f.id INTO cl FROM public.find_or_create_claim('The ${M.aClaim} result held across twelve trials.', th, NULL) f;
            PERFORM public.link_claim_to_source(cl, src, 'states', 1.0);
            INSERT INTO public.research_private_report_claims (report_id, claim_id) VALUES (rep, cl);
            SELECT f.id INTO cs FROM public.find_or_create_claim('The ${M.shared} result is a shared finding.', th, NULL) f;
            PERFORM public.link_claim_to_source(cs, src, 'states', 1.0);
          END $$`);
        await s.queryObject("COMMIT");
      } finally {
        s.release();
      }

      // ---- the three real routes over the real seam, the workbench connecting as ob_workbench
      const build = (env: Record<string, string>) => {
        const a = new Hono();
        a.use("/workbench/*", identitySeam(seamDeps(null, (k) => env[k])));
        const contract = newApp();
        const deps = { db: poolDb(wb), ownThoughtsCfg: ownThoughtsConfig((k) => env[k]), privateView: privateViewConfig((k) => env[k]) } as never;
        registerAppendix(contract, deps);
        registerRefinery(contract, deps);
        registerOwnThoughts(contract, deps);
        a.route("/", contract);
        return async (path: string, h: Record<string, string>): Promise<R> => {
          const r = await a.request(`http://h/workbench/contract${path}`, { headers: h });
          return { status: r.status, text: await r.text() };
        };
      };
      const get = build(FA);
      const lib = (q: string, h: Record<string, string>) => get(`/search?q=${encodeURIComponent(q)}&limit=50`, h);
      const mine = (q: string, h: Record<string, string>) => get(`/own-thoughts/search?q=${encodeURIComponent(q)}&limit=50`, h);
      const docs = (h: Record<string, string>) => get(`/documents?limit=500`, h);
      const ids = (r: R) => (J(r).results as { id: string; kind: string; title: string }[]).map((x) => `${x.kind}`);
      const nothing = (r: R) => ({ ...J(r), query: "" }); // the caller's own query comes back to them

      // A finds their own: the private-report claim (they are its owner), their thought, their document
      const aLib = await lib(M.aClaim, await as(A));
      assertEquals(aLib.status, 200, "A can search");
      assertEquals(J(aLib).count, 1, "A finds their own private-report claim");
      assert(ids(aLib).join() === "claim", "A's answer is that one claim");
      const aTh = await mine(M.aThought, await as(A));
      assertEquals(aTh.status, 200);
      assertEquals(J(aTh).results.length, 1);
      assertEquals(J(aTh).results[0].marker, "private to you");
      const aDocs = await docs(await as(A));
      assert(aDocs.text.includes(M.aDoc), "A's document listing holds their document");

      // B, the very same words, in every one of the three reads: exactly the answer for no words at all
      const zzz = "zzz-nothing-zzz";
      const bNothingLib = nothing(await lib(zzz, await as(B)));
      const bNothingTh = nothing(await mine(zzz, await as(B)));
      for (const m of [M.aClaim, "twelve trials", "result held"]) {
        const r = await lib(m, await as(B));
        assertEquals(r.status, 200);
        // compared as text and reported as a sentence only: a failed deep-equal would print the planted words
        assert(JSON.stringify(nothing(r)) === JSON.stringify(bNothingLib), `B asking the shared search for A's private-report words answers as for nothing (${m.length} chars)`);
        const body = JSON.stringify(nothing(r)); // the caller's own query is echoed back to them: leave that out
        assert(!body.includes(M.aClaim) && !body.includes("twelve trials") && !body.includes("result held"), "no word of A's private claim in B's answer");
        assertEquals(J(r).count, 0, "no count that says something exists");
      }
      for (const m of [M.aThought, "compost", "A note"]) {
        const r = await mine(m, await as(B));
        assertEquals(r.status, 200);
        assert(JSON.stringify(nothing(r)) === JSON.stringify(bNothingTh), "B asking own-thoughts for A's words answers as for nothing");
        const body = JSON.stringify(nothing(r));
        assert(!body.includes(M.aThought) && !body.includes("compost") && !body.includes("A note"), "no word of A's thought in B's answer");
      }
      const bDocs = await docs(await as(B));
      assert(!bDocs.text.includes(M.aDoc) && !bDocs.text.includes("k-a"), "B's document listing has none of A's");
      assertEquals(J(bDocs).documents.length, 1, "and B's count is B's own one document");
      assertEquals(J(aDocs).documents.length, 1, "A's is A's own one document: neither count moves with the other's");
      // B's own are B's
      assertEquals(J(await mine(M.bThought, await as(B))).results.length, 1);
      assert((await docs(await as(B))).text.includes(M.bDoc));

      // the shared claim is shared: both find it, the same
      const sa = await lib(M.shared, await as(A)), sb = await lib(M.shared, await as(B));
      assertEquals(J(sa).count, 1);
      assertEquals(J(sb).count, 1, "the filter does not over-hide a shared claim");
      assertEquals(ids(sa), ids(sb));

      // a non-owner admin, a service key and an anonymous caller: nothing of A's private claim or thought
      const adm = await lib(M.aClaim, await as("root-admin", ["users", "admins"]));
      assertEquals(J(adm).count, 0, "an admin who is not the owner does not get A's private claim");
      const svc = await lib(M.aClaim, { "x-brain-key": "service-key-0123456789" });
      assert(!JSON.stringify(nothing(svc)).includes(M.aClaim), "a service key does not get A's private claim");
      assertEquals((await mine(M.aThought, { "x-brain-key": "service-key-0123456789" })).status, 403);
      assert([401, 403].includes((await lib(M.aClaim, { "x-brain-key": FA.WORKSPACE_DOOR_KEY })).status));
      assert(!(await docs({ "x-brain-key": "service-key-0123456789" })).text.includes(M.aDoc), "a service key lists nobody's documents");

      // a forged subject in the query changes nothing
      const forged = await get(`/own-thoughts/search?q=${encodeURIComponent(M.aThought)}&sub=${A}&user_id=${A}&owner=${A}`, await as(B));
      assertEquals(J(forged).results.length, 0);
      const forgedDocs = await get(`/documents?limit=500&owner_sub=${A}&sub=${A}`, await as(B));
      assert(!forgedDocs.text.includes(M.aDoc));
    } finally {
      await su.end();
      await wb.end();
    }
  },
});
