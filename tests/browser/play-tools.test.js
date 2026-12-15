// ---------- the room's tools in the page: tabs, chat and whispers, the party, the fight, ----------
// handouts and fog of war; the password reset form, the archive buttons, and names for every
// control (screen readers).
// Run: node tests/browser/play-tools.test.js
import {
  BASE, sleep, check, crash, finish, startServer, api, launchBrowser, newPage, click, text, visible,
  waitText, clickRoomJoin, png
} from '../helpers/harness.js';
import { ua } from '../../client/locales/ua.js';

async function login(page, username) {
  await click(page, '#show-auth-btn');
  await page.type('#login-username', username);
  await page.type('#login-password', 'secret123');
  await click(page, '#login-btn');
  await page.waitForSelector('#main-section:not(.hidden)');
}
async function joinAsGuest(page, nickname, roomKey) {
  await page.type('#quick-nickname', nickname);
  await page.type('#quick-room-key', roomKey);
  await click(page, '#quick-join-btn');
  await page.waitForSelector('#room-view:not(.hidden)');
  await page.waitForFunction(() => document.querySelectorAll('#scene-tabs .tab-btn:not(.add-btn)').length > 0, { timeout: 8000 });
}
async function say(page, body, recipient = '') {
  await page.select('#chat-recipient', recipient);
  await page.$eval('#chat-input', (el, value) => { el.value = value; }, body);
  await page.$eval('#chat-form button[type="submit"]', (el) => el.click());
}
const chatTexts = (page) => page.$$eval('#chat-messages .chat-message', (els) => els.map((e) => ({ text: e.querySelector('.chat-body')?.textContent, whisper: e.classList.contains('whisper') })));
// The API with a token
async function authed(method, path, token, body) {
  const res = await fetch(`${BASE}/api${path}`, {
    method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}
const waitFor = (page, fn, arg, timeout = 5000) => page.waitForFunction(fn, { timeout }, arg).then(() => true, () => false);
// The page's own dialog with a form: waits for it, lets fill() fill it in, presses OK
async function answerCustomDialog(page, fill) {
  await page.waitForSelector('.app-dialog[data-dialog-kind="custom"]', { timeout: 3000 });
  if (fill) await page.evaluate(fill);
  await page.$eval('.app-dialog[data-dialog-kind="custom"] .app-dialog-ok', (el) => el.click());
}
// Visible controls without a name a screen reader can read out
const unnamedControls = (page, scope) => page.$$eval(`${scope} button, ${scope} input:not([type="hidden"]), ${scope} select, ${scope} textarea`, (els) => els
  .filter((el) => el.offsetParent !== null)
  .filter((el) => {
    const labelled = el.getAttribute('aria-labelledby')?.split(' ').map((id) => document.getElementById(id)?.textContent || '').join('');
    const name = el.getAttribute('aria-label') || labelled || [...(el.labels || [])].map((l) => l.textContent).join('') ||
      (el.tagName === 'BUTTON' ? el.textContent : '') || el.title || el.placeholder || '';
    return !name.trim();
  })
  .map((el) => el.outerHTML.slice(0, 120)));

await startServer();
const browser = await launchBrowser();

try {
  await api('POST', '/auth/register', { username: 'keeper', email: 'keeper@test.local', password: 'secret123' });
  const host = await newPage(browser, 'host');
  await login(host, 'keeper');
  await host.type('#new-room-name', 'Table');
  await click(host, '#create-room-btn');
  await waitText(host, '#rooms-list', 'Table');

  // ---- archives in the lobby ----
  check('A1 the lobby offers to import an archive', await visible(host, '#import-archive-btn'));
  check('A2 ... and each room can be exported', Boolean(await host.$('#rooms-list .room-item .export-room-btn')));
  check('A3 the lobby\'s controls all have names', (await unnamedControls(host, '#main-section')).length === 0, JSON.stringify(await unnamedControls(host, '#main-section')));

  await clickRoomJoin(host, 'Table');
  const roomKey = (await text(host, '#room-key-value')).trim();
  const ghoul = await newPage(browser, 'ghoul');
  await joinAsGuest(ghoul, 'Ghoul', roomKey);
  const ghast = await newPage(browser, 'ghast');
  await joinAsGuest(ghast, 'Ghast', roomKey);

  // ---- tabs ----
  check('T1 three tabs: scenes, cards, handouts', (await host.$$eval('.main-tabs [role="tab"]', (els) => els.map((e) => e.id))).join() === 'scenes-tab,characters-tab,handouts-tab');
  await host.focus('#scenes-tab');
  await host.keyboard.press('ArrowRight');
  check('T2 the arrow keys move between them', await host.evaluate(() => document.activeElement.id === 'characters-tab' &&
    document.getElementById('characters-tab').getAttribute('aria-selected') === 'true' && !document.getElementById('characters-area').classList.contains('hidden')));
  await host.keyboard.press('End');
  check('T3 ... End to the last', await host.evaluate(() => document.activeElement.id === 'handouts-tab' && !document.getElementById('handouts-area').classList.contains('hidden')));
  await click(host, '#scenes-tab');

  // ---- chat ----
  await waitFor(ghoul, () => document.querySelectorAll('#chat-recipient option').length >= 3);
  await say(ghoul, 'Hello, all');
  check('C1 a message reaches everyone', await waitText(host, '#chat-messages', 'Hello, all') && await waitText(ghast, '#chat-messages', 'Hello, all'));
  const ghoulOption = await host.$$eval('#chat-recipient option', (els) => els.find((o) => o.textContent.includes('Ghoul'))?.value);
  check('C2 the host can whisper to a guest', Boolean(ghoulOption?.startsWith('c')), String(ghoulOption));
  await say(host, 'Only for you', ghoulOption);
  check('C3 the whisper reaches its guest, marked as a whisper', await waitText(ghoul, '#chat-messages', 'Only for you') &&
    (await chatTexts(ghoul)).some((m) => m.text === 'Only for you' && m.whisper));
  await sleep(500);
  check('C4 ... and nobody else', !(await text(ghast, '#chat-messages')).includes('Only for you'));
  check('C5 only the host clears the chat', await visible(host, '#clear-chat-btn') && !(await visible(ghoul, '#clear-chat-btn')));

  // ---- the party ----
  check('P1 the host sees the party, players do not', await waitFor(host, () => document.querySelectorAll('#party-list .party-row').length === 2) &&
    await visible(host, '#party-panel') && !(await visible(ghoul, '#party-panel')));

  // ---- the fight ----
  check('F1 players see no fight panel before a fight', !(await visible(ghoul, '#combat-panel')));
  await click(host, '#combat-start-btn');
  await answerCustomDialog(host);
  check('F2 a fight started by the host shows to players', await waitFor(ghoul, () => document.querySelectorAll('#combat-order .combat-fighter').length === 2) &&
    await visible(ghoul, '#combat-panel'));
  const current = (page) => page.$eval('#combat-order .combat-fighter.current[aria-current="true"] .combat-name', (el) => el.textContent).catch(() => null);
  const first = await current(ghoul);
  await click(host, '#combat-next-btn');
  check('F3 the host moves the turn on, players follow', await waitFor(ghoul, (name) =>
    document.querySelector('#combat-order .combat-fighter.current .combat-name')?.textContent !== name, first) && Boolean(first));
  check('F4 players have no fight controls', !(await visible(ghoul, '#combat-controls')) && !(await visible(ghoul, '#combat-start-btn')));
  await click(host, '#combat-end-btn');
  check('F5 the fight ends for everyone', await waitFor(ghoul, () => document.getElementById('combat-panel').classList.contains('hidden')));

  // ---- handouts ----
  await click(host, '#handouts-tab');
  await click(host, '#new-handout-btn');
  await answerCustomDialog(host, () => {
    document.querySelector('.handout-title-input').value = 'The diary';
    document.querySelector('.handout-body-input').value = 'Page 13 is torn out.';
    document.querySelector('input[name="handout-audience"][value="everyone"]').click();
  });
  check('H1 a handout shown to everyone opens by itself for players', await (async () => { for (let i = 0; i < 30; i++) { if (ghoul.dialogs.some((d) => d.message === 'The diary')) return true; await sleep(100); } return false; })(),
  JSON.stringify(ghoul.dialogs));
  await click(ghoul, '#handouts-tab');
  check('H2 ... and is in their handouts', await waitText(ghoul, '#handouts-list', 'The diary'));
  check('H3 the host\'s list says who sees it', await waitText(host, '#handouts-list', 'The diary') && Boolean(await host.$('#handouts-list .handout-audience')));
  check('H4 players cannot make handouts', !(await visible(ghoul, '#new-handout-btn')));
  await click(ghoul, '#scenes-tab');
  await click(host, '#scenes-tab');

  // ---- fog of war ----
  const token = (await api('POST', '/auth/login', { username: 'keeper', password: 'secret123' })).token;
  const roomId = (await authed('GET', '/rooms/my-rooms', token)).data.rooms[0].id;
  const config = (await authed('GET', `/rooms/${roomId}/config`, token)).data.config;
  const subscene = config.scenes[0].subScenes[0];
  subscene.resource = `data:image/png;base64,${png(40, 30).toString('base64')}`;
  subscene.fog = { enabled: true, revealed: [{ x: 0, y: 0, w: 0.5, h: 0.5 }] };
  const saved = await authed('PUT', `/rooms/${roomId}/config`, token, { config });
  check('G0 a scene picture under fog', saved.status === 200);
  check('G1 players see the fog, with the part revealed', await waitFor(ghoul, () => {
    const layer = document.querySelector('#scene-resource-display .fog-layer');
    return Boolean(layer) && layer.querySelectorAll('mask rect').length >= 2;
  }, null, 8000));
  check('G2 the host gets the fog tools', await waitFor(host, () => Boolean(document.querySelector('#scene-resource-display .fog-toolbar [data-fog-action]')), null, 8000));
  check('G3 the room\'s controls all have names', (await unnamedControls(host, '#room-view')).length === 0 && (await unnamedControls(ghoul, '#room-view')).length === 0,
    JSON.stringify([await unnamedControls(host, '#room-view'), await unnamedControls(ghoul, '#room-view')]));

  // ---- a password reset link ----
  const visitor = await newPage(browser, 'visitor');
  check('R1 without a mail server the sign-in form offers no reset', await (async () => { await click(visitor, '#show-auth-btn'); return !(await visible(visitor, '#forgot-password-line')); })());
  await visitor.goto(`${BASE}/#reset=not-a-real-link`, { waitUntil: 'networkidle0' });
  check('R2 a reset link opens the new password form', await visible(visitor, '#reset-form'));
  check('R3 ... and leaves the address bar', await visitor.evaluate(() => location.hash === ''));
  await visitor.type('#reset-password', 'brandnew123');
  await visitor.type('#reset-password-repeat', 'brandnew123');
  await click(visitor, '#reset-btn');
  check('R4 a wrong link says so', await waitFor(visitor, (needle) => window.__msgs.some((m) => m.text.includes(needle)) ||
    document.getElementById('reset-form').textContent.includes(needle), ua.auth.reset.linkInvalid.slice(0, 20)));
} catch (e) {
  crash(e);
}

await browser.close();
await finish();
