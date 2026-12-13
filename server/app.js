import express from 'express';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import authRoutes from './routes/auth.routes.js';
import roomsRoutes from './routes/rooms.routes.js';
import worldRoutes from './routes/world.routes.js';
import { logger } from './utils/logger.js';
import { HTTP_STATUS } from './utils/constants.js';
import { config } from './config.js';
import { UPLOADS_URL } from './services/image.service.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const app = express();

// Middleware - Simple CORS (no extra dependency)
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', process.env.CLIENT_URL || '*');
  res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') {
    return res.sendStatus(200);
  }
  next();
});

app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// Request logging
app.use((req, res, next) => {
  logger.info(`${req.method} ${req.path}`);
  next();
});

// Health check
app.get('/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Routes
app.use('/api/auth', authRoutes);
app.use('/api/worlds', worldRoutes);
app.use('/api/rooms', roomsRoutes);

// Uploaded room images (see services/image.service.js). A file name is never reused,
// so browsers may keep them for good. The headers stop an image opened on its own
// (an old SVG, say) from running scripts, and browsers from guessing other types.
app.use(
  UPLOADS_URL,
  (req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox"
    });
    next();
  },
  express.static(config.uploadsDir, { index: false, dotfiles: 'ignore', immutable: true, maxAge: '365d' })
);

// Serve static files from client directory
app.use(express.static(join(__dirname, '..', 'client')));

// Serve index.html for root and /index.html
app.get(['/', '/index.html'], (req, res) => {
  res.sendFile(join(__dirname, '..', 'client', 'index.html'));
});

// 404 handler
app.use((req, res) => {
  res.status(HTTP_STATUS.NOT_FOUND).json({
    error: 'Route not found'
  });
});

// Error handler
app.use((err, req, res, next) => {
  logger.error('Unhandled error:', err);
  res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
    error: 'Internal server error'
  });
});

export default app;
