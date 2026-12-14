import express from 'express';
import * as authService from '../services/auth.service.js';
import { HTTP_STATUS } from '../utils/constants.js';
import { logger } from '../utils/logger.js';
import {
  limits,
  takeAttempt,
  giveBackAttempt,
  requestAddress,
  sendTooManyAttempts
} from '../utils/rateLimit.js';

const router = express.Router();

// Longest user name the users table can hold
const MAX_USERNAME_LENGTH = 50;

// Register new user
router.post('/register', async (req, res) => {
  try {
    const { username, email, password } = req.body;

    if (!username || !email || !password) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({
        error: 'Username, email, and password are required'
      });
    }

    const address = requestAddress(req);
    const attempt = limits.register.take(address);
    if (!attempt.allowed) {
      logger.warn('Registration limit reached:', { address });
      return sendTooManyAttempts(res, attempt.retryAfter);
    }

    const user = await authService.registerUser(username, email, password);

    res.status(HTTP_STATUS.CREATED).json({
      message: 'User registered successfully',
      user
    });
  } catch (error) {
    logger.error('Registration error:', error);

    if (error.message.includes('already exists')) {
      return res.status(HTTP_STATUS.CONFLICT).json({ error: error.message });
    }

    res.status(HTTP_STATUS.BAD_REQUEST).json({
      error: error.message || 'Registration failed'
    });
  }
});

// Login. Wrong passwords are limited per account and per address (see utils/rateLimit.js).
router.post('/login', async (req, res) => {
  const { username, password } = req.body ?? {};

  if (typeof username !== 'string' || typeof password !== 'string' || !username || !password) {
    return res.status(HTTP_STATUS.BAD_REQUEST).json({
      error: 'Username and password are required'
    });
  }

  if (username.length > MAX_USERNAME_LENGTH) {
    return res.status(HTTP_STATUS.UNAUTHORIZED).json({ error: 'Invalid username or password' });
  }

  const address = requestAddress(req);
  const attempt = [
    [limits.loginAccount, `${address}|${username.toLowerCase()}`],
    [limits.loginAddress, address]
  ];
  const allowed = takeAttempt(attempt);
  if (!allowed.allowed) {
    logger.warn('Login attempts limit reached:', { address, username });
    return sendTooManyAttempts(res, allowed.retryAfter);
  }

  try {
    const result = await authService.loginUser(username, password);

    if (!result) {
      return res.status(HTTP_STATUS.UNAUTHORIZED).json({ error: 'Invalid username or password' });
    }

    // The right password: earlier mistakes for this account no longer count
    limits.loginAccount.reset(attempt[0][1]);
    limits.loginAddress.giveBack(address);

    res.json({
      message: 'Login successful',
      token: result.token,
      user: result.user
    });
  } catch (error) {
    giveBackAttempt(attempt);
    logger.error('Login error:', error);
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ error: 'Login failed' });
  }
});

export default router;
