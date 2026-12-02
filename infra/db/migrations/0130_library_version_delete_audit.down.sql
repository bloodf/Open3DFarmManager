-- A code rollback can retain this additive table. Never discard audit evidence.
LOCK TABLE farm.library_version_delete_audit IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM farm.library_version_delete_audit) THEN
    RAISE EXCEPTION 'Cannot roll back 0130: version deletion audit evidence must be retained';
  END IF;
END;
$$;
REVOKE INSERT ON farm.library_version_delete_audit FROM farm_library;
DROP TABLE farm.library_version_delete_audit;
