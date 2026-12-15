import express from 'express';
import * as authService from '../services/auth.service.js';
import * as imageService from '../services/image.service.js';
import * as passwordReset from '../services/passwordReset.service.js';
import { mailEnabled, sendResetLink } from '../services/mail.service.js';
import { authenticateToken } from '../middleware/auth.middleware.js';
import { getIO, closeRoomSafe, endUserConnectionsSafe } from '../socket/index.js';
import { roomChannel } from '../socket/broadcast.js';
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

// Checks the account's password before it changes or the account goes. Wrong passwords count
// as at login: a session someone else took must not guess its way further. Returns true, or
// answers (403, 429) and returns false.
const checkAccountPassword = async (req, res, password) => {
  const address = requestAddress(req);
  const attempt = [
    [limits.loginAccount, `${address}|${req.user.username.toLowerCase()}`],
    [limits.loginAddress, address]
  ];
  const allowed = takeAttempt(attempt);
  if (!allowed.allowed) {
    logger.warn('Password attempts limit reached:', { address, userId: req.user.id });
    sendTooManyAttempts(res, allowed.retryAfter);
    return false;
  }

  let matches;
  try {
    matches = await authService.passwordMatches(req.user.id, password);
  } catch (error) {
    giveBackAttempt(attempt);
    throw error;
  }

  if (!matches) {
    res.status(HTTP_STATUS.FORBIDDEN).json({ error: 'Wrong password', code: 'WRONG_PASSWORD' });
    return false;
  }

  limits.loginAccount.reset(attempt[0][1]);
  limits.loginAddress.giveBack(address);
  return true;
};

// A fresh token for this session, so that it does not run out while the account is in use
// (see renewUserToken). The moment the request came is taken before its token is checked.
const noteArrival = (req, res, next) => {
  req.receivedAt = Date.now();
  next();
};

router.post('/renew', noteArrival, authenticateToken, (req, res) => {
  res.json({ token: authService.renewUserToken(req.tokenPayload, req.receivedAt) });
});

// Sign out everywhere: every session of the account ends, this one too (a lost phone, a
// computer someone else may use)
router.post('/sign-out-everywhere', authenticateToken, async (req, res) => {
  try {
    await authService.endAllSessions(req.user.id);
    await endUserConnectionsSafe(req.user.id);
    res.json({ message: 'Signed out everywhere' });
  } catch (error) {
    logger.error('Sign out everywhere error:', error);
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ error: 'Failed to sign out everywhere' });
  }
});

// Change the password: { currentPassword, newPassword }. Every session of the account ends,
// on other devices too; this page gets a new token.
router.put('/password', authenticateToken, async (req, res) => {
  const { currentPassword, newPassword } = req.body ?? {};

  const newPasswordError = authService.checkNewPassword(newPassword);
  if (newPasswordError) {
    return res.status(HTTP_STATUS.BAD_REQUEST).json({ error: newPasswordError });
  }

  try {
    if (!(await checkAccountPassword(req, res, currentPassword))) return;

    const token = await authService.changePassword(req.user.id, req.user.username, newPassword);
    await endUserConnectionsSafe(req.user.id);

    res.json({ message: 'Password changed', token });
  } catch (error) {
    logger.error('Change password error:', error);
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ error: 'Failed to change the password' });
  }
});

// What the login page may offer: a "forgot password" form when mail is set up
router.get('/options', (req, res) => {
  res.json({ resetByEmail: mailEnabled() });
});

// Ask for a password reset letter: { login } (a name or an address). The answer is the same
// whether or not the account exists, and comes before the letter is sent, so neither its
// words nor its time tell who has an account.
router.post('/forgot-password', (req, res) => {
  if (!mailEnabled()) {
    return res.status(HTTP_STATUS.NOT_FOUND).json({ error: 'Password reset by email is off' });
  }

  const login = typeof req.body?.login === 'string' ? req.body.login.trim() : '';
  if (!login || [...login].length > 254) {
    return res.status(HTTP_STATUS.BAD_REQUEST).json({ error: 'Enter your username or email' });
  }

  const address = requestAddress(req);
  const attempt = limits.resetMail.take(address);
  if (!attempt.allowed) {
    logger.warn('Password reset letters limit reached:', { address });
    return sendTooManyAttempts(res, attempt.retryAfter);
  }

  res.json({ message: 'If the account exists, a letter is on its way' });

  (async () => {
    const account = await passwordReset.findAccount(login);
    if (!account?.email) return;
    if (!limits.resetMailAccount.take(String(account.id)).allowed) {
      logger.warn('Password reset letters limit reached for an account:', { userId: account.id });
      return;
    }
    const { token } = await passwordReset.createResetToken(account.id);
    await sendResetLink(account, passwordReset.resetLink(token));
  })().catch((error) => logger.error('Password reset letter error:', error));
});

// Set a new password with a reset link: { token, password }. The link stops working, and every
// session of the account ends.
router.post('/reset-password', async (req, res) => {
  const { token, password } = req.body ?? {};

  const passwordError = authService.checkNewPassword(password);
  if (passwordError) {
    return res.status(HTTP_STATUS.BAD_REQUEST).json({ error: passwordError });
  }

  const address = requestAddress(req);
  const attempt = limits.resetLink.take(address);
  if (!attempt.allowed) {
    logger.warn('Password reset link attempts limit reached:', { address });
    return sendTooManyAttempts(res, attempt.retryAfter);
  }

  try {
    const account = await passwordReset.resetPassword(token, password);
    if (!account) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({
        error: 'The reset link is wrong, used or expired',
        code: 'RESET_LINK_INVALID'
      });
    }

    limits.resetLink.giveBack(address);
    await endUserConnectionsSafe(account.userId);
    res.json({ message: 'Password changed', username: account.username });
  } catch (error) {
    limits.resetLink.giveBack(address);
    logger.error('Password reset error:', error);
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ error: 'Failed to change the password' });
  }
});

// Delete the account: { password }. Its rooms and worlds go with it, and so do its characters
// in other rooms; whoever is in those rooms is told.
router.delete('/account', authenticateToken, async (req, res) => {
  try {
    if (!(await checkAccountPassword(req, res, req.body?.password))) return;

    const deleted = await authService.deleteAccount(req.user.id);
    if (!deleted) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ error: 'Account not found' });
    }

    await endUserConnectionsSafe(req.user.id);

    for (const roomId of deleted.hostedRoomIds) {
      await closeRoomSafe(roomId);
      await imageService.removeRoomImagesSafe(roomId);
    }

    for (const character of deleted.characters) {
      try {
        getIO().to(roomChannel(character.roomId)).emit('character:deleted', { characterId: character.id });
      } catch (error) {
        logger.error('Failed to broadcast character deletion:', error);
      }
      imageService.pruneRoomPortraitsSafe(character.roomId);
    }

    res.json({ message: 'Account deleted' });
  } catch (error) {
    logger.error('Delete account error:', error);
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ error: 'Failed to delete the account' });
  }
});

export default router;
