// Checks, dice expressions and hidden rolls; two host pages saving one room (config
// revisions); sessions that renew themselves and "sign out everywhere".
// Run: node tests/server/rolls-and-config.test.js
import jwt from 'jsonwebtoken';
import { io } from 'socket.io-client';
import { BASE, TEST_SECRET, sleep, check, crash, finish, sql, startServer } from '../helpers/harness.js';

async function req(method, path, { body, token } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${BASE}/api${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}
const login = (username, password = 'secret123') => req('POST', '/auth/login', { body: { username, password } });
const account = async (username) => {
  await req('POST', '/auth/register', { body: { username, email: `${username}@test.local`, password: 'secret123' } });
  return (await login(username)).data.token;
};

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
const errorAfter = async (socket, event, data) => {
  const error = next(socket, 'error');
  socket.emit(event, data);
  return (await error)?.message;
};
// Rolls and waits for the roller's own result
const roll = async (socket, data) => {
  const result = next(socket, 'dice:result');
  socket.emit('dice:roll', data);
  return result;
};
const storedRolls = async (roomId) =>
  sql('SELECT dice_type, result, roll_type, details, hidden FROM dice_rolls WHERE room_id = $1 ORDER BY id', [roomId]);

await startServer();

try {
  const keeperToken = await account('keeper');
  const playerToken = await account('investigator');
  const room = (await req('POST', '/rooms', { token: keeperToken, body: { name: 'Dice Room' } })).data.room;
  await req('POST', `/rooms/${room.id}/join`, { token: playerToken, body: { roomKey: room.unique_key } });
  const guest = (await req('POST', `/rooms/key/${room.unique_key}/guest`, { body: { nickname: 'Ghoul' } })).data;
  const playerCharacter = (await req('POST', `/rooms/${room.id}/characters`, {
    token: playerToken, body: { characterData: { investigatorInfo: { name: 'Ada' } } }
  })).data.character;

  const keeper = await connect(keeperToken);
  const player = await connect(playerToken);
  const ghoul = await connect(guest.guestToken);
  await join(keeper, { roomId: room.id });
  await join(player, { roomId: room.id });
  await join(ghoul, { roomKey: room.unique_key });

  // ---- checks ----
  forget(keeper, player, ghoul);
  let result = await roll(player, { roomId: room.id, check: { kind: 'skill', label: 'Ухиляння', value: 45, bonus: 1, characterId: playerCharacter.id } });
  check('C1 a skill check: d100 against the value, with its level', result?.diceType === 'check' && result.result >= 1 && result.result <= 100 &&
    ['critical_success', 'extreme_success', 'hard_success', 'success', 'failure', 'critical_failure'].includes(result.resultType), JSON.stringify(result));
  check('C2 ... the details say what was checked, with the bonus die', result?.details?.kind === 'skill' && result.details.label === 'Ухиляння' &&
    result.details.value === 45 && result.details.bonus === 1 && result.details.tens.length === 2 && Number.isInteger(result.details.units));
  const candidates = result.details.tens.map((t) => t + result.details.units || 100);
  check('C3 ... the result is the lower of the two', result.result === Math.min(...candidates), JSON.stringify(result.details));
  const [{ name: characterName }] = await sql("SELECT character_data->'investigatorInfo'->>'name' AS name FROM characters WHERE id = $1", [playerCharacter.id]);
  check('C4 ... with the character\'s name', Boolean(characterName) && result.details.characterName === characterName, JSON.stringify([characterName, result.details]));
  await sleep(200);
  check('C5 everyone in the room sees it', got(keeper, 'dice:result').length === 1 && got(ghoul, 'dice:result').length === 1);

  result = await roll(keeper, { roomId: room.id, check: { kind: 'sanity', value: 50, sanityLoss: '1/1к6+1', characterId: playerCharacter.id } });
  const lossOk = result?.details?.loss && (result.details.loss.maximum
    ? result.details.loss.total === 7
    : ['success', 'critical_success'].includes(result.resultType) ? result.details.loss.total === 1 : result.details.loss.total >= 2 && result.details.loss.total <= 7);
  check('C6 the host rolls Sanity for a player\'s character, with the loss', lossOk && !['hard_success', 'extreme_success'].includes(result.resultType), JSON.stringify(result));

  check('C7 a check needs a known kind', await errorAfter(player, 'dice:roll', { roomId: room.id, check: { kind: 'cthulhu', value: 50 } }) === 'Invalid check');
  check('C8 ... and a value from 0 to 200', await errorAfter(player, 'dice:roll', { roomId: room.id, check: { kind: 'luck', value: 201 } }) === 'Invalid check value' &&
    await errorAfter(player, 'dice:roll', { roomId: room.id, check: { kind: 'luck', value: '50' } }) === 'Invalid check value');
  check('C9 at most two bonus dice', await errorAfter(player, 'dice:roll', { roomId: room.id, check: { kind: 'luck', value: 50, bonus: 3 } }) === 'Invalid bonus or penalty dice');
  check('C10 a skill check needs its skill', await errorAfter(player, 'dice:roll', { roomId: room.id, check: { kind: 'skill', value: 50 } }) === 'Invalid check');
  check('C11 a sanity loss only on Sanity, and well written', await errorAfter(player, 'dice:roll', { roomId: room.id, check: { kind: 'luck', value: 50, sanityLoss: '0/1d4' } }) === 'Invalid sanity loss' &&
    await errorAfter(player, 'dice:roll', { roomId: room.id, check: { kind: 'sanity', value: 50, sanityLoss: '1d4' } }) === 'Invalid sanity loss');
  check('C12 a guest cannot roll for a player\'s character', await errorAfter(ghoul, 'dice:roll', { roomId: room.id, check: { kind: 'luck', value: 50, characterId: playerCharacter.id } }) === 'You can only roll for your own character');
  result = await roll(ghoul, { roomId: room.id, check: { kind: 'luck', value: 50, characterId: guest.character.id } });
  check('C13 ... but for their own', result?.diceType === 'check' && result.details.characterName === undefined || result?.details?.kind === 'luck', JSON.stringify(result));
  check('C14 a character of another room is not found', await errorAfter(player, 'dice:roll', { roomId: room.id, check: { kind: 'luck', value: 50, characterId: 999999 } }) === 'Character not found');

  // ---- expressions and button dice ----
  // A connection may send 10 rolls at once (server/socket/index.js): a fresh one for these
  const roller = await connect(playerToken);
  await join(roller, { roomId: room.id });
  result = await roll(roller, { roomId: room.id, expression: '3к6×5' });
  const rolls = result?.details?.terms?.[0]?.rolls || [];
  check('E1 3d6×5: three dice, their sum times five', result?.diceType === 'expression' && result.details.expression === '3d6×5' &&
    rolls.length === 3 && result.result === rolls.reduce((a, b) => a + b, 0) * 5, JSON.stringify(result));
  result = await roll(roller, { roomId: room.id, expression: '2d6+6' });
  check('E2 2d6+6', result?.result >= 8 && result.result <= 18, JSON.stringify(result));
  check('E3 a wrong expression is refused', await errorAfter(roller, 'dice:roll', { roomId: room.id, expression: '2d6+6*5' }) === 'Invalid dice expression' &&
    await errorAfter(roller, 'dice:roll', { roomId: room.id, expression: '1d1001' }) === 'Invalid dice expression');
  check('E4 a button die not in the room is refused', await errorAfter(roller, 'dice:roll', { roomId: room.id, diceType: 'd7' }) === 'Invalid dice type');
  result = await roll(roller, { roomId: room.id, diceType: 'd20' });
  check('E5 a button die still rolls as before', result?.diceType === 'd20' && result.result >= 1 && result.result <= 20 && result.details === undefined);

  // ---- hidden rolls ----
  forget(keeper, player, ghoul);
  check('H1 only the host rolls hidden', await errorAfter(roller, 'dice:roll', { roomId: room.id, diceType: 'd20', hidden: true }) === 'Only the host can roll hidden dice');
  const keeperTab = await connect(keeperToken);
  await join(keeperTab, { roomId: room.id });
  forget(keeper, player, ghoul, keeperTab);
  result = await roll(keeper, { roomId: room.id, expression: '1d100', hidden: true });
  await sleep(300);
  check('H2 the host sees a hidden roll, marked', result?.hidden === true && result.diceType === 'expression');
  check('H3 ... on every page of theirs', got(keeperTab, 'dice:result').length === 1);
  check('H4 ... and nobody else', got(player, 'dice:result').length === 0 && got(ghoul, 'dice:result').length === 0);

  const stored = await storedRolls(room.id);
  check('H5 rolls are kept with their details and whether hidden', stored.some((r) => r.hidden && r.dice_type === 'expression') &&
    stored.some((r) => r.dice_type === 'check' && r.details?.kind === 'skill' && r.details.value === 45), JSON.stringify(stored.slice(0, 2)));
  const hostState = await join(await connect(keeperToken), { roomId: room.id });
  const playerState = await join(await connect(playerToken), { roomId: room.id });
  check('H6 the history shows the host the hidden roll', hostState.diceHistory.some((r) => r.hidden === true && r.diceType === 'expression'), JSON.stringify(hostState.diceHistory.slice(0, 2)));
  check('H7 ... and players never', playerState.diceHistory.length > 0 && !playerState.diceHistory.some((r) => r.hidden), JSON.stringify(playerState.diceHistory.slice(0, 2)));
  check('H8 the history keeps a check\'s details', playerState.diceHistory.some((r) => r.diceType === 'check' && r.details?.label === 'Ухиляння'));

  await req('PUT', `/rooms/${room.id}/dice-permission`, { token: keeperToken, body: { allowed: false } });
  // ---- two host pages saving one room ----
  let response = await req('GET', `/rooms/${room.id}/config`, { token: keeperToken });
  const config = response.data.config;
  const start = response.data.revision;
  check('V1 the config comes with its revision', Number.isInteger(start), JSON.stringify(response.data.revision));
  forget(keeper, player);
  response = await req('PUT', `/rooms/${room.id}/config`, { token: keeperToken, body: { config: { ...config, scenes: [...config.scenes, { ...config.scenes[0], id: 'page-a', name: 'From page A' }] }, revision: start } });
  check('V2 a save from the latest revision goes through', response.status === 200 && response.data.revision === start + 1, JSON.stringify(response));
  await sleep(300);
  check('V3 the host\'s pages hear of it, with the revision', got(keeper, 'room:configChanged').some((e) => e.roomId === room.id && e.revision === start + 1), JSON.stringify(got(keeper, 'room:configChanged')));
  check('V4 ... players do not', got(player, 'room:configChanged').length === 0);
  response = await req('PUT', `/rooms/${room.id}/config`, { token: keeperToken, body: { config, revision: start } });
  check('V5 a save from an older revision is refused', response.status === 409 && response.data.code === 'CONFIG_CONFLICT' && response.data.revision === start + 1, JSON.stringify(response));
  const kept = (await sql('SELECT config, config_revision FROM rooms WHERE id = $1', [room.id]))[0];
  check('V6 ... and changes nothing', kept.config.scenes.some((s) => s.id === 'page-a') && kept.config_revision === start + 1);
  response = await req('PUT', `/rooms/${room.id}/config`, { token: keeperToken, body: { config: kept.config } });
  check('V7 a page that sends no revision still saves', response.status === 200 && response.data.revision === start + 2);
  const wrongRevisions = await Promise.all(['1', -1, 1.5, null].map((revision) =>
    req('PUT', `/rooms/${room.id}/config`, { token: keeperToken, body: { config: kept.config, revision } })));
  check('V8 a revision that is not a whole number is refused', wrongRevisions.slice(0, 3).every((r) => r.status === 400 && r.data.error === 'Invalid config revision') &&
    wrongRevisions[3].status === 200, JSON.stringify(wrongRevisions.map((r) => r.status)));
  const rejoined = await join(await connect(keeperToken), { roomId: room.id });
  check('V9 a page entering the room gets the revision', rejoined.room.config_revision === start + 3, JSON.stringify(rejoined.room.config_revision));

  // ---- sessions that renew themselves ----
  const renewerToken = await account('renewer');
  const renewer = jwt.decode(renewerToken);
  const shortToken = jwt.sign({ userId: renewer.userId, username: 'renewer', issuedAt: renewer.issuedAt }, TEST_SECRET, { expiresIn: '1h' });
  response = await req('POST', '/auth/renew', { token: shortToken });
  const renewed = jwt.decode(response.data.token || '');
  check('S1 a token in use is renewed for 30 days', response.status === 200 && renewed.exp - renewed.iat === 30 * 24 * 3600 && renewed.exp > jwt.decode(shortToken).exp, JSON.stringify(response));
  check('S2 ... keeping when its session began', renewed.issuedAt === renewer.issuedAt && renewed.userId === renewer.userId);
  check('S3 ... and it works', (await req('GET', '/rooms/my-rooms', { token: response.data.token })).status === 200);
  const before = Date.now();
  const oldStyle = jwt.sign({ userId: renewer.userId, username: 'renewer' }, TEST_SECRET, { expiresIn: '1h' });
  response = await req('POST', '/auth/renew', { token: oldStyle });
  const fromOld = jwt.decode(response.data.token || '');
  check('S4 a token from before session starts were kept counts from the renewal', response.status === 200 && fromOld.issuedAt >= before && fromOld.issuedAt <= Date.now(), JSON.stringify(fromOld));
  check('S5 a guest token is not renewed', (await req('POST', '/auth/renew', { token: guest.guestToken })).status === 403);
  check('S6 nor no token', (await req('POST', '/auth/renew')).status === 401);
  await sleep(5);
  await req('PUT', '/auth/password', { token: renewerToken, body: { currentPassword: 'secret123', newPassword: 'secret456' } });
  response = await req('POST', '/auth/renew', { token: renewerToken });
  check('S7 after a password change, an old token is not renewed', response.status === 401 && response.data.code === 'TOKEN_INVALID', JSON.stringify(response));

  // ---- sign out everywhere ----
  const leaverToken = await account('leaver');
  await sleep(5);
  const otherDevice = (await login('leaver')).data.token;
  const otherSocket = await connect(otherDevice);
  const ended = next(otherSocket, 'session:ended');
  response = await req('POST', '/auth/sign-out-everywhere', { token: leaverToken });
  check('O1 sign out everywhere', response.status === 200 && response.data.message === 'Signed out everywhere', JSON.stringify(response));
  check('O2 the other device\'s page is told', Boolean(await ended));
  check('O3 neither token works any more', (await req('GET', '/rooms/my-rooms', { token: leaverToken })).status === 401 && (await req('GET', '/rooms/my-rooms', { token: otherDevice })).status === 401);
  await sleep(5);
  const again = await login('leaver');
  check('O4 signing in again works', again.status === 200 && (await req('GET', '/rooms/my-rooms', { token: again.data.token })).status === 200);
  check('O5 it needs a token', (await req('POST', '/auth/sign-out-everywhere')).status === 401);
} catch (e) {
  crash(e);
} finally {
  sockets.forEach((socket) => socket.close());
}

await finish();
