// Security checks through the API and sockets: who may see, change and join what.
// Run: node tests/server/security.test.js
import { io } from 'socket.io-client';
import {
  BASE, check, finish, startServer
} from '../helpers/harness.js';

const API = `${BASE}/api`;

const req = async (method, path, { token, body } = {}) => {
  const res = await fetch(API + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  let data = null;
  try { data = await res.json(); } catch { /* not json */ }
  return { status: res.status, data };
};

await startServer();

const uniq = Date.now().toString(36);
const register = async (name) => {
  await req('POST', '/auth/register', { body: { username: name, email: `${name}@test.local`, password: 'secret123' } });
  const r = await req('POST', '/auth/login', { body: { username: name, password: 'secret123' } });
  return { token: r.data.token, id: r.data.user.id, username: name };
};

const connect = (auth) => new Promise((resolve, reject) => {
  const s = io(BASE, { auth, transports: ['websocket'], reconnection: false, forceNew: true });
  s.on('connect', () => resolve(s));
  s.on('connect_error', (e) => reject(e));
});

const waitFor = (s, event, ms = 1500) => new Promise((resolve) => {
  const handler = (d) => { clearTimeout(timer); resolve(d ?? true); };
  const timer = setTimeout(() => { s.off(event, handler); resolve(null); }, ms);
  s.once(event, handler);
});

// ---------------------------------------------------------------- setup
const host = await register(`host_${uniq}`);
const attacker = await register(`atk_${uniq}`);
const roomA = (await req('POST', '/rooms', { token: host.token, body: { name: 'Room A' } })).data.room;
const roomB = (await req('POST', '/rooms', { token: attacker.token, body: { name: 'Room B' } })).data.room;

const IMG = 'data:image/png;base64,iVBORw0KGgo=';
const config = {
  dices: [100, 20, 6],
  scenes: [
    { id: 's1', name: 'Visible scene', isAvailable: true, subScenes: [
      { id: 's1a', name: 'Visible sub', isAvailable: true, isSelected: true, resource: IMG },
      { id: 's1b', name: 'Hidden sub', isAvailable: false, isSelected: false, resource: IMG }
    ] },
    { id: 's2', name: 'Hidden scene', isAvailable: false, subScenes: [
      { id: 's2a', name: 'Secret map', isAvailable: true, isSelected: false, resource: IMG }
    ] }
  ],
  currentSceneId: 's2',
  currentSubsceneId: 's2a'
};
check('host saves config', (await req('PUT', `/rooms/${roomA.id}/config`, { token: host.token, body: { config } })).status === 200);

const npc = (await req('POST', `/rooms/${roomA.id}/characters`, { token: host.token, body: {
  characterType: 'npc',
  characterData: { investigatorInfo: { name: 'Mysterious NPC', occupation: 'Cultist', portrait: IMG }, notes: { keeperNotes: 'SECRET: is a deep one' } }
} })).data.character;

// ---------------------------------------------------------------- guest join (#2)
const alice = await req('POST', `/rooms/key/${roomA.unique_key}/guest`, { body: { nickname: 'Alice' } });
check('guest Alice joins and gets a guest token', alice.status === 200 && alice.data.guestToken && alice.data.character.id);
const bob = await req('POST', `/rooms/key/${roomA.unique_key}/guest`, { body: { nickname: 'Bob' } });
check('guest Bob joins', bob.status === 200);
const aliceId = alice.data.character.id;
const bobId = bob.data.character.id;

const steal = await req('POST', `/rooms/key/${roomA.unique_key}/guest`, { body: { nickname: 'Alice' } });
check('#2 another guest\'s nickname without token -> 409', steal.status === 409 && steal.data.code === 'NICKNAME_TAKEN');
const stealWithOther = await req('POST', `/rooms/key/${roomA.unique_key}/guest`, { body: { nickname: 'Alice', guestToken: bob.data.guestToken } });
check('#2 another guest\'s nickname with a different token -> 409', stealWithOther.status === 409);
check('#2 guest cannot take an NPC name', (await req('POST', `/rooms/key/${roomA.unique_key}/guest`, { body: { nickname: 'Mysterious NPC' } })).status === 409);
check('#2 guest cannot take the host\'s username', (await req('POST', `/rooms/key/${roomA.unique_key}/guest`, { body: { nickname: host.username } })).status === 409);
const rejoin = await req('POST', `/rooms/key/${roomA.unique_key}/guest`, { body: { nickname: 'Alice', guestToken: alice.data.guestToken } });
check('Alice rejoins with her token -> same character', rejoin.status === 200 && rejoin.data.character.id === aliceId);
check('nickname longer than 30 chars rejected', (await req('POST', `/rooms/key/${roomA.unique_key}/guest`, { body: { nickname: 'x'.repeat(31) } })).status === 400);

// ---------------------------------------------------------------- character list (#3)
check('#3 character list without token -> 401', (await req('GET', `/rooms/${roomA.id}/characters`)).status === 401);
const bobList = await req('GET', `/rooms/${roomA.id}/characters`, { token: bob.data.guestToken });
check('#3 guest\'s list has no keeper notes', bobList.status === 200 && !JSON.stringify(bobList.data).includes('SECRET'));
const npcView = bobList.data.characters.find(c => c.id === npc.id);
check('#3 guest sees an NPC only as name + portrait',
  npcView && Object.keys(npcView.character_data).join() === 'investigatorInfo' &&
  Object.keys(npcView.character_data.investigatorInfo).sort().join() === 'name,portrait');
const aliceView = bobList.data.characters.find(c => c.id === aliceId);
check('#3 guest sees another guest only as name + portrait', aliceView && !aliceView.character_data.characteristics);
const ownView = bobList.data.characters.find(c => c.id === bobId);
check('guest sees their own full sheet', ownView && ownView.character_data.characteristics);
check('#3 guest token cannot read another room', (await req('GET', `/rooms/${roomB.id}/characters`, { token: bob.data.guestToken })).status === 403);
check('host sees keeper notes', JSON.stringify((await req('GET', `/rooms/${roomA.id}/characters`, { token: host.token })).data).includes('SECRET'));

// ---------------------------------------------------------------- editing (#2)
const bobEditsAlice = await req('PUT', `/rooms/${roomA.id}/characters/${aliceId}`, { token: bob.data.guestToken, body: { characterData: { investigatorInfo: { name: 'Alice', occupation: 'hacked' } } } });
check('#2 guest cannot edit another guest\'s sheet', bobEditsAlice.status === 403);
check('#2 guest cannot edit an NPC', (await req('PUT', `/rooms/${roomA.id}/characters/${npc.id}`, { token: bob.data.guestToken, body: { characterData: { investigatorInfo: { name: 'x' } } } })).status === 403);
const oldAnon = await req('PUT', `/rooms/${roomA.id}/characters/${npc.id}/anonymous`, { body: { displayName: 'Mysterious NPC', characterData: {} } });
check('#2 old name-based edit endpoint is gone', oldAnon.status === 401 || oldAnon.status === 404, oldAnon.status);

const bobData = ownView.character_data;
await req('PUT', `/rooms/${roomA.id}/characters/${bobId}`, { token: host.token, body: { characterData: {
  ...bobData,
  investigatorInfo: { ...bobData.investigatorInfo, status: 'insane' },
  notes: { investigatorNotes: '', keeperNotes: 'Bob is doomed' }
} } });
const bobSave = await req('PUT', `/rooms/${roomA.id}/characters/${bobId}`, { token: bob.data.guestToken, body: { characterData: {
  ...bobData,
  investigatorInfo: { ...bobData.investigatorInfo, name: 'Mysterious NPC', status: 'alive', occupation: 'Detective' },
  notes: { investigatorNotes: 'my notes', keeperNotes: 'overwritten' }
} } });
check('guest saves own sheet', bobSave.status === 200 && bobSave.data.character.character_data.investigatorInfo.occupation === 'Detective');
check('guest\'s save response has no keeper notes', !JSON.stringify(bobSave.data).includes('doomed'));
const bobAfter = (await req('GET', `/rooms/${roomA.id}/characters`, { token: host.token })).data.characters.find(c => c.id === bobId).character_data;
check('guest cannot rename, change status or overwrite keeper notes',
  bobAfter.investigatorInfo.name === 'Bob' && bobAfter.investigatorInfo.status === 'insane' &&
  bobAfter.notes.keeperNotes === 'Bob is doomed' && bobAfter.notes.investigatorNotes === 'my notes',
  JSON.stringify(bobAfter.investigatorInfo) + JSON.stringify(bobAfter.notes));

// ---------------------------------------------------------------- cross-room (#4)
check('#4 host of room B cannot edit a character of room A',
  (await req('PUT', `/rooms/${roomB.id}/characters/${aliceId}`, { token: attacker.token, body: { characterData: { investigatorInfo: { name: 'pwned' } } } })).status === 404);
check('#4 host of room B cannot delete a character of room A',
  (await req('DELETE', `/rooms/${roomB.id}/characters/${npc.id}`, { token: attacker.token })).status === 404);
check('#4 NPC still exists', (await req('GET', `/rooms/${roomA.id}/characters`, { token: host.token })).data.characters.some(c => c.id === npc.id));
check('guest token rejected on registered-only routes', (await req('POST', '/rooms', { token: bob.data.guestToken, body: { name: 'x' } })).status === 403);

// ---------------------------------------------------------------- join by id (#5)
check('#5 join by id without key -> 403', (await req('POST', `/rooms/${roomA.id}/join`, { token: attacker.token })).status === 403);
check('#5 non-participant cannot read the room', (await req('GET', `/rooms/${roomA.id}`, { token: attacker.token })).status === 403);
check('#5 join with a wrong key -> 403', (await req('POST', `/rooms/${roomA.id}/join`, { token: attacker.token, body: { roomKey: 'AAAAAAAA' } })).status === 403);
check('#5 join with the right key -> 200', (await req('POST', `/rooms/${roomA.id}/join`, { token: attacker.token, body: { roomKey: roomA.unique_key } })).status === 200);
check('host re-enters own room without key', (await req('POST', `/rooms/${roomA.id}/join`, { token: host.token })).status === 200);

// ---------------------------------------------------------------- hidden scenes via REST (#6)
const guestConfig = (await req('GET', `/rooms/${roomA.id}/config`, { token: bob.data.guestToken })).data.config;
const visibleIds = JSON.stringify(guestConfig.scenes.map(s => [s.id, s.subScenes.map(ss => ss.id)]));
check('#6 guest config has only visible scenes', visibleIds === '[["s1",["s1a"]]]', visibleIds);
check('#6 guest config points at the current subscene, not the host\'s editor position',
  guestConfig.currentSceneId === 's1' && guestConfig.currentSubsceneId === 's1a');
const memberRoom = (await req('GET', `/rooms/${roomA.id}`, { token: attacker.token })).data.room;
check('#6 registered non-host participant gets a filtered room config', !JSON.stringify(memberRoom.config).includes('Secret map'));
const hostConfig = (await req('GET', `/rooms/${roomA.id}/config`, { token: host.token })).data.config;
check('host config is complete', hostConfig.scenes.length === 2);

// ---------------------------------------------------------------- sockets (#6, #7)
let nickOnly;
try { nickOnly = await connect({ nickname: 'Eve' }); } catch (e) { nickOnly = e; }
check('#7 nickname-only socket connection rejected', nickOnly instanceof Error);

const hostS = await connect({ token: host.token });
const aliceS = await connect({ token: alice.data.guestToken });
const bobS = await connect({ token: bob.data.guestToken });
const atkS = await connect({ token: attacker.token });

hostS.emit('room:join', { roomId: roomA.id });
const hostState = await waitFor(hostS, 'room:state');
check('host room:state has all scenes', hostState?.config?.scenes?.length === 2);

aliceS.emit('room:join', { roomKey: roomA.unique_key });
const aliceState = await waitFor(aliceS, 'room:state');
check('#6 guest room:state has only visible scenes',
  JSON.stringify(aliceState?.config?.scenes?.map(s => s.id)) === '["s1"]' && !JSON.stringify(aliceState).includes('Secret map'));
check('#6 guest room:state room.config is filtered too', !JSON.stringify(aliceState?.room).includes('Hidden sub'));

bobS.emit('room:join', { roomKey: roomA.unique_key });
await waitFor(bobS, 'room:state');

const bobS2 = await connect({ token: bob.data.guestToken });
bobS2.emit('room:join', { roomKey: roomB.unique_key });
check('#7 guest token cannot join another room', (await waitFor(bobS2, 'error'))?.message === 'Access denied to this room');
bobS2.disconnect();

// token positions
bobS.emit('player:positionUpdate', { roomId: roomA.id, sceneId: 's1', subsceneId: 's1a', username: 'Alice', x: 1, y: 1 });
const [spoofErr, spoofRecv] = await Promise.all([waitFor(bobS, 'error'), waitFor(aliceS, 'player:positionUpdate', 800)]);
check('#7 guest cannot move another player\'s token', spoofErr?.message === 'You can only move your own token' && !spoofRecv);
bobS.emit('player:positionUpdate', { roomId: roomA.id, sceneId: 's1', subsceneId: 's1a', username: 'Bob', x: 5, y: 6 });
const ownMove = await waitFor(aliceS, 'player:positionUpdate');
check('guest moves own token', ownMove?.username === 'Bob' && ownMove.x === 5);
hostS.emit('player:positionUpdate', { roomId: roomA.id, sceneId: 's1', subsceneId: 's1a', username: 'Alice', x: 7, y: 8 });
check('host moves any token', (await waitFor(bobS, 'player:positionUpdate'))?.username === 'Alice');
bobS.emit('player:positionUpdate', { roomId: roomB.id, sceneId: 's1', subsceneId: 's1a', username: 'Bob', x: 1, y: 1 });
check('#7 position update into a room the socket is not in -> error', (await waitFor(bobS, 'error'))?.message === 'You are not in this room');

// names and leave events
bobS.emit('user:updateName', { roomId: roomA.id, newName: 'Alice' });
check('#7 guest cannot change display name', (await waitFor(bobS, 'error'))?.message === 'Only the host can change their name');
atkS.emit('user:updateName', { roomId: roomA.id, newName: 'fake' });
check('#7 name change into a room the socket is not in -> error', (await waitFor(atkS, 'error'))?.message === 'You are not in this room');
const leftSpy = waitFor(aliceS, 'user:left', 800);
atkS.emit('room:leave', { roomId: roomA.id });
check('#7 fake "user left" from outside the room is ignored', !(await leftSpy));

// dice
bobS.emit('dice:roll', { roomId: roomB.id, diceType: 'd20' });
check('#7 dice roll into another room -> error', (await waitFor(bobS, 'error'))?.message === 'You are not in this room');
atkS.emit('dice:roll', { roomId: roomA.id, diceType: 'd20' });
check('#7 dice roll from outside the room -> error', (await waitFor(atkS, 'error'))?.message === 'You are not in this room');
bobS.emit('dice:roll', { roomId: roomA.id, diceType: 'd7' });
check('die not in the room\'s set -> error', (await waitFor(bobS, 'error'))?.message === 'Invalid dice type');
bobS.emit('dice:roll', { roomId: roomA.id, diceType: 'd20' });
const roll = await waitFor(aliceS, 'dice:result');
check('guest rolls an allowed die', roll?.diceType === 'd20' && roll.result >= 1 && roll.result <= 20 && roll.username === 'Bob');
bobS.emit('dice:clear', { roomId: roomA.id });
check('guest cannot clear dice results', (await waitFor(bobS, 'error'))?.message === 'Only the host can clear dice results');

// scene list relay
const listForPlayers = hostConfig.scenes.map(s => ({ ...s, subScenes: s.subScenes.map(({ resource, ...ss }) => ss) }));
hostS.emit('scene:list', { roomId: roomA.id, scenes: listForPlayers });
const [hostList2, guestList2] = await Promise.all([waitFor(hostS, 'scene:list'), waitFor(aliceS, 'scene:list')]);
check('host gets the full scene list', hostList2?.scenes?.length === 2);
check('#6 guest gets only visible scenes in the scene list',
  JSON.stringify(guestList2?.scenes?.map(s => [s.id, s.subScenes.map(x => x.id)])) === '[["s1",["s1a"]]]', JSON.stringify(guestList2));
bobS.emit('scene:list', { roomId: roomA.id, scenes: [] });
check('guest cannot push a scene list', (await waitFor(bobS, 'error'))?.message === 'Only the host can update scene list');

// character broadcasts
const npcUpdateHost = waitFor(hostS, 'character:updated');
const npcUpdateGuest = waitFor(aliceS, 'character:updated');
await req('PUT', `/rooms/${roomA.id}/characters/${npc.id}`, { token: host.token, body: { characterData: { investigatorInfo: { name: 'Mysterious NPC', occupation: 'Cultist' }, notes: { keeperNotes: 'SECRET 2' } } } });
const [hostUpdate, guestUpdate] = await Promise.all([npcUpdateHost, npcUpdateGuest]);
check('host\'s broadcast contains keeper notes', JSON.stringify(hostUpdate).includes('SECRET 2'));
check('#6 guest\'s broadcast has no keeper notes or NPC sheet',
  guestUpdate && !JSON.stringify(guestUpdate).includes('SECRET') && !JSON.stringify(guestUpdate).includes('Cultist'));

// reveal a hidden scene: players can now fetch it with its image
hostConfig.scenes[1].isAvailable = true;
await req('PUT', `/rooms/${roomA.id}/config`, { token: host.token, body: { config: hostConfig } });
const revealed = (await req('GET', `/rooms/${roomA.id}/config`, { token: alice.data.guestToken })).data.config;
check('revealed scene reaches the guest with its image', revealed.scenes.some(s => s.id === 's2' && s.subScenes[0].resource === IMG));

[hostS, aliceS, bobS, atkS].forEach(s => s.disconnect());
await finish();
