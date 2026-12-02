-- Restores the 0133 capture and removes only the grants 0135 added. The
-- references table and every stored reference are kept as user data, along
-- with queued and delivered outbox rows; reapplying 0135 reuses them.
CREATE OR REPLACE FUNCTION farm.integration_library_version_capture()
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

REVOKE ALL ON FUNCTION farm.integration_library_version_capture() FROM PUBLIC;
REVOKE SELECT, INSERT ON farm.library_version_client_references FROM farm_integration_jobs;
