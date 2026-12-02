-- Library versions referenced by an unresolved integration job (#994).
-- A version (and the stored file behind it) stays while a job that points at it
-- is held, waiting for its job envelope, in flight, or ended with an uncertain
-- outcome. Only durable job and envelope states decide it: no clock, no
-- filename, no action envelope. Expand-only: no table, column or row changes.

-- One job of a version: true unless it is known to be finished. A held job
-- stays protected until it is rejected or expired. A submitted job is released
-- only by its original job envelope (same app, farm and printer assignment)
-- reaching a known final state. Any other or future state keeps it protected.
CREATE FUNCTION farm.library_job_unresolved(
  p_job uuid, p_app uuid, p_farm uuid, p_assignment uuid, p_status text
) RETURNS boolean LANGUAGE sql STABLE
SET search_path = pg_catalog, farm, pg_temp AS $$
  SELECT CASE
    WHEN p_status IN ('rejected', 'expired') THEN false
    WHEN p_status = 'submitted' THEN
      NOT EXISTS (
        SELECT 1 FROM farm.integration_envelopes e
        WHERE e.kind = 'job' AND e.resource_id = p_job AND e.app_id = p_app
          AND e.farm_id = p_farm AND e.printer_assignment_id = p_assignment)
      OR EXISTS (
        SELECT 1 FROM farm.integration_envelopes e
        WHERE e.kind = 'job' AND e.resource_id = p_job AND e.app_id = p_app
          AND e.farm_id = p_farm AND e.printer_assignment_id = p_assignment
          AND NOT (
            e.status IN ('completed', 'cancelled', 'refused', 'rejected', 'expired')
            OR (e.status = 'failed' AND e.result_detail IS DISTINCT FROM 'outcome-unknown')))
    ELSE true
  END
$$;

-- Exactly this version of this farm and file; another farm, version or hash
-- neither protects nor releases it.
CREATE FUNCTION farm.library_version_in_use(p_version uuid, p_farm uuid, p_sha256 text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, farm, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM farm.integration_jobs j
    WHERE j.library_version_id = p_version AND j.farm_id = p_farm AND j.sha256 = p_sha256
      AND farm.library_job_unresolved(j.id, j.app_id, j.farm_id, j.printer_assignment_id, j.status))
$$;

-- A farm's stored file (every location and Connector copy of it) while any
-- matching version, deleted or not, is protected.
CREATE FUNCTION farm.library_sha256_in_use(p_farm uuid, p_sha256 text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, farm, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM farm.integration_jobs j
    JOIN farm.library_versions v
      ON v.id = j.library_version_id AND v.farm_id = j.farm_id AND v.sha256 = j.sha256
    WHERE j.farm_id = p_farm AND j.sha256 = p_sha256
      AND farm.library_job_unresolved(j.id, j.app_id, j.farm_id, j.printer_assignment_id, j.status))
$$;

CREATE INDEX integration_jobs_library_version
  ON farm.integration_jobs (library_version_id) WHERE library_version_id IS NOT NULL;
CREATE INDEX integration_jobs_library_file
  ON farm.integration_jobs (farm_id, sha256) WHERE library_version_id IS NOT NULL;

-- Live -> deleted refuses a protected version with one exact signal (SQLSTATE
-- 23514, constraint library_version_in_use) for every caller: the farm
-- library, the integration API and retention.
CREATE FUNCTION farm.library_version_use_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, farm, pg_temp AS $$
BEGIN
  IF OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL
     AND farm.library_version_in_use(OLD.id, OLD.farm_id, OLD.sha256) THEN
    RAISE EXCEPTION 'Library version is used by an unresolved print job'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'library_version_in_use';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER library_version_use_guard BEFORE UPDATE OF deleted_at ON farm.library_versions
  FOR EACH ROW WHEN (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL)
  EXECUTE FUNCTION farm.library_version_use_guard();

-- A new job that names a library version must name a live version of its own
-- farm and file. The no-op write of deleted_at takes the row lock a soft delete
-- takes and creates a new row version: a concurrent delete waits and then sees
-- the job (read committed: each guard statement reads a fresh snapshot), or
-- fails with a serialization error (repeatable read, serializable) instead of
-- deciding on a snapshot without it. A delete that commits first leaves no live
-- row here, so the job is refused. Only actually inserted rows reach this
-- AFTER INSERT trigger: an ON CONFLICT DO NOTHING replay changes nothing, and
-- jobs with an external file URL (no library_version_id) are skipped.
CREATE FUNCTION farm.integration_job_library_ref_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, farm, pg_temp AS $$
BEGIN
  UPDATE farm.library_versions v SET deleted_at = v.deleted_at
  WHERE v.id = NEW.library_version_id AND v.farm_id = NEW.farm_id
    AND v.sha256 = NEW.sha256 AND v.deleted_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Jobs may only reference a live library version of their farm and file'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'integration_job_library_version_live';
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER integration_job_library_ref_guard AFTER INSERT ON farm.integration_jobs
  FOR EACH ROW WHEN (NEW.library_version_id IS NOT NULL)
  EXECUTE FUNCTION farm.integration_job_library_ref_guard();

REVOKE ALL ON FUNCTION farm.library_job_unresolved(uuid, uuid, uuid, uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION farm.library_version_in_use(uuid, uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION farm.library_sha256_in_use(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION farm.library_version_use_guard() FROM PUBLIC;
REVOKE ALL ON FUNCTION farm.integration_job_library_ref_guard() FROM PUBLIC;
-- Retention skips protected versions and files before the guard has to refuse them.
GRANT EXECUTE ON FUNCTION farm.library_version_in_use(uuid, uuid, text) TO farm_library_retention;
GRANT EXECUTE ON FUNCTION farm.library_sha256_in_use(uuid, text) TO farm_library_retention;
-- DELETE /library/versions/{versionId}: the soft-delete mark only.
GRANT UPDATE (deleted_at) ON farm.library_versions TO farm_integration_jobs;
