-- Removes only the capture 0133 added. Queued and delivered outbox rows, other
-- triggers and every grant are kept.
DROP TRIGGER IF EXISTS integration_library_version_created ON farm.library_versions;
DROP FUNCTION IF EXISTS farm.integration_library_version_capture();
