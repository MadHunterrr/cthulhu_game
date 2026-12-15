-- The character a roll was made for (a check from a sheet), so that it can be pushed, have Luck
-- spent on it or its loss applied later
ALTER TABLE dice_rolls ADD COLUMN IF NOT EXISTS character_id INTEGER REFERENCES characters(id) ON DELETE SET NULL;

-- The order of a fight (NULL: no fight): { round, turn, order: [{ id, characterId, name, dex, readied }] }
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS combat JSONB;

-- What the Keeper hands the players: a picture and/or a text, for everyone or for some characters
CREATE TABLE IF NOT EXISTS handouts (
  id SERIAL PRIMARY KEY,
  room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  title VARCHAR(200) NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  image VARCHAR(300) NOT NULL DEFAULT '',
  -- Who sees it: everyone in the room, or the players of these characters (neither: only the
  -- Keeper, as a draft)
  everyone BOOLEAN NOT NULL DEFAULT FALSE,
  recipients INTEGER[] NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_handouts_room_id ON handouts (room_id);

-- The room's chat. A whisper goes to one participant: an account (to_user_id) or a guest's
-- character (to_character_id)
CREATE TABLE IF NOT EXISTS chat_messages (
  id SERIAL PRIMARY KEY,
  room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  character_id INTEGER REFERENCES characters(id) ON DELETE SET NULL,
  username VARCHAR(50) NOT NULL,
  body TEXT NOT NULL,
  to_user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  to_character_id INTEGER REFERENCES characters(id) ON DELETE CASCADE,
  to_name VARCHAR(50),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_chat_messages_room_latest ON chat_messages (room_id, id DESC);

-- One-time links to set a new password (see scripts/password-reset-link.js); only a hash of the
-- link's secret is kept
CREATE TABLE IF NOT EXISTS password_resets (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash CHAR(64) NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_password_resets_user_id ON password_resets (user_id);
