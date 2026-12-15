import db from '../db/index.js';
import { logger } from '../utils/logger.js';
import { USER_ROLES } from '../utils/constants.js';
import fs from 'fs';
import { randomInt } from 'crypto';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load character template
let characterTemplate = null;
try {
  const templatePath = path.join(__dirname, '../../client/character-template.json');
  const templateData = fs.readFileSync(templatePath, 'utf8');
  characterTemplate = JSON.parse(templateData);
} catch (error) {
  logger.error('Failed to load character template:', error);
}

// Generate a unique room key. The key is the room's password: it comes from a secure
// random source, since Math.random's next values can be worked out from earlier ones.
const generateRoomKey = () => {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // Exclude ambiguous characters
  let key = '';
  for (let i = 0; i < 8; i++) {
    key += chars.charAt(randomInt(chars.length));
  }
  return key;
};

// A key no room has. Another room may still take it before this one is saved: the
// column's unique constraint refuses that save.
const unusedRoomKey = async (client) => {
  for (;;) {
    const key = generateRoomKey();
    const taken = await client.query('SELECT 1 FROM rooms WHERE unique_key = $1', [key]);
    if (taken.rows.length === 0) return key;
  }
};

const MAX_FIRST_SCENE_NAME_LENGTH = 100;

// A name the host's page gives the first scene, in its own language, or the default
const firstSceneName = (value, fallback) => {
  const name = typeof value === 'string' ? value.trim() : '';
  return name && name.length <= MAX_FIRST_SCENE_NAME_LENGTH ? name : fallback;
};

// The scene a room starts with: one subscene, which players see and which is current.
// The host's page used to make it up for itself only, so until the host first saved, players
// of a new room saw no scene at all. Same ids the host's page gives that scene; names
// ({ scene, subScene }) come from the page creating the room, so they are in its language.
const firstScenes = (names) => [{
  id: 'default',
  name: firstSceneName(names?.scene, 'Default Scene'),
  isAvailable: true,
  subScenes: [{
    id: 'default',
    name: firstSceneName(names?.subScene, 'Main'),
    isAvailable: true,
    isSelected: true,
    isMap: false,
    playerPositions: [],
    resource: ''
  }]
}];

// Gives rooms that have no scenes their first scene, and keeps the rest of their config
const GIVE_FIRST_SCENES = `
  UPDATE rooms
  SET config = jsonb_set(
    CASE WHEN jsonb_typeof(config) = 'object' THEN config ELSE '{}'::jsonb END,
    '{scenes}', $1::jsonb)
  WHERE coalesce(jsonb_array_length(
    CASE WHEN jsonb_typeof(config->'scenes') = 'array' THEN config->'scenes' END), 0) = 0`;

// Rooms created before rooms got their first scene on the server (run at start)
export const addMissingFirstScenes = async () => {
  const result = await db.query(GIVE_FIRST_SCENES, [JSON.stringify(firstScenes())]);
  if (result.rowCount > 0) {
    logger.info(`Gave ${result.rowCount} room(s) without scenes their first scene`);
  }
};

