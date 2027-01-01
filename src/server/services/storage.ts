import { createReadStream, createWriteStream } from 'node:fs';
import { copyFile, mkdir, mkdtemp, rename, rm, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform, type Readable } from 'node:stream';
import { S3Client, GetObjectCommand, PutObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3';
import { randomUUID } from 'node:crypto';
import { env } from '../env.ts';
import { insert, one, type Row, type Tx } from '../db.ts';
import { fetchPublic, FatalError, UserError } from '../util.ts';

const s3 = env.s3.bucket
  ? new S3Client({ requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED', // many S3-compatible stores lack the newer framing
   
      region: env.s3.region, endpoint: env.s3.endpoint || undefined, forcePathStyle: env.s3.pathStyle,
      credentials: env.s3.key ? { accessKeyId: env.s3.key, secretAccessKey: env.s3.secret } : undefined,
    })
  : null;

const mediaDir = join(env.dataDir, 'media');
const localPath = (key: string) => {
  const p = resolve(mediaDir, key);
  if (!p.startsWith(mediaDir + sep)) throw new Error('bad storage key');
  return p;
};

export async function putFile(key: string, file: string, mime: string) {
  if (s3) {
    await s3.send(new PutObjectCommand({ Bucket: env.s3.bucket, Key: key, Body: createReadStream(file), ContentLength: (await stat(file)).size, ContentType: mime }));
    return;
  }
  const dest = localPath(key);
  await mkdir(dirname(dest), { recursive: true });
  await copyFile(file, dest + '.part');
  await rename(dest + '.part', dest); // never leave a half-written file under its final name
}
export async function openRead(key: string, range?: { start: number; end: number }): Promise<Readable> {
  if (s3) {
    const r = await s3.send(new GetObjectCommand({ Bucket: env.s3.bucket, Key: key, Range: range ? `bytes=${range.start}-${range.end}` : undefined }));
    return r.Body as Readable;
  }
  return createReadStream(localPath(key), range);
}
export async function removeObject(key: string) {
  if (s3) await s3.send(new DeleteObjectCommand({ Bucket: env.s3.bucket, Key: key }));
  else await rm(localPath(key), { force: true });
}
/** A readable local path for FFmpeg. With S3 the object is downloaded into `dir` first. */
export async function toLocal(asset: Row, dir: string): Promise<string> {
  if (!s3) return localPath(asset.storage_key);
  const p = join(dir, `${asset.id}${extOf(asset.filename)}`);
  try { if ((await stat(p)).size === Number(asset.bytes)) return p; } catch { /* not there yet */ }
  await pipeline(await openRead(asset.storage_key), createWriteStream(p));
  return p;
}
export const extOf = (name: string) => name.match(/\.[a-z0-9]{1,5}$/i)?.[0].toLowerCase() ?? '';

export async function withTemp<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'kcs-'));
  try { return await fn(dir); } finally { await rm(dir, { recursive: true, force: true }); }
}
export const sizeCap = () => { let n = 0; return new Transform({ transform(b, _e, cb) { n += b.length; cb(n > env.maxUploadBytes ? new UserError('That file is too large for this server.', 413) : null, b); } }); };
/** Downloads an address that came from outside. */
export async function fetchTo(url: string, file: string) {
  const r = await fetchPublic(url); if (!r.ok || !r.body) throw r.status >= 500 || r.status === 429 ? new Error(`The site answered ${r.status}`) : new FatalError(`The file could not be downloaded (${r.status}). The link may have expired.`);
  if (/^text\/html/i.test(r.headers.get('content-type') ?? '')) { await r.body.cancel(); throw new FatalError('That link opens a web page, not an audio file.'); }
  await pipeline(r.body as any, sizeCap(), createWriteStream(file));
}
export async function hashFile(file: string) {
  const h = createHash('sha256');
  for await (const c of createReadStream(file)) h.update(c as Buffer);
  return h.digest('hex');
}

export async function saveAsset(a: { userId: string; projectId?: string | null; kind: string; file: string; filename: string; mime: string; duration?: number | null; meta?: object }, t?: Tx): Promise<Row> {
  const id = randomUUID();
  const key = `${a.userId}/${a.projectId ?? 'shared'}/${a.kind}/${id}${extOf(a.filename)}`;
  await putFile(key, a.file, a.mime);
  return insert('assets', {
    id, user_id: a.userId, project_id: a.projectId ?? null, kind: a.kind, storage_key: key, filename: a.filename, mime: a.mime,
    bytes: (await stat(a.file)).size, sha256: await hashFile(a.file), duration_sec: a.duration ?? null, meta: a.meta ?? {},
  }, t);
}
export async function getAsset(userId: string, id: string): Promise<Row> {
  const a = await one('SELECT * FROM assets WHERE id=$1 AND user_id=$2', [id, userId]);
  if (!a) throw new UserError('File not found.', 404, 'not_found');
  return a;
}
