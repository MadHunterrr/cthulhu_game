import * as roomService from '../services/room.service.js';
import { SOCKET_EVENTS } from '../utils/constants.js';
import { roomChannel } from './broadcast.js';

// What the socket handlers share: reading ids and the room an event is for

export const parseRoomId = (value) => {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
};

export const isShortString = (value, maxLength) =>
  typeof value === 'string' && value.length > 0 && value.length <= maxLength;

export const isWholeNumber = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;

export const isId = (value) => isWholeNumber(value, 1, Number.MAX_SAFE_INTEGER);

export const emitError = (socket, message, extra = {}) => socket.emit(SOCKET_EVENTS.ERROR, { message, ...extra });

export const isInRoom = (socket, roomId) => roomId !== null && socket.rooms.has(roomChannel(roomId));

// The room an event targets: the one named in the event (or the socket's
// current room), but only if this socket has actually joined it.
export const resolveRoomId = (socket, data) => {
  const roomId = parseRoomId(data?.roomId ?? socket.currentRoom);
  return isInRoom(socket, roomId) ? roomId : null;
};

export const isSocketHost = async (socket, roomId) => {
  if (!socket.isAuthenticated) return false;
  const room = await roomService.getRoomById(roomId);
  return Boolean(room && room.host_id === socket.userId);
};

// The room an event is for, loaded, and whether this socket is its host: { room, isHost }.
// Null (with an error sent to the socket) if the socket is not in it or it is gone.
export const roomOfEvent = async (socket, data) => {
  const roomId = resolveRoomId(socket, data);
  if (!roomId) {
    emitError(socket, 'You are not in this room');
    return null;
  }
  const room = await roomService.getRoomById(roomId);
  if (!room) {
    emitError(socket, 'Room not found');
    return null;
  }
  return { room, isHost: Boolean(socket.isAuthenticated && room.host_id === socket.userId) };
};

// Whether this socket plays the character: a player's own, or the guest's
export const ownsCharacter = (socket, character) => (socket.isGuest
  ? character.id === socket.characterId
  : Boolean(socket.isAuthenticated && character.user_id === socket.userId));

// A character of the room this socket may act for: any for the host, otherwise only its own.
// Returns { character } or { error }.
export const characterOfRoom = async (socket, room, isHost, characterId, notYours = 'You can only roll for your own character') => {
  if (!isId(characterId)) return { error: 'Invalid character' };
  const character = await roomService.getCharacterInRoom(characterId, room.id);
  if (!character) return { error: 'Character not found' };
  if (!isHost && !ownsCharacter(socket, character)) return { error: notYours };
  return { character };
};

export const characterName = (character) => character?.character_data?.investigatorInfo?.name || '';
