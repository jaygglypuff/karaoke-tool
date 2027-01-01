/** ACE Music API client. Contract: https://acemusic.ai/api-docs/openapi.json */
import { openAsBlob } from 'node:fs';
import { createWriteStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { randomUUID } from 'node:crypto';
import { env } from '../env.ts';
import { insert, one, q, tx, update, type Row, type Tx } from '../db.ts';
import { ACE_PRICES } from '../../shared/types.ts';
import { FatalError, Later, sha256, unseal, usage } from '../util.ts';
import { extOf, toLocal, withTemp } from './storage.ts';
import { packForUpload } from './media.ts';

export type Capability = 'song_cover' | 'score_transcribe' | 'song_describe';
/** Account-wide limits from acemusic.ai/api-docs/rate-limits */
const LIMITS: Record<Capability, number> = { song_cover: 2, score_transcribe: 2, song_describe: 1 };

export interface AceAccount { key: string; ref: string; own: boolean }
export async function aceAccount(userId: string, c?: Tx): Promise<AceAccount | null> {
  if (!env.paidApis) return null;
  const s = await one('SELECT ciphertext FROM user_secrets WHERE user_id=$1 AND name=$2', [userId, 'ace'], c);
  const key = s ? unseal(s.ciphertext) : env.aceKey;
  return key ? { key, ref: sha256(key).slice(0, 16), own: !!s } : null;
}

export class AceError extends Error {
  constructor(public status: number, public type: string, message: string, public retryable: boolean, public code?: string, public retryAfter?: number) { super(message); }
}
async function call(acc: AceAccount, method: string, path: string, init: { json?: unknown; form?: FormData; headers?: Record<string, string>; timeout?: number } = {}): Promise<any> {
  const r = await fetch(env.aceBase + path, {
    method, signal: AbortSignal.timeout(init.timeout ?? 30_000), body: init.form ?? (init.json ? JSON.stringify(init.json) : undefined),
    headers: { authorization: `Bearer ${acc.key}`, ...(init.json ? { 'content-type': 'application/json' } : {}), ...init.headers },
  });
  const text = await r.text();
  let body: any = null; try { body = JSON.parse(text); } catch { /* edge errors may not be JSON */ }
  if (r.ok && body) return body;
  const e = body?.error ?? {};
  throw new AceError(r.status, e.type ?? 'http_error', e.message ?? `ACE Music answered ${r.status}`, e.retryable ?? (r.status === 429 || r.status >= 500), e.code, e.retry_after_sec);
}

/** Turns an API refusal into a next step the person can take. */
export function explain(e: AceError): string {
  if (e.status === 401) return 'ACE Music did not accept the API key. Check it in Settings.';
  if (e.status === 402) return 'The ACE Music API balance is too low for this. Top up in the ACE developer console, then retry.';
  if (e.code === 'key_disabled' || e.code === 'key_revoked') return 'This ACE Music API key has been disabled or revoked. Add a working key in Settings.';
  if (e.code === 'model_not_enabled') return 'This feature is not enabled for the ACE Music account. Turn it on in the ACE developer console.';
  if (e.code?.startsWith('beta_')) return `ACE Music has changed the Song Cover beta: ${e.message} The operator can set ACE_COVER_BETA to the new version.`;
  return `ACE Music: ${e.message}`;
}

export async function checkKey(key: string) {
  await call({ key, ref: '', own: true }, 'GET', '/v1/tasks?limit=1');
}

/** Upload once per account and recording, and reuse it for a week. Uploads are not idempotent, so a lost reply is looked up by its unique file name. */
export async function ensureUpload(acc: AceAccount, userId: string, asset: Row): Promise<string> {
  const row = await tx(async (c) => {
    await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`ace-upload:${acc.ref}:${asset.id}`]);
    const r = await one(`SELECT * FROM ace_uploads WHERE account_ref=$1 AND asset_id=$2 AND (expires_at IS NULL OR expires_at > now() + interval '1 hour') AND status<>'failed' ORDER BY created_at DESC LIMIT 1`, [acc.ref, asset.id], c);
    if (r) return r;
    return { ...(await insert('ace_uploads', { user_id: userId, asset_id: asset.id, account_ref: acc.ref, filename: `kcs-${randomUUID()}${extOf(asset.filename)}`, status: 'sending' }, c)), fresh: true } as Row;
  });
  if (row.status === 'ready') return row.url;
  if (!row.fresh) {
    if (row.status === 'sending' && Date.now() - +row.created_at < 6 * 60_000) throw new Later(10, 'Waiting for the upload to ACE Music');
    const list = await call(acc, 'GET', '/v1/uploads?limit=100');
    const hit = list.uploads.find((u: any) => u.filename === row.filename);
    if (hit) return saveUpload(row, await call(acc, 'GET', `/v1/uploads/${hit.upload_id}`), userId, asset.project_id);
    await update('ace_uploads', row.id, { status: 'failed' });
    throw new Later(1, 'Upload did not arrive; sending it again');
  }
  return withTemp(async (dir) => {
    let file = await toLocal(asset, dir);
    const direct = ['.mp3', '.wav', '.flac', '.m4a', '.ogg'].includes(extOf(asset.filename));
    if (!direct || (await stat(file)).size > 64 * 1024 * 1024) { const out = join(dir, 'packed.flac'); await packForUpload(file, out); file = out; }
    const form = new FormData(); form.append('file', await openAsBlob(file), row.filename);
    try {
      return await saveUpload(row, await call(acc, 'POST', '/v1/uploads', { form, timeout: 300_000 }), userId, asset.project_id);
    } catch (e) {
      if (e instanceof AceError && e.status < 500) { await update('ace_uploads', row.id, { status: 'failed' }); throw asJobError(e); }
      await update('ace_uploads', row.id, { status: 'unknown' });
      throw new Later(10, 'The upload reply was lost; checking whether it arrived');
    }
  });
}
async function saveUpload(row: Row, u: any, userId: string, projectId: string | null) {
  await update('ace_uploads', row.id, { status: 'ready', upload_id: u.upload_id, url: u.url, expires_at: new Date(u.expires_at * 1000) });
  await usage(userId, 'ace_upload', 1, ACE_PRICES.upload, projectId);
  return u.url as string;
}
function asJobError(e: AceError) {
  if (e.status === 429 || e.status === 409 || e.status === 503) return new Later(Math.max(2, e.retryAfter ?? 15), e.status === 429 ? 'ACE Music is at its limit; waiting for a free slot' : 'ACE Music is busy; trying again shortly');
  return e.retryable ? new Error(explain(e)) : new FatalError(explain(e));
}

