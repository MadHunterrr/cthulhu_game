import * as roomService from '../services/room.service.js';
import * as diceService from '../services/dice.service.js';
import { logger } from '../utils/logger.js';
import { SOCKET_EVENTS } from '../utils/constants.js';

// Track active connections per room for reconnection logic
const activeRooms = new Map(); // roomId -> Set of socketIds

export const handleJoinRoom = async (socket, io, data) => {
  try {
    const { roomId, roomKey } = data;

    let room;

    if (roomKey) {
      // Join by room key (anonymous or authenticated)
      room = await roomService.getRoomByKey(roomKey);
      if (!room) {
        socket.emit(SOCKET_EVENTS.ERROR, { message: 'Invalid room key' });
        return;
      }
    } else if (roomId) {
      // Join by room ID (authenticated users only with permission)
      if (!socket.isAuthenticated) {
        socket.emit(SOCKET_EVENTS.ERROR, { message: 'Authentication required to join by room ID' });
        return;
      }
      
      const hasAccess = await roomService.isUserInRoom(roomId, socket.userId);
      if (!hasAccess) {
        socket.emit(SOCKET_EVENTS.ERROR, { message: 'Access denied to this room' });
        return;
      }
      
      room = await roomService.getRoomById(roomId);
    } else {
      socket.emit(SOCKET_EVENTS.ERROR, { message: 'Room ID or room key is required' });
      return;
    }

    if (!room) {
      socket.emit(SOCKET_EVENTS.ERROR, { message: 'Room not found' });
      return;
    }

    // Join socket.io room
    socket.join(`room:${room.id}`);
    socket.currentRoom = room.id;

    // Track active connection
    if (!activeRooms.has(room.id)) {
      activeRooms.set(room.id, new Set());
    }
    activeRooms.get(room.id).add(socket.id);

    logger.info('User joined room via socket:', { 
      userId: socket.userId, 
      username: socket.username,
      socketId: socket.id,
      roomId: room.id,
      isAuthenticated: socket.isAuthenticated 
    });

    // Get all active sockets in this room for participant list
    const roomSockets = await io.in(`room:${room.id}`).fetchSockets();
    const activeSockets = roomSockets.map(s => ({
      sessionId: s.sessionId,
      username: s.username,
      isAuthenticated: s.isAuthenticated,
      userId: s.userId
    }));

    // Get room state and send to client
    const participants = await roomService.getRoomParticipantsWithAnonymous(room.id, activeSockets);
    const config = await roomService.getRoomConfig(room.id);

    socket.emit(SOCKET_EVENTS.ROOM_STATE, {
      room,
      participants,
      config
    });

    // Notify others in room and broadcast updated participant list
    socket.to(`room:${room.id}`).emit('user:joined', {
      userId: socket.userId || socket.sessionId,
      username: socket.username,
      isAuthenticated: socket.isAuthenticated
    });

    // Broadcast updated participants list to all in room including the new joiner
    io.to(`room:${room.id}`).emit('participants:update', { participants });
  } catch (error) {
    logger.error('Join room error:', error);
    socket.emit(SOCKET_EVENTS.ERROR, { message: 'Failed to join room' });
  }
};

export const handleLeaveRoom = async (socket, io, data) => {
  try {
    const { roomId } = data;

    if (!roomId) {
      return;
    }

    socket.leave(`room:${roomId}`);

    // Remove from active connections
    if (activeRooms.has(roomId)) {
      activeRooms.get(roomId).delete(socket.id);
      if (activeRooms.get(roomId).size === 0) {
        activeRooms.delete(roomId);
      }
    }

    logger.info('User left room via socket:', { userId: socket.userId, roomId });

    // Get updated participant list
    const roomSockets = await io.in(`room:${roomId}`).fetchSockets();
    const activeSockets = roomSockets.map(s => ({
      sessionId: s.sessionId,
      username: s.username,
      isAuthenticated: s.isAuthenticated,
      userId: s.userId
    }));
    const participants = await roomService.getRoomParticipantsWithAnonymous(roomId, activeSockets);

    // Notify others in room
    socket.to(`room:${roomId}`).emit('user:left', {
      userId: socket.userId,
      username: socket.username
    });

    // Broadcast updated participants list to remaining users
    io.to(`room:${roomId}`).emit('participants:update', { participants });

    socket.currentRoom = null;
  } catch (error) {
    logger.error('Leave room error:', error);
  }
};

