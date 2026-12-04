-- Integration item metadata (#994). The integration role may change only the
-- mutable item metadata columns; the row lock of the compare-and-set update
-- needs this column privilege. Versions, blobs and other item columns stay
-- read/insert only. Audit rows use the existing integration_audit INSERT grant.
GRANT UPDATE (title, tags, notes, metadata_revision) ON farm.library_items TO farm_integration_jobs;
