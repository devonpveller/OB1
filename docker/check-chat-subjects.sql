-- check-chat-subjects.sql - rwr-chat-subjects-api (slot 800): does the room table take the new subject kinds, and only those?
-- Read-only; prints counts only, never an id, an owner, a title or a text.
--   psql -X -A -t -q -f check-chat-subjects.sql
-- Lines: "check: <what>=<count>" for each rule, then "check: OK" or "check: FAIL (<rules>)".
-- Rules: 340 and 800 are applied (the room table exists and its subject kind check is the wide one: the six kinds, no more);
-- no room has a kind outside the six; no library room has a subject other than the nil uuid; the room store is still
-- service-role only (row-level security on, no grant to PUBLIC); the entries still cascade from their room.
DO $$
DECLARE
  bad TEXT[] := ARRAY[]::TEXT[];
  n BIGINT;
  def TEXT;
BEGIN
  IF to_regclass('public.workspace_rooms') IS NULL THEN
    RAISE NOTICE 'check: slot 340 is not applied';
    RAISE NOTICE 'check: FAIL (340 not applied)';
    RETURN;
  END IF;

  SELECT pg_get_constraintdef(c.oid) INTO def FROM pg_constraint c
   WHERE c.conrelid = 'public.workspace_rooms'::regclass AND c.conname = 'workspace_rooms_subject_kind_check';
  n := CASE WHEN def IS NOT NULL
             AND def ~ 'idea' AND def ~ 'session' AND def ~ 'document' AND def ~ 'library' AND def ~ 'choice' AND def ~ 'source'
             AND (SELECT count(*) FROM regexp_matches(def, '''[a-z]+''', 'g')) = 6 THEN 1 ELSE 0 END;
  RAISE NOTICE 'check: wide_kind_check=%', n; IF n <> 1 THEN bad := array_append(bad, 'wide_kind_check'); END IF;

  SELECT count(*) INTO n FROM public.workspace_rooms WHERE subject_kind NOT IN ('idea', 'session', 'document', 'library', 'choice', 'source');
  RAISE NOTICE 'check: rooms_outside_kinds=%', n; IF n <> 0 THEN bad := array_append(bad, 'rooms_outside_kinds'); END IF;

  SELECT count(*) INTO n FROM public.workspace_rooms WHERE subject_kind = 'library' AND subject_id <> '00000000-0000-0000-0000-000000000000'::uuid;
  RAISE NOTICE 'check: library_rooms_off_nil=%', n; IF n <> 0 THEN bad := array_append(bad, 'library_rooms_off_nil'); END IF;

  SELECT count(*) INTO n FROM pg_class WHERE oid IN ('public.workspace_rooms'::regclass, 'public.workspace_room_entries'::regclass) AND relrowsecurity;
  RAISE NOTICE 'check: rls_on=%', n; IF n <> 2 THEN bad := array_append(bad, 'rls_on'); END IF;

  SELECT count(*) INTO n FROM pg_class cl, aclexplode(cl.relacl) a
   WHERE cl.oid IN ('public.workspace_rooms'::regclass, 'public.workspace_room_entries'::regclass) AND a.grantee = 0;
  RAISE NOTICE 'check: public_grants=%', n; IF n <> 0 THEN bad := array_append(bad, 'public_grants'); END IF;

  SELECT count(*) INTO n FROM pg_constraint c
   WHERE c.conrelid = 'public.workspace_room_entries'::regclass AND c.contype = 'f'
     AND c.confrelid = 'public.workspace_rooms'::regclass AND c.confdeltype = 'c';
  RAISE NOTICE 'check: entries_cascade=%', n; IF n <> 1 THEN bad := array_append(bad, 'entries_cascade'); END IF;

  IF array_length(bad, 1) IS NULL THEN RAISE NOTICE 'check: OK';
  ELSE RAISE NOTICE 'check: FAIL (%)', array_to_string(bad, ', '); END IF;
END $$;
