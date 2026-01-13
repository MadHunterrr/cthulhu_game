-- Create worlds table
CREATE TABLE IF NOT EXISTS worlds (
  id SERIAL PRIMARY KEY,
  name VARCHAR(255) NOT NULL,
  host_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Add world_id to rooms table
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS world_id INTEGER REFERENCES worlds(id) ON DELETE CASCADE;

-- Add world_id to characters table
ALTER TABLE characters ADD COLUMN IF NOT EXISTS world_id INTEGER REFERENCES worlds(id) ON DELETE SET NULL;

-- Create indexes
CREATE INDEX IF NOT EXISTS idx_worlds_host_id ON worlds(host_id);
CREATE INDEX IF NOT EXISTS idx_rooms_world_id ON rooms(world_id);
CREATE INDEX IF NOT EXISTS idx_characters_world_id ON characters(world_id);
