/**
 * Open Brain MCP Server - Kubernetes Self-Hosted Version
 *
 * This is a modified version of the OB1 server that connects directly to
 * PostgreSQL + pgvector instead of Supabase. All MCP tools and the Hono
 * HTTP layer are preserved; only the data access layer is changed.
 *
 * Environment variables:
 *   DB_HOST, DB_PORT, DB_NAME, DB_USER, DB_PASSWORD - PostgreSQL connection
 *   EMBEDDING_API_BASE - Base URL for OpenAI-compatible embedding API
 *   EMBEDDING_API_KEY - API key for the embedding service
 *   EMBEDDING_MODEL - Model name for embeddings (default: text-embedding-3-small)
 *   CHAT_API_BASE - Base URL for OpenAI-compatible chat API (defaults to EMBEDDING_API_BASE)
 *   CHAT_API_KEY - API key for chat service (defaults to EMBEDDING_API_KEY)
 *   CHAT_MODEL - Model name for metadata extraction (default: gpt-4o-mini)
 *   MCP_ACCESS_KEY - Authentication key for MCP endpoint (the FULL lane)
 *   MCP_PERSONAL_ACCESS_KEY - Optional key for the PERSONAL lane (Open WebUI via
 *     openbrain-mcpo): every tool EXCEPT agent_memory_*. See mcp-lanes.ts. NO identity since
 *     rw-mcp-identity (mcpo cannot carry a user): shared rows only, every write refused.
 *   MCP_OWUI_ACCESS_KEY, MCP_OWUI_OIDC_ISSUER, MCP_OWUI_OIDC_AUDIENCE, MCP_OWUI_OIDC_JWKS -
 *     the OWUI lane (rw-mcp-identity): Open WebUI's native MCP connection, acting as the
 *     signed-in user (their Authentik access token). All four or none. See mcp-identity.ts.
 *   WORKSPACE_DEFAULT_SUB - the operator's subject: the full lane acts as it.
 *   OPEN_BRAIN_CITATION_BASE_URL - Optional base URL for search/fetch citation links
 */

import { parseFiledJobId, PersonalReportUnruled, recordFiledEvent, reportIsPrivate } from "./research-filed.ts";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPTransport } from "@hono/mcp";
import { Hono } from "hono";
import { z } from "zod";
import { Pool } from "postgres";
import { registerAgentMemory } from "./agent-memory.ts";
import { registerContractTools } from "./contract-tools.ts";
import { SUGGESTION_LIST_SQL } from "./suggestion-list.ts";
import { personalLaneRefusal } from "./mcp-lanes.ts";
import { contractHeaders } from "./contract-tools.ts";
import { callerStore, loadIdentityConfig, NO_IDENTITY_WRITE, resolveCaller, type Caller } from "./mcp-identity.ts";
import { accessKeyFromQuery } from "./access-key-query.ts";
import { captureIdea, promoteIdea, researchIdea, updateIdea } from "./idea-tools.ts";
import { thoughtOwnerSql, thoughtReader, thoughtWriter } from "./thought-owner.ts";
import {
  buildEgress,
  dedupShareScope,
  detectInjection,
  guardedFetch,
  SCOPED_FIND_SQL,
  SCOPED_INSERT_SQL,
} from "./ingest-egress.ts";

// --- Configuration ---

const DB_HOST = Deno.env.get("DB_HOST") || "127.0.0.1";
const DB_PORT = parseInt(Deno.env.get("DB_PORT") || "5432", 10);
const DB_NAME = Deno.env.get("DB_NAME") || "openbrain";
const DB_USER = Deno.env.get("DB_USER") || "postgres";
const DB_PASSWORD = Deno.env.get("DB_PASSWORD")!;

const EMBEDDING_API_BASE = Deno.env.get("EMBEDDING_API_BASE") || "https://openrouter.ai/api/v1";
const EMBEDDING_API_KEY = Deno.env.get("EMBEDDING_API_KEY") || Deno.env.get("OPENROUTER_API_KEY") || "";
const EMBEDDING_MODEL = Deno.env.get("EMBEDDING_MODEL") || "openai/text-embedding-3-small";

const CHAT_API_BASE = Deno.env.get("CHAT_API_BASE") || EMBEDDING_API_BASE;
const CHAT_API_KEY = Deno.env.get("CHAT_API_KEY") || EMBEDDING_API_KEY;
const CHAT_MODEL = Deno.env.get("CHAT_MODEL") || "openai/gpt-4o-mini";

const MCP_ACCESS_KEY = Deno.env.get("MCP_ACCESS_KEY")!;

// THE PERSONAL LANE (PLAN §1.1; amp-owui-deny, operator D1 2026-10-06). Held by Open WebUI's
// openbrain-mcpo instead of MCP_ACCESS_KEY. Same tools, minus agent memory - see mcp-lanes.ts.
// Unset = no personal lane: only MCP_ACCESS_KEY authenticates, exactly as before.
// rw-mcp-identity: the three lanes and who each acts for (mcp-identity.ts). Read once; a half-configured OWUI lane, a
// reused key or an unusable WORKSPACE_DEFAULT_SUB stops the server here instead of serving the wrong subject.
const IDENTITY = loadIdentityConfig((k) => Deno.env.get(k));
for (const w of IDENTITY.warnings) console.error(`[open-brain] ${w}`);
console.error(`[open-brain] lanes: full (the operator${IDENTITY.operatorSub ? "" : ": NOT SET, no identity"}), personal ${IDENTITY.personalKey ? "on (no identity)" : "off"}, owui ${IDENTITY.oidc ? `on (${IDENTITY.oidc.keys.length} signing key(s))` : "off"}`);

// THE PLANE THIS SERVER'S CORPUS WRITES LAND ON (PLAN §1.1; DFU C.9 H3, operator
// 2026-08-31). `thoughts.exposure` is a NOT NULL column with NO DEFAULT, so every INSERT in
// this file must state it - which is the write contract H3 exists to create. This door
// writes the GENERAL CORPUS, and the general corpus is ops-plane content: that was decided
// and executed by 190-init-agent-memory-corpus-failclosed.sql, which stamped all ~13,000
// pre-boundary rows `ops` so they stayed readable. Stamping the same value here keeps new
// rows on the same plane as the corpus they join.
//
// IT IS A DOOR CONSTANT, NOT A FALLBACK. §1.1 puts lane stamping at doors, not in writers,
// precisely because a writer is the party that cannot be trusted to report its own plane.
// The agent-memory lane has its own door value and its own demotion rule (stampExposure);
// this is the corpus lane's. Changing this one line moves every future capture_thought row, and nothing
// else (rw-p8a4-ideas: capture_idea / update_idea write no corpus thought - ideas are completely user isolated).
const CORPUS_EXPOSURE = "ops";

// BigInt JSON safety: the postgres driver returns int8 columns (e.g. thoughts.id)
// as BigInt, which JSON.stringify cannot serialize ("Do not know how to serialize
// a BigInt") — this previously broke the `search`/`fetch` tools. All numbers in
// this brain are far below 2^53, so render any BigInt that reaches JSON as a Number.
// Tools that need a stable string id (the ChatGPT search/fetch contract) still
// wrap their id in String(...) explicitly below.
(BigInt.prototype as unknown as { toJSON: () => number }).toJSON = function () {
  return Number(this as unknown as bigint);
};

// --- PostgreSQL Connection Pool (self-reconnecting) ---
//
// deno-postgres v0.19.3 does NOT recycle a pooled connection whose socket died
// (e.g. after openbrain-db restarts: recovery scripts, gpu-reset, Docker Desktop
// restart, watchtower). It hands the dead connection straight back, so every
// subsequent query throws `BrokenPipe (os error 32)` until the PROCESS is
// restarted — the failure that surfaces to Open WebUI tools as HTTP 500.
// See memory: openbrain-mcp-stale-db-connection.
//
// ResilientPool keeps the exact `pool.connect()` / `client.release()` contract
// (so no call site changes) but: (a) builds the underlying Pool LAZILY so a
// down DB never throws at construction; (b) liveness-probes each checkout with a
// cheap `SELECT 1` and, on a connection-class failure, (c) rebuilds the Pool
// once (single-flight) and retries — so a dropped DB self-heals without an
// operator `docker restart`.
const DB_CONFIG = {
  hostname: DB_HOST,
  port: DB_PORT,
  database: DB_NAME,
  user: DB_USER,
  password: DB_PASSWORD,
};
const POOL_SIZE = 20;
type PgClient = Awaited<ReturnType<Pool["connect"]>>;

function isConnError(e: unknown): boolean {
  const m = (e instanceof Error ? `${e.name}: ${e.message}` : String(e)).toLowerCase();
  // deno-postgres raises every connection-level failure as `ConnectionError`
  // (name match = future-proof); the message list is a backstop for raw
  // Deno/OS socket errors that surface before the driver wraps them.
  return /connectionerror|broken pipe|os error 32|connection reset|connection refused|connection closed|connection terminated|session was terminated|terminated unexpectedly|econnreset|bad resource id|unexpected eof|not connected/.test(m);
}

class ResilientPool {
  #pool = new Pool(DB_CONFIG, POOL_SIZE, true); // lazy: connect on first use
  #rebuilding: Promise<void> | null = null;

  async connect(): Promise<PgClient> {
    let lastErr: unknown;
    for (let attempt = 0; attempt < 3; attempt++) {
      let client: PgClient | undefined;
      try {
        client = await this.#pool.connect();
        await client.queryArray("SELECT 1"); // probe: rejects a dead socket here
        return client;
      } catch (e) {
        lastErr = e;
        try { client?.release(); } catch { /* already broken */ }
        if (!isConnError(e)) throw e; // a real query/SQL error — surface it
        await this.#rebuild(); // dead socket(s) in the pool — get fresh ones
        // Brief backoff: Postgres refuses connections for a sub-second window
        // right after a restart (even once pg_isready reports ready), so a tight
        // retry would burn all attempts in that gap. Riding it out lets the
        // in-flight request recover instead of returning one transient 500.
        await new Promise((r) => setTimeout(r, 200 * (attempt + 1)));
      }
    }
    throw lastErr;
  }

  // Swap in a fresh Pool synchronously (so concurrent connect()s immediately use
  // it) and drain the old one in the background. Single-flight: concurrent
  // failures share one rebuild instead of spawning a pool per caller.
  #rebuild(): Promise<void> {
    if (!this.#rebuilding) {
      const old = this.#pool;
      this.#pool = new Pool(DB_CONFIG, POOL_SIZE, true);
      this.#rebuilding = (async () => { try { await old.end(); } catch { /* dead */ } })()
        .finally(() => { this.#rebuilding = null; });
    }
    return this.#rebuilding;
  }

  end(): Promise<void> { return this.#pool.end(); }
}

const pool = new ResilientPool();

type ThoughtMatch = {
  id: string;
  content: string;
  metadata: Record<string, unknown>;
  similarity: number;
  created_at: string;
};

type ThoughtRecord = {
  id: string;
  content: string;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at?: string | null;
};

const CITATION_BASE_URL =
  Deno.env.get("OPEN_BRAIN_CITATION_BASE_URL") || "https://openbrain.local/thoughts";

function thoughtTitle(content: string, createdAt?: string): string {
  const firstLine = content.replace(/\s+/g, " ").trim().slice(0, 80);
  const datePrefix = createdAt ? new Date(createdAt).toLocaleDateString() : "Open Brain";
  return firstLine ? `${datePrefix} - ${firstLine}` : `${datePrefix} thought`;
}

function thoughtUrl(id: string): string {
  return `${CITATION_BASE_URL.replace(/\/$/, "")}/${id}`;
}

// --- Embedding & Metadata Extraction ---

// The embedding model has a fixed physical batch (512 tokens for the local
// bge-m3 on llama-cpp-embed); a single input above it is hard-rejected. We embed
// only a bounded prefix of the text. This loses NO retrievable information: the
// full document is stored in source.content, and the chunk-worker embeds every
// 1200-char chunk separately, so deep retrieval (match_source_chunks) covers the
// whole document — only this coarse source-level summary vector is prefix-bounded.
// The budget is halved and retried on a "too large" error so dense/CJK text that
// tokenizes past the limit at MAX_EMBED_CHARS still succeeds with a smaller prefix.
const MAX_EMBED_CHARS = Number(Deno.env.get("MAX_EMBED_CHARS") || "1500");

async function getEmbedding(text: string): Promise<number[]> {
  let budget = Math.min(text.length, MAX_EMBED_CHARS);
  for (let attempt = 0; attempt < 6; attempt++) {
    const r = await fetch(`${EMBEDDING_API_BASE}/embeddings`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${EMBEDDING_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: EMBEDDING_MODEL,
        input: text.slice(0, budget),
      }),
    });
    if (r.ok) {
      const d = await r.json();
      return d.data[0].embedding;
    }
    const msg = await r.text().catch(() => "");
    if (
      (r.status === 500 || r.status === 413) &&
      /too large|batch size|context|n_tokens|exceed/i.test(msg) &&
      budget > 200
    ) {
      budget = Math.floor(budget / 2); // shrink and retry under the batch limit
      continue;
    }
    throw new Error(`Embedding API failed: ${r.status} ${msg}`);
  }
  throw new Error(
    "Embedding API failed: input could not be reduced under the embedding batch limit",
  );
}

