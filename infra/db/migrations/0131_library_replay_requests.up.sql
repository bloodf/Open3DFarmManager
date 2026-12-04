-- Requested intent only. Never a command capability or proof of delivery.
CREATE TABLE farm.library_replay_requests (
  id uuid PRIMARY KEY,
  farm_id uuid NOT NULL REFERENCES farm.farms(id),
  version_id uuid NOT NULL REFERENCES farm.library_versions(id),
  item_id uuid NOT NULL,
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  printer_assignment_id uuid NOT NULL REFERENCES farm.printer_assignments(id),
  plate integer NOT NULL CHECK (plate BETWEEN 1 AND 1000),
  actor_account_id text NOT NULL CHECK (char_length(actor_account_id) BETWEEN 1 AND 128),
  requested_at bigint NOT NULL CHECK (requested_at BETWEEN 0 AND 9007199254740991),
  FOREIGN KEY (farm_id, item_id) REFERENCES farm.library_items (farm_id, id)
);
CREATE INDEX library_replay_requests_farm
  ON farm.library_replay_requests (farm_id, requested_at DESC);

GRANT INSERT ON farm.library_replay_requests TO farm_library;
-- Identity lookup only; no command or assignment write authority.
GRANT SELECT (id, farm_id, agent_id, revoked_at) ON farm.printer_assignments TO farm_library;
