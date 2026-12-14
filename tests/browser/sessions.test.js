// Sessions and names through the real pages: the name the host took in a room after a reload,
// a new room key (guests out, back to their characters with the new key from the same browser),
// a guest's character moved to another device, the page's content policy, a new password and
// a deleted account.
// Run: node tests/browser/sessions.test.js
import {
  BASE, sleep, check, crash, finish, sql, startServer, api, launchBrowser, newPage, click, text,
  visible, waitText, waitMsg, clickRoomJoin, consoleErrors
} from '../helpers/harness.js';

const until = async (fn, ms = 5000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (await fn()) return true;
  return false;
};

async function login(page, name, password = 'secret123') {
  await click(page, '#show-auth-btn');
  await page.type('#login-username', name);
  await page.type('#login-password', password);
  await click(page, '#login-btn');
  await page.waitForSelector('#main-section:not(.hidden)');
}

async function retype(page, selector, value) {
  await page.$eval(selector, (el) => { el.value = ''; });
  await page.type(selector, value);
}

async function quickJoin(page, nickname, roomKey) {
  await retype(page, '#quick-nickname', nickname);
  await retype(page, '#quick-room-key', roomKey);
  await click(page, '#quick-join-btn');
}

const shown = (page, selector) =>
  page.waitForSelector(`${selector}:not(.hidden)`, { timeout: 5000 }).then(() => true, () => false);

// The tab works once the room state has arrived: click until it opens
async function openCharactersTab(page) {
  for (let i = 0; i < 50; i++) {
    await click(page, '#characters-tab');
    if (await page.$eval('#characters-area', (el) => !el.classList.contains('hidden'))) return;
    await sleep(100);
  }
  throw new Error('characters tab did not open');
}

async function openCharacter(page, name) {
  await page.waitForFunction((n) => [...document.querySelectorAll('.character-list-item .character-name')]
    .some((el) => el.textContent.startsWith(n)), { timeout: 5000 }, name);
  await page.evaluate((n) => {
    [...document.querySelectorAll('.character-list-item')].find((el) => el.querySelector('.character-name')?.textContent.startsWith(n)).click();
  }, name);
  await sleep(300);
}

const characterIds = async (roomId, name) =>
  (await sql("SELECT id FROM characters WHERE room_id = $1 AND character_data->'investigatorInfo'->>'name' = $2 ORDER BY id", [roomId, name]))
    .map((row) => row.id);
const keptGuestTokens = (page) => page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('guestToken:')));

await startServer();
const browser = await launchBrowser();

