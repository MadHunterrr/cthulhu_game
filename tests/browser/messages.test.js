// ---------- toasts never stand in the way of the page's buttons ----------
// Run: node tests/browser/messages.test.js
import { io as ioClient } from 'socket.io-client';
import {
  BASE, sleep, check, crash, finish, startServer, stopServer, api,
  launchBrowser, newPage, click, text, waitText, clickRoomJoin
} from '../helpers/harness.js';

const toastTexts = (page) => page.$$eval('#message-container .message', els => els.map(e => e.textContent));
const toastBoxes = (page) => page.$$eval('#message-container .message', els => els.map(e => {
  const r = e.getBoundingClientRect();
  return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, opacity: +getComputedStyle(e).opacity, seeThrough: e.classList.contains('see-through') };
}));
const centerOf = (page, sel) => page.$eval(sel, el => {
  const r = el.getBoundingClientRect();
  return r.width ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
});
const inside = (p, b) => p && p.x >= b.left && p.x <= b.right && p.y >= b.top && p.y <= b.bottom;

async function guestJoins(roomKey, nickname) {
  const res = await fetch(`${BASE}/api/rooms/key/${roomKey}/guest`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ nickname })
  });
  const { guestToken } = await res.json();
  const socket = ioClient(BASE, { auth: { token: guestToken }, transports: ['websocket'], forceNew: true });
  await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('connect_error', reject); });
  await new Promise(resolve => { socket.once('room:state', resolve); socket.emit('room:join', { roomKey }); });
  return socket;
}

await startServer();
const browser = await launchBrowser();
const sockets = [];

