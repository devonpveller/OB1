-- ============================================================
-- The REST door asks who is calling (research-workbench rw-rest-door-auth). Slot 450.
--
-- Before this file, openbrain-rest (Caddy) stripped every credential and PostgREST ran every request as
-- its anonymous role, service_role: any process on the stack host or the open-brain network read every
-- table and ran every function, owner arguments included (idea_capture(p_owner ...), setting_get(p_owner
-- ...), user_setting_set(p_owner ...)). This file is the database half of the fix:
--   * the door's callers get one role each (ob_rest_<caller>, NOLOGIN NOINHERIT, never a member of
--     service_role), holding only what that caller's code does through the door (the inventory in
--     findings/rw-rest-door-auth.md); a new table or function is on no door role until someone grants it;
--   * PostgREST logs in as ob_rest_authenticator (LOGIN NOINHERIT), a member of the door roles ONLY, so a
--     validly signed token naming service_role, postgres, ob_app_memory or anon cannot switch to it
--     (compose drops PGRST_DB_ANON_ROLE, so a request without a token reaches no role at all);
--   * no door role can run a function that takes an owner argument; the two door callers that read a
--     setting call rest_setting_get(p_key), which takes the owner from the token's verified `sub`;
--   * EXECUTE is revoked from PUBLIC on every function in schema public (extension functions included),
--     and postgres's default privileges stop granting it to PUBLIC. Every non-door role that could run a
--     function before keeps it: the grants it got through PUBLIC are re-granted to it directly, GENERATED
--     from the catalog (pg_proc ACLs and role membership), so the file is correct whichever of slot 440
--     (inlet_*) and this one lands first.
-- service_role keeps every privilege it has (ob_app_memory and ob_plane_personal reach it over direct
-- Postgres: the workbench, research, refinery, curator, workers, MCP). Nothing here reads or moves a row.
--
-- LATER SLOTS AND THE DOOR (rw-rest-door-auth review R2). A slot after 450 adds what a door caller needs to THE DOOR
-- MAP below (section 4) - never by its own GRANT to an ob_rest_* role: every run of this file takes each door role's
-- grants away and grants again from the map, so a direct grant does not survive a re-run. A map line for an object a
-- later slot creates carries that slot's number (`slot` column): it is skipped (NOTICE) until the object exists, and
-- the chain's last mount (990, this file again) grants it on a fresh volume; on live, re-run this file after the slot.
--
-- OWNER ARGUMENTS (section 5). No door role may run a function that takes an owner - an argument of the owner family
-- (owner, owner_id, owner_sub, sub, subject, user, user_id, user_sub, requester, requester_sub, actor, actor_sub, each with
-- or without p_), or one of the named owner functions - EXCEPT
--   * a pure predicate: returns boolean (not a set), is IMMUTABLE, and is not SECURITY DEFINER. It answers a question
--     about the value it is given (a CHECK's "is this owner well formed"). This trusts the CATALOG FLAGS: a function that
--     lies (declared IMMUTABLE, reads or writes a table) still runs as the caller (INVOKER), so it gains a door role
--     nothing beyond that role's own table grants and RLS; review of the map line is the control for that;
--   * a named function whose family-shaped argument is not a person: post_research_notification(... p_subject ...)
--     (a notification's subject line).
-- And for a SECURITY DEFINER function (round 6, D3) the test is a substring one with no exemption: no argument whose
-- name CONTAINS owner, sub, user, uid, requester or actor.
--
-- LATER SLOTS ON LIVE (round 6): live had 440 and 470 applied BEFORE this file (2026-11-20), a fresh volume runs 440,
-- 450, 460, 470, then 990 (this file again). Both orders end in the same door grants (lab case 10): 470 grants nothing
-- to a door role itself, and every 440 / 470 object is either a map line below or deliberately on no door role.
--
-- The authenticator's password is not in this file: it is set out of band from OB_REST_AUTHENTICATOR_PASSWORD
-- (OB1/docker/rest-door/mint-rest-tokens.ps1 -SetAuthenticatorPassword; the ob_pantry / ob_app_memory way).
-- Idempotent: a re-run recomputes the door grants and re-grants nothing new. Fresh volume: slot 450. Live:
-- psql -f (seconds; lock_timeout 10s below), then the password, then the callers' code, then the door switch
-- (test plan, Live deploy). Revert: revert-rest-door-auth.sql (puts every function ACL back from the archive).
-- ============================================================

BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL search_path = pg_catalog, public;

-- ------------------------------------------------------------
-- 0. The archive (not in PostgREST's schemas): every public function's ACL before the first run of this file,
--    and every grant this file made in place of PUBLIC's - the revert's input.
-- ------------------------------------------------------------
CREATE SCHEMA IF NOT EXISTS rest_door;
REVOKE ALL ON SCHEMA rest_door FROM PUBLIC;

CREATE TABLE IF NOT EXISTS rest_door.fn_acl_before (
    signature  TEXT PRIMARY KEY,            -- oid::regprocedure::text
    public_had BOOLEAN NOT NULL,            -- PUBLIC could EXECUTE it (an explicit =X or the NULL default)
    proacl     TEXT,                        -- the ACL as it was (NULL = the default)
    taken_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS rest_door.regrants (
    signature TEXT NOT NULL,
    role_name TEXT NOT NULL,
    PRIMARY KEY (signature, role_name)
);
-- round 5 (F-3): the oid of the function object the stand-in was granted on. A restore recreates every function (a
-- NEW oid), so a stand-in missing from a function whose oid moved is given back; one missing from the SAME function
-- object was revoked on purpose and stays revoked.
ALTER TABLE rest_door.regrants ADD COLUMN IF NOT EXISTS fn_oid OID;
-- round 6 (delta review D1): the oid of the ROLE it was granted to. A role created outside the chain (ob_app_memory,
-- ob_pantry's login, ...) that is dropped and created again - a rebuilt cluster, a restore into a fresh one - is a NEW
-- role object: its stand-ins are given back, as for a function whose oid moved.
ALTER TABLE rest_door.regrants ADD COLUMN IF NOT EXISTS role_oid OID;
REVOKE ALL ON ALL TABLES IN SCHEMA rest_door FROM PUBLIC;

-- first run only: the before-state. A function created later (slot 440 landing second) is not in it; its
-- PUBLIC grant (if its file made one) is handled the same way below and recorded as it is revoked.
INSERT INTO rest_door.fn_acl_before (signature, public_had, proacl)
SELECT p.oid::regprocedure::text,
       EXISTS (SELECT 1 FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
                WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE'),
       p.proacl::text
  FROM pg_proc p
 WHERE p.pronamespace = 'public'::regnamespace
ON CONFLICT (signature) DO NOTHING;

-- ------------------------------------------------------------
-- 1. Roles. Cluster-wide; NOLOGIN NOINHERIT for the callers, LOGIN NOINHERIT for PostgREST's login.
-- ------------------------------------------------------------
DO $$
DECLARE
  r TEXT;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ob_rest_authenticator') THEN
    CREATE ROLE ob_rest_authenticator LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOREPLICATION;
  END IF;
  ALTER ROLE ob_rest_authenticator LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOREPLICATION;
  FOREACH r IN ARRAY ARRAY['ob_rest_wiki', 'ob_rest_viewer', 'ob_rest_entity', 'ob_rest_digest', 'ob_rest_podcast',
                           'ob_rest_gmail_pull', 'ob_rest_gmail_prune', 'ob_rest_import'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('CREATE ROLE %I NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOREPLICATION', r);
    END IF;
    EXECUTE format('ALTER ROLE %I NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOREPLICATION', r);
  END LOOP;
END $$;

-- The authenticator is a member of the door roles and of nothing else: whatever membership it was given
-- (by hand, by a past run) is taken away first, so a token can only ever name a door role.
DO $$
DECLARE
  m RECORD;
BEGIN
  FOR m IN SELECT r.rolname FROM pg_auth_members a JOIN pg_roles r ON r.oid = a.roleid
            WHERE a.member = 'ob_rest_authenticator'::regrole::oid AND r.rolname !~ '^ob_rest_(wiki|viewer|entity|digest|podcast|gmail_pull|gmail_prune|import)$' LOOP
    EXECUTE format('REVOKE %I FROM ob_rest_authenticator', m.rolname);
  END LOOP;
END $$;
GRANT ob_rest_wiki, ob_rest_viewer, ob_rest_entity, ob_rest_digest, ob_rest_podcast, ob_rest_gmail_pull, ob_rest_gmail_prune,
      ob_rest_import
   TO ob_rest_authenticator;

-- ------------------------------------------------------------
-- 2. rest_setting_get(p_key): a setting read for the owner the TOKEN names, of a key the token's ROLE may read.
--    PostgREST puts the verified claims in request.jwt.claims (and has switched to the claim's role); a door role
--    has no way to set that GUC itself (no SQL, no function that sets one). The key allow-list is each caller's
--    `setting` lines in section 4 (rest_door.setting_keys): a key prefix per role, and only USER-tier keys - an
--    admin-tier key (the shared store) is never readable from the door.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS rest_door.setting_keys (
    role_name  TEXT NOT NULL,
    key_prefix TEXT NOT NULL CHECK (key_prefix ~ '^[a-z][a-z0-9_]*\.$'),
    PRIMARY KEY (role_name, key_prefix)
);
REVOKE ALL ON rest_door.setting_keys FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.rest_setting_get(p_key TEXT)
RETURNS JSONB
LANGUAGE plpgsql STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_claims JSONB;
  v_sub TEXT;
  v_role TEXT;
BEGIN
  BEGIN
    v_claims := current_setting('request.jwt.claims', true)::jsonb;
  EXCEPTION WHEN others THEN
    v_claims := NULL;
  END;
  v_sub := NULLIF(btrim(COALESCE(v_claims ->> 'sub', '')), '');
  v_role := COALESCE(v_claims ->> 'role', '');
  IF v_sub IS NULL OR v_sub ILIKE 'service:%' THEN
    RAISE EXCEPTION 'rest_setting_get: the token names no owner' USING ERRCODE = '42501';
  END IF;
  -- the claim's role is the role PostgREST switched to; it must also be the session's role (no claims set by hand)
  IF v_role = '' OR v_role IS DISTINCT FROM current_setting('role', true) THEN
    RAISE EXCEPTION 'rest_setting_get: no caller role' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM rest_door.setting_keys k
                  WHERE k.role_name = v_role AND left(p_key, length(k.key_prefix)) = k.key_prefix)
     OR NOT EXISTS (SELECT 1 FROM public.settings_keys sk WHERE sk.key = p_key AND sk.tier = 'user') THEN
    RAISE EXCEPTION 'rest_setting_get: this caller may not read that setting' USING ERRCODE = '42501';
  END IF;
  RETURN public.setting_get(v_sub, p_key);
END
$fn$;
COMMENT ON FUNCTION public.rest_setting_get(TEXT) IS
  'rw-rest-door-auth: setting_get for the owner in the verified token''s sub, of a user-tier key the caller''s role may read (rest_door.setting_keys).';
-- only the door roles that read a setting (section 4) run it; a direct-Postgres service calls setting_get itself
REVOKE ALL ON FUNCTION public.rest_setting_get(TEXT) FROM PUBLIC, service_role;

-- ------------------------------------------------------------
-- 3. EXECUTE leaves PUBLIC. Generated: for every public function PUBLIC can run, every non-door role that can
--    run it ONLY through PUBLIC (no direct grant to it or to a role it inherits from) gets a direct grant
--    first, recorded for the revert. Superusers, pg_* roles, anon/authenticated (PostgREST's old roles, now
--    reachable by nobody) and the door roles are not re-granted anything.
-- ------------------------------------------------------------
CREATE TEMP TABLE _rda_regrant ON COMMIT DROP AS
SELECT p.oid AS fn, p.oid::regprocedure::text AS signature, r.rolname AS role_name
  FROM pg_proc p
  CROSS JOIN pg_roles r
 WHERE p.pronamespace = 'public'::regnamespace
   AND EXISTS (SELECT 1 FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
                WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE')
   AND NOT r.rolsuper
   AND r.rolname !~ '^pg_'
   AND r.rolname NOT IN ('anon', 'authenticated', 'ob_rest_authenticator')
   AND r.rolname !~ '^ob_rest_'
   AND NOT EXISTS (
         SELECT 1 FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
          WHERE a.grantee <> 0 AND a.privilege_type = 'EXECUTE'
            AND pg_has_role(r.oid, a.grantee, 'USAGE'));

DO $$
DECLARE
  g RECORD;
BEGIN
  FOR g IN SELECT * FROM _rda_regrant LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %I', g.fn::regprocedure, g.role_name);
  END LOOP;
END $$;
INSERT INTO rest_door.regrants (signature, role_name, fn_oid, role_oid)
SELECT g.signature, g.role_name, g.fn, r.oid FROM _rda_regrant g JOIN pg_roles r ON r.rolname = g.role_name
ON CONFLICT (signature, role_name) DO UPDATE SET fn_oid = EXCLUDED.fn_oid, role_oid = EXCLUDED.role_oid;
-- R1 (the review) + round 5 (F-1, F-2, F-3): a restore with --no-acl (the runbook's) recreates every function under the
-- CURRENT default ACLs - PUBLIC no longer holds them, so the query above finds nothing - and drops the stand-in grants,
-- while rest_door.regrants comes back as data. So, row by row (a loop: every existence test runs before anything that
-- needs the object, and has_function_privilege gets oids, never a name that may not exist):
--   * a row whose FUNCTION no longer exists is stale: skipped with a NOTICE and pruned (a restore recreates a function
--     under the same signature, so a missing one was dropped for good);
--   * a row whose ROLE does not exist (yet) is skipped with a NOTICE and KEPT (round 6, delta review D1): a role made
--     outside the chain - ob_app_memory, created out of band after a rebuilt volume or a restore into a fresh cluster -
--     gets its stand-ins back on the first 450 run after it exists. Never granted to anyone else meanwhile;
--   * a row 450 could never have written is refused with a NOTICE (and left for the operator): its role must be a
--     stand-in candidate (not PUBLIC, a superuser, pg_*, anon, authenticated, the authenticator or a door role) and its
--     function one whose archived before-state let PUBLIC run it;
--   * the stand-in is given back only when the function object or the role object CHANGED since it was granted
--     (fn_oid or role_oid differs: a restore, a drop-and-recreate, a role made again). Missing from the SAME function
--     and the SAME role = revoked on purpose: left revoked (the runbook says how to make that permanent).
DO $$
DECLARE
  x RECORD;
  v_role OID;
  v_super BOOLEAN;
  v_fn OID;
  n_back INT := 0;
  n_stale INT := 0;
  n_waiting INT := 0;
  n_refused INT := 0;
  n_kept INT := 0;
BEGIN
  -- archives written before round 5 / 6 have no fn_oid / role_oid: they name the objects as they are now
  UPDATE rest_door.regrants r SET fn_oid = to_regprocedure(r.signature) WHERE r.fn_oid IS NULL AND to_regprocedure(r.signature) IS NOT NULL;
  UPDATE rest_door.regrants r SET role_oid = ro.oid FROM pg_roles ro WHERE r.role_oid IS NULL AND ro.rolname = r.role_name;
  FOR x IN SELECT signature, role_name, fn_oid, role_oid FROM rest_door.regrants ORDER BY signature, role_name LOOP
    v_role := NULL; v_super := NULL;
    SELECT r.oid, r.rolsuper INTO v_role, v_super FROM pg_roles r WHERE r.rolname = x.role_name;
    v_fn := to_regprocedure(x.signature);
    IF v_fn IS NULL THEN
      RAISE NOTICE 'rest door: stale archived stand-in % -> % (the function no longer exists): skipped and pruned',
        x.signature, x.role_name;
      DELETE FROM rest_door.regrants WHERE signature = x.signature AND role_name = x.role_name;
      n_stale := n_stale + 1;
      CONTINUE;
    END IF;
    IF v_role IS NULL THEN
      -- kept: given back once the role exists (D1); said once, in the summary below. A row with no role_oid yet is
      -- marked 0 (no role object), so the role made later is a NEW object and its stand-in comes back.
      UPDATE rest_door.regrants SET role_oid = 0 WHERE signature = x.signature AND role_name = x.role_name AND role_oid IS NULL;
      n_waiting := n_waiting + 1;
      CONTINUE;
    END IF;
    IF v_super OR x.role_name ~ '^pg_' OR x.role_name IN ('anon', 'authenticated', 'ob_rest_authenticator') OR x.role_name ~ '^ob_rest_'
       OR NOT EXISTS (SELECT 1 FROM rest_door.fn_acl_before b WHERE b.signature = x.signature AND b.public_had) THEN
      RAISE NOTICE 'rest door: archived stand-in % -> % is not one this file grants: refused (not granted)', x.signature, x.role_name;
      n_refused := n_refused + 1;
      CONTINUE;
    END IF;
    IF has_function_privilege(v_role, v_fn, 'EXECUTE') THEN
      IF x.fn_oid IS DISTINCT FROM v_fn OR x.role_oid IS DISTINCT FROM v_role THEN
        UPDATE rest_door.regrants SET fn_oid = v_fn, role_oid = v_role WHERE signature = x.signature AND role_name = x.role_name;
      END IF;
      CONTINUE;
    END IF;
    IF x.fn_oid IS NOT DISTINCT FROM v_fn AND x.role_oid IS NOT DISTINCT FROM v_role THEN
      n_kept := n_kept + 1;   -- revoked from this very function object and role: on purpose
      CONTINUE;
    END IF;
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %I', v_fn::regprocedure, x.role_name);
    UPDATE rest_door.regrants SET fn_oid = v_fn, role_oid = v_role WHERE signature = x.signature AND role_name = x.role_name;
    n_back := n_back + 1;
  END LOOP;
  IF n_waiting > 0 THEN
    RAISE NOTICE 'rest door: % archived stand-in(s) name a role that does not exist (yet): kept, not granted - create the out-of-chain roles (ob_app_memory, ...) and run this file again to give them back (restore runbook)', n_waiting;
  END IF;
  RAISE NOTICE 'rest door: % archived stand-in grant(s) given back (a restore without ACLs; 0 otherwise); % stale row(s) pruned; % kept for a missing role; % row(s) refused; % deliberately revoked left revoked',
    n_back, n_stale, n_waiting, n_refused, n_kept;
END $$;
-- a function created after the first run (440 landing second) that PUBLIC could run: archive its before-state too
INSERT INTO rest_door.fn_acl_before (signature, public_had, proacl)
SELECT p.oid::regprocedure::text, true, p.proacl::text
  FROM pg_proc p
 WHERE p.pronamespace = 'public'::regnamespace
   AND EXISTS (SELECT 1 FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
                WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE')
ON CONFLICT (signature) DO UPDATE SET public_had = true;

REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC;
-- the built-in default (EXECUTE to PUBLIC on every new function) is a GLOBAL default: it can only be taken
-- away without IN SCHEMA. service_role's own default grant (init-grants.sql) stays.
ALTER DEFAULT PRIVILEGES FOR ROLE postgres REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

-- ------------------------------------------------------------
-- 4. The door roles: exactly what each caller's code does through the door (findings, section 2). Re-runnable:
--    everything a door role held is taken away first, then granted again from this map.
-- ------------------------------------------------------------
DO $$
DECLARE
  r TEXT;
  p RECORD;
BEGIN
  FOREACH r IN ARRAY ARRAY['ob_rest_wiki', 'ob_rest_viewer', 'ob_rest_entity', 'ob_rest_digest', 'ob_rest_podcast',
                           'ob_rest_gmail_pull', 'ob_rest_gmail_prune', 'ob_rest_import'] LOOP
    EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM %I', r);
    EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM %I', r);
    EXECUTE format('REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM %I', r);
    EXECUTE format('GRANT USAGE ON SCHEMA public TO %I', r);
  END LOOP;
  FOR p IN SELECT pol.polname, c.relname FROM pg_policy pol JOIN pg_class c ON c.oid = pol.polrelid
            WHERE c.relnamespace = 'public'::regnamespace AND pol.polname LIKE 'rest\_door\_%' LOOP
    EXECUTE format('DROP POLICY %I ON public.%I', p.polname, p.relname);
  END LOOP;
END $$;

-- THE DOOR MAP: one block per caller. A caller's whole grant is its block - the tables (with privileges), the
-- functions, whole extensions, and the setting-key prefixes rest_setting_get lets it read. Everything else a
-- role gets (sequences, functions in defaults / CHECKs / copied policies, the call closure) is generated from
-- these lines below. To change what a caller may do, change its block and nothing else.
--   kind: table (object = relation, privs = privileges) | column (object = relation.column, privs) |
--         function (object = name, every overload) | extension (object = extension name: all its functions) |
--         setting (object = key prefix, e.g. 'digest.')
--   slot (5th column): NULL = the object must exist (a missing one is a broken map: the file refuses); a number = a
--         LATER slot creates it - skipped with a NOTICE until it exists (see the header, LATER SLOTS AND THE DOOR)
CREATE TEMP TABLE _rda_door (role_name TEXT, kind TEXT, object TEXT, privs TEXT, slot INT) ON COMMIT DROP;
INSERT INTO _rda_door (role_name, kind, object, privs) VALUES
  -- == openbrain-wiki ==================================================================================
  -- wiki-service.mjs, the shared wiki-pages / reconcile / compile-notify modules, and the two children it spawns
  -- (entity-wiki/generate-wiki.mjs, wiki-synthesis/scripts/synthesize-notebooks.mjs)
  ('ob_rest_wiki', 'table', 'entities',               'SELECT, UPDATE'),
  ('ob_rest_wiki', 'table', 'thought_entities',       'SELECT'),
  ('ob_rest_wiki', 'table', 'source_entities',        'SELECT'),
  ('ob_rest_wiki', 'table', 'edges',                  'SELECT'),
  ('ob_rest_wiki', 'table', 'threads',                'SELECT, INSERT, UPDATE'),
  ('ob_rest_wiki', 'table', 'thread_sources',         'SELECT, INSERT'),
  ('ob_rest_wiki', 'table', 'sources',                'SELECT'),
  ('ob_rest_wiki', 'table', 'thoughts',               'SELECT, INSERT, UPDATE, DELETE'),  -- the note-file mirror (ops plane by policy)
  ('ob_rest_wiki', 'table', 'wiki_pages',             'SELECT, INSERT, UPDATE, DELETE'),
  ('ob_rest_wiki', 'function', 'post_research_notification', NULL),
  -- post_research_notification is SECURITY INVOKER: it checks the class in the registry view, upserts the notification
  ('ob_rest_wiki', 'table', 'contract_registry_view', 'SELECT'),
  ('ob_rest_wiki', 'table', 'research_notifications', 'SELECT, INSERT, UPDATE'),
  ('ob_rest_wiki', 'function', 'contract_registry_has', NULL),

  -- == openbrain-wiki-viewer ===========================================================================
  -- reads, and the reconcile's repair upsert
  ('ob_rest_viewer', 'table', 'wiki_pages', 'SELECT, INSERT, UPDATE'),

  -- == openbrain-entity-worker (supabase-js) ===========================================================
  ('ob_rest_entity', 'table', 'entities',                'SELECT, INSERT, UPDATE'),
  ('ob_rest_entity', 'table', 'thought_entities',        'SELECT, INSERT, UPDATE, DELETE'),
  ('ob_rest_entity', 'table', 'edges',                   'SELECT, INSERT, UPDATE'),
  ('ob_rest_entity', 'table', 'entity_extraction_queue', 'SELECT, UPDATE'),
  ('ob_rest_entity', 'table', 'source_extraction_queue', 'SELECT, UPDATE'),
  ('ob_rest_entity', 'table', 'thoughts',                'SELECT'),
  ('ob_rest_entity', 'table', 'sources',                 'SELECT'),
  ('ob_rest_entity', 'table', 'source_entities',         'SELECT, INSERT, UPDATE, DELETE'),

  -- == openbrain-digest ================================================================================
  ('ob_rest_digest', 'table', 'thoughts', 'SELECT'),
  ('ob_rest_digest', 'function', 'match_thoughts', NULL),
  ('ob_rest_digest', 'extension', 'vector', NULL),          -- match_thoughts orders by pgvector's distance operator
  ('ob_rest_digest', 'function', 'rest_setting_get', NULL),
  ('ob_rest_digest', 'setting', 'digest.', NULL),

  -- == openbrain-podcast (the render service and the link-enrich run it spawns) ========================
  ('ob_rest_podcast', 'table', 'podcast_render_requests', 'SELECT, UPDATE'),
  ('ob_rest_podcast', 'table', 'podcast_teams',           'SELECT'),
  ('ob_rest_podcast', 'table', 'podcast_team_members',    'SELECT'),
  ('ob_rest_podcast', 'table', 'podcast_presenters',      'SELECT'),
  ('ob_rest_podcast', 'table', 'podcast_voice_links',     'SELECT'),
  ('ob_rest_podcast', 'table', 'podcast_episodes',        'SELECT, INSERT'),
  ('ob_rest_podcast', 'table', 'thoughts',                'SELECT'),
  ('ob_rest_podcast', 'function', 'rest_setting_get', NULL),
  ('ob_rest_podcast', 'setting', 'podcast.', NULL),
  -- rw-boundary-digest (slot 460): link-enrich's loop-close stores the transcript on the owner's own episode row
  -- (PresenterStore.setTranscript: PATCH podcast_episodes?id=eq.&owner_sub=eq.&select=id, {transcript}) instead of a
  -- shared sources row + thread link - so UPDATE of that one column (the filter and the returned id are read under the
  -- table SELECT above), and none of the old loop-close grants (sources writes, thread_sources, source_tombstones,
  -- find_or_create_source, link_source_to_thread). The column exists only once slot 460 ran: the grant is skipped
  -- (NOTICE) until then, and the chain's slot 990 re-run applies it on a fresh volume.
  ('ob_rest_podcast', 'column', 'podcast_episodes.transcript', 'UPDATE'),

  -- == openbrain-gmail-pull ============================================================================
  -- inserts ops-plane thoughts (return=representation reads the row back)
  ('ob_rest_gmail_pull', 'table', 'thoughts', 'SELECT, INSERT'),

  -- == openbrain-gmail-prune ===========================================================================
  -- previews and deletes expired gmail thoughts. Since slot 470 (rw-inlet-stamp) it does both ONLY through the view
  -- inlet_connection_mail (its connection's owner's mail; the later-slot line below), never on thoughts itself, so it has
  -- no thoughts line HERE (round 6) - and no broad one: a map line for thoughts would also copy service_role's whole
  -- ops-plane policy to this role (section 4, policy copy). But the thoughts delete trigger (touch_entities_for_deleted_thought,
  -- SECURITY INVOKER, slot 195) runs as the CALLER and touches the linked entities (UPDATE ... WHERE id IN (SELECT entity_id
  -- FROM thought_entities ...)); the thought_entities policy it meets is ob_thought_visible(thought_id), which is a
  -- SECURITY INVOKER read of public.thoughts. With no read on thoughts that was 42501 "permission denied for table thoughts"
  -- on every expired thought that has an entity link (the nightly prune, 2026-11-23 on). So this role gets ONE narrow read
  -- of thoughts, in its own block after the policy copy ("the prune's thoughts read"): SELECT on the ID COLUMN only (that is all
  -- ob_thought_visible reads) plus a SELECT policy that admits exactly the rows the role can already delete through the view.
  ('ob_rest_gmail_prune', 'table', 'thought_entities', 'SELECT'),
  ('ob_rest_gmail_prune', 'table', 'entities',         'SELECT, UPDATE');

-- == objects of LATER slots (the 5th column), each in its caller's block's spirit ===========================
INSERT INTO _rda_door (role_name, kind, object, privs, slot) VALUES
  -- rw-inlet-stamp (slot 470): every writer that stamps an owner reads it from the connection record (a SECURITY DEFINER
  -- function taking a connection id, never an owner; the record itself, inlet_connections, is on no door role)
  ('ob_rest_gmail_pull',  'function', 'inlet_connection_owner', NULL, 470),   -- pull-gmail.ts (inlet-owner.ts)
  ('ob_rest_digest',      'function', 'inlet_connection_owner', NULL, 470),   -- src/app.ts (owner-sub.ts digestOwnerResolver)
  ('ob_rest_podcast',     'function', 'inlet_connection_owner', NULL, 470),   -- link-enrich.ts (owner-sub.ts digestOwner)
  ('ob_rest_wiki',        'function', 'inlet_connection_owner', NULL, 470),   -- wiki-service.mjs noteOwner (the vault)
  -- prune-short-term.ts: its preview (SELECT ... &inlet_connection=eq.<its connection>) and its delete, both on the view
  -- (security_barrier, owned by ob_inlet_stamp_view: the base table is read and written with the view owner's rights)
  ('ob_rest_gmail_prune', 'table',    'inlet_connection_mail',  'SELECT, DELETE', 470),
  -- NOT on the door, deliberately (fail closed; round 6, every object slot 440 / 470 added): slot 440's owner record,
  -- archive and owner-private stores (inlet_owner*, inlet_private_*), its prune view inlet_owner_mail (replaced by 470's)
  -- and its owner functions (inlet_private_source / inlet_private_job take p_sub: ob_app_memory only); slot 470's record
  -- (inlet_connections) and its guard helpers (inlet_stamp_*: called from SECURITY DEFINER triggers, need no grant).
  -- inlet_subject_ok (470's owner CHECK) reaches a writer through the CHECK generator below - a pure predicate.
  -- rwr-voices-last-episode (slot 770): the render service stores "notes from last episode" on the OWNER's own presenter row after
  -- an episode (PresenterStore.setLastEpisodeNotes: PATCH podcast_presenters?id=eq.&owner_sub=eq., return=minimal). UPDATE of
  -- exactly those six columns (the filter reads id and owner_sub under the table SELECT above); no other column of the table.
  -- Live: re-run this file after slot 770.
  ('ob_rest_podcast', 'column', 'podcast_presenters.last_episode_notes',    'UPDATE', 770),
  ('ob_rest_podcast', 'column', 'podcast_presenters.last_episode_notes_at', 'UPDATE', 770),
  ('ob_rest_podcast', 'column', 'podcast_presenters.last_episode_id',       'UPDATE', 770),
  ('ob_rest_podcast', 'column', 'podcast_presenters.last_digest_notes',     'UPDATE', 770),   -- the daily digest's own slot
  ('ob_rest_podcast', 'column', 'podcast_presenters.last_digest_notes_at',  'UPDATE', 770),
  ('ob_rest_podcast', 'column', 'podcast_presenters.last_digest_id',        'UPDATE', 770),

-- == the import scripts (google-activity-import, chatgpt-conversation-import: host CLIs the operator runs; slot 470) ====
  -- the token carries sub = the import's owner (mint -Import): slot 470's guard lets a door caller write only rows
  -- owned by its verified sub. --store-conversations (chatgpt_conversations, a recipe schema) is not on the door.
  ('ob_rest_import', 'table',     'thoughts',       'SELECT, INSERT', NULL),   -- SELECT: match_thoughts (SECURITY INVOKER) reads them (ops plane by policy)
  ('ob_rest_import', 'function',  'match_thoughts', NULL,     NULL),   -- the ChatGPT import's dedup (filter.owner_scope)
  ('ob_rest_import', 'extension', 'vector',         NULL,     NULL);   -- match_thoughts orders by pgvector's distance

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM _rda_door WHERE role_name !~ '^ob_rest_(wiki|viewer|entity|digest|podcast|gmail_pull|gmail_prune|import)$'
                                       OR (slot IS NOT NULL AND slot <= 450)
                                       OR kind NOT IN ('table', 'column', 'function', 'extension', 'setting')
                                       OR (kind IN ('table', 'column')) <> (privs IS NOT NULL)
                                       OR (kind = 'column' AND object !~ '^[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*$')) THEN
    RAISE EXCEPTION 'rest door: a door map line has an unknown role or kind, or privileges on a non-table' USING ERRCODE = '55000';
  END IF;
END $$;
-- a later slot's object that does not exist yet: skipped, said
DO $$
DECLARE
  g RECORD;
BEGIN
  FOR g IN SELECT * FROM _rda_door d
            WHERE d.slot IS NOT NULL
              AND ((d.kind IN ('table', 'column') AND to_regclass('public.' || quote_ident(split_part(d.object, '.', 1))) IS NULL)
                OR (d.kind = 'function' AND NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.proname = d.object AND p.pronamespace = 'public'::regnamespace))
                OR (d.kind = 'extension' AND NOT EXISTS (SELECT 1 FROM pg_extension e WHERE e.extname = d.object))) LOOP
    RAISE NOTICE 'rest door: % % of slot % does not exist yet - not granted to % (a re-run after slot % grants it)',
      g.kind, g.object, g.slot, g.role_name, g.slot;
  END LOOP;
  DELETE FROM _rda_door d
   WHERE d.slot IS NOT NULL
     AND ((d.kind IN ('table', 'column') AND to_regclass('public.' || quote_ident(split_part(d.object, '.', 1))) IS NULL)
       OR (d.kind = 'function' AND NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.proname = d.object AND p.pronamespace = 'public'::regnamespace))
       OR (d.kind = 'extension' AND NOT EXISTS (SELECT 1 FROM pg_extension e WHERE e.extname = d.object)));
END $$;
-- the views of the map the generators below read
CREATE TEMP TABLE _rda_map ON COMMIT DROP AS SELECT role_name, object AS rel, privs FROM _rda_door WHERE kind = 'table';
CREATE TEMP TABLE _rda_fn  ON COMMIT DROP AS SELECT role_name, object AS fn FROM _rda_door WHERE kind = 'function';
CREATE TEMP TABLE _rda_ext ON COMMIT DROP AS SELECT role_name, object AS ext FROM _rda_door WHERE kind = 'extension';
DELETE FROM rest_door.setting_keys;
INSERT INTO rest_door.setting_keys (role_name, key_prefix) SELECT role_name, object FROM _rda_door WHERE kind = 'setting';

DO $$
DECLARE
  m RECORD;
  f RECORD;
  missing TEXT;
BEGIN
  -- a map entry naming a relation or function that does not exist is a broken map, not a skip
  SELECT string_agg(DISTINCT rel, ', ') INTO missing FROM _rda_map
   WHERE to_regclass('public.' || quote_ident(rel)) IS NULL;
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION 'rest door: the door map names relations that do not exist: %', missing USING ERRCODE = '55000';
  END IF;
  SELECT string_agg(DISTINCT x.fn, ', ') INTO missing FROM _rda_fn x
   WHERE NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.proname = x.fn AND p.pronamespace = 'public'::regnamespace);
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION 'rest door: the door map names functions that do not exist: %', missing USING ERRCODE = '55000';
  END IF;

  FOR m IN SELECT * FROM _rda_map LOOP
    EXECUTE format('GRANT %s ON public.%I TO %I', m.privs, m.rel, m.role_name);
  END LOOP;
  FOR f IN SELECT x.role_name, p.oid::regprocedure AS sig FROM _rda_fn x
             JOIN pg_proc p ON p.proname = x.fn AND p.pronamespace = 'public'::regnamespace LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %I', f.sig, f.role_name);
  END LOOP;
  FOR f IN SELECT DISTINCT x.role_name, p.oid::regprocedure AS sig FROM _rda_ext x
             JOIN pg_extension e ON e.extname = x.ext
             JOIN pg_depend d ON d.refclassid = 'pg_extension'::regclass AND d.refobjid = e.oid AND d.classid = 'pg_proc'::regclass AND d.deptype = 'e'
             JOIN pg_proc p ON p.oid = d.objid LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %I', f.sig, f.role_name);
  END LOOP;
  -- column grants, each guarded on its column existing (a later slot may add it; see the podcast block)
  FOR m IN SELECT role_name, split_part(object, '.', 1) AS rel, split_part(object, '.', 2) AS col, privs
             FROM _rda_door WHERE kind = 'column' LOOP
    IF EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = to_regclass('public.' || quote_ident(m.rel))
                AND a.attname = m.col AND a.attnum > 0 AND NOT a.attisdropped) THEN
      EXECUTE format('GRANT %s (%I) ON public.%I TO %I', m.privs, m.col, m.rel, m.role_name);
    ELSE
      RAISE NOTICE 'rest door: column %.% does not exist (yet): % of it NOT granted to %', m.rel, m.col, m.privs, m.role_name;
    END IF;
  END LOOP;
END $$;

-- Generated from the map: the sequences behind the columns a door role INSERTs (serial / identity), and the
-- functions the defaults and the CHECK constraints of the tables it writes call (they run as the caller).
DO $$
DECLARE
  g RECORD;
BEGIN
  FOR g IN SELECT DISTINCT m.role_name, s.oid::regclass AS seq
             FROM _rda_map m
             JOIN pg_depend d ON d.refobjid = ('public.' || quote_ident(m.rel))::regclass AND d.classid = 'pg_class'::regclass
                             AND d.refclassid = 'pg_class'::regclass AND d.deptype IN ('a', 'i')
             JOIN pg_class s ON s.oid = d.objid AND s.relkind = 'S'
            WHERE m.privs ~ 'INSERT' LOOP
    EXECUTE format('GRANT USAGE ON SEQUENCE %s TO %I', g.seq, g.role_name);
  END LOOP;
  FOR g IN SELECT DISTINCT m.role_name, p.oid::regprocedure AS sig
             FROM _rda_map m
             JOIN pg_attrdef ad ON ad.adrelid = ('public.' || quote_ident(m.rel))::regclass
             JOIN pg_depend d ON d.classid = 'pg_attrdef'::regclass AND d.objid = ad.oid AND d.refclassid = 'pg_proc'::regclass
             JOIN pg_proc p ON p.oid = d.refobjid AND p.pronamespace = 'public'::regnamespace
            WHERE m.privs ~ '(INSERT|UPDATE)' LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %I', g.sig, g.role_name);
  END LOOP;
  FOR g IN SELECT DISTINCT m.role_name, p.oid::regprocedure AS sig
             FROM _rda_map m
             JOIN pg_constraint co ON co.conrelid = ('public.' || quote_ident(m.rel))::regclass AND co.contype = 'c'
             JOIN pg_depend d ON d.classid = 'pg_constraint'::regclass AND d.objid = co.oid AND d.refclassid = 'pg_proc'::regclass
             JOIN pg_proc p ON p.oid = d.refobjid AND p.pronamespace = 'public'::regnamespace
            WHERE m.privs ~ '(INSERT|UPDATE)' LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %I', g.sig, g.role_name);
  END LOOP;
END $$;

-- Generated from the map: on a table with row security, a door role gets a copy of each policy service_role has
-- there (same command, permissive/restrictive, USING and WITH CHECK) - the door serves what it served before,
-- narrowed to the role's table grants - and EXECUTE on the functions those policies call. A policy TO PUBLIC
-- already applies to the door roles and is not copied.
DO $$
DECLARE
  g RECORD;
  n INT := 0;
BEGIN
  FOR g IN SELECT DISTINCT m.role_name, c.relname, pol.polname, pol.polpermissive, pol.polcmd,
                  pg_get_expr(pol.polqual, pol.polrelid) AS qual, pg_get_expr(pol.polwithcheck, pol.polrelid) AS wc
             FROM (SELECT DISTINCT role_name, rel FROM _rda_map) m
             JOIN pg_class c ON c.oid = ('public.' || quote_ident(m.rel))::regclass AND c.relrowsecurity
             JOIN pg_policy pol ON pol.polrelid = c.oid AND 'service_role'::regrole::oid = ANY (pol.polroles)
            ORDER BY 1, 2, 3 LOOP
    n := n + 1;
    EXECUTE format('CREATE POLICY %I ON public.%I AS %s FOR %s TO %I%s%s',
      left('rest_door_' || substr(md5(g.role_name || '/' || g.relname || '/' || g.polname), 1, 10) || '_' || g.polname, 63),
      g.relname,
      CASE WHEN g.polpermissive THEN 'PERMISSIVE' ELSE 'RESTRICTIVE' END,
      CASE g.polcmd WHEN 'r' THEN 'SELECT' WHEN 'a' THEN 'INSERT' WHEN 'w' THEN 'UPDATE' WHEN 'd' THEN 'DELETE' ELSE 'ALL' END,
      g.role_name,
      CASE WHEN g.qual IS NULL THEN '' ELSE ' USING (' || g.qual || ')' END,
      CASE WHEN g.wc IS NULL THEN '' ELSE ' WITH CHECK (' || g.wc || ')' END);
  END LOOP;
  FOR g IN SELECT DISTINCT r.rolname AS role_name, p.oid::regprocedure AS sig
             FROM pg_policy pol
             JOIN pg_roles r ON r.oid = ANY (pol.polroles) AND r.rolname ~ '^ob_rest_'
             JOIN pg_depend d ON d.classid = 'pg_policy'::regclass AND d.objid = pol.oid AND d.refclassid = 'pg_proc'::regclass
             JOIN pg_proc p ON p.oid = d.refobjid AND p.pronamespace = 'public'::regnamespace
            WHERE pol.polname LIKE 'rest\_door\_%' LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %I', g.sig, g.role_name);
  END LOOP;
  -- round 6 (found by the lab: the prune's view answered 42501 "permission denied for function ob_corpus_on_ops_plane"):
  -- through a VIEW the role reads or writes, the base tables are checked as the view owner and get the policies that
  -- apply to the view OWNER - but every function in the view's own query and in those policies is still executed with
  -- the CALLER's EXECUTE privilege. So the door role gets EXECUTE on exactly those functions (before slot 450 the caller
  -- was service_role, which holds every one).
  FOR g IN SELECT DISTINCT x.role_name, x.sig FROM (
             SELECT m.role_name, p.oid::regprocedure AS sig
               FROM _rda_map m
               JOIN pg_class v ON v.oid = ('public.' || quote_ident(m.rel))::regclass AND v.relkind = 'v'
               JOIN pg_rewrite rw ON rw.ev_class = v.oid
               JOIN pg_depend d ON d.classid = 'pg_rewrite'::regclass AND d.objid = rw.oid AND d.refclassid = 'pg_proc'::regclass
               JOIN pg_proc p ON p.oid = d.refobjid AND p.pronamespace = 'public'::regnamespace
             UNION
             SELECT m.role_name, p.oid::regprocedure
               FROM _rda_map m
               JOIN pg_class v ON v.oid = ('public.' || quote_ident(m.rel))::regclass AND v.relkind = 'v'
               JOIN pg_rewrite rw ON rw.ev_class = v.oid
               JOIN pg_depend d ON d.classid = 'pg_rewrite'::regclass AND d.objid = rw.oid AND d.refclassid = 'pg_class'::regclass AND d.refobjid <> v.oid
               JOIN pg_class b ON b.oid = d.refobjid AND b.relkind IN ('r', 'p') AND b.relrowsecurity
               JOIN pg_policy pol ON pol.polrelid = b.oid
                AND (0::oid = ANY (pol.polroles) OR EXISTS (SELECT 1 FROM unnest(pol.polroles) pr WHERE pg_has_role(v.relowner, pr, 'USAGE')))
               JOIN pg_depend d2 ON d2.classid = 'pg_policy'::regclass AND d2.objid = pol.oid AND d2.refclassid = 'pg_proc'::regclass
               JOIN pg_proc p ON p.oid = d2.refobjid AND p.pronamespace = 'public'::regnamespace) x LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %I', g.sig, g.role_name);
  END LOOP;
  RAISE NOTICE 'rest door: % policy cop(ies) for the door roles', n;
END $$;

-- The prune's thoughts read (the BEFORE DELETE trigger path; see the gmail-prune block of the map). Not a map line: a table
-- line would copy service_role's ops-plane policy here. Instead the role gets SELECT on the id column of thoughts and ONE policy,
-- rest_door_prune_thoughts_inlet_mail (named rest_door_%, so a re-run drops it above and this block makes it again), whose
-- USING asks rest_prune_thought_ok(id): is this thought a row of inlet_connection_mail, the view the role already deletes
-- through. That view holds a connection's owner's gmail thoughts; its predicate reads inlet_connections, which the role may
-- not read, so the question is a SECURITY DEFINER function that answers yes or no for one id and returns nothing else.
-- The role therefore reads no other user's mail, no non-gmail thought and no private-plane thought (the view owner's own
-- policies still apply inside the view), and it gains no row it could not already read through the view. The grant is the
-- id COLUMN only: ob_thought_visible reads t.id and nothing else, so the role cannot read embedding, user_id, exposure or any
-- column a later slot adds (a future INVOKER path needing another column fails loud, 42501). Section 4's reset revokes
-- column privileges with the table's, so this is recomputed on every run like the map.
-- Needs slot 470 (the view): skipped with a NOTICE until it exists, and the chain's last mount (990, this file again)
-- applies it on a fresh volume; on live, 470 is in.
DO $$
BEGIN
  IF to_regclass('public.inlet_connection_mail') IS NULL OR to_regclass('public.inlet_connections') IS NULL THEN
    RAISE NOTICE 'rest door: inlet_connection_mail (slot 470) does not exist yet - the prune role gets no thoughts read (a re-run after slot 470 grants it)';
    RETURN;
  END IF;
  CREATE OR REPLACE FUNCTION public.rest_prune_thought_ok(p_thought_id BIGINT) RETURNS BOOLEAN
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path = pg_catalog, public
    AS 'SELECT EXISTS (SELECT 1 FROM public.inlet_connection_mail m WHERE m.id = p_thought_id)';
  COMMENT ON FUNCTION public.rest_prune_thought_ok(BIGINT) IS
    'rw-prune-door-thoughts: is this thought one the prune role may delete through inlet_connection_mail (its connection''s owner''s gmail mail)? The USING of the prune role''s one thoughts policy; reads the view as its owner, returns a boolean only.';
  -- the house rule (as rest_setting_get): default privileges hand a new function to service_role; nothing needs it there
  REVOKE ALL ON FUNCTION public.rest_prune_thought_ok(BIGINT) FROM PUBLIC, service_role;
  GRANT EXECUTE ON FUNCTION public.rest_prune_thought_ok(BIGINT) TO ob_rest_gmail_prune;
  GRANT SELECT (id) ON public.thoughts TO ob_rest_gmail_prune;
  CREATE POLICY rest_door_prune_thoughts_inlet_mail ON public.thoughts AS PERMISSIVE FOR SELECT TO ob_rest_gmail_prune
    USING (public.rest_prune_thought_ok(id));
END $$;

-- Generated: what the code a door role runs calls in turn. A SECURITY INVOKER function, a trigger on a table the
-- role writes, or a CHECK constraint runs with the CALLER's privileges, so every public function named in its body
-- needs EXECUTE too (credibility_stamp_ok -> credibility_is_unit, find_or_create_source -> contract_url_key,
-- trg_thoughts_fingerprint -> pgcrypto's digest, ...). PostgreSQL records no dependency for a plpgsql / plain sql
-- body, so the closure is taken over the function sources: a public function whose name appears called
-- (`name(` or `public.name(`) in the body of one the role runs as itself. A SECURITY DEFINER function runs as its
-- owner: its body adds nothing. Section 5 still refuses any owner-argument function this pulls in.
DO $$
DECLARE
  added INT;
  rounds INT := 0;
BEGIN
  CREATE TEMP TABLE _rda_run (role_name TEXT, fn OID, PRIMARY KEY (role_name, fn)) ON COMMIT DROP;
  -- roots: what the role may execute now, the trigger functions of the tables it writes, the CHECK functions there
  INSERT INTO _rda_run
  SELECT DISTINCT r.rolname, p.oid FROM pg_roles r JOIN pg_proc p ON p.pronamespace = 'public'::regnamespace
   WHERE r.rolname ~ '^ob_rest_(wiki|viewer|entity|digest|podcast|gmail_pull|gmail_prune|import)$' AND has_function_privilege(r.oid, p.oid, 'EXECUTE')
  ON CONFLICT DO NOTHING;
  INSERT INTO _rda_run
  SELECT DISTINCT m.role_name, t.tgfoid FROM _rda_map m
    JOIN pg_trigger t ON t.tgrelid = ('public.' || quote_ident(m.rel))::regclass AND NOT t.tgisinternal
   WHERE m.privs ~ '(INSERT|UPDATE|DELETE)'
  ON CONFLICT DO NOTHING;
  -- round 6: a VIEW the role writes through (the prune's inlet_connection_mail): the base tables' triggers fire as the
  -- caller too (current_user stays the caller; only the privilege and RLS checks use the view owner)
  INSERT INTO _rda_run
  SELECT DISTINCT m.role_name, t.tgfoid FROM _rda_map m
    JOIN pg_class v ON v.oid = ('public.' || quote_ident(m.rel))::regclass AND v.relkind = 'v'
    JOIN pg_rewrite rw ON rw.ev_class = v.oid
    JOIN pg_depend d ON d.classid = 'pg_rewrite'::regclass AND d.objid = rw.oid AND d.refclassid = 'pg_class'::regclass AND d.refobjid <> v.oid
    JOIN pg_class b ON b.oid = d.refobjid AND b.relkind IN ('r', 'p')
    JOIN pg_trigger t ON t.tgrelid = b.oid AND NOT t.tgisinternal
   -- only the triggers of the writes the role may make through the view (tgtype: 4 INSERT, 8 DELETE, 16 UPDATE)
   WHERE (m.privs ~ 'INSERT' AND t.tgtype & 4 <> 0) OR (m.privs ~ 'DELETE' AND t.tgtype & 8 <> 0)
      OR (m.privs ~ 'UPDATE' AND t.tgtype & 16 <> 0)
  ON CONFLICT DO NOTHING;
  LOOP
    rounds := rounds + 1;
    INSERT INTO _rda_run
    SELECT DISTINCT run.role_name, callee.oid
      FROM _rda_run run
      JOIN pg_proc caller ON caller.oid = run.fn AND NOT caller.prosecdef AND caller.prolang IN (
             SELECT oid FROM pg_language WHERE lanname IN ('plpgsql', 'sql'))
      JOIN pg_proc callee ON callee.pronamespace = 'public'::regnamespace
       AND caller.prosrc ~* ('(^|[^a-z0-9_.])(public\.)?' || callee.proname || '\s*\(')
    ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS added = ROW_COUNT;
    EXIT WHEN added = 0 OR rounds > 20;
  END LOOP;
  -- grant: everything in the closure except the trigger functions themselves (a trigger needs no EXECUTE to fire)
  DECLARE
    g RECORD;
  BEGIN
    FOR g IN SELECT run.role_name, p.oid::regprocedure AS sig FROM _rda_run run JOIN pg_proc p ON p.oid = run.fn
              WHERE p.pronamespace = 'public'::regnamespace AND p.prorettype <> 'trigger'::regtype
                AND NOT has_function_privilege(run.role_name, p.oid, 'EXECUTE') LOOP
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %I', g.sig, g.role_name);
    END LOOP;
  END;
  RAISE NOTICE 'rest door: the call closure took % round(s)', rounds;
END $$;

-- ------------------------------------------------------------
-- 5. Assertions (the file refuses rather than leaving a half door): no door role, nor the authenticator, can
--    run a function that takes an owner argument; PUBLIC can run nothing in public; the authenticator reaches
--    only door roles and no role with BYPASSRLS / superuser.
-- ------------------------------------------------------------
DO $$
DECLARE
  bad TEXT;
  n_regrant INT;
BEGIN
  SELECT string_agg(r.rolname || ':' || p.oid::regprocedure::text, ', ') INTO bad
    FROM pg_proc p CROSS JOIN pg_roles r
   WHERE p.pronamespace = 'public'::regnamespace AND (r.rolname ~ '^ob_rest_')
     AND has_function_privilege(r.oid, p.oid, 'EXECUTE')
     AND (pg_get_function_identity_arguments(p.oid) ~* '\m(p_)?(owner|owner_id|owner_sub|sub|subject|user|user_id|user_sub|requester|requester_sub|actor|actor_sub)\M'
          OR p.proname IN ('research_job_report_owner', 'setting_get', 'setting_problem', 'user_setting_set'))
     -- named: an argument of the family that is NOT a person (header, OWNER ARGUMENTS)
     AND p.oid::regprocedure::text NOT IN ('post_research_notification(text,text,text,text,text,text)')
     -- a pure predicate is not an owner argument (header, OWNER ARGUMENTS): boolean, IMMUTABLE, not SECURITY DEFINER
     AND NOT (p.prorettype = 'boolean'::regtype AND p.provolatile = 'i' AND NOT p.prosecdef AND p.proretset = false
              AND p.proname NOT IN ('research_job_report_owner', 'setting_get', 'setting_problem', 'user_setting_set'));
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'rest door: a door role can run an owner-argument function: %', bad USING ERRCODE = '55000';
  END IF;
  -- round 6 (delta review D3): a SECURITY DEFINER function runs as its owner, so a renamed owner argument there is the
  -- dangerous near miss (p_ownerid, p_uid, target_owner, p_user_sub2, ...). For those the test is a SUBSTRING one: no
  -- argument whose name contains owner, sub, user, uid, requester or actor - no exemption (a pure predicate is never
  -- SECURITY DEFINER by definition).
  SELECT string_agg(r.rolname || ':' || p.oid::regprocedure::text, ', ') INTO bad
    FROM pg_proc p CROSS JOIN pg_roles r
   WHERE p.pronamespace = 'public'::regnamespace AND r.rolname ~ '^ob_rest_' AND p.prosecdef
     AND has_function_privilege(r.oid, p.oid, 'EXECUTE')
     AND EXISTS (SELECT 1 FROM unnest(COALESCE(p.proargnames, ARRAY[]::text[])) n WHERE n ~* '(owner|sub|user|uid|requester|actor)');
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'rest door: a door role can run a SECURITY DEFINER function with an owner-like argument: %', bad USING ERRCODE = '55000';
  END IF;
  SELECT string_agg(p.oid::regprocedure::text, ', ') INTO bad
    FROM pg_proc p
   WHERE p.pronamespace = 'public'::regnamespace AND has_function_privilege('public', p.oid, 'EXECUTE');
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'rest door: PUBLIC can still run: %', bad USING ERRCODE = '55000';
  END IF;
  SELECT string_agg(r.rolname, ', ') INTO bad
    FROM pg_roles r
   WHERE pg_has_role('ob_rest_authenticator', r.oid, 'MEMBER') AND r.rolname <> 'ob_rest_authenticator'
     AND (r.rolname !~ '^ob_rest_(wiki|viewer|entity|digest|podcast|gmail_pull|gmail_prune|import)$' OR r.rolsuper OR r.rolbypassrls);
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'rest door: the authenticator reaches a role that is not a door role: %', bad USING ERRCODE = '55000';
  END IF;
  SELECT count(*) INTO n_regrant FROM _rda_regrant;
  RAISE NOTICE 'rest door: % function grant(s) made in place of PUBLIC''s this run (% recorded in all); 8 door roles',
    n_regrant, (SELECT count(*) FROM rest_door.regrants);
END $$;

COMMIT;

-- PostgREST schema-cache reload (a running PostgREST picks up rest_setting_get without a restart).
NOTIFY pgrst, 'reload schema';