export const createRoom = async (name, hostId, worldId = null, firstSceneNames = null) => {
  if (!name || !hostId) {
    throw new Error('Room name and host ID are required');
  }

  const client = await db.getClient();

  try {
    await client.query('BEGIN');

    const uniqueKey = await unusedRoomKey(client);

    // Create room: the column's default config, with the first scene (unless that default
    // already has scenes)
    const roomResult = await client.query(
      'INSERT INTO rooms (name, host_id, unique_key, world_id) VALUES ($1, $2, $3, $4) RETURNING *',
      [name, hostId, uniqueKey, worldId]
    );
    const withScenes = await client.query(
      `${GIVE_FIRST_SCENES} AND id = $2 RETURNING *`,
      [JSON.stringify(firstScenes(firstSceneNames)), roomResult.rows[0].id]
    );

    const room = withScenes.rows[0] || roomResult.rows[0];

    // Add host as participant
    await client.query(
      'INSERT INTO room_participants (room_id, user_id, role) VALUES ($1, $2, $3)',
      [room.id, hostId, USER_ROLES.HOST]
    );

    await client.query('COMMIT');

    logger.info('Room created:', { roomId: room.id, name, hostId });
    return room;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

export const getRoomById = async (roomId) => {
  const result = await db.query(
    'SELECT * FROM rooms WHERE id = $1',
    [roomId]
  );

  if (result.rows.length === 0) {
    return null;
  }

  return result.rows[0];
};

export const getRoomByKey = async (uniqueKey) => {
  const result = await db.query(
    'SELECT * FROM rooms WHERE unique_key = $1',
    [uniqueKey.toUpperCase()]
  );

  if (result.rows.length === 0) {
    return null;
  }

  return result.rows[0];
};

export const getRoomsByHost = async (hostId) => {
  const result = await db.query(
    'SELECT * FROM rooms WHERE host_id = $1 ORDER BY created_at DESC',
    [hostId]
  );

  return result.rows;
};

export const joinRoom = async (roomId, userId, role = USER_ROLES.PLAYER) => {
  // Validate room exists
  const room = await getRoomById(roomId);
  if (!room) {
    throw new Error('Room not found');
  }

  // Check if user is already in room
  const existingResult = await db.query(
    'SELECT * FROM room_participants WHERE room_id = $1 AND user_id = $2',
    [roomId, userId]
  );

  if (existingResult.rows.length > 0) {
    return existingResult.rows[0]; // Already joined
  }

  // Add user to room
  const result = await db.query(
    'INSERT INTO room_participants (room_id, user_id, role) VALUES ($1, $2, $3) RETURNING *',
    [roomId, userId, role]
  );

  logger.info('User joined room:', { roomId, userId, role });
  return result.rows[0];
};

export const leaveRoom = async (roomId, userId) => {
  const result = await db.query(
    'DELETE FROM room_participants WHERE room_id = $1 AND user_id = $2 RETURNING *',
    [roomId, userId]
  );

  if (result.rows.length > 0) {
    logger.info('User left room:', { roomId, userId });
  }

  return result.rows[0];
};

export const getRoomParticipants = async (roomId) => {
  const result = await db.query(
    `SELECT u.id, u.username, rp.role, rp.joined_at
     FROM room_participants rp
     JOIN users u ON rp.user_id = u.id
     WHERE rp.room_id = $1
     ORDER BY rp.joined_at ASC`,
    [roomId]
  );

  return result.rows;
};

export const getRoomParticipantsWithAnonymous = async (roomId, activeSockets = []) => {
  // Get database participants (authenticated users). The host goes by the name they took
  // in the room, if any (see setHostDisplayName).
  const result = await db.query(
    `SELECT u.id, CASE WHEN u.id = r.host_id THEN coalesce(r.host_display_name, u.username) ELSE u.username END AS username,
       rp.role, rp.joined_at
     FROM room_participants rp
     JOIN users u ON rp.user_id = u.id
     JOIN rooms r ON r.id = rp.room_id
     WHERE rp.room_id = $1
     ORDER BY rp.joined_at ASC`,
    [roomId]
  );

  const participants = [];

  // Process authenticated users from database
  result.rows.forEach(dbUser => {
    // Check if this user has an active socket connection with a custom name
    const activeSocket = activeSockets.find(s => s.isAuthenticated && s.userId === dbUser.id);
    
    participants.push({
      id: dbUser.id,
      username: activeSocket ? activeSocket.username : dbUser.username, // Use socket name if available
      role: dbUser.role,
      joined_at: dbUser.joined_at,
      isAnonymous: false
    });
  });

  // Add anonymous users from active sockets
  activeSockets.forEach(socketInfo => {
    if (!socketInfo.isAuthenticated) {
      participants.push({
        id: socketInfo.sessionId,
        username: socketInfo.username,
        role: 'guest',
        joined_at: new Date(),
        isAnonymous: true,
        // Whispers to a guest go to the guest's character
        characterId: socketInfo.characterId ?? null
      });
    }
  });

  return participants;
};

export const isUserInRoom = async (roomId, userId) => {
  const result = await db.query(
    'SELECT * FROM room_participants WHERE room_id = $1 AND user_id = $2',
    [roomId, userId]
  );

  return result.rows.length > 0;
};

export const isUserHost = async (roomId, userId) => {
  const result = await db.query(
    'SELECT * FROM room_participants WHERE room_id = $1 AND user_id = $2 AND role = $3',
    [roomId, userId, USER_ROLES.HOST]
  );

  return result.rows.length > 0;
};

// The name the host goes by in this room: it stays when the host's page reloads or the host
// comes back later. null: the account's name.
export const setHostDisplayName = async (roomId, name) => {
  await db.query('UPDATE rooms SET host_display_name = $1 WHERE id = $2', [name, roomId]);
};

// The host's name in the room: the one taken there, or the account's
export const hostNameIn = (room, accountName) => room.host_display_name || accountName;

// Gives the room a new key. Everyone who came in with the old one is out: players are no
// longer participants, and guests' tokens issued before now no longer count (see
// session.service.js). Their characters stay; they come back with the new key.
// Returns the room as saved, or null if there is no such room.
export const changeRoomKey = async (roomId) => {
  const client = await db.getClient();

  try {
    await client.query('BEGIN');
    // Keys are taken one at a time, so that two changes never pick the same unused key
    await client.query('SELECT 1 FROM rooms WHERE id = $1 FOR UPDATE', [roomId]);

    const room = await client.query(
      'UPDATE rooms SET unique_key = $1, key_changed_at = $2 WHERE id = $3 RETURNING *',
      [await unusedRoomKey(client), new Date(), roomId]
    );
    if (room.rows.length === 0) {
      await client.query('ROLLBACK');
      return null;
    }

    await client.query(
      'DELETE FROM room_participants WHERE room_id = $1 AND user_id <> $2',
      [roomId, room.rows[0].host_id]
    );

    await client.query('COMMIT');
    logger.info('Room key changed:', { roomId });
    return room.rows[0];
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
};

export const getRoomConfig = async (roomId) => {
  const result = await db.query(
    'SELECT config FROM rooms WHERE id = $1',
    [roomId]
  );

  if (result.rows.length === 0) {
    throw new Error('Room not found');
  }

  return result.rows[0].config;
};

// Runs write(client, storedConfig, configRevision) on the room's row under a lock, so that
// changes arriving together (the host's save, a token moved, the dice permission) each see
// what the other left
const withLockedConfig = async (roomId, write) => {
  const client = await db.getClient();

  try {
    await client.query('BEGIN');

    const current = await client.query('SELECT config, config_revision FROM rooms WHERE id = $1 FOR UPDATE', [roomId]);
    if (current.rows.length === 0) {
      throw new Error('Room not found');
    }

    const result = await write(client, current.rows[0].config || {}, current.rows[0].config_revision);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
};

// Changes part of the stored config: change(config) edits the config it is given, or returns
// false to leave it as it was. Returns the saved config, or null if nothing changed.
export const changeRoomConfig = (roomId, change) =>
  withLockedConfig(roomId, async (client, config) => {
    if ((await change(config)) === false) return null;

    // clock_timestamp(): taken after the lock, like replaceRoomConfig's
    await client.query('UPDATE rooms SET config = $1, updated_at = clock_timestamp() WHERE id = $2', [config, roomId]);
    return config;
  });

const listOf = (value) => (Array.isArray(value) ? value : []);

// The subscene of the config with these ids, or null
export const findSubscene = (config, sceneId, subsceneId) => {
  const scene = listOf(config?.scenes).find((s) => s?.id === sceneId);
  return listOf(scene?.subScenes).find((ss) => ss?.id === subsceneId) || null;
};

// What the server keeps of the stored config when the host's page saves a whole new one.
// The page holds copies that may be older than what is stored:
// - whether players may roll: only its own button changes it (dice:togglePermission);
// - where tokens stand: tokens move by player:positionUpdate, which the server saves.
// The page still decides which tokens a subscene has (it adds players who join, removes
// those who left), so a token it sends keeps the place stored for it, if there is one.
export const keepServerOwnedFields = (previous, incoming) => {
  const stored = previous || {};

  if (stored.allowClientDiceRolls === undefined) {
    delete incoming.allowClientDiceRolls;
  } else {
    incoming.allowClientDiceRolls = stored.allowClientDiceRolls;
  }

  for (const scene of listOf(incoming.scenes)) {
    for (const subscene of listOf(scene?.subScenes)) {
      const storedPositions = listOf(findSubscene(stored, scene.id, subscene?.id)?.playerPositions);
      if (!Array.isArray(subscene.playerPositions) || storedPositions.length === 0) continue;

      subscene.playerPositions = subscene.playerPositions.map((position) => {
        const saved = storedPositions.find((p) => p?.username === position?.username);
        return saved ? { ...position, x: saved.x, y: saved.y } : position;
      });
    }
  }

  return incoming;
};

// The host's page saved on top of an older config than the stored one: another of the host's
// pages (a second device, a tab left open) saved in between. revision: the stored one.
export class ConfigConflictError extends Error {
  constructor(revision) {
    super('The room was changed on another page');
    this.revision = revision;
  }
}

// Saves a new config from the host's page and returns the one it replaced.
// Fields the server keeps (see keepServerOwnedFields) are written into config itself.
// baseRevision: the config_revision the page's copy came from. If another save came in
// between, nothing is saved and a ConfigConflictError is thrown. Pages from before revisions
// existed send none and are not checked.
// Returns { previousConfig, room } (room: id, host_id, updated_at, config_revision).
export const replaceRoomConfig = (roomId, config, baseRevision = null) =>
  withLockedConfig(roomId, async (client, previousConfig, revision) => {
    if (baseRevision !== null && baseRevision !== revision) {
      throw new ConfigConflictError(revision);
    }

    keepServerOwnedFields(previousConfig, config);

    // clock_timestamp(): taken after the lock, so later saves get later times
    const result = await client.query(
      `UPDATE rooms SET config = $1, updated_at = clock_timestamp(), config_revision = config_revision + 1
       WHERE id = $2 RETURNING id, host_id, updated_at, config_revision`,
      [config, roomId]
    );

    return { previousConfig, room: result.rows[0] };
  });

export const deleteRoom = async (roomId, userId) => {
  // Verify user is the host
  const isHost = await isUserHost(roomId, userId);
  if (!isHost) {
    throw new Error('Only the host can delete the room');
  }

  // Delete the room (CASCADE will handle related records)
  const result = await db.query(
    'DELETE FROM rooms WHERE id = $1 RETURNING *',
    [roomId]
  );

  if (result.rows.length === 0) {
    throw new Error('Room not found');
  }

  logger.info('Room deleted:', { roomId, userId });
  return result.rows[0];
};

// Characters
export const getRoomCharacters = async (roomId) => {
  const result = await db.query(
    'SELECT * FROM characters WHERE room_id = $1 ORDER BY created_at ASC',
    [roomId]
  );

  return result.rows;
};

const buildDefaultCharacterData = (name) => {
  if (characterTemplate) {
    return {
      ...characterTemplate,
      investigatorInfo: {
        ...characterTemplate.investigatorInfo,
        name
      }
    };
  }

  return {
    investigatorInfo: {
      name,
      occupation: '',
      age: '',
      sex: '',
      birthplace: '',
      portrait: ''
    },
    characteristics: {
      strength: { value: 50, half: 25, fifth: 10 },
      constitution: { value: 50, half: 25, fifth: 10 },
      size: { value: 50, half: 25, fifth: 10 },
      dexterity: { value: 50, half: 25, fifth: 10 },
      appearance: { value: 50, half: 25, fifth: 10 },
      intelligence: { value: 50, half: 25, fifth: 10 },
      power: { value: 50, half: 25, fifth: 10 },
      education: { value: 50, half: 25, fifth: 10 }
    },
    skills: {}
  };
};

export const getOrCreatePlayerCharacter = async (roomId, userId, username) => {
  // Check if player character already exists
  const existing = await db.query(
    'SELECT * FROM characters WHERE room_id = $1 AND user_id = $2 AND character_type = $3',
    [roomId, userId, 'player']
  );

  if (existing.rows.length > 0) {
    return { character: existing.rows[0], created: false };
  }

  // Create new player character with username as character name
  const result = await db.query(
    'INSERT INTO characters (room_id, user_id, character_data, character_type) VALUES ($1, $2, $3, $4) RETURNING *',
    [roomId, userId, buildDefaultCharacterData(username), 'player']
  );

  logger.info('Player character auto-created:', { roomId, userId, username, characterId: result.rows[0].id });
  return { character: result.rows[0], created: true };
};

// Any character in the room (player or NPC) whose name equals the given name
export const findCharacterByName = async (roomId, name) => {
  const result = await db.query(
    `SELECT * FROM characters
     WHERE room_id = $1
     AND character_data->'investigatorInfo'->>'name' = $2
     ORDER BY created_at ASC
     LIMIT 1`,
    [roomId, name]
  );

  return result.rows[0] || null;
};

export const createAnonymousCharacter = async (roomId, displayName) => {
  const result = await db.query(
    'INSERT INTO characters (room_id, user_id, character_data, character_type) VALUES ($1, $2, $3, $4) RETURNING *',
    [roomId, null, buildDefaultCharacterData(displayName), 'player']
  );

  logger.info('Anonymous character created:', { roomId, displayName, characterId: result.rows[0].id });
  return result.rows[0];
};

// For how long the host lets a guest's character be taken back by its nickname alone
export const RECLAIM_WINDOW_MS = 60 * 60 * 1000;

// The host lets the guest who plays this character take it back on another device, with
// the room's key and the nickname, for a while (RECLAIM_WINDOW_MS). Guests' characters only.
// Returns the character, or null.
export const releaseGuestCharacter = async (characterId, roomId) => {
  const result = await db.query(
    `UPDATE characters SET reclaim_until = $1
     WHERE id = $2 AND room_id = $3 AND user_id IS NULL AND character_type = 'player'
     RETURNING *`,
    [new Date(Date.now() + RECLAIM_WINDOW_MS), characterId, roomId]
  );
  return result.rows[0] || null;
};

// The guest's character with this nickname, if the host let it be taken back and the time
// has not run out at `now` (a Date). It moves to the device asking: tokens issued before
// `now` no longer count for it, so the old device is out. Null if there is none.
export const takeReleasedCharacter = async (roomId, nickname, now = new Date()) => {
  const result = await db.query(
    `UPDATE characters SET guest_since = $3, reclaim_until = NULL
     WHERE id = (
       SELECT id FROM characters
       WHERE room_id = $1 AND user_id IS NULL AND reclaim_until > $3
         AND character_data->'investigatorInfo'->>'name' = $2
       ORDER BY created_at ASC
       LIMIT 1
     ) AND reclaim_until > $3
     RETURNING *`,
    [roomId, nickname, now]
  );

  if (result.rows[0]) {
    logger.info('Guest character taken back on another device:', { roomId, characterId: result.rows[0].id });
  }
  return result.rows[0] || null;
};

// Returns the character only if it belongs to the given room
export const getCharacterInRoom = async (characterId, roomId) => {
  const result = await db.query(
    'SELECT * FROM characters WHERE id = $1 AND room_id = $2',
    [characterId, roomId]
  );

  return result.rows[0] || null;
};

export const createCharacter = async (roomId, userId, characterData, characterType = 'player') => {
  const result = await db.query(
    'INSERT INTO characters (room_id, user_id, character_data, character_type) VALUES ($1, $2, $3, $4) RETURNING *',
    [roomId, userId, characterData, characterType]
  );

  logger.info('Character created:', { roomId, userId, characterId: result.rows[0].id, characterType });
  return result.rows[0];
};

// Reads the stored sheet, builds the new one from it and saves it, all in one
// transaction: a save that arrives meanwhile waits and then builds on this one.
// buildData(storedCharacterRow) returns the new character_data (or a promise of it).
// client: a transaction already open (see db.transaction) to run in, instead of one of its own.
export const updateCharacterFromStored = async (characterId, buildData, { client: outer = null } = {}) => {
  const update = async (client) => {
    const current = await client.query(
      'SELECT * FROM characters WHERE id = $1 FOR UPDATE',
      [characterId]
    );
    if (current.rows.length === 0) {
      throw new Error('Character not found');
    }

    // clock_timestamp(): the time of this write, taken after the lock,
    // so a later save always gets a later updated_at (clients keep the newest)
    const result = await client.query(
      'UPDATE characters SET character_data = $1, updated_at = clock_timestamp() WHERE id = $2 RETURNING *',
      [await buildData(current.rows[0]), characterId]
    );
    logger.info('Character updated:', { characterId });
    return result.rows[0];
  };

  return outer ? update(outer) : db.transaction(update);
};

// Moves a character to another room with its new sheet (its portrait copied there). A player's
// character takes its player along: the account joins the other room. Throws a unique violation
// (code 23505) if the player already has a character there.
export const moveCharacter = (characterId, targetRoomId, characterData) =>
  db.transaction(async (client) => {
    const result = await client.query(
      `UPDATE characters SET room_id = $2, character_data = $3, updated_at = clock_timestamp()
       WHERE id = $1 RETURNING *`,
      [characterId, targetRoomId, characterData]
    );
    const moved = result.rows[0];
    if (moved && moved.user_id !== null && moved.character_type === 'player') {
      await client.query(
        `INSERT INTO room_participants (room_id, user_id, role) VALUES ($1, $2, 'player')
         ON CONFLICT (room_id, user_id) DO NOTHING`,
        [targetRoomId, moved.user_id]
      );
    }
    logger.info('Character moved:', { characterId, targetRoomId });
    return moved || null;
  });

export const deleteCharacter = async (characterId) => {
  const result = await db.query(
    'DELETE FROM characters WHERE id = $1 RETURNING *',
    [characterId]
  );

  if (result.rows.length === 0) {
    throw new Error('Character not found');
  }

  logger.info('Character deleted:', { characterId });
  return result.rows[0];
};

export const isCharacterOwner = async (characterId, userId) => {
  const result = await db.query(
    'SELECT * FROM characters WHERE id = $1 AND user_id = $2',
    [characterId, userId]
  );

  return result.rows.length > 0;
};

export const getCharacterById = async (characterId) => {
  const result = await db.query(
    'SELECT * FROM characters WHERE id = $1',
    [characterId]
  );

  if (result.rows.length === 0) {
    throw new Error('Character not found');
  }

  return result.rows[0];
};
