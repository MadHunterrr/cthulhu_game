// How rolls read on the page: the dice results list and the overlay. The server sends what was
// rolled (see handleRollDice in server/socket/handlers.js); the words come from the interface's
// language, so that everyone reads a roll in their own.
import { i18n } from './i18n.js';
import { sheetTerm } from './sheetTerms.js';

// "3d6×5" as the interface writes dice (3к6×5 in Ukrainian)
export function localizeDice(expression) {
  return String(expression).replace(/(\d*)d(\d+)/g, (all, count, sides) => `${count}${i18n.t('room.dicePrefix')}${sides}`);
}

// What a check was made against, in the interface's language: a skill (with its specialty),
// a characteristic, Sanity, Luck or a value typed in
export function checkLabel(details = {}) {
  switch (details.kind) {
    case 'characteristic': {
      const key = `room.char_${details.label}`;
      const name = i18n.t(key);
      return name === key ? details.label : name;
    }
    case 'sanity':
      return i18n.t('room.sanity');
    case 'luck':
      return i18n.t('room.luck');
    case 'value':
      return i18n.t('dice.valueCheck');
    default: {
      const label = String(details.label ?? '');
      const split = label.indexOf(': ');
      return split < 0
        ? sheetTerm('skill', label)
        : `${sheetTerm('skill', label.slice(0, split))}: ${sheetTerm('specialty', label.slice(split + 2))}`;
    }
  }
}

export const levelText = (level) => (level ? i18n.t(`dice.levels.${level}`) : '');

// "4+3+4" for an expression's dice and numbers, "×5" after them
function expressionBreakdown(details) {
  const parts = (details.terms || []).map((term, i) => {
    const sign = term.sign < 0 ? '−' : (i > 0 ? '+' : '');
    const value = term.constant !== undefined ? term.constant : (term.rolls || []).join('+');
    return term.constant === undefined && (term.rolls || []).length > 1 && (details.terms.length > 1 || term.sign < 0)
      ? `${sign}(${value})`
      : `${sign}${value}`;
  }).join('');
  return details.multiplier > 1 ? `(${parts})×${details.multiplier}` : parts;
}

// The d100 results of a check with bonus or penalty dice: each tens die with the units die
function checkCandidates(details) {
  if (!Array.isArray(details.tens) || details.tens.length < 2) return '';
  const results = details.tens.map((ten) => (ten + details.units) || 100);
  const which = details.bonus > details.penalty ? 'dice.bonusDice' : 'dice.penaltyDice';
  return ` [${i18n.t(which, { count: details.tens.length - 1 })}: ${results.join(', ')}]`;
}

function sanityLossText(loss) {
  if (!loss) return '';
  const text = i18n.t('dice.sanityLossResult', { expression: localizeDice(loss.expression), total: loss.total });
  return `; ${text}${loss.maximum ? ` ${i18n.t('dice.lossMaximum')}` : ''}`;
}

// The conditions a roll brought, in the interface's language: ", major wound, dying"
const conditionsText = (added) => (Array.isArray(added) && added.length
  ? `, ${added.map((name) => i18n.t(`conditions.${name}`)).join(', ')}`
  : '');

// What a roll did to a sheet it was applied to (see roll:apply on the server)
export function appliedText(entry) {
  const values = { name: entry.name, amount: entry.amount, before: entry.before, after: entry.after };
  if (entry.kind === 'sanity') {
    const check = entry.insanityCheck
      ? `, ${i18n.t('dice.insanityCheck', { value: entry.insanityCheck.value, roll: entry.insanityCheck.roll, level: levelText(entry.insanityCheck.level) })}`
      : '';
    return `${i18n.t('dice.appliedSanity', values)}${check}${conditionsText(entry.added)}`;
  }
  const armor = entry.armor ? ` ${i18n.t('dice.armorAbsorbed', { armor: entry.armor })}` : '';
  return `${i18n.t('dice.appliedDamage', values)}${armor}${conditionsText(entry.added)}`;
}

const appliedList = (details) => (Array.isArray(details?.applied) && details.applied.length
  ? `; ${details.applied.map(appliedText).join('; ')}`
  : '');

