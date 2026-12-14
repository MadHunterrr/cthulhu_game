// Expired sessions and the translation helper.
// Run: node tests/unit/session-and-i18n.test.js
import { pathToFileURL } from 'url';
import {
  ROOT, check, finish
} from '../helpers/harness.js';

const root = ROOT;
const { isTokenExpired } = await import(pathToFileURL(`${root}/client/utils.js`));
const { i18n } = await import(pathToFileURL(`${root}/client/i18n.js`));
const b64url = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = (p) => `${b64url({ alg: 'HS256' })}.${b64url(p)}.sig`;
const now = Math.floor(Date.now() / 1000);
check('expired token detected', isTokenExpired(jwt({ exp: now - 1 })) === true);
check('valid token not expired', isTokenExpired(jwt({ exp: now + 3600 })) === false);
check('token without exp left to server', isTokenExpired(jwt({ userId: 1 })) === false);
check('garbage left to server', isTokenExpired('garbage') === false && isTokenExpired('') === false);
check('base64url chars (- _) decoded', isTokenExpired(jwt({ exp: now - 1, n: '>>>???' })) === true);
check('t() fills params', i18n.t('worlds.confirmDelete', { name: 'Arkham' }).includes('«Arkham»'));
check('t() with $ patterns kept literal', i18n.t('worlds.confirmDelete', { name: "$& $' $1" }).includes("«$& $' $1»"));
check('t() keeps unknown placeholders', i18n.t('worlds.confirmDelete', { other: 1 }).includes('{name}'));
check('t() without params unchanged', i18n.t('rooms.showAll') === 'Показати всі');
check('t() missing key returns key', i18n.t('no.such.key', { a: 1 }) === 'no.such.key');
check('en has the same new keys', ['sessionExpired', 'connectionLost', 'connectionRestored'].every(k => i18n.translations.en.messages[k]) && ['filteredByWorld', 'filteredStandalone', 'showAll', 'noRoomsInFilter'].every(k => i18n.translations.en.rooms[k]));
await finish();
