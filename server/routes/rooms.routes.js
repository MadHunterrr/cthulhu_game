import express from 'express';
import * as roomService from '../services/room.service.js';
import * as worldService from '../services/world.service.js';
import * as imageService from '../services/image.service.js';
import * as archiveService from '../services/archive.service.js';
import { authenticateToken, authenticateUserOrGuest } from '../middleware/auth.middleware.js';
import { HTTP_STATUS, SOCKET_EVENTS } from '../utils/constants.js';
import { logger } from '../utils/logger.js';
import { getIO, closeRoomSafe, removeOldKeyHoldersSafe, removeCharacterHoldersSafe } from '../socket/index.js';
import { broadcastCharacter, emitPerViewer, roomChannel } from '../socket/broadcast.js';
import { signGuestToken, verifyToken, isGuestPayload } from '../utils/tokens.js';
import { limits, requestAddress, sendTooManyAttempts } from '../utils/rateLimit.js';
import { guestTokenOwns } from '../services/session.service.js';
import {
  characterViewFor,
  filterConfigForPlayer,
  filterRoomForViewer,
  mergePlayerCharacterUpdate,
  playerScenesUpdate
} from '../services/visibility.service.js';
import { validateChanges, applyChanges } from '../utils/characterChanges.js';
import {
  isPlainObject, loadEditableCharacter, loadRoomAccess, parseId, readImageBody, requireHost, sendError, sendImageError
} from '../middleware/room.middleware.js';

const router = express.Router();

const MAX_NICKNAME_LENGTH = 30;
const MAX_ROOM_NAME_LENGTH = 100;
// Guest tokens a page may send as proof of owning a character (see guestTokensOf)
const MAX_GUEST_TOKENS = 20;
const MAX_TOKEN_LENGTH = 2000;
const CHARACTER_TYPES = ['player', 'npc'];

// A room key is the room's password, so wrong keys are limited per address (see
// utils/rateLimit.js). Counts the attempt and returns the address, whose attempt is given
// back once the key turns out right; or answers 429 and returns null.
const takeRoomKeyAttempt = (req, res) => {
  const address = requestAddress(req);
  const attempt = limits.roomKey.take(address);
  if (!attempt.allowed) {
    logger.warn('Room key attempts limit reached:', { address });
    sendTooManyAttempts(res, attempt.retryAfter);
    return null;
  }
  return address;
};

const broadcastCharacterSafe = (room, event, character) => {
  try {
    return broadcastCharacter(getIO(), room, event, character);
  } catch (error) {
    logger.error(`Failed to broadcast ${event}:`, error);
  }
};

// The guest tokens a page keeps for this nickname, from every key the room had (guestTokens),
// or one (guestToken, as pages sent before keys could change)
const guestTokensOf = (body) => {
  const tokens = Array.isArray(body?.guestTokens) ? body.guestTokens.slice(0, MAX_GUEST_TOKENS) : [];
  if (body?.guestToken) tokens.unshift(body.guestToken);
  return tokens.filter((token) => typeof token === 'string' && token.length > 0 && token.length <= MAX_TOKEN_LENGTH);
};

// The guest's own character with this nickname, if one of the guest's tokens proves it.
// A token from before the room's key changed still does, so that guests come back to their
// characters with the new key; one from before the character moved to another device doesn't.
const findOwnGuestCharacter = async (guestTokens, roomId, nickname) => {
  for (const guestToken of guestTokens) {
    let payload;
    try {
      payload = verifyToken(guestToken);
    } catch {
      continue;
    }
    if (!isGuestPayload(payload) || payload.roomId !== roomId) continue;

    const character = await roomService.getCharacterInRoom(payload.characterId, roomId);
    if (character && character.user_id === null &&
        character.character_data?.investigatorInfo?.name === nickname &&
        guestTokenOwns(payload, character)) {
      return character;
    }
  }
  return null;
};

const isNicknameTaken = async (room, nickname) => {
  const roomId = room.id;
  if (await roomService.findCharacterByName(roomId, nickname)) return true;
  // The name the host took in the room
  if (room.host_display_name === nickname) return true;

  const participants = await roomService.getRoomParticipants(roomId);
  if (participants.some((participant) => participant.username === nickname)) return true;

  // A name taken in the room itself (the host's, see user:updateName)
  try {
    const roomSockets = await getIO().in(roomChannel(roomId)).fetchSockets();
    return roomSockets.some((roomSocket) => roomSocket.username === nickname);
  } catch (error) {
    logger.error('Failed to check names in the room:', error);
    return false;
  }
};

