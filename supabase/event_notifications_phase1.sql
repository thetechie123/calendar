-- ============================================================
-- TIRUMALA VERSE — EVENT NOTIFICATIONS PHASE 1 SCHEMA MIGRATION
-- Database & Schema Foundation for Event Notifications
-- ============================================================

-- 1. PUSH SUBSCRIPTIONS SCHEMA EXTENSION
-- Add subscribed_temples column if it does not exist (defaulting to both eligible temples)
ALTER TABLE public.push_subscriptions 
    ADD COLUMN IF NOT EXISTS subscribed_temples TEXT[] DEFAULT ARRAY['tirumala-main', 'tiruchanur'];

-- Idempotent Backfill: Ensure any pre-existing subscriptions remain valid and active for both eligible temples
UPDATE public.push_subscriptions 
    SET subscribed_temples = ARRAY['tirumala-main', 'tiruchanur'] 
    WHERE subscribed_temples IS NULL OR array_length(subscribed_temples, 1) IS NULL;

-- Index for efficient temple-filtered subscriber lookups during notification dispatch
CREATE INDEX IF NOT EXISTS idx_push_subscriptions_temples 
    ON public.push_subscriptions USING GIN (subscribed_temples)
    WHERE is_active = true;


-- 2. PUBLIC EVENTS SCHEMA EXTENSION
-- Add structured event start_time field (TIME WITHOUT TIME ZONE, nullable for all-day events)
-- Add cancellation tracking flag (is_cancelled BOOLEAN, defaulting to false)
-- Add notification eligibility flag (notification_eligible BOOLEAN, defaulting to true)
-- Existing human-readable time field and description are preserved intact.
ALTER TABLE public.events 
    ADD COLUMN IF NOT EXISTS start_time TIME,
    ADD COLUMN IF NOT EXISTS is_cancelled BOOLEAN DEFAULT false,
    ADD COLUMN IF NOT EXISTS notification_eligible BOOLEAN DEFAULT true;


-- Install the ownership RPCs from push_subscription_ownership.sql.
