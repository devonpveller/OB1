// What a job says once its item is in the shared library (rw-imports-any-place). The job knows it from its item: landed_kind 'shared' and
// landed_id are written in the transaction that shares the source (repo.recordShared), so a job that failed after that never says that nothing
// was shared, and Retry only does the adding: it reads, scores and shares nothing again (runner.ts).
export const AFTER_SHARE = {
  notAttached: "it is in the shared library, but adding it to your document or idea did not finish",
  noTarget: "it is in the shared library, but the document or idea it was also to land in is no longer there",
  unknown: "it is in the shared library; whether it was also added to your document or idea is not known",
  withdrawn: "it was shared, and has been removed from the shared library since",
} as const;

// SQL: did the item of job $job land in the shared library?
export const LANDED_SHARED = (job: string) =>
  `EXISTS (SELECT 1 FROM public.import_batch_items ls WHERE ls.job_id = ${job} AND ls.landed_kind = 'shared' AND ls.landed_id IS NOT NULL)`;

// SQL: the reason a job shows. A text that says "it is in the shared library" stops being true when the source is withdrawn there, so it is
// decided at the read (j = the job, i = its item).
export const SHOWN_ERROR = (j: string, i: string) =>
  `CASE WHEN ${j}.status = 'failed' AND ${i}.landed_kind = 'shared' AND NOT EXISTS (SELECT 1 FROM public.sources sx WHERE sx.id = ${i}.landed_id
     AND public.source_lifecycle_state(sx.retraction_committed_at, sx.unlinked_at) = 'active') THEN '${AFTER_SHARE.withdrawn}' ELSE ${j}.error END`;
