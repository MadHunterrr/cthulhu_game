// Dice rules (server/utils/diceRules.js): dice expressions, d100 checks with bonus and penalty
// dice, levels of success and sanity losses.
// Run: node tests/unit/dice-rules.test.js
import { pathToFileURL } from 'url';
import { ROOT, check, crash, finish } from '../helpers/harness.js';

const rules = await import(pathToFileURL(`${ROOT}/server/utils/diceRules.js`));
const {
  parseExpression, rollExpression, expressionMaximum, successLevel, rollCheck, isSuccess,
  parseSanityLoss, rollSanityLoss, rollSingle, MAX_DICE_SIDES
} = rules;

// A random() that makes the dice fall as told: each number is the face of the next die rolled.
// sides: the dice it is for (a d10 of a check shows 0-9 as 1-10, so pass the face + 1)
const dice = (sides, ...faces) => {
  const queue = faces.map((face) => (face - 0.5) / sides);
  return () => {
    if (queue.length === 0) throw new Error('more dice rolled than the test set');
    return queue.shift();
  };
};
// A check's dice: the units die, then the tens dice, as the digits they show (0-9)
const checkDice = (units, ...tens) => dice(10, units + 1, ...tens.map((t) => t + 1));

try {
  // ---- expressions ----
  const text = (input) => parseExpression(input)?.text ?? null;
  check('X1 3d6×5', text('3d6×5') === '3d6×5', text('3d6×5'));
  check('X2 Ukrainian dice and x for times, brackets kept', text('(2к6+6)x5') === '(2d6+6)×5', text('(2к6+6)x5'));
  check('X3 two kinds of dice', text('1к3+1к4') === '1d3+1d4');
  check('X4 a multiplied sum needs brackets', text('2d6+6*5') === null);
  check('X5 d100 is one die', text('d100') === '1d100');
  check('X6 a number may be taken away', text('1d3-2') === '1d3-2');
  check('X7 a plain number is not a roll', text('5') === null);
  check(`X8 dice above d${MAX_DICE_SIDES} are refused`, text('1d1001') === null && text(`1d${MAX_DICE_SIDES}`) === `1d${MAX_DICE_SIDES}`);
  check('X9 more than 100 dice are refused', text('101d6') === null && text('100d6') === '100d6');
  check('X10 one bracketed term', text('(1d6)*2') === '1d6×2');
  check('X11 capitals and spaces', text('1D6 + 2') === '1d6+2');
  check('X12 nonsense', ['', '   ', 'abc', 'd', '1d', '2d1', '1d6+', '+', '1d6**2', '1d6×0', '1d6×101', null, 42].every((x) => parseExpression(x) === null));
  check('X13 a term after the first needs its sign', text('1d6 2') === null && text('1d6 + 2') === '1d6+2');
  check('X14 too long', text(`1d6${'+1'.repeat(40)}`) === null);
  check('X15 Ukrainian Д and Latin x', text('2Д6x3') === '2d6×3');

  let rolled = rollExpression(parseExpression('2d6+6'), dice(6, 3, 5));
  check('R1 2d6+6 adds the dice and the number', rolled.total === 14 && rolled.expression === '2d6+6' && JSON.stringify(rolled.terms[0].rolls) === '[3,5]', JSON.stringify(rolled));
  rolled = rollExpression(parseExpression('3d6×5'), dice(6, 1, 2, 3));
  check('R2 3d6×5 multiplies the sum', rolled.total === 30 && rolled.multiplier === 5);
  rolled = rollExpression(parseExpression('1d3-2'), dice(3, 1));
  check('R3 a total may go below zero', rolled.total === -1);
  const d4then6 = [3.5 / 4, 5.5 / 6];
  rolled = rollExpression(parseExpression('(1d4+1d6)×2'), () => d4then6.shift());
  check('R4 a bracketed sum times two', rolled.total === (4 + 6) * 2, JSON.stringify(rolled));
  check('R5 the most an expression gives', expressionMaximum(parseExpression('2d6+6')) === 18 &&
    expressionMaximum(parseExpression('(1d6-1)×2')) === 10 && expressionMaximum(parseExpression('1d4-1d6')) === 3);

  const single = rollSingle(20, () => 0.999);
  check('R6 a button die', single.diceType === 'd20' && single.result === 20 && rollSingle(20, () => 0).result === 1);

  // ---- levels of success ----
  const level = (roll, value) => successLevel(roll, value);
  check('L1 01 is a critical success', level(1, 10) === 'critical_success' && level(1, 1) === 'critical_success');
  check('L2 100 is a fumble whatever the value', level(100, 90) === 'critical_failure' && level(100, 150) === 'critical_failure');
  check('L3 96-99 is a fumble under 50 only', level(96, 49) === 'critical_failure' && level(99, 30) === 'critical_failure' && level(96, 50) === 'failure');
  check('L4 96 succeeds against 97', level(96, 97) === 'success');
  check('L5 a fifth or less is extreme', level(10, 50) === 'extreme_success' && level(2, 10) === 'extreme_success');
  check('L6 half or less is hard', level(11, 50) === 'hard_success' && level(25, 50) === 'hard_success' && level(3, 10) === 'hard_success');
  check('L7 the value or less succeeds', level(26, 50) === 'success' && level(50, 50) === 'success');
  check('L8 above the value fails', level(51, 50) === 'failure');
  check('L9 isSuccess', isSuccess('extreme_success') && isSuccess('critical_success') && !isSuccess('failure') && !isSuccess('critical_failure'));

  // ---- d100 checks ----
  let c = rollCheck({ value: 50 }, checkDice(5, 3));
  check('C1 tens and units make the roll', c.roll === 35 && c.units === 5 && JSON.stringify(c.tens) === '[30]' && c.level === 'success', JSON.stringify(c));
  c = rollCheck({ value: 50, bonus: 1 }, checkDice(5, 7, 2));
  check('C2 a bonus die takes the lower tens', c.roll === 25 && c.tens.length === 2 && c.level === 'hard_success', JSON.stringify(c));
  c = rollCheck({ value: 60, penalty: 2 }, checkDice(0, 0, 3, 9));
  check('C3 penalty dice take the highest, 00 with 0 is 100', c.roll === 100 && c.tens.length === 3 && c.level === 'critical_failure', JSON.stringify(c));
  c = rollCheck({ value: 60, bonus: 1 }, checkDice(0, 0, 5));
  check('C4 with a bonus die, 100 gives way to 50', c.roll === 50, JSON.stringify(c));
  c = rollCheck({ value: 60, bonus: 1, penalty: 1 }, checkDice(4, 4));
  check('C5 a bonus and a penalty die cancel out', c.roll === 44 && c.tens.length === 1);
  c = rollCheck({ value: 60, bonus: 3 }, checkDice(4, 4, 5, 6));
  check('C6 at most two extra dice', c.tens.length === 3);
  c = rollCheck({ value: 60, kind: 'sanity' }, checkDice(0, 1));
  check('C7 Sanity only succeeds or fails', c.roll === 10 && c.level === 'success', JSON.stringify(c));
  c = rollCheck({ value: 60, kind: 'luck' }, checkDice(1, 0));
  check('C8 a Luck roll of 01 is still critical', c.roll === 1 && c.level === 'critical_success');
  c = rollCheck({ value: 60, kind: 'skill' }, checkDice(0, 1));
  check('C9 the same roll on a skill is extreme', c.level === 'extreme_success');

  // ---- sanity losses ----
  const loss = parseSanityLoss('0/1d4');
  check('S1 0/1d4', loss?.text === '0/1d4' && loss.onSuccess.terms[0].constant === 0, JSON.stringify(loss));
  check('S2 Ukrainian dice and a number added', parseSanityLoss('1/1к6+1')?.text === '1/1d6+1');
  check('S3 dice on both sides', parseSanityLoss('1d10/1d100')?.text === '1d10/1d100');
  check('S4 wrong losses', ['1d4', 'a/b', '0/1d4/2', '1000/1', '', '/', '0/', null].every((x) => parseSanityLoss(x) === null));
  check('S5 numbers on both sides', parseSanityLoss('0/0')?.text === '0/0');
  const big = parseSanityLoss('1/1d6+1');
  let lost = rollSanityLoss(big, 'success', dice(6, 4));
  check('S6 a success loses the first side', lost.total === 1 && !lost.maximum, JSON.stringify(lost));
  lost = rollSanityLoss(big, 'failure', dice(6, 4));
  check('S7 a failure rolls the second side', lost.total === 5 && lost.expression === '1d6+1', JSON.stringify(lost));
  lost = rollSanityLoss(big, 'critical_failure', () => { throw new Error('no dice on a fumble'); });
  check('S8 a fumble loses the most the second side gives', lost.total === 7 && lost.maximum === true, JSON.stringify(lost));
  lost = rollSanityLoss(big, 'critical_success', dice(6, 6));
  check('S9 a critical success loses the first side', lost.total === 1);
} catch (e) {
  crash(e);
}

await finish();
