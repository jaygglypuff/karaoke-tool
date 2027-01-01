import { assertEnv } from './env.ts';
import { migrate, pool } from './db.ts';
assertEnv();
await migrate();
await pool.end();
