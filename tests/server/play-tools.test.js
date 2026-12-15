// Play tools: pushing a check, spending Luck, applying a roll to a sheet, the development phase,
// a new day, opposed checks, the fight order, the chat and its whispers, handouts, world and room
// archives, copying and moving characters, and password reset links.
// Run: node tests/server/play-tools.test.js
import { spawn } from 'child_process';
import { existsSync } from 'fs';
import { join as joinPath } from 'path';
import { io } from 'socket.io-client';
import { BASE, ROOT, UPLOADS_DIR, sleep, check, crash, finish, png, serverEnv, sql, startServer } from '../helpers/harness.js';
import { opposedWinner } from '../../server/utils/sheetRules.js';

async function req(method, path, { body, token, raw, type } = {}) {
  const headers = { 'Content-Type': type || 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${BASE}/api${path}`, {
    method, headers, body: raw ?? (body ? JSON.stringify(body) : undefined)
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}
const login = (username, password = 'secret123') => req('POST', '/auth/login', { body: { username, password } });
const account = async (username) => {
  await req('POST', '/auth/register', { body: { username, email: `${username}@test.local`, password: 'secret123' } });
  return (await login(username)).data.token;
};
const userId = async (username) => (await sql('SELECT id FROM users WHERE username = $1', [username]))[0].id;

const sockets = [];
// A connection that records every event it gets
const connect = (token) => new Promise((resolve, reject) => {
  const socket = io(BASE, { auth: { token }, transports: ['websocket'], forceNew: true, reconnection: false });
  socket.events = [];
  socket.onAny((name, data) => socket.events.push({ name, data }));
  socket.once('connect', () => { sockets.push(socket); resolve(socket); });
  socket.once('connect_error', reject);
});
const got = (socket, name) => socket.events.filter((e) => e.name === name).map((e) => e.data);
const forget = (...list) => list.forEach((socket) => { socket.events.length = 0; });
const next = (socket, event, ms = 3000) => new Promise((resolve) => {
  const timer = setTimeout(() => { socket.off(event, handler); resolve(null); }, ms);
  const handler = (data) => { clearTimeout(timer); resolve(data ?? true); };
  socket.once(event, handler);
});
const join = async (socket, how) => {
  const state = next(socket, 'room:state');
  socket.emit('room:join', how);
  return state;
};
// A fresh connection in the room (each connection has its own budget of rolls)
const joined = async (token, how) => {
  const socket = await connect(token);
  const state = await join(socket, how);
  socket.state = state;
  return socket;
};
const errorAfter = async (socket, event, data) => {
  const error = next(socket, 'error');
  socket.emit(event, data);
  return (await error)?.message;
};
// Sends an event and waits for another
const answer = async (socket, event, data, reply) => {
  const result = next(socket, reply);
  socket.emit(event, data);
  return result;
};

const sheetOf = async (characterId) =>
  (await sql('SELECT character_data FROM characters WHERE id = $1', [characterId]))[0]?.character_data;
const setSheet = (characterId, data) => sql('UPDATE characters SET character_data = $1 WHERE id = $2', [data, characterId]);

// A roll put straight into the room's history, to follow up with known numbers
const storeRoll = async (fields) => {
  const row = {
    hidden: false, characterId: null, rollType: null, details: null, ...fields
  };
  const [{ id }] = await sql(
    `INSERT INTO dice_rolls (room_id, user_id, username, dice_type, result, roll_type, details, hidden, character_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
    [row.roomId, row.userId ?? null, row.username, row.diceType, row.result, row.rollType, row.details, row.hidden, row.characterId]
  );
  return id;
};
const skillCheck = (result, value, extra = {}) => ({
  kind: 'skill', label: 'Spot Hidden', value, bonus: 0, penalty: 0, tens: [Math.floor(result / 10) * 10 % 100], units: result % 10, characterName: 'Ada', ...extra
});

// Runs scripts/password-reset-link.js against the test database: { code, out, err }
const resetLinkCli = (...args) => new Promise((resolve) => {
  const child = spawn(process.execPath, ['scripts/password-reset-link.js', ...args], { cwd: ROOT, env: serverEnv() });
  let out = '';
  let err = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { err += d; });
  child.on('exit', (code) => resolve({ code, out, err }));
});
const tokenOf = (output) => output.match(/#reset=([A-Za-z0-9_-]+)/)?.[1] ?? null;

const dataUrl = (type, buffer) => `data:${type};base64,${buffer.toString('base64')}`;
const uploadsPath = (url) => joinPath(UPLOADS_DIR, ...url.replace(/^\/uploads\//, '').split('/'));

await startServer();

try {
  const keeperToken = await account('keeper');
  const playerToken = await account('investigator');
  const watcherToken = await account('watcher');
  const keeperId = await userId('keeper');
  const playerId = await userId('investigator');
  const watcherId = await userId('watcher');

  const world = (await req('POST', '/worlds', { token: keeperToken, body: { name: 'Arkham' } })).data.world;
  const room = (await req('POST', '/rooms', { token: keeperToken, body: { name: 'Library', worldId: world.id } })).data.room;
  const otherRoom = (await req('POST', '/rooms', { token: keeperToken, body: { name: 'Docks', worldId: world.id } })).data.room;
  const loneRoom = (await req('POST', '/rooms', { token: keeperToken, body: { name: 'Elsewhere' } })).data.room;
  await req('POST', `/rooms/${room.id}/join`, { token: playerToken, body: { roomKey: room.unique_key } });
  await req('POST', `/rooms/${room.id}/join`, { token: watcherToken, body: { roomKey: room.unique_key } });
  const guest = (await req('POST', `/rooms/key/${room.unique_key}/guest`, { body: { nickname: 'Ghoul' } })).data;
  const guestCharacterId = guest.character?.id ?? guest.characterId;

  const ada = (await req('POST', `/rooms/${room.id}/characters`, {
    token: playerToken, body: { characterData: { investigatorInfo: { name: 'Ada' } } }
  })).data.character;
  await setSheet(ada.id, {
    investigatorInfo: { name: 'Ada' },
    characteristics: { intelligence: { value: 70 }, dexterity: { value: 60 } },
    derivedAttributes: { hitPoints: { current: 12, maximum: 12 }, sanityPoints: { current: 50, maximum: 99 }, luck: { current: 30 } },
    skills: { 'Spot Hidden': { value: 50, half: 25, fifth: 10, checked: false }, 'Credit Rating': { value: 30, half: 15, fifth: 6, checked: false } },
    combat: { armorRating: '1' }
  });
  const cultist = (await req('POST', `/rooms/${room.id}/characters`, {
    token: keeperToken, body: { characterType: 'npc', characterData: { investigatorInfo: { name: 'Cultist' }, characteristics: { dexterity: { value: 80 } } } }
  })).data.character;

  const keeper = await joined(keeperToken, { roomId: room.id });
  const player = await joined(playerToken, { roomId: room.id });
  const watcher = await joined(watcherToken, { roomId: room.id });
  const ghoul = await joined(guest.guestToken, { roomKey: room.unique_key });
  const everyone = [keeper, player, watcher, ghoul];
  const roomId = room.id;

  // ---- pushing a check ----
  forget(...everyone);
  let failed = await storeRoll({ roomId, userId: playerId, username: 'investigator', diceType: 'check', result: 70, rollType: 'failure', details: skillCheck(70, 50), characterId: ada.id });
  const pushedUpdate = next(watcher, 'dice:update');
  let result = await answer(player, 'dice:roll', { roomId, push: failed }, 'dice:result');
  check('P1 a failed skill check is pushed: rolled again, with what it was', result?.diceType === 'check' && result.details?.pushed === true &&
    result.details.pushOf === failed && result.details.label === 'Spot Hidden' && result.details.value === 50 && Number.isInteger(result.id), JSON.stringify(result));
  const update = await pushedUpdate;
  check('P2 ... and everyone\'s copy of the first roll says it was pushed', update?.id === failed && update.details?.pushedBy === result.id && update.resultType === 'failure', JSON.stringify(update));
  const pushedId = result.id;
  check('P3 a roll is pushed once', await errorAfter(player, 'dice:roll', { roomId, push: failed }) === 'This roll cannot be pushed');
  check('P4 ... and a pushed roll is not pushed again', await errorAfter(player, 'dice:roll', { roomId, push: pushedId }) === 'This roll cannot be pushed');
  failed = await storeRoll({ roomId, userId: playerId, username: 'investigator', diceType: 'check', result: 80, rollType: 'failure', details: skillCheck(80, 50), characterId: ada.id });
  check('P5 someone else\'s roll is not theirs to push', await errorAfter(watcher, 'dice:roll', { roomId, push: failed }) === 'This is not your roll');
  const success = await storeRoll({ roomId, userId: playerId, username: 'investigator', diceType: 'check', result: 20, rollType: 'success', details: skillCheck(20, 50), characterId: ada.id });
  check('P6 a success is not pushed', await errorAfter(player, 'dice:roll', { roomId, push: success }) === 'This roll cannot be pushed');
  const fumble = await storeRoll({ roomId, userId: playerId, username: 'investigator', diceType: 'check', result: 100, rollType: 'critical_failure', details: skillCheck(100, 50), characterId: ada.id });
  check('P7 nor a fumble', await errorAfter(player, 'dice:roll', { roomId, push: fumble }) === 'This roll cannot be pushed');
  result = await answer(keeper, 'dice:roll', { roomId, push: failed }, 'dice:result');
  check('P8 the host pushes a player\'s roll', result?.details?.pushOf === failed, JSON.stringify(result));
  check('P9 a roll of another room is not found', await errorAfter(player, 'dice:roll', { roomId, push: 999999 }) === 'Roll not found');

  // ---- a success ticks the skill ----
  const checker = await joined(playerToken, { roomId });
  let ticked = null;
  for (let i = 0; i < 3 && !ticked; i++) {
    const rolled = await answer(checker, 'dice:roll', { roomId, check: { kind: 'skill', label: 'Spot Hidden', value: 199, characterId: ada.id } }, 'dice:result');
    if (rolled && rolled.resultType !== 'critical_failure') ticked = rolled;
  }
  await sleep(300);
  let sheet = await sheetOf(ada.id);
  check('T1 a successful skill check ticks the skill on the sheet', Boolean(ticked) && sheet.skills['Spot Hidden'].checked === true, JSON.stringify(sheet.skills));
  let creditRoll = null;
  for (let i = 0; i < 3 && !creditRoll; i++) {
    const rolled = await answer(checker, 'dice:roll', { roomId, check: { kind: 'skill', label: 'Credit Rating', value: 199, characterId: ada.id } }, 'dice:result');
    if (rolled && rolled.resultType !== 'critical_failure') creditRoll = rolled;
  }
  await sleep(300);
  sheet = await sheetOf(ada.id);
  check('T2 ... but not Credit Rating, which does not improve that way', Boolean(creditRoll) && sheet.skills['Credit Rating'].checked === false, JSON.stringify(sheet.skills));

  // ---- spending Luck ----
  forget(...everyone);
  let luckRoll = await storeRoll({ roomId, userId: playerId, username: 'investigator', diceType: 'check', result: 60, rollType: 'failure', details: skillCheck(60, 50), characterId: ada.id });
  const luckUpdate = next(watcher, 'dice:update');
  const luckSheet = next(player, 'character:updated');
  player.emit('roll:spendLuck', { roomId, rollId: luckRoll, level: 'success' });
  let changed = await luckUpdate;
  check('L1 Luck turns a 60 against 50 into a success, for 10 points', changed?.id === luckRoll && changed.resultType === 'success' &&
    changed.details?.luckSpent === 10 && changed.details.levelBefore === 'failure', JSON.stringify(changed));
  check('L2 ... taken from the sheet, which everyone gets', Boolean(await luckSheet) && (await sheetOf(ada.id)).derivedAttributes.luck.current === 20);
  check('L3 Luck is spent on a roll once', await errorAfter(player, 'roll:spendLuck', { roomId, rollId: luckRoll, level: 'hard_success' }) === 'Luck cannot be spent on this roll');
  luckRoll = await storeRoll({ roomId, userId: playerId, username: 'investigator', diceType: 'check', result: 90, rollType: 'failure', details: skillCheck(90, 50), characterId: ada.id });
  check('L4 not more Luck than the character has', await errorAfter(player, 'roll:spendLuck', { roomId, rollId: luckRoll, level: 'success' }) === 'Not enough Luck' &&
    (await sheetOf(ada.id)).derivedAttributes.luck.current === 20);
  luckRoll = await storeRoll({ roomId, userId: playerId, username: 'investigator', diceType: 'check', result: 30, rollType: 'success', details: skillCheck(30, 50), characterId: ada.id });
  changed = await answer(player, 'roll:spendLuck', { roomId, rollId: luckRoll, level: 'hard_success' }, 'dice:update');
  check('L5 a success made hard: 30 against 25, for 5 points', changed?.resultType === 'hard_success' && changed.details.luckSpent === 5 &&
    (await sheetOf(ada.id)).derivedAttributes.luck.current === 15, JSON.stringify(changed));
  // A connection may spend Luck 5 times at once (server/socket/index.js): a fresh one for the rest
  const spender = await joined(playerToken, { roomId });
  check('L6 no Luck on a pushed roll', await errorAfter(spender, 'roll:spendLuck', { roomId, rollId: pushedId, level: 'success' }) === 'Luck cannot be spent on this roll');
  const noCharacter = await storeRoll({ roomId, userId: playerId, username: 'investigator', diceType: 'check', result: 60, rollType: 'failure', details: { ...skillCheck(60, 50), characterName: undefined } });
  check('L7 nor on a check for no character', await errorAfter(spender, 'roll:spendLuck', { roomId, rollId: noCharacter, level: 'success' }) === 'Luck cannot be spent on this roll');
  check('L8 nor to a critical success', await errorAfter(spender, 'roll:spendLuck', { roomId, rollId: noCharacter, level: 'critical_success' }) === 'Invalid roll');
  luckRoll = await storeRoll({ roomId, userId: playerId, username: 'investigator', diceType: 'check', result: 55, rollType: 'failure', details: skillCheck(55, 50), characterId: ada.id });
  check('L9 nor by someone else', await errorAfter(watcher, 'roll:spendLuck', { roomId, rollId: luckRoll, level: 'success' }) === 'This is not your roll');

  // ---- applying a roll to a sheet ----
  forget(...everyone);
  const sanityRoll = await storeRoll({
    roomId, userId: keeperId, username: 'keeper', diceType: 'check', result: 70, rollType: 'failure', characterId: ada.id,
    details: { kind: 'sanity', value: 50, bonus: 0, penalty: 0, tens: [70], units: 0, characterName: 'Ada', loss: { text: '1/1d6', total: 6 } }
  });
  changed = await answer(player, 'roll:apply', { roomId, rollId: sanityRoll }, 'dice:update');
  let applied = changed?.details?.applied?.[0];
  check('A1 a Sanity loss goes to the character it was rolled for', applied?.characterId === ada.id && applied.kind === 'sanity' &&
    applied.amount === 6 && applied.before === 50 && applied.after === 44, JSON.stringify(changed));
  check('A2 ... five or more at once: an Intelligence check for temporary insanity', applied?.insanityCheck?.value === 70 &&
    Number.isInteger(applied.insanityCheck.roll) && (applied.added.includes('temporaryInsanity') === !['failure', 'critical_failure'].includes(applied.insanityCheck.level)), JSON.stringify(applied));
  sheet = await sheetOf(ada.id);
  check('A3 ... the sheet shows it, and remembers the day started at 50', sheet.derivedAttributes.sanityPoints.current === 44 && sheet.derivedAttributes.sanityPoints.dayStart === 50, JSON.stringify(sheet.derivedAttributes));
  check('A4 a roll is applied to a character once', await errorAfter(keeper, 'roll:apply', { roomId, rollId: sanityRoll }) === 'Already applied to this character');
  const damageRoll = await storeRoll({ roomId, userId: keeperId, username: 'keeper', diceType: 'expression', result: 7, details: { expression: '1d8', terms: [], multiplier: 1 } });
  changed = await answer(keeper, 'roll:apply', { roomId, rollId: damageRoll, characterId: ada.id, armor: true }, 'dice:update');
  applied = changed?.details?.applied?.[0];
  check('A5 damage less armor: 7 - 1 = 6 of 12 hit points, a major wound', applied?.kind === 'damage' && applied.amount === 6 && applied.armor === 1 &&
    applied.before === 12 && applied.after === 6 && applied.added.includes('majorWound'), JSON.stringify(applied));
  sheet = await sheetOf(ada.id);
  check('A6 ... on the sheet, with the condition marked', sheet.derivedAttributes.hitPoints.current === 6 && sheet.conditions?.majorWound === true, JSON.stringify(sheet));
  changed = await answer(keeper, 'roll:apply', { roomId, rollId: damageRoll, characterId: cultist.id }, 'dice:update');
  check('A7 the same blow to another character too', changed?.details?.applied?.length === 2 && changed.details.applied[1].characterId === cultist.id, JSON.stringify(changed?.details));
  check('A8 a player only changes their own character', await errorAfter(player, 'roll:apply', { roomId, rollId: damageRoll, characterId: guestCharacterId }) === 'You can only change your own character' &&
    await errorAfter(watcher, 'roll:apply', { roomId, rollId: damageRoll, characterId: ada.id }) === 'You can only change your own character');
  const plainCheck = await storeRoll({ roomId, userId: playerId, username: 'investigator', diceType: 'check', result: 10, rollType: 'success', details: skillCheck(10, 50), characterId: ada.id });
  check('A9 a check without a loss has nothing to apply', await errorAfter(keeper, 'roll:apply', { roomId, rollId: plainCheck, characterId: ada.id }) === 'Nothing to apply');
  const hiddenRoll = await storeRoll({ roomId, userId: keeperId, username: 'keeper', diceType: 'd6', result: 4, hidden: true });
  check('A10 a hidden roll is not found by players', await errorAfter(player, 'roll:apply', { roomId, rollId: hiddenRoll, characterId: ada.id }) === 'Roll not found');
  check('A11 ... the host applies it', (await answer(keeper, 'roll:apply', { roomId, rollId: hiddenRoll, characterId: cultist.id }, 'dice:update'))?.details?.applied?.[0]?.amount === 4);

  // ---- the development phase ----
  sheet = await sheetOf(ada.id);
  sheet.skills['Spot Hidden'].checked = true;
  sheet.skills['Credit Rating'].checked = true;
  await setSheet(ada.id, sheet);
  forget(...everyone);
  const developed = next(watcher, 'dice:result');
  player.emit('character:develop', { roomId, characterId: ada.id, recoverLuck: true });
  result = await developed;
  const spot = result?.details?.skills?.find((skill) => skill.label === 'Spot Hidden');
  check('D1 development: each ticked skill rolls, shown to everyone', result?.diceType === 'development' && spot?.from === 50 &&
    spot.gain === (spot.roll > 50 || spot.roll >= 96 ? spot.gain : 0) && spot.to === spot.from + spot.gain, JSON.stringify(result));
  check('D2 ... Credit Rating does not roll', !result?.details?.skills?.some((skill) => skill.label === 'Credit Rating'));
  sheet = await sheetOf(ada.id);
  check('D3 ... the boxes are cleared and the skill raised', sheet.skills['Spot Hidden'].checked === false && sheet.skills['Credit Rating'].checked === false &&
    sheet.skills['Spot Hidden'].value === spot?.to && sheet.skills['Spot Hidden'].half === Math.floor(spot.to / 2), JSON.stringify(sheet.skills));
  check('D4 ... and Luck rolls to recover', result?.details?.luck?.from === 15 && sheet.derivedAttributes.luck.current === result.details.luck.to, JSON.stringify(result?.details?.luck));
  check('D5 someone else\'s character is not theirs to develop', await errorAfter(watcher, 'character:develop', { roomId, characterId: ada.id }) === 'You can only change your own character');

  // ---- a new day ----
  check('N1 only the host starts a new day', await errorAfter(player, 'party:newDay', { roomId }) === 'Only the host can start a new day');
  check('N2 a new day: Sanity counts afresh from what it is now', Boolean(await answer(keeper, 'party:newDay', { roomId }, 'party:newDayStarted')) &&
    (await sheetOf(ada.id)).derivedAttributes.sanityPoints.dayStart === 44);

  // ---- opposed checks ----
  const judge = await joined(keeperToken, { roomId });
  check('O1 only the host rolls opposed checks', await errorAfter(checker, 'dice:roll', { roomId, opposed: { sides: [] } }) === 'Only the host can roll opposed checks');
  forget(...everyone);
  const seen = next(player, 'dice:result');
  result = await answer(judge, 'dice:roll', { roomId, opposed: { sides: [
    { characterId: ada.id, kind: 'skill', label: 'Spot Hidden', value: 60 },
    { name: 'Guard', kind: 'value', value: 40 }
  ] } }, 'dice:result');
  const sides = result?.details?.sides || [];
  const winner = sides.length === 2 ? opposedWinner(sides[0], sides[1]) : 'none';
  check('O2 an opposed check: two sides, each rolled', result?.diceType === 'opposed' && sides[0]?.name === 'Ada' && sides[1]?.name === 'Guard' &&
    sides.every((side) => side.roll >= 1 && side.roll <= 100 && side.level), JSON.stringify(result));
  check('O3 ... the winner by the rules', result?.details?.winner === winner && result.result === (winner === null ? 0 : winner + 1), JSON.stringify(result?.details));
  check('O4 ... everyone sees it', Boolean(await seen));
  check('O5 two sides, each named', await errorAfter(judge, 'dice:roll', { roomId, opposed: { sides: [{ name: 'A', kind: 'value', value: 40 }] } }) === 'Invalid opposed check' &&
    await errorAfter(judge, 'dice:roll', { roomId, opposed: { sides: [{ kind: 'value', value: 40 }, { name: 'B', kind: 'value', value: 40 }] } }) === 'Invalid opposed check');

  // ---- the fight ----
  check('C1 only the host runs a fight', await errorAfter(player, 'combat:update', { roomId, action: 'start' }) === 'Only the host can run a fight');
  check('C2 nothing to move on without a fight', await errorAfter(keeper, 'combat:update', { roomId, action: 'next' }) === 'There is no fight');
  forget(...everyone);
  const fightSeen = next(ghoul, 'combat:state');
  let fight = (await answer(keeper, 'combat:update', { roomId, action: 'start', characterIds: [ada.id, cultist.id] }, 'combat:state'))?.combat;
  const names = (combat) => combat?.order?.map((entry) => entry.name).join(',');
  check('C3 a fight in order of DEX, highest first', names(fight) === 'Cultist,Ada' && fight.round === 1 && fight.turn === 0, JSON.stringify(fight));
  check('C4 ... everyone sees it', (await fightSeen)?.combat?.order?.length === 2);
  fight = (await answer(keeper, 'combat:update', { roomId, action: 'add', name: 'Deep One', dex: 70 }, 'combat:state'))?.combat;
  check('C5 someone added by name and DEX', names(fight) === 'Cultist,Deep One,Ada', JSON.stringify(fight));
  fight = (await answer(keeper, 'combat:update', { roomId, action: 'readied', entryId: `c${ada.id}`, readied: true }, 'combat:state'))?.combat;
  check('C6 a readied firearm counts 50 more DEX', names(fight) === 'Ada,Cultist,Deep One' && fight.turn === 1, JSON.stringify(fight));
  await answer(keeper, 'combat:update', { roomId, action: 'next' }, 'combat:state');
  fight = (await answer(keeper, 'combat:update', { roomId, action: 'next' }, 'combat:state'))?.combat;
  check('C7 past the last one: the next round', fight?.round === 2 && fight.turn === 0, JSON.stringify(fight));
  fight = (await answer(keeper, 'combat:update', { roomId, action: 'previous' }, 'combat:state'))?.combat;
  check('C8 ... and back', fight?.round === 1 && fight.turn === 2, JSON.stringify(fight));
  const lateComer = await joined(watcherToken, { roomId });
  check('C9 a page that comes in later gets the fight', lateComer.state?.combat?.order?.length === 3 && lateComer.state.combat.turn === 2, JSON.stringify(lateComer.state?.combat));
  const deepOne = fight.order.find((entry) => entry.name === 'Deep One');
  fight = (await answer(keeper, 'combat:update', { roomId, action: 'remove', entryId: deepOne.id }, 'combat:state'))?.combat;
  check('C10 someone leaves the fight', names(fight) === 'Ada,Cultist', JSON.stringify(fight));
  check('C11 an unknown action is refused', await errorAfter(keeper, 'combat:update', { roomId, action: 'explode' }) === 'Invalid fight action');
  const ended = await answer(keeper, 'combat:update', { roomId, action: 'end' }, 'combat:state');
  check('C12 the fight ends', ended?.combat === null && (await sql('SELECT combat FROM rooms WHERE id = $1', [roomId]))[0].combat === null, JSON.stringify(ended));

  // ---- the chat ----
  forget(...everyone);
  let message = await answer(player, 'chat:send', { roomId, body: '  Hello all  ' }, 'chat:message');
  await sleep(200);
  check('H1 a message to everyone', message?.body === 'Hello all' && message.from?.userId === playerId && message.username === 'investigator' &&
    got(keeper, 'chat:message').length === 1 && got(watcher, 'chat:message').length === 1 && got(ghoul, 'chat:message').length === 1, JSON.stringify(message));
  forget(...everyone);
  message = await answer(player, 'chat:send', { roomId, body: 'Psst, Keeper', to: { userId: keeperId } }, 'chat:message');
  await sleep(300);
  check('H2 a whisper to the host reaches the host and the sender only', message?.to?.userId === keeperId && message.to.name === 'keeper' &&
    got(keeper, 'chat:message').length === 1 && got(watcher, 'chat:message').length === 0 && got(ghoul, 'chat:message').length === 0, JSON.stringify(message));
  forget(...everyone);
  await answer(keeper, 'chat:send', { roomId, body: 'For the ghoul', to: { characterId: guestCharacterId } }, 'chat:message');
  await sleep(300);
  check('H3 the host whispers to a guest', got(ghoul, 'chat:message')[0]?.body === 'For the ghoul' && got(player, 'chat:message').length === 0 && got(watcher, 'chat:message').length === 0);
  forget(...everyone);
  await answer(player, 'chat:send', { roomId, body: 'Between us', to: { userId: watcherId } }, 'chat:message');
  await sleep(300);
  check('H4 a whisper between players is theirs alone', got(watcher, 'chat:message').length === 1 && got(keeper, 'chat:message').length === 0 && got(ghoul, 'chat:message').length === 0);
  check('H5 a whisper to someone not in the room is refused', await errorAfter(player, 'chat:send', { roomId, body: 'Hi', to: { userId: 999999 } }) === 'They are not in this room');
  check('H6 an empty or too long message is refused', await errorAfter(player, 'chat:send', { roomId, body: '   ' }) === 'Invalid message' &&
    await errorAfter(player, 'chat:send', { roomId, body: 'x'.repeat(1001) }) === 'Invalid message');
  const watcherAgain = await joined(watcherToken, { roomId });
  const history = (watcherAgain.state?.chatHistory || []).map((m) => m.body);
  check('H7 a page coming in reads the chat it may read', history.includes('Hello all') && history.includes('Between us') &&
    !history.includes('Psst, Keeper') && !history.includes('For the ghoul'), JSON.stringify(history));
  check('H8 only the host clears the chat', await errorAfter(player, 'chat:clear', { roomId }) === 'Only the host can clear the chat');
  const cleared = next(watcher, 'chat:cleared');
  keeper.emit('chat:clear', { roomId });
  check('H9 the host clears it for everyone', Boolean(await cleared) && (await joined(playerToken, { roomId })).state?.chatHistory?.length === 0);

  // ---- handouts ----
  check('G1 only the host makes handouts', (await req('POST', `/rooms/${roomId}/handouts`, { token: playerToken, body: { title: 'Mine' } })).status === 403);
  forget(...everyone);
  let response = await req('POST', `/rooms/${roomId}/handouts`, { token: keeperToken, body: { title: 'A letter', body: 'Dear Ada', recipients: [ada.id] } });
  const letter = response.data.handout;
  check('G2 a handout for one character', response.status === 201 && letter?.title === 'A letter' && letter.everyone === false && letter.recipients?.[0] === ada.id, JSON.stringify(response));
  await sleep(300);
  check('G3 ... its player is shown it, others are not', got(player, 'handout:shown')[0]?.handout?.id === letter.id && got(player, 'handout:shown')[0].isNew === true &&
    got(player, 'handout:shown')[0].handout.recipients === undefined && got(watcher, 'handout:shown').length === 0 && got(ghoul, 'handout:shown').length === 0);
  check('G4 ... the host\'s pages hear of the change', got(keeper, 'handouts:changed').length === 1);
  const listOf = async (token) => (await req('GET', `/rooms/${roomId}/handouts`, { token })).data.handouts?.map((h) => h.title);
  check('G5 the list holds what each may see', (await listOf(playerToken))?.join() === 'A letter' && (await listOf(watcherToken))?.length === 0 &&
    (await listOf(guest.guestToken))?.length === 0 && (await listOf(keeperToken))?.join() === 'A letter');
  check('G6 handouts go to players\' characters only', (await req('POST', `/rooms/${roomId}/handouts`, { token: keeperToken, body: { title: 'NPC note', recipients: [cultist.id] } })).data.error === 'Invalid handout recipients');
  check('G7 a handout needs a title', (await req('POST', `/rooms/${roomId}/handouts`, { token: keeperToken, body: { title: '  ' } })).data.error === 'Invalid handout title');
  forget(...everyone);
  response = await req('PUT', `/rooms/${roomId}/handouts/${letter.id}`, { token: keeperToken, body: { title: 'A letter', body: 'Dear all', everyone: true } });
  await sleep(300);
  check('G8 shown to everyone: new to the others, changed for its player', response.status === 200 && got(watcher, 'handout:shown')[0]?.isNew === true &&
    got(ghoul, 'handout:shown')[0]?.isNew === true && got(player, 'handout:shown')[0]?.isNew === false && got(player, 'handout:shown')[0].handout.body === 'Dear all');
  forget(...everyone);
  await req('PUT', `/rooms/${roomId}/handouts/${letter.id}`, { token: keeperToken, body: { title: 'A letter', body: 'Dear all' } });
  await sleep(300);
  check('G9 shown to nobody: taken away from everyone', got(player, 'handout:hidden')[0]?.handoutId === letter.id && got(watcher, 'handout:hidden').length === 1 && got(ghoul, 'handout:hidden').length === 1);
  const picture = await req('POST', `/rooms/${roomId}/handouts/images`, { token: keeperToken, raw: png(12, 8), type: 'image/png' });
  check('G10 a picture for a handout is kept as a file', picture.status === 201 && picture.data.url?.startsWith(`/uploads/rooms/${roomId}/handouts/`) &&
    existsSync(uploadsPath(picture.data.url)), JSON.stringify(picture));
  response = await req('POST', `/rooms/${roomId}/handouts`, { token: keeperToken, body: { title: 'A map', image: picture.data.url, recipients: [ada.id] } });
  check('G11 ... and put into a handout', response.status === 201 && response.data.handout.image === picture.data.url);
  const pictureHandout = response.data.handout;
  check('G12 a picture of another room is refused', (await req('POST', `/rooms/${roomId}/handouts`, { token: keeperToken, body: { title: 'Stolen', image: `/uploads/rooms/${otherRoom.id}/handouts/x.png` } })).data.error === 'Invalid handout picture');
  forget(...everyone);
  response = await req('DELETE', `/rooms/${roomId}/handouts/${pictureHandout.id}`, { token: keeperToken });
  await sleep(300);
  check('G13 a handout removed is taken away from its player', response.status === 200 && got(player, 'handout:hidden')[0]?.handoutId === pictureHandout.id);
  check('G14 ... and is gone', (await req('PUT', `/rooms/${roomId}/handouts/${pictureHandout.id}`, { token: keeperToken, body: { title: 'Back' } })).status === 404);

  // ---- archives ----
  const portrait = await req('POST', `/rooms/${roomId}/characters/${ada.id}/portrait`, { token: playerToken, raw: png(6, 6), type: 'image/png' });
  await sql(`UPDATE characters SET character_data = jsonb_set(character_data, '{investigatorInfo,portrait}', to_jsonb($1::text)) WHERE id = $2`, [portrait.data.url, ada.id]);
  response = await req('PUT', `/rooms/${roomId}/config`, { token: keeperToken, body: { config: {
    dices: [20, 6],
    scenes: [{ id: 's1', name: 'Hall', isAvailable: true, subScenes: [{
      id: 'a', name: 'Map', isAvailable: true, isSelected: true, resource: dataUrl('image/png', png(16, 10)),
      playerPositions: [{ userId: playerId, x: 10, y: 10 }],
      fog: { enabled: true, revealed: [{ x: 0, y: 0, w: 0.5, h: 0.5 }] }
    }] }]
  } } });
  const mapUrl = (await sql('SELECT config FROM rooms WHERE id = $1', [roomId]))[0].config.scenes[0].subScenes[0].resource;
  const handout = (await req('POST', `/rooms/${roomId}/handouts`, { token: keeperToken, body: { title: 'Clipping', image: picture.data.url, recipients: [ada.id] } })).data.handout;
  check('X0 the room has a map picture, a portrait and a handout to export', response.status === 200 && mapUrl?.startsWith('/uploads/') && portrait.status === 201 && Boolean(handout));

  response = await req('GET', `/worlds/${world.id}/export`, { token: keeperToken });
  const archive = response.data;
  const exportedRoom = archive.rooms?.find((r) => r.name === 'Library');
  const exportedMap = exportedRoom?.config?.scenes?.[0]?.subScenes?.[0];
  check('X1 a world exports with its rooms', response.status === 200 && archive.format === 'cthulhu-vtt-archive' && archive.version === 1 &&
    archive.world?.name === 'Arkham' && archive.rooms.map((r) => r.name).sort().join() === 'Docks,Library', JSON.stringify(Object.keys(archive)));
  check('X2 ... pictures inside, tokens left out', exportedMap?.resource?.startsWith('data:image/png;base64,') && exportedMap.playerPositions?.length === 0 &&
    exportedMap.fog?.enabled === true, JSON.stringify(exportedMap)?.slice(0, 200));
  const exportedAda = exportedRoom?.characters?.find((c) => c.ref === ada.id);
  check('X3 ... characters with their portraits', exportedAda?.type === 'player' && exportedAda.data.investigatorInfo.portrait.startsWith('data:image/png;base64,') &&
    exportedRoom.characters.length === 3, JSON.stringify(exportedRoom?.characters?.map((c) => [c.ref, c.type])));
  const exportedHandout = exportedRoom?.handouts?.find((h) => h.title === 'Clipping');
  check('X4 ... and handouts, with their pictures and who they are for', exportedHandout?.image?.startsWith('data:image/png;base64,') && exportedHandout.recipients?.[0] === ada.id);
  check('X5 only the world\'s host exports it', (await req('GET', `/worlds/${world.id}/export`, { token: playerToken })).status === 403 &&
    (await req('GET', `/rooms/${roomId}/export`, { token: playerToken })).status === 403);
  response = await req('GET', `/rooms/${roomId}/export`, { token: keeperToken });
  const roomArchive = response.data;
  check('X6 one room exports too', response.status === 200 && roomArchive.world === null && roomArchive.rooms?.length === 1 && roomArchive.rooms[0].name === 'Library');

  const worldsBefore = (await sql('SELECT count(*)::int AS n FROM worlds WHERE host_id = $1', [keeperId]))[0].n;
  response = await req('POST', '/worlds/import', { token: keeperToken, raw: JSON.stringify(archive) });
  const imported = response.data;
  check('X7 a world archive comes back as a new world', response.status === 201 && imported.world?.name === 'Arkham' && imported.world.id !== world.id &&
    imported.rooms?.length === 2 && imported.rooms.every((r) => r.world_id === imported.world.id), JSON.stringify(imported));
  const library = imported.rooms?.find((r) => r.name === 'Library');
  const libraryConfig = library ? (await sql('SELECT config FROM rooms WHERE id = $1', [library.id]))[0].config : null;
  const libraryMap = libraryConfig?.scenes?.[0]?.subScenes?.[0];
  check('X8 ... its pictures are files of the new room', libraryMap?.resource?.startsWith(`/uploads/rooms/${library.id}/`) && existsSync(uploadsPath(libraryMap.resource)) &&
    libraryMap.fog?.enabled === true, JSON.stringify(libraryMap)?.slice(0, 200));
  const libraryCharacters = library ? await sql('SELECT id, character_type, user_id, character_data FROM characters WHERE room_id = $1 ORDER BY id', [library.id]) : [];
  const importedAda = libraryCharacters.find((c) => c.character_data.investigatorInfo?.name === 'Ada');
  check('X9 ... its characters (the guest\'s too) are the host\'s NPCs', libraryCharacters.length === 3 && libraryCharacters.every((c) => c.character_type === 'npc' && c.user_id === keeperId) &&
    importedAda?.character_data.investigatorInfo.portrait.startsWith(`/uploads/rooms/${library.id}/`) && existsSync(uploadsPath(importedAda.character_data.investigatorInfo.portrait)),
  JSON.stringify(libraryCharacters.map((c) => [c.character_type, c.user_id, c.character_data.investigatorInfo?.portrait])));
  const importedHandouts = library ? await sql('SELECT title, image, recipients FROM handouts WHERE room_id = $1 AND title = $2', [library.id, 'Clipping']) : [];
  check('X10 ... handouts point at the new characters, with their pictures', importedHandouts.length === 1 && importedHandouts[0].recipients[0] === importedAda?.id &&
    importedHandouts[0].image.startsWith(`/uploads/rooms/${library.id}/handouts/`) && existsSync(uploadsPath(importedHandouts[0].image)), JSON.stringify(importedHandouts));
  response = await req('POST', `/worlds/import?worldId=${world.id}`, { token: keeperToken, raw: JSON.stringify(roomArchive) });
  check('X11 a room archive goes into a world of the host\'s', response.status === 201 && response.data.world === null && response.data.rooms?.[0]?.world_id === world.id, JSON.stringify(response));
  check('X12 ... not into someone else\'s world', (await req('POST', `/worlds/import?worldId=${world.id}`, { token: playerToken, raw: JSON.stringify(roomArchive) })).data.error === 'World not found');
  const refused = async (body) => (await req('POST', '/worlds/import', { token: keeperToken, raw: JSON.stringify(body) })).data.error;
  check('X13 what is not an archive is refused', await refused({ format: 'zip' }) === 'This is not a room or world archive' &&
    await refused({ ...archive, version: 2 }) === 'This archive comes from another version of the site' &&
    await refused({ ...archive, rooms: [] }) === 'The archive has no rooms' &&
    await refused({ ...archive, rooms: [42] }) === 'The archive is damaged');
  check('X14 ... and leaves no world behind', (await sql('SELECT count(*)::int AS n FROM worlds WHERE host_id = $1', [keeperId]))[0].n === worldsBefore + 1);
  check('X15 importing needs an account', (await req('POST', '/worlds/import', { raw: JSON.stringify(roomArchive) })).status === 401);

  // ---- copying and moving characters ----
  check('M1 only the host copies characters', (await req('POST', `/rooms/${roomId}/characters/${ada.id}/copy`, { token: playerToken, body: { targetRoomId: otherRoom.id } })).status === 403);
  response = await req('POST', `/rooms/${roomId}/characters/${ada.id}/copy`, { token: keeperToken, body: { targetRoomId: otherRoom.id, name: 'Ada (twin)' } });
  const twin = response.data.character;
  check('M2 a copy in another room of the world is an NPC, with its portrait', response.status === 201 && twin?.room_id === otherRoom.id && twin.character_type === 'npc' &&
    twin.character_data.investigatorInfo.name === 'Ada (twin)' && twin.character_data.investigatorInfo.portrait.startsWith(`/uploads/rooms/${otherRoom.id}/`) &&
    existsSync(uploadsPath(twin.character_data.investigatorInfo.portrait)), JSON.stringify(response));
  response = await req('POST', `/rooms/${roomId}/characters/${cultist.id}/copy`, { token: keeperToken, body: { targetRoomId: roomId } });
  check('M3 a copy in the same room', response.status === 201 && response.data.character?.room_id === roomId && response.data.character.character_data.investigatorInfo.name === 'Cultist');
  check('M4 not to a room of another world', (await req('POST', `/rooms/${roomId}/characters/${ada.id}/copy`, { token: keeperToken, body: { targetRoomId: loneRoom.id } })).data.error === 'The rooms are not in the same world');
  check('M5 a guest\'s character does not move', (await req('POST', `/rooms/${roomId}/characters/${guestCharacterId}/move`, { token: keeperToken, body: { targetRoomId: otherRoom.id } })).data.error === 'A guest\'s character cannot move');
  check('M6 a move goes to another room', (await req('POST', `/rooms/${roomId}/characters/${ada.id}/move`, { token: keeperToken, body: { targetRoomId: roomId } })).data.error === 'Choose another room');
  forget(...everyone);
  response = await req('POST', `/rooms/${roomId}/characters/${ada.id}/move`, { token: keeperToken, body: { targetRoomId: otherRoom.id } });
  await sleep(300);
  check('M7 a player\'s character moves, and its player with it', response.status === 200 && response.data.character?.room_id === otherRoom.id &&
    (await sql('SELECT 1 FROM room_participants WHERE room_id = $1 AND user_id = $2', [otherRoom.id, playerId])).length === 1, JSON.stringify(response));
  check('M8 ... the old room hears it is gone', got(watcher, 'character:deleted')[0]?.characterId === ada.id);
  check('M9 ... its player finds it in the new room', (await req('GET', `/rooms/${otherRoom.id}/characters/my-character`, { token: playerToken })).data.character?.id === ada.id);

  // ---- password reset links ----
  await account('forgetful');
  const forgetfulToken = (await login('forgetful')).data.token;
  response = await req('GET', '/auth/options');
  check('R1 without mail settings the site offers no reset by email', response.status === 200 && response.data.resetByEmail === false, JSON.stringify(response));
  check('R2 ... and refuses to send one', (await req('POST', '/auth/forgot-password', { body: { login: 'forgetful' } })).status === 404);
  let cli = await resetLinkCli();
  check('R3 the link script needs a name', cli.code === 2 && cli.err.includes('Usage'), JSON.stringify(cli));
  cli = await resetLinkCli('nobody-here');
  check('R4 ... of an account that exists', cli.code === 1 && cli.err.includes('No account'), JSON.stringify(cli));
  cli = await resetLinkCli('FORGETFUL@test.local');
  const firstToken = tokenOf(cli.out);
  check('R5 a link for an account found by its email', cli.code === 0 && cli.out.includes('for forgetful') && Boolean(firstToken) && cli.out.includes('/#reset='), JSON.stringify(cli));
  cli = await resetLinkCli('forgetful');
  const token = tokenOf(cli.out);
  check('R6 a new link replaces the old', (await req('POST', '/auth/reset-password', { body: { token: firstToken, password: 'another789' } })).data.code === 'RESET_LINK_INVALID');
  const stored = await sql('SELECT token_hash FROM password_resets');
  check('R7 only a hash of the link is kept', stored.length === 1 && stored[0].token_hash !== token && !stored[0].token_hash.includes(token.slice(0, 16)));
  check('R8 a wrong link is refused', (await req('POST', '/auth/reset-password', { body: { token: 'not-a-real-link', password: 'another789' } })).data.code === 'RESET_LINK_INVALID');
  check('R9 a weak new password is refused, and the link still works after', (await req('POST', '/auth/reset-password', { body: { token, password: '1' } })).status === 400);
  const forgetfulSocket = await connect(forgetfulToken);
  const sessionEnded = next(forgetfulSocket, 'session:ended');
  response = await req('POST', '/auth/reset-password', { body: { token, password: 'remembered456' } });
  check('R10 the link sets a new password', response.status === 200 && response.data.message === 'Password changed' && response.data.username === 'forgetful', JSON.stringify(response));
  check('R11 the old password no longer works, the new one does', (await login('forgetful')).status === 401 && (await login('forgetful', 'remembered456')).status === 200);
  check('R12 the account\'s sessions end', Boolean(await sessionEnded) && (await req('GET', '/rooms/my-rooms', { token: forgetfulToken })).status === 401);
  check('R13 the link works once', (await req('POST', '/auth/reset-password', { body: { token, password: 'again12345' } })).data.code === 'RESET_LINK_INVALID');
  cli = await resetLinkCli('forgetful');
  await sql("UPDATE password_resets SET expires_at = now() - interval '1 minute'");
  check('R14 an expired link is refused', (await req('POST', '/auth/reset-password', { body: { token: tokenOf(cli.out), password: 'again12345' } })).data.code === 'RESET_LINK_INVALID');
} catch (e) {
  crash(e);
} finally {
  sockets.forEach((socket) => socket.close());
}

await finish();
