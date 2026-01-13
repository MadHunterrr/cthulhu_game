-- Add unique key column to rooms table for anonymous access

ALTER TABLE rooms ADD COLUMN IF NOT EXISTS unique_key VARCHAR(12) UNIQUE;

-- Generate unique keys for existing rooms
UPDATE rooms SET unique_key = UPPER(SUBSTRING(MD5(RANDOM()::TEXT) FROM 1 FOR 8)) WHERE unique_key IS NULL;

-- Make unique_key NOT NULL after populating
ALTER TABLE rooms ALTER COLUMN unique_key SET NOT NULL;

-- Add index for faster lookups
CREATE INDEX IF NOT EXISTS idx_rooms_unique_key ON rooms(unique_key);
