// The batch service the routes call (rwr-import-batch-api): start a batch of links or of files, list the caller's batches, read one.
// WHO comes from the identity seam alone (the route hands `who` in); a request body never names a user. Nothing here fetches.
import type { Db } from "../contracts/db.ts";
import { fileContentType } from "../intake/content_types.ts";
import { checkAll, MAX_BATCH_LINES } from "./lines.ts";
import { planLinks, type PlannedItem } from "./plan.ts";
import * as repo from "./repo.ts";
import { type FileScorer, fileVerdict } from "./file_score.ts";
import type { Ingest } from "./runner.ts";
import { type BatchWho, isWhoSees, WHO_SEES_ASK, type WhoSees } from "./repo.ts";

export const MAX_BATCH_FILES = 20;
export const NO_SUCH_BATCH = "no such batch";

export class BatchRefused extends Error {
  constructor(public status: 400 | 404 | 409 | 413 | 422 | 503, message: string) {
    super(message);
    this.name = "BatchRefused";
  }
}

export interface BatchFile {
  name: string;
  bytes: Uint8Array;
}
export interface BatchServiceDeps {
  db: Db;
  // a file's job row and its bytes, saved together off the request thread (util/upload_store.ts insertJobWithPayload)
  insertFileJob: (who: BatchWho, filename: string, bytes: Uint8Array, batchId: string) => Promise<string>;
  // start the jobs (fire and forget: the answer does not wait for a fetch)
  run: (jobIds: string[]) => void;
  maxFileBytes: number;
  // rw-import-file-score: the file scorer and the shared landing, for a re-judgement that clears (absent: re-judging is not configured)
  fileScorer?: FileScorer;
  ingest?: Ingest;
  newId?: () => string;
}

export interface ImportBatchService {
  startLinks(who: BatchWho, whoSees: unknown, text: unknown): Promise<repo.BatchView>;
  startFiles(who: BatchWho, whoSees: unknown, files: BatchFile[]): Promise<repo.BatchView>;
  list(who: BatchWho): Promise<{ batches: repo.BatchSummary[] }>;
  get(who: BatchWho, id: string): Promise<repo.BatchView>;
  rescore(who: BatchWho, id: string, position: number, reason: unknown): Promise<repo.BatchItemView>;
}

export const RESCORE = {
  none: "nothing to re-judge here: only a file kept as Only me, with re-judgements left, can be",
  reason: "say why it deserves more: a reason of up to 1000 characters",
  screen: "the reason you gave, or the file, tries to instruct a reader, so it was not re-judged",
  notScored: "it could not be re-judged just now; nothing changed (try again later)",
} as const;

export const FILE_REASONS = {
  type: "a file add is a PDF or a saved web page: this file is neither",
  big: (max: number) => `the file is larger than ${max} bytes`,
  name: "the file has no usable name",
} as const;

// the one name a file is shown by: its own, with no folder in it
export const cleanName = (n: unknown): string | null => {
  const s = typeof n === "string" ? n.trim() : "";
  return s && s.length <= 255 && !/[\/\\\u0000-\u001f]/.test(s) && s !== "." && s !== ".." ? s : null;
};

