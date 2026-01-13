import jwt from 'jsonwebtoken';
import { HTTP_STATUS } from '../utils/constants.js';
import { logger } from '../utils/logger.js';

export const authenticateToken = (req, res, next) => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1]; // Bearer TOKEN

  if (!token) {
    return res.status(HTTP_STATUS.UNAUTHORIZED).json({
      error: 'Access token required'
    });
  }

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    req.user = {
      id: decoded.userId,
      username: decoded.username
    };
    next();
  } catch (error) {
    logger.error('Token verification failed:', error);
    return res.status(HTTP_STATUS.FORBIDDEN).json({
      error: 'Invalid or expired token'
    });
  }
};

export const optionalAuth = (req, res, next) => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  if (!token) {
    return next();
  }

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    req.user = {
      id: decoded.userId,
      username: decoded.username
    };
  } catch (error) {
    logger.warn('Optional auth failed, continuing without user');
  }

  next();
};