try {
  await api('POST', '/auth/register', { username: 'keeper', email: 'keeper@test.local', password: 'secret123' });
  const host = await newPage(browser, 'host');
  await host.setViewport({ width: 1024, height: 768 });
  check('T0 a mouse page counts as a mouse device', await host.evaluate(() => matchMedia('(hover: hover) and (pointer: fine)').matches));
  check('T1 the toasts are announced to screen readers', await host.$eval('#message-container', el => el.getAttribute('aria-live')) === 'polite');

  await click(host, '#show-auth-btn');
  await host.type('#login-username', 'keeper');
  await host.type('#login-password', 'secret123');
  await click(host, '#login-btn');
  await host.waitForSelector('#main-section:not(.hidden)');
  await host.type('#new-room-name', 'Toast Room');
  await click(host, '#create-room-btn');
  await waitText(host, '#rooms-list', 'Toast Room');
  await clickRoomJoin(host, 'Toast Room');
  await host.waitForSelector('#dice-buttons .dice-btn');
  const roomKey = (await text(host, '#room-key-value')).trim();
  await sleep(5500); // earlier toasts gone

  // ===== 1. five players come in: at most three toasts, the newest =====
  for (const name of ['Ghoul', 'Ghast', 'Shoggoth', 'Byakhee', 'Nightgaunt']) sockets.push(await guestJoins(roomKey, name));
  await host.waitForFunction(() => [...document.querySelectorAll('#message-container .message')].some(m => m.textContent.includes('Nightgaunt')), { timeout: 5000 });
  await sleep(400); // slide-in animation
  const shown = await toastTexts(host);
  check('T2 five arrivals: three toasts at most', shown.length === 3, JSON.stringify(shown));
  check('T3 the newest ones stay', shown.length === 3 && shown[0].includes('Shoggoth') && shown[1].includes('Byakhee') && shown[2].includes('Nightgaunt'), JSON.stringify(shown));

  // ===== 2. a real mouse: the button under a toast can be seen and clicked =====
  const boxes = await toastBoxes(host);
  let target = null;
  for (const sel of ['#toggle-editor-btn', '#leave-room-btn', '#logout-btn']) {
    const c = await centerOf(host, sel);
    if (boxes.some(b => inside(c, b))) { target = { sel, c }; break; }
  }
  check('T4 a toast does sit over one of the room\'s buttons', !!target, JSON.stringify(boxes));
  if (target) {
    await host.mouse.move(target.c.x, target.c.y);
    await sleep(300);
    const under = (await toastBoxes(host)).find(b => inside(target.c, b));
    check('T5 the toast under the pointer turns see-through', under?.seeThrough && under.opacity < 0.3, JSON.stringify(under));
    const others = (await toastBoxes(host)).filter(b => !inside(target.c, b));
    check('T6 the others stay as they are', others.every(b => !b.seeThrough && b.opacity > 0.9), JSON.stringify(others));
    await host.mouse.click(target.c.x, target.c.y);
    await sleep(500);
    let reached = false;
    if (target.sel === '#toggle-editor-btn') reached = await host.$eval('#add-scene-btn', el => !el.classList.contains('hidden'));
    else if (target.sel === '#leave-room-btn') reached = await host.$eval('#room-view', el => el.classList.contains('hidden'));
    else reached = await host.$eval('#main-section', el => el.classList.contains('hidden'));
    check(`T7 the click reaches the button under the toast (${target.sel})`, reached);
    await host.mouse.move(5, 700);
    await sleep(300);
    check('T8 pointer gone: no toast is see-through', (await toastBoxes(host)).every(b => !b.seeThrough && b.opacity > 0.9));
    check('T9 clicking did not close the toast (mouse clicks go through)', (await toastTexts(host)).length > 0);
  }

  // ===== 3. the same message twice: one toast =====
  await sleep(5500);
  check('T10 toasts still go after five seconds', (await toastTexts(host)).length === 0, JSON.stringify(await toastTexts(host)));
  if (await host.$eval('#add-scene-btn', el => !el.classList.contains('hidden'))) await click(host, '#toggle-editor-btn');
  await click(host, '#copy-room-key-btn');
  await host.waitForFunction(() => document.querySelectorAll('#message-container .message').length > 0, { timeout: 3000 });
  const firstCopy = await toastTexts(host);
  await sleep(1500);
  await click(host, '#copy-room-key-btn');
  await sleep(300);
  const secondCopy = await toastTexts(host);
  check('T11 the same message again: still one toast', firstCopy.length === 1 && secondCopy.length === 1 && secondCopy[0] === firstCopy[0], JSON.stringify([firstCopy, secondCopy]));
  await sleep(4000); // 5.5 s after the first copy, 4.3 s after the second
  check('T12 and it stays its full time from the second time', (await toastTexts(host)).length === 1);

  // ===== 4. a touch screen: a tap closes the toast, nothing under it is pressed =====
  const phone = await newPage(browser, 'phone');
  await phone.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await phone.reload({ waitUntil: 'networkidle0' });
  check('T13 a touch page does not count as a mouse device', !(await phone.evaluate(() => matchMedia('(hover: hover) and (pointer: fine)').matches)));
  await phone.$eval('#quick-join-btn', el => el.click()); // no nickname: an error toast
  await phone.waitForFunction(() => document.querySelectorAll('#message-container .message').length === 1, { timeout: 3000 });
  await sleep(400); // slide-in animation
  const phoneToast = (await toastBoxes(phone))[0];
  check('T14 the error toast is an alert for screen readers', await phone.$eval('#message-container .message', el => el.getAttribute('role')) === 'alert');
  check('T15 it fits the narrow screen', phoneToast.left >= 0 && phoneToast.right <= 390, JSON.stringify(phoneToast));
  const sectionsBefore = await phone.evaluate(() => ['quick-join-section', 'auth-section', 'main-section'].map(id => document.getElementById(id)?.classList.contains('hidden')));
  await phone.touchscreen.tap((phoneToast.left + phoneToast.right) / 2, (phoneToast.top + phoneToast.bottom) / 2);
  await sleep(300);
  check('T16 a tap closes it', (await toastTexts(phone)).length === 0);
  const sectionsAfter = await phone.evaluate(() => ['quick-join-section', 'auth-section', 'main-section'].map(id => document.getElementById(id)?.classList.contains('hidden')));
  check('T17 and presses nothing under it', JSON.stringify(sectionsBefore) === JSON.stringify(sectionsAfter), JSON.stringify([sectionsBefore, sectionsAfter]));
} catch (e) {
  crash(e);
} finally {
  sockets.forEach(s => s.close());
  await browser.close();
  await stopServer();
}

await finish();
