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

// Images in this app are uploaded files stored as data URLs.
// Anything else (javascript:, external URLs, CSS tricks) is dropped.
const DATA_IMAGE_URL = /^data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=\s]+$/i;

export function safeImageUrl(value) {
  return typeof value === 'string' && DATA_IMAGE_URL.test(value) ? value : '';
}

// For CSS url("..."): only safe data URLs, which contain no quotes or brackets
export function cssImageUrl(value) {
  const url = safeImageUrl(value);
  return url ? `url("${url}")` : '';
}

// True if a JWT's exp has passed. The server still checks the token;
// this only spares the user a screen that would fail on its first request.
// A token we cannot read is left for the server to judge.
export function isTokenExpired(token) {
  try {
    const payload = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const { exp } = JSON.parse(atob(payload));
    return typeof exp === 'number' && exp * 1000 <= Date.now();
  } catch {
    return false;
  }
}
