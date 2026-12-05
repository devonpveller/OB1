// One batch job, end to end (rwr-import-batch-api). A job is a row of import_jobs with a batch_id; this is what runs it.
//
//   queued -> fetching   a LINK, through the search gate's /v1/fetch ONLY (fetch-gate/client.ts: the workbench never fetches a
//                        user's link itself, never through the research service's proxy, never direct)
//          -> extracting a FILE's bytes (kept with the job row), through the workbench's extractor, as the file import does
//          -> done       landed in the Library, by the batch's WHO SEES:
//                          only_me   a library_private_items row for the owner: no refinery, no document, in no table a shared
//                                    reader reads. A URL the library has a tombstone for is refused here as a held add is.
//                          everyone  the SAME admission gate a research source passes: the contract's admission call (a tombstoned
//                                    address comes back only through its reopen rules) and the D15 credibility score against its
//                                    floor (the user_provided term counts ZERO for admission, so a person's own file or page
//                                    does not skip the floor). An item the gate would refuse is refused here (failed, with the
//                                    reason); a gate that cannot answer refuses too: nothing is shared on a guess. What clears
//                                    it lands in the shared library as the file import does (find_or_create_source).
//          -> failed      with ONE fixed or gate-given reason; a cancel while queued / fetching / extracting stops it.
// Everything a person is told about a job is a fixed text or the gate's allow-listed one: another service's words go to the log.
import type { Db } from "../contracts/db.ts";
import type { RegistryReader } from "../contracts/registry.ts";
import type { AdmissionScorer } from "../contracts/logic/reopen.ts";
import { admission } from "../contracts/repo/lifecycle.ts";
import { tombstoneForUrl } from "../contracts/repo/sources.ts";
import { type GateFetch, GateRefusal, GateUnavailable, isGateError } from "../fetch-gate/client.ts";
import { fileContentType, type IntakeContentType } from "../intake/content_types.ts";
import type { Extract } from "../intake/pipeline.ts";
import * as repo from "./repo.ts";

export type ReadPayload = (jobId: string) => Promise<{ filename: string; bytes: Uint8Array } | null>;
export type Ingest = (o: {
  markdown: string; title: string; contentType: string; url?: string | null; metadata?: Record<string, unknown>;
}) => Promise<{ sourceId: string; chunkCount: number; wasDuplicate: boolean }>;

export interface BatchRunDeps {
  db: Db;
  gate: GateFetch;
  extract: Extract;
  readPayload: ReadPayload;
  dropPayload: (jobId: string) => Promise<void>;
  ingest: Ingest;
  reg: RegistryReader;
  scorer: AdmissionScorer;
  log?: (m: string) => void;
}

// What a failed batch job records (fixed text; the gate's own reason is passed through only from its allow-list)
export const FAIL = {
  tombstoned: "refused: this address was removed from the library and comes back only through its reopen rules",
  unreadable: "the file could not be read",
  type: "a file add is a PDF or a saved web page",
  empty: "no readable text in it",
  gone: "the file is gone; add it again",
  fetch: "the link could not be fetched",
  failed: "it could not be added to the Library",
  notScored: "refused by the admission gate: it could not be scored, so it is not shared (add it as Only me, or try again later)",
  moved: "the job moved on",
} as const;
export const belowFloor = (value: number | null, floor: number | null) =>
  `refused by the admission gate: scored ${value} against a floor of ${floor}, so it is not shared with everyone (add it as Only me to keep it)`;

async function advance(db: Db, id: string, to: string, from: string[]): Promise<boolean> {
  return (await db.query(`UPDATE public.import_jobs SET status = $2 WHERE id = $1::uuid AND status = ANY($3) RETURNING id`, [id, to, from])).length > 0;
}
async function fail(db: Db, id: string, why: string): Promise<void> {
  await db.query(`UPDATE public.import_jobs SET status = 'failed', error = $2 WHERE id = $1::uuid AND status <> 'cancelled'`, [id, why.slice(0, 400)]);
}

