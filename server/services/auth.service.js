import bcrypt from 'bcrypt';
import db from '../db/index.js';
import { logger } from '../utils/logger.js';
import { signUserToken } from '../utils/tokens.js';

const SALT_ROUNDS = 10;

export const registerUser = async (username, email, password) => {
  if (!username || !email || !password) {
    throw new Error('Username, email, and password are required');
  }

  if (password.length < 6) {
    throw new Error('Password must be at least 6 characters');
  }

  try {
    // Hash password
    const passwordHash = await bcrypt.hash(password, SALT_ROUNDS);

    // Insert user
    const result = await db.query(
      'INSERT INTO users (username, email, password_hash) VALUES ($1, $2, $3) RETURNING id, username, email, created_at',
      [username, email, passwordHash]
    );

    logger.info('User registered:', username);
    return result.rows[0];
  } catch (error) {
    if (error.code === '23505') { // Unique violation
      throw new Error('Username or email already exists');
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
