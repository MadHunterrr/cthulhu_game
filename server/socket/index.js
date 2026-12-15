import { Server } from 'socket.io';
import { logger } from '../utils/logger.js';
import { verifyToken, isGuestPayload, TOKEN_INVALID } from '../utils/tokens.js';
import { SOCKET_EVENTS } from '../utils/constants.js';
import * as socketHandlers from './handlers.js';
import * as rollHandlers from './rolls.handlers.js';
import * as combatHandlers from './combat.handlers.js';
import * as chatHandlers from './chat.handlers.js';
import { createEventBudget } from '../utils/rateLimit.js';
import { tokenStands } from '../services/session.service.js';

let ioInstance = null;

// How often one connection may send each event (see createEventBudget). Every event costs
// the server work, and some reach everyone in the room: dice are also kept in the database.
const EVENT_RATES = {
  'dice:roll': { burst: 10, perSecond: 1 },
  'roll:spendLuck': { burst: 5, perSecond: 0.5 },
  'roll:apply': { burst: 10, perSecond: 1 },
  'character:develop': { burst: 5, perSecond: 0.2 },
  'party:newDay': { burst: 3, perSecond: 0.1 },
  'chat:send': { burst: 10, perSecond: 1 },
  // The host moving every token at once sends one per token
  'player:positionUpdate': { burst: 40, perSecond: 10 },
  'user:updateName': { burst: 5, perSecond: 0.2 }
};
// Everything else, room:join included (wrong room keys have their own limit, limits.roomKey)
const DEFAULT_EVENT_RATE = { burst: 30, perSecond: 5 };
const TOO_MANY_ACTIONS = 'TOO_MANY_ACTIONS';
const TOO_MANY_ACTIONS_NOTICE_MS = 5000;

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

// Telling connected pages what already happened in the database. A failure here is logged,
// not passed on: the change itself is made.
const tellSafe = async (label, details, tell) => {
  try {
    await tell(getIO());
  } catch (error) {
    logger.error(label, { ...details, error });
  }
};

// Everyone in a deleted room is told and taken out (see handlers.closeRoom)
export const closeRoomSafe = (roomId) =>
  tellSafe('Failed to close a deleted room:', { roomId }, (io) => socketHandlers.closeRoom(io, roomId));

// The room has a new key: see handlers.removeOldKeyHolders
export const removeOldKeyHoldersSafe = (room) =>
  tellSafe('Failed to remove old key holders:', { roomId: room.id }, (io) => socketHandlers.removeOldKeyHolders(io, room));

// A guest's character was taken back on another device: see handlers.removeCharacterHolders
export const removeCharacterHoldersSafe = (roomId, characterId) =>
  tellSafe('Failed to remove a character\'s old device:', { roomId, characterId },
    (io) => socketHandlers.removeCharacterHolders(io, roomId, characterId));

// The account's sessions ended: see handlers.endUserConnections
export const endUserConnectionsSafe = (userId) =>
  tellSafe('Failed to end an account\'s connections:', { userId }, (io) => socketHandlers.endUserConnections(io, userId));

