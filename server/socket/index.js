import { Server } from 'socket.io';
import jwt from 'jsonwebtoken';
import { logger } from '../utils/logger.js';
import { SOCKET_EVENTS } from '../utils/constants.js';
import * as socketHandlers from './handlers.js';

let ioInstance = null;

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

  // Socket authentication middleware - now optional for anonymous users
  io.use((socket, next) => {
    const token = socket.handshake.auth.token;
    const nickname = socket.handshake.auth.nickname;

    if (token) {
      // Authenticated user
      try {
        const decoded = jwt.verify(token, process.env.JWT_SECRET);
        socket.userId = decoded.userId;
        socket.username = decoded.username;
        socket.isAuthenticated = true;
        next();
      } catch (error) {
        // If token is expired, fall back to nickname-based access
        if (error.name === 'TokenExpiredError' && nickname) {
          logger.warn('Socket token expired, using nickname-based access:', nickname);
          socket.userId = null;
          socket.username = nickname;
          socket.isAuthenticated = false;
          socket.sessionId = `anon_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
          next();
        } else {
          logger.error('Socket authentication failed:', error);
          next(new Error('Invalid token'));
        }
      }
    } else if (nickname) {
      // Anonymous user with nickname
      socket.userId = null;
      socket.username = nickname;
      socket.isAuthenticated = false;
      socket.sessionId = `anon_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
      next();
    } else {
      next(new Error('Either token or nickname is required'));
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
