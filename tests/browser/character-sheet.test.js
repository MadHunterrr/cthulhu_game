// ---------- character sheet checks ----------
// Run: node tests/browser/character-sheet.test.js
import {
  BASE, PNG_PATH, sleep, check, crash, finish, startServer, stopServer,
  api, launchBrowser, newPage, click, text, visible, waitText, clickRoomJoin
} from '../helpers/harness.js';

async function typeInto(page, sel, text) {
  await page.$eval(sel, el => { el.scrollIntoView({ block: 'center' }); el.focus(); });
  await page.keyboard.down('Control'); await page.keyboard.press('KeyA'); await page.keyboard.up('Control');
  await page.keyboard.type(text);
}
const val = (page, sel) => page.$eval(sel, el => el.value);
const count = (page, sel) => page.$$eval(sel, els => els.length);
async function openCharacter(page, name) {
  await page.evaluate(n => {
    [...document.querySelectorAll('.character-list-item')].find(el => el.querySelector('.character-name')?.textContent.startsWith(n)).click();
  }, name);
  await sleep(200);
}
// The tab works once the room state has arrived: click until it opens
async function openCharactersTab(page) {
  for (let i = 0; i < 50; i++) {
    await click(page, '#characters-tab');
    if (await page.$eval('#characters-area', el => !el.classList.contains('hidden'))) return;
    await sleep(100);
  }
  throw new Error('characters tab did not open');
}
async function save(page) {
  await click(page, '#character-sheet-container .save-character-btn');
  return page.waitForFunction(() => document.querySelector('#character-sheet-container .save-character-btn')?.textContent.includes('Збережено'), { timeout: 5000 }).then(() => true, () => false);
}

await startServer();
const browser = await launchBrowser();

