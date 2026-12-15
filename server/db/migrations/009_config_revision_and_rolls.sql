-- Counts the host's saves of a room's config. A page saves on top of the revision it has, so a
-- page that missed a save from another of the host's pages cannot overwrite it unknowingly.
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS config_revision INTEGER NOT NULL DEFAULT 0;

-- What a roll was beyond its total: the dice of an expression, a check's skill, value, bonus
-- and penalty dice and level of success, a sanity loss
ALTER TABLE dice_rolls ADD COLUMN IF NOT EXISTS details JSONB;
-- The Keeper's hidden rolls: only the host sees them
ALTER TABLE dice_rolls ADD COLUMN IF NOT EXISTS hidden BOOLEAN NOT NULL DEFAULT FALSE;
-- A roll's kind: a die ("d100"), "expression" or "check", with room to spare
ALTER TABLE dice_rolls ALTER COLUMN dice_type TYPE VARCHAR(20);
