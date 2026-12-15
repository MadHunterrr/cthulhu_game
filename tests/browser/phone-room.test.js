// ---------- the room's buttons on narrow screens ----------
// Run: node tests/browser/phone-room.test.js
import {
  sleep, check, crash, finish, startServer, stopServer, api, launchBrowser,
  newPage, click, text, waitText, clickRoomJoin
} from '../helpers/harness.js';

const BUTTONS = ['#upload-background-btn', '#toggle-editor-btn', '#delete-room-btn', '#leave-room-btn'];

// Where the visible room buttons are, and whether the page scrolls sideways
const layout = (page) => page.evaluate((sels) => ({
  width: window.innerWidth,
  scrollWidth: document.documentElement.scrollWidth,
  title: (() => { const r = document.getElementById('room-name').getBoundingClientRect(); return { top: r.top, bottom: r.bottom, right: r.right }; })(),
  buttons: sels.map(sel => {
    const el = document.querySelector(sel);
    const r = el.getBoundingClientRect();
    if (!r.width) return null;
    // Is it the element a tap at its centre lands on?
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return { sel, left: r.left, right: r.right, top: r.top, bottom: r.bottom, height: r.height, onTop: el === hit || el.contains(hit) };
  }).filter(Boolean)
}), BUTTONS);

// Against the width the screen was set to: a phone widens its viewport to fit what sticks out
const fits = (l, width = l.width) => l.scrollWidth <= width && l.buttons.every(b => b.left >= 0 && b.right <= width && b.onTop);

async function login(page, name) {
  await click(page, '#show-auth-btn');
  await page.type('#login-username', name);
  await page.type('#login-password', 'secret123');
  await click(page, '#login-btn');
  await page.waitForSelector('#main-section:not(.hidden)');
}

await startServer();
const browser = await launchBrowser();

try {
  await api('POST', '/auth/register', { username: 'keeper', email: 'keeper@test.local', password: 'secret123' });
  const setup = await newPage(browser, 'setup');
  await login(setup, 'keeper');
  await setup.type('#new-room-name', 'Phone Room');
  await click(setup, '#create-room-btn');
  await waitText(setup, '#rooms-list', 'Phone Room');
  await clickRoomJoin(setup, 'Phone Room');
  await setup.waitForSelector('#dice-buttons .dice-btn');
  const roomKey = (await text(setup, '#room-key-value')).trim();
  await setup.close();

  for (const width of [320, 360, 390, 768]) {
    const host = await newPage(browser, `host${width}`);
    await host.setViewport({ width, height: 800, isMobile: true, hasTouch: true });
    await host.reload({ waitUntil: 'networkidle0' });
    await login(host, 'keeper');
    await sleep(5500); // toasts gone
    const roomsPage = await host.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      controls: ['#new-room-name', '#room-world-select', '#create-room-btn'].map(sel => {
        const r = document.querySelector(sel).getBoundingClientRect();
        return { sel, left: Math.round(r.left), right: Math.round(r.right) };
      })
    }));
    check(`M${width}r rooms page: the new room form fits, the button on screen`, roomsPage.scrollWidth <= width && roomsPage.controls.every(c => c.left >= 0 && c.right <= width), JSON.stringify(roomsPage));
    await clickRoomJoin(host, 'Phone Room');
    await host.waitForSelector('#dice-buttons .dice-btn');
    await sleep(5500); // toasts gone

    const view = await layout(host);
    check(`M${width}a host: all four buttons on screen, nothing scrolls sideways`, view.buttons.length === 4 && fits(view, width), JSON.stringify(view));
    const nameField = await host.$eval('#display-name-input', el => Math.round(el.getBoundingClientRect().width));
    check(`M${width}n host: the display name field keeps room to type in`, nameField >= 150, `width ${nameField}`);
    check(`M${width}b host: the buttons sit below the room's name`, view.buttons.every(b => b.top >= view.title.bottom - 1), JSON.stringify({ title: view.title, tops: view.buttons.map(b => b.top) }));
    const canvas = await host.$eval('#scene-canvas', el => { const r = el.getBoundingClientRect(); return { left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width) }; });
    check(`M${width}s host: the scene picture gets most of the screen's width, the subscenes above it`, canvas.width >= width / 2 && canvas.right <= width, JSON.stringify(canvas));

    await click(host, '#toggle-editor-btn');
    await sleep(300);
    const editor = await layout(host);
    check(`M${width}c host in editor mode: still on screen`, editor.buttons.length === 4 && fits(editor, width), JSON.stringify(editor));
    await click(host, '#toggle-editor-btn');

    // A real tap on a button reaches it
    const leave = (await layout(host)).buttons.find(b => b.sel === '#leave-room-btn');
    await host.touchscreen.tap((leave.left + leave.right) / 2, (leave.top + leave.bottom) / 2);
    check(`M${width}d host: a tap on "leave" leaves the room`, await host.waitForFunction(() => document.getElementById('room-view').classList.contains('hidden'), { timeout: 5000 }).then(() => true, () => false));
    await host.close();

    const guest = await newPage(browser, `guest${width}`);
    await guest.setViewport({ width, height: 800, isMobile: true, hasTouch: true });
    await guest.reload({ waitUntil: 'networkidle0' });
    await guest.type('#quick-nickname', `G${width}`);
    await guest.type('#quick-room-key', roomKey);
    await click(guest, '#quick-join-btn');
    await guest.waitForSelector('#dice-buttons .dice-btn');
    await sleep(300);
    const player = await layout(guest);
    check(`M${width}e player: the leave button on screen`, player.buttons.length === 1 && fits(player, width), JSON.stringify(player));
    await guest.close();
  }

  // Wide screens: the buttons stay beside the room's name, as before
  for (const width of [1024, 1400]) {
    const host = await newPage(browser, `wide${width}`);
    await host.setViewport({ width, height: 900 });
    await login(host, 'keeper');
    const formTops = await host.evaluate(() => ['#new-room-name', '#room-world-select', '#create-room-btn'].map(sel => Math.round(document.querySelector(sel).getBoundingClientRect().top)));
    console.log('wide form', width, JSON.stringify(formTops));
    check(`W${width}r wide: the new room form stays on one row`, formTops.every(t => Math.abs(t - formTops[0]) < 10), JSON.stringify(formTops));
    await clickRoomJoin(host, 'Phone Room');
    await host.waitForSelector('#dice-buttons .dice-btn');
    const view = await layout(host);
    console.log('wide', width, JSON.stringify(view.buttons.map(b => [b.sel, Math.round(b.left), Math.round(b.top), Math.round(b.right - b.left), Math.round(b.height)])));
    check(`W${width} wide: the buttons stay beside the room's name`, view.buttons.length === 4 && fits(view) && view.buttons.every(b => b.top < view.title.bottom && b.left >= view.title.right - 1 && Math.abs(b.top - view.buttons[0].top) < b.height / 2), JSON.stringify(view.buttons.map(b => [b.sel, Math.round(b.left), Math.round(b.top), Math.round(b.height)])));
    await host.close();
  }
} catch (e) {
  crash(e);
} finally {
  await browser.close();
  await stopServer();
}

await finish();
