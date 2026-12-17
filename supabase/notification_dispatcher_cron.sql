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
  -- The application roles can inherit managed pg_net grants. They must not be direct login roles.
  IF EXISTS (
    SELECT 1 FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'service_role') AND rolcanlogin
  ) THEN
    RAISE EXCEPTION 'Application roles must be NOLOGIN before enabling notification cron';
  END IF;
  -- Hosted settings may live outside the catalog. Verify the actual Data API settings before rollout.
  IF EXISTS (
    SELECT 1 FROM pg_db_role_setting s
    CROSS JOIN LATERAL unnest(s.setconfig) AS config(setting)
    CROSS JOIN LATERAL string_to_table(split_part(config.setting, '=', 2), ',') AS configured(schema_name)
    WHERE (s.setrole = 0 OR s.setrole = (SELECT oid FROM pg_roles WHERE rolname = 'authenticator'))
      AND (s.setdatabase = 0 OR s.setdatabase = (SELECT oid FROM pg_database WHERE datname = current_database()))
      AND split_part(config.setting, '=', 1) IN ('pgrst.db_schemas', 'pgrst.db_extra_search_path')
      AND btrim(configured.schema_name, E' \t\r\n"') IN ('net', 'vault', 'cron', 'push_security')
  ) THEN
    RAISE EXCEPTION 'Keep scheduler schemas out of the Data API before enabling notification cron';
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
  -- Check the scheduler boundaries with the same code the cron worker will use. The disabled row prevents an HTTP call.
  PERFORM push_security.enqueue_notification_dispatcher();
  job_id := cron.schedule('tirumala-notification-dispatcher', '* * * * *',
    'SELECT push_security.enqueue_notification_dispatcher()');
  PERFORM cron.alter_job(job_id, active := false);
END;
$install$;
COMMIT;
