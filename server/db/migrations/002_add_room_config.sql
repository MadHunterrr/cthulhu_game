-- Migration: Add config column to rooms table
-- Run this if your database already exists

-- Add config column if it doesn't exist
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns 
    WHERE table_name = 'rooms' AND column_name = 'config'
  ) THEN
    ALTER TABLE rooms ADD COLUMN config JSONB DEFAULT '{
      "background": "",
      "dices": [3, 6, 8, 10, 20, 100],
      "scenes": []
    }'::jsonb;
  END IF;
END $$;

-- Update existing rooms with default config
UPDATE rooms 
SET config = '{
  "background": "",
  "dices": [3, 6, 8, 10, 20, 100],
  "scenes": []
}'::jsonb
WHERE config IS NULL;
