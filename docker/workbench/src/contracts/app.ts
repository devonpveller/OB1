// The retrieval contract, assembled: one OpenAPIHono app whose routes ARE the OpenAPI
// document, so the document cannot list a call the service does not answer, or miss one it does.
import { newApp, type ContractDeps } from "./routes/http.ts";
import { registerAppendix } from "./routes/appendix.ts";
import { registerLifecycle } from "./routes/lifecycle.ts";
import { registerRefinery } from "./routes/refinery.ts";
import { registerReferences } from "./routes/references.ts";
import { registerSystem } from "./routes/system.ts";
import { registerPodcasts } from "./routes/podcasts.ts";
import { registerSessions } from "./routes/sessions.ts";
import { registerTrust } from "./routes/trust.ts";
import { registerCleanup } from "./routes/cleanup.ts";
import { registerLibrary } from "./routes/library.ts";
import { registerLibraryReports } from "./routes/library_reports.ts";
import { registerFlags } from "./routes/flags.ts";
import { registerPendingRefs } from "./routes/pending_refs.ts";
import { registerGaps } from "./routes/gaps.ts";
import { registerDismissals } from "./routes/dismissals.ts";
import { registerSuggestions } from "./routes/suggestions.ts";
import { registerSaved } from "./routes/saved.ts";
import { registerPodPins } from "./routes/pod_pins.ts";
import { registerDataExport } from "./routes/data_export.ts";
import { registerInlets } from "./routes/inlets.ts";
import { registerUploads } from "./routes/uploads.ts";
import { registerImportBatch } from "./routes/import_batch.ts";
import { registerImportOutcome } from "./routes/import_outcome.ts";
import { registerResearchStart } from "./routes/research_start.ts";
import { registerIdeaCapture } from "./routes/idea_capture.ts";
import { registerIdeaArchive } from "./routes/idea_archive.ts";
import { registerSourceReader } from "./routes/source_reader.ts";
import { registerClaimRead } from "./routes/claim_read.ts";
import { registerOwnThoughts } from "./routes/own_thoughts.ts";
import { tombstoneActorMask } from "./routes/actor_mask.ts";
import { registerPrivate } from "./routes/private.ts";
import { registerCast } from "./routes/cast.ts";
import { registerResearchRuns } from "./routes/research_runs.ts";
import { registerAttention } from "./routes/attention.ts";
import { registerInsights } from "./routes/insights.ts";

export const CONTRACT_VERSION = "0.4.0"; // 0.2.0: P2a reference records; 0.3.0: P4b running sessions + P7a podcasts; 0.4.0: P8a core panels (source-states, the lift rule) + the cleanup view (additive)

export function createContractApp(deps: ContractDeps) {
  const app = newApp();
  // rw-p8a2-cleanup round 3: a tombstone's eraser / lifter is named only to that user (routes/actor_mask.ts)
  app.use("*", tombstoneActorMask());
  registerAppendix(app, deps);
  registerLifecycle(app, deps);
  registerRefinery(app, deps);
  registerReferences(app, deps);
  registerSystem(app, deps);
  registerPodcasts(app, deps);
  registerSessions(app, deps);
  registerTrust(app, deps); // P3b: the trust panels' reads
  registerOwnThoughts(app, deps); // rwr-own-thoughts-search-api: my own thoughts, search (no MCP tool)
  registerCleanup(app, deps); // P8a (rw-p8a2-cleanup): the cleanup view
  registerLibrary(app, deps); // rwr-home round 4: the shared-library reads behind the Home library cards
  registerLibraryReports(app, deps); // rwr-lib-reports-api: research reports in the library (per caller; a private report is its owner's alone)
  registerFlags(app, deps); // rwr-flags-api: flag for cleanup (per user)
  registerPendingRefs(app, deps); // rwr-doc-toplace-api (slot 630): a document's "to place" queue (per user; no MCP tool)
  registerGaps(app, deps); // rwr-doc-gaps-api (slot 650): a person's document gaps and "research these"
  registerDismissals(app, deps); // rwr-cleanup (slot 710): "not again for this" on Cleanup (per user)
  registerSuggestions(app, deps); // rwr-cleanup-scan (slot 802): the caller's own cleanup suggestions + Scan again (proposals only; per user; no MCP tool)
  registerPodPins(app, deps); // rwr-pod-pins-api (slot 810): the caller's own pins on podcast episodes (private to the pinner; no MCP tool)
  registerSaved(app, deps); // rwr-saved (slot 791): the caller's own reading list and favourites (per user; no MCP tool)
  registerDataExport(app, deps); // rwr-data-export (slot 793): the caller's own data as a zip, made in the background (per user; no MCP tool)
  registerInlets(app, deps); // rwr-imports-server-api (slot 600): the caller's own inlet connections
  registerUploads(app, deps); // rwr-upload-sessions (slot 610): the caller's own large-file uploads in pieces
  registerImportOutcome(app, deps); // rwr-import-joinup: what an import turned into and connected to (read-only, per user; no MCP tool)
  registerImportBatch(app, deps); // rwr-import-batch-api (slot 794): many links / files, Library-only landing (per user; no MCP tool)
  registerPrivate(app, deps); // rw-owner-private-view (slot 480): the owner's private views (no MCP tool)
  registerResearchStart(app, deps); // rwr-research-start-api: POST /workbench/research and /research/preview
  registerIdeaCapture(app, deps); // rwr-idea-capture-api: POST /workbench/ideas (owner = the seam's subject)
  registerIdeaArchive(app, deps); // rwr-idea-archive-api: POST /workbench/ideas/{id}/archive and /reopen
  registerResearchRuns(app, deps); // rwr-research-runs (slot 640): the caller's own runs, archive / unarchive, the report as a document
  registerCast(app, deps); // rwr-cast-edit-api (slot 560): write presenters, voice links, teams and formats (per user; Q12 shared pool)
  registerInsights(app, deps); // rwr-ins-api-a: Library > Insights reads over the caller's own attention (per user; no MCP tool; no model)
  registerAttention(app, deps); // rwr-attention-api (slot 792): the caller's own opt-in, text-free attention tracking (per user; no MCP tool)
  registerSourceReader(app, deps); // rwr-source-reader-api: the source reader's read
  registerClaimRead(app, deps); // rw-claim-read: one claim by its id (no MCP tool)
  app.openAPIRegistry.registerComponent("securitySchemes", "brainKey", {
    type: "apiKey", in: "header", name: "X-Brain-Key",
    description: "the shared secret the door injects (the viewer's /workbench forwarder; G7); the browser never holds it",
  });
  return app;
}

export function openApiDocument(app: ReturnType<typeof createContractApp>) {
  return app.getOpenAPIDocument({
    openapi: "3.0.3",
    info: {
      title: "Open Brain retrieval contract",
      version: CONTRACT_VERSION,
      description: "The typed retrieval contract every panel and MCP client reads the knowledge base " +
        "through (research-workbench P0). The API owns record states; every enumerated kind is a " +
        "registry (x-registry), never a closed list.",
    },
    security: [{ brainKey: [] }],
  });
}
