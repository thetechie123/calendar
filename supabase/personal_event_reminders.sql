-- Requires push_subscription_ownership.sql, event_notifications_phase1.sql and event_timing_fields.sql.
BEGIN;

CREATE TABLE push_security.event_reminders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subscription_id uuid NOT NULL REFERENCES public.push_subscriptions(id) ON DELETE CASCADE,
  event_id text NOT NULL,
  occurrence_date date NOT NULL,
  title text NOT NULL,
  starts_at timestamptz NOT NULL,
  remind_at timestamptz NOT NULL CHECK (remind_at < starts_at),
  next_attempt_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN (
    'pending', 'claimed', 'sending', 'accepted', 'cancelled', 'expired', 'failed', 'unknown'
  )),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
  claim_token uuid,
  lease_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (subscription_id, event_id, occurrence_date)
);
ALTER TABLE push_security.event_reminders ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON push_security.event_reminders FROM PUBLIC, anon, authenticated, service_role;
CREATE INDEX event_reminders_due ON push_security.event_reminders (next_attempt_at, id) WHERE status = 'pending';
CREATE INDEX event_reminders_lease ON push_security.event_reminders (lease_until) WHERE status IN ('claimed', 'sending');
CREATE INDEX event_reminders_retention ON push_security.event_reminders ((greatest(starts_at, updated_at)))
  WHERE status IN ('accepted', 'cancelled', 'expired', 'failed', 'unknown');

CREATE TABLE push_security.event_reminder_budget (
  subscription_id uuid PRIMARY KEY REFERENCES public.push_subscriptions(id) ON DELETE CASCADE,
  minute timestamptz NOT NULL,
  writes integer NOT NULL
);
ALTER TABLE push_security.event_reminder_budget ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON push_security.event_reminder_budget FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION push_security.reminder_event(p_event_id text, p_day date)
RETURNS TABLE (title text, starts_at timestamptz)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT CASE WHEN btrim(e.title) COLLATE "C" ~ '[A-Za-z]' AND
      btrim(e.title) COLLATE "C" !~ '[^ -~‘’“”–—…₹]' THEN left(btrim(e.title), 180)
    ELSE 'Calendar event' END,
    (p_day + CASE WHEN e.id = 'ttd-2026-12-20' THEN time '00:00'
      ELSE coalesce(e.start_time, time '07:00') END) AT TIME ZONE 'Asia/Kolkata'
  FROM public.events e
  CROSS JOIN LATERAL (
    SELECT CASE WHEN e.start_date::text ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
                 AND pg_input_is_valid(e.start_date::text, 'date') THEN e.start_date::date END AS starts_on,
           CASE WHEN e.end_date::text ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
                 AND pg_input_is_valid(e.end_date::text, 'date') THEN e.end_date::date END AS ends_on
  ) bounds
  WHERE e.id = p_event_id AND p_day BETWEEN bounds.starts_on AND coalesce(bounds.ends_on, bounds.starts_on)
    AND e.is_cancelled IS NOT TRUE
    AND e.id NOT IN ('ttd-2026-12-vaikunta-ekadasi-spells', 'ttd-2026-12-vaikuntha-dwara-dec22-29')
    AND coalesce(e.title, '') !~* '^tirumala vaikunth?a ekadasi 5[-– ]spell seva[[:space:]]*&[[:space:]]*darshan window';
$$;

CREATE FUNCTION push_security.reminder_summary(r push_security.event_reminders)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT jsonb_build_object('id', r.id, 'eventId', r.event_id, 'eventDate', r.occurrence_date,
    'title', r.title, 'remindAt', r.remind_at, 'status', r.status);
$$;