// "(Luck −12, was: Failure)", after a check Luck was spent on
const luckText = (details) => (details.luckSpent
  ? ` (${i18n.t('dice.luckSpentText', { cost: details.luckSpent, level: levelText(details.levelBefore) })})`
  : '');

// The development phase: the skills that improved, Sanity and Luck gained
function developmentText(details) {
  const skills = Array.isArray(details.skills) ? details.skills : [];
  const improved = skills.filter((skill) => skill.gain > 0)
    .map((skill) => `${checkLabel({ kind: 'skill', label: skill.label })} ${skill.from}→${skill.to}`);
  const parts = [improved.length ? improved.join(', ') : i18n.t('dice.noImprovement', { count: skills.length })];
  if (details.sanityGain > 0) parts.push(i18n.t('dice.sanityGained', { gain: details.sanityGain }));
  if (details.luck) {
    parts.push(details.luck.gain > 0
      ? i18n.t('dice.luckRecovered', { from: details.luck.from, to: details.luck.to })
      : i18n.t('dice.luckNotRecovered', { roll: details.luck.roll }));
  }
  return parts.join('; ');
}

// One side of an opposed check: "Ada (Charm 50 → 23, Hard success)"
const opposedSide = (side) => `${side.name} (${checkLabel(side)} ${side.value} → ${side.roll}, ${levelText(side.level)})`;

function opposedWinnerText(details) {
  const winner = details.winner === 0 || details.winner === 1 ? details.sides?.[details.winner] : null;
  return winner ? i18n.t('dice.opposedWinner', { name: winner.name }) : i18n.t('dice.opposedNoWinner');
}

// { text, short }: the line for the results list, and the overlay's shorter one
export function describeRoll(data) {
  const who = data.details?.characterName && data.details.characterName !== data.username
    ? `${data.username} (${data.details.characterName})`
    : data.username;
  const hidden = data.hidden ? `🔒 ${i18n.t('dice.hiddenMark')}: ` : '';

  if (data.diceType === 'check' && data.details) {
    const details = data.details;
    const pushed = details.pushed ? `${i18n.t('dice.pushedMark')} ` : '';
    const label = `${pushed}${checkLabel(details)} ${details.value}`;
    const level = levelText(data.resultType);
    const text = `${hidden}${who}: ${label}${checkCandidates(details)} → ${data.result} — ${level}` +
      `${luckText(details)}${sanityLossText(details.loss)}${appliedList(details)}`;
    const short = `${who}: ${label} → ${data.result}, ${level}`;
    return { text, short };
  }

  if (data.diceType === 'opposed' && data.details) {
    const sides = Array.isArray(data.details.sides) ? data.details.sides : [];
    const winner = opposedWinnerText(data.details);
    return {
      text: `${hidden}${i18n.t('dice.opposed')}: ${sides.map(opposedSide).join(' — ')}. ${winner}`,
      short: `${i18n.t('dice.opposed')}: ${winner}`
    };
  }

  if (data.diceType === 'development' && data.details) {
    const name = data.details.characterName || data.username;
    return {
      text: `${name}: ${i18n.t('dice.development')} — ${developmentText(data.details)}`,
      short: `${name}: ${i18n.t('dice.development')}`
    };
  }

  if (data.diceType === 'expression' && data.details) {
    const expression = localizeDice(data.details.expression);
    const breakdown = expressionBreakdown(data.details);
    const text = `${hidden}${who} ${i18n.t('room.diceRolled')} ${expression}: ${data.result} (${breakdown})${appliedList(data.details)}`;
    return { text, short: `${who}: ${expression} = ${data.result}` };
  }

  const dice = localizeDice(`${String(data.diceType).replace(/^d/, '1d')}`).replace(/^1/, '');
  return {
    text: `${hidden}${who} ${i18n.t('room.diceRolled')} ${dice}: ${data.result}${appliedList(data.details)}`,
    short: `${who}: ${dice} = ${data.result}`
  };
}

// Whether the host ticked "hidden roll" (the box only the host's page shows, see main.js)
export function hiddenRollChosen() {
  const control = document.getElementById('hidden-roll-control');
  const box = document.getElementById('hidden-roll-checkbox');
  return Boolean(box?.checked && control && !control.classList.contains('hidden'));
}
