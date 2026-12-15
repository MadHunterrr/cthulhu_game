import * as roomService from '../services/room.service.js';
import * as diceService from '../services/dice.service.js';
import * as diceRules from '../utils/diceRules.js';
import { logger } from '../utils/logger.js';
import { SOCKET_EVENTS } from '../utils/constants.js';
import { filterRoomForViewer, filterScenesForPlayer } from '../services/visibility.service.js';
import { emitPerViewer, roomChannel } from './broadcast.js';
import { roomImageName } from '../services/image.service.js';
import { limits, socketAddress, tooManyAttemptsMessage, TOO_MANY_ATTEMPTS } from '../utils/rateLimit.js';
import { tokenStands } from '../services/session.service.js';
import { TOKEN_INVALID } from '../utils/tokens.js';

// Same fallback the client uses when a room has no dice configured
const DEFAULT_DICE = [100, 20, 10, 8, 6, 4];
const MAX_DISPLAY_NAME_LENGTH = 30;
const MAX_ID_LENGTH = 100;
const MAX_TOKEN_NAME_LENGTH = 200;

const parseRoomId = (value) => {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
};

const isShortString = (value, maxLength) =>
  typeof value === 'string' && value.length > 0 && value.length <= maxLength;

const emitError = (socket, message, extra = {}) => socket.emit(SOCKET_EVENTS.ERROR, { message, ...extra });

const isInRoom = (socket, roomId) => roomId !== null && socket.rooms.has(roomChannel(roomId));

// The room an event targets: the one named in the event (or the socket's
// current room), but only if this socket has actually joined it.
const resolveRoomId = (socket, data) => {
  const roomId = parseRoomId(data?.roomId ?? socket.currentRoom);
  return isInRoom(socket, roomId) ? roomId : null;
};

const isSocketHost = async (socket, roomId) => {
  if (!socket.isAuthenticated) return false;
  const room = await roomService.getRoomById(roomId);
  return Boolean(room && room.host_id === socket.userId);
};

const getRoomParticipants = async (io, roomId) => {
  const roomSockets = await io.in(roomChannel(roomId)).fetchSockets();
  const activeSockets = roomSockets.map(s => ({
    sessionId: s.sessionId,
    username: s.username,
    isAuthenticated: s.isAuthenticated,
    userId: s.userId
  }));
  return roomService.getRoomParticipantsWithAnonymous(roomId, activeSockets);
};

// Whether someone else in the room goes by this name: another participant, or a character
// that is not this user's own (a guest's, another player's)
const isNameTakenInRoom = async (io, socket, roomId, name) => {
  const participants = await getRoomParticipants(io, roomId);
  const isSelf = (participant) => socket.isAuthenticated && participant.id === socket.userId;
  if (participants.some((participant) => participant.username === name && !isSelf(participant))) {
    return true;
  }

  const character = await roomService.findCharacterByName(roomId, name);
  return Boolean(character && character.user_id !== socket.userId);
};

const broadcastParticipants = async (io, roomId) => {
  const participants = await getRoomParticipants(io, roomId);
  io.to(roomChannel(roomId)).emit('participants:update', { participants });
};

const leaveRoom = async (socket, io, roomId) => {
  socket.leave(roomChannel(roomId));

  if (socket.currentRoom === roomId) {
    socket.currentRoom = null;
  }

  logger.info('User left room via socket:', { userId: socket.userId, roomId });

  socket.to(roomChannel(roomId)).emit('user:left', {
    userId: socket.userId,
    username: socket.username
  });

  await broadcastParticipants(io, roomId);
};

// The room with this key, for a registered user. A room key is the room's password, so
// wrong keys are limited per address, as over HTTP (see utils/rateLimit.js). Null (and an
// error sent to the socket) if there is no such room or the address has to wait.
const findRoomByKeyLimited = async (socket, roomKey) => {
  const address = socketAddress(socket);
  const attempt = limits.roomKey.take(address);
  if (!attempt.allowed) {
    logger.warn('Room key attempts limit reached:', { address, socketId: socket.id });
    emitError(socket, tooManyAttemptsMessage(attempt.retryAfter),
      { code: TOO_MANY_ATTEMPTS, retryAfter: attempt.retryAfter });
    return null;
  }

  const room = await roomService.getRoomByKey(roomKey);
  if (!room) {
    emitError(socket, 'Invalid room key');
    return null;
  }
  limits.roomKey.giveBack(address);
  return room;
};

