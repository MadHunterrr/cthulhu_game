// npm run db:setup: creates the database named in .env if it does not exist, then applies the
// migrations it does not have yet (see migrate.js). Safe to run again, and needed after an
// update that brings a new migration.
import pg from 'pg';
import { config } from '../config.js';
import { migrate } from './migrate.js';

const { host, port, name, user, password } = config.database;
const connection = (database) => new pg.Client({ host, port, user, password, database });

// PostgreSQL's code for "database does not exist"
const NO_SUCH_DATABASE = '3D000';

const connectCreatingDatabase = async () => {
  const client = connection(name);
  try {
    await client.connect();
    return client;
  } catch (error) {
    if (error.code !== NO_SUCH_DATABASE) throw error;
  }

  // The maintenance database every PostgreSQL server has
  const admin = connection('postgres');
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE ${admin.escapeIdentifier(name)}`);
    console.log(`Created database ${name}`);
  } finally {
    await admin.end();
  }

  const created = connection(name);
  await created.connect();
  return created;
};

const main = async () => {
  if (!password) {
    throw new Error('DB_PASSWORD is not set: see the .env example in README.md');
  }

  const client = await connectCreatingDatabase();
  try {
    const applied = await migrate(client, { log: console.log });
    console.log(applied.length > 0
      ? `Database ${name} is up to date (${applied.length} migration${applied.length === 1 ? '' : 's'} applied)`
      : `Database ${name} is already up to date`);
  } finally {
    await client.end();
  }
};

main().catch((error) => {
  console.error(`Database setup failed: ${error.message}`);
  process.exit(1);
});
