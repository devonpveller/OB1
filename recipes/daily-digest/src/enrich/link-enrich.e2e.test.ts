// link-enrich.ts end-to-end against a stub gateway (mr-routine-outage).
//
// The REAL runner (link-enrich.ts --commit) as a subprocess, exactly as
// openbrain-podcast spawns it (same ROUTINE_* env), in real time, against:
// a stub LLM gateway (down = the exact 2026-10-13 502 body), a stub brain
// (one newsletter, body-only), a stub research engine speaking the
// mr-research-failfast interface (model_down signal). Egress is fail-closed:
// HTTP(S)_PROXY points at a dead port with NO_PROXY=loopback, so any request
// to a real host fails.
//
// Run: deno test --allow-all src/enrich/link-enrich.e2e.test.ts
import { assert, assertEquals, assertMatch } from "jsr:@std/assert@1";
import { brainStub, gatewayStub, guardNetwork, stubServer } from "../routine/testing.ts";
import { dirOf } from "../podcast/podcast-service.ts";

guardNetwork();
const RECIPE = dirOf(new URL("../../link-enrich.ts", import.meta.url).href);
const DATE = "2026-10-13";

interface Engine {
  url: string;
  submits: number[];
  /** rw-boundary-digest: every body the digest POSTed to the research service, by path. */
  bodies: Array<{ path: string; body: Record<string, unknown> }>;
  /** per submit: "done" | "model_down" */
  plan: string[];
  onSubmit?: (n: number) => void;
  close(): Promise<void>;
}

function researchStub(plan: string[]): Engine {
  const e = { submits: [] as number[], bodies: [], plan } as unknown as Engine;
  const jobs = new Map<string, string>();
  const s = stubServer(async (req, path) => {
    if (req.method === "POST" && path === "/research/derived/delivered") {
      const b = await req.json();
      e.bodies.push({ path, body: b });
      return Response.json({ delivered: (b.deliveries ?? []).length });
    }
    if (req.method === "POST" && path.startsWith("/research") && !path.startsWith("/research/jobs")) {
      const b = await req.json();
      e.bodies.push({ path, body: b });
      if (path !== "/research/derived") return new Response("the digest asks through the request boundary only", { status: 410 });
      const n = e.submits.length;
      e.submits.push(Date.now());
      const id = `00000000-0000-0000-0000-00000000000${n}`;
      jobs.set(id, e.plan[n] ?? "done");
      e.onSubmit?.(n);
      return Response.json({ job_id: id, status: "queued" }, { status: 202 });
    }
    const m = /^\/research\/jobs\/([^/]+)(\/cancel)?$/.exec(path);
    if (m && m[2]) return Response.json({ status: "cancelled" });
    if (m) {
      const kind = jobs.get(m[1]);
      if (kind === "model_down") {
        return Response.json({
          id: m[1],
          status: "error",
          error: "model_down: chat 502: upstream unreachable",
          progress: { code: "model_down", phase: "model_down" },
          model: { state: "down" },
        });
      }
      return Response.json({
        id: m[1],
        status: "done",
        result: {
          synthesis: "[SOURCED] Routing recovers after an outage [Source 1]\n[SOURCED] The brief waits for the model [Source 1]",
          reuse_claims: [],
        },
      });
    }
    return new Response("nf", { status: 404 });
  });
  return Object.assign(e, s);
}

// rw-boundary-digest: the newsletter carries one public article link (a body-only newsletter is never researched
// now), read from a Gmail STUB through the real GmailReader - seeded mail only, never a real mailbox.
const ARTICLE = "https://news.example.org/research/routing-after-an-outage";
function gmailStub() {
  const html = `<html><body><p>Routing notes for the week.</p><a href="${ARTICLE}?utm_source=letter">How routing recovers after an outage</a></body></html>`;
  const data = btoa(html).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return stubServer((_req, path) =>
    path.startsWith("/gmail/v1/users/me/messages/")
      ? Response.json({ payload: { mimeType: "text/html", body: { data } } })
      : new Response("nf", { status: 404 })
  );
}
async function oauthFiles(dir: string) {
  await Deno.writeTextFile(`${dir}/gmail-credentials.json`, JSON.stringify({ installed: { client_id: "lab", client_secret: "lab", redirect_uris: [] } }));
  await Deno.writeTextFile(`${dir}/gmail-token.json`, JSON.stringify({ access_token: "lab-token", refresh_token: "lab", token_type: "Bearer", expiry_date: Date.now() + 86_400_000 }));
}

