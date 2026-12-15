// What the test suites share: a server of their own on a test database, a browser, checks.
// Each suite is a plain script (node tests/browser/scenes.test.js) that prints a PASS or FAIL
// line per check and "N passed, M failed" at the end; tests/run.js runs them all.
//
// The test database (TEST_DB_NAME, default cthulhu_vtt_test) is dropped and made again from
// server/db/migrations when a suite first needs it. It is never the database in .env.
import puppeteer from 'puppeteer-core';
import { spawn } from 'child_process';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import zlib from 'zlib';
import { TEST_DB, testDbClient, resetTestDatabase } from './database.js';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
// The server's code reads .env from the current folder
process.chdir(ROOT);

export { TEST_DB };

export const PORT = Number(process.env.TEST_PORT || 3100);
export const BASE = `http://localhost:${PORT}`;
export const TEST_SECRET = 'test-only-secret-0123456789abcdefghijklmnop';

// A folder of this run's own: the server's log, uploads, files the suite makes. Removed at the
// end, unless something failed.
export const TMP = mkdtempSync(join(tmpdir(), 'cthulhu-vtt-test-'));
export const UPLOADS_DIR = join(TMP, 'uploads-test');
export const LOG = join(TMP, 'server.log');
export const PNG_PATH = join(TMP, 'map.png');
writeFileSync(LOG, '');

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------- checks ----------
export let passes = 0;
export let failures = 0;
export const check = (name, condition, extra = '') => {
  if (condition) { passes++; console.log('PASS', name); }
  else { failures++; console.log('FAIL', name, extra); }
};

// An exception that stopped the suite
export const crash = (error) => {
  failures++;
  console.log('CRASH', error?.stack || error);
};

let pagesOpened = false;
export const pageErrors = [];
export const consoleErrors = [];

// Prints the summary and ends the process
export async function finish() {
  await stopServer();
  if (pagesOpened) {
    console.log('\npage errors:', pageErrors.length ? pageErrors : 'none');
    const unexpectedConsole = consoleErrors.filter((e) => !/Socket connection error|Failed to load resource/.test(e));
    console.log('unexpected console errors:', unexpectedConsole.length ? unexpectedConsole : 'none');
    if (pageErrors.length) failures++;
  }
  console.log(`\n${passes} passed, ${failures} failed`);
  process.exit(failures ? 1 : 0);
}

// Ends the suite without running it (tests/run.js reports it as skipped)
export async function skip(reason) {
  await stopServer();
  console.log(`SKIPPED: ${reason}`);
  process.exit(0);
}

// ---------- the test database ----------
// The suite starts on an empty test database, once: a server restarted later keeps its data
let databaseReady = false;
export async function freshDatabase() {
  if (databaseReady) return;
  await resetTestDatabase();
  databaseReady = true;
}

// A connected client of the test database (end it when done)
export async function testDb() {
  await freshDatabase();
  return testDbClient();
}

// The rows of one query on the test database
export async function sql(text, params) {
  const db = await testDb();
  try {
    return (await db.query(text, params)).rows;
  } finally {
    await db.end();
  }
}

// ---------- the server ----------
export let server = null;
let serverOutputText = '';

// The server's environment: the test database, port, uploads and secret. Settings .env may hold
// for a real installation (a proxy, another site) are cleared: dotenv keeps what is already set.
export const serverEnv = (extra) => ({
  ...process.env,
  PORT: String(PORT),
  DB_NAME: TEST_DB,
  UPLOADS_DIR,
  JWT_SECRET: TEST_SECRET,
  TRUST_PROXY: '',
  CLIENT_URL: '',
  NODE_ENV: '',
  // Some suites read the server's info and warning lines
  LOG_LEVEL: 'info',
  ...extra
});

const answers = async () => {
  try { return (await fetch(`${BASE}/health`)).ok; } catch { return false; }
};

// Starts the server (on a fresh test database the first time) and waits until it answers.
// extra: environment variables to add or replace, such as { TRUST_PROXY: '1' }.
export async function startServer(extra = {}) {
  await freshDatabase();
  if (await answers()) {
    throw new Error(`something already answers on port ${PORT}: stop it, or set TEST_PORT`);
  }
  serverOutputText = '';
  server = spawn(process.execPath, ['server/index.js'], { cwd: ROOT, env: serverEnv(extra) });
  const keep = (data) => { appendFileSync(LOG, data); serverOutputText += data; };
  server.stdout.on('data', keep);
  server.stderr.on('data', keep);
  for (let i = 0; i < 75; i++) {
    if (server.exitCode !== null) {
      throw new Error(`the server stopped (exit ${server.exitCode}):\n${serverOutputText.slice(-2000)}`);
    }
    if (await answers()) return;
    await sleep(200);
  }
  throw new Error('the server did not start');
}

