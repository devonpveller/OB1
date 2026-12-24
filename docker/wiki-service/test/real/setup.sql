ALTER ROLE ob_rest_authenticator PASSWORD 'labpw';
CREATE OR REPLACE FUNCTION public.t_sql(q text) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE r jsonb; BEGIN EXECUTE q; RETURN '{"ok":true}'::jsonb; END $$;
CREATE OR REPLACE FUNCTION public.t_get(q text) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE r jsonb; BEGIN EXECUTE 'SELECT coalesce(jsonb_agg(to_jsonb(x)),''[]''::jsonb) FROM ('||q||') x' INTO r; RETURN r; END $$;
