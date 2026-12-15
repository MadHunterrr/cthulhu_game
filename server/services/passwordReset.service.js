// Forgotten passwords. A reset link carries a random token; the database keeps only its SHA-256,
// so a copy of the database cannot be used to reset anyone's password. A link works once and
// for PASSWORD_RESET_TTL_MINUTES. The server's operator makes links with
// `npm run user:reset-link -- <name or email>`; with mail set up (see mail.service.js) people can
// ask for one themselves.
import crypto from 'crypto';
import bcrypt from 'bcrypt';
import db from '../db/index.js';
import { config } from '../config.js';
import { logger } from '../utils/logger.js';

const SALT_ROUNDS = 10;
const TOKEN_BYTES = 32;
// base64url of 32 bytes
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export const resetLinkTtlMs = () => config.passwordReset.ttlMinutes * 60 * 1000;

const hashToken = (token) => crypto.createHash('sha256').update(token).digest('hex');

export const isResetToken = (token) => typeof token === 'string' && TOKEN_PATTERN.test(token);

// The account with this name or address (either, in any case of letters), or null
export const findAccount = async (login) => {
  const text = typeof login === 'string' ? login.trim() : '';
  if (!text) return null;

  const result = await db.query(
    `SELECT id, username, email FROM users
     WHERE lower(username) = lower($1) OR lower(email) = lower($1)
     ORDER BY lower(username) = lower($1) DESC
     LIMIT 1`,
    [text]
  );
  return result.rows[0] ?? null;
};

// A new reset token for the account. Its earlier links stop working, and expired links of
// all accounts are cleared.
export const createResetToken = async (userId) => {
  const token = crypto.randomBytes(TOKEN_BYTES).toString('base64url');
  const expiresAt = new Date(Date.now() + resetLinkTtlMs());

  await db.transaction(async (client) => {
    await client.query('DELETE FROM password_resets WHERE user_id = $1 OR expires_at < now()', [userId]);
    await client.query(
      'INSERT INTO password_resets (user_id, token_hash, expires_at) VALUES ($1, $2, $3)',
      [userId, hashToken(token), expiresAt]
    );
  });

  logger.info('Password reset link made:', { userId });
  return { token, expiresAt };
};

// The page's address that opens the reset form for this token
export const resetLink = (token) => {
  const base = (config.publicUrl || `http://localhost:${config.port}`).replace(/\/+$/, '');
  return `${base}/#reset=${token}`;
};

// Sets the new password if the token is valid: the link stops working, and every session of the
// account ends. Returns { userId, username }, or null for a token that is wrong, used or expired.
export const resetPassword = async (token, newPassword) => {
  if (!isResetToken(token)) return null;
  const passwordHash = await bcrypt.hash(newPassword, SALT_ROUNDS);

  const account = await db.transaction(async (client) => {
    const found = await client.query(
      `SELECT r.user_id, u.username FROM password_resets r JOIN users u ON u.id = r.user_id
       WHERE r.token_hash = $1 AND r.expires_at > now()
       FOR UPDATE OF r`,
      [hashToken(token)]
    );
    const row = found.rows[0];
    if (!row) return null;

    await client.query(
      'UPDATE users SET password_hash = $1, tokens_valid_after = $2 WHERE id = $3',
      [passwordHash, new Date(), row.user_id]
    );
    await client.query('DELETE FROM password_resets WHERE user_id = $1', [row.user_id]);
    return { userId: row.user_id, username: row.username };
  });

  if (account) logger.info('Password reset:', { userId: account.userId });
  return account;
};
