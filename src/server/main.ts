import { assertEnv, env } from './env.ts';
import { migrate, pool } from './db.ts';
import { buildApp } from './app.ts';
import { storageTrouble } from './services/storage.ts';

assertEnv();
if (process.env.RUN_MIGRATIONS !== 'false') await migrate();
const app = await buildApp();
await app.listen({ port: env.port, host: '0.0.0.0' });
void storageTrouble(); // a wrong setting shows in the log at once
let stopping = false;
for (const s of ['SIGTERM', 'SIGINT'] as const) process.on(s, async () => { if (stopping) return; stopping = true; setTimeout(() => process.exit(0), 10_000).unref(); await app.close(); await pool.end(); process.exit(0); });
