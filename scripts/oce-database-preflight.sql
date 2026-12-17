-- Read-only metadata preflight for the user-selected Supabase project.
-- Verify the connection's project ref is wyluvmynagzrdhnlgtzd before running.
-- Does not create roles/schemas, read application rows, or expose credentials.
-- This is an inventory, not proof that upstream OCE migrations will succeed.
BEGIN TRANSACTION READ ONLY;
SELECT current_database() AS database_name,
       current_user AS connected_role,
       current_setting('server_version') AS postgres_version,
       has_database_privilege(current_user, current_database(), 'CREATE')
         AS connected_role_can_create_schema;

SELECT nspname AS schema_name, pg_get_userbyid(nspowner) AS schema_owner
FROM pg_namespace
WHERE nspname IN ('occ', 'drizzle')
ORDER BY nspname;

SELECT rolname, rolcanlogin, rolsuper, rolcreatedb, rolcreaterole, rolbypassrls
FROM pg_roles
WHERE rolname IN ('occ_app', 'occ_migrator')
ORDER BY rolname;

SELECT table_schema, table_name
FROM information_schema.tables
WHERE table_schema = 'public'
  AND table_name IN ('users', 'accounts', 'tasks', 'holds', 'settings', 'chat_messages')
ORDER BY table_name;

SELECT table_schema, table_name
FROM information_schema.tables
WHERE table_schema IN ('occ', 'drizzle')
ORDER BY table_schema, table_name;
COMMIT;
