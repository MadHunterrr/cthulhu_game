-- An update that sets updated_at itself keeps that time. Saves of a room's config set it to
-- the moment they took the row's lock, so that the later of two saves has the later time
-- (players keep the newest scenes); the trigger used to replace it with the time the
-- transaction began, which can be earlier for the save that waited.
CREATE OR REPLACE FUNCTION update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.updated_at IS NOT DISTINCT FROM OLD.updated_at THEN
    NEW.updated_at = CURRENT_TIMESTAMP;
  END IF;
  RETURN NEW;
END;
$$ language 'plpgsql';
