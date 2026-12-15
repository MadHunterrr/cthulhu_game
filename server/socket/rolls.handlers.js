import db from '../db/index.js';
import * as roomService from '../services/room.service.js';
import * as diceService from '../services/dice.service.js';
import * as diceRules from '../utils/diceRules.js';
import * as sheetRules from '../utils/sheetRules.js';
import { logger } from '../utils/logger.js';
import { ROLL_RESULT_TYPES, SOCKET_EVENTS } from '../utils/constants.js';
import { broadcastCharacter, emitPerViewer, roomChannel } from './broadcast.js';
import {
  characterName, characterOfRoom, emitError, isId, isShortString, isWholeNumber, roomOfEvent
} from './common.js';

// Dice: rolls, checks from character sheets, opposed checks, and what may follow a roll (pushing
// it, spending Luck on it, applying its loss or damage to a sheet), the development phase and
// a new day of play. See server/utils/diceRules.js and sheetRules.js for the rules themselves.

// Same fallback the client uses when a room has no dice configured
const DEFAULT_DICE = [100, 20, 10, 8, 6, 4];

// What may be checked against a value: a skill or characteristic (label: its key in the
// character sheet), Sanity, Luck, or a value typed in
const CHECK_KINDS = ['skill', 'characteristic', 'sanity', 'luck', 'value'];
// What an opposed check, a push or Luck may be about
const OPPOSED_KINDS = ['skill', 'characteristic', 'value'];
const PUSH_KINDS = ['skill', 'characteristic', 'value'];
const LUCK_KINDS = ['skill', 'characteristic'];
const MAX_CHECK_LABEL_LENGTH = 100;
const MAX_SIDE_NAME_LENGTH = 50;
const MAX_SKILL_INDEX = 100;
// A die of the room's buttons, as dice:roll names it
const DIE_TYPE = /^d(\d{1,4})$/;

const sendRoll = (io, room, event, payload, hidden) => (hidden
  ? emitPerViewer(io, room.id, room.host_id, event, (viewer) => (viewer.isHost ? payload : null))
  : io.to(roomChannel(room.id)).emit(event, payload));

// What dice:result carries
const rollPayload = (socket, roll, id, hidden) => ({
  ...(id ? { id } : {}),
  userId: socket.userId || socket.sessionId,
  username: socket.username,
  diceType: roll.diceType,
  result: roll.result,
  resultType: roll.resultType || null,
  ...(roll.details ? { details: roll.details } : {}),
  ...(hidden ? { hidden: true } : {}),
  ...(roll.characterId ? { characterId: roll.characterId } : {}),
  timestamp: new Date().toISOString()
});

const rollFields = (socket, room, roll, hidden) => ({
  roomId: room.id,
  userId: socket.isAuthenticated ? socket.userId : null,
  username: socket.username,
  diceType: roll.diceType,
  result: roll.result,
  rollType: roll.resultType || null,
  details: roll.details || null,
  hidden,
  characterId: roll.characterId || null
});

// Keeps the roll and shows it: to everyone, or a hidden one to the host's pages. A roll the
// database failed to keep is still shown (without an id, so nothing can follow it).
const publishRoll = async (io, socket, room, roll, hidden) => {
  let id = null;
  try {
    id = await diceService.saveDiceRoll(rollFields(socket, room, roll, hidden));
  } catch (error) {
    logger.error('Failed to save dice roll:', error);
  }
  await sendRoll(io, room, SOCKET_EVENTS.ROLL_RESULT, rollPayload(socket, roll, id, hidden), hidden);
  logger.debug('Dice rolled:', { userId: socket.userId || socket.sessionId, roomId: room.id, diceType: roll.diceType, result: roll.result, hidden });
  return id;
};

// A roll changed after it was shown (pushed, Luck spent, applied): pages put it in place of the old
const publishRollUpdate = (io, room, row) =>
  sendRoll(io, room, SOCKET_EVENTS.ROLL_UPDATE, diceService.rollView(row), row.hidden);

const broadcastCharacterSafe = (io, room, character) =>
  broadcastCharacter(io, room, 'character:updated', character).catch((error) =>
    logger.error('Failed to broadcast a character:', error));

// After a successful skill check for a character: the skill's improvement box is ticked
const tickSkillSafe = async (io, room, characterId, label, skillIndex) => {
  try {
    let ticked = false;
    const updated = await roomService.updateCharacterFromStored(characterId, (stored) => {
      const data = structuredClone(stored.character_data || {});
      ticked = sheetRules.tickSkill(data, label, skillIndex ?? null);
      return ticked ? data : stored.character_data;
    });
    if (ticked) await broadcastCharacterSafe(io, room, updated);
  } catch (error) {
    logger.error('Failed to tick a skill:', error);
  }
};

