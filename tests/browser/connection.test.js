// Browser checks: reconnecting, listeners added once, an expired session, relative addresses.
// Run: node tests/browser/connection.test.js
// ---------- run ----------
import {
  PNG_PATH, sleep, check, crash, finish, startServer, stopServer, fakeJwt,
  api, launchBrowser, newPage, click, msgs, text, visible, waitText,
  waitNoText, waitMsg, clickRoomJoin, leaveRoom, clickSceneTab, wheelOnceAndReadScale
} from '../helpers/harness.js';

await startServer();
const browser = await launchBrowser();

try {
  // ===== A. Host: login, worlds, rooms filter =====
  await api('POST', '/auth/register', { username: 'host1', email: 'host1@test.local', password: 'secret123' });
  const host = await newPage(browser, 'host');
  await click(host, '#show-auth-btn');
  await host.type('#login-username', 'host1');
  await host.type('#login-password', 'secret123');
  await click(host, '#login-btn');
  await host.waitForSelector('#main-section:not(.hidden)');
  check('A1 login works on a non-3000 port (relative URLs)', await visible(host, '#room-selection'));

  host.promptAnswers.push('Arkham');
  await click(host, '#create-world-btn');
  await waitText(host, '#world-list', 'Arkham');
  host.promptAnswers.push('Dunwich');
  await click(host, '#create-world-btn');
  await waitText(host, '#world-list', 'Dunwich');

  const worldId = (name) => host.$eval('#room-world-select', (s, n) => [...s.options].find(o => o.textContent === n).value, name);
  const arkhamId = await worldId('Arkham');
  const dunwichId = await worldId('Dunwich');

  await host.select('#room-world-select', arkhamId);
  await host.type('#new-room-name', 'Room A');
  await click(host, '#create-room-btn');
  await waitText(host, '#rooms-list', 'Room A');
  await host.select('#room-world-select', 'null');
  await host.type('#new-room-name', 'Room B');
  await click(host, '#create-room-btn');
  await waitText(host, '#rooms-list', 'Room B');

  await click(host, `button[data-action="view-rooms"][data-world-id="${arkhamId}"]`);
  await sleep(200);
  let rooms = await text(host, '#rooms-list');
  check('A2 "View rooms" shows only that world\'s rooms', rooms.includes('Room A') && !rooms.includes('Room B'), rooms);
  check('A3 filter bar names the world', (await text(host, '#rooms-filter-label')) === 'Кімнати світу «Arkham»' && await visible(host, '#rooms-filter'));
  check('A4 new rooms default to the viewed world', (await host.$eval('#room-world-select', s => s.value)) === arkhamId);

  await click(host, '#rooms-filter-clear');
  await sleep(200);
  rooms = await text(host, '#rooms-list');
  check('A5 "Show all" lists every room', rooms.includes('Room A') && rooms.includes('Room B') && !(await visible(host, '#rooms-filter')));

  await click(host, 'button[data-action="view-rooms"][data-world-id="null"]');
  await sleep(200);
  rooms = await text(host, '#rooms-list');
  check('A6 "No world" shows standalone rooms', !rooms.includes('Room A') && rooms.includes('Room B') && (await text(host, '#rooms-filter-label')) === 'Кімнати без світу');

  await click(host, `button[data-action="view-rooms"][data-world-id="${dunwichId}"]`);
  await sleep(200);
  check('A7 empty world shows an empty message', (await text(host, '#rooms-list')).includes('Тут ще немає кімнат'));

  let before = host.dialogs.length;
  host.promptAnswers.push('Innsmouth');
  await click(host, `button[data-action="rename"][data-world-id="${dunwichId}"]`);
  await waitText(host, '#world-list', 'Innsmouth');
  await sleep(400);
  check('A8 rename asks exactly once', host.dialogs.length - before === 1, `${host.dialogs.length - before} dialogs`);
  check('A9 filter label follows the rename', (await text(host, '#rooms-filter-label')) === 'Кімнати світу «Innsmouth»');

  await click(host, `button[data-action="view-rooms"][data-world-id="${arkhamId}"]`);
  before = host.dialogs.length;
  await click(host, `button[data-action="delete"][data-world-id="${arkhamId}"]`);
  await waitNoText(host, '#world-list', 'Arkham');
  await waitNoText(host, '#rooms-list', 'Room A');
  await sleep(400);
  const deleteDialogs = host.dialogs.slice(before);
  check('A10 delete world asks exactly once', deleteDialogs.length === 1, JSON.stringify(deleteDialogs));
  check('A11 confirm text has the world name, not {name}', deleteDialogs[0]?.message.includes('«Arkham»') && !deleteDialogs[0]?.message.includes('{name}'), deleteDialogs[0]?.message);
  rooms = await text(host, '#rooms-list');
  check('A12 rooms of the deleted world leave the list, filter resets', !rooms.includes('Room A') && rooms.includes('Room B') && !(await visible(host, '#rooms-filter')), rooms);

  // ===== B. Host: re-entering a room =====
  await clickRoomJoin(host, 'Room B');
  await leaveRoom(host);
  await clickRoomJoin(host, 'Room B');

  await click(host, '#toggle-editor-btn');
  await sleep(200);
  check('B1 editor mode turns on after re-entering', await host.$eval('#room-view', el => el.classList.contains('editor-mode')));

  before = host.dialogs.length;
  host.promptAnswers.push('Crypt');
  await click(host, '#add-scene-btn');
  await waitText(host, '#scene-tabs', 'Crypt');
  await sleep(300);
  check('B2 "+" scene asks for a name exactly once', host.dialogs.length - before === 1, `${host.dialogs.length - before} dialogs`);

  await clickSceneTab(host, 'Crypt');
  await host.waitForSelector('#set-resource-btn');
  const [chooser] = await Promise.all([host.waitForFileChooser(), host.click('#set-resource-btn')]);
  await chooser.accept([PNG_PATH]);
  await host.waitForSelector('.resource-transform-container img');

  // Re-render the image several times; zoom must still step once per wheel notch
  for (let i = 0; i < 4; i++) { await clickSceneTab(host, 'Crypt'); await sleep(100); }
  check('B3 one wheel step = one zoom step after re-renders', (await wheelOnceAndReadScale(host)).includes('scale(1.1)'),
    await host.$eval('.resource-transform-container', el => el.style.transform));

  await click(host, '#toggle-editor-btn'); // back to view mode
  await leaveRoom(host);
  check('B4 leaving resets editor mode', !(await host.$eval('#room-view', el => el.classList.contains('editor-mode'))));
  await clickRoomJoin(host, 'Room B');
  await clickSceneTab(host, 'Crypt');
  await host.waitForSelector('.resource-transform-container img');
  check('B5 zoom still single-step after re-entering', (await wheelOnceAndReadScale(host)).includes('scale(1.1)'),
    await host.$eval('.resource-transform-container', el => el.style.transform));

  // ===== C. Reconnect after a server restart =====
  const roomKey = (await text(host, '#room-key-value')).trim();
  const guest = await newPage(browser, 'guest');
  await guest.type('#quick-nickname', 'Ghoul');
  await guest.type('#quick-room-key', roomKey);
  await click(guest, '#quick-join-btn');
  await guest.waitForSelector('#room-view:not(.hidden)');
  await guest.waitForSelector('#dice-buttons .dice-btn');
  check('C1 guest joins and is listed for the host', await waitText(host, '#participants-list', 'Ghoul'));

  await click(guest, '#dice-buttons .dice-btn');
  check('C2 guest roll reaches the host before restart', await waitText(host, '#dice-results', 'Ghoul'));
  const rollsBefore = await host.$$eval('#dice-results .roll-result', els => els.length);

  await stopServer();
  check('C3 guest is told the connection was lost', await waitMsg(guest, "Зв'язок із сервером втрачено", 8000));
  await sleep(1000);
  await startServer();

  check('C4 guest is told the connection is back', await waitMsg(guest, "Зв'язок відновлено", 20000));
  check('C5 host is told the connection is back', await waitMsg(host, "Зв'язок відновлено", 20000));
  check('C6 both are listed again after reconnect', await waitText(host, '#participants-list', 'Ghoul', 8000) && await waitText(guest, '#participants-list', 'host1', 8000));

  await click(guest, '#dice-buttons .dice-btn');
  const guestRollArrived = await host.waitForFunction(n => document.querySelectorAll('#dice-results .roll-result').length > n, { timeout: 5000 }, rollsBefore).then(() => true, () => false);
  check('C7 guest roll after restart reaches the host', guestRollArrived);
  await click(host, '#dice-buttons .dice-btn');
  check('C8 host roll after restart reaches the guest', await waitText(guest, '#dice-results', 'host1'));
  const guestErrors = (await msgs(guest)).filter(m => m.type.includes('error') && !m.text.includes("Зв'язок"));
  check('C9 no "not in room" errors on the guest', guestErrors.length === 0, JSON.stringify(guestErrors));

  await clickSceneTab(host, 'Crypt');
  await host.waitForSelector('.resource-transform-container img');
  check('C10 zoom still single-step after reconnect re-init', (await wheelOnceAndReadScale(host)).includes('scale(1.1)'));

  // ===== D. Delete the room =====
  before = host.dialogs.length;
  await click(host, '#delete-room-btn');
  await host.waitForSelector('#room-selection:not(.hidden)');
  await waitNoText(host, '#rooms-list', 'Room B');
  await sleep(500);
  check('D1 delete room asks exactly once', host.dialogs.length - before === 1, `${host.dialogs.length - before} dialogs`);
  const hostErrors = (await msgs(host)).filter(m => m.type.includes('error') && !m.text.includes("Зв'язок"));
  check('D2 no error after deleting the room', hostErrors.length === 0, JSON.stringify(hostErrors));
  check('D3 deleted room leaves the list', !(await text(host, '#rooms-list')).includes('Room B'));

  // ===== E. Expired and rejected sessions =====
  const expired = await newPage(browser, 'expired');
  await expired.evaluate(t => {
    localStorage.setItem('token', t);
    localStorage.setItem('user', JSON.stringify({ id: 1, username: 'host1' }));
  }, fakeJwt({ userId: 1, username: 'host1', exp: Math.floor(Date.now() / 1000) - 60 }));
  await expired.reload({ waitUntil: 'networkidle0' });
  check('E1 expired stored token: login form shown', await visible(expired, '#auth-section') && !(await visible(expired, '#main-section')));
  check('E2 expired stored token: user is told', await waitMsg(expired, 'Сесія завершилася'));
  check('E3 expired stored token is removed', (await expired.evaluate(() => localStorage.getItem('token'))) === null);

  const forged = await newPage(browser, 'forged');
  await forged.evaluate(t => {
    localStorage.setItem('token', t);
    localStorage.setItem('user', JSON.stringify({ id: 1, username: 'host1' }));
  }, fakeJwt({ userId: 1, username: 'host1', exp: Math.floor(Date.now() / 1000) + 3600 }));
  await forged.reload({ waitUntil: 'networkidle0' });
  await forged.waitForSelector('#auth-section:not(.hidden)', { timeout: 5000 }).catch(() => {});
  await sleep(500);
  check('E4 token the server rejects: back to the login form', await visible(forged, '#auth-section') && !(await visible(forged, '#main-section')));
  const forgedMsgs = (await msgs(forged)).filter(m => m.text.includes('Сесія завершилася'));
  check('E5 told exactly once (REST and socket both fail)', forgedMsgs.length === 1, `${forgedMsgs.length} messages`);
  check('E6 rejected token is removed', (await forged.evaluate(() => localStorage.getItem('token'))) === null);

  // Signing in again after that works
  await forged.type('#login-username', 'host1');
  await forged.type('#login-password', 'secret123');
  await click(forged, '#login-btn');
  check('E7 can sign in again afterwards', await forged.waitForSelector('#main-section:not(.hidden)', { timeout: 5000 }).then(() => true, () => false));

  // Logout from inside a room returns cleanly and a new login works
  await clickRoomJoinIfAny(forged);
  await click(forged, '#logout-btn');
  check('E8 logout shows the start screen', await visible(forged, '#quick-join-section') && !(await visible(forged, '#main-section')));
} catch (e) {
  crash(e);
} finally {
  await browser.close();
  await stopServer();
}

async function clickRoomJoinIfAny(page) {
  page.promptAnswers.push('Lab');
  await page.type('#new-room-name', 'Room C');
  await click(page, '#create-room-btn');
  await waitText(page, '#rooms-list', 'Room C');
  await clickRoomJoin(page, 'Room C');
}

await finish();