async function extractMetadata(text: string): Promise<Record<string, unknown>> {
  const r = await fetch(`${CHAT_API_BASE}/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${CHAT_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: CHAT_MODEL,
      response_format: { type: "json_object" },
      messages: [
        {
          role: "system",
          content: `Extract metadata from the user's captured thought. Return JSON with:
- "people": array of people mentioned (empty if none)
- "action_items": array of implied to-dos (empty if none)
- "dates_mentioned": array of dates YYYY-MM-DD (empty if none)
- "topics": array of 1-3 short topic tags (always at least one)
- "type": one of "observation", "task", "idea", "reference", "person_note"
Only extract what's explicitly there.`,
        },
        { role: "user", content: text },
      ],
    }),
  });
  const d = await r.json();
  try {
    return JSON.parse(d.choices[0].message.content);
  } catch {
    return { topics: ["uncategorized"], type: "observation" };
  }
}

// --- MCP Server Setup ---

// rw-mcp-identity: ONE McpServer PER REQUEST, built from the recorded registrations below. A shared server that is
// connect()ed to each request's transport keeps only the LAST transport, so a response could be sent to another
// request's connection; with per-user subjects that would hand one user's rows to another. Each request now gets its own
// server (and transport), built for its lane.
type Registration = { args: unknown[]; fullOnly: boolean };
const REGISTRY: Registration[] = [];
// typed as McpServer's own registerTool, so every handler below keeps its inferred argument types
const server = {
  registerTool: ((...args: unknown[]) => { REGISTRY.push({ args, fullOnly: false }); return undefined as never; }) as McpServer["registerTool"],
};
function buildServer(lane: "full" | "personal" | "owui"): McpServer {
  const s = new McpServer({ name: "open-brain", version: "1.0.0" });
  const reg = s.registerTool.bind(s) as unknown as (...a: unknown[]) => unknown;
  for (const r of REGISTRY) if (lane === "full" || !r.fullOnly) registerCappedOn(reg as never, r.args);
  return s;
}

// The personal lane's server. It receives every tool registered through server.registerTool
// below (the wrapper registers on both) EXCEPT the agent-memory tools, which are registered
// on `server` alone (see registerAgentMemory near the end). Absent, not disabled: a tool that
// was never registered cannot be listed or dispatched, whatever the request says.

// --- Tool result size caps (adjustable via env) -----------------------------
// Large tool payloads (research dumps from list_threads / search_claims /
// search_thoughts, etc.) accumulate across a multi-tool turn and can exceed the
// model's context lane — llama.cpp then rejects the follow-up with HTTP 400
// "exceeds context size" and the model stops mid-turn (tools respond, no answer).
// So EVERY tool response is capped to a character budget (~4 chars/token). On
// truncation the model is told to narrow its request and call again, so a topic
// is gathered across several focused calls instead of one giant dump.
//   OB_TOOL_RESULT_MAX_CHARS          global cap (default 12000 ~= 3k tokens)
//   OB_TOOL_RESULT_MAX_CHARS_<TOOL>   per-tool override, e.g. _LIST_THREADS, _FETCH
// A value of 0 disables the cap (globally or for that one tool).
const TOOL_RESULT_MAX_CHARS = parseInt(Deno.env.get("OB_TOOL_RESULT_MAX_CHARS") || "12000", 10);

function toolCap(tool: string): number {
  const v = Deno.env.get(`OB_TOOL_RESULT_MAX_CHARS_${tool.toUpperCase()}`);
  const n = v !== undefined && v !== "" ? parseInt(v, 10) : NaN;
  if (Number.isFinite(n)) return n; // includes 0 = disabled for this tool
  return Number.isFinite(TOOL_RESULT_MAX_CHARS) ? TOOL_RESULT_MAX_CHARS : 0;
}

function capNotice(tool: string, shown: number | null, total: number | null): string {
  const scope = total != null ? ` (showing ${shown} of ${total})` : "";
  return `[Open Brain: '${tool}' result truncated to fit the model context${scope}. ` +
    `To see more, call again with a NARROWER request — add a filter (metadata_filter / ` +
    `type / topic / person / thread_id / status), lower 'limit', or use a more specific ` +
    `query — and gather a topic across several focused calls rather than one broad dump. ` +
    `(cap = OB_TOOL_RESULT_MAX_CHARS.)]`;
}

// Cap one text payload. Keeps JSON valid (trims array items or the dominant
// string field); truncates plain text on a paragraph boundary. Adds a notice.
function capResultText(tool: string, text: string): string {
  const cap = toolCap(tool);
  if (!cap || cap <= 0 || text.length <= cap) return text;

  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { parsed = undefined; }
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    const obj = parsed as Record<string, unknown>;
    // (a) top-level array field (results/threads/sources/…): drop trailing items.
    const arrKey = Object.keys(obj).find((k) => Array.isArray(obj[k]));
    if (arrKey) {
      const arr = obj[arrKey] as unknown[];
      const total = arr.length;
      let kept = total;
      while (kept > 1) {
        kept = Math.max(1, Math.floor(kept * 0.7));
        const trial = JSON.stringify({ ...obj, [arrKey]: arr.slice(0, kept), _note: capNotice(tool, kept, total) });
        if (trial.length <= cap) return trial;
      }
      return JSON.stringify({ ...obj, [arrKey]: arr.slice(0, 1), _note: capNotice(tool, 1, total) });
    }
    // (b) object with a dominant string field (e.g. fetch.text): trim that field.
    let strKey = "";
    let strLen = 0;
    for (const k of Object.keys(obj)) {
      const val = obj[k];
      if (typeof val === "string" && val.length > strLen) { strKey = k; strLen = val.length; }
    }
    if (strKey) {
      const overhead = JSON.stringify({ ...obj, [strKey]: "", _note: capNotice(tool, null, null) }).length;
      const room = Math.max(200, cap - overhead);
      return JSON.stringify({ ...obj, [strKey]: (obj[strKey] as string).slice(0, room), _note: capNotice(tool, null, null) });
    }
  }

  // Plain text (search_thoughts / search_claims / list_thoughts): cut on a
  // paragraph boundary, then append the notice.
  const notice = "\n\n" + capNotice(tool, null, null);
  const room = Math.max(200, cap - notice.length);
  const head = text.slice(0, room);
  const nl = head.lastIndexOf("\n\n");
  const body = nl > room * 0.5 ? head.slice(0, nl) : head;
  return body + notice;
}

// Wrap every server.registerTool so its text content is size-capped. Placed
// before the first registerTool call, so every tool (and any added later)
// inherits the cap with no per-handler changes.
type ToolResponse = { content?: Array<Record<string, unknown>>; [k: string]: unknown };
// `server.registerTool` (every tool in this file) goes to every lane; `fullLaneOnly.registerTool` (agent memory) to the
// full lane only (the per-request server of a personal / owui request never has them).
const fullLaneOnly = {
  registerTool: (...args: unknown[]) => { REGISTRY.push({ args, fullOnly: true }); },
};
// rw-mcp-identity: a tool is a READ when it says so (annotations.readOnlyHint === true) or is named here; every other
// tool is a WRITE, and a write is refused before its handler runs when the request has no verified identity (the anchor:
// "a request with no identity gets shared-only reads, and every personal write is refused"; coordinator 2026-11-04: every
// write, shared-knowledge writes included).
export const READ_TOOLS_WITHOUT_HINT: ReadonlySet<string> = new Set(["agent_memory_recall"]);
export function isReadTool(name: string, config: unknown): boolean {
  const hint = (config as { annotations?: { readOnlyHint?: unknown } } | undefined)?.annotations?.readOnlyHint;
  return hint === true || READ_TOOLS_WITHOUT_HINT.has(name);
}
function currentRequestCaller(): Caller {
  const c = callerStore.getStore();
  if (!c) throw new Error("no request identity in scope");
  return c;
}
function registerCappedOn(register: (...a: never[]) => unknown, args: unknown[]): unknown {
  const [name, config, handler] = args as [string, unknown, (...a: unknown[]) => unknown];
  const read = isReadTool(name, config);
  return register(
    name as never,
    config as never,
    (async (...a: unknown[]): Promise<ToolResponse> => {
      if (!read && !currentRequestCaller().subject) {
        return { content: [{ type: "text", text: NO_IDENTITY_WRITE }], isError: true };
      }
      const res = (await handler(...a)) as ToolResponse;
      if (res && Array.isArray(res.content)) {
        res.content = res.content.map((c) =>
          c && c.type === "text" && typeof c.text === "string"
            ? { ...c, text: capResultText(name, c.text as string) }
            : c
        );
      }
      return res;
    }) as never,
  );
}

// Optional caller-supplied JSONB metadata predicate. Used by the cloud
// gateway (../../../../openbrain-gateway/app.py) to scope reads to
// share=cloud; default-unset = unconstrained (local-zone behaviour).
// Mirrors mnemory's `labels` mechanic — keep the arg optional so trusted
// local clients are unaffected.
// Zod 4 requires the two-arg form: z.record(keySchema, valueSchema).
// Single-arg z.record(z.unknown()) breaks at runtime ("Cannot read
// properties of undefined (reading '_zod')").
const metadataFilterArg = z
  .record(z.string(), z.unknown())
  .optional()
  .describe(
    "Optional JSONB metadata predicate (rows must contain it). Cloud gateway forces {share:'cloud'}.",
  );
const metadataExtraArg = z
  .record(z.string(), z.unknown())
  .optional()
  .describe(
    "Optional metadata merged into the stored row. Cloud gateway forces {origin:'cloud',share:'cloud'}.",
  );

function hasMd(m: Record<string, unknown> | undefined): m is Record<string, unknown> {
  return !!m && Object.keys(m).length > 0;
}

// ChatGPT compatibility: restricted connector surfaces, company knowledge, and deep
// research look for exact read-only `search` and `fetch` tool shapes.
server.registerTool(
  "search",
  {
    title: "Search Open Brain",
    description:
      "Search Open Brain memories by meaning. Use this read-only compatibility tool when ChatGPT needs search/fetch-style access to stored thoughts.",
    annotations: {
      readOnlyHint: true,
    },
    inputSchema: {
      query: z.string().describe("The search query to run against Open Brain thoughts"),
      metadata_filter: metadataFilterArg,
    },
  },
  async ({ query, metadata_filter }) => {
    try {
      const qEmb = await getEmbedding(query);
      const embStr = `[${qEmb.join(",")}]`;

      const client = await pool.connect();
      try {
        const mdOn = hasMd(metadata_filter);
        const params: unknown[] = [embStr, 0.5, 10];
        if (mdOn) params.push(JSON.stringify(metadata_filter));
        // rw-inlet-owner: shared thoughts plus the lane subject's own
        const ownerIdx = params.push(thoughtReader());
        const result = await client.queryObject<ThoughtMatch>(
          `SELECT id, content, metadata, created_at,
                  1 - (embedding <=> $1::vector) AS similarity
           FROM thoughts
           WHERE 1 - (embedding <=> $1::vector) >= $2
             AND ${thoughtOwnerSql(`$${ownerIdx}`)}
             ${mdOn ? "AND metadata @> $4::jsonb" : ""}
           ORDER BY embedding <=> $1::vector
           LIMIT $3`,
          params,
        );

        const results = result.rows.map((t) => ({
          id: String(t.id), // ChatGPT search/fetch contract: id is a string
          title: thoughtTitle(t.content, t.created_at),
          url: thoughtUrl(t.id),
        }));

        return {
          content: [{ type: "text" as const, text: JSON.stringify({ results }) }],
        };
      } finally {
        client.release();
      }
    } catch (err: unknown) {
      return {
        content: [{ type: "text" as const, text: `Error: ${(err as Error).message}` }],
        isError: true,
      };
    }
  }
);