export const handleJoinRoom = async (socket, io, data = {}) => {
  try {
    const { roomId, roomKey } = data;

    let room;

    if (roomKey) {
      // Join by room key (guests and registered users)
      if (typeof roomKey !== 'string') {
        emitError(socket, 'Invalid room key');
        return;
      }

      if (socket.isGuest) {
        // The guest's token may have ended since this connection began: the room's key
        // changed, or the character was taken back on another device
        if (!(await tokenStands(socket.tokenPayload))) {
          emitError(socket, 'Invalid or expired token', { code: TOKEN_INVALID });
          return;
        }

        // A guest token is for one room, so the key is compared with that room's only: the
        // answer tells nothing about other rooms' keys and needs no attempt limit. A guest
        // sends it on every reconnect, and must not be shut out by others' wrong keys.
        const ownRoom = await roomService.getRoomById(socket.guestRoomId);
        if (!ownRoom || ownRoom.unique_key !== roomKey.toUpperCase()) {
          emitError(socket, 'Access denied to this room');
          return;
        }
        room = ownRoom;
      } else {
        room = await findRoomByKeyLimited(socket, roomKey);
        if (!room) return;
      }
    } else if (roomId) {
      // Join by room ID (registered participants only)
      if (!socket.isAuthenticated) {
        emitError(socket, 'Authentication required to join by room ID');
        return;
      }

      const id = parseRoomId(roomId);
      const hasAccess = id !== null && await roomService.isUserInRoom(id, socket.userId);
      if (!hasAccess) {
        emitError(socket, 'Access denied to this room');
        return;
      }

      room = await roomService.getRoomById(id);
    } else {
      emitError(socket, 'Room ID or room key is required');
      return;
    }

    if (!room) {
      emitError(socket, 'Room not found');
      return;
    }

    // A guest token is valid for one room only
    if (socket.isGuest && room.id !== socket.guestRoomId) {
      emitError(socket, 'Access denied to this room');
      return;
    }

    // One room at a time per connection
    if (socket.currentRoom && socket.currentRoom !== room.id && isInRoom(socket, socket.currentRoom)) {
      await leaveRoom(socket, io, socket.currentRoom);
    }

    const isHost = socket.isAuthenticated && room.host_id === socket.userId;
    // The host goes by the name they took in this room, if any (see handleUpdateDisplayName)
    if (socket.isAuthenticated) {
      socket.username = isHost ? roomService.hostNameIn(room, socket.accountName) : socket.accountName;
    }

    socket.join(roomChannel(room.id));
    socket.currentRoom = room.id;

    logger.info('User joined room via socket:', {
      userId: socket.userId,
      username: socket.username,
      socketId: socket.id,
      roomId: room.id,
      isAuthenticated: socket.isAuthenticated
    });

    const roomView = filterRoomForViewer(room, isHost);
    const participants = await getRoomParticipants(io, room.id);
    // The latest rolls, so that the dice results do not start empty (the host's hidden ones only
    // for the host). Without them the room still opens.
    const diceHistory = await diceService.getRoomDiceHistory(room.id, { includeHidden: isHost }).catch((error) => {
      logger.error('Failed to load dice history:', error);
      return [];
    });

    socket.emit(SOCKET_EVENTS.ROOM_STATE, {
      room: roomView,
      participants,
      config: roomView.config,
      diceHistory
    });

    // Notify others in room and broadcast updated participant list
    socket.to(roomChannel(room.id)).emit('user:joined', {
      userId: socket.userId || socket.sessionId,
      username: socket.username,
      isAuthenticated: socket.isAuthenticated
    });

    io.to(roomChannel(room.id)).emit('participants:update', { participants });
  } catch (error) {
    logger.error('Join room error:', error);
    emitError(socket, 'Failed to join room');
  }
};

export const handleLeaveRoom = async (socket, io, data = {}) => {
  try {
    const roomId = parseRoomId(data?.roomId);
    if (!isInRoom(socket, roomId)) {
      return;
    }

    await leaveRoom(socket, io, roomId);
  } catch (error) {
    logger.error('Leave room error:', error);
  }
};

