import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import db from './server/db/index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

async function runMigration() {
  try {
    console.log('Connected to database');
    
    const sql = readFileSync(join(__dirname, 'server', 'db', 'migrations', '004_add_character_types.sql'), 'utf8');
    console.log('Running migration...');
    
    await db.query(sql);
    console.log('Migration completed successfully!');
    process.exit(0);
  } catch (error) {
    console.error('Migration failed:', error);
    process.exit(1);
  }
}

runMigration();
