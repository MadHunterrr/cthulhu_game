// npm run db:setup and server/db/migrate.js: a new database, a second run, an old database set
// up by hand before migrations were tracked, a file that fails.
// Run: node tests/server/database-setup.test.js
import { spawn } from 'child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import {
  ROOT, TMP, TEST_DB, check, crash, finish, freshDatabase, startServer, stopServer, serverOutput, sql
} from '../helpers/harness.js';
import { createTestDatabase, dropTestDatabase, testDbClient } from '../helpers/database.js';
import { migrate, migrationFiles, MIGRATIONS_DIR } from '../../server/db/migrate.js';

const MIGRATIONS = await migrationFiles();

// npm run db:setup on the test database: its exit code and output
const setup = (env = {}) => new Promise((resolve) => {
  let output = '';
  const child = spawn(process.execPath, ['server/db/setup.js'], { cwd: ROOT, env: { ...process.env, DB_NAME: TEST_DB, ...env } });
  child.stdout.on('data', (d) => { output += d; });
  child.stderr.on('data', (d) => { output += d; });
  child.on('exit', (code) => resolve({ code, output }));
});

const query = async (text, params) => {
  const db = await testDbClient();
  try { return (await db.query(text, params)).rows; } finally { await db.end(); }
};
const tables = async () => (await query("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY 1")).map((r) => r.table_name);
const recorded = async () => (await query('SELECT name FROM schema_migrations ORDER BY name')).map((r) => r.name);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

try {
  check('D0 the migrations start with the schema', MIGRATIONS[0] === '001_schema.sql' && MIGRATIONS.length >= 5, MIGRATIONS.join());

  // ---- a new database ----
  await dropTestDatabase();
  const first = await setup();
  check('D1 creates the database and applies every migration, in order', first.code === 0 && first.output.includes(`Created database ${TEST_DB}`) &&
    same(first.output.match(/Applied \S+/g), MIGRATIONS.map((n) => `Applied ${n}`)), first.output);
  const made = await tables();
  check('D2 the tables are there', ['characters', 'dice_rolls', 'room_participants', 'rooms', 'schema_migrations', 'users', 'worlds'].every((t) => made.includes(t)), made.join());
  check('D3 each migration is recorded', same(await recorded(), MIGRATIONS));

  // ---- again ----
  const second = await setup();
  check('D4 a second run applies nothing', second.code === 0 && second.output.includes('already up to date') && !second.output.includes('Applied'), second.output);

  // ---- an old database: the files run one by one by hand, no schema_migrations ----
  await dropTestDatabase();
  await createTestDatabase();
  {
    const db = await testDbClient();
    for (const name of MIGRATIONS) await db.query(readFileSync(join(MIGRATIONS_DIR, name), 'utf8'));
    // A game in progress
    const user = (await db.query("INSERT INTO users (username, email, password_hash) VALUES ('keeper', 'keeper@test.local', 'x') RETURNING id")).rows[0];
    const room = (await db.query("INSERT INTO rooms (name, host_id, unique_key, config) VALUES ('Old', $1, 'ABCDEFGH', $2) RETURNING id",
      [user.id, JSON.stringify({ scenes: [{ id: 's1', name: 'Crypt' }], dices: [6] })])).rows[0];
    await db.query(`INSERT INTO characters (room_id, user_id, character_data) VALUES ($1, $2, '{"investigatorInfo":{"name":"Harvey"}}')`, [room.id, user.id]);
    await db.end();
  }
  const old = await setup();
  check('D5 an old database: every file runs again without an error', old.code === 0 && MIGRATIONS.every((n) => old.output.includes(`Applied ${n}`)), old.output);
  check('D6 ... and is tracked from then on', same(await recorded(), MIGRATIONS));
  const kept = (await query('SELECT r.name, r.config, c.character_data FROM rooms r JOIN characters c ON c.room_id = r.id'))[0];
  check('D7 its data is untouched', kept?.name === 'Old' && kept.config.scenes[0].name === 'Crypt' && kept.character_data.investigatorInfo.name === 'Harvey', JSON.stringify(kept));
  const triggers = (await query('SELECT tgname FROM pg_trigger WHERE NOT tgisinternal ORDER BY 1')).map((r) => r.tgname);
  check('D8 its triggers are there, once each', same(triggers, ['update_rooms_updated_at', 'update_users_updated_at']), triggers.join());
  check('D9 a run after that applies nothing', (await setup()).output.includes('already up to date'));

  // ---- a file that fails: rolled back, the run stops, the files before it stay applied ----
  const dir = join(TMP, 'migrations');
  mkdirSync(dir);
  writeFileSync(join(dir, '001_good.sql'), 'CREATE TABLE good (id INT);');
  writeFileSync(join(dir, '002_bad.sql'), 'CREATE TABLE half_done (id INT);\nSELECT no_such_column FROM good;');
  writeFileSync(join(dir, '003_later.sql'), 'CREATE TABLE later (id INT);');
  writeFileSync(join(dir, 'notes.txt'), 'not a migration');
  await dropTestDatabase();
  await createTestDatabase();
  {
    const db = await testDbClient();
    const error = await migrate(db, { dir }).then(() => null, (e) => e);
    await db.end();
    check('D10 the error names the file that failed', error?.message.startsWith('002_bad.sql: '), error?.message);
  }
  const left = await tables();
  check('D11 the failed file left nothing, the one after it did not run', left.includes('good') && !left.includes('half_done') && !left.includes('later'), left.join());
  check('D12 only the file before it is recorded', same(await recorded(), ['001_good.sql']));

  // ---- the server says when the database lacks migrations ----
  await freshDatabase();
  await startServer();
  check('D15 an up-to-date database: no warning at start', !serverOutput().includes('lacks migrations'), serverOutput().slice(-500));
  await stopServer();
  const lastMigration = MIGRATIONS.at(-1);
  await sql('DELETE FROM schema_migrations WHERE name = $1', [lastMigration]);
  await startServer();
  check('D16 a migration missing: the server starts and says which, and what to run',
    serverOutput().includes(`The database lacks migrations ${lastMigration}: stop the server and run npm run db:setup`), serverOutput().slice(-800));
  await stopServer();

  // ---- what db:setup says when it cannot start ----
  const noPassword = await setup({ DB_PASSWORD: '' });
  check('D13 without DB_PASSWORD it says so', noPassword.code === 1 && noPassword.output.includes('DB_PASSWORD is not set'), noPassword.output);
  const wrongPassword = await setup({ DB_PASSWORD: 'not-the-password' });
  check('D14 with a wrong password it fails with the reason, and shows no password', wrongPassword.code === 1 &&
    wrongPassword.output.startsWith('Database setup failed: ') && !wrongPassword.output.includes('not-the-password'), wrongPassword.output);
} catch (e) {
  crash(e);
}
await dropTestDatabase().catch(() => {});
await finish();
