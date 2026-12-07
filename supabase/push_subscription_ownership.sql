-- Apply after the base push schema and notification_claim_permissions.sql.
BEGIN;
DO $preserve_enforcement$
BEGIN
  IF EXISTS (
    SELECT FROM pg_policies WHERE schemaname = 'public' AND policyname = 'admin_mfa_insert'
  ) THEN
    RAISE EXCEPTION 'Administrator MFA is already enforced. Use a targeted migration to preserve the active policies.';
  END IF;
END $preserve_enforcement$;

SET LOCAL lock_timeout = '5s';

CREATE SCHEMA IF NOT EXISTS push_security;
REVOKE ALL ON SCHEMA push_security FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE IF NOT EXISTS push_security.registration_budget (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  minute_window timestamptz NOT NULL,
  minute_count integer NOT NULL CHECK (minute_count >= 0),
  day_window timestamptz NOT NULL,
  day_count integer NOT NULL CHECK (day_count >= 0)
);
REVOKE ALL ON TABLE push_security.registration_budget FROM PUBLIC, anon, authenticated, service_role;

ALTER TABLE public.push_subscriptions
  ADD COLUMN IF NOT EXISTS ownership_hash bytea,
  ADD COLUMN IF NOT EXISTS ownership_revision bigint NOT NULL DEFAULT 0;
CREATE UNIQUE INDEX IF NOT EXISTS push_subscription_ownership_hash_idx
  ON public.push_subscriptions (ownership_hash) WHERE ownership_hash IS NOT NULL;

CREATE OR REPLACE FUNCTION push_security.valid_endpoint(endpoint text)
RETURNS boolean LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog AS $$
  SELECT char_length(endpoint) BETWEEN 24 AND 2048 AND endpoint !~ '[[:space:][:cntrl:]]' AND (
    endpoint ~ '^https://fcm\.googleapis\.com/fcm/send/[A-Za-z0-9_~.:-]+$'
    OR endpoint ~ '^https://updates\.push\.services\.mozilla\.com/wpush/v[12]/[A-Za-z0-9_~-]+$'
    OR endpoint ~ '^https://web\.push\.apple\.com/(3/device/)?[A-Za-z0-9_~-]+$'
    OR endpoint ~ '^https://wns[0-9]+-[a-z0-9]+\.notify\.windows\.com/w/\?token=([A-Za-z0-9_~.+=/-]|%[A-Fa-f0-9]{2})+$'
  ) AND endpoint !~ '/\.{1,2}$';
$$;

CREATE OR REPLACE FUNCTION push_security.owner_hash(secret text)
RETURNS bytea LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog AS $$
  SELECT CASE WHEN char_length(secret) = 64 AND secret ~ '^[a-f0-9]{64}$' THEN sha256(decode(secret, 'hex')) END;
$$;

CREATE OR REPLACE FUNCTION push_security.valid_temples(temples text[])
RETURNS boolean LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog AS $$
  SELECT array_ndims(temples) = 1 AND cardinality(temples) BETWEEN 1 AND 2
    AND array_position(temples,NULL) IS NULL
    AND temples <@ ARRAY['tirumala-main','tiruchanur']::text[]
    AND cardinality(temples) = (SELECT count(DISTINCT id) FROM unnest(temples) AS selected(id));
$$;

CREATE OR REPLACE FUNCTION push_security.valid_keys(public_key text, auth_key text)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE STRICT SET search_path = pg_catalog AS $$
DECLARE
  point bytea;
  secret bytea;
  x numeric := 0;
  y numeric := 0;
  prime constant numeric := 115792089210356248762697446949407573530086143415290314195533631308867097853951;
  curve_b constant numeric := 41058363725152142129326129780047268409114441015993725554835256314039467401291;
BEGIN
  IF public_key !~ '^[A-Za-z0-9_-]{87}$' OR auth_key !~ '^[A-Za-z0-9_-]{22}$' THEN
    RETURN false;
  END IF;
  point := decode(translate(public_key,'-_','+/') || '=', 'base64');
  secret := decode(translate(auth_key,'-_','+/') || '==', 'base64');
  IF translate(rtrim(replace(encode(point,'base64'),chr(10),''),'='),'+/','-_') <> public_key
    OR translate(rtrim(encode(secret,'base64'),'='),'+/','-_') <> auth_key
    OR get_byte(point,0) <> 4 THEN
    RETURN false;
  END IF;
  FOR i IN 1..32 LOOP
    x := x * 256 + get_byte(point,i);
    y := y * 256 + get_byte(point,i+32);
  END LOOP;
  RETURN x < prime AND y < prime AND mod(y*y - (x*x*x - 3*x + curve_b),prime) = 0;
END;
$$;

-- Keep this VOLATILE so PostgREST only accepts POST and the token stays out of URLs.
CREATE OR REPLACE FUNCTION public.get_owned_push_subscription(p_endpoint text, p_owner_token text)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT jsonb_build_object('revision', s.ownership_revision, 'active', s.is_active, 'temples', s.subscribed_temples)
  FROM public.push_subscriptions AS s
  WHERE s.endpoint = p_endpoint AND s.ownership_hash = push_security.owner_hash(p_owner_token);
$$;

