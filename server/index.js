import { createServer } from 'http';
import { config } from './config.js';
import app from './app.js';
import { initializeSocket } from './socket/index.js';
import { logger } from './utils/logger.js';
import { prepareRoomImages } from './services/image.service.js';

const PORT = config.port;

// Create HTTP server
const httpServer = createServer(app);

// Initialize socket.io
const io = initializeSocket(httpServer);

// Images still stored in the database move to files before anyone can save a room
try {
  await prepareRoomImages();
} catch (error) {
  logger.error('Failed to prepare room images:', error);
}

// Start server
httpServer.listen(PORT, () => {
  logger.info(`Server running on port ${PORT}`);
  logger.info(`Environment: ${process.env.NODE_ENV || 'development'}`);
  logger.info(`Room images folder: ${config.uploadsDir}`);
});

// Graceful shutdown
process.on('SIGTERM', () => {
  logger.info('SIGTERM received, shutting down gracefully');
  httpServer.close(() => {
    logger.info('Server closed');
    process.exit(0);
  });
});

process.on('SIGINT', () => {
  logger.info('SIGINT received, shutting down gracefully');
  httpServer.close(() => {
    logger.info('Server closed');
    process.exit(0);
  });
});

// Unhandled rejection handler
process.on('unhandledRejection', (reason, promise) => {
  logger.error('Unhandled Rejection at:', promise, 'reason:', reason);
});