const tickIfEarned = (io, room, roll) => {
  const details = roll.details || {};
  if (roll.characterId && details.kind === 'skill' && !details.luckSpent && diceRules.isSuccess(roll.resultType)) {
    return tickSkillSafe(io, room, roll.characterId, details.label, details.skillIndex);
  }
  return null;
};

// Reads the part of a check that says what is rolled against what:
// { kind, label, skillIndex, value, bonus, penalty, characterId }. kinds: the kinds allowed.
// Returns { fields, character } (character: null if none was named) or { error }.
const readCheck = async (socket, room, isHost, check, kinds) => {
  if (check === null || typeof check !== 'object') return { error: 'Invalid check' };
  const { kind, label, skillIndex, value, bonus = 0, penalty = 0, characterId } = check;

  if (!kinds.includes(kind)) return { error: 'Invalid check' };
  if (!isWholeNumber(value, 0, diceRules.MAX_CHECK_VALUE)) return { error: 'Invalid check value' };
  if (!isWholeNumber(bonus, 0, diceRules.MAX_EXTRA_DICE) || !isWholeNumber(penalty, 0, diceRules.MAX_EXTRA_DICE)) {
    return { error: 'Invalid bonus or penalty dice' };
  }
  const needsLabel = kind === 'skill' || kind === 'characteristic';
  if (needsLabel ? !isShortString(label, MAX_CHECK_LABEL_LENGTH) : (label !== undefined && label !== null)) {
    return { error: 'Invalid check' };
  }
  const hasIndex = skillIndex !== undefined && skillIndex !== null;
  if (hasIndex && (kind !== 'skill' || !isWholeNumber(skillIndex, 0, MAX_SKILL_INDEX))) return { error: 'Invalid check' };

  let character = null;
  if (characterId !== undefined && characterId !== null) {
    const found = await characterOfRoom(socket, room, isHost, characterId);
    if (found.error) return found;
    character = found.character;
  }

  return {
    fields: { kind, ...(needsLabel ? { label } : {}), ...(hasIndex ? { skillIndex } : {}), value, bonus, penalty },
    character
  };
};

// Rolls a check read by readCheck: the details a check roll keeps
const rollCheckOf = (fields, character) => {
  const rolled = diceRules.rollCheck(fields);
  const name = characterName(character);
  return {
    rolled,
    details: { ...fields, tens: rolled.tens, units: rolled.units, ...(name ? { characterName: name } : {}) }
  };
};

// A d100 check from a character sheet: { kind, label, skillIndex, value, bonus, penalty,
// characterId, sanityLoss }. The value is the one the sheet shows (the player may be editing it),
// and everyone sees it with the result.
const makeCheck = async (socket, room, isHost, check) => {
  const read = await readCheck(socket, room, isHost, check, CHECK_KINDS);
  if (read.error) return read;

  const { sanityLoss } = check;
  let loss = null;
  if (sanityLoss !== undefined && sanityLoss !== null && sanityLoss !== '') {
    loss = read.fields.kind === 'sanity' ? diceRules.parseSanityLoss(sanityLoss) : null;
    if (!loss) return { error: 'Invalid sanity loss' };
  }

  const { rolled, details } = rollCheckOf(read.fields, read.character);
  if (loss) details.loss = diceRules.rollSanityLoss(loss, rolled.level);
  return {
    roll: { diceType: 'check', result: rolled.roll, resultType: rolled.level, details, characterId: read.character?.id ?? null }
  };
};

// Two sides rolled against each other (the host's): each { characterId or name, kind, label,
// skillIndex, value, bonus, penalty }. The higher level of success wins, then the higher value
// (see sheetRules.opposedWinner); result is the winning side, 1 or 2, or 0 for neither.
const makeOpposed = async (socket, room, isHost, opposed) => {
  if (!isHost) return { error: 'Only the host can roll opposed checks' };
  if (!opposed || !Array.isArray(opposed.sides) || opposed.sides.length !== 2) return { error: 'Invalid opposed check' };

  const sides = [];
  for (const side of opposed.sides) {
    const read = await readCheck(socket, room, isHost, side, OPPOSED_KINDS);
    if (read.error) return read;
    const name = read.character ? characterName(read.character) : (typeof side.name === 'string' ? side.name.trim() : '');
    if (!name || name.length > MAX_SIDE_NAME_LENGTH) return { error: 'Invalid opposed check' };

    const { rolled, details } = rollCheckOf(read.fields, null);
    sides.push({ ...details, name, roll: rolled.roll, level: rolled.level, ...(read.character ? { characterId: read.character.id } : {}) });
  }

  const winner = sheetRules.opposedWinner(sides[0], sides[1]);
  return {
    roll: { diceType: 'opposed', result: winner === null ? 0 : winner + 1, resultType: null, details: { sides, winner } },
    // The winner of an opposed skill check earns the skill's tick
    after: (io) => {
      const won = winner === null ? null : sides[winner];
      return won?.characterId && won.kind === 'skill'
        ? tickSkillSafe(io, room, won.characterId, won.label, won.skillIndex)
        : null;
    }
  };
};

