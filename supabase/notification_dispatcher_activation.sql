-- Apply after release12_notification_timing.sql. This migration creates an empty, disabled control.
BEGIN;
CREATE TABLE push_security.notification_dispatcher_control (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  project_origin text NOT NULL CHECK (project_origin ~ '^https://[a-z0-9-]+[.]supabase[.]co$'),
  activation_digest bytea NOT NULL CHECK (octet_length(activation_digest) = 32),
  enabled boolean NOT NULL DEFAULT false,
  last_tick_at timestamp with time zone
);
ALTER TABLE push_security.notification_dispatcher_control ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE push_security.notification_dispatcher_control FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION push_security.guard_notification_dispatcher_activation()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.admin_custom_notifications
    WHERE announcement_id IS NULL AND status IN ('pending', 'dispatching')
  ) THEN
    RAISE EXCEPTION 'Resolve legacy administrator jobs before enabling the notification dispatcher';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION push_security.guard_notification_dispatcher_activation() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER guard_notification_dispatcher_activation
BEFORE INSERT OR UPDATE OF enabled ON push_security.notification_dispatcher_control
FOR EACH ROW WHEN (NEW.enabled)
EXECUTE FUNCTION push_security.guard_notification_dispatcher_activation();

CREATE FUNCTION public.authorize_notification_dispatcher(p_origin text, p_token text, p_tick timestamp with time zone)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  prior_tick timestamp with time zone;
  current_time_utc timestamp with time zone := clock_timestamp();
BEGIN
  IF p_tick IS NULL OR p_tick IS DISTINCT FROM date_trunc('minute', p_tick, 'UTC')
     OR p_tick < current_time_utc - interval '120 seconds'
     OR p_tick > current_time_utc + interval '30 seconds' THEN
    RETURN 'inactive';
  END IF;
  SELECT last_tick_at INTO prior_tick FROM push_security.notification_dispatcher_control
    WHERE singleton AND enabled AND project_origin = p_origin
      AND p_token ~ '^[0-9a-fA-F]{64,128}$'
      AND activation_digest = sha256(convert_to(p_token, 'UTF8'))
    FOR UPDATE;
  IF NOT FOUND THEN RETURN 'inactive'; END IF;
  IF prior_tick >= p_tick THEN RETURN 'duplicate'; END IF;
  UPDATE push_security.notification_dispatcher_control SET last_tick_at = p_tick WHERE singleton;
  RETURN 'claimed';
END;
$$;
REVOKE EXECUTE ON FUNCTION public.authorize_notification_dispatcher(text,text,timestamp with time zone) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.authorize_notification_dispatcher(text,text,timestamp with time zone) TO service_role;
COMMIT;
