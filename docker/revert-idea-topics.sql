-- ============================================================
-- Revert of init-idea-topics.sql (rw-idea-topics-first, slot 822): drops its trigger and its three functions. It changed no existing object,
-- so nothing else is restored; the more_jobs ids already written stay in the hand-backs' owner-only verdicts (inert: nothing
-- reads them once the function is gone). Re-runnable.
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -f revert-idea-topics.sql
-- Order: put the previous research-service and workbench images back FIRST (they do not call these functions), then this file,
-- and run it BEFORE 580's revert (review 1 N5): a 580 revert that dropped research_handbacks would take the withdraw trigger
-- with it but leave 822's functions dangling. The 570 / 667 reverts are independent (the guard is looked up per call).
-- ============================================================
BEGIN;
SET LOCAL lock_timeout = '10s';
DROP TRIGGER IF EXISTS trg_idea_handback_withdraw_more ON public.research_handbacks;
DROP FUNCTION IF EXISTS public.trg_idea_handback_withdraw_more();
DROP FUNCTION IF EXISTS public.idea_handback_jobs(TEXT, UUID);
DROP FUNCTION IF EXISTS public.idea_handback_add_jobs(UUID, INT, UUID[]);
COMMIT;
