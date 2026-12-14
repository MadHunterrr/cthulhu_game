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

// Register new user. The user sees only the messages written here: database and library
// errors go to the log.
router.post('/register', async (req, res) => {
  const fields = authService.checkRegistration(req.body ?? {});
  if (fields.error) {
    return res.status(HTTP_STATUS.BAD_REQUEST).json({ error: fields.error });
  }

  const address = requestAddress(req);
  const attempt = limits.register.take(address);
  if (!attempt.allowed) {
    logger.warn('Registration limit reached:', { address });
    return sendTooManyAttempts(res, attempt.retryAfter);
  }

  try {
    const user = await authService.registerUser(fields.username, fields.email, fields.password);

    if (!user) {
      return res.status(HTTP_STATUS.CONFLICT).json({ error: 'Username or email already exists' });
    }

    res.status(HTTP_STATUS.CREATED).json({
      message: 'User registered successfully',
      user
    });
  } catch (error) {
    // Not the user's mistake: the attempt does not count
    limits.register.giveBack(address);
    logger.error('Registration error:', error);
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ error: 'Registration failed' });
  }
});

// Login. Wrong passwords are limited per account and per address (see utils/rateLimit.js).
router.post('/login', async (req, res) => {
  const { password } = req.body ?? {};
  // Names are stored trimmed (see checkRegistration)
  const username = typeof req.body?.username === 'string' ? req.body.username.trim() : '';

  if (typeof password !== 'string' || !username || !password) {
    return res.status(HTTP_STATUS.BAD_REQUEST).json({
      error: 'Username and password are required'
    });
  }

  if ([...username].length > authService.MAX_USERNAME_LENGTH) {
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
