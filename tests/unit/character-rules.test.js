// What characteristics give (client/characterRules.js), the sheet's words in both languages
// (client/sheetTerms.js) and how rolls read (client/rolls.js).
// Run: node tests/unit/character-rules.test.js
import { pathToFileURL } from 'url';
import { ROOT, check, crash, finish } from '../helpers/harness.js';

const load = (file) => import(pathToFileURL(`${ROOT}/client/${file}`));
const { movementRate, buildAndDamageBonus, derivedValues, normalizeDamageBonus, expandDamageBonus } = await load('characterRules.js');
const { sheetTerm, sheetTermId, skillKey } = await load('sheetTerms.js');
const { describeRoll, checkLabel, localizeDice } = await load('rolls.js');
const { i18n } = await load('i18n.js');

const inLanguage = (locale) => { i18n.locale = locale; i18n.currentTranslations = i18n.translations[locale]; };

try {
  // ---- derived values ----
  const d = derivedValues({ str: 60, con: 55, siz: 65, dex: 70, pow: 45, edu: 80, age: 25, mythos: 4 });
  check('D1 hit points: (CON + SIZ) / 10, down', d.hitPoints === 12, JSON.stringify(d));
  check('D2 magic points: POW / 5', d.magicPoints === 9);
  check('D3 Sanity starts at POW, at most 99 - Cthulhu Mythos', d.startingSanity === 45 && d.maxSanity === 95);
  check('D4 Dodge: DEX / 2; own language: EDU', d.dodge === 35 && d.languageOwn === 80);
  check('D5 STR + SIZ 125 gives +1d4 and build 1', d.damageBonus === '+1d4' && d.build === 1);

  check('M1 movement 7 when STR and DEX are both below SIZ', movementRate({ str: 40, dex: 40, siz: 60 }) === 7);
  check('M2 movement 9 when both are above SIZ', movementRate({ str: 70, dex: 70, siz: 60 }) === 9);
  check('M3 movement 8 otherwise', movementRate({ str: 70, dex: 40, siz: 60 }) === 8 && movementRate({ str: 60, dex: 60, siz: 60 }) === 8);
  check('M4 one less from 40, one more each decade', movementRate({ str: 70, dex: 70, siz: 60, age: 39 }) === 9 &&
    movementRate({ str: 70, dex: 70, siz: 60, age: 40 }) === 8 && movementRate({ str: 70, dex: 70, siz: 60, age: 59 }) === 7);
  check('M5 at most five less', movementRate({ str: 70, dex: 70, siz: 60, age: 95 }) === 4);

  const table = [[64, -2, '-2'], [65, -1, '-1'], [84, -1, '-1'], [85, 0, '0'], [124, 0, '0'], [125, 1, '+1d4'],
    [164, 1, '+1d4'], [165, 2, '+1d6'], [204, 2, '+1d6'], [205, 3, '+2d6'], [284, 3, '+2d6'], [285, 4, '+3d6'], [365, 5, '+4d6']];
  const wrong = table.filter(([sum, build, bonus]) => {
    const got = buildAndDamageBonus(sum);
    return got.build !== build || got.damageBonus !== bonus;
  });
  check('B1 build and damage bonus by STR + SIZ', wrong.length === 0, JSON.stringify(wrong));

  check('B2 damage bonuses compare in one form', normalizeDamageBonus('+1К4') === '+1d4' && normalizeDamageBonus('1D4') === '+1d4' &&
    normalizeDamageBonus('Немає') === '0' && normalizeDamageBonus('-0') === '0' && normalizeDamageBonus(' - 1 ') === '-1');
  check('B3 DB in a weapon\'s damage takes the bonus', expandDamageBonus('1D3 + DB', '+1d4') === '1D3+1d4' &&
    expandDamageBonus('1К3 + БП', '-1') === '1К3-1' && expandDamageBonus('1d3+db', '0') === '1d3');
  check('B4 a word that only starts with DB is left alone', expandDamageBonus('1d6+DBX', '+1d4') === '1d6+DBX');

  // ---- the sheet's words ----
  inLanguage('en');
  check('T1 a Ukrainian skill reads in English', sheetTerm('skill', 'Ухиляння') === 'Dodge');
  check('T2 another spelling of the same skill', sheetTerm('skill', 'Міфи Ктулху') === 'Cthulhu Mythos' && sheetTermId('skill', 'Міти Ктулху') === 'cthulhuMythos');
  check('T3 an unknown word stays as written', sheetTerm('skill', 'Пілотування дирижабля') === 'Пілотування дирижабля');
  check('T4 weapon, damage, armour and status', sheetTerm('weapon', 'Рукопашний') === 'Unarmed' && sheetTerm('damage', '1К3 + БП') === '1D3 + DB' &&
    sheetTerm('armor', 'Немає') === 'None' && sheetTerm('status', 'живий') === 'alive');
  inLanguage('ua');
  check('T5 an English skill reads in Ukrainian', sheetTerm('skill', 'Dodge') === 'Ухиляння' && sheetTerm('skill', 'cthulhu mythos') === 'Міти Ктулху');
  check('T7 a word already in the interface\'s language stays as written', sheetTerm('armor', 'Немає') === 'Немає' &&
    sheetTerm('armor', 'Відсутня') === 'Відсутня' && sheetTerm('skill', 'Міфи Ктулху') === 'Міфи Ктулху');
  check('T6 a sheet\'s key for a known skill, in either language', skillKey({ 'Ухиляння': {} }, 'dodge') === 'Ухиляння' &&
    skillKey({ Dodge: {} }, 'dodge') === 'Dodge' && skillKey({}, 'dodge') === null);

  // ---- how rolls read ----
  const roll = (extra) => ({ userId: 1, username: 'keeper', timestamp: 0, ...extra });
  let shown = describeRoll(roll({
    diceType: 'check', result: 25, resultType: 'hard_success',
    details: { kind: 'skill', label: 'Ухиляння', value: 50, bonus: 1, penalty: 0, tens: [70, 20], units: 5 }
  }));
  check('W1 a check in Ukrainian: skill, bonus dice, result and level', shown.text === 'keeper: Ухиляння 50 [бонусних кубиків: 1: 75, 25] → 25 — Складний успіх', shown.text);
  inLanguage('en');
  shown = describeRoll(roll({
    diceType: 'check', result: 25, resultType: 'hard_success',
    details: { kind: 'skill', label: 'Ухиляння', value: 50, bonus: 0, penalty: 0, tens: [20], units: 5, characterName: 'Ada' }
  }));
  check('W2 the same skill reads in English, with the character', shown.text === 'keeper (Ada): Dodge 50 → 25 — Hard success', shown.text);
  shown = describeRoll(roll({
    diceType: 'check', result: 100, resultType: 'critical_failure', hidden: true,
    details: { kind: 'sanity', value: 40, bonus: 0, penalty: 0, tens: [0], units: 0, loss: { expression: '1d6+1', total: 7, maximum: true } }
  }));
  check('W3 a hidden fumbled Sanity roll with its loss', shown.text === '🔒 hidden: keeper: SAN 40 → 100 — Fumble; Sanity loss 1d6+1: 7 (maximum)', shown.text);
  inLanguage('ua');
  shown = describeRoll(roll({
    diceType: 'expression', result: 30,
    details: { expression: '3d6×5', multiplier: 5, terms: [{ sign: 1, count: 3, sides: 6, rolls: [1, 2, 3] }] }
  }));
  check('W4 an expression with its dice, in Ukrainian dice', shown.text === 'keeper кинув 3к6×5: 30 ((1+2+3)×5)', shown.text);
  shown = describeRoll(roll({ diceType: 'd20', result: 7 }));
  check('W5 a button die', shown.text === 'keeper кинув к20: 7', shown.text);
  check('W6 a characteristic and a skill with its specialty', checkLabel({ kind: 'characteristic', label: 'strength' }) === 'СИЛ' &&
    checkLabel({ kind: 'skill', label: 'Fighting: Brawl' }) === 'Бій: Рукопашний', checkLabel({ kind: 'skill', label: 'Fighting: Brawl' }));
  check('W7 dice as the interface writes them', localizeDice('(2d6+6)×5') === '(2к6+6)×5');
} catch (e) {
  crash(e);
}

await finish();
