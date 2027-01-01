import { cpus } from 'node:os';
import { resolve } from 'node:path';
import { existsSync } from 'node:fs';

if (existsSync('.env')) process.loadEnvFile('.env');

const e = process.env;
const str = (k: string, d = '') => e[k]?.trim() || d;
const num = (k: string, d: number) => (Number.isFinite(Number(e[k])) && e[k] ? Number(e[k]) : d);

export const env = {
  databaseUrl: str('DATABASE_URL'),
  appSecret: str('APP_SECRET'),
  appUrl: str('APP_URL', 'http://localhost:8080').replace(/\/$/, ''),
  port: num('PORT', 8080),
  dataDir: resolve(str('DATA_DIR', './data')),
  aceKey: str('ACE_API_KEY'),
  aceBase: str('ACE_API_BASE_URL', 'https://api.acemusic.ai').replace(/\/$/, ''),
  aceCoverBeta: str('ACE_COVER_BETA', 'cover-2026-12-24'),
  anthropicKey: str('ANTHROPIC_API_KEY'),
  claudeModel: str('CLAUDE_MODEL', 'claude-opus-5-6'),
  s3: {
    bucket: str('S3_BUCKET'), region: str('S3_REGION', 'us-east-1'), endpoint: str('S3_ENDPOINT'),
    key: str('S3_ACCESS_KEY_ID'), secret: str('S3_SECRET_ACCESS_KEY'),
  },
  spotify: { id: str('SPOTIFY_CLIENT_ID'), secret: str('SPOTIFY_CLIENT_SECRET') },
  oauth: {
    google: { id: str('GOOGLE_CLIENT_ID'), secret: str('GOOGLE_CLIENT_SECRET') },
    dropbox: { id: str('DROPBOX_CLIENT_ID'), secret: str('DROPBOX_CLIENT_SECRET') },
    microsoft: { id: str('MICROSOFT_CLIENT_ID'), secret: str('MICROSOFT_CLIENT_SECRET') },
    meta: { id: str('META_CLIENT_ID'), secret: str('META_CLIENT_SECRET') },
  },
  smtpUrl: str('SMTP_URL'),
  mailFrom: str('MAIL_FROM'),
  maxUploadBytes: num('MAX_UPLOAD_MB', 200) * 1024 * 1024,
  workerIo: num('WORKER_IO', 8),
  workerCpu: num('WORKER_CPU', 1),
  renderProcesses: num('RENDER_PROCESSES', Math.max(1, Math.floor(cpus().length / 2))),
  signupsOpen: str('SIGNUPS', 'open') !== 'closed',
  trustProxy: str('TRUST_PROXY') === 'true',
  production: e.NODE_ENV === 'production',
  test: e.NODE_ENV === 'test',
};

export function assertEnv() {
  const problems: string[] = [];
  if (!env.databaseUrl) problems.push('DATABASE_URL is not set');
  if (env.appSecret.length < 32) problems.push('APP_SECRET must be at least 32 characters (openssl rand -hex 32)');
  if (problems.length) {
    console.error(`Cannot start:\n- ${problems.join('\n- ')}\nSee .env.example.`);
    process.exit(1);
  }
}
