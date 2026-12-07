-- Follow-up only. Review the live callers and policy names before any application.
BEGIN;
DO $preserve_enforcement$
BEGIN
  IF EXISTS (
    SELECT FROM pg_policies WHERE schemaname = 'public' AND policyname = 'admin_mfa_insert'
  ) THEN
    RAISE EXCEPTION 'Administrator MFA is already enforced. Use a targeted migration to preserve the active policies.';
  END IF;
END $preserve_enforcement$;

SET LOCAL lock_timeout = '5s';
-- SET LOCAL tirumala.admin_uid = '<verified Auth user UUID>';

DO $restrict_admin$
DECLARE
  admin_uid uuid := nullif(current_setting('tirumala.admin_uid', true), '')::uuid;
  admin_check text;
BEGIN
  IF admin_uid IS NULL OR NOT EXISTS (SELECT FROM auth.users WHERE id = admin_uid) THEN
    RAISE EXCEPTION 'Set tirumala.admin_uid privately to the verified administrator before applying this SQL';
  END IF;
  IF EXISTS (
    SELECT FROM pg_class WHERE oid IN (
      'public.events'::regclass, 'public.glossary'::regclass, 'public.token_faqs'::regclass,
      'public.admin_custom_notifications'::regclass, 'public.push_subscriptions'::regclass,
      'public.notification_dispatch_logs'::regclass
    ) AND NOT relrowsecurity
  ) THEN
    RAISE EXCEPTION 'Review application RLS before applying client grants';
  END IF;
  admin_check := format('(SELECT auth.uid()) = %L::uuid', admin_uid);

  EXECUTE format('ALTER POLICY "Admin select token_faqs" ON public.token_faqs USING (%s)', admin_check);
  EXECUTE format('ALTER POLICY "Admin insert token_faqs" ON public.token_faqs WITH CHECK (%s)', admin_check);
  EXECUTE format('ALTER POLICY "Admin update token_faqs" ON public.token_faqs USING (%s) WITH CHECK (%s)', admin_check, admin_check);
  EXECUTE format('ALTER POLICY "Admin delete token_faqs" ON public.token_faqs USING (%s)', admin_check);
  EXECUTE format('ALTER POLICY "Admin select custom notifications" ON public.admin_custom_notifications USING (%s)', admin_check);
  EXECUTE format('ALTER POLICY "Admin insert custom notifications" ON public.admin_custom_notifications WITH CHECK (%s)', admin_check);
END;
$restrict_admin$;

REVOKE ALL PRIVILEGES ON TABLE
  public.events, public.glossary, public.token_faqs, public.admin_custom_notifications,
  public.push_subscriptions, public.notification_dispatch_logs
  FROM PUBLIC, anon, authenticated;

GRANT SELECT ON TABLE public.events, public.glossary, public.token_faqs TO anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.events, public.glossary, public.token_faqs TO authenticated;
GRANT SELECT, INSERT ON TABLE public.admin_custom_notifications TO authenticated;

COMMIT;