async function runLinkEnrich(o: { gwUrl: string; brainUrl: string; researchUrl: string; gmailUrl: string; dir: string; waitUntil?: number; extraEnv?: Record<string, string> }) {
  const out = await new Deno.Command("deno", {
    args: ["run", "--unstable-net", "-A", "link-enrich.ts", "--commit"],
    cwd: RECIPE,
    env: {
      MCP_ACCESS_KEY: "test",
      INLET_CONNECTION: "gmail", // rw-inlet-stamp: the run's owner is the brain stub's record for this connection
      RESEARCH_DIGEST_KEY: "test-digest-key-000000", // round 2 (F2): the digest researches only with its own key
      BRAIN_REST_URL: o.brainUrl,
      RESEARCH_URL: o.researchUrl,
      CHAT_API_BASE: `${o.gwUrl}/v1`,
      CHAT_API_KEY: "sk-test",
      REPORTS_DIR: `${o.dir}/reports`,
      FETCH_PROXY_URL: "",
      GAP_DIVE_ENABLED: "0",
      GMAIL_READ_CREDENTIALS: `${o.dir}/gmail-credentials.json`,
      GMAIL_READ_TOKEN: `${o.dir}/gmail-token.json`,
      GMAIL_API_BASE: o.gmailUrl,
      ROUTINE_DATE: DATE,
      ROUTINE_STATE_DIR: `${o.dir}/reports/routine`,
      MODEL_WAIT_UNTIL_MS: String(o.waitUntil ?? Date.now() + 60_000),
      MODEL_GATE_INITIAL_MS: "200",
      MODEL_GATE_MAX_MS: "500",
      RESEARCH_POLL_MS: "100",
      RESEARCH_WAIT_MS: "20000",
      // fail closed: nothing may leave the machine
      HTTP_PROXY: "http://127.0.0.1:9",
      HTTPS_PROXY: "http://127.0.0.1:9",
      NO_PROXY: "127.0.0.1,localhost",
      ...(o.extraEnv ?? {}),
    },
    stdout: "piped",
    stderr: "piped",
  }).output();
  const td = new TextDecoder();
  return { code: out.code, log: td.decode(out.stdout) + td.decode(out.stderr) };
}

async function setup(gwMode: "up" | "down", plan: string[]) {
  const dir = await Deno.makeTempDir({ prefix: "link-enrich-e2e-" });
  const gw = gatewayStub(gwMode);
  const brain = brainStub();
  const engine = researchStub(plan);
  const gmail = gmailStub();
  await oauthFiles(dir);
  return {
    dir,
    gw,
    brain,
    engine,
    gmail,
    async close() {
      await Promise.all([gw.close(), brain.close(), engine.close(), gmail.close()]);
      await Deno.remove(dir, { recursive: true }).catch(() => {});
    },
  };
}

const readJson = async (p: string) => {
  try {
    return JSON.parse(await Deno.readTextFile(p));
  } catch {
    return null;
  }
};

Deno.test({
  name: "L1 model down at start: link-enrich WAITS (no model work, no research) and runs fully once it is back",
  sanitizeOps: false,
  sanitizeResources: false,
  async fn() {
    const t = await setup("down", ["done"]);
    let upAt = 0;
    const timer = setTimeout(() => {
      upAt = Date.now();
      t.gw.mode = "up";
    }, 3_000);
    try {
      const r = await runLinkEnrich({ gwUrl: t.gw.url, brainUrl: t.brain.url, researchUrl: t.engine.url, gmailUrl: t.gmail.url, dir: t.dir });
      assertEquals(r.code, 0, r.log.slice(-2000));
      assert(upAt > 0);
      assertMatch(r.log, /model DOWN \(chat 502 upstream unreachable\); waiting - no degraded run/);
      const early = t.gw.work().filter((w) => w.at < upAt);
      assertEquals(early.length, 0, "no model work while the model was down");
      assert(t.engine.submits.length === 1 && t.engine.submits[0] >= upAt, "research submitted only after the model came back");
      assert(t.gw.work().length > 0, "model work happened after it came back");
      const brief = await readJson(`${t.dir}/reports/podcast-brief-latest.json`);
      assertEquals(brief?.routineDate, DATE);
      assert(brief?.episode, "the episode was produced");
      assertEquals(brief.segments[0].items[0].emailOnly, false, "researched, not an email-only fallback");
      assertEquals((await readJson(`${t.dir}/reports/routine/${DATE}.podcast-result.json`))?.outcome, "produced");
      assertEquals(t.gw.healthGets(), 0, "never GET /health");
      // rw-boundary-digest: through the request boundary only - the article as a link (no query string is kept by the
      // service; the digest sends no content, no query, no thread), the email's ids on the private hand-back
      const sub = t.engine.bodies.filter((b) => b.path !== "/research/derived/delivered");
      assertEquals(sub.map((b) => b.path), ["/research/derived"]);
      const b = sub[0].body as { item: { links: string[]; fields: Record<string, string> }; purpose: string; deliver: Record<string, unknown>; run: Record<string, unknown> };
      assertEquals(Object.keys(b).sort(), ["deliver", "item", "purpose", "run"]);
      assertEquals([b.purpose, b.item.links.length, b.run.mode, b.run.gap_research], ["digest-article", 1, "article", "preliminary"]);
      assertEquals(b.deliver.gmail_id, "g1");
      assertEquals((t.engine.bodies.find((x) => x.path === "/research/derived/delivered")?.body as { deliveries: unknown[] })?.deliveries.length, 1);
    } finally {
      clearTimeout(timer);
      await t.close();
    }
  },
});

