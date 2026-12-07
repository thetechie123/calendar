-- ============================================================
-- TIRUMALA VERSE — WEB PUSH NOTIFICATION DATABASE ARCHITECTURE
-- ============================================================

BEGIN;
DO $preserve_enforcement$
BEGIN
  IF EXISTS (
    SELECT FROM pg_policies WHERE schemaname = 'public' AND policyname = 'admin_mfa_insert'
  ) THEN
    RAISE EXCEPTION 'Administrator MFA is already enforced. Use a targeted migration to preserve the active policies.';
  END IF;
END $preserve_enforcement$;

-- SET LOCAL tirumala.admin_uid = '<verified Auth user UUID>';

-- 1. PUSH SUBSCRIPTIONS TABLE
CREATE TABLE IF NOT EXISTS public.push_subscriptions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    endpoint TEXT NOT NULL UNIQUE,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    user_agent TEXT,
    is_active BOOLEAN DEFAULT true,
    failure_count INT DEFAULT 0,
    last_success_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT now(),
    updated_at TIMESTAMPTZ DEFAULT now(),
    subscribed_temples TEXT[] DEFAULT ARRAY['tirumala-main', 'tiruchanur']
);

ALTER TABLE public.push_subscriptions
    ADD COLUMN IF NOT EXISTS subscribed_temples TEXT[] DEFAULT ARRAY['tirumala-main', 'tiruchanur'];

UPDATE public.push_subscriptions
    SET subscribed_temples = ARRAY['tirumala-main', 'tiruchanur']
    WHERE subscribed_temples IS NULL OR array_length(subscribed_temples, 1) IS NULL;

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_active 
    ON public.push_subscriptions(is_active) 
    WHERE is_active = true;

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_temples
    ON public.push_subscriptions USING GIN (subscribed_temples)
    WHERE is_active = true;

ALTER TABLE public.push_subscriptions ENABLE ROW LEVEL SECURITY;

-- Strict Zero-Trust Boundary: Deny all direct client access
CREATE POLICY "No direct client insert" ON public.push_subscriptions FOR INSERT TO anon, authenticated WITH CHECK (false);
CREATE POLICY "No direct client select" ON public.push_subscriptions FOR SELECT TO anon, authenticated USING (false);
CREATE POLICY "No direct client update" ON public.push_subscriptions FOR UPDATE TO anon, authenticated USING (false);
CREATE POLICY "No direct client delete" ON public.push_subscriptions FOR DELETE TO anon, authenticated USING (false);

-- Install the ownership RPCs from push_subscription_ownership.sql.

-- 4. DUPLICATE PREVENTION LOG TABLE
CREATE TABLE IF NOT EXISTS public.notification_dispatch_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    notification_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    subscription_id UUID NOT NULL REFERENCES public.push_subscriptions(id) ON DELETE CASCADE,
    dispatched_at TIMESTAMPTZ DEFAULT now(),
    CONSTRAINT unique_dispatch_per_sub UNIQUE (notification_type, entity_id, subscription_id)
);

ALTER TABLE public.notification_dispatch_logs ENABLE ROW LEVEL SECURITY;
CREATE POLICY "No public access dispatch logs" ON public.notification_dispatch_logs FOR ALL TO anon, authenticated USING (false);

-- 5. ADMIN CUSTOM NOTIFICATIONS TABLE
CREATE TABLE IF NOT EXISTS public.admin_custom_notifications (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    url TEXT NOT NULL DEFAULT 'https://thetirumalaverse.in/',
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'dispatching', 'completed', 'failed')),
    created_by UUID REFERENCES auth.users(id),
    created_at TIMESTAMPTZ DEFAULT now(),
    dispatched_at TIMESTAMPTZ,
    recipient_count INT DEFAULT 0,
    success_count INT DEFAULT 0,
    failure_count INT DEFAULT 0,
    deactivated_count INT DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_admin_custom_notifications_status
    ON public.admin_custom_notifications(status);

