import db from '../db/index.js';
import { logger } from '../utils/logger.js';
import { removeRoomImagesSafe } from './image.service.js';

export const createWorld = async (name, hostId) => {
  if (!name || !hostId) {
    throw new Error('World name and host ID are required');
  }

  const result = await db.query(
    'INSERT INTO worlds (name, host_id) VALUES ($1, $2) RETURNING *',
    [name, hostId]
  );

  logger.info('World created:', { worldId: result.rows[0].id, name, hostId });
  return result.rows[0];
};

export const getWorldsByHost = async (hostId) => {
  const result = await db.query(
    'SELECT * FROM worlds WHERE host_id = $1 ORDER BY created_at DESC',
    [hostId]
  );

  return result.rows;
};

// The world with this id (an integer), or null when there is none
export const getWorldById = async (worldId) => {
  const result = await db.query(
    'SELECT * FROM worlds WHERE id = $1',
    [worldId]
  );

  return result.rows[0] || null;
};

// Renames the host's world; null when the host has no such world
export const updateWorld = async (worldId, name, hostId) => {
  const result = await db.query(
    'UPDATE worlds SET name = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2 AND host_id = $3 RETURNING *',
    [name, worldId, hostId]
  );

  logger.info('World updated:', { worldId, name });
  return result.rows[0] || null;
};

// Deletes the host's world (only theirs)
// Returns the ids of the rooms deleted with the world
export const deleteWorld = async (worldId, hostId) => {
  // Its rooms go with it (ON DELETE CASCADE), and so do their images
  const rooms = await db.query(
    'SELECT r.id FROM rooms r JOIN worlds w ON w.id = r.world_id WHERE w.id = $1 AND w.host_id = $2',
    [worldId, hostId]
  );
  await db.query('DELETE FROM worlds WHERE id = $1 AND host_id = $2', [worldId, hostId]);
  await Promise.all(rooms.rows.map((room) => removeRoomImagesSafe(room.id)));

  logger.info('World deleted:', { worldId });
  return rooms.rows.map((room) => room.id);
};

export const getWorldRooms = async (worldId) => {
  const result = await db.query(
    `SELECT r.*, 
      (SELECT COUNT(*) FROM room_participants WHERE room_id = r.id) as participant_count
     FROM rooms r
     WHERE r.world_id = $1
     ORDER BY r.created_at DESC`,
    [worldId]
  );

  return result.rows;
};
