import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

function migrationVersion(filename) {
  const match = /^(\d{3}_[a-z0-9_]+)\.sql$/.exec(filename);
  return match?.[1] || null;
}

export async function runMigrations(pool, { schemaPath, migrationsPath }) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  const baseline = await pool.query(
    "SELECT to_regclass('public.users') IS NOT NULL AS schema_present"
  );
  const baselineApplied = await pool.query(
    "SELECT 1 FROM schema_migrations WHERE version = '000_baseline'"
  );
  if (!baselineApplied.rowCount) {
    const schema = baseline.rows[0].schema_present ? null : await readFile(schemaPath, 'utf8');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      if (schema) await client.query(schema);
      await client.query(
        "INSERT INTO schema_migrations (version) VALUES ('000_baseline') ON CONFLICT DO NOTHING"
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  const filenames = (await readdir(migrationsPath))
    .filter((filename) => migrationVersion(filename))
    .sort();
  for (const filename of filenames) {
    const version = migrationVersion(filename);
    const applied = await pool.query(
      'SELECT 1 FROM schema_migrations WHERE version = $1',
      [version]
    );
    if (applied.rowCount) continue;

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(await readFile(path.join(migrationsPath, filename), 'utf8'));
      await client.query(
        'INSERT INTO schema_migrations (version) VALUES ($1)',
        [version]
      );
      await client.query('COMMIT');
      console.info(`Applied database migration ${version}.`);
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}
