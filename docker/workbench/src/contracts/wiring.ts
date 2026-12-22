// Production wiring for the contract: the workbench's own pool, the registry reader, the
// pre-ingestion scorer (P3a: the research service's D15 model over HTTP when RESEARCH_SCORER_URL
// is set; unavailable - every debunked/credibility reopen refused - when it is not), the local
// embedder and the chunker.
import { pool } from "../db/pool.ts";
import { embed, privateEmbedder } from "../util/embed.ts";
import { privateViewConfig } from "../identity/private_view.ts";
import { chunkText } from "../util/chunk.ts";
import { gateClient } from "../fetch-gate/client.ts";
import { limitsFromEnv } from "./logic/suggestions.ts";
import { poolDb } from "./db.ts";
import { RegistryReader } from "./registry.ts";
import { httpScorer, unavailableScorer } from "./logic/reopen.ts";
import { podcastSampler } from "./logic/sample.ts";
import type { ContractDeps } from "./routes/http.ts";

export function contractDeps(): ContractDeps {
  const db = poolDb(pool);
  const scorerUrl = Deno.env.get("RESEARCH_SCORER_URL") ?? "";
  const scorerKey = Deno.env.get("RESEARCH_SCORER_KEY") ?? "";
  return {
    db,
    topicsDb: (signal) => poolDb(pool, signal), // rw-topics-pool-bound: the topics list's load drops its connection when abandoned
    registry: new RegistryReader(db),
    scorer: scorerUrl && scorerKey ? httpScorer(scorerUrl, scorerKey) : unavailableScorer,
    embed,
    chunk: chunkText,
    // Where named mounts live inside this container (compose binds e.g. the podcast archive
    // at <root>/podcast-archive). A ROOT, not a destination: the destination is a setting.
    mountsRoot: Deno.env.get("CONTRACT_MOUNTS_ROOT") || "/mounts",
    streamPollMs: parseInt(Deno.env.get("CONTRACT_STREAM_POLL_MS") || "1000", 10),
    log: (m) => console.log(`[contract] ${m}`),
    // P7a: blank as shipped = a render request stays queued (nothing is rendered)
    podcastRenderUrl: (Deno.env.get("PODCAST_RENDER_URL") ?? "").trim(),
    podcastRenderKey: (Deno.env.get("WORKBENCH_KEY") || Deno.env.get("MCP_ACCESS_KEY") || "").trim(),
    // rwr-voices: the voice sample is asked of openbrain-podcast (same address as the render hand-off, same key); blank = off
    sampleVoice: podcastSampler({
      renderUrl: (Deno.env.get("PODCAST_RENDER_URL") ?? "").trim(),
      key: (Deno.env.get("WORKBENCH_KEY") || Deno.env.get("MCP_ACCESS_KEY") || "").trim(),
    }) ?? undefined,
    // rw-owner-private-view: the private views (identity mode; the private search's own embedding key)
    privateEmbed: privateEmbedder(),
    // rwr-cleanup-scan: the cleanup scan checks a link through the search gate only (an unconfigured client sends nothing)
    gateFetch: gateClient(),
    scanLimits: limitsFromEnv((k) => Deno.env.get(k), (l) => console.warn(l)),
    privateView: privateViewConfig(),
  };
}
