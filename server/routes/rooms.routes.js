import express from 'express';
import * as roomService from '../services/room.service.js';
import { authenticateToken, optionalAuth } from '../middleware/auth.middleware.js';
import { HTTP_STATUS } from '../utils/constants.js';
import { logger } from '../utils/logger.js';
import { getIO } from '../socket/index.js';

const router = express.Router();

// Public route: Get room info by unique key (no auth required)
router.get('/key/:roomKey', async (req, res) => {
  try {
    const { roomKey } = req.params;

    const room = await roomService.getRoomByKey(roomKey);

    if (!room) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({
        error: 'Room not found'
      });
    }

    // Get participants
    const participants = await roomService.getRoomParticipants(room.id);

    // Return limited info for public access
    res.json({
      room: {
        id: room.id,
        name: room.name,
        unique_key: room.unique_key,
        created_at: room.created_at
      },
      participants
    });
  } catch (error) {
    logger.error('Get room by key error:', error);
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
      error: 'Failed to retrieve room'
    });
  }
});

// Get characters in room (no auth required - both authenticated and anonymous users can access)
router.get('/:roomId/characters', async (req, res) => {
  try {
    const { roomId } = req.params;

    // Allow both authenticated and anonymous users
    const characters = await roomService.getRoomCharacters(roomId);

    res.json({ characters });
  } catch (error) {
    logger.error('Get room characters error:', error);
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
      error: 'Failed to get characters'
    });
  }
});

// Get or create anonymous character (no auth required)
router.post('/:roomId/characters/anonymous', async (req, res) => {
  try {
    const { roomId } = req.params;
    const { displayName } = req.body;

    if (!displayName || !displayName.trim()) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({
        error: 'Display name is required'
      });
    }

    const character = await roomService.getOrCreateAnonymousCharacter(
      roomId,
      displayName.trim()
    );

    // Broadcast character creation to room
    try {
      const io = getIO();
      io.to(`room:${roomId}`).emit('character:created', {
        character
      });
    } catch (error) {
      logger.error('Failed to broadcast character creation:', error);
    }

    res.json({
      character
    });
  } catch (error) {
    logger.error('Get or create anonymous character error:', error);
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
      error: 'Failed to get character'
    });
  }
});

// Update anonymous character (no auth required)
router.put('/:roomId/characters/:characterId/anonymous', async (req, res) => {
  try {
    const { roomId, characterId } = req.params;
    const { characterData, displayName } = req.body;

    if (!displayName || !displayName.trim()) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({
        error: 'Display name is required'
      });
    }

    // Get character to verify ownership by display name
    const character = await roomService.getCharacterById(characterId);
    
    // Anonymous user can only edit their own character (matched by display name)
    if (character.character_data?.investigatorInfo?.name !== displayName.trim()) {
      return res.status(HTTP_STATUS.FORBIDDEN).json({
        error: 'Access denied'
      });
    }

    const updatedCharacter = await roomService.updateCharacter(characterId, characterData);

    // Broadcast character update to room
    try {
      const io = getIO();
      io.to(`room:${roomId}`).emit('character:updated', {
        character: updatedCharacter
      });
    } catch (error) {
      logger.error('Failed to broadcast character update:', error);
    }

    res.json({
      message: 'Character updated successfully',
      character: updatedCharacter
    });
  } catch (error) {
    logger.error('Update anonymous character error:', error);
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
      error: 'Failed to update character'
    });
  }
});

// All routes below require authentication
router.use(authenticateToken);

// Get or create authenticated player character
router.get('/:roomId/characters/my-character', async (req, res) => {
  try {
    const { roomId } = req.params;

    // Verify user is in room
    const isInRoom = await roomService.isUserInRoom(roomId, req.user.id);
    if (!isInRoom) {
      return res.status(HTTP_STATUS.FORBIDDEN).json({
        error: 'Access denied'
      });
    }

    const character = await roomService.getOrCreatePlayerCharacter(
      roomId,
      req.user.id,
      req.user.username
    );

    // Broadcast character creation to room if it's a new character
    try {
      const io = getIO();
      io.to(`room:${roomId}`).emit('character:created', {
        character
      });
    } catch (error) {
      logger.error('Failed to broadcast character creation:', error);
    }

    res.json({
      character
    });
  } catch (error) {
    logger.error('Get or create player character error:', error);
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
      error: 'Failed to get character'
    });
  }
});

