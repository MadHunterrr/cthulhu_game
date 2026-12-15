// ---------- room images as files: migration, HTTP, access, cleanup ----------
// Run: node tests/browser/images.test.js. Needs a fresh test DB.
import { io as ioClient } from 'socket.io-client';
import { existsSync, readFileSync, mkdirSync, rmSync, utimesSync, writeFileSync } from 'fs';
import {
  BASE, TMP, UPLOADS_DIR, LOG, PNG_PATH, sleep, check, crash,
  finish, sql, startServer, stopServer, png, launchBrowser, newPage, click,
  msgs, text, waitText, clickRoomJoin
} from '../helpers/harness.js';

const UPLOADS = UPLOADS_DIR;
rmSync(UPLOADS, { recursive: true, force: true });

const req = async (method, path, { token, body, raw, type } = {}) => {
  const headers = { ...(token ? { Authorization: `Bearer ${token}` } : {}) };
  if (raw !== undefined) headers['Content-Type'] = type || 'application/octet-stream';
  else if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${BASE}/api${path}`, { method, headers, body: raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : undefined });
  let data = null;
  try { data = await res.json(); } catch { /* not json */ }
  return { status: res.status, data };
};
const register = async (name) => {
  await req('POST', '/auth/register', { body: { username: name, email: `${name}@test.local`, password: 'secret123' } });
  return (await req('POST', '/auth/login', { body: { username: name, password: 'secret123' } })).data.token;
};
const connect = (auth) => new Promise((resolve, reject) => {
  const s = ioClient(BASE, { auth, transports: ['websocket'], reconnection: false, forceNew: true });
  s.on('connect', () => resolve(s));
  s.on('connect_error', reject);
});
const waitFor = (s, event, ms = 1500) => new Promise((resolve) => {
  const handler = (d) => { clearTimeout(timer); resolve(d ?? true); };
  const timer = setTimeout(() => { s.off(event, handler); resolve(null); }, ms);
  s.once(event, handler);
});
const until = async (fn, ms = 3000) => { for (let t = 0; t < ms; t += 100) { if (await fn()) return true; await sleep(100); } return false; };

const PNG_A = png(30, 20);
const PNG_B = png(20, 30);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40, 7)]);
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
const dataUrl = (mime, bytes) => `data:${mime};base64,${bytes.toString('base64')}`;
const nameRe = /^\/uploads\/rooms\/(\d+)\/([0-9a-f]{32})\.(png|jpg|svg)$/;
const fileOf = (url) => `${UPLOADS}${url.replace('/uploads', '')}`;
const OLD = new Date(Date.now() - 3 * 60 * 60 * 1000);

let browser;
try {
  // ===== 1. rooms with images in the database, as older versions stored them =====
  await startServer();
  const hostToken = await register('keeper');
  const otherToken = await register('stranger');
  const legacy = (await req('POST', '/rooms', { token: hostToken, body: { name: 'Legacy' } })).data.room;
  const other = (await req('POST', '/rooms', { token: hostToken, body: { name: 'Other' } })).data.room;
  const world = (await req('POST', '/worlds', { token: hostToken, body: { name: 'Doomed World' } })).data.world;
  const worldRoom = (await req('POST', '/rooms', { token: hostToken, body: { name: 'In World', worldId: world.id } })).data.room;
  const ghoul = (await req('POST', `/rooms/key/${legacy.unique_key}/guest`, { body: { nickname: 'Ghoul' } })).data;
  const ghast = (await req('POST', `/rooms/key/${legacy.unique_key}/guest`, { body: { nickname: 'Ghast' } })).data;
  const npc = (await req('POST', `/rooms/${legacy.id}/characters`, { token: hostToken, body: { characterType: 'npc', characterData: { investigatorInfo: { name: 'Cultist', portrait: '' } } } })).data.character;
  const ghoulId = ghoul.character?.id ?? ghoul.characterId;
  await stopServer();

  const inlineConfig = {
    dices: [20, 6],
    backgroundImage: dataUrl('image/jpeg', JPG),
    scenes: [
      { id: 's1', name: 'Open', isAvailable: true, subScenes: [
        { id: 'a', name: 'A', isAvailable: true, isSelected: true, resource: dataUrl('image/png', PNG_A) },
        { id: 'b', name: 'B', isAvailable: true, isSelected: false, resource: dataUrl('image/png', PNG_A) },
        { id: 'v', name: 'Vector', isAvailable: true, isSelected: false, resource: dataUrl('image/svg+xml', SVG) }
      ] },
      { id: 's2', name: 'Hidden', isAvailable: false, subScenes: [
        { id: 'c', name: 'C', isAvailable: true, isSelected: false, resource: dataUrl('image/png', PNG_B) }
      ] }
    ]
  };
  await sql('UPDATE rooms SET config = $1 WHERE id = $2', [inlineConfig, legacy.id]);
  await sql('UPDATE rooms SET config = $1 WHERE id = $2', [{ ...inlineConfig, backgroundImage: '' }, worldRoom.id]);
  await sql(`UPDATE characters SET character_data = jsonb_set(character_data, '{investigatorInfo,portrait}', to_jsonb($1::text)) WHERE id = $2`, [dataUrl('image/png', PNG_A), ghoulId]);
  await sql(`UPDATE characters SET character_data = jsonb_set(character_data, '{investigatorInfo,portrait}', to_jsonb($1::text)) WHERE id = $2`, [dataUrl('image/jpeg', JPG), npc.id]);
  const [{ updated_at: ghoulUpdatedAt }] = await sql('SELECT updated_at FROM characters WHERE id = $1', [ghoulId]);

  // Leftovers the start-up cleanup must handle
  mkdirSync(`${UPLOADS}/rooms/999999`, { recursive: true });
  writeFileSync(`${UPLOADS}/rooms/999999/0123456789abcdef0123456789abcdef.png`, PNG_A);
  mkdirSync(`${UPLOADS}/rooms/${legacy.id}`, { recursive: true });
  const oldUnused = `${UPLOADS}/rooms/${legacy.id}/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png`;
  const freshUnused = `${UPLOADS}/rooms/${legacy.id}/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.png`;
  writeFileSync(oldUnused, PNG_A); utimesSync(oldUnused, OLD, OLD);
  writeFileSync(freshUnused, PNG_A);
  mkdirSync(`${UPLOADS}/rooms/${legacy.id}/portraits`, { recursive: true });
  const veryOldPortrait = `${UPLOADS}/rooms/${legacy.id}/portraits/dddddddddddddddddddddddddddddddd.png`;
  const twoDayPortrait = `${UPLOADS}/rooms/${legacy.id}/portraits/eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee.png`;
  const EIGHT_DAYS = new Date(Date.now() - 8 * 24 * 3600 * 1000), TWO_DAYS = new Date(Date.now() - 2 * 24 * 3600 * 1000);
  writeFileSync(veryOldPortrait, PNG_A); utimesSync(veryOldPortrait, EIGHT_DAYS, EIGHT_DAYS);
  writeFileSync(twoDayPortrait, PNG_A); utimesSync(twoDayPortrait, TWO_DAYS, TWO_DAYS);

  await startServer();
  const [{ config: migrated }] = await sql('SELECT config FROM rooms WHERE id = $1', [legacy.id]);
  const sub = (scene, id) => migrated.scenes.find(s => s.id === scene).subScenes.find(s => s.id === id);
  check('M1 no image data left in the database', !JSON.stringify(migrated).includes('data:image'));
  check('M2 images became addresses of this room', [sub('s1', 'a'), sub('s1', 'b'), sub('s2', 'c')].every(s => nameRe.test(s.resource) && s.resource.includes(`/rooms/${legacy.id}/`)) && nameRe.test(migrated.backgroundImage));
  check('M3 same picture twice: one file', sub('s1', 'a').resource === sub('s1', 'b').resource);
  check('M4 files hold the original bytes', readFileSync(fileOf(sub('s1', 'a').resource)).equals(PNG_A) && readFileSync(fileOf(sub('s2', 'c').resource)).equals(PNG_B) && readFileSync(fileOf(migrated.backgroundImage)).equals(JPG));
  check('M5 old SVG kept as .svg', sub('s1', 'v').resource.endsWith('.svg'));
  check('M6 the rest of the config untouched', migrated.dices.join() === '20,6' && sub('s1', 'a').name === 'A' && sub('s1', 'a').isSelected === true && migrated.scenes[1].isAvailable === false);
  check('M7 folder of a room that no longer exists removed', !existsSync(`${UPLOADS}/rooms/999999`));
  check('M8 old unused file removed, fresh one kept', !existsSync(oldUnused) && existsSync(freshUnused));
  const [{ config: worldMigrated }] = await sql('SELECT config FROM rooms WHERE id = $1', [worldRoom.id]);
  check('M9 every room migrated', !JSON.stringify(worldMigrated).includes('data:image'));
  const log1 = readFileSync(LOG, 'utf8');
  check('M10 the move is logged', log1.includes('Room images moved from the database to files') && log1.includes('Portrait moved from the database to files'));

  const portraitRe = new RegExp(`^/uploads/rooms/${legacy.id}/portraits/[0-9a-f]{32}\\.(png|jpg)$`);
  const portraitOfRow = async (id) => (await sql('SELECT character_data, updated_at FROM characters WHERE id = $1', [id]))[0];
  const ghoulRow = await portraitOfRow(ghoulId);
  const npcRow = await portraitOfRow(npc.id);
  const ghoulPortrait = ghoulRow.character_data.investigatorInfo.portrait;
  check('M12 portraits became addresses in the room\'s portraits folder', portraitRe.test(ghoulPortrait) && portraitRe.test(npcRow.character_data.investigatorInfo.portrait), ghoulPortrait);
  check('M13 portrait files hold the original bytes', readFileSync(fileOf(ghoulPortrait)).equals(PNG_A) && readFileSync(fileOf(npcRow.character_data.investigatorInfo.portrait)).equals(JPG));
  check('M14 rest of the sheet untouched, updated_at kept', ghoulRow.character_data.investigatorInfo.name === 'Ghoul' && +ghoulRow.updated_at === +ghoulUpdatedAt);
  check('M15 unused portrait older than 7 days removed, 2 days old kept', !existsSync(veryOldPortrait) && existsSync(twoDayPortrait));
  check('M16 no portrait data left in the database', (await sql(`SELECT count(*)::int AS n FROM characters WHERE character_data::text LIKE '%data:image/%'`))[0].n === 0);

  // Second start: nothing more to do, nothing lost
  await stopServer();
  await startServer();
  const [{ config: again }] = await sql('SELECT config FROM rooms WHERE id = $1', [legacy.id]);
  check('M11 restart changes nothing', JSON.stringify(again) === JSON.stringify(migrated) && existsSync(fileOf(sub('s1', 'a').resource)));

  // ===== 2. serving =====
  const imgUrl = sub('s1', 'a').resource;
  let res = await fetch(BASE + imgUrl);
  const body = Buffer.from(await res.arrayBuffer());
  check('H1 image served', res.status === 200 && body.equals(PNG_A) && res.headers.get('content-type') === 'image/png', `${res.status} ${res.headers.get('content-type')}`);
  check('H2 nosniff + scripts disabled', res.headers.get('x-content-type-options') === 'nosniff' && /sandbox/.test(res.headers.get('content-security-policy') || ''));
  check('H3 cached for good (names never reused)', /immutable/.test(res.headers.get('cache-control') || ''), res.headers.get('cache-control'));
  res = await fetch(BASE + sub('s1', 'v').resource);
  check('H4 old SVG served with scripts disabled', res.status === 200 && /sandbox/.test(res.headers.get('content-security-policy') || '') && res.headers.get('content-type').startsWith('image/svg+xml'));
  check('H5 missing image: 404', (await fetch(`${BASE}/uploads/rooms/${legacy.id}/cccccccccccccccccccccccccccccccc.png`)).status === 404);
  check('H6 folder listing not served', (await fetch(`${BASE}/uploads/rooms/${legacy.id}/`)).status === 404);
  check('H7 path traversal not served', (await fetch(`${BASE}/uploads/..%2f..%2fpackage.json`)).status === 404 && (await fetch(`${BASE}/uploads/../.env`)).status !== 200);

  // ===== 3. uploading =====
  // The guest token was signed before the restarts; it still works
  const guestToken = ghoul.guestToken;
  let up = await req('POST', `/rooms/${legacy.id}/images`, { token: hostToken, raw: PNG_B, type: 'image/png' });
  check('U1 host uploads an image', up.status === 201 && nameRe.test(up.data?.url) && up.data.url.includes(`/rooms/${legacy.id}/`), JSON.stringify(up));
  check('U2 the file is there', readFileSync(fileOf(up.data.url)).equals(PNG_B));
  const uploaded = up.data.url;
  up = await req('POST', `/rooms/${legacy.id}/images`, { token: hostToken, raw: JPG, type: 'image/png' });
  check('U3 type taken from the content, not the header', up.status === 201 && up.data.url.endsWith('.jpg'));
  up = await req('POST', `/rooms/${legacy.id}/images`, { token: hostToken, raw: SVG, type: 'image/svg+xml' });
  check('U4 SVG refused', up.status === 415, up.status);
  up = await req('POST', `/rooms/${legacy.id}/images`, { token: hostToken, raw: Buffer.from('<html><script>alert(1)</script>'), type: 'image/png' });
  check('U5 HTML posing as PNG refused', up.status === 415, up.status);
  up = await req('POST', `/rooms/${legacy.id}/images`, { token: hostToken, raw: Buffer.concat([PNG_A, Buffer.alloc(10 * 1024 * 1024)]), type: 'image/png' });
  check('U6 over 10 MB refused', up.status === 413, up.status);
  up = await req('POST', `/rooms/${legacy.id}/images`, { token: hostToken, raw: Buffer.alloc(0), type: 'image/png' });
  check('U7 empty body refused', up.status === 400, up.status);
  up = await req('POST', `/rooms/${legacy.id}/images`, { token: hostToken, body: { image: 'x' } });
  check('U8 JSON body refused', up.status === 400, up.status);
  up = await req('POST', `/rooms/${legacy.id}/images`, { raw: PNG_A, type: 'image/png' });
  check('U9 no token: 401', up.status === 401, up.status);
  up = await req('POST', `/rooms/${legacy.id}/images`, { token: guestToken, raw: PNG_A, type: 'image/png' });
  check('U10 guest cannot upload', up.status === 401 || up.status === 403, up.status);
  up = await req('POST', `/rooms/${legacy.id}/images`, { token: otherToken, raw: PNG_A, type: 'image/png' });
  check('U11 a stranger cannot upload', up.status === 403, up.status);
  up = await req('POST', `/rooms/999999/images`, { token: hostToken, raw: PNG_A, type: 'image/png' });
  check('U12 unknown room: 404', up.status === 404, up.status);

  // ===== 4. saving configs =====
  const otherUpload = (await req('POST', `/rooms/${other.id}/images`, { token: hostToken, raw: PNG_A, type: 'image/png' })).data.url;
  const saved = structuredClone(migrated);
  saved.scenes[0].subScenes[0].resource = uploaded;                              // own upload: kept
  saved.scenes[0].subScenes[1].resource = 'https://tracker.example/pixel.png';   // external: cleared
  saved.scenes[0].subScenes[2].resource = otherUpload;                           // other room's: cleared
  saved.scenes[1].subScenes[0].resource = dataUrl('image/png', PNG_B);           // old page sending inline: moved
  saved.backgroundImage = 'javascript:alert(1)';                                 // cleared
  let put = await req('PUT', `/rooms/${legacy.id}/config`, { token: hostToken, body: { config: saved } });
  const [{ config: afterSave }] = await sql('SELECT config FROM rooms WHERE id = $1', [legacy.id]);
  const s2 = (scene, i) => afterSave.scenes[scene].subScenes[i].resource;
  check('C1 save accepted', put.status === 200 && put.data.updatedAt && !put.data.room);
  check('C2 own upload kept', s2(0, 0) === uploaded);
  check('C3 external and other-room addresses cleared', s2(0, 1) === '' && s2(0, 2) === '' && afterSave.backgroundImage === '');
  check('C4 inline image from an old page moved to a file', nameRe.test(s2(1, 0)) && readFileSync(fileOf(s2(1, 0))).equals(PNG_B));
  check('C5 nothing inline stored', !JSON.stringify(afterSave).includes('data:image'));

  // Replaced images: their files go once old enough
  utimesSync(fileOf(imgUrl), OLD, OLD);
  put = await req('PUT', `/rooms/${legacy.id}/config`, { token: hostToken, body: { config: afterSave } });
  check('C6 unchanged image set: nothing deleted yet', put.status === 200 && existsSync(fileOf(imgUrl)));
  const fewer = structuredClone(afterSave);
  fewer.scenes[1].subScenes[0].resource = '';
  put = await req('PUT', `/rooms/${legacy.id}/config`, { token: hostToken, body: { config: fewer } });
  check('C7 old file no longer used is deleted after the save', await until(() => !existsSync(fileOf(imgUrl))));
  check('C8 used and fresh files stay', existsSync(fileOf(uploaded)) && existsSync(fileOf(s2(1, 0))));

  // ===== 5. players get addresses only of what they may see =====
  const playerCfg = (await req('GET', `/rooms/${legacy.id}/config`, { token: guestToken })).data.config;
  const playerJson = JSON.stringify(playerCfg);
  check('P1 player config has visible image addresses', playerJson.includes(uploaded));
  check('P2 player config has no hidden scene', !playerJson.includes('"Hidden"'));

  // ===== 5b. portraits =====
  const ghoulToken = ghoul.guestToken, ghastToken = ghast.guestToken;
    const portraitPath = (id) => `/rooms/${legacy.id}/characters/${id}/portrait`;
  let pu = await req('POST', portraitPath(ghoulId), { token: ghoulToken, raw: PNG_B, type: 'image/png' });
  check('Q1 player uploads a portrait for their own character', pu.status === 201 && portraitRe.test(pu.data?.url) && readFileSync(fileOf(pu.data.url)).equals(PNG_B), JSON.stringify(pu));
  const newPortrait = pu.data.url;
  pu = await req('POST', portraitPath(ghoulId), { token: ghastToken, raw: PNG_B, type: 'image/png' });
  check('Q2 another player cannot upload for that character', pu.status === 403, pu.status);
  pu = await req('POST', portraitPath(npc.id), { token: hostToken, raw: PNG_A, type: 'image/png' });
  check('Q3 host uploads for any character', pu.status === 201 && portraitRe.test(pu.data?.url));
  pu = await req('POST', portraitPath(npc.id), { token: ghoulToken, raw: PNG_A, type: 'image/png' });
  check('Q4 player cannot upload for an NPC', pu.status === 403, pu.status);
  pu = await req('POST', portraitPath(ghoulId), { token: otherToken, raw: PNG_A, type: 'image/png' });
  check('Q5 stranger cannot upload', pu.status === 403, pu.status);
  pu = await req('POST', portraitPath(ghoulId), { raw: PNG_A, type: 'image/png' });
  check('Q6 no token: 401', pu.status === 401, pu.status);
  pu = await req('POST', portraitPath(999999), { token: hostToken, raw: PNG_A, type: 'image/png' });
  check('Q7 unknown character: 404', pu.status === 404, pu.status);
  pu = await req('POST', portraitPath(ghoulId), { token: ghoulToken, raw: SVG, type: 'image/svg+xml' });
  check('Q8 SVG portrait refused', pu.status === 415, pu.status);
  pu = await req('POST', portraitPath(ghoulId), { token: ghoulToken, raw: Buffer.concat([PNG_A, Buffer.alloc(10 * 1024 * 1024)]), type: 'image/png' });
  check('Q9 over 10 MB refused', pu.status === 413, pu.status);

  const savePortrait = (token, id, value) => req('PUT', `/rooms/${legacy.id}/characters/${id}`, { token, body: { changes: [{ path: ['investigatorInfo', 'portrait'], value }] } });
  utimesSync(fileOf(ghoulPortrait), EIGHT_DAYS, EIGHT_DAYS);
  let sv = await savePortrait(ghoulToken, ghoulId, newPortrait);
  check('Q10 player saves the uploaded portrait', sv.status === 200 && (await portraitOfRow(ghoulId)).character_data.investigatorInfo.portrait === newPortrait);
  check('Q11 the replaced portrait file (old) is deleted', await until(() => !existsSync(fileOf(ghoulPortrait))));
  check('Q12 the new one stays', existsSync(fileOf(newPortrait)));
  const others = (await req('GET', `/rooms/${legacy.id}/characters`, { token: ghastToken })).data.characters;
  check('Q13 other players see the portrait address', others.find(c => c.id === ghoulId)?.character_data.investigatorInfo.portrait === newPortrait);

  sv = await savePortrait(ghoulToken, ghoulId, uploaded);
  check('Q14 a room image as portrait is cleared', sv.status === 200 && (await portraitOfRow(ghoulId)).character_data.investigatorInfo.portrait === '');
  sv = await savePortrait(ghoulToken, ghoulId, 'https://tracker.example/me.png');
  check('Q15 an external portrait is cleared', (await portraitOfRow(ghoulId)).character_data.investigatorInfo.portrait === '');
  sv = await savePortrait(ghoulToken, ghoulId, dataUrl('image/png', PNG_A));
  const inlineSaved = (await portraitOfRow(ghoulId)).character_data.investigatorInfo.portrait;
  check('Q16 an inline portrait from an old page becomes a file', portraitRe.test(inlineSaved) && readFileSync(fileOf(inlineSaved)).equals(PNG_A));
  sv = await req('PUT', `/rooms/${legacy.id}/characters/${ghoulId}`, { token: hostToken, body: { characterData: { investigatorInfo: { name: 'Ghoul', portrait: newPortrait } } } });
  check('Q17 host whole-sheet save keeps an own portrait', (await portraitOfRow(ghoulId)).character_data.investigatorInfo.portrait === newPortrait);
  sv = await savePortrait(ghastToken, ghoulId, newPortrait);
  check('Q18 another player still cannot save it', sv.status === 403);
  const created = await req('POST', `/rooms/${legacy.id}/characters`, { token: hostToken, body: { characterType: 'npc', characterData: { investigatorInfo: { name: 'Deep One', portrait: dataUrl('image/png', PNG_B) } } } });
  const createdPortrait = created.data.character?.character_data.investigatorInfo.portrait;
  check('Q19 a new character with an inline portrait gets a file', portraitRe.test(createdPortrait || ''), createdPortrait);

  // Deleting a character: its (old) portrait goes
  const npcPortrait = (await portraitOfRow(npc.id)).character_data.investigatorInfo.portrait;
  utimesSync(fileOf(npcPortrait), EIGHT_DAYS, EIGHT_DAYS);
  const delNpc = await req('DELETE', `/rooms/${legacy.id}/characters/${npc.id}`, { token: hostToken });
  check('Q20 deleted character: its portrait file goes', delNpc.status === 200 && await until(() => !existsSync(fileOf(npcPortrait))));
  check('Q21 portraits still in use stay', existsSync(fileOf(newPortrait)) && existsSync(fileOf(createdPortrait)));

  // ===== 6. background over the socket =====
  const hostS = await connect({ token: hostToken });
  const guestS = await connect({ token: guestToken });
  hostS.emit('room:join', { roomId: legacy.id }); await waitFor(hostS, 'room:state');
  guestS.emit('room:join', { roomKey: legacy.unique_key }); await waitFor(guestS, 'room:state');
  hostS.emit('room:backgroundUpdate', { roomId: legacy.id, backgroundImage: dataUrl('image/png', PNG_A) });
  check('B1 inline background refused', (await waitFor(hostS, 'error'))?.message === 'Invalid background image');
  hostS.emit('room:backgroundUpdate', { roomId: legacy.id, backgroundImage: 'https://tracker.example/bg.png' });
  check('B2 external background refused', (await waitFor(hostS, 'error'))?.message === 'Invalid background image');
  hostS.emit('room:backgroundUpdate', { roomId: legacy.id, backgroundImage: uploaded });
  check('B3 uploaded background reaches players', (await waitFor(guestS, 'room:backgroundUpdate'))?.backgroundImage === uploaded);
  hostS.emit('room:backgroundUpdate', { roomId: legacy.id, backgroundImage: '' });
  check('B4 background can be removed', (await waitFor(guestS, 'room:backgroundUpdate'))?.backgroundImage === '');
  hostS.disconnect(); guestS.disconnect();

  // ===== 7. deleting rooms and worlds =====
  const otherGuest = (await req('POST', `/rooms/key/${other.unique_key}/guest`, { body: { nickname: 'Byakhee' } })).data;
  const otherPortrait = (await req('POST', `/rooms/${other.id}/characters/${otherGuest.character?.id ?? otherGuest.characterId}/portrait`, { token: otherGuest.guestToken, raw: PNG_A, type: 'image/png' })).data?.url;
  check('R0 guest of another room uploads into that room', new RegExp(`^/uploads/rooms/${other.id}/portraits/`).test(otherPortrait || ''), otherPortrait);
  check('R1 other room has its folder', existsSync(`${UPLOADS}/rooms/${other.id}`));
  const del = await req('DELETE', `/rooms/${other.id}`, { token: hostToken });
  check('R2 deleted room: its images and portraits go', del.status === 200 && !existsSync(`${UPLOADS}/rooms/${other.id}`));
  const notMine = await req('DELETE', `/rooms/${legacy.id}`, { token: otherToken });
  check('R3 someone else cannot delete it, images stay', notMine.status === 403 && existsSync(`${UPLOADS}/rooms/${legacy.id}`));
  check('R4 world room has its folder', existsSync(`${UPLOADS}/rooms/${worldRoom.id}`));
  const delWorld = await req('DELETE', `/worlds/${world.id}`, { token: hostToken });
  check('R5 deleted world: images of its rooms go', delWorld.status === 200 && !existsSync(`${UPLOADS}/rooms/${worldRoom.id}`));
  check('R6 other rooms untouched', existsSync(fileOf(uploaded)));

  // ===== 8. the page: upload by hand, player sees the file, background too =====
  browser = await launchBrowser();
  const host = await newPage(browser, 'host');
  await host.setViewport({ width: 1400, height: 1300 });
  await click(host, '#show-auth-btn');
  await host.type('#login-username', 'keeper');
  await host.type('#login-password', 'secret123');
  await click(host, '#login-btn');
  await host.waitForSelector('#main-section:not(.hidden)');
  await host.type('#new-room-name', 'Fresh');
  await click(host, '#create-room-btn');
  await waitText(host, '#rooms-list', 'Fresh');
  await clickRoomJoin(host, 'Fresh');
  const roomKey = (await text(host, '#room-key-value')).trim();
  const player = await newPage(browser, 'player');
  await player.setViewport({ width: 1400, height: 1300 });
  await player.type('#quick-nickname', 'Deep One');
  await player.type('#quick-room-key', roomKey);
  await click(player, '#quick-join-btn');
  await player.waitForSelector('#room-view:not(.hidden)');
  await waitText(host, '#participants-list', 'Deep One');

  await click(host, '#toggle-editor-btn');
  await host.waitForSelector('#set-resource-btn');
  let [chooser] = await Promise.all([host.waitForFileChooser(), host.click('#set-resource-btn')]);
  await chooser.accept([PNG_PATH]);
  await host.waitForSelector('.resource-transform-container img');
  const hostSrc = await host.$eval('.resource-transform-container img', el => el.getAttribute('src'));
  check('W2 host shows the uploaded file, not inline data', nameRe.test(hostSrc), hostSrc);
  check('W3 player shows the same file', await player.waitForFunction(src => document.querySelector('#scene-resource-display img')?.getAttribute('src') === src && document.querySelector('#scene-resource-display img').naturalWidth === 400, { timeout: 8000 }, hostSrc).then(() => true, () => false));
  const freshRoom = (await sql("SELECT id, config FROM rooms WHERE name = 'Fresh'"))[0];
  check('W4 config in the database holds the address', JSON.stringify(freshRoom.config).includes(hostSrc) && !JSON.stringify(freshRoom.config).includes('data:image'));
  check('W5 file saved under the room', existsSync(fileOf(hostSrc)) && hostSrc.includes(`/rooms/${freshRoom.id}/`));

  // An SVG picked anyway is refused in the page
  const svgPath = `${TMP}/evil.svg`;
  writeFileSync(svgPath, SVG);
  const toastsBefore = (await msgs(host)).length;
  [chooser] = await Promise.all([host.waitForFileChooser(), host.click('#change-resource-btn')]);
  await chooser.accept([svgPath]);
  await sleep(500);
  const svgToasts = (await msgs(host)).slice(toastsBefore);
  check('W6 SVG refused in the page', svgToasts.some(m => m.type.includes('error') && /зображення|image/i.test(m.text)), JSON.stringify(svgToasts));
  check('W7 picture unchanged after the refusal', (await host.$eval('.resource-transform-container img', el => el.getAttribute('src'))) === hostSrc);

  // Background
  await host.waitForSelector('#upload-background-btn:not(.hidden)');
  [chooser] = await Promise.all([host.waitForFileChooser(), host.click('#upload-background-btn')]);
  await chooser.accept([PNG_PATH]);
  const bgOk = await player.waitForFunction(() => /url\("\/uploads\/rooms\/\d+\/[0-9a-f]{32}\.png"\)/.test(document.getElementById('room-bg-style')?.textContent || ''), { timeout: 8000 }).then(() => true, () => false);
  check('W8 player gets the uploaded background', bgOk);
  const [{ config: bgCfg }] = await sql('SELECT config FROM rooms WHERE id = $1', [freshRoom.id]);
  check('W9 background stored as an address', nameRe.test(bgCfg.backgroundImage || ''), bgCfg.backgroundImage?.slice(0, 60));

  // Portrait from the sheet: the player uploads it, saves, the host sees the file
  for (let i = 0; i < 50; i++) {
    await click(player, '#characters-tab');
    if (await player.$eval('#characters-area', el => !el.classList.contains('hidden'))) break;
    await sleep(100);
  }
  await player.waitForSelector('.upload-portrait-btn', { timeout: 8000 });
  [chooser] = await Promise.all([player.waitForFileChooser(), player.click('.upload-portrait-btn')]);
  await chooser.accept([PNG_PATH]);
  await player.waitForSelector('img.character-portrait');
  const portraitSrc = await player.$eval('img.character-portrait', el => el.getAttribute('src'));
  check('W11 portrait shown from the uploaded file', new RegExp(`^/uploads/rooms/${freshRoom.id}/portraits/[0-9a-f]{32}\\.png$`).test(portraitSrc), portraitSrc);
  const beforeSave = (await sql("SELECT character_data FROM characters WHERE room_id = $1 AND character_data->'investigatorInfo'->>'name' = 'Deep One'", [freshRoom.id]))[0];
  check('W12 not stored until the sheet is saved', beforeSave.character_data.investigatorInfo.portrait === '');
  await click(player, '#character-sheet-container .save-character-btn');
  const stored = await until(async () => (await sql("SELECT character_data FROM characters WHERE room_id = $1 AND character_data->'investigatorInfo'->>'name' = 'Deep One'", [freshRoom.id]))[0].character_data.investigatorInfo.portrait === portraitSrc, 5000);
  check('W13 saved with the sheet as an address', stored);
  for (let i = 0; i < 50; i++) {
    await click(host, '#characters-tab');
    if (await host.$eval('#characters-area', el => !el.classList.contains('hidden'))) break;
    await sleep(100);
  }
  check('W14 host sees the portrait in the character list', await host.waitForFunction(src => [...document.querySelectorAll('.character-list-item img')].some(img => img.getAttribute('src') === src && img.naturalWidth === 400), { timeout: 8000 }, portraitSrc).then(() => true, () => false));

  // The SVG's refusal (W6) is the one error expected
  const errs = [...await msgs(host), ...await msgs(player)]
    .filter(m => m.type.includes('error') && !svgToasts.some(s => s.text === m.text));
  check('W10 no error toasts', errs.length === 0, JSON.stringify(errs));
} catch (e) {
  crash(e);
} finally {
  await browser?.close();
  await stopServer();
}

await finish();