CREATE FUNCTION public.save_owned_event_reminder(
  p_endpoint text, p_owner_token text, p_event_id text, p_day date
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  sid uuid;
  existing push_security.event_reminders;
  event_title text;
  event_start timestamptz;
  due timestamptz;
  writes_in_minute integer;
  current_time_utc timestamptz := clock_timestamp();
BEGIN
  SELECT s.id INTO sid FROM public.push_subscriptions s
    WHERE s.endpoint = p_endpoint AND s.ownership_hash = push_security.owner_hash(p_owner_token)
      AND s.is_active IS TRUE FOR UPDATE;
  IF sid IS NULL THEN RAISE EXCEPTION 'Notification subscription unavailable' USING ERRCODE = '42501'; END IF;

  IF p_event_id IS NULL OR length(p_event_id) NOT BETWEEN 1 AND 180 OR p_day IS NULL OR
    p_day NOT BETWEEN (current_time_utc AT TIME ZONE 'Asia/Kolkata')::date AND
      (current_time_utc AT TIME ZONE 'Asia/Kolkata')::date + 400 THEN
    RAISE EXCEPTION 'Event occurrence unavailable' USING ERRCODE = 'PT422';
  END IF;
  SELECT title, starts_at INTO event_title, event_start FROM push_security.reminder_event(p_event_id, p_day);
  IF event_start IS NULL OR event_start <= current_time_utc + interval '5 seconds' THEN
    RAISE EXCEPTION 'Event occurrence unavailable' USING ERRCODE = 'PT422';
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

  due := greatest(current_time_utc + interval '5 seconds', CASE WHEN event_start - current_time_utc > interval '24 hours'
    THEN ((p_day - 1) + time '08:00') AT TIME ZONE 'Asia/Kolkata'
    ELSE event_start - interval '2 hours' END);
  INSERT INTO push_security.event_reminders AS r
    (subscription_id, event_id, occurrence_date, title, starts_at, remind_at, next_attempt_at)
    VALUES (sid, p_event_id, p_day, event_title, event_start, due, due)
    ON CONFLICT (subscription_id, event_id, occurrence_date) DO UPDATE SET
      title = excluded.title, starts_at = excluded.starts_at, remind_at = excluded.remind_at,
      next_attempt_at = excluded.next_attempt_at, status = 'pending', attempts = 0,
      claim_token = NULL, lease_until = NULL, updated_at = current_time_utc
    RETURNING * INTO existing;
  RETURN push_security.reminder_summary(existing);
END;
$$;

CREATE FUNCTION public.list_owned_event_reminders(p_endpoint text, p_owner_token text)
RETURNS SETOF jsonb LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  SELECT push_security.reminder_summary(r)
  FROM push_security.event_reminders r JOIN public.push_subscriptions s ON s.id = r.subscription_id
  WHERE s.endpoint = p_endpoint AND s.ownership_hash = push_security.owner_hash(p_owner_token)
    AND s.is_active IS TRUE AND r.status IN ('pending', 'claimed', 'sending')
    AND r.starts_at > statement_timestamp() AND r.remind_at + interval '5 minutes' > statement_timestamp()
  ORDER BY r.remind_at, r.id LIMIT 50;
$$;

CREATE FUNCTION public.cancel_owned_event_reminder(p_endpoint text, p_owner_token text, p_id uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  sid uuid;
  reminder_status text;
BEGIN
  SELECT s.id INTO sid FROM public.push_subscriptions s
    WHERE s.endpoint = p_endpoint AND s.ownership_hash = push_security.owner_hash(p_owner_token)
      AND s.is_active IS TRUE FOR UPDATE;
  SELECT status INTO reminder_status FROM push_security.event_reminders
    WHERE id = p_id AND subscription_id = sid FOR UPDATE;
  IF reminder_status IN ('pending', 'claimed') THEN
    UPDATE push_security.event_reminders SET status = 'cancelled', claim_token = NULL, lease_until = NULL,
      updated_at = clock_timestamp() WHERE id = p_id;
    RETURN 'cancelled';
  END IF;
  IF reminder_status IN ('sending', 'accepted', 'unknown') THEN RETURN 'too_late'; END IF;
  IF reminder_status = 'cancelled' THEN RETURN 'cancelled'; END IF;
  RETURN 'unavailable';
END;
$$;

CREATE FUNCTION push_security.cancel_disabled_event_reminders()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE push_security.event_reminders SET status = 'cancelled', claim_token = NULL, lease_until = NULL,
    updated_at = clock_timestamp() WHERE subscription_id = NEW.id AND status IN ('pending', 'claimed');
  RETURN NEW;
END;
$$;
CREATE TRIGGER cancel_disabled_event_reminders AFTER UPDATE OF is_active ON public.push_subscriptions
  FOR EACH ROW WHEN (OLD.is_active IS TRUE AND NEW.is_active IS NOT TRUE)
  EXECUTE FUNCTION push_security.cancel_disabled_event_reminders();

CREATE FUNCTION public.claim_due_event_reminders(p_limit integer)
RETURNS TABLE (id uuid, token uuid) LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  WITH old AS (SELECT r.id FROM push_security.event_reminders r
    WHERE r.status IN ('accepted', 'cancelled', 'expired', 'failed', 'unknown')
      AND greatest(r.starts_at, r.updated_at) < now() - interval '30 days' LIMIT 50 FOR UPDATE SKIP LOCKED)
  DELETE FROM push_security.event_reminders r USING old WHERE r.id = old.id;

  -- Only a pre-send claim can be safely recovered. An abandoned send may have reached the provider.
  WITH stale AS (SELECT r.id FROM push_security.event_reminders r WHERE
    (r.status IN ('claimed', 'sending') AND r.lease_until <= now()) OR
    (r.status = 'pending' AND r.next_attempt_at <= now()
      AND least(r.starts_at, r.remind_at + interval '5 minutes') <= now())
    LIMIT 100 FOR UPDATE SKIP LOCKED)
  UPDATE push_security.event_reminders r SET
    status = CASE WHEN r.status = 'sending' THEN 'unknown'
      WHEN least(r.starts_at, r.remind_at + interval '5 minutes') <= now() THEN 'expired' ELSE 'pending' END,
    claim_token = NULL, lease_until = NULL, updated_at = now()
    FROM stale WHERE r.id = stale.id;

  RETURN QUERY WITH ready AS (
    SELECT r.id FROM push_security.event_reminders r WHERE r.status = 'pending' AND r.next_attempt_at <= now()
      AND least(r.starts_at, r.remind_at + interval '5 minutes') > now()
    ORDER BY r.next_attempt_at, r.id LIMIT greatest(1, least(coalesce(p_limit, 1), 16)) FOR UPDATE SKIP LOCKED
  ) UPDATE push_security.event_reminders r SET status = 'claimed', claim_token = gen_random_uuid(),
    lease_until = now() + interval '30 seconds', updated_at = now()
    FROM ready WHERE r.id = ready.id RETURNING r.id, r.claim_token;
END;
$$;

CREATE FUNCTION public.begin_event_reminder_send(p_id uuid, p_token uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  subscriber public.push_subscriptions;
  reminder push_security.event_reminders;
  canonical_title text;
  canonical_start timestamptz;
  current_time_utc timestamptz;
BEGIN
  -- Take locks in the same order as cancellation and subscription changes.
  SELECT s.* INTO subscriber FROM public.push_subscriptions s JOIN push_security.event_reminders r
    ON r.subscription_id = s.id WHERE r.id = p_id FOR UPDATE OF s;
  SELECT * INTO reminder FROM push_security.event_reminders r WHERE r.id = p_id FOR UPDATE;
  current_time_utc := clock_timestamp();
  IF reminder.status IS DISTINCT FROM 'claimed' OR reminder.claim_token IS DISTINCT FROM p_token
    OR reminder.lease_until <= current_time_utc THEN RETURN NULL; END IF;
  SELECT title, starts_at INTO canonical_title, canonical_start
    FROM push_security.reminder_event(reminder.event_id, reminder.occurrence_date);
  IF subscriber.is_active IS NOT TRUE OR subscriber.ownership_hash IS NULL
    OR canonical_start IS DISTINCT FROM reminder.starts_at
    OR least(reminder.starts_at, reminder.remind_at + interval '5 minutes') <= current_time_utc THEN
    UPDATE push_security.event_reminders SET status = 'expired', claim_token = NULL, lease_until = NULL,
      updated_at = current_time_utc WHERE id = p_id;
    RETURN NULL;
  END IF;

  UPDATE push_security.event_reminders SET status = 'sending', attempts = attempts + 1,
    lease_until = current_time_utc + interval '45 seconds', updated_at = current_time_utc WHERE id = p_id;
  RETURN jsonb_build_object('id', reminder.id, 'eventId', reminder.event_id,
    'eventDate', reminder.occurrence_date, 'title', canonical_title,
    'expiresAt', least(reminder.starts_at, reminder.remind_at + interval '5 minutes'),
    'subscription', jsonb_build_object('id', subscriber.id, 'endpoint', subscriber.endpoint,
      'p256dh', subscriber.p256dh, 'auth', subscriber.auth, 'failure_count', subscriber.failure_count));
END;
$$;

CREATE FUNCTION public.finish_event_reminder_send(p_id uuid, p_token uuid, p_outcome text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  reminder push_security.event_reminders;
  active boolean;
  retry_at timestamptz;
BEGIN
  IF p_outcome IS NULL OR p_outcome NOT IN ('retryable', 'accepted', 'expired', 'failed', 'unknown') THEN
    RAISE EXCEPTION 'Invalid reminder outcome' USING ERRCODE = '22023';
  END IF;
  SELECT s.is_active INTO active FROM public.push_subscriptions s JOIN push_security.event_reminders r
    ON r.subscription_id = s.id WHERE r.id = p_id FOR UPDATE OF s;
  SELECT * INTO reminder FROM push_security.event_reminders WHERE id = p_id FOR UPDATE;
  IF reminder.status IS DISTINCT FROM 'sending' OR reminder.claim_token IS DISTINCT FROM p_token THEN
    RETURN false;
  END IF;
  retry_at := clock_timestamp() + make_interval(secs => 15 * reminder.attempts);
  UPDATE push_security.event_reminders SET
    status = CASE WHEN p_outcome <> 'retryable' THEN p_outcome
      WHEN active IS NOT TRUE THEN 'cancelled'
      WHEN reminder.attempts < 3 AND retry_at < least(reminder.starts_at, reminder.remind_at + interval '5 minutes')
        THEN 'pending' ELSE 'failed' END,
    next_attempt_at = retry_at, claim_token = NULL, lease_until = NULL, updated_at = clock_timestamp()
    WHERE id = p_id;
  RETURN true;
END;
$$;

REVOKE EXECUTE ON FUNCTION push_security.reminder_event(text,date),
  push_security.reminder_summary(push_security.event_reminders), push_security.cancel_disabled_event_reminders()
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.save_owned_event_reminder(text,text,text,date),
  public.list_owned_event_reminders(text,text), public.cancel_owned_event_reminder(text,text,uuid),
  public.claim_due_event_reminders(integer), public.begin_event_reminder_send(uuid,uuid),
  public.finish_event_reminder_send(uuid,uuid,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.save_owned_event_reminder(text,text,text,date),
  public.list_owned_event_reminders(text,text), public.cancel_owned_event_reminder(text,text,uuid) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_due_event_reminders(integer), public.begin_event_reminder_send(uuid,uuid),
  public.finish_event_reminder_send(uuid,uuid,text) TO service_role;
COMMIT;
