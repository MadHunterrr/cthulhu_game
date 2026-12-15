import express from 'express';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import authRoutes from './routes/auth.routes.js';
import roomsRoutes from './routes/rooms.routes.js';
import worldRoutes from './routes/world.routes.js';
import handoutRoutes from './routes/handouts.routes.js';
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

// What the page may load and run: its own scripts only (an injected <script> or onerror=
// does nothing), images from this server or legacy data URLs, connections to this server
// only. Inline styles stay allowed: the page sets them in its markup and code. No other site
// may show the page in a frame (clickjacking). Uploaded images set their own, stricter policy.
const SECURITY_HEADERS = {
  'Content-Security-Policy': [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'"
  ].join('; '),
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'same-origin'
};
app.use((req, res, next) => {
  res.set(SECURITY_HEADERS);
  next();
});

// JSON bodies: room configs and character sheets, which hold image addresses, not images (those
// come to their own routes, up to 10 MB). Socket messages have the same 1 MB limit (socket.io's).
// The client sends no forms, so no other body is read.
// Archives are read by their own route, after the sign-in check (see routes/world.routes.js).
const jsonBody = express.json({ limit: '1mb' });
const ARCHIVE_IMPORT_PATH = '/api/worlds/import';
app.use((req, res, next) => (req.path === ARCHIVE_IMPORT_PATH ? next() : jsonBody(req, res, next)));

// Request logging: API calls; the page's files and images only with LOG_LEVEL=debug
app.use((req, res, next) => {
  const log = req.path.startsWith('/api/') ? logger.info : logger.debug;
  log(`${req.method} ${req.path}`);
  next();
});

// Health check
app.get('/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Routes
app.use('/api/auth', authRoutes);
app.use('/api/worlds', worldRoutes);
app.use('/api/rooms/:roomId/handouts', handoutRoutes);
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

// Error handler. A body that could not be read (not JSON, too large…) is the client's mistake:
// it gets a 4xx with a fixed message, never the parser's own text.
app.use((err, req, res, next) => {
  if (err.type && err.status >= 400 && err.status < 500) {
    logger.warn('Unreadable request body:', { path: req.path, type: err.type });
    const message = err.type === 'entity.too.large' ? 'Request is too large'
      : err.type === 'entity.parse.failed' ? 'Request body is not valid JSON'
      : 'Invalid request';
    return res.status(err.status).json({ error: message });
  }

  logger.error('Unhandled error:', err);
  res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
    error: 'Internal server error'
  });
});

export default app;
