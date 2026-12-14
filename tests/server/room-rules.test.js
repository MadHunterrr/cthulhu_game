// Rules the server keeps in a room, whatever pages send: who may take which name, where tokens
// stand, whether players may roll, who is told a room was deleted, how often events may come.
// Run: node tests/server/room-rules.test.js
import { io } from 'socket.io-client';
import { BASE, sleep, check, crash, finish, sql, startServer } from '../helpers/harness.js';

async function req(method, path, { body, token } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${BASE}/api${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}
const account = async (username) => {
  await req('POST', '/auth/register', { body: { username, email: `${username}@test.local`, password: 'secret123' } });
  return (await req('POST', '/auth/login', { body: { username, password: 'secret123' } })).data.token;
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
const storedConfig = async (roomId) => (await sql('SELECT config FROM rooms WHERE id = $1', [roomId]))[0].config;
const tokensOf = (config, sceneId, subsceneId) =>
  config.scenes.find((s) => s.id === sceneId).subScenes.find((ss) => ss.id === subsceneId).playerPositions || [];

await startServer();

try {
  const keeperToken = await account('keeper');
  const playerToken = await account('investigator');
  const room = (await req('POST', '/rooms', { token: keeperToken, body: { name: 'Rules Room' } })).data.room;
  await req('POST', `/rooms/${room.id}/join`, { token: playerToken, body: { roomKey: room.unique_key } });
  const guest = (await req('POST', `/rooms/key/${room.unique_key}/guest`, { body: { nickname: 'Ghoul' } })).data;

  const keeper = await connect(keeperToken);
  const player = await connect(playerToken);
  const ghoul = await connect(guest.guestToken);
  await join(keeper, { roomId: room.id });
  await join(player, { roomId: room.id });
  await join(ghoul, { roomKey: room.unique_key });
  const config = (await req('GET', `/rooms/${room.id}/config`, { token: keeperToken })).data.config;
  const scene = config.scenes[0];
  const where = { roomId: room.id, sceneId: scene.id, subsceneId: scene.subScenes[0].id };

  // ---- names: tokens and rolls go by them ----
  forget(ghoul);
  check('N1 a player who is not the host cannot take another name',
    await errorAfter(player, 'user:updateName', { roomId: room.id, newName: 'Ghoul' }) === 'Only the host can change their name');
  await sleep(200);
  check('N1b ... and nobody is told of a new name', got(ghoul, 'user:nameChanged').length === 0, JSON.stringify(got(ghoul, 'user:nameChanged')));
  check('N2 ... nor move the guest\'s token',
    await errorAfter(player, 'player:positionUpdate', { ...where, username: 'Ghoul', x: 1, y: 2 }) === 'You can only move your own token');
  const playerRoll = next(ghoul, 'dice:result');
  player.emit('dice:roll', { roomId: room.id, diceType: 'd20' });
  check('N3 ... and rolls under their own name', (await playerRoll)?.username === 'investigator');
  check('N4 the host cannot take a guest\'s name',
    await errorAfter(keeper, 'user:updateName', { roomId: room.id, newName: 'Ghoul' }) === 'This name is already taken in this room');
  check('N5 ... nor a registered player\'s',
    await errorAfter(keeper, 'user:updateName', { roomId: room.id, newName: 'investigator' }) === 'This name is already taken in this room');
  const renamed = next(ghoul, 'user:nameChanged');
  keeper.emit('user:updateName', { roomId: room.id, newName: 'Carter' });
  check('N6 the host takes a free name, and the room is told', (await renamed)?.newName === 'Carter');
  const late = await req('POST', `/rooms/key/${room.unique_key}/guest`, { body: { nickname: 'Carter' } });
  check('N7 a new guest cannot take the name the host took in the room', late.status === 409 && late.data.code === 'NICKNAME_TAKEN', JSON.stringify(late));
  const back = next(ghoul, 'user:nameChanged');
  keeper.emit('user:updateName', { roomId: room.id, newName: 'keeper' });
  check('N8 the host may go back to their own account name', (await back)?.newName === 'keeper');

  // ---- tokens: the server keeps where they stand ----
  keeper.close();
  await sleep(200);
  forget(player);
  ghoul.emit('player:positionUpdate', { ...where, username: 'Ghoul', x: 11, y: 22 });
  check('T1 the others see a move', (await next(player, 'player:positionUpdate'))?.x === 11);
  let tokens = tokensOf(await storedConfig(room.id), where.sceneId, where.subsceneId);
  check('T2 the server keeps it while the host\'s page is closed', tokens.some((t) => t.username === 'Ghoul' && t.x === 11 && t.y === 22), JSON.stringify(tokens));
  ghoul.emit('player:positionUpdate', { ...where, username: 'Ghoul', x: 33, y: 44 });
  await next(player, 'player:positionUpdate');
  tokens = tokensOf(await storedConfig(room.id), where.sceneId, where.subsceneId);
  check('T3 a second move replaces the first', tokens.filter((t) => t.username === 'Ghoul').length === 1 && tokens.find((t) => t.username === 'Ghoul').x === 33, JSON.stringify(tokens));

  // The host's page saves its own copy: the token where it last saw it, and one it added
  const pageCopy = structuredClone(config);
  pageCopy.scenes[0].subScenes[0].playerPositions = [{ username: 'Ghoul', x: 1, y: 1 }, { username: 'Newcomer', x: 5, y: 5 }];
  await req('PUT', `/rooms/${room.id}/config`, { token: keeperToken, body: { config: pageCopy } });
  tokens = tokensOf(await storedConfig(room.id), where.sceneId, where.subsceneId);
  check('T4 a save from the host\'s page keeps where the server has the token', tokens.find((t) => t.username === 'Ghoul')?.x === 33 && tokens.find((t) => t.username === 'Ghoul')?.y === 44, JSON.stringify(tokens));
  check('T5 ... and adds the token the page added', tokens.find((t) => t.username === 'Newcomer')?.x === 5, JSON.stringify(tokens));
  pageCopy.scenes[0].subScenes[0].playerPositions = [{ username: 'Newcomer', x: 5, y: 5 }];
  await req('PUT', `/rooms/${room.id}/config`, { token: keeperToken, body: { config: pageCopy } });
  tokens = tokensOf(await storedConfig(room.id), where.sceneId, where.subsceneId);
  check('T6 ... and removes the token the page removed', !tokens.some((t) => t.username === 'Ghoul'), JSON.stringify(tokens));
  forget(player);
  ghoul.emit('player:positionUpdate', { ...where, sceneId: 'no-such-scene', username: 'Ghoul', x: 1, y: 1 });
  await sleep(300);
  check('T7 a move on a scene that is gone is neither kept nor passed on',
    got(player, 'player:positionUpdate').length === 0 && !JSON.stringify(await storedConfig(room.id)).includes('no-such-scene'));

  // ---- whether players may roll: only the host's button changes it ----
  const host = await connect(keeperToken);
  await join(host, { roomId: room.id });
  const turnedOff = next(ghoul, 'dice:permissionChanged');
  host.emit('dice:togglePermission', { roomId: room.id });
  check('P1 the host turns player rolls off', (await turnedOff)?.allowClientDiceRolls === false && (await storedConfig(room.id)).allowClientDiceRolls === false);
  await req('PUT', `/rooms/${room.id}/config`, { token: keeperToken, body: { config: { ...pageCopy, allowClientDiceRolls: true } } });
  check('P2 a save from the host\'s page with an old "allowed" does not turn them back on', (await storedConfig(room.id)).allowClientDiceRolls === false);
  const withoutPermission = structuredClone(pageCopy);
  delete withoutPermission.allowClientDiceRolls;
  await req('PUT', `/rooms/${room.id}/config`, { token: keeperToken, body: { config: withoutPermission } });
  check('P3 ... nor a save without it', (await storedConfig(room.id)).allowClientDiceRolls === false);
  check('P4 the guest still cannot roll', await errorAfter(ghoul, 'dice:roll', { roomId: room.id, diceType: 'd20' }) === 'Only the host can roll dice');
  const turnedOn = next(ghoul, 'dice:permissionChanged');
  host.emit('dice:togglePermission', { roomId: room.id });
  await turnedOn;
  await req('PUT', `/rooms/${room.id}/config`, { token: keeperToken, body: { config: { ...pageCopy, allowClientDiceRolls: false } } });
  check('P5 turned on again, a save with an old "not allowed" keeps it on', (await storedConfig(room.id)).allowClientDiceRolls === true);

  // ---- how often events may come ----
  const busy = (await req('POST', '/rooms', { token: keeperToken, body: { name: 'Busy Room' } })).data.room;
  await req('POST', `/rooms/${busy.id}/join`, { token: playerToken, body: { roomKey: busy.unique_key } });
  const roller = await connect(playerToken);
  await join(roller, { roomId: busy.id });
  forget(roller);
  for (let i = 0; i < 30; i++) roller.emit('dice:roll', { roomId: busy.id, diceType: 'd6' });
  await sleep(1000);
  const results = got(roller, 'dice:result').length;
  const tooMany = got(roller, 'error').filter((e) => e.message === 'Too many actions at once. Wait a moment.');
  check('L1 30 rolls at once: about 10 go through', results >= 9 && results <= 12, `${results} rolls`);
  check('L2 ... and the player is told once, not for each one dropped', tooMany.length === 1 && tooMany[0].code === 'TOO_MANY_ACTIONS', JSON.stringify(got(roller, 'error')));
  await sleep(1100);
  const later = next(roller, 'dice:result');
  roller.emit('dice:roll', { roomId: busy.id, diceType: 'd6' });
  check('L3 a little later rolls go through again', Boolean(await later));

  await sql(`INSERT INTO dice_rolls (room_id, user_id, username, dice_type, result)
             SELECT $1, NULL, 'Old', 'd4', 1 FROM generate_series(1, 120)`, [busy.id]);
  const newest = next(roller, 'dice:result');
  roller.emit('dice:roll', { roomId: busy.id, diceType: 'd8' });
  await newest;
  await sleep(300);
  const keptRolls = await sql('SELECT dice_type FROM dice_rolls WHERE room_id = $1 ORDER BY id DESC', [busy.id]);
  check('L4 a room keeps its latest 100 rolls, the newest among them', keptRolls.length === 100 && keptRolls[0].dice_type === 'd8', `${keptRolls.length}, newest ${keptRolls[0]?.dice_type}`);

  // ---- a deleted room: everyone in it is told and taken out ----
  forget(player, ghoul);
  await req('DELETE', `/rooms/${room.id}`, { token: keeperToken });
  await sleep(300);
  check('D1 players in a deleted room are told', got(player, 'room:deleted')[0]?.roomId === room.id && got(ghoul, 'room:deleted')[0]?.roomId === room.id,
    JSON.stringify([got(player, 'room:deleted'), got(ghoul, 'room:deleted')]));
  check('D2 ... and are no longer in it', await errorAfter(ghoul, 'dice:roll', { roomId: room.id, diceType: 'd20' }) === 'You are not in this room');

  const world = (await req('POST', '/worlds', { token: keeperToken, body: { name: 'Arkham' } })).data.world;
  const inWorld = (await req('POST', '/rooms', { token: keeperToken, body: { name: 'Library', worldId: world.id } })).data.room;
  await req('POST', `/rooms/${inWorld.id}/join`, { token: playerToken, body: { roomKey: inWorld.unique_key } });
  const reader = await connect(playerToken);
  await join(reader, { roomId: inWorld.id });
  const gone = next(reader, 'room:deleted');
  await req('DELETE', `/worlds/${world.id}`, { token: keeperToken });
  check('D3 players in the rooms of a deleted world are told', (await gone)?.roomId === inWorld.id);
} catch (e) {
  crash(e);
} finally {
  sockets.forEach((socket) => socket.close());
  await finish();
}
