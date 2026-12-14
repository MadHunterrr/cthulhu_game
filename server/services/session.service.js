import db from '../db/index.js';
import { isGuestPayload, tokenIssuedAt } from '../utils/tokens.js';

// A signed token is not enough: what it stands for may have changed since it was issued.
// A token counts only if it was issued at or after each moment that ended the earlier ones
// (columns added by migration 008).
const issuedSince = (payload, moment) => {
  if (!moment) return true;
  const issuedAt = tokenIssuedAt(payload);
  // Tokens from before issuedAt existed are older than any such moment
  return issuedAt !== null && issuedAt >= new Date(moment).getTime();
};

// A user's token: the account still exists, and its password has not changed since
const userTokenStands = async (payload) => {
  const { rows } = await db.query('SELECT tokens_valid_after FROM users WHERE id = $1', [payload.userId]);
  return rows.length > 0 && issuedSince(payload, rows[0].tokens_valid_after);
};

// A guest's token: their character is still in the room, the room's key has not changed since,
// and nobody has taken the character back on another device since
const guestTokenStands = async (payload) => {
  const { rows } = await db.query(
    `SELECT r.key_changed_at, c.guest_since
     FROM characters c JOIN rooms r ON r.id = c.room_id
     WHERE c.id = $1 AND c.room_id = $2 AND c.user_id IS NULL`,
    [payload.characterId, payload.roomId]
  );
  return rows.length > 0 &&
    issuedSince(payload, rows[0].key_changed_at) &&
    issuedSince(payload, rows[0].guest_since);
};

export const tokenStands = (payload) =>
  isGuestPayload(payload) ? guestTokenStands(payload) : userTokenStands(payload);

// A guest token as proof of owning this character, to take it back with the room's key and the
// nickname (on rejoining). A new room key does not end that proof, so that players come back
// to their characters with the new key; the character taken back on another device does.
export const guestTokenOwns = (payload, character) => issuedSince(payload, character.guest_since);
