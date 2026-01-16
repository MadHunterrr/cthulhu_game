import db from '../db/index.js';
import { logger } from '../utils/logger.js';
import { DICE_TYPES, ROLL_RESULT_TYPES } from '../utils/constants.js';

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

export const saveDiceRoll = async (roomId, userId, diceType, result, rollType = null) => {
  try {
    const dbResult = await db.query(
      'INSERT INTO dice_rolls (room_id, user_id, dice_type, result, roll_type) VALUES ($1, $2, $3, $4, $5) RETURNING *',
      [roomId, userId, diceType, result, rollType]
    );

    logger.info('Dice roll saved:', { roomId, userId, diceType, result });
    return dbResult.rows[0];
  } catch (error) {
    logger.error('Failed to save dice roll:', error);
    throw error;
  }
};

export const getRoomDiceHistory = async (roomId, limit = 50) => {
  const result = await db.query(
    `SELECT dr.*, u.username
     FROM dice_rolls dr
     JOIN users u ON dr.user_id = u.id
     WHERE dr.room_id = $1
     ORDER BY dr.created_at DESC
     LIMIT $2`,
    [roomId, limit]
  );

  return result.rows;
};

// TODO: Add more dice roll types (advantage/disadvantage, custom modifiers, etc.)
// TODO: Add dice roll permissions (who can roll in which situations)
