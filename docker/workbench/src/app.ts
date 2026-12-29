// The app itself (every router, every middleware), importable without serving: main.ts serves it;
// the lab isolation sweep (src/documents/isolation_sweep_test.ts) enumerates its routes from here.
// openbrain-workbench — the browser-facing read/write API behind the Quartz
// viewer (D-A). Deno + Hono, internal PORT=8000, reached same-origin through the
// wiki viewer's /workbench/* forwarder (prefix-PRESERVING — §2.3), which injects
// the door key as X-Brain-Key (rw-identity-harden: the portal Caddy route that
// once did this is removed).
//
// Architecture (G9): Hono SUB-ROUTERS per resource over a thin
// service → repository layering. Routes are PREFIX-INCLUSIVE (mounted under
// /workbench) to match the prefix-preserving forwarder. DB writes go
// through withTransaction (repository, G8); reads may use PostgREST.
//
// Kept OFF the MCP server + cloud-gateway (8-tool contract) so the
// multipart/upload/auth surface stays isolated (plan §2.1).
//
// Routers land per phase:
//   /workbench/health      — P0 (this skeleton)
//   /workbench/notebooks   — P2
//   /workbench/notes       — P3
//   /workbench/sources     — P4
//   /workbench/import      — P5  (+ /workbench/jobs)
//   /workbench/grounding   — P6
//   /workbench/contract/*  — research-workbench P0: the typed retrieval contract
//                            (src/contracts/; GET /openapi.json is its document)
//   /workbench/documents   — research-workbench P2b: user documents (D12) - the documents tree,
//                            the listing record, references, the refinery from the document
//   /workbench/workspace   — research-workbench P2b: the title bar bell's acknowledgement
//   /workbench/exports     — research-workbench P6b: the caller's own gated export runs (the export panel)
//   /workbench/rooms       — research-workbench rw-p8a3-room: the caller's research rooms and their scoped chat
//   /workbench/ideas       — research-workbench rw-p8a4-ideas: idea edit, research now, the accreting draft (owner-checked SQL functions)
//                            (chat IS the room; inference through LiteLLM under the 'workbench-chat' key, off when blank)
//   /workbench/settings    — research-workbench rw-settings-store: the Settings panel - my settings (the user tier)
//                            and, for an admin, the shared ones (the admin tier = contract_settings); slot 400
//   /workbench/intake      — research-workbench P5a: the intake and queue panel (rw-p5a-intake)
//   /workbench/auth        — rw-identity: who am I, admin impersonation and its audit log (sign-in
//                            is Authentik forward-auth at the edge; inert without WORKSPACE_FORWARD_AUTH_*)
import { Hono } from "hono";
import { requireKey } from "./middleware/auth.ts";
import { noStoreAfter, privateNoStore } from "./middleware/private_no_store.ts";
import { identitySeam, seamDeps } from "./middleware/identity.ts";
import { authRouter } from "./routes/auth.ts";
import { ownerScope } from "./middleware/owner-scope.ts";
import { bodyLimit } from "./middleware/body_limit.ts";
import { internalError } from "./middleware/errors.ts";
import { health } from "./routes/health.ts";
import { notebooks } from "./routes/notebooks.ts";
import { notes } from "./routes/notes.ts";
import { sources, sourceCommit } from "./routes/sources.ts";
import { imports, jobsRouter, retryImport, callExtract } from "./routes/import.ts";
import { addTarget, fileTypeOf, insertAddJob, intakeRouter } from "./intake/routes.ts";
import { actingFor, type AddDeps, runAdd } from "./intake/pipeline.ts";
import { uploadLimits } from "./uploads/limits.ts";
import { uploadStore } from "./uploads/store.ts";
import { uploadSessions } from "./uploads/sessions.ts";
import { researchIntakeFetch } from "./intake/research_fetch.ts";
import { gateClient } from "./fetch-gate/client.ts";
import { importBatchService } from "./batch/service.ts";
import { httpFileScorer, unavailableFileScorer } from "./batch/file_score.ts";
import { BATCH_JOB_SQL, batchJobArgs, insertBatchOfOneFile, isWhoSees, WHO_SEES_ASK } from "./batch/repo.ts";
import { importTargets } from "./batch/target.ts";
import { runBatchJob, runJobs } from "./batch/runner.ts";
import { ingestSource } from "./repositories/import.ts";
import { config } from "./config.ts";
import { dropPayload } from "./repositories/import.ts";
import { insertJobWithPayload, readPayload } from "./util/upload_store.ts";
import { INTAKE_MAX_FILE_BYTES } from "./middleware/body_limit.ts";
import { grounding } from "./routes/grounding.ts";
import { exporter } from "./routes/export.ts";
import { exportsRouter } from "./routes/exports.ts";
import { runStore } from "./export/runs.ts";
import { identityOf } from "./middleware/identity.ts";
import { noteRefs } from "./routes/note-refs.ts";
import { noteHistory, noteCommit } from "./routes/note-history.ts";
import { search } from "./routes/search.ts";
import { graph } from "./routes/graph.ts";
import { nav } from "./routes/nav.ts";
import { documentsRouter, workspaceRouter } from "./routes/documents.ts";
import { documentsLifecycleRouter } from "./routes/documents_lifecycle.ts";
import { documentsVersionsRouter } from "./routes/documents_versions.ts";
import { documentsChangesRouter } from "./routes/documents_changes.ts";
import { ideaScheduleRouter } from "./routes/idea-schedule.ts";
import { roomsRouter } from "./routes/rooms.ts";
import { ideasRouter } from "./ideas/routes.ts";
import { settingsRouter } from "./settings/routes.ts";
import { refetchClient, researchClient } from "./documents/clients.ts";
import { createContractApp, openApiDocument } from "./contracts/app.ts";
import { contractDeps } from "./contracts/wiring.ts";
import { createDocument, DocError, readDocument } from "./documents/repo.ts";
import { gapQueue } from "./documents/gap_queue.ts";
import type { RefineryDeps } from "./documents/refinery.ts";
import { textCheckRouter } from "./textcheck/routes.ts";
import type { Identity } from "./middleware/identity.ts";
import { ownDocumentsReader } from "./data_export/documents.ts";
import { privateViewsMode } from "./identity/private_view.ts";
import { INTAKE_CONTENT_TYPES, isIntakeContentType } from "./intake/content_types.ts";
import { topicsMaxAgeFromEnv } from "./contracts/logic/topics_cache.ts";

