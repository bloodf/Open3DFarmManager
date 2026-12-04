-- library.version.created webhook capture (#994). The OpenAPI contract and the
-- subscription whitelist already advertise this event; until now nothing wrote
-- it to the durable outbox. A version row inserted by the integration library
-- upload queues one event per eligible subscription in the same transaction,
-- so a rolled-back upload leaves no outbox row and a deduplicated upload that
-- inserts no version emits nothing. Delivery, retry and signing are unchanged.
--
-- Only the integration upload path qualifies: the row carries the
-- 'integration' uploader marker AND the inserting role holds (inherited)
-- membership of farm_integration_jobs. The WHEN clause runs as the inserting
-- role, before the SECURITY DEFINER function, so pg_has_role sees that caller
-- and not the function owner; the marker alone never suffices. Session uploads
-- (farm_library, account uploader) and sandbox seed rows ('sandbox') emit none.
CREATE FUNCTION farm.integration_library_version_capture()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, farm, pg_temp AS $$
DECLARE
  event_uuid uuid;
BEGIN
  -- One event id per inserted version, shared by every eligible subscription.
  event_uuid := gen_random_uuid();
  -- Farm-wide events: printer NULL denies printer-only grants. The existing
  -- check also refuses revoked apps, disabled grants, grants without
  -- events:subscribe, other farms and a sandbox app on a production farm.
  INSERT INTO farm.integration_webhook_outbox (subscription_id, event_id, farm_id, printer_id, body)
  SELECT w.id, event_uuid, NEW.farm_id, NULL, jsonb_build_object(
    'id', event_uuid, 'type', 'library.version.created',
    'occurredAt', floor(extract(epoch FROM clock_timestamp()) * 1000),
    'data', jsonb_build_object(
      'farmId', NEW.farm_id, 'itemId', NEW.item_id, 'versionId', NEW.id,
      'storageMode', NEW.storage_location, 'sha256', NEW.sha256
    )
  )
  FROM farm.integration_webhooks w
  WHERE 'library.version.created' = ANY(w.events)
    AND farm.integration_webhook_allowed(w.app_id, NEW.farm_id, NULL);
  RETURN NULL;
END
$$;

CREATE TRIGGER integration_library_version_created AFTER INSERT ON farm.library_versions
  FOR EACH ROW
  WHEN (NEW.uploaded_by = 'integration' AND NEW.deleted_at IS NULL
    AND pg_catalog.pg_has_role(current_user, 'farm_integration_jobs', 'USAGE'))
  EXECUTE FUNCTION farm.integration_library_version_capture();

REVOKE ALL ON FUNCTION farm.integration_library_version_capture() FROM PUBLIC;