CREATE OR REPLACE FUNCTION public.register_owned_push_subscription(
  p_endpoint text, p_p256dh text, p_auth text, p_owner_token text, p_subscribed_temples text[]
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  hash bytea := push_security.owner_hash(p_owner_token);
  check_time timestamptz := clock_timestamp();
  minute_start timestamptz := date_bin(interval '1 minute', check_time, timestamptz '2000-01-01 00:00:00+00');
  day_start timestamptz := date_bin(interval '1 day', check_time, timestamptz '2000-01-01 00:00:00+00');
BEGIN
  IF hash IS NULL OR push_security.valid_endpoint(p_endpoint) IS NOT TRUE
    OR push_security.valid_keys(p_p256dh,p_auth) IS NOT TRUE
    OR push_security.valid_temples(p_subscribed_temples) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Invalid push subscription';
  END IF;
  -- An existing endpoint (including a legacy row) is never adopted or updated.
  INSERT INTO public.push_subscriptions(endpoint,p256dh,auth,subscribed_temples,ownership_hash,ownership_revision)
  VALUES (p_endpoint,p_p256dh,p_auth,p_subscribed_temples,hash,1)
  ON CONFLICT DO NOTHING;
  IF FOUND THEN
    -- Charge only new rows. The upsert serializes the two limits, and a rejected
    -- registration rolls back its insert. Header values cannot select a budget.
    INSERT INTO push_security.registration_budget AS budget
      (singleton,minute_window,minute_count,day_window,day_count)
    VALUES (true,minute_start,1,day_start,1)
    ON CONFLICT (singleton) DO UPDATE SET
      minute_window = greatest(budget.minute_window, excluded.minute_window),
      minute_count = CASE WHEN excluded.minute_window > budget.minute_window THEN 1 ELSE budget.minute_count + 1 END,
      day_window = greatest(budget.day_window, excluded.day_window),
      day_count = CASE WHEN excluded.day_window > budget.day_window THEN 1 ELSE budget.day_count + 1 END
    WHERE (excluded.minute_window > budget.minute_window OR budget.minute_count < 20)
      AND (excluded.day_window > budget.day_window OR budget.day_count < 300);
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE='PT429', MESSAGE='New push registrations are temporarily rate limited';
    END IF;
  END IF;
  RETURN public.get_owned_push_subscription(p_endpoint,p_owner_token);
END;
$$;

CREATE OR REPLACE FUNCTION public.change_owned_push_subscription(
  p_endpoint text, p_owner_token text, p_expected_revision bigint, p_subscribed_temples text[]
)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  -- A NULL temple array is an opt-out. No operation can reactivate the row.
  IF p_expected_revision IS NULL OR p_expected_revision < 1 OR p_expected_revision >= 9007199254740991
    OR (p_subscribed_temples IS NOT NULL AND push_security.valid_temples(p_subscribed_temples) IS NOT TRUE) THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Invalid subscription update';
  END IF;
  UPDATE public.push_subscriptions
  SET is_active = p_subscribed_temples IS NOT NULL,
      subscribed_temples = coalesce(p_subscribed_temples,subscribed_temples),
      ownership_revision = ownership_revision + 1,
      updated_at = now()
  WHERE endpoint = p_endpoint AND ownership_hash = push_security.owner_hash(p_owner_token)
    AND ownership_revision = p_expected_revision AND is_active IS TRUE;
  RETURN FOUND;
END;
$$;

-- The old write signatures cannot remain callable during or after the cutover.
DROP FUNCTION IF EXISTS public.register_push_subscription(text,text,text,text);
DROP FUNCTION IF EXISTS public.register_push_subscription(text,text,text,text,text[]);
DROP FUNCTION IF EXISTS public.unsubscribe_push_subscription(text);
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA push_security FROM PUBLIC, anon, authenticated, service_role;

-- Supply the designated Auth UID privately inside this transaction.
-- SET LOCAL tirumala.admin_uid = '<verified Auth user UUID>';
DO $restrict_count$
DECLARE
  admin_uid uuid := nullif(current_setting('tirumala.admin_uid', true), '')::uuid;
BEGIN
  IF admin_uid IS NULL OR NOT EXISTS (SELECT FROM auth.users WHERE id = admin_uid) THEN
    RAISE EXCEPTION 'Configure the verified administrator UID privately before applying this migration';
  END IF;
  EXECUTE format($definition$
    CREATE OR REPLACE FUNCTION public.get_active_push_subscriptions_count()
    RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
    BEGIN
      IF ((SELECT auth.uid()) = %L::uuid) IS NOT TRUE THEN RAISE EXCEPTION 'Administrator authorization required'; END IF;
      RETURN (SELECT count(*)::int FROM public.push_subscriptions WHERE is_active IS TRUE);
    END;
    $body$;
  $definition$, admin_uid);
END;
$restrict_count$;

REVOKE EXECUTE ON FUNCTION public.get_active_push_subscriptions_count() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_active_push_subscriptions_count() TO authenticated;

REVOKE EXECUTE ON FUNCTION public.get_owned_push_subscription(text,text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.register_owned_push_subscription(text,text,text,text,text[]) FROM PUBLIC, anon, authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.change_owned_push_subscription(text,text,bigint,text[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_owned_push_subscription(text,text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.register_owned_push_subscription(text,text,text,text,text[]) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.change_owned_push_subscription(text,text,bigint,text[]) TO anon, authenticated;

COMMIT;
