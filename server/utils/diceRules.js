import { ROLL_RESULT_TYPES } from './constants.js';

// Dice rules: dice expressions, d100 checks with bonus and penalty dice, levels of success and
// sanity losses (Call of Cthulhu 7th edition). random() returns a number in [0, 1): tests pass
// their own.

// The largest die a room's buttons and expressions may have (the editor says the same)
export const MAX_DICE_SIDES = 1000;
// An expression: at most this long, with this many terms and dice in all
const MAX_EXPRESSION_LENGTH = 60;
const MAX_TERMS = 10;
const MAX_DICE_PER_ROLL = 100;
const MAX_CONSTANT = 1000;
const MAX_MULTIPLIER = 100;
// A check's value (skills may go past 100) and its bonus or penalty dice
export const MAX_CHECK_VALUE = 200;
export const MAX_EXTRA_DICE = 2;

export const rollDie = (sides, random = Math.random) => Math.floor(random() * sides) + 1;

// One die of the room's buttons: { diceType: 'd20', result }
export const rollSingle = (sides, random = Math.random) => ({
  diceType: `d${sides}`,
  result: rollDie(sides, random)
});

// People write dice their own way: 3d6, 3к6 or 3Д6 (Ukrainian), ×5, x5, х5 or *5, with spaces
// or without. Digits apart ("1d6 2") are not one number: that gives '', which reads as nothing.
const normalizeExpression = (text) => (/\d\s+\d/.test(text) ? '' :
  text.toLowerCase().replace(/\s+/g, '').replace(/[кд]/g, 'd').replace(/[×xх]/g, '*'));

const TERM = /^([+-]?)(?:(\d*)d(\d+)|(\d+))/;

// A dice expression such as "1d3+1d4", "2d6+6", "3d6×5" or "(2d6+6)×5": a sum of dice and
// numbers, which may be multiplied as a whole. A multiplied sum of several terms needs its
// brackets, so that "2d6+6×5" is never read two ways. Returns { text, terms, multiplier },
// with terms [{ sign, count, sides }] for dice and [{ sign, constant }] for numbers, or null.
export const parseExpression = (input) => {
  if (typeof input !== 'string') return null;
  let rest = normalizeExpression(input);
  if (!rest || rest.length > MAX_EXPRESSION_LENGTH) return null;

  let multiplier = 1;
  const multiplied = /\*(\d+)$/.exec(rest);
  if (multiplied) {
    multiplier = Number(multiplied[1]);
    rest = rest.slice(0, multiplied.index);
    if (multiplier < 1 || multiplier > MAX_MULTIPLIER) return null;
  }

  const bracketed = rest.startsWith('(') && rest.endsWith(')');
  if (bracketed) rest = rest.slice(1, -1);

  const terms = [];
  let dice = 0;
  while (rest) {
    const match = TERM.exec(rest);
    // Every term after the first starts with its sign
    if (!match || (terms.length > 0 && !match[1])) return null;
    rest = rest.slice(match[0].length);

    const sign = match[1] === '-' ? -1 : 1;
    if (match[3] !== undefined) {
      const count = match[2] === '' ? 1 : Number(match[2]);
      const sides = Number(match[3]);
      if (count < 1 || sides < 2 || sides > MAX_DICE_SIDES) return null;
      dice += count;
      terms.push({ sign, count, sides });
    } else {
      const constant = Number(match[4]);
      if (constant > MAX_CONSTANT) return null;
      terms.push({ sign, constant });
    }
    if (terms.length > MAX_TERMS || dice > MAX_DICE_PER_ROLL) return null;
  }

  if (terms.length === 0 || dice === 0) return null;
  if (multiplier !== 1 && terms.length > 1 && !bracketed) return null;

  const sum = terms.map((term, i) => {
    const sign = term.sign < 0 ? '-' : (i > 0 ? '+' : '');
    return sign + (term.constant !== undefined ? term.constant : `${term.count}d${term.sides}`);
  }).join('');
  const text = multiplier === 1 ? sum : `${terms.length > 1 ? `(${sum})` : sum}×${multiplier}`;

  return { text, terms, multiplier };
};

// Rolls a parsed expression: { expression, total, terms, multiplier }, each dice term with
// its rolls
export const rollExpression = (parsed, random = Math.random) => {
  let sum = 0;
  const terms = parsed.terms.map((term) => {
    if (term.constant !== undefined) {
      sum += term.sign * term.constant;
      return { ...term };
    }
    const rolls = Array.from({ length: term.count }, () => rollDie(term.sides, random));
    sum += term.sign * rolls.reduce((a, b) => a + b, 0);
    return { ...term, rolls };
  });
  return { expression: parsed.text, total: sum * parsed.multiplier, terms, multiplier: parsed.multiplier };
};