try {
  // ----- setup: host room + guest -----
  await api('POST', '/auth/register', { username: 'keeper', email: 'keeper@test.local', password: 'secret123' });
  const host = await newPage(browser, 'host');
  host.confirmAnswers = [];
  host.removeAllListeners('dialog');
  host.on('dialog', async d => {
    host.dialogs.push({ type: d.type(), message: d.message() });
    if (d.type() === 'prompt') await d.accept(host.promptAnswers.shift() ?? '');
    else if (d.type() === 'confirm' && host.confirmAnswers.length && host.confirmAnswers.shift() === false) await d.dismiss();
    else await d.accept();
  });
  await click(host, '#show-auth-btn');
  await host.type('#login-username', 'keeper');
  await host.type('#login-password', 'secret123');
  await click(host, '#login-btn');
  await host.waitForSelector('#main-section:not(.hidden)');
  await host.type('#new-room-name', 'Sheet Room');
  await click(host, '#create-room-btn');
  await waitText(host, '#rooms-list', 'Sheet Room');
  await clickRoomJoin(host, 'Sheet Room');
  const roomKey = (await text(host, '#room-key-value')).trim();
  const roomId = await host.evaluate(() => null); // filled from API below

  const guest = await newPage(browser, 'guest');
  guest.confirmAnswers = [];
  guest.removeAllListeners('dialog');
  guest.on('dialog', async d => {
    guest.dialogs.push({ type: d.type(), message: d.message() });
    if (d.type() === 'confirm' && guest.confirmAnswers.length && guest.confirmAnswers.shift() === false) await d.dismiss();
    else await d.accept();
  });
  guest.puts = [];
  guest.on('request', r => {
    if (r.method() === 'PUT' && r.url().includes('/characters/')) guest.puts.push(JSON.parse(r.postData()));
  });
  await guest.type('#quick-nickname', 'Ghoul');
  await guest.type('#quick-room-key', roomKey);
  await click(guest, '#quick-join-btn');
  await guest.waitForSelector('#room-view:not(.hidden)');
  await openCharactersTab(guest);
  await guest.waitForFunction(() => document.querySelector('.char-name-input')?.value === 'Ghoul', { timeout: 8000 });

  // ----- 1. "+", "−" and portrait keep what was typed -----
  await typeInto(guest, 'input[data-info="occupation"]', 'Professor');
  const weaponsBefore = await count(guest, '[data-combat="weapon-name"]');
  await click(guest, '.add-weapon-btn');
  await sleep(150);
  check('S1 "+" weapon keeps the typed occupation', (await val(guest, 'input[data-info="occupation"]')) === 'Professor');
  check('S1b a weapon was added', (await count(guest, '[data-combat="weapon-name"]')) === weaponsBefore + 1);

  await typeInto(guest, `[data-combat="weapon-name"][data-index="${weaponsBefore}"]`, 'Shotgun');
  const gearBefore = await count(guest, '.gear-item');
  await click(guest, '.add-gear-btn');
  await sleep(150);
  check('S2 "+" gear keeps typed weapon and occupation',
    (await val(guest, `[data-combat="weapon-name"][data-index="${weaponsBefore}"]`)) === 'Shotgun' &&
    (await val(guest, 'input[data-info="occupation"]')) === 'Professor');

  await typeInto(guest, 'textarea[data-backstory="personal-desc"]', 'Tall and pale');
  await click(guest, '.remove-gear-btn');
  await sleep(150);
  check('S3 "−" gear keeps typed backstory', (await val(guest, 'textarea[data-backstory="personal-desc"]')) === 'Tall and pale');
  check('S3b gear count back to before', (await count(guest, '.gear-item')) === gearBefore);

  const [chooser] = await Promise.all([guest.waitForFileChooser(), guest.click('.upload-portrait-btn')]);
  await chooser.accept([PNG_PATH]);
  await guest.waitForSelector('img.character-portrait');
  check('S4 portrait upload keeps typed values', (await val(guest, 'input[data-info="occupation"]')) === 'Professor' &&
    (await val(guest, 'textarea[data-backstory="personal-desc"]')) === 'Tall and pale');

  // ----- 2. someone else saves while the guest has unsaved edits -----
  await openCharactersTab(host);
  await host.waitForSelector('.character-list-item');
  await openCharacter(host, 'Ghoul');
  await host.waitForFunction(() => document.querySelector('.char-name-input')?.value === 'Ghoul');
  const hpBefore = await val(guest, 'input[data-derived="hp-current"]');
  await typeInto(host, 'input[data-derived="hp-current"]', '7');
  check('S5 host saves', await save(host));

  const noticeShown = await guest.waitForSelector('.sheet-remote-notice', { timeout: 5000 }).then(() => true, () => false);
  check('S6 guest is told someone else changed the sheet', noticeShown);
  check('S7 guest edits survive the other save', (await val(guest, 'input[data-info="occupation"]')) === 'Professor' &&
    (await val(guest, `[data-combat="weapon-name"][data-index="${weaponsBefore}"]`)) === 'Shotgun');
  check('S8 guest sheet not redrawn under them (HP still old)', (await val(guest, 'input[data-derived="hp-current"]')) === hpBefore);

  guest.puts.length = 0;
  check('S9 guest saves', await save(guest));
  check('S10 after saving the guest sees both: own edits and host HP',
    (await val(guest, 'input[data-info="occupation"]')) === 'Professor' &&
    (await val(guest, 'input[data-derived="hp-current"]')) === '7' &&
    (await val(guest, `[data-combat="weapon-name"][data-index="${weaponsBefore}"]`)) === 'Shotgun' &&
    !!(await guest.$('img.character-portrait')));
  check('S11 notice gone after saving', !(await guest.$('.sheet-remote-notice')));

  const sentPaths = (guest.puts[0]?.changes || []).map(c => c.path.join('.'));
  check('S12 save sends only changes, no whole sheet', guest.puts.length === 1 && !guest.puts[0].characterData && sentPaths.length > 0 && sentPaths.length < 15, JSON.stringify(sentPaths));
  check('S13b gear added then removed is not sent', !sentPaths.includes('possessionsEquipment.gear'), JSON.stringify(sentPaths));
  check('S13 changes hold what the guest edited', ['investigatorInfo.occupation', 'combat.weapons', 'investigatorInfo.portrait', 'backstory.personalDescription.description'].every(p => sentPaths.includes(p)), JSON.stringify(sentPaths));
  check('S14 untouched HP was not sent (host value not overwritten)', !sentPaths.some(p => p.startsWith('derivedAttributes')), JSON.stringify(sentPaths));

  check('S15 host sheet (no edits) follows the guest save', await host.waitForFunction(() => document.querySelector('input[data-info="occupation"]')?.value === 'Professor', { timeout: 5000 }).then(() => true, () => false));

  // ----- 3. both edit the same field -----
  await typeInto(host, 'input[data-info="residence"]', 'Arkham');
  await typeInto(guest, 'input[data-info="residence"]', 'Boston');
  await typeInto(guest, 'textarea[data-backstory="personal-desc"]', 'Scarred');
  check('S16 guest saves first', await save(guest));
  check('S17 host is told, keeps own typing', await host.waitForSelector('.sheet-remote-notice', { timeout: 5000 }).then(() => true, () => false) &&
    (await val(host, 'input[data-info="residence"]')) === 'Arkham');
  check('S18 host saves second', await save(host));
  check('S19 host sees own residence and guest backstory', (await val(host, 'input[data-info="residence"]')) === 'Arkham' &&
    (await val(host, 'textarea[data-backstory="personal-desc"]')) === 'Scarred');
  check('S20 guest (no edits) follows: residence of the last save', await guest.waitForFunction(() => document.querySelector('input[data-info="residence"]')?.value === 'Arkham', { timeout: 5000 }).then(() => true, () => false));

  // ----- 4. guards against losing edits -----
  host.promptAnswers.push('Cultist');
  await click(host, '.add-character-btn');
  await host.waitForFunction(() => document.querySelector('.char-name-input')?.value === 'Cultist');
  await openCharacter(host, 'Ghoul');
  await host.waitForFunction(() => document.querySelector('.char-name-input')?.value === 'Ghoul');
  await typeInto(host, 'input[data-info="occupation"]', 'Doctor');
  let before = host.dialogs.length;
  host.confirmAnswers.push(false);
  await openCharacter(host, 'Cultist');
  check('S21 switching with unsaved edits asks first', host.dialogs.length - before === 1 && host.dialogs.at(-1).type === 'confirm');
  check('S22 "cancel" keeps the sheet and edits', (await val(host, '.char-name-input')) === 'Ghoul' && (await val(host, 'input[data-info="occupation"]')) === 'Doctor');
  before = host.dialogs.length;
  await openCharacter(host, 'Ghoul');
  check('S23 clicking the open character keeps edits, no prompt', host.dialogs.length === before && (await val(host, 'input[data-info="occupation"]')) === 'Doctor');
  host.confirmAnswers.push(true);
  await openCharacter(host, 'Cultist');
  check('S24 "OK" switches', (await val(host, '.char-name-input')) === 'Cultist');

  await typeInto(guest, 'input[data-info="occupation"]', 'Prof2');
  before = guest.dialogs.length;
  guest.confirmAnswers.push(false);
  await click(guest, '#leave-room-btn');
  await sleep(200);
  check('S25 leaving with unsaved edits asks, cancel stays', guest.dialogs.length - before === 1 && await visible(guest, '#room-view') && (await val(guest, 'input[data-info="occupation"]')) === 'Prof2');
  check('S26 guest saves', await save(guest));
  guest.puts.length = 0;
  check('S27 save without changes says saved', await save(guest));
  check('S28 ... and sends nothing', guest.puts.length === 0);

  // ----- 5. server rules for change lists -----
  const guestToken = await guest.evaluate(() => Object.entries(localStorage).find(([k]) => k.startsWith('guestToken:'))[1]);
  const hostToken = await host.evaluate(() => localStorage.getItem('token'));
  const rooms = await (await fetch(`${BASE}/api/rooms/my-rooms`, { headers: { Authorization: `Bearer ${hostToken}` } })).json();
  const room = rooms.rooms.find(r => r.name === 'Sheet Room');
  const chars = async () => (await (await fetch(`${BASE}/api/rooms/${room.id}/characters`, { headers: { Authorization: `Bearer ${hostToken}` } })).json()).characters;
  const ghoul = (await chars()).find(c => c.character_data.investigatorInfo.name === 'Ghoul');
  const put = (token, body) => fetch(`${BASE}/api/rooms/${room.id}/characters/${ghoul.id}`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body)
  });

  await put(hostToken, { changes: [{ path: ['notes', 'keeperNotes'], value: 'secret' }, { path: ['investigatorInfo', 'status'], value: 'insane' }] });
  const r1 = await put(guestToken, { changes: [
    { path: ['investigatorInfo', 'name'], value: 'Renamed' },
    { path: ['investigatorInfo', 'status'], value: 'alive' },
    { path: ['notes', 'keeperNotes'], value: 'hacked' },
    { path: ['notes', 'investigatorNotes'], value: 'mine' }
  ] });
  const afterGuest = (await chars()).find(c => c.id === ghoul.id).character_data;
  check('R1 player patch accepted', r1.status === 200);
  check('R2 player cannot rename, change status or keeper notes via changes',
    afterGuest.investigatorInfo.name === 'Ghoul' && afterGuest.investigatorInfo.status === 'insane' && afterGuest.notes.keeperNotes === 'secret');
  check('R3 player own notes saved', afterGuest.notes.investigatorNotes === 'mine');
  const guestView = await (await put(guestToken, { changes: [{ path: ['notes', 'investigatorNotes'], value: 'mine2' }] })).json();
  check('R4 player response has no keeper notes', guestView.character && guestView.character.character_data.notes?.keeperNotes === undefined);

  const bad = async (body) => (await put(hostToken, body)).status;
  check('R5 __proto__ path rejected', await bad({ changes: [{ path: ['__proto__', 'polluted'], value: 1 }] }) === 400);
  check('R6 constructor path rejected', await bad({ changes: [{ path: ['constructor', 'prototype', 'x'], value: 1 }] }) === 400);
  check('R7 empty list rejected', await bad({ changes: [] }) === 400);
  check('R8 empty path rejected', await bad({ changes: [{ path: [], value: 1 }] }) === 400);
  check('R9 missing value rejected', await bad({ changes: [{ path: ['a'] }] }) === 400);
  check('R10 non-string key rejected', await bad({ changes: [{ path: ['a', 5], value: 1 }] }) === 400);
  check('R11 too deep rejected', await bad({ changes: [{ path: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'], value: 1 }] }) === 400);
  check('R12 not an array rejected', await bad({ changes: { path: ['a'], value: 1 } }) === 400);
  check('R13 no prototype pollution', ({}).polluted === undefined);

  // 12 saves at once, each to a different field: none may be lost
  const results = await Promise.all(Array.from({ length: 12 }, (_, i) =>
    put(i % 2 ? hostToken : guestToken, { changes: [{ path: ['backstory', `parallel${i}`], value: i }] })));
  const backstory = (await chars()).find(c => c.id === ghoul.id).character_data.backstory;
  check('R14 parallel saves all succeed', results.every(r => r.status === 200), results.map(r => r.status).join(','));
  check('R15 parallel saves to different fields are all kept', Array.from({ length: 12 }, (_, i) => backstory[`parallel${i}`] === i).every(Boolean), JSON.stringify(backstory));

  const updates = (await chars()).find(c => c.id === ghoul.id);
  check('R16 updated_at advances', Date.parse(updates.updated_at) >= Date.parse(ghoul.updated_at));

  // Whole-sheet saves (characterData) still work for the host
  const full = structuredClone(updates.character_data);
  full.investigatorInfo.occupation = 'Replaced';
  const r2 = await put(hostToken, { characterData: full });
  check('R17 whole-sheet save still works', r2.status === 200 && (await chars()).find(c => c.id === ghoul.id).character_data.investigatorInfo.occupation === 'Replaced');
} catch (e) {
  crash(e);
} finally {
  await browser.close();
  await stopServer();
}

await finish();