// deno-postgres returns BIGINT columns (e.g. entities.id, thoughts.id) as JS
// BigInt, which JSON.stringify cannot serialize → every response carrying one
// would 500. Make BigInt serialize as a number globally (all our ids are well
// under 2^53). One line, app-wide.
(BigInt.prototype as unknown as { toJSON: () => number }).toJSON = function (this: bigint) {
  return Number(this);
};

export const app = new Hono();

// Health is unauthenticated (Docker healthcheck + overlay connectivity proof).
// Exposed both at the bare path (internal healthcheck) and the prefix-inclusive
// path (what the browser reaches through the viewer).
app.route("/health", health);
app.route("/workbench/health", health);

// The retrieval contract's OpenAPI document. Bare path unauthenticated like /health (internal
// only: the service is never host-published except the loopback debug port); the
// prefix-inclusive path is what the viewer forwards, behind the key gate below.
// rwr-research-start-api: the start's owner-checked document read is injected here (documents/repo.ts stays out of
// the contract's module graph: it pulls config.ts, which reads DB_* at import time)
const cbase = contractDeps();
const cdeps = {
  ...cbase,
  // rwr-research-runs: "open the report as a document" writes ONE new document in the caller's own folder
  createOwnDocument: async (input: { title: string; body: string; fields: Record<string, string> }, who: Identity) => {
    const d = await createDocument({ db: cbase.db, reg: cbase.registry }, { title: input.title, body: input.body, fields: input.fields }, who);
    return { path: d.path };
  },
  // rwr-data-export: the caller's own documents with their versions, for their data export
  exportDocuments: ownDocumentsReader({ db: cbase.db, reg: cbase.registry }),
  readOwnDocument: async (path: string, who: Identity) => {
    try {
      const d = await readDocument({ db: cbase.db, reg: cbase.registry }, path, who);
      return { path: d.path, content: d.content };
    } catch (e) {
      if (e instanceof DocError) return null; // another user's or a missing one: the same 404 upstream
      throw e;
    }
  },
  queueGapResearch: gapQueue((): RefineryDeps => docDeps), // rwr-doc-gaps-api
};
// rwr-cleanup-scan: what the nightly scan (main.ts) and "Scan again" run with: the gate client, the workbench's own embedding key, the D15 scorer
export const scanDeps = { db: cdeps.db, registry: cdeps.registry, gateFetch: cdeps.gateFetch, privateEmbed: cdeps.privateEmbed ?? null, scorer: cdeps.scorer, limits: cdeps.scanLimits };
// research-workbench P2b: the documents API shares the contract's database seam and registry reader.
export const docDeps = { db: cdeps.db, reg: cdeps.registry, embed: cdeps.embed, chunk: cdeps.chunk, research: researchClient(), refetch: refetchClient() };
// rwr-upload-sessions: the caller's large-file uploads in pieces, on the workbench's own volume (UPLOAD_DIR), handed to the
// intake add path below (the same target, type and job write as POST /workbench/intake/add) once complete and verified
const intakeFetch = researchIntakeFetch();
const intakeExtract = async (bytes: Uint8Array, filename: string) => {
  const ex = await callExtract(bytes, filename);
  return { markdown: ex.markdown, title: ex.title };
};
export const uploadCfg = uploadLimits();
export const uploads = uploadSessions({
  db: cdeps.db, store: uploadStore(uploadCfg.dir), limits: uploadCfg,
  intake: {
    target: async (who, t) => {
      // rw-imports-any-place: who_sees makes the file a batch of one, which may land in the library (no target); without it, the add's rules
      if (t.who_sees && !isWhoSees(t.who_sees)) return { status: 400, body: { error: WHO_SEES_ASK } };
      const where = t.who_sees && !t.refinery_id && !t.path ? { refineryId: null, docPath: null } : await addTarget(cdeps.db, who, t.refinery_id, t.path);
      if ("refusal" in where) return where.refusal;
      if (t.content_type && !isIntakeContentType(t.content_type)) {
        return { status: 415, body: { error: `not a declared content type: ${t.content_type}`, content_types: INTAKE_CONTENT_TYPES } };
      }
      return where;
    },
    fileType: (name, head, declared) => {
      const r = fileTypeOf(name, head, declared);
      return "refusal" in r ? r.refusal : r;
    },
    insertJob: async (t, who, f) =>
      isWhoSees(f.whoSees)
        ? { id: await insertBatchOfOneFile(t, who, f.whoSees, f.filename, f.refineryId || f.docPath ? { refinery_id: f.refineryId, doc_path: f.docPath } : null), status: "queued" }
        : await insertAddJob(t, who, { url: null, filename: f.filename, refineryId: f.refineryId, docPath: f.docPath, declared: f.declared }),
    run: (jobId) => {
      runAdd(addDeps(), jobId).catch((e) =>
        console.error(`[uploads] add ${jobId}:`, (e as Error).message));
    },
  },
});
// rwr-import-batch-api (slot 794): many links or files, landing in the person's Library only. Every link goes to the search gate's
// /v1/fetch (WORKBENCH_GATE_URL, WORKBENCH_GATE_KEY: the import route's own client) and nowhere else; "everyone" passes the contract's
// admission call and the D15 score before it lands (batch/runner.ts).
const batchRunDeps = {
  db: cdeps.db, gate: gateClient(), extract: intakeExtract, ingest: ingestSource, reg: cdeps.registry, scorer: cdeps.scorer,
  target: importTargets(docDeps),
  // a file that came in pieces has no payload row: its bytes are the finished upload's (as the add pipeline reads them)
  readPayload: async (jobId: string) => (await readPayload(jobId)) ?? (await uploads.payloads.payloadOf(jobId)),
  dropPayload: async (jobId: string) => {
    await dropPayload(jobId);
    await uploads.payloads.held(jobId);
  },
  // rw-import-file-score: a file for Everyone is scored by the research service's file-score door (the D15 scorer's address and key); unset = nothing is shared
  // (RESEARCH_FILE_SCORER_URL / _KEY override them when a lab points the file score at its own stub; unset = the D15 scorer's)
  fileScorer: (Deno.env.get("RESEARCH_FILE_SCORER_URL") || Deno.env.get("RESEARCH_SCORER_URL")) && (Deno.env.get("RESEARCH_FILE_SCORER_KEY") || Deno.env.get("RESEARCH_SCORER_KEY"))
    ? httpFileScorer((Deno.env.get("RESEARCH_FILE_SCORER_URL") || Deno.env.get("RESEARCH_SCORER_URL"))!, (Deno.env.get("RESEARCH_FILE_SCORER_KEY") || Deno.env.get("RESEARCH_SCORER_KEY"))!)
    : unavailableFileScorer,
};
export const batchRun = (jobId: string) => runBatchJob(batchRunDeps, jobId);
// the add pipeline: it runs an Only me add itself and hands every other batch job to the batch runner
function addDeps(): AddDeps {
  return { db: cdeps.db, rdeps: docDeps, fetch: intakeFetch, extract: intakeExtract, uploads: uploads.payloads, runBatchJob: batchRun };
}
export const importBatch = importBatchService({
  db: cdeps.db, maxFileBytes: INTAKE_MAX_FILE_BYTES, fileScorer: batchRunDeps.fileScorer, ingest: ingestSource,
  // rw-override-pool-fix: an answer to an override request needs up to 3 pooled connections (transaction, match, landing), so the pool holds at most this many
  answerSlots: Math.max(1, Math.floor(config.db.poolSize / 3)),
  insertFileJob: async (who, filename, bytes, batchId, target) =>
    (await insertJobWithPayload<{ id: string }>(BATCH_JOB_SQL, batchJobArgs(who, null, filename, batchId, target), filename, bytes)).id,
  target: async (who, refineryId, path) => {
    const where = await addTarget(cdeps.db, await actingFor({ owner_sub: who.sub, actor_sub: who.actor, actor_name: who.name }), refineryId, path);
    return "refusal" in where ? { status: where.refusal.status, error: String(where.refusal.body.error) } : { refinery_id: where.refineryId, doc_path: where.docPath };
  },
  run: (jobIds) => { runJobs(batchRunDeps, jobIds, 3, (id) => runAdd(addDeps(), id)).catch((e) => console.error("[batch] run:", (e as Error).message)); },
});
// rw-discover-topics-speed: GET contract/library/topics answers from one shared list at most this old (logic/topics_cache.ts)
const contract = createContractApp({ ...cdeps, uploads, importBatch, topicsMaxAgeMs: topicsMaxAgeFromEnv(Deno.env.get("WORKBENCH_TOPICS_MAX_AGE_MS")), topicsWarm: true });
const contractDoc = openApiDocument(contract);
app.get("/openapi.json", (c) => c.json(contractDoc));

