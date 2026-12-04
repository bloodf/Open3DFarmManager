-- Restore the shipped predicate without changing rows, grants or guards.
CREATE OR REPLACE FUNCTION farm.library_job_unresolved(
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

