-- Reviewed production scheduler installation. An authorized operator runs this after the activation migration.
-- Installing this script records a disabled job. Activation is a separate operation.
BEGIN;

CREATE FUNCTION push_security.enqueue_notification_dispatcher()
RETURNS bigint LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  origin text;
  cron_secret text;
  scheduled_at text := to_char(date_trunc('minute', clock_timestamp(), 'UTC') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  destination_path constant text := '/functions/v1/notification-dispatcher';
BEGIN
  IF EXISTS (
    SELECT 1 FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) AS r(role_name)
    WHERE has_any_column_privilege(r.role_name, 'net.http_request_queue', 'SELECT')
       OR has_any_column_privilege(r.role_name, 'vault.decrypted_secrets', 'SELECT')
       OR has_schema_privilege(r.role_name, 'net', 'USAGE')
       OR has_schema_privilege(r.role_name, 'vault', 'USAGE')
       OR has_schema_privilege(r.role_name, 'cron', 'USAGE')
  ) THEN
    RAISE EXCEPTION 'Restrict access to the cron credential before enabling notification cron';
  END IF;
  SELECT project_origin INTO origin FROM push_security.notification_dispatcher_control WHERE enabled;
  IF origin IS NULL THEN RETURN NULL; END IF;

  SELECT decrypted_secret INTO cron_secret FROM vault.decrypted_secrets
    WHERE name = 'tirumala_notification_cron_secret';
  IF cron_secret IS NULL OR cron_secret !~ '^[0-9a-fA-F]{64,128}$' THEN
    RAISE EXCEPTION 'Notification cron credential is unavailable';
  END IF;
  RETURN net.http_post(
    url := origin || destination_path,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-notification-cron-signature', encode(extensions.hmac(
        convert_to(origin || chr(10) || destination_path || chr(10) || scheduled_at, 'UTF8'),
        convert_to(cron_secret, 'UTF8'), 'sha256'
      ), 'hex'),
      'x-notification-scheduled-at', scheduled_at
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 55000
  );
END;
$$;
REVOKE EXECUTE ON FUNCTION push_security.enqueue_notification_dispatcher() FROM PUBLIC, anon, authenticated, service_role;

DO $install$
DECLARE
  job_id bigint;
BEGIN
  IF to_regprocedure('extensions.hmac(bytea,bytea,text)') IS NULL THEN
    RAISE EXCEPTION 'pgcrypto HMAC support in the extensions schema is required';
  END IF;
  PERFORM 1 FROM push_security.notification_dispatcher_control WHERE singleton AND NOT enabled FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'A disabled dispatcher configuration is required before installing cron';
  END IF;
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'tirumala-notification-dispatcher') THEN
    RAISE EXCEPTION 'A notification cron job with that name already exists';
  END IF;
  -- Check credential ACLs with the same code the cron worker will use. The disabled row prevents an HTTP call.
  PERFORM push_security.enqueue_notification_dispatcher();
  job_id := cron.schedule('tirumala-notification-dispatcher', '* * * * *',
    'SELECT push_security.enqueue_notification_dispatcher()');
  PERFORM cron.alter_job(job_id, active := false);
END;
$install$;
COMMIT;
