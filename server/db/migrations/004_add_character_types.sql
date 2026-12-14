-- Add character type support for players and NPCs
-- Drop the unique constraint to allow multiple characters per user (for host creating NPCs)
ALTER TABLE characters DROP CONSTRAINT IF EXISTS characters_room_id_user_id_key;

-- Add character_type column (player, npc)
ALTER TABLE characters ADD COLUMN IF NOT EXISTS character_type VARCHAR(20) NOT NULL DEFAULT 'player';

-- Allow NULL user_id for NPCs/monsters created by host
ALTER TABLE characters ALTER COLUMN user_id DROP NOT NULL;

-- Add new unique constraint: only one player character per user per room
CREATE UNIQUE INDEX IF NOT EXISTS characters_player_unique ON characters (room_id, user_id)
WHERE character_type = 'player' AND user_id IS NOT NULL;

-- Add index on character_type for filtering
CREATE INDEX IF NOT EXISTS idx_characters_type ON characters (character_type);
