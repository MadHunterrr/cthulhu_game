// Images are files on disk, not database data:
//   room images (scene pictures, backgrounds): <uploadsDir>/rooms/<roomId>/<32 hex digits>.<ext>
//   character portraits:                       <uploadsDir>/rooms/<roomId>/portraits/<32 hex digits>.<ext>
//   handout pictures:                          <uploadsDir>/rooms/<roomId>/handouts/<32 hex digits>.<ext>
// served at /uploads/rooms/<roomId>/... A character belongs to one room and is deleted with it,
// so deleting a room's folder takes everything. The database holds only the addresses.
// Names are random, so a player can open only the images whose address the server gave them
// (hidden scenes are never sent).

import { promises as fs } from 'fs';
import path from 'path';
import crypto from 'crypto';
import { config } from '../config.js';
import db from '../db/index.js';
import { logger } from '../utils/logger.js';

export const UPLOADS_URL = '/uploads';
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_IMAGES_PER_ROOM = 200; // of each kind

// A file nothing uses is deleted once it is this old. The wait keeps an image that was
// just uploaded and is not saved yet: a room image is saved right away, a portrait only
// when its sheet is saved, which may be much later.
export const UNUSED_IMAGE_TTL_MS = 60 * 60 * 1000;
export const UNUSED_PORTRAIT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const PLACES = {
  room: { folder: '', ttlMs: UNUSED_IMAGE_TTL_MS },
  portrait: { folder: 'portraits', ttlMs: UNUSED_PORTRAIT_TTL_MS },
  handout: { folder: 'handouts', ttlMs: UNUSED_IMAGE_TTL_MS }
};

const FILE_NAME = /^[0-9a-f]{32}\.(png|jpg|gif|webp|avif|bmp|svg)$/;

export class ImageError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

const roomsDir = () => path.join(config.uploadsDir, 'rooms');
const roomDir = (roomId) => path.join(roomsDir(), String(roomId));
const placeDir = (place, roomId) => path.join(roomDir(roomId), PLACES[place].folder);
const placeUrl = (place, roomId) =>
  `${UPLOADS_URL}/rooms/${roomId}/${PLACES[place].folder ? `${PLACES[place].folder}/` : ''}`;

const imageName = (place, roomId, value) => {
  const prefix = placeUrl(place, roomId);
  if (typeof value !== 'string' || !value.startsWith(prefix)) return null;
  const name = value.slice(prefix.length);
  return FILE_NAME.test(name) ? name : null;
};

// The file name, if value is the address of one of this room's images / portraits
export const roomImageName = (roomId, value) => imageName('room', roomId, value);
export const portraitName = (roomId, value) => imageName('portrait', roomId, value);
export const handoutImageName = (roomId, value) => imageName('handout', roomId, value);

const ascii = (buffer, start, end) => buffer.toString('latin1', start, end);

// The image format, recognized by the file's first bytes (never by its name or by
// the type the browser claims). Only formats browsers show in <img>; no SVG uploads.
export const detectImageType = (buffer) => {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpg';
  if (ascii(buffer, 0, 6) === 'GIF87a' || ascii(buffer, 0, 6) === 'GIF89a') return 'gif';
  if (ascii(buffer, 0, 4) === 'RIFF' && ascii(buffer, 8, 12) === 'WEBP') return 'webp';
  if (ascii(buffer, 4, 8) === 'ftyp' && ['avif', 'avis'].includes(ascii(buffer, 8, 12))) return 'avif';
  if (ascii(buffer, 0, 2) === 'BM') return 'bmp';
  return null;
};

const writeImage = async (place, roomId, buffer, ext) => {
  const dir = placeDir(place, roomId);
  await fs.mkdir(dir, { recursive: true });

  const name = `${crypto.randomBytes(16).toString('hex')}.${ext}`;
  // Written under a temporary dot-name (never served), then renamed: no half-written images
  const temporary = path.join(dir, `.${name}.tmp`);
  await fs.writeFile(temporary, buffer);
  await fs.rename(temporary, path.join(dir, name));

  return `${placeUrl(place, roomId)}${name}`;
};

