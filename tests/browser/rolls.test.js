// ---------- rolls from the page: checks from the sheet, dice expressions, hidden rolls ----------
// Also: derived values that follow the characteristics, the sheet in English, two host pages
// on one room, and the page's own dialogs in place of the browser's.
// Run: node tests/browser/rolls.test.js
import jwt from 'jsonwebtoken';
import {
  TEST_SECRET, sleep, check, crash, finish, startServer, api, sql, launchBrowser, newPage, click, text,
  waitText, waitMsg, msgs, clickRoomJoin
} from '../helpers/harness.js';

const val = (page, sel) => page.$eval(sel, (el) => el.value);
async function typeInto(page, sel, value) {
  await page.$eval(sel, (el) => { el.scrollIntoView({ block: 'center' }); el.focus(); });
  await page.keyboard.down('Control'); await page.keyboard.press('KeyA'); await page.keyboard.up('Control');
  await page.keyboard.type(String(value));
}
// The tab works once the room state has arrived: click until it opens
async function openCharactersTab(page) {
  for (let i = 0; i < 50; i++) {
    await click(page, '#characters-tab');
    if (await page.$eval('#characters-area', (el) => !el.classList.contains('hidden'))) return;
    await sleep(100);
  }
  throw new Error('characters tab did not open');
}
async function joinAsGuest(page, nickname, roomKey) {
  await page.type('#quick-nickname', nickname);
  await page.type('#quick-room-key', roomKey);
  await click(page, '#quick-join-btn');
  await page.waitForSelector('#room-view:not(.hidden)');
  await openCharactersTab(page);
  await page.waitForFunction((n) => document.querySelector('.char-name-input')?.value === n, { timeout: 8000 }, nickname);
}
async function login(page) {
  await click(page, '#show-auth-btn');
  await page.type('#login-username', 'keeper');
  await page.type('#login-password', 'secret123');
  await click(page, '#login-btn');
  await page.waitForSelector('#main-section:not(.hidden)');
}
const results = (page) => page.$$eval('#dice-results .roll-result', (els) => els.map((e) => ({ text: e.textContent, cls: e.className })));
// The newest roll is on top
const lastResult = async (page) => (await results(page))[0] || { text: '', cls: '' };
const waitResults = (page, count, timeout = 5000) =>
  page.waitForFunction((n) => document.querySelectorAll('#dice-results .roll-result').length >= n, { timeout }, count).then(() => true, () => false);
const LEVELS_UA = ['Критичний успіх', 'Надзвичайний успіх', 'Складний успіх', 'Успіх', 'Провал', 'Фатальний провал'];
const LEVEL_CLASSES = ['critical_success', 'extreme_success', 'hard_success', 'success', 'failure', 'critical_failure'];
// Opens a check's dialog from the sheet
async function openCheck(page, selector) {
  await click(page, selector);
  await page.waitForSelector('.app-dialog[data-dialog-kind="custom"]', { timeout: 3000 });
  return page.$eval('.app-dialog', (el) => ({
    title: el.querySelector('.app-dialog-title')?.textContent,
    value: el.querySelector('.roll-value')?.value,
    loss: Boolean(el.querySelector('.roll-loss'))
  }));
}

await startServer();
const browser = await launchBrowser();

