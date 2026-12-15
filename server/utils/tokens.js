import jwt from 'jsonwebtoken';
import { config } from '../config.js';

// A session ends after 30 days without use: pages renew their token while in use (POST
// /api/auth/renew), and a password change or "sign out everywhere" ends it at once
const USER_TOKEN_EXPIRY = '30d';
const GUEST_TOKEN_EXPIRY = '30d';
const GUEST_TOKEN_TYPE = 'guest';

// Error code sent to the client (HTTP and socket) when its token is missing, invalid or expired
export const TOKEN_INVALID = 'TOKEN_INVALID';

// When a token was issued, to the millisecond (JWT's iat counts seconds). A token issued before
// its account's password changed, its room's key changed or its character moved to another
// device no longer counts (see services/session.service.js). Null for tokens issued before
// this claim existed.
export const tokenIssuedAt = (payload) => (Number.isFinite(payload?.issuedAt) ? payload.issuedAt : null);

// issuedAt (ms): the moment the password or the room key was found right, taken before it was
// read. A password or key changed while the token was being made then ends it too.

// A user token proves that its holder signed in with this account's password.
export const signUserToken = ({ userId, username, issuedAt = Date.now() }) =>
  jwt.sign({ userId, username, issuedAt }, config.jwt.secret, { expiresIn: USER_TOKEN_EXPIRY });

// A guest token proves that its holder owns one anonymous character in one room.
export const signGuestToken = ({ roomId, characterId, nickname, issuedAt = Date.now() }) =>
  jwt.sign(
    { type: GUEST_TOKEN_TYPE, roomId, characterId, nickname, issuedAt },
    config.jwt.secret,
    { expiresIn: GUEST_TOKEN_EXPIRY }
  );

export const verifyToken = (token) => jwt.verify(token, config.jwt.secret);

export const isGuestPayload = (payload) => payload?.type === GUEST_TOKEN_TYPE;
