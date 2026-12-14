import { readdir, readFile } from 'fs/promises';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

// The database's tables are built by the files in migrations/, in the order of their names
// (001_schema.sql first). Each file applied is recorded in schema_migrations, so that a run
// applies only the files added since the last one. A new change to the tables goes in a new
// file with the next number; a file already applied somewhere is never edited.
//
// Every file can also run again on a database that already has what it makes: a database
// set up by hand before schema_migrations existed gets them all once more, which changes
// nothing it has, and from then on is tracked like any other.
export const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), 'migrations');

const MIGRATION_FILE = /^\d{3}_[\w-]+\.sql$/;

// Two runs at once on one database wait for each other
const LOCK_ID = 727274;

// The migration files, in the order they run
export const migrationFiles = async (dir = MIGRATIONS_DIR) =>
  (await readdir(dir)).filter((name) => MIGRATION_FILE.test(name)).sort();

// The migration files the database has not recorded: all of them when db:setup never ran on it.
// query: a function like pool.query.
export const pendingMigrations = async (query) => {
  const table = await query("SELECT to_regclass('schema_migrations') AS name");
  const done = table.rows[0].name
    ? new Set((await query('SELECT name FROM schema_migrations')).rows.map((row) => row.name))
    : new Set();
  return (await migrationFiles()).filter((name) => !done.has(name));
};

// Applies the migrations the database does not have yet, each in its own transaction, through
// a connected pg client. Returns the names of the files applied. A file that fails is rolled
// back and stops the run, with its name in the error. dir: another folder of files (tests).
export const migrate = async (client, { log = () => {}, dir = MIGRATIONS_DIR } = {}) => {
  await client.query('SELECT pg_advisory_lock($1)', [LOCK_ID]);
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        name VARCHAR(255) PRIMARY KEY,
        applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    const done = new Set((await client.query('SELECT name FROM schema_migrations')).rows.map((row) => row.name));

    const applied = [];
    for (const name of await migrationFiles(dir)) {
      if (done.has(name)) continue;

      const sql = await readFile(join(dir, name), 'utf8');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [name]);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        error.message = `${name}: ${error.message}`;
        throw error;
      }
      applied.push(name);
      log(`Applied ${name}`);
    }
    return applied;
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [LOCK_ID]);
  }
};
