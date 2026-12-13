import { HTTP_STATUS } from '../utils/constants.js';
import { logger } from '../utils/logger.js';
import { verifyToken, isGuestPayload, TOKEN_INVALID } from '../utils/tokens.js';

const getBearerToken = (req) => {
  const authHeader = req.headers['authorization'];
  return authHeader && authHeader.split(' ')[1]; // Bearer TOKEN
};

const decodeToken = (req, res) => {
  const token = getBearerToken(req);

  if (!token) {
    res.status(HTTP_STATUS.UNAUTHORIZED).json({
      error: 'Access token required'
    });
    return null;
  }

  try {
    return verifyToken(token);
  } catch (error) {
    logger.warn('Token verification failed:', error.message);
    // 401 + code tells the client its session is over and it must sign in again
    res.status(HTTP_STATUS.UNAUTHORIZED).json({
      error: 'Invalid or expired token',
      code: TOKEN_INVALID
    });
    return null;
  }
};

// Registered users only
export const authenticateToken = (req, res, next) => {
  const decoded = decodeToken(req, res);
  if (!decoded) return;

  if (isGuestPayload(decoded)) {
    return res.status(HTTP_STATUS.FORBIDDEN).json({
      error: 'This action requires a registered account'
    });
  }

  req.user = {
    id: decoded.userId,
    username: decoded.username
  };
  next();
};

// Registered users (req.user) or room guests (req.guest)
export const authenticateUserOrGuest = (req, res, next) => {
  const decoded = decodeToken(req, res);
  if (!decoded) return;

  if (isGuestPayload(decoded)) {
    req.guest = {
      roomId: decoded.roomId,
      characterId: decoded.characterId,
      nickname: decoded.nickname
    };
  } else {
    req.user = {
      id: decoded.userId,
      username: decoded.username
    };
  }
  next();
};
