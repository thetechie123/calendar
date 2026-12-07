-- Verify two independent TOTP authenticators in separate sign-ins and rehearse owner recovery first.
BEGIN;
SET LOCAL lock_timeout = '5s';
-- SET LOCAL tirumala.admin_uid = '<verified Auth user UUID>';

DO $admin_mfa$
DECLARE
  admin_uid uuid := nullif(current_setting('tirumala.admin_uid', true), '')::uuid;
  access_check text;
  app_table regclass;
  storage_check text;
BEGIN
  IF admin_uid IS NULL OR (
    SELECT count(*) FROM auth.mfa_factors WHERE user_id = admin_uid AND factor_type = 'totp' AND status = 'verified'
  ) < 2 THEN
    RAISE EXCEPTION 'Verify two administrator TOTP factors before applying enforcement';
  END IF;

  access_check := format('((SELECT auth.uid()) = %L::uuid AND (SELECT auth.jwt() ->> ''aal'') = ''aal2'')', admin_uid);
  FOREACH app_table IN ARRAY ARRAY[
    'public.events'::regclass, 'public.glossary'::regclass, 'public.token_faqs'::regclass,
    'public.token_days'::regclass, 'public.token_observations'::regclass,
    'public.admin_custom_notifications'::regclass
  ] LOOP
    IF NOT EXISTS (SELECT FROM pg_class WHERE oid = app_table AND relrowsecurity) THEN
      RAISE EXCEPTION 'Expected RLS on %', app_table;
    END IF;
    EXECUTE format('DROP POLICY IF EXISTS admin_mfa_insert ON %s', app_table);
    EXECUTE format('DROP POLICY IF EXISTS admin_mfa_update ON %s', app_table);
    EXECUTE format('DROP POLICY IF EXISTS admin_mfa_delete ON %s', app_table);
    EXECUTE format('CREATE POLICY admin_mfa_insert ON %s AS RESTRICTIVE FOR INSERT TO PUBLIC WITH CHECK (%s)', app_table, access_check);
    EXECUTE format('CREATE POLICY admin_mfa_update ON %s AS RESTRICTIVE FOR UPDATE TO PUBLIC USING (%s) WITH CHECK (%s)', app_table, access_check, access_check);
    EXECUTE format('CREATE POLICY admin_mfa_delete ON %s AS RESTRICTIVE FOR DELETE TO PUBLIC USING (%s)', app_table, access_check);
  END LOOP;

  EXECUTE format('ALTER POLICY "Admin select token_faqs" ON public.token_faqs USING (%s)', access_check);
  EXECUTE format('ALTER POLICY "Admin select custom notifications" ON public.admin_custom_notifications USING (%s)', access_check);

  -- Any permissive SELECT or ALL policy must still satisfy these read guards.
  DROP POLICY IF EXISTS admin_faq_protected_select ON public.token_faqs;
  DROP POLICY IF EXISTS admin_notifications_protected_select ON public.admin_custom_notifications;
  EXECUTE format('CREATE POLICY admin_faq_protected_select ON public.token_faqs AS RESTRICTIVE FOR SELECT TO PUBLIC USING (is_active IS TRUE OR (%s))', access_check);
  EXECUTE format('CREATE POLICY admin_notifications_protected_select ON public.admin_custom_notifications AS RESTRICTIVE FOR SELECT TO PUBLIC USING (%s)', access_check);


  IF NOT EXISTS (SELECT FROM pg_class WHERE oid = 'storage.objects'::regclass AND relrowsecurity) THEN
    RAISE EXCEPTION 'Review Storage RLS before applying enforcement';
  END IF;
  storage_check := format('(bucket_id IS DISTINCT FROM ''event-photos'' OR %s)', access_check);
  DROP POLICY IF EXISTS app_event_photos_mfa_insert ON storage.objects;
  DROP POLICY IF EXISTS app_event_photos_mfa_update ON storage.objects;
  DROP POLICY IF EXISTS app_event_photos_mfa_delete ON storage.objects;
  EXECUTE format('CREATE POLICY app_event_photos_mfa_insert ON storage.objects AS RESTRICTIVE FOR INSERT TO PUBLIC WITH CHECK (%s)', storage_check);
  EXECUTE format('CREATE POLICY app_event_photos_mfa_update ON storage.objects AS RESTRICTIVE FOR UPDATE TO PUBLIC USING (%s) WITH CHECK (%s)', storage_check, storage_check);
  EXECUTE format('CREATE POLICY app_event_photos_mfa_delete ON storage.objects AS RESTRICTIVE FOR DELETE TO PUBLIC USING (%s)', storage_check);

  EXECUTE format($definition$
    CREATE OR REPLACE FUNCTION public.get_active_push_subscriptions_count()
    RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
    BEGIN
      IF (%s) IS NOT TRUE THEN RAISE EXCEPTION 'A verified administrator session is required'; END IF;
      RETURN (SELECT count(*)::int FROM public.push_subscriptions WHERE is_active = true);
    END;
    $body$;
  $definition$, access_check);
END;
$admin_mfa$;

REVOKE EXECUTE ON FUNCTION public.get_active_push_subscriptions_count()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_active_push_subscriptions_count() TO authenticated;

COMMIT;
