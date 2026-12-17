BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF to_regprocedure('public.admin_mfa_status()') IS NULL THEN
    RAISE EXCEPTION 'Apply administrator MFA admission before creating the public feed';
  END IF;
END;
$$;

CREATE TABLE public.public_notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 120),
  body text NOT NULL CHECK (char_length(btrim(body)) BETWEEN 1 AND 1200),
  event_id text CHECK (char_length(btrim(event_id)) BETWEEN 1 AND 200),
  event_date date,
  published_at timestamptz,
  CHECK ((event_id IS NULL) = (event_date IS NULL))
);

CREATE INDEX public_notifications_feed_idx
  ON public.public_notifications (published_at DESC, id DESC)
  WHERE published_at IS NOT NULL;

ALTER TABLE public.public_notifications ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.public_notifications FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT (id, title, body, event_id, event_date, published_at)
  ON public.public_notifications TO anon, authenticated;

CREATE POLICY public_notifications_published
  ON public.public_notifications FOR SELECT TO anon, authenticated
  USING (published_at IS NOT NULL AND published_at <= now());

CREATE FUNCTION public.publish_public_notification(p_title text, p_body text, p_event_id text, p_event_date date)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  notification_id uuid;
BEGIN
  IF (SELECT auth.uid()) IS NULL
    OR (SELECT auth.jwt() ->> 'aal') IS DISTINCT FROM 'aal2'
    OR (SELECT public.admin_mfa_status()) IS DISTINCT FROM 'verified' THEN
    RAISE EXCEPTION 'A verified administrator session is required' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.public_notifications (title, body, event_id, event_date, published_at)
  VALUES (btrim(p_title), btrim(p_body), p_event_id, p_event_date, now())
  RETURNING id INTO notification_id;

  RETURN notification_id;
END;
$$;

REVOKE ALL ON FUNCTION public.publish_public_notification(text, text, text, date)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.publish_public_notification(text, text, text, date) TO authenticated;

COMMIT;
