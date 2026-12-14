// Worlds and room names: 404 for a world that does not exist (or an id that cannot be one), 403
// for someone else's, names checked for type and length, no internal error texts.
// Run: node tests/browser/worlds.test.js
import { BASE, check, crash, finish, startServer, launchBrowser, newPage, click } from '../helpers/harness.js';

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

// The messages these routes may answer with; anything else is an internal text
const KNOWN = new Set([
  'World name is required', 'World name must be at most 100 characters', 'World not found', 'Access denied',
  'Room name is required', 'Room name must be at most 100 characters', 'You can only add rooms to your own worlds'
]);
const answers = [];
const call = async (...args) => { const r = await req(...args); answers.push(r); return r; };

await startServer();

try {
  const token = await account('keeper');
  const strangerToken = await account('stranger');

  // ---- names ----
  const created = await call('POST', '/worlds', { token, body: { name: '  Arkham  ' } });
  const world = created.data.world;
  check('W1 a world is created, its name trimmed', created.status === 201 && world?.name === 'Arkham', JSON.stringify(created));
  const REQUIRED = 'World name is required';
  const TOO_LONG = 'World name must be at most 100 characters';
  for (const [i, name] of [undefined, '', '   ', 42, ['Arkham'], { name: 'x' }].entries()) {
    const r = await call('POST', '/worlds', { token, body: { name } });
    check(`W2.${i} a name that is not one (${JSON.stringify(name)}): 400`, r.status === 400 && r.data.error === REQUIRED, JSON.stringify(r));
  }
  const long = await call('POST', '/worlds', { token, body: { name: 'w'.repeat(101) } });
  check('W3 a name of 101 characters: 400, says the limit', long.status === 400 && long.data.error === TOO_LONG, JSON.stringify(long));
  check('W4 a name of 100 emoji is fine (one character each)', (await call('POST', '/worlds', { token, body: { name: '🐙'.repeat(100) } })).status === 201);
  const longer = await call('POST', '/worlds', { token, body: { name: 'w'.repeat(300) } });
  check('W5 one longer than the table holds: still 400, not a database error', longer.status === 400 && longer.data.error === TOO_LONG, JSON.stringify(longer));

  // ---- worlds that do not exist ----
  for (const id of ['999999', 'abc', '1.5', '-1', '0', '99999999999', '1e3']) {
    const got = await call('GET', `/worlds/${id}`, { token });
    const put = await call('PUT', `/worlds/${id}`, { token, body: { name: 'New' } });
    const del = await call('DELETE', `/worlds/${id}`, { token });
    const rooms = await call('GET', `/worlds/${id}/rooms`, { token });
    check(`W6 world "${id}": 404 to read, rename, delete and list its rooms`,
      [got, put, del, rooms].every((r) => r.status === 404 && r.data.error === 'World not found'),
      JSON.stringify([got, put, del, rooms].map((r) => `${r.status} ${r.data.error}`)));
  }

  // ---- someone else's world ----
  const theirs = [
    await call('GET', `/worlds/${world.id}`, { token: strangerToken }),
    await call('PUT', `/worlds/${world.id}`, { token: strangerToken, body: { name: 'Mine now' } }),
    await call('DELETE', `/worlds/${world.id}`, { token: strangerToken }),
    await call('GET', `/worlds/${world.id}/rooms`, { token: strangerToken })
  ];
  check('W7 someone else\'s world: 403 for each', theirs.every((r) => r.status === 403 && r.data.error === 'Access denied'), JSON.stringify(theirs.map((r) => r.status)));
  const still = await call('GET', `/worlds/${world.id}`, { token });
  check('W8 ... and it is unchanged', still.status === 200 && still.data.world.name === 'Arkham');

  // ---- renaming ----
  const renamed = await call('PUT', `/worlds/${world.id}`, { token, body: { name: ' Dunwich ' } });
  check('W9 renaming works, the name trimmed', renamed.status === 200 && renamed.data.world?.name === 'Dunwich', JSON.stringify(renamed));
  const badRename = await call('PUT', `/worlds/${world.id}`, { token, body: { name: 'w'.repeat(101) } });
  const typeRename = await call('PUT', `/worlds/${world.id}`, { token, body: { name: { $set: 'x' } } });
  check('W10 a rename too long or not a string: 400', badRename.data.error === TOO_LONG && typeRename.data.error === REQUIRED && badRename.status === 400 && typeRename.status === 400);

  // ---- room names, and rooms in worlds ----
  const room = await call('POST', '/rooms', { token, body: { name: '  Crypt  ', worldId: world.id } });
  check('R1 a room is created in the world, its name trimmed', room.status === 201 && room.data.room?.name === 'Crypt' && room.data.room.world_id === world.id, JSON.stringify(room).slice(0, 200));
  const roomLong = await call('POST', '/rooms', { token, body: { name: 'r'.repeat(101) } });
  check('R2 a room name of 101 characters: 400, says the limit', roomLong.status === 400 && roomLong.data.error === 'Room name must be at most 100 characters', JSON.stringify(roomLong));
  const roomType = await call('POST', '/rooms', { token, body: { name: 12345 } });
  const roomBlank = await call('POST', '/rooms', { token, body: { name: '   ' } });
  check('R3 a room name that is not a string, or blank: 400', [roomType, roomBlank].every((r) => r.status === 400 && r.data.error === 'Room name is required'), JSON.stringify([roomType, roomBlank]));
  check('R4 a room name of 100 emoji is fine', (await call('POST', '/rooms', { token, body: { name: '🕯'.repeat(100) } })).status === 201);
  const foreign = await call('POST', '/rooms', { token: strangerToken, body: { name: 'Intruder', worldId: world.id } });
  const noWorld = await call('POST', '/rooms', { token, body: { name: 'Lost', worldId: 'abc' } });
  check('R5 a room in someone else\'s world, or in no world at all: 403', foreign.status === 403 && noWorld.status === 403);
  const listed = await call('GET', `/worlds/${world.id}/rooms`, { token });
  check('R6 the world lists its room', listed.status === 200 && listed.data.rooms.map((r) => r.name).join() === 'Crypt');

  // ---- deleting ----
  const deleted = await call('DELETE', `/worlds/${world.id}`, { token });
  check('W11 deleting the world works, its rooms go with it', deleted.status === 200 &&
    (await call('GET', `/worlds/${world.id}`, { token })).status === 404 &&
    !(await req('GET', '/rooms/my-rooms', { token })).data.rooms?.some((r) => r.name === 'Crypt'));

  const unknown = answers.filter((r) => r.status >= 400 && !KNOWN.has(r.data.error));
  check('W12 every refusal is a message written for the user', unknown.length === 0, JSON.stringify(unknown.slice(0, 3)));

  // ---- the page says what is wrong with a name ----
  const browser = await launchBrowser();
  try {
    const page = await newPage(browser, 'keeper');
    await click(page, '#show-auth-btn');
    await page.type('#login-username', 'keeper');
    await page.type('#login-password', 'secret123');
    await click(page, '#login-btn');
    await page.waitForSelector('#main-section:not(.hidden)');
    // The world of 100 emoji (W4) is still there
    await page.waitForSelector('#world-list [data-action="rename"]');
    page.promptAnswers.push('w'.repeat(101));
    await click(page, '#world-list [data-action="rename"]');
    const waitAlert = async () => {
      for (let i = 0; i < 50 && !page.dialogs.some((d) => d.type === 'alert'); i++) await new Promise((r) => setTimeout(r, 100));
      return page.dialogs.find((d) => d.type === 'alert')?.message;
    };
    const alerted = await waitAlert();
    check('U1 renaming a world with a name too long: the page says so, in Ukrainian', alerted === 'Назва світу має бути не довшою за 100 символів', alerted);
    await page.$eval('#new-room-name', (el) => { el.value = ''; });
    await page.type('#new-room-name', 'x'.repeat(120));
    check('U2 the room name field takes at most 100 characters', (await page.$eval('#new-room-name', (el) => el.value.length)) === 100);
  } finally {
    await browser.close();
  }
} catch (e) {
  crash(e);
}
await finish();
