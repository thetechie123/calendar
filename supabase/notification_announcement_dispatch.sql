BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.public_notifications
  ADD COLUMN revision integer NOT NULL DEFAULT 0,
  ADD COLUMN edited_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN publication_mode text CHECK (publication_mode IN ('history', 'notify'));
UPDATE public.public_notifications SET publication_mode = 'history' WHERE published_at IS NOT NULL;

ALTER TABLE public.admin_custom_notifications
  ADD COLUMN announcement_id uuid UNIQUE REFERENCES public.public_notifications(id),
  ADD COLUMN snapshot_at timestamptz,
  ADD COLUMN lease_token uuid,
  ADD COLUMN lease_until timestamptz,
  ADD COLUMN retry_version integer NOT NULL DEFAULT 0,
  ADD COLUMN retryable_count integer NOT NULL DEFAULT 0,
  ADD COLUMN unknown_count integer NOT NULL DEFAULT 0,
  ADD COLUMN skipped_count integer NOT NULL DEFAULT 0;

ALTER TABLE public.notification_dispatch_logs
  ADD COLUMN delivery_state text CHECK (delivery_state IN (
    'ready', 'sending', 'accepted', 'retryable', 'failed', 'expired', 'unknown', 'skipped'
  )),
  ADD COLUMN attempt_count integer NOT NULL DEFAULT 0;

CREATE INDEX announcement_dispatch_ready_idx
  ON public.notification_dispatch_logs (entity_id, subscription_id)
  WHERE notification_type = 'admin_announcement' AND delivery_state = 'ready';

-- The preceding RPC and the browser's legacy outbox insert are replaced by one transaction.
DROP FUNCTION public.publish_public_notification(text, text, text, date, boolean);
REVOKE SELECT, INSERT ON public.admin_custom_notifications FROM PUBLIC, anon, authenticated;
GRANT SELECT (id, title, body, url, status, created_by, created_at, dispatched_at,
  recipient_count, success_count, failure_count, deactivated_count, announcement_id)
  ON public.admin_custom_notifications TO authenticated;

