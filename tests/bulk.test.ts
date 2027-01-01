import { afterAll, beforeAll, expect, test } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeSong, words, writeWav } from './support/synth.ts';
import { Client, RIGHTS, startStudio, until, type Studio } from './support/studio.ts';

let s: Studio, c: Client, mp3: Buffer; const N = 60, title = (i: number) => `Import ${['Amber', 'Birch', 'Cedar', 'Delta', 'Ember', 'Fjord', 'Grove', 'Harbor', 'Indigo', 'Juniper'][i % 10]} ${['North', 'South', 'East', 'West', 'Upper', 'Lower'][Math.floor(i / 10)]}`;
beforeAll(async () => { s = await startStudio({ WORKER_CPU: '3' }); s.ace.seconds = 0.15; s.startWorker(); c = s.client(); await c.register(); const a = makeSong({ bpm: 120, lead: 'voice', short: true }), w = join(s.dir, 'a.wav'); writeWav(w, a.L, a.R); execFileSync('ffmpeg', ['-v', 'error', '-i', w, '-b:a', '128k', join(s.dir, 'a.mp3')]); mp3 = readFileSync(join(s.dir, 'a.mp3')); }, 60_000);
afterAll(async () => { await s?.stop(); });

test('sixty songs from a CSV: failures stay isolated, nothing is billed twice', async () => {
  const csv = ['Song Title,Artist,Source URL,Version,Lyrics,Arrangement Preference,Rights Confirmation,Output Folder', ...Array.from({ length: N }, (_, i) => `"${title(i)}",Test Artist,,,,"${i % 2 ? 'Jazz trio' : ''}",${i === 5 ? 'no' : 'yes'},${i === 7 ? 'Special/Folder' : ''}`)].join('\r\n');
  const f = new FormData(); f.append('file', new Blob([csv]), 'songs.csv'); const { rows } = await c.call('POST', '/api/batches/parse?basis=owner', f); expect(rows).toHaveLength(N); expect(rows[5].basis).toBeNull(); expect(rows[1].arrangement).toBe('Jazz trio'); expect(rows[7].folder).toBe('Special/Folder');
  s.ace.fail = (b) => (/Jazz/.test(b.params.caption) && s.ace.posts.length < 40 && b.params.caption.includes('jazz trio') ? null : null); let poison = 3; s.ace.fail = () => (poison-- > 0 ? { type: 'generation_error', message: 'Content could not be processed', retryable: false } : null); s.ace.loseReplies = 2;
  const b = await c.post('/api/batches', { name: 'Sixty', rows, auto: true, rights: RIGHTS, settings: { wantsVideo: false, lossless: null } }); expect(b.projects).toBe(N);
  await Promise.all([0, 1, 2, 3].map(async (k) => { for (let i = k; i < N; i += 4) { const f = new FormData(); f.append('file', new Blob([new Uint8Array(mp3)]), `Test Artist - ${title(i)}.mp3`); const r = await c.call('POST', `/api/batches/${b.id}/audio`, f); expect(r).toMatchObject({ matched: true, created: false }); expect(r.name).toContain(title(i)); } }));
  const list = () => c.get(`/api/projects?batch=${b.id}&limit=500`).then((r) => r.items as any[]), settled = () => until('the batch', async () => { const p = await list(); return p.every((x) => ['completed', 'failed', 'awaiting_source'].includes(x.status)) && p; }, 180);
  let p = await settled(); expect(p.filter((x) => x.status === 'failed')).toHaveLength(3); expect(p.filter((x) => x.status === 'awaiting_source')).toHaveLength(1); expect(p.filter((x) => x.status === 'completed')).toHaveLength(N - 4); expect(p.find((x) => x.status === 'failed').status_note).toMatch(/could not be processed/);
  await c.post('/api/projects/actions', { ids: p.filter((x) => x.status === 'failed').map((x) => x.id), action: 'retry' }); p = await until('the retries', async () => { const x = await list(); return x.filter((y) => y.status === 'completed').length === N - 1 && x; });
  expect(s.ace.tasks.size).toBe(N - 1 + 3); expect(s.ace.maxLive.song_cover).toBeLessThanOrEqual(2); // one task per song, plus the three that failed
  const cost = (await c.get('/api/batches'))[0].cost, covers = (await s.db.query(`SELECT count(*)::int n FROM usage_events WHERE kind='song_cover'`)).rows[0].n; expect(covers).toBe(N - 1); expect(cost).toBeCloseTo((N - 1) * 0.31, 1);
}, 260_000);

