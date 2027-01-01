/** The API and the worker in one container, for hosts that run a single service. If either stops, both stop, so the host restarts them. */
import { fork } from 'node:child_process';
const kids = ['./main.ts', './worker.ts'].map((f) => fork(new URL(f, import.meta.url), { stdio: 'inherit' }));
let stopping = false;
const stop = (code: number) => { if (stopping) return; stopping = true; process.exitCode = code; for (const k of kids) k.kill('SIGTERM'); setTimeout(() => { for (const k of kids) k.kill('SIGKILL'); process.exit(code); }, 25_000).unref(); };
for (const k of kids) k.on('exit', (code) => { if (!stopping) console.error(JSON.stringify({ level: 'error', error: 'A studio process stopped', code })); stop(code || 1); });
for (const s of ['SIGTERM', 'SIGINT'] as const) process.on(s, () => stop(0));
