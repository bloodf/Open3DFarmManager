-- Removes only what 0134 added: its guards, functions, indexes and grants.
-- Versions, jobs, envelopes, audit rows and earlier triggers are kept.
REVOKE UPDATE (deleted_at) ON farm.library_versions FROM farm_integration_jobs;
DROP TRIGGER IF EXISTS integration_job_library_ref_guard ON farm.integration_jobs;
DROP TRIGGER IF EXISTS library_version_use_guard ON farm.library_versions;
DROP FUNCTION IF EXISTS farm.integration_job_library_ref_guard();
DROP FUNCTION IF EXISTS farm.library_version_use_guard();
DROP FUNCTION IF EXISTS farm.library_sha256_in_use(uuid, text);
DROP FUNCTION IF EXISTS farm.library_version_in_use(uuid, uuid, text);
DROP FUNCTION IF EXISTS farm.library_job_unresolved(uuid, uuid, uuid, uuid, text);
DROP INDEX IF EXISTS farm.integration_jobs_library_file;
DROP INDEX IF EXISTS farm.integration_jobs_library_version;