// The files (not folders) in a place
const listFiles = async (place, roomId) => {
  try {
    const entries = await fs.readdir(placeDir(place, roomId), { withFileTypes: true });
    return entries.filter((entry) => entry.isFile()).map((entry) => entry.name);
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
};

// Deletes the files of a place that aren't in usedNames, once they are older than ttlMs
const prune = async (place, roomId, usedNames, ttlMs = PLACES[place].ttlMs) => {
  const now = Date.now();
  let removed = 0;

  for (const name of await listFiles(place, roomId)) {
    if (usedNames.has(name)) continue;

    const file = path.join(placeDir(place, roomId), name);
    const stat = await fs.stat(file).catch(() => null);
    if (!stat || now - stat.mtimeMs < ttlMs) continue;

    await fs.unlink(file).catch(() => {});
    removed++;
  }

  return removed;
};

const saveUpload = async (place, roomId, buffer, getUsedNames) => {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new ImageError('No image received', 400);
  }
  if (buffer.length > MAX_IMAGE_BYTES) {
    throw new ImageError('Image is too large', 413);
  }

  const type = detectImageType(buffer);
  if (!type) {
    throw new ImageError('Unsupported image type', 415);
  }

  if ((await listFiles(place, roomId)).length >= MAX_IMAGES_PER_ROOM) {
    await prune(place, roomId, await getUsedNames());
    if ((await listFiles(place, roomId)).length >= MAX_IMAGES_PER_ROOM) {
      throw new ImageError('Too many images in this room', 409);
    }
  }

  return writeImage(place, roomId, buffer, type);
};

// ---------------------------------------------------------------------------
// Where images sit in the stored data
// ---------------------------------------------------------------------------

// The places in a room config that hold an image
const roomImageFields = (roomConfig) => {
  const fields = [];
  if (!roomConfig || typeof roomConfig !== 'object') return fields;

  if ('backgroundImage' in roomConfig) {
    fields.push({ holder: roomConfig, key: 'backgroundImage' });
  }
  for (const scene of Array.isArray(roomConfig.scenes) ? roomConfig.scenes : []) {
    for (const subscene of Array.isArray(scene?.subScenes) ? scene.subScenes : []) {
      if (subscene && typeof subscene === 'object' && 'resource' in subscene) {
        fields.push({ holder: subscene, key: 'resource' });
      }
    }
  }
  return fields;
};

// The portrait of a character sheet
const portraitFields = (characterData) => {
  const info = characterData?.investigatorInfo;
  return info && typeof info === 'object' && !Array.isArray(info) && 'portrait' in info
    ? [{ holder: info, key: 'portrait' }]
    : [];
};

export const portraitOf = (characterData) => portraitFields(characterData)[0]?.holder.portrait ?? '';

export const referencedImageNames = (roomId, roomConfig) =>
  new Set(roomImageFields(roomConfig).map(({ holder, key }) => roomImageName(roomId, holder[key])).filter(Boolean));

const sameNames = (a, b) => a.size === b.size && [...a].every((name) => b.has(name));

export const imagesChanged = (roomId, previousConfig, roomConfig) =>
  !sameNames(referencedImageNames(roomId, previousConfig), referencedImageNames(roomId, roomConfig));

// "data:image/png;base64,...." -> { mime, bytes }
const parseImageDataUrl = (value) => {
  if (typeof value !== 'string' || !value.startsWith('data:image/')) return null;

  const comma = value.indexOf(',');
  if (comma < 0 || comma > 100) return null;

  const header = value.slice(5, comma).toLowerCase();
  if (!header.endsWith(';base64')) return null;

  return { mime: header.slice(0, -';base64'.length), bytes: Buffer.from(value.slice(comma + 1), 'base64') };
};

const looksLikeSvg = (bytes) => /<svg[\s>]/i.test(bytes.toString('utf8', 0, Math.min(bytes.length, 4096)));

// Moves images embedded as data URLs (how they were stored before) into files, in place.
// Inline data that isn't a recognizable image is left as it is. Returns how many were moved.
const storeInline = async (place, roomId, fields) => {
  const stored = new Map(); // same picture used twice: one file
  let moved = 0;

  for (const { holder, key } of fields) {
    const inline = parseImageDataUrl(holder[key]);
    if (!inline) continue;

    // SVG only from old data: served with scripts disabled (see app.js)
    const type = detectImageType(inline.bytes) ||
      (inline.mime === 'image/svg+xml' && looksLikeSvg(inline.bytes) ? 'svg' : null);
    if (!type) continue;

    const hash = crypto.createHash('sha256').update(inline.bytes).digest('hex');
    if (!stored.has(hash)) {
      stored.set(hash, await writeImage(place, roomId, inline.bytes, type));
    }
    holder[key] = stored.get(hash);
    moved++;
  }

  return moved;
};

// Clears image fields that hold neither one of this room's images of that kind nor old
// inline image data (external addresses would let anyone track the players).
// Returns how many were cleared.
const dropForeign = (place, roomId, fields) => {
  let dropped = 0;

  for (const { holder, key } of fields) {
    const value = holder[key];
    if (value === '' || imageName(place, roomId, value) || parseImageDataUrl(value)) continue;
    holder[key] = '';
    dropped++;
  }

  return dropped;
};

