import jwt from 'jsonwebtoken';
import { config } from '../config.js';

const USER_TOKEN_EXPIRY = '24h';
const GUEST_TOKEN_EXPIRY = '30d';
const GUEST_TOKEN_TYPE = 'guest';

// Error code sent to the client (HTTP and socket) when its token is missing, invalid or expired
export const TOKEN_INVALID = 'TOKEN_INVALID';

// A user token proves that its holder signed in with this account's password.
export const signUserToken = ({ userId, username }) =>
  jwt.sign({ userId, username }, config.jwt.secret, { expiresIn: USER_TOKEN_EXPIRY });

// A guest token proves that its holder owns one anonymous character in one room.
export const signGuestToken = ({ roomId, characterId, nickname }) =>
  jwt.sign(
    { type: GUEST_TOKEN_TYPE, roomId, characterId, nickname },
    config.jwt.secret,
    { expiresIn: GUEST_TOKEN_EXPIRY }
  );

export const verifyToken = (token) => jwt.verify(token, config.jwt.secret);

export const isGuestPayload = (payload) => payload?.type === GUEST_TOKEN_TYPE;
