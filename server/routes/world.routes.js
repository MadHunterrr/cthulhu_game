import express from 'express';
import * as worldService from '../services/world.service.js';
import * as archiveService from '../services/archive.service.js';
import { authenticateToken } from '../middleware/auth.middleware.js';
import { logger } from '../utils/logger.js';
import { HTTP_STATUS } from '../utils/constants.js';
import { closeRoomSafe } from '../socket/index.js';

const router = express.Router();

// All world routes require authentication
router.use(authenticateToken);

const MAX_WORLD_NAME_LENGTH = 100;

const sendError = (res, status, error) => res.status(status).json({ error });

// A world id from the address, or null when it cannot be one
const parseId = (value) => {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 && id <= 2147483647 ? id : null;
};

// The name sent for a world, trimmed, or the error to answer with. Lengths count characters
// (an emoji is one).
const checkWorldName = (value) => {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name) return { error: 'World name is required' };
  if ([...name].length > MAX_WORLD_NAME_LENGTH) {
    return { error: `World name must be at most ${MAX_WORLD_NAME_LENGTH} characters` };
  }
  return { name };
};

// The user's world named by :worldId goes to req.world. 404 when there is no such world (or the
// id cannot be one), 403 when it is someone else's.
const loadOwnWorld = async (req, res, next) => {
  try {
    const id = parseId(req.params.worldId);
    const world = id ? await worldService.getWorldById(id) : null;
    if (!world) {
      return sendError(res, HTTP_STATUS.NOT_FOUND, 'World not found');
    }
    if (world.host_id !== req.user.id) {
      return sendError(res, HTTP_STATUS.FORBIDDEN, 'Access denied');
    }
    req.world = world;
    next();
  } catch (error) {
    logger.error('World lookup error:', error);
    sendError(res, HTTP_STATUS.INTERNAL_SERVER_ERROR, 'Failed to get world');
  }
};

// Create world
router.post('/', async (req, res) => {
  const { name, error } = checkWorldName(req.body?.name);
  if (error) {
    return sendError(res, HTTP_STATUS.BAD_REQUEST, error);
  }

  try {
    const world = await worldService.createWorld(name, req.user.id);

    res.status(HTTP_STATUS.CREATED).json({
      message: 'World created successfully',
      world
    });
  } catch (error) {
    logger.error('Create world error:', error);
    sendError(res, HTTP_STATUS.INTERNAL_SERVER_ERROR, 'Failed to create world');
  }
});

// Get user's worlds
router.get('/', async (req, res) => {
  try {
    const worlds = await worldService.getWorldsByHost(req.user.id);

    res.json({ worlds });
  } catch (error) {
    logger.error('Get worlds error:', error);
    sendError(res, HTTP_STATUS.INTERNAL_SERVER_ERROR, 'Failed to get worlds');
  }
});

// Get specific world
router.get('/:worldId', loadOwnWorld, (req, res) => {
  res.json({ world: req.world });
});

// Update world
router.put('/:worldId', loadOwnWorld, async (req, res) => {
  const { name, error } = checkWorldName(req.body?.name);
  if (error) {
    return sendError(res, HTTP_STATUS.BAD_REQUEST, error);
  }

  try {
    const world = await worldService.updateWorld(req.world.id, name, req.user.id);

    res.json({
      message: 'World updated successfully',
      world
    });
  } catch (error) {
    logger.error('Update world error:', error);
    sendError(res, HTTP_STATUS.INTERNAL_SERVER_ERROR, 'Failed to update world');
  }
});

// Delete world (and its rooms)
router.delete('/:worldId', loadOwnWorld, async (req, res) => {
  try {
    const roomIds = await worldService.deleteWorld(req.world.id, req.user.id);
    // Players in its rooms are told and taken out
    await Promise.all(roomIds.map(closeRoomSafe));

    res.json({
      message: 'World deleted successfully'
    });
  } catch (error) {
    logger.error('Delete world error:', error);
    sendError(res, HTTP_STATUS.INTERNAL_SERVER_ERROR, 'Failed to delete world');
  }
});

// Get rooms in world
router.get('/:worldId/rooms', loadOwnWorld, async (req, res) => {
  try {
    const rooms = await worldService.getWorldRooms(req.world.id);

    res.json({ rooms });
  } catch (error) {
    logger.error('Get world rooms error:', error);
    sendError(res, HTTP_STATUS.INTERNAL_SERVER_ERROR, 'Failed to get world rooms');
  }
});

// The world as one file: its rooms' scenes, characters and handouts, pictures included (see
// services/archive.service.js)
router.get('/:worldId/export', loadOwnWorld, async (req, res) => {
  try {
    const rooms = (await worldService.getWorldRooms(req.world.id)).reverse();
    res.json(await archiveService.exportRooms(rooms, req.world));
  } catch (error) {
    logger.error('Export world error:', error);
    sendError(res, HTTP_STATUS.INTERNAL_SERVER_ERROR, 'Failed to export the world');
  }
});

// Imports a world or room archive (the request body, read here after the sign-in check, with a
// larger limit than other requests: see app.js). ?worldId=: into one of the host's worlds;
// without it, a world archive becomes a new world and a room archive a room of no world.
router.post('/import', express.json({ limit: archiveService.MAX_ARCHIVE_SIZE }), async (req, res) => {
  try {
    let worldId = null;
    if (req.query.worldId !== undefined) {
      worldId = parseId(req.query.worldId);
      const world = worldId ? await worldService.getWorldById(worldId) : null;
      if (!world || world.host_id !== req.user.id) {
        return sendError(res, HTTP_STATUS.NOT_FOUND, 'World not found');
      }
    }

    const { world, rooms } = await archiveService.importArchive(req.body, { hostId: req.user.id, worldId });
    res.status(HTTP_STATUS.CREATED).json({
      world,
      rooms: rooms.map((room) => ({ id: room.id, name: room.name, world_id: room.world_id }))
    });
  } catch (error) {
    if (error instanceof archiveService.ArchiveError) {
      return sendError(res, HTTP_STATUS.BAD_REQUEST, error.message);
    }
    logger.error('Import archive error:', error);
    sendError(res, HTTP_STATUS.INTERNAL_SERVER_ERROR, 'Failed to import the archive');
  }
});

export default router;
