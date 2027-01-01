/** Starts the real API and worker processes on a throwaway database. Set TEST_DATABASE_URL to a server where databases can be created. */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import pg from 'pg';
import { fakeAce } from './fake-ace.ts';
import { fakeServices } from './fake-services.ts';
import { tinyModels } from './tiny-models.ts';

const ROOT = resolve(import.meta.dirname, '../..'), ADMIN = process.env.TEST_DATABASE_URL ?? 'postgres://kcs:kcs@localhost:5432/postgres';
const freePort = () => new Promise<number>((r) => { const s = createServer().listen(0, () => { const p = (s.address() as any).port; s.close(() => r(p)); }); });
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export async function until<T>(what: string, fn: () => Promise<T | false | undefined | null>, seconds = 60): Promise<T> { const end = Date.now() + seconds * 1000; let last: unknown; for (;;) { try { const v = await fn(); if (v) return v; } catch (e) { last = e; } if (Date.now() > end) throw new Error(`Timed out waiting for ${what}${last ? `: ${last}` : ''}`); await sleep(80); } }

export class Client {
  cookie = ''; constructor(public base: string) {}
  async raw(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const form = body instanceof FormData, r = await fetch(this.base + path, { method, redirect: 'manual', headers: { cookie: this.cookie, ...(body && !form ? { 'content-type': 'application/json' } : {}), ...headers }, body: form ? body : body ? JSON.stringify(body) : undefined });
    for (const c of r.headers.getSetCookie()) { const [k, v] = c.split(';')[0].split(/=(.*)/s); this.cookie = [...this.cookie.split('; ').filter((x) => x && !x.startsWith(`${k}=`)), `${k}=${v}`].join('; '); } return r;
  }
  async call(method: string, path: string, body?: unknown) { const r = await this.raw(method, path, body), t = await r.text(); let j: any; try { j = JSON.parse(t); } catch { j = t; } if (!r.ok) throw Object.assign(new Error(`${method} ${path} → ${r.status}: ${j.error ?? t}`), { status: r.status, code: j.code }); return j; }
  get = (p: string) => this.call('GET', p); post = (p: string, b: unknown = {}) => this.call('POST', p, b); put = (p: string, b: unknown) => this.call('PUT', p, b); patch = (p: string, b: unknown) => this.call('PATCH', p, b);
  upload(p: string, file: Buffer, name: string) { const f = new FormData(); f.append('file', new Blob([new Uint8Array(file)]), name); return this.call('POST', p, f); }
  async register(email = `u${Math.random().toString(36).slice(2)}@example.com`) { await this.post('/api/auth/register', { email, password: 'correct horse battery', name: 'Tester' }); return email; }
  project = (id: string) => this.get(`/api/projects/${id}`);
  reach = (id: string, status: string, s = 60) => until(`${status} (project ${id})`, async () => { const p = await this.project(id); if (p.status === 'failed' && status !== 'failed') throw Object.assign(new Error(p.status_note), {}); return p.status === status && p; }, s);
}
/** `bucket` keeps the files in a stand-in for an S3 bucket, as on Railway, instead of on the disk. */
export async function startStudio(extra: Record<string, string> = {}, o: { bucket?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'kcs-test-')), name = `kcs_test_${process.pid}_${Math.random().toString(36).slice(2, 8)}`, port = await freePort(), admin = new pg.Client({ connectionString: ADMIN }); await admin.connect(); await admin.query(`CREATE DATABASE ${name}`);
  const dbUrl = Object.assign(new URL(ADMIN), { pathname: `/${name}` }).href, ace = await fakeAce(dir), net = await fakeServices(), kids = new Set<ChildProcess>(), out: string[] = [];
  const env = { PATH: process.env.PATH!, HOME: process.env.HOME!, NODE_ENV: 'test', DATABASE_URL: dbUrl, APP_SECRET: 'test-secret-test-secret-test-secret-1234', APP_URL: `http://127.0.0.1:${port}`, PORT: String(port), DATA_DIR: join(dir, 'data'), MODELS_DIR: tinyModels(join(dir, 'models')), VOICE_THREADS: '2', ACE_API_BASE_URL: ace.url, ACE_API_KEY: 'ace_test_key', FAKE_NET: net.url, GOOGLE_CLIENT_ID: 'gid', GOOGLE_CLIENT_SECRET: 'gsecret', ALLOW_PRIVATE_S3: 'true', WORKER_CPU: '2', RENDER_PROCESSES: '2', ...(o.bucket ? { S3_BUCKET: 'bucket', S3_ENDPOINT: net.url, S3_REGION: 'auto', S3_ACCESS_KEY_ID: 'key', S3_SECRET_ACCESS_KEY: 'secret' } : {}), ...extra };
  const run = (entry: string) => { const k = spawn(process.execPath, ['--import', 'tsx', '--import', join(ROOT, 'tests/support/fake-net.ts'), join(ROOT, entry)], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] }); kids.add(k); k.on('exit', () => kids.delete(k)); for (const s of [k.stdout!, k.stderr!]) s.on('data', (d) => { out.push(String(d)); if (process.env.DEBUG) process.stderr.write(d); }); return k; };
  const url = `http://127.0.0.1:${port}`; let api: ChildProcess; const startApi = async () => { api = run('src/server/main.ts'); await until('the API', async () => (await fetch(`${url}/healthz`)).ok, 30).catch((e) => { throw new Error(`${e.message}\n${out.join('')}`); }); }; await startApi();
  const db = new pg.Pool({ connectionString: dbUrl }); db.on('error', () => {});
  return {
    url, ace, net, db, dir, logs: () => out.join(''), startApi, killApi: () => new Promise<void>((r) => { api.on('exit', () => r()); api.kill('SIGKILL'); }), startWorker: () => run('src/server/worker.ts'), client: () => new Client(url),
    async stop() { await Promise.all([...kids].map((k) => new Promise<void>((r) => { k.on('exit', () => r()); k.kill('SIGKILL'); }))); ace.close(); net.close(); await db.end(); await admin.query(`DROP DATABASE ${name} WITH (FORCE)`); await admin.end(); rmSync(dir, { recursive: true, force: true }); },
  };
}
export type Studio = Awaited<ReturnType<typeof startStudio>>;
export const RIGHTS = { basis: 'owner', confirmed: true } as const;
