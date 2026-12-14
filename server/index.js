import { createServer } from 'http';
import { config, jwtSecretProblem } from './config.js';
import { logger } from './utils/logger.js';

const PORT = config.port;
// How long a stop may wait for requests still being answered
const SHUTDOWN_TIMEOUT_MS = 10 * 1000;

const startServer = async () => {
  // Loaded only once the secret is known to be good: they connect to the database,
  // and an open connection would keep a server that may not start running
  const { default: app } = await import('./app.js');
  const { initializeSocket } = await import('./socket/index.js');
  const { prepareRoomImages } = await import('./services/image.service.js');
  const { addMissingFirstScenes } = await import('./services/room.service.js');
  const { default: db } = await import('./db/index.js');
  const { pendingMigrations } = await import('./db/migrate.js');

  // Create HTTP server
  const httpServer = createServer(app);

  // Initialize socket.io
  const io = initializeSocket(httpServer);

  // A database without the latest migrations works only in part (after an update, say)
  try {
    const pending = await pendingMigrations(db.query);
    if (pending.length > 0) {
      logger.warn(`The database lacks migrations ${pending.join(', ')}: stop the server and run npm run db:setup`);
    }
  } catch (error) {
    logger.error('Failed to check the database migrations:', error);
  }

  // Images still stored in the database move to files before anyone can save a room
  try {
    await prepareRoomImages();
  } catch (error) {
    logger.error('Failed to prepare room images:', error);
  }

  // Rooms created without scenes get the first scene players see
  try {
    await addMissingFirstScenes();
  } catch (error) {
    logger.error('Failed to give rooms their first scene:', error);
  }

  // Start server
  httpServer.listen(PORT, () => {
    logger.info(`Server running on port ${PORT}`);
    logger.info(`Environment: ${process.env.NODE_ENV || 'development'}`);
    logger.info(`Room images folder: ${config.uploadsDir}`);
  });

  // Graceful shutdown (Ctrl+C, or SIGTERM from a service manager). Players' open connections
  // would keep the server waiting for good, so they are closed first. A stop that still hangs
  // ends after a while, and a second Ctrl+C ends it at once.
  let stopping = false;
  const shutdown = (signal) => {
    if (stopping) {
      logger.warn(`${signal} received again, stopping now`);
      process.exit(1);
    }
    stopping = true;
    logger.info(`${signal} received, shutting down gracefully`);

    setTimeout(() => {
      logger.warn('Shutdown is taking too long, stopping now');
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS).unref();

    // Disconnects every socket, then closes the HTTP server once its requests are answered.
    // The database pool is left to process.exit: disconnect handlers may still be using it.
    io.close(() => {
      logger.info('Server closed');
      process.exit(0);
    });
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
};

// Unhandled rejection handler
process.on('unhandledRejection', (reason, promise) => {
  logger.error('Unhandled Rejection at:', promise, 'reason:', reason);
});

// Tokens signed with a missing, example or short secret could be forged by anyone
const secretProblem = jwtSecretProblem();
if (secretProblem) {
  logger.error(`${secretProblem}. Set JWT_SECRET in .env to a random string of at least 32 characters, ` +
    'for example the output of: node -e "console.log(require(\'crypto\').randomBytes(48).toString(\'base64url\'))"');
  // Not process.exit(): the process ends once the message is written out
  process.exitCode = 1;
} else {
  await startServer();
}