-- Older workers may continue processing broadcasts during the cutover.
CREATE OR REPLACE FUNCTION public.claim_admin_notification(p_notification_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  UPDATE public.admin_custom_notifications SET status = 'dispatching', dispatched_at = now()
    WHERE id = p_notification_id AND status = 'pending' AND announcement_id IS NULL;
  RETURN FOUND;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.claim_admin_notification(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_admin_notification(uuid) TO service_role;

CREATE FUNCTION push_security.require_announcement_admin()
RETURNS void LANGUAGE plpgsql STABLE SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF (SELECT auth.uid()) IS NULL OR (SELECT auth.jwt() ->> 'aal') IS DISTINCT FROM 'aal2'
    OR (SELECT public.admin_mfa_status()) IS DISTINCT FROM 'verified' THEN
    RAISE EXCEPTION 'A verified administrator session is required' USING ERRCODE = '42501';
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION push_security.require_announcement_admin() FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.save_notification_announcement(
  p_id uuid, p_revision integer, p_title text, p_body text, p_event_id text,
  p_event_date date, p_action text, p_english_reviewed boolean
)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  item public.public_notifications%ROWTYPE;
BEGIN
  PERFORM push_security.require_announcement_admin();
  IF p_id IS NULL OR p_revision IS NULL OR p_revision < 0
    OR p_action IS NULL OR p_action NOT IN ('draft', 'history', 'notify') THEN
    RAISE EXCEPTION 'Choose a valid announcement action' USING ERRCODE = '22023';
  END IF;

  IF p_revision = 0 THEN
    INSERT INTO public.public_notifications(id, title, body, event_id, event_date)
    VALUES (p_id, btrim(p_title), btrim(p_body), p_event_id, p_event_date)
    ON CONFLICT (id) DO NOTHING;
  END IF;
  SELECT * INTO item FROM public.public_notifications WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Announcement draft changed. Refresh and try again' USING ERRCODE = '40001';
  END IF;

  -- Once published, the action and content are fixed for this ID, including after withdrawal.
  IF item.publication_mode IS NOT NULL THEN RETURN p_id; END IF;
  IF item.revision <> p_revision THEN
    IF p_action = 'draft' AND (item.title, item.body, item.event_id, item.event_date)
      IS NOT DISTINCT FROM (btrim(p_title), btrim(p_body), p_event_id, p_event_date) THEN
      RETURN p_id;
    END IF;
    RAISE EXCEPTION 'Announcement draft changed. Refresh and try again' USING ERRCODE = '40001';
  END IF;

  IF p_action <> 'draft' AND p_english_reviewed IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Review the English title and message before publishing' USING ERRCODE = '22023';
  END IF;

  UPDATE public.public_notifications
    SET title = btrim(p_title), body = btrim(p_body), event_id = p_event_id, event_date = p_event_date,
        revision = revision + 1, edited_at = now(),
        published_at = CASE WHEN p_action <> 'draft' THEN now() END,
        publication_mode = CASE WHEN p_action <> 'draft' THEN p_action END
    WHERE id = p_id;

  IF p_action = 'notify' THEN
    INSERT INTO public.admin_custom_notifications(announcement_id, title, body, url, created_by)
    VALUES (p_id, btrim(p_title), btrim(p_body), 'https://thetirumalaverse.in/?announcement=' || p_id, auth.uid());
  END IF;
  RETURN p_id;
END;
$$;

CREATE FUNCTION public.list_notification_announcements(p_id uuid DEFAULT NULL)
RETURNS TABLE (
  id uuid, title text, body text, event_id text, event_date date, revision integer, published_at timestamptz,
  publication_mode text, push_status text, retry_version integer, recipient_count integer, success_count integer,
  failure_count integer, deactivated_count integer, retryable_count integer, unknown_count integer, skipped_count integer
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  PERFORM push_security.require_announcement_admin();
  RETURN QUERY
    SELECT a.id, a.title, a.body, a.event_id, a.event_date, a.revision, a.published_at, a.publication_mode,
      j.status, j.retry_version, j.recipient_count, j.success_count, j.failure_count,
      j.deactivated_count, j.retryable_count, j.unknown_count, j.skipped_count
    FROM public.public_notifications a
    LEFT JOIN public.admin_custom_notifications j ON j.announcement_id = a.id
    WHERE p_id IS NULL OR a.id = p_id
    ORDER BY a.edited_at DESC, a.id DESC LIMIT 30;
END;
$$;

CREATE FUNCTION public.retry_notification_announcement(p_id uuid, p_retry_version integer)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  job public.admin_custom_notifications%ROWTYPE;
BEGIN
  PERFORM push_security.require_announcement_admin();
  SELECT j.* INTO job FROM public.admin_custom_notifications j
    JOIN public.public_notifications a ON a.id = j.announcement_id
    WHERE a.id = p_id AND a.published_at <= now() FOR UPDATE OF j;
  IF NOT FOUND OR job.status <> 'failed' OR job.retry_version IS DISTINCT FROM p_retry_version THEN
    RETURN false;
  END IF;

  UPDATE public.notification_dispatch_logs
    SET delivery_state = 'ready'
    WHERE notification_type = 'admin_announcement' AND entity_id = job.id::text
      AND delivery_state = 'retryable' AND attempt_count < 3;
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE public.admin_custom_notifications SET status = 'pending',
    retry_version = retry_version + 1, retryable_count = 0 WHERE id = job.id;
  RETURN true;
END;
$$;

CREATE FUNCTION public.begin_announcement_dispatch(p_id uuid, p_token uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  job public.admin_custom_notifications%ROWTYPE;
  item public.public_notifications%ROWTYPE;
BEGIN
  IF p_token IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO job FROM public.admin_custom_notifications WHERE id = p_id AND announcement_id IS NOT NULL
    AND (status = 'pending' OR (status = 'dispatching' AND lease_until <= now())) FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;

  SELECT * INTO item FROM public.public_notifications WHERE id = job.announcement_id;
  IF item.published_at IS NULL OR item.published_at > now() THEN
    UPDATE public.admin_custom_notifications SET status = 'failed', retryable_count = 0,
      lease_token = NULL, lease_until = NULL WHERE id = p_id;
    RETURN NULL;
  END IF;

  IF job.snapshot_at IS NULL THEN
    INSERT INTO public.notification_dispatch_logs(notification_type, entity_id, subscription_id, delivery_state)
    SELECT 'admin_announcement', p_id::text, s.id, 'ready'
      FROM public.push_subscriptions s WHERE s.is_active IS TRUE
    ON CONFLICT (notification_type, entity_id, subscription_id) DO NOTHING;
  ELSE
    -- A crash after the durable claim may have occurred after provider acceptance.
    UPDATE public.notification_dispatch_logs SET delivery_state = 'unknown'
      WHERE notification_type = 'admin_announcement' AND entity_id = p_id::text AND delivery_state = 'sending';
  END IF;

  UPDATE public.admin_custom_notifications SET status = 'dispatching', dispatched_at = now(),
    snapshot_at = coalesce(snapshot_at, now()), lease_token = p_token, lease_until = now() + interval '2 minutes'
    WHERE id = p_id;
  RETURN jsonb_build_object('id', item.id, 'title', item.title, 'body', item.body,
    'event_id', item.event_id, 'event_date', item.event_date);
END;
$$;

CREATE FUNCTION public.advance_announcement_dispatch(
  p_id uuid, p_token uuid, p_subscription_id uuid, p_outcome text, p_continue boolean
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  job public.admin_custom_notifications%ROWTYPE;
  recipient public.push_subscriptions%ROWTYPE;
  totals record;
BEGIN
  IF p_token IS NULL OR p_continue IS NULL
    OR ((p_subscription_id IS NULL) <> (p_outcome IS NULL))
    OR (p_outcome IS NOT NULL AND p_outcome NOT IN ('accepted','retryable','failed','expired','unknown')) THEN
    RAISE EXCEPTION 'Invalid announcement dispatch outcome' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO job FROM public.admin_custom_notifications
    WHERE id = p_id AND announcement_id IS NOT NULL AND status = 'dispatching' AND lease_token = p_token FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;

  IF p_subscription_id IS NOT NULL THEN
    UPDATE public.notification_dispatch_logs
      SET delivery_state = CASE WHEN p_outcome = 'retryable' AND attempt_count >= 3 THEN 'failed' ELSE p_outcome END
      WHERE notification_type = 'admin_announcement' AND entity_id = p_id::text
        AND subscription_id = p_subscription_id AND delivery_state = 'sending';
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Announcement attempt is no longer claimed' USING ERRCODE = '40001';
    END IF;
  ELSIF EXISTS (SELECT FROM public.notification_dispatch_logs
    WHERE notification_type = 'admin_announcement' AND entity_id = p_id::text AND delivery_state = 'sending') THEN
    RAISE EXCEPTION 'Record the current announcement attempt first' USING ERRCODE = '40001';
  END IF;

  IF NOT EXISTS (SELECT FROM public.public_notifications a WHERE a.id = job.announcement_id AND a.published_at <= now()) THEN
    UPDATE public.notification_dispatch_logs SET delivery_state = 'skipped'
      WHERE notification_type = 'admin_announcement' AND entity_id = p_id::text AND delivery_state IN ('ready', 'retryable');
  END IF;

  IF p_continue THEN
    UPDATE public.notification_dispatch_logs l SET delivery_state = 'skipped'
      FROM public.push_subscriptions s WHERE l.notification_type = 'admin_announcement' AND l.entity_id = p_id::text
        AND l.delivery_state = 'ready' AND l.subscription_id = s.id AND s.is_active IS NOT TRUE;

    SELECT s.* INTO recipient FROM public.notification_dispatch_logs l
      JOIN public.push_subscriptions s ON s.id = l.subscription_id
      WHERE l.notification_type = 'admin_announcement' AND l.entity_id = p_id::text
        AND l.delivery_state = 'ready' AND s.is_active IS TRUE ORDER BY l.subscription_id LIMIT 1;
    IF FOUND THEN
      UPDATE public.notification_dispatch_logs SET delivery_state = 'sending', attempt_count = attempt_count + 1,
        dispatched_at = now() WHERE notification_type = 'admin_announcement' AND entity_id = p_id::text
          AND subscription_id = recipient.id;
      UPDATE public.admin_custom_notifications SET lease_until = now() + interval '2 minutes' WHERE id = p_id;
      RETURN jsonb_build_object('id', recipient.id, 'endpoint', recipient.endpoint, 'p256dh', recipient.p256dh,
        'auth', recipient.auth, 'failure_count', recipient.failure_count);
    END IF;
  END IF;

  SELECT count(*) AS recipients, count(*) FILTER (WHERE delivery_state = 'accepted') AS accepted,
    count(*) FILTER (WHERE delivery_state = 'retryable') AS retryable,
    count(*) FILTER (WHERE delivery_state = 'failed') AS failed,
    count(*) FILTER (WHERE delivery_state = 'expired') AS expired,
    count(*) FILTER (WHERE delivery_state = 'unknown') AS uncertain,
    count(*) FILTER (WHERE delivery_state = 'skipped') AS skipped,
    count(*) FILTER (WHERE delivery_state = 'ready') AS ready
    INTO totals FROM public.notification_dispatch_logs WHERE notification_type = 'admin_announcement' AND entity_id = p_id::text;
  UPDATE public.admin_custom_notifications
    SET status = CASE WHEN totals.ready > 0 THEN 'pending'
      WHEN totals.retryable + totals.failed + totals.expired + totals.uncertain > 0 THEN 'failed' ELSE 'completed' END,
      recipient_count = totals.recipients, success_count = totals.accepted, retryable_count = totals.retryable,
      failure_count = totals.failed, deactivated_count = totals.expired,
      unknown_count = totals.uncertain, skipped_count = totals.skipped, lease_token = NULL, lease_until = NULL
    WHERE id = p_id;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.save_notification_announcement(uuid, integer, text, text, text, date, text, boolean),
  public.list_notification_announcements(uuid), public.retry_notification_announcement(uuid, integer),
  public.begin_announcement_dispatch(uuid, uuid), public.advance_announcement_dispatch(uuid, uuid, uuid, text, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.save_notification_announcement(uuid, integer, text, text, text, date, text, boolean),
  public.list_notification_announcements(uuid), public.retry_notification_announcement(uuid, integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.begin_announcement_dispatch(uuid, uuid),
  public.advance_announcement_dispatch(uuid, uuid, uuid, text, boolean) TO service_role;

COMMIT;
