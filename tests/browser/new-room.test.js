// ---------- a new room: players see its first scene right away ----------
// Run: node tests/browser/new-room.test.js
import { readFileSync } from 'fs';
import {
  BASE, LOG, sleep, check, crash, finish, testDb, startServer,
  stopServer, launchBrowser, newPage, click, text, waitText, clickRoomJoin
} from '../helpers/harness.js';

const db = await testDb();

async function req(method, path, { body, token } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${BASE}/api${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}
const tabs = (page, sel) => page.$$eval(`${sel} .tab-btn:not(.add-btn)`, els => els.map(e => e.textContent.trim()));
const roomRow = async (id) => (await db.query('SELECT config, updated_at FROM rooms WHERE id = $1', [id])).rows[0];
const logText = () => readFileSync(LOG, 'utf8');

await startServer();
const browser = await launchBrowser();

try {
  await req('POST', '/auth/register', { body: { username: 'keeper', email: 'keeper@test.local', password: 'secret123' } });
  const token = (await req('POST', '/auth/login', { body: { username: 'keeper', password: 'secret123' } })).data.token;
  const fresh = (await req('POST', '/rooms', { token, body: { name: 'Fresh' } })).data.room;

  // ===== 1. the room has its first scene on the server from the start =====
  const config = (await req('GET', `/rooms/${fresh.id}/config`, { token })).data.config;
  const scene = config?.scenes?.[0];
  const sub = scene?.subScenes?.[0];
  check('N1 a new room has one scene, stored', config?.scenes?.length === 1 && scene.id === 'default' && scene.name === 'Default Scene' && scene.isAvailable === true, JSON.stringify(config));
  check('N2 with one subscene, visible and current', scene?.subScenes?.length === 1 && sub.id === 'default' && sub.name === 'Main' && sub.isAvailable === true && sub.isSelected === true && sub.isMap === false && sub.resource === '' && Array.isArray(sub.playerPositions), JSON.stringify(scene));
  check('N3 the rest of the config is the usual default', JSON.stringify(config?.dices) === '[3,6,8,10,20,100]' && config?.background === '', JSON.stringify(config));

  // The page creating the room names the first scene in its language
  const firstNames = async (body) => {
    const room = (await req('POST', '/rooms', { token, body })).data.room;
    const c = (await req('GET', `/rooms/${room.id}/config`, { token })).data.config;
    return [c?.scenes?.[0]?.name, c?.scenes?.[0]?.subScenes?.[0]?.name];
  };
  const named = await firstNames({ name: 'Named', firstSceneNames: { scene: '  Склеп ', subScene: 'Вхід' } });
  check('N3b names given with the room are its first scene\'s names', JSON.stringify(named) === '["Склеп","Вхід"]', JSON.stringify(named));
  const badNames = await Promise.all([
    firstNames({ name: 'Bad1', firstSceneNames: { scene: 'x'.repeat(101), subScene: 42 } }),
    firstNames({ name: 'Bad2', firstSceneNames: { scene: '   ', subScene: ['Main'] } }),
    firstNames({ name: 'Bad3', firstSceneNames: 'Crypt' }),
    firstNames({ name: 'Bad4', firstSceneNames: null })
  ]);
  check('N3c names that are not short text fall back to the defaults', badNames.every(n => JSON.stringify(n) === '["Default Scene","Main"]'), JSON.stringify(badNames));

  // ===== 2. a player who comes in before the host has opened the room =====
  const guest = await newPage(browser, 'guest');
  await guest.type('#quick-nickname', 'Ghoul');
  await guest.type('#quick-room-key', fresh.unique_key);
  await click(guest, '#quick-join-btn');
  await guest.waitForSelector('#dice-buttons .dice-btn', { timeout: 8000 });
  await sleep(300);
  const guestScenes = await tabs(guest, '#scene-tabs');
  check('N4 the player sees the scene tab (and the Current tab)', guestScenes.length === 2 && guestScenes[1] === 'Default Scene', JSON.stringify(guestScenes));
  check('N5 and its subscene', JSON.stringify(await tabs(guest, '#subscene-tabs')) === '["Main"]', JSON.stringify(await tabs(guest, '#subscene-tabs')));
  const guestDisplay = await text(guest, '#scene-resource-display');
  check('N6 the picture area says there is no picture yet', guestDisplay.trim().length > 0 && !guestDisplay.includes('Завантаження'), guestDisplay);

  // ===== 3. the host sees the same, and opening the room writes nothing =====
  const before = await roomRow(fresh.id);
  const host = await newPage(browser, 'host');
  await click(host, '#show-auth-btn');
  await host.type('#login-username', 'keeper');
  await host.type('#login-password', 'secret123');
  await click(host, '#login-btn');
  await host.waitForSelector('#main-section:not(.hidden)');
  await waitText(host, '#rooms-list', 'Fresh');
  await clickRoomJoin(host, 'Fresh');
  await host.waitForSelector('#dice-buttons .dice-btn', { timeout: 8000 });
  await sleep(300);
  const hostScenes = await tabs(host, '#scene-tabs');
  check('N7 the host sees the same scene and subscene', hostScenes.includes('Default Scene') && (await tabs(host, '#subscene-tabs')).length === 1 && (await tabs(host, '#subscene-tabs'))[0].startsWith('Main'), JSON.stringify([hostScenes, await tabs(host, '#subscene-tabs')]));
  const after = await roomRow(fresh.id);
  check('N8 opening the room saved nothing', after.updated_at.getTime() === before.updated_at.getTime());

  // The host's first change still reaches the player, with the first scene kept
  await click(host, '#toggle-editor-btn');
  host.promptAnswers.push('Crypt');
  await click(host, '#add-scene-btn');
  check('N9 the host\'s first added scene reaches the player', await guest.waitForFunction(() =>
    [...document.querySelectorAll('#scene-tabs .tab-btn:not(.add-btn)')].map(e => e.textContent.trim()).join('|').endsWith('Default Scene|Crypt'), { timeout: 8000 }).then(() => true, () => false),
    JSON.stringify(await tabs(guest, '#scene-tabs')));
  await click(host, '#toggle-editor-btn');

  // A room made on the (Ukrainian) page: its first scene has Ukrainian names
  await click(host, '#leave-room-btn');
  await host.waitForSelector('#room-selection:not(.hidden)');
  await host.type('#new-room-name', 'Page Room');
  await click(host, '#create-room-btn');
  await waitText(host, '#rooms-list', 'Page Room');
  const pageRoom = (await req('GET', '/rooms/my-rooms', { token })).data.rooms.find(r => r.name === 'Page Room');
  const pageConfig = (await req('GET', `/rooms/${pageRoom.id}/config`, { token })).data.config;
  check('N9b a room made on the page names its first scene in Ukrainian', pageConfig?.scenes?.[0]?.name === 'Перша сцена' && pageConfig.scenes[0].subScenes?.[0]?.name === 'Основна', JSON.stringify(pageConfig?.scenes));

  // ===== 4. rooms created before: their first scene comes at the next start =====
  const make = async (name) => (await req('POST', '/rooms', { token, body: { name } })).data.room.id;
  const legacy = await make('Legacy');
  const noKey = await make('No key');
  const nullConfig = await make('Null');
  const kept = fresh.id;
  await db.query(`UPDATE rooms SET config = '{"background": "", "dices": [3, 6, 8, 10, 20, 100], "scenes": []}' WHERE id = $1`, [legacy]);
  await db.query(`UPDATE rooms SET config = '{"dices": [4, 6], "backgroundImage": ""}' WHERE id = $1`, [noKey]);
  await db.query('UPDATE rooms SET config = NULL WHERE id = $1', [nullConfig]);
  const rowsBefore = Object.fromEntries(await Promise.all([legacy, noKey, nullConfig, kept].map(async id => [id, await roomRow(id)])));

  await browser.close();
  await stopServer();
  await startServer();

  const rowsAfter = Object.fromEntries(await Promise.all([legacy, noKey, nullConfig, kept].map(async id => [id, await roomRow(id)])));
  const firstScene = JSON.stringify(rowsAfter[legacy].config.scenes);
  check('N10 a room saved with no scenes gets the first scene', rowsAfter[legacy].config.scenes?.length === 1 && rowsAfter[legacy].config.scenes[0].name === 'Default Scene' && rowsAfter[legacy].config.scenes[0].subScenes[0].isSelected === true, firstScene);
  check('N11 a config without scenes gets it, and keeps the rest', JSON.stringify(rowsAfter[noKey].config.scenes) === firstScene && JSON.stringify(rowsAfter[noKey].config.dices) === '[4,6]' && rowsAfter[noKey].config.backgroundImage === '', JSON.stringify(rowsAfter[noKey].config));
  check('N12 an empty config gets it too', JSON.stringify(rowsAfter[nullConfig].config?.scenes) === firstScene, JSON.stringify(rowsAfter[nullConfig].config));
  check('N13 a room with scenes is left as it was', JSON.stringify(rowsAfter[kept].config) === JSON.stringify(rowsBefore[kept].config) && rowsAfter[kept].config.scenes.length === 2);
  check('N14 the room with scenes does not look edited (updated_at kept)', rowsAfter[kept].updated_at.getTime() === rowsBefore[kept].updated_at.getTime());
  const gaveLines = logText().split('\n').filter(line => line.includes('first scene'));
  check('N15 the server says how many rooms got one', gaveLines.length === 1 && gaveLines[0].includes('3'), JSON.stringify(gaveLines));
  await stopServer();
  await startServer();
  check('N16 the next start changes nothing', logText().split('\n').filter(line => line.includes('first scene')).length === 1);

  // A player of an old room sees its first scene
  const legacyKey = (await db.query('SELECT unique_key FROM rooms WHERE id = $1', [legacy])).rows[0].unique_key;
  const guestJoin = await req('POST', `/rooms/key/${legacyKey}/guest`, { body: { nickname: 'Ghast' } });
  const guestConfig = (await req('GET', `/rooms/${legacy}/config`, { token: guestJoin.data.guestToken })).data.config;
  check('N17 a player of an old room gets the scene', guestConfig?.scenes?.[0]?.name === 'Default Scene' && guestConfig.scenes[0].subScenes?.[0]?.name === 'Main', JSON.stringify(guestConfig));

  // ===== 5. the host has hidden every scene: a player who comes in is told so =====
  const hidden = (await req('GET', `/rooms/${legacy}/config`, { token })).data.config;
  // (the current subscene stays visible to players in the Current tab, so none is current either)
  hidden.scenes.forEach(sc => { sc.isAvailable = false; sc.subScenes.forEach(ss => { ss.isSelected = false; }); });
  check('N18 host hides every scene, none current', (await req('PUT', `/rooms/${legacy}/config`, { token, body: { config: hidden } })).status === 200);
  const browser2 = await launchBrowser();
  try {
    const late = await newPage(browser2, 'late');
    await late.type('#quick-nickname', 'Byakhee');
    await late.type('#quick-room-key', legacyKey);
    await click(late, '#quick-join-btn');
    await late.waitForSelector('#dice-buttons .dice-btn', { timeout: 8000 });
    await sleep(300);
    const lateDisplay = await text(late, '#scene-resource-display');
    check('N19 the player sees no scene tabs and is told there is no scene, not "loading"', (await tabs(late, '#scene-tabs')).length === 0 && lateDisplay.includes('Ресурс сцени відсутній'), JSON.stringify([await tabs(late, '#scene-tabs'), lateDisplay]));
  } finally {
    await browser2.close();
  }
} catch (e) {
  crash(e);
} finally {
  await browser.close().catch(() => {});
  await stopServer();
  await db.end();
}

await finish();
