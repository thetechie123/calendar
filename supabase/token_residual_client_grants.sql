-- Remove unused client privileges without changing token table RLS.
BEGIN;
SET LOCAL lock_timeout = '5s';

REVOKE REFERENCES, TRIGGER ON TABLE public.token_days, public.token_observations
  FROM PUBLIC, anon, authenticated;

DO $verify_residual_client_grants$
DECLARE
  token_table regclass;
  client_role text;
BEGIN
  FOREACH token_table IN ARRAY ARRAY['public.token_days'::regclass, 'public.token_observations'::regclass] LOOP
    FOREACH client_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      IF has_any_column_privilege(client_role, token_table, 'REFERENCES')
        OR has_table_privilege(client_role, token_table, 'TRIGGER') THEN
        RAISE EXCEPTION 'Residual REFERENCES or TRIGGER on % for % requires grant review', token_table, client_role;
      END IF;
    END LOOP;
  END LOOP;
END;
$verify_residual_client_grants$;

COMMIT;
