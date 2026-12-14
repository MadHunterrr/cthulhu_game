-- A token issued before one of these moments no longer counts (see services/session.service.js)
-- The account's password changed: its other sessions end
ALTER TABLE users ADD COLUMN IF NOT EXISTS tokens_valid_after TIMESTAMPTZ;
-- The room key changed: guests who came with the old key are out
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS key_changed_at TIMESTAMPTZ;
-- A guest's character taken back on another device: the old device is out
ALTER TABLE characters ADD COLUMN IF NOT EXISTS guest_since TIMESTAMPTZ;

-- Until when the host lets a guest take their character back by nickname alone
ALTER TABLE characters ADD COLUMN IF NOT EXISTS reclaim_until TIMESTAMPTZ;

-- The name the host took in the room (NULL: their account's)
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS host_display_name VARCHAR(30);

-- Never read by anything
ALTER TABLE rooms DROP COLUMN IF EXISTS scene_data;
