-- Opaque client references on integration library versions (#994).
-- An app may attach one reference to a version of a farm it uploads to. The
-- reference is private to that app: it is kept apart from version metadata and
-- content identity, never changes deduplication, and grants nothing. The first
-- reference of an app for a version wins; later uploads never replace it.
--
-- Reapplying after a rollback keeps the retained table and its rows: the down
-- migration removes only the grants and the capture change below.
CREATE TABLE IF NOT EXISTS farm.library_version_client_references (
  farm_id uuid NOT NULL REFERENCES farm.farms(id),
  app_id uuid NOT NULL REFERENCES farm.integration_apps(id),
  -- Deferred: a new version's reference is inserted before the version row,
  -- in the same transaction, so that row's AFTER INSERT capture can read it.
  version_id uuid NOT NULL REFERENCES farm.library_versions(id)
    DEFERRABLE INITIALLY DEFERRED,
  -- Any text, the empty string included; at most 2048 UTF-8 bytes (a storage
  -- bound, not a plan limit). PostgreSQL text never holds NUL.
  client_reference text NOT NULL CHECK (octet_length(client_reference) <= 2048),
  PRIMARY KEY (farm_id, app_id, version_id)
);

-- The integration upload role only: no PUBLIC, session or other product role.
REVOKE ALL ON farm.library_version_client_references FROM PUBLIC;
GRANT SELECT, INSERT ON farm.library_version_client_references TO farm_integration_jobs;

-- library.version.created capture of 0133, unchanged except for one optional
-- field: each subscription's event carries `clientReference` only when that
-- subscription's own app attached one to this version in this farm. Another
-- app's reference is never added. Same trigger, trust boundary, eligibility,
-- event id, five original data fields and outbox semantics.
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
    ) || COALESCE((
      SELECT jsonb_build_object('clientReference', r.client_reference)
      FROM farm.library_version_client_references r
      WHERE r.farm_id = NEW.farm_id AND r.version_id = NEW.id AND r.app_id = w.app_id
    ), '{}'::jsonb)
  )
  FROM farm.integration_webhooks w
  WHERE 'library.version.created' = ANY(w.events)
    AND farm.integration_webhook_allowed(w.app_id, NEW.farm_id, NULL);
  RETURN NULL;
END
$$;

REVOKE ALL ON FUNCTION farm.integration_library_version_capture() FROM PUBLIC;