try {
  await api('POST', '/auth/register', { username: 'keeper', email: 'keeper@test.local', password: 'secret123' });
  const host = await newPage(browser, 'host');
  await login(host, 'keeper');
  await host.type('#new-room-name', 'Session Room');
  await click(host, '#create-room-btn');
  await waitText(host, '#rooms-list', 'Session Room');
  await clickRoomJoin(host, 'Session Room');
  await host.waitForSelector('#dice-buttons .dice-btn');
  const roomKey = (await text(host, '#room-key-value')).trim();
  const room = (await sql('SELECT id FROM rooms WHERE unique_key = $1', [roomKey]))[0];

  // ---- 1. the host's name in the room stays after a reload ----
  await retype(host, '#display-name-input', 'Carter');
  await click(host, '#update-name-btn');
  await waitText(host, '#participants-list', 'Carter');
  await host.reload({ waitUntil: 'networkidle0' });
  await clickRoomJoin(host, 'Session Room');
  check('N1 after a reload, the name field shows the name the host took',
    await host.waitForFunction(() => document.querySelector('#display-name-input').value === 'Carter', { timeout: 5000 }).then(() => true, () => false),
    await host.$eval('#display-name-input', (el) => el.value));
  check('N2 ... the room lists the host under it', await waitText(host, '#participants-list', 'Carter'));
  check('N3 ... and the page\'s header keeps the account\'s name', (await text(host, '#current-user')).trim() === 'keeper');

  // ---- 2. a new key: the guest is out, and comes back with it to the same character ----
  const guest = await newPage(browser, 'guest');
  await quickJoin(guest, 'Ghoul', roomKey);
  await shown(guest, '#room-view');
  await guest.waitForSelector('#dice-buttons .dice-btn');
  const ghoulIds = await characterIds(room.id, 'Ghoul');
  check('K1 only the host has the new key button', await visible(host, '#new-room-key-btn') && !(await visible(guest, '#new-room-key-btn')));

  await click(host, '#new-room-key-btn');
  const changed = await host.waitForFunction((old) => {
    const key = document.querySelector('#room-key-value').textContent.trim();
    return key !== old && /^[A-Z0-9]{8}$/.test(key);
  }, { timeout: 5000 }, roomKey).then(() => true, () => false);
  const newKey = (await text(host, '#room-key-value')).trim();
  check('K2 the host is asked first, then sees the new key', host.dialogs.some((d) => d.type === 'confirm') && changed, newKey);
  check('K3 the guest\'s page goes back to the start, and says why',
    await shown(guest, '#quick-join-section') && await waitMsg(guest, 'Хранитель змінив ключ кімнати'));
  await quickJoin(guest, 'Ghoul', roomKey);
  check('K4 the old key no longer opens the room', await waitMsg(guest, 'Кімнату не знайдено'));
  await quickJoin(guest, 'Ghoul', newKey);
  check('K5 with the new key, the same browser comes back to the same character',
    await shown(guest, '#room-view') && JSON.stringify(await characterIds(room.id, 'Ghoul')) === JSON.stringify(ghoulIds),
    JSON.stringify([ghoulIds, await characterIds(room.id, 'Ghoul')]));
  check('K6 ... and keeps one token for the room, the new one', (await keptGuestTokens(guest)).join() === `guestToken:${newKey}:Ghoul`,
    JSON.stringify(await keptGuestTokens(guest)));

  // ---- 3. the guest's character to another device ----
  await openCharactersTab(host);
  await openCharacter(host, 'Ghoul');
  check('R1 the guest\'s sheet has the button, for the host', (await host.$('#character-sheet-container .release-character-btn')) !== null);
  await openCharactersTab(guest);
  await openCharacter(guest, 'Ghoul');
  check('R2 ... not for the guest', (await guest.$('#character-sheet-container .release-character-btn')) === null);
  host.dialogs.length = 0;
  await click(host, '#character-sheet-container .release-character-btn');
  check('R3 the host is asked, then told until when',
    await until(() => host.dialogs.some((d) => d.type === 'alert' && d.message.startsWith('До '))) && host.dialogs[0]?.type === 'confirm',
    JSON.stringify(host.dialogs));

  const phone = await newPage(browser, 'phone');
  await quickJoin(phone, 'Ghoul', newKey);
  check('R4 another device gets in with the key and the nickname',
    await shown(phone, '#room-view') && JSON.stringify(await characterIds(room.id, 'Ghoul')) === JSON.stringify(ghoulIds));
  check('R5 the browser that had the character goes back to the start, and says why',
    await shown(guest, '#quick-join-section') && await waitMsg(guest, 'Вашого персонажа відкрили на іншому пристрої'));
  check('R6 ... and forgets its token, which no longer proves anything', (await keptGuestTokens(guest)).length === 0);
  await quickJoin(guest, 'Ghoul', newKey);
  check('R7 it cannot take the character back', await waitMsg(guest, 'Цей нікнейм уже зайнятий'));

  // ---- 4. the page runs its own code only ----
  const injected = await host.evaluate(async () => {
    window.__ran = [];
    const violations = [];
    document.addEventListener('securitypolicyviolation', (e) => violations.push(e.effectiveDirective));
    const holder = document.createElement('div');
    holder.innerHTML = `<img src="/no-such-image.png" onerror="window.__ran.push('onerror')">`;
    document.body.appendChild(holder);
    const script = document.createElement('script');
    script.textContent = `window.__ran.push('inline script')`;
    document.body.appendChild(script);
    await new Promise((resolve) => setTimeout(resolve, 500));
    holder.remove();
    script.remove();
    return { ran: window.__ran, violations };
  });
  check('C1 injected code does not run: neither an onerror nor an inline <script>',
    injected.ran.length === 0 && injected.violations.filter((d) => d.startsWith('script-src')).length >= 2, JSON.stringify(injected));
  // The browser reports what it refused: expected here
  for (let i = consoleErrors.length - 1; i >= 0; i--) {
    if (/Content Security Policy/.test(consoleErrors[i])) consoleErrors.splice(i, 1);
  }

  // ---- 5. the account: a new password, then deletion ----
  await api('POST', '/auth/register', { username: 'investigator', email: 'investigator@test.local', password: 'secret123' });
  const me = await newPage(browser, 'account');
  await login(me, 'investigator');
  const elsewhere = await newPage(browser, 'other device');
  await login(elsewhere, 'investigator');

  await click(me, '#account-panel summary');
  await me.type('#current-password', 'secret123');
  await me.type('#new-password', 'newsecret456');
  await me.type('#new-password-repeat', 'newsecret457');
  await click(me, '#change-password-btn');
  check('P1 two different new passwords are refused before anything is sent', await waitMsg(me, 'Нові паролі не збігаються'));
  await retype(me, '#new-password-repeat', 'newsecret456');
  await click(me, '#change-password-btn');
  check('P2 the password changes', await waitMsg(me, 'Пароль змінено'));
  check('P3 ... and the password fields are emptied',
    (await me.$$eval('#account-panel input', (inputs) => inputs.map((input) => input.value))).every((value) => value === ''));
  check('P4 the other device is signed out',
    await shown(elsewhere, '#auth-section') && await waitMsg(elsewhere, 'Сесія завершилася'));
  await me.reload({ waitUntil: 'networkidle0' });
  check('P5 this page stays signed in, after a reload too',
    await visible(me, '#main-section') && (await text(me, '#current-user')).trim() === 'investigator');
  await me.type('#new-room-name', 'After Change');
  await click(me, '#create-room-btn');
  check('P6 ... and its session works', await waitText(me, '#rooms-list', 'After Change'));

  await me.$eval('#account-panel', (panel) => { panel.open = true; });
  me.dialogs.length = 0;
  await me.type('#delete-account-password', 'secret123');
  await click(me, '#delete-account-btn');
  check('P7 the old password deletes nothing', await waitMsg(me, 'Неправильний пароль') &&
    (await sql("SELECT 1 FROM users WHERE username = 'investigator'")).length === 1);
  await retype(me, '#delete-account-password', 'newsecret456');
  await click(me, '#delete-account-btn');
  check('P8 asked first, the account is deleted and the page is back at the start',
    await shown(me, '#quick-join-section') && await waitMsg(me, 'Обліковий запис видалено') &&
    me.dialogs.filter((d) => d.type === 'confirm').length === 2 &&
    (await sql("SELECT 1 FROM users WHERE username = 'investigator'")).length === 0);
  const signIn = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'investigator', password: 'newsecret456' })
  });
  check('P9 it no longer signs in', signIn.status === 401);
} catch (e) {
  crash(e);
} finally {
  await browser.close().catch(() => {});
  await finish();
}