export interface AceJob { acc: AceAccount; userId: string; projectId: string; purpose: string; refId: string; capability: Capability; params: Record<string, unknown>; onLive?: () => Promise<void> }
/**
 * Drives one ACE task to its result. Safe to call again at any time, from any worker:
 * the key and exact body are stored before the first submit, so a repeat can never start, or bill, a second task.
 */
export async function runAce(j: AceJob): Promise<any> {
  let t = await one('SELECT * FROM ace_tasks WHERE purpose=$1 AND ref_id=$2 ORDER BY created_at DESC LIMIT 1', [j.purpose, j.refId]);
  if (t?.status === 'succeeded') return t.result;
  if (t?.status === 'failed') {
    const n = (await one('SELECT count(*)::int n FROM ace_tasks WHERE purpose=$1 AND ref_id=$2', [j.purpose, j.refId]))!.n;
    if (!t.error?.retryable || n >= 3) throw new FatalError(`ACE Music could not finish this: ${t.error?.message ?? 'no reason given'}`);
    t = undefined;
  }
  if (t && t.status === 'prepared' && t.account_ref !== j.acc.ref) { // never sent, so it can safely be rebuilt for the new account
    await update('ace_tasks', t.id, { status: 'failed', error: { message: 'Replaced after the API key changed', retryable: true }, finished_at: new Date() });
    t = undefined;
  }
  if (!t) {
    t = await insert('ace_tasks', {
      user_id: j.userId, project_id: j.projectId, purpose: j.purpose, ref_id: j.refId, capability: j.capability, account_ref: j.acc.ref, idempotency_key: randomUUID(),
      body: { capability: j.capability, params: j.params }, beta: j.capability === 'song_cover' ? env.aceCoverBeta : null, list_price_usd: ACE_PRICES[j.capability],
    });
  }
  if (t.account_ref !== j.acc.ref) throw new FatalError('The ACE Music API key was changed while this task was running, so its result cannot be fetched. Switch the key back, or generate a new version.');
  if (!t.task_id) await submit(j.acc, t);
  await j.onLive?.();
  return poll(j, (await one('SELECT * FROM ace_tasks WHERE id=$1', [t.id]))!);
}