// ---------------------------------------------------------------------------
// Public routes
// ---------------------------------------------------------------------------

// Get room info by unique key (no auth required)
router.get('/key/:roomKey', async (req, res) => {
  const address = takeRoomKeyAttempt(req, res);
  if (!address) return;

  try {
    const room = await roomService.getRoomByKey(req.params.roomKey);

    if (!room) {
      return sendError(res, HTTP_STATUS.NOT_FOUND, 'Room not found');
    }
    limits.roomKey.giveBack(address);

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
    sendError(res, HTTP_STATUS.INTERNAL_SERVER_ERROR, 'Failed to retrieve room');
  }
});

// Join a room as a guest by key. Returns the guest's character and a guest token
// that proves ownership of it. A nickname already used in the room can only be
// reclaimed with that character's guest token, or, on another device, once the host
// let it be taken back (see roomService.releaseGuestCharacter).
router.post('/key/:roomKey/guest', async (req, res) => {
  try {
    const nickname = typeof req.body?.nickname === 'string' ? req.body.nickname.trim() : '';
    if (!nickname || nickname.length > MAX_NICKNAME_LENGTH) {
      return sendError(res, HTTP_STATUS.BAD_REQUEST,
        `Nickname must be between 1 and ${MAX_NICKNAME_LENGTH} characters`);
    }

    const address = takeRoomKeyAttempt(req, res);
    if (!address) return;

    // Before the key is read: the token is issued as of this moment, so a key changed
    // meanwhile ends it too (see session.service.js)
    const keyCheckedAt = Date.now();
    const room = await roomService.getRoomByKey(req.params.roomKey);
    if (!room) {
      return sendError(res, HTTP_STATUS.NOT_FOUND, 'Room not found');
    }
    limits.roomKey.giveBack(address);

    let character = await findOwnGuestCharacter(guestTokensOf(req.body), room.id, nickname);
    let created = false;
    let takenBack = false;

    if (!character) {
      // The character is this device's from the moment its token is issued
      character = await roomService.takeReleasedCharacter(room.id, nickname, new Date(keyCheckedAt));
      takenBack = Boolean(character);
    }

    if (!character) {
      if (await isNicknameTaken(room, nickname)) {
        return sendError(res, HTTP_STATUS.CONFLICT, 'This nickname is already taken in this room',
          { code: 'NICKNAME_TAKEN' });
      }
      character = await roomService.createAnonymousCharacter(room.id, nickname);
      created = true;
    }

    const guestToken = signGuestToken({ roomId: room.id, characterId: character.id, nickname, issuedAt: keyCheckedAt });

    if (created) {
      await broadcastCharacterSafe(room, 'character:created', character);
    }
    if (takenBack) {
      await removeCharacterHoldersSafe(room.id, character.id);
    }

    res.json({
      room: {
        id: room.id,
        name: room.name,
        unique_key: room.unique_key,
        created_at: room.created_at
      },
      character: characterViewFor(character, { isHost: false, userId: null, characterId: character.id }),
      guestToken
    });
  } catch (error) {
    logger.error('Guest join error:', error);
    sendError(res, HTTP_STATUS.INTERNAL_SERVER_ERROR, 'Failed to join room');
  }
});

// ---------------------------------------------------------------------------
// Routes for registered users and room guests
// ---------------------------------------------------------------------------

// Characters in the room, filtered by what the caller may see
router.get('/:roomId/characters', authenticateUserOrGuest, loadRoomAccess, async (req, res) => {
  try {
    const characters = await roomService.getRoomCharacters(req.room.id);
    res.json({
      characters: characters.map((character) => characterViewFor(character, req.viewer))
    });
  } catch (error) {
    logger.error('Get room characters error:', error);
    sendError(res, HTTP_STATUS.INTERNAL_SERVER_ERROR, 'Failed to get characters');
  }
});

