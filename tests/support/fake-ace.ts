/** Test-only stand-in for the ACE Music API, written from its published contract. It is never loaded by the application. */
import { createServer, type IncomingMessage } from 'node:http';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { makeSong, writeWav } from './synth.ts';

export interface FakeAce { url: string; close(): void; tasks: Map<string, any>; uploads: any[]; posts: { key: string; body: any; beta?: string }[]; maxLive: Record<string, number>; fail: (body: any) => { type: string; message: string; retryable: boolean } | null; loseReplies: number; seconds: number }
export async function fakeAce(dir: string): Promise<FakeAce> {
  const s = makeSong({ bpm: 120, stretch: 1.02, offset: 0.6, lead: 'keys', short: true }); writeWav(join(dir, 'cover.wav'), s.L, s.R);
  const ff = (...a: string[]) => execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', join(dir, 'cover.wav'), ...a]); ff('-b:a', '192k', join(dir, 'cover.mp3')); ff(join(dir, 'cover.flac'));
  const files: Record<string, [Buffer, string]> = { '/f/cover.mp3': [readFileSync(join(dir, 'cover.mp3')), 'audio/mpeg'], '/f/cover.flac': [readFileSync(join(dir, 'cover.flac')), 'audio/flac'] };
  const f: FakeAce = { url: '', close: () => srv.close(), tasks: new Map(), uploads: [], posts: [], maxLive: {}, fail: () => null, loseReplies: 0, seconds: 0.3 }, byKey = new Map<string, { id: string; body: string }>();
  const body = async (r: IncomingMessage) => { const c: Buffer[] = []; for await (const x of r) c.push(x as Buffer); return Buffer.concat(c); };
  const srv = createServer(async (req, res) => {
    const json = (c: number, o: unknown) => { res.writeHead(c, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); }, err = (c: number, type: string, message: string, retryable = false, more = {}) => json(c, { error: { type, message, retryable, ...more } }), path = req.url!.split('?')[0];
    if (files[path]) { res.writeHead(200, { 'content-type': files[path][1], 'content-length': files[path][0].length }); return res.end(files[path][0]); }
    if (req.headers.authorization !== 'Bearer ace_test_key') return err(401, 'authentication_error', 'Invalid API key');
    if (req.method === 'POST' && path === '/v1/uploads') { const b = await body(req), name = b.toString('latin1').match(/filename="([^"]+)"/)![1], u = { upload_id: `up_${f.uploads.length}`, filename: name, url: `${f.url}/u/${f.uploads.length}`, expires_at: Date.now() / 1000 + 7 * 86400, bytes: b.length }; f.uploads.push(u); return json(200, u); }
    if (path === '/v1/uploads') return json(200, { uploads: f.uploads }); if (path.startsWith('/v1/uploads/')) return json(200, f.uploads.find((u) => path.endsWith(u.upload_id)));
    const live = (c: string) => [...f.tasks.values()].filter((t) => t.capability === c && (t.status === 'queued' || t.status === 'running'));
    for (const t of f.tasks.values()) { const age = (Date.now() - t.at) / 1000; if (t.status === 'queued' && age > f.seconds / 3) t.status = 'running'; if (t.status === 'running' && age > f.seconds) { const e = f.fail(t.body); if (e) { t.status = 'failed'; t.error = e; } else { t.status = 'succeeded'; t.result = t.capability === 'song_cover' ? { songs: [{ audio_url: `${f.url}/f/cover.mp3`, flac_url: `${f.url}/f/cover.flac`, duration_sec: s.duration }], warnings: [] } : t.capability === 'song_describe' ? { caption: 'a steady song', lyrics: '[Verse]\nA line the machine heard\nAnd one more after it' } : { bpm: 120, beats: [], chords: [], keys: [{ key: 'C:major', start: 0 }], structures: [] }; } } }
    if (req.method === 'POST' && path === '/v1/tasks') {
      const text = (await body(req)).toString(), b = JSON.parse(text), key = String(req.headers['idempotency-key']); f.posts.push({ key, body: b, beta: req.headers['acemusic-beta'] as string });
      if (b.capability === 'song_cover' && !req.headers['acemusic-beta']) return err(400, 'invalid_request_error', 'Missing beta header', false, { code: 'beta_header_required' });
      const old = byKey.get(key); if (old && old.body !== text) return err(409, 'idempotency_error', 'Key reused with a different body'); let t = old && f.tasks.get(old.id);
      if (!t) { const cap = { song_cover: 2, score_transcribe: 2, song_describe: 1 }[b.capability as string]!, n = live(b.capability).length; if (n >= cap) return err(429, 'rate_limit_error', 'Too many concurrent tasks', true, { retry_after_sec: 1 }); t = { task_id: `task_${f.tasks.size}`, capability: b.capability, status: 'queued', at: Date.now(), body: b }; f.tasks.set(t.task_id, t); byKey.set(key, { id: t.task_id, body: text }); f.maxLive[b.capability] = Math.max(f.maxLive[b.capability] ?? 0, n + 1); }
      if (f.loseReplies > 0) { f.loseReplies--; return req.socket.destroy(); } return json(200, { task_id: t.task_id, status: t.status });
    }
    if (path === '/v1/tasks') return json(200, { tasks: [] }); const t = f.tasks.get(path.split('/').pop()!); return t ? json(200, { task_id: t.task_id, status: t.status, result: t.result, error: t.error }) : err(404, 'not_found_error', 'No such task');
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r)); f.url = `http://127.0.0.1:${(srv.address() as any).port}`; return f;
}
