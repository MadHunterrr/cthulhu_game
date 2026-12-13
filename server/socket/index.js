import { Server } from 'socket.io';
import { logger } from '../utils/logger.js';
import { verifyToken, isGuestPayload, TOKEN_INVALID } from '../utils/tokens.js';
import { SOCKET_EVENTS } from '../utils/constants.js';
import * as socketHandlers from './handlers.js';

let ioInstance = null;

// err.data reaches the client in its connect_error event
const tokenError = (message) => {
  const error = new Error(message);
  error.data = { code: TOKEN_INVALID };
  return error;
};

export const getIO = () => {
  if (!ioInstance) {
    throw new Error('Socket.io not initialized');
  }
  return ioInstance;
};

export const initializeSocket = (httpServer) => {
  const io = new Server(httpServer, {
    cors: {
      origin: process.env.CLIENT_URL || '*',
      methods: ['GET', 'POST']
    }
  });

  // Socket authentication: a registered user's token or a room guest's token
  io.use((socket, next) => {
    const token = socket.handshake.auth?.token;

    if (!token) {
      return next(tokenError('Authentication token is required'));
    }

    try {
      const decoded = verifyToken(token);

      if (isGuestPayload(decoded)) {
        // Guest: bound to one room and one character
        socket.userId = null;
        socket.username = decoded.nickname;
        socket.isAuthenticated = false;
        socket.isGuest = true;
        socket.guestRoomId = decoded.roomId;
        socket.characterId = decoded.characterId;
        socket.sessionId = `guest_${decoded.characterId}`;
      } else {
        socket.userId = decoded.userId;
        socket.username = decoded.username;
        socket.isAuthenticated = true;
        socket.isGuest = false;
      }

      next();
    } catch (error) {
      logger.warn('Socket authentication failed:', error.message);
      next(tokenError('Invalid token'));
    }
  });

  io.on(SOCKET_EVENTS.CONNECTION, (socket) => {
    logger.info('Client connected:', { 
      socketId: socket.id, 
      userId: socket.userId, 
      username: socket.username,
      isAuthenticated: socket.isAuthenticated 
    });

    // Room management
    socket.on(SOCKET_EVENTS.JOIN_ROOM, (data) => socketHandlers.handleJoinRoom(socket, io, data));
    socket.on(SOCKET_EVENTS.LEAVE_ROOM, (data) => socketHandlers.handleLeaveRoom(socket, io, data));

    // Scene management
    socket.on(SOCKET_EVENTS.SCENE_CHANGE, (data) => socketHandlers.handleSceneChange(socket, io, data));
    socket.on(SOCKET_EVENTS.CURRENT_SCENE_UPDATE, (data) => socketHandlers.handleCurrentSceneUpdate(socket, io, data));
    socket.on(SOCKET_EVENTS.SCENE_LIST_UPDATE, (data) => socketHandlers.handleSceneListUpdate(socket, io, data));

    // Dice rolling
    socket.on(SOCKET_EVENTS.ROLL_DICE, (data) => socketHandlers.handleRollDice(socket, io, data));
    socket.on(SOCKET_EVENTS.CLEAR_DICE_RESULTS, (data) => socketHandlers.handleClearDiceResults(socket, io, data));
    socket.on(SOCKET_EVENTS.TOGGLE_DICE_PERMISSION, (data) => socketHandlers.handleToggleDicePermission(socket, io, data));

    // Update display name
    socket.on('user:updateName', (data) => socketHandlers.handleUpdateDisplayName(socket, io, data));

    // Room background
    socket.on('room:backgroundUpdate', (data) => socketHandlers.handleBackgroundUpdate(socket, io, data));

    // Player position
    socket.on('player:positionUpdate', (data) => socketHandlers.handlePlayerPositionUpdate(socket, io, data));

    // Disconnect
    socket.on(SOCKET_EVENTS.DISCONNECT, () => socketHandlers.handleDisconnect(socket, io));

    // TODO: Add handlers for token movement, chat messages, etc.
  });

  ioInstance = io;
  logger.info('Socket.io initialized');
  return io;
};
