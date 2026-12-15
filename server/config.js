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
    // Signs every session and guest token: whoever knows it can sign in as anyone.
    // No default: the server does not start without it (see jwtSecretProblem).
    secret: process.env.JWT_SECRET || ''
  },
  client: {
    url: process.env.CLIENT_URL || '*'
  },
  // How many reverse proxies (nginx, a hosting platform's router) stand in front of the
  // server. Login and room key attempts are limited per client address, which only a
  // proxy can tell: without this setting all clients behind it would share one limit.
  trustProxy: parseProxyCount(process.env.TRUST_PROXY),
  // Uploaded room images (scene pictures, backgrounds). Must survive restarts and redeploys.
  uploadsDir: resolve(process.env.UPLOADS_DIR || join(projectRoot, 'uploads')),
  // The address people open the site at (https://vtt.example.org), for links sent to them:
  // password reset links. Without it links point at http://localhost:PORT.
  publicUrl: (process.env.PUBLIC_URL || '').trim(),
  passwordReset: {
    ttlMinutes: parsePositive(process.env.PASSWORD_RESET_TTL_MINUTES, 60)
  },
  // Mail for password reset links that people ask for themselves. Off unless SMTP_HOST,
  // MAIL_FROM and PUBLIC_URL are set (see services/mail.service.js).
  mail: {
    host: (process.env.SMTP_HOST || '').trim(),
    port: parsePositive(process.env.SMTP_PORT, 587),
    // true: TLS from the first byte (port 465); false: STARTTLS when the server offers it
    secure: process.env.SMTP_SECURE === 'true',
    user: process.env.SMTP_USER || '',
    password: process.env.SMTP_PASSWORD || '',
    from: (process.env.MAIL_FROM || '').trim()
  }
};

function parseProxyCount(value) {
  const count = Number(value || 0);
  return Number.isInteger(count) && count > 0 ? count : 0;
}

function parsePositive(value, fallback) {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : fallback;
}

const MIN_JWT_SECRET_LENGTH = 32;

// Values from templates and examples: anyone can sign tokens with them
const EXAMPLE_JWT_SECRETS = [
  'your-super-secret-jwt-key-change-this-in-production',
  'your-secret-key-here',
  'default-secret-change-me'
];

// Why the JWT secret cannot be used, or null if it can
export const jwtSecretProblem = (secret = config.jwt.secret) => {
  if (!secret) return 'JWT_SECRET is not set';
  if (EXAMPLE_JWT_SECRETS.includes(secret)) return 'JWT_SECRET is still the example value';
  if (secret.length < MIN_JWT_SECRET_LENGTH) {
    return `JWT_SECRET is shorter than ${MIN_JWT_SECRET_LENGTH} characters`;
  }
  return null;
};
