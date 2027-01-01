import { openAsBlob, createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { S3Client, PutObjectCommand, HeadObjectCommand, HeadBucketCommand } from '@aws-sdk/client-s3';
import type { Row } from '../db.ts';
import { assertPublicHost, FatalError, getJson, HttpError, unseal } from '../util.ts';
import { accessToken } from './oauth.ts';

export interface Remote { id: string; rev: string; bytes: number; url?: string }
export interface Drive {
  /** Writes the file, then reads back what the provider stored. */
  put(path: string[], file: string, mime: string, prevId?: string | null): Promise<Remote>;
  /** What is there now, or null. */
  stat(id: string): Promise<Remote | null>;
  quota(): Promise<{ used: number; total: number | null } | null>;
}
const CHUNK = 10 * 1024 * 1024; // a multiple of 320 KiB, as OneDrive requires
async function req(url: string, init: RequestInit & { timeout?: number } = {}) { const r = await fetch(url, { ...init, signal: AbortSignal.timeout(init.timeout ?? 300_000) }); if (!r.ok && r.status !== 308) throw new HttpError(r.status, (await r.text()).slice(0, 400)); return r; }
const gone = (e: unknown) => { if (e instanceof HttpError && (e.status === 404 || e.status === 409 || e.status === 410)) return null; throw e; };

export async function openDrive(conn: Row): Promise<Drive> {
  if (conn.provider === 's3') return s3Drive(conn);
  const auth = { authorization: `Bearer ${await accessToken(conn)}` };
  return conn.provider === 'google-drive' ? google(auth) : conn.provider === 'dropbox' ? dropbox(auth) : onedrive(auth);
}

function google(auth: Record<string, string>): Drive {
  const API = 'https://www.googleapis.com', fields = 'fields=id,size,headRevisionId,webViewLink,trashed', folders = new Map<string, string>();
  const shape = (f: any): Remote => ({ id: f.id, rev: f.headRevisionId ?? '', bytes: Number(f.size ?? 0), url: f.webViewLink });
  async function folder(path: string[]) {
    let parent = 'root';
    for (let i = 0; i < path.length; i++) {
      const key = path.slice(0, i + 1).join('/'); if (folders.has(key)) { parent = folders.get(key)!; continue; }
      const esc = path[i].replace(/\\/g, '\\\\').replace(/'/g, "\\'");
      const hit = (await getJson(`${API}/drive/v3/files?${new URLSearchParams({ q: `name='${esc}' and '${parent}' in parents and mimeType='application/vnd.google-apps.folder' and trashed=false`, fields: 'files(id)' })}`, { headers: auth })).files[0];
      parent = hit?.id ?? (await getJson(`${API}/drive/v3/files?fields=id`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ name: path[i], parents: [parent], mimeType: 'application/vnd.google-apps.folder' }) })).id;
      folders.set(key, parent);
    }
    return parent;
  }
  const d: Drive = {
    async stat(id) { const f = await getJson(`${API}/drive/v3/files/${id}?${fields}`, { headers: auth }).catch(gone); return !f || f.trashed ? null : shape(f); },
    async put(path, file, mime, prev) {
      const size = (await stat(file)).size, meta = prev ? {} : { name: path.at(-1), parents: [await folder(path.slice(0, -1))] };
      const s = await req(`${API}/upload/drive/v3/files${prev ? `/${prev}` : ''}?uploadType=resumable&${fields}`, { method: prev ? 'PATCH' : 'POST', headers: { ...auth, 'content-type': 'application/json', 'x-upload-content-type': mime, 'x-upload-content-length': String(size) }, body: JSON.stringify(meta) });
      const done = await (await req(s.headers.get('location')!, { method: 'PUT', headers: { 'content-type': mime }, body: await openAsBlob(file), timeout: 3_600_000 })).json();
      return (await d.stat(done.id)) ?? shape(done);
    },
    async quota() { const q = (await getJson(`${API}/drive/v3/about?fields=storageQuota`, { headers: auth })).storageQuota; return { used: Number(q.usage), total: q.limit ? Number(q.limit) : null }; },
  };
  return d;
}
function dropbox(auth: Record<string, string>): Drive {
  const rpc = (p: string, b: unknown) => getJson(`https://api.dropboxapi.com/2/${p}`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify(b) });
  const arg = (o: unknown) => JSON.stringify(o).replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`); // header values must be ASCII
  const content = async (p: string, a: unknown, body: Blob) => (await req(`https://content.dropboxapi.com/2/files/${p}`, { method: 'POST', headers: { ...auth, 'dropbox-api-arg': arg(a), 'content-type': 'application/octet-stream' }, body })).text();
  const d: Drive = {
    async stat(id) { const f = await rpc('files/get_metadata', { path: id }).catch(gone); return f && f['.tag'] !== 'deleted' ? { id: f.id, rev: f.rev, bytes: f.size } : null; },
    async put(path, file) {
      const blob = await openAsBlob(file), session = JSON.parse(await content('upload_session/start', { close: false }, blob.slice(0, CHUNK))).session_id; let off = Math.min(CHUNK, blob.size);
      for (; blob.size - off > CHUNK; off += CHUNK) await content('upload_session/append_v2', { cursor: { session_id: session, offset: off }, close: false }, blob.slice(off, off + CHUNK));
      const f = JSON.parse(await content('upload_session/finish', { cursor: { session_id: session, offset: off }, commit: { path: `/${path.join('/')}`, mode: 'overwrite', mute: true } }, blob.slice(off)));
      return (await d.stat(f.id)) ?? { id: f.id, rev: f.rev, bytes: f.size };
    },
    async quota() { const q = await getJson('https://api.dropboxapi.com/2/users/get_space_usage', { method: 'POST', headers: auth }); return { used: q.used, total: q.allocation?.allocated ?? null }; },
  };
  return d;
}
function onedrive(auth: Record<string, string>): Drive {
  const API = 'https://graph.microsoft.com/v1.0/me/drive', shape = (f: any): Remote => ({ id: f.id, rev: f.eTag, bytes: f.size, url: f.webUrl });
  const d: Drive = {
    async stat(id) { const f = await getJson(`${API}/items/${id}`, { headers: auth }).catch(gone); return f && !f.deleted ? shape(f) : null; },
    async put(path, file) {
      const blob = await openAsBlob(file), s = await getJson(`${API}/special/approot:/${path.map(encodeURIComponent).join('/')}:/createUploadSession`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ item: { '@microsoft.graph.conflictBehavior': 'replace' } }) });
      let last: any; for (let o = 0; o < blob.size; o += CHUNK) { const end = Math.min(blob.size, o + CHUNK); last = await (await req(s.uploadUrl, { method: 'PUT', headers: { 'content-range': `bytes ${o}-${end - 1}/${blob.size}` }, body: blob.slice(o, end) })).json(); }
      return (await d.stat(last.id)) ?? shape(last);
    },
    async quota() { const q = (await getJson(API, { headers: auth })).quota; return q ? { used: q.used, total: q.total } : null; },
  };
  return d;
}
export interface S3Creds { bucket: string; region: string; endpoint?: string; accessKeyId: string; secretAccessKey: string }
export async function s3Client(c: S3Creds) {
  if (c.endpoint) { const u = new URL(c.endpoint); if (!/^https?:$/.test(u.protocol)) throw new FatalError('The endpoint must start with https://'); if (process.env.ALLOW_PRIVATE_S3 !== 'true') await assertPublicHost(u.hostname); }
  return new S3Client({ requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED', region: c.region || 'us-east-1', endpoint: c.endpoint || undefined, forcePathStyle: !!c.endpoint, credentials: { accessKeyId: c.accessKeyId, secretAccessKey: c.secretAccessKey } });
}
export async function checkS3(c: S3Creds) { await (await s3Client(c)).send(new HeadBucketCommand({ Bucket: c.bucket })); }
async function s3Drive(conn: Row): Promise<Drive> {
  const c = JSON.parse(unseal(conn.credentials)) as S3Creds, cli = await s3Client(c);
  const d: Drive = {
    async stat(id) { try { const h = await cli.send(new HeadObjectCommand({ Bucket: c.bucket, Key: id })); return { id, rev: h.ETag ?? '', bytes: h.ContentLength ?? 0 }; } catch (e: any) { if (e.$metadata?.httpStatusCode === 404) return null; throw e; } },
    async put(path, file, mime) { const Key = path.join('/'); await cli.send(new PutObjectCommand({ Bucket: c.bucket, Key, Body: createReadStream(file), ContentLength: (await stat(file)).size, ContentType: mime })); const s = await d.stat(Key); if (!s) throw new Error('The bucket does not show the file after uploading it'); return s; },
    async quota() { return null; },
  };
  return d;
}
