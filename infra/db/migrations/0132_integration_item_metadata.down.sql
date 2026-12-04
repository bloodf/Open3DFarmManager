-- Removes only the privilege 0132 added. No data is changed.
REVOKE UPDATE (title, tags, notes, metadata_revision) ON farm.library_items FROM farm_integration_jobs;
