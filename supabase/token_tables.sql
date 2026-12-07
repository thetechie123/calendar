-- Bootstrap the token tables and their permissions in one transaction.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.token_days (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  issuance_date date NOT NULL,
  issuance_started_at timestamptz,
  ssd_quota integer,
  dd_quota integer,
  ssd_status text NOT NULL DEFAULT 'not_started'
    CHECK (ssd_status IN ('not_started', 'active', 'completed', 'unknown')),
  dd_status text NOT NULL DEFAULT 'not_started'
    CHECK (dd_status IN ('not_started', 'active', 'completed', 'unknown')),
  source_type text,
  source_reference text,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  darshan_date date,
  issuance_status text NOT NULL DEFAULT 'active'
    CHECK (issuance_status IN ('active', 'no_issuance')),
  ssd_completed_at timestamptz,
  dd_completed_at timestamptz,
  CONSTRAINT token_days_token_date_key UNIQUE (issuance_date)
);

CREATE TABLE IF NOT EXISTS public.token_observations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_day_id uuid NOT NULL REFERENCES public.token_days(id) ON DELETE CASCADE,
  observed_at timestamptz NOT NULL DEFAULT now(),
  ssd_remaining integer,
  dd_remaining integer,
  ssd_status text CHECK (ssd_status IN ('not_started', 'active', 'completed', 'unknown')),
  dd_status text CHECK (dd_status IN ('not_started', 'active', 'completed', 'unknown')),
  source_type text,
  source_reference text,
  raw_text text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_token_days_date ON public.token_days (issuance_date DESC);
CREATE INDEX IF NOT EXISTS idx_token_observations_day ON public.token_observations (token_day_id, observed_at DESC);
CREATE INDEX IF NOT EXISTS idx_token_observations_time ON public.token_observations (observed_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS token_observations_source_reference_unique
  ON public.token_observations (source_reference) WHERE source_reference IS NOT NULL;

-- Supply the baseline public SELECT policy only when a table lacks a SELECT policy.
DO $token_reads$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_policy WHERE polrelid = 'public.token_days'::regclass AND polcmd = 'r') THEN
    CREATE POLICY "Public can read token days" ON public.token_days FOR SELECT TO anon, authenticated USING (true);
  END IF;
  IF NOT EXISTS (SELECT FROM pg_policy WHERE polrelid = 'public.token_observations'::regclass AND polcmd = 'r') THEN
    CREATE POLICY "Public can read token observations" ON public.token_observations FOR SELECT TO anon, authenticated USING (true);
  END IF;
END;
$token_reads$;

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