// What may be checked against a value: a skill or characteristic (label: its key in the
// character sheet), Sanity, Luck, or a value typed in
const CHECK_KINDS = ['skill', 'characteristic', 'sanity', 'luck', 'value'];
const MAX_CHECK_LABEL_LENGTH = 100;

const isWholeNumber = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;

// The character a check is rolled for: any in the room for the host, otherwise only the
// roller's own. Returns { character } or { error }.
const characterForRoll = async (socket, room, isHost, characterId) => {
  if (!isWholeNumber(characterId, 1, Number.MAX_SAFE_INTEGER)) return { error: 'Invalid character' };
  const character = await roomService.getCharacterInRoom(characterId, room.id);
  if (!character) return { error: 'Character not found' };
  const own = socket.isGuest
    ? character.id === socket.characterId
    : socket.isAuthenticated && character.user_id === socket.userId;
  if (!isHost && !own) return { error: 'You can only roll for your own character' };
  return { character };
};

// A d100 check from a character sheet: { kind, label, value, bonus, penalty, characterId,
// sanityLoss }. The value is the one the sheet shows (the player may be editing it), and
// everyone sees it with the result. Returns { roll } or { error }.
const rollCheckFor = async (socket, room, isHost, check) => {
  if (check === null || typeof check !== 'object') return { error: 'Invalid check' };
  const { kind, label, value, bonus = 0, penalty = 0, characterId, sanityLoss } = check;

  if (!CHECK_KINDS.includes(kind)) return { error: 'Invalid check' };
  if (!isWholeNumber(value, 0, diceRules.MAX_CHECK_VALUE)) return { error: 'Invalid check value' };
  if (!isWholeNumber(bonus, 0, diceRules.MAX_EXTRA_DICE) || !isWholeNumber(penalty, 0, diceRules.MAX_EXTRA_DICE)) {
    return { error: 'Invalid bonus or penalty dice' };
  }
  const needsLabel = kind === 'skill' || kind === 'characteristic';
  if (needsLabel ? !isShortString(label, MAX_CHECK_LABEL_LENGTH) : (label !== undefined && label !== null)) {
    return { error: 'Invalid check' };
  }

  let loss = null;
  if (sanityLoss !== undefined && sanityLoss !== null && sanityLoss !== '') {
    loss = kind === 'sanity' ? diceRules.parseSanityLoss(sanityLoss) : null;
    if (!loss) return { error: 'Invalid sanity loss' };
  }

  let characterName = null;
  if (characterId !== undefined && characterId !== null) {
    const found = await characterForRoll(socket, room, isHost, characterId);
    if (found.error) return found;
    characterName = found.character.character_data?.investigatorInfo?.name || null;
  }

  const rolled = diceRules.rollCheck({ value, bonus, penalty, kind });
  const details = {
    kind,
    ...(needsLabel ? { label } : {}),
    value,
    bonus,
    penalty,
    tens: rolled.tens,
    units: rolled.units,
    ...(characterName ? { characterName } : {}),
    ...(loss ? { loss: diceRules.rollSanityLoss(loss, rolled.level) } : {})
  };
  return { roll: { diceType: 'check', result: rolled.roll, resultType: rolled.level, details } };
};

// A roll: a die of the room's buttons ({ diceType: 'd20' }), an expression ({ expression:
// '3d6×5' }) or a check ({ check }, see rollCheckFor). hidden: the host's roll that only the
// host's pages see. Returns { roll } or { error }.
const makeRoll = async (socket, room, isHost, data) => {
  const config = room.config || {};

  if (data.check !== undefined) return rollCheckFor(socket, room, isHost, data.check);

  if (data.expression !== undefined) {
    const parsed = diceRules.parseExpression(data.expression);
    if (!parsed) return { error: 'Invalid dice expression' };
    const rolled = diceRules.rollExpression(parsed);
    return {
      roll: {
        diceType: 'expression',
        result: rolled.total,
        resultType: null,
        details: { expression: rolled.expression, terms: rolled.terms, multiplier: rolled.multiplier }
      }
    };
  }

  // Only dice configured for this room, e.g. "d100" -> 100
  const match = typeof data.diceType === 'string' ? /^d(\d{1,4})$/.exec(data.diceType) : null;
  const diceSides = match ? Number(match[1]) : NaN;
  const allowedDice = Array.isArray(config.dices) && config.dices.length > 0
    ? config.dices.map(Number)
    : DEFAULT_DICE;
  if (!allowedDice.includes(diceSides) || diceSides < 2 || diceSides > diceRules.MAX_DICE_SIDES) {
    return { error: 'Invalid dice type' };
  }
  return { roll: { ...diceRules.rollSingle(diceSides), resultType: null, details: null } };
};