server.registerTool(
  "fetch",
  {
    title: "Fetch Open Brain Thought",
    description:
      "Fetch one Open Brain thought by ID after using search. Use this read-only compatibility tool to retrieve the full text and metadata for citation.",
    annotations: {
      readOnlyHint: true,
    },
    inputSchema: {
      id: z.string().describe("The Open Brain thought ID returned by the search tool"),
      metadata_filter: metadataFilterArg,
    },
  },
  async ({ id, metadata_filter }) => {
    try {
      const client = await pool.connect();
      try {
        const mdOn = hasMd(metadata_filter);
        const params: unknown[] = [id];
        if (mdOn) params.push(JSON.stringify(metadata_filter));
        // rw-inlet-owner: another owner's thought is answered as no thought at all
        const ownerIdx = params.push(thoughtReader());
        const result = await client.queryObject<ThoughtRecord>(
          `SELECT id, content, metadata, created_at, updated_at
           FROM thoughts
           WHERE id = $1
             AND ${thoughtOwnerSql(`$${ownerIdx}`)}
             ${mdOn ? "AND metadata @> $2::jsonb" : ""}
           LIMIT 1`,
          params,
        );

        const thought = result.rows[0];
        if (!thought) {
          return {
            content: [{ type: "text" as const, text: `No thought found for ID ${id}.` }],
            isError: true,
          };
        }

        const document = {
          id: String(thought.id), // ChatGPT search/fetch contract: id is a string
          title: thoughtTitle(thought.content, thought.created_at),
          text: thought.content,
          url: thoughtUrl(thought.id),
          metadata: {
            ...thought.metadata,
            created_at: thought.created_at,
            updated_at: thought.updated_at,
          },
        };

        return {
          content: [{ type: "text" as const, text: JSON.stringify(document) }],
        };
      } finally {
        client.release();
      }
    } catch (err: unknown) {
      return {
        content: [{ type: "text" as const, text: `Error: ${(err as Error).message}` }],
        isError: true,
      };
    }
  }
);

// Tool 1: Semantic Search (replaces supabase.rpc with raw SQL)
server.registerTool(
  "search_thoughts",
  {
    title: "Search Thoughts",
    description:
      "Search captured thoughts by meaning. Use this when the user asks about a topic, person, or idea they've previously captured. Results are capped to fit the model context — prefer a specific query with a modest 'limit' and metadata_filter, and cover a broad topic across several focused searches rather than one large one.",
    annotations: {
      readOnlyHint: true,
    },
    inputSchema: {
      query: z.string().describe("What to search for"),
      limit: z.number().optional().default(10),
      threshold: z.number().optional().default(0.5),
      metadata_filter: metadataFilterArg,
    },
  },
  async ({ query, limit, threshold, metadata_filter }) => {
    try {
      const qEmb = await getEmbedding(query);
      const embStr = `[${qEmb.join(",")}]`;

      const client = await pool.connect();
      try {
        const mdOn = hasMd(metadata_filter);
        const params: unknown[] = [embStr, threshold, limit];
        if (mdOn) params.push(JSON.stringify(metadata_filter));
        // rw-inlet-owner: shared thoughts plus the lane subject's own
        const ownerIdx = params.push(thoughtReader());
        const result = await client.queryObject<ThoughtMatch>(
          `SELECT id, content, metadata, created_at,
                  1 - (embedding <=> $1::vector) AS similarity
           FROM thoughts
           WHERE 1 - (embedding <=> $1::vector) >= $2
             AND ${thoughtOwnerSql(`$${ownerIdx}`)}
             ${mdOn ? "AND metadata @> $4::jsonb" : ""}
           ORDER BY embedding <=> $1::vector
           LIMIT $3`,
          params,
        );

        if (!result.rows.length) {
          return {
            content: [{ type: "text" as const, text: `No thoughts found matching "${query}".` }],
          };
        }

        const results = result.rows.map((t, i) => {
          const m = t.metadata || {};
          const parts = [
            `--- Result ${i + 1} (${(t.similarity * 100).toFixed(1)}% match) ---`,
            `Captured: ${new Date(t.created_at).toLocaleDateString()}`,
            `Type: ${m.type || "unknown"}`,
          ];
          if (Array.isArray(m.topics) && m.topics.length)
            parts.push(`Topics: ${(m.topics as string[]).join(", ")}`);
          if (Array.isArray(m.people) && m.people.length)
            parts.push(`People: ${(m.people as string[]).join(", ")}`);
          if (Array.isArray(m.action_items) && m.action_items.length)
            parts.push(`Actions: ${(m.action_items as string[]).join("; ")}`);
          parts.push(`\n${t.content}`);
          return parts.join("\n");
        });

        return {
          content: [
            {
              type: "text" as const,
              text: `Found ${result.rows.length} thought(s):\n\n${results.join("\n\n")}`,
            },
          ],
        };
      } finally {
        client.release();
      }
    } catch (err: unknown) {
      return {
        content: [{ type: "text" as const, text: `Error: ${(err as Error).message}` }],
        isError: true,
      };
    }
  }
);

// Search grounded CLAIMS (Research Engine). Distinct from `search`/
// `search_thoughts` (which return raw thoughts): this returns the GROUNDED
// CLAIMS the research engine produced — each anchored to the source(s) that
// make it, with a computed confidence. Use to recall what research has
// ESTABLISHED (trustworthy, sourced knowledge) rather than raw captures.
server.registerTool(
  "search_claims",
  {
    title: "Search Grounded Claims",
    description:
      "Search Open Brain's GROUNDED CLAIMS by meaning — assertions established by research, each anchored to the source(s) that ground it, with a computed confidence (0-1). Prefer this over `search` when you want trustworthy, sourced facts the research engine has already established. Every claim returned is grounded (terminates in a primary source); claims flagged contradicted have conflicting evidence and are shown with low confidence. Results are capped to fit the model context — keep 'limit' modest, scope with thread_id / min_confidence, and gather a topic across several focused searches rather than one broad dump.",
    annotations: { readOnlyHint: true },
    inputSchema: {
      query: z.string().describe("What to search for"),
      limit: z.number().optional().default(10),
      threshold: z.number().optional().default(0.5).describe("Min semantic similarity 0-1"),
      min_confidence: z.number().optional().default(0).describe("Min claim confidence 0-1 (0.5 = grounded+reusable floor)"),
      thread_id: z.string().optional().describe("Restrict to one research thread (uuid)"),
    },
  },
  async ({ query, limit, threshold, min_confidence, thread_id }) => {
    try {
      const qEmb = await getEmbedding(query);
      const embStr = `[${qEmb.join(",")}]`;
      const client = await pool.connect();
      try {
        const params: unknown[] = [embStr, threshold, limit, min_confidence];
        let threadClause = "";
        if (thread_id) { params.push(thread_id); threadClause = `AND c.thread_id = $5`; }
        const result = await client.queryObject<{
          id: string; text: string; confidence: number; contradicted: boolean;
          thread_id: string | null; similarity: number;
          sources: Array<{ title: string; url: string | null }>;
        }>(
          `SELECT c.id, c.text, c.confidence, c.contradicted, c.thread_id,
                  1 - (c.embedding <=> $1::vector) AS similarity,
                  COALESCE((
                    SELECT json_agg(json_build_object('title', s.title, 'url', s.url))
                    FROM public.claim_sources cs JOIN public.sources s ON s.id = cs.source_id
                    WHERE cs.claim_id = c.id AND cs.edge_type <> 'contradicts'
                      AND s.retraction_committed_at IS NULL   -- D5 stage 1: a suppressed source is never cited
                  ), '[]'::json) AS sources
             FROM public.claims c
            WHERE c.status = 'active' AND c.embedding IS NOT NULL
              AND 1 - (c.embedding <=> $1::vector) >= $2
              AND c.confidence >= $4
              -- D5 stage 1 (research-workbench P0): a claim that touches a suppressed source is
              -- served only if it is still grounded without it (claim_is_grounded ignores
              -- suppressed edges since 230-init-research-contract.sql).
              AND (NOT EXISTS (SELECT 1 FROM public.claim_sources x JOIN public.sources y ON y.id = x.source_id
                                WHERE x.claim_id = c.id AND y.retraction_committed_at IS NOT NULL)
                   OR public.claim_is_grounded(c.id))
              ${threadClause}
            ORDER BY c.embedding <=> $1::vector
            LIMIT $3`,
          params,
        );
        if (!result.rows.length) {
          return { content: [{ type: "text" as const, text: `No grounded claims found matching "${query}".` }] };
        }
        const results = result.rows.map((c, i) => {
          const srcs = (c.sources || []).map((s) => s.url ? `${s.title} (${s.url})` : s.title);
          const flag = c.contradicted ? " ⚠ CONTRADICTED (conflicting evidence)" : "";
          return [
            `--- Claim ${i + 1} (${(c.similarity * 100).toFixed(0)}% match · confidence ${c.confidence.toFixed(2)})${flag} ---`,
            c.text,
            srcs.length ? `Grounded in: ${srcs.join("; ")}` : "Grounded (sources omitted)",
          ].join("\n");
        });
        return {
          content: [{ type: "text" as const, text: `Found ${result.rows.length} grounded claim(s):\n\n${results.join("\n\n")}` }],
        };
      } finally {
        client.release();
      }
    } catch (err: unknown) {
      return {
        content: [{ type: "text" as const, text: `Error: ${(err as Error).message}` }],
        isError: true,
      };
    }
  }
);

// Tool 2: List Recent (replaces supabase query builder with raw SQL)
server.registerTool(
  "list_thoughts",
  {
    title: "List Recent Thoughts",
    description:
      "List recently captured thoughts with optional filters by type, topic, person, or time range. Results are capped to fit the model context — use the filters and a modest 'limit', and page through a topic with successive narrower calls rather than requesting everything at once.",
    annotations: {
      readOnlyHint: true,
    },
    inputSchema: {
      limit: z.number().optional().default(10),
      type: z.string().optional().describe("Filter by type: observation, task, idea, reference, person_note"),
      topic: z.string().optional().describe("Filter by topic tag"),
      person: z.string().optional().describe("Filter by person mentioned"),
      days: z.number().optional().describe("Only thoughts from the last N days"),
      metadata_filter: metadataFilterArg,
    },
  },
  async ({ limit, type, topic, person, days, metadata_filter }) => {
    try {
      const conditions: string[] = [];
      const params: unknown[] = [];
      let paramIdx = 1;

      if (type) {
        conditions.push(`metadata->>'type' = $${paramIdx}`);
        params.push(type);
        paramIdx++;
      }
      if (topic) {
        conditions.push(`metadata->'topics' ? $${paramIdx}`);
        params.push(topic);
        paramIdx++;
      }
      if (person) {
        conditions.push(`metadata->'people' ? $${paramIdx}`);
        params.push(person);
        paramIdx++;
      }
      if (days) {
        conditions.push(`created_at >= NOW() - INTERVAL '${days} days'`);
      }
      if (hasMd(metadata_filter)) {
        conditions.push(`metadata @> $${paramIdx}::jsonb`);
        params.push(JSON.stringify(metadata_filter));
        paramIdx++;
      }
      // rw-inlet-owner: shared thoughts plus the lane subject's own
      conditions.push(thoughtOwnerSql(`$${paramIdx}`));
      params.push(thoughtReader());
      paramIdx++;

      const whereClause = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";

      const client = await pool.connect();
      try {
        const result = await client.queryObject<{
          content: string;
          metadata: Record<string, unknown>;
          created_at: string;
        }>(
          `SELECT content, metadata, created_at
           FROM thoughts
           ${whereClause}
           ORDER BY created_at DESC
           LIMIT $${paramIdx}`,
          [...params, limit]
        );

        if (!result.rows.length) {
          return { content: [{ type: "text" as const, text: "No thoughts found." }] };
        }

        const results = result.rows.map((t, i) => {
          const m = t.metadata || {};
          const tags = Array.isArray(m.topics) ? (m.topics as string[]).join(", ") : "";
          return `${i + 1}. [${new Date(t.created_at).toLocaleDateString()}] (${m.type || "??"}${tags ? " - " + tags : ""})\n   ${t.content}`;
        });

        return {
          content: [
            {
              type: "text" as const,
              text: `${result.rows.length} recent thought(s):\n\n${results.join("\n\n")}`,
            },
          ],
        };
      } finally {
        client.release();
      }
    } catch (err: unknown) {
      return {
        content: [{ type: "text" as const, text: `Error: ${(err as Error).message}` }],
        isError: true,
      };
    }
  }
);

