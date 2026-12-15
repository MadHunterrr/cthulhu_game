import db from '../db/index.js';

// The room's dice history

// How many of a room's latest rolls a player gets on entering it: as many as the page lists
export const DICE_HISTORY_SIZE = 10;
// How many a room keeps: older ones go as new ones come, so that the table does not grow for good
export const DICE_ROLLS_KEPT = 100;

// Keeps a roll for the room's history and returns its id. userId is null for a guest; username
// is the name the roll was shown with; details: what the roll was beyond its total (an
// expression's dice, a check), or null; hidden: a Keeper's roll only the host sees;
// characterId: the character a check was made for, or null. client: a transaction to run in.
export const saveDiceRoll = async ({
  roomId, userId = null, username, diceType, result, rollType = null, details = null, hidden = false, characterId = null
}, client = db) => {
  const inserted = await client.query(
    `INSERT INTO dice_rolls (room_id, user_id, username, dice_type, result, roll_type, details, hidden, character_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
    [roomId, userId, username, diceType, result, rollType, details, hidden, characterId]
  );
  await client.query(
    `DELETE FROM dice_rolls WHERE room_id = $1 AND id <= (
       SELECT id FROM dice_rolls WHERE room_id = $1 ORDER BY id DESC OFFSET $2 LIMIT 1
     )`,
    [roomId, DICE_ROLLS_KEPT]
  );
  return inserted.rows[0].id;
};

// A stored roll in the form dice:result sends it
export const rollView = (row) => ({
  id: row.id,
  userId: row.user_id,
  username: row.username,
  diceType: row.dice_type,
  result: row.result,
  resultType: row.roll_type,
  ...(row.details ? { details: row.details } : {}),
  ...(row.hidden ? { hidden: true } : {}),
  ...(row.character_id ? { characterId: row.character_id } : {}),
  timestamp: row.created_at.toISOString()
});

// The room's latest rolls, oldest first, in the form dice:result sends them. Rolls kept before
// names were stored take the user's name. Hidden rolls only for the host (includeHidden).
export const getRoomDiceHistory = async (roomId, { includeHidden = false, limit = DICE_HISTORY_SIZE } = {}) => {
  const result = await db.query(
    `SELECT * FROM (
       SELECT dr.id, dr.user_id, COALESCE(dr.username, u.username) AS username,
              dr.dice_type, dr.result, dr.roll_type, dr.details, dr.hidden, dr.character_id, dr.created_at
       FROM dice_rolls dr
       LEFT JOIN users u ON u.id = dr.user_id
       WHERE dr.room_id = $1 AND ($3 OR NOT dr.hidden)
       ORDER BY dr.id DESC
       LIMIT $2
     ) latest
     ORDER BY id`,
    [roomId, limit, includeHidden]
  );

  return result.rows.map(rollView);
};

// One of the room's rolls, locked for the rest of the transaction (client: see db.transaction),
// or null
export const lockRoll = async (client, roomId, rollId) => {
  const result = await client.query(
    'SELECT * FROM dice_rolls WHERE id = $1 AND room_id = $2 FOR UPDATE',
    [rollId, roomId]
  );
  return result.rows[0] || null;
};

// Changes a roll's level of success and details after the fact (Luck spent, a loss applied)
export const updateRoll = async (client, rollId, { rollType, details }) => {
  const result = await client.query(
    'UPDATE dice_rolls SET roll_type = $2, details = $3 WHERE id = $1 RETURNING *',
    [rollId, rollType, details]
  );
  return result.rows[0];
};

// The host cleared the dice results: they do not come back for anyone entering later
export const clearRoomDiceHistory = async (roomId) => {
  await db.query('DELETE FROM dice_rolls WHERE room_id = $1', [roomId]);
};