// Update a character: the host may edit any character in the room,
// a player only their own
router.put('/:roomId/characters/:characterId', authenticateUserOrGuest, loadRoomAccess, loadEditableCharacter, async (req, res) => {
  try {
    const { character } = req;

    // Either { changes }: only the fields the user changed, applied to the stored sheet,
    // or { characterData }: a whole new sheet
    const { changes, characterData } = req.body;
    if (changes !== undefined) {
      const changesError = validateChanges(changes);
      if (changesError) {
        return sendError(res, HTTP_STATUS.BAD_REQUEST, changesError);
      }
    } else if (!isPlainObject(characterData)) {
      return sendError(res, HTTP_STATUS.BAD_REQUEST, 'Character data must be an object');
    }

    const { isHost } = req.viewer;

    // Built from the sheet as stored at the moment of saving, not as it was when loaded above
    let previousPortrait = '';
    const updatedCharacter = await roomService.updateCharacterFromStored(character.id, (stored) => {
      previousPortrait = imageService.portraitOf(stored.character_data);
      const incoming = changes !== undefined
        ? applyChanges(stored.character_data, changes)
        : characterData;
      const data = isHost ? incoming : mergePlayerCharacterUpdate(stored.character_data, incoming);
      return imageService.preparePortrait(req.room.id, data);
    });

    // The file of a replaced portrait goes (after a while: see image.service.js)
    if (imageService.portraitOf(updatedCharacter.character_data) !== previousPortrait) {
      imageService.pruneRoomPortraitsSafe(req.room.id);
    }

    await broadcastCharacterSafe(req.room, 'character:updated', updatedCharacter);

    res.json({
      message: 'Character updated successfully',
      character: characterViewFor(updatedCharacter, req.viewer)
    });
  } catch (error) {
    logger.error('Update character error:', error);
    sendError(res, HTTP_STATUS.INTERNAL_SERVER_ERROR, 'Failed to update character');
  }
});

// Upload a portrait for a character (the host, or the character's player).
// Answers with its address, to put into the sheet; the sheet's save stores it.
router.post('/:roomId/characters/:characterId/portrait', authenticateUserOrGuest, loadRoomAccess, loadEditableCharacter, readImageBody, async (req, res) => {
  try {
    const url = await imageService.saveUploadedPortrait(req.room.id, req.body);
    res.status(HTTP_STATUS.CREATED).json({ url });
  } catch (error) {
    sendImageError(res, error, 'Upload portrait error:');
  }
});

// Room config, with hidden scenes removed for players
router.get('/:roomId/config', authenticateUserOrGuest, loadRoomAccess, async (req, res) => {
  const config = req.room.config;
  res.json({
    config: req.viewer.isHost ? config : filterConfigForPlayer(config),
    revision: req.room.config_revision
  });
});

// ---------------------------------------------------------------------------
// Routes for registered users only
// ---------------------------------------------------------------------------
router.use(authenticateToken);

// Get or create authenticated player character
router.get('/:roomId/characters/my-character', loadRoomAccess, async (req, res) => {
  try {
    const { character, created } = await roomService.getOrCreatePlayerCharacter(
      req.room.id,
      req.user.id,
      req.user.username
    );

    if (created) {
      await broadcastCharacterSafe(req.room, 'character:created', character);
    }

    res.json({
      character: characterViewFor(character, req.viewer)
    });
  } catch (error) {
    logger.error('Get or create player character error:', error);
    sendError(res, HTTP_STATUS.INTERNAL_SERVER_ERROR, 'Failed to get character');
  }
});

// Create a new character (player or NPC; only the host creates NPCs)
router.post('/:roomId/characters', loadRoomAccess, async (req, res) => {
  try {
    const { characterData, characterType = 'player' } = req.body;

    if (!CHARACTER_TYPES.includes(characterType)) {
      return sendError(res, HTTP_STATUS.BAD_REQUEST, 'Invalid character type');
    }

    if (!isPlainObject(characterData)) {
      return sendError(res, HTTP_STATUS.BAD_REQUEST, 'Character data must be an object');
    }

    if (characterType === 'npc' && !req.viewer.isHost) {
      return sendError(res, HTTP_STATUS.FORBIDDEN, 'Only the host can create NPCs');
    }

    // Players create their own character under their username
    const dataToSave = await imageService.preparePortrait(req.room.id, req.viewer.isHost
      ? characterData
      : mergePlayerCharacterUpdate({ investigatorInfo: { name: req.user.username } }, characterData));

    const character = await roomService.createCharacter(
      req.room.id,
      req.user.id,
      dataToSave,
      characterType
    );

    await broadcastCharacterSafe(req.room, 'character:created', character);

    res.json({
      message: 'Character created successfully',
      character: characterViewFor(character, req.viewer)
    });
  } catch (error) {
    logger.error('Create character error:', error);

    if (error.code === '23505') {
      return sendError(res, HTTP_STATUS.CONFLICT, 'You already have a character in this room');
    }

    sendError(res, HTTP_STATUS.INTERNAL_SERVER_ERROR, 'Failed to create character');
  }
});

