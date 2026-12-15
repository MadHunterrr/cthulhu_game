import express from 'express';
import * as roomService from '../services/room.service.js';
import * as imageService from '../services/image.service.js';
import { HTTP_STATUS } from '../utils/constants.js';
import { logger } from '../utils/logger.js';

// What the room routes share: reading ids, the caller's access to a room and its characters,
// and uploaded images

export const parseId = (value) => {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
};

export const isPlainObject = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

export const sendError = (res, status, error, extra = {}) => res.status(status).json({ error, ...extra });

// Loads the room from :roomId and checks that the caller belongs to it.
// Sets req.room and req.viewer = { isHost, userId, characterId }.
export const loadRoomAccess = async (req, res, next) => {
  try {
    const roomId = parseId(req.params.roomId);
    const room = roomId ? await roomService.getRoomById(roomId) : null;
    if (!room) {
      return sendError(res, HTTP_STATUS.NOT_FOUND, 'Room not found');
    }

    if (req.guest) {
      if (req.guest.roomId !== room.id) {
        return sendError(res, HTTP_STATUS.FORBIDDEN, 'Access denied');
      }
      req.viewer = { isHost: false, userId: null, characterId: req.guest.characterId };
    } else {
      const isHost = room.host_id === req.user.id;
      if (!isHost && !(await roomService.isUserInRoom(room.id, req.user.id))) {
        return sendError(res, HTTP_STATUS.FORBIDDEN, 'Access denied');
      }
      req.viewer = { isHost, userId: req.user.id, characterId: null };
    }

    req.room = room;
    next();
  } catch (error) {
    logger.error('Room access check error:', error);
    sendError(res, HTTP_STATUS.INTERNAL_SERVER_ERROR, 'Failed to check room access');
  }
};

export const requireHost = (req, res, next) => {
  if (!req.viewer?.isHost) {
    return sendError(res, HTTP_STATUS.FORBIDDEN, 'Only the host can do this');
  }
  next();
};

// Loads :characterId of the room into req.character; the host may edit any character
// in the room, a player only their own
export const loadEditableCharacter = async (req, res, next) => {
  try {
    const characterId = parseId(req.params.characterId);
    const character = characterId
      ? await roomService.getCharacterInRoom(characterId, req.room.id)
      : null;
    if (!character) {
      return sendError(res, HTTP_STATUS.NOT_FOUND, 'Character not found');
    }

    const isOwner = req.guest
      ? req.guest.characterId === character.id
      : character.user_id === req.user.id;
    if (!req.viewer.isHost && !isOwner) {
      return sendError(res, HTTP_STATUS.FORBIDDEN, 'Access denied');
    }

    req.character = character;
    next();
  } catch (error) {
    logger.error('Character access check error:', error);
    sendError(res, HTTP_STATUS.INTERNAL_SERVER_ERROR, 'Failed to check character access');
  }
};

// An uploaded image: the file itself is the request body (see image.service.js)
const rawImageBody = express.raw({ type: () => true, limit: imageService.MAX_IMAGE_BYTES });
export const readImageBody = (req, res, next) => rawImageBody(req, res, (error) => {
  if (!error) return next();
  if (error.type === 'entity.too.large') return sendError(res, 413, 'Image is too large');
  sendError(res, HTTP_STATUS.BAD_REQUEST, 'Invalid upload');
});

export const sendImageError = (res, error, logLabel) => {
  if (error instanceof imageService.ImageError) {
    return sendError(res, error.status, error.message);
  }
  logger.error(logLabel, error);
  sendError(res, HTTP_STATUS.INTERNAL_SERVER_ERROR, 'Failed to save image');
};