Deno.test({
  name: "L2 model down past the wait bound: exit 3, NO brief, result model-down, zero research submits (no degraded run)",
  sanitizeOps: false,
  sanitizeResources: false,
  async fn() {
    const t = await setup("down", ["done"]);
    try {
      const r = await runLinkEnrich({ gwUrl: t.gw.url, brainUrl: t.brain.url, researchUrl: t.engine.url, gmailUrl: t.gmail.url, dir: t.dir, waitUntil: Date.now() + 2_500 });
      assertEquals(r.code, 3, r.log.slice(-2000));
      assertMatch(r.log, /STOPPED: model down at stage "links"/);
      assertEquals(t.engine.submits.length, 0);
      assertEquals(t.gw.work().length, 0);
      assertEquals(await readJson(`${t.dir}/reports/podcast-brief-latest.json`), null);
      assertEquals((await readJson(`${t.dir}/reports/routine/${DATE}.podcast-result.json`))?.outcome, "model-down");
    } finally {
      await t.close();
    }
  },
});

Deno.test({
  name: "L3 the model goes down UNDER a research job (engine says model_down): link-enrich waits, resubmits, and the item is researched - not email-only",
  sanitizeOps: false,
  sanitizeResources: false,
  async fn() {
    const t = await setup("up", ["model_down", "done"]);
    let upAt = 0;
    t.engine.onSubmit = (n) => {
      if (n === 0) {
        t.gw.mode = "down";
        setTimeout(() => {
          upAt = Date.now();
          t.gw.mode = "up";
        }, 2_000);
      }
    };
    try {
      const r = await runLinkEnrich({ gwUrl: t.gw.url, brainUrl: t.brain.url, researchUrl: t.engine.url, gmailUrl: t.gmail.url, dir: t.dir });
      assertEquals(r.code, 0, r.log.slice(-2000));
      assertEquals(t.engine.submits.length, 2, "resubmitted once");
      assert(t.engine.submits[1] >= upAt && upAt > 0, "resubmitted only after the model was back");
      assertMatch(r.log, /the model went down under job/);
      const brief = await readJson(`${t.dir}/reports/podcast-brief-latest.json`);
      assertEquals(brief.segments[0].items[0].emailOnly, false);
      assertMatch(JSON.stringify(brief.segments[0].items[0].keyPoints), /Routing recovers/);
    } finally {
      await t.close();
    }
  },
});

Deno.test({
  name: "L4 (rw-boundary-digest round 2, F2): no RESEARCH_DIGEST_KEY - no research request at all (never the shared key), the brief still goes out",
  sanitizeOps: false,
  sanitizeResources: false,
  async fn() {
    const t = await setup("up", ["done"]);
    try {
      const r = await runLinkEnrich({ gwUrl: t.gw.url, brainUrl: t.brain.url, researchUrl: t.engine.url, gmailUrl: t.gmail.url, dir: t.dir, extraEnv: { RESEARCH_DIGEST_KEY: "" } });
      assertEquals(r.code, 0, r.log.slice(-2000));
      assertMatch(r.log, /RESEARCH_DIGEST_KEY is not set: NO research this run/);
      assertEquals(t.engine.bodies.length, 0, "nothing was sent to the research service");
      const brief = await readJson(`${t.dir}/reports/podcast-brief-latest.json`);
      assertEquals(brief.segments[0].items[0].emailOnly, true, "the article is email-only");
    } finally {
      await t.close();
    }
  },
});

