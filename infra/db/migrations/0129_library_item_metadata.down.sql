-- A code rollback can retain this additive schema. Refuse a schema rollback
-- that would discard item notes, metadata revisions, or audit evidence.
LOCK TABLE farm.library_items, farm.library_item_metadata_audit IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM farm.library_items WHERE notes <> '' OR metadata_revision <> 0)
     OR EXISTS (SELECT 1 FROM farm.library_item_metadata_audit)
  THEN
    RAISE EXCEPTION 'Cannot roll back 0129: populated item metadata or audit evidence must be retained';
  END IF;
END;
$$;
REVOKE INSERT ON farm.library_item_metadata_audit FROM farm_library;
REVOKE UPDATE (notes, metadata_revision) ON farm.library_items FROM farm_library;
DROP TABLE farm.library_item_metadata_audit;
ALTER TABLE farm.library_items DROP COLUMN notes, DROP COLUMN metadata_revision;