// A roll: a die of the room's buttons ({ diceType: 'd20' }), an expression ({ expression:
// '3d6×5' }), a check ({ check }, see makeCheck) or an opposed check ({ opposed }).
// Returns { roll, after } or { error }; after(io), if there is one, runs once the roll is shown.
const makeRoll = async (socket, room, isHost, data) => {
  if (data.check !== undefined) {
    const made = await makeCheck(socket, room, isHost, data.check);
    return made.error ? made : { ...made, after: (io) => tickIfEarned(io, room, made.roll) };
  }
  if (data.opposed !== undefined) return makeOpposed(socket, room, isHost, data.opposed);

  if (data.expression !== undefined) {
    const parsed = diceRules.parseExpression(data.expression);
    if (!parsed) return { error: 'Invalid dice expression' };
    const rolled = diceRules.rollExpression(parsed);
    return {
      roll: {
        diceType: 'expression',
        result: rolled.total,
        resultType: null,
        details: { expression: rolled.expression, terms: rolled.terms, multiplier: rolled.multiplier }
      }
    };
  }

  // Only dice configured for this room, e.g. "d100" -> 100
  const config = room.config || {};
  const match = typeof data.diceType === 'string' ? DIE_TYPE.exec(data.diceType) : null;
  const diceSides = match ? Number(match[1]) : NaN;
  const allowedDice = Array.isArray(config.dices) && config.dices.length > 0
    ? config.dices.map(Number)
    : DEFAULT_DICE;
  if (!allowedDice.includes(diceSides) || diceSides < 2 || diceSides > diceRules.MAX_DICE_SIDES) {
    return { error: 'Invalid dice type' };
  }
  return { roll: { ...diceRules.rollSingle(diceSides), resultType: null, details: null } };
};

// Whether this socket may follow up a roll (push it, spend Luck on it): the host, or whoever
// rolled it (a guest by the character the roll was for)
const rolledBy = (socket, isHost, row) => isHost ||
  (socket.isAuthenticated && row.user_id === socket.userId) ||
  (socket.isGuest && row.user_id === null && row.character_id === socket.characterId);

// A failed skill, characteristic or value check may be pushed once: rolled again, with what
// was at stake. Not a fumble, not a pushed roll, not one Luck was spent on.
const canPush = (row) => {
  const details = row.details || {};
  return row.dice_type === 'check' && PUSH_KINDS.includes(details.kind) &&
    row.roll_type === ROLL_RESULT_TYPES.FAILURE && !details.pushed && !details.pushedBy && !details.luckSpent;
};

const pushRoll = async (io, socket, room, isHost, rollId) => {
  if (!isId(rollId)) return emitError(socket, 'Invalid roll');

  const outcome = await db.transaction(async (client) => {
    const original = await diceService.lockRoll(client, room.id, rollId);
    if (!original || (original.hidden && !isHost)) return { error: 'Roll not found' };
    if (!rolledBy(socket, isHost, original)) return { error: 'This is not your roll' };
    if (!canPush(original)) return { error: 'This roll cannot be pushed' };

    const before = original.details;
    const fields = {
      kind: before.kind,
      ...(before.label !== undefined ? { label: before.label } : {}),
      ...(before.skillIndex !== undefined ? { skillIndex: before.skillIndex } : {}),
      value: before.value,
      bonus: before.bonus || 0,
      penalty: before.penalty || 0
    };
    const rolled = diceRules.rollCheck(fields);
    const roll = {
      diceType: 'check',
      result: rolled.roll,
      resultType: rolled.level,
      details: {
        ...fields,
        tens: rolled.tens,
        units: rolled.units,
        ...(before.characterName ? { characterName: before.characterName } : {}),
        pushed: true,
        pushOf: original.id
      },
      characterId: original.character_id
    };
    const id = await diceService.saveDiceRoll(rollFields(socket, room, roll, original.hidden), client);
    const updated = await diceService.updateRoll(client, original.id, {
      rollType: original.roll_type,
      details: { ...before, pushedBy: id }
    });
    return { roll, id, updated, hidden: original.hidden };
  });

  if (outcome.error) return emitError(socket, outcome.error);
  await sendRoll(io, room, SOCKET_EVENTS.ROLL_RESULT, rollPayload(socket, outcome.roll, outcome.id, outcome.hidden), outcome.hidden);
  await publishRollUpdate(io, room, outcome.updated);
  await tickIfEarned(io, room, outcome.roll);
};

