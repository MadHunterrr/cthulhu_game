import dotenv from 'dotenv';
import { fileURLToPath } from 'url';
import { dirname, join, resolve } from 'path';

// Load environment variables immediately
dotenv.config();

const projectRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

export const config = {
  port: process.env.PORT || 3000,
  nodeEnv: process.env.NODE_ENV || 'development',
  database: {
    host: process.env.DB_HOST || 'localhost',
    port: parseInt(process.env.DB_PORT || '5432'),
    name: process.env.DB_NAME || 'cthulhu_vtt',
    user: process.env.DB_USER || 'postgres',
    password: process.env.DB_PASSWORD || ''
  },
  jwt: {
    secret: process.env.JWT_SECRET || 'default-secret-change-me'
  },
  client: {
    url: process.env.CLIENT_URL || '*'
  },
  // Uploaded room images (scene pictures, backgrounds). Must survive restarts and redeploys.
  uploadsDir: resolve(process.env.UPLOADS_DIR || join(projectRoot, 'uploads'))
};