CREATE INDEX IF NOT EXISTS idx_admin_custom_notifications_created_at
    ON public.admin_custom_notifications(created_at DESC);

ALTER TABLE public.admin_custom_notifications ENABLE ROW LEVEL SECURITY;

-- Strict RLS: Anon users get ZERO access
CREATE POLICY "No anon access custom notifications"
    ON public.admin_custom_notifications FOR ALL TO anon USING (false);

-- Project-specific authorization is resolved once at installation time.
DO $push_admin$
DECLARE
    admin_uid uuid := nullif(current_setting('tirumala.admin_uid', true), '')::uuid;
    admin_check text;
BEGIN
    IF admin_uid IS NULL OR NOT EXISTS (SELECT FROM auth.users WHERE id = admin_uid) THEN
        RAISE EXCEPTION 'Set tirumala.admin_uid privately to the verified administrator before applying this SQL';
    END IF;
    admin_check := format('(SELECT auth.uid()) = %L::uuid', admin_uid);
    EXECUTE format('CREATE POLICY "Admin select custom notifications" ON public.admin_custom_notifications FOR SELECT TO authenticated USING (%s)', admin_check);
    EXECUTE format('CREATE POLICY "Admin insert custom notifications" ON public.admin_custom_notifications FOR INSERT TO authenticated WITH CHECK (%s)', admin_check);
    EXECUTE format($definition$
        CREATE OR REPLACE FUNCTION public.get_active_push_subscriptions_count()
        RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
        BEGIN
            IF (%1$s) IS NOT TRUE THEN
                RAISE EXCEPTION 'Access denied. Only the authorized admin can query subscriber counts.';
            END IF;
            RETURN (SELECT count(*)::int FROM public.push_subscriptions WHERE is_active = true);
        END;
        $body$;
    $definition$, admin_check);
END;
$push_admin$;

REVOKE ALL PRIVILEGES ON TABLE public.push_subscriptions, public.notification_dispatch_logs,
    public.admin_custom_notifications FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON TABLE public.admin_custom_notifications TO authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.push_subscriptions, public.admin_custom_notifications TO service_role;
GRANT SELECT, INSERT ON TABLE public.notification_dispatch_logs TO service_role;

REVOKE EXECUTE ON FUNCTION public.get_active_push_subscriptions_count()
    FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_active_push_subscriptions_count() TO authenticated;

-- 7. ATOMIC DISPATCH CLAIM RPC (Per Subscription)
-- Eliminates race conditions by attempting atomic INSERT before network delivery.
-- Returns true if claim succeeded, false if already claimed by another worker process.
CREATE OR REPLACE FUNCTION public.claim_notification_dispatch(
    p_notification_type TEXT,
    p_entity_id TEXT,
    p_subscription_id UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    INSERT INTO public.notification_dispatch_logs (
        notification_type,
        entity_id,
        subscription_id,
        dispatched_at
    )
    VALUES (
        p_notification_type,
        p_entity_id,
        p_subscription_id,
        now()
    )
    ON CONFLICT (notification_type, entity_id, subscription_id) DO NOTHING;

    RETURN FOUND;
END;
$$;

-- 8. ATOMIC ADMIN NOTIFICATION CLAIM RPC (Per Notification Row)
-- Ensures only one worker process claims a pending admin notification.
CREATE OR REPLACE FUNCTION public.claim_admin_notification(p_notification_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_updated INT;
BEGIN
    UPDATE public.admin_custom_notifications
    SET status = 'dispatching', dispatched_at = now()
    WHERE id = p_notification_id AND status = 'pending';

    GET DIAGNOSTICS v_updated = ROW_COUNT;
    RETURN v_updated > 0;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.claim_admin_notification(uuid)
    FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.claim_notification_dispatch(text, text, uuid)
    FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.claim_admin_notification(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_notification_dispatch(text, text, uuid) TO service_role;

COMMIT;
