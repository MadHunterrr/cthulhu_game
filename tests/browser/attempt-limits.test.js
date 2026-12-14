// Attempt limits (login, registration, room keys) and the JWT secret check: starts its own
// servers, with and without TRUST_PROXY.
// Run: node tests/browser/attempt-limits.test.js
import { io } from 'socket.io-client';
import {
  BASE, sleep, check, crash, finish, startServer, stopServer, serverOutput,
  runRefused, launchBrowser
} from '../helpers/harness.js';

async function req(method, path, { body, token, ip } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (ip) headers['X-Forwarded-For'] = ip;
  const res = await fetch(`${BASE}/api${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data, retryAfterHeader: res.headers.get('retry-after') };
}
const login = (username, password, ip) => req('POST', '/auth/login', { body: { username, password }, ip });
const register = (name, ip) => req('POST', '/auth/register', { body: { username: name, email: `${name}@test.local`, password: 'secret123' }, ip });

function connect(token, ip) {
  const socket = io(BASE, { auth: { token }, transports: ['websocket'], forceNew: true, extraHeaders: ip ? { 'x-forwarded-for': ip } : {} });
  return new Promise((resolve, reject) => {
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', reject);
  });
}
// Sends room:join and returns what came back first: { state } or { error }
function joinByKey(socket, roomKey) {
  return new Promise(resolve => {
    const done = (result) => { socket.off('room:state', onState); socket.off('error', onError); resolve(result); };
    const onState = (state) => done({ state });
    const onError = (error) => done({ error });
    socket.on('room:state', onState);
    socket.on('error', onError);
    socket.emit('room:join', { roomKey });
    setTimeout(() => done({ timeout: true }), 5000);
  });
}

const statuses = (list) => list.reduce((acc, r) => { acc[r.status] = (acc[r.status] || 0) + 1; return acc; }, {});

try {
  // ===== 0. the server refuses a missing, example or short secret =====
  const noSecret = await runRefused({ JWT_SECRET: '' });
  check('S1 no secret: refuses to start, right away', noSecret.code === 1 && noSecret.output.includes('JWT_SECRET is not set') && noSecret.ms < 5000, JSON.stringify({ code: noSecret.code, ms: noSecret.ms }));
  const example = await runRefused({ JWT_SECRET: 'your-super-secret-jwt-key-change-this-in-production' });
  check('S2 example secret: refuses to start', example.code === 1 && example.output.includes('still the example value'));
  const short = await runRefused({ JWT_SECRET: 'x'.repeat(31) });
  check('S3 31-character secret: refuses to start', short.code === 1 && short.output.includes('shorter than 32'));
  check('S4 the message says how to make one', short.output.includes('randomBytes(48)'));
  check('S5 nothing else ran (no database connection)', !noSecret.output.includes('Database connected') && !short.output.includes('Server running'));
  await startServer({ JWT_SECRET: 'y'.repeat(32) });
  check('S6 32-character secret: starts', true);
  await stopServer();

  // ===== 1. behind one proxy: X-Forwarded-For names the client =====
  await startServer({ TRUST_PROXY: '1' });
  check('P0 register works', (await register('victim', '10.9.0.1')).status === 201);
  await register('other', '10.9.0.1');

  const wrong = [];
  for (let i = 0; i < 5; i++) wrong.push(await login('victim', 'bad-guess', '10.0.0.1'));
  check('L1 five wrong passwords: 401 each', wrong.every(r => r.status === 401 && r.data.error === 'Invalid username or password'), JSON.stringify(statuses(wrong)));
  const sixth = await login('victim', 'secret123', '10.0.0.1');
  check('L2 then even the right password: 429', sixth.status === 429 && sixth.data.code === 'TOO_MANY_ATTEMPTS' && !sixth.data.token, JSON.stringify(sixth));
  check('L3 it says how long to wait', Number(sixth.retryAfterHeader) > 800 && Number(sixth.retryAfterHeader) <= 900 && sixth.data.retryAfter === Number(sixth.retryAfterHeader) && /15 min/.test(sixth.data.error), JSON.stringify(sixth));
  check('L4 another account from that address still signs in', (await login('other', 'secret123', '10.0.0.1')).status === 200);
  check('L5 the same account from another address still signs in', (await login('victim', 'secret123', '10.0.0.2')).status === 200);

  // Address limit: 20 wrong passwords for any accounts. 10.0.0.1 has 5 counted so far.
  const spray = [];
  for (let i = 0; i < 15; i++) spray.push(await login(`nobody${i}`, 'bad-guess', '10.0.0.1'));
  check('L6 wrong passwords for other names count up to 20', spray.every(r => r.status === 401), JSON.stringify(statuses(spray)));
  check('L7 then the address waits, whatever the account', (await login('other', 'secret123', '10.0.0.1')).status === 429 && (await login('nobody99', 'x', '10.0.0.1')).status === 429);

  // A right password clears the account's mistakes
  const before = [];
  for (let i = 0; i < 4; i++) before.push(await login('victim', 'bad-guess', '10.0.0.3'));
  const right = await login('victim', 'secret123', '10.0.0.3');
  const after = [];
  for (let i = 0; i < 4; i++) after.push(await login('victim', 'bad-guess', '10.0.0.3'));
  check('L8 the right password clears earlier mistakes', right.status === 200 && [...before, ...after].every(r => r.status === 401), JSON.stringify(statuses([...before, ...after])));

  // Guesses sent all at once
  const burst = await Promise.all(Array.from({ length: 30 }, () => login('victim', 'bad-guess', '10.0.0.4')));
  check('L9 30 guesses at once: only 5 are checked', statuses(burst)[401] === 5 && statuses(burst)[429] === 25, JSON.stringify(statuses(burst)));

  // IPv6: one /64 network is one client
  const v6 = [];
  for (let i = 0; i < 5; i++) v6.push(await login('victim', 'bad-guess', `2001:db8:1:2::${i + 1}`));
  check('L10 IPv6: another address in the same /64 waits too', v6.every(r => r.status === 401) && (await login('victim', 'secret123', '2001:db8:1:2:ffff::9')).status === 429);
  check('L11 IPv6: another /64 does not', (await login('victim', 'secret123', '2001:db8:1:3::1')).status === 200);

  // Only the address our proxy added counts: what the client wrote before it is ignored
  for (let i = 0; i < 5; i++) await login('victim', 'bad-guess', `6.6.6.${i}, 10.0.0.5`);
  check('L12 a made-up X-Forwarded-For start does not get around it', (await login('victim', 'secret123', '7.7.7.7, 10.0.0.5')).status === 429);

  // Unknown names: same answer, and about as slow as a wrong password
  const time = async (username, ip) => { const t = Date.now(); const r = await login(username, 'bad-guess', ip); return { ms: Date.now() - t, r }; };
  const unknown = [];
  const known = [];
  for (let i = 0; i < 3; i++) {
    unknown.push(await time(`ghost${i}`, `10.0.1.${i}`));
    known.push(await time('victim', `10.0.2.${i}`));
  }
  const median = (list) => list.map(x => x.ms).sort((a, b) => a - b)[1];
  check('L13 unknown name: same answer as a wrong password', unknown.every(x => x.r.status === 401 && x.r.data.error === 'Invalid username or password'));
  check('L14 unknown name: checked as long as a wrong password', median(unknown) >= median(known) * 0.5, `unknown ${median(unknown)}ms, known ${median(known)}ms`);

  check('L15 a user name that is not a string: 400', (await req('POST', '/auth/login', { body: { username: { $ne: '' }, password: 'x' }, ip: '10.0.3.1' })).status === 400);
  check('L16 a user name too long to exist: 401', (await login('v'.repeat(51), 'x', '10.0.3.1')).status === 401);

  // Registrations: 20 an hour per address
  const regs = [];
  for (let i = 0; i < 20; i++) regs.push(await register(`reg${i}`, '10.1.0.1'));
  check('R1 twenty registrations from one address', regs.every(r => r.status === 201), JSON.stringify(statuses(regs)));
  const reg21 = await register('reg20', '10.1.0.1');
  check('R2 the 21st: 429', reg21.status === 429 && reg21.data.code === 'TOO_MANY_ATTEMPTS');
  check('R3 another address still registers', (await register('reg21', '10.1.0.2')).status === 201);

  // Room keys
  const hostToken = (await login('other', 'secret123', '10.9.0.2')).data.token;
  const room = (await req('POST', '/rooms', { token: hostToken, body: { name: 'Keyed' }, ip: '10.9.0.2' })).data.room;
  check('K0 room keys: 8 characters from the unambiguous alphabet', /^[A-HJ-NP-Z2-9]{8}$/.test(room.unique_key), room.unique_key);
  const guesses = [];
  for (let i = 0; i < 20; i++) guesses.push(await req('POST', `/rooms/key/ZZZZZZ${String(i).padStart(2, '2')}/guest`, { body: { nickname: 'Guess' }, ip: '10.2.0.1' }));
  check('K1 twenty wrong keys: 404 each', guesses.every(r => r.status === 404), JSON.stringify(statuses(guesses)));
  const keyBlocked = await req('POST', `/rooms/key/${room.unique_key}/guest`, { body: { nickname: 'Guess' }, ip: '10.2.0.1' });
  check('K2 then even the right key: 429', keyBlocked.status === 429 && keyBlocked.data.code === 'TOO_MANY_ATTEMPTS' && !keyBlocked.data.guestToken);
  check('K3 the room lookup by key waits too', (await req('GET', `/rooms/key/${room.unique_key}`, { ip: '10.2.0.1' })).status === 429);
  check('K4 a bad nickname is not a key guess', (await req('POST', `/rooms/key/${room.unique_key}/guest`, { body: { nickname: '' }, ip: '10.2.0.1' })).status === 400);

  const rightJoins = [];
  for (let i = 0; i < 25; i++) rightJoins.push(await req('POST', `/rooms/key/${room.unique_key}/guest`, { body: { nickname: `Guest${i}` }, ip: '10.2.0.2' }));
  check('K5 right keys do not count (25 guests from one address)', rightJoins.every(r => r.status === 200), JSON.stringify(statuses(rightJoins)));
  check('K6 nickname taken: not a key guess either', (await req('POST', `/rooms/key/${room.unique_key}/guest`, { body: { nickname: 'Guest0' }, ip: '10.2.0.2' })).status === 409);
  const lookups = [];
  for (let i = 0; i < 20; i++) lookups.push(await req('GET', `/rooms/key/YYYYYY${String(i).padStart(2, '2')}`, { ip: '10.2.0.2' }));
  check('K7 wrong lookups count from the same 20', lookups.every(r => r.status === 404) && (await req('GET', `/rooms/key/${room.unique_key}`, { ip: '10.2.0.2' })).status === 429);

  const strangerToken = (await login('reg0', 'secret123', '10.9.0.3')).data.token;
  const joins = [];
  for (let i = 0; i < 20; i++) joins.push(await req('POST', `/rooms/${room.id}/join`, { token: strangerToken, body: { roomKey: 'AAAAAAAA' }, ip: '10.2.0.3' }));
  check('K8 joining by id with a wrong key: 403 each', joins.every(r => r.status === 403), JSON.stringify(statuses(joins)));
  check('K9 then 429, even with the right key', (await req('POST', `/rooms/${room.id}/join`, { token: strangerToken, body: { roomKey: room.unique_key }, ip: '10.2.0.3' })).status === 429);
  check('K10 the right key from another address joins', (await req('POST', `/rooms/${room.id}/join`, { token: strangerToken, body: { roomKey: room.unique_key }, ip: '10.2.0.4' })).status === 200);
  check('K11 a participant rejoining needs no key and is not limited', (await req('POST', `/rooms/${room.id}/join`, { token: strangerToken, body: {}, ip: '10.2.0.3' })).status === 200);

  // Socket: a registered user's room:join by key
  const reg1Token = (await login('reg1', 'secret123', '10.9.0.4')).data.token;
  const userSocket = await connect(reg1Token, '10.2.0.5');
  const socketGuesses = [];
  for (let i = 0; i < 20; i++) socketGuesses.push(await joinByKey(userSocket, `XXXXXX${String(i).padStart(2, '2')}`));
  check('K12 socket: twenty wrong keys', socketGuesses.every(r => r.error?.message === 'Invalid room key'), JSON.stringify(socketGuesses.slice(-1)));
  const socketBlocked = await joinByKey(userSocket, room.unique_key);
  check('K13 socket: then even the right key is refused, with a code', socketBlocked.error?.code === 'TOO_MANY_ATTEMPTS' && socketBlocked.error.retryAfter > 0 && !socketBlocked.state, JSON.stringify(socketBlocked));
  const otherSocket = await connect(reg1Token, '10.2.0.6');
  check('K14 socket: the right key from another address gets the room', !!(await joinByKey(otherSocket, room.unique_key)).state);
  userSocket.close();
  otherSocket.close();

  // Socket: a guest only ever joins its own room, so it needs no limit, and learns nothing
  const guest = rightJoins[0].data;
  const roomB = (await req('POST', '/rooms', { token: hostToken, body: { name: 'Other' }, ip: '10.9.0.2' })).data.room;
  const guestSocket = await connect(guest.guestToken, '10.2.0.1'); // the address that is out of key attempts
  check('K15 guest socket: rejoins its room although its address is out of key attempts', !!(await joinByKey(guestSocket, room.unique_key)).state);
  const otherRoom = await joinByKey(guestSocket, roomB.unique_key);
  const noRoom = await joinByKey(guestSocket, 'QQQQQQQQ');
  check('K16 guest socket: another room\'s key and no room\'s key get the same answer', otherRoom.error?.message === 'Access denied to this room' && noRoom.error?.message === 'Access denied to this room', JSON.stringify([otherRoom, noRoom]));
  guestSocket.close();
  await stopServer();

  // ===== 2. without TRUST_PROXY, X-Forwarded-For is ignored =====
  await startServer({});
  for (let i = 0; i < 5; i++) await login('victim', 'bad-guess', `10.3.0.${i}`);
  check('X1 without TRUST_PROXY a made-up X-Forwarded-For does not help', (await login('victim', 'secret123', '10.3.0.99')).status === 429);
  await sleep(200);
  const warnings = serverOutput().split('X-Forwarded-For, but TRUST_PROXY is not set').length - 1;
  check('X2 the server warns about it once', warnings === 1, `warnings: ${warnings}`);
  await stopServer();

  // ===== 3. what a player sees =====
  await startServer({});
  await register('keeper', null);
  const keeperToken = (await login('keeper', 'secret123')).data.token;
  const uiRoom = (await req('POST', '/rooms', { token: keeperToken, body: { name: 'Seen' } })).data.room;

  const browser = await launchBrowser();
  const pageErrors = [];
  const newPage = async () => {
    const page = await browser.newPage();
    await page.setViewport({ width: 1400, height: 1100 });
    page.on('pageerror', e => pageErrors.push(e.message));
    await page.evaluateOnNewDocument(() => {
      window.__msgs = [];
      new MutationObserver(records => records.forEach(r => r.addedNodes.forEach(n => {
        if (n.classList?.contains('message') && n.parentElement?.id === 'message-container') window.__msgs.push(n.textContent);
      }))).observe(document, { childList: true, subtree: true });
      // Keeps the client's sockets reachable, to drop the connection
      window.__sockets = [];
      let realIo;
      Object.defineProperty(window, 'io', {
        configurable: true,
        get() { return realIo; },
        set(value) {
          realIo = Object.assign((...args) => { const s = value(...args); window.__sockets.push(s); return s; }, value);
        }
      });
    });
    await page.goto(BASE, { waitUntil: 'networkidle0' });
    return page;
  };
  const nextMsg = async (page, action) => {
    const n = await page.evaluate(() => window.__msgs.length);
    await action();
    await page.waitForFunction(k => window.__msgs.length > k, { timeout: 5000 }, n);
    return page.evaluate(() => window.__msgs.at(-1));
  };

  try {
    // A guest in the room before anyone runs out of key attempts
    const guestPage = await newPage();
    await guestPage.type('#quick-nickname', 'Ghoul');
    await guestPage.type('#quick-room-key', uiRoom.unique_key);
    await guestPage.$eval('#quick-join-btn', el => el.click());
    await guestPage.waitForSelector('#dice-buttons .dice-btn', { timeout: 8000 });

    // Someone at the same address uses up the key attempts
    for (let i = 0; i < 20; i++) await req('GET', `/rooms/key/WWWWWW${String(i).padStart(2, '2')}`);

    // The guest's connection drops: on reconnect the client joins again with the room key
    await guestPage.evaluate(() => {
      window.__states = 0;
      const socket = window.__sockets.at(-1);
      socket.on('room:state', () => { window.__states++; });
      socket.io.engine.close();
    });
    const rejoined = await guestPage.waitForFunction(() => window.__states > 0, { timeout: 10000 }).then(() => true, () => false);
    const guestMsgs = await guestPage.evaluate(() => window.__msgs);
    check('B1 a guest whose connection dropped gets its room back', rejoined && !guestMsgs.some(m => /Забагато/.test(m)), JSON.stringify(guestMsgs));

    // A new guest from that address cannot join until the wait is over
    const page = await newPage();
    await page.type('#quick-nickname', 'Ghast');
    await page.type('#quick-room-key', uiRoom.unique_key);
    const joinMsg = await nextMsg(page, () => page.$eval('#quick-join-btn', el => el.click()));
    check('B2 quick join out of key attempts: says so, in Ukrainian', /Забагато спроб/.test(joinMsg) && /15 хв/.test(joinMsg), joinMsg);
    check('B3 and stays out of the room', await page.$eval('#room-view', el => el.classList.contains('hidden')));

    // Wrong passwords in the login form
    await page.$eval('#show-auth-btn', el => el.click());
    const loginWith = (password) => nextMsg(page, () => page.evaluate(pw => {
      document.getElementById('login-username').value = 'keeper';
      document.getElementById('login-password').value = pw;
      document.getElementById('login-btn').click();
    }, password));
    for (let i = 0; i < 5; i++) await loginWith('bad-guess');
    const loginMsg = await loginWith('secret123');
    check('B4 sixth login: too many attempts, in Ukrainian', /Забагато спроб/.test(loginMsg) && /15 хв/.test(loginMsg), loginMsg);
    check('B5 and not signed in', await page.$eval('#main-section', el => el.classList.contains('hidden')));
  } finally {
    await browser.close();
  }
  check('B6 no page errors', pageErrors.length === 0, JSON.stringify(pageErrors));
  await stopServer();
} catch (e) {
  crash(e);
}

await finish();