// Lets the guest who plays this character take it back on another device: with the room's
// key and the nickname alone, for an hour (host only, guests' characters only). The device
// that has it now is out once it is taken.
router.post('/:roomId/characters/:characterId/release', loadRoomAccess, requireHost, async (req, res) => {
  try {
    const characterId = parseId(req.params.characterId);
    const character = characterId
      ? await roomService.releaseGuestCharacter(characterId, req.room.id)
      : null;
    if (!character) {
      return sendError(res, HTTP_STATUS.NOT_FOUND, 'No guest character to release');
    }

    logger.info('Guest character released:', { roomId: req.room.id, characterId: character.id });
    res.json({ reclaimUntil: character.reclaim_until });
  } catch (error) {
    logger.error('Release character error:', error);
    sendError(res, HTTP_STATUS.INTERNAL_SERVER_ERROR, 'Failed to release the character');
  }
});

// Delete character (host only)
router.delete('/:roomId/characters/:characterId', loadRoomAccess, requireHost, async (req, res) => {
  try {
    const characterId = parseId(req.params.characterId);
    const character = characterId
      ? await roomService.getCharacterInRoom(characterId, req.room.id)
      : null;
    if (!character) {
      return sendError(res, HTTP_STATUS.NOT_FOUND, 'Character not found');
    }

    await roomService.deleteCharacter(character.id);
    imageService.pruneRoomPortraitsSafe(req.room.id);

    try {
      getIO().to(roomChannel(req.room.id)).emit('character:deleted', {
        characterId: character.id
      });
    } catch (error) {
      logger.error('Failed to broadcast character deletion:', error);
    }

    res.json({
      message: 'Character deleted successfully'
    });
  } catch (error) {
    logger.error('Delete character error:', error);
    sendError(res, HTTP_STATUS.INTERNAL_SERVER_ERROR, 'Failed to delete character');
  }
});

const MAX_CHARACTER_NAME_LENGTH = 100;

// The other room of a character's copy or move (body.targetRoomId): one of the host's rooms in
// the same world; for a copy, the room itself too. Null (after answering) if it is not one.
const targetRoomOf = async (req, res, { allowSame }) => {
  const targetRoomId = parseId(req.body?.targetRoomId);
  if (!targetRoomId) {
    sendError(res, HTTP_STATUS.BAD_REQUEST, 'Invalid room');
    return null;
  }
  if (targetRoomId === req.room.id) {
    if (allowSame) return req.room;
    sendError(res, HTTP_STATUS.BAD_REQUEST, 'Choose another room');
    return null;
  }
  const target = await roomService.getRoomById(targetRoomId);
  if (!target || target.host_id !== req.user.id) {
    sendError(res, HTTP_STATUS.NOT_FOUND, 'Room not found');
    return null;
  }
  if (!req.room.world_id || target.world_id !== req.room.world_id) {
    sendError(res, HTTP_STATUS.BAD_REQUEST, 'The rooms are not in the same world');
    return null;
  }
  return target;
};

// The character of :characterId, or null (after answering)
const roomCharacterOf = async (req, res) => {
  const characterId = parseId(req.params.characterId);
  const character = characterId ? await roomService.getCharacterInRoom(characterId, req.room.id) : null;
  if (!character) sendError(res, HTTP_STATUS.NOT_FOUND, 'Character not found');
  return character;
};

