-- Recognize original library replay action envelopes as well as legacy jobs.
-- Replace only the predicate: existing ownership, ACLs and callers are retained.
CREATE OR REPLACE FUNCTION farm.library_job_unresolved(
  p_job uuid, p_app uuid, p_farm uuid, p_assignment uuid, p_status text
) RETURNS boolean LANGUAGE sql STABLE
SET search_path = pg_catalog, farm, pg_temp AS $$
  WITH original_envelopes AS (
    SELECT e.status, e.result_detail
    FROM farm.integration_envelopes e
    WHERE e.resource_id = p_job AND e.app_id = p_app AND e.farm_id = p_farm
      AND e.printer_assignment_id = p_assignment
      AND (e.kind = 'job' OR (e.kind = 'action' AND e.required_scope = 'jobs:write'
          AND EXISTS (
            SELECT 1 FROM farm.integration_jobs j
            JOIN farm.library_versions v ON v.id = j.library_version_id
              AND v.farm_id = j.farm_id AND v.sha256 = j.sha256
            WHERE j.id = p_job AND j.app_id = p_app AND j.farm_id = p_farm
              AND j.printer_assignment_id = p_assignment
              AND e.grant_id = j.grant_id
              -- Non-JSON legacy/unknown wire cannot release a version.
              AND CASE WHEN pg_input_is_valid(e.wire, 'jsonb') THEN e.wire::jsonb ELSE '{}'::jsonb END
                @> jsonb_build_object('v', 1, 't', 'api-envelope.command', 'envelope',
                  jsonb_build_object('v', 1, 'purpose', 'api-envelope',
                    'issuer', 'open3dfarm:api-envelope-issuer', 'kind', 'action',
                    'cmd_id', e.cmd_id, 'resource_id', j.id, 'app_id', j.app_id,
                    'farm_id', j.farm_id, 'assignment_id', j.printer_assignment_id,
                    'grant_id', e.grant_id, 'agent_id', e.agent_id,
                    'action', jsonb_build_object('action', 'start_library_print', 'args',
                      jsonb_build_object('sha256', j.sha256)
                      || CASE WHEN j.plate IS NULL THEN '{}'::jsonb
                         ELSE jsonb_build_object('plate', j.plate) END
                      || CASE WHEN v.metadata->>'resinProfile' IS NULL THEN '{}'::jsonb
                         ELSE jsonb_build_object('versionId', v.id, 'filename', j.display_name,
                           'profile', v.metadata->>'resinProfile', 'plate', 1) END)))
              AND CASE WHEN pg_input_is_valid(e.wire, 'jsonb') THEN e.wire::jsonb ELSE '{}'::jsonb END
                #> '{envelope,action}' = jsonb_build_object('action', 'start_library_print', 'args',
                  jsonb_build_object('sha256', j.sha256)
                  || CASE WHEN j.plate IS NULL THEN '{}'::jsonb
                     ELSE jsonb_build_object('plate', j.plate) END
                  || CASE WHEN v.metadata->>'resinProfile' IS NULL THEN '{}'::jsonb
                     ELSE jsonb_build_object('versionId', v.id, 'filename', j.display_name,
                       'profile', v.metadata->>'resinProfile', 'plate', 1) END)
              AND NOT (CASE WHEN pg_input_is_valid(e.wire, 'jsonb')
                THEN e.wire::jsonb ELSE '{}'::jsonb END #> '{envelope}' ? 'job')
          )))
  )
  SELECT CASE
    WHEN p_status IN ('rejected', 'expired') THEN false
    WHEN p_status = 'submitted' THEN
      NOT EXISTS (SELECT 1 FROM original_envelopes)
      OR EXISTS (
        SELECT 1 FROM original_envelopes e
        WHERE NOT (
          e.status IN ('completed', 'cancelled', 'refused', 'rejected', 'expired')
          OR (e.status = 'failed' AND e.result_detail IS DISTINCT FROM 'outcome-unknown')))
    ELSE true
  END
$$;
