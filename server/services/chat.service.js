import db from '../db/index.js';

// The room's chat. A message goes to everyone in the room, or is whispered to one participant:
// an account or a guest (by the guest's character). The sender is an account (userId) or a
// guest (characterId).

// How many messages a page gets on entering a room, and how many a room keeps
export const CHAT_HISTORY_SIZE = 50;
export const CHAT_MESSAGES_KEPT = 200;
export const MAX_MESSAGE_LENGTH = 1000;

// A stored message as pages get it
export const messageView = (row) => ({
  id: row.id,
  username: row.username,
  body: row.body,
  from: row.user_id ? { userId: row.user_id } : { characterId: row.character_id },
  ...(row.to_user_id || row.to_character_id
    ? { to: { ...(row.to_user_id ? { userId: row.to_user_id } : { characterId: row.to_character_id }), name: row.to_name } }
    : {}),
  timestamp: row.created_at.toISOString()
});

// Whether a viewer ({ userId, characterId }, see broadcast.viewerForSocket) may read a message
export const canRead = (message, viewer) => {
  if (!message.to) return true;
  const isPerson = (who) => (who.userId != null && who.userId === viewer.userId) ||
    (who.characterId != null && who.characterId === viewer.characterId);
  return isPerson(message.from) || isPerson(message.to);
};

// Keeps a message and returns it as pages get it. to: { userId } or { characterId }, with name.
export const saveMessage = async ({ roomId, userId = null, characterId = null, username, body, to = null }) => {
  const result = await db.query(
    `INSERT INTO chat_messages (room_id, user_id, character_id, username, body, to_user_id, to_character_id, to_name)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
    [roomId, userId, characterId, username, body, to?.userId ?? null, to?.characterId ?? null, to?.name ?? null]
  );
  await db.query(
    `DELETE FROM chat_messages WHERE room_id = $1 AND id <= (
       SELECT id FROM chat_messages WHERE room_id = $1 ORDER BY id DESC OFFSET $2 LIMIT 1
     )`,
    [roomId, CHAT_MESSAGES_KEPT]
  );
  return messageView(result.rows[0]);
};

// The latest messages a viewer may read, oldest first
export const getChatHistory = async (roomId, viewer, limit = CHAT_HISTORY_SIZE) => {
  const result = await db.query(
    `SELECT * FROM (
       SELECT * FROM chat_messages
       WHERE room_id = $1 AND (
         (to_user_id IS NULL AND to_character_id IS NULL)
         OR ($2::int IS NOT NULL AND (user_id = $2 OR to_user_id = $2))
         OR ($3::int IS NOT NULL AND (character_id = $3 OR to_character_id = $3))
       )
       ORDER BY id DESC
       LIMIT $4
     ) latest
     ORDER BY id`,
    [roomId, viewer.userId ?? null, viewer.characterId ?? null, limit]
  );
  return result.rows.map(messageView);
};

export const clearChat = async (roomId) => {
  await db.query('DELETE FROM chat_messages WHERE room_id = $1', [roomId]);
};
