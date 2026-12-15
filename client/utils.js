import { i18n } from './i18n.js';

// Developer messages in the browser console, shown only after
// localStorage.setItem('debug', '1') and a reload
let debugOn = null;
export function debugLog(...args) {
  if (debugOn === null) {
    try {
      debugOn = Boolean(globalThis.localStorage?.getItem('debug'));
    } catch {
      debugOn = false;
    }
  }
  if (debugOn) console.log(...args);
}

// Escapes a value for use inside HTML text or a quoted HTML attribute
export function escapeHtml(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Images in this app are files uploaded to the server (room images and portraits, see
// server/services/image.service.js) or, in data older than that, data URLs.
// Anything else (javascript:, external URLs, CSS tricks) is dropped.
const ROOM_IMAGE_URL = /^\/uploads\/rooms\/\d+\/(portraits\/)?[0-9a-f]{32}\.(png|jpg|gif|webp|avif|bmp|svg)$/;
const DATA_IMAGE_URL = /^data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=\s]+$/i;

export function safeImageUrl(value) {
  return typeof value === 'string' && (ROOM_IMAGE_URL.test(value) || DATA_IMAGE_URL.test(value)) ? value : '';
}

// Image types the server accepts for uploads (it checks the file's content itself)
export const ROOM_IMAGE_TYPES = 'image/png,image/jpeg,image/gif,image/webp,image/avif,image/bmp';

// A type the server takes; an unknown one (some browsers leave it empty) is for the server to judge
export function isRoomImageType(file) {
  return !file.type || ROOM_IMAGE_TYPES.split(',').includes(file.type);
}

// The server takes images up to this size (MAX_IMAGE_BYTES in server/services/image.service.js)
const SERVER_IMAGE_LIMIT_MB = 10;

// The message for a failed image upload
export function uploadErrorMessage(error) {
  if (error?.status === 413) return i18n.t('messages.fileTooLarge', { size: SERVER_IMAGE_LIMIT_MB });
  if (error?.status === 415) return i18n.t('messages.invalidFileType');
  return i18n.t('messages.failedToUploadImage');
}

// For CSS url("..."): only safe addresses, which contain no quotes or brackets
export function cssImageUrl(value) {
  const url = safeImageUrl(value);
  return url ? `url("${url}")` : '';
}

// What a JWT says, or null if it cannot be read. Only the server can tell whether it is
// genuine and still counts.
export function tokenPayload(token) {
  try {
    const payload = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(atob(payload));
  } catch {
    return null;
  }
}

// True if a JWT's exp has passed. The server still checks the token;
// this only spares the user a screen that would fail on its first request.
// A token we cannot read is left for the server to judge.
export function isTokenExpired(token) {
  const exp = tokenPayload(token)?.exp;
  return typeof exp === 'number' && exp * 1000 <= Date.now();
}

// After too many wrong passwords or room keys, the server says how long to wait
// (see server/utils/rateLimit.js). Null for other errors.
export function tooManyAttemptsMessage(error) {
  if (error?.code !== 'TOO_MANY_ATTEMPTS') return null;
  const minutes = Math.max(1, Math.ceil((Number(error.retryAfter) || 60) / 60));
  return i18n.t('messages.tooManyAttempts', { minutes });
}
