import pg from 'pg';
import { readdir, readFile } from 'node:fs/promises';
import { env } from './env.ts';

pg.types.setTypeParser(20, Number); // bigint
pg.types.setTypeParser(1700, Number); // numeric

export const pool = new pg.Pool({ connectionString: env.databaseUrl, max: 20 });
pool.on('error', (e) => console.error('database connection error:', e.message));

export type Row = Record<string, any>;
export type Tx = Pick<pg.PoolClient, 'query'>;

export async function q<T extends Row = Row>(sql: string, params: unknown[] = [], tx: Tx = pool): Promise<T[]> {
  return (await tx.query(sql, params as any[])).rows as T[];
}
export async function one<T extends Row = Row>(sql: string, params: unknown[] = [], tx: Tx = pool): Promise<T | undefined> {
  return (await q<T>(sql, params, tx))[0];
}

export async function tx<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const r = await fn(c);
    await c.query('COMMIT');
    return r;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

/** INSERT from an object. Keys come from our code, never from request bodies. */
export async function insert(table: string, values: Row, t: Tx = pool): Promise<Row> {
  const keys = Object.keys(values);
  const params = keys.map((k) => jsonParam(values[k]));
  return (await one(
    `INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(',')}) RETURNING *`, params, t))!;
}
export async function update(table: string, id: string, values: Row, t: Tx = pool): Promise<Row | undefined> {
  const keys = Object.keys(values);
  return one(`UPDATE ${table} SET ${keys.map((k, i) => `${k}=$${i + 2}`).join(',')} WHERE id=$1 RETURNING *`,
    [id, ...keys.map((k) => jsonParam(values[k]))], t);
}
/** Arrays of strings are text[] columns; every other object or array is jsonb. */
function jsonParam(v: unknown) {
  if (v === null || v === undefined || v instanceof Date || typeof v !== 'object') return v;
  if (v instanceof TextArray) return v.items;
  return JSON.stringify(v);
}
export class TextArray { constructor(public items: string[]) {} }

export async function migrate() {
  const dir = new URL('./migrations/', import.meta.url);
  const c = await pool.connect();
  try {
    await c.query('SELECT pg_advisory_lock(727001)');
    await c.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz DEFAULT now())');
    const done = new Set((await c.query('SELECT name FROM schema_migrations')).rows.map((r) => r.name));
    for (const f of (await readdir(dir)).filter((n) => n.endsWith('.sql')).sort()) {
      if (done.has(f)) continue;
      await c.query('BEGIN');
      try {
        await c.query(await readFile(new URL(f, dir), 'utf8'));
        await c.query('INSERT INTO schema_migrations (name) VALUES ($1)', [f]);
        await c.query('COMMIT');
      } catch (e) { await c.query('ROLLBACK'); throw e; }
      console.log('applied migration', f);
    }
  } finally {
    await c.query('SELECT pg_advisory_unlock(727001)').catch(() => {});
    c.release();
  }
}