// Create a new character (player or NPC)
router.post('/:roomId/characters', async (req, res) => {
  try {
    const { roomId } = req.params;
    const { characterData, characterType = 'player' } = req.body;

    // Get room to check if user is host (only host can create NPCs)
    const room = await roomService.getRoomById(roomId);
    
    if (characterType === 'npc' && room.host_id !== req.user.id) {
      return res.status(HTTP_STATUS.FORBIDDEN).json({
        error: 'Only the host can create NPCs'
      });
    }

    // Verify user is in room
    const isInRoom = await roomService.isUserInRoom(roomId, req.user.id);
    if (!isInRoom) {
      return res.status(HTTP_STATUS.FORBIDDEN).json({
        error: 'Access denied'
      });
    }

    const character = await roomService.createCharacter(
      roomId,
      req.user.id,
      characterData,
      characterType
    );

    // Broadcast character creation to room
    try {
      const io = getIO();
      io.to(`room:${roomId}`).emit('character:created', {
        character
      });
    } catch (error) {
      logger.error('Failed to broadcast character creation:', error);
    }

    res.json({
      message: 'Character created successfully',
      character
    });
  } catch (error) {
    logger.error('Create character error:', error);
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
      error: 'Failed to create character'
    });
  }
});

// Update authenticated player character
router.put('/:roomId/characters/:characterId', async (req, res) => {
  try {
    const { roomId, characterId } = req.params;
    const { characterData } = req.body;

    // Get room to check if user is host
    const room = await roomService.getRoomById(roomId);
    
    // Get character to verify ownership
    const character = await roomService.getCharacterById(characterId);
    
    // User can edit their own character OR if they are the host of the room
    const isHost = room.host_id === req.user.id;
    const isOwner = character.user_id === req.user.id;
    
    if (!isHost && !isOwner) {
      return res.status(HTTP_STATUS.FORBIDDEN).json({
        error: 'Access denied'
      });
    }

    const updatedCharacter = await roomService.updateCharacter(characterId, characterData);

    // Broadcast character update to room
    try {
      const io = getIO();
      io.to(`room:${roomId}`).emit('character:updated', {
        character: updatedCharacter
      });
    } catch (error) {
      logger.error('Failed to broadcast character update:', error);
    }

    res.json({
      message: 'Character updated successfully',
      character: updatedCharacter
    });
  } catch (error) {
    logger.error('Update character error:', error);
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
      error: 'Failed to update character'
    });
  }
});

// Delete character (host only)
router.delete('/:roomId/characters/:characterId', async (req, res) => {
  try {
    const { roomId, characterId } = req.params;

    // Get room to check if user is host
    const room = await roomService.getRoomById(roomId);
    
    // Only host can delete characters
    if (room.host_id !== req.user.id) {
      return res.status(HTTP_STATUS.FORBIDDEN).json({
        error: 'Only the host can delete characters'
      });
    }

    await roomService.deleteCharacter(characterId);

    // Broadcast character deletion to room
    try {
      const io = getIO();
      io.to(`room:${roomId}`).emit('character:deleted', {
        characterId
      });
    } catch (error) {
      logger.error('Failed to broadcast character deletion:', error);
    }

    res.json({
      message: 'Character deleted successfully'
    });
  } catch (error) {
    logger.error('Delete character error:', error);
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
      error: 'Failed to delete character'
    });
  }
});

// Create a new room
router.post('/', async (req, res) => {
  try {
    const { name, worldId } = req.body;

    if (!name) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({
        error: 'Room name is required'
      });
    }

    const room = await roomService.createRoom(name, req.user.id, worldId || null);

    res.status(HTTP_STATUS.CREATED).json({
      message: 'Room created successfully',
      room
    });
  } catch (error) {
    logger.error('Room creation error:', error);
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
      error: 'Failed to create room'
    });
  }
});

// Get user's rooms (where they are host)
router.get('/my-rooms', async (req, res) => {
  try {
    const rooms = await roomService.getRoomsByHost(req.user.id);

    res.json({ rooms });
  } catch (error) {
    logger.error('Get rooms error:', error);
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
      error: 'Failed to retrieve rooms'
    });
  }
});