// Tool 3: Stats (replaces supabase queries with raw SQL)
server.registerTool(
  "thought_stats",
  {
    title: "Thought Statistics",
    description: "Get a summary of all captured thoughts: totals, types, top topics, and people.",
    annotations: {
      readOnlyHint: true,
    },
    inputSchema: {},
  },
  async () => {
    try {
      const client = await pool.connect();
      try {
        // rw-inlet-owner: shared thoughts plus the lane subject's own
        const countResult = await client.queryObject<{ count: number }>(
          `SELECT COUNT(*)::int AS count FROM thoughts WHERE ${thoughtOwnerSql("$1")}`, [thoughtReader()]
        );

        const dataResult = await client.queryObject<{
          metadata: Record<string, unknown>;
          created_at: string;
        }>(
          `SELECT metadata, created_at FROM thoughts WHERE ${thoughtOwnerSql("$1")} ORDER BY created_at DESC`, [thoughtReader()]
        );

        const count = countResult.rows[0]?.count || 0;
        const data = dataResult.rows;

        const types: Record<string, number> = {};
        const topics: Record<string, number> = {};
        const people: Record<string, number> = {};

        for (const r of data) {
          const m = r.metadata || {};
          if (m.type) types[m.type as string] = (types[m.type as string] || 0) + 1;
          if (Array.isArray(m.topics))
            for (const t of m.topics) topics[t as string] = (topics[t as string] || 0) + 1;
          if (Array.isArray(m.people))
            for (const p of m.people) people[p as string] = (people[p as string] || 0) + 1;
        }

        const sort = (o: Record<string, number>): [string, number][] =>
          Object.entries(o)
            .sort((a, b) => b[1] - a[1])
            .slice(0, 10);

        const lines: string[] = [
          `Total thoughts: ${count}`,
          `Date range: ${
            data.length
              ? new Date(data[data.length - 1].created_at).toLocaleDateString() +
                " -> " +
                new Date(data[0].created_at).toLocaleDateString()
              : "N/A"
          }`,
          "",
          "Types:",
          ...sort(types).map(([k, v]) => `  ${k}: ${v}`),
        ];

        if (Object.keys(topics).length) {
          lines.push("", "Top topics:");
          for (const [k, v] of sort(topics)) lines.push(`  ${k}: ${v}`);
        }

        if (Object.keys(people).length) {
          lines.push("", "People mentioned:");
          for (const [k, v] of sort(people)) lines.push(`  ${k}: ${v}`);
        }

        return { content: [{ type: "text" as const, text: lines.join("\n") }] };
      } finally {
        client.release();
      }
    } catch (err: unknown) {
      return {
        content: [{ type: "text" as const, text: `Error: ${(err as Error).message}` }],
        isError: true,
      };
    }
  }
);

// Tool 4: Capture Thought (replaces supabase insert with raw SQL)
server.registerTool(
  "capture_thought",
  {
    title: "Capture Thought",
    description:
      "Save a new thought to the Open Brain. Generates an embedding and extracts metadata automatically.",
    annotations: {
      readOnlyHint: false,
      openWorldHint: false,
      destructiveHint: false,
      idempotentHint: false,
    },
    inputSchema: {
      content: z.string().describe("The thought to capture"),
      metadata_extra: metadataExtraArg,
    },
  },
  async ({ content, metadata_extra }) => {
    try {
      const [embedding, metadata] = await Promise.all([
        getEmbedding(content),
        extractMetadata(content),
      ]);

      const embStr = `[${embedding.join(",")}]`;
      const meta: Record<string, unknown> = {
        ...metadata,
        source: "mcp",
        ...(metadata_extra ?? {}),
      };

      // rw-mcp-identity: a capture is its writer's (the operator on the full lane, the signed-in user on the owui lane);
      // thoughtWriter() throws the refusal when the request has no identity, before anything is written.
      const owner = thoughtWriter();
      const client = await pool.connect();
      try {
        await client.queryObject(
          `INSERT INTO thoughts (content, embedding, metadata, exposure, user_id)
           VALUES ($1, $2::vector, $3::jsonb, $4::text, $5::text)`,
          [content, embStr, JSON.stringify({ ...meta, exposure: CORPUS_EXPOSURE }), CORPUS_EXPOSURE, owner]
        );
      } finally {
        client.release();
      }

      let confirmation = `Captured as ${meta.type || "thought"}`;
      if (Array.isArray(meta.topics) && meta.topics.length)
        confirmation += ` -- ${(meta.topics as string[]).join(", ")}`;
      if (Array.isArray(meta.people) && meta.people.length)
        confirmation += ` | People: ${(meta.people as string[]).join(", ")}`;
      if (Array.isArray(meta.action_items) && meta.action_items.length)
        confirmation += ` | Actions: ${(meta.action_items as string[]).join("; ")}`;

      return {
        content: [{ type: "text" as const, text: confirmation }],
      };
    } catch (err: unknown) {
      return {
        content: [{ type: "text" as const, text: `Error: ${(err as Error).message}` }],
        isError: true,
      };
    }
  }
);

// ============================================================
// Idea Refinery — the idea inlet (IR.0c). Mirrors the thoughts-capture family
// (capture_thought / search_thoughts) but writes the idea LIFECYCLE aggregate
// (ideas / idea_revisions, init-ideas.sql). capture_idea writes the row; every later write
// (update_idea / research_idea / promote_idea) is a call of an owner-checked SQL function
// (init-idea-functions.sql, rw-p8a4-ideas - the SAME functions the research workbench calls;
// idea-tools.ts), for this server's ONE owner subject (WORKSPACE_DEFAULT_SUB). Another owner's
// idea is "no idea with this id"; find_idea and the duplicate check read the owner's ideas only.
// The refinery service owns research delivery: the idea's room in the research workspace, private to its owner
// (rw-idea-privacy: no longer a shared Mattermost channel). Research is async (a finished OWUI chat can't be
// pushed to) — so these tools only ACKNOWLEDGE in OWUI, never return research.
// Spec: documentation/implementation-guide/idea-refinery/DESIGN-idea-refinery.md
// ============================================================

// A capture whose embedding is within this cosine similarity of an existing
// idea is treated as a near-duplicate (DT-3): capture_idea ASKS (update vs new),
// it never auto-merges. ~0.70 sim == ~0.30 distance.
const IDEA_DEDUP_SIM = Number(Deno.env.get("IDEA_DEDUP_SIM") || "0.70");
// rw-p8a4-ideas: whose ideas these tools read and write (never a tool argument)
// rw-mcp-identity: whose ideas these tools read and write is the REQUEST's subject (thought-owner.ts): thoughtReader()
// for a read, thoughtWriter() for a write (refused with no identity). Never a tool argument, never a module constant.

server.registerTool(
  "capture_idea",
  {
    title: "Capture Idea",
    description:
      "Log a new product/feature IDEA for the Idea Refinery. The idea is stored and researched in the background (existing industry products + what Open Brain already knows); findings are delivered to the idea's room in the research workspace, private to the user — they are NOT returned here. Use when the user shares an idea they want to develop later. Returns an acknowledgement only. If the idea closely matches one already captured, this returns a possible-duplicate notice instead of forking — call again with force_new=true to create a separate idea, or use update_idea to refine the existing one.",
    annotations: { readOnlyHint: false, openWorldHint: false, destructiveHint: false, idempotentHint: false },
    inputSchema: {
      idea: z.string().describe("The idea, in the user's words (what they want and why)."),
      title: z.string().optional().describe("Short handle for the idea (defaults to the first line)."),
      domain: z.string().optional().describe("Evaluative frame; defaults to 'ai-stack'."),
      force_new: z.boolean().optional().default(false).describe("Skip the duplicate check and create a separate idea."),
    },
  },
  async ({ idea, title, domain, force_new }) => {
    try {
      const body = idea.trim();
      if (!body) throw new Error("idea text is required");
      const ttl = (title?.trim() || body.split("\n")[0]).slice(0, 120);
      const embedding = await getEmbedding(`${ttl}\n\n${body}`);
      const embStr = `[${embedding.join(",")}]`;

      const client = await pool.connect();
      try {
        if (!force_new) {
          const dup = await client.queryObject<{ id: string; title: string; sim: number }>(
            `SELECT id, title, 1 - (embedding <=> $1::vector) AS sim
               FROM ideas
              WHERE status <> 'archived' AND embedding IS NOT NULL AND owner_sub = $2
              ORDER BY embedding <=> $1::vector
              LIMIT 1`,
            [embStr, thoughtWriter()],
          );
          const top = dup.rows[0];
          if (top && top.sim >= IDEA_DEDUP_SIM) {
            return {
              content: [{ type: "text" as const, text:
                `This looks very similar to an existing idea: "${top.title}" (idea_id: ${top.id}, ${(top.sim * 100).toFixed(0)}% match). ` +
                `To refine that one, call update_idea with that idea_id. To log this as a separate idea instead, call capture_idea again with force_new=true.` }],
            };
          }
        }

        // rw-p8a4-ideas (operator 2026-11-02: ideas are completely user isolated): the idea and its private revision 1
        // through idea_capture() - no corpus thought, so the idea's text is in no shared search
        const ideaId = await captureIdea(client, thoughtWriter(), { title: ttl, idea: body, domain: domain ?? null, embedding: embStr });

        return {
          content: [{ type: "text" as const, text:
            `Logged idea "${ttl}" (idea_id: ${ideaId}). It will be researched in the background batch ` +
            `(existing industry tools + what Open Brain already knows); findings will arrive in the idea's room in the ` +
            `research workspace (private to you). Nothing to review here yet.` }],
        };
      } finally {
        client.release();
      }
    } catch (err: unknown) {
      return { content: [{ type: "text" as const, text: `Error: ${(err as Error).message}` }], isError: true };
    }
  },
);

server.registerTool(
  "update_idea",
  {
    title: "Update Idea",
    description:
      "Refine an existing Idea Refinery idea (resolve the idea_id via find_idea first). Appends a new revision and marks it for re-research; the refreshed findings arrive in the SAME idea's room in the research workspace — not returned here. Use when the user changes or expands an idea they previously captured. Identical text is a no-op.",
    annotations: { readOnlyHint: false, openWorldHint: false, destructiveHint: false, idempotentHint: false },
    inputSchema: {
      idea_id: z.string().describe("The idea to update (from find_idea)."),
      idea: z.string().describe("The updated idea text."),
      title: z.string().optional().describe("Optional new title."),
    },
  },
  async ({ idea_id, idea, title }) => {
    try {
      const body = idea.trim();
      if (!body) throw new Error("idea text is required");
      // the embedding keeps dedup and resurfacing true to the new text (no corpus thought: ideas are user isolated)
      const embedding = await getEmbedding(`${(title?.trim() || "")}\n\n${body}`.trim());
      const client = await pool.connect();
      try {
        const r = await updateIdea(client, thoughtWriter(), {
          idea_id, idea: body, title, embedding: `[${embedding.join(",")}]`,
        });
        return { content: [{ type: "text" as const, text: r.text }], ...(r.isError ? { isError: true } : {}) };
      } finally {
        client.release();
      }
    } catch (err: unknown) {
      return { content: [{ type: "text" as const, text: `Error: ${(err as Error).message}` }], isError: true };
    }
  },
);

server.registerTool(
  "find_idea",
  {
    title: "Find Idea",
    description:
      "Search the user's captured ideas by meaning — use before update_idea to resolve which idea to refine, or to let the user browse and revisit parked ideas. Read-only; returns idea_id, title, status, and a snippet for each match.",
    annotations: { readOnlyHint: true },
    inputSchema: {
      query: z.string().describe("What idea to look for."),
      limit: z.number().optional().default(5),
      threshold: z.number().optional().default(0.4).describe("Minimum cosine similarity (0-1)."),
    },
  },
  async ({ query, limit, threshold }) => {
    try {
      const qEmb = await getEmbedding(query);
      const embStr = `[${qEmb.join(",")}]`;
      const client = await pool.connect();
      try {
        const res = await client.queryObject<{ id: string; title: string; status: string; summary: string; updated_at: string; sim: number }>(
          `SELECT id, title, status, summary, updated_at,
                  1 - (embedding <=> $1::vector) AS sim
             FROM ideas
            WHERE status <> 'archived' AND embedding IS NOT NULL AND owner_sub = $4
              AND 1 - (embedding <=> $1::vector) >= $2
            ORDER BY embedding <=> $1::vector
            LIMIT $3`,
          [embStr, threshold, limit, thoughtReader()],
        );
        if (!res.rows.length) {
          return { content: [{ type: "text" as const, text: `No matching ideas found for "${query}".` }] };
        }
        const lines = res.rows.map((r, i) =>
          `--- ${i + 1} (${(r.sim * 100).toFixed(0)}% match) ---\n` +
          `idea_id: ${r.id}\nTitle: ${r.title}\nStatus: ${r.status}\nUpdated: ${new Date(r.updated_at).toLocaleDateString()}\n` +
          `${(r.summary || "").slice(0, 240)}`);
        return { content: [{ type: "text" as const, text: `Found ${res.rows.length} idea(s):\n\n${lines.join("\n\n")}` }] };
      } finally {
        client.release();
      }
    } catch (err: unknown) {
      return { content: [{ type: "text" as const, text: `Error: ${(err as Error).message}` }], isError: true };
    }
  },
);

server.registerTool(
  "research_idea",
  {
    title: "Research Idea Now",
    description:
      "Request IMMEDIATE background research on an existing idea — for when the user says 'look into this now'. Research is async; findings land in the idea's room in the research workspace, not here. Returns an acknowledgement.",
    annotations: { readOnlyHint: false, idempotentHint: true },
    inputSchema: { idea_id: z.string().describe("The idea to research now (from find_idea).") },
  },
  async ({ idea_id }) => {
    try {
      const client = await pool.connect();
      try {
        const r = await researchIdea(client, thoughtWriter(), idea_id);
        return { content: [{ type: "text" as const, text: r.text }], ...(r.isError ? { isError: true } : {}) };
      } finally {
        client.release();
      }
    } catch (err: unknown) {
      return { content: [{ type: "text" as const, text: `Error: ${(err as Error).message}` }], isError: true };
    }
  },
);