// ── review 1, B1 (rw-link-lookup-repair): a failed link is sent again by the same night's gap dive ─────────────────
// The real link-enrich.ts and the REAL boundary (formDerivedRequest) behind a stub door whose resolver fails on its first
// lookup and answers on its second (or never answers). The mail's sentence about the failed link is read with the page
// that the dive then opened: it must not say that the link is not tried again, or that nothing was researched.
import { formDerivedRequest } from "../../../../integrations/research-service/boundary.ts";
import { LookupUnavailable } from "../../../../integrations/research-service/intake-fetch.ts";
import { HtmlRenderer } from "../renderers/html.ts";

async function diveNight(recovers: boolean) {
  const t = await setup("up", ["done"]);
  let lookups = 0, opened = 0;
  const asked: string[] = [];
  const door = stubServer(async (req, path) => {
    if (req.method === "POST" && path === "/research/derived") {
      const b = await req.json();
      const v = await formDerivedRequest({ kind: "gmail", ...b.item }, b.purpose, {
        propose: () => Promise.resolve([]), identity: () => Promise.resolve([]),
        resolve: () => { lookups++; return lookups === 1 || !recovers ? Promise.reject(new LookupUnavailable()) : Promise.resolve(["93.184.216.34"]); },
        fetchPublic: () => { opened++; return Promise.resolve({ title: "Community solar roofs cut winter bills", text: "Community solar roofs cut winter bills by 18 percent, a survey found." }); },
      } as never);
      asked.push(`${b.purpose}: ${v.ok ? "accepted" : (v as { refusal: string }).refusal}`);
      return v.ok
        ? Response.json({ job_id: "00000000-0000-0000-0000-000000000001", status: "queued" }, { status: 202 })
        : Response.json({ refused: (v as { refusal: string }).refusal, handback_id: null, lookups: v.record.lookups ?? 0 });
    }
    if (req.method === "POST") { await req.text(); return Response.json({ delivered: 1 }); }
    return Response.json({ id: "00000000-0000-0000-0000-000000000001", status: "done", result: { synthesis: "[SOURCED] Solar roofs cut bills by 18 percent [Source 1]\n[SOURCED] The survey covers one winter [Source 1]", reuse_claims: [] } });
  });
  t.gw.answer = (p: string) => p.includes('You triage "gap dives"') ? '[{"ref":0,"question":"How much do community solar roofs cut winter bills?"}]' : "VERDICT: KEEP\nok";
  try {
    const r = await runLinkEnrich({ gwUrl: t.gw.url, brainUrl: t.brain.url, researchUrl: door.url, gmailUrl: t.gmail.url, dir: t.dir, extraEnv: { GAP_DIVE_ENABLED: "1", GAP_DIVE_WAIT_MS: "15000" } });
    const e = JSON.parse(await Deno.readTextFile(`${t.dir}/reports/podcast-brief-latest.json`));
    const mail = new HtmlRenderer().render([{ kind: "podcast_brief", payload: e } as never], { generatedAt: "x" }).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    return { code: r.code, lookups, opened, asked, mail };
  } finally { await t.close(); await door.close(); }
}
const FORBIDDEN = /not tried again|tried again by|by themselves|by itself|no article was researched|nothing was researched/i;
Deno.test({
  name: "B1: the lookup fails for the article and works for the same night's gap dive: the page is opened and researched, and the mail claims nothing that is then untrue",
  sanitizeOps: false, sanitizeResources: false,
  async fn() {
    const n = await diveNight(true);
    assertEquals([n.code, n.lookups, n.opened], [0, 2, 1], "the dive's lookup worked and the page was opened");
    assertEquals(n.asked, ["digest-article: link_lookup_failed", "digest-gap: accepted"]);
    assert(n.mail.includes("1 of 1 article link could not be checked when the digest tried them (no name lookup service gave a usable answer). Open or add the ones you still want."), n.mail);
    assert(n.mail.includes("Solar roofs cut bills by 18 percent"), "the researched finding stands in the same mail");
    assert(!FORBIDDEN.test(n.mail), n.mail);
  },
});
Deno.test({
  name: "B1: the lookup stays down: the failed link is an email-only item whose sentence says only that it was not opened when the digest tried it",
  sanitizeOps: false, sanitizeResources: false,
  async fn() {
    const n = await diveNight(false);
    assertEquals([n.code, n.opened], [0, 0]);
    assertEquals(n.asked, ["digest-article: link_lookup_failed", "digest-gap: link_lookup_failed"]);
    assert(n.mail.includes("the article was not opened (its address could not be checked when the digest tried it)."), n.mail);
    assert(!FORBIDDEN.test(n.mail), n.mail);
  },
});
