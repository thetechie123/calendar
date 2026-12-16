-- Apply after personal_event_reminders.sql and event_timing_fields.sql.
BEGIN;

ALTER TABLE public.events ALTER COLUMN start_time DROP DEFAULT,
  ALTER COLUMN end_time DROP DEFAULT, ALTER COLUMN timing_source DROP DEFAULT;
COMMENT ON COLUMN public.events.timing_source IS
  'Provenance of the start time. Historical default and unknown are ineligible for timed alerts.';

-- Preserve existing schedule instants. Legacy rows stay available to their owners for cancellation.
ALTER TABLE push_security.event_reminders ADD COLUMN timing_policy smallint NOT NULL DEFAULT 1;
ALTER TABLE push_security.event_reminders ALTER COLUMN timing_policy SET DEFAULT 2;

CREATE OR REPLACE FUNCTION push_security.reminder_event(p_event_id text, p_day date)
RETURNS TABLE (title text, starts_at timestamptz)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT CASE WHEN btrim(e.title) COLLATE "C" ~ '[A-Za-z]' AND
      btrim(e.title) COLLATE "C" !~ '[^ -~‘’“”–—…₹]' THEN left(btrim(e.title), 180)
    ELSE 'Calendar event' END,
    (p_day + e.start_time) AT TIME ZONE 'Asia/Kolkata'
  FROM public.events e
  WHERE e.id = p_event_id AND e.start_date::text = to_char(p_day, 'YYYY-MM-DD')
    AND e.start_time < time '24:00' AND coalesce(e.timing_source, '') NOT IN ('default', 'unknown')
    AND e.is_cancelled IS NOT TRUE
    AND e.id NOT IN ('ttd-2026-12-20', 'ttd-2026-12-vaikunta-ekadasi-spells', 'ttd-2026-12-vaikuntha-dwara-dec22-29')
    AND coalesce(e.title, '') !~* '^tirumala vaikunth?a ekadasi 5[-– ]spell seva[[:space:]]*&[[:space:]]*darshan window';
$$;

CREATE OR REPLACE FUNCTION push_security.reminder_summary(r push_security.event_reminders)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT jsonb_build_object('id', r.id, 'eventId', r.event_id, 'eventDate', r.occurrence_date,
    'title', r.title, 'remindAt', r.remind_at, 'status', r.status, 'timingPolicy', r.timing_policy);
$$;