// A copy of a character as an NPC (the host's), in this room or another room of its world.
// { targetRoomId, name } (name: the copy's, optional)
router.post('/:roomId/characters/:characterId/copy', loadRoomAccess, requireHost, async (req, res) => {
  try {
    const character = await roomCharacterOf(req, res);
    if (!character) return;
    const target = await targetRoomOf(req, res, { allowSame: true });
    if (!target) return;

    const name = typeof req.body.name === 'string' ? req.body.name.trim() : '';
    if (name.length > MAX_CHARACTER_NAME_LENGTH) return sendError(res, HTTP_STATUS.BAD_REQUEST, 'Invalid character name');

    const data = structuredClone(character.character_data || {});
    if (!isPlainObject(data.investigatorInfo)) data.investigatorInfo = {};
    if (name) data.investigatorInfo.name = name;
    data.investigatorInfo.portrait = await imageService.copyPortraitTo(req.room.id, target.id, data.investigatorInfo.portrait);

    const created = await roomService.createCharacter(target.id, req.user.id, data, 'npc');
    await broadcastCharacterSafe(target, 'character:created', created);
    res.status(HTTP_STATUS.CREATED).json({ character: created });
  } catch (error) {
    logger.error('Copy character error:', error);
    sendError(res, HTTP_STATUS.INTERNAL_SERVER_ERROR, 'Failed to copy the character');
  }
});

// Moves a character to another room of its world (the host's). A player's character takes its
// player along; a guest's cannot move (the guest's session is for this room). { targetRoomId }
router.post('/:roomId/characters/:characterId/move', loadRoomAccess, requireHost, async (req, res) => {
  try {
    const character = await roomCharacterOf(req, res);
    if (!character) return;
    if (character.user_id === null && character.character_type === 'player') {
      return sendError(res, HTTP_STATUS.BAD_REQUEST, 'A guest\'s character cannot move');
    }
    const target = await targetRoomOf(req, res, { allowSame: false });
    if (!target) return;

    const data = structuredClone(character.character_data || {});
    if (isPlainObject(data.investigatorInfo)) {
      data.investigatorInfo.portrait = await imageService.copyPortraitTo(req.room.id, target.id, data.investigatorInfo.portrait);
    }

    let moved;
    try {
      moved = await roomService.moveCharacter(character.id, target.id, data);
    } catch (error) {
      if (error.code === '23505') return sendError(res, HTTP_STATUS.CONFLICT, 'They already have a character in that room');
      throw error;
    }
    if (!moved) return sendError(res, HTTP_STATUS.NOT_FOUND, 'Character not found');

    imageService.pruneRoomPortraitsSafe(req.room.id);
    try {
      getIO().to(roomChannel(req.room.id)).emit('character:deleted', { characterId: character.id });
    } catch (error) {
      logger.error('Failed to broadcast a character move:', error);
    }
    await broadcastCharacterSafe(target, 'character:created', moved);
    res.json({ character: moved });
  } catch (error) {
    logger.error('Move character error:', error);
    sendError(res, HTTP_STATUS.INTERNAL_SERVER_ERROR, 'Failed to move the character');
  }
});

// Create a new room
router.post('/', async (req, res) => {
  try {
    // firstSceneNames (optional): { scene, subScene }, the first scene's names in the page's language
    const { worldId, firstSceneNames } = req.body;
    const name = typeof req.body.name === 'string' ? req.body.name.trim() : '';

    if (!name) {
      return sendError(res, HTTP_STATUS.BAD_REQUEST, 'Room name is required');
    }
    // As the rooms table holds them; an emoji is one character
    if ([...name].length > MAX_ROOM_NAME_LENGTH) {
      return sendError(res, HTTP_STATUS.BAD_REQUEST, `Room name must be at most ${MAX_ROOM_NAME_LENGTH} characters`);
    }

    let targetWorldId = null;
    if (worldId !== undefined && worldId !== null) {
      targetWorldId = parseId(worldId);
      const world = targetWorldId ? await worldService.getWorldById(targetWorldId).catch(() => null) : null;
      if (!world || world.host_id !== req.user.id) {
        return sendError(res, HTTP_STATUS.FORBIDDEN, 'You can only add rooms to your own worlds');
      }
    }

    const room = await roomService.createRoom(name, req.user.id, targetWorldId, firstSceneNames);

    res.status(HTTP_STATUS.CREATED).json({
      message: 'Room created successfully',
      room
    });
  } catch (error) {
    logger.error('Room creation error:', error);
    sendError(res, HTTP_STATUS.INTERNAL_SERVER_ERROR, 'Failed to create room');
  }
});