export const handleRollDice = async (socket, io, data = {}) => {
  try {
    const target = await roomOfEvent(socket, data);
    if (!target) return;
    const { room, isHost } = target;

    // If not host, check if dice rolling is allowed for clients
    if (!isHost && room.config?.allowClientDiceRolls === false) {
      emitError(socket, 'Only the host can roll dice');
      return;
    }

    if (data.push !== undefined) {
      await pushRoll(io, socket, room, isHost, data.push);
      return;
    }

    const hidden = data.hidden === true;
    if (hidden && !isHost) {
      emitError(socket, 'Only the host can roll hidden dice');
      return;
    }

    const { roll, error, after } = await makeRoll(socket, room, isHost, data);
    if (error) {
      emitError(socket, error);
      return;
    }

    await publishRoll(io, socket, room, roll, hidden);
    if (after) await after(io);
  } catch (error) {
    logger.error('Roll dice error:', error);
    emitError(socket, 'Failed to roll dice');
  }
};

// Spends the character's Luck on a check to bring it to a level of success (regular, hard or
// extreme): a point of Luck for each point the roll is over what the level needs. Skill and
// characteristic checks for a character only; not a fumble, a pushed roll or one pushed already.
// { roomId, rollId, level }
export const handleSpendLuck = async (socket, io, data = {}) => {
  try {
    const target = await roomOfEvent(socket, data);
    if (!target) return;
    const { room, isHost } = target;
    const { rollId, level } = data;
    if (!isId(rollId) || !sheetRules.LUCK_LEVELS.includes(level)) {
      emitError(socket, 'Invalid roll');
      return;
    }

    const outcome = await db.transaction(async (client) => {
      const row = await diceService.lockRoll(client, room.id, rollId);
      if (!row || (row.hidden && !isHost)) return { error: 'Roll not found' };
      if (!rolledBy(socket, isHost, row)) return { error: 'This is not your roll' };

      const details = row.details || {};
      if (row.dice_type !== 'check' || !LUCK_KINDS.includes(details.kind) || !row.character_id ||
          row.roll_type === ROLL_RESULT_TYPES.CRITICAL_FAILURE || details.pushed || details.pushedBy || details.luckSpent) {
        return { error: 'Luck cannot be spent on this roll' };
      }
      const cost = sheetRules.luckCost(row.result, details.value, level);
      if (cost <= 0) return { error: 'Luck cannot be spent on this roll' };

      let notEnough = false;
      const character = await roomService.updateCharacterFromStored(row.character_id, (stored) => {
        const sheet = structuredClone(stored.character_data || {});
        const luck = sheet.derivedAttributes?.luck;
        const current = parseInt(luck?.current, 10);
        if (!Number.isFinite(current) || current < cost) {
          notEnough = true;
          return stored.character_data;
        }
        luck.current = current - cost;
        return sheet;
      }, { client });
      if (notEnough) return { error: 'Not enough Luck' };

      const updated = await diceService.updateRoll(client, row.id, {
        rollType: level,
        details: { ...details, luckSpent: cost, levelBefore: row.roll_type }
      });
      return { updated, character };
    });

    if (outcome.error) {
      emitError(socket, outcome.error);
      return;
    }
    await publishRollUpdate(io, room, outcome.updated);
    await broadcastCharacterSafe(io, room, outcome.character);
  } catch (error) {
    logger.error('Spend luck error:', error);
    emitError(socket, 'Failed to spend Luck');
  }
};

// What a roll takes from a sheet: a Sanity check's loss (from the character it was rolled for),
// or a die or expression as damage (to the character named). Returns { kind, amount } or null.
const lossOf = (row) => {
  if (row.dice_type === 'check' && row.details?.loss) return { kind: 'sanity', amount: Math.max(0, row.details.loss.total) };
  if (row.dice_type === 'expression' || DIE_TYPE.test(row.dice_type)) return { kind: 'damage', amount: Math.max(0, row.result) };
  return null;
};

