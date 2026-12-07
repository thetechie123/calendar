-- Release 1.1.1 permission-only migration. Run against existing token tables.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- Supply the administrator UID privately in this transaction before running the block:
-- SET LOCAL tirumala.admin_uid = '<verified Auth user UUID>';

DO $token_permissions$
DECLARE
  admin_uid uuid := nullif(current_setting('tirumala.admin_uid', true), '')::uuid;
  token_table regclass;
  write_policy record;
  admin_check text;
BEGIN
  IF admin_uid IS NULL OR NOT EXISTS (SELECT FROM auth.users WHERE id = admin_uid) THEN
    RAISE EXCEPTION 'Set tirumala.admin_uid privately to the verified administrator before applying this SQL';
  END IF;

  LOCK TABLE public.token_days, public.token_observations IN SHARE ROW EXCLUSIVE MODE;
  IF EXISTS (
    SELECT FROM pg_policy
    WHERE polrelid IN ('public.token_days'::regclass, 'public.token_observations'::regclass)
      AND polname IN ('admin_mfa_insert', 'admin_mfa_update', 'admin_mfa_delete')
  ) THEN
    RAISE EXCEPTION 'Administrator MFA or its recovery guard is already installed on the token tables';
  END IF;

  -- Embed the validated UID in the stored policies. Request-time settings cannot choose it.
  admin_check := format('(SELECT auth.uid()) = %L::uuid', admin_uid);
  FOREACH token_table IN ARRAY ARRAY['public.token_days'::regclass, 'public.token_observations'::regclass] LOOP
    -- An ALL policy can also affect public reads. Require a separate review.
    IF EXISTS (SELECT FROM pg_policy WHERE polrelid = token_table AND polcmd = '*') THEN
      RAISE EXCEPTION 'Review existing ALL policies before changing %', token_table;
    END IF;
    IF NOT EXISTS (SELECT FROM pg_policy WHERE polrelid = token_table AND polcmd = 'r') THEN
      RAISE EXCEPTION 'Expected an existing SELECT policy on %', token_table;
    END IF;

    FOR write_policy IN
      SELECT polname FROM pg_policy WHERE polrelid = token_table AND polpermissive AND polcmd IN ('a', 'w', 'd')
    LOOP
      EXECUTE format('DROP POLICY %I ON %s', write_policy.polname, token_table);
    END LOOP;

    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', token_table);
    EXECUTE format('CREATE POLICY token_admin_insert ON %s FOR INSERT TO authenticated WITH CHECK (%s)', token_table, admin_check);
    EXECUTE format('CREATE POLICY token_admin_update ON %s FOR UPDATE TO authenticated USING (%s) WITH CHECK (%s)', token_table, admin_check, admin_check);
    EXECUTE format('CREATE POLICY token_admin_delete ON %s FOR DELETE TO authenticated USING (%s)', token_table, admin_check);
  END LOOP;
END;
$token_permissions$;

-- Public read access remains under the existing SELECT policies. TRUNCATE bypasses RLS.
REVOKE ALL PRIVILEGES ON TABLE public.token_days, public.token_observations
  FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.token_days, public.token_observations TO anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.token_days, public.token_observations TO authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.token_days, public.token_observations TO service_role;

-- An installation with extra column or inherited client grants needs separate review.
DO $token_acl_check$
DECLARE
  token_table regclass;
BEGIN
  FOREACH token_table IN ARRAY ARRAY['public.token_days'::regclass, 'public.token_observations'::regclass] LOOP
    IF has_any_column_privilege('anon', token_table, 'INSERT')
      OR has_any_column_privilege('anon', token_table, 'UPDATE')
      OR has_table_privilege('anon', token_table, 'DELETE, TRUNCATE')
      OR has_table_privilege('authenticated', token_table, 'TRUNCATE') THEN
      RAISE EXCEPTION 'Unexpected residual client privileges on %', token_table;
    END IF;
  END LOOP;
END;
$token_acl_check$;

COMMIT;