// Get user's rooms (where they are host)
router.get('/my-rooms', async (req, res) => {
  try {
    const rooms = await roomService.getRoomsByHost(req.user.id);

    res.json({ rooms });
  } catch (error) {
    logger.error('Get rooms error:', error);
    sendError(res, HTTP_STATUS.INTERNAL_SERVER_ERROR, 'Failed to retrieve rooms');
  }
});

// Get room by ID (participants only)
router.get('/:roomId', loadRoomAccess, async (req, res) => {
  try {
    const participants = await roomService.getRoomParticipants(req.room.id);

    res.json({
      room: filterRoomForViewer(req.room, req.viewer.isHost),
      participants
    });
  } catch (error) {
    logger.error('Get room error:', error);
    sendError(res, HTTP_STATUS.INTERNAL_SERVER_ERROR, 'Failed to retrieve room');
  }
});

// Join a room. Users who are not yet participants must know the room key.
router.post('/:roomId/join', async (req, res) => {
  try {
    const roomId = parseId(req.params.roomId);
    const room = roomId ? await roomService.getRoomById(roomId) : null;

    if (!room) {
      return sendError(res, HTTP_STATUS.NOT_FOUND, 'Room not found');
    }

    const alreadyJoined = await roomService.isUserInRoom(room.id, req.user.id);
    if (!alreadyJoined) {
      const address = takeRoomKeyAttempt(req, res);
      if (!address) return;

      const roomKey = typeof req.body?.roomKey === 'string' ? req.body.roomKey.toUpperCase() : '';
      if (roomKey !== room.unique_key) {
        return sendError(res, HTTP_STATUS.FORBIDDEN, 'A valid room key is required to join this room');
      }
      limits.roomKey.giveBack(address);
    }

    const participant = await roomService.joinRoom(room.id, req.user.id);

    res.json({
      message: 'Joined room successfully',
      participant
    });
  } catch (error) {
    logger.error('Join room error:', error);

    if (error.message === 'Room not found') {
      return sendError(res, HTTP_STATUS.NOT_FOUND, error.message);
    }

    sendError(res, HTTP_STATUS.INTERNAL_SERVER_ERROR, 'Failed to join room');
  }
});

// Leave a room
router.post('/:roomId/leave', async (req, res) => {
  try {
    const roomId = parseId(req.params.roomId);
    if (!roomId) {
      return sendError(res, HTTP_STATUS.NOT_FOUND, 'Room not found');
    }

    await roomService.leaveRoom(roomId, req.user.id);

    res.json({
      message: 'Left room successfully'
    });
  } catch (error) {
    logger.error('Leave room error:', error);
    sendError(res, HTTP_STATUS.INTERNAL_SERVER_ERROR, 'Failed to leave room');
  }
});

// A new room key (host only). Whoever came in with the old key is out: guests and players
// come back with the new one, to their own characters (see roomService.changeRoomKey).
router.post('/:roomId/key', loadRoomAccess, requireHost, async (req, res) => {
  try {
    const room = await roomService.changeRoomKey(req.room.id);
    if (!room) {
      return sendError(res, HTTP_STATUS.NOT_FOUND, 'Room not found');
    }

    await removeOldKeyHoldersSafe(room);

    res.json({ roomKey: room.unique_key });
  } catch (error) {
    logger.error('Change room key error:', error);
    sendError(res, HTTP_STATUS.INTERNAL_SERVER_ERROR, 'Failed to change the room key');
  }
});

// The room as one file: scenes, characters and handouts, pictures included (host only; see
// services/archive.service.js). Imported with POST /api/worlds/import.
router.get('/:roomId/export', loadRoomAccess, requireHost, async (req, res) => {
  try {
    res.json(await archiveService.exportRooms([req.room]));
  } catch (error) {
    logger.error('Export room error:', error);
    sendError(res, HTTP_STATUS.INTERNAL_SERVER_ERROR, 'Failed to export the room');
  }
});

