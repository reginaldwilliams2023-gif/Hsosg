import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { runMigrations } from '../src/migrations.js';

class FakeDatabase {
  constructor({ existingSchema = false, failMigration = false } = {}) {
    this.existingSchema = existingSchema;
    this.failMigration = failMigration;
    this.appliedVersions = new Set();
    this.executed = [];
  }

  async query(sql, values = []) {
    this.executed.push(sql);
    if (sql.includes("to_regclass('public.users')")) {
      return { rows: [{ schema_present: this.existingSchema }] };
    }
    if (sql.includes("version = '000_baseline'")) {
      return { rowCount: Number(this.appliedVersions.has('000_baseline')) };
    }
    if (sql.includes('WHERE version = $1')) {
      return { rowCount: Number(this.appliedVersions.has(values[0])) };
    }
    if (sql.includes('INSERT INTO schema_migrations')) {
      this.appliedVersions.add(values[0] || '000_baseline');
    }
    return { rowCount: 0, rows: [] };
  }

  async connect() {
    return {
      query: async (sql, values = []) => {
        if (this.failMigration && sql.includes('CREATE TABLE IF NOT EXISTS inventory_reservations')) {
          throw new Error('migration failed');
        }
        return this.query(sql, values);
      },
      release() {}
    };
  }
}

const migrationsPath = fileURLToPath(new URL('../sql/migrations/', import.meta.url));
const schemaPath = fileURLToPath(new URL('../sql/schema.sql', import.meta.url));

test('fresh database establishes a baseline before applying versioned migrations', async () => {
  const database = new FakeDatabase();
  await runMigrations(database, { schemaPath, migrationsPath });
  await runMigrations(database, { schemaPath, migrationsPath });

  assert.equal(database.appliedVersions.has('000_baseline'), true);
  assert.equal(database.appliedVersions.has('001_marketplace_foundation'), true);
  assert.equal(database.appliedVersions.has('003_email_verification'), true);
  assert.equal(database.appliedVersions.has('005_vendor_social_profiles'), true);
  assert.equal(database.executed.some((sql) => sql.includes('CREATE TABLE IF NOT EXISTS users')), true);
  assert.equal(
    database.executed.filter((sql) => sql.includes('CREATE TABLE IF NOT EXISTS inventory_reservations')).length,
    1
  );
});

test('existing database is baselined without replaying the base schema', async () => {
  const database = new FakeDatabase({ existingSchema: true });
  await runMigrations(database, { schemaPath, migrationsPath });

  assert.equal(database.appliedVersions.has('000_baseline'), true);
  assert.equal(database.appliedVersions.has('001_marketplace_foundation'), true);
  assert.equal(database.appliedVersions.has('003_email_verification'), true);
  assert.equal(database.appliedVersions.has('005_vendor_social_profiles'), true);
  assert.equal(database.executed.some((sql) => sql.includes('CREATE TABLE IF NOT EXISTS users')), false);
});

test('failed migration is not recorded as applied', async () => {
  const database = new FakeDatabase({ existingSchema: true, failMigration: true });
  await assert.rejects(
    runMigrations(database, { schemaPath, migrationsPath }),
    /migration failed/
  );
  assert.equal(database.appliedVersions.has('001_marketplace_foundation'), false);
  assert.equal(database.executed.includes('ROLLBACK'), true);
});
