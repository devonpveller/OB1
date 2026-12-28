// Route plumbing shared by every contract operation: the dependency bag, response validation
// (a handler cannot send a shape its schema does not describe), and one error mapping.
import type { Context } from "hono";
import { changeAuthor } from "../../identity/author.ts";
import { OpenAPIHono, type RouteConfig, z } from "../deps.ts";
import type { Db } from "../db.ts";
import type { RegistryReader } from "../registry.ts";
import { UnregisteredValue } from "../registry.ts";
import type { AdmissionScorer } from "../logic/reopen.ts";
import { BadRequest } from "../logic/scope.ts";
import { Conflict, Forbidden, NotFound } from "../repo/lifecycle.ts";
import { SelectorRefused } from "../repo/references.ts";
import { ErrorBody } from "../schemas/common.ts";

export interface ContractDeps {
  db: Db;
  registry: RegistryReader;
  scorer: AdmissionScorer;
  embed: (text: string) => Promise<number[]>;
  chunk: (text: string) => string[];
  mountsRoot: string;
  streamPollMs: number;
  log: (msg: string) => void;
  // P7a: where a render request is handed to openbrain-podcast (POST {"request_id"}); "" = inert
  podcastRenderUrl?: string;
  podcastRenderKey?: string; // sent as X-Brain-Key to the render service (WORKBENCH_KEY)
  // rwr-voices: a few seconds of one voice link, voiced by openbrain-podcast (logic/sample.ts); absent = the stated 503
  sampleVoice?: (v: { route: string; voice: string; speed: number }) => Promise<Uint8Array>;
  // rw-owner-private-view: the private search's query embedder (the workbench's own key, no fallback); null = off
  privateEmbed?: ((text: string) => Promise<number[]>) | null;
  // rw-owner-private-view: who may see the private views (the identity mode; identity/private_view.ts)
  privateView?: import("../../identity/private_view.ts").PrivateViewConfig;
  // rwr-research-start-api: the signed-in owner's document (documents/repo.ts readDocument), or null for another
  // user's / a missing one. Injected by src/app.ts, never imported here: documents/repo.ts pulls config.ts (DB_* read
  // at import) into the contract's module graph (see repo/trust.ts ownedDocument). Absent = every document is null.
  // rwr-research-runs: a new document in the signed-in owner's own folder (documents/repo.ts createDocument), injected the same way
  createOwnDocument?: (input: { title: string; body: string; fields: Record<string, string> }, who: import("../../middleware/identity.ts").Identity) => Promise<{ path: string }>;
  readOwnDocument?: (path: string, who: import("../../middleware/identity.ts").Identity) => Promise<{ path: string; content: string } | null>;
  // rwr-doc-gaps-api: queue ONE gap-kind research run for a document of the signed-in owner, through the existing
  // research path (documents/refinery.ts queueResearch, local model, the workspace caller key). Injected by src/app.ts
  // for the same reason as readOwnDocument; absent = the stated 503.
  queueGapResearch?: (path: string, query: import("../../textcheck/rule.ts").Reviewed, who: import("../../middleware/identity.ts").Identity) => Promise<import("../../textcheck/start.ts").Accepted>;
  // rwr-upload-sessions: the caller's upload sessions (src/uploads/sessions.ts), built by src/app.ts with the intake add path
  // injected; absent = the upload routes answer 503
  uploads?: import("../../uploads/sessions.ts").UploadSessions;
  // rwr-import-batch-api: the caller's import batches (src/batch/service.ts), built by src/app.ts; absent = the batch routes answer 503
  importBatch?: import("../../batch/service.ts").ImportBatchService;
  // rwr-cleanup-scan: the cleanup scan's dead-link checks go through the search gate's client (fetch-gate/client.ts) and nothing else;
  // absent = the scan skips them ("gate_unavailable"). The scan embeds with privateEmbed (the workbench's own key) and scores with scorer.
  gateFetch?: import("../../fetch-gate/client.ts").GateFetch;
  scanLimits?: { linkChecks?: number; rescores?: number }; // the operator's load knobs (logic/suggestions.ts limitsFromEnv)
  // rwr-data-export: the caller's own documents with their versions (documents/ module; injected by src/app.ts for the same reason as
  // readOwnDocument). Absent = the export's documents file is empty.
  exportDocuments?: (sub: string) => Promise<import("../../data_export/catalog.ts").ExportDocument[]>;
  // rw-discover-topics-speed: the oldest the shared topics list may be, in ms (logic/topics_cache.ts); src/app.ts passes
  // WORKBENCH_TOPICS_MAX_AGE_MS (default 300 000). Absent = no list: every topics read runs the statement (the integration tests' apps).
  topicsMaxAgeMs?: number;
  // and true = keep that list warm from start (a refresh now, then every half bound: logic/topics_cache.ts start()); src/app.ts only
  topicsWarm?: boolean;
  // rw-topics-pool-bound: the Db the topics list loads through, built per load on the abandon signal (wiring.ts: poolDb(pool, signal));
  // absent = the shared deps.db (a test app)
  topicsDb?: (signal: AbortSignal) => Db;
}