// Get room by ID
router.get('/:roomId', async (req, res) => {
  try {
    const { roomId } = req.params;

    const room = await roomService.getRoomById(roomId);

    if (!room) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({
        error: 'Room not found'
      });
    }

    // Check if user has access to this room
    const hasAccess = await roomService.isUserInRoom(roomId, req.user.id);
    if (!hasAccess) {
      return res.status(HTTP_STATUS.FORBIDDEN).json({
        error: 'Access denied'
      });
    }

    // Get participants
    const participants = await roomService.getRoomParticipants(roomId);

    res.json({
      room,
      participants
    });
  } catch (error) {
    logger.error('Get room error:', error);
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
      error: 'Failed to retrieve room'
    });
  }
});

// Join a room
router.post('/:roomId/join', async (req, res) => {
  try {
    const { roomId } = req.params;

    const participant = await roomService.joinRoom(roomId, req.user.id);

    res.json({
      message: 'Joined room successfully',
      participant
    });
  } catch (error) {
    logger.error('Join room error:', error);

    if (error.message === 'Room not found') {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ error: error.message });
    }

    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
      error: 'Failed to join room'
    });
  }
});

// Leave a room
router.post('/:roomId/leave', async (req, res) => {
  try {
    const { roomId } = req.params;

    await roomService.leaveRoom(roomId, req.user.id);

    res.json({
      message: 'Left room successfully'
    });
  } catch (error) {
    logger.error('Leave room error:', error);
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
      error: 'Failed to leave room'
    });
  }
});

// Update room scene (host only)
router.put('/:roomId/scene', async (req, res) => {
  try {
    const { roomId } = req.params;
    const { sceneData } = req.body;

    // Verify user is host
    const isHost = await roomService.isUserHost(roomId, req.user.id);
    if (!isHost) {
      return res.status(HTTP_STATUS.FORBIDDEN).json({
        error: 'Only the host can update the scene'
      });
    }

    const room = await roomService.updateRoomScene(roomId, sceneData);

    res.json({
      message: 'Scene updated successfully',
      room
    });
  } catch (error) {
    logger.error('Update scene error:', error);

    if (error.message === 'Room not found') {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ error: error.message });
    }

    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
      error: 'Failed to update scene'
    });
  }
});

// Get room config
router.get('/:roomId/config', async (req, res) => {
  try {
    const { roomId } = req.params;

    // Verify user is in room
    const isInRoom = await roomService.isUserInRoom(roomId, req.user.id);
    if (!isInRoom) {
      return res.status(HTTP_STATUS.FORBIDDEN).json({
        error: 'Access denied'
      });
    }

    const config = await roomService.getRoomConfig(roomId);

    res.json({ config });
  } catch (error) {
    logger.error('Get room config error:', error);

    if (error.message === 'Room not found') {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ error: error.message });
    }

    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
      error: 'Failed to get room config'
    });
  }
});

// Update room config (host only)
router.put('/:roomId/config', async (req, res) => {
  try {
    const { roomId } = req.params;
    const { config } = req.body;

    // Verify user is host
    const isHost = await roomService.isUserHost(roomId, req.user.id);
    if (!isHost) {
      return res.status(HTTP_STATUS.FORBIDDEN).json({
        error: 'Only the host can update room config'
      });
    }

    const room = await roomService.updateRoomConfig(roomId, config);

    res.json({
      message: 'Config updated successfully',
      room
    });
  } catch (error) {
    logger.error('Update room config error:', error);

    if (error.message === 'Room not found') {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ error: error.message });
    }

    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
      error: 'Failed to update config'
    });
  }
});

// Delete room (host only)
router.delete('/:roomId', async (req, res) => {
  try {
    const { roomId } = req.params;

    await roomService.deleteRoom(roomId, req.user.id);

    res.json({
      message: 'Room deleted successfully'
    });
  } catch (error) {
    logger.error('Delete room error:', error);

    if (error.message === 'Only the host can delete the room') {
      return res.status(HTTP_STATUS.FORBIDDEN).json({ error: error.message });
    }

    if (error.message === 'Room not found') {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ error: error.message });
    }

    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
      error: 'Failed to delete room'
    });
  }
});

export default router;
