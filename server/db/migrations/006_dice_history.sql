-- Dice history that players see on entering a room: guests' rolls are kept too (they have no
-- user), with the name shown when the roll was made
ALTER TABLE dice_rolls ALTER COLUMN user_id DROP NOT NULL;
ALTER TABLE dice_rolls ADD COLUMN IF NOT EXISTS username VARCHAR(50);

-- A room's latest rolls
CREATE INDEX IF NOT EXISTS idx_dice_rolls_room_latest ON dice_rolls (room_id, id DESC);
