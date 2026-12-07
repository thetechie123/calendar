-- Release 1.1.1 permission-only migration for an existing push notification schema.
-- Revoking PUBLIC removes the implicit PostgreSQL grant; revoke Supabase client grants separately.
BEGIN;

REVOKE EXECUTE ON FUNCTION public.claim_admin_notification(uuid)
    FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.claim_notification_dispatch(text, text, uuid)
    FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.claim_admin_notification(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_notification_dispatch(text, text, uuid) TO service_role;

COMMIT;
