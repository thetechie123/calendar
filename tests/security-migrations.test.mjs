import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
// Run only against a fresh in-memory PostgreSQL fixture.
const { PGlite } = await import(process.env.TIRUMALA_PGLITE_MODULE || "@electric-sql/pglite");

const db = new PGlite({ extensions: { pgcrypto } });
const admin = "00000000-0000-4000-8000-000000000001";
const other = "00000000-0000-4000-8000-000000000002";
const releaseSql = new URL("../supabase/", import.meta.url);
const root = releaseSql;
const staging = releaseSql;
const apply = (base, file) => db.exec(readFileSync(new URL(file, base), "utf8"));
const value = async (statement) => Object.values((await db.query(statement)).rows[0])[0];

async function become(role, subject, aal) {
  await db.exec("RESET ROLE; SET ROLE " + role);
  await db.query("SELECT set_config('request.jwt.claims',$1,false)", [JSON.stringify({ sub: subject, aal })]);
}

try {
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS; CREATE ROLE supabase_admin;
    CREATE SCHEMA auth; CREATE SCHEMA storage;
    CREATE TABLE auth.users(id uuid PRIMARY KEY);
    CREATE TABLE auth.mfa_factors(user_id uuid, factor_type text, status text);
    CREATE TABLE auth.sessions(user_id uuid, created_at timestamptz);
    CREATE TABLE auth.refresh_tokens(user_id text, created_at timestamptz, revoked boolean);
    CREATE TABLE auth.audit_log_entries(created_at timestamptz, payload jsonb);
    INSERT INTO auth.users VALUES ('${admin}'), ('${other}');
    CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$
      SELECT coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb,'{}'::jsonb)
    $$;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT (auth.jwt()->>'sub')::uuid $$;
    GRANT USAGE ON SCHEMA auth, storage TO anon, authenticated, service_role;
    CREATE TABLE storage.objects(bucket_id text, name text);
    ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
    GRANT SELECT, INSERT, UPDATE, DELETE ON storage.objects TO anon, authenticated;
    ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT SELECT ON TABLES TO anon;
    CREATE TABLE public.events(id integer PRIMARY KEY);
    CREATE TABLE public.glossary(id integer PRIMARY KEY);
    INSERT INTO public.events VALUES (1); INSERT INTO public.glossary VALUES (1);
    ALTER TABLE public.events ENABLE ROW LEVEL SECURITY; ALTER TABLE public.glossary ENABLE ROW LEVEL SECURITY;
    SELECT set_config('tirumala.admin_uid','${admin}',false);
  `);

  const managedDefaults = await value(`SELECT defaclacl::text FROM pg_default_acl WHERE defaclrole='supabase_admin'::regrole`);
  for (const name of [
    "application_base_policies.sql", "application_default_client_permissions.sql", "token_tables.sql", "token_faqs.sql",
    "push_notifications.sql", "event_notifications_phase1.sql", "event_timing_fields.sql",
    "token_write_permissions.sql", "notification_claim_permissions.sql", "application_client_permissions.sql",
    "application_default_client_permissions.sql",
  ]) await apply(root, name);

  assert.equal(await value(`SELECT defaclacl::text FROM pg_default_acl WHERE defaclrole='supabase_admin'::regrole`), managedDefaults);
  assert.equal(await value("SELECT count(*) FROM pg_class c JOIN pg_namespace n ON c.relnamespace=n.oid WHERE n.nspname='public' AND c.relkind='r' AND (has_table_privilege('anon',c.oid,'TRUNCATE') OR has_table_privilege('authenticated',c.oid,'TRUNCATE'))"), 0);
  assert.equal(await value("SELECT has_table_privilege('anon','public.push_subscriptions','SELECT')"), false);
  assert.equal(await value("SELECT has_table_privilege('authenticated','public.admin_custom_notifications','INSERT')"), true);
  assert.equal(await value("SELECT has_function_privilege('service_role','public.claim_admin_notification(uuid)','EXECUTE')"), true);
  await become("authenticated", admin, "aal1");
  assert.equal(await value("SELECT public.get_active_push_subscriptions_count()"), 0);
  await become("authenticated", other, "aal1");
  await assert.rejects(db.query("SELECT public.get_active_push_subscriptions_count()"), {code:"P0001"});

  await db.exec("RESET ROLE");
  await apply(staging, "push_subscription_ownership.sql");
  await apply(staging, "admin_mfa_admission.sql");
  await become("authenticated", admin, "aal1");
  assert.equal(await value("SELECT public.admin_mfa_status()"), "challenge");
  await become("authenticated", other, "aal2");
  assert.equal(await value("SELECT public.admin_mfa_status()"), "denied");
  await db.exec("RESET ROLE");
  await assert.rejects(apply(staging, "admin_mfa_enforcement.sql"), /Verify two administrator TOTP/);
  await db.exec("ROLLBACK");
  await db.query("INSERT INTO auth.mfa_factors VALUES ($1,'totp','verified')",[admin]);
  await assert.rejects(apply(staging, "admin_mfa_enforcement.sql"), /Verify two administrator TOTP/);
  await db.exec("ROLLBACK");
  await db.query("INSERT INTO auth.mfa_factors VALUES ($1,'totp','verified')",[admin]);
  await apply(staging, "admin_mfa_enforcement.sql");
  await apply(staging, "admin_mfa_enforcement.sql");
  assert.equal(await value("SELECT count(*)::int FROM pg_policies WHERE schemaname='public' AND permissive='RESTRICTIVE' AND policyname IN ('admin_mfa_insert','admin_mfa_update','admin_mfa_delete')"), 18);
  assert.equal(await value("SELECT count(*)::int FROM pg_policies WHERE schemaname='public' AND policyname IN ('Admin select token_faqs','Admin select custom notifications') AND qual LIKE '%aal2%'"), 2);
  assert.equal(await value("SELECT count(*)::int FROM pg_policies WHERE schemaname='storage' AND permissive='RESTRICTIVE' AND policyname LIKE 'app_event_photos_mfa_%'"), 3);
  assert.equal(await value("SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r' AND c.relrowsecurity"), 8);
  assert.equal(await value("SELECT has_function_privilege('service_role','public.claim_notification_dispatch(text,text,uuid)','EXECUTE') AND NOT has_function_privilege('anon','public.claim_notification_dispatch(text,text,uuid)','EXECUTE') AND NOT has_function_privilege('authenticated','public.claim_notification_dispatch(text,text,uuid)','EXECUTE')"), true);
  const tableGrants = {
    events: ["SELECT", "SELECT,INSERT,UPDATE,DELETE"],
    glossary: ["SELECT", "SELECT,INSERT,UPDATE,DELETE"],
    token_faqs: ["SELECT", "SELECT,INSERT,UPDATE,DELETE"],
    token_days: ["SELECT", "SELECT,INSERT,UPDATE,DELETE"],
    token_observations: ["SELECT", "SELECT,INSERT,UPDATE,DELETE"],
    admin_custom_notifications: ["", "SELECT,INSERT"],
    push_subscriptions: ["", ""],
    notification_dispatch_logs: ["", ""],
  };
  const clientRoles = ["anon", "authenticated"];
  for (const [table, expected] of Object.entries(tableGrants)) {
    for (const [i, role] of clientRoles.entries()) {
      for (const privilege of ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"]) {
        const column = ["SELECT", "INSERT", "UPDATE", "REFERENCES"].includes(privilege);
        const { rows: [actual] } = await db.query(
          "SELECT has_table_privilege($1,$2,$3) AS whole, CASE WHEN $4 THEN has_any_column_privilege($1,$2,$3) ELSE NULL END AS column",
          [role, "public." + table, privilege, column],
        );
        const allowed = expected[i].split(",").includes(privilege);
        assert.equal(actual.whole, allowed, role + " " + table + " " + privilege);
        if (column) assert.equal(actual.column, allowed, role + " " + table + " column " + privilege);
      }
    }
  }
  const functionGrants = {
    "claim_admin_notification(uuid)": [false, false, true],
    "claim_notification_dispatch(text,text,uuid)": [false, false, true],
    "get_active_push_subscriptions_count()": [false, true, false],
    "admin_mfa_status()": [false, true, false],
    "get_owned_push_subscription(text,text)": [true, true, false],
    "register_owned_push_subscription(text,text,text,text,text[])": [true, true, false],
    "change_owned_push_subscription(text,text,bigint,text[])": [true, true, false],
  };
  for (const [signature, expected] of Object.entries(functionGrants)) {
    const { rows: [actual] } = await db.query(
      "SELECT has_function_privilege('anon',p.oid,'execute') AS anon, has_function_privilege('authenticated',p.oid,'execute') AS authenticated, has_function_privilege('service_role',p.oid,'execute') AS worker, EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee=0 AND a.privilege_type='EXECUTE') AS public FROM pg_proc p WHERE p.oid=$1::regprocedure",
      ["public." + signature],
    );
    assert.deepEqual([actual.anon, actual.authenticated, actual.worker, actual.public], [...expected,false], signature);
  }
  await db.exec("CREATE POLICY unexpected_token_write ON public.token_days AS PERMISSIVE FOR ALL TO PUBLIC USING (true) WITH CHECK (true); CREATE POLICY unexpected_glossary_write ON public.glossary AS PERMISSIVE FOR ALL TO PUBLIC USING (true) WITH CHECK (true); CREATE POLICY unexpected_storage_write ON storage.objects AS PERMISSIVE FOR ALL TO PUBLIC USING (true) WITH CHECK (true)");
  await db.exec("INSERT INTO public.token_days(issuance_date) VALUES ('2026-01-02'); INSERT INTO public.token_observations(token_day_id) SELECT id FROM public.token_days WHERE issuance_date='2026-01-02'");

  await db.exec(`
    INSERT INTO public.token_faqs(id,question,answer,is_active)
      VALUES ('review-active','fixture','fixture',true), ('review-inactive','fixture','fixture',false);
    INSERT INTO public.admin_custom_notifications(title,body) VALUES ('review-protected','fixture');
    CREATE POLICY unexpected_faq_select ON public.token_faqs FOR SELECT TO PUBLIC USING (true);
    CREATE POLICY unexpected_faq_all ON public.token_faqs FOR ALL TO PUBLIC USING (true) WITH CHECK (true);
    CREATE POLICY unexpected_notifications_select ON public.admin_custom_notifications FOR SELECT TO PUBLIC USING (true);
    CREATE POLICY unexpected_notifications_all ON public.admin_custom_notifications FOR ALL TO PUBLIC USING (true) WITH CHECK (true);
    GRANT SELECT(title) ON public.admin_custom_notifications TO anon;
  `);
  const verifyProtectedReads = async (role, subject, aal, protectedAllowed) => {
    await become(role, subject, aal);
    assert.equal(await value("SELECT EXISTS(SELECT 1 FROM public.token_faqs WHERE id='review-active')"), true);
    assert.equal(await value("SELECT EXISTS(SELECT 1 FROM public.token_faqs WHERE id='review-inactive')"), protectedAllowed);
    assert.equal(await value("SELECT EXISTS(SELECT title FROM public.admin_custom_notifications WHERE title='review-protected')"), protectedAllowed);
    await db.exec("RESET ROLE");
  };
  await verifyProtectedReads("anon", null, "aal1", false);
  await verifyProtectedReads("authenticated", other, "aal1", false);
  await verifyProtectedReads("authenticated", other, "aal2", false);
  await verifyProtectedReads("authenticated", admin, "aal2", true);
  await verifyProtectedReads("service_role", null, "aal1", true);

  const verifyPasswordOnlyWritesBlocked = async () => {
    await become("authenticated", admin, "aal1");
    for (const statement of [
      "INSERT INTO public.events(id) VALUES (9)",
      "INSERT INTO public.glossary(id) VALUES (9)",
      "INSERT INTO public.token_days(issuance_date) VALUES ('2026-01-03')",
      "INSERT INTO public.token_observations(token_day_id) SELECT id FROM public.token_days WHERE issuance_date='2026-01-02'",
      "INSERT INTO public.admin_custom_notifications(title,body) VALUES ('blocked','blocked')",
      "INSERT INTO storage.objects VALUES ('event-photos','blocked')",
    ]) await assert.rejects(db.query(statement), { code: "42501" });
    for (const statement of [
      "UPDATE public.events SET id=9 WHERE id=1 RETURNING id",
      "DELETE FROM public.glossary WHERE id=1 RETURNING id",
      "UPDATE public.token_days SET ssd_status='completed' WHERE issuance_date='2026-01-02' RETURNING id",
      "DELETE FROM public.token_observations RETURNING id",
    ]) assert.equal((await db.query(statement)).rows.length, 0, statement);
    await assert.rejects(db.query("SELECT public.get_active_push_subscriptions_count()"), { code: "P0001" });
    await db.exec("RESET ROLE");
  };

  const reruns = [
    ["token_tables.sql", /Administrator MFA or its recovery guard/],
    ["token_write_permissions.sql", /Administrator MFA or its recovery guard/],
    ["token_faqs.sql", /Administrator MFA is already enforced/],
    ["push_notifications.sql", /Administrator MFA is already enforced/],
    ["application_client_permissions.sql", /Administrator MFA is already enforced/],
    ["push_subscription_ownership.sql", /Administrator MFA is already enforced/],
    ["application_base_policies.sql"],
    ["application_default_client_permissions.sql"],
    ["notification_claim_permissions.sql"],
    ["token_residual_client_grants.sql"],
    ["event_notifications_phase1.sql"],
    ["event_timing_fields.sql"],
    ["admin_mfa_admission.sql"],
    ["admin_mfa_enforcement.sql"],
  ];
  for (const [name, expectedError] of reruns) {
    if (name === "token_residual_client_grants.sql") {
      await db.exec("GRANT REFERENCES, TRIGGER ON public.token_days, public.token_observations TO anon, authenticated");
      assert.equal(await value("SELECT has_any_column_privilege('anon','public.token_days','references') AND has_table_privilege('authenticated','public.token_observations','trigger')"), true);
    }
    if (expectedError) {
      await assert.rejects(apply(releaseSql, name), expectedError);
      await db.exec("ROLLBACK");
    } else {
      await apply(releaseSql, name);
    }
    if (name === "token_residual_client_grants.sql") {
      assert.equal(await value("SELECT has_any_column_privilege('anon','public.token_days','references') OR has_table_privilege('authenticated','public.token_observations','trigger')"), false);
    }
    await verifyPasswordOnlyWritesBlocked();
    await verifyProtectedReads("authenticated", admin, "aal1", false);
  }

  // Verify effective and column ACL inspection against an inherited grant.
  await db.exec("CREATE ROLE inherited_client_acl; GRANT inherited_client_acl TO authenticated; GRANT SELECT(endpoint) ON public.push_subscriptions TO inherited_client_acl; GRANT EXECUTE ON FUNCTION public.claim_admin_notification(uuid) TO inherited_client_acl; GRANT TRUNCATE ON public.token_days TO inherited_client_acl; GRANT REFERENCES(issuance_date) ON public.token_days TO inherited_client_acl");
  assert.equal(await value("SELECT has_any_column_privilege('authenticated','public.push_subscriptions','select')"), true);
  assert.equal(await value("SELECT has_function_privilege('authenticated','public.claim_admin_notification(uuid)','execute')"), true);
  await assert.rejects(apply(releaseSql, "token_residual_client_grants.sql"), /requires grant review/);
  await db.exec("ROLLBACK");
  await assert.rejects(apply(releaseSql, "admin_mfa_enforcement_rollback.sql"), /Unsafe client privileges/);
  await db.exec("ROLLBACK; REVOKE inherited_client_acl FROM authenticated");
  assert.equal(await value("SELECT has_any_column_privilege('authenticated','public.push_subscriptions','select,insert,update,references')"), false);
  assert.equal(await value("SELECT has_function_privilege('authenticated','public.claim_admin_notification(uuid)','execute')"), false);
  await verifyPasswordOnlyWritesBlocked();


  await become("anon", null, "aal1");
  assert.equal(await value("SELECT count(*) FROM public.events"), 1);
  await assert.rejects(db.query("INSERT INTO storage.objects VALUES ('event-photos','fixture')"), {code:"42501"});
  await become("authenticated", admin, "aal1");
  await assert.rejects(db.query("INSERT INTO public.events(id) VALUES (2)"), {code:"42501"});
  await assert.rejects(db.query("INSERT INTO public.token_days(issuance_date) VALUES ('2026-01-01')"), {code:"42501"});
  await assert.rejects(db.query("SELECT public.get_active_push_subscriptions_count()"), {code:"P0001"});
  await become("authenticated", other, "aal2");
  await assert.rejects(db.query("INSERT INTO public.admin_custom_notifications(title,body) VALUES ('fixture','fixture')"), {code:"42501"});
  await become("authenticated", admin, "aal2");
  assert.equal(await value("SELECT public.admin_mfa_status()"), "verified");
  await db.exec("INSERT INTO public.events(id) VALUES (2); INSERT INTO storage.objects VALUES ('event-photos','fixture')");
  await db.exec("INSERT INTO public.glossary(id) VALUES (2); UPDATE storage.objects SET name='updated' WHERE name='fixture'; DELETE FROM storage.objects WHERE name='updated'");
  const id = await value("INSERT INTO public.admin_custom_notifications(title,body) VALUES ('fixture','fixture') RETURNING id");
  await become("service_role", null, "aal1");
  assert.equal((await db.query("SELECT public.claim_admin_notification($1) AS claimed",[id])).rows[0].claimed,true);
  await db.exec("INSERT INTO public.token_days(issuance_date) VALUES ('2026-01-01'); UPDATE public.token_days SET ssd_status='active'");
  await db.exec("RESET ROLE");
  await apply(staging, "admin_mfa_enforcement_rollback.sql");
  await apply(staging, "admin_mfa_enforcement_rollback.sql");
  await become("authenticated", admin, "aal1");
  assert.equal(await value("SELECT public.get_active_push_subscriptions_count()"), 0);
  await db.exec("INSERT INTO public.events(id) VALUES (3); INSERT INTO storage.objects VALUES ('event-photos','rollback-admin')");
  await become("anon", null, "aal1");
  await assert.rejects(db.query("INSERT INTO storage.objects VALUES ('event-photos','rollback-anon')"), {code:"42501"});
  await become("authenticated", other, "aal2");
  await assert.rejects(db.query("INSERT INTO public.events(id) VALUES (4)"), {code:"42501"});
  await assert.rejects(db.query("INSERT INTO storage.objects VALUES ('event-photos','rollback-other')"), {code:"42501"});
  await assert.rejects(db.query("INSERT INTO public.glossary(id) VALUES (9)"), {code:"42501"});
  await assert.rejects(db.query("INSERT INTO public.token_days(issuance_date) VALUES ('2026-01-04')"), {code:"42501"});
  assert.equal((await db.query("UPDATE storage.objects SET name='tampered' WHERE name='rollback-admin' RETURNING name")).rows.length, 0);
  assert.equal((await db.query("DELETE FROM public.token_days RETURNING id")).rows.length, 0);
  assert.equal((await db.query("DELETE FROM public.glossary RETURNING id")).rows.length, 0);
  await verifyProtectedReads("anon", null, "aal1", false);
  await verifyProtectedReads("authenticated", other, "aal1", false);
  await verifyProtectedReads("authenticated", other, "aal2", false);
  await verifyProtectedReads("authenticated", admin, "aal1", true);
  await verifyProtectedReads("service_role", null, "aal1", true);
  await apply(staging, "admin_mfa_enforcement.sql");
  await verifyProtectedReads("authenticated", admin, "aal1", false);
  await verifyProtectedReads("authenticated", admin, "aal2", true);
  await become("authenticated", other, "aal2");
  console.log("PASS protected FAQ and notification reads under unexpected SELECT and ALL policies, including rollback and re-enforcement");
  console.log("PASS 14 enforced reruns, effective privilege probes, and UID-only rollback under unexpected policies");
  await assert.rejects(db.query("SELECT public.get_active_push_subscriptions_count()"), {code:"P0001"});
  assert.equal(await value("SELECT has_function_privilege('anon','public.claim_admin_notification(uuid)','EXECUTE')"), false);
  assert.equal(await value("SELECT has_table_privilege('authenticated','public.push_subscriptions','SELECT')"), false);
  console.log("PASS combined bootstrap and corrections, managed defaults, push upgrade, MFA enforcement and rollback, Storage, and worker continuity");

  await db.exec("RESET ROLE");
  await apply(staging, "public_notifications.sql");
  await apply(staging, "public_notification_english_review.sql");
  await db.exec(`
    INSERT INTO public.public_notifications(title,body,published_at) VALUES
      ('private draft','Draft text',NULL), ('future','Future text',now() + interval '1 day');
  `);
  await assert.rejects(db.query(
    "INSERT INTO public.public_notifications(title,body,published_at) VALUES ('title','తెలుగు',now())"
  ), {code:"23514"});
  const signature = "public.publish_public_notification(text,text,text,date,boolean)";
  assert.equal(await value("SELECT to_regprocedure('public.publish_public_notification(text,text,text,date)')"), null);
  assert.equal(await value(`SELECT prosecdef AND proconfig @> ARRAY['search_path=pg_catalog, pg_temp']
    FROM pg_proc WHERE oid = '${signature}'::regprocedure`), true);
  for (const role of ["anon", "authenticated", "service_role"]) {
    assert.equal(await value(`SELECT has_function_privilege('${role}','${signature}','EXECUTE')`), role === "authenticated");
    assert.equal(await value(`SELECT has_table_privilege('${role}','public.public_notifications','INSERT, UPDATE, DELETE, TRUNCATE')`), false);
    assert.equal(await value(`SELECT has_any_column_privilege('${role}','public.public_notifications','INSERT, UPDATE')`), false);
  }
  const publish = "SELECT public.publish_public_notification('Pilgrim update','Public text',NULL,NULL,true)";
  await become("anon", null, "aal1");
  assert.equal(await value("SELECT count(id) FROM public.public_notifications"), 0);
  await assert.rejects(db.query(publish), {code:"42501"});
  await assert.rejects(db.query("INSERT INTO public.public_notifications(title,body) VALUES ('bad','bad')"), {code:"42501"});
  await assert.rejects(db.query("UPDATE public.public_notifications SET title='bad'"), {code:"42501"});
  await assert.rejects(db.query("DELETE FROM public.public_notifications"), {code:"42501"});
  await assert.rejects(db.query("SELECT id FROM public.admin_custom_notifications"), {code:"42501"});
  await assert.rejects(db.query("SELECT id FROM public.notification_dispatch_logs"), {code:"42501"});
  await assert.rejects(db.query("SELECT id FROM public.push_subscriptions"), {code:"42501"});
  await become("authenticated", null, "aal2");
  await assert.rejects(db.query(publish), {code:"42501"});
  await become("authenticated", other, "aal2");
  await assert.rejects(db.query(publish), {code:"42501"});
  await assert.rejects(db.query("INSERT INTO public.public_notifications(title,body) VALUES ('bad','bad')"), {code:"42501"});
  await assert.rejects(db.query("UPDATE public.public_notifications SET title='bad'"), {code:"42501"});
  await assert.rejects(db.query("DELETE FROM public.public_notifications"), {code:"42501"});
  assert.equal(await value("SELECT count(id) FROM public.admin_custom_notifications"), 0);
  await assert.rejects(db.query("SELECT id FROM public.notification_dispatch_logs"), {code:"42501"});
  await assert.rejects(db.query("SELECT id FROM public.push_subscriptions"), {code:"42501"});
  await become("authenticated", admin, "aal1");
  await assert.rejects(db.query(publish), {code:"42501"});
  await become("authenticated", admin, "aal2");
  await assert.rejects(db.query("INSERT INTO public.public_notifications(title,body) VALUES ('bad','bad')"), {code:"42501"});
  await assert.rejects(db.query("SELECT public.publish_public_notification('title','body','id',NULL,true)"), {code:"23514"});
  for (const reviewed of [false, null]) {
    await assert.rejects(db.query("SELECT public.publish_public_notification('title','body',NULL,NULL,$1)", [reviewed]), {code:"22023"});
  }
  for (const copy of [["గరుడ సేవ", "English details"], ["English title", "English and తెలుగు"], ["123", "body"]]) {
    await assert.rejects(db.query("SELECT public.publish_public_notification($1,$2,NULL,NULL,true)", copy), {code:"23514"});
  }
  const published = await value(publish);
  assert.equal(await value("SELECT count(id) FROM public.public_notifications"), 1);
  await become("anon", null, "aal1");
  assert.deepEqual((await db.query("SELECT id,title FROM public.public_notifications")).rows,
    [{ id: published, title: 'Pilgrim update' }]);
  await become("authenticated", other, "aal1");
  assert.deepEqual((await db.query("SELECT id,title FROM public.public_notifications")).rows,
    [{ id: published, title: 'Pilgrim update' }]);
  await become("service_role", null, "aal1");
  await assert.rejects(db.query(publish), {code:"42501"});
  console.log("PASS published-only visibility, isolated outbox, verified administrator grants, and English review");

  const legacyInsert = "INSERT INTO public.admin_custom_notifications(title,body,url,status) VALUES ('Legacy cutover fixture','Existing notice','https://example.invalid/','pending') RETURNING *";
  await become("authenticated", admin, "aal2");
  const legacyJob = (await db.query(legacyInsert)).rows[0];
  assert.equal(legacyJob.status, "pending");
  assert.equal((await db.query("SELECT * FROM public.admin_custom_notifications WHERE id=$1", [legacyJob.id])).rows.length, 1);

  await db.exec("RESET ROLE");
  await apply(staging, "notification_announcement_dispatch.sql");
  assert.equal(await value(`SELECT to_regprocedure('${signature}')`), null);
  const draftId = "10000000-0000-4000-8000-000000000001";
  const historyId = "10000000-0000-4000-8000-000000000002";
  const recipients = [1, 2, 3, 4].map(i => "20000000-0000-4000-8000-00000000000" + i);
  const lease = "30000000-0000-4000-8000-000000000001";
  const recovery = "30000000-0000-4000-8000-000000000002";
  const retryLease = "30000000-0000-4000-8000-000000000003";
  const save = (id, revision, action, reviewed = true) => db.query(
    "SELECT public.save_notification_announcement($1,$2,'Pilgrim fixture','Visit the desk.',NULL,NULL,$3,$4)",
    [id, revision, action, reviewed]);
  const advance = async (id, token, sub = null, outcome = null) => (await db.query(
    "SELECT public.advance_announcement_dispatch($1,$2,$3,$4,true) AS recipient", [id, token, sub, outcome])).rows[0].recipient;
  const begin = async (id, token) => (await db.query(
    "SELECT public.begin_announcement_dispatch($1,$2) AS payload", [id, token])).rows[0].payload;
  const retryAnnouncement = async (id, version) => (await db.query(
    "SELECT public.retry_notification_announcement($1,$2) AS queued", [id, version])).rows[0].queued;
  await db.exec("UPDATE public.push_subscriptions SET is_active = false");
  for (const sub of recipients.slice(0, 3)) {
    await db.query("INSERT INTO public.push_subscriptions(id,endpoint,p256dh,auth) VALUES ($1,$2,'fixture','fixture')",
      [sub, "https://fcm.googleapis.com/fcm/send/" + sub]);
  }
  for (const [role, uid, aal] of [["anon", null, "aal1"], ["authenticated", other, "aal2"], ["authenticated", admin, "aal1"]]) {
    await become(role, uid, aal);
    await assert.rejects(save(draftId, 0, "notify"), {code:"42501"});
    await assert.rejects(db.query("SELECT * FROM public.list_notification_announcements()"), {code:"42501"});
    await assert.rejects(retryAnnouncement(draftId, 0), {code:"42501"});
  }
  await become("authenticated", admin, "aal2");
  await assert.rejects(db.query(legacyInsert), {code:"42501"});
  await assert.rejects(db.query("SELECT * FROM public.admin_custom_notifications WHERE id=$1", [legacyJob.id]), {code:"42501"});
  assert.deepEqual((await db.query("SELECT id,title,status,success_count FROM public.admin_custom_notifications WHERE announcement_id IS NULL AND id=$1", [legacyJob.id])).rows,
    [{ id: legacyJob.id, title: legacyJob.title, status: legacyJob.status, success_count: legacyJob.success_count }]);
  await assert.rejects(db.query("SELECT lease_token FROM public.admin_custom_notifications"), {code:"42501"});
  await assert.rejects(begin(draftId, lease), {code:"42501"});
  await assert.rejects(advance(draftId, lease), {code:"42501"});
  await save(draftId, 0, "draft", false);
  await save(draftId, 0, "draft", false);
  assert.equal(await value(`SELECT revision FROM public.list_notification_announcements('${draftId}')`), 1);
  await assert.rejects(save(draftId, 1, "notify", false), {code:"22023"});

  // Force the outbox INSERT to fail after the feed update inside the same RPC.
  await db.exec(`
    RESET ROLE;
    CREATE FUNCTION pg_temp.reject_fixture_job() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'fixture queue unavailable' USING ERRCODE='23514'; END;
    $$;
    CREATE TRIGGER reject_fixture_job BEFORE INSERT ON public.admin_custom_notifications
      FOR EACH ROW EXECUTE FUNCTION pg_temp.reject_fixture_job();
  `);
  await become("authenticated", admin, "aal2");
  await assert.rejects(save(draftId, 1, "notify"), {code:"23514"});
  assert.equal(await value(`SELECT published_at FROM public.list_notification_announcements('${draftId}')`), null);
  await db.exec("RESET ROLE; DROP TRIGGER reject_fixture_job ON public.admin_custom_notifications");

  await become("authenticated", admin, "aal2");
  await save(draftId, 1, "notify");
  await save(draftId, 1, "notify");
  await save(historyId, 0, "history");
  await save(historyId, 0, "notify");
  assert.equal(await value(`SELECT count(id) FROM public.admin_custom_notifications WHERE announcement_id IN ('${draftId}','${historyId}')`), 1);
  const jobId = await value(`SELECT id FROM public.admin_custom_notifications WHERE announcement_id = '${draftId}'`);
  await become("anon", null, "aal1");
  assert.equal(await value(`SELECT count(id) FROM public.public_notifications WHERE id IN ('${draftId}','${historyId}')`), 2);
  await assert.rejects(db.query("SELECT revision FROM public.public_notifications"), {code:"42501"});
  await assert.rejects(db.query("SELECT announcement_id FROM public.admin_custom_notifications"), {code:"42501"});
  await become("service_role", null, "aal1");
  assert.equal(await begin(legacyJob.id, lease), null);
  assert.equal(await value(`SELECT public.claim_admin_notification('${legacyJob.id}')`), true);
  assert.equal(await value(`SELECT public.claim_admin_notification('${legacyJob.id}')`), false);
  assert.equal(await value(`SELECT public.claim_admin_notification('${jobId}')`), false);
  assert.equal((await begin(jobId, lease)).id, draftId);
  assert.equal(await begin(jobId, recovery), null);
  assert.equal((await advance(jobId, lease)).id, recipients[0]);
  assert.equal((await advance(jobId, lease, recipients[0], "retryable")).id, recipients[1]);
  assert.equal((await advance(jobId, lease, recipients[1], "accepted")).id, recipients[2]);
  await db.exec("RESET ROLE");
  await db.query("UPDATE public.admin_custom_notifications SET lease_until=now()-interval '1 second' WHERE id=$1", [jobId]);
  await db.query("INSERT INTO public.push_subscriptions(id,endpoint,p256dh,auth) VALUES ($1,$2,'fixture','fixture')",
    [recipients[3], "https://fcm.googleapis.com/fcm/send/" + recipients[3]]);
  await become("service_role", null, "aal1");
  assert.equal((await begin(jobId, recovery)).id, draftId);
  assert.equal(await advance(jobId, lease, recipients[2], "accepted"), null);
  assert.equal(await advance(jobId, recovery), null);
  await become("authenticated", admin, "aal2");
  assert.equal(await retryAnnouncement(draftId, 0), true);
  assert.equal(await retryAnnouncement(draftId, 0), false);
  await become("service_role", null, "aal1");
  assert.equal((await begin(jobId, retryLease)).id, draftId);
  assert.equal((await advance(jobId, retryLease)).id, recipients[0]);
  assert.equal(await advance(jobId, retryLease, recipients[0], "accepted"), null);
  await become("authenticated", admin, "aal2");
  assert.deepEqual((await db.query(`SELECT push_status, recipient_count, success_count, retryable_count, unknown_count
    FROM public.list_notification_announcements('${draftId}')`)).rows, [{
    push_status: "failed", recipient_count: 3, success_count: 2, retryable_count: 0, unknown_count: 1,
  }]);
  assert.equal(await retryAnnouncement(draftId, 1), false);
  console.log("PASS admin migration freeze, MFA and RLS, mutually exclusive claims, publication deduplication, and recovery");

  // The earlier permission fixture used integer IDs. Use the application event shape from cloudSync here.
  await db.exec(`RESET ROLE;
    ALTER TABLE public.events ALTER COLUMN id TYPE text USING id::text,
      ADD COLUMN title text, ADD COLUMN title_te text,
      ADD COLUMN start_date text, ADD COLUMN end_date text;
    SET TIME ZONE 'America/Los_Angeles';
    INSERT INTO public.events(id,title,title_te,start_date,end_date,start_time) VALUES
      ('reminder-fixture-a','Temple Procession','తెలుగు', (now() AT TIME ZONE 'Asia/Kolkata')::date+3,
        (now() AT TIME ZONE 'Asia/Kolkata')::date+4,'07:30'),
      ('reminder-fixture-b','తెలుగు','తెలుగు', (now() AT TIME ZONE 'Asia/Kolkata')::date+3,NULL,NULL),
      ('invalid-date','Malformed date','Malformed date','2026-02-31',NULL,'08:00');
  `);
  await apply(staging, 'personal_event_reminders.sql');
  const token = 'ab'.repeat(32);
  const secondToken = 'cd'.repeat(32);
  const endpoint = 'https://fcm.googleapis.com/fcm/send/reminder-fixture-a';
  const secondEndpoint = 'https://fcm.googleapis.com/fcm/send/reminder-fixture-b';
  const occurrence = await value("SELECT start_date::text FROM public.events WHERE id='reminder-fixture-a'");
  const nextOccurrence = await value("SELECT end_date::text FROM public.events WHERE id='reminder-fixture-a'");
  const expectedDue = await value(`SELECT ((date '${occurrence}'-1 + time '08:00') AT TIME ZONE 'Asia/Kolkata')::text`);
  const scalar = async (statement, params) => Object.values((await db.query(statement, params)).rows[0])[0];
  const saveReminder = (day = occurrence, event = 'reminder-fixture-a', owner = token, target = endpoint) =>
    scalar('SELECT public.save_owned_event_reminder($1,$2,$3,$4)', [target, owner, event, day]);
  const listReminders = (target = endpoint, owner = token) =>
    db.query('SELECT r FROM public.list_owned_event_reminders($1,$2) r', [target, owner]);
  const cancelReminder = (id, target = endpoint, owner = token) =>
    scalar('SELECT public.cancel_owned_event_reminder($1,$2,$3)', [target, owner, id]);
  const claim = async () => (await db.query('SELECT * FROM public.claim_due_event_reminders(8)')).rows;
  const startSend = job => scalar('SELECT public.begin_event_reminder_send($1,$2)', [job.id, job.token]);
  const finishSend = (job, outcome) => scalar('SELECT public.finish_event_reminder_send($1,$2,$3)', [job.id, job.token, outcome]);
  const makeDue = async id => db.query(`UPDATE push_security.event_reminders
    SET remind_at=now()-interval '1 second',next_attempt_at=now()-interval '1 second' WHERE id=$1`, [id]);
  const expireLease = async id => db.query("UPDATE push_security.event_reminders SET lease_until=now()-interval '1 second' WHERE id=$1", [id]);
  for (const [address, owner] of [[endpoint, token], [secondEndpoint, secondToken]]) {
    await db.query(`INSERT INTO public.push_subscriptions(endpoint,p256dh,auth,ownership_hash,ownership_revision)
      VALUES ($1,'fixture','fixture',push_security.owner_hash($2),1)`, [address, owner]);
  }

  await become('anon', null, 'aal1');
  await assert.rejects(claim(), { code: '42501' });
  await assert.rejects(db.query('SELECT * FROM push_security.event_reminders'), { code: '42501' });
  await assert.rejects(saveReminder(occurrence, 'reminder-fixture-a', 'tampered'), { code: '42501' });
  await assert.rejects(saveReminder(occurrence, 'reminder-fixture-a', secondToken), { code: '42501' });
  await assert.rejects(saveReminder('2099-01-01'), { code: 'PT422' });
  await assert.rejects(saveReminder(nextOccurrence, 'reminder-fixture-b'), { code: 'PT422' });
  const personal = await saveReminder();
  assert.deepEqual(await saveReminder(), personal);
  assert.deepEqual(Object.keys(personal).sort(), ['eventDate', 'eventId', 'id', 'remindAt', 'status', 'title']);
  assert.equal(new Date(personal.remindAt).toISOString(), new Date(expectedDue).toISOString());
  assert.match(new Date(personal.remindAt).toISOString(), /T02:30:00\.000Z$/);
  assert.equal(personal.title, 'Temple Procession');
  const nextDay = await saveReminder(nextOccurrence);
  const another = await saveReminder(occurrence, 'reminder-fixture-b');
  assert.equal(another.title, 'Calendar event');
  assert.equal((await listReminders()).rows.length, 3);
  await become('authenticated', other, 'aal1');
  assert.equal((await listReminders(endpoint, secondToken)).rows.length, 0);
  assert.equal(await cancelReminder(personal.id, secondEndpoint, secondToken), 'unavailable');
  await assert.rejects(startSend({ id: personal.id, token: personal.id }), { code: '42501' });
  await assert.rejects(db.query('SELECT endpoint FROM public.push_subscriptions'), { code: '42501' });
  await db.exec('RESET ROLE');
  await makeDue(personal.id);
  await makeDue(another.id);
  await become('service_role', null, 'aal1');
  await assert.rejects(listReminders(), { code: '42501' });
  const overlapping = (await Promise.all([claim(), claim()])).flat();
  assert.equal(overlapping.length, 2);
  assert.equal(new Set(overlapping.map(job => job.id)).size, 2);
  const firstClaim = overlapping.find(job => job.id === personal.id);
  const cancelBeforeSend = overlapping.find(job => job.id === another.id);
  await become('anon', null, 'aal1');
  assert.equal(await cancelReminder(another.id), 'cancelled');
  await db.exec('RESET ROLE');
  await expireLease(personal.id);
  await become('service_role', null, 'aal1');
  const [reclaimed] = await claim();
  assert.equal(reclaimed.id, personal.id);
  assert.notEqual(firstClaim.token, reclaimed.token);
  assert.equal(await startSend(firstClaim), null);
  assert.equal(await startSend(cancelBeforeSend), null);
  assert.equal((await startSend(reclaimed)).eventDate, occurrence);
  assert.equal(await startSend(reclaimed), null);
  await become('anon', null, 'aal1');
  assert.equal(await cancelReminder(personal.id), 'too_late');
  await become('service_role', null, 'aal1');
  assert.equal(await finishSend(reclaimed, 'retryable'), true);
  assert.deepEqual(await claim(), []);
  for (let attempt = 2; attempt <= 3; attempt++) {
    await db.exec('RESET ROLE');
    await makeDue(personal.id);
    await become('service_role', null, 'aal1');
    const [retry] = await claim();
    assert.ok(await startSend(retry));
    assert.equal(await finishSend(reclaimed, 'accepted'), false);
    assert.equal(await finishSend(retry, 'retryable'), true);
    assert.deepEqual(await claim(), []);
  }
  await db.exec('RESET ROLE');
  assert.equal(await scalar('SELECT status FROM push_security.event_reminders WHERE id=$1', [personal.id]), 'failed');
  await makeDue(nextDay.id);
  await become('service_role', null, 'aal1');
  const [ambiguous] = await claim();
  assert.ok(await startSend(ambiguous));
  await db.exec('RESET ROLE');
  await expireLease(nextDay.id);
  await become('service_role', null, 'aal1');
  assert.deepEqual(await claim(), []);
  assert.equal(await finishSend(ambiguous, 'accepted'), false);
  await db.exec('RESET ROLE');
  assert.equal(await scalar('SELECT status FROM push_security.event_reminders WHERE id=$1', [nextDay.id]), 'unknown');

  await become('anon', null, 'aal1');
  const forDeadSubscription = await saveReminder(occurrence, 'reminder-fixture-b');
  assert.equal(forDeadSubscription.id, another.id);
  const subscription = await scalar('SELECT public.get_owned_push_subscription($1,$2)', [endpoint, token]);
  const retired = await scalar('SELECT public.change_owned_push_subscription($1,$2,$3,NULL)', [endpoint, token, subscription.revision]);
  assert.ok(retired);
  assert.deepEqual((await listReminders()).rows, []);
  await assert.rejects(saveReminder(), { code: '42501' });
  const renewed = await saveReminder(occurrence, 'reminder-fixture-b', secondToken, secondEndpoint);
  assert.notEqual(renewed.id, another.id);
  await db.exec('RESET ROLE');
  assert.equal(await scalar('SELECT status FROM push_security.event_reminders WHERE id=$1', [another.id]), 'cancelled');
  await makeDue(renewed.id);
  await db.exec("UPDATE public.events SET start_time='09:00' WHERE id='reminder-fixture-b'");
  await become('service_role', null, 'aal1');
  const [stale] = await claim();
  assert.equal(await startSend(stale), null);
  await db.exec('RESET ROLE');
  assert.equal(await scalar('SELECT status FROM push_security.event_reminders WHERE id=$1', [renewed.id]), 'expired');
  console.log('PASS reminder ownership, grants, IST, occurrences, deduplication, retries, cancellation, renewal, stale events and recovery');

  await db.exec(`
    ALTER TABLE public.events ADD COLUMN temple_id text;
    INSERT INTO public.events(id,title,temple_id,start_date,end_date,start_time,timing_source)
    SELECT id,id,'tirumala-main',date '${occurrence}',date '${nextOccurrence}',event_time,source
    FROM (VALUES ('confirmed',time '13:00','admin'),('unknown',NULL,'unknown'),('placeholder',time '07:00','default'))
      fixtures(id,event_time,source);
    INSERT INTO public.events(id,title,temple_id,start_date,start_time,timing_source)
    SELECT 'late','late','tirumala-main',local_start::date,local_start::time,'admin'
    FROM (SELECT (clock_timestamp() AT TIME ZONE 'Asia/Kolkata') + interval '8 minutes' local_start) t;
    UPDATE push_security.event_reminders SET status='pending',next_attempt_at=now()-interval '1 second' WHERE id='${renewed.id}';
  `);
  const legacyDue = await scalar('SELECT remind_at::text FROM push_security.event_reminders WHERE id=$1', [renewed.id]);
  await apply(staging, 'release12_notification_timing.sql');
  await become('service_role', null, 'aal1');
  assert.deepEqual(await claim(), [], 'legacy schedules are held');
  await db.exec('RESET ROLE');
  const legacyToken = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
  await db.query("UPDATE push_security.event_reminders SET status='sending',claim_token=$2,lease_until=now()+interval '45 seconds' WHERE id=$1", [renewed.id, legacyToken]);
  await become('service_role', null, 'aal1');
  assert.equal(await finishSend({ id: renewed.id, token: legacyToken }, 'retryable'), false, 'legacy completions cannot retarget held rows');
  assert.deepEqual(await claim(), []);
  assert.equal(await scalar("SELECT has_function_privilege('anon','public.claim_srivari_push(text,text,uuid,text,timestamptz)','EXECUTE')"), false);
  await become('anon', null, 'aal1');
  await assert.rejects(saveReminder(occurrence, 'unknown', secondToken, secondEndpoint), { code: 'PT422' });
  await assert.rejects(saveReminder(occurrence, 'invalid-date', secondToken, secondEndpoint), { code: 'PT422' });
  await assert.rejects(saveReminder(occurrence, 'placeholder', secondToken, secondEndpoint), { code: 'PT422' });
  await assert.rejects(saveReminder(nextOccurrence, 'confirmed', secondToken, secondEndpoint), { code: 'PT422' });
  const lateDate = await value("SELECT start_date::text FROM public.events WHERE id='late'");
  await assert.rejects(saveReminder(lateDate, 'late', secondToken, secondEndpoint), { code: 'PT422' });
  const revised = await saveReminder(occurrence, 'confirmed', secondToken, secondEndpoint);
  assert.equal(revised.timingPolicy, 2);
  assert.equal(Date.parse(revised.remindAt), Date.parse(occurrence + 'T07:10:00Z'));
  assert.equal((await saveReminder(occurrence, 'confirmed', secondToken, secondEndpoint)).id, revised.id);
  await db.exec("RESET ROLE; UPDATE public.events SET start_time='15:00' WHERE id='confirmed'");
  assert.equal(await scalar("SELECT extract(epoch FROM remind_at)::float8 FROM push_security.event_reminders WHERE id=$1", [revised.id]),
    Date.parse(occurrence + 'T09:10:00Z') / 1000);
  assert.equal(await scalar('SELECT remind_at::text FROM push_security.event_reminders WHERE id=$1', [renewed.id]), legacyDue);
  await db.query("UPDATE push_security.event_reminders SET next_attempt_at=now() WHERE id=$1", [revised.id]);
  await become('service_role', null, 'aal1');
  const [newClaim] = await claim();
  assert.equal(newClaim.id, revised.id);
  assert.deepEqual(await claim(), []);
  await db.exec("RESET ROLE; UPDATE public.events SET is_cancelled=true WHERE id='confirmed'");
  await become('service_role', null, 'aal1');
  assert.equal(await startSend(newClaim), null);
  await db.exec('RESET ROLE');
  assert.equal(await scalar('SELECT status FROM push_security.event_reminders WHERE id=$1', [revised.id]), 'cancelled');
  await db.exec("UPDATE public.events SET is_cancelled=false, start_time='13:00' WHERE id='confirmed'");
  await become('anon', null, 'aal1');
  const reenabled = await saveReminder(occurrence, 'confirmed', secondToken, secondEndpoint);
  assert.equal(reenabled.id, revised.id);
  await db.exec('RESET ROLE');
  await db.query("UPDATE push_security.event_reminders SET next_attempt_at=now() WHERE id=$1", [revised.id]);
  await become('service_role', null, 'aal1');
  const [inFlight] = await claim();
  assert.ok(await startSend(inFlight));
  await db.exec("RESET ROLE; UPDATE public.events SET start_time='14:00' WHERE id='confirmed'");
  await become('service_role', null, 'aal1');
  assert.equal(await finishSend(inFlight, 'retryable'), true);
  await db.exec('RESET ROLE');
  assert.deepEqual((await db.query("SELECT status, attempts, extract(epoch FROM remind_at)::float8 AS due FROM push_security.event_reminders WHERE id=$1",
    [revised.id])).rows, [{ status: 'pending', attempts: 1, due: Date.parse(occurrence + 'T08:10:00Z') / 1000 }]);
  const [upcoming] = (await db.query(`
    WITH event_clock AS (SELECT (clock_timestamp() AT TIME ZONE 'Asia/Kolkata') + interval '25 minutes' AS local_start)
    INSERT INTO public.events(id,title,temple_id,start_date,start_time,timing_source,notification_eligible)
    SELECT 'text-date-upcoming','Scheduled Seva','tirumala-main',local_start::date,local_start::time,'admin',true
    FROM event_clock RETURNING start_date,((start_date::date+start_time) AT TIME ZONE 'Asia/Kolkata')::text AS starts_at
  `)).rows;
  const upcomingSubscription = await scalar('SELECT id FROM public.push_subscriptions WHERE endpoint=$1', [secondEndpoint]);
  await become('service_role', null, 'aal1');
  const srivariClaim = start => scalar("SELECT public.claim_srivari_push('event_30min',$1,$2,'text-date-upcoming',$3)",
    ['text-date-upcoming_' + upcoming.start_date, upcomingSubscription, start]);
  assert.equal(await srivariClaim(new Date(Date.parse(upcoming.starts_at) + 1000).toISOString()), false);
  assert.equal(await srivariClaim(upcoming.starts_at), true);
  assert.equal(await srivariClaim(upcoming.starts_at), false);
  await db.exec('RESET ROLE');
  await apply(staging, 'notification_dispatcher_activation.sql');
  const host = 'https://fixture-project.supabase.co';
  const activationToken = 'e'.repeat(64);
  const scheduled = await value("SELECT date_trunc('minute',clock_timestamp(),'UTC')::text");
  const older = await scalar("SELECT ($1::timestamptz - interval '1 minute')::text", [scheduled]);
  const gate = (origin = host, secret = activationToken, tick = scheduled) =>
    scalar('SELECT public.authorize_notification_dispatcher($1,$2,$3)', [origin, secret, tick]);
  await become('service_role', null, 'aal1');
  assert.equal(await gate(), 'inactive', 'activation starts disabled');
  await assert.rejects(db.query('SELECT * FROM push_security.notification_dispatcher_control'), { code: '42501' });
  await become('authenticated', admin, 'aal2');
  await assert.rejects(gate(), { code: '42501' });
  await db.exec("RESET ROLE; UPDATE public.admin_custom_notifications SET status='completed' WHERE announcement_id IS NULL");
  await db.query(
    'INSERT INTO push_security.notification_dispatcher_control(project_origin,activation_digest) VALUES ($1,sha256(convert_to($2,\'UTF8\')))',
    [host, activationToken],
  );
  await become('service_role', null, 'aal1');
  assert.equal(await gate(), 'inactive', 'the inserted control defaults to disabled');
  await db.exec('RESET ROLE; UPDATE push_security.notification_dispatcher_control SET enabled=true');
  await become('service_role', null, 'aal1');
  assert.equal(await gate('https://wrong-project.supabase.co'), 'inactive');
  assert.equal(await gate(host, 'f'.repeat(64)), 'inactive');
  assert.deepEqual((await Promise.all([gate(),gate()])).sort(), ['claimed','duplicate']);
  assert.equal(await gate(host, activationToken, older), 'duplicate');
  assert.equal(await gate(host, activationToken, '2000-01-01T00:00:00.000Z'), 'inactive');
  await db.exec("RESET ROLE; INSERT INTO public.admin_custom_notifications(title,body,status) VALUES ('Legacy fixture','Keep this announcement queued','pending')");
  await become('service_role', null, 'aal1');
  assert.equal(await gate(), 'duplicate', 'administrator backlog cannot interrupt an already active dispatcher');
  assert.deepEqual(await claim(), []);
  await db.exec('RESET ROLE; UPDATE push_security.notification_dispatcher_control SET enabled=false');
  await assert.rejects(db.query('UPDATE push_security.notification_dispatcher_control SET enabled=true'), /Resolve legacy administrator jobs/);
  await db.exec("UPDATE public.admin_custom_notifications SET status='completed' WHERE announcement_id IS NULL");
  assert.equal(await scalar('SELECT remind_at::text FROM push_security.event_reminders WHERE id=$1', [renewed.id]), legacyDue);
  console.log('PASS production activation, duplicate minute rejection, role isolation, legacy outbox guard, and reminder hold');
  await db.exec(`
    CREATE SCHEMA cron; CREATE SCHEMA net; CREATE SCHEMA vault; CREATE SCHEMA extensions;
    CREATE EXTENSION pgcrypto WITH SCHEMA extensions;
    CREATE TABLE cron.job(jobid bigint GENERATED ALWAYS AS IDENTITY, jobname text UNIQUE, schedule text, command text, active boolean DEFAULT true);
    CREATE FUNCTION cron.schedule(job_name text, schedule text, command text) RETURNS bigint
      LANGUAGE sql AS $$ INSERT INTO cron.job(jobname,schedule,command) VALUES ($1,$2,$3) RETURNING jobid $$;
    CREATE FUNCTION cron.alter_job(job_id bigint, active boolean) RETURNS void
      LANGUAGE sql AS $$ UPDATE cron.job j SET active=$2 WHERE j.jobid=$1 $$;
    CREATE TABLE vault.decrypted_secrets(name text PRIMARY KEY, decrypted_secret text);
    CREATE TABLE net.http_request_queue(id bigint GENERATED ALWAYS AS IDENTITY, url text, headers jsonb, body jsonb, timeout_ms integer);
    CREATE FUNCTION net.http_post(url text, headers jsonb, body jsonb, timeout_milliseconds integer) RETURNS bigint
      LANGUAGE sql AS $$ INSERT INTO net.http_request_queue(url,headers,body,timeout_ms) VALUES ($1,$2,$3,$4) RETURNING id $$;
    UPDATE push_security.notification_dispatcher_control SET enabled=false;
    GRANT USAGE ON SCHEMA net TO PUBLIC;
    GRANT USAGE ON SCHEMA vault TO service_role;
    GRANT SELECT (headers) ON net.http_request_queue TO anon, authenticated, service_role;
    GRANT SELECT ON vault.decrypted_secrets TO service_role;
    CREATE ROLE authenticator LOGIN;
    ALTER ROLE authenticator SET pgrst.db_schemas TO 'public, graphql_public, net';
  `);
  await assert.rejects(apply(staging, 'notification_dispatcher_cron.sql'), /Keep scheduler schemas out of the Data API/);
  await db.exec("ROLLBACK; ALTER ROLE authenticator SET pgrst.db_schemas TO 'public, graphql_public'; ALTER ROLE anon LOGIN");
  await assert.rejects(apply(staging, 'notification_dispatcher_cron.sql'), /Application roles must be NOLOGIN/);
  await db.exec('ROLLBACK; ALTER ROLE anon NOLOGIN');
  await apply(staging, 'notification_dispatcher_cron.sql');
  assert.equal(await scalar("SELECT has_schema_privilege('anon','net','USAGE')"), true);
  assert.equal(await scalar("SELECT has_column_privilege('authenticated','net.http_request_queue','headers','SELECT')"), true);
  assert.equal(await scalar("SELECT has_table_privilege('service_role','vault.decrypted_secrets','SELECT')"), true);
  assert.deepEqual((await db.query('SELECT schedule, command, active FROM cron.job')).rows, [
    { schedule: '* * * * *', command: 'SELECT push_security.enqueue_notification_dispatcher()', active: false },
  ]);
  assert.equal(await scalar('SELECT push_security.enqueue_notification_dispatcher()'), null);
  assert.equal(await scalar('SELECT count(*)::int FROM net.http_request_queue'), 0);
  for (const role of ['anon','authenticated','service_role']) {
    await db.exec('RESET ROLE');
    assert.equal(await scalar(`SELECT has_function_privilege('${role}','push_security.enqueue_notification_dispatcher()','EXECUTE')`), false);
    await become(role, null, 'aal1');
    await assert.rejects(db.query('SELECT push_security.enqueue_notification_dispatcher()'), { code: '42501' });
  }
  await db.exec('RESET ROLE; UPDATE push_security.notification_dispatcher_control SET enabled=true');
  await assert.rejects(db.query('SELECT push_security.enqueue_notification_dispatcher()'), /credential is unavailable/);
  const cronToken = 'c'.repeat(64);
  await db.query("INSERT INTO vault.decrypted_secrets VALUES ('tirumala_notification_cron_secret',$1)", [cronToken]);
  await db.query('SELECT push_security.enqueue_notification_dispatcher()');
  const [notice] = (await db.query('SELECT url,headers,body,timeout_ms FROM net.http_request_queue')).rows;
  assert.equal(notice.url, host + '/functions/v1/notification-dispatcher');
  assert.deepEqual(Object.keys(notice.headers).sort(), [
    'Content-Type', 'x-notification-cron-signature', 'x-notification-scheduled-at',
  ]);
  const signedAt = notice.headers['x-notification-scheduled-at'];
  assert.match(signedAt, /T\d{2}:\d{2}:00\.000Z$/);
  const expectedSignature = createHmac('sha256',cronToken)
    .update(host+'\n/functions/v1/notification-dispatcher\n'+signedAt).digest('hex');
  assert.equal(notice.headers['x-notification-cron-signature'], expectedSignature);
  assert.deepEqual(notice.body, {});
  assert.equal(notice.timeout_ms, 55_000);
  await db.exec(`ALTER ROLE authenticator SET pgrst.db_extra_search_path TO 'public, extensions, vault'`);
  await assert.rejects(db.query('SELECT push_security.enqueue_notification_dispatcher()'), /Keep scheduler schemas out of the Data API/);
  assert.equal(await scalar('SELECT count(*)::int FROM net.http_request_queue'), 1);
  await db.exec('ALTER ROLE authenticator RESET pgrst.db_extra_search_path');
  console.log('PASS disabled cron, managed grants, schema isolation, and scoped HMAC request');
  await apply(staging, 'notification_queue_health.sql');
  await db.query(`UPDATE push_security.event_reminders SET next_attempt_at=now()-interval '1 second',
    remind_at=now()-interval '1 minute',starts_at=now()+interval '16 minutes',status='pending' WHERE id=$1`,[revised.id]);
  for (const role of ['anon','authenticated']) {
    await become(role,null,'aal1');
    await assert.rejects(db.query('SELECT public.notification_queue_health()'), {code:'42501'});
  }
  await become('service_role',null,'aal1');
  const health=await scalar('SELECT public.notification_queue_health()');
  assert.ok(health.activeSubscribers>0);
  assert.equal(health.personal.due,1);
  assert.equal(health.personal.cutoffWarning,true);
  assert.equal(health.personal.legacyHeld,1);
  assert.equal(health.srivari.fullAudienceTicks,1);
  assert.ok(health.administrator.pendingJobs>=0 && health.administrator.estimatedTicks>=0);
  await db.exec('RESET ROLE');
  console.log('PASS revised reminders preserve legacy schedules and enforce canonical timing, cutoff, retargeting and cancellation');
} finally {
  await db.close();
}
