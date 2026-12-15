import crypto from 'crypto';
import db from '../db/index.js';
import * as roomService from '../services/room.service.js';
import { logger } from '../utils/logger.js';
import { SOCKET_EVENTS } from '../utils/constants.js';
import { roomChannel } from './broadcast.js';
import { characterName, emitError, isId, isWholeNumber, roomOfEvent } from './common.js';

// The order of a fight (Call of Cthulhu 7th edition): everyone acts in order of DEX, highest
// first, and a firearm readied counts as 50 more. The host starts it, moves the turn on, adds
// and removes fighters and ends it; everyone in the room sees it. Kept in rooms.combat:
// { round, turn, order: [{ id, characterId, name, dex, readied }] } (turn: index into order).

const MAX_FIGHTERS = 50;
const MAX_NAME_LENGTH = 50;
const READIED_FIREARM_BONUS = 50;

const initiative = (entry) => entry.dex + (entry.readied ? READIED_FIREARM_BONUS : 0);

// Sorts the order, keeping the turn with whoever has it
const sortOrder = (combat) => {
  const current = combat.order[combat.turn]?.id;
  combat.order.sort((a, b) => initiative(b) - initiative(a) || a.name.localeCompare(b.name));
  const turn = combat.order.findIndex((entry) => entry.id === current);
  combat.turn = turn < 0 ? 0 : turn;
  return combat;
};

const dexOf = (character) => {
  const dex = parseInt(character.character_data?.characteristics?.dexterity?.value, 10);
  return Number.isFinite(dex) ? Math.max(0, Math.min(200, dex)) : 50;
};

const fighterOf = (character, readied = false) => ({
  id: `c${character.id}`,
  characterId: character.id,
  name: characterName(character) || '?',
  dex: dexOf(character),
  readied
});

// What one action does to the fight (null: no fight). Returns the new state, or { error }.
const ACTIONS = {
  start: async (combat, room, data) => {
    const characters = await roomService.getRoomCharacters(room.id);
    const chosen = Array.isArray(data.characterIds)
      ? characters.filter((character) => data.characterIds.includes(character.id))
      : characters;
    const readied = Array.isArray(data.readied) ? data.readied : [];
    if (chosen.length === 0) return { error: 'Choose who fights' };
    // The first turn is the highest DEX's (sortOrder would keep it with whoever was first)
    return {
      ...sortOrder({
        round: 1,
        turn: 0,
        order: chosen.slice(0, MAX_FIGHTERS).map((character) => fighterOf(character, readied.includes(character.id)))
      }),
      turn: 0
    };
  },

  next: (combat) => {
    if (!combat) return { error: 'There is no fight' };
    const turn = combat.turn + 1;
    return turn < combat.order.length ? { ...combat, turn } : { ...combat, turn: 0, round: combat.round + 1 };
  },

  previous: (combat) => {
    if (!combat) return { error: 'There is no fight' };
    if (combat.turn > 0) return { ...combat, turn: combat.turn - 1 };
    return combat.round > 1 ? { ...combat, turn: combat.order.length - 1, round: combat.round - 1 } : combat;
  },

  add: async (combat, room, data) => {
    if (!combat) return { error: 'There is no fight' };
    if (combat.order.length >= MAX_FIGHTERS) return { error: 'Too many fighters' };

    let fighter;
    if (data.characterId !== undefined) {
      const character = isId(data.characterId) ? await roomService.getCharacterInRoom(data.characterId, room.id) : null;
      if (!character) return { error: 'Character not found' };
      fighter = fighterOf(character);
    } else {
      const name = typeof data.name === 'string' ? data.name.trim() : '';
      if (!name || name.length > MAX_NAME_LENGTH || !isWholeNumber(data.dex, 0, 200)) return { error: 'Invalid fighter' };
      fighter = { id: `n${crypto.randomBytes(6).toString('hex')}`, characterId: null, name, dex: data.dex, readied: false };
    }
    if (combat.order.some((entry) => entry.id === fighter.id)) return { error: 'Already in the fight' };
    return sortOrder({ ...combat, order: [...combat.order, fighter] });
  },

  remove: (combat, room, data) => {
    if (!combat) return { error: 'There is no fight' };
    const index = combat.order.findIndex((entry) => entry.id === data.entryId);
    if (index < 0) return { error: 'Invalid fighter' };
    const order = combat.order.filter((entry) => entry.id !== data.entryId);
    if (order.length === 0) return null;
    // Whoever had the turn keeps it; if it was the one removed, the next one gets it
    const turn = index < combat.turn ? combat.turn - 1 : combat.turn;
    return { ...combat, order, turn: turn >= order.length ? 0 : turn };
  },

  readied: (combat, room, data) => {
    if (!combat) return { error: 'There is no fight' };
    const entry = combat.order.find((fighter) => fighter.id === data.entryId);
    if (!entry || typeof data.readied !== 'boolean') return { error: 'Invalid fighter' };
    return sortOrder({ ...combat, order: combat.order.map((fighter) => (fighter === entry ? { ...fighter, readied: data.readied } : fighter)) });
  },

  end: () => null
};

// { roomId, action, ...what the action needs } (host only)
export const handleCombatUpdate = async (socket, io, data = {}) => {
  try {
    const target = await roomOfEvent(socket, data);
    if (!target) return;
    if (!target.isHost) {
      emitError(socket, 'Only the host can run a fight');
      return;
    }
    const action = Object.hasOwn(ACTIONS, data.action) ? ACTIONS[data.action] : null;
    if (!action) {
      emitError(socket, 'Invalid fight action');
      return;
    }

    const outcome = await db.transaction(async (client) => {
      const stored = await client.query('SELECT combat FROM rooms WHERE id = $1 FOR UPDATE', [target.room.id]);
      const next = await action(structuredClone(stored.rows[0]?.combat ?? null), target.room, data);
      if (next && next.error) return next;
      await client.query('UPDATE rooms SET combat = $1 WHERE id = $2', [next, target.room.id]);
      return { combat: next };
    });

    if (outcome.error) {
      emitError(socket, outcome.error);
      return;
    }
    io.to(roomChannel(target.room.id)).emit(SOCKET_EVENTS.COMBAT_STATE, { roomId: target.room.id, combat: outcome.combat });
  } catch (error) {
    logger.error('Fight update error:', error);
    emitError(socket, 'Failed to update the fight');
  }
};
