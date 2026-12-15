// Dice history: whoever enters a room sees its latest rolls, guests' included; the host's
// "clear" clears them for good; a database error never stops a roll or the room.
// Run: node tests/browser/dice-history.test.js
import { io } from 'socket.io-client';
import {
  BASE, sleep, check, crash, finish, sql, startServer, launchBrowser, newPage, click
} from '../helpers/harness.js';

async function req(method, path, { body, token } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${BASE}/api${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}
const account = async (username) => {
  await req('POST', '/auth/register', { body: { username, email: `${username}@test.local`, password: 'secret123' } });
  return (await req('POST', '/auth/login', { body: { username, password: 'secret123' } })).data.token;
};

const connect = (token) => new Promise((resolve, reject) => {
  const socket = io(BASE, { auth: { token }, transports: ['websocket'], forceNew: true, reconnection: false });
  socket.once('connect', () => resolve(socket));
  socket.once('connect_error', reject);
});
const next = (socket, event, ms = 5000) => new Promise((resolve) => {
  const timer = setTimeout(() => { socket.off(event, handler); resolve(null); }, ms);
  const handler = (data) => { clearTimeout(timer); resolve(data ?? true); };
  socket.once(event, handler);
});
const join = async (socket, how) => {
  const state = next(socket, 'room:state');
  socket.emit('room:join', how);
  return state;
};
// Rolls and waits for the result everyone gets
// diceType: a button's die ('d20'), or a check ({ kind, value })
const roll = async (socket, roomId, diceType) => {
  const result = next(socket, 'dice:result');
  socket.emit('dice:roll', typeof diceType === 'string' ? { roomId, diceType } : { roomId, check: diceType });
  return result;
};
const until = async (fn, ms = 5000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (await fn()) return true;
  return false;
};
const kept = async (roomId) => Number((await sql('SELECT count(*) AS n FROM dice_rolls WHERE room_id = $1', [roomId]))[0].n);
const brief = (rolls) => (rolls || []).map((r) => `${r.username}:${r.diceType}=${r.result}`);

await startServer();
const browser = await launchBrowser();
const sockets = [];

try {
  const keeperToken = await account('keeper');
  const playerToken = await account('investigator');
  const room = (await req('POST', '/rooms', { token: keeperToken, body: { name: 'Dice Room' } })).data.room;
  const other = (await req('POST', '/rooms', { token: keeperToken, body: { name: 'Other Room' } })).data.room;
  await req('POST', `/rooms/${room.id}/join`, { token: playerToken, body: { roomKey: room.unique_key } });
  const guest = (await req('POST', `/rooms/key/${room.unique_key}/guest`, { body: { nickname: 'Ghoul' } })).data;

  const keeper = await connect(keeperToken);
  const player = await connect(playerToken);
  const ghoul = await connect(guest.guestToken);
  sockets.push(keeper, player, ghoul);
  const first = await join(keeper, { roomId: room.id });
  check('H0 a room without rolls: the history is empty', Array.isArray(first?.diceHistory) && first.diceHistory.length === 0, JSON.stringify(first?.diceHistory));
  await join(player, { roomId: room.id });
  await join(ghoul, { roomKey: room.unique_key });

  // ---- what a player entering later gets ----
  const rolled = [];
  rolled.push(await roll(ghoul, room.id, 'd6'));
  rolled.push(await roll(player, room.id, 'd20'));
  rolled.push(await roll(keeper, room.id, { kind: 'value', value: 50 }));
  await until(async () => (await kept(room.id)) === 3);

  const late = await connect(keeperToken);
  sockets.push(late);
  const lateState = await join(late, { roomId: room.id });
  const history = lateState?.diceHistory || [];
  check('H1 a player entering later gets the rolls, oldest first, with their names', JSON.stringify(brief(history)) === JSON.stringify(brief(rolled)), `${brief(history)} vs ${brief(rolled)}`);
  check('H2 the guest\'s roll is kept (it has no user)', history[0]?.username === 'Ghoul' && history[0]?.userId === null, JSON.stringify(history[0]));
  check('H3 a check keeps its level and details', history[2]?.resultType === rolled[2]?.resultType &&
    ['critical_success', 'extreme_success', 'hard_success', 'success', 'failure', 'critical_failure'].includes(history[2]?.resultType) &&
    ['kind', 'value', 'bonus', 'penalty', 'units'].every((k) => history[2]?.details?.[k] === rolled[2]?.details?.[k]) &&
    history[2].details.value === 50 && JSON.stringify(history[2].details.tens) === JSON.stringify(rolled[2].details.tens), JSON.stringify(history[2]));
  check('H4 each roll has its time', history.every((r) => !Number.isNaN(Date.parse(r.timestamp))));
  late.close();

  // ---- the name a roll was made with ----
  // Only the host takes another name in the room
  keeper.emit('user:updateName', { roomId: room.id, newName: 'Carter' });
  await next(keeper, 'user:nameChanged');
  rolled.push(await roll(keeper, room.id, 'd8'));
  await until(async () => (await kept(room.id)) === 4);
  // A roll kept before names were stored: the user's name
  await sql("INSERT INTO dice_rolls (room_id, user_id, dice_type, result) SELECT $1, id, 'd10', 7 FROM users WHERE username = 'keeper'", [room.id]);
  const renamed = await connect(keeperToken);
  sockets.push(renamed);
  const renamedHistory = (await join(renamed, { roomId: room.id }))?.diceHistory || [];
  check('H5 a roll after a rename has the new name, earlier ones keep theirs',
    renamedHistory[2]?.username === 'keeper' && renamedHistory[3]?.username === 'Carter', JSON.stringify(brief(renamedHistory)));
  check('H6 an old roll without a stored name takes the user\'s name', renamedHistory[4]?.username === 'keeper' && renamedHistory[4]?.result === 7, JSON.stringify(renamedHistory[4]));
  renamed.close();

  // ---- the latest ten ----
  for (let i = 0; i < 8; i++) rolled.push(await roll(ghoul, room.id, 'd6'));
  await until(async () => (await kept(room.id)) === 13);
  const ten = await connect(keeperToken);
  sockets.push(ten);
  const tenHistory = (await join(ten, { roomId: room.id }))?.diceHistory || [];
  const lastTen = brief(rolled.slice(-8));
  check('H7 only the latest 10 come', tenHistory.length === 10 && JSON.stringify(brief(tenHistory).slice(-8)) === JSON.stringify(lastTen), JSON.stringify(brief(tenHistory)));
  ten.close();

  // ---- the page of a player entering later ----
  const page = await newPage(browser, 'shoggoth');
  await page.type('#quick-nickname', 'Shoggoth');
  await page.type('#quick-room-key', room.unique_key);
  await click(page, '#quick-join-btn');
  await page.waitForSelector('#dice-buttons .dice-btn');
  // The roll's own text, without the buttons that may follow it (apply, push, Luck)
  const listed = () => page.$$eval('#dice-results .roll-result', (els) => els.map((e) => (e.querySelector('.roll-text') || e).textContent));
  const shown = await listed();
  const newest = rolled.at(-1);
  check('H8 the page lists the latest 10 rolls, newest first', shown.length === 10 && shown[0].startsWith('Ghoul') && shown[0].endsWith(`: ${newest.result}`), JSON.stringify(shown));
  check('H9 ... in Ukrainian', shown.every((t) => t.includes(' кинув к')), shown[0]);
  check('H10 the history is not played as dice animations', await page.$eval('#dice-roll-overlay', (el) => el.classList.contains('hidden')));
  const live = await roll(keeper, room.id, 'd20');
  check('H11 a new roll goes on top, the list stays at 10', await until(async () => {
    const now = await listed();
    // The keeper took the name Carter above
    return now.length === 10 && now[0].startsWith('Carter ') && now[0].endsWith(`: ${live.result}`);
  }), JSON.stringify(await listed()));

  // ---- clearing ----
  const otherKeeper = await connect(keeperToken);
  sockets.push(otherKeeper);
  await join(otherKeeper, { roomId: other.id });
  await roll(otherKeeper, other.id, 'd6');
  await until(async () => (await kept(other.id)) === 1);

  const refused = next(player, 'error');
  player.emit('dice:clear', { roomId: room.id });
  check('H12 a player cannot clear the history', (await refused)?.message === 'Only the host can clear dice results' && (await kept(room.id)) > 0);
  keeper.emit('dice:clear', { roomId: room.id });
  check('H13 the host clears it: the page empties', await until(async () => (await listed()).length === 0));
  check('H14 nothing is kept for the room', await until(async () => (await kept(room.id)) === 0));
  const afterClear = await connect(keeperToken);
  sockets.push(afterClear);
  check('H15 a player entering after the clear gets no rolls', ((await join(afterClear, { roomId: room.id }))?.diceHistory || ['x']).length === 0);
  afterClear.close();
  check('H16 another room keeps its rolls', (await kept(other.id)) === 1);

  // ---- the database fails ----
  await sql('ALTER TABLE dice_rolls RENAME TO dice_rolls_away');
  try {
    const noTable = await connect(keeperToken);
    sockets.push(noTable);
    const state = await join(noTable, { roomId: room.id });
    check('H17 without the history the room still opens', !!state && Array.isArray(state.diceHistory) && state.diceHistory.length === 0, JSON.stringify(state?.diceHistory));
    check('H18 a roll still reaches everyone', !!(await roll(keeper, room.id, 'd6')));
    noTable.close();
  } finally {
    await sql('ALTER TABLE dice_rolls_away RENAME TO dice_rolls');
  }
} catch (e) {
  crash(e);
} finally {
  sockets.forEach((s) => s.close());
  await browser.close();
}
await finish();
