import db from '../db/index.js';
import { ROLL_RESULT_TYPES } from '../utils/constants.js';

const rollDie = (sides) => {
  return Math.floor(Math.random() * sides) + 1;
};

export const rollDice = (diceSides, skillValue = null) => {
  const roll = rollDie(diceSides);
  
  let resultType = null;

  // Call of Cthulhu rules for d100 with skill check
  if (diceSides === 100 && skillValue !== null) {
    if (roll === 1) {
      resultType = ROLL_RESULT_TYPES.CRITICAL_SUCCESS;
    } else if (roll === 100) {
      resultType = ROLL_RESULT_TYPES.CRITICAL_FAILURE;
    } else if (roll <= skillValue) {
      resultType = ROLL_RESULT_TYPES.SUCCESS;
    } else {
      resultType = ROLL_RESULT_TYPES.FAILURE;
    }
  }

  return {
    diceType: `d${diceSides}`,
    result: roll,
    resultType
  };
};

// How many of a room's latest rolls a player gets on entering it: as many as the page lists
export const DICE_HISTORY_SIZE = 10;
// How many a room keeps: older ones go as new ones come, so that the table does not grow for good
export const DICE_ROLLS_KEPT = 100;

// Keeps a roll for the room's history. userId is null for a guest; username is the name the
// roll was shown with.
export const saveDiceRoll = async (roomId, userId, username, diceType, result, rollType = null) => {
  await db.query(
    'INSERT INTO dice_rolls (room_id, user_id, username, dice_type, result, roll_type) VALUES ($1, $2, $3, $4, $5, $6)',
    [roomId, userId, username, diceType, result, rollType]
  );
  await db.query(
    `DELETE FROM dice_rolls WHERE room_id = $1 AND id <= (
       SELECT id FROM dice_rolls WHERE room_id = $1 ORDER BY id DESC OFFSET $2 LIMIT 1
     )`,
    [roomId, DICE_ROLLS_KEPT]
  );
};

// The room's latest rolls, oldest first, in the form dice:result sends them. Rolls kept before
// names were stored take the user's name.
export const getRoomDiceHistory = async (roomId, limit = DICE_HISTORY_SIZE) => {
  const result = await db.query(
    `SELECT * FROM (
       SELECT dr.id, dr.user_id, COALESCE(dr.username, u.username) AS username,
              dr.dice_type, dr.result, dr.roll_type, dr.created_at
       FROM dice_rolls dr
       LEFT JOIN users u ON u.id = dr.user_id
       WHERE dr.room_id = $1
       ORDER BY dr.id DESC
       LIMIT $2
     ) latest
     ORDER BY id`,
    [roomId, limit]
  );

  return result.rows.map((row) => ({
    userId: row.user_id,
    username: row.username,
    diceType: row.dice_type,
    result: row.result,
    resultType: row.roll_type,
    timestamp: row.created_at.toISOString()
  }));
};

// The host cleared the dice results: they do not come back for anyone entering later
export const clearRoomDiceHistory = async (roomId) => {
  await db.query('DELETE FROM dice_rolls WHERE room_id = $1', [roomId]);
};

// TODO: Add more dice roll types (advantage/disadvantage, custom modifiers, etc.)
// TODO: Add dice roll permissions (who can roll in which situations)