export const handleRollDice = async (socket, io, data = {}) => {
  try {
    const roomId = resolveRoomId(socket, data);
    if (!roomId) {
      emitError(socket, 'You are not in this room');
      return;
    }

    const room = await roomService.getRoomById(roomId);
    if (!room) {
      emitError(socket, 'Room not found');
      return;
    }

    const config = room.config || {};
    const isHost = socket.isAuthenticated && room.host_id === socket.userId;

    // If not host, check if dice rolling is allowed for clients
    if (!isHost && config.allowClientDiceRolls === false) {
      emitError(socket, 'Only the host can roll dice');
      return;
    }

    const hidden = data.hidden === true;
    if (hidden && !isHost) {
      emitError(socket, 'Only the host can roll hidden dice');
      return;
    }

    const { roll, error } = await makeRoll(socket, room, isHost, data);
    if (error) {
      emitError(socket, error);
      return;
    }

    const result = {
      userId: socket.userId || socket.sessionId,
      username: socket.username,
      diceType: roll.diceType,
      result: roll.result,
      resultType: roll.resultType,
      ...(roll.details ? { details: roll.details } : {}),
      ...(hidden ? { hidden: true } : {}),
      timestamp: new Date().toISOString()
    };

    // Everyone in the room sees it; a hidden roll only the host's pages
    if (hidden) {
      await emitPerViewer(io, roomId, room.host_id, SOCKET_EVENTS.ROLL_RESULT, (viewer) => (viewer.isHost ? result : null));
    } else {
      io.to(roomChannel(roomId)).emit(SOCKET_EVENTS.ROLL_RESULT, result);
    }

    // Kept for players who enter later (room:state), guests' rolls too. The roll is already
    // shown: a database error does not take it back.
    try {
      await diceService.saveDiceRoll(
        roomId,
        socket.isAuthenticated ? socket.userId : null,
        socket.username,
        roll.diceType,
        roll.result,
        roll.resultType || null,
        { details: roll.details, hidden }
      );
    } catch (error) {
      logger.error('Failed to save dice roll:', error);
    }

    logger.debug('Dice rolled:', {
      userId: socket.userId || socket.sessionId,
      username: socket.username,
      roomId,
      diceType: roll.diceType,
      result: roll.result,
      hidden
    });
  } catch (error) {
    logger.error('Roll dice error:', error);
    emitError(socket, 'Failed to roll dice');
  }
};

export const handleClearDiceResults = async (socket, io, data = {}) => {
  try {
    const roomId = resolveRoomId(socket, data);
    if (!roomId) {
      emitError(socket, 'You are not in this room');
      return;
    }

    if (!(await isSocketHost(socket, roomId))) {
      emitError(socket, 'Only the host can clear dice results');
      return;
    }

    await diceService.clearRoomDiceHistory(roomId);
    io.to(roomChannel(roomId)).emit(SOCKET_EVENTS.CLEAR_DICE_RESULTS);

    logger.info('Dice results cleared:', {
      userId: socket.userId,
      username: socket.username,
      roomId
    });
  } catch (error) {
    logger.error('Error clearing dice results:', error);
    emitError(socket, 'Failed to clear dice results');
  }
};

export const handleToggleDicePermission = async (socket, io, data = {}) => {
  try {
    const roomId = resolveRoomId(socket, data);
    if (!roomId) {
      emitError(socket, 'You are not in this room');
      return;
    }

    if (!(await isSocketHost(socket, roomId))) {
      emitError(socket, 'Only the host can change dice permissions');
      return;
    }

    // Players may roll unless the host turned it off
    let newPermission;
    await roomService.changeRoomConfig(roomId, (config) => {
      newPermission = config.allowClientDiceRolls === false;
      config.allowClientDiceRolls = newPermission;
    });

    io.to(roomChannel(roomId)).emit(SOCKET_EVENTS.DICE_PERMISSION_CHANGED, {
      allowClientDiceRolls: newPermission
    });

    logger.info('Dice permission toggled:', {
      userId: socket.userId,
      username: socket.username,
      roomId,
      allowClientDiceRolls: newPermission
    });
  } catch (error) {
    logger.error('Error toggling dice permission:', error);
    emitError(socket, 'Failed to toggle dice permission');
  }
};

