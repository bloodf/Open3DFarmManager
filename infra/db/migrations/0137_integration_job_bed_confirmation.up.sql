-- Unknown historical evidence stays NULL. Approval never supplies confirmation.
ALTER TABLE farm.integration_jobs ADD COLUMN bed_empty_confirmed boolean;

-- Keep the existing authority/status guards. This independent guard protects
-- new inserts, immutable evidence and the locked held-to-submitted transition.
CREATE FUNCTION farm.integration_job_bed_confirmation_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, farm, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.bed_empty_confirmed IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'BED_NOT_CONFIRMED_EMPTY';
    END IF;
  ELSE
    IF NEW.bed_empty_confirmed IS DISTINCT FROM OLD.bed_empty_confirmed THEN
      RAISE EXCEPTION 'Job bed confirmation is immutable';
    END IF;
    IF NEW.status = 'submitted' AND OLD.status = 'held'
       AND OLD.bed_empty_confirmed IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'BED_NOT_CONFIRMED_EMPTY';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER integration_job_bed_confirmation_guard
  BEFORE INSERT OR UPDATE ON farm.integration_jobs
  FOR EACH ROW EXECUTE FUNCTION farm.integration_job_bed_confirmation_guard();
REVOKE ALL ON FUNCTION farm.integration_job_bed_confirmation_guard() FROM PUBLIC;

-- Existing table-level SELECT/INSERT grants to farm_integration_jobs and
-- SELECT to farm_integration_approvals cover the new column. Approvals retain
-- UPDATE only on status/updated_at; neither runtime role can change evidence.
