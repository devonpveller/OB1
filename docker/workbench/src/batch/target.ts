// A batch item that lands in one of the person's documents or ideas (rw-imports-any-place). WHO SEES IT is the batch's (import_batches.who_sees);
// WHERE IT LANDS is the job's own (import_jobs.refinery_id or doc_path). A job with a target carries no batch_id (the database refuses both on
// one row, import_jobs_batch_landing_check): its batch is found through its item (import_batch_items.job_id). The landing itself is
// documents/refinery.ts, the path a single add takes; this file only turns its refusals into the two the runner knows.
import { NotFound, Conflict } from "../contracts/repo/lifecycle.ts";
import { type HeldInput, SourceWithdrawn } from "../contracts/repo/ideas.ts";
import * as refinery from "../documents/refinery.ts";
import { DocError } from "../documents/repo.ts";
import { actingFor } from "../intake/pipeline.ts";
import type { RunRow } from "./repo.ts";

export class TargetRefused extends Error {
  constructor(public why: "gone" | "removed_address" | "withdrawn") {
    super(why);
    this.name = "TargetRefused";
  }
}

export interface TargetDeps {
  // is the document or idea still there and the person's own? (asked before anything is shared)
  check(row: RunRow): Promise<void>;
  // private: held in the target for its owner; answers the held source's id
  hold(row: RunRow, input: HeldInput): Promise<string>;
  // shared: the shared source becomes a source of the target too
  attach(row: RunRow, sourceId: string): Promise<void>;
}

export const hasTarget = (r: { refinery_id?: string | null; doc_path?: string | null }): boolean => !!(r.refinery_id || r.doc_path);

const known = (e: unknown): never => {
  if (e instanceof Conflict) throw new TargetRefused("removed_address"); // addHeld's one conflict: the address has a tombstone
  if (e instanceof SourceWithdrawn) throw new TargetRefused("withdrawn"); // the shared source went between its sharing and the adding
  if (e instanceof DocError ? e.status === 404 : e instanceof NotFound) throw new TargetRefused("gone"); // another DocError is not about the place
  throw e;
};

export function importTargets(deps: refinery.RefineryDeps): TargetDeps {
  const at = (r: RunRow) => ({ refinery_id: r.refinery_id, doc_path: r.doc_path });
  return {
    async check(row) {
      const who = await actingFor(row);
      try {
        if (row.doc_path) await refinery.importDocument(deps.db, row.doc_path, who);
        else if (!(await deps.db.query(`SELECT 1 FROM public.ideas WHERE id = $1::uuid AND owner_sub = $2`, [row.refinery_id, who.sub])).length) throw new TargetRefused("gone");
      } catch (e) {
        known(e);
      }
    },
    async hold(row, input) {
      return await refinery.holdImport(deps, at(row), input, await actingFor(row)).catch(known);
    },
    async attach(row, sourceId) {
      await refinery.attachImport(deps, at(row), sourceId, await actingFor(row)).catch(known);
    },
  };
}