export const handleUpdateDisplayName = async (socket, io, data = {}) => {
  try {
    const roomId = resolveRoomId(socket, data);
    if (!roomId) {
      emitError(socket, 'You are not in this room');
      return;
    }

    // Players go by their account's or character's name; only the host may take another
    if (!(await isSocketHost(socket, roomId))) {
      emitError(socket, 'Only the host can change their name');
      return;
    }

    const newName = typeof data.newName === 'string' ? data.newName.trim() : '';
    if (newName.length === 0 || newName.length > MAX_DISPLAY_NAME_LENGTH) {
      emitError(socket, `Name must be between 1 and ${MAX_DISPLAY_NAME_LENGTH} characters`);
      return;
    }

    // Tokens and rolls go by name: two people in the room never share one
    if (newName !== socket.username && await isNameTakenInRoom(io, socket, roomId, newName)) {
      emitError(socket, 'This name is already taken in this room');
      return;
    }

    const oldName = socket.username;
    // Kept with the room: the name stays after a reload, and while the host is away
    await roomService.setHostDisplayName(roomId, newName === socket.accountName ? null : newName);
    // All of the host's pages in this room go by it
    for (const roomSocket of await io.in(roomChannel(roomId)).fetchSockets()) {
      if (roomSocket.isAuthenticated && roomSocket.userId === socket.userId) roomSocket.username = newName;
    }
    socket.username = newName;

    logger.info('User updated display name:', {
      userId: socket.userId,
      oldName,
      newName,
      roomId
    });

    io.to(roomChannel(roomId)).emit('user:nameChanged', {
      userId: socket.userId || socket.sessionId,
      oldName,
      newName
    });

    await broadcastParticipants(io, roomId);
  } catch (error) {
    logger.error('Update display name error:', error);
    emitError(socket, 'Failed to update display name');
  }
};

export const handleBackgroundUpdate = async (socket, io, data = {}) => {
  try {
    const roomId = resolveRoomId(socket, data);
    if (!roomId) {
      emitError(socket, 'You are not in this room');
      return;
    }

    if (!(await isSocketHost(socket, roomId))) {
      emitError(socket, 'Only the host can update room background');
      return;
    }

    // Only an image uploaded to this room (or none)
    const { backgroundImage } = data;
    const isValidImage = !backgroundImage || Boolean(roomImageName(roomId, backgroundImage));
    if (!isValidImage) {
      emitError(socket, 'Invalid background image');
      return;
    }

    io.to(roomChannel(roomId)).emit('room:backgroundUpdate', {
      backgroundImage: backgroundImage || ''
    });

    logger.info('Room background updated:', { roomId, userId: socket.userId });
  } catch (error) {
    logger.error('Background update error:', error);
    emitError(socket, 'Failed to update background');
  }
};

export const handlePlayerPositionUpdate = async (socket, io, data = {}) => {
  try {
    const roomId = resolveRoomId(socket, data);
    if (!roomId) {
      emitError(socket, 'You are not in this room');
      return;
    }

    const { sceneId, subsceneId, username, x, y } = data;

    const isValid = isShortString(sceneId, MAX_ID_LENGTH) &&
      isShortString(subsceneId, MAX_ID_LENGTH) &&
      isShortString(username, MAX_TOKEN_NAME_LENGTH) &&
      Number.isFinite(x) &&
      Number.isFinite(y);

    if (!isValid) {
      emitError(socket, 'Invalid position data');
      return;
    }

    // Players move only their own token; the host moves any
    if (username !== socket.username && !(await isSocketHost(socket, roomId))) {
      emitError(socket, 'You can only move your own token');
      return;
    }

    // The server keeps where tokens stand: they stay put while the host's page is closed,
    // and a save from that page keeps them (see keepServerOwnedFields)
    const saved = await roomService.changeRoomConfig(roomId, (config) => {
      const subscene = roomService.findSubscene(config, sceneId, subsceneId);
      if (!subscene) return false;

      if (!Array.isArray(subscene.playerPositions)) subscene.playerPositions = [];
      const position = subscene.playerPositions.find((p) => p?.username === username);
      if (position) {
        position.x = x;
        position.y = y;
      } else {
        subscene.playerPositions.push({ username, x, y });
      }
    });
    // A scene the host has just removed
    if (!saved) return;

    // Broadcast to all other users in room (except sender)
    socket.to(roomChannel(roomId)).emit('player:positionUpdate', {
      sceneId,
      subsceneId,
      username,
      x,
      y
    });

    logger.debug('Player position updated:', { roomId, username, x, y });
  } catch (error) {
    logger.error('Player position update error:', error);
    emitError(socket, 'Failed to update player position');
  }
};

