-- Apply as the authorized extension owner before installing notification cron.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = pg_catalog;

REVOKE ALL ON SCHEMA net, vault, cron FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON ALL TABLES IN SCHEMA net, vault, cron FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA net, vault, cron FROM PUBLIC, anon, authenticated, service_role;
DO $verify$
DECLARE
  relation record;
  routine record;
  column_list text;
BEGIN
  -- Some managed extension routines are owned by the platform. The schema revocation
  -- remains the access boundary for those routine ACLs.
  FOR routine IN
    SELECT p.oid::regprocedure AS signature
    FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname IN ('net','vault','cron')
      AND has_function_privilege(current_user,p.oid,'EXECUTE WITH GRANT OPTION')
  LOOP
    EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC, anon, authenticated, service_role', routine.signature);
  END LOOP;
  -- Table-level revocation leaves explicit column grants in place.
  FOR relation IN
    SELECT n.nspname, c.relname, c.oid
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname IN ('net','vault','cron') AND c.relkind IN ('r','p','v','m','f')
  LOOP
    SELECT string_agg(quote_ident(attname), ', ' ORDER BY attnum) INTO column_list
    FROM pg_attribute WHERE attrelid=relation.oid AND attnum>0 AND NOT attisdropped;
    IF column_list IS NOT NULL THEN
      EXECUTE format('REVOKE ALL PRIVILEGES (%s) ON TABLE %I.%I FROM PUBLIC, anon, authenticated, service_role',
        column_list, relation.nspname, relation.relname);
    END IF;
  END LOOP;

  IF EXISTS (
    SELECT 1 FROM unnest(ARRAY['anon','authenticated','service_role']) AS r(role_name)
    CROSS JOIN unnest(ARRAY['net','vault','cron']) AS s(schema_name)
    WHERE has_schema_privilege(r.role_name, s.schema_name, 'USAGE')
       OR has_schema_privilege(r.role_name, s.schema_name, 'CREATE')
  ) OR EXISTS (
    SELECT 1 FROM unnest(ARRAY['anon','authenticated','service_role']) AS r(role_name)
    CROSS JOIN pg_namespace n JOIN pg_class c ON c.relnamespace=n.oid
    WHERE n.nspname IN ('net','vault','cron') AND c.relkind IN ('r','p','v','m','f')
      AND has_any_column_privilege(r.role_name,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')
  ) THEN
    RAISE EXCEPTION 'Resolve inherited scheduler extension grants before cutover';
  END IF;

  IF NOT has_schema_privilege('postgres','net','USAGE')
     OR NOT has_schema_privilege('postgres','vault','USAGE')
     OR NOT has_schema_privilege('postgres','cron','USAGE')
     OR NOT has_function_privilege('postgres','cron.schedule(text,text,text)','EXECUTE')
     OR NOT has_table_privilege('postgres','vault.decrypted_secrets','SELECT')
     OR NOT EXISTS (
       SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
       WHERE n.nspname='net' AND p.proname='http_post' AND has_function_privilege('postgres',p.oid,'EXECUTE')
     )
  THEN
    RAISE EXCEPTION 'Retain the postgres scheduler operator extension grants';
  END IF;
END;
$verify$;

COMMIT;