export const handleRollDice = async (socket, io, data) => {
  try {
    const { roomId, diceType, count, skillValue } = data;

    if (!roomId && !socket.currentRoom) {
      socket.emit(SOCKET_EVENTS.ERROR, { message: 'Room ID is required' });
      return;
    }

    const targetRoomId = roomId || socket.currentRoom;

    // For authenticated users, verify they're in the room
    if (socket.isAuthenticated) {
      const hasAccess = await roomService.isUserInRoom(targetRoomId, socket.userId);
      if (!hasAccess) {
        socket.emit(SOCKET_EVENTS.ERROR, { message: 'You are not in this room' });
        return;
      }
    }

    // Check if user is host
    const isHost = socket.isAuthenticated && await roomService.isUserHost(targetRoomId, socket.userId);
    
    // If not host, check if dice rolling is allowed for clients
    if (!isHost) {
      const config = await roomService.getRoomConfig(targetRoomId);
      if (config && config.allowClientDiceRolls === false) {
        socket.emit(SOCKET_EVENTS.ERROR, { message: 'Only the host can roll dice' });
        return;
      }
    }

    // Extract dice sides from diceType (e.g., "d100" -> 100)
    const diceSides = parseInt(diceType.replace(/^d/, ''));
    
    if (isNaN(diceSides) || diceSides < 1) {
      socket.emit(SOCKET_EVENTS.ERROR, { message: 'Invalid dice type' });
      return;
    }

    const rollResult = diceService.rollDice(diceSides, skillValue);

    // Save to database only for authenticated users
    if (socket.isAuthenticated && socket.userId) {
      await diceService.saveDiceRoll(
        targetRoomId,
        socket.userId,
        diceType,
        rollResult.result,
        rollResult.resultType || null
      );
    }

    // Broadcast result to all in room
    io.to(`room:${targetRoomId}`).emit(SOCKET_EVENTS.ROLL_RESULT, {
      userId: socket.userId || socket.sessionId,
      username: socket.username,
      ...rollResult,
      timestamp: new Date().toISOString()
    });

    logger.info('Dice rolled:', { 
      userId: socket.userId || socket.sessionId, 
      username: socket.username,
      roomId: targetRoomId, 
      diceType, 
      result: rollResult 
    });
  } catch (error) {
    logger.error('Roll dice error:', error);
    socket.emit(SOCKET_EVENTS.ERROR, { message: 'Failed to roll dice' });
  }
};

export const handleClearDiceResults = async (socket, io, data) => {
  try {
    const { roomId } = data;

    if (!roomId && !socket.currentRoom) {
      socket.emit(SOCKET_EVENTS.ERROR, { message: 'Room ID is required' });
      return;
    }

    const targetRoomId = roomId || socket.currentRoom;

    // Verify user is host
    if (socket.isAuthenticated) {
      const isHost = await roomService.isUserHost(targetRoomId, socket.userId);
      if (!isHost) {
        socket.emit(SOCKET_EVENTS.ERROR, { message: 'Only the host can clear dice results' });
        return;
      }
    } else {
      // Anonymous users cannot clear dice results
      socket.emit(SOCKET_EVENTS.ERROR, { message: 'Authentication required' });
      return;
    }

    // Broadcast clear to all in room
    io.to(`room:${targetRoomId}`).emit(SOCKET_EVENTS.CLEAR_DICE_RESULTS);

    logger.info('Dice results cleared:', { 
      userId: socket.userId, 
      username: socket.username,
      roomId: targetRoomId
    });
  } catch (error) {
    logger.error('Error clearing dice results:', error);
    socket.emit(SOCKET_EVENTS.ERROR, { message: 'Failed to clear dice results' });
  }
};

export const handleToggleDicePermission = async (socket, io, data) => {
  try {
    const { roomId } = data;

    if (!roomId && !socket.currentRoom) {
      socket.emit(SOCKET_EVENTS.ERROR, { message: 'Room ID is required' });
      return;
    }

    const targetRoomId = roomId || socket.currentRoom;

    // Verify user is host
    if (!socket.isAuthenticated) {
      socket.emit(SOCKET_EVENTS.ERROR, { message: 'Authentication required' });
      return;
    }

    const isHost = await roomService.isUserHost(targetRoomId, socket.userId);
    if (!isHost) {
      socket.emit(SOCKET_EVENTS.ERROR, { message: 'Only the host can change dice permissions' });
      return;
    }

    // Get current config and toggle permission
    const config = await roomService.getRoomConfig(targetRoomId);
    const newPermission = !(config.allowClientDiceRolls !== false); // Default to true if not set
    config.allowClientDiceRolls = newPermission;

    // Save updated config
    await roomService.updateRoomConfig(targetRoomId, config);

    // Broadcast permission change to all in room
    io.to(`room:${targetRoomId}`).emit(SOCKET_EVENTS.DICE_PERMISSION_CHANGED, {
      allowClientDiceRolls: newPermission
    });

    logger.info('Dice permission toggled:', { 
      userId: socket.userId, 
      username: socket.username,
      roomId: targetRoomId,
      allowClientDiceRolls: newPermission
    });
  } catch (error) {
    logger.error('Error toggling dice permission:', error);
    socket.emit(SOCKET_EVENTS.ERROR, { message: 'Failed to toggle dice permission' });
  }
};