export const handleDisconnect = async (socket, io) => {
  logger.info('Client disconnected:', { socketId: socket.id, userId: socket.userId });

  try {
    if (socket.currentRoom) {
      const roomId = socket.currentRoom;

      // Get updated participant list after disconnect
      const participants = await getRoomParticipants(io, roomId);

      // Notify room that user disconnected (they can reconnect)
      socket.to(roomChannel(roomId)).emit('user:disconnected', {
        userId: socket.userId,
        username: socket.username
      });

      io.to(roomChannel(roomId)).emit('participants:update', { participants });
    }
  } catch (error) {
    logger.error('Disconnect handling error:', error);
  }
};

// The room was deleted, by its host or with its world: everyone in it is told and taken out
export const closeRoom = async (io, roomId) => {
  const channel = roomChannel(roomId);
  io.to(channel).emit(SOCKET_EVENTS.ROOM_DELETED, { roomId });

  for (const roomSocket of await io.in(channel).fetchSockets()) {
    if (roomSocket.currentRoom === roomId) roomSocket.currentRoom = null;
  }
  io.in(channel).socketsLeave(channel);
};

// Sends one socket out of a room it may no longer be in. reason (for the page): 'keyChanged'
// or 'characterTaken'. A guest's token no longer counts, so a guest's connection ends; a
// player's stays, outside the room.
const removeFromRoom = (roomSocket, roomId, reason) => {
  roomSocket.emit(SOCKET_EVENTS.ROOM_REMOVED, { roomId, reason });
  if (roomSocket.currentRoom === roomId) roomSocket.currentRoom = null;
  roomSocket.leave(roomChannel(roomId));
  if (roomSocket.isGuest) roomSocket.disconnect(true);
};

// The room has a new key (room.unique_key): whoever came in with the old one is out, and the
// host's pages get the new one
export const removeOldKeyHolders = async (io, room) => {
  const channel = roomChannel(room.id);

  for (const roomSocket of await io.fetchSockets()) {
    const isHost = roomSocket.isAuthenticated && roomSocket.userId === room.host_id;
    if (isHost) {
      if (roomSocket.rooms.has(channel)) {
        roomSocket.emit(SOCKET_EVENTS.ROOM_KEY_CHANGED, { roomId: room.id, roomKey: room.unique_key });
      }
    } else if (roomSocket.rooms.has(channel) || (roomSocket.isGuest && roomSocket.guestRoomId === room.id)) {
      removeFromRoom(roomSocket, room.id, 'keyChanged');
    }
  }

  await broadcastParticipants(io, room.id);
};

// A guest's character was taken back on another device: the device that had it is out
export const removeCharacterHolders = async (io, roomId, characterId) => {
  let removed = false;
  for (const roomSocket of await io.fetchSockets()) {
    if (roomSocket.isGuest && roomSocket.guestRoomId === roomId && roomSocket.characterId === characterId) {
      removeFromRoom(roomSocket, roomId, 'characterTaken');
      removed = true;
    }
  }

  if (removed) await broadcastParticipants(io, roomId);
};

// The account's sessions ended (its password changed, or it was deleted): its connections end
// too. The page that made the change has a new session or none.
export const endUserConnections = async (io, userId) => {
  for (const userSocket of await io.fetchSockets()) {
    if (userSocket.isAuthenticated && userSocket.userId === userId) {
      userSocket.emit(SOCKET_EVENTS.SESSION_ENDED);
      userSocket.disconnect(true);
    }
  }
};

