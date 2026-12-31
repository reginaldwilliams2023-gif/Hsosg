import 'dotenv/config';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { pool } from './db.js';
import { runMigrations } from './migrations.js';

const schemaPath = new URL('../sql/schema.sql', import.meta.url);
const seedPath = new URL('../sql/seed.sql', import.meta.url);
const migrationsPath = new URL('../sql/migrations/', import.meta.url);

try {
  const seed = await readFile(seedPath, 'utf8');
  await runMigrations(pool, {
    schemaPath,
    migrationsPath: fileURLToPath(migrationsPath)
  });
  await pool.query(seed);
  console.info('Velmora database migrations and sample catalog are ready.');
} catch (error) {
  console.error('Database setup failed.', error);
  process.exitCode = 1;
} finally {
  await pool.end();
}