// Applies a roll to a character sheet, once per character: the loss of a Sanity check to the
// character it was rolled for, or damage to the character named (armor: less its armor).
// The host applies to any character, a player only to their own. { roomId, rollId, characterId, armor }
export const handleApplyRoll = async (socket, io, data = {}) => {
  try {
    const target = await roomOfEvent(socket, data);
    if (!target) return;
    const { room, isHost } = target;
    if (!isId(data.rollId)) {
      emitError(socket, 'Invalid roll');
      return;
    }

    const outcome = await db.transaction(async (client) => {
      const row = await diceService.lockRoll(client, room.id, data.rollId);
      if (!row || (row.hidden && !isHost)) return { error: 'Roll not found' };
      const loss = lossOf(row);
      if (!loss) return { error: 'Nothing to apply' };

      const characterId = loss.kind === 'sanity' ? row.character_id : data.characterId;
      if (loss.kind === 'sanity' && !characterId) return { error: 'Nothing to apply' };
      const found = await characterOfRoom(socket, room, isHost, characterId, 'You can only change your own character');
      if (found.error) return found;

      const details = row.details || {};
      const applied = Array.isArray(details.applied) ? details.applied : [];
      if (applied.some((entry) => entry.characterId === characterId)) return { error: 'Already applied to this character' };

      let summary = null;
      const character = await roomService.updateCharacterFromStored(characterId, (stored) => {
        const sheet = structuredClone(stored.character_data || {});
        if (loss.kind === 'sanity') {
          summary = { amount: loss.amount, ...sheetRules.applySanityLoss(sheet, loss.amount) };
        } else {
          const armor = data.armor === true ? Math.max(0, parseInt(sheet.combat?.armorRating, 10) || 0) : 0;
          const amount = Math.max(0, loss.amount - armor);
          summary = { amount, ...(armor ? { armor } : {}), ...sheetRules.applyDamage(sheet, amount) };
        }
        return sheet;
      }, { client });

      const entry = { characterId, name: characterName(found.character), kind: loss.kind, ...summary };
      if (!entry.insanityCheck) delete entry.insanityCheck;
      const updated = await diceService.updateRoll(client, row.id, {
        rollType: row.roll_type,
        details: { ...details, applied: [...applied, entry] }
      });
      return { updated, character };
    });

    if (outcome.error) {
      emitError(socket, outcome.error);
      return;
    }
    await publishRollUpdate(io, room, outcome.updated);
    await broadcastCharacterSafe(io, room, outcome.character);
  } catch (error) {
    logger.error('Apply roll error:', error);
    emitError(socket, 'Failed to apply the roll');
  }
};

// The development phase for a character (its player, or the host): see
// sheetRules.developCharacter. Shown to everyone as a roll. { roomId, characterId, recoverLuck }
export const handleDevelopCharacter = async (socket, io, data = {}) => {
  try {
    const target = await roomOfEvent(socket, data);
    if (!target) return;
    const { room, isHost } = target;
    const found = await characterOfRoom(socket, room, isHost, data.characterId, 'You can only change your own character');
    if (found.error) {
      emitError(socket, found.error);
      return;
    }

    let outcome = null;
    const character = await roomService.updateCharacterFromStored(found.character.id, (stored) => {
      const sheet = structuredClone(stored.character_data || {});
      outcome = sheetRules.developCharacter(sheet, { recoverLuck: data.recoverLuck === true });
      return sheet;
    });

    const roll = {
      diceType: 'development',
      result: outcome.skills.filter((skill) => skill.gain > 0).length,
      resultType: null,
      details: { characterName: characterName(character), ...outcome },
      characterId: character.id
    };
    await publishRoll(io, socket, room, roll, false);
    await broadcastCharacterSafe(io, room, character);
  } catch (error) {
    logger.error('Development error:', error);
    emitError(socket, 'Failed to develop the character');
  }
};

// A new day of play (the host's): Sanity lost from now on counts afresh towards indefinite
// insanity, for every character of the room
export const handleNewDay = async (socket, io, data = {}) => {
  try {
    const target = await roomOfEvent(socket, data);
    if (!target) return;
    if (!target.isHost) {
      emitError(socket, 'Only the host can start a new day');
      return;
    }

    for (const stored of await roomService.getRoomCharacters(target.room.id)) {
      const character = await roomService.updateCharacterFromStored(stored.id, (current) => {
        const sheet = structuredClone(current.character_data || {});
        sheetRules.startNewDay(sheet);
        return sheet;
      });
      await broadcastCharacterSafe(io, target.room, character);
    }
    socket.emit('party:newDayStarted', { roomId: target.room.id });
  } catch (error) {
    logger.error('New day error:', error);
    emitError(socket, 'Failed to start a new day');
  }
};
