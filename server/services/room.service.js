import db from '../db/index.js';
import { logger } from '../utils/logger.js';
import { USER_ROLES } from '../utils/constants.js';
import fs from 'fs';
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

// Generate a unique room key
const generateRoomKey = () => {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // Exclude ambiguous characters
  let key = '';
  for (let i = 0; i < 8; i++) {
    key += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return key;
};

export const createRoom = async (name, hostId, worldId = null) => {
  if (!name || !hostId) {
    throw new Error('Room name and host ID are required');
  }

  const client = await db.getClient();

  try {
    await client.query('BEGIN');

    // Generate unique key
    let uniqueKey = generateRoomKey();
    let keyExists = true;
    
    // Ensure uniqueness
    while (keyExists) {
      const checkResult = await client.query(
        'SELECT id FROM rooms WHERE unique_key = $1',
        [uniqueKey]
      );
      if (checkResult.rows.length === 0) {
        keyExists = false;
      } else {
        uniqueKey = generateRoomKey();
      }
    }

    // Create room
    const roomResult = await client.query(
      'INSERT INTO rooms (name, host_id, unique_key, scene_data, world_id) VALUES ($1, $2, $3, $4, $5) RETURNING *',
      [name, hostId, uniqueKey, {}, worldId]
    );

    const room = roomResult.rows[0];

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
  // Get database participants (authenticated users)
  const result = await db.query(
    `SELECT u.id, u.username, rp.role, rp.joined_at
     FROM room_participants rp
     JOIN users u ON rp.user_id = u.id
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
        isAnonymous: true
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

export const updateRoomScene = async (roomId, sceneData) => {
  const result = await db.query(
    'UPDATE rooms SET scene_data = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2 RETURNING *',
    [sceneData, roomId]
  );

  if (result.rows.length === 0) {
    throw new Error('Room not found');
  }

  logger.info('Room scene updated:', { roomId });
  return result.rows[0];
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

export const updateRoomConfig = async (roomId, config) => {
  const result = await db.query(
    'UPDATE rooms SET config = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2 RETURNING *',
    [config, roomId]
  );

  if (result.rows.length === 0) {
    throw new Error('Room not found');
  }

  logger.info('Room config updated:', { roomId });
  return result.rows[0];
};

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

export const getOrCreatePlayerCharacter = async (roomId, userId, username) => {
  // Check if player character already exists
  const existing = await db.query(
    'SELECT * FROM characters WHERE room_id = $1 AND user_id = $2 AND character_type = $3',
    [roomId, userId, 'player']
  );

  if (existing.rows.length > 0) {
    return existing.rows[0];
  }

  // Create new player character with username as character name
  const defaultCharacterData = characterTemplate ? {
    ...characterTemplate,
    investigatorInfo: {
      ...characterTemplate.investigatorInfo,
      name: username
    }
  } : {
    investigatorInfo: {
      name: username,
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

  const result = await db.query(
    'INSERT INTO characters (room_id, user_id, character_data, character_type) VALUES ($1, $2, $3, $4) RETURNING *',
    [roomId, userId, defaultCharacterData, 'player']
  );

  logger.info('Player character auto-created:', { roomId, userId, username, characterId: result.rows[0].id });
  return result.rows[0];
};

export const getOrCreateAnonymousCharacter = async (roomId, displayName) => {
  // Check if anonymous character with this display name already exists in this room
  const existing = await db.query(
    `SELECT * FROM characters 
     WHERE room_id = $1 
     AND character_type = $2 
     AND user_id IS NULL
     AND character_data->'investigatorInfo'->>'name' = $3`,
    [roomId, 'player', displayName]
  );

  if (existing.rows.length > 0) {
    logger.info('Anonymous character found:', { roomId, displayName, characterId: existing.rows[0].id });
    return existing.rows[0];
  }

  // Create new anonymous character
  const defaultCharacterData = characterTemplate ? {
    ...characterTemplate,
    investigatorInfo: {
      ...characterTemplate.investigatorInfo,
      name: displayName
    }
  } : {
    investigatorInfo: {
      name: displayName,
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

  const result = await db.query(
    'INSERT INTO characters (room_id, user_id, character_data, character_type) VALUES ($1, $2, $3, $4) RETURNING *',
    [roomId, null, defaultCharacterData, 'player']
  );

  logger.info('Anonymous character created:', { roomId, displayName, characterId: result.rows[0].id });
  return result.rows[0];
};

export const createCharacter = async (roomId, userId, characterData, characterType = 'player') => {
  const result = await db.query(
    'INSERT INTO characters (room_id, user_id, character_data, character_type) VALUES ($1, $2, $3, $4) RETURNING *',
    [roomId, userId, characterData, characterType]
  );

  logger.info('Character created:', { roomId, userId, characterId: result.rows[0].id, characterType });
  return result.rows[0];
};

export const updateCharacter = async (characterId, characterData) => {
  const result = await db.query(
    'UPDATE characters SET character_data = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2 RETURNING *',
    [characterData, characterId]
  );

  if (result.rows.length === 0) {
    throw new Error('Character not found');
  }

  logger.info('Character updated:', { characterId });
  return result.rows[0];
};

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
