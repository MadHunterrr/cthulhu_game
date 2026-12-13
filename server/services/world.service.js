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

export const getWorldById = async (worldId) => {
  const result = await db.query(
    'SELECT * FROM worlds WHERE id = $1',
    [worldId]
  );

  if (result.rows.length === 0) {
    throw new Error('World not found');
  }

  return result.rows[0];
};

export const updateWorld = async (worldId, name, hostId) => {
  // Verify ownership
  const world = await getWorldById(worldId);
  if (world.host_id !== hostId) {
    throw new Error('Not authorized to update this world');
  }

  const result = await db.query(
    'UPDATE worlds SET name = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2 RETURNING *',
    [name, worldId]
  );

  logger.info('World updated:', { worldId, name });
  return result.rows[0];
};

export const deleteWorld = async (worldId, hostId) => {
  // Verify ownership
  const world = await getWorldById(worldId);
  if (world.host_id !== hostId) {
    throw new Error('Not authorized to delete this world');
  }

  // Its rooms go with it (ON DELETE CASCADE), and so do their images
  const rooms = await db.query('SELECT id FROM rooms WHERE world_id = $1', [worldId]);
  await db.query('DELETE FROM worlds WHERE id = $1', [worldId]);
  await Promise.all(rooms.rows.map((room) => removeRoomImagesSafe(room.id)));

  logger.info('World deleted:', { worldId });
};

export const getWorldRooms = async (worldId, userId) => {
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
