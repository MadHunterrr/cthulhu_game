import { readFileSync } from 'fs';
import {
  BASE, LOG, check, crash, pageErrors, finish, startServer, stopServer,
  launchBrowser, newPage, click, msgs, waitMsg
} from '../helpers/harness.js';

// ===== Registration: field checks, trimming, taken names in any case, no internal error texts =====
// Run: node tests/browser/registration.test.js

async function call(method, path, body, raw) {
  const res = await fetch(`${BASE}/api${path}`, {
    method, headers: { 'Content-Type': 'application/json' },
    body: raw !== undefined ? raw : body ? JSON.stringify(body) : undefined
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
const register = (fields) => call('POST', '/auth/register', fields);
const login = (username, password) => call('POST', '/auth/login', { username, password });

// The messages the user may see from registration; anything else is an internal text
const KNOWN = new Set([
  'Username, email, and password are required',
  'Username must be between 1 and 50 characters',
  'Username contains characters that are not allowed',
  'Email address is not valid',
  'Password must be at least 6 characters',
  'Password must be at most 72 bytes long',
  'Username or email already exists',
  'Registration failed',
  'Request body is not valid JSON'
]);
const seen = [];
const expect = async (name, fields, status, message) => {
  const r = await register(fields);
  seen.push(r);
  check(name, r.status === status && (message === undefined || r.body.error === message), `${r.status} ${JSON.stringify(r.body)}`);
  return r;
};

await startServer();
const browser = await launchBrowser();

try {
  // ---- trimming ----
  const r1 = await expect('R1 a name and an address with spaces around them register', { username: '  Keeper  ', email: ' Keeper@Test.Local ', password: 'secret123' }, 201);
  check('R1b the name is stored trimmed, the address trimmed and in lower case', r1.body.user?.username === 'Keeper' && r1.body.user?.email === 'keeper@test.local', JSON.stringify(r1.body.user));
  check('R1c login with the name as stored works', (await login('Keeper', 'secret123')).status === 200);
  check('R1d login with spaces around the name works too', (await login(' Keeper ', 'secret123')).status === 200);
  check('R1e the password is not trimmed', (await login('Keeper', ' secret123 ')).status === 401);

  // ---- taken names and addresses, in any case ----
  await expect('R2 the same name in another case is taken', { username: 'keeper', email: 'other1@test.local', password: 'secret123' }, 409, 'Username or email already exists');
  await expect('R2b the same address in another case is taken', { username: 'Another', email: 'KEEPER@test.local', password: 'secret123' }, 409, 'Username or email already exists');
  await expect('R2c the same name with spaces is taken', { username: ' Keeper', email: 'other2@test.local', password: 'secret123' }, 409, 'Username or email already exists');

  // ---- types ----
  const REQUIRED = 'Username, email, and password are required';
  await expect('R3 a number as the password', { username: 'Num', email: 'num@test.local', password: 123456 }, 400, REQUIRED);
  await expect('R3b an array as the name', { username: ['a', 'b'], email: 'arr@test.local', password: 'secret123' }, 400, REQUIRED);
  await expect('R3c an object as the address', { username: 'Obj', email: { a: 1 }, password: 'secret123' }, 400, REQUIRED);
  await expect('R3d a name of spaces only', { username: '   ', email: 'sp@test.local', password: 'secret123' }, 400, REQUIRED);
  await expect('R3e no fields at all', {}, 400, REQUIRED);
  const notJson = await call('POST', '/auth/register', null, 'username=x&email=y&password=z');
  seen.push(notJson);
  check('R3f a body that is not JSON: 400, not the parser\'s text', notJson.status === 400 && notJson.body.error === 'Request body is not valid JSON', `${notJson.status} ${JSON.stringify(notJson.body)}`);

  // ---- lengths ----
  await expect('R4 a name of 51 characters', { username: 'n'.repeat(51), email: 'long@test.local', password: 'secret123' }, 400, 'Username must be between 1 and 50 characters');
  await expect('R4b a name of 50 characters registers', { username: 'n'.repeat(50), email: 'fifty@test.local', password: 'secret123' }, 201);
  await expect('R4c a name of 50 emoji registers (one character each, as the database counts)', { username: '🐙'.repeat(50), email: 'emoji@test.local', password: 'secret123' }, 201);
  await expect('R4d an address of 255 characters', { username: 'LongMail', email: 'm'.repeat(240) + '@test.local.example', password: 'secret123' }, 400, 'Email address is not valid');
  await expect('R4e a password of 5 characters', { username: 'Short', email: 'short@test.local', password: '12345' }, 400, 'Password must be at least 6 characters');
  await expect('R4f a password of 73 bytes', { username: 'LongPass', email: 'lp@test.local', password: 'p'.repeat(73) }, 400, 'Password must be at most 72 bytes long');
  await expect('R4g a password of 37 Cyrillic letters (74 bytes)', { username: 'LongPass', email: 'lp@test.local', password: 'ж'.repeat(37) }, 400, 'Password must be at most 72 bytes long');
  await expect('R4h a password of 72 bytes registers', { username: 'Pass72', email: 'p72@test.local', password: 'p'.repeat(72) }, 201);
  check('R4i ... and logs in', (await login('Pass72', 'p'.repeat(72))).status === 200);

  // ---- characters ----
  const NOT_ALLOWED = 'Username contains characters that are not allowed';
  await expect('R5 a name with a line break', { username: 'Two\nLines', email: 'nl@test.local', password: 'secret123' }, 400, NOT_ALLOWED);
  await expect('R5b a name with NUL (the database refuses it)', { username: 'Nul\u0000Name', email: 'nul@test.local', password: 'secret123' }, 400, NOT_ALLOWED);
  await expect('R5c an address with NUL', { username: 'NulMail', email: 'a\u0000b@test.local', password: 'secret123' }, 400, 'Email address is not valid');
  await expect('R5d a Cyrillic name with a space inside registers', { username: 'Говард Лавкрафт', email: 'hpl@test.local', password: 'secret123' }, 201);

  // ---- addresses ----
  for (const [i, email] of ['abc', 'a@b', 'a b@test.local', '@test.local', 'a@', 'a@@test.local'].entries()) {
    await expect(`R6.${i} the address "${email}" is refused`, { username: `Mail${i}`, email, password: 'secret123' }, 400, 'Email address is not valid');
  }

  // ---- no internal texts ----
  const unknown = seen.filter(r => r.status !== 201 && !KNOWN.has(r.body.error));
  check('R7 every refusal is one of the messages written for the user', unknown.length === 0, JSON.stringify(unknown.slice(0, 3)));
  const log = readFileSync(LOG, 'utf8');
  check('R7b no registration reached the database with a wrong value', !/value too long|invalid byte sequence|data and salt arguments|data must be a string/i.test(log), log.match(/.*(value too long|invalid byte sequence|data and salt|data must be).*/i)?.[0]);

  // ---- the page: messages in Ukrainian, field limits ----
  const page = await newPage(browser, 'reg');
  await click(page, '#show-auth-btn');
  await click(page, '#show-register');
  await page.type('#register-username', 'Сторінка');
  await page.type('#register-email', 'не-адреса');
  await page.type('#register-password', 'secret123');
  await click(page, '#register-btn');
  check('U1 a wrong address shows the Ukrainian message', await waitMsg(page, 'Неправильна адреса пошти'), JSON.stringify(await msgs(page)));
  await page.$eval('#register-email', el => { el.value = ''; });
  await page.type('#register-email', 'page@test.local');
  await page.$eval('#register-password', el => { el.value = ''; });
  await page.type('#register-password', 'ж'.repeat(40));
  await click(page, '#register-btn');
  check('U2 a password too long shows the Ukrainian message with the number', await waitMsg(page, 'Пароль задовгий: не більше 72 байт'), JSON.stringify(await msgs(page)));
  await page.$eval('#register-username', el => { el.value = ''; });
  await page.type('#register-username', 'x'.repeat(60));
  check('U3 the name field takes at most 50 characters', (await page.$eval('#register-username', el => el.value.length)) === 50);
  await page.$eval('#register-username', el => { el.value = 'keeper'; });
  await page.$eval('#register-password', el => { el.value = 'secret123'; });
  await click(page, '#register-btn');
  check('U4 a name taken in another case shows the Ukrainian message', await waitMsg(page, 'Таке імʼя користувача або пошта вже зареєстровані'), JSON.stringify(await msgs(page)));
  await page.$eval('#register-username', el => { el.value = '  Сторінка  '; });
  await click(page, '#register-btn');
  check('U5 a correct registration goes through', await waitMsg(page, 'Реєстрація'), JSON.stringify(await msgs(page)));
  await page.type('#login-username', ' Сторінка ');
  await page.type('#login-password', 'secret123');
  await click(page, '#login-btn');
  check('U6 login with spaces around the name works from the page', await page.waitForSelector('#main-section:not(.hidden)', { timeout: 5000 }).then(() => true, () => false));
} catch (e) {
  crash(e);
} finally {
  await browser.close();
  await stopServer();
}
console.log(pageErrors.length ? `page errors:\n${pageErrors.join('\n')}` : 'page errors: none');
await finish();