// ---------------------------------------------------------------------------
// Room images
// ---------------------------------------------------------------------------

// Saves an image the host uploaded and returns its address.
// roomConfig: the room's current config (unused files are cleared first if the room is full).
export const saveUploadedImage = (roomId, buffer, roomConfig) =>
  saveUpload('room', roomId, buffer, () => referencedImageNames(roomId, roomConfig));

export const storeInlineImages = (roomId, roomConfig) => storeInline('room', roomId, roomImageFields(roomConfig));
export const dropForeignImages = (roomId, roomConfig) => dropForeign('room', roomId, roomImageFields(roomConfig));

// Deletes the room's image files its config doesn't use, once they are older than ttlMs.
// Returns how many were deleted.
export const pruneRoomImages = (roomId, roomConfig, { ttlMs } = {}) =>
  prune('room', roomId, referencedImageNames(roomId, roomConfig), ttlMs);

export const pruneRoomImagesSafe = (roomId, roomConfig) =>
  pruneRoomImages(roomId, roomConfig).catch((error) => logger.error('Failed to delete unused room images:', { roomId, error }));

// ---------------------------------------------------------------------------
// Portraits
// ---------------------------------------------------------------------------

// Names of the portrait files the room's characters use
const roomPortraitNames = async (roomId) => {
  const { rows } = await db.query(
    `SELECT character_data->'investigatorInfo'->>'portrait' AS portrait FROM characters WHERE room_id = $1`,
    [roomId]
  );
  return new Set(rows.map((row) => portraitName(roomId, row.portrait)).filter(Boolean));
};

// Saves an uploaded portrait and returns its address (to put into the sheet)
export const saveUploadedPortrait = (roomId, buffer) =>
  saveUpload('portrait', roomId, buffer, () => roomPortraitNames(roomId));

// Before a sheet is stored: an inline portrait (from an old page) becomes a file, and a portrait
// that is not one of this room's portrait files is cleared. Changes characterData in place.
export const preparePortrait = async (roomId, characterData) => {
  await storeInline('portrait', roomId, portraitFields(characterData));
  if (dropForeign('portrait', roomId, portraitFields(characterData))) {
    logger.warn('Character sheet: cleared a portrait that is not an uploaded file', { roomId });
  }
  return characterData;
};

// A portrait of one room as a file of another (a character copied or moved there). Returns the
// new address, or '' if url is not one of the first room's portraits or its file is gone.
export const copyPortraitTo = async (fromRoomId, toRoomId, url) => {
  const name = portraitName(fromRoomId, url);
  if (!name) return '';
  if (fromRoomId === toRoomId) return url;
  const buffer = await fs.readFile(path.join(placeDir('portrait', fromRoomId), name)).catch(() => null);
  return buffer ? writeImage('portrait', toRoomId, buffer, name.slice(name.lastIndexOf('.') + 1)) : '';
};

export const pruneRoomPortraits = async (roomId, { ttlMs } = {}) =>
  prune('portrait', roomId, await roomPortraitNames(roomId), ttlMs);

export const pruneRoomPortraitsSafe = (roomId) =>
  pruneRoomPortraits(roomId).catch((error) => logger.error('Failed to delete unused portraits:', { roomId, error }));

// ---------------------------------------------------------------------------
// Handout pictures
// ---------------------------------------------------------------------------

// Names of the picture files the room's handouts use
const roomHandoutImageNames = async (roomId) => {
  const { rows } = await db.query('SELECT image FROM handouts WHERE room_id = $1', [roomId]);
  return new Set(rows.map((row) => handoutImageName(roomId, row.image)).filter(Boolean));
};

// Saves a picture the host uploaded for a handout and returns its address
export const saveUploadedHandoutImage = (roomId, buffer) =>
  saveUpload('handout', roomId, buffer, () => roomHandoutImageNames(roomId));

export const pruneHandoutImages = async (roomId, { ttlMs } = {}) =>
  prune('handout', roomId, await roomHandoutImageNames(roomId), ttlMs);

export const pruneHandoutImagesSafe = (roomId) =>
  pruneHandoutImages(roomId).catch((error) => logger.error('Failed to delete unused handout pictures:', { roomId, error }));

