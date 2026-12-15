import bcrypt from 'bcrypt';
import db from '../db/index.js';
import { logger } from '../utils/logger.js';
import { signUserToken, tokenIssuedAt } from '../utils/tokens.js';

const SALT_ROUNDS = 10;

// The users table holds names of up to 50 characters (schema.sql)
export const MAX_USERNAME_LENGTH = 50;
// The longest address mail allows (the column holds 255)
const MAX_EMAIL_LENGTH = 254;
const MIN_PASSWORD_LENGTH = 6;
// bcrypt reads only the first 72 bytes: a longer password would match anything that starts the same
const MAX_PASSWORD_BYTES = 72;

// Line breaks and other control characters (NUL, which the database refuses, among them)
const CONTROL_CHARACTERS = /[\p{Cc}\u2028\u2029]/u;
// name@domain.zone without spaces: enough to catch a mistyped address
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// The registration fields as they are stored (the name trimmed, the address trimmed and in
// lower case), or { error } with the message for the user. Lengths count characters as the
// database does, so an emoji is one.
export const checkRegistration = ({ username, email, password } = {}) => {
  if (typeof username !== 'string' || typeof email !== 'string' || typeof password !== 'string' ||
      !username.trim() || !email.trim() || !password) {
    return { error: 'Username, email, and password are required' };
  }

  const name = username.trim();
  if ([...name].length > MAX_USERNAME_LENGTH) {
    return { error: `Username must be between 1 and ${MAX_USERNAME_LENGTH} characters` };
  }
  if (CONTROL_CHARACTERS.test(name)) {
    return { error: 'Username contains characters that are not allowed' };
  }

  const address = email.trim().toLowerCase();
  if ([...address].length > MAX_EMAIL_LENGTH || !EMAIL_PATTERN.test(address) || CONTROL_CHARACTERS.test(address)) {
    return { error: 'Email address is not valid' };
  }

  const passwordError = checkPassword(password);
  if (passwordError) {
    return { error: passwordError };
  }

  return { username: name, email: address, password };
};

// The message for a password that cannot be used, or null
const checkPassword = (password) => {
  if ([...password].length < MIN_PASSWORD_LENGTH) {
    return `Password must be at least ${MIN_PASSWORD_LENGTH} characters`;
  }
  if (Buffer.byteLength(password, 'utf8') > MAX_PASSWORD_BYTES) {
    return `Password must be at most ${MAX_PASSWORD_BYTES} bytes long`;
  }
  return null;
};

// The message for a new password that cannot be used, or null
export const checkNewPassword = (password) =>
  typeof password !== 'string' || !password ? 'New password is required' : checkPassword(password);

// Creates the account from fields checkRegistration gave. Returns null when the name or the
// address is taken, in any case of letters: "Keeper" cannot sit beside "keeper".
export const registerUser = async (username, email, password) => {
  const taken = await db.query(
    'SELECT 1 FROM users WHERE lower(username) = lower($1) OR lower(email) = lower($2) LIMIT 1',
    [username, email]
  );
  if (taken.rows.length > 0) {
    return null;
  }

  const passwordHash = await bcrypt.hash(password, SALT_ROUNDS);

  try {
    const result = await db.query(
      'INSERT INTO users (username, email, password_hash) VALUES ($1, $2, $3) RETURNING id, username, email, created_at',
      [username, email, passwordHash]
    );

    logger.info('User registered:', username);
    return result.rows[0];
  } catch (error) {
    // Unique violation: the same name or address registered a moment ago
    if (error.code === '23505') {
      return null;
    }
    throw error;
  }
};

// Checked when there is no such user, so that the answer takes as long as for a wrong
// password and does not tell which user names exist
const unknownUserHash = bcrypt.hash('no such user', SALT_ROUNDS);

