import { ROLL_RESULT_TYPES } from './constants.js';
import { rollDie, rollCheck, isSuccess, MAX_CHECK_VALUE } from './diceRules.js';

// What rolls do to a character sheet (Call of Cthulhu 7th edition): the improvement box of a
// skill after a success, the development phase, damage and Sanity loss with the conditions they
// bring, Luck spent on a check, and opposed checks. The functions change the sheet data they are
// given (a copy the caller saves) and return what happened. random() returns a number in [0, 1).

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

const toInt = (value, fallback = 0) => {
  const number = parseInt(value, 10);
  return Number.isFinite(number) ? number : fallback;
};

// The object at data[key], made if missing
const objectAt = (data, key) => {
  if (!isPlainObject(data[key])) data[key] = {};
  return data[key];
};

// Skills without an improvement box: Cthulhu Mythos and Credit Rating (in either language)
const NO_IMPROVEMENT = ['міти ктулху', 'міфи ктулху', 'cthulhu mythos', 'достаток', 'credit rating'];
export const canImprove = (skillKey) => !NO_IMPROVEMENT.includes(String(skillKey).trim().toLowerCase());

// The conditions a sheet can mark (character_data.conditions: { name: true })
export const CONDITIONS = [
  'majorWound', 'unconscious', 'dying', 'dead', 'temporaryInsanity', 'indefiniteInsanity', 'permanentInsanity'
];

// The skill a check names: label is the skill's key in the sheet, or "key: specialty" for one of
// a list (Fighting, Firearms...), which index points at. Returns { entry, key } or null.
export const findSkill = (data, label, index = null) => {
  const skills = isPlainObject(data?.skills) ? data.skills : {};
  if (typeof label !== 'string') return null;
  if (index !== null && index !== undefined) {
    const split = label.indexOf(': ');
    const key = split < 0 ? label : label.slice(0, split);
    const list = skills[key];
    return Array.isArray(list) && isPlainObject(list[index]) ? { entry: list[index], key } : null;
  }
  return isPlainObject(skills[label]) ? { entry: skills[label], key: label } : null;
};

// A successful skill check ticks the skill's improvement box. Returns true if it was not ticked.
export const tickSkill = (data, label, index = null) => {
  const found = findSkill(data, label, index);
  if (!found || !canImprove(found.key) || found.entry.checked === true) return false;
  found.entry.checked = true;
  return true;
};

const setSkillValue = (entry, value) => {
  entry.value = value;
  entry.half = Math.floor(value / 2);
  entry.fifth = Math.floor(value / 5);
};

const skillLabel = (key, entry) => {
  const specialty = entry.specialty || entry.language || '';
  return specialty ? `${key}: ${specialty}` : key;
};

// The development phase: each ticked skill rolls d100, and one over its value (or 96 and up)
// gains 1d10; a skill reaching 90 brings 2d6 Sanity. The boxes are cleared. recoverLuck: Luck
// rolls too, and gains 1d10 on a roll over it (at most 99).
// Returns { skills: [{ label, roll, gain, from, to }], sanityGain, luck: { roll, gain, from, to } | null }.
export const developCharacter = (data, { recoverLuck = false } = {}, random = Math.random) => {
  const skills = [];
  let sanityGain = 0;

  for (const [key, value] of Object.entries(isPlainObject(data.skills) ? data.skills : {})) {
    for (const entry of Array.isArray(value) ? value : [value]) {
      if (!isPlainObject(entry) || entry.checked !== true) continue;
      entry.checked = false;
      if (!canImprove(key)) continue;

      const from = toInt(entry.value);
      const roll = rollDie(100, random);
      const gain = roll > from || roll >= 96 ? rollDie(10, random) : 0;
      const to = Math.min(MAX_CHECK_VALUE, from + gain);
      if (gain > 0) setSkillValue(entry, to);
      if (from < 90 && to >= 90) sanityGain += rollDie(6, random) + rollDie(6, random);
      skills.push({ label: skillLabel(key, entry), roll, gain, from, to });
    }
  }

  const derived = objectAt(data, 'derivedAttributes');
  let luck = null;
  if (recoverLuck) {
    const luckData = objectAt(derived, 'luck');
    const from = toInt(luckData.current);
    const roll = rollDie(100, random);
    const gain = roll > from ? rollDie(10, random) : 0;
    const to = Math.min(99, from + gain);
    luckData.current = to;
    luck = { roll, gain, from, to };
  }

  if (sanityGain > 0) {
    const sanity = objectAt(derived, 'sanityPoints');
    const maximum = toInt(sanity.maximum, 99);
    sanity.current = Math.min(maximum, toInt(sanity.current) + sanityGain);
  }

  return { skills, sanityGain, luck };
};