// rw-identity: which keys open the door, and the sign-in (both from the environment; a half-configured
// sign-in, or one without its own door key, refuses to start - src/identity/forward_auth.ts, keys.ts)
export const seam = seamDeps(cdeps.db);

// Everything else requires the door-injected secret (G7). The gate is
// registered before the resource routers so it runs first in the chain.
// rw-private-sources-list: no-store on every answer of the per-person private routes, refusals of the two gates below included
app.use("/workbench/*", privateNoStore());
app.use("/workbench/export/*", noStoreAfter()); // rwr-doc-details-export: a document's export and the person's runs are never cached
app.use("/workbench/exports/*", noStoreAfter());
app.use("/workbench/*", requireKey(seam.ring));
// research-workbench P2b: the identity seam - the ONE place that resolves who the request's user is
// (src/middleware/identity.ts); user front-end state is read and written for that identity only.
// rw-identity2: with forward-auth configured the identity is the request's verified Authentik token (a
// browser without a valid one gets 401 bar /workbench/auth/me and health), and an admin's
// impersonating requests are audited before they run.
app.use("/workbench/*", identitySeam(seam));
// round 2 (tester attempt 1 F1-F6): the owner scope - every request naming a documents/ path must be
// the caller's own, and every JSON response is walked for another user's document or refinery id
// (src/middleware/owner-scope.ts). Before every router, so no route can skip it.
// rw-body-size-stall: the body cap runs first, so an oversized write is answered 413 before anything reads it.
app.use("/workbench/*", bodyLimit());
app.use("/workbench/*", ownerScope(cdeps.db));

