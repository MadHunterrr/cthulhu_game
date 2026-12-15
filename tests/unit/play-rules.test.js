// What rolls do to a sheet (server/utils/sheetRules.js): improvement boxes, the development
// phase, damage and Sanity loss with the conditions they bring, Luck spent, opposed checks.
// Fog of war: what players get of it (visibility.service.js) and how the host's areas add up
// (client/fogOfWar.js).
// Run: node tests/unit/play-rules.test.js
import { pathToFileURL } from 'url';
import { ROOT, check, crash, finish } from '../helpers/harness.js';

const load = (file) => import(pathToFileURL(`${ROOT}/${file}`));
const rules = await load('server/utils/sheetRules.js');
const { sanitizeFog, playerScenesUpdate, filterConfigForPlayer } = await load('server/services/visibility.service.js');
const { revealArea, hideArea, fogKey } = await load('client/fogOfWar.js');

// random() giving these dice in turn: [sides, result] -> the fraction that rolls it
const dice = (...rolls) => {
  const queue = rolls.map(([sides, result]) => (result - 0.5) / sides);
  return () => {
    if (queue.length === 0) throw new Error('more dice rolled than expected');
    return queue.shift();
  };
};

const sheet = (extra = {}) => ({
  characteristics: { intelligence: { value: 60 } },
  skills: {
    'Ухиляння': { value: 40, checked: false },
    'Міти Ктулху': { value: 5, checked: false },
    'Бій': [{ specialty: 'Бійка', value: 25, checked: false }, { specialty: 'Меч', value: 20, checked: false }]
  },
  derivedAttributes: {
    hitPoints: { current: 12, maximum: 12 },
    sanityPoints: { current: 50, maximum: 90 },
    luck: { current: 40 }
  },
  ...extra
});

