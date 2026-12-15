import { HTTP_STATUS } from '../utils/constants.js';
import { logger } from '../utils/logger.js';
import { verifyToken, isGuestPayload, TOKEN_INVALID } from '../utils/tokens.js';
import { tokenStands } from '../services/session.service.js';

const getBearerToken = (req) => {
  const authHeader = req.headers['authorization'];
  return authHeader && authHeader.split(' ')[1]; // Bearer TOKEN
};

// 401 + code tells the client its session is over and it must sign in again
const sessionOver = (res) =>
  res.status(HTTP_STATUS.UNAUTHORIZED).json({
    error: 'Invalid or expired token',
    code: TOKEN_INVALID
  });

// The token's payload, or null once the response is sent
const decodeToken = async (req, res) => {
  const token = getBearerToken(req);

  if (!token) {
    res.status(HTTP_STATUS.UNAUTHORIZED).json({
      error: 'Access token required'
    });
    return null;
  }

  let decoded;
  try {
    decoded = verifyToken(token);
  } catch (error) {
    logger.warn('Token verification failed:', error.message);
    sessionOver(res);
    return null;
  }

  // Signed, but ended since: the password or the room's key changed, the account or the
  // character is gone, or the character was taken back on another device
  if (!(await tokenStands(decoded))) {
    logger.warn('Token no longer valid:', isGuestPayload(decoded)
      ? { roomId: decoded.roomId, characterId: decoded.characterId }
      : { userId: decoded.userId });
    sessionOver(res);
    return null;
  }

  return decoded;
};

const userFrom = (decoded) => ({
  id: decoded.userId,
  username: decoded.username
});

const guestFrom = (decoded) => ({
  roomId: decoded.roomId,
  characterId: decoded.characterId,
  nickname: decoded.nickname
});

// Registered users only
export const authenticateToken = async (req, res, next) => {
  try {
    const decoded = await decodeToken(req, res);
    if (!decoded) return;

    if (isGuestPayload(decoded)) {
      return res.status(HTTP_STATUS.FORBIDDEN).json({
        error: 'This action requires a registered account'
      });
    }

    req.user = userFrom(decoded);
    req.tokenPayload = decoded;
    next();
  } catch (error) {
    next(error);
  }
};

// Registered users (req.user) or room guests (req.guest)
export const authenticateUserOrGuest = async (req, res, next) => {
  try {
    const decoded = await decodeToken(req, res);
    if (!decoded) return;

    if (isGuestPayload(decoded)) {
      req.guest = guestFrom(decoded);
    } else {
      req.user = userFrom(decoded);
    }
    next();
  } catch (error) {
    next(error);
  }
};