// rw-p8a4-ideas (operator 2026-11-01: "promote added"): PROMOTE through the owner-checked idea_promote() - the same
// function the workspace's `create document` calls after it seeds the refinery's one user document.
server.registerTool(
  "promote_idea",
  {
    title: "Promote Idea",
    description:
      "Mark an idea as PROMOTED to its user document - the idea refinery's one document in the research workspace (created there with 'create document'). Only the user's own idea and its own tethered document; returns an acknowledgement.",
    annotations: { readOnlyHint: false, openWorldHint: false, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      idea_id: z.string().describe("The idea to promote (from find_idea)."),
      document_path: z.string().describe("The refinery's user document path (documents/...)."),
    },
  },
  async ({ idea_id, document_path }) => {
    try {
      const client = await pool.connect();
      try {
        const r = await promoteIdea(client, thoughtWriter(), idea_id, document_path);
        return { content: [{ type: "text" as const, text: r.text }], ...(r.isError ? { isError: true } : {}) };
      } finally {
        client.release();
      }
    } catch (err: unknown) {
      return { content: [{ type: "text" as const, text: `Error: ${(err as Error).message}` }], isError: true };
    }
  },
);

// --- Source ingest (v2 three-layer: external documents -> `sources`) ---
//
// Local, dependency-free fetch + extraction. NOT smolcrawl (that is a
// separate whole-domain tool). End users feed URLs here for wiki use;
// deep_research writes its gathered sources through the same table.
//
// EGRESS (eh-ingest, 2026-10-07). Every URL these tools fetch goes through
// ingest-egress.ts guardedFetch: out through FETCH_PROXY_URL (compose: the
// search plane's Mullvad proxy, http://vpn:8888; unset = that default) and
// FAIL-CLOSED - a configured proxy whose client cannot be built refuses the
// fetch, it never falls back to direct; direct only when FETCH_PROXY_URL="".
// Internal / loopback / private targets are refused, redirects are followed by
// hand and every hop re-checked, and the whole fetch has one timeout. The
// fetched text is screened for prompt injection (a port of research-service's
// detector) and a page classified as an attack is QUARANTINED - not stored, and
// the tool says so - rather than written into the corpus or dropped silently.
// Needs --unstable-net on the run command (Dockerfile) for createHttpClient.
const INGEST_EGRESS = buildEgress(Deno.env.get("FETCH_PROXY_URL"));
const INGEST_FETCH_TIMEOUT_MS = parseInt(Deno.env.get("INGEST_FETCH_TIMEOUT_MS") || "20000", 10);
const INGEST_MAX_REDIRECTS = parseInt(Deno.env.get("INGEST_MAX_REDIRECTS") || "5", 10);
const INGEST_UA = "open-brain-ingest/1.0";
switch (INGEST_EGRESS.mode) {
  case "proxy":
    console.log(`ingest egress via ${INGEST_EGRESS.proxyUrl}`);
    break;
  case "direct":
    console.log("ingest egress DIRECT (FETCH_PROXY_URL is empty by configuration)");
    break;
  case "refuse":
    console.error(
      `ingest egress REFUSED: FETCH_PROXY_URL=${INGEST_EGRESS.proxyUrl} is configured but the proxy ` +
        `client cannot be built (${INGEST_EGRESS.error}; is --unstable-net on the run command?). ` +
        `Every URL fetch (ingest_url, ingest_urls, capture_with_thread url) will be refused until the ` +
        `deploy is fixed or FETCH_PROXY_URL="" is set to choose direct. Other tools are unaffected.`,
    );
}

function ingestFetch(url: string) {
  return guardedFetch(url, {
    egress: INGEST_EGRESS,
    timeoutMs: INGEST_FETCH_TIMEOUT_MS,
    maxRedirects: INGEST_MAX_REDIRECTS,
    headers: { "User-Agent": INGEST_UA },
  });
}