// Loads the room and checks that this socket belongs to its host
const getRoomIfHost = async (socket, roomId) => {
  if (!roomId || !socket.isAuthenticated) return null;
  const room = await roomService.getRoomById(roomId);
  return room && room.host_id === socket.userId ? room : null;
};

export const handleSceneChange = async (socket, io, data = {}) => {
  try {
    const roomId = parseRoomId(data.roomId);
    const { sceneId, subsceneId } = data;

    logger.debug('Scene change request received:', { roomId, sceneId, subsceneId, userId: socket.userId });

    if (!roomId || !isShortString(sceneId, MAX_ID_LENGTH) || !isShortString(subsceneId, MAX_ID_LENGTH)) {
      emitError(socket, 'Room ID, scene ID, and subscene ID are required');
      return;
    }

    const room = await getRoomIfHost(socket, roomId);
    if (!room) {
      logger.warn('Non-host attempted to change scene:', { userId: socket.userId, roomId });
      emitError(socket, 'Only the host can change scenes');
      return;
    }

    // Update room config with current scene
    const config = await roomService.changeRoomConfig(roomId, (stored) => {
      stored.currentSceneId = sceneId;
      stored.currentSubsceneId = subsceneId;
    });

    // Players only get the scenes they may see
    await emitPerViewer(io, roomId, room.host_id, SOCKET_EVENTS.SCENE_UPDATE, (viewer) => ({
      sceneId,
      subsceneId,
      scenes: viewer.isHost ? config.scenes : filterScenesForPlayer(config.scenes)
    }));

    logger.info('Scene changed successfully:', { roomId, sceneId, subsceneId, userId: socket.userId });
  } catch (error) {
    logger.error('Scene change error:', error);
    emitError(socket, 'Failed to change scene');
  }
};

export const handleCurrentSceneUpdate = async (socket, io, data = {}) => {
  try {
    const roomId = parseRoomId(data.roomId);
    const { sceneId, subsceneId } = data;

    logger.debug('Current scene update request:', { roomId, sceneId, subsceneId, userId: socket.userId });

    if (!roomId || !isShortString(sceneId, MAX_ID_LENGTH) || !isShortString(subsceneId, MAX_ID_LENGTH)) {
      emitError(socket, 'Room ID, scene ID, and subscene ID are required');
      return;
    }

    const room = await getRoomIfHost(socket, roomId);
    if (!room) {
      logger.warn('Non-host attempted to update current scene:', { userId: socket.userId, roomId });
      emitError(socket, 'Only the host can update current scene');
      return;
    }

    io.to(roomChannel(roomId)).emit(SOCKET_EVENTS.CURRENT_SCENE_UPDATE, {
      sceneId,
      subsceneId
    });

    logger.debug('Current scene updated:', { roomId, sceneId, subsceneId });
  } catch (error) {
    logger.error('Current scene update error:', error);
    emitError(socket, 'Failed to update current scene');
  }
};

export const handleSceneListUpdate = async (socket, io, data = {}) => {
  try {
    const roomId = parseRoomId(data.roomId);
    const { scenes } = data;

    logger.debug('Scene list update request:', { roomId, scenesCount: scenes?.length, userId: socket.userId });

    if (!roomId || !Array.isArray(scenes)) {
      emitError(socket, 'Room ID and scenes are required');
      return;
    }

    const room = await getRoomIfHost(socket, roomId);
    if (!room) {
      logger.warn('Non-host attempted to update scene list:', { userId: socket.userId, roomId });
      emitError(socket, 'Only the host can update scene list');
      return;
    }

    // Players only get the scenes they may see
    await emitPerViewer(io, roomId, room.host_id, SOCKET_EVENTS.SCENE_LIST_UPDATE, (viewer) => ({
      scenes: viewer.isHost ? scenes : filterScenesForPlayer(scenes)
    }));

    logger.info('Scene list updated:', { roomId, scenesCount: scenes.length });
  } catch (error) {
    logger.error('Scene list update error:', error);
    emitError(socket, 'Failed to update scene list');
  }
};

// TODO: Add handlers for:
// - Token movement
// - Chat messages
// - Character updates
// - Map/image sharing
