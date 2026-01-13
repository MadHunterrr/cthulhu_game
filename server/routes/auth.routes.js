import express from 'express';
import * as authService from '../services/auth.service.js';
import { HTTP_STATUS } from '../utils/constants.js';
import { logger } from '../utils/logger.js';

const router = express.Router();

// Register new user
router.post('/register', async (req, res) => {
  try {
    const { username, email, password } = req.body;

    if (!username || !email || !password) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({
        error: 'Username, email, and password are required'
      });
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

// Login
router.post('/login', async (req, res) => {
  try {
    const { username, password } = req.body;

    if (!username || !password) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({
        error: 'Username and password are required'
      });
    }

    const result = await authService.loginUser(username, password);

    res.json({
      message: 'Login successful',
      token: result.token,
      user: result.user
    });
  } catch (error) {
    logger.error('Login error:', error);
    res.status(HTTP_STATUS.UNAUTHORIZED).json({
      error: error.message || 'Login failed'
    });
  }
});

export default router;