export const initializeSocket = (httpServer) => {
  const io = new Server(httpServer, {
    cors: {
      origin: process.env.CLIENT_URL || '*',
      methods: ['GET', 'POST']
    }
  });

  // Socket authentication: a registered user's token or a room guest's token
  io.use(async (socket, next) => {
    const token = socket.handshake.auth?.token;

    if (!token) {
      return next(tokenError('Authentication token is required'));
    }

    let decoded;
    try {
      decoded = verifyToken(token);
    } catch (error) {
      logger.warn('Socket authentication failed:', error.message);
      return next(tokenError('Invalid token'));
    }

    // Signed, but ended since (see session.service.js)
    try {
      if (!(await tokenStands(decoded))) {
        logger.warn('Socket token no longer valid');
        return next(tokenError('Invalid token'));
      }
    } catch (error) {
      logger.error('Socket authentication error:', error);
      return next(new Error('Authentication failed'));
    }

    // Checked again when a guest joins: the token may end while the connection lasts
    socket.tokenPayload = decoded;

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
      // The account's name; in a room the host may go by another (see handleJoinRoom)
      socket.accountName = decoded.username;
      socket.username = decoded.username;
      socket.isAuthenticated = true;
      socket.isGuest = false;
    }

    next();
  });

  io.on(SOCKET_EVENTS.CONNECTION, (socket) => {
    logger.info('Client connected:', {
      socketId: socket.id,
      userId: socket.userId,
      username: socket.username,
      isAuthenticated: socket.isAuthenticated
    });

    // Events beyond the connection's budget are dropped. The client is told now and then,
    // not for each one.
    const allowEvent = createEventBudget(EVENT_RATES, DEFAULT_EVENT_RATE);
    let toldAt = 0;
    socket.use(([event], next) => {
      if (allowEvent(event)) return next();

      const now = Date.now();
      if (now - toldAt >= TOO_MANY_ACTIONS_NOTICE_MS) {
        toldAt = now;
        logger.warn('Socket events limit reached:', { socketId: socket.id, userId: socket.userId, event });
        socket.emit(SOCKET_EVENTS.ERROR, { message: 'Too many actions at once. Wait a moment.', code: TOO_MANY_ACTIONS });
      }
    });

    // Room management
    socket.on(SOCKET_EVENTS.JOIN_ROOM, (data) => socketHandlers.handleJoinRoom(socket, io, data));
    socket.on(SOCKET_EVENTS.LEAVE_ROOM, (data) => socketHandlers.handleLeaveRoom(socket, io, data));

    // Scene management
    socket.on(SOCKET_EVENTS.SCENE_CHANGE, (data) => socketHandlers.handleSceneChange(socket, io, data));
    socket.on(SOCKET_EVENTS.CURRENT_SCENE_UPDATE, (data) => socketHandlers.handleCurrentSceneUpdate(socket, io, data));
    socket.on(SOCKET_EVENTS.SCENE_LIST_UPDATE, (data) => socketHandlers.handleSceneListUpdate(socket, io, data));

    // Dice rolling
    socket.on(SOCKET_EVENTS.ROLL_DICE, (data) => rollHandlers.handleRollDice(socket, io, data));
    socket.on(SOCKET_EVENTS.SPEND_LUCK, (data) => rollHandlers.handleSpendLuck(socket, io, data));
    socket.on(SOCKET_EVENTS.APPLY_ROLL, (data) => rollHandlers.handleApplyRoll(socket, io, data));
    socket.on(SOCKET_EVENTS.DEVELOP_CHARACTER, (data) => rollHandlers.handleDevelopCharacter(socket, io, data));
    socket.on(SOCKET_EVENTS.NEW_DAY, (data) => rollHandlers.handleNewDay(socket, io, data));
    socket.on(SOCKET_EVENTS.CLEAR_DICE_RESULTS, (data) => socketHandlers.handleClearDiceResults(socket, io, data));
    socket.on(SOCKET_EVENTS.TOGGLE_DICE_PERMISSION, (data) => socketHandlers.handleToggleDicePermission(socket, io, data));

    // Fights and the chat
    socket.on(SOCKET_EVENTS.COMBAT_UPDATE, (data) => combatHandlers.handleCombatUpdate(socket, io, data));
    socket.on(SOCKET_EVENTS.CHAT_SEND, (data) => chatHandlers.handleChatSend(socket, io, data));
    socket.on('chat:clear', (data) => chatHandlers.handleChatClear(socket, io, data));

    // Update display name
    socket.on('user:updateName', (data) => socketHandlers.handleUpdateDisplayName(socket, io, data));

    // Room background
    socket.on('room:backgroundUpdate', (data) => socketHandlers.handleBackgroundUpdate(socket, io, data));

    // Player position
    socket.on('player:positionUpdate', (data) => socketHandlers.handlePlayerPositionUpdate(socket, io, data));

    // Disconnect
    socket.on(SOCKET_EVENTS.DISCONNECT, () => socketHandlers.handleDisconnect(socket, io));
  });

  ioInstance = io;
  logger.info('Socket.io initialized');
  return io;
};
