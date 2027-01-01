/** The studio with its files in a bucket and nothing on the disk, as on Railway. */
import { afterAll, beforeAll, expect, test } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeSong, words, writeWav } from './support/synth.ts';
import { Client, RIGHTS, startStudio, until, type Studio } from './support/studio.ts';

let s: Studio, c: Client, id: string, wav: Buffer;
beforeAll(async () => { s = await startStudio({ PAID_APIS: 'off' }, { bucket: true }); s.startWorker(); c = s.client(); await c.register(); const song = makeSong({ bpm: 120, lead: 'voice', short: true }), f = join(s.dir, 'song.wav'); writeWav(f, song.L, song.R); wav = readFileSync(f); }, 60_000);
afterAll(async () => { await s?.stop(); });

test('a song goes from recording to video with every file in the bucket', async () => {
  ({ id } = await c.post('/api/projects', { song: { title: 'River Song', artist: 'Test Artist' }, confirmed: true, rights: RIGHTS })); await c.upload(`/api/projects/${id}/source`, wav, 'river.wav'); let p = await c.reach(id, 'awaiting_cover');
  const r = await c.raw('GET', `/api/assets/${p.source_asset_id}/file`, undefined, { range: 'bytes=1000-1999' }); expect(r.status).toBe(206); expect(Buffer.from(await r.arrayBuffer()).equals(wav.subarray(1000, 2000))).toBe(true);
  await c.upload(`/api/projects/${id}/covers/import`, wav, 'cover.wav'); p = await c.reach(id, 'awaiting_review'); await c.post(`/api/projects/${id}/covers/${p.covers[0].id}/approve`); await c.reach(id, 'awaiting_lyrics'); await c.put(`/api/projects/${id}/lyrics`, { body: words(8).join('\n'), rightsConfirmed: true, version: 0 }); await c.reach(id, 'ready_to_render');
  await c.post(`/api/projects/${id}/render`, { kind: 'preview' }); p = await until('the short test', async () => { const x = await c.project(id); return x.renders.some((y: any) => y.status === 'done') && x; }, 90); expect([...s.net.s3.keys()].filter((k) => k.endsWith('.mp4'))).toHaveLength(1); const media = join(s.dir, 'data', 'media'); expect(existsSync(media) ? readdirSync(media) : []).toEqual([]);
}, 150_000);

test('a bucket that fails for a moment costs no upload and no finished work', async () => {
  const a = await c.post('/api/projects', { song: { title: 'Night Bus', artist: 'Test Artist' }, confirmed: true, rights: RIGHTS }); s.net.s3Down = 2; await c.upload(`/api/projects/${a.id}/source`, wav, 'bus.wav'); await c.reach(a.id, 'awaiting_cover'); expect(s.net.s3Down).toBe(0);
  s.net.s3Down = 2; await c.upload(`/api/projects/${a.id}/covers/import`, wav, 'cover.wav'); await c.reach(a.id, 'awaiting_review'); expect(s.net.s3Down).toBe(0);
}, 90_000);

test('a longer outage is said plainly, and nothing half-saved remains', async () => {
  const a = await c.post('/api/projects', { song: { title: 'Paper Lanterns', artist: 'Test Artist' }, confirmed: true, rights: RIGHTS }); s.net.s3Down = 1000; const e = await c.upload(`/api/projects/${a.id}/source`, wav, 'lanterns.wav').catch((x) => x); s.net.s3Down = 0; expect(e.message).toMatch(/storage/i); expect((await c.project(a.id)).source_asset_id).toBeNull();
  await c.upload(`/api/projects/${a.id}/source`, wav, 'lanterns.wav'); await c.reach(a.id, 'awaiting_cover');
}, 90_000);

test('deleting a song takes its files out of the bucket', async () => {
  const of = () => [...s.net.s3.keys()].filter((k) => k.includes(id)).length; expect(of()).toBeGreaterThan(3); await c.call('DELETE', `/api/projects/${id}`); await until('its files to go', async () => of() === 0, 20);
}, 30_000);

test('a file that has gone missing is said plainly', async () => {
  const a = await c.post('/api/projects', { song: { title: 'Lost Tape', artist: 'Test Artist' }, confirmed: true, rights: RIGHTS }); await c.upload(`/api/projects/${a.id}/source`, wav, 'tape.wav'); const p = await c.reach(a.id, 'awaiting_cover');
  for (const k of [...s.net.s3.keys()]) if (k.includes(a.id)) s.net.s3.delete(k); await expect(c.get(`/api/assets/${p.source_asset_id}/file`)).rejects.toMatchObject({ status: 404, message: expect.stringMatching(/missing from the storage/) });
}, 40_000);

test('files that cannot be deleted right away are deleted later', async () => {
  const a = await c.post('/api/projects', { song: { title: 'Alpha', artist: 'Test Artist' }, confirmed: true, rights: RIGHTS }); await c.upload(`/api/projects/${a.id}/source`, wav, 'alpha.wav'); await c.reach(a.id, 'awaiting_cover'); const of = () => [...s.net.s3.keys()].filter((k) => k.includes(a.id)).length; expect(of()).toBe(1);
  s.net.s3Down = 2; await c.call('DELETE', `/api/projects/${a.id}`); expect(of()).toBe(1); await until('the worker to finish the deletion', async () => of() === 0, 20);
}, 40_000);

test('a wrong storage setting is explained before anything is uploaded', async () => {
  const wrong = await startStudio({ PAID_APIS: 'off', S3_ENDPOINT: 'http://127.0.0.1:9' }, { bucket: true }); try { const w = wrong.client(); await w.register(); expect((await w.get('/api/status')).storage).toMatch(/not answering/); } finally { await wrong.stop(); }
  expect((await c.get('/api/status')).storage).toBeNull(); expect([...s.net.s3.keys()].filter((k) => k.startsWith('check-'))).toEqual([]);
}, 40_000);
