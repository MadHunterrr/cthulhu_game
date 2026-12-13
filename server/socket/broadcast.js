import { logger } from '../utils/logger.js';
import { characterViewFor } from '../services/visibility.service.js';

export const roomChannel = (roomId) => `room:${roomId}`;

export const viewerForSocket = (socket, hostId) => ({
  isHost: Boolean(socket.isAuthenticated && socket.userId != null && socket.userId === hostId),
  userId: socket.isAuthenticated ? socket.userId : null,
  characterId: socket.isGuest ? socket.characterId : null
});

// Sends each socket in the room its own payload, built from what that socket may see.
export const emitPerViewer = async (io, roomId, hostId, event, buildPayload) => {
  const sockets = await io.in(roomChannel(roomId)).fetchSockets();
  for (const socket of sockets) {
    socket.emit(event, buildPayload(viewerForSocket(socket, hostId)));
  }
};

export const broadcastCharacter = async (io, room, event, character) => {
  try {
    await emitPerViewer(io, room.id, room.host_id, event, (viewer) => ({
      character: characterViewFor(character, viewer)
    }));
  } catch (error) {
    logger.error(`Failed to broadcast ${event}:`, error);
  }
};
