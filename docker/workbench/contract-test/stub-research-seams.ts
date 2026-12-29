// The seams of the REAL research service for the disposable lab only (rw-imports-any-place, AP10): the model gateway, the search and the
// curator. It answers nothing else and reaches nothing but the lab database.
//   POST /v1/chat/completions   the steps of a run, answered from their system prompts. The synthesizer writes one cited line per source it
//                               was given, in that source's own words, and one line that cites them all; the report repeats the lines.
//   POST /v1/embeddings         one fixed vector
//   GET  /search                no result
//   POST /ingest/research-package   what the curator and the persist door do with a package, reduced to what matters here: every source in it
//                               becomes a shared source, and the report is filed as its owner's when the database's rule says so, else shared.
//   GET  /__log                 the packages, as they came
// Environment: DB_HOST, DB_PASSWORD (the lab database's superuser).
import { Pool } from "postgres";

const pool = new Pool({ hostname: Deno.env.get("DB_HOST") ?? "", port: 5432, database: "openbrain", user: "postgres", password: Deno.env.get("DB_PASSWORD") ?? "" }, 2, true);
async function sql<T>(text: string, args: unknown[]): Promise<T[]> {
  const c = await pool.connect();
  try { return (await c.queryObject<T>(text, args)).rows; } finally { c.release(); }
}
const VEC = new Array(1024).fill(0).map((_, i) => (i ? 0 : 1));
const packages: string[] = [];

function synthesis(user: string): string {
  const found = [...user.slice(user.indexOf("SOURCES:")).matchAll(/\[Source (\d+)\] ([^\n]*)\n([^\n]*)/g)];
  const lines = found.map((m) => `[SOURCED] It is reported that ${m[3].trim().split(/\s+/).slice(0, 12).join(" ")}. [Source ${m[1]}]`);
  if (found.length > 1) lines.push(`[SOURCED] Taken together, ${found.map((m) => m[2].split(" (")[0].slice(0, 60)).join(" and ")} agree. [Source ${found.map((m) => m[1]).join(", ")}]`);
  return lines.join("\n");
}

Deno.serve({ port: 8080 }, async (req) => {
  const u = new URL(req.url);
  if (u.pathname === "/__log") return Response.json(packages);
  if (u.pathname.endsWith("/observe/queue/estimate")) return Response.json({ max_concurrency: 2, capacity_declared: true });
  if (u.pathname === "/search") return Response.json({ results: [] });
  const raw = await req.text();
  // deno-lint-ignore no-explicit-any
  const body: any = (() => { try { return JSON.parse(raw); } catch { return {}; } })();
  if (u.pathname.endsWith("/ingest/research-package")) {
    if (!body.claim) return Response.json({ error: "claim required" }, { status: 400 }); // the curator's own rule
    packages.push(raw);
    const ids: string[] = [];
    for (const s of body.sources ?? []) {
      ids.push((await sql<{ id: string }>(`SELECT id::text AS id FROM public.find_or_create_source($1, $2, NULL, $3, 'web_article', $4, NULL, $5::vector, '{}'::jsonb)`,
        [s.url || null, s.content, s.title, s.domain ?? null, `[${VEC.join(",")}]`]))[0].id);
    }
    const content = (body.synthesis || "").trim() || body.claim;
    const priv = await sql(
      `INSERT INTO public.research_private_reports (research_key, owner_sub, idea_id, job_id, title, content, claim, research_query, metadata)
       SELECT $1, o.owner_sub, o.idea_id, $2::uuid, $3, $4, $5, $3, $6::jsonb FROM public.research_job_report_owner($2::uuid) o
       ON CONFLICT (research_key, (coalesce(owner_sub, '')), (coalesce(idea_id::text, ''))) DO UPDATE SET
         job_id = EXCLUDED.job_id, content = EXCLUDED.content, claim = EXCLUDED.claim, metadata = EXCLUDED.metadata, updated_at = now()
       RETURNING id`,
      [body.research_key, body.job_id ?? null, body.query, content, body.claim, JSON.stringify({ prose_synthesis: body.prose })]);
    let synthesisId: string | null = null;
    if (!priv.length) {
      synthesisId = (await sql<{ id: string }>(`INSERT INTO public.sources (title, content, content_type, research_key, metadata) VALUES ($1, $2, 'research_synthesis', $3, $4::jsonb) RETURNING id::text AS id`,
        [body.query, content, body.research_key, JSON.stringify({ prose_synthesis: body.prose })]))[0].id;
    }
    return Response.json({ thread_id: null, persist: { synthesis_id: synthesisId, report: priv.length ? "private" : "shared", sources_written: ids.length, source_ids: ids }, claims: null });
  }
  if (u.pathname.endsWith("/embeddings")) return Response.json({ data: [{ embedding: VEC }] });
  const sys = String(body?.messages?.[0]?.content ?? ""), user = String(body?.messages?.[1]?.content ?? "");
  let content = "{}";
  if (body?.max_tokens === 1) content = "ok";
  else if (sys.includes("INJECTION or CLEAN") || sys.includes("You screen fetched web content")) content = "CLEAN";
  else if (sys.includes("RELEVANT or IRRELEVANT") || sys.includes("You screen a fetched web page")) content = "RELEVANT";
  else if (sys.includes("ENTAILMENT JUDGE")) content = JSON.stringify({ verdict: "supports" });
  else if (sys.includes("research planner")) content = JSON.stringify({ needs: ["What do studies show?"] });
  else if (sys.includes("grounded synthesizer")) content = synthesis(user);
  else if (!body?.response_format) content = user.slice(user.indexOf("GROUNDED ANSWER:") + 16).trim() || "A short report.";
  return Response.json({ choices: [{ message: { content } }] });
});