// The most a parsed expression can give (a fumbled sanity check loses that much)
export const expressionMaximum = (parsed) =>
  parsed.terms.reduce((total, term) => {
    if (term.constant !== undefined) return total + term.sign * term.constant;
    return total + term.sign * (term.sign > 0 ? term.count * term.sides : term.count);
  }, 0) * parsed.multiplier;

// The level of success of a d100 roll against a value (Call of Cthulhu 7th edition): 01 is a
// critical success; 100 is a fumble, and so is 96 or more when the value is under 50; a fifth
// of the value or less is an extreme success, half or less a hard one.
export const successLevel = (roll, value) => {
  if (roll === 100 || (value < 50 && roll >= 96)) return ROLL_RESULT_TYPES.CRITICAL_FAILURE;
  if (roll === 1) return ROLL_RESULT_TYPES.CRITICAL_SUCCESS;
  if (roll <= Math.floor(value / 5)) return ROLL_RESULT_TYPES.EXTREME_SUCCESS;
  if (roll <= Math.floor(value / 2)) return ROLL_RESULT_TYPES.HARD_SUCCESS;
  if (roll <= value) return ROLL_RESULT_TYPES.SUCCESS;
  return ROLL_RESULT_TYPES.FAILURE;
};

// Sanity and Luck rolls only succeed or fail (critical successes and fumbles still count)
const PLAIN_SUCCESS_KINDS = ['sanity', 'luck'];

// A d100 check: one units die and a tens die, plus one more tens die for each bonus or penalty
// die (they cancel out, at most two either way). A bonus takes the lowest result, a penalty the
// highest; 00 with 0 is 100. Returns { roll, tens, units, level }.
export const rollCheck = ({ value, bonus = 0, penalty = 0, kind = 'skill' }, random = Math.random) => {
  const extra = Math.max(-MAX_EXTRA_DICE, Math.min(MAX_EXTRA_DICE, bonus - penalty));
  const units = rollDie(10, random) - 1;
  const tens = Array.from({ length: 1 + Math.abs(extra) }, () => (rollDie(10, random) - 1) * 10);
  const results = tens.map((ten) => ten + units || 100);
  const roll = extra > 0 ? Math.min(...results) : extra < 0 ? Math.max(...results) : results[0];

  let level = successLevel(roll, value);
  if (PLAIN_SUCCESS_KINDS.includes(kind) &&
      (level === ROLL_RESULT_TYPES.EXTREME_SUCCESS || level === ROLL_RESULT_TYPES.HARD_SUCCESS)) {
    level = ROLL_RESULT_TYPES.SUCCESS;
  }
  return { roll, tens, units, level };
};

export const isSuccess = (level) =>
  level !== ROLL_RESULT_TYPES.FAILURE && level !== ROLL_RESULT_TYPES.CRITICAL_FAILURE;

// A sanity loss written as success/failure, such as "0/1d4" or "1/1d6+1".
// Returns { text, onSuccess, onFailure } (parsed expressions; a plain 0 is a constant), or null.
export const parseSanityLoss = (input) => {
  if (typeof input !== 'string') return null;
  const parts = input.split('/');
  if (parts.length !== 2) return null;
  const [onSuccess, onFailure] = parts.map((part) => parseLoss(part));
  if (!onSuccess || !onFailure) return null;
  return { text: `${onSuccess.text}/${onFailure.text}`, onSuccess, onFailure };
};

// One side of a sanity loss: an expression, or a plain number (no dice)
const parseLoss = (part) => {
  const number = normalizeExpression(part);
  if (/^\d{1,3}$/.test(number)) {
    const constant = Number(number);
    return { text: String(constant), terms: [{ sign: 1, constant }], multiplier: 1 };
  }
  return parseExpression(part);
};

// What a sanity check costs: the success side on a success, the failure side on a failure,
// and the most the failure side can give on a fumble. Returns { expression, total, terms,
// maximum } (maximum: true when the fumble rule gave it).
export const rollSanityLoss = (loss, level, random = Math.random) => {
  if (level === ROLL_RESULT_TYPES.CRITICAL_FAILURE) {
    return { expression: loss.onFailure.text, total: expressionMaximum(loss.onFailure), terms: [], maximum: true };
  }
  const side = isSuccess(level) ? loss.onSuccess : loss.onFailure;
  const rolled = rollExpression(side, random);
  return { expression: rolled.expression, total: rolled.total, terms: rolled.terms, maximum: false };
};