export const handleUpdateDisplayName = async (socket, io, data) => {
  try {
    const { roomId, newName } = data;

    if (!roomId || !newName) {
      socket.emit(SOCKET_EVENTS.ERROR, { message: 'Room ID and new name are required' });
      return;
    }

    if (newName.trim().length === 0 || newName.length > 30) {
      socket.emit(SOCKET_EVENTS.ERROR, { message: 'Name must be between 1 and 30 characters' });
      return;
    }

    const oldName = socket.username;
    socket.username = newName.trim();

    logger.info('User updated display name:', { 
      userId: socket.userId, 
      oldName, 
      newName: socket.username,
      roomId 
    });

    // Get updated participant list
    const roomSockets = await io.in(`room:${roomId}`).fetchSockets();
    const activeSockets = roomSockets.map(s => ({
      sessionId: s.sessionId,
      username: s.username,
      isAuthenticated: s.isAuthenticated,
      userId: s.userId
    }));
    const participants = await roomService.getRoomParticipantsWithAnonymous(roomId, activeSockets);

    // Notify all users in the room about the name change
    io.to(`room:${roomId}`).emit('user:nameChanged', {
      userId: socket.userId || socket.sessionId,
      oldName,
      newName: socket.username
    });

    // Broadcast updated participants list
    io.to(`room:${roomId}`).emit('participants:update', { participants });

  } catch (error) {
    logger.error('Update display name error:', error);
    socket.emit(SOCKET_EVENTS.ERROR, { message: 'Failed to update display name' });
  }
};

export const handleBackgroundUpdate = async (socket, io, data) => {
  try {
    const { roomId, backgroundImage } = data;

    // Verify user is host
    if (!socket.isAuthenticated) {
      socket.emit(SOCKET_EVENTS.ERROR, { message: 'Authentication required' });
      return;
    }

    const isHost = await roomService.isUserHost(roomId, socket.userId);
    if (!isHost) {
      socket.emit(SOCKET_EVENTS.ERROR, { message: 'Only the host can update room background' });
      return;
    }

    // Broadcast to all users in room
    io.to(`room:${roomId}`).emit('room:backgroundUpdate', {
      backgroundImage
    });

    logger.info('Room background updated:', { roomId, userId: socket.userId });
  } catch (error) {
    logger.error('Background update error:', error);
    socket.emit(SOCKET_EVENTS.ERROR, { message: 'Failed to update background' });
  }
};

export const handlePlayerPositionUpdate = async (socket, io, data) => {
  try {
    const { roomId, sceneId, subsceneId, username, x, y } = data;

    if (!roomId || !sceneId || !subsceneId || !username || x === undefined || y === undefined) {
      socket.emit(SOCKET_EVENTS.ERROR, { message: 'Invalid position data' });
      return;
    }

    // Broadcast to all other users in room (except sender)
    socket.to(`room:${roomId}`).emit('player:positionUpdate', {
      sceneId,
      subsceneId,
      username,
      x,
      y
    });

    logger.info('Player position updated:', { roomId, username, x, y });
  } catch (error) {
    logger.error('Player position update error:', error);
    socket.emit(SOCKET_EVENTS.ERROR, { message: 'Failed to update player position' });
  }
};

export const handleDisconnect = async (socket, io) => {
  logger.info('Client disconnected:', { socketId: socket.id, userId: socket.userId });

  // Clean up active room tracking
  if (socket.currentRoom) {
    const roomId = socket.currentRoom;
    if (activeRooms.has(roomId)) {
      activeRooms.get(roomId).delete(socket.id);
      if (activeRooms.get(roomId).size === 0) {
        activeRooms.delete(roomId);
      }
    }

    // Get updated participant list after disconnect
    const roomSockets = await io.in(`room:${roomId}`).fetchSockets();
    const activeSockets = roomSockets.map(s => ({
      sessionId: s.sessionId,
      username: s.username,
      isAuthenticated: s.isAuthenticated,
      userId: s.userId
    }));
    const participants = await roomService.getRoomParticipantsWithAnonymous(roomId, activeSockets);

    // Notify room that user disconnected (they can reconnect)
    socket.to(`room:${roomId}`).emit('user:disconnected', {
      userId: socket.userId,
      username: socket.username
    });

    // Broadcast updated participants list to remaining users
    io.to(`room:${roomId}`).emit('participants:update', { participants });
  }
};