export function stopServer() {
  if (!server || server.exitCode !== null || server.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => { server.once('exit', resolve); server.kill(); });
}

// What the running (or last) server printed
export const serverOutput = () => serverOutputText;
// What every server of this suite printed
export const logText = () => readFileSync(LOG, 'utf8');

// Runs a server that should refuse to start: its exit code, output and the time it took
export function runRefused(extra) {
  return new Promise((resolve) => {
    const started = Date.now();
    let output = '';
    const child = spawn(process.execPath, ['server/index.js'], { cwd: ROOT, env: serverEnv(extra) });
    child.stdout.on('data', (d) => { output += d; });
    child.stderr.on('data', (d) => { output += d; });
    const timer = setTimeout(() => child.kill(), 15000);
    child.on('exit', (code) => { clearTimeout(timer); resolve({ code, output, ms: Date.now() - started }); });
  });
}

// A server or a folder left behind would get in the way of the next run
process.on('exit', () => {
  if (server && server.exitCode === null) server.kill();
  if (failures === 0) rmSync(TMP, { recursive: true, force: true });
  else console.log(`\nfiles of this run (server log, uploads): ${TMP}`);
});

// ---------- fixtures ----------
// CRC-32 of a buffer, which PNG chunks carry (zlib.crc32 exists only from Node 22.2)
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
export const crc32 = (buffer) => {
  let c = 0xffffffff;
  for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

// A w x h PNG with a gradient (different sizes give different files)
export function png(w, h) {
  const row = w * 3 + 1;
  const raw = Buffer.alloc(row * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = y * row + 1 + x * 3;
    raw[o] = 90; raw[o + 1] = (x * 255 / w) | 0; raw[o + 2] = (y * 255 / h) | 0;
  }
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
writeFileSync(PNG_PATH, png(400, 300));

export const b64url = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
export const fakeJwt = (payload) => `${b64url({ alg: 'HS256', typ: 'JWT' })}.${b64url(payload)}.not-a-real-signature`;

export async function api(method, path, body) {
  const res = await fetch(`${BASE}/api${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return res.json().catch(() => ({}));
}

// ---------- the browser ----------
// Chrome or Edge already on this computer (puppeteer-core downloads none); BROWSER_PATH wins
const BROWSERS = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Google/Chrome/Application/chrome.exe'),
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/microsoft-edge',
  '/snap/bin/chromium'
];

export async function launchBrowser() {
  const path = process.env.BROWSER_PATH || BROWSERS.find((p) => p && existsSync(p));
  if (!path) await skip('no Chrome or Edge found: set BROWSER_PATH to one');
  if (!existsSync(path)) throw new Error(`BROWSER_PATH does not exist: ${path}`);
  return puppeteer.launch({ executablePath: path, headless: true, args: ['--no-first-run'] });
}

// The page asks with its own dialogs (client/dialogs.js), not the browser's alert, confirm and
// prompt. This hands each of them to the page's 'dialog' listeners as if it were the browser's:
// d.type(), d.message(), d.accept(text) and d.dismiss() work the same, and d.appDialog is true
// (a dialog of the browser's own has none). Dialogs with a form of their own (kind "custom",
// such as a check's) are left to the test. Call it before the page's first goto.
let appDialogCount = 0;
export async function answerAppDialogs(page) {
  await page.exposeFunction('__appDialogOpened', (id, kind, message) => {
    const inPage = (fn, ...args) => page.evaluate(fn, id, ...args).catch(() => {});
    const dialog = {
      appDialog: true,
      type: () => kind,
      message: () => message,
      defaultValue: () => '',
      accept: (value) => inPage((dialogId, text) => {
        const el = document.querySelector(`[data-test-dialog="${dialogId}"]`);
        if (!el) return;
        const field = el.querySelector('.app-dialog-input');
        if (field && text !== undefined && text !== null) field.value = text;
        el.querySelector('.app-dialog-ok').click();
      }, value),
      dismiss: () => inPage((dialogId) => {
        const el = document.querySelector(`[data-test-dialog="${dialogId}"]`);
        el?.querySelector('.app-dialog-cancel, .app-dialog-ok')?.click();
      })
    };
    page.emit('dialog', dialog);
  });
  await page.evaluateOnNewDocument((prefix) => {
    let count = 0;
    new MutationObserver((records) => records.forEach((r) => r.addedNodes.forEach((n) => {
      const el = n.querySelector?.('.app-dialog[data-dialog-kind]');
      if (!el || el.dataset.dialogKind === 'custom') return;
      el.dataset.testDialog = `${prefix}-${++count}`;
      const message = el.querySelector('.app-dialog-message')?.textContent
        || el.querySelector('.app-dialog-title')?.textContent || '';
      window.__appDialogOpened(el.dataset.testDialog, el.dataset.dialogKind, message);
    }))).observe(document, { childList: true, subtree: true });
  }, `d${++appDialogCount}`);
}

export async function newPage(browser, label) {
  pagesOpened = true;
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  page.label = label;
  page.dialogs = [];
  page.promptAnswers = [];
  page.on('dialog', async (d) => {
    page.dialogs.push({ type: d.type(), message: d.message(), native: !d.appDialog });
    if (d.type() === 'prompt') await d.accept(page.promptAnswers.shift() ?? '');
    else await d.accept();
  });
  await answerAppDialogs(page);
  page.on('pageerror', (e) => pageErrors.push(`${label}: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(`${label}: ${m.text()}`); });
  // Keep every toast message (they disappear after 5 s)
  await page.evaluateOnNewDocument(() => {
    window.__msgs = [];
    new MutationObserver((records) => records.forEach((r) => r.addedNodes.forEach((n) => {
      if (n.classList?.contains('message') && n.parentElement?.id === 'message-container') {
        window.__msgs.push({ type: n.className, text: n.textContent });
      }
    }))).observe(document, { childList: true, subtree: true });
  });
  await page.goto(BASE, { waitUntil: 'networkidle0' });
  return page;
}

// DOM click: toasts (top-right, 5 s) would catch a mouse click
export const click = (page, sel) => page.$eval(sel, (el) => el.click());
export const msgs = (page) => page.evaluate(() => window.__msgs);
export const text = (page, sel) => page.$eval(sel, (el) => el.textContent);
export const visible = (page, sel) => page.$eval(sel, (el) => !el.classList.contains('hidden') && getComputedStyle(el).display !== 'none').catch(() => false);
export const waitText = (page, sel, needle, timeout = 5000) =>
  page.waitForFunction((s, n) => document.querySelector(s)?.textContent.includes(n), { timeout }, sel, needle).then(() => true, () => false);
export const waitNoText = (page, sel, needle, timeout = 5000) =>
  page.waitForFunction((s, n) => !document.querySelector(s)?.textContent.includes(n), { timeout }, sel, needle).then(() => true, () => false);
export const waitMsg = (page, needle, timeout = 5000) =>
  page.waitForFunction((n) => window.__msgs.some((m) => m.text.includes(n)), { timeout }, needle).then(() => true, () => false);

export async function clickRoomJoin(page, roomName) {
  await page.evaluate((name) => {
    const item = [...document.querySelectorAll('#rooms-list .room-item')].find((el) => el.textContent.includes(name));
    item.querySelector('.join-room-btn').click();
  }, roomName);
  await page.waitForSelector('#room-view:not(.hidden)');
  await page.waitForFunction(() => document.querySelectorAll('#scene-tabs .tab-btn:not(.add-btn)').length > 0);
}

export async function leaveRoom(page) {
  await click(page, '#leave-room-btn');
  await page.waitForSelector('#room-selection:not(.hidden)');
}

export async function clickSceneTab(page, name) {
  await page.evaluate((n) => {
    const tab = [...document.querySelectorAll('#scene-tabs .tab-btn')].find((t) => t.querySelector('.tab-name')?.textContent === n);
    tab.querySelector('.tab-name').click();
  }, name);
}

export async function wheelOnceAndReadScale(page) {
  const box = await (await page.$('#scene-resource-display')).boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel({ deltaY: -100 });
  await sleep(150);
  return page.$eval('.resource-transform-container', (el) => el.style.transform);
}

