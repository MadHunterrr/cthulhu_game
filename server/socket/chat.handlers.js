import * as chatService from '../services/chat.service.js';
import * as roomService from '../services/room.service.js';
import { logger } from '../utils/logger.js';
import { SOCKET_EVENTS } from '../utils/constants.js';
import { emitPerViewer, roomChannel } from './broadcast.js';
import { emitError, isId, roomOfEvent } from './common.js';

// The room's chat: { roomId, body, to } where to (a whisper) is { userId } for an account in
// the room or { characterId } for a guest in it. A whisper reaches only its sender and the one
// it is for (all their pages in the room).

// The participant a whisper is for, with the name the room knows them by: { userId | characterId,
// name }, or null if they are not in the room
const whisperTarget = async (io, room, to) => {
  if (!to || typeof to !== 'object') return null;

  if (to.userId !== undefined) {
    if (!isId(to.userId)) return null;
    const isMember = to.userId === room.host_id || await roomService.isUserInRoom(room.id, to.userId);
    if (!isMember) return null;
    const participants = await roomService.getRoomParticipantsWithAnonymous(room.id, []);
    const participant = participants.find((p) => p.id === to.userId);
    return participant ? { userId: to.userId, name: participant.username } : null;
  }

  if (to.characterId !== undefined) {
    if (!isId(to.characterId)) return null;
    // A guest is in the room while connected
    const sockets = await io.in(roomChannel(room.id)).fetchSockets();
    const guest = sockets.find((s) => s.isGuest && s.characterId === to.characterId);
    return guest ? { characterId: to.characterId, name: guest.username } : null;
  }

  return null;
};

export const handleChatSend = async (socket, io, data = {}) => {
  try {
    const target = await roomOfEvent(socket, data);
    if (!target) return;
    const { room } = target;

    const body = typeof data.body === 'string' ? data.body.trim() : '';
    if (!body || body.length > chatService.MAX_MESSAGE_LENGTH) {
      emitError(socket, 'Invalid message');
      return;
    }

    let to = null;
    if (data.to !== undefined && data.to !== null) {
      to = await whisperTarget(io, room, data.to);
      if (!to) {
        emitError(socket, 'They are not in this room');
        return;
      }
    }

    const message = await chatService.saveMessage({
      roomId: room.id,
      userId: socket.isAuthenticated ? socket.userId : null,
      characterId: socket.isGuest ? socket.characterId : null,
      username: socket.username,
      body,
      to
    });

    if (message.to) {
      await emitPerViewer(io, room.id, room.host_id, SOCKET_EVENTS.CHAT_MESSAGE,
        (viewer) => (chatService.canRead(message, viewer) ? message : null));
    } else {
      io.to(roomChannel(room.id)).emit(SOCKET_EVENTS.CHAT_MESSAGE, message);
    }
  } catch (error) {
    logger.error('Chat message error:', error);
    emitError(socket, 'Failed to send the message');
  }
};

// The host clears the chat for everyone
export const handleChatClear = async (socket, io, data = {}) => {
  try {
    const target = await roomOfEvent(socket, data);
    if (!target) return;
    if (!target.isHost) {
      emitError(socket, 'Only the host can clear the chat');
      return;
    }
    await chatService.clearChat(target.room.id);
    io.to(roomChannel(target.room.id)).emit(SOCKET_EVENTS.CHAT_CLEARED, { roomId: target.room.id });
  } catch (error) {
    logger.error('Chat clear error:', error);
    emitError(socket, 'Failed to clear the chat');
  }
};