// The injection screen's one classify call - local chat through the LiteLLM
// alias (CHAT_API_BASE), never an upstream.
async function screenChat(system: string, user: string): Promise<string> {
  const r = await fetch(`${CHAT_API_BASE}/chat/completions`, {
    method: "POST",
    headers: { Authorization: `Bearer ${CHAT_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: CHAT_MODEL,
      temperature: 0,
      max_tokens: 8,
      messages: [{ role: "system", content: system }, { role: "user", content: user }],
    }),
    signal: AbortSignal.timeout(60000),
  });
  if (!r.ok) throw new Error(`screen chat ${r.status}`);
  const d = await r.json();
  return String(d?.choices?.[0]?.message?.content ?? "");
}

/** find_or_create_source, SCOPED to what the caller may read (eh-ingest round 3, R1;
 *  see ingest-egress.ts dedupShareScope). scope null = a local call: the global function,
 *  unchanged. scope set (the cloud door's forced share stamp) = dedup only among rows with
 *  that share value, else a NEW row - never a private row's id, never a merge into it. */
async function findOrCreateSourceScoped(
  client: PgClient,
  a: {
    url: string | null; content: string; title: string; contentType: string;
    notebook: string | null; domain: string | null; embStr: string; meta: Record<string, unknown>;
  },
  scope: string | null,
): Promise<{ id: string; was_duplicate: boolean }> {
  if (scope === null) {
    const r = await client.queryObject<{ id: string; was_duplicate: boolean }>(
      `SELECT * FROM find_or_create_source($1, $2, NULL, $3, $4, $5, $6, $7::vector, $8::jsonb)`,
      [a.url, a.content, a.title, a.contentType, a.notebook, a.domain, a.embStr, JSON.stringify(a.meta)],
    );
    return { id: r.rows[0].id, was_duplicate: r.rows[0].was_duplicate === true };
  }
  const found = await client.queryObject<{ id: string }>(SCOPED_FIND_SQL, [a.url, a.content, scope]);
  if (found.rows.length > 0) return { id: found.rows[0].id, was_duplicate: true };
  const ins = await client.queryObject<{ id: string }>(
    SCOPED_INSERT_SQL,
    [a.url ?? "", a.content, a.title, a.contentType, a.notebook, a.domain, a.embStr, JSON.stringify(a.meta)],
  );
  return { id: ins.rows[0].id, was_duplicate: false };
}

class Quarantined extends Error {
  constructor(public reason: string) {
    super(`quarantined: the fetched page was classified as a prompt-injection attack (${reason}); it was NOT stored`);
    this.name = "Quarantined";
  }
}

/** Screen fetched text; throw Quarantined on an attack, else return the verdict
 *  reason to stamp on the stored row (clean / too-short / detect-error). */
async function screenFetched(url: string, title: string, body: string): Promise<string> {
  const v = await detectInjection(screenChat, { url, title, content: body });
  if (v.injected) {
    let host = "";
    try { host = new URL(url).hostname; } catch { /* ignore */ }
    console.warn(`[ingest] QUARANTINED ${host} (prompt-injection screen: ${v.reason})`);
    throw new Quarantined(v.reason);
  }
  return v.reason;
}

function detectContentType(url: string, ctHeader: string): string {
  const u = url.toLowerCase();
  if (/youtube\.com\/watch|youtu\.be\//.test(u)) return "youtube_transcript";
  if (u.endsWith(".pdf") || ctHeader.includes("application/pdf")) return "pdf";
  if (/arxiv\.org\/(abs|pdf)\//.test(u)) return "paper";
  return "web_article";
}

function stripHtml(html: string): { title: string; text: string } {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = (titleMatch?.[1] || "").replace(/\s+/g, " ").trim().slice(0, 300);
  const text = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(nav|footer|header|aside)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
  return { title, text };
}

type IngestOutcome = {
  url: string;
  ok: boolean;
  id?: string;
  title?: string;
  content_type?: string;
  chars?: number;
  error?: string;
  duplicate?: boolean;
  quarantined?: boolean;
};

async function ingestOne(
  url: string,
  notebook: string | undefined,
  tags: string[],
  metadata_extra?: Record<string, unknown>,
): Promise<IngestOutcome> {
  try {
    const { response: resp } = await ingestFetch(url);
    if (!resp.ok) {
      resp.body?.cancel().catch(() => {});
      return { url, ok: false, error: `fetch ${resp.status}` };
    }
    const ctHeader = (resp.headers.get("content-type") || "").toLowerCase();
    const contentType = detectContentType(url, ctHeader);

    let title = "";
    let body = "";
    if (contentType === "pdf") {
      // No PDF text extraction without a heavy dep; store a stub the
      // user/agent can replace. Modular: a future extractor can fill this.
      body = `[PDF source not text-extracted: ${url}]`;
    } else {
      const raw = await resp.text();
      if (/^\s*</.test(raw) || ctHeader.includes("html")) {
        const ex = stripHtml(raw);
        title = ex.title;
        body = ex.text;
      } else {
        body = raw.replace(/\s+/g, " ").trim();
      }
    }
    if (!body) return { url, ok: false, error: "no extractable content" };

    let domain = "";
    try {
      domain = new URL(url).hostname;
    } catch { /* ignore */ }
    if (!title) title = domain || url.slice(0, 120);

    const screen = await screenFetched(url, title, body);

    // llama-cpp-embed (bge-m3) rejects inputs over its physical batch
    // (512 tokens). Cap the embed input well under that (~1600 chars);
    // the FULL body is still stored. Richer embeddings require raising
    // the embed server batch size (VRAM-costed — see tracker F7).
    const embInput = `${title}\n\n${body}`.slice(0, 1600);
    const embedding = await getEmbedding(embInput);
    const embStr = `[${embedding.join(",")}]`;

    const client = await pool.connect();
    try {
      const meta: Record<string, unknown> = {
        source: "ingest_url",
        ...(metadata_extra ?? {}),
        // after the spread: the screen's verdict is the server's, not the caller's
        injection_screen: screen,
      };
      // Dedup (url OR content hash) through find_or_create_source - SCOPED to the
      // caller's share stamp when it carries one (findOrCreateSourceScoped): a cloud
      // ingest never sees or merges into a private row. Re-ingesting a URL the caller
      // can read returns that row's id instead of inserting a second copy. Tags /
      // fetched_at go on a NEW row in the same transaction; an existing row is never
      // mutated here.
      await client.queryArray("BEGIN");
      try {
        const res = await findOrCreateSourceScoped(client, {
          url, content: body, title, contentType, notebook: notebook ?? null,
          domain: domain || null, embStr, meta,
        }, dedupShareScope(metadata_extra));
        const id = res.id;
        const dup = res.was_duplicate;
        if (!dup) {
          await client.queryObject(
            `UPDATE sources SET tags = $2, fetched_at = now() WHERE id = $1`,
            [id, tags],
          );
        }
        await client.queryArray("COMMIT");
        return {
          url, ok: true, id, title, duplicate: dup,
          content_type: contentType, chars: body.length,
        };
      } catch (e) {
        await client.queryArray("ROLLBACK").catch(() => {});
        throw e;
      }
    } finally {
      client.release();
    }
  } catch (err: unknown) {
    return { url, ok: false, quarantined: err instanceof Quarantined, error: (err as Error).message };
  }
}

server.registerTool(
  "ingest_url",
  {
    title: "Ingest URL",
    description:
      "Fetch a single URL, extract its text, embed it, and store it as an external source document for wiki/research use. Use when the user wants to add a web page, article, or paper to Open Brain.",
    annotations: { readOnlyHint: false, destructiveHint: false },
    inputSchema: {
      url: z.string().describe("The URL to ingest"),
      notebook: z.string().optional().describe("Optional notebook/project to group this source under"),
      tags: z.array(z.string()).optional().describe("Optional tags"),
      metadata_extra: metadataExtraArg,
    },
  },
  async ({ url, notebook, tags, metadata_extra }) => {
    const r = await ingestOne(url, notebook, tags ?? [], metadata_extra);
    const text = r.ok
      ? r.duplicate
        ? `Already ingested: source ${r.id} — "${r.title}" (duplicate url/content; existing row kept)`
        : `Ingested source ${r.id} — "${r.title}" (${r.content_type}, ${r.chars} chars)`
      : `Failed to ingest ${url}: ${r.error}`;
    return { content: [{ type: "text" as const, text }], isError: !r.ok };
  },
);

server.registerTool(
  "ingest_urls",
  {
    title: "Ingest URLs (batch)",
    description:
      "Fetch a list of URLs in parallel, extract and embed each, and store them as external source documents. Use for batch-adding sources for wiki/research use.",
    annotations: { readOnlyHint: false, destructiveHint: false },
    inputSchema: {
      urls: z.array(z.string()).describe("The URLs to ingest"),
      notebook: z.string().optional().describe("Optional notebook/project for all of them"),
      tags: z.array(z.string()).optional().describe("Optional tags applied to all"),
      metadata_extra: metadataExtraArg,
    },
  },
  async ({ urls, notebook, tags, metadata_extra }) => {
    const results = await Promise.all(
      urls.map((u) => ingestOne(u, notebook, tags ?? [], metadata_extra)),
    );
    const ok = results.filter((r) => r.ok);
    const failed = results.filter((r) => !r.ok);
    const lines = [
      `Ingested ${ok.length}/${results.length} source(s).`,
      ...ok.map((r) => `  ✓ ${r.id} — "${r.title}" (${r.content_type})${r.duplicate ? " [duplicate: existing row kept]" : ""}`),
      ...failed.map((r) => `  ✗ ${r.url}: ${r.error}`),
    ];
    return {
      content: [{ type: "text" as const, text: lines.join("\n") }],
      isError: ok.length === 0,
    };
  },
);

// --- Research threads + suggestions (Integrated Knowledge System) ------
//
// Thread / session / suggestion tools over the Phase-1 schema (threads,
// thread_sources, sessions, session_sources + find_or_create_source /
// link_source_to_thread / set_thread_source_status).
//
// PRIVACY (guardrail 5 / Task 2.2): these are personal/local tools. They
// are deliberately NOT added to the openbrain-gateway cloud allow-list
// (../../../../openbrain-gateway/app.py ALLOWED_TOOLS), mirroring the
// extensions server. Cloud clients cannot see or call them. Do not expose
// them there without explicit operator sign-off; if you do, give the read
// tools a metadata_filter the way search/fetch get one.

type ThreadRow = {
  id: string;
  name: string;
  description: string | null;
  status: string;
  created_at: string;
  updated_at: string;
};

// create_thread
server.registerTool(
  "create_thread",
  {
    title: "Create Research Thread",
    description:
      "Create a new research thread (a durable, named line of inquiry that accumulates sources across tools and sessions).",
    annotations: { readOnlyHint: false, destructiveHint: false },
    inputSchema: {
      name: z.string().describe("Short thread name"),
      description: z.string().optional().describe("Optional guiding question / description"),
    },
  },
  async ({ name, description }) => {
    try {
      const client = await pool.connect();
      try {
        const r = await client.queryObject<ThreadRow>(
          `INSERT INTO threads (name, description)
           VALUES ($1, $2)
           RETURNING id, name, description, status, created_at, updated_at`,
          [name, description ?? null],
        );
        return { content: [{ type: "text" as const, text: JSON.stringify(r.rows[0]) }] };
      } finally {
        client.release();
      }
    } catch (err: unknown) {
      return {
        content: [{ type: "text" as const, text: `Error: ${(err as Error).message}` }],
        isError: true,
      };
    }
  },
);

// list_threads
server.registerTool(
  "list_threads",
  {
    title: "List Research Threads",
    description:
      "List research threads (id, name, description, status, source_count), most-recently-updated first. Defaults to active threads; pass status='archived' or status='all'. Output is capped to fit the model context, so it may not include every thread at once — narrow with status, and pull a thread's detail on demand via get_thread_sources or search_claims(thread_id=...) instead of expecting the full description of every thread here.",
    annotations: { readOnlyHint: true },
    inputSchema: {
      status: z
        .enum(["active", "archived", "all"])
        .optional()
        .default("active")
        .describe("Filter by status (default active)"),
    },
  },
  async ({ status }) => {
    try {
      const filter = !status || status === "all" ? null : status;
      const client = await pool.connect();
      try {
        const r = await client.queryObject<ThreadRow & { source_count: number }>(
          `SELECT t.id, t.name, t.description, t.status, t.created_at, t.updated_at,
                  (SELECT COUNT(*)::int FROM thread_sources ts
                    WHERE ts.thread_id = t.id AND ts.status = 'confirmed') AS source_count
           FROM threads t
           WHERE ($1::text IS NULL OR t.status = $1)
           ORDER BY t.updated_at DESC`,
          [filter],
        );
        return { content: [{ type: "text" as const, text: JSON.stringify({ threads: r.rows }) }] };
      } finally {
        client.release();
      }
    } catch (err: unknown) {
      return {
        content: [{ type: "text" as const, text: `Error: ${(err as Error).message}` }],
        isError: true,
      };
    }
  },
);

type ThreadSourceView = {
  source_id: string;
  url: string | null;
  title: string;
  content_type: string;
  link_type: string;
  status: string;
  suggestion_reason: string | null;
  created_at: string;
  confirmed_at: string | null;
};

// get_thread_sources — only CONFIRMED links (the thread "view").
server.registerTool(
  "get_thread_sources",
  {
    title: "Get Thread Sources",
    description:
      "Return all confirmed sources linked to a thread (regardless of which tool ingested them). This is the thread/notebook view.",
    annotations: { readOnlyHint: true },
    inputSchema: {
      thread_id: z.string().describe("Thread UUID"),
    },
  },
  async ({ thread_id }) => {
    try {
      const client = await pool.connect();
      try {
        const r = await client.queryObject<ThreadSourceView>(
          `SELECT ts.source_id, s.url, s.title, s.content_type,
                  ts.link_type, ts.status, ts.suggestion_reason,
                  ts.created_at, ts.confirmed_at
           FROM thread_sources ts
           JOIN sources s ON s.id = ts.source_id
           WHERE ts.thread_id = $1 AND ts.status = 'confirmed'
             AND s.retraction_committed_at IS NULL  -- D5 stage 1: suppressed sources feed no generation
           ORDER BY ts.confirmed_at DESC NULLS LAST, ts.created_at DESC`,
          [thread_id],
        );
        return {
          content: [{ type: "text" as const, text: JSON.stringify({ thread_id, sources: r.rows }) }],
        };
      } finally {
        client.release();
      }
    } catch (err: unknown) {
      return {
        content: [{ type: "text" as const, text: `Error: ${(err as Error).message}` }],
        isError: true,
      };
    }
  },
);

// add_to_thread — deliberate link of an existing source.
server.registerTool(
  "add_to_thread",
  {
    title: "Add Source to Thread",
    description:
      "Deliberately link an existing source to a thread (link_type=deliberate, confirmed). Additive — never removes it from any other thread.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      thread_id: z.string().describe("Thread UUID"),
      source_id: z.string().describe("Source UUID"),
    },
  },
  async ({ thread_id, source_id }) => {
    try {
      const client = await pool.connect();
      try {
        await client.queryObject(
          `SELECT link_source_to_thread($1, $2, 'deliberate', NULL, 'confirmed')`,
          [thread_id, source_id],
        );
        return {
          content: [{
            type: "text" as const,
            text: JSON.stringify({ thread_id, source_id, link_type: "deliberate", status: "confirmed" }),
          }],
        };
      } finally {
        client.release();
      }
    } catch (err: unknown) {
      return {
        content: [{ type: "text" as const, text: `Error: ${(err as Error).message}` }],
        isError: true,
      };
    }
  },
);

// Helper: register the soft status-flip tools (remove/accept/hide/restore).
// All call set_thread_source_status — pure flag flips, never deletes.
function registerStatusTool(
  name: string,
  title: string,
  description: string,
  targetStatus: string,
) {
  server.registerTool(
    name,
    {
      title,
      description,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
      inputSchema: {
        thread_id: z.string().describe("Thread UUID"),
        source_id: z.string().describe("Source UUID"),
      },
    },
    async ({ thread_id, source_id }) => {
      try {
        const client = await pool.connect();
        try {
          const r = await client.queryObject<{ status: string; link_type: string }>(
            `SELECT (set_thread_source_status($1, $2, $3)).status AS status`,
            [thread_id, source_id, targetStatus],
          );
          return {
            content: [{
              type: "text" as const,
              text: JSON.stringify({ thread_id, source_id, status: r.rows[0]?.status ?? targetStatus }),
            }],
          };
        } finally {
          client.release();
        }
      } catch (err: unknown) {
        return {
          content: [{ type: "text" as const, text: `Error: ${(err as Error).message}` }],
          isError: true,
        };
      }
    },
  );
}

registerStatusTool(
  "remove_from_thread",
  "Remove Source from Thread (soft)",
  "Soft-remove a source from a thread: marks the link inactive (recoverable). Never deletes the source or the join row.",
  "inactive",
);
registerStatusTool(
  "accept_suggestion",
  "Accept Suggestion",
  "Confirm a pending cross-thread suggestion: the source now appears in the thread view, indistinguishable from auto/deliberate links.",
  "confirmed",
);
registerStatusTool(
  "hide_suggestion",
  "Hide Suggestion",
  "Hide a pending suggestion: removes it from the triage queue but keeps it in the recoverable hidden pool.",
  "hidden",
);
registerStatusTool(
  "restore_suggestion",
  "Restore Suggestion",
  "Restore a hidden suggestion back to pending so it re-appears in the triage queue.",
  "pending",
);

// Helper: list thread_sources rows in a given status (suggestions / hidden).
type SuggestionView = {
  thread_id: string;
  source_id: string;
  url: string | null;
  title: string;
  link_type: string;
  suggestion_reason: string | null;
  created_at: string;
};

function registerSuggestionList(
  name: string,
  title: string,
  description: string,
  whereStatus: string,
) {
  server.registerTool(
    name,
    {
      title,
      description,
      annotations: { readOnlyHint: true },
      inputSchema: {
        thread_id: z.string().optional().describe("Optional thread UUID to scope to; omit for global"),
      },
    },
    async ({ thread_id }) => {
      try {
        const client = await pool.connect();
        try {
          // suggestion-list.ts: the query d5-consumers.test.ts runs against a disposable database
          const r = await client.queryObject<SuggestionView>(SUGGESTION_LIST_SQL, [whereStatus, thread_id ?? null]);
          return {
            content: [{ type: "text" as const, text: JSON.stringify({ status: whereStatus, items: r.rows }) }],
          };
        } finally {
          client.release();
        }
      } catch (err: unknown) {
        return {
          content: [{ type: "text" as const, text: `Error: ${(err as Error).message}` }],
          isError: true,
        };
      }
    },
  );
}

registerSuggestionList(
  "get_suggestions",
  "Get Pending Suggestions",
  "Return pending cross-thread suggestions (the triage queue), optionally scoped to one thread.",
  "pending",
);
registerSuggestionList(
  "get_hidden_suggestions",
  "Get Hidden Suggestions",
  "Return hidden/rejected suggestions (the recoverable pool), optionally scoped to one thread.",
  "hidden",
);

// fetchExtract — minimal fetch + text extraction for capture_with_thread
// when only a URL is supplied. Mirrors ingestOne's extraction (kept
// separate so the live ingest path is untouched).
async function fetchExtract(
  url: string,
): Promise<{ title: string; body: string; contentType: string; domain: string; screen: string | null }> {
  const { response: resp } = await ingestFetch(url);
  if (!resp.ok) {
    resp.body?.cancel().catch(() => {});
    throw new Error(`fetch ${resp.status}`);
  }
  const ctHeader = (resp.headers.get("content-type") || "").toLowerCase();
  const contentType = detectContentType(url, ctHeader);
  let title = "";
  let body = "";
  if (contentType === "pdf") {
    body = `[PDF source not text-extracted: ${url}]`;
  } else {
    const raw = await resp.text();
    if (/^\s*</.test(raw) || ctHeader.includes("html")) {
      const ex = stripHtml(raw);
      title = ex.title;
      body = ex.text;
    } else {
      body = raw.replace(/\s+/g, " ").trim();
    }
  }
  let domain = "";
  try {
    domain = new URL(url).hostname;
  } catch { /* ignore */ }
  if (!title) title = domain || url.slice(0, 120);
  // throws Quarantined on an attack; else the verdict to stamp (clean / too-short / detect-error)
  const screen = body ? await screenFetched(url, title, body) : null;
  return { title, body, contentType, domain, screen };
}

// capture_with_thread — one-transaction capture: find-or-create the source
// (dedup) + automatic/confirmed thread link + optional session link.
server.registerTool(
  "capture_with_thread",
  {
    title: "Capture Source into Thread",
    description:
      "Write a source and link it to a thread in one operation. Dedups on url/content_hash (find_or_create_source); links automatic/confirmed. Pass `content`, or a `url` to fetch. Optionally attach to a session.",
    annotations: { readOnlyHint: false, destructiveHint: false },
    inputSchema: {
      thread_id: z.string().describe("Thread UUID to link the source to"),
      content: z.string().optional().describe("Source body. If omitted and url is given, the url is fetched."),
      url: z.string().optional().describe("Source URL (used for dedup + optional fetch)"),
      title: z.string().optional().describe("Optional title"),
      content_type: z
        .enum(["web_article", "pdf", "youtube_transcript", "podcast_transcript", "paper", "manual"])
        .optional()
        .describe("Optional content type (default web_article / inferred)"),
      notebook: z.string().optional().describe("Optional notebook/project scope"),
      session_id: z.string().optional().describe("Optional session UUID to also record provenance"),
      metadata_extra: metadataExtraArg,
    },
  },
  async ({ thread_id, content, url, title, content_type, notebook, session_id, metadata_extra }) => {
    try {
      let body = (content ?? "").trim();
      let ttl = (title ?? "").trim();
      let ctype: string | undefined = content_type;
      let domain: string | undefined;
      let screen: string | null = null; // set only when the body came from a url fetch

      if (!body && url) {
        const ex = await fetchExtract(url);
        body = ex.body;
        if (!ttl) ttl = ex.title;
        if (!ctype) ctype = ex.contentType;
        domain = ex.domain;
        screen = ex.screen;
      }
      if (!body) {
        return {
          content: [{ type: "text" as const, text: "capture_with_thread needs `content` or a fetchable `url`." }],
          isError: true,
        };
      }
      if (!ctype) ctype = "web_article";
      if (!ttl) ttl = url ? url.slice(0, 120) : body.slice(0, 80);
      if (!domain && url) {
        try { domain = new URL(url).hostname; } catch { /* ignore */ }
      }

      const embInput = `${ttl}\n\n${body}`.slice(0, 1600);
      const embedding = await getEmbedding(embInput);
      const embStr = `[${embedding.join(",")}]`;
      // A fetched body carries the screen's verdict, as ingest_url's rows do - after the
      // spread, so a caller cannot forge it. Caller-supplied content was never fetched.
      const meta = {
        source: "capture_with_thread",
        ...(metadata_extra ?? {}),
        ...(screen ? { injection_screen: screen } : {}),
      };

      const client = await pool.connect();
      try {
        await client.queryArray("BEGIN");
        // Same scoping as ingest_url (R1): a share-stamped call dedups only among rows
        // with that share value.
        const src = await findOrCreateSourceScoped(client, {
          url: url ?? null, content: body, title: ttl, contentType: ctype, notebook: notebook ?? null,
          domain: domain ?? null, embStr, meta,
        }, dedupShareScope(metadata_extra));
        const sourceId = src.id;
        const wasDup = src.was_duplicate;
        await client.queryObject(
          `SELECT link_source_to_thread($1, $2, 'automatic', NULL, 'confirmed')`,
          [thread_id, sourceId],
        );
        if (session_id) {
          await client.queryObject(
            `INSERT INTO session_sources (session_id, source_id)
             VALUES ($1, $2) ON CONFLICT DO NOTHING`,
            [session_id, sourceId],
          );
        }
        await client.queryArray("COMMIT");
        return {
          content: [{
            type: "text" as const,
            text: JSON.stringify({
              source_id: sourceId,
              was_duplicate: wasDup,
              thread_id,
              link: "automatic/confirmed",
              session_id: session_id ?? null,
              note: wasDup ? "source already existed — linked to this thread" : "source created and linked",
            }),
          }],
        };
      } catch (e) {
        await client.queryArray("ROLLBACK").catch(() => {});
        throw e;
      } finally {
        client.release();
      }
    } catch (err: unknown) {
      return {
        content: [{ type: "text" as const, text: `Error: ${(err as Error).message}` }],
        isError: true,
      };
    }
  },
);

// --- The retrieval contract (research-workbench P0, D14: reads only) --------------------
// One tool per read operation of the workbench's typed retrieval contract, registered through
// server.registerTool so both lanes get them and every result is size-capped like any tool.
// The schemas come from the workbench (contract-tools.json, generated); each call goes to the
// workbench over HTTP.
// rw-mcp-identity round 2 (tester F1): the workbench serves the CALLER, never this server's standing. Without forward-auth
// (as live) the workbench resolves MCP_ACCESS_KEY (= WORKBENCH_KEY) to WORKSPACE_DEFAULT_SUB, the operator - right for the
// full lane (the operator's own clients) and wrong for everyone else. So per call (contractHeaders, in the request's scope):
//   full lane                 -> x-brain-key: MCP_ACCESS_KEY (the operator, as before)
//   owui lane + verified user -> x-brain-key: CONTRACT_WORKBENCH_MCP_KEY (the workbench's service key `mcp`, i.e. service:mcp
//                                = nobody) + x-ob-user-token: the SAME user token, which the workbench verifies itself
//                                against the same static JWKS and only then serves as that token's sub
//   no identity (owui without a token, personal lane / mcpo)
//                             -> x-brain-key: CONTRACT_WORKBENCH_MCP_KEY alone: service:mcp, shared material only
//   CONTRACT_WORKBENCH_MCP_KEY unset -> every non-full-lane contract call is refused (fail closed)
const CONTRACT_WORKBENCH_MCP_KEY = (Deno.env.get("CONTRACT_WORKBENCH_MCP_KEY") ?? "").trim();
if (CONTRACT_WORKBENCH_MCP_KEY && CONTRACT_WORKBENCH_MCP_KEY === MCP_ACCESS_KEY) {
  throw new Error("CONTRACT_WORKBENCH_MCP_KEY must differ from MCP_ACCESS_KEY (the workbench would serve it as the operator)");
}
if (!CONTRACT_WORKBENCH_MCP_KEY) console.error("[open-brain] CONTRACT_WORKBENCH_MCP_KEY is not set: the contract tools answer the full lane only");
registerContractTools(server, {
  workbenchUrl: Deno.env.get("CONTRACT_WORKBENCH_URL") || "http://openbrain-workbench:8000",
  headers: () => contractHeaders(callerStore.getStore(), MCP_ACCESS_KEY, CONTRACT_WORKBENCH_MCP_KEY),
});

// --- Research persistence REST API (deep_research -> open-brain) ---
//
// deep_research_tool.py (running in Open WebUI) calls these instead of
// misusing mnemory. open-brain returns full structured rows, so the old
// ⟦EV:research⟧ header / label / artifact workarounds are gone — volatility
// and staleness are real columns on `sources`.

const app = new Hono();

// rw-mcp-identity: EVERY route (the MCP catch-all and the REST twins) first resolves who the request acts for
// (mcp-identity.ts: the lane by key, a forged user header 403, a bad user token 401) and then runs inside that caller's
// AsyncLocalStorage scope, which is where thoughtReader() / thoughtWriter() read the subject. Nothing runs outside it.
app.use("*", async (c, next) => {
  const names: string[] = [];
  for (const [n] of c.req.raw.headers) names.push(n);
  // round 5 (PD2's integration round): ?key= is offered as an access key only where it is one - not on a route that
  // owns a `key` parameter (GET /research/lookup?key=<research_key>; access-key-query.ts lists them)
  const r = await resolveCaller((n) => c.req.header(n), names, accessKeyFromQuery(c.req.method, c.req.path, new URL(c.req.url).searchParams), IDENTITY);
  if (!r.ok) {
    if (r.status === 403) console.error(`[open-brain] identity refused (403): ${r.error}`);
    return c.json({ error: r.error }, r.status);
  }
  c.set("caller" as never, r.caller as never);
  return await callerStore.run(r.caller, () => next());
});

function researchAuthed(c: { req: { header: (k: string) => string | undefined; url: string } }): boolean {
  const provided = c.req.header("x-brain-key") ||
    new URL(c.req.url).searchParams.get("key");
  return !!provided && provided === MCP_ACCESS_KEY && callerStore.getStore()?.lane === "full";
}

// GET /research/lookup?key=<research_key> — current synthesis row + staleness.
app.get("/research/lookup", async (c) => {
  if (!researchAuthed(c)) return c.json({ error: "unauthorized" }, 401);
  const key = c.req.query("key");
  if (!key) return c.json({ found: false });
  const client = await pool.connect();
  try {
    const r = await client.queryObject<{
      id: string; content: string; researched_on: string | null;
      volatility: string | null; revalidate_days: number | null;
      run_kind: string | null;
    }>(
      `SELECT id, content, researched_on, volatility, revalidate_days, run_kind
         FROM sources
        WHERE content_type='research_synthesis' AND research_key=$1
          AND retraction_committed_at IS NULL  -- D5 stage 1: a suppressed synthesis is never reused
        LIMIT 1`,
      [key],
    );
    if (r.rows.length === 0) return c.json({ found: false });
    const row = r.rows[0];
    let isStale = false, ageDays: number | null = null, dueDate: string | null = null;
    if (row.researched_on && row.revalidate_days != null) {
      const ro = new Date(row.researched_on);
      const due = new Date(ro.getTime() + row.revalidate_days * 86400000);
      const today = new Date();
      ageDays = Math.floor((today.getTime() - ro.getTime()) / 86400000);
      dueDate = due.toISOString().slice(0, 10);
      isStale = today > due;
    }
    // Grounding signal (Research Engine P2.3). The reuse path must NOT re-serve
    // a synthesis with no grounded claims (that is how a fabricated answer got
    // re-cached as fact). `grounded` = this synthesis has >=1 reusable claim
    // (grounded ∧ fresh ∧ >= confidence floor). Guarded: the claims layer is
    // additive (P1.5) and may not be applied yet — degrade to null, never 500.
    let groundedClaims: number | null = null, totalClaims: number | null = null;
    try {
      const g = await client.queryObject<{ grounded: bigint; total: bigint }>(
        `SELECT
           (SELECT count(*) FROM reusable_claims WHERE synthesis_id = $1) AS grounded,
           (SELECT count(*) FROM claims WHERE synthesis_id = $1 AND status='active') AS total`,
        [row.id],
      );
      groundedClaims = Number(g.rows[0]?.grounded ?? 0);
      totalClaims = Number(g.rows[0]?.total ?? 0);
    } catch { /* claims layer not applied yet — leave null (unknown) */ }
    return c.json({
      found: true, id: row.id, claim: row.content,
      researched_on: row.researched_on, volatility: row.volatility,
      revalidate_days: row.revalidate_days, run_kind: row.run_kind,
      is_stale: isStale, age_days: ageDays, due_date: dueDate,
      grounded_claims: groundedClaims, total_claims: totalClaims,
      // null = unknown (pre-migration); true/false once the claims layer exists.
      grounded: groundedClaims == null ? null : groundedClaims > 0,
    });
  } catch (err) {
    return c.json({ found: false, error: (err as Error).message }, 500);
  } finally {
    client.release();
  }
});

// POST /research/persist — supersede-in-place synthesis + provenance.
//
// Phase 3 (Integrated Knowledge System):
//   * C1 fix: per-source rows are dedup-and-relinked via
//     find_or_create_source (stable ids) instead of the old destructive
//     DELETE+INSERT, so thread_sources/session_sources FKs survive a
//     re-run. Sources accumulate (additive); nothing source-shaped is
//     deleted. The synthesis row still upserts in place.
//   * Every persist creates one `sessions` row (origin_tool='owui') and
//     links each gathered source via session_sources (provenance).
//   * If `thread_id` is supplied, each source is auto-linked to that
//     thread (link_type='automatic', confirmed). No thread_id => the
//     sources land in the unthreaded inbox (session only).
app.post("/research/persist", async (c) => {
  if (!researchAuthed(c)) return c.json({ error: "unauthorized" }, 401);
  let body: {
    research_key?: string; query?: string; claim?: string; synthesis?: string; kind?: string;
    volatility?: string; revalidate_days?: number; notebook?: string;
    thread_id?: string;   // active thread; absent => unthreaded inbox
    model?: string;       // originating model (provenance metadata)
    sources?: Array<{ url?: string; title?: string; content?: string; summary?: string; domain?: string }>;
    job_id?: string;      // rw-curator-filed: the research job; present => a typed 'filed' event commits WITH the filing
  };
  try { body = await c.req.json(); } catch { return c.json({ error: "bad json" }, 400); }
  const filedJob = parseFiledJobId(body.job_id);
  if (filedJob.error) return c.json({ error: filedJob.error }, 400);
  const key = body.research_key;
  const claim = (body.claim || "").trim();
  if (!key || !claim) return c.json({ error: "research_key and claim required" }, 400);
  // The synthesis row's CONTENT is the FULL detailed research result when the
  // caller provides it; `claim` is the short standalone summary, kept for the
  // topical embedding + cache display. Older callers that only send `claim`
  // still work (content falls back to claim).
  const content = (body.synthesis || "").trim() || claim;
  const threadId = (body.thread_id || "").trim() || null;

  const client = await pool.connect();
  try {
    await client.queryArray("BEGIN");
    // rw-report-isolation (operator 2026-11-02): "the final reports are user isolated" for an idea - the one report
    // that is private to its owner; its sources and the claims drawn from it stay shared. The rule is the database's
    // (research_job_report_owner, slot 390: the idea's branch, its refinery, a revision stamped with the job - never
    // the job's text). A row = an idea job: the report goes to research_private_reports, never a shared sources row,
    // and nothing this answers or records names it. No job id = not an idea job (an interactive or legacy caller).
    // A database without slot 390 fails the filing (never files an idea's report shared for want of the rule).
    // rw-personal-reports-private (slot 796): the rule also names a 'personal' request's owner; a personal job the
    // rule does not cover (a database without 796) is refused, nothing written (reportIsPrivate, research-filed.ts).
    let privateReport = false;
    if (filedJob.jobId) {
      try {
        privateReport = await reportIsPrivate(client, filedJob.jobId);
      } catch (e) {
        if (e instanceof PersonalReportUnruled) {
          await client.queryArray("ROLLBACK").catch(() => {});
          return c.json({ error: "personal_report_unruled", detail: e.message }, 409);
        }
        throw e;
      }
    }
    let synthesisId: string | null = null;
    if (privateReport) {
      await client.queryObject(
        `INSERT INTO public.research_private_reports
           (research_key, owner_sub, idea_id, job_id, title, content, claim, research_query, run_kind,
            volatility, revalidate_days, researched_on, metadata)
         SELECT $1, o.owner_sub, o.idea_id, $2::uuid, $3, $4, $5, $6, $7, $8, $9, CURRENT_DATE, $10::jsonb
           FROM public.research_job_report_owner($2::uuid) o
         -- round 2 (tester F1): one row per (key, owner, idea) - two users' ideas that read alike share a research_key,
         -- and one user's filing never overwrites, re-owns or links into another's; a re-run of the SAME idea
         -- supersedes its own row
         ON CONFLICT (research_key, (coalesce(owner_sub, '')), (coalesce(idea_id::text, ''))) DO UPDATE SET
           job_id = EXCLUDED.job_id, title = EXCLUDED.title, content = EXCLUDED.content, claim = EXCLUDED.claim,
           research_query = EXCLUDED.research_query, run_kind = EXCLUDED.run_kind, volatility = EXCLUDED.volatility,
           revalidate_days = EXCLUDED.revalidate_days, researched_on = CURRENT_DATE, updated_at = now(),
           -- as the shared row's supersede: the previous run's render keys go; and a superseded moved copy is no
           -- longer the moved row (the revert of slot 390 keeps it)
           metadata = (research_private_reports.metadata - 'prose_synthesis' - 'source_ids' - 'report_type') || EXCLUDED.metadata,
           migrated_source_id = NULL`,
        [
          key, filedJob.jobId, (body.query || "research").slice(0, 200), content, claim, body.query ?? null,
          body.kind ?? null, body.volatility ?? null, body.revalidate_days ?? null,
          JSON.stringify({ source: "deep-research", claim }),
        ],
      );
    } else {
    // Embed the short claim (focused, topical) — chunk-level retrieval over the
    // full content is handled separately by the chunk-embedding worker.
    const claimEmb = `[${(await getEmbedding(claim.slice(0, 1600))).join(",")}]`;
    // Supersede the synthesis row in place (unique partial index on research_key).
    const synth = await client.queryObject<{ id: string }>(
      `INSERT INTO sources
         (url, title, content, content_type, notebook, research_key,
          research_query, run_kind, volatility, revalidate_days,
          researched_on, fetched_at, embedding, metadata)
       VALUES (NULL, $1, $2, 'research_synthesis', $3, $4, $5, $6, $7, $8,
               CURRENT_DATE, now(), $9::vector, $10::jsonb)
       ON CONFLICT (research_key) WHERE content_type='research_synthesis'
       DO UPDATE SET content=EXCLUDED.content, notebook=EXCLUDED.notebook,
         research_query=EXCLUDED.research_query, run_kind=EXCLUDED.run_kind,
         volatility=EXCLUDED.volatility, revalidate_days=EXCLUDED.revalidate_days,
         researched_on=CURRENT_DATE, fetched_at=now(),
         embedding=EXCLUDED.embedding, updated_at=now(),
         -- Supersede drops the PREVIOUS run's render keys (prose/source_ids/
         -- report_type): the old prose no longer matches the new content, and
         -- stale source_ids would resolve [Source N] to the old run's uuids
         -- until the curator's follow-up stamp lands. The leaf falls back to
         -- the tagged content for the seconds in between.
         metadata=(COALESCE(sources.metadata,'{}'::jsonb)
                   - 'prose_synthesis' - 'source_ids' - 'report_type')
                  || EXCLUDED.metadata
       RETURNING id`,
      [
        (body.query || "research").slice(0, 200), content, body.notebook ?? null,
        key, body.query ?? null, body.kind ?? null,
        body.volatility ?? null, body.revalidate_days ?? null,
        claimEmb, JSON.stringify({ source: "deep-research", claim }),
      ],
    );
    synthesisId = synth.rows[0]?.id ?? null;
    }

    // One session per persist run (provenance: where did these come from?).
    // rw-curator-filed2: a resend for a job that is already filed reuses that filing's session (one sessions
    // row per job, not one per attempt); the curator's per-job lock serialises the attempts.
    let sessionId: string | null = null;
    if (filedJob.jobId) {
      const prior = await client.queryObject<{ id: string }>(
        `SELECT s.id::text AS id FROM public.research_job_events e JOIN sessions s ON s.id::text = e.payload ->> 'session_id'
          WHERE e.job_id = $1 AND e.type = 'filed'`, [filedJob.jobId]);
      sessionId = prior.rows[0]?.id ?? null;
    }
    if (!sessionId) {
      const sess = await client.queryObject<{ id: string }>(
        `INSERT INTO sessions (origin_tool, query_text, thread_id, metadata)
         VALUES ('owui', $1, $2, $3::jsonb)
         RETURNING id`,
        [
          body.query ?? null, threadId,
          JSON.stringify({ research_key: key, kind: body.kind ?? null, model: body.model ?? null }),
        ],
      );
      sessionId = sess.rows[0].id;
    }

    // Make the synthesis row a first-class MEMBER of its session + thread. Without
    // this the research_synthesis source is an orphan (findable only by
    // research_key), so it never surfaces in the notebook — the wiki compiler's
    // "## Deep Research" section is driven by thread membership. Linking it here
    // makes the originating AI synthesis appear (and be referenceable) under the
    // curator-resolved thread.
    if (synthesisId) {
      await client.queryObject(
        `INSERT INTO session_sources (session_id, source_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
        [sessionId, synthesisId],
      );
      if (threadId) {
        await client.queryObject(
          `SELECT link_source_to_thread($1, $2, 'automatic', NULL, 'confirmed')`,
          [threadId, synthesisId],
        );
      }
    }

    let written = 0;
    // Index-aligned with body.sources so [Source N] in the synthesis maps to
    // source_ids[N-1] (null = a source that was skipped/empty). The curator
    // uses this to resolve the synthesis's citations into claim→source
    // grounding edges (Research Engine P1.6/P2.1).
    const sourceIds: Array<string | null> = [];
    for (const s of (body.sources || [])) {
      const url = (s.url || "").trim();
      const content = (s.content || s.summary || "").trim();
      if (!url && !content) { sourceIds.push(null); continue; }
      const title = (s.title || s.domain || url || "source").slice(0, 300);
      // D5 item 4 (research-workbench P0): a tombstoned URL is refused at every door. The
      // sources gate would raise and roll back the whole persist; skip the one source instead,
      // record the attempt on its tombstone, and keep [Source N] alignment with a null.
      if (url) {
        const tomb = await client.queryObject<{ id: string | null }>(
          `SELECT public.contract_record_query_hit($1, $2, 'returned by a research run; persist skipped it') AS id`,
          [url, sessionId],
        );
        if (tomb.rows[0]?.id) { sourceIds.push(null); continue; }
      }
      const emb = `[${(await getEmbedding(`${title}\n\n${content}`.slice(0, 1600))).join(",")}]`;
      const provMeta = {
        source: "deep-research-source",
        research_key: key,
        originating_query: body.query ?? null,
        model: body.model ?? null,
        session_id: sessionId,
      };
      // C1: dedup-and-relink (stable id), never delete.
      const fc = await client.queryObject<{ id: string; was_duplicate: boolean }>(
        `SELECT * FROM find_or_create_source($1, $2, NULL, $3, 'web_article', $4, $5, $6::vector, $7::jsonb)`,
        [url || null, content, title, body.notebook ?? null, s.domain ?? null, emb, JSON.stringify(provMeta)],
      );
      const sid = fc.rows[0].id;
      // D5 stage 1: dedup can land on a SUPPRESSED row; it is never rewritten, linked or cited.
      const supp = await client.queryObject<{ s: boolean }>(
        `SELECT retraction_committed_at IS NOT NULL AS s FROM sources WHERE id = $1`, [sid],
      );
      if (supp.rows[0]?.s) { sourceIds.push(null); continue; }
      // Update content in place + (re)stamp research linkage & provenance.
      // (Nothing reads per-source rows by research_key except this writer,
      // so re-stamping a deduped row is safe — see /research/lookup.)
      await client.queryObject(
        `UPDATE sources SET
           content       = $2,
           title         = COALESCE(NULLIF($3,''), title),
           domain        = COALESCE($4, domain),
           research_key  = $5,
           research_query= $6,
           fetched_at    = now(),
           embedding     = $7::vector,
           content_hash  = COALESCE(content_hash, md5($2)),
           metadata      = COALESCE(metadata,'{}'::jsonb) || $8::jsonb
         WHERE id = $1`,
        [sid, content, title, s.domain ?? null, key, body.query ?? null, emb, JSON.stringify(provMeta)],
      );
      // Provenance link (session) — always.
      await client.queryObject(
        `INSERT INTO session_sources (session_id, source_id)
         VALUES ($1, $2) ON CONFLICT DO NOTHING`,
        [sessionId, sid],
      );
      // Thread auto-link — only when a thread is active.
      if (threadId) {
        await client.queryObject(
          `SELECT link_source_to_thread($1, $2, 'automatic', NULL, 'confirmed')`,
          [threadId, sid],
        );
      }
      sourceIds.push(sid);
      written++;
    }
    // rw-curator-filed: the 'filed' event commits in THIS transaction - no event without the filing, no
    // filing without the event (when the caller names its job). A missing job rolls the filing back.
    let filedEventId: number | null = null;
    if (filedJob.jobId) {
      if (!synthesisId && !privateReport) throw new Error("filed event: the synthesis row was not written");
      filedEventId = await recordFiledEvent(client, { jobId: filedJob.jobId, researchKey: key, synthesisId, sourcesWritten: written, threadId, sessionId });
    }
    await client.queryArray("COMMIT");
    return c.json({
      // null for an idea job: its report is private (and never its private id - this answer is stored on the job)
      synthesis_id: synthesisId,
      report: privateReport ? "private" : "shared",
      filed_event_id: filedEventId,
      sources_written: written,
      source_ids: sourceIds,   // index-aligned with body.sources ([Source N] => [N-1])
      session_id: sessionId,
      thread_id: threadId,
      threaded: !!threadId,
    });
  } catch (err) {
    await client.queryArray("ROLLBACK").catch(() => {});
    return c.json({ error: (err as Error).message }, 500);
  } finally {
    client.release();
  }
});

