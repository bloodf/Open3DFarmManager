-- Retain populated requested-intent evidence across code rollbacks.
LOCK TABLE farm.library_replay_requests IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM farm.library_replay_requests) THEN
    RAISE EXCEPTION 'Cannot roll back 0131: requested replay evidence must be retained';
  END IF;
END;
$$;
REVOKE INSERT ON farm.library_replay_requests FROM farm_library;
REVOKE SELECT (id, farm_id, agent_id, revoked_at) ON farm.printer_assignments FROM farm_library;
DROP TABLE farm.library_replay_requests;
