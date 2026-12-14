// image.service.js: types, addresses, files on disk and their cleanup.
// Run: node tests/unit/image-files.test.js
import { pathToFileURL } from 'url';
import { promises as fs, existsSync, readFileSync } from 'fs';
import path from 'path';
import zlib from 'zlib';
import {
  ROOT, TMP, check, finish, freshDatabase, TEST_DB, crc32
} from '../helpers/harness.js';

const root = ROOT;
// The service reads its settings when imported: uploads go to this run's folder
process.env.UPLOADS_DIR = path.join(TMP, 'uploads-units');
process.env.DB_NAME = TEST_DB;
await freshDatabase();
const svc = await import(pathToFileURL(`${root}/server/services/image.service.js`).href);
const { config } = await import(pathToFileURL(`${root}/server/config.js`).href);


function png(w, h, shade = 90) {
  const row = w * 3 + 1;
  const raw = Buffer.alloc(row * h, shade);
  for (let y = 0; y < h; y++) raw[y * row] = 0;
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const PNG = png(4, 4);
const PNG_B = png(4, 4, 200);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(20, 1)]);
const GIF = Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(20)]);
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 '), Buffer.alloc(10)]);
const AVIF = Buffer.concat([Buffer.alloc(4), Buffer.from('ftypavif'), Buffer.alloc(10)]);
const BMP = Buffer.concat([Buffer.from('BM'), Buffer.alloc(20)]);
const SVG = Buffer.from('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
const HTML = Buffer.from('<html><script>alert(1)</script></html>');
const dataUrl = (mime, bytes) => `data:${mime};base64,${bytes.toString('base64')}`;

check('D1 upload dir comes from UPLOADS_DIR', config.uploadsDir.replace(/\\/g, '/').endsWith('/uploads-units'), config.uploadsDir);
await fs.rm(config.uploadsDir, { recursive: true, force: true });

// ----- type detection -----
check('D2 detects png/jpg/gif/webp/avif/bmp', ['png', 'jpg', 'gif', 'webp', 'avif', 'bmp'].join() ===
  [PNG, JPG, GIF, WEBP, AVIF, BMP].map(svc.detectImageType).join());
check('D3 rejects svg, html, empty, short and non-buffers', [SVG, HTML, Buffer.alloc(0), Buffer.from([0x89, 0x50]), 'x', null].every(b => svc.detectImageType(b) === null));

// ----- addresses -----
const NAME = '0123456789abcdef0123456789abcdef.png';
check('D4 own image address recognized', svc.roomImageName(7, `/uploads/rooms/7/${NAME}`) === NAME);
check('D5 other room / traversal / odd names refused', [
  `/uploads/rooms/8/${NAME}`, `/uploads/rooms/7/../8/${NAME}`, '/uploads/rooms/7/x.png', `/uploads/rooms/7/${NAME}.html`,
  `https://evil.example/uploads/rooms/7/${NAME}`, `/uploads/rooms/7/.${NAME}.tmp`, 42, null
].every(v => svc.roomImageName(7, v) === null));

// ----- uploads -----
const roomCfg = { scenes: [] };
const url = await svc.saveUploadedImage(7, PNG, roomCfg);
const file = path.join(config.uploadsDir, 'rooms', '7', svc.roomImageName(7, url) || 'missing');
check('D6 upload returns an address of this room', Boolean(svc.roomImageName(7, url)) && url.endsWith('.png'), url);
check('D7 uploaded file has the exact bytes', existsSync(file) && readFileSync(file).equals(PNG));
check('D8 no temporary files left', (await fs.readdir(path.dirname(file))).every(n => !n.endsWith('.tmp')));
const errorOf = async (fn) => { try { await fn(); return null; } catch (e) { return e; } };
let e = await errorOf(() => svc.saveUploadedImage(7, SVG, roomCfg));
check('D9 svg upload refused (415)', e instanceof svc.ImageError && e.status === 415);
e = await errorOf(() => svc.saveUploadedImage(7, HTML, roomCfg));
check('D10 html upload refused (415)', e?.status === 415);
e = await errorOf(() => svc.saveUploadedImage(7, Buffer.alloc(0), roomCfg));
check('D11 empty upload refused (400)', e?.status === 400);
e = await errorOf(() => svc.saveUploadedImage(7, { not: 'a buffer' }, roomCfg));
check('D12 parsed JSON body refused (400)', e?.status === 400);
e = await errorOf(() => svc.saveUploadedImage(7, Buffer.concat([PNG, Buffer.alloc(svc.MAX_IMAGE_BYTES)]), roomCfg));
check('D13 too large refused (413)', e?.status === 413);
const url2 = await svc.saveUploadedImage(7, PNG, roomCfg);
check('D14 each upload gets its own name', url2 !== url);

// ----- inline images in a config -----
const cfg = {
  backgroundImage: dataUrl('image/jpeg', JPG),
  scenes: [
    { id: 's1', subScenes: [
      { id: 'a', resource: dataUrl('image/png', PNG_B) },
      { id: 'b', resource: dataUrl('image/png', PNG_B) },
      { id: 'c', resource: dataUrl('image/svg+xml', SVG) },
      { id: 'd', resource: dataUrl('image/png', HTML) },
      { id: 'e', resource: 'data:image/tiff;base64,AAAA' },
      { id: 'f', resource: url },
      { id: 'g', resource: '' },
      { id: 'h' }
    ] },
    { id: 's2', subScenes: [{ id: 'x', resource: 'https://evil.example/track.png' }, { id: 'y', resource: `/uploads/rooms/8/${NAME}` }, { id: 'z', resource: 'javascript:alert(1)' }] },
    null,
    { id: 's3', subScenes: 'odd' }
  ]
};
const moved = await svc.storeInlineImages(7, cfg);
const sub = (sceneIndex, id) => cfg.scenes[sceneIndex].subScenes.find(s => s.id === id);
check('D15 png/jpeg/svg inline images moved (4 fields)', moved === 4, moved);
check('D16 same picture twice: one file', sub(0, 'a').resource === sub(0, 'b').resource && Boolean(svc.roomImageName(7, sub(0, 'a').resource)));
const fileOf = (u) => path.join(config.uploadsDir, 'rooms', '7', svc.roomImageName(7, u));
check('D17 moved file has the original bytes', readFileSync(fileOf(sub(0, 'a').resource)).equals(PNG_B) && readFileSync(fileOf(cfg.backgroundImage)).equals(JPG));
check('D18 old svg stored as .svg', sub(0, 'c').resource.endsWith('.svg'));
check('D19 inline non-image (html claiming png) left as is', sub(0, 'd').resource.startsWith('data:image/png'));
check('D20 unknown inline type left as is', sub(0, 'e').resource === 'data:image/tiff;base64,AAAA');
check('D21 addresses and empties untouched', sub(0, 'f').resource === url && sub(0, 'g').resource === '' && !('resource' in sub(0, 'h')));

const dropped = svc.dropForeignImages(7, cfg);
check('D22 external, other-room and javascript: addresses cleared', dropped === 3 && ['x', 'y', 'z'].every(id => sub(1, id).resource === ''), dropped);
check('D23 own addresses and old inline data kept', sub(0, 'f').resource === url && sub(0, 'e').resource.startsWith('data:'));
check('D24 odd configs do not throw', (await svc.storeInlineImages(7, null)) === 0 && svc.dropForeignImages(7, 'x') === 0 && (await svc.storeInlineImages(7, { scenes: 5 })) === 0);

// ----- which images a config uses -----
check('D25 referenced names', svc.referencedImageNames(7, cfg).size === 4);
check('D26 imagesChanged: same set', !svc.imagesChanged(7, cfg, structuredClone(cfg)));
const cfgLess = structuredClone(cfg); cfgLess.backgroundImage = '';
check('D27 imagesChanged: one removed', svc.imagesChanged(7, cfg, cfgLess));

// ----- pruning -----
const dir = path.join(config.uploadsDir, 'rooms', '7');
const old = new Date(Date.now() - 2 * svc.UNUSED_IMAGE_TTL_MS);
await fs.utimes(file, old, old);                       // url: used by cfg (subscene f)
await fs.utimes(fileOf(url2), old, old);               // url2: unused and old -> goes
await fs.utimes(fileOf(cfg.backgroundImage), old, old); // used by cfg, unused by cfgLess
await fs.writeFile(path.join(dir, '.stale.tmp'), 'x'); await fs.utimes(path.join(dir, '.stale.tmp'), old, old);
const fresh = await svc.saveUploadedImage(7, PNG, cfg); // unused but fresh -> stays
const removed = await svc.pruneRoomImages(7, cfgLess);
check('D28 old unused files deleted (incl. background no longer used, stale temp)', removed === 3 && !existsSync(fileOf(url2)) && !existsSync(fileOf(cfg.backgroundImage)) && !existsSync(path.join(dir, '.stale.tmp')), removed);
check('D29 used and fresh files kept', existsSync(file) && existsSync(fileOf(sub(0, 'a').resource)) && existsSync(fileOf(fresh)));
check('D30 pruning a room without a folder is fine', (await svc.pruneRoomImages(12345, {})) === 0);

// ----- per-room limit -----
const dir9 = path.join(config.uploadsDir, 'rooms', '9');
await fs.mkdir(dir9, { recursive: true });
for (let i = 0; i < svc.MAX_IMAGES_PER_ROOM; i++) {
  await fs.writeFile(path.join(dir9, `${i.toString(16).padStart(32, '0')}.png`), PNG);
}
e = await errorOf(() => svc.saveUploadedImage(9, PNG, {}));
check('D31 full room refuses uploads (fresh files are not pruned)', e?.status === 409);
const oldAll = new Date(Date.now() - 2 * svc.UNUSED_IMAGE_TTL_MS);
for (const n of await fs.readdir(path.join(config.uploadsDir, 'rooms', '9'))) await fs.utimes(path.join(config.uploadsDir, 'rooms', '9', n), oldAll, oldAll);
const afterPrune = await errorOf(() => svc.saveUploadedImage(9, PNG, {}));
check('D32 full room of old unused files: pruned, then upload works', afterPrune === null && (await fs.readdir(path.join(config.uploadsDir, 'rooms', '9'))).length === 1);

// ----- portraits -----
const pUrl = await svc.saveUploadedPortrait(7, PNG);
check('P1 portrait saved under portraits/', /^\/uploads\/rooms\/7\/portraits\/[0-9a-f]{32}\.png$/.test(pUrl) && existsSync(path.join(config.uploadsDir, 'rooms', '7', 'portraits', svc.portraitName(7, pUrl))), pUrl);
check('P2 portrait and room image addresses are distinct', svc.roomImageName(7, pUrl) === null && svc.portraitName(7, url) === null && svc.portraitName(8, pUrl) === null);
e = await errorOf(() => svc.saveUploadedPortrait(7, SVG));
check('P3 svg portrait refused', e?.status === 415);
const sheetWith = (portrait) => ({ investigatorInfo: { name: 'Ghoul', portrait }, skills: { x: 1 } });
let sheet = await svc.preparePortrait(7, sheetWith(dataUrl('image/png', PNG_B)));
check('P4 inline portrait from an old page becomes a file', /^\/uploads\/rooms\/7\/portraits\//.test(sheet.investigatorInfo.portrait) &&
  readFileSync(path.join(config.uploadsDir, 'rooms', '7', 'portraits', svc.portraitName(7, sheet.investigatorInfo.portrait))).equals(PNG_B));
check('P5 rest of the sheet untouched', sheet.investigatorInfo.name === 'Ghoul' && sheet.skills.x === 1);
sheet = await svc.preparePortrait(7, sheetWith(pUrl));
check('P6 own portrait kept', sheet.investigatorInfo.portrait === pUrl);
const foreign = [url, pUrl.replace('/rooms/7/', '/rooms/8/'), 'https://tracker.example/me.png', 'javascript:alert(1)', 5];
const prepared = await Promise.all(foreign.map(v => svc.preparePortrait(7, sheetWith(v))));
check('P7 room image, other room, external, javascript:, non-string cleared', prepared.every(p => p.investigatorInfo.portrait === ''), JSON.stringify(prepared.map(p => p.investigatorInfo.portrait)));
check('P8 sheets without a portrait are fine', JSON.stringify(await svc.preparePortrait(7, {})) === '{}' && (await svc.preparePortrait(7, { investigatorInfo: 'x' })).investigatorInfo === 'x' &&
  !('portrait' in (await svc.preparePortrait(7, { investigatorInfo: { name: 'a' } })).investigatorInfo));
check('P9 portraitOf', svc.portraitOf(sheetWith(pUrl)) === pUrl && svc.portraitOf({}) === '' && svc.portraitOf(null) === '');

// Room image pruning leaves the portraits folder alone
const portraitsDir = path.join(config.uploadsDir, 'rooms', '7', 'portraits');
for (const n of await fs.readdir(portraitsDir)) await fs.utimes(path.join(portraitsDir, n), old, old);
await svc.pruneRoomImages(7, {}, { ttlMs: 0 });
check('P10 room image pruning keeps portraits', existsSync(portraitsDir) && existsSync(path.join(portraitsDir, svc.portraitName(7, pUrl))));
check('P11 portrait TTL is longer than room images', svc.UNUSED_PORTRAIT_TTL_MS > svc.UNUSED_IMAGE_TTL_MS);

// ----- removal -----
await svc.removeRoomImages(7);
check('D33 room folder removed', !existsSync(dir));
await svc.removeRoomImages(7);
check('D34 removing again is fine', true);

await fs.rm(config.uploadsDir, { recursive: true, force: true });
await finish();