// --- Agent memory plane (memory-plane P1.2) ---------------------------------
// ONE call. The tool, its REST twin and all of its SQL live in agent-memory.ts; this file
// gains no agent-memory logic. That is the start of the modular split this 2000-line file
// needs, taken as new surface rather than as a risky refactor of what already works.
// Registered BEFORE the catch-all, or the MCP transport would swallow the REST route.
//
// Registered on the FULL lane only (fullLaneOnly), never on a personal / owui server: the personal lane
// (Open WebUI via openbrain-mcpo) can read personal-plane data, so it must not write memories
// this door stamps 'ops' (amp-owui-deny, operator D1 2026-10-06; mcp-lanes.ts).
registerAgentMemory(fullLaneOnly, app, {
  pool,
  getEmbedding,
  authed: (c) => researchAuthed(c as Parameters<typeof researchAuthed>[0]),
  // §1.1 door table: the INTERNAL lane (containers - agent-bridge, OB1 services) is
  // first-party and stamps exposure PER THE TAINT RULE. So the door's plane is 'ops', and
  // stampExposure demotes to 'personal' when the calling runtime reports taint or when the
  // content trips the PII heuristic. A writer cannot widen past this value; the only paths
  // out of it go narrower.
  //
  // The cloud door (:8061) is unaffected: it is default-deny and the agent-memory tools are
  // not on its allowlist. The ops door is a separate instance with its own forced value.
  doorExposure: "ops",
  // rw-mcp-identity: the memory's thought is its writer's (the full lane = the operator); no identity = refused
  ownerSub: () => callerStore.getStore()?.subject ?? null,
});

// Build one full-lane server at start: every registration is replayed once here, so a tool that cannot register fails
// the start (and the d5 binding test sees the registered tools) instead of the first request.
buildServer("full");

// --- MCP catch-all with Auth Check ---

app.all("*", async (c) => {
  // the identity middleware above already refused an unknown key (401) and forged identity (403)
  const lane = (c.get("caller" as never) as unknown as Caller).lane;

  if (lane !== "full" && c.req.method === "POST") {
    // A clear refusal before dispatch. The tools are not on a personal / owui server at all, so this
    // is the message, not the boundary: if the peek ever misses, the call still finds no tool.
    const body = await c.req.raw.clone().json().catch(() => null);
    const refusal = body ? personalLaneRefusal(body) : null;
    if (refusal) return c.json(refusal, 200);
  }

  const transport = new StreamableHTTPTransport();
  await buildServer(lane).connect(transport);
  return transport.handleRequest(c);
});

Deno.serve({ port: parseInt(Deno.env.get("PORT") || "8000", 10) }, app.fetch);