export const PREFIX = "/workbench/contract";

export function newApp() {
  return new OpenAPIHono({
    defaultHook: (result, c) => {
      if (!result.success) {
        return c.json({ error: "invalid request", detail: { issues: result.error.issues } }, 400);
      }
    },
  });
}

export type ContractApp = ReturnType<typeof newApp>;

// Register one operation. The route config is the OpenAPI document; the handler is typed
// loosely because every response is validated against its schema at run time by send(), which
// is stricter than the compile-time response typing (it also catches extra keys on strict
// shapes such as the D12 document listing).
// deno-lint-ignore no-explicit-any
export function op(app: ContractApp, route: RouteConfig, handler: (c: any) => Response | Promise<Response>) {
  // deno-lint-ignore no-explicit-any
  (app.openapi as any)(route, handler);
}

// What the wire carries: timestamps as ISO strings, BIGINT as numbers (all ids here are far
// below 2^53). Validation runs on THIS, so the schema describes the bytes a panel receives.
export function wire(data: unknown): unknown {
  return JSON.parse(JSON.stringify(data, (_k, v) => typeof v === "bigint" ? Number(v) : v));
}

// Validate before sending: the contract owns the shape, so a drifted handler is a 500 here,
// never a surprise in a panel.
export function send<S extends z.ZodTypeAny>(c: Context, schema: S, data: unknown, status = 200) {
  const r = schema.safeParse(wire(data));
  if (!r.success) {
    console.error("[contract] response violates its schema:", JSON.stringify(r.error.issues).slice(0, 800));
    return c.json({ error: "contract_violation", detail: { issues: r.error.issues } }, 500);
  }
  return c.json(r.data as never, status as never);
}

// `quiet`: for a route whose errors can quote a claim or a source (a runtime or database message may hold the value it choked
// on): the log then gets the error's name and the database's code, never its message.
export function fail(c: Context, err: unknown, opts: { quiet?: boolean } = {}) {
  if (err instanceof NotFound) return c.json({ error: err.message }, 404);
  if (err instanceof Forbidden) return c.json({ error: err.message }, 403);
  if (err instanceof Conflict) return c.json({ error: err.message, detail: err.detail }, 409);
  if (err instanceof BadRequest) return c.json({ error: err.message }, 400);
  if (err instanceof UnregisteredValue) {
    return c.json({ error: err.message, detail: { registry: err.registry, value: err.value } }, 422);
  }
  if (err instanceof SelectorRefused) return c.json({ error: err.message, detail: { rule: "reference" } }, 422);
  const pg = (err as { fields?: { code?: string; message?: string } })?.fields;
  if (pg?.code === "OBT01") return c.json({ error: "tombstoned", detail: { message: pg.message } }, 409);
  // P2a: the reference rule (init-references.sql triggers) - no quote, a missing required
  // selector, an unregistered kind, a target that is not a source
  if (pg?.code === "OBR01") return c.json({ error: pg.message ?? "reference refused", detail: { rule: "reference" } }, 422);
  // A value the database cannot cast (a non-uuid id on a path or in a query parameter: 22P02
  // invalid_text_representation, 22007/22008 bad datetimes, 22003 out of range, 22021 an invalid byte sequence such as a NUL) is the caller's
  // error: 400, and the body carries no database text (rw-p0-contract2 attempt 2, tester finding N3).
  if (pg?.code && ["22P02", "22007", "22008", "22003", "22021"].includes(pg.code)) {
    return c.json({ error: "invalid request: a parameter is not a valid value for its type" }, 400);
  }
  // Anything else is logged here and answered without its text: the database's or the runtime's
  // message never reaches a caller (the cloud door included).
  if (opts.quiet) console.error(`[contract] error: ${(err as Error)?.name ?? "unknown"}${pg?.code ? ` (database ${pg.code})` : ""}`);
  else console.error("[contract] error:", (err as Error)?.message ?? err);
  return c.json({ error: "internal" }, 500);
}

const errorContent = (description: string) => ({ content: { "application/json": { schema: ErrorBody } }, description });

export const errors = {
  400: errorContent("invalid request"),
  404: errorContent("not found"),
  409: errorContent("refused by the lifecycle (the body says why)"),
  422: errorContent("a value is not a key of its registry, or a reference the selector rule refuses"),
  500: errorContent("internal error or a response that violated its schema"),
};

export function json<S extends z.ZodTypeAny>(schema: S, example: unknown, description: string) {
  return { content: { "application/json": { schema, example } }, description };
}

export function body<S extends z.ZodTypeAny>(schema: S, example: unknown) {
  return { content: { "application/json": { schema, example } }, required: true };
}

// The actor of a contract write: the seam's signed-in user or edge identity, else the fallback
// (src/identity/author.ts; edge-b5-portal-retire: never a client-sent Remote-User / X-Forwarded-User).
export function authorOf(c: Context, fallback?: string): string | null {
  return changeAuthor(c, fallback || null);
}
