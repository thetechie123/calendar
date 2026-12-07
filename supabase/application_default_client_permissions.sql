-- Follow-up only. This affects future objects created by postgres in public.
-- Verify provisioning scripts use explicit grants before applying.
BEGIN;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE ALL PRIVILEGES ON TABLES FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE ALL PRIVILEGES ON SEQUENCES FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE ALL PRIVILEGES ON FUNCTIONS FROM anon, authenticated;

-- PostgreSQL's global function default still applies. Review that separately by owner.
-- Existing functions retain their ACLs and must be checked explicitly.
COMMIT;
