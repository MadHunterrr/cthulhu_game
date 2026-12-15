// ---------- the character sheet on narrow screens ----------
// Run: node tests/browser/phone-sheet.test.js

// Where the cards area's parts are, and what sticks out of the sheet
import {
  sleep, check, crash, finish, startServer, stopServer, api, launchBrowser,
  newPage, click, text, waitText, clickRoomJoin
} from '../helpers/harness.js';

const measure = (page, W) => page.evaluate((W) => {
  const rect = (el) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }; };
  const area = document.getElementById('characters-area');
  const list = document.querySelector('.character-list-sidebar');
  const container = document.getElementById('character-sheet-container');
  const cr = rect(container);
  const name = (el) => `${el.tagName.toLowerCase()}.${(el.className || '').toString().trim().split(/\s+/).join('.')}`;
  const outside = [];
  for (const el of container.querySelectorAll('*')) {
    if (el.closest('.weapon-table') && !el.classList.contains('weapon-table')) continue; // scrolls sideways on purpose
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    if (r.right > cr.right + 0.5 || r.left < cr.left - 0.5) outside.push(`${name(el)} ${Math.round(r.left)}..${Math.round(r.right)}`);
  }
  const overlap = (a, b) => Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  const covered = [];
  for (const item of container.querySelectorAll('.skill-array-item')) {
    // The name: a label, or the button that rolls its check (rollLabel in characterSheet.js)
    const label = item.querySelector(':scope > label, :scope > .roll-btn');
    const field = item.querySelector('.skill-specialty');
    // The label's text, not its box: a label squeezed narrower than its text is covered too
    const range = document.createRange(); range.selectNodeContents(label);
    if (overlap(range.getBoundingClientRect(), field.getBoundingClientRect()) > 1) covered.push(label.textContent.trim());
  }
  for (const item of container.querySelectorAll('.derived-item, .characteristic-item')) {
    const label = item.querySelector('label, .roll-btn');
    const range = document.createRange(); range.selectNodeContents(label);
    const input = item.querySelector('input');
    if (overlap(range.getBoundingClientRect(), input.getBoundingClientRect()) > 1) covered.push(label.textContent.trim());
  }
  const table = container.querySelector('.weapon-table');
  const items = [...document.querySelectorAll('#character-list .character-list-item, #character-list .add-character-btn')].map(rect);
  return {
    W,
    pageScroll: document.documentElement.scrollWidth,
    area: rect(area), list: rect(list), container: cr,
    containerScroll: container.scrollWidth, containerClient: container.clientWidth,
    outside, covered,
    table: table ? { scroll: table.scrollWidth, client: table.clientWidth, overflowX: getComputedStyle(table).overflowX } : null,
    addWeapon: (() => { const b = container.querySelector('.add-weapon-btn'); return b ? rect(b) : null; })(),
    minCharInput: Math.min(...[...container.querySelectorAll('.characteristic-item input')].map(i => i.getBoundingClientRect().width)),
    nameInput: rect(container.querySelector('.char-name-input')),
    // Each "+ Add ..." skill button: drawn as a dashed button across its group, the group kept in one column
    addSkill: [...container.querySelectorAll('.skill-array-group')].map(group => {
      const g = group.getBoundingClientRect();
      const btn = group.querySelector('.add-skill-btn');
      const b = btn.getBoundingClientRect();
      const s = getComputedStyle(btn);
      const lefts = [...group.children].map(el => el.getBoundingClientRect().left);
      return {
        skill: btn.dataset.skill,
        fits: b.left >= g.left - 0.5 && b.right <= g.right + 0.5 && b.bottom <= g.bottom + 0.5,
        fullWidth: Math.abs(b.width - g.width) <= 1,
        styled: s.borderStyle === 'dashed' && s.backgroundColor === 'rgba(0, 0, 0, 0)',
        oneColumn: lefts.every(l => Math.abs(l - lefts[0]) <= 1)
      };
    }),
    listItems: items
  };
}, W);


async function login(page, name) {
  await click(page, '#show-auth-btn');
  await page.type('#login-username', name);
  await page.type('#login-password', 'secret123');
  await click(page, '#login-btn');
  await page.waitForSelector('#main-section:not(.hidden)');
}

async function openCard(page, who) {
  await click(page, '#characters-tab');
  await page.waitForFunction(n => document.querySelector('#character-list')?.textContent.includes(n), { timeout: 5000 }, who);
  await page.evaluate(n => [...document.querySelectorAll('.character-list-item')].find(el => el.textContent.includes(n)).click(), who);
  await page.waitForFunction(n => document.querySelector('#character-sheet-container .char-name-input')?.value === n, { timeout: 5000 }, who);
  await sleep(300);
}

