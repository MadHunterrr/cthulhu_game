// Request bodies: JSON up to 1 MB, a clear answer for one too large or not JSON, no form bodies,
// and images still up to 10 MB on their own routes.
// Run: node tests/server/request-body.test.js
import { randomBytes } from 'crypto';
import zlib from 'zlib';
import { BASE, check, crash, finish, startServer, crc32 } from '../helpers/harness.js';

async function send(method, path, { body, raw, type = 'application/json', token } = {}) {
  const headers = { 'Content-Type': type };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${BASE}/api${path}`, { method, headers, body: raw ?? (body ? JSON.stringify(body) : undefined) });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}

// A PNG of random pixels: it does not compress, so its size is about w x h x 3 bytes
function noisePng(w, h) {
  const row = w * 3 + 1;
  const raw = randomBytes(row * h);
  for (let y = 0; y < h; y++) raw[y * row] = 0;
  const chunk = (name, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(name), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 0 })), chunk('IEND', Buffer.alloc(0))]);
}

await startServer();

try {
  const tooLarge = await send('POST', '/auth/login', { body: { username: 'keeper', password: 'x'.repeat(1100 * 1024) } });
  check('B1 a JSON body over 1 MB: 413, said plainly', tooLarge.status === 413 && tooLarge.data.error === 'Request is too large', JSON.stringify(tooLarge));
  const underLimit = await send('POST', '/auth/login', { body: { username: 'keeper', password: 'x'.repeat(900 * 1024) } });
  check('B2 a JSON body under 1 MB is read (here: a wrong password)', underLimit.status === 401, JSON.stringify(underLimit));
  const notJson = await send('POST', '/auth/login', { raw: '{"username": "keeper", ' });
  check('B3 a body that is not JSON: 400, without the parser\'s text', notJson.status === 400 && notJson.data.error === 'Request body is not valid JSON', JSON.stringify(notJson));
  const form = await send('POST', '/auth/login', { raw: 'username=keeper&password=secret123', type: 'application/x-www-form-urlencoded' });
  check('B4 a form body is not read', form.status === 400 && form.data.error === 'Username and password are required', JSON.stringify(form));

  // A room with a large config, and images
  await send('POST', '/auth/register', { body: { username: 'keeper', email: 'keeper@test.local', password: 'secret123' } });
  const token = (await send('POST', '/auth/login', { body: { username: 'keeper', password: 'secret123' } })).data.token;
  const room = (await send('POST', '/rooms', { token, body: { name: 'Big Campaign' } })).data.room;

  // 120 scenes of 8 subscenes with tokens: far more than a campaign has, still well under 1 MB
  const scenes = Array.from({ length: 120 }, (_, s) => ({
    id: `scene-${s}`, name: `Scene ${s} — ${'a long descriptive name '.repeat(2)}`, isAvailable: true,
    subScenes: Array.from({ length: 8 }, (__, u) => ({
      id: `sub-${s}-${u}`, name: `Subscene ${u}`, isAvailable: true, isSelected: s === 0 && u === 0, isMap: u === 0,
      tokens: Array.from({ length: 6 }, (___, t) => ({ username: `Investigator ${t}`, x: t * 10, y: t * 5 }))
    }))
  }));
  const config = { dices: [3, 6, 8, 10, 20, 100], scenes };
  const size = Buffer.byteLength(JSON.stringify({ config }));
  const saved = await send('PUT', `/rooms/${room.id}/config`, { token, body: { config } });
  check(`B5 a large room config (${Math.round(size / 1024)} KB) saves`, size > 300 * 1024 && size < 1024 * 1024 && saved.status === 200, JSON.stringify(saved).slice(0, 200));

  const image = noisePng(1000, 1000);
  const uploaded = await send('POST', `/rooms/${room.id}/images`, { token, raw: image, type: 'image/png' });
  check(`B6 an image of ${(image.length / 1024 / 1024).toFixed(1)} MB still uploads (its route reads up to 10 MB)`, image.length > 2.5 * 1024 * 1024 && uploaded.status === 201 && uploaded.data.url, JSON.stringify(uploaded));
} catch (e) {
  crash(e);
}
await finish();