try {
  await api('POST', '/auth/register', { username: 'keeper', email: 'keeper@test.local', password: 'secret123' });
  const host = await newPage(browser, 'host');
  await login(host);
  await host.type('#new-room-name', 'Roll Room');
  await click(host, '#create-room-btn');
  await waitText(host, '#rooms-list', 'Roll Room');
  await clickRoomJoin(host, 'Roll Room');
  const roomKey = (await text(host, '#room-key-value')).trim();

  const guest = await newPage(browser, 'guest');
  await joinAsGuest(guest, 'Ghoul', roomKey);

  // ---- a skill check from the sheet ----
  const dodge = '.skill-item .roll-btn[data-roll-label="Ухиляння"]';
  check('R1 the owner\'s sheet rolls from its skill names', Boolean(await guest.$(dodge)));
  const dodgeValue = await val(guest, '.skill-item input[data-skill="Ухиляння"][data-field="value"]');
  let dialog = await openCheck(guest, dodge);
  check('R2 a check asks first, with the value the sheet shows', dialog.title === 'Перевірка: Ухиляння' && dialog.value === dodgeValue && !dialog.loss, JSON.stringify(dialog));
  await typeInto(guest, '.app-dialog .roll-value', 45);
  await guest.select('.app-dialog .roll-extra', '1');
  await click(guest, '.app-dialog .app-dialog-ok');
  check('R3 the host sees the check', await waitText(host, '#dice-results', 'Ухиляння 45'));
  let shown = await lastResult(host);
  check('R4 ... with the bonus die and its level', shown.text.includes('бонусних кубиків: 1') && LEVELS_UA.some((l) => shown.text.includes(`— ${l}`)), shown.text);
  check('R5 ... in its level\'s colour', LEVEL_CLASSES.some((c) => shown.cls.split(' ').includes(c)), shown.cls);
  check('R6 the guest sees it too', await waitText(guest, '#dice-results', 'Ухиляння 45'));

  // Sanity, with the loss
  dialog = await openCheck(guest, '.derived-item .roll-btn[data-roll-kind="sanity"]');
  check('R7 a Sanity check asks for the loss too', dialog.loss && dialog.value === await val(guest, '[data-derived="sanity-current"]'), JSON.stringify(dialog));
  await guest.type('.app-dialog .roll-loss', '0/1к4');
  await click(guest, '.app-dialog .app-dialog-ok');
  check('R8 the loss comes with the result', await waitText(host, '#dice-results', 'Втрата Глузду'), (await lastResult(host)).text);

  // Cancelled: nothing is rolled
  let before = (await results(host)).length;
  await openCheck(guest, '.characteristic-item .roll-btn[data-roll-label="strength"]');
  await guest.keyboard.press('Escape');
  await sleep(700);
  check('R9 Escape cancels the check', (await results(host)).length === before && !(await guest.$('.app-dialog')));

  // A weapon's damage, with the damage bonus in place of "БП"
  await click(guest, '.roll-damage-btn[data-index="0"]');
  check('R10 a weapon\'s damage rolls, the bonus put in', await waitText(host, '#dice-results', 'Ghoul кинув 1к3:'), (await lastResult(host)).text);

  // ---- several dice at once ----
  await typeInto(guest, '#dice-expression-input', '2к6+6');
  await guest.keyboard.press('Enter');
  check('R11 an expression rolls, with its dice', await waitText(host, '#dice-results', 'Ghoul кинув 2к6+6:'), (await lastResult(host)).text);
  shown = await lastResult(host);
  const match = /2к6\+6: (\d+) \(\((\d)\+(\d)\)\+6\)/.exec(shown.text);
  check('R12 ... and its total adds up', match && Number(match[1]) === Number(match[2]) + Number(match[3]) + 6, shown.text);
  await typeInto(guest, '#dice-expression-input', '2к6+6×5');
  await click(guest, '#dice-expression-btn');
  check('R13 a wrong expression: the page says how to write one', await waitMsg(guest, 'Запишіть їх так'), JSON.stringify(await msgs(guest)));

  // ---- hidden rolls ----
  check('R14 only the host has the hidden box', await host.$eval('#hidden-roll-control', (el) => !el.classList.contains('hidden')) &&
    await guest.$eval('#hidden-roll-control', (el) => el.classList.contains('hidden')));
  before = (await results(guest)).length;
  const hostBefore = (await results(host)).length;
  await click(host, '#hidden-roll-checkbox');
  await click(host, '#dice-buttons .dice-btn');
  check('R15 the host sees the hidden roll, marked', await waitResults(host, hostBefore + 1) && (await lastResult(host)).text.startsWith('🔒'), (await lastResult(host)).text);
  check('R16 ... dashed', (await lastResult(host)).cls.includes('hidden-roll'));
  await sleep(700);
  check('R17 the guest never sees it', (await results(guest)).length === before && !(await results(guest)).some((r) => r.text.includes('🔒')));
  await click(host, '#hidden-roll-checkbox');

  // ---- derived values follow the characteristics ----
  const field = (name) => `[data-derived="${name}"]`;
  await typeInto(guest, 'input[data-char="constitution"][data-field="value"]', 70);
  check('R18 hit points follow CON', await val(guest, field('hp-max')) === '12' && await val(guest, field('hp-current')) === '12',
    `${await val(guest, field('hp-max'))} ${await val(guest, field('hp-current'))}`);
  await typeInto(guest, field('hp-current'), 3);
  await typeInto(guest, 'input[data-char="constitution"][data-field="value"]', 90);
  check('R19 ... but not hit points changed by hand', await val(guest, field('hp-max')) === '14' && await val(guest, field('hp-current')) === '3');
  await typeInto(guest, 'input[data-char="power"][data-field="value"]', 70);
  check('R20 POW gives Sanity, magic points and the starting Sanity', await val(guest, field('sanity-current')) === '70' &&
    await val(guest, field('mp-max')) === '14' && (await text(guest, '[data-derived-note="starting-sanity"]')).includes('70'));
  await typeInto(guest, 'input[data-char="strength"][data-field="value"]', 80);
  await typeInto(guest, 'input[data-char="size"][data-field="value"]', 60);
  check('R21 STR + SIZ give build and damage bonus', await val(guest, field('build')) === '1' && await val(guest, field('damage-bonus')) === '+1к4',
    `${await val(guest, field('build'))} ${await val(guest, field('damage-bonus'))}`);
  await typeInto(guest, 'input[data-char="dexterity"][data-field="value"]', 80);
  check('R22 DEX moves the movement rate and gives Dodge', await val(guest, field('movement')) === '9' &&
    await val(guest, '.skill-item input[data-skill="Ухиляння"][data-field="value"]') === '40');
  await click(guest, '#character-sheet-container .save-character-btn');
  await sleep(1000);
  const [{ data: saved }] = await sql("SELECT character_data AS data FROM characters WHERE character_data->'investigatorInfo'->>'name' = 'Ghoul'");
  check('R23 the sheet saves what followed', saved.derivedAttributes.hitPoints.maximum === 15 && saved.derivedAttributes.hitPoints.current === 3 &&
    saved.derivedAttributes.sanityPoints.startingValue === 70 && saved.skills['Ухиляння'].value === 40, JSON.stringify(saved.derivedAttributes));
  shown = await lastResult(host);
  await click(guest, '.roll-damage-btn[data-index="0"]');
  check('R24 the damage roll takes the new damage bonus', await waitText(host, '#dice-results', 'Ghoul кинув 1к3+1к4:'), (await lastResult(host)).text);

  // ---- the sheet in English ----
  const english = await newPage(browser, 'english');
  await english.evaluate(() => localStorage.setItem('locale', 'en'));
  await english.reload({ waitUntil: 'networkidle0' });
  await joinAsGuest(english, 'Elder', roomKey);
  const skillNames = await english.$$eval('.skill-item .roll-btn', (els) => els.map((e) => e.textContent.trim()));
  check('R25 template skills read in English', skillNames.includes('Dodge') && skillNames.includes('Cthulhu Mythos') && !skillNames.includes('Ухиляння'), skillNames.slice(0, 8).join(', '));
  check('R26 ... and so do its weapon and armour', await val(english, '[data-combat="weapon-name"][data-index="0"]') === 'Unarmed' &&
    await val(english, '[data-combat="weapon-damage"][data-index="0"]') === '1D3 + DB' && await val(english, '[data-combat="armor-desc"]') === 'None');
  dialog = await openCheck(english, '.skill-item .roll-btn[data-roll-label="Ухиляння"]');
  check('R27 an English check', dialog.title === 'Check: Dodge', dialog.title);
  await click(english, '.app-dialog .app-dialog-ok');
  check('R28 each reads the check in their own language', await waitText(english, '#dice-results', 'Elder: Dodge') && await waitText(host, '#dice-results', 'Elder: Ухиляння'));
  await click(english, '#character-sheet-container .save-character-btn');
  await sleep(1000);
  const [{ data: elder }] = await sql("SELECT character_data AS data FROM characters WHERE character_data->'investigatorInfo'->>'name' = 'Elder'");
  check('R29 saving in English keeps the sheet\'s own words', Boolean(elder.skills['Ухиляння']) && !elder.skills.Dodge && elder.combat.weapons[0].name === 'Рукопашний', JSON.stringify(elder.combat.weapons[0]));

  // ---- two host pages on one room ----
  const second = await newPage(browser, 'host, second page');
  // Keeps the page's socket in window.__sockets
  await second.evaluateOnNewDocument(() => {
    window.__sockets = [];
    let realIo;
    Object.defineProperty(window, 'io', {
      configurable: true,
      get() { return realIo; },
      set(io) {
        const wrapped = function (...args) { const socket = io(...args); window.__sockets.push(socket); return socket; };
        Object.assign(wrapped, io);
        realIo = wrapped;
      }
    });
  });
  await second.reload({ waitUntil: 'networkidle0' });
  // Each page's config saves: the revision sent and the answer
  const saves = [];
  for (const page of [host, second]) {
    page.on('response', async (r) => {
      if (r.request().method() !== 'PUT' || !/\/config$/.test(r.url())) return;
      saves.push({ page: page.label, sent: JSON.parse(r.request().postData() || '{}').revision, status: r.status() });
    });
  }
  await login(second);
  await clickRoomJoin(second, 'Roll Room');
  const diceText = (page) => text(page, '#dice-buttons');

  await click(host, '#toggle-editor-btn');
  host.promptAnswers.push('7');
  await click(host, '#dice-buttons .add-dice-btn');
  check('R30 a die added on one page shows on the other at once', await waitText(second, '#dice-buttons', 'к7'), await diceText(second));

  // The second page misses the news: its save is refused, and it shows the room as it is
  await second.evaluate(() => window.__sockets.forEach((s) => s.off('room:configChanged')));
  // (the room starts with d3, d6, d8, d10, d20 and d100)
  host.promptAnswers.push('5');
  await click(host, '#dice-buttons .add-dice-btn');
  await waitText(host, '#dice-buttons', 'к5');
  await click(second, '#toggle-editor-btn');
  second.promptAnswers.push('9');
  await click(second, '#dice-buttons .add-dice-btn');
  check('R31 a save on top of an older copy is refused, and the page says so', await waitMsg(second, 'Кімнату змінено на іншій сторінці'), JSON.stringify({ toasts: await msgs(second), saves }));
  check('R32 ... and shows the room as it is now', await waitText(second, '#dice-buttons', 'к5') && !(await diceText(second)).includes('к9'), await diceText(second));
  const [{ config }] = await sql("SELECT config FROM rooms WHERE name = 'Roll Room'");
  check('R33 nothing of the first page was lost', config.dices.map(Number).includes(7) && config.dices.map(Number).includes(5) && !config.dices.map(Number).includes(9), JSON.stringify(config.dices));

  // A die above d1000 is not taken
  host.promptAnswers.push('1001');
  await click(host, '#dice-buttons .add-dice-btn');
  check('R34 a die above d1000 is refused in the editor', await waitMsg(host, 'від 2 до 1000'), JSON.stringify(await msgs(host)));

  // ---- a sign-in renews itself ----
  // A page whose token is two days old gets a new one, for the same session
  const [{ id: keeperId }] = await sql("SELECT id FROM users WHERE username = 'keeper'");
  const twoDaysAgo = Math.floor(Date.now() / 1000) - 2 * 24 * 3600;
  const oldToken = jwt.sign({ userId: keeperId, username: 'keeper', issuedAt: twoDaysAgo * 1000, iat: twoDaysAgo }, TEST_SECRET, { expiresIn: '30d' });
  const returning = await newPage(browser, 'host, two days later');
  await returning.evaluate((value, id) => {
    localStorage.setItem('token', value);
    localStorage.setItem('user', JSON.stringify({ id, username: 'keeper' }));
  }, oldToken, keeperId);
  await returning.reload({ waitUntil: 'networkidle0' });
  const renewedOk = await returning.waitForFunction((value) => localStorage.getItem('token') && localStorage.getItem('token') !== value, { timeout: 5000 }, oldToken).then(() => true, () => false);
  const fresh = jwt.decode(await returning.evaluate(() => localStorage.getItem('token')) || '');
  check('R37 a page with a day-old sign-in renews it by itself', renewedOk && fresh.iat > twoDaysAgo + 3600 && fresh.issuedAt === twoDaysAgo * 1000, JSON.stringify(fresh));
  check('R38 ... and stays signed in', await returning.$eval('#main-section', (el) => !el.classList.contains('hidden')));

  // ---- the page asks with its own dialogs ----
  const all = [host, guest, english, second, returning];
  const native = all.flatMap((p) => p.dialogs.filter((d) => d.native).map((d) => `${p.label}: ${d.type} ${d.message}`));
  check('R35 no dialog of the browser\'s own', native.length === 0, JSON.stringify(native));
  check('R36 the editor asked with the page\'s dialog', host.dialogs.some((d) => d.type === 'prompt' && !d.native));
} catch (e) {
  crash(e);
} finally {
  await browser.close();
}

await finish();