// Upload an image for the room (host only): the file itself is the request body.
// Answers with its address, to put into the config.
router.post('/:roomId/images', loadRoomAccess, requireHost, readImageBody, async (req, res) => {
  try {
    const config = await roomService.getRoomConfig(req.room.id);
    const url = await imageService.saveUploadedImage(req.room.id, req.body, config);
    res.status(HTTP_STATUS.CREATED).json({ url });
  } catch (error) {
    sendImageError(res, error, 'Upload room image error:');
  }
});

// Update room config (host only)
router.put('/:roomId/config', loadRoomAccess, requireHost, async (req, res) => {
  try {
    const { config, revision } = req.body;

    if (!isPlainObject(config)) {
      return sendError(res, HTTP_STATUS.BAD_REQUEST, 'Config must be an object');
    }
    // The revision the page's copy came from (see replaceRoomConfig); pages from before
    // revisions existed send none (or null)
    const hasRevision = revision !== undefined && revision !== null;
    if (hasRevision && !(Number.isInteger(revision) && revision >= 0)) {
      return sendError(res, HTTP_STATUS.BAD_REQUEST, 'Invalid config revision');
    }

    // Images come as addresses of uploaded files; pages opened before the move to files
    // may still send them inline, as data URLs
    await imageService.storeInlineImages(req.room.id, config);
    if (imageService.dropForeignImages(req.room.id, config)) {
      logger.warn('Room config: cleared images that are not uploaded files', { roomId: req.room.id });
    }

    let saved;
    try {
      saved = await roomService.replaceRoomConfig(req.room.id, config, revision ?? null);
    } catch (error) {
      if (!(error instanceof roomService.ConfigConflictError)) throw error;
      // Another of the host's pages saved in between: this page reloads the config first
      return sendError(res, HTTP_STATUS.CONFLICT, 'The room was changed on another page',
        { code: 'CONFIG_CONFLICT', revision: error.revision });
    }
    const { previousConfig, room } = saved;

    // Files of replaced or removed images go (after a while: see pruneRoomImages)
    if (imageService.imagesChanged(room.id, previousConfig, config)) {
      imageService.pruneRoomImagesSafe(room.id, config);
    }

    // Players get renamed, added, removed or re-imaged scenes and dice right away
    const update = playerScenesUpdate(previousConfig, config);
    if (update) {
      try {
        await emitPerViewer(getIO(), room.id, room.host_id, SOCKET_EVENTS.SCENES_UPDATE, (viewer) =>
          viewer.isHost ? null : { ...update, updatedAt: room.updated_at }
        );
      } catch (broadcastError) {
        logger.error('Failed to broadcast scenes update:', broadcastError);
      }
    }

    // The host's other pages in the room (another device, another tab) fetch the new config
    try {
      await emitPerViewer(getIO(), room.id, room.host_id, SOCKET_EVENTS.ROOM_CONFIG_CHANGED, (viewer) =>
        viewer.isHost ? { roomId: room.id, revision: room.config_revision } : null
      );
    } catch (broadcastError) {
      logger.error('Failed to tell the host about the config change:', broadcastError);
    }

    // The host already has the config: don't send it (and its images) back
    res.json({
      message: 'Config updated successfully',
      updatedAt: room.updated_at,
      revision: room.config_revision
    });
  } catch (error) {
    logger.error('Update room config error:', error);
    sendError(res, HTTP_STATUS.INTERNAL_SERVER_ERROR, 'Failed to update config');
  }
});

// Delete room (host only)
router.delete('/:roomId', async (req, res) => {
  try {
    const roomId = parseId(req.params.roomId);
    if (!roomId) {
      return sendError(res, HTTP_STATUS.NOT_FOUND, 'Room not found');
    }

    await roomService.deleteRoom(roomId, req.user.id);
    await closeRoomSafe(roomId);
    await imageService.removeRoomImagesSafe(roomId);

    res.json({
      message: 'Room deleted successfully'
    });
  } catch (error) {
    logger.error('Delete room error:', error);

    if (error.message === 'Only the host can delete the room') {
      return sendError(res, HTTP_STATUS.FORBIDDEN, error.message);
    }

    if (error.message === 'Room not found') {
      return sendError(res, HTTP_STATUS.NOT_FOUND, error.message);
    }

    sendError(res, HTTP_STATUS.INTERNAL_SERVER_ERROR, 'Failed to delete room');
  }
});

export default router;
