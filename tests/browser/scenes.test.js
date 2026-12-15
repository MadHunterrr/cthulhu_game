import { writeFileSync } from 'fs';
import {
  BASE, TMP, PNG_PATH, sleep, check, crash, pageErrors, consoleErrors,
  finish, startServer, stopServer, png, api, launchBrowser, click, msgs,
  text, waitText, clickRoomJoin, clickSceneTab, wheelOnceAndReadScale, answerAppDialogs
} from '../helpers/harness.js';

// ---------- live scene updates for players ----------
// Run: node tests/browser/scenes.test.js

const PNG2_PATH = `${TMP}/map2.png`;
writeFileSync(PNG2_PATH, png(200, 200));

// Like newPage, plus a log of every socket event the page receives and of config fetches
async function newTrackedPage(browser, label) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport({ width: 1400, height: 1300 });
  page.label = label;
  page.dialogs = [];
  page.promptAnswers = [];
  page.configGets = 0;
  page.on('dialog', async d => {
    page.dialogs.push({ type: d.type(), message: d.message() });
    if (d.type() === 'prompt') await d.accept(page.promptAnswers.shift() ?? '');
    else await d.accept();
  });
  page.on('pageerror', e => pageErrors.push(`${label}: ${e.message}`));
  page.on('console', m => { if (m.type() === 'error') consoleErrors.push(`${label}: ${m.text()}`); });
  page.on('request', r => { if (r.method() === 'GET' && /\/rooms\/\d+\/config$/.test(r.url())) page.configGets++; });
  await answerAppDialogs(page);
  await page.evaluateOnNewDocument(() => {
    window.__msgs = [];
    new MutationObserver(records => records.forEach(r => r.addedNodes.forEach(n => {
      if (n.classList?.contains('message') && n.parentElement?.id === 'message-container') {
        window.__msgs.push({ type: n.className, text: n.textContent });
      }
    }))).observe(document, { childList: true, subtree: true });

    window.__events = [];
    let realIo;
    Object.defineProperty(window, 'io', {
      configurable: true,
      get() { return realIo; },
      set(io) {
        const wrapped = function (...args) {
          const socket = io(...args);
          (window.__sockets ||= []).push(socket);
          socket.onAny((event, data) => window.__events.push({ event, data }));
          return socket;
        };
        Object.assign(wrapped, io);
        realIo = wrapped;
      }
    });
  });
  await page.goto(BASE, { waitUntil: 'networkidle0' });
  return page;
}

const tabNames = (page, container) => page.$$eval(`${container} .tab-btn:not(.add-btn) .tab-name`, els => els.map(e => e.textContent));
const activeTab = (page, container) => page.$eval(`${container} .tab-btn.active .tab-name`, el => el.textContent).catch(() => null);
const diceValues = (page) => page.$$eval('#dice-buttons .dice-btn', els => els.map(e => Number(e.dataset.diceValue)).sort((a, b) => a - b));
const events = (page, name) => page.evaluate(n => window.__events.filter(e => e.event === n), name);
// The predicate runs here, not in the page: the page's content policy forbids turning text into code
const waitTabs = async (page, container, predicate, timeout = 5000) => {
  for (const end = Date.now() + timeout; Date.now() < end; await sleep(100)) {
    if (predicate(await tabNames(page, container))) return true;
  }
  return false;
};

async function clickInTab(page, container, name, sel = '.tab-name') {
  await page.evaluate((c, n, s) => {
    const tab = [...document.querySelectorAll(`${c} .tab-btn`)].find(t => t.querySelector('.tab-name')?.textContent === n);
    tab.querySelector(s).click();
  }, container, name, sel);
}

// Marks the picture element, to tell whether it was redrawn
const markPicture = (page) => page.$eval('.resource-transform-container', el => { el.dataset.mark = 'kept'; });
const pictureKept = (page) => page.$eval('.resource-transform-container', el => el.dataset.mark === 'kept').catch(() => false);
const transform = (page) => page.$eval('.resource-transform-container', el => el.style.transform).catch(() => null);
const imgWidth = (page) => page.$eval('#scene-resource-display img', el => el.naturalWidth).catch(() => 0);

