import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { isIP, BlockList } from 'node:net';
import { promisify } from 'node:util';
import { env } from './env.ts';
import { pool, type Tx } from './db.ts';

/** An error whose message is written for the person using the app. */
export class UserError extends Error {
  constructor(message: string, public status = 400, public code = 'invalid') { super(message); }
}
/** Job failure that retrying will not fix. */
export class FatalError extends Error {}
/** Job should run again later; does not count as a failed attempt. */
export class Later extends Error {
  constructor(public seconds: number, message: string, public progress?: number) { super(message); }
}

export const sha256 = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
export const token = () => randomBytes(32).toString('base64url');
/** How long a piece of work will still take, judging by how far it came in the time it has had. That depends on the computer and on the song, so nothing else can tell. Empty as long as it says little. */
export function timeLeft(ms: number, p: number): string { const min = Math.round((ms * (1 - p)) / p / 60_000); return ms < 20_000 || p < 0.03 || p >= 1 ? '' : min < 1 ? 'less than a minute left' : `about ${min} minute${min === 1 ? '' : 's'} left`; }

// ---- secrets at rest: AES-256-GCM, key derived from APP_SECRET ----
const boxKey = () => Buffer.from(hkdfSync('sha256', env.appSecret, 'kcs', 'secret-box', 32));
export function seal(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', boxKey(), iv);
  const body = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), body.toString('base64')].join('.');
}
export function unseal(sealed: string): string {
  const [, iv, tag, body] = sealed.split('.');
  const d = createDecipheriv('aes-256-gcm', boxKey(), Buffer.from(iv, 'base64'));
  d.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(body, 'base64')), d.final()]).toString('utf8');
}

// ---- passwords ----
const scrypt = promisify(scryptCb) as (p: string, s: Buffer, l: number, o: object) => Promise<Buffer>;
const COST = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
export async function hashPassword(pw: string) {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString('base64')}$${(await scrypt(pw, salt, 32, COST)).toString('base64')}`;
}
export async function checkPassword(pw: string, stored: string | null | undefined) {
  // Hash even when there is no account, so timing does not reveal which emails exist.
  const [, salt, hash] = (stored ?? `scrypt$${Buffer.alloc(16).toString('base64')}$${Buffer.alloc(32).toString('base64')}`).split('$');
  const got = await scrypt(pw, Buffer.from(salt, 'base64'), 32, COST);
  return timingSafeEqual(got, Buffer.from(hash, 'base64')) && !!stored;
}

// ---- live updates ----
export async function emit(userId: string, topic: string, id?: string | null, t: Tx = pool) {
  await t.query('SELECT pg_notify($1,$2)', ['kcs', JSON.stringify({ u: userId, t: topic, id: id ?? undefined })]);
}
export async function audit(userId: string | null, action: string, target?: string | null, detail: object = {}) {
  await pool.query('INSERT INTO audit_log (user_id,action,target,detail) VALUES ($1,$2,$3,$4)', [userId, action, target ?? null, JSON.stringify(detail)]);
}
export async function notify(userId: string, kind: string, title: string, body?: string | null, projectId?: string | null, t: Tx = pool) {
  await t.query('INSERT INTO notifications (user_id,kind,title,body,project_id) VALUES ($1,$2,$3,$4,$5)', [userId, kind, title, body ?? null, projectId ?? null]);
  await emit(userId, 'notifications', null, t);
}
export async function usage(userId: string, kind: string, quantity = 1, cost = 0, projectId?: string | null, t: Tx = pool) {
  await t.query('INSERT INTO usage_events (user_id,project_id,kind,quantity,cost_usd) VALUES ($1,$2,$3,$4,$5)', [userId, projectId ?? null, kind, quantity, cost]);
}

// ---- outbound HTTP ----
export async function getJson(url: string, init: RequestInit = {}, timeoutMs = 15000): Promise<any> {
  const r = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  if (!r.ok) throw new HttpError(r.status, (await r.text()).slice(0, 500));
  return r.json();
}
export class HttpError extends Error {
  constructor(public status: number, public body: string) { super(`HTTP ${status}: ${body}`); }
}

const privateNets = new BlockList();
for (const [n, p] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]] as const) privateNets.addSubnet(n, p, 'ipv4');
for (const [n, p] of [['::', 127], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['64:ff9b::', 96], ['2002::', 16]] as const) privateNets.addSubnet(n, p, 'ipv6');
export function isPrivateAddress(ip: string) {
  const mapped = ip.toLowerCase().match(/^::ffff:(.+)$/)?.[1];
  if (mapped) return isIP(mapped) === 4 ? privateNets.check(mapped, 'ipv4') : true;
  return privateNets.check(ip, isIP(ip) === 6 ? 'ipv6' : 'ipv4');
}
export async function assertPublicHost(hostname: string) {
  const host = hostname.replace(/^\[|\]$/g, '');
  const ips = isIP(host) ? [{ address: host }] : await lookup(host, { all: true }).catch(() => { throw new UserError(`Could not find the site ${host}.`); });
  if (!ips.length || ips.some((i) => isPrivateAddress(i.address))) throw new UserError('That address is not on the public internet.');
}
/** For addresses typed by users: https/http only, public hosts only, every redirect re-checked. */
export async function fetchPublic(url: string, timeoutMs = 120000): Promise<Response> {
  let u = new URL(url);
  for (let hop = 0; hop < 6; hop++) {
    if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new UserError('Only http and https addresses can be used.');
    if (u.username || u.password) throw new UserError('Addresses with a user name or password are not accepted.');
    await assertPublicHost(u.hostname);
    const r = await fetch(u, { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs), headers: { 'user-agent': 'KaraokeCoverStudio/1.0' } });
    const next = r.status >= 300 && r.status < 400 && r.headers.get('location');
    if (!next) return r;
    await r.body?.cancel();
    u = new URL(next, u);
  }
  throw new UserError('That address redirects too many times.');
}

export { safeName } from '../shared/names.ts';