// Before a handout is stored from an archive: an inline picture becomes a file of the room, and
// anything else that is not one of its handout pictures is cleared. Changes handout in place.
export const prepareHandoutImage = async (roomId, handout) => {
  const fields = [{ holder: handout, key: 'image' }];
  await storeInline('handout', roomId, fields);
  dropForeign('handout', roomId, fields);
  if (typeof handout.image !== 'string') handout.image = '';
  return handout;
};

// ---------------------------------------------------------------------------
// Archives (see archive.service.js): images as data URLs
// ---------------------------------------------------------------------------

const MIME_TYPES = {
  png: 'image/png',
  jpg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  bmp: 'image/bmp',
  svg: 'image/svg+xml'
};

// One of the room's images as a data URL, or '' if url is not one of them or its file is gone
export const imageAsDataUrl = async (place, roomId, url) => {
  const name = imageName(place, roomId, url);
  if (!name) return '';
  const buffer = await fs.readFile(path.join(placeDir(place, roomId), name)).catch(() => null);
  if (!buffer) return '';
  return `data:${MIME_TYPES[name.slice(name.lastIndexOf('.') + 1)]};base64,${buffer.toString('base64')}`;
};

const inlineFields = async (place, roomId, fields) => {
  const read = new Map(); // the same picture used twice is read once
  for (const { holder, key } of fields) {
    const url = holder[key];
    if (!read.has(url)) read.set(url, await imageAsDataUrl(place, roomId, url));
    holder[key] = read.get(url);
  }
};

// The room config's images (in place) and a sheet's portrait as data URLs
export const inlineRoomImages = (roomId, roomConfig) => inlineFields('room', roomId, roomImageFields(roomConfig));
export const inlinePortrait = (roomId, characterData) => inlineFields('portrait', roomId, portraitFields(characterData));

// ---------------------------------------------------------------------------
// Whole rooms
// ---------------------------------------------------------------------------

export const removeRoomImages = (roomId) =>
  fs.rm(roomDir(roomId), { recursive: true, force: true });

// Same as removeRoomImages, logging instead of failing (the room itself is already gone)
export const removeRoomImagesSafe = (roomId) =>
  removeRoomImages(roomId).catch((error) => logger.error('Failed to delete room images:', { roomId, error }));

// Runs move(stored value) on one row under a row lock (no save can slip in between) and
// writes the value back if move() changed something
const moveRowImages = async (table, column, id, move) => {
  const client = await db.getClient();

  try {
    await client.query('BEGIN');
    const { rows } = await client.query(`SELECT * FROM ${table} WHERE id = $1 FOR UPDATE`, [id]);
    const row = rows[0];

    const moved = row ? await move(row) : 0;
    if (moved) {
      await client.query(`UPDATE ${table} SET ${column} = $1 WHERE id = $2`, [row[column], id]);
    }

    await client.query('COMMIT');
    return moved;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
};

// query selects the ids of the rows to move; idName labels them in the log
const moveAll = async (label, idName, query, moveOne) => {
  const { rows } = await db.query(query);
  for (const { id } of rows) {
    try {
      const moved = await moveOne(id);
      if (moved) logger.info(`${label} moved from the database to files:`, { [idName]: id, images: moved });
    } catch (error) {
      logger.error(`Failed to move ${label.toLowerCase()} to files:`, { [idName]: id, error });
    }
  }
};

// On server start: moves images still stored in the database to files, deletes the folders
// of rooms that no longer exist (e.g. deleted with their world) and unused files.
export const prepareRoomImages = async () => {
  await fs.mkdir(roomsDir(), { recursive: true });

  await moveAll(
    'Room images', 'roomId',
    `SELECT id FROM rooms WHERE position('data:image/' in config::text) > 0 ORDER BY id`,
    (id) => moveRowImages('rooms', 'config', id, (room) => storeInlineImages(room.id, room.config))
  );
  await moveAll(
    'Portrait', 'characterId',
    `SELECT id FROM characters WHERE character_data->'investigatorInfo'->>'portrait' LIKE 'data:image/%' ORDER BY id`,
    (id) => moveRowImages('characters', 'character_data', id,
      (character) => storeInline('portrait', character.room_id, portraitFields(character.character_data)))
  );

  const { rows: rooms } = await db.query('SELECT id, config FROM rooms');
  const configs = new Map(rooms.map((room) => [String(room.id), room.config]));

  for (const folder of await fs.readdir(roomsDir())) {
    if (!configs.has(folder)) {
      await fs.rm(path.join(roomsDir(), folder), { recursive: true, force: true });
      logger.info('Deleted images of a removed room:', { roomId: folder });
    } else {
      await pruneRoomImages(folder, configs.get(folder));
      await pruneRoomPortraits(folder);
    }
  }
};