try {
  // ---- improvement boxes ----
  let data = sheet();
  check('K1 a successful skill check ticks its box', rules.tickSkill(data, 'Ухиляння') === true && data.skills['Ухиляння'].checked === true);
  check('K2 ... once', rules.tickSkill(data, 'Ухиляння') === false);
  check('K3 Cthulhu Mythos has no box', rules.tickSkill(data, 'Міти Ктулху') === false && data.skills['Міти Ктулху'].checked === false &&
    !rules.canImprove('Cthulhu Mythos') && !rules.canImprove('Достаток') && rules.canImprove('Dodge'));
  check('K4 a specialty by its index', rules.tickSkill(data, 'Бій: Меч', 1) === true &&
    data.skills['Бій'][1].checked === true && data.skills['Бій'][0].checked === false);
  check('K5 an unknown skill or index ticks nothing', rules.tickSkill(data, 'Плавання') === false && rules.tickSkill(data, 'Бій: Спис', 5) === false);

  // ---- development ----
  data = sheet();
  data.skills['Ухиляння'].checked = true;
  data.skills['Бій'][0].checked = true;
  data.skills['Міти Ктулху'].checked = true;
  // Dodge 40: d100 = 75 > 40, gains d10 = 7; Brawl 25: d100 = 10, no gain
  let result = rules.developCharacter(data, {}, dice([100, 75], [10, 7], [100, 10]));
  check('V1 a roll over the skill gains 1d10', data.skills['Ухиляння'].value === 47 && data.skills['Ухиляння'].half === 23 &&
    data.skills['Ухиляння'].fifth === 9, JSON.stringify(data.skills['Ухиляння']));
  check('V2 a roll under it gains nothing', data.skills['Бій'][0].value === 25 && result.skills.length === 2 &&
    result.skills.some((s) => s.label === 'Бій: Бійка' && s.gain === 0), JSON.stringify(result));
  check('V3 every box is cleared, Cthulhu Mythos too (it does not roll)', !data.skills['Ухиляння'].checked &&
    !data.skills['Бій'][0].checked && !data.skills['Міти Ктулху'].checked);

  data = sheet();
  data.skills['Ухиляння'] = { value: 85, checked: true };
  // 97 >= 96: gains even over the value... 85 + 6 = 91 reaches 90: 2d6 = 4 + 5 Sanity
  result = rules.developCharacter(data, {}, dice([100, 97], [10, 6], [6, 4], [6, 5]));
  check('V4 reaching 90 brings 2d6 Sanity', data.skills['Ухиляння'].value === 91 && result.sanityGain === 9 &&
    data.derivedAttributes.sanityPoints.current === 59, JSON.stringify(result));

  data = sheet();
  data.derivedAttributes.sanityPoints = { current: 88, maximum: 90 };
  data.skills['Ухиляння'] = { value: 89, checked: true };
  rules.developCharacter(data, {}, dice([100, 99], [10, 10], [6, 6], [6, 6]));
  check('V5 ... but not over the Sanity maximum, and skills not over 200', data.derivedAttributes.sanityPoints.current === 90);

  data = sheet();
  result = rules.developCharacter(data, { recoverLuck: true }, dice([100, 70], [10, 3]));
  check('V6 Luck recovers 1d10 on a roll over it', result.luck?.from === 40 && result.luck.to === 43 && data.derivedAttributes.luck.current === 43);
  data = sheet();
  result = rules.developCharacter(data, { recoverLuck: true }, dice([100, 30]));
  check('V7 ... and not on a roll under it', result.luck?.gain === 0 && data.derivedAttributes.luck.current === 40);

  // ---- damage ----
  data = sheet();
  result = rules.applyDamage(data, 3);
  check('H1 damage takes hit points off', result.before === 12 && result.after === 9 && result.added.length === 0);
  result = rules.applyDamage(data, 6);
  check('H2 half the maximum at once is a major wound', result.after === 3 && result.added.join() === 'majorWound' && data.conditions.majorWound === true);
  result = rules.applyDamage(data, 5);
  check('H3 at 0 after a major wound: dying', result.after === 0 && result.added.includes('dying'), JSON.stringify(result));
  data = sheet();
  data.derivedAttributes.hitPoints.current = 4;
  result = rules.applyDamage(data, 4);
  check('H4 at 0 without one: unconscious', result.added.join() === 'unconscious');
  data = sheet();
  result = rules.applyDamage(data, 12);
  check('H5 the maximum at once kills', result.added.join() === 'dead' && data.conditions.dead === true);

  // ---- Sanity ----
  data = sheet();
  result = rules.applySanityLoss(data, 3, dice());
  check('S1 a loss takes Sanity off and notes where the day began', result.before === 50 && result.after === 47 &&
    data.derivedAttributes.sanityPoints.dayStart === 50 && result.insanityCheck === null && result.added.length === 0);
  result = rules.applySanityLoss(data, 7, dice([10, 1], [10, 9]));
  check('S2 5 or more at once: an INT check (failed: no temporary insanity)', result.insanityCheck?.value === 60 &&
    result.insanityCheck.roll === 80 && !result.added.includes('temporaryInsanity'), JSON.stringify(result));
  check('S3 a fifth of the day\'s Sanity lost: indefinite insanity', result.after === 40 && result.added.includes('indefiniteInsanity'));
  data = sheet();
  result = rules.applySanityLoss(data, 5, dice([10, 1], [10, 2]));
  check('S4 ... a passed INT check: temporary insanity', result.insanityCheck?.roll === 10 && result.added.includes('temporaryInsanity'));
  data = sheet();
  result = rules.applySanityLoss(data, 60, dice());
  check('S5 Sanity 0: permanent insanity', result.after === 0 && result.added.join() === 'permanentInsanity');
  data = sheet();
  rules.applySanityLoss(data, 4, dice());
  rules.startNewDay(data);
  result = rules.applySanityLoss(data, 4, dice());
  check('S6 a new day counts the loss afresh', data.derivedAttributes.sanityPoints.dayStart === 46 && !result.added.includes('indefiniteInsanity'));

  // ---- Luck and opposed checks ----
  check('L1 Luck to reach a level: the points over it', rules.luckCost(60, 50, 'success') === 10 &&
    rules.luckCost(60, 50, 'hard_success') === 35 && rules.luckCost(60, 50, 'extreme_success') === 50 && rules.luckCost(40, 50, 'success') === -10);
  check('O1 the higher level wins', rules.opposedWinner({ level: 'hard_success', value: 30 }, { level: 'success', value: 80 }) === 0);
  check('O2 at the same level, the higher value', rules.opposedWinner({ level: 'success', value: 30 }, { level: 'success', value: 80 }) === 1);
  check('O3 both failing: nobody', rules.opposedWinner({ level: 'failure', value: 30 }, { level: 'critical_failure', value: 80 }) === null);
  check('O4 a tie: nobody', rules.opposedWinner({ level: 'success', value: 50 }, { level: 'success', value: 50 }) === null);

  // ---- fog of war ----
  check('F1 no fog, or fog switched off, reads as off', sanitizeFog(undefined).enabled === false && sanitizeFog({ enabled: 'yes' }).enabled === false);
  const fog = sanitizeFog({ enabled: true, revealed: [{ x: 0.1, y: 0.2, w: 0.3, h: 0.4 }, { x: 0.9, y: 0.9, w: 0.5, h: 0.5 }, { x: 'a' }, { x: 0, y: 0, w: 0, h: 0.5 }] });
  check('F2 only well-formed areas, cut to the picture', fog.enabled && fog.revealed.length === 2 &&
    Math.abs(fog.revealed[1].w - 0.1) < 1e-9 && Math.abs(fog.revealed[1].h - 0.1) < 1e-9, JSON.stringify(fog));
  check('F3 at most 500 areas', sanitizeFog({ enabled: true, revealed: Array.from({ length: 600 }, () => ({ x: 0, y: 0, w: 0.1, h: 0.1 })) }).revealed.length === 500);

  const config = (fogValue) => ({ scenes: [{ id: 's', name: 'S', isAvailable: true, subScenes: [{ id: 'a', name: 'A', isAvailable: true, isSelected: true, isMap: true, resource: '', fog: fogValue }] }] });
  const update = playerScenesUpdate(config({ enabled: true, revealed: [] }), config({ enabled: true, revealed: [{ x: 0, y: 0, w: 0.5, h: 0.5 }] }));
  check('F4 a change of the fog is sent to players', update?.scenes[0].subScenes[0].fog.revealed.length === 1);
  check('F5 the player\'s config carries the cleaned fog', filterConfigForPlayer(config({ enabled: true, revealed: [{ x: 2 }] })).scenes[0].subScenes[0].fog.revealed.length === 0);

  let areas = revealArea([], { x: 0, y: 0, w: 0.5, h: 0.5 });
  areas = revealArea(areas, { x: 0.1, y: 0.1, w: 0.2, h: 0.2 });
  check('F6 an area inside a revealed one adds nothing', areas.length === 1);
  areas = revealArea(areas, { x: 0, y: 0, w: 1, h: 1 });
  check('F7 a larger area takes in the smaller ones', areas.length === 1 && areas[0].w === 1);
  areas = hideArea(areas, { x: 0.25, y: 0.25, w: 0.5, h: 0.5 });
  const revealedSurface = areas.reduce((sum, a) => sum + a.w * a.h, 0);
  check('F8 hiding cuts a hole: the rest stays revealed', areas.length === 4 && Math.abs(revealedSurface - 0.75) < 1e-6, JSON.stringify(areas));
  check('F9 hiding everything leaves nothing', hideArea(areas, { x: 0, y: 0, w: 1, h: 1 }).length === 0);
  check('F10 the fog\'s key changes with it, and is null when off', fogKey({ fog: { enabled: false } }) === 'null' &&
    fogKey({ fog: { enabled: true, revealed: [] } }) !== fogKey({ fog: { enabled: true, revealed: [{ x: 0, y: 0, w: 1, h: 1 }] } }));
} catch (error) {
  crash(error);
}

await finish();
