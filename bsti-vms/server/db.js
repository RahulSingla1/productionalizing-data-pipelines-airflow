import fs from 'node:fs/promises';
import pg from 'pg';
import { config } from './config.js';

// Calendar dates stay as 'YYYY-MM-DD' strings and hours as numbers, so neither
// is shifted by a timezone or turned into a string on the way to the browser.
pg.types.setTypeParser(1082, (v) => v);
pg.types.setTypeParser(1700, Number);
pg.types.setTypeParser(20, Number);

export const pool = new pg.Pool({
  connectionString: config.databaseUrl,
  max: 15,
  // Makes current_date and date_trunc() follow the organisation's local day.
  options: `-c timezone=${config.timezone}`,
});
pool.on('error', (e) => console.error('Idle database connection failed:', e.message));

export const q = async (text, params, client = pool) => (await client.query(text, params)).rows;
export const one = async (text, params, client = pool) => (await client.query(text, params)).rows[0];

export async function tx(fn) {
  const client = await pool.connect();
  try {
    await client.query('begin');
    const result = await fn(client);
    await client.query('commit');
    return result;
  } catch (e) {
    await client.query('rollback');
    throw e;
  } finally {
    client.release();
  }
}

export async function migrate() {
  const dir = new URL('./migrations/', import.meta.url);
  await tx(async (c) => {
    await c.query('select pg_advisory_xact_lock(7301)');
    await c.query('create table if not exists migrations (name text primary key, applied_at timestamptz default now())');
    const done = new Set((await q('select name from migrations', [], c)).map((r) => r.name));
    for (const name of (await fs.readdir(dir)).filter((f) => f.endsWith('.sql')).sort()) {
      if (done.has(name)) continue;
      await c.query(await fs.readFile(new URL(name, dir), 'utf8'));
      await c.query('insert into migrations (name) values ($1)', [name]);
    }
  });
}

export const audit = (client, actor, action, entity, entityId, detail = {}) =>
  q(
    'insert into audit_logs (actor_id, action, entity, entity_id, detail) values ($1,$2,$3,$4,$5)',
    [actor?.id ?? null, action, entity, entityId == null ? null : String(entityId), detail],
    client,
  );
