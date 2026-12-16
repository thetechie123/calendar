-- Operator-only aggregate monitoring, queried on demand. Apply after revised timing and announcement dispatch.
BEGIN;
CREATE FUNCTION public.notification_queue_health()
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH subscribers AS (
    SELECT count(*) AS active,
           count(*) FILTER (WHERE 'tirumala-main'=ANY(coalesce(subscribed_temples,ARRAY['tirumala-main']))) AS srivari
    FROM public.push_subscriptions WHERE is_active IS TRUE
  ), reminders AS (
    SELECT count(*) FILTER (WHERE timing_policy=1 AND status IN ('pending','claimed','sending')) AS legacy_held,
           count(*) FILTER (WHERE timing_policy=2 AND status IN ('pending','claimed','sending')) AS pending,
           count(*) FILTER (WHERE timing_policy=2 AND next_attempt_at<=now() AND status IN ('pending','claimed','sending')) AS due,
           min(remind_at) FILTER (WHERE timing_policy=2 AND next_attempt_at<=now() AND status IN ('pending','claimed','sending')) AS oldest_due,
           min(starts_at-interval '15 minutes') FILTER (WHERE timing_policy=2 AND remind_at<=now()
             AND status IN ('pending','claimed','sending')) AS earliest_cutoff,
           count(*) FILTER (WHERE timing_policy=2 AND updated_at>=now()-interval '1 day'
             AND status IN ('failed','unknown','expired')) AS failed_or_expired_day
    FROM push_security.event_reminders
  ), outbox AS (
    SELECT j.created_at,
           CASE WHEN j.snapshot_at IS NULL THEN subscribers.active ELSE
             (SELECT count(*) FROM public.notification_dispatch_logs l
              WHERE l.notification_type='admin_announcement' AND l.entity_id=j.id::text
                AND l.delivery_state IN ('ready','sending')) END AS remaining
    FROM public.admin_custom_notifications j CROSS JOIN subscribers
    WHERE j.status IN ('pending','dispatching') AND j.announcement_id IS NOT NULL
  ), admin AS (
    SELECT count(*) AS pending, min(created_at) AS oldest, coalesce(sum(remaining),0) AS unsent,
           coalesce(sum((remaining+15)/16),0) AS estimated_ticks
    FROM outbox
  )
  SELECT jsonb_build_object(
    'activeSubscribers',subscribers.active,
    'personal',jsonb_build_object(
      'pending',reminders.pending,'due',reminders.due,'oldestDueAt',reminders.oldest_due,
      'oldestDueAgeSeconds',extract(epoch FROM now()-reminders.oldest_due),
      'estimatedDueTicks',(reminders.due+15)/16,'earliestCutoffAt',reminders.earliest_cutoff,
      'cutoffWarning',coalesce(reminders.earliest_cutoff<=now()+make_interval(secs=>greatest(120,(reminders.due+15)/16*60)),false),
      'failedOrExpired24h',reminders.failed_or_expired_day,'legacyHeld',reminders.legacy_held),
    'srivari',jsonb_build_object(
      'activeSubscribers',subscribers.srivari,'fullAudienceTicks',(subscribers.srivari+31)/32,
      'upcomingCapacityWarning',(subscribers.srivari+31)/32>=13,
      'morningCapacityWarning',(subscribers.srivari+31)/32>=28),
    'administrator',jsonb_build_object(
      'pendingJobs',admin.pending,'oldestPendingAt',admin.oldest,'oldestPendingAgeSeconds',extract(epoch FROM now()-admin.oldest),
      'unsentRecipients',admin.unsent,'estimatedTicks',admin.estimated_ticks,
      'failedJobs24h',(SELECT count(*) FROM public.admin_custom_notifications
        WHERE announcement_id IS NOT NULL AND status='failed' AND dispatched_at>=now()-interval '1 day'))
  ) FROM subscribers CROSS JOIN reminders CROSS JOIN admin;
$$;
REVOKE EXECUTE ON FUNCTION public.notification_queue_health() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.notification_queue_health() TO service_role;
COMMIT;
