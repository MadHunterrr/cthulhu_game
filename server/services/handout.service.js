import db from '../db/index.js';

// Handouts: what the Keeper gives the players to read or look at (a letter, a photograph, a
// newspaper clipping). Each is shown to everyone in the room or to the players of some
// characters; one shown to nobody is the Keeper's draft.

export const MAX_TITLE_LENGTH = 200;
export const MAX_BODY_LENGTH = 5000;
export const MAX_RECIPIENTS = 50;
export const MAX_HANDOUTS_PER_ROOM = 200;

// A handout as a page gets it: the host sees whom it is for, players only that it is theirs
export const handoutView = (row, isHost) => ({
  id: row.id,
  title: row.title,
  body: row.body,
  image: row.image,
  ...(isHost ? { everyone: row.everyone, recipients: row.recipients } : {}),
  createdAt: row.created_at.toISOString(),
  updatedAt: row.updated_at.toISOString()
});

// Whether the players of these characters see a handout
export const isShownTo = (row, characterIds) =>
  row.everyone || row.recipients.some((id) => characterIds.includes(id));

export const getRoomHandouts = async (roomId) => {
  const result = await db.query('SELECT * FROM handouts WHERE room_id = $1 ORDER BY id', [roomId]);
  return result.rows;
};

export const countRoomHandouts = async (roomId) => {
  const result = await db.query('SELECT count(*)::int AS count FROM handouts WHERE room_id = $1', [roomId]);
  return result.rows[0].count;
};

export const getHandout = async (roomId, handoutId) => {
  const result = await db.query('SELECT * FROM handouts WHERE id = $1 AND room_id = $2', [handoutId, roomId]);
  return result.rows[0] || null;
};

// fields: { title, body, image, everyone, recipients }
export const createHandout = async (roomId, fields, client = db) => {
  const result = await client.query(
    `INSERT INTO handouts (room_id, title, body, image, everyone, recipients)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
    [roomId, fields.title, fields.body, fields.image, fields.everyone, fields.recipients]
  );
  return result.rows[0];
};

export const updateHandout = async (roomId, handoutId, fields) => {
  const result = await db.query(
    `UPDATE handouts SET title = $3, body = $4, image = $5, everyone = $6, recipients = $7, updated_at = now()
     WHERE id = $1 AND room_id = $2 RETURNING *`,
    [handoutId, roomId, fields.title, fields.body, fields.image, fields.everyone, fields.recipients]
  );
  return result.rows[0] || null;
};

export const deleteHandout = async (roomId, handoutId) => {
  const result = await db.query('DELETE FROM handouts WHERE id = $1 AND room_id = $2 RETURNING *', [handoutId, roomId]);
  return result.rows[0] || null;
};

// The characters whose players are these viewers, for each account in the room: a map from
// user id to its character ids (players have one; the host may have NPCs, which don't count)
export const playerCharacterIdsByUser = async (roomId) => {
  const result = await db.query(
    `SELECT id, user_id FROM characters WHERE room_id = $1 AND user_id IS NOT NULL AND character_type = 'player'`,
    [roomId]
  );
  const byUser = new Map();
  for (const row of result.rows) {
    byUser.set(row.user_id, [...(byUser.get(row.user_id) || []), row.id]);
  }
  return byUser;
};

// The characters a viewer ({ userId, characterId }, see broadcast.viewerForSocket) plays
export const viewerCharacterIds = (viewer, byUser) => (viewer.characterId != null
  ? [viewer.characterId]
  : byUser.get(viewer.userId) || []);
