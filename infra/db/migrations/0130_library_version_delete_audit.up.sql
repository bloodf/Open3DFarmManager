-- Successful explicit version soft deletions (#993). No file data or secrets.
-- The application can only insert; retention and physical deletion are unchanged.
CREATE TABLE farm.library_version_delete_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  farm_id uuid NOT NULL REFERENCES farm.farms(id),
  version_id uuid NOT NULL REFERENCES farm.library_versions(id),
  item_id uuid NOT NULL,
  actor_account_id text NOT NULL CHECK (char_length(actor_account_id) BETWEEN 1 AND 128),
  deleted_at bigint NOT NULL CHECK (deleted_at BETWEEN 0 AND 9007199254740991),
  FOREIGN KEY (farm_id, item_id) REFERENCES farm.library_items (farm_id, id)
);
CREATE INDEX library_version_delete_audit_farm
  ON farm.library_version_delete_audit (farm_id, deleted_at DESC);

GRANT INSERT ON farm.library_version_delete_audit TO farm_library;
