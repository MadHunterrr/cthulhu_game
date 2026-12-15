import { isTokenExpired } from './utils.js';

// Guest tokens are kept in localStorage under guestToken:<room key>:<nickname>. A room's key
// may change: a token kept under an old key still proves which character is the guest's
// (see the server's findOwnGuestCharacter), so a join sends all of the nickname's tokens.
const GUEST_TOKEN_PREFIX = 'guestToken:';
const MAX_GUEST_TOKENS_SENT = 20;

export function guestTokenStorageKey(roomKey, nickname) {
  return `${GUEST_TOKEN_PREFIX}${roomKey}:${nickname}`;
}

// [{ storageKey, token }]: the tokens this browser keeps for the nickname, in any room.
// Expired ones are dropped on the way.
export function keptGuestTokens(nickname) {
  const storageKeys = [];
  for (let i = 0; i < localStorage.length; i++) {
    const storageKey = localStorage.key(i);
    if (!storageKey?.startsWith(GUEST_TOKEN_PREFIX)) continue;
    // A room key has no colon; a nickname may
    const rest = storageKey.slice(GUEST_TOKEN_PREFIX.length);
    const colon = rest.indexOf(':');
    if (colon > 0 && rest.slice(colon + 1) === nickname) storageKeys.push(storageKey);
  }

  const kept = [];
  for (const storageKey of storageKeys) {
    const token = localStorage.getItem(storageKey);
    if (!token || isTokenExpired(token)) {
      localStorage.removeItem(storageKey);
    } else {
      kept.push({ storageKey, token });
    }
  }
  return kept.slice(-MAX_GUEST_TOKENS_SENT);
}
