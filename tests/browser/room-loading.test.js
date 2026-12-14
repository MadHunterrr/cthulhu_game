// ---------- the room view before its state arrives ----------
// Run: node tests/browser/room-loading.test.js

// Like newPage, plus: room:state can be held back (window.__holdState) and released later
import {
  BASE, check, crash, pageErrors, consoleErrors, finish, startServer, stopServer,
  api, launchBrowser, click, msgs, text, waitText, leaveRoom
} from '../helpers/harness.js';

async function newHoldPage(browser, label) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport({ width: 1400, height: 1100 });
  page.label = label;
  page.dialogs = [];
  page.promptAnswers = [];
  page.on('dialog', async d => {
    page.dialogs.push({ type: d.type(), message: d.message() });
    if (d.type() === 'prompt') await d.accept(page.promptAnswers.shift() ?? '');
    else await d.accept();
  });
  page.on('pageerror', e => pageErrors.push(`${label}: ${e.message}`));
  page.on('console', m => { if (m.type() === 'error') consoleErrors.push(`${label}: ${m.text()}`); });
  await page.evaluateOnNewDocument(() => {
    window.__msgs = [];
    new MutationObserver(records => records.forEach(r => r.addedNodes.forEach(n => {
      if (n.classList?.contains('message') && n.parentElement?.id === 'message-container') {
        window.__msgs.push({ type: n.className, text: n.textContent });
      }
    }))).observe(document, { childList: true, subtree: true });

    window.__holdState = false;
    window.__held = [];
    window.__states = 0;
    window.__sockets = [];
    let realIo;
    Object.defineProperty(window, 'io', {
      configurable: true,
      get() { return realIo; },
      set(io) {
        const wrapped = function (...args) {
          const socket = io(...args);
          window.__sockets.push(socket);
          const on = socket.on.bind(socket);
          socket.on = (event, handler) => on(event, event !== 'room:state' ? handler : (...data) => {
            const run = () => { window.__states++; handler(...data); };
            if (window.__holdState) window.__held.push(run); else run();
          });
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

const hold = (page) => page.evaluate(() => { window.__holdState = true; });
const release = (page) => page.evaluate(() => { window.__holdState = false; window.__held.splice(0).forEach(run => run()); });
const heldCount = (page) => page.evaluate(() => window.__held.length);
const sceneTabNames = (page) => page.$$eval('#scene-tabs .tab-btn:not(.add-btn)', els => els.map(e => e.textContent.trim()));
const subTabCount = (page) => page.$$eval('#subscene-tabs .tab-btn:not(.add-btn)', els => els.length);
const diceCount = (page) => page.$$eval('#dice-buttons .dice-btn', els => els.length);
const charactersShown = (page) => page.$eval('#characters-area', el => !el.classList.contains('hidden'));
const scenesShown = (page) => page.$eval('.scene-area', el => !el.classList.contains('hidden'));
const html = (page, sel) => page.$eval(sel, el => el.innerHTML);

// Joins from the room list and waits for the room view only (not for its state)
async function joinFromList(page, roomName) {
  await page.evaluate(name => {
    const item = [...document.querySelectorAll('#rooms-list .room-item')].find(el => el.textContent.includes(name));
    item.querySelector('.join-room-btn').click();
  }, roomName);
  await page.waitForSelector('#room-view:not(.hidden)');
}

await startServer();
const browser = await launchBrowser();

try {
  await api('POST', '/auth/register', { username: 'keeper', email: 'keeper@test.local', password: 'secret123' });
  const host = await newHoldPage(browser, 'host');
  await click(host, '#show-auth-btn');
  await host.type('#login-username', 'keeper');
  await host.type('#login-password', 'secret123');
  await click(host, '#login-btn');
  await host.waitForSelector('#main-section:not(.hidden)');
  for (const name of ['Room A', 'Room B']) {
    await host.type('#new-room-name', name);
    await click(host, '#create-room-btn');
    await waitText(host, '#rooms-list', name);
  }

  // ===== 1. first room of the page, state held back =====
  await hold(host);
  await joinFromList(host, 'Room A');
  await host.waitForFunction(() => window.__held.length > 0, { timeout: 5000 });
  check('L1 no made-up scene tabs before the state', (await sceneTabNames(host)).length === 0 && (await subTabCount(host)) === 0, JSON.stringify(await sceneTabNames(host)));
  check('L2 the scene area says the room is loading', (await text(host, '#scene-resource-display')).includes('Завантаження кімнати'), await text(host, '#scene-resource-display'));
  await click(host, '#characters-tab');
  check('L3 Player Cards tab opens before the state', await charactersShown(host) && !(await scenesShown(host)));
  check('L4 its list says the room is loading', (await text(host, '#character-list')).includes('Завантаження кімнати'));
  await click(host, '#scenes-tab');
  check('L5 Scenes tab switches back before the state', await scenesShown(host) && !(await charactersShown(host)));
  await release(host);
  check('L6 with the state, the room appears', await host.waitForFunction(() => document.querySelectorAll('#scene-tabs .tab-btn:not(.add-btn)').length > 0 && document.querySelectorAll('#dice-buttons .dice-btn').length > 0, { timeout: 5000 }).then(() => true, () => false));

  // Fill room A: a scene, a guest with a character, a roll
  await click(host, '#toggle-editor-btn');
  host.promptAnswers.push('Crypt');
  await click(host, '#add-scene-btn');
  await waitText(host, '#scene-tabs', 'Crypt');
  await click(host, '#toggle-editor-btn');
  const keyA = (await text(host, '#room-key-value')).trim();
  const guest = await newHoldPage(browser, 'guest');
  await guest.type('#quick-nickname', 'Ghoul');
  await guest.type('#quick-room-key', keyA);
  await click(guest, '#quick-join-btn');
  await guest.waitForSelector('#dice-buttons .dice-btn');
  await waitText(host, '#participants-list', 'Ghoul');
  await click(host, '#dice-buttons .dice-btn');
  await waitText(host, '#dice-results', 'host1');
  await click(host, '#characters-tab');
  await host.waitForFunction(() => document.querySelector('#character-list')?.textContent.includes('Ghoul'), { timeout: 5000 });
  await host.evaluate(() => [...document.querySelectorAll('.character-list-item')].find(el => el.textContent.includes('Ghoul')).click());
  await host.waitForFunction(() => document.querySelector('#character-sheet-container .char-name-input')?.value === 'Ghoul', { timeout: 5000 });

  // ===== 2. into another room: nothing of room A while B loads =====
  await leaveRoom(host);
  await hold(host);
  await joinFromList(host, 'Room B');
  await host.waitForFunction(() => window.__held.length > 0, { timeout: 5000 });
  check('L7 room opens on its scenes', await scenesShown(host) && !(await charactersShown(host)));
  check('L8 no scene tabs of room A', !(await sceneTabNames(host)).some(n => n.includes('Crypt')) && (await sceneTabNames(host)).length === 0, JSON.stringify(await sceneTabNames(host)));
  check('L9 no dice of room A to roll into room B', (await diceCount(host)) === 0);
  check('L10 no participants of room A', !(await text(host, '#participants-list')).includes('Ghoul'));
  check('L11 no rolls of room A', (await text(host, '#dice-results')).trim() === '');
  await click(host, '#characters-tab');
  check('L12 no characters or sheet of room A', !(await text(host, '#character-list')).includes('Ghoul') && !(await host.$('#character-sheet-container .char-name-input')));
  check('L13 room name shown already', (await text(host, '#room-name')).includes('Room B'));
  await click(host, '#scenes-tab');
  await release(host);
  check('L14 room B appears with its state', await host.waitForFunction(() => document.querySelectorAll('#dice-buttons .dice-btn').length > 0 && document.querySelectorAll('#scene-tabs .tab-btn:not(.add-btn)').length > 0, { timeout: 5000 }).then(() => true, () => false));
  check('L15 and still nothing of room A', !(await sceneTabNames(host)).some(n => n.includes('Crypt')) && !(await text(host, '#participants-list')).includes('Ghoul'));

  // ===== 3. a guest joining, state held back =====
  const keyB = (await text(host, '#room-key-value')).trim();
  const guest2 = await newHoldPage(browser, 'guest2');
  await hold(guest2);
  await guest2.type('#quick-nickname', 'Ghast');
  await guest2.type('#quick-room-key', keyB);
  await click(guest2, '#quick-join-btn');
  await guest2.waitForSelector('#room-view:not(.hidden)');
  await guest2.waitForFunction(() => window.__held.length > 0, { timeout: 5000 });
  await click(guest2, '#characters-tab');
  check('L16 guest: Player Cards tab opens before the state', await charactersShown(guest2) && (await text(guest2, '#character-list')).includes('Завантаження кімнати'));
  await click(guest2, '#scenes-tab');
  check('L17 guest: Scenes tab switches back', await scenesShown(guest2));
  await release(guest2);
  await click(guest2, '#characters-tab');
  check('L18 guest: own sheet opens once loaded', await guest2.waitForFunction(() => document.querySelector('.char-name-input')?.value === 'Ghast', { timeout: 8000 }).then(() => true, () => false));

  // ===== 4. a reconnect brings room:state again: the room view is not wiped =====
  await click(host, '#dice-buttons .dice-btn');
  await waitText(host, '#dice-results', 'host1');
  const rollsBefore = await host.$$eval('#dice-results .roll-result', els => els.length);
  const statesBefore = await host.evaluate(() => window.__states);
  await host.evaluate(() => window.__sockets.at(-1).io.engine.close());
  check('L19 reconnect brings a new room state', await host.waitForFunction(n => window.__states > n, { timeout: 10000 }, statesBefore).then(() => true, () => false));
  check('L20 rolls kept after the reconnect', (await host.$$eval('#dice-results .roll-result', els => els.length)) === rollsBefore && rollsBefore > 0);
  check('L21 participants back after the reconnect', await waitText(host, '#participants-list', 'Ghast'));

  // ===== 5. leaving and coming back to the same room =====
  await leaveRoom(host);
  await hold(host);
  await joinFromList(host, 'Room A');
  await host.waitForFunction(() => window.__held.length > 0, { timeout: 5000 });
  check('L22 back in room A: loading, nothing stale', (await sceneTabNames(host)).length === 0 && (await diceCount(host)) === 0 && (await text(host, '#dice-results')).trim() === '');
  await release(host);
  check('L23 room A comes back with its scene', await waitText(host, '#scene-tabs', 'Crypt'));

  const errs = [...await msgs(host), ...await msgs(guest), ...await msgs(guest2)].filter(m => m.type.includes('error') && !m.text.includes("Зв'язок"));
  check('L24 no error toasts', errs.length === 0, JSON.stringify(errs));
} catch (e) {
  crash(e);
} finally {
  await browser.close();
  await stopServer();
}

await finish();