// The decision "everyone" makes before it lands anything: PURE over the two answers it needs.
export type EveryoneDecision = { admit: true; readmittedSourceId?: string } | { admit: false; reason: string };
export async function everyoneGate(
  deps: Pick<BatchRunDeps, "db" | "reg" | "scorer">,
  c: { url: string | null; title: string; content: string; content_type: string },
): Promise<EveryoneDecision> {
  if (c.url) {
    const d = await admission(deps.db, deps.reg, deps.scorer, { url: c.url, path: "intake", candidate: { title: c.title, content: c.content, content_type: c.content_type } });
    if (!d.admits) return { admit: false, reason: `refused by the admission gate: ${d.reason}`.slice(0, 400) };
    if (d.source_id) return { admit: true, readmittedSourceId: d.source_id }; // a tombstoned page the gate let back in is already a source
  }
  const s = await deps.scorer.score({ url: c.url ?? "", title: c.title, content: c.content, content_type: c.content_type });
  if (!s.available || s.value === null || s.floor === null) return { admit: false, reason: FAIL.notScored };
  if (s.value < s.floor) return { admit: false, reason: belowFloor(s.value, s.floor) };
  return { admit: true };
}

export async function runBatchJob(deps: BatchRunDeps, jobId: string): Promise<void> {
  const db = deps.db;
  const row = await repo.runRow(db, jobId);
  if (!row || row.status !== "queued") return;
  const log = deps.log ?? ((m) => console.error(m));
  try {
    let title: string, content: string, contentType: IntakeContentType | "web_article";
    let metadata: Record<string, unknown>;
    if (row.url) {
      if (!(await advance(db, jobId, "fetching", ["queued"]))) return;
      const page = await deps.gate(row.url); // the ONE fetch: the search gate
      title = page.title ?? row.url;
      content = page.text;
      contentType = "web_article";
      metadata = { batch: { id: row.batch_id }, fetch: page.provenance, media_type: page.mediaType };
      if (!content.trim()) return void await fail(db, jobId, FAIL.empty);
    } else {
      const p = await deps.readPayload(jobId);
      if (!p) return void await fail(db, jobId, FAIL.gone);
      const type = fileContentType(p.filename, p.bytes);
      if (!type) return void await fail(db, jobId, FAIL.type);
      if (!(await advance(db, jobId, "extracting", ["queued"]))) return;
      const ex = await deps.extract(p.bytes, p.filename).catch(() => null);
      if (!ex?.markdown?.trim()) return void await fail(db, jobId, FAIL.unreadable);
      title = ex.title || p.filename;
      content = ex.markdown;
      contentType = type;
      metadata = { batch: { id: row.batch_id }, file: p.filename };
    }
    if (!(await advance(db, jobId, "holding", ["fetching", "extracting"]))) return;
    const url = row.url;
    if (row.who_sees === "only_me") {
      if (url && await tombstoneForUrl(db, url)) return void await fail(db, jobId, FAIL.tombstoned);
      const key = url ? await repo.keyOf(db, url) : null;
      const id = await repo.insertPrivateItem(db, row, { url, url_key: key, title, content, content_type: contentType, metadata });
      await repo.markLanded(db, row, "own_private", id);
    } else {
      const d = await everyoneGate(deps, { url, title, content, content_type: contentType });
      if (!d.admit) return void await fail(db, jobId, d.reason);
      const sourceId = d.readmittedSourceId ??
        (await deps.ingest({ markdown: content, title, contentType, url, metadata })).sourceId;
      await repo.markLanded(db, row, "shared", sourceId);
    }
    await deps.dropPayload(jobId).catch(() => {});
  } catch (e) {
    if (e instanceof GateRefusal) return void await fail(db, jobId, e.reason);
    if (e instanceof GateUnavailable) return void await fail(db, jobId, e.message);
    if (isGateError(e)) return void await fail(db, jobId, FAIL.fetch);
    log(`[batch] job ${jobId} failed: ${String((e as Error)?.message ?? e).slice(0, 500)}`);
    await fail(db, jobId, FAIL.failed);
  }
}

// Run a batch's jobs a few at a time (the gate takes up to 80 s a link; the workbench's one thread must stay free)
export async function runJobs(deps: BatchRunDeps, jobIds: string[], width = 3): Promise<void> {
  const queue = [...jobIds];
  const worker = async () => {
    for (let id = queue.shift(); id; id = queue.shift()) {
      await runBatchJob(deps, id).catch((e) => (deps.log ?? console.error)(`[batch] job ${id}: ${(e as Error).message}`));
    }
  };
  await Promise.all(Array.from({ length: Math.min(width, jobIds.length) }, worker));
}
