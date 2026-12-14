// ---------- the interface in Ukrainian, served without other sites ----------
// Run: node tests/browser/translation.test.js. Walks every screen and collects each
// visible text, tooltip, placeholder, alt text, dialog and toast that has Latin letters left
// once the players' own data (names, room keys) is taken out. Then checks particular messages.
import { pathToFileURL } from 'url';
import { readFileSync } from 'fs';
import {
  ROOT, BASE, PNG_PATH, sleep, check, crash, finish, startServer,
  stopServer, api, launchBrowser, newPage, click, text, visible, waitText,
  clickRoomJoin
} from '../helpers/harness.js';

// Data the test types in, and words that are Latin on purpose
const DATA = [/Audit Room/g, /\bkeeper@test\.local\b/g, /\bkeeper\b/gi, /\bGhoul\b/g, /\bDeep One!?/g, /\bArkham\b/g, /\b[A-Z0-9]{8}\b/g, /\bABC12345\b/g, /\bNPC\b/g, /\bCthulhu VTT\b/g, /\b[dD]\d+\b/g, /\bmap\.png\b/g];
const found = new Map(); // text -> screens
const toasts = []; // every toast, to check particular messages

function note(screen, text) {
  const t = text.replace(/\s+/g, ' ').trim();
  const rest = DATA.reduce((s, re) => s.replace(re, ''), t);
  if (!/[A-Za-z]{2,}/.test(rest)) return;
  if (!found.has(t)) found.set(t, new Set());
  found.get(t).add(screen);
}

async function scan(page, screen) {
  const items = await page.evaluate(() => {
    const out = [];
    const visible = (el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none'; };
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const el = n.parentElement;
      if (!el || ['SCRIPT', 'STYLE', 'OPTION'].includes(el.tagName) || !n.textContent.trim()) continue;
      if (visible(el)) out.push(['text', n.textContent]);
    }
    for (const el of document.querySelectorAll('[title], [placeholder], [alt], [aria-label]')) {
      if (!visible(el)) continue;
      for (const a of ['title', 'placeholder', 'alt', 'aria-label']) if (el.getAttribute(a)) out.push([a, el.getAttribute(a)]);
    }
    // The choices of a visible list
    for (const sel of document.querySelectorAll('select')) if (visible(sel)) for (const o of sel.options) out.push(['option', o.textContent]);
    return out;
  });
  for (const [kind, text] of items) note(`${screen} (${kind})`, text);
  for (const d of page.dialogs.splice(0)) note(`${screen} (${d.type})`, d.message);
  for (const m of (await page.evaluate(() => window.__msgs.splice(0)))) { toasts.push(m.text); note(`${screen} (toast)`, m.text); }
}

const lastToast = (page) => page.evaluate(() => window.__msgs.at(-1)?.text);
const waitToast = (page, needle, timeout = 5000) =>
  page.waitForFunction(n => window.__msgs.some(m => m.text === n), { timeout }, needle).then(() => true, () => false);

async function login(page, name) {
  await click(page, '#show-auth-btn');
  await page.type('#login-username', name);
  await page.type('#login-password', 'secret123');
  await click(page, '#login-btn');
  await page.waitForSelector('#main-section:not(.hidden)');
}

// ---- the translation of server messages, on its own ----
{
  const { i18n } = await import(pathToFileURL(`${ROOT}/client/i18n.js`).href);
  check('U1 a server message is translated by its text', i18n.serverMessage('Room not found') === 'Кімнату не знайдено');
  check('U2 numbers in a message are kept', i18n.serverMessage('Nickname must be between 1 and 30 characters') === 'Нікнейм має містити від 1 до 30 символів', i18n.serverMessage('Nickname must be between 1 and 30 characters'));
  check('U3 a changed number still matches', i18n.serverMessage('Password must be at least 8 characters') === 'Пароль має містити щонайменше 8 символів');
  check('U4 an unknown message is shown as it came', i18n.serverMessage('Something new went wrong') === 'Something new went wrong');
  check('U5 no message, no text', i18n.serverMessage(undefined) === '' && i18n.serverMessage('') === '');
  i18n.locale = 'en'; i18n.currentTranslations = i18n.translations.en;
  check('U6 in English the message stays English', i18n.serverMessage('Room not found') === 'Room not found');
  i18n.locale = 'ua'; i18n.currentTranslations = i18n.translations.ua;
  const keys = (o, p = '') => Object.entries(o).flatMap(([k, v]) => v && typeof v === 'object' ? keys(v, `${p}${k}.`) : [`${p}${k}`]);
  const ua = keys(i18n.translations.ua).filter(k => !k.startsWith('serverErrors.'));
  const en = keys(i18n.translations.en);
  check('U7 both languages have the same keys', JSON.stringify(ua.slice().sort()) === JSON.stringify(en.slice().sort()), JSON.stringify({ onlyUa: ua.filter(k => !en.includes(k)), onlyEn: en.filter(k => !ua.includes(k)) }));
}