test('queue controls: pause, resume, reorder, cancel, prioritize', async () => {
  const b = await c.post('/api/batches', { name: 'Controls', start: false, rows: [1, 2, 3].map((i) => ({ title: `Control ${i}`, artist: 'Test Artist', sourceUrl: '', version: '', lyrics: '', arrangement: '', folder: '', basis: 'owner' })), rights: RIGHTS }), list = () => c.get(`/api/projects?batch=${b.id}&sort=queue`).then((r) => r.items as any[]);
  let p = await list(); expect(p.map((x) => x.status)).toEqual(['paused', 'paused', 'paused']); await c.post('/api/projects/actions', { ids: [p[2].id], action: 'move_up' }); expect((await list()).map((x) => x.title)).toEqual(['Control 1', 'Control 3', 'Control 2']); await c.post('/api/projects/actions', { ids: [p[1].id], action: 'prioritize' }); expect((await list())[0].title).toBe('Control 2');
  await c.post('/api/projects/actions', { ids: [p[0].id], action: 'cancel' }); await c.post('/api/projects/actions', { ids: [p[1].id, p[2].id], action: 'resume' }); await until('two to move on', async () => (await list()).filter((x) => x.status === 'awaiting_source').length === 2); expect((await list()).find((x) => x.id === p[0].id).status).toBe('cancelled');
});

test('ambiguous songs wait for a person; links identify songs', async () => {
  s.net.catalogue = (t) => ['Studio Cut', 'Studio Cut (Live)'].flatMap((n, i) => [{ trackId: i, trackName: n.replace('Studio Cut', t.replace(/ Test Artist$/, '')), artistName: i ? 'Test Artist' : 'Other Artist', trackTimeMillis: 180_000 + i * 20_000, releaseDate: '1999-01-01' }]);
  const r = await c.post('/api/batches/parse', { text: 'Twice Told\n2. Test Artist - Plain\nhttps://www.youtube.com/watch?v=abcdefghijk' }); expect(r.rows.map((x: any) => [x.artist, x.title])).toEqual([['', 'Twice Told'], ['Test Artist', 'Plain'], ['', '']]);
  const b = await c.post('/api/batches', { name: 'Mixed', rows: r.rows }), p = await until('the searches', async () => { const x = (await c.get(`/api/projects?batch=${b.id}&sort=queue`)).items; return x.every((y: any) => y.status.startsWith('awaiting')) && x; }); expect(p[0].status).toBe('awaiting_confirmation'); expect(p[2].name).toBe('Test Artist - Linked Song'); expect((await c.project(p[0].id)).song.candidates.length).toBeGreaterThan(1);
  await c.post('/api/projects/confirm-matches', { ids: [p[0].id], as: 'typed' }); await c.reach(p[0].id, 'awaiting_source');
});

test('an automatic batch with lyrics runs all the way to a video', async () => {
  const base = (await c.get('/api/templates')).builtin[3].doc, b = await c.post('/api/batches', { name: 'Full', auto: true, rights: RIGHTS, design: { ...base, resolution: '720p', aspect: '9:16', fps: 24, background: { ...base.background, kind: 'color' } }, rows: [{ title: 'Whole Way', artist: 'Test Artist', sourceUrl: '', version: '', lyrics: words(8).join('\n'), arrangement: '', folder: '', basis: 'owner' }] });
  await c.post('/api/projects/confirm-matches', { ids: (await c.get(`/api/projects?batch=${b.id}`)).items.map((x: any) => x.id), as: 'typed' }); const f = new FormData(); f.append('file', new Blob([new Uint8Array(mp3)]), 'whole_way.mp3'); const { projectId } = await c.call('POST', `/api/batches/${b.id}/audio`, f); const p = await c.reach(projectId, 'completed', 90); expect(p.renders[0].spec.aspect).toBe('9:16'); expect(p.covers[0].approved_by).toBe('automatic checks');
}, 120_000);