export const handleSceneChange = async (socket, io, data) => {
  try {
    const { roomId, sceneId, subsceneId } = data;
    
    logger.info('Scene change request received:', { roomId, sceneId, subsceneId, userId: socket.userId });

    if (!roomId || !sceneId || !subsceneId) {
      socket.emit(SOCKET_EVENTS.ERROR, { message: 'Room ID, scene ID, and subscene ID are required' });
      return;
    }

    // Verify user is host
    const room = await roomService.getRoomById(roomId);
    if (!room || room.host_id !== socket.userId) {
      logger.warn('Non-host attempted to change scene:', { userId: socket.userId, roomId });
      socket.emit(SOCKET_EVENTS.ERROR, { message: 'Only the host can change scenes' });
      return;
    }

    // Update room config with current scene
    const config = await roomService.getRoomConfig(roomId);
    config.currentSceneId = sceneId;
    config.currentSubsceneId = subsceneId;
    await roomService.updateRoomConfig(roomId, config);

    // Broadcast to all users in the room (include scenes for availability checking)
    const roomName = `room:${roomId}`;
    const socketsInRoom = await io.in(roomName).allSockets();
    logger.info('Broadcasting scene update to room:', { 
      roomId, 
      sceneId, 
      subsceneId,
      roomName,
      socketsInRoom: Array.from(socketsInRoom),
      totalSockets: socketsInRoom.size
    });
    
    io.to(roomName).emit(SOCKET_EVENTS.SCENE_UPDATE, {
      sceneId,
      subsceneId,
      scenes: config.scenes // Include scenes for client-side availability checking
    });

    logger.info('Scene changed successfully:', { roomId, sceneId, subsceneId, userId: socket.userId });
  } catch (error) {
    logger.error('Scene change error:', error);
    socket.emit(SOCKET_EVENTS.ERROR, { message: 'Failed to change scene' });
  }
};

export const handleCurrentSceneUpdate = async (socket, io, data) => {
  try {
    const { roomId, sceneId, subsceneId } = data;
    
    logger.info('Current scene update request:', { roomId, sceneId, subsceneId, userId: socket.userId });

    if (!roomId || !sceneId || !subsceneId) {
      socket.emit(SOCKET_EVENTS.ERROR, { message: 'Room ID, scene ID, and subscene ID are required' });
      return;
    }

    // Verify user is host
    const room = await roomService.getRoomById(roomId);
    if (!room || room.host_id !== socket.userId) {
      logger.warn('Non-host attempted to update current scene:', { userId: socket.userId, roomId });
      socket.emit(SOCKET_EVENTS.ERROR, { message: 'Only the host can update current scene' });
      return;
    }

    // Broadcast current scene to all users
    const roomName = `room:${roomId}`;
    io.to(roomName).emit(SOCKET_EVENTS.CURRENT_SCENE_UPDATE, {
      sceneId,
      subsceneId
    });

    logger.info('Current scene updated:', { roomId, sceneId, subsceneId });
  } catch (error) {
    logger.error('Current scene update error:', error);
    socket.emit(SOCKET_EVENTS.ERROR, { message: 'Failed to update current scene' });
  }
};

export const handleSceneListUpdate = async (socket, io, data) => {
  try {
    const { roomId, scenes } = data;
    
    logger.info('Scene list update request:', { roomId, scenesCount: scenes?.length, userId: socket.userId });

    if (!roomId || !scenes) {
      socket.emit(SOCKET_EVENTS.ERROR, { message: 'Room ID and scenes are required' });
      return;
    }

    // Verify user is host
    const room = await roomService.getRoomById(roomId);
    if (!room || room.host_id !== socket.userId) {
      logger.warn('Non-host attempted to update scene list:', { userId: socket.userId, roomId });
      socket.emit(SOCKET_EVENTS.ERROR, { message: 'Only the host can update scene list' });
      return;
    }

    // Broadcast scene list to all users
    const roomName = `room:${roomId}`;
    io.to(roomName).emit(SOCKET_EVENTS.SCENE_LIST_UPDATE, {
      scenes
    });

    logger.info('Scene list updated:', { roomId, scenesCount: scenes.length });
  } catch (error) {
    logger.error('Scene list update error:', error);
    socket.emit(SOCKET_EVENTS.ERROR, { message: 'Failed to update scene list' });
  }
};

// TODO: Add handlers for:
// - Token movement
// - Chat messages
// - Character updates
// - Map/image sharing