// Resource sub-routers (prefix-inclusive). Added per phase.
app.route("/workbench/notebooks", notebooks); // P2
app.route("/workbench/notes", notes); // P3
app.route("/workbench/sources", sources); // P4
app.route("/workbench/source-commit", sourceCommit); // P4.7 — compile-time revision commit
app.route("/workbench/import", imports); // P5 (single upload route; P6 grounding too)
app.route("/workbench/jobs", jobsRouter(cdeps.db)); // P5 (rw-p5a-intake: the subject's own jobs only)
// research-workbench P5a (rw-p5a-intake): the intake and queue panel - the import, add, chunk, extract and
// entity queues, their retry and cancel, and the one add path (the panel's general and contextual adds and
// the OWUI inlet); a link is fetched through the research service's proxy-bound fetch only
app.route("/workbench/intake", intakeRouter({
  db: cdeps.db, rdeps: docDeps, fetch: intakeFetch, retryImport, extract: intakeExtract, uploads: uploads.payloads, runBatchJob: batchRun,
}));
app.route("/workbench/grounding", grounding); // P6
app.route("/workbench/export", exporter); // P3.5 — pandoc note export
app.route("/workbench/exports", exportsRouter(runStore(cdeps.db), identityOf)); // research-workbench P6b — the caller's own gated export runs
app.route("/workbench/note-refs", noteRefs); // P3.5 — note reference list
app.route("/workbench/note-history", noteHistory); // P4.7 — note git revisions
app.route("/workbench/note-commit", noteCommit); // P4.7 — commit-now / compile-catch
app.route("/workbench/search", search); // wiki-dynamic-index P3 — DB-backed wiki search
app.route("/workbench/graph", graph); // wiki-dynamic-index — page-scoped graph neighbourhood
app.route("/workbench/nav", nav); // research-workbench P1b — the explorer, one folder at a time (forwards to the viewer)
app.route("/workbench/documents", documentsLifecycleRouter(docDeps)); // rwr-docs-lifecycle-api — unarchive, delete forever, empty trash, the removal trail (literal paths, before the wildcard-free documents router)
app.route("/workbench/documents", documentsVersionsRouter(docDeps)); // rwr-doc-versions-api - numbered versions, named snapshots, restore a version, compare (literal paths)
app.route("/workbench/documents", documentsChangesRouter(docDeps)); // rwr-doc-changes-api (slot 790) - proposed changes: create from a full text, decide per part, merge, discard (literal paths)
app.route("/workbench/documents", documentsRouter(docDeps)); // research-workbench P2b — user documents (D12)
app.route("/workbench/text-check", textCheckRouter()); // rw-research-text-check - private details in a text before it becomes internet searches; starts nothing
app.route("/workbench/workspace", workspaceRouter(cdeps.db)); // research-workbench P2b — the bell's acknowledgement
app.route("/workbench/idea-schedule", ideaScheduleRouter(cdeps.db)); // rw-idea-schedule - when research on my ideas starts; research now
app.route("/workbench/rooms", roomsRouter({ db: cdeps.db, embed: cdeps.embed, privateEmbed: cdeps.privateEmbed, docs: { db: cdeps.db, reg: cdeps.registry } })); // rw-p8a3-room - the research room (per user) and its scoped chat
app.route("/workbench/ideas", ideasRouter({ db: cdeps.db, embed: cdeps.embed })); // rw-p8a4-ideas - idea edit / research now / draft through the owner-checked functions
app.route("/workbench/settings", settingsRouter({ db: cdeps.db, reg: cdeps.registry, mountsRoot: cdeps.mountsRoot })); // rw-settings-store - my settings, and the shared ones (admins)
app.route("/workbench/auth", authRouter({ // rw-identity — who am I, impersonation, the audit log
  db: cdeps.db, fa: seam.fa, mode: seam.fa ? "forward-auth" : seam.cfg.header ? "header" : "default",
  privateViews: cdeps.privateView ? privateViewsMode(cdeps.privateView) : "off",
  importBatch, // rw-import-admin-override — an admin's request to share a kept-private file (the uploader answers it)
}));
app.get("/workbench/openapi.json", (c) => c.json(contractDoc)); // research-workbench P0
app.route("/", contract); // research-workbench P0 — /workbench/contract/* (paths are absolute)

app.notFound((c) => c.json({ error: "not found" }, 404));
// rw-identity-harden (F-h): the answer carries no request URL, exception message or stack
app.onError(internalError);