async function joinAsGuest(browser, label, width, nickname, roomKey, mobile = true) {
  const g = await newPage(browser, label);
  await g.setViewport(mobile ? { width, height: 800, isMobile: true, hasTouch: true } : { width, height: 900 });
  await g.reload({ waitUntil: 'networkidle0' });
  await g.type('#quick-nickname', nickname);
  await g.type('#quick-room-key', roomKey);
  await click(g, '#quick-join-btn');
  await g.waitForSelector('#dice-buttons .dice-btn');
  return g;
}

// A real tap at an element's centre, once it is scrolled to the middle of the screen
async function tap(page, sel) {
  const box = await page.$eval(sel, el => {
    el.scrollIntoView({ block: 'center', inline: 'nearest' });
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, onTop: el === hit || el.contains(hit) };
  });
  await sleep(100);
  if (box.onTop) await page.touchscreen.tap(box.x, box.y);
  return box.onTop;
}

// Saving shows "✓ Saved" on the button; the reopened card then shows the saved value
const savedMsg = (page) => page.waitForFunction(() => /✓/.test(document.querySelector('#character-sheet-container .save-character-btn')?.textContent || '')
  && document.querySelector('.characteristic-item input[data-char="strength"][data-field="value"]')?.value === '64', { timeout: 5000 }).then(() => true, () => false);

await startServer();
const browser = await launchBrowser();

