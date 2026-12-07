-- Approved recovery only. Keep the admission RPC, ownership and table grants intact.
BEGIN;
SET LOCAL lock_timeout = '5s';
-- SET LOCAL tirumala.admin_uid = '<verified Auth user UUID>';

DO $restore_uid_only$
DECLARE
  admin_uid uuid := nullif(current_setting('tirumala.admin_uid', true), '')::uuid;
  admin_check text;
  app_table regclass;
  storage_check text;
BEGIN
  IF admin_uid IS NULL OR NOT EXISTS (SELECT FROM auth.users WHERE id = admin_uid) THEN
    RAISE EXCEPTION 'Configure the verified administrator UID privately';
  END IF;

  -- An unexpected permissive policy must not become a bypass. Keep the
  -- write restrictions and replace only their AAL2 requirement.
  admin_check := format('(SELECT auth.uid()) = %L::uuid', admin_uid);
  LOCK TABLE public.events, public.glossary, public.token_faqs, public.token_days,
    public.token_observations, public.admin_custom_notifications, storage.objects
    IN SHARE ROW EXCLUSIVE MODE;

  IF EXISTS (
    SELECT FROM pg_class AS c
    CROSS JOIN (VALUES ('anon'), ('authenticated')) AS client(role_name)
    WHERE c.oid IN (
      'public.events'::regclass, 'public.glossary'::regclass, 'public.token_faqs'::regclass,
      'public.token_days'::regclass, 'public.token_observations'::regclass,
      'public.admin_custom_notifications'::regclass, 'storage.objects'::regclass
    ) AND (
      NOT c.relrowsecurity
      OR has_table_privilege(client.role_name, c.oid, 'TRUNCATE')
      OR pg_has_role(client.role_name, c.relowner, 'MEMBER')
      OR EXISTS (
        SELECT FROM pg_roles AS elevated
        WHERE (elevated.rolsuper OR elevated.rolbypassrls)
          AND pg_has_role(client.role_name, elevated.oid, 'MEMBER')
      )
    )
  ) THEN
    RAISE EXCEPTION 'Unsafe client privileges or RLS settings prevent MFA rollback';
  END IF;

  FOREACH app_table IN ARRAY ARRAY[
    'public.events'::regclass, 'public.glossary'::regclass, 'public.token_faqs'::regclass,
    'public.token_days'::regclass, 'public.token_observations'::regclass,
    'public.admin_custom_notifications'::regclass
  ] LOOP
    EXECUTE format('DROP POLICY IF EXISTS admin_mfa_insert ON %s', app_table);
    EXECUTE format('DROP POLICY IF EXISTS admin_mfa_update ON %s', app_table);
    EXECUTE format('DROP POLICY IF EXISTS admin_mfa_delete ON %s', app_table);
    EXECUTE format('CREATE POLICY admin_mfa_insert ON %s AS RESTRICTIVE FOR INSERT TO PUBLIC WITH CHECK (%s)', app_table, admin_check);
    EXECUTE format('CREATE POLICY admin_mfa_update ON %s AS RESTRICTIVE FOR UPDATE TO PUBLIC USING (%2$s) WITH CHECK (%2$s)', app_table, admin_check);
    EXECUTE format('CREATE POLICY admin_mfa_delete ON %s AS RESTRICTIVE FOR DELETE TO PUBLIC USING (%s)', app_table, admin_check);
  END LOOP;

  DROP POLICY IF EXISTS app_event_photos_mfa_insert ON storage.objects;
  DROP POLICY IF EXISTS app_event_photos_mfa_update ON storage.objects;
  DROP POLICY IF EXISTS app_event_photos_mfa_delete ON storage.objects;

  storage_check := format('(bucket_id IS DISTINCT FROM ''event-photos'' OR %s)', admin_check);
  EXECUTE format('CREATE POLICY app_event_photos_mfa_insert ON storage.objects AS RESTRICTIVE FOR INSERT TO PUBLIC WITH CHECK (%s)', storage_check);
  EXECUTE format('CREATE POLICY app_event_photos_mfa_update ON storage.objects AS RESTRICTIVE FOR UPDATE TO PUBLIC USING (%1$s) WITH CHECK (%1$s)', storage_check);
  EXECUTE format('CREATE POLICY app_event_photos_mfa_delete ON storage.objects AS RESTRICTIVE FOR DELETE TO PUBLIC USING (%s)', storage_check);

  EXECUTE format('ALTER POLICY "Admin select token_faqs" ON public.token_faqs USING (%s)', admin_check);
  EXECUTE format('ALTER POLICY "Admin select custom notifications" ON public.admin_custom_notifications USING (%s)', admin_check);

  -- Any permissive SELECT or ALL policy must still satisfy these read guards.
  DROP POLICY IF EXISTS admin_faq_protected_select ON public.token_faqs;
  DROP POLICY IF EXISTS admin_notifications_protected_select ON public.admin_custom_notifications;
  EXECUTE format('CREATE POLICY admin_faq_protected_select ON public.token_faqs AS RESTRICTIVE FOR SELECT TO PUBLIC USING (is_active IS TRUE OR (%s))', admin_check);
  EXECUTE format('CREATE POLICY admin_notifications_protected_select ON public.admin_custom_notifications AS RESTRICTIVE FOR SELECT TO PUBLIC USING (%s)', admin_check);

  EXECUTE format($definition$
    CREATE OR REPLACE FUNCTION public.get_active_push_subscriptions_count()
    RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
    BEGIN
      IF (%s) IS NOT TRUE THEN RAISE EXCEPTION 'Administrator authorization required'; END IF;
      RETURN (SELECT count(*)::int FROM public.push_subscriptions WHERE is_active = true);
    END;
    $body$;
  $definition$, admin_check);
END;
$restore_uid_only$;

REVOKE EXECUTE ON FUNCTION public.get_active_push_subscriptions_count()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_active_push_subscriptions_count() TO authenticated;

COMMIT;