const whatIsAt = (page, sel) => page.$eval(sel, (el, sel) => {
  const r = el.getBoundingClientRect();
  const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
  return `${sel} at ${Math.round(r.x)},${Math.round(r.y)} ${Math.round(r.width)}x${Math.round(r.height)} -> ${hit?.tagName}#${hit?.id}.${hit?.className}`;
}, sel);

async function upload(page, buttonSel, file) {
  await page.waitForSelector(buttonSel);
  console.log('DEBUG', await whatIsAt(page, buttonSel));
  const [chooser] = await Promise.all([page.waitForFileChooser(), page.click(buttonSel)]);
  await chooser.accept([file]);
}

await startServer();
const browser = await launchBrowser();

try {
  // ----- setup: host room + guest -----
  await api('POST', '/auth/register', { username: 'keeper', email: 'keeper@test.local', password: 'secret123' });
  const host = await newTrackedPage(browser, 'host');
  await click(host, '#show-auth-btn');
  await host.type('#login-username', 'keeper');
  await host.type('#login-password', 'secret123');
  await click(host, '#login-btn');
  await host.waitForSelector('#main-section:not(.hidden)');
  await host.type('#new-room-name', 'Scene Room');
  await click(host, '#create-room-btn');
  await waitText(host, '#rooms-list', 'Scene Room');
  await clickRoomJoin(host, 'Scene Room');
  const roomKey = (await text(host, '#room-key-value')).trim();

  const guest = await newTrackedPage(browser, 'guest');
  await guest.type('#quick-nickname', 'Ghoul');
  await guest.type('#quick-room-key', roomKey);
  await click(guest, '#quick-join-btn');
  await guest.waitForSelector('#room-view:not(.hidden)');
  await guest.waitForSelector('#dice-buttons .dice-btn');
  await waitText(host, '#participants-list', 'Ghoul');
  // A new room has its first scene on the server: the guest sees it before the host saves anything
  await sleep(500);
  const newRoomTabs = await tabNames(guest, '#scene-tabs');
  check('S0 guest of a new room sees its first scene', newRoomTabs.length === 2 && newRoomTabs[1] === 'Перша сцена', JSON.stringify(newRoomTabs));

  await click(host, '#toggle-editor-btn');
  await sleep(200);

  // ===== 1. add, rename scenes and subscenes =====
  let gets = guest.configGets;
  host.promptAnswers.push('Crypt');
  await click(host, '#add-scene-btn');
  check('S1 added scene appears for the guest live', await waitTabs(guest, '#scene-tabs', names => names.includes('Crypt')));
  const firstScenes = await tabNames(guest, '#scene-tabs');
  const currentTabName = firstScenes[0];
  check('S1b with the default scene and the Current tab', firstScenes.length === 3 && firstScenes[1] === 'Перша сцена' && firstScenes[2] === 'Crypt', JSON.stringify(firstScenes));

  host.promptAnswers.push('Tomb');
  await clickInTab(host, '#scene-tabs', 'Crypt', '.edit-btn');
  check('S2 renamed scene is renamed for the guest', await waitTabs(guest, '#scene-tabs', names => names.includes('Tomb') && !names.includes('Crypt')));

  host.promptAnswers.push('Hall');
  await click(host, '#add-subscene-btn');
  await waitTabs(host, '#subscene-tabs', names => names.includes('Hall'));
  await clickSceneTab(guest, 'Tomb');
  check('S3 added subscene appears for the guest', await waitTabs(guest, '#subscene-tabs', names => names.join() === 'Основна,Hall'));

  host.promptAnswers.push('Chamber');
  await clickInTab(host, '#subscene-tabs', 'Hall', '.edit-btn');
  check('S4 renamed subscene is renamed for the guest', await waitTabs(guest, '#subscene-tabs', names => names.join() === 'Основна,Chamber'));
  check('S5 no config fetch for names (no images involved)', guest.configGets === gets, `${guest.configGets - gets} fetches`);

  // ===== 2. images =====
  await clickInTab(guest, '#subscene-tabs', 'Chamber');
  await sleep(200);
  await clickInTab(host, '#subscene-tabs', 'Chamber');
  gets = guest.configGets;
  await upload(host, '#set-resource-btn', PNG_PATH);
  check('S6 uploaded image shows for the guest without rejoining',
    await guest.waitForFunction(() => document.querySelector('#scene-resource-display img')?.naturalWidth === 400, { timeout: 8000 }).then(() => true, () => false));
  check('S7 the image address came with the update (no config fetch)', guest.configGets === gets, `${guest.configGets - gets} fetches`);
  check('S7b guest loads the uploaded file', /^\/uploads\/rooms\/\d+\/[0-9a-f]{32}\.png$/.test(await guest.$eval('#scene-resource-display img', el => el.getAttribute('src'))));
  await host.waitForSelector('.resource-transform-container img');

  // Zoom in, then change things that don't touch the picture
  console.log('DEBUG', await whatIsAt(guest, '#scene-resource-display'));
  check('S8 guest zooms in', (await wheelOnceAndReadScale(guest)).includes('scale(1.1)'));
  await markPicture(guest);
  gets = guest.configGets;
  host.promptAnswers.push('Vault');
  await clickInTab(host, '#scene-tabs', 'Tomb', '.edit-btn');
  check('S9 rename of the viewed scene reaches the guest', await waitTabs(guest, '#scene-tabs', names => names.includes('Vault')));
  check('S10 guest stays on the renamed scene', (await activeTab(guest, '#scene-tabs')) === 'Vault' && (await activeTab(guest, '#subscene-tabs')) === 'Chamber');

  host.promptAnswers.push('12');
  await click(host, '#dice-buttons .add-dice-btn');
  check('S11 added die reaches the guest', await guest.waitForFunction(() => [...document.querySelectorAll('#dice-buttons .dice-btn')].some(b => b.dataset.diceValue === '12'), { timeout: 5000 }).then(() => true, () => false));
  await sleep(300);
  check('S12 picture not redrawn by rename and dice (zoom kept)', await pictureKept(guest) && (await transform(guest))?.includes('scale(1.1)'), await transform(guest));
  check('S13 no config fetch for rename and dice', guest.configGets === gets, `${guest.configGets - gets} fetches`);

  // Change the image: the guest gets the new one
  await upload(host, '#change-resource-btn', PNG2_PATH);
  check('S14 changed image reaches the guest',
    await guest.waitForFunction(() => document.querySelector('#scene-resource-display img')?.naturalWidth === 200, { timeout: 8000 }).then(() => true, () => false));

  // Remove the image
  gets = guest.configGets;
  await host.waitForSelector('#remove-resource-btn');
  await click(host, '#remove-resource-btn');
  check('S15 removed image disappears for the guest',
    await guest.waitForFunction(() => !document.querySelector('#scene-resource-display img'), { timeout: 5000 }).then(() => true, () => false));
  check('S16 no config fetch for a removed image', guest.configGets === gets, `${guest.configGets - gets} fetches`);

  // ===== 3. dice: edit and remove =====
  await host.evaluate(() => {
    const btn = [...document.querySelectorAll('#dice-buttons .dice-btn')].find(b => b.dataset.diceValue === '3');
    btn.querySelector('.remove-dice').click();
  });
  check('S17 removed die disappears for the guest', await guest.waitForFunction(() => ![...document.querySelectorAll('#dice-buttons .dice-btn')].some(b => b.dataset.diceValue === '3'), { timeout: 5000 }).then(() => true, () => false));
  host.promptAnswers.push('30');
  await host.evaluate(() => {
    const btn = [...document.querySelectorAll('#dice-buttons .dice-btn')].find(b => b.dataset.diceValue === '12');
    btn.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
  });
  check('S18 edited die changes for the guest', await guest.waitForFunction(() => {
    const values = [...document.querySelectorAll('#dice-buttons .dice-btn')].map(b => b.dataset.diceValue);
    return values.includes('30') && !values.includes('12');
  }, { timeout: 5000 }).then(() => true, () => false));
  check('S19 guest dice match the host', JSON.stringify(await diceValues(guest)) === JSON.stringify(await diceValues(host)), `${await diceValues(guest)} vs ${await diceValues(host)}`);

  // ===== 4. delete what the guest is looking at =====
  await clickInTab(host, '#scene-tabs', 'Vault');
  await clickInTab(host, '#subscene-tabs', 'Chamber');
  await sleep(200);
  await clickInTab(host, '#subscene-tabs', 'Chamber', '.close-btn');
  check('S20 deleted subscene disappears for the guest', await waitTabs(guest, '#subscene-tabs', names => !names.includes('Chamber')));
  check('S21 guest is moved off the deleted subscene', (await activeTab(guest, '#subscene-tabs')) !== 'Chamber' && (await activeTab(guest, '#scene-tabs')) !== null,
    `${await activeTab(guest, '#scene-tabs')} / ${await activeTab(guest, '#subscene-tabs')}`);

  await clickSceneTab(guest, 'Vault');
  await sleep(200);
  await clickInTab(host, '#scene-tabs', 'Vault', '.close-btn');
  check('S22 deleted scene disappears for the guest', await waitTabs(guest, '#scene-tabs', names => !names.includes('Vault')));
  check('S23 guest is moved to the Current tab', (await activeTab(guest, '#scene-tabs')) === currentTabName, await activeTab(guest, '#scene-tabs'));

  // ===== 5. hidden scenes: nothing leaks, revealing brings the image =====
  host.promptAnswers.push('Secret');
  await click(host, '#add-scene-btn');
  await waitTabs(guest, '#scene-tabs', names => names.includes('Secret'));
  await click(host, '#toggle-editor-btn'); // view mode: availability checkboxes
  await sleep(200);
  await clickInTab(host, '#scene-tabs', 'Secret', '.availability-checkbox');
  check('S24 hidden scene disappears for the guest', await waitTabs(guest, '#scene-tabs', names => !names.includes('Secret')));

  const updatesBefore = (await events(guest, 'room:scenesUpdate')).length;
  gets = guest.configGets;
  await click(host, '#toggle-editor-btn');
  await sleep(200);
  await clickInTab(host, '#scene-tabs', 'Secret');
  await upload(host, '#set-resource-btn', PNG_PATH);
  await host.waitForSelector('.resource-transform-container img');
  await sleep(500);
  check('S25 image added to a hidden scene sends the guest nothing (not even its address)', (await events(guest, 'room:scenesUpdate')).length === updatesBefore && guest.configGets === gets,
    `${(await events(guest, 'room:scenesUpdate')).length - updatesBefore} updates, ${guest.configGets - gets} fetches`);

  await click(host, '#toggle-editor-btn');
  await sleep(200);
  await clickInTab(host, '#scene-tabs', 'Secret', '.availability-checkbox');
  check('S26 revealed scene appears for the guest', await waitTabs(guest, '#scene-tabs', names => names.includes('Secret')));
  await clickSceneTab(guest, 'Secret');
  check('S27 revealed scene brings its image',
    await guest.waitForFunction(() => document.querySelector('#scene-resource-display img')?.naturalWidth === 400, { timeout: 8000 }).then(() => true, () => false));

  // ===== 6. map flag and current subscene =====
  await markPicture(guest);
  await clickInTab(host, '#subscene-tabs', 'Основна', 'input[title="Мапа зі значками гравців"]');
  check('S28 map flag reaches the guest (picture redrawn with tokens)',
    await guest.waitForFunction(() => !document.querySelector('.resource-transform-container')?.dataset.mark, { timeout: 5000 }).then(() => true, () => false));
  const lastUpdate = (await events(guest, 'room:scenesUpdate')).at(-1)?.data;
  check('S29 the update says isMap', lastUpdate?.scenes.find(s => s.name === 'Secret')?.subScenes[0].isMap === true, JSON.stringify(lastUpdate));
  check('S30 updates carry image addresses, not image data', !JSON.stringify(await events(guest, 'room:scenesUpdate')).includes('data:image'));
  check('S31 the host gets no player updates', (await events(host, 'room:scenesUpdate')).length === 0);

  await clickInTab(guest, '#scene-tabs', currentTabName);
  await sleep(200);
  await clickInTab(host, '#subscene-tabs', 'Основна', '.select-btn');
  check('S32 current subscene follows the host',
    await guest.waitForFunction(() => document.querySelector('#scene-resource-display img')?.naturalWidth === 400, { timeout: 5000 }).then(() => true, () => false));

  // Hide the scene of the current subscene: the Current tab still shows it
  await clickInTab(host, '#scene-tabs', 'Secret', '.availability-checkbox');
  check('S33 hidden scene tab goes away', await waitTabs(guest, '#scene-tabs', names => !names.includes('Secret')));
  await sleep(300);
  check('S34 the Current tab still shows the current subscene', (await imgWidth(guest)) === 400 && (await activeTab(guest, '#scene-tabs')) === currentTabName);

  // ===== 7. a guest who joins later sees the latest state =====
  const late = await newTrackedPage(browser, 'late');
  await late.type('#quick-nickname', 'Shoggoth');
  await late.type('#quick-room-key', roomKey);
  await click(late, '#quick-join-btn');
  await late.waitForSelector('#room-view:not(.hidden)');
  await late.waitForSelector('#dice-buttons .dice-btn');
  await sleep(300);
  check('S35 late guest sees the same scenes and dice', JSON.stringify(await tabNames(late, '#scene-tabs')) === JSON.stringify(await tabNames(guest, '#scene-tabs')) &&
    JSON.stringify(await diceValues(late)) === JSON.stringify(await diceValues(guest)),
    `${await tabNames(late, '#scene-tabs')} | ${await tabNames(guest, '#scene-tabs')}`);

  // ===== 8. the save response is small =====
  const login = await api('POST', '/auth/login', { username: 'keeper', password: 'secret123' });
  const rooms = await fetch(`${BASE}/api/rooms/my-rooms`, { headers: { Authorization: `Bearer ${login.token}` } }).then(r => r.json());
  const room = (rooms.rooms || rooms).find(r => r.name === 'Scene Room');
  const config = (await fetch(`${BASE}/api/rooms/${room.id}/config`, { headers: { Authorization: `Bearer ${login.token}` } }).then(r => r.json())).config;
  const res = await fetch(`${BASE}/api/rooms/${room.id}/config`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${login.token}` }, body: JSON.stringify({ config })
  });
  const body = await res.json();
  check('S36 save answers with updatedAt, not the whole room', res.status === 200 && body.updatedAt && !body.room, JSON.stringify(body).slice(0, 200));

  // ===== 9. updates arriving out of order: the older one is ignored =====
  const feed = (page, data) => page.evaluate(d => {
    const socket = window.__sockets.at(-1);
    socket.listeners('room:scenesUpdate').forEach(listener => listener(d));
  }, data);
  const latest = (await events(guest, 'room:scenesUpdate')).at(-1).data;
  const renamed = (name, at) => ({ ...latest, updatedAt: at, scenes: latest.scenes.map((sc, i) => (i === 0 ? { ...sc, name } : sc)) });
  const older = new Date(Date.parse(latest.updatedAt) - 60000).toISOString();
  const newer = new Date(Date.parse(latest.updatedAt) + 60000).toISOString();
  await feed(guest, renamed('Stale name', older));
  await sleep(200);
  check('S39 an older update is ignored', !(await tabNames(guest, '#scene-tabs')).includes('Stale name'), JSON.stringify(await tabNames(guest, '#scene-tabs')));
  await feed(guest, renamed('Fresh name', newer));
  check('S40 a newer update applies', await waitTabs(guest, '#scene-tabs', names => names.includes('Fresh name')));

  const errorsShown = [...await msgs(host), ...await msgs(guest)].filter(m => m.type.includes('error'));
  check('S37 no error toasts', errorsShown.length === 0, JSON.stringify(errorsShown));
  check('S38 no failed-to-save alerts', !host.dialogs.some(d => d.type === 'alert' && /Failed|Не вдалося/.test(d.message)), JSON.stringify(host.dialogs.filter(d => d.type === 'alert')));
} catch (e) {
  crash(e);
} finally {
  await browser.close();
  await stopServer();
}

await finish();
