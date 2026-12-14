// Sessions that end and names that stay: the name the host took in a room, a room's new key
// (who is out, who comes back to what), a guest's character moved to another device, a new
// password, a deleted account. Also the page's security headers and the routes that are gone.
// Run: node tests/server/sessions.test.js
import jwt from 'jsonwebtoken';
import { io } from 'socket.io-client';
import { BASE, TEST_SECRET, sleep, check, crash, finish, sql, startServer } from '../helpers/harness.js';

async function req(method, path, { body, token } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${BASE}/api${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}
const login = (username, password) => req('POST', '/auth/login', { body: { username, password } });
const account = async (username) => {
  await req('POST', '/auth/register', { body: { username, email: `${username}@test.local`, password: 'secret123' } });
  return (await login(username, 'secret123')).data.token;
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
// A connection the server refuses: the error's data (null if it connected)
const refused = (token) => new Promise((resolve) => {
  const socket = io(BASE, { auth: { token }, transports: ['websocket'], forceNew: true, reconnection: false });
  socket.once('connect', () => { socket.close(); resolve(null); });
  socket.once('connect_error', (error) => { socket.close(); resolve(error.data ?? { message: error.message }); });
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
const hostNameStored = async (roomId) => (await sql('SELECT host_display_name FROM rooms WHERE id = $1', [roomId]))[0].host_display_name;
const hostIn = (participants) => (participants || []).find((p) => p.role === 'host')?.username;
const userId = async (username) => (await sql('SELECT id FROM users WHERE username = $1', [username]))[0].id;

await startServer();

try {
  const keeperToken = await account('keeper');
  const playerToken = await account('investigator');
  const room = (await req('POST', '/rooms', { token: keeperToken, body: { name: 'Session Room' } })).data.room;
  await req('POST', `/rooms/${room.id}/join`, { token: playerToken, body: { roomKey: room.unique_key } });

  let keeper = await connect(keeperToken);
  const player = await connect(playerToken);
  await join(keeper, { roomId: room.id });
  await join(player, { roomId: room.id });

  // ---- the name the host took in the room stays ----
  const renamed = next(player, 'user:nameChanged');
  keeper.emit('user:updateName', { roomId: room.id, newName: 'Carter' });
  await renamed;
  check('H1 the name the host took is kept with the room', await hostNameStored(room.id) === 'Carter');

  const whileAway = next(player, 'participants:update');
  keeper.close();
  check('H2 while the host is away, the room shows the name they took', hostIn((await whileAway)?.participants) === 'Carter');
  const taken = await req('POST', `/rooms/key/${room.unique_key}/guest`, { body: { nickname: 'Carter' } });
  check('H3 ... and no guest can take it meanwhile', taken.status === 409 && taken.data.code === 'NICKNAME_TAKEN', JSON.stringify(taken));

  keeper = await connect(keeperToken);
  const back = await join(keeper, { roomId: room.id });
  check('H4 the host comes back under that name (a reload, a new connection)',
    back?.room?.host_display_name === 'Carter' && hostIn(back.participants) === 'Carter', JSON.stringify(back?.participants));
  const roll = next(player, 'dice:result');
  keeper.emit('dice:roll', { roomId: room.id, diceType: 'd20' });
  check('H5 ... and rolls under it', (await roll)?.username === 'Carter');

  const otherPage = await connect(keeperToken);
  await join(otherPage, { roomId: room.id });
  const renamedAgain = next(player, 'user:nameChanged');
  keeper.emit('user:updateName', { roomId: room.id, newName: 'Armitage' });
  await renamedAgain;
  const otherRoll = next(player, 'dice:result');
  otherPage.emit('dice:roll', { roomId: room.id, diceType: 'd20' });
  check('H6 the host\'s other page goes by the new name too', (await otherRoll)?.username === 'Armitage');
  otherPage.close();

  const ownName = next(player, 'user:nameChanged');
  keeper.emit('user:updateName', { roomId: room.id, newName: 'keeper' });
  await ownName;
  check('H7 back to the account\'s name, the room keeps no other', await hostNameStored(room.id) === null);

  // ---- a new room key: whoever came with the old one is out ----
  const ghoul = (await req('POST', `/rooms/key/${room.unique_key}/guest`, { body: { nickname: 'Ghoul' } })).data;
  const stranger = (await req('POST', `/rooms/key/${room.unique_key}/guest`, { body: { nickname: 'Stranger' } })).data;
  const ghoulSocket = await connect(ghoul.guestToken);
  const strangerSocket = await connect(stranger.guestToken);
  await join(ghoulSocket, { roomKey: room.unique_key });
  await join(strangerSocket, { roomKey: room.unique_key });
  const playerCharacter = (await req('GET', `/rooms/${room.id}/characters/my-character`, { token: playerToken })).data.character;
  // A guest token from before tokens said when they were issued
  const oldStyleGuest = jwt.sign({ type: 'guest', roomId: room.id, characterId: stranger.character.id, nickname: 'Stranger' }, TEST_SECRET, { expiresIn: '1h' });
  check('K0 a guest token from before tokens carried their time still counts', (await req('GET', `/rooms/${room.id}/characters`, { token: oldStyleGuest })).status === 200);
  forget(keeper, player, ghoulSocket, strangerSocket);

  check('K1 only the host gives the room a new key',
    (await req('POST', `/rooms/${room.id}/key`, { token: playerToken })).status === 403 &&
    (await req('POST', `/rooms/${room.id}/key`, { token: ghoul.guestToken })).status === 403);
  const changed = await req('POST', `/rooms/${room.id}/key`, { token: keeperToken });
  const newKey = changed.data.roomKey;
  check('K2 the host gets a new key', changed.status === 200 && /^[A-HJ-NP-Z2-9]{8}$/.test(newKey) && newKey !== room.unique_key, JSON.stringify(changed));
  check('K3 the old key opens nothing, the new one opens the room',
    (await req('GET', `/rooms/key/${room.unique_key}`)).status === 404 && (await req('GET', `/rooms/key/${newKey}`)).data.room?.id === room.id);
  await sleep(300);
  check('K4 the host\'s page is told the new key', got(keeper, 'room:keyChanged')[0]?.roomKey === newKey, JSON.stringify(got(keeper, 'room:keyChanged')));
  check('K5 the guests are told they are out, and their connections end',
    got(ghoulSocket, 'room:removed')[0]?.reason === 'keyChanged' && got(strangerSocket, 'room:removed')[0]?.roomId === room.id &&
    !ghoulSocket.connected && !strangerSocket.connected);
  check('K6 the player is told too, and is out of the room',
    got(player, 'room:removed')[0]?.reason === 'keyChanged' &&
    await errorAfter(player, 'dice:roll', { roomId: room.id, diceType: 'd20' }) === 'You are not in this room');
  check('K7 ... and no longer one of its participants', (await req('GET', `/rooms/${room.id}`, { token: playerToken })).status === 403);
  const oldGuest = await req('GET', `/rooms/${room.id}/characters`, { token: ghoul.guestToken });
  check('K8 a guest\'s token from before the new key no longer counts', oldGuest.status === 401 && oldGuest.data.code === 'TOKEN_INVALID', JSON.stringify(oldGuest));
  check('K9 ... nor one from before tokens carried their time', (await req('GET', `/rooms/${room.id}/characters`, { token: oldStyleGuest })).status === 401);
  check('K10 ... nor for a new connection', (await refused(ghoul.guestToken))?.code === 'TOKEN_INVALID');
  check('K11 the player cannot come back with the old key',
    (await req('POST', `/rooms/${room.id}/join`, { token: playerToken, body: { roomKey: room.unique_key } })).status === 403);
  const rejoined = await req('POST', `/rooms/${room.id}/join`, { token: playerToken, body: { roomKey: newKey } });
  const sameCharacter = (await req('GET', `/rooms/${room.id}/characters/my-character`, { token: playerToken })).data.character;
  check('K12 ... with the new one they do, to their own character', rejoined.status === 200 && sameCharacter?.id === playerCharacter.id);

  const ghoulBack = await req('POST', `/rooms/key/${newKey}/guest`,
    { body: { nickname: 'Ghoul', guestTokens: ['not-a-token', stranger.guestToken, ghoul.guestToken] } });
  check('K13 a guest comes back with the new key and the token kept from the old one, to the same character',
    ghoulBack.status === 200 && ghoulBack.data.character?.id === ghoul.character.id, JSON.stringify(ghoulBack));
  const ghoulDevice = await connect(ghoulBack.data.guestToken);
  check('K14 ... and the new token counts',
    (await req('GET', `/rooms/${room.id}/characters`, { token: ghoulBack.data.guestToken })).status === 200 &&
    Boolean(await join(ghoulDevice, { roomKey: newKey })));
  check('K15 the old key gives nobody a character, whatever token comes with it',
    (await req('POST', `/rooms/key/${room.unique_key}/guest`, { body: { nickname: 'Stranger', guestTokens: [stranger.guestToken] } })).status === 404);
  check('K16 a token proves only its own character',
    (await req('POST', `/rooms/key/${newKey}/guest`, { body: { nickname: 'Stranger', guestTokens: [ghoul.guestToken] } })).status === 409);
  const participants = (await join(keeper, { roomId: room.id }))?.participants || [];
  check('K17 the room\'s participants: the host, the player who came back, the guest who came back',
    participants.length === 3 && participants.some((p) => p.username === 'Ghoul') && !participants.some((p) => p.username === 'Stranger'), JSON.stringify(participants));

  // ---- a guest's character to another device ----
  check('R1 another device cannot take a guest\'s nickname before the host allows it',
    (await req('POST', `/rooms/key/${newKey}/guest`, { body: { nickname: 'Ghoul' } })).status === 409);
  check('R2 only the host lets a character move',
    (await req('POST', `/rooms/${room.id}/characters/${ghoul.character.id}/release`, { token: playerToken })).status === 403);
  const npc = (await req('POST', `/rooms/${room.id}/characters`, { token: keeperToken, body: { characterType: 'npc', characterData: { investigatorInfo: { name: 'Dagon' } } } })).data.character;
  check('R3 ... and only a guest\'s: not an NPC, nor a character with an account',
    (await req('POST', `/rooms/${room.id}/characters/${npc.id}/release`, { token: keeperToken })).status === 404 &&
    (await req('POST', `/rooms/${room.id}/characters/${playerCharacter.id}/release`, { token: keeperToken })).status === 404);
  const released = await req('POST', `/rooms/${room.id}/characters/${ghoul.character.id}/release`, { token: keeperToken });
  const left = new Date(released.data.reclaimUntil).getTime() - Date.now();
  check('R4 the host lets the guest take it to another device, for an hour', released.status === 200 && left > 59 * 60 * 1000 && left <= 60 * 60 * 1000, JSON.stringify(released));
  forget(ghoulDevice, keeper);
  const phone = await req('POST', `/rooms/key/${newKey}/guest`, { body: { nickname: 'Ghoul' } });
  check('R5 the other device gets the same character with the key and the nickname alone',
    phone.status === 200 && phone.data.character?.id === ghoul.character.id, JSON.stringify(phone));
  await sleep(300);
  check('R6 the device that had it is out', got(ghoulDevice, 'room:removed')[0]?.reason === 'characterTaken' && !ghoulDevice.connected,
    JSON.stringify(got(ghoulDevice, 'room:removed')));
  check('R6b ... and the room no longer lists it', got(keeper, 'participants:update').at(-1)?.participants.every((p) => p.username !== 'Ghoul'));
  const oldDevice = await req('GET', `/rooms/${room.id}/characters`, { token: ghoulBack.data.guestToken });
  check('R7 the old device\'s token no longer counts', oldDevice.status === 401 && oldDevice.data.code === 'TOKEN_INVALID');
  check('R8 ... nor proves the character is its own',
    (await req('POST', `/rooms/key/${newKey}/guest`, { body: { nickname: 'Ghoul', guestTokens: [ghoulBack.data.guestToken, ghoul.guestToken] } })).status === 409);
  check('R9 the permission is used up: nobody else takes the character by its nickname',
    (await req('POST', `/rooms/key/${newKey}/guest`, { body: { nickname: 'Ghoul' } })).status === 409);
  const phoneAgain = await req('POST', `/rooms/key/${newKey}/guest`, { body: { nickname: 'Ghoul', guestTokens: [phone.data.guestToken] } });
  check('R10 the new device\'s token counts, and proves the character', phoneAgain.data.character?.id === ghoul.character.id &&
    (await req('GET', `/rooms/${room.id}/characters`, { token: phone.data.guestToken })).status === 200);
  await req('POST', `/rooms/${room.id}/characters/${stranger.character.id}/release`, { token: keeperToken });
  await sql("UPDATE characters SET reclaim_until = now() - interval '1 minute' WHERE id = $1", [stranger.character.id]);
  check('R11 the permission runs out after its hour', (await req('POST', `/rooms/key/${newKey}/guest`, { body: { nickname: 'Stranger' } })).status === 409);

  // ---- a new password ends the account's other sessions ----
  const oldStyleUser = jwt.sign({ userId: await userId('investigator'), username: 'investigator' }, TEST_SECRET, { expiresIn: '1h' });
  check('A0 a user token from before tokens carried their time still counts', (await req('GET', '/rooms/my-rooms', { token: oldStyleUser })).status === 200);
  const wrongCurrent = await req('PUT', '/auth/password', { token: playerToken, body: { currentPassword: 'wrong', newPassword: 'newsecret456' } });
  check('A1 a wrong current password changes nothing', wrongCurrent.status === 403 && wrongCurrent.data.code === 'WRONG_PASSWORD' &&
    (await login('investigator', 'secret123')).status === 200);
  const short = await req('PUT', '/auth/password', { token: playerToken, body: { currentPassword: 'secret123', newPassword: '123' } });
  check('A2 the new password follows the rules of registration', short.status === 400 && short.data.error === 'Password must be at least 6 characters');
  const otherDevice = await connect(playerToken);
  forget(player);
  const changedPassword = await req('PUT', '/auth/password', { token: playerToken, body: { currentPassword: 'secret123', newPassword: 'newsecret456' } });
  const newToken = changedPassword.data.token;
  check('A3 the password changes, and the page gets a new token', changedPassword.status === 200 && typeof newToken === 'string');
  await sleep(300);
  const oldSession = await req('GET', '/rooms/my-rooms', { token: playerToken });
  check('A4 the account\'s other sessions end', oldSession.status === 401 && oldSession.data.code === 'TOKEN_INVALID' &&
    (await req('GET', '/rooms/my-rooms', { token: oldStyleUser })).status === 401);
  check('A5 ... and their connections', got(otherDevice, 'session:ended').length === 1 && !otherDevice.connected && !player.connected &&
    (await refused(playerToken))?.code === 'TOKEN_INVALID');
  check('A6 the new token counts', (await req('GET', '/rooms/my-rooms', { token: newToken })).status === 200 && Boolean(await connect(newToken)));
  check('A7 the old password no longer signs in, the new one does',
    (await login('investigator', 'secret123')).status === 401 && (await login('investigator', 'newsecret456')).status === 200);
  const guesserToken = await account('guesser');
  const guesses = [];
  for (let i = 0; i < 5; i++) {
    guesses.push((await req('PUT', '/auth/password', { token: guesserToken, body: { currentPassword: `wrong${i}`, newPassword: 'whatever1' } })).status);
  }
  const sixth = await req('PUT', '/auth/password', { token: guesserToken, body: { currentPassword: 'secret123', newPassword: 'whatever1' } });
  check('A8 wrong current passwords are limited as at login', guesses.every((s) => s === 403) && sixth.status === 429, JSON.stringify([guesses, sixth.status]));

  // ---- a deleted account takes what is its own ----
  const cultistToken = await account('cultist');
  const world = (await req('POST', '/worlds', { token: cultistToken, body: { name: 'Cult World' } })).data.world;
  const cultRoom = (await req('POST', '/rooms', { token: cultistToken, body: { name: 'Cult Room', worldId: world.id } })).data.room;
  const visitor = (await req('POST', `/rooms/key/${cultRoom.unique_key}/guest`, { body: { nickname: 'Visitor' } })).data;
  const visitorSocket = await connect(visitor.guestToken);
  await join(visitorSocket, { roomKey: cultRoom.unique_key });
  await req('POST', `/rooms/${room.id}/join`, { token: cultistToken, body: { roomKey: newKey } });
  const cultistCharacter = (await req('GET', `/rooms/${room.id}/characters/my-character`, { token: cultistToken })).data.character;
  const cultist = await connect(cultistToken);
  await join(cultist, { roomId: cultRoom.id });
  forget(keeper);
  const cultistId = await userId('cultist');
  check('D1 a wrong password deletes nothing',
    (await req('DELETE', '/auth/account', { token: cultistToken, body: { password: 'wrong' } })).status === 403 &&
    (await sql('SELECT 1 FROM users WHERE id = $1', [cultistId])).length === 1);
  const deleted = await req('DELETE', '/auth/account', { token: cultistToken, body: { password: 'secret123' } });
  check('D2 the account is deleted', deleted.status === 200 && (await sql('SELECT 1 FROM users WHERE id = $1', [cultistId])).length === 0, JSON.stringify(deleted));
  const leftOver = await sql(`SELECT (SELECT count(*) FROM worlds WHERE host_id = $1) + (SELECT count(*) FROM rooms WHERE host_id = $1)
                              + (SELECT count(*) FROM characters WHERE user_id = $1 OR room_id = $2) AS n`, [cultistId, cultRoom.id]);
  check('D3 its worlds, rooms and characters go with it', Number(leftOver[0].n) === 0, JSON.stringify(leftOver));
  await sleep(300);
  check('D4 whoever was in its room is told the room is gone', got(visitorSocket, 'room:deleted')[0]?.roomId === cultRoom.id);
  check('D5 the room where it played is told its character is gone', got(keeper, 'character:deleted').some((d) => d.characterId === cultistCharacter.id));
  check('D6 its connections and its token end', got(cultist, 'session:ended').length === 1 && !cultist.connected &&
    (await req('GET', '/rooms/my-rooms', { token: cultistToken })).status === 401);
  check('D7 it no longer signs in', (await login('cultist', 'secret123')).status === 401);

  // ---- the page's security headers; routes that are gone ----
  const page = await fetch(BASE);
  const csp = page.headers.get('content-security-policy') || '';
  check('S1 the page runs its own scripts only', /(^|; )script-src 'self'(;|$)/.test(csp) && !csp.includes('unsafe-eval'), csp);
  check('S2 no other site may show it in a frame', csp.includes("frame-ancestors 'none'") && page.headers.get('x-frame-options') === 'DENY');
  check('S3 browsers do not guess what a file is', page.headers.get('x-content-type-options') === 'nosniff' && page.headers.get('referrer-policy') === 'same-origin');
  const image = await fetch(`${BASE}/uploads/rooms/${room.id}/00000000000000000000000000000000.png`);
  check('S4 uploaded images keep their own, stricter policy', (image.headers.get('content-security-policy') || '').includes('sandbox'));
  check('X1 the old scene route is gone', (await req('PUT', `/rooms/${room.id}/scene`, { token: keeperToken, body: { sceneData: {} } })).status === 404);
  check('X2 rooms no longer have a scene_data column',
    (await sql("SELECT 1 FROM information_schema.columns WHERE table_name = 'rooms' AND column_name = 'scene_data'")).length === 0);
} catch (e) {
  crash(e);
} finally {
  sockets.forEach((socket) => socket.close());
  await finish();
}
