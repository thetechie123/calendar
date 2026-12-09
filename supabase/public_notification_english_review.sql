BEGIN;
SET LOCAL lock_timeout = '5s';

-- Match the composer character check. The administrator reviews the language.
ALTER TABLE public.public_notifications ADD CONSTRAINT public_notifications_english_characters
  CHECK (
    published_at IS NULL OR (
      title COLLATE "C" ~ '[A-Za-z]' AND body COLLATE "C" ~ '[A-Za-z]'
      AND translate(title || body, E'\t\r\n‘’“”–—…₹', '') COLLATE "C" !~ '[^ -~]'
    )
  );

DROP FUNCTION public.publish_public_notification(text, text, text, date);

CREATE FUNCTION public.publish_public_notification(
  p_title text, p_body text, p_event_id text, p_event_date date, p_english_reviewed boolean
)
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

  IF p_english_reviewed IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Review the English title and message before publishing' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.public_notifications (title, body, event_id, event_date, published_at)
  VALUES (btrim(p_title), btrim(p_body), p_event_id, p_event_date, now())
  RETURNING id INTO notification_id;

  RETURN notification_id;
END;
$$;

REVOKE ALL ON FUNCTION public.publish_public_notification(text, text, text, date, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.publish_public_notification(text, text, text, date, boolean)
  TO authenticated;

COMMIT;
