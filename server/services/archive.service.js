// Archives: a room, or a whole world, as one JSON file the host keeps or carries to another
// server. It holds each room's scenes, characters and handouts, with their pictures as data
// URLs. Rolls, chat and the fight are not kept, nor who plays whom: imported characters are
// the host's NPCs, and tokens on maps start over.
//
// { format: 'cthulhu-vtt-archive', version: 1, exportedAt, world: { name } | null,
//   rooms: [{ name, config, characters: [{ ref, type, data }],
//             handouts: [{ title, body, image, everyone, recipients: [character ref] }] }] }
import * as roomService from './room.service.js';
import * as worldService from './world.service.js';
import * as handoutService from './handout.service.js';
import * as imageService from './image.service.js';
import { logger } from '../utils/logger.js';

export const ARCHIVE_FORMAT = 'cthulhu-vtt-archive';
export const ARCHIVE_VERSION = 1;
// The largest archive the server reads (pictures make most of it)
export const MAX_ARCHIVE_SIZE = '100mb';
export const MAX_ARCHIVE_ROOMS = 50;
export const MAX_ARCHIVE_CHARACTERS = 500;
const MAX_NAME_LENGTH = 100;

// An archive the server cannot import; the message is for the host
export class ArchiveError extends Error {}

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

const subscenesOf = (config) =>
  (Array.isArray(config?.scenes) ? config.scenes : [])
    .flatMap((scene) => (Array.isArray(scene?.subScenes) ? scene.subScenes : []))
    .filter(isPlainObject);

// Tokens stand for the players of the room they were placed in
const clearTokens = (config) => {
  for (const subscene of subscenesOf(config)) subscene.playerPositions = [];
};

const exportRoom = async (room) => {
  const config = structuredClone(isPlainObject(room.config) ? room.config : {});
  await imageService.inlineRoomImages(room.id, config);
  clearTokens(config);

  const characters = [];
  for (const character of await roomService.getRoomCharacters(room.id)) {
    const data = structuredClone(isPlainObject(character.character_data) ? character.character_data : {});
    await imageService.inlinePortrait(room.id, data);
    characters.push({ ref: character.id, type: character.character_type, data });
  }

  const handouts = [];
  for (const handout of await handoutService.getRoomHandouts(room.id)) {
    handouts.push({
      title: handout.title,
      body: handout.body,
      image: await imageService.imageAsDataUrl('handout', room.id, handout.image),
      everyone: handout.everyone,
      recipients: handout.recipients
    });
  }

  return { name: room.name, config, characters, handouts };
};

// rooms: room rows (with their configs); world: the world they are, or null for one room
export const exportRooms = async (rooms, world = null) => {
  const exported = [];
  for (const room of rooms) exported.push(await exportRoom(room));
  return {
    format: ARCHIVE_FORMAT,
    version: ARCHIVE_VERSION,
    exportedAt: new Date().toISOString(),
    world: world ? { name: world.name } : null,
    rooms: exported
  };
};

const nameOf = (value, fallback) => {
  const name = typeof value === 'string' ? value.trim() : '';
  return name && [...name].length <= MAX_NAME_LENGTH ? name : fallback;
};

// At most length characters (the database counts characters, not UTF-16 units)
const shorten = (text, length) => Array.from(text).slice(0, length).join('');

// Throws ArchiveError if this is not an archive the server can import
export const checkArchive = (archive) => {
  if (!isPlainObject(archive) || archive.format !== ARCHIVE_FORMAT) {
    throw new ArchiveError('This is not a room or world archive');
  }
  if (archive.version !== ARCHIVE_VERSION) {
    throw new ArchiveError('This archive comes from another version of the site');
  }
  if (!Array.isArray(archive.rooms) || archive.rooms.length === 0) {
    throw new ArchiveError('The archive has no rooms');
  }
  if (archive.rooms.length > MAX_ARCHIVE_ROOMS) {
    throw new ArchiveError('The archive has too many rooms');
  }
  for (const room of archive.rooms) {
    const fine = isPlainObject(room) &&
      (room.characters === undefined || (Array.isArray(room.characters) && room.characters.length <= MAX_ARCHIVE_CHARACTERS)) &&
      (room.handouts === undefined || (Array.isArray(room.handouts) && room.handouts.length <= handoutService.MAX_HANDOUTS_PER_ROOM));
    if (!fine) throw new ArchiveError('The archive is damaged');
  }
};

// Creates one room of the archive; created gets the room as soon as it exists, so that a
// failure later can take it away again
const importRoom = async (source, hostId, worldId, created) => {
  const room = await roomService.createRoom(nameOf(source.name, 'Imported room'), hostId, worldId);
  created.push(room);

  if (isPlainObject(source.config)) {
    const config = source.config;
    if (!Array.isArray(config.scenes) || config.scenes.length === 0) config.scenes = room.config?.scenes ?? [];
    await imageService.storeInlineImages(room.id, config);
    imageService.dropForeignImages(room.id, config);
    clearTokens(config);
    await roomService.replaceRoomConfig(room.id, config);
  }

  // Character refs of the archive -> the new characters' ids (handouts' recipients)
  const ids = new Map();
  for (const character of source.characters ?? []) {
    if (!isPlainObject(character?.data)) continue;
    const data = await imageService.preparePortrait(room.id, character.data);
    // Nobody here plays the archive's characters: they come as the host's NPCs
    const row = await roomService.createCharacter(room.id, hostId, data, 'npc');
    if (Number.isInteger(character.ref)) ids.set(character.ref, row.id);
  }

  for (const handout of source.handouts ?? []) {
    if (!isPlainObject(handout)) continue;
    const title = typeof handout.title === 'string' ? shorten(handout.title.trim(), handoutService.MAX_TITLE_LENGTH) : '';
    if (!title) continue;
    const picture = await imageService.prepareHandoutImage(room.id, { image: handout.image });
    const recipients = (Array.isArray(handout.recipients) ? handout.recipients : [])
      .map((ref) => ids.get(ref))
      .filter(Boolean)
      .slice(0, handoutService.MAX_RECIPIENTS);

    await handoutService.createHandout(room.id, {
      title,
      body: typeof handout.body === 'string' ? shorten(handout.body, handoutService.MAX_BODY_LENGTH) : '',
      image: picture.image,
      everyone: handout.everyone === true,
      recipients
    });
  }

  return room;
};

// Imports an archive as the host's: into the world worldId (one of theirs, checked by the
// caller), or else into a new world if the archive is of a world, or as rooms of no world.
// Nothing stays of an import that fails half way. Returns { world (new, or null), rooms }.
export const importArchive = async (archive, { hostId, worldId = null }) => {
  checkArchive(archive);

  let createdWorld = null;
  let targetWorldId = worldId;
  if (targetWorldId === null && isPlainObject(archive.world)) {
    createdWorld = await worldService.createWorld(nameOf(archive.world.name, 'Imported world'), hostId);
    targetWorldId = createdWorld.id;
  }

  const rooms = [];
  try {
    for (const source of archive.rooms) {
      await importRoom(source, hostId, targetWorldId, rooms);
    }
  } catch (error) {
    for (const room of rooms) {
      await roomService.deleteRoom(room.id, hostId).catch(() => {});
      await imageService.removeRoomImagesSafe(room.id);
    }
    if (createdWorld) await worldService.deleteWorld(createdWorld.id, hostId).catch(() => {});
    throw error;
  }

  logger.info('Archive imported:', { hostId, worldId: targetWorldId, rooms: rooms.length });
  return { world: createdWorld, rooms };
};
