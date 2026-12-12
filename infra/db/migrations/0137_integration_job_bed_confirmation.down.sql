-- Confirmation evidence and its enforcement must survive code rollback.
-- Older code may read legacy jobs but cannot safely insert or release them.
-- Use a separately reviewed forward migration for any future schema change.
DO $$
BEGIN
  RAISE EXCEPTION 'Cannot roll back 0137: job bed confirmation evidence and guard must be retained';
END;
$$;