async function submit(acc: AceAccount, t: Row) {
  if (Date.now() - +t.created_at > 23 * 3600_000 && t.status === 'submitting') throw new FatalError('ACE Music never confirmed this request and its 24-hour safety window has passed. Check recent tasks in the ACE console before generating again.');
  const slot = await tx(async (c) => {
    await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`ace:${acc.ref}:${t.capability}`]);
    if (t.status === 'submitting') return true; // already holds its slot
    const busy = (await one(`SELECT count(*)::int n FROM ace_tasks WHERE account_ref=$1 AND capability=$2 AND status IN ('submitting','queued','running','streaming') AND created_at > now() - interval '1 day'`, [acc.ref, t.capability], c))!.n;
    if (busy >= LIMITS[t.capability as Capability]) return false;
    await update('ace_tasks', t.id, { status: 'submitting' }, c);
    return true;
  });
  if (!slot) throw new Later(8 + Math.random() * 6, `Waiting for an ACE Music slot (${LIMITS[t.capability as Capability]} at a time)`);
  try {
    const r = await call(acc, 'POST', '/v1/tasks', { json: t.body, timeout: 120_000, headers: { 'idempotency-key': t.idempotency_key, ...(t.beta ? { 'acemusic-beta': t.beta } : {}) } });
    await update('ace_tasks', t.id, { task_id: r.task_id, status: r.status, submitted_at: new Date() });
  } catch (e) {
    if (e instanceof AceError) {
      // 409 means the first attempt is still settling, and a retryable 5xx may have been accepted: keep the slot and key. Anything else created no task.
      if (e.status < 500 && e.status !== 409) await update('ace_tasks', t.id, { status: 'prepared' });
      if (!e.retryable && e.status !== 402 && e.status !== 401 && e.status !== 403) await update('ace_tasks', t.id, { status: 'failed', error: { message: e.message, retryable: false }, finished_at: new Date() });
      throw asJobError(e);
    }
    throw new Later(10, 'No answer from ACE Music yet; asking again with the same request');
  }
}

async function poll(j: AceJob, t: Row): Promise<any> {
  let r: any;
  try { r = await call(j.acc, 'GET', `/v1/tasks/${t.task_id}`); } catch (e) {
    if (e instanceof AceError && !e.retryable) {
      if (e.status === 404) { await update('ace_tasks', t.id, { status: 'failed', error: { message: 'ACE Music no longer has this task (results are kept for 7 days).', retryable: false }, finished_at: new Date() }); throw new FatalError('ACE Music no longer has this task. Results are kept for 7 days.'); }
      throw asJobError(e);
    }
    throw new Later(e instanceof AceError && e.retryAfter ? e.retryAfter : 15, 'ACE Music is not answering; checking again shortly');
  }
  if (r.status === 'succeeded') {
    const done = await one(`UPDATE ace_tasks SET status='succeeded', result=$2, finished_at=now() WHERE id=$1 AND status<>'succeeded' RETURNING id`, [t.id, JSON.stringify(r.result)]);
    if (done) await usage(j.userId, j.capability, 1, ACE_PRICES[j.capability], j.projectId); // failed tasks are not charged
    return r.result;
  }
  if (r.status === 'failed') {
    await update('ace_tasks', t.id, { status: 'failed', error: r.error, finished_at: new Date() });
    if (r.error?.retryable) throw new Later(5, 'ACE Music hit a temporary problem; starting a new attempt');
    throw new FatalError(`ACE Music could not make this cover: ${r.error?.message ?? 'no reason given'}`);
  }
  if (r.status !== t.status) await update('ace_tasks', t.id, { status: r.status });
  const wait = (Date.now() - +(t.submitted_at ?? t.created_at)) / 1000;
  throw new Later(5, r.status === 'queued' ? 'In the ACE Music queue' : `ACE Music is performing your arrangement (${Math.round(wait)} s)`);
}

export async function download(url: string, file: string): Promise<string> {
  const r = await fetch(url, { signal: AbortSignal.timeout(300_000) });
  if (r.status === 404 || r.status === 410) throw new FatalError('The download link from ACE Music has expired. Generate a new version.');
  if (!r.ok || !r.body) throw new Error(`Downloading from ACE Music failed (${r.status})`);
  await pipeline(r.body as any, createWriteStream(file));
  const len = Number(r.headers.get('content-length'));
  if (len && !r.headers.get('content-encoding') && (await stat(file)).size !== len) throw new Error('The download from ACE Music was cut short');
  return r.headers.get('content-type') ?? '';
}
export const recentTasks = (userId: string) => q(`SELECT t.id, t.project_id, t.capability, t.status, t.task_id, t.list_price_usd, t.created_at, t.finished_at, t.error, p.name FROM ace_tasks t JOIN projects p ON p.id=t.project_id WHERE t.user_id=$1 ORDER BY t.created_at DESC LIMIT 50`, [userId]);
