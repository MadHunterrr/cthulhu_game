import bcrypt from 'bcrypt';
import db from '../db/index.js';
import { logger } from '../utils/logger.js';
import { signUserToken } from '../utils/tokens.js';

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

  if ([...password].length < MIN_PASSWORD_LENGTH) {
    return { error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters` };
  }
  if (Buffer.byteLength(password, 'utf8') > MAX_PASSWORD_BYTES) {
    return { error: `Password must be at most ${MAX_PASSWORD_BYTES} bytes long` };
  }

  return { username: name, email: address, password };
};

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
    token: signUserToken({ userId: user.id, username: user.username }),
    user: {
      id: user.id,
      username: user.username,
      email: user.email
    }
  };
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
