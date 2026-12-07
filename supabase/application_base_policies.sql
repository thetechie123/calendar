-- Application UID policies required beneath restrictive administrator MFA.
-- Requires the application tables, Supabase Storage, and a verified administrator account.
BEGIN;
SET LOCAL lock_timeout = '5s';
-- SET LOCAL tirumala.admin_uid = '<verified Auth user UUID>';

DO $application_base_policies$
DECLARE
  admin_uid uuid := nullif(current_setting('tirumala.admin_uid', true), '')::uuid;
  admin_check text;
  event_photos_check text;
  policy record;
  target record;
BEGIN
  IF admin_uid IS NULL OR NOT EXISTS (SELECT FROM auth.users WHERE id = admin_uid) THEN
    RAISE EXCEPTION 'Configure the verified administrator UID privately';
  END IF;
  IF EXISTS (
    SELECT FROM pg_class
    WHERE oid IN ('public.events'::regclass, 'public.glossary'::regclass, 'storage.objects'::regclass)
      AND NOT relrowsecurity
  ) THEN
    RAISE EXCEPTION 'Enable application and Storage RLS before installing these policies';
  END IF;

  admin_check := format('auth.uid() = %L::uuid', admin_uid);
  event_photos_check := format('bucket_id = %L AND (%s)', 'event-photos', admin_check);

  FOR policy IN SELECT * FROM (VALUES
    ('public.events'::regclass, 'Allow Public Select on events', 'SELECT TO PUBLIC USING (true)'),
    ('public.events'::regclass, 'Admin can insert events', format('INSERT TO authenticated WITH CHECK (%s)', admin_check)),
    ('public.events'::regclass, 'Admin can update events', format('UPDATE TO authenticated USING (%1$s) WITH CHECK (%1$s)', admin_check)),
    ('public.events'::regclass, 'Admin can delete events', format('DELETE TO authenticated USING (%s)', admin_check)),
    ('public.glossary'::regclass, 'Public can read glossary', 'SELECT TO PUBLIC USING (true)'),
    ('public.glossary'::regclass, 'Admin can insert glossary', format('INSERT TO authenticated WITH CHECK (%s)', admin_check)),
    ('public.glossary'::regclass, 'Admin can update glossary', format('UPDATE TO authenticated USING (%1$s) WITH CHECK (%1$s)', admin_check)),
    ('public.glossary'::regclass, 'Admin can delete glossary', format('DELETE TO authenticated USING (%s)', admin_check)),
    ('storage.objects'::regclass, 'Admin can upload event photos 1rdror8_0', format('INSERT TO authenticated WITH CHECK (%s)', event_photos_check)),
    ('storage.objects'::regclass, 'Admin can update event photo 1rdror8_0', format('UPDATE TO authenticated USING (%s)', event_photos_check)),
    ('storage.objects'::regclass, 'Admin can update event photo 1rdror8_1', format('SELECT TO authenticated USING (%s)', event_photos_check)),
    ('storage.objects'::regclass, 'Admin can delete event photos 1rdror8_0', format('DELETE TO authenticated USING (%s)', event_photos_check)),
    ('storage.objects'::regclass, 'Admin can delete event photos 1rdror8_1', format('SELECT TO authenticated USING (%s)', event_photos_check))
  ) AS expected(table_name, policy_name, clause)
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON %s', policy.policy_name, policy.table_name);
    EXECUTE format('CREATE POLICY %I ON %s FOR %s', policy.policy_name, policy.table_name, policy.clause);
  END LOOP;

  -- Permissive policies combine with OR. Keep UID authorization as a
  -- separate requirement even if another permissive policy is installed.
  FOR target IN SELECT * FROM (VALUES
    ('public.events'::regclass, admin_check),
    ('public.glossary'::regclass, admin_check),
    ('storage.objects'::regclass, format('bucket_id IS DISTINCT FROM %L OR (%s)', 'event-photos', admin_check))
  ) AS guarded(table_name, predicate)
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS app_base_uid_insert ON %s', target.table_name);
    EXECUTE format('DROP POLICY IF EXISTS app_base_uid_update ON %s', target.table_name);
    EXECUTE format('DROP POLICY IF EXISTS app_base_uid_delete ON %s', target.table_name);
    EXECUTE format('CREATE POLICY app_base_uid_insert ON %s AS RESTRICTIVE FOR INSERT TO PUBLIC WITH CHECK (%s)', target.table_name, target.predicate);
    EXECUTE format('CREATE POLICY app_base_uid_update ON %s AS RESTRICTIVE FOR UPDATE TO PUBLIC USING (%2$s) WITH CHECK (%2$s)', target.table_name, target.predicate);
    EXECUTE format('CREATE POLICY app_base_uid_delete ON %s AS RESTRICTIVE FOR DELETE TO PUBLIC USING (%s)', target.table_name, target.predicate);
  END LOOP;
END;
$application_base_policies$;

COMMIT;
