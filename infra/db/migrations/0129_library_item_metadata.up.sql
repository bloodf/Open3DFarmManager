-- Mutable item metadata (#993). Version notes remain upload snapshots.
ALTER TABLE farm.library_items
  ADD COLUMN notes text NOT NULL DEFAULT '' CHECK (char_length(notes) <= 2000),
  ADD COLUMN metadata_revision bigint NOT NULL DEFAULT 0
    CHECK (metadata_revision BETWEEN 0 AND 9007199254740991);

-- Seed from the latest non-deleted version without changing versions or bytes.
UPDATE farm.library_items AS item
SET notes = latest.notes
FROM (
  SELECT DISTINCT ON (farm_id, item_id) farm_id, item_id, notes
  FROM farm.library_versions
  WHERE deleted_at IS NULL
  ORDER BY farm_id, item_id, version_number DESC
) AS latest
WHERE item.farm_id = latest.farm_id AND item.id = latest.item_id;

-- Append-only metadata receipts. The application can insert, but cannot read,
-- update, delete, or truncate this table. No credentials or file data are stored.
CREATE TABLE farm.library_item_metadata_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  farm_id uuid NOT NULL REFERENCES farm.farms(id),
  item_id uuid NOT NULL,
  actor_account_id text NOT NULL CHECK (char_length(actor_account_id) BETWEEN 1 AND 128),
  prior_revision bigint NOT NULL CHECK (prior_revision BETWEEN 0 AND 9007199254740990),
  new_revision bigint NOT NULL CHECK (new_revision = prior_revision + 1),
  applied_fields text[] NOT NULL CHECK (
    cardinality(applied_fields) BETWEEN 1 AND 3
    AND applied_fields <@ ARRAY['title', 'tags', 'notes']::text[]
    AND array_position(applied_fields, NULL) IS NULL
  ),
  occurred_at bigint NOT NULL CHECK (occurred_at BETWEEN 0 AND 9007199254740991),
  FOREIGN KEY (farm_id, item_id) REFERENCES farm.library_items (farm_id, id)
);
CREATE INDEX library_item_metadata_audit_farm
  ON farm.library_item_metadata_audit (farm_id, occurred_at DESC);

GRANT UPDATE (notes, metadata_revision) ON farm.library_items TO farm_library;
GRANT INSERT ON farm.library_item_metadata_audit TO farm_library;