// Marks a condition; adds its name to `added` if it was not marked
const markCondition = (data, name, added) => {
  const conditions = objectAt(data, 'conditions');
  if (conditions[name] !== true) {
    conditions[name] = true;
    added.push(name);
  }
};

// Damage taken: hit points go down (not below 0). A single blow of half the maximum or more is
// a major wound, of the maximum or more is death; at 0 the character is dying after a major
// wound, unconscious otherwise. Returns { before, after, added: [condition] }.
export const applyDamage = (data, amount) => {
  const hp = objectAt(objectAt(data, 'derivedAttributes'), 'hitPoints');
  const maximum = Math.max(1, toInt(hp.maximum, 10));
  const before = Math.max(0, toInt(hp.current, maximum));
  const after = Math.max(0, before - amount);
  hp.current = after;

  const added = [];
  if (amount > 0) {
    if (amount >= maximum) {
      markCondition(data, 'dead', added);
    } else {
      if (amount * 2 >= maximum) markCondition(data, 'majorWound', added);
      if (after === 0) markCondition(data, data.conditions?.majorWound === true ? 'dying' : 'unconscious', added);
    }
  }
  return { before, after, added };
};

// Sanity lost: Sanity goes down (not below 0, which is permanent insanity). Losing a fifth of
// what the character had at the start of the day (sanityPoints.dayStart, see startNewDay) is
// indefinite insanity. Losing 5 or more at once calls for an Intelligence check: a success means
// the character grasps what they saw and is temporarily insane.
// Returns { before, after, added: [condition], insanityCheck: { value, roll, level } | null }.
export const applySanityLoss = (data, amount, random = Math.random) => {
  const sanity = objectAt(objectAt(data, 'derivedAttributes'), 'sanityPoints');
  const before = Math.max(0, toInt(sanity.current));
  const after = Math.max(0, before - amount);
  if (!Number.isInteger(sanity.dayStart)) sanity.dayStart = before;
  sanity.current = after;

  const added = [];
  let insanityCheck = null;
  if (amount > 0) {
    if (after === 0) {
      markCondition(data, 'permanentInsanity', added);
    } else {
      if (sanity.dayStart - after >= Math.max(1, Math.floor(sanity.dayStart / 5))) {
        markCondition(data, 'indefiniteInsanity', added);
      }
      if (amount >= 5) {
        const value = Math.min(MAX_CHECK_VALUE, Math.max(0, toInt(data.characteristics?.intelligence?.value, 50)));
        const rolled = rollCheck({ value, kind: 'characteristic' }, random);
        insanityCheck = { value, roll: rolled.roll, level: rolled.level };
        if (isSuccess(rolled.level)) markCondition(data, 'temporaryInsanity', added);
      }
    }
  }
  return { before, after, added, insanityCheck };
};

// A new day of play: Sanity lost from now on counts towards indefinite insanity afresh
export const startNewDay = (data) => {
  const sanity = objectAt(objectAt(data, 'derivedAttributes'), 'sanityPoints');
  sanity.dayStart = Math.max(0, toInt(sanity.current));
};

// The value a level of success needs: the whole value, half of it or a fifth
const LEVEL_TARGETS = {
  [ROLL_RESULT_TYPES.SUCCESS]: (value) => value,
  [ROLL_RESULT_TYPES.HARD_SUCCESS]: (value) => Math.floor(value / 2),
  [ROLL_RESULT_TYPES.EXTREME_SUCCESS]: (value) => Math.floor(value / 5)
};
export const LUCK_LEVELS = Object.keys(LEVEL_TARGETS);

// The Luck it takes to bring a check's roll down to a level (regular, hard or extreme success):
// a point for each point of the roll over what the level needs. 0 or less: the roll is there.
export const luckCost = (roll, value, level) => roll - LEVEL_TARGETS[level](value);

const RANK = {
  [ROLL_RESULT_TYPES.CRITICAL_FAILURE]: 0,
  [ROLL_RESULT_TYPES.FAILURE]: 1,
  [ROLL_RESULT_TYPES.SUCCESS]: 2,
  [ROLL_RESULT_TYPES.HARD_SUCCESS]: 3,
  [ROLL_RESULT_TYPES.EXTREME_SUCCESS]: 4,
  [ROLL_RESULT_TYPES.CRITICAL_SUCCESS]: 5
};

// Who wins an opposed check, sides being { level, value }: the higher level of success; at the
// same level, the higher value. 0 or 1, or null when both fail or nothing tells them apart.
export const opposedWinner = (a, b) => {
  if (!isSuccess(a.level) && !isSuccess(b.level)) return null;
  if (RANK[a.level] !== RANK[b.level]) return RANK[a.level] > RANK[b.level] ? 0 : 1;
  if (a.value !== b.value) return a.value > b.value ? 0 : 1;
  return null;
};
