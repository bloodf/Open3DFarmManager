import type { Sql } from 'postgres'
/**
 * Rejects effective privileges outside migration 0052: no elevated role
 * attributes, no extra memberships, and writes only where the setting needs them.
 * Column-level grants are checked through pg_attribute, because
 * has_table_privilege does not see them.
 */
export async function validateSpoolmanSettingsRole(sql: Sql): Promise<void> {
  const rows = await sql<{ allowed: boolean }[]>`
    SELECT
      pg_has_role(current_user,'farm_spoolman_settings','USAGE')
      AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND rolcanlogin)
      AND NOT EXISTS (
        SELECT 1 FROM pg_roles r WHERE pg_has_role(current_user,r.oid,'MEMBER')
        AND (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls
          OR r.rolname NOT IN (current_user,'farm_spoolman_settings')
          OR (r.rolname='farm_spoolman_settings' AND r.rolcanlogin)))
      AND NOT EXISTS (
        SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE left(n.nspname,3)<>'pg_' AND n.nspname<>'information_schema' AND c.relkind IN ('r','p','v','m','f')
        AND (pg_has_role(current_user,c.relowner,'MEMBER')
          OR (has_table_privilege(current_user,c.oid,'INSERT') AND NOT (n.nspname='farm' AND c.relname='spoolman_connector_settings'))
          OR (has_table_privilege(current_user,c.oid,'UPDATE') AND NOT (n.nspname='farm' AND c.relname='spoolman_connector_settings'))
          OR has_table_privilege(current_user,c.oid,'DELETE,TRUNCATE,REFERENCES,TRIGGER')))
      AND NOT EXISTS (
        SELECT 1 FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE left(n.nspname,3)<>'pg_' AND n.nspname<>'information_schema' AND a.attnum>0 AND NOT a.attisdropped AND c.relkind IN ('r','p','v','m','f')
        AND ((has_column_privilege(current_user,c.oid,a.attnum,'INSERT') AND NOT (n.nspname='farm' AND c.relname='spoolman_connector_settings'))
          OR has_column_privilege(current_user,c.oid,a.attnum,'REFERENCES')
          OR (has_column_privilege(current_user,c.oid,a.attnum,'UPDATE') AND NOT (n.nspname='farm' AND (c.relname='spoolman_connector_settings' OR (c.relname='session_accounts' AND a.attname IN ('id')) OR (c.relname='account_sessions' AND a.attname IN ('last_seen_at','revoked_at')) OR (c.relname='memberships' AND a.attname IN ('farm_id')) OR (c.relname='connector_enrollments' AND a.attname IN ('agent_id')))))))
      AND has_table_privilege(current_user,'farm.spoolman_connector_settings','SELECT')
      AND has_table_privilege(current_user,'farm.spoolman_connector_settings','INSERT')
      AND has_table_privilege(current_user,'farm.memberships','SELECT')
      AND has_table_privilege(current_user,'farm.connector_enrollments','SELECT') AS allowed`
  if (rows[0]?.allowed !== true)
    throw new Error('Invalid Spoolman settings database role')
}