await startServer();
const browser = await launchBrowser();
try {
  await api('POST', '/auth/register', { username: 'keeper', email: 'keeper@test.local', password: 'secret123' });

  // The socket.io client comes from the game's own server, in the server's version
  const sio = await fetch(`${BASE}/socket.io/socket.io.min.js`);
  const sioText = await sio.text();
  const serverVersion = JSON.parse(readFileSync(`${ROOT}/node_modules/socket.io/package.json`, 'utf8')).version;
  check('C1 the server serves the socket.io client, in its own version', sio.ok && sioText.includes(`v${serverVersion}`), `${sio.status} ${sioText.slice(0, 60)}`);
  const html = await (await fetch(BASE)).text();
  check('C2 the page loads no script from another site', !/<script[^>]+src="https?:/i.test(html) && html.includes('src="/socket.io/socket.io.min.js"'));

  // Start page, wrong room key, login and register forms with their errors
  const p = await newPage(browser, 'start');
  const elsewhere = [];
  p.on('request', r => { if (!r.url().startsWith(BASE) && !r.url().startsWith('data:')) elsewhere.push(r.url()); });
  await p.reload({ waitUntil: 'networkidle0' });
  await scan(p, 'start page');
  await p.type('#quick-nickname', 'Ghoul');
  await p.type('#quick-room-key', 'ZZZZZZZZ');
  await click(p, '#quick-join-btn');
  await sleep(800);
  await scan(p, 'start page, wrong key');
  await click(p, '#show-auth-btn');
  await sleep(200);
  await scan(p, 'login form');
  await p.type('#login-username', 'keeper');
  await p.type('#login-password', 'wrong-password');
  await click(p, '#login-btn');
  check('T1 a wrong password is told in Ukrainian', await waitToast(p, 'Неправильне імʼя користувача або пароль'), await lastToast(p));
  await scan(p, 'login, wrong password');
  await click(p, '#show-register');
  await sleep(200);
  await scan(p, 'register form');
  await p.type('#register-username', 'keeper');
  await p.type('#register-email', 'keeper@test.local');
  await p.type('#register-password', '123');
  await click(p, '#register-btn');
  check('T2 a short password is told in Ukrainian, with the number', await waitToast(p, 'Пароль має містити щонайменше 6 символів'), await lastToast(p));
  await scan(p, 'register, short password');
  await p.$eval('#register-password', el => { el.value = ''; });
  await p.type('#register-password', 'secret123');
  await click(p, '#register-btn');
  check('T3 a taken name is told in Ukrainian', await waitToast(p, 'Таке імʼя користувача або пошта вже зареєстровані'), await lastToast(p));
  await scan(p, 'register, name taken');
  await p.close();

  // The host: worlds, rooms, a room with the editor on, dice, cards
  const h = await newPage(browser, 'host');
  h.on('request', r => { if (!r.url().startsWith(BASE) && !r.url().startsWith('data:')) elsewhere.push(r.url()); });
  await login(h, 'keeper');
  await sleep(300);
  await scan(h, 'rooms page');
  h.promptAnswers.push('Arkham');
  await click(h, '#create-world-btn');
  await sleep(800);
  await scan(h, 'rooms page, world created');
  await h.type('#new-room-name', 'Audit Room');
  await click(h, '#create-room-btn');
  await waitText(h, '#rooms-list', 'Audit Room');
  await sleep(300);
  check('T4 the rooms list says "Увійти"', (await h.$$eval('.join-room-btn', els => els.map(e => e.textContent.trim()))).every(t => t === 'Увійти'));
  await scan(h, 'rooms page, room created');
  await clickRoomJoin(h, 'Audit Room');
  await h.waitForSelector('#dice-buttons .dice-btn');
  await sleep(500);
  const firstTabs = await h.evaluate(() => ({
    scene: document.querySelector('#scene-tabs .tab-btn:not(.add-btn) .tab-name')?.textContent,
    sub: document.querySelector('#subscene-tabs .tab-btn:not(.add-btn) .tab-name')?.textContent,
    map: document.querySelector('#subscene-tabs .map-label')?.textContent,
    background: document.getElementById('upload-background-btn').textContent.trim()
  }));
  check('T5 the first scene, its subscene, the map box and the background button are in Ukrainian',
    firstTabs.scene === 'Перша сцена' && firstTabs.sub === 'Основна' && firstTabs.map === 'Мапа' && firstTabs.background === '🖼️ Тло', JSON.stringify(firstTabs));
  await scan(h, 'room, host');
  await click(h, '#toggle-editor-btn');
  await sleep(400);
  const onText = await text(h, '#toggle-editor-btn');
  await scan(h, 'room, host, editor on');
  await click(h, '#toggle-editor-btn');
  await sleep(300);
  const offText = await text(h, '#toggle-editor-btn');
  check('T6 the editor button keeps Ukrainian both ways', onText === 'Режим перегляду' && offText === 'Режим редактора', JSON.stringify([onText, offText]));
  await scan(h, 'room, host, editor off again');
  // A map subscene shows its own buttons (with a picture: upload one)
  await h.evaluate(() => document.querySelector('#subscene-tabs .tab-btn:not(.add-btn) input.availability-checkbox:last-of-type')?.click());
  await sleep(500);
  await click(h, '#toggle-editor-btn');
  await sleep(300);
  const [chooser] = await Promise.all([h.waitForFileChooser(), h.evaluate(() => document.getElementById('set-resource-btn')?.click())]);
  await chooser.accept([PNG_PATH]);
  await h.waitForSelector('#reset-icons-btn', { timeout: 8000 }).catch(() => null);
  await sleep(500);
  const toolbar = await h.evaluate(() => ({ reset: document.getElementById('reset-icons-btn')?.textContent, info: document.querySelector('.resource-info')?.textContent }));
  check('T7 a map picture\'s toolbar is in Ukrainian, with its size in КБ', toolbar.reset === 'Скинути значки' && /КБ\)$/.test(toolbar.info || ''), JSON.stringify(toolbar));
  await scan(h, 'room, host, map subscene with a picture');
  await click(h, '#toggle-editor-btn');
  await sleep(300);
  await h.$eval('#dice-buttons .dice-btn', el => el.click());
  await sleep(1500);
  await scan(h, 'room, host, after a roll');
  const roomKey = (await text(h, '#room-key-value')).trim();

  // A guest
  const g = await newPage(browser, 'guest');
  g.on('request', r => { if (!r.url().startsWith(BASE) && !r.url().startsWith('data:')) elsewhere.push(r.url()); });
  await g.type('#quick-nickname', 'Ghoul');
  await g.type('#quick-room-key', roomKey);
  await click(g, '#quick-join-btn');
  await g.waitForSelector('#dice-buttons .dice-btn');
  check('T8 the guest is told they are in the room, in a whole sentence', await waitToast(g, 'Ви в кімнаті «Audit Room»'), await lastToast(g));
  await sleep(500);
  await scan(g, 'room, guest');
  await scan(h, 'room, host, guest joined');
  await click(g, '#characters-tab');
  await g.waitForFunction(() => document.querySelector('#character-list')?.textContent.includes('Ghoul'), { timeout: 5000 });
  await g.evaluate(() => document.querySelector('.character-list-item').click());
  await g.waitForSelector('#character-sheet-container .char-name-input');
  await sleep(500);
  const sheet = await g.evaluate(() => ({
    upload: document.querySelector('.upload-portrait-btn')?.textContent,
    start: document.querySelector('.derived-note')?.textContent
  }));
  check('T9 the sheet\'s portrait button and starting sanity are in Ukrainian', sheet.upload === 'Завантажити портрет' && sheet.start === '(Початковий: 50)', JSON.stringify(sheet));
  await scan(g, 'cards, guest sheet');
  // Armour description cleared: saved as the Ukrainian "none"
  await g.$eval('input[data-combat="armor-desc"]', el => { el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true })); });
  await g.$eval('.save-character-btn', el => el.click());
  await sleep(1000);
  check('T10 a cleared armour description is saved as "Немає"', await g.$eval('input[data-combat="armor-desc"]', el => el.value) === 'Немає');
  await scan(g, 'cards, guest sheet saved');

  // Dice only for the host: the guest's roll is refused, in Ukrainian
  await h.$eval('#toggle-dice-permission-btn', el => el.click());
  await sleep(500);
  await scan(h, 'room, host, dice locked');
  await click(g, '#scenes-tab');
  await g.evaluate(() => document.querySelector('#dice-buttons .dice-btn')?.click());
  check('T11 a refused roll is told in Ukrainian', await waitToast(g, 'Зараз кидати кубики може лише Хранитель', 3000), await lastToast(g));
  await scan(g, 'room, guest, dice locked');

  // The host's cards: an NPC
  await click(h, '#characters-tab');
  await h.waitForFunction(() => document.querySelector('#character-list')?.textContent.includes('Ghoul'), { timeout: 5000 });
  await scan(h, 'cards, host list');
  h.promptAnswers.push('Deep One');
  await click(h, '#character-list .add-character-btn');
  await h.waitForFunction(() => document.querySelector('#character-sheet-container .char-name-input')?.value === 'Deep One', { timeout: 5000 });
  await sleep(500);
  await scan(h, 'cards, host NPC sheet');
  await h.$eval('#character-sheet-container .char-name-input', el => { el.value = 'Deep One!'; el.dispatchEvent(new Event('input', { bubbles: true })); });
  await h.evaluate(() => document.querySelector('.character-list-item:not(.active)')?.click());
  await sleep(500);
  await scan(h, 'cards, host switching with unsaved changes');

  await click(h, '#leave-room-btn');
  await sleep(800);
  await scan(h, 'rooms page after leaving');
  check('C3 no page asked another site for anything', elsewhere.length === 0, JSON.stringify(elsewhere.slice(0, 5)));
  await g.close();
  await h.close();
} catch (e) {
  crash(e);
} finally {
  await browser.close();
  await stopServer();
}

console.log(`\nEnglish texts found: ${found.size}`);
for (const [t, screens] of [...found].sort()) console.log(`- ${JSON.stringify(t)}  <=  ${[...screens].join('; ')}`);
check('A1 no English text is left on any screen', found.size === 0, [...found.keys()].join(' | '));

await finish();