try {
  await api('POST', '/auth/register', { username: 'keeper', email: 'keeper@test.local', password: 'secret123' });
  const host = await newPage(browser, 'host');
  await login(host, 'keeper');
  await host.type('#new-room-name', 'Card Room');
  await click(host, '#create-room-btn');
  await waitText(host, '#rooms-list', 'Card Room');
  await clickRoomJoin(host, 'Card Room');
  await host.waitForSelector('#dice-buttons .dice-btn');
  const roomKey = (await text(host, '#room-key-value')).trim();

  // ---- phones: a player opens their own card ----
  for (const W of [320, 360, 390, 768]) {
    const nick = `Ghoul${W}`;
    const g = await joinAsGuest(browser, `g${W}`, W, nick, roomKey);
    await openCard(g, nick);
    const m = await measure(g, W);
    const short = { W, area: Math.round(m.area.width), list: [Math.round(m.list.left), Math.round(m.list.width), Math.round(m.list.bottom)], container: [Math.round(m.container.left), Math.round(m.container.width), Math.round(m.container.top)] };
    console.log('measure', JSON.stringify(short));
    check(`P${W}a nothing on the page scrolls sideways`, m.pageScroll <= W, `scrollWidth ${m.pageScroll}`);
    check(`P${W}b the card takes the full width of the cards area`, Math.abs(m.container.width - m.area.width) <= 1 && m.container.width >= W - 85, JSON.stringify(short));
    check(`P${W}c the player list sits above the card`, m.list.bottom <= m.container.top + 0.5 && m.list.height < 160, JSON.stringify(short));
    check(`P${W}d nothing sticks out of the card`, m.outside.length === 0 && m.containerScroll <= m.containerClient, JSON.stringify(m.outside.slice(0, 8)));
    check(`P${W}e no label is covered by its field`, m.covered.length === 0, JSON.stringify(m.covered));
    check(`P${W}f the weapons table scrolls inside the card, its button stays on screen`,
      m.table && (m.table.scroll <= m.table.client || m.table.overflowX === 'auto') && m.addWeapon.right <= m.container.right + 0.5,
      JSON.stringify({ table: m.table, addWeapon: m.addWeapon && Math.round(m.addWeapon.right) }));
    check(`P${W}g the characteristic fields keep room for a number`, m.minCharInput >= 36, `min ${m.minCharInput}`);
    check(`P${W}h the name field is wide enough`, m.nameInput.width >= 180, `width ${m.nameInput.width}`);
    const badAddSkill = m.addSkill.filter(a => !(a.fits && a.fullWidth && a.styled && a.oneColumn));
    check(`P${W}k the "+ Add" skill buttons are dashed, across their group, inside it`, m.addSkill.length >= 3 && badAddSkill.length === 0, JSON.stringify(badAddSkill.slice(0, 3)));

    // Change STR with a real tap and typing: its half follows, and the card saves
    const typed = await tap(g, '.characteristic-item input[data-char="strength"][data-field="value"]');
    await g.keyboard.down('Control'); await g.keyboard.press('KeyA'); await g.keyboard.up('Control');
    await g.keyboard.type('64');
    const half = await g.$eval('.characteristic-item input[data-char="strength"][data-field="half"]', el => el.value);
    check(`P${W}i a tap reaches STR and its half follows what is typed`, typed && half === '32', `onTop ${typed}, half ${half}`);
    const saveTapped = await tap(g, '.save-character-btn');
    check(`P${W}j a tap on "save" saves the card`, saveTapped && await savedMsg(g), `onTop ${saveTapped}`);
    await g.close();
  }

  // ---- a phone host: several cards in the list, and the host's own fields ----
  {
    const W = 390;
    const h = await newPage(browser, 'hostphone');
    await h.setViewport({ width: W, height: 800, isMobile: true, hasTouch: true });
    await h.reload({ waitUntil: 'networkidle0' });
    await login(h, 'keeper');
    await waitText(h, '#rooms-list', 'Card Room');
    await clickRoomJoin(h, 'Card Room');
    await h.waitForSelector('#dice-buttons .dice-btn');
    await click(h, '#characters-tab');
    await h.waitForFunction(() => document.querySelectorAll('#character-list .character-list-item').length >= 4, { timeout: 5000 });
    h.promptAnswers.push('Deep One of the Innsmouth Reef');
    await click(h, '#character-list .add-character-btn');
    await h.waitForFunction(() => document.querySelector('#character-sheet-container .char-name-input')?.value === 'Deep One of the Innsmouth Reef', { timeout: 5000 });
    await sleep(300);
    const m = await measure(h, W);
    const tops = m.listItems.map(r => Math.round(r.top));
    console.log('host list', JSON.stringify({ count: m.listItems.length, tops, list: Math.round(m.list.height) }));
    check('H1 host: the cards form one row above the card, the list stays short', m.listItems.length >= 6 && tops.every(t => Math.abs(t - tops[0]) <= 2) && m.list.height < 160 && m.list.bottom <= m.container.top + 0.5, JSON.stringify({ tops, list: m.list.height }));
    check('H2 host: nothing on the page scrolls sideways', m.pageScroll <= W, `scrollWidth ${m.pageScroll}`);
    check('H3 host: nothing sticks out of the NPC card', m.outside.length === 0, JSON.stringify(m.outside.slice(0, 8)));
    const listScrolls = await h.$eval('#character-list', el => el.scrollWidth > el.clientWidth && getComputedStyle(el).overflowX === 'auto');
    check('H4 host: the list scrolls sideways to reach every card', listScrolls);
    const longName = await h.$eval('#character-list .character-list-item.active', el => el.getBoundingClientRect().width);
    check('H5 host: a long name does not stretch its card', longName <= 220.5, `width ${longName}`);
    const del = await h.$eval('.delete-character-btn', el => { const r = el.getBoundingClientRect(); return r.width > 40 && r.right <= window.innerWidth; });
    check('H6 host: the delete button is on screen', del);
    await h.close();
  }

  // ---- desktop windows ----
  for (const W of [1024, 1200]) {
    const g = await joinAsGuest(browser, `d${W}`, W, `Desk${W}`, roomKey, false);
    await openCard(g, `Desk${W}`);
    const m = await measure(g, W);
    const stacked = m.list.bottom <= m.container.top + 0.5;
    console.log('desktop', W, JSON.stringify({ area: Math.round(m.area.width), container: Math.round(m.container.width), stacked }));
    check(`D${W}a nothing sticks out of the card`, m.outside.length === 0 && m.containerScroll <= m.containerClient, JSON.stringify(m.outside.slice(0, 8)));
    check(`D${W}b no label is covered by its field`, m.covered.length === 0, JSON.stringify(m.covered));
    check(`D${W}c ${W === 1024 ? 'the list goes above the card, which takes the full width' : 'the list stays beside the card'}`,
      W === 1024 ? stacked && Math.abs(m.container.width - m.area.width + 40) <= 1 : !stacked && m.list.right <= m.container.left);
    await g.close();
  }

  // ---- a wide screen: nothing sticks out of the card ----
  {
    const g = await joinAsGuest(browser, 'w1400', 1400, 'Wide', roomKey, false);
    await openCard(g, 'Wide');
    const m = await measure(g, 1400);
    check('W1400 no skill name is covered by its specialty field, nothing sticks out', m.covered.length === 0 && m.outside.length === 0, JSON.stringify({ covered: m.covered, outside: m.outside.slice(0, 5) }));
    const badAddSkill = m.addSkill.filter(a => !(a.fits && a.fullWidth && a.styled && a.oneColumn));
    check('W1400b the "+ Add" skill buttons are dashed, across their group, and no group splits between columns', m.addSkill.length >= 3 && badAddSkill.length === 0, JSON.stringify(badAddSkill.slice(0, 3)));
    await g.close();
  }
} catch (e) {
  crash(e);
} finally {
  await browser.close();
  await stopServer();
}

await finish();