CREATE OR REPLACE FUNCTION public.save_owned_event_reminder(
  p_endpoint text, p_owner_token text, p_event_id text, p_day date
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  sid uuid;
  existing push_security.event_reminders;
  event_title text;
  event_start timestamptz;
  due timestamptz;
  writes_in_minute integer;
  current_time_utc timestamptz;
BEGIN
  -- Event edits lock the event before invalidating old claims.
  PERFORM 1 FROM public.events WHERE id = p_event_id FOR SHARE;
  SELECT s.id INTO sid FROM public.push_subscriptions s
    WHERE s.endpoint = p_endpoint AND s.ownership_hash = push_security.owner_hash(p_owner_token)
      AND s.is_active IS TRUE FOR UPDATE;
  IF sid IS NULL THEN RAISE EXCEPTION 'Notification subscription unavailable' USING ERRCODE = '42501'; END IF;

  current_time_utc := clock_timestamp();
  IF p_event_id IS NULL OR length(p_event_id) NOT BETWEEN 1 AND 180 OR p_day IS NULL OR
    p_day NOT BETWEEN (current_time_utc AT TIME ZONE 'Asia/Kolkata')::date AND
      (current_time_utc AT TIME ZONE 'Asia/Kolkata')::date + 400 THEN
    RAISE EXCEPTION 'Event occurrence unavailable' USING ERRCODE = 'PT422';
  END IF;
  SELECT title, starts_at INTO event_title, event_start FROM push_security.reminder_event(p_event_id, p_day);
  IF event_start IS NULL OR event_start < current_time_utc + interval '15 minutes' THEN
    RAISE EXCEPTION 'A confirmed start time and at least 15 minutes of advance notice are required' USING ERRCODE = 'PT422';
  END IF;
  SELECT * INTO existing FROM push_security.event_reminders r
    WHERE r.subscription_id = sid AND r.event_id = p_event_id AND r.occurrence_date = p_day FOR UPDATE;
  IF FOUND AND existing.status NOT IN ('cancelled', 'expired') THEN
    RETURN push_security.reminder_summary(existing);
  END IF;

  INSERT INTO push_security.event_reminder_budget AS budget VALUES (sid, date_trunc('minute', current_time_utc), 1)
    ON CONFLICT (subscription_id) DO UPDATE SET minute = excluded.minute,
      writes = CASE WHEN budget.minute = excluded.minute THEN budget.writes + 1 ELSE 1 END
    RETURNING writes INTO writes_in_minute;
  IF writes_in_minute > 30 OR (SELECT count(*) FROM push_security.event_reminders r
    WHERE r.subscription_id = sid AND r.status IN ('pending', 'claimed', 'sending')) >= 50 THEN
    RAISE EXCEPTION 'Reminder limit reached' USING ERRCODE = 'PT429';
  END IF;

  due := greatest(current_time_utc, event_start - interval '20 minutes');
  INSERT INTO push_security.event_reminders AS r
    (subscription_id, event_id, occurrence_date, title, starts_at, remind_at, next_attempt_at)
    VALUES (sid, p_event_id, p_day, event_title, event_start, due, due)
    ON CONFLICT (subscription_id, event_id, occurrence_date) DO UPDATE SET
      title = excluded.title, starts_at = excluded.starts_at, remind_at = excluded.remind_at,
      next_attempt_at = excluded.next_attempt_at, status = 'pending', attempts = 0,
      claim_token = NULL, lease_until = NULL, timing_policy = 2, updated_at = current_time_utc
    RETURNING * INTO existing;
  RETURN push_security.reminder_summary(existing);
END;
$$;

CREATE OR REPLACE FUNCTION public.list_owned_event_reminders(p_endpoint text, p_owner_token text)
RETURNS SETOF jsonb LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  SELECT push_security.reminder_summary(r)
  FROM push_security.event_reminders r JOIN public.push_subscriptions s ON s.id = r.subscription_id
  WHERE s.endpoint = p_endpoint AND s.ownership_hash = push_security.owner_hash(p_owner_token)
    AND s.is_active IS TRUE AND r.status IN ('pending', 'claimed', 'sending')
    AND r.starts_at > statement_timestamp() AND (r.timing_policy = 1 OR r.starts_at - interval '15 minutes' > statement_timestamp())
  ORDER BY r.remind_at, r.id LIMIT 50;
$$;

CREATE FUNCTION public.claim_due_event_reminders(p_limit integer, p_subscription_id uuid)
RETURNS TABLE (id uuid, token uuid) LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  WITH old AS (SELECT r.id FROM push_security.event_reminders r
    WHERE p_subscription_id IS NULL AND r.status IN ('accepted', 'cancelled', 'expired', 'failed', 'unknown')
      AND greatest(r.starts_at, r.updated_at) < now() - interval '30 days' LIMIT 50 FOR UPDATE SKIP LOCKED)
  DELETE FROM push_security.event_reminders r USING old WHERE r.id = old.id;

  -- Only a pre-send claim can be safely recovered. An abandoned send may have reached the provider.
  WITH stale AS (SELECT r.id FROM push_security.event_reminders r WHERE r.timing_policy = 2
    AND (p_subscription_id IS NULL OR r.subscription_id = p_subscription_id) AND (
    (r.status IN ('claimed', 'sending') AND r.lease_until <= now()) OR
    (r.status = 'pending' AND r.next_attempt_at <= now()
      AND (r.starts_at - interval '15 minutes') <= now()))
    LIMIT 100 FOR UPDATE SKIP LOCKED)
  UPDATE push_security.event_reminders r SET
    status = CASE WHEN r.status = 'sending' THEN 'unknown'
      WHEN (r.starts_at - interval '15 minutes') <= now() THEN 'expired' ELSE 'pending' END,
    claim_token = NULL, lease_until = NULL, updated_at = now()
    FROM stale WHERE r.id = stale.id;

  RETURN QUERY WITH ready AS (
    SELECT r.id FROM push_security.event_reminders r WHERE r.timing_policy = 2 AND (p_subscription_id IS NULL OR r.subscription_id = p_subscription_id)
      AND r.status = 'pending' AND r.next_attempt_at <= now()
      AND (r.starts_at - interval '15 minutes') > now()
    ORDER BY r.next_attempt_at, r.id LIMIT greatest(1, least(coalesce(p_limit, 1), 16)) FOR UPDATE SKIP LOCKED
  ) UPDATE push_security.event_reminders r SET status = 'claimed', claim_token = gen_random_uuid(),
    lease_until = now() + interval '30 seconds', updated_at = now()
    FROM ready WHERE r.id = ready.id RETURNING r.id, r.claim_token;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.claim_due_event_reminders(integer,uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.claim_due_event_reminders(integer,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.claim_due_event_reminders(p_limit integer)
RETURNS TABLE (id uuid, token uuid) LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  SELECT * FROM public.claim_due_event_reminders(p_limit, NULL::uuid);
$$;

CREATE OR REPLACE FUNCTION public.begin_event_reminder_send(p_id uuid, p_token uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  subscriber public.push_subscriptions;
  reminder push_security.event_reminders;
  canonical_title text;
  canonical_start timestamptz;
  current_time_utc timestamptz;
BEGIN
  PERFORM 1 FROM public.events e JOIN push_security.event_reminders r ON r.event_id = e.id
    WHERE r.id = p_id FOR SHARE OF e;
  -- Take locks in the same order as cancellation and subscription changes.
  SELECT s.* INTO subscriber FROM public.push_subscriptions s JOIN push_security.event_reminders r
    ON r.subscription_id = s.id WHERE r.id = p_id FOR UPDATE OF s;
  SELECT * INTO reminder FROM push_security.event_reminders r WHERE r.id = p_id FOR UPDATE;
  current_time_utc := clock_timestamp();
  IF reminder.timing_policy IS DISTINCT FROM 2 OR reminder.status IS DISTINCT FROM 'claimed' OR reminder.claim_token IS DISTINCT FROM p_token
    OR reminder.lease_until <= current_time_utc THEN RETURN NULL; END IF;
  SELECT title, starts_at INTO canonical_title, canonical_start
    FROM push_security.reminder_event(reminder.event_id, reminder.occurrence_date);
  IF subscriber.is_active IS NOT TRUE OR subscriber.ownership_hash IS NULL
    OR canonical_start IS DISTINCT FROM reminder.starts_at
    OR (reminder.starts_at - interval '15 minutes') <= current_time_utc THEN
    UPDATE push_security.event_reminders SET status = 'expired', claim_token = NULL, lease_until = NULL,
      updated_at = current_time_utc WHERE id = p_id;
    RETURN NULL;
  END IF;

  UPDATE push_security.event_reminders SET status = 'sending', attempts = attempts + 1,
    lease_until = current_time_utc + interval '45 seconds', updated_at = current_time_utc WHERE id = p_id;
  RETURN jsonb_build_object('id', reminder.id, 'eventId', reminder.event_id,
    'eventDate', reminder.occurrence_date, 'title', canonical_title,
    'expiresAt', (reminder.starts_at - interval '15 minutes'),
    'subscription', jsonb_build_object('id', subscriber.id, 'endpoint', subscriber.endpoint,
      'p256dh', subscriber.p256dh, 'auth', subscriber.auth, 'failure_count', subscriber.failure_count));
END;
$$;

CREATE OR REPLACE FUNCTION public.finish_event_reminder_send(p_id uuid, p_token uuid, p_outcome text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  reminder push_security.event_reminders;
  active boolean;
  retry_at timestamptz;
  canonical_start timestamptz;
  due timestamptz;
  retried boolean;
BEGIN
  IF p_outcome IS NULL OR p_outcome NOT IN ('retryable', 'accepted', 'expired', 'failed', 'unknown') THEN
    RAISE EXCEPTION 'Invalid reminder outcome' USING ERRCODE = '22023';
  END IF;
  PERFORM 1 FROM public.events e JOIN push_security.event_reminders r ON r.event_id = e.id
    WHERE r.id = p_id FOR SHARE OF e;
  SELECT s.is_active INTO active FROM public.push_subscriptions s JOIN push_security.event_reminders r
    ON r.subscription_id = s.id WHERE r.id = p_id FOR UPDATE OF s;
  SELECT * INTO reminder FROM push_security.event_reminders WHERE id = p_id FOR UPDATE;
  IF reminder.timing_policy IS DISTINCT FROM 2 OR reminder.status IS DISTINCT FROM 'sending'
    OR reminder.claim_token IS DISTINCT FROM p_token THEN
    RETURN false;
  END IF;
  retry_at := clock_timestamp() + make_interval(secs => 15 * reminder.attempts);
  IF p_outcome = 'retryable' AND active IS TRUE THEN
    SELECT starts_at INTO canonical_start FROM push_security.reminder_event(reminder.event_id, reminder.occurrence_date);
    due := CASE WHEN canonical_start = reminder.starts_at THEN reminder.remind_at
      ELSE greatest(clock_timestamp(), canonical_start - interval '20 minutes') END;
    retry_at := greatest(retry_at, due);
  END IF;
  retried := (p_outcome = 'retryable' AND reminder.attempts < 3
    AND retry_at < canonical_start - interval '15 minutes') IS TRUE;

  UPDATE push_security.event_reminders SET
    status = CASE WHEN p_outcome <> 'retryable' THEN p_outcome
      WHEN active IS NOT TRUE OR canonical_start IS NULL THEN 'cancelled'
      WHEN retried THEN 'pending' ELSE 'failed' END,
    starts_at = CASE WHEN retried THEN canonical_start ELSE reminder.starts_at END,
    remind_at = CASE WHEN retried THEN due ELSE reminder.remind_at END,
    next_attempt_at = retry_at, claim_token = NULL, lease_until = NULL, updated_at = clock_timestamp()
    WHERE id = p_id;
  RETURN true;
END;
$$;

CREATE FUNCTION push_security.review_changed_event_reminders()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  changed_at timestamptz := clock_timestamp();
BEGIN
  WITH revision AS (
    SELECT r.id, event.title, event.starts_at,
      greatest(changed_at, event.starts_at - interval '20 minutes') AS due
    FROM push_security.event_reminders r
    LEFT JOIN LATERAL push_security.reminder_event(r.event_id, r.occurrence_date) event ON true
    WHERE r.event_id = OLD.id AND r.timing_policy = 2 AND r.status IN ('pending', 'claimed')
      AND event.starts_at IS DISTINCT FROM r.starts_at
    FOR UPDATE OF r
  )
  UPDATE push_security.event_reminders r SET
    status = CASE WHEN revision.starts_at > changed_at + interval '15 minutes' THEN 'pending' ELSE 'cancelled' END,
    starts_at = CASE WHEN revision.starts_at > changed_at + interval '15 minutes' THEN revision.starts_at ELSE r.starts_at END,
    remind_at = CASE WHEN revision.starts_at > changed_at + interval '15 minutes' THEN revision.due ELSE r.remind_at END,
    next_attempt_at = CASE WHEN revision.starts_at > changed_at + interval '15 minutes'
      THEN CASE WHEN r.attempts > 0 THEN greatest(revision.due, r.next_attempt_at) ELSE revision.due END
      ELSE r.next_attempt_at END,
    title = coalesce(revision.title, r.title), claim_token = NULL, lease_until = NULL, updated_at = changed_at
  FROM revision WHERE r.id = revision.id;
  RETURN NULL;
END;
$$;

CREATE INDEX event_reminders_by_event ON push_security.event_reminders (event_id)
  WHERE timing_policy = 2 AND status IN ('pending', 'claimed');
CREATE TRIGGER review_changed_event_reminders
  AFTER UPDATE OF id, start_date, start_time, timing_source, is_cancelled, title OR DELETE ON public.events
  FOR EACH ROW EXECUTE FUNCTION push_security.review_changed_event_reminders();

REVOKE EXECUTE ON FUNCTION push_security.review_changed_event_reminders()
  FROM PUBLIC, anon, authenticated, service_role;
CREATE FUNCTION public.list_srivari_push_recipients(p_type text, p_entity text, p_limit integer)
RETURNS TABLE (id uuid, endpoint text, p256dh text, auth text, failure_count integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT s.id, s.endpoint, s.p256dh, s.auth, s.failure_count
  FROM public.push_subscriptions s
  WHERE p_type IN ('event_morning', 'event_30min') AND s.is_active IS TRUE
    AND 'tirumala-main' = ANY(coalesce(s.subscribed_temples, ARRAY['tirumala-main']))
    AND NOT EXISTS (
      SELECT 1 FROM public.notification_dispatch_logs l
      WHERE l.notification_type = p_type AND l.entity_id = p_entity AND l.subscription_id = s.id
    )
  ORDER BY s.id LIMIT greatest(1, least(coalesce(p_limit, 1), 128));
$$;

CREATE FUNCTION public.claim_srivari_push(
  p_type text, p_entity text, p_subscription uuid, p_event_id text, p_start timestamptz
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  local_time timestamp;
  canonical_start timestamptz;
  day date;
BEGIN
  IF p_type = 'event_30min' THEN
    day := (p_start AT TIME ZONE 'Asia/Kolkata')::date;
    PERFORM 1 FROM public.events e
      WHERE e.id = p_event_id AND e.temple_id = 'tirumala-main'
        AND e.notification_eligible IS TRUE AND e.is_cancelled IS NOT TRUE FOR SHARE;
    IF NOT FOUND THEN RETURN false; END IF;
    SELECT e.starts_at INTO canonical_start FROM push_security.reminder_event(p_event_id, day) e;
    IF canonical_start IS NULL OR canonical_start IS DISTINCT FROM p_start
      OR p_entity IS DISTINCT FROM p_event_id || '_' || to_char(day, 'YYYY-MM-DD')
      OR canonical_start - clock_timestamp() NOT BETWEEN interval '15 minutes' AND interval '30 minutes'
    THEN RETURN false; END IF;
  ELSIF p_type = 'event_morning' THEN
    local_time := clock_timestamp() AT TIME ZONE 'Asia/Kolkata';
    IF p_entity IS DISTINCT FROM to_char(local_time, 'YYYY-MM-DD')
      OR local_time::time < time '07:00' OR local_time::time >= time '07:30'
    THEN RETURN false; END IF;
  ELSE RETURN false;
  END IF;

  PERFORM 1 FROM public.push_subscriptions s WHERE s.id = p_subscription AND s.is_active IS TRUE
    AND 'tirumala-main' = ANY(coalesce(s.subscribed_temples, ARRAY['tirumala-main'])) FOR SHARE;
  IF NOT FOUND THEN RETURN false; END IF;
  RETURN public.claim_notification_dispatch(p_type, p_entity, p_subscription);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.list_srivari_push_recipients(text,text,integer),
  public.claim_srivari_push(text,text,uuid,text,timestamptz) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.list_srivari_push_recipients(text,text,integer),
  public.claim_srivari_push(text,text,uuid,text,timestamptz) TO service_role;
COMMIT;
