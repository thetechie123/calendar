-- Stage before enabling VITE_ADMIN_TOTP_ENABLED. This step does not change RLS.
BEGIN;
-- SET LOCAL tirumala.admin_uid = '<verified Auth user UUID>';

DO $admin_mfa$
DECLARE
  admin_uid uuid := nullif(current_setting('tirumala.admin_uid', true), '')::uuid;
BEGIN
  IF admin_uid IS NULL OR NOT EXISTS (SELECT FROM auth.users WHERE id = admin_uid) THEN
    RAISE EXCEPTION 'Configure the verified administrator UID privately';
  END IF;

  EXECUTE format($definition$
    CREATE OR REPLACE FUNCTION public.admin_mfa_status()
    RETURNS text LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $body$
      SELECT CASE
        WHEN (SELECT auth.uid()) IS DISTINCT FROM %L::uuid THEN 'denied'
        WHEN (SELECT auth.jwt() ->> 'aal') = 'aal2' THEN 'verified'
        ELSE 'challenge'
      END
    $body$;
  $definition$, admin_uid);
END;
$admin_mfa$;

REVOKE EXECUTE ON FUNCTION public.admin_mfa_status() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_mfa_status() TO authenticated;
COMMIT;
