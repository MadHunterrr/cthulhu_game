import express from 'express';
import * as handoutService from '../services/handout.service.js';
import * as imageService from '../services/image.service.js';
import * as roomService from '../services/room.service.js';
import { authenticateUserOrGuest } from '../middleware/auth.middleware.js';
import {
  isPlainObject, loadRoomAccess, parseId, readImageBody, requireHost, sendError, sendImageError
} from '../middleware/room.middleware.js';
import { HTTP_STATUS, SOCKET_EVENTS } from '../utils/constants.js';
import { logger } from '../utils/logger.js';
import { getIO } from '../socket/index.js';
import { roomChannel, viewerForSocket } from '../socket/broadcast.js';

// A room's handouts, at /api/rooms/:roomId/handouts. Players get those shown to them, the host
// all of them; the host makes, changes and removes them. Pages in the room hear of each change:
// a player gets handout:shown (isNew: just shown to them) or handout:hidden, the host's pages
// handouts:changed.

const router = express.Router({ mergeParams: true });
router.use(authenticateUserOrGuest, loadRoomAccess);

// What pages in the room hear after a change (before, after: the handout's rows, or null)
const tellRoom = async (room, before, after) => {
  try {
    const io = getIO();
    const byUser = await handoutService.playerCharacterIdsByUser(room.id);
    for (const socket of await io.in(roomChannel(room.id)).fetchSockets()) {
      const viewer = viewerForSocket(socket, room.host_id);
      if (viewer.isHost) {
        socket.emit(SOCKET_EVENTS.HANDOUTS_CHANGED, { roomId: room.id });
        continue;
      }
      const characterIds = handoutService.viewerCharacterIds(viewer, byUser);
      const was = Boolean(before && handoutService.isShownTo(before, characterIds));
      const is = Boolean(after && handoutService.isShownTo(after, characterIds));
      if (is) {
        socket.emit(SOCKET_EVENTS.HANDOUT_SHOWN, { roomId: room.id, handout: handoutService.handoutView(after, false), isNew: !was });
      } else if (was) {
        socket.emit(SOCKET_EVENTS.HANDOUT_HIDDEN, { roomId: room.id, handoutId: before.id });
      }
    }
  } catch (error) {
    logger.error('Failed to tell the room about a handout:', error);
  }
};

// The fields of a handout from the request: { fields } or { error }
const readHandout = async (req) => {
  const body = isPlainObject(req.body) ? req.body : {};
  const title = typeof body.title === 'string' ? body.title.trim() : '';
  const text = typeof body.body === 'string' ? body.body : '';
  const image = typeof body.image === 'string' ? body.image : '';
  const everyone = body.everyone === true;
  const recipients = Array.isArray(body.recipients) ? [...new Set(body.recipients)] : [];

  if (!title || title.length > handoutService.MAX_TITLE_LENGTH) return { error: 'Invalid handout title' };
  if (text.length > handoutService.MAX_BODY_LENGTH) return { error: 'Handout text is too long' };
  if (image && !imageService.handoutImageName(req.room.id, image)) return { error: 'Invalid handout picture' };
  if (recipients.length > handoutService.MAX_RECIPIENTS || !recipients.every((id) => Number.isInteger(id) && id > 0)) {
    return { error: 'Invalid handout recipients' };
  }
  if (recipients.length) {
    // Players' characters of this room only
    const players = new Set((await roomService.getRoomCharacters(req.room.id))
      .filter((character) => character.character_type === 'player')
      .map((character) => character.id));
    if (!recipients.every((id) => players.has(id))) return { error: 'Invalid handout recipients' };
  }
  return { fields: { title, body: text, image, everyone, recipients } };
};

router.get('/', async (req, res) => {
  try {
    const rows = await handoutService.getRoomHandouts(req.room.id);
    if (req.viewer.isHost) {
      return res.json({ handouts: rows.map((row) => handoutService.handoutView(row, true)) });
    }
    const characterIds = handoutService.viewerCharacterIds(req.viewer, await handoutService.playerCharacterIdsByUser(req.room.id));
    res.json({
      handouts: rows.filter((row) => handoutService.isShownTo(row, characterIds)).map((row) => handoutService.handoutView(row, false))
    });
  } catch (error) {
    logger.error('Get handouts error:', error);
    sendError(res, HTTP_STATUS.INTERNAL_SERVER_ERROR, 'Failed to get handouts');
  }
});

// A picture for a handout: answers with its address, to put into the handout
router.post('/images', requireHost, readImageBody, async (req, res) => {
  try {
    const url = await imageService.saveUploadedHandoutImage(req.room.id, req.body);
    res.status(HTTP_STATUS.CREATED).json({ url });
  } catch (error) {
    sendImageError(res, error, 'Upload handout picture error:');
  }
});

router.post('/', requireHost, async (req, res) => {
  try {
    const { fields, error } = await readHandout(req);
    if (error) return sendError(res, HTTP_STATUS.BAD_REQUEST, error);
    if (await handoutService.countRoomHandouts(req.room.id) >= handoutService.MAX_HANDOUTS_PER_ROOM) {
      return sendError(res, HTTP_STATUS.CONFLICT, 'Too many handouts in this room');
    }

    const created = await handoutService.createHandout(req.room.id, fields);
    await tellRoom(req.room, null, created);
    res.status(HTTP_STATUS.CREATED).json({ handout: handoutService.handoutView(created, true) });
  } catch (error) {
    logger.error('Create handout error:', error);
    sendError(res, HTTP_STATUS.INTERNAL_SERVER_ERROR, 'Failed to save the handout');
  }
});

router.put('/:handoutId', requireHost, async (req, res) => {
  try {
    const handoutId = parseId(req.params.handoutId);
    const before = handoutId ? await handoutService.getHandout(req.room.id, handoutId) : null;
    if (!before) return sendError(res, HTTP_STATUS.NOT_FOUND, 'Handout not found');

    const { fields, error } = await readHandout(req);
    if (error) return sendError(res, HTTP_STATUS.BAD_REQUEST, error);

    const updated = await handoutService.updateHandout(req.room.id, handoutId, fields);
    if (!updated) return sendError(res, HTTP_STATUS.NOT_FOUND, 'Handout not found');
    if (before.image !== updated.image) imageService.pruneHandoutImagesSafe(req.room.id);
    await tellRoom(req.room, before, updated);
    res.json({ handout: handoutService.handoutView(updated, true) });
  } catch (error) {
    logger.error('Update handout error:', error);
    sendError(res, HTTP_STATUS.INTERNAL_SERVER_ERROR, 'Failed to save the handout');
  }
});

router.delete('/:handoutId', requireHost, async (req, res) => {
  try {
    const handoutId = parseId(req.params.handoutId);
    const deleted = handoutId ? await handoutService.deleteHandout(req.room.id, handoutId) : null;
    if (!deleted) return sendError(res, HTTP_STATUS.NOT_FOUND, 'Handout not found');
    if (deleted.image) imageService.pruneHandoutImagesSafe(req.room.id);
    await tellRoom(req.room, deleted, null);
    res.json({ message: 'Handout deleted' });
  } catch (error) {
    logger.error('Delete handout error:', error);
    sendError(res, HTTP_STATUS.INTERNAL_SERVER_ERROR, 'Failed to delete the handout');
  }
});

export default router;
