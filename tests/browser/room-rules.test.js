// The room's rules through the real pages: the host's page saving its copy of the config does
// not turn player rolls back on, and no longer saves the config for each token move; the
// host's name field refuses a name already taken; a deleted room closes on every page in it.
// Run: node tests/browser/room-rules.test.js
import { io } from 'socket.io-client';
import {
  BASE, sleep, check, crash, finish, sql, startServer, api, launchBrowser, newPage, click, text,
  visible, waitText, waitMsg, msgs, clickRoomJoin
} from '../helpers/harness.js';

const storedConfig = async (roomId) => (await sql('SELECT config FROM rooms WHERE id = $1', [roomId]))[0].config;
const until = async (fn, ms = 5000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (await fn()) return true;
  return false;
};
const next = (socket, event, ms = 3000) => new Promise((resolve) => {
  const timer = setTimeout(() => { socket.off(event, handler); resolve(null); }, ms);
  const handler = (data) => { clearTimeout(timer); resolve(data ?? true); };
  socket.once(event, handler);
});

async function login(page, name) {
  await click(page, '#show-auth-btn');
  await page.type('#login-username', name);
  await page.type('#login-password', 'secret123');
  await click(page, '#login-btn');
  await page.waitForSelector('#main-section:not(.hidden)');
}

await startServer();
const browser = await launchBrowser();
let ghoul = null;

try {
  await api('POST', '/auth/register', { username: 'keeper', email: 'keeper@test.local', password: 'secret123' });
  const host = await newPage(browser, 'host');
  await login(host, 'keeper');
  await host.type('#new-room-name', 'Rules Room');
  await click(host, '#create-room-btn');
  await waitText(host, '#rooms-list', 'Rules Room');
  await clickRoomJoin(host, 'Rules Room');
  await host.waitForSelector('#dice-buttons .dice-btn');
  const roomKey = (await text(host, '#room-key-value')).trim();
  const room = (await sql('SELECT id, config FROM rooms WHERE unique_key = $1', [roomKey]))[0];
  host.configSaves = 0;
  host.on('request', (r) => { if (r.method() === 'PUT' && r.url().endsWith('/config')) host.configSaves++; });

  // A guest over a plain socket, as their page would
  const guest = await api('POST', `/rooms/key/${roomKey}/guest`, { nickname: 'Ghoul' });
  ghoul = io(BASE, { auth: { token: guest.guestToken }, transports: ['websocket'], forceNew: true, reconnection: false });
  await new Promise((resolve, reject) => { ghoul.once('connect', resolve); ghoul.once('connect_error', reject); });
  const state = next(ghoul, 'room:state');
  ghoul.emit('room:join', { roomKey });
  await state;
  await sleep(500);

  // ---- 1. players' rolls stay off ----
  await host.waitForSelector('#toggle-dice-permission-btn', { visible: true });
  await click(host, '#toggle-dice-permission-btn');
  check('B1 the host turns player rolls off', await until(async () => (await storedConfig(room.id)).allowClientDiceRolls === false));

  const savesBefore = host.configSaves;
  const scene = room.config.scenes[0];
  ghoul.emit('player:positionUpdate', { roomId: room.id, sceneId: scene.id, subsceneId: scene.subScenes[0].id, username: 'Ghoul', x: 10, y: 20 });
  await sleep(1000);
  check('B2 a guest moves their token: the host\'s page saves nothing', host.configSaves === savesBefore, `${host.configSaves - savesBefore} saves`);
  check('B3 ... and rolls are still off', (await storedConfig(room.id)).allowClientDiceRolls === false);

  host.promptAnswers.push('Crypt');
  await click(host, '#add-scene-btn');
  check('B4 the host\'s page saves a new scene', await until(async () => (await storedConfig(room.id)).scenes.some((s) => s.name === 'Crypt')));
  check('B5 ... and rolls are still off', (await storedConfig(room.id)).allowClientDiceRolls === false, String((await storedConfig(room.id)).allowClientDiceRolls));
  const refused = next(ghoul, 'error');
  ghoul.emit('dice:roll', { roomId: room.id, diceType: 'd20' });
  check('B6 the guest cannot roll', (await refused)?.message === 'Only the host can roll dice');
  check('B7 the host\'s button still offers to allow them', (await text(host, '#toggle-dice-permission-btn')).trim() === 'Дозволити кидки гравцям');

  // ---- 2. the host's name ----
  await host.$eval('#display-name-input', (el) => { el.value = ''; });
  await host.type('#display-name-input', 'Ghoul');
  await click(host, '#update-name-btn');
  check('B8 the host cannot take the guest\'s name', await waitMsg(host, 'Це імʼя вже зайняте в кімнаті'), JSON.stringify(await msgs(host)));
  const renamed = next(ghoul, 'user:nameChanged');
  await host.$eval('#display-name-input', (el) => { el.value = ''; });
  await host.type('#display-name-input', 'Carter');
  await click(host, '#update-name-btn');
  check('B9 ... and takes a free one', (await renamed)?.newName === 'Carter' && await waitMsg(host, 'keeper змінив імʼя на Carter'));
  ghoul.close();

  // ---- 3. the room is deleted while others are in it ----
  const player = await newPage(browser, 'player');
  await player.type('#quick-nickname', 'Shoggoth');
  await player.type('#quick-room-key', roomKey);
  await click(player, '#quick-join-btn');
  await player.waitForSelector('#dice-buttons .dice-btn');
  // The host has the room open in a second window too
  const second = await newPage(browser, 'second');
  await login(second, 'keeper');
  await waitText(second, '#rooms-list', 'Rules Room');
  await clickRoomJoin(second, 'Rules Room');
  await second.waitForSelector('#dice-buttons .dice-btn');

  await click(host, '#delete-room-btn');
  check('B10 the host is told the room is deleted, and is back at the room list',
    await waitMsg(host, 'Кімнату успішно видалено') && await visible(host, '#room-selection') && !(await visible(host, '#room-view')));
  check('B11 the guest\'s page closes the room and says why', await waitMsg(player, 'Хранитель видалив цю кімнату') &&
    await until(() => visible(player, '#quick-join-section')) && !(await visible(player, '#room-view')), JSON.stringify(await msgs(player)));
  check('B12 the host\'s other window goes back to the room list, without the room',
    await waitMsg(second, 'Хранитель видалив цю кімнату') && await visible(second, '#room-selection') &&
    await until(async () => !(await text(second, '#rooms-list')).includes('Rules Room')), JSON.stringify(await msgs(second)));
  check('B13 the window that deleted it is not told it was deleted by someone',
    !(await msgs(host)).some((m) => m.text.includes('Хранитель видалив')), JSON.stringify(await msgs(host)));
  await sleep(500);
  check('B14 no error toasts on the guest\'s page', !(await msgs(player)).some((m) => m.type.includes('error') && !m.text.includes('Хранитель видалив')), JSON.stringify(await msgs(player)));
} catch (e) {
  crash(e);
} finally {
  ghoul?.close();
  await browser.close();
  await finish();
}