export function importBatchService(deps: BatchServiceDeps): ImportBatchService {
  const { db } = deps;
  const askWho = (v: unknown): WhoSees => {
    if (!isWhoSees(v)) throw new BatchRefused(400, WHO_SEES_ASK);
    return v;
  };
  return {
    async startLinks(who, whoSees, text) {
      const sees = askWho(whoSees);
      if (typeof text !== "string" || !text.trim()) throw new BatchRefused(400, "paste at least one link");
      const checked = checkAll(text);
      if (!checked.length) throw new BatchRefused(400, "paste at least one link");
      if (checked.length > MAX_BATCH_LINES) {
        throw new BatchRefused(400, `at most ${MAX_BATCH_LINES} links to a batch: this paste has ${checked.length}; split it`);
      }
      const plan: PlannedItem[] = await planLinks(checked, {
        keyOf: (u) => repo.keyOf(db, u),
        existing: (keys) => repo.existingCopies(db, who.sub, keys),
        newId: deps.newId ?? (() => crypto.randomUUID()),
      });
      const { batchId, jobIds } = await db.tx(async (t) => {
        const batchId = await repo.createBatch(t, who, "links", sees);
        return { batchId, jobIds: await repo.recordLinkPlan(t, who, batchId, plan) };
      });
      deps.run(jobIds);
      return (await repo.getBatch(db, who.sub, batchId))!;
    },
    async startFiles(who, whoSees, files) {
      const sees = askWho(whoSees);
      if (!files.length) throw new BatchRefused(400, "choose at least one file");
      if (files.length > MAX_BATCH_FILES) throw new BatchRefused(400, `at most ${MAX_BATCH_FILES} files to a batch: this has ${files.length}; split it`);
      const batchId = await repo.createBatch(db, who, "files", sees);
      const jobIds: string[] = [];
      let n = 0;
      for (const f of files) {
        n++;
        const name = cleanName(f.name);
        if (!name) { await repo.recordLeftOutFile(db, batchId, n, "(unnamed file)", FILE_REASONS.name); continue; }
        if (f.bytes.byteLength > deps.maxFileBytes) { await repo.recordLeftOutFile(db, batchId, n, name, FILE_REASONS.big(deps.maxFileBytes)); continue; }
        if (!fileContentType(name, f.bytes)) { await repo.recordLeftOutFile(db, batchId, n, name, FILE_REASONS.type); continue; }
        const jobId = await deps.insertFileJob(who, name, f.bytes, batchId);
        await repo.recordFileJob(db, batchId, n, name, jobId);
        jobIds.push(jobId);
      }
      deps.run(jobIds);
      return (await repo.getBatch(db, who.sub, batchId))!;
    },
    async list(who) {
      return { batches: await repo.listBatches(db, who.sub) };
    },
    async get(who, id) {
      const b = await repo.getBatch(db, who.sub, id);
      if (!b) throw new BatchRefused(404, NO_SUCH_BATCH);
      return b;
    },
    // A person says why a file kept as Only me deserves more; the scorer re-judges the file with that reason in hand, against the
    // content. The reason alone raises nothing: only what the file's own text bears out moves the score (research service). A new score
    // at or above the floor, a clean screen and no other person's text matching: the file is promoted to the shared library.
    async rescore(who, id, position, reason) {
      const said = typeof reason === "string" ? reason.trim() : "";
      if (!said || said.length > 1000) throw new BatchRefused(400, RESCORE.reason);
      if (!deps.fileScorer || !deps.ingest) throw new BatchRefused(503, "re-judging is not configured on this workbench");
      const head = await repo.getBatch(db, who.sub, id);
      if (!head) throw new BatchRefused(404, NO_SUCH_BATCH);
      const row = Number.isInteger(position) ? await repo.rescoreRow(db, who.sub, id, position) : null;
      if (!row) {
        if (!head.items.some((i) => i.position === position)) throw new BatchRefused(404, NO_SUCH_BATCH);
        throw new BatchRefused(409, RESCORE.none);
      }
      const v = fileVerdict(await deps.fileScorer.score({ title: row.title, content: row.content, content_type: row.content_type, uploader_reason: said })
        .catch(() => ({ available: false, value: null, floor: null, version: null, screen: "error", signals: [], reason_judged: "none" })));
      if (v.kind === "not_scored") throw new BatchRefused(503, RESCORE.notScored);
      // a flagged file or reason, and a text another person holds privately, are ONE answer (the upload path's): the same 200, the same record with
      // no number, the same sentence; nothing tells them apart, and the item cannot be re-judged again
      if (v.kind === "screen_failed" || (v.kind === "clear" && await repo.matchesOtherOwner(db, who.sub, row.content))) {
        if (!(await repo.recordChecks(db, row.item_id, said))) throw new BatchRefused(409, RESCORE.none);
      } else if (v.kind === "clear") {
        const rec = { value: v.value, floor: v.floor, version: v.version, factors: v.signals };
        const src = await deps.ingest({ markdown: row.content, title: row.title, contentType: row.content_type, url: null, metadata: {} });
        if (!(await repo.promote(db, row, src.sourceId, { decision: "shared", reason_code: "cleared", ...rec }, said))) throw new BatchRefused(409, RESCORE.none);
      } else if (!(await repo.recordRescore(db, row.item_id, { decision: "kept_private", reason_code: "kept_private", value: v.value, floor: v.floor, version: v.version, factors: v.signals }, said))) {
        throw new BatchRefused(409, RESCORE.none);
      }
      const after = (await repo.getBatch(db, who.sub, id))!.items.find((i) => i.position === position);
      return after!;
    },
  };
}