// The session for this user name and password, or null if they do not match
export const loginUser = async (username, password) => {
  // Before the password is read: a password changed meanwhile ends this session too
  const checkedAt = Date.now();
  const result = await db.query(
    'SELECT id, username, email, password_hash FROM users WHERE username = $1',
    [username]
  );
  const user = result.rows[0];

  const isValid = await bcrypt.compare(password, user ? user.password_hash : await unknownUserHash);
  if (!user || !isValid) {
    return null;
  }

  logger.info('User logged in:', username);

  return {
    token: signUserToken({ userId: user.id, username: user.username, issuedAt: checkedAt }),
    user: {
      id: user.id,
      username: user.username,
      email: user.email
    }
  };
};

// Whether this is the account's password (false for an account that is gone)
export const passwordMatches = async (userId, password) => {
  const result = await db.query('SELECT password_hash FROM users WHERE id = $1', [userId]);
  const user = result.rows[0];
  if (typeof password !== 'string' || !password) return false;

  const isValid = await bcrypt.compare(password, user ? user.password_hash : await unknownUserHash);
  return Boolean(user) && isValid;
};

// Gives the account a new password. Every session it had ends (see session.service.js); the
// returned token starts a new one.
export const changePassword = async (userId, username, newPassword) => {
  const passwordHash = await bcrypt.hash(newPassword, SALT_ROUNDS);
  const changedAt = Date.now();
  await db.query(
    'UPDATE users SET password_hash = $1, tokens_valid_after = $2 WHERE id = $3',
    [passwordHash, new Date(changedAt), userId]
  );

  logger.info('Password changed:', { userId });
  // Issued at the change, so it counts
  return signUserToken({ userId, username, issuedAt: changedAt });
};

// Ends every session of the account, on every device, the one asking too ("sign out everywhere")
export const endAllSessions = async (userId) => {
  await db.query('UPDATE users SET tokens_valid_after = $1 WHERE id = $2', [new Date(), userId]);
  logger.info('Signed out everywhere:', { userId });
};

// A fresh token for a session in use, so that it does not run out while the account is used.
// It keeps the moment the session began: a password change or "sign out everywhere" since then
// (even one made while this token was being made) ends it as well. A token from before that
// moment was recorded counts from receivedAt, when the request came, before its token was checked.
export const renewUserToken = (payload, receivedAt) =>
  signUserToken({
    userId: payload.userId,
    username: payload.username,
    issuedAt: tokenIssuedAt(payload) ?? receivedAt
  });

// Deletes the account with everything that is its own: its worlds and rooms, its characters
// in other rooms, its rolls. Returns what the pages still open there must hear about:
// { hostedRoomIds, characters: [{ id, roomId }] } (its characters in other rooms).
export const deleteAccount = async (userId) => {
  const client = await db.getClient();

  try {
    await client.query('BEGIN');
    // Rooms and characters made meanwhile wait for this lock, so none is missed below
    const user = await client.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [userId]);
    if (user.rows.length === 0) {
      await client.query('ROLLBACK');
      return null;
    }

    const rooms = await client.query('SELECT id FROM rooms WHERE host_id = $1', [userId]);
    const characters = await client.query(
      `SELECT c.id, c.room_id FROM characters c JOIN rooms r ON r.id = c.room_id
       WHERE c.user_id = $1 AND r.host_id <> $1`,
      [userId]
    );
    // Its rooms, worlds, characters, participations and rolls go with it (ON DELETE CASCADE)
    await client.query('DELETE FROM users WHERE id = $1', [userId]);

    await client.query('COMMIT');
    logger.info('Account deleted:', { userId });

    return {
      hostedRoomIds: rooms.rows.map((row) => row.id),
      characters: characters.rows.map((row) => ({ id: row.id, roomId: row.room_id }))
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
};

export const getUserById = async (userId) => {
  const result = await db.query(
    'SELECT id, username, email, created_at FROM users WHERE id = $1',
    [userId]
  );

  if (result.rows.length === 0) {
    return null;
  }

  return result.rows[0];
};
