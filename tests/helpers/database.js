// The test database: TEST_DB_NAME, default cthulhu_vtt_test, on the PostgreSQL server that .env
// names. The tests drop it and make it again from server/db/migrations, so it is never the
// database the game uses.
import { existsSync, readFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import pg from 'pg';
import dotenv from 'dotenv';
import { migrate } from '../../server/db/migrate.js';

const envFile = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '.env');
const dotenvValues = existsSync(envFile) ? dotenv.parse(readFileSync(envFile)) : {};
const setting = (name, fallback) => process.env[name] ?? dotenvValues[name] ?? fallback;

const REAL_DB = setting('DB_NAME', 'cthulhu_vtt');
export const TEST_DB = process.env.TEST_DB_NAME || 'cthulhu_vtt_test';
if (TEST_DB === REAL_DB || !/test/i.test(TEST_DB) || !/^\w+$/.test(TEST_DB)) {
  console.error(`TEST_DB_NAME "${TEST_DB}" is not a test database name: it must contain "test", ` +
    `use only letters, digits and _, and differ from DB_NAME ("${REAL_DB}")`);
  process.exit(1);
}

const dbSettings = {
  host: setting('DB_HOST', 'localhost'),
  port: Number(setting('DB_PORT', 5432)),
  user: setting('DB_USER', 'postgres'),
  password: setting('DB_PASSWORD', '')
};
const client = (database) => new pg.Client({ ...dbSettings, database });

// A connected client of the test database (end it when done)
export async function testDbClient() {
  const db = client(TEST_DB);
  await db.connect();
  return db;
}

export async function dropTestDatabase() {
  const admin = client('postgres');
  await admin.connect();
  try {
    const name = admin.escapeIdentifier(TEST_DB);
    // FORCE (PostgreSQL 13+) also ends connections a crashed run left open
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`).catch((error) => {
      if (error.code !== '42601') throw error; // older PostgreSQL: no FORCE
      return admin.query(`DROP DATABASE IF EXISTS ${name}`);
    });
  } finally {
    await admin.end();
  }
}

// An empty test database without tables (it must not exist yet)
export async function createTestDatabase() {
  const admin = client('postgres');
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE ${admin.escapeIdentifier(TEST_DB)}`);
  } finally {
    await admin.end();
  }
}

// An empty test database with every migration applied
export async function resetTestDatabase() {
  await dropTestDatabase();
  await createTestDatabase();
  const db = await testDbClient();
  try {
    await migrate(db);
  } finally {
    await db.end();
  }
}
