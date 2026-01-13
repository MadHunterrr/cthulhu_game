import express from 'express';
import * as worldService from '../services/world.service.js';
import { authenticateToken } from '../middleware/auth.middleware.js';
import { logger } from '../utils/logger.js';
import { HTTP_STATUS } from '../utils/constants.js';

const router = express.Router();

// All world routes require authentication
router.use(authenticateToken);

// Create world
router.post('/', async (req, res) => {
  try {
    const { name } = req.body;

    if (!name || !name.trim()) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({
        error: 'World name is required'
      });
    }

    const world = await worldService.createWorld(name.trim(), req.user.id);

    res.status(HTTP_STATUS.CREATED).json({
      message: 'World created successfully',
      world
    });
  } catch (error) {
    logger.error('Create world error:', error);
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
      error: 'Failed to create world'
    });
  }
});

// Get user's worlds
router.get('/', async (req, res) => {
  try {
    const worlds = await worldService.getWorldsByHost(req.user.id);

    res.json({ worlds });
  } catch (error) {
    logger.error('Get worlds error:', error);
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
      error: 'Failed to get worlds'
    });
  }
});

// Get specific world
router.get('/:worldId', async (req, res) => {
  try {
    const { worldId } = req.params;
    const world = await worldService.getWorldById(worldId);

    // Check if user is the host
    if (world.host_id !== req.user.id) {
      return res.status(HTTP_STATUS.FORBIDDEN).json({
        error: 'Access denied'
      });
    }

    res.json({ world });
  } catch (error) {
    logger.error('Get world error:', error);
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
      error: 'Failed to get world'
    });
  }
});

// Update world
router.put('/:worldId', async (req, res) => {
  try {
    const { worldId } = req.params;
    const { name } = req.body;

    if (!name || !name.trim()) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({
        error: 'World name is required'
      });
    }

    const world = await worldService.updateWorld(worldId, name.trim(), req.user.id);

    res.json({
      message: 'World updated successfully',
      world
    });
  } catch (error) {
    logger.error('Update world error:', error);
    const status = error.message === 'Not authorized to update this world' 
      ? HTTP_STATUS.FORBIDDEN 
      : HTTP_STATUS.INTERNAL_SERVER_ERROR;
    res.status(status).json({
      error: error.message || 'Failed to update world'
    });
  }
});

// Delete world
router.delete('/:worldId', async (req, res) => {
  try {
    const { worldId } = req.params;

    await worldService.deleteWorld(worldId, req.user.id);

    res.json({
      message: 'World deleted successfully'
    });
  } catch (error) {
    logger.error('Delete world error:', error);
    const status = error.message === 'Not authorized to delete this world' 
      ? HTTP_STATUS.FORBIDDEN 
      : HTTP_STATUS.INTERNAL_SERVER_ERROR;
    res.status(status).json({
      error: error.message || 'Failed to delete world'
    });
  }
});

// Get rooms in world
router.get('/:worldId/rooms', async (req, res) => {
  try {
    const { worldId } = req.params;

    // Verify world belongs to user
    const world = await worldService.getWorldById(worldId);
    if (world.host_id !== req.user.id) {
      return res.status(HTTP_STATUS.FORBIDDEN).json({
        error: 'Access denied'
      });
    }

    const rooms = await worldService.getWorldRooms(worldId, req.user.id);

    res.json({ rooms });
  } catch (error) {
    logger.error('Get world rooms error:', error);
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
      error: 'Failed to get world rooms'
    });
  }
});

export default router;
