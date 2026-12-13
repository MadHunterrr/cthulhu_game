import jwt from 'jsonwebtoken';

const GUEST_TOKEN_EXPIRY = '30d';
const GUEST_TOKEN_TYPE = 'guest';

const getSecret = () => process.env.JWT_SECRET;

// A guest token proves that its holder owns one anonymous character in one room.
export const signGuestToken = ({ roomId, characterId, nickname }) =>
  jwt.sign(
    { type: GUEST_TOKEN_TYPE, roomId, characterId, nickname },
    getSecret(),
    { expiresIn: GUEST_TOKEN_EXPIRY }
  );

export const verifyToken = (token) => jwt.verify(token, getSecret());

export const isGuestPayload = (payload) => payload?.type === GUEST_TOKEN_TYPE;
