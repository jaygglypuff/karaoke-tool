import { afterAll, beforeAll, expect, test } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeSong, words, writeWav } from './support/synth.ts';
import { Client, RIGHTS, startStudio, until, type Studio } from './support/studio.ts';

let s: Studio, c: Client, id: string, song: ReturnType<typeof makeSong>, wav: Buffer;
const truth = makeSong({ bpm: 120, stretch: 1.02, offset: 0.6, lead: 'none', short: true }).lines; // where the stand-in cover really has each line
beforeAll(async () => { s = await startStudio(); s.startWorker(); c = s.client(); await c.register(); song = makeSong({ bpm: 120, lead: 'voice', short: true }); const f = join(s.dir, 'song.wav'); writeWav(f, song.L, song.R); wav = readFileSync(f); }, 60_000);
afterAll(async () => { await s?.stop(); });
const probe = (buf: Buffer, name: string) => { const f = join(s.dir, name); writeFileSync(f, buf); return JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', f]).toString()); };
const file = async (asset: string) => Buffer.from(await (await c.raw('GET', `/api/assets/${asset}/file`)).arrayBuffer());

test('one song: search, rights, analysis, arrangement, generation, checks, MP3', async () => {
  const found = await c.get('/api/discover?title=River%20Song&artist=Test%20Artist'); expect(found.candidates[0]).toMatchObject({ title: 'River Song', artist: 'Test Artist', version: 'studio' });
  const k = found.candidates[0]; ({ id } = await c.post('/api/projects', { song: { title: k.title, artist: k.artist, durationSec: k.durationSec, genre: k.genre }, confirmed: true })); // as the page sends what was picked
  await c.reach(id, 'awaiting_source'); await c.upload(`/api/projects/${id}/source`, wav, 'my song.wav'); let p = await c.project(id); expect(p.status).toBe('awaiting_source'); expect(p.status_note).toMatch(/rights/i); // an upload alone is not enough
  await c.post(`/api/projects/${id}/rights`, RIGHTS); p = await c.reach(id, 'awaiting_arrangement');
  const r = p.analyses[p.source.id].report; expect(r.tempo).toBe(120); expect(r.key).toBe('C major'); expect(r.sections.map((x: any) => x.label)).toContain('chorus');
  expect(p.prompts[0].caption).toMatch(/^Modern acoustic pop at 120 BPM in C major/); expect(s.ace.posts).toHaveLength(0); // nothing is bought before the user says so
  await c.post(`/api/projects/${id}/generate`); p = await c.reach(id, 'awaiting_review');
  const sent = s.ace.posts[0]; expect(sent.beta).toBe('cover-2026-12-24'); expect(sent.body).toMatchObject({ capability: 'song_cover', params: { reference_mode: 'score', formats: ['mp3', 'flac'] } }); expect(sent.body.params.lyrics).toBeUndefined(); expect(sent.body.params.caption).toMatch(/^Instrumental\. Modern acoustic pop .* No vocals, /s);
  const v = p.covers[0]; expect(v.qc.checks.find((x: any) => x.id === 'integrity').status).toBe('pass'); expect(v.qc.checks.find((x: any) => x.id === 'instrumental').status).toBe('unknown');
  const dl = await c.raw('GET', `/api/assets/${v.mp3_asset_id}/file?download`); expect(dl.headers.get('content-disposition')).toContain('Test Artist - River Song - Instrumental Cover.mp3'); expect(probe(Buffer.from(await dl.arrayBuffer()), 'x.mp3').streams[0].codec_name).toBe('mp3');
  const part = await c.raw('GET', `/api/assets/${v.mp3_asset_id}/file`, undefined, { range: 'bytes=10-19' }); expect(part.status).toBe(206); expect((await part.arrayBuffer()).byteLength).toBe(10);
}, 60_000);

test('a second version keeps the first', async () => {
  await c.post(`/api/projects/${id}/prompts`, { preference: 'bossa' }); await until('the new arrangement', async () => (await c.project(id)).prompts.length === 2); let p = await c.project(id);
  const edited = await c.put(`/api/projects/${id}/prompts/${p.prompts[0].id}`, { name: 'Mine', caption: `${p.prompts[0].caption} More flute.`, exclusions: 'drums', referenceMode: 'score' }); await c.post(`/api/projects/${id}/generate`, { promptId: edited.id });
  p = await until('version 2', async () => { const x = await c.project(id); return x.status === 'awaiting_review' && x.covers[0].version_no === 2 && x.covers[0].status === 'ready' && x; }); expect(p.covers.map((x: any) => x.version_no)).toEqual([2, 1]); expect(p.covers[1].mp3_asset_id).toBeTruthy(); expect(p.covers[0].caption).toMatch(/More flute/); expect(p.covers[1].caption).not.toMatch(/flute/); expect(s.ace.uploads).toHaveLength(1); // the recording is sent once
});

test('lyrics synchronize to the generated track, and edits survive', async () => {
  let p = await c.project(id); await c.post(`/api/projects/${id}/covers/${p.covers[0].id}/approve`); await c.reach(id, 'awaiting_lyrics'); const text = `[Verse 1]\n${words(8).slice(0, 4).join('\n')}\n\n[Chorus]\n${words(8).slice(4).join('\n')}`;
  await expect(c.put(`/api/projects/${id}/lyrics`, { body: text, version: 0 })).rejects.toThrow(/may use these lyrics/); await c.put(`/api/projects/${id}/lyrics`, { body: text, rightsConfirmed: true, version: 0 });
  p = await c.reach(id, 'ready_to_render'); expect(p.sync.lines).toHaveLength(8); expect(p.sync.lines[4].section).toBe('Chorus'); const err = p.sync.lines.map((l: any, i: number) => Math.abs(l.start - truth[i].start)); expect(Math.max(...err)).toBeLessThan(0.5);
  const lines = structuredClone(p.sync.lines); lines[0].start += 0.2; lines[0].origin = 'manual'; const { version } = await c.put(`/api/projects/${id}/sync`, { coverId: p.cover_id, version: p.sync.version, lines }); expect(version).toBe(p.sync.version + 1); expect((await c.project(id)).sync.lines[0].start).toBeCloseTo(lines[0].start, 3);
  expect(await c.get(`/api/projects/${id}/lyrics.srt`)).toMatch(/00:00:0\d,\d{3} --> /);
});

test('the same work on a second device, and a stale save is refused', async () => {
  const phone = s.client(); phone.cookie = c.cookie; const a = await c.project(id), b = await phone.project(id); expect(b.cover_id).toBe(a.cover_id);
  await phone.put(`/api/projects/${id}/sync`, { coverId: b.cover_id, version: b.sync.version, lines: b.sync.lines }); await expect(c.put(`/api/projects/${id}/sync`, { coverId: a.cover_id, version: a.sync.version, lines: a.sync.lines })).rejects.toMatchObject({ status: 409 });
});

test('the video renders to H.264 and AAC and survives a killed worker', async () => {
  let p = await c.project(id); const doc = { ...p.design.doc, resolution: '720p', fps: 24 }; await c.put(`/api/projects/${id}/design`, { doc, version: p.design.version }); await c.post(`/api/projects/${id}/render`, { kind: 'full' });
  await until('the render to get going', async () => (await c.project(id)).renders[0]?.progress > 0.2, 60); const before = (await s.db.query(`SELECT locked_by FROM jobs WHERE type='render' AND status='running'`)).rows[0].locked_by; process.kill(Number(before.split('-').at(-2)), 'SIGKILL');
  await s.db.query(`UPDATE jobs SET locked_until=now() WHERE status='running'`); s.startWorker(); // stands in for waiting out the one-minute lease
  p = await c.reach(id, 'completed', 120); const r = p.renders[0], i = probe(await file(r.video_asset_id), 'v.mp4'), v = i.streams.find((x: any) => x.codec_type === 'video'), au = i.streams.find((x: any) => x.codec_type === 'audio'); expect([v.codec_name, v.width, v.height, v.pix_fmt, au.codec_name]).toEqual(['h264', 1280, 720, 'yuv420p', 'aac']); expect(Math.abs(v.duration - au.duration)).toBeLessThan(0.15);
  expect(probe(await file(r.thumbnail_asset_id), 't.jpg').streams[0].codec_name).toBe('mjpeg'); execFileSync('ffmpeg', ['-v', 'error', '-xerror', '-i', join(s.dir, 'v.mp4'), '-f', 'null', '-']);
}, 200_000);

test('the download package holds every output', async () => {
  const z = Buffer.from(await (await c.raw('GET', `/api/projects/${id}/download.zip`)).arrayBuffer()); writeFileSync(join(s.dir, 'p.zip'), z); const list = execFileSync('python3', ['-c', 'import zipfile,sys;z=zipfile.ZipFile(sys.argv[1]);assert z.testzip() is None;print("\\n".join(z.namelist()))', join(s.dir, 'p.zip')]).toString();
  for (const x of ['Original Audio/', 'Generated Instrumental/Test Artist - River Song - Instrumental Cover v2.mp3', 'Karaoke Video/', 'Thumbnail/', 'Lyrics/River Song.lrc', 'Prompts/', 'Metadata/song.json', 'Project Files/project.json']) expect(list).toContain(`Karaoke Cover Studio/Test Artist/River Song/${x}`);
});

test('cloud copies are confirmed only after the provider stores them', async () => {
  const go = await c.raw('GET', '/api/connect/google-drive'), at = new URL(go.headers.get('location')!); expect(at.hostname).toBe('accounts.google.com'); const back = await c.raw('GET', `/api/oauth/google/callback?code=abc&state=${at.searchParams.get('state')}`); expect(back.headers.get('location')).toBe('/storage?connected=google-drive');
  const [k] = await c.get('/api/connections'); expect(k).toMatchObject({ provider: 'google-drive', is_default: true }); expect(JSON.stringify(k)).not.toMatch(/g-token|credentials/); s.net.driveDown = 1; await c.post(`/api/projects/${id}/cloud`, { connectionId: k.id });
  const fs = await until('the copies', async () => { const x = (await c.project(id)).cloud; return x.length > 5 && x.every((f: any) => f.status === 'confirmed') && x; }); for (const f of fs) expect(s.net.drive.get(f.remote_id).data.length).toBe(Number(f.bytes)); const mp3 = [...s.net.drive.values()].find((x) => /\.mp3$/.test(x.name ?? ''))!; expect(s.net.drive.get(mp3.parent).name).toBe('Generated Instrumental');
  await c.post('/api/connections/s3', { bucket: 'bucket', endpoint: s.net.url, accessKeyId: 'AKIATEST1', secretAccessKey: 'secret-secret' }); const s3 = (await c.get('/api/connections')).find((x: any) => x.provider === 's3'); await c.post(`/api/projects/${id}/cloud`, { connectionId: s3.id }); await until('the bucket', async () => { const x = (await c.project(id)).cloud.filter((f: any) => f.connection_id === s3.id); return x.length > 5 && x.every((f: any) => f.status === 'confirmed'); }); expect([...s.net.s3.keys()].some((x) => x.endsWith('.mp4'))).toBe(true);
});

test('publishing needs review and rights, and resumes instead of posting twice', async () => {
  const go = new URL((await c.raw('GET', '/api/connect/youtube')).headers.get('location')!); await c.raw('GET', `/api/oauth/google/callback?code=abc&state=${go.searchParams.get('state')}`);
  const d = await c.post(`/api/projects/${id}/publications`, { platform: 'youtube' }); expect(d.status).toBe('draft'); expect(d.metadata).toMatchObject({ visibility: 'private' }); expect(s.net.videos).toHaveLength(0);
  await expect(c.post(`/api/publications/${d.id}/submit`, {})).rejects.toThrow(/rights/); await c.put(`/api/publications/${d.id}`, { metadata: { ...d.metadata, title: 'River Song karaoke', visibility: 'unlisted' }, connectionId: d.connection_id, publishAt: null }); s.net.cut = 1; await c.post(`/api/publications/${d.id}/submit`, { rightsConfirmed: true });
  const done = await until('the upload', async () => (await c.get('/api/publications')).find((x: any) => x.id === d.id && x.status === 'published')); expect(done.remote_url).toMatch(/youtu\.be/); expect(s.net.videos).toHaveLength(1); expect(s.net.videos[0].snippet.title).toBe('River Song karaoke');
});

test('a design outlives its deleted background, and retrying starts the failed video again', async () => {
  const png = execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=64x36', '-frames:v', '1', '-f', 'image2pipe', '-c:v', 'png', '-']), [bg] = await c.upload('/api/assets', png, 'sea.png'), old = (await c.project(id)).design; let doc = { ...old.doc, resolution: '720p', fps: 24, background: { ...old.doc.background, kind: 'image', assetId: bg.id } };
  const { version } = await c.put(`/api/projects/${id}/design`, { doc, version: old.version }); await c.call('DELETE', `/api/assets/${bg.id}`); await c.patch(`/api/projects/${id}`, { auto: false }); await c.post(`/api/projects/${id}/render`, { kind: 'full' }); expect((await c.reach(id, 'failed', 60)).status_note).toMatch(/background file for this video is missing/);
  doc = { ...doc, background: { ...doc.background, kind: 'color' } }; await c.put(`/api/projects/${id}/design`, { doc, version }); expect((await c.project(id)).design.doc.background).toMatchObject({ kind: 'color', assetId: null }); await c.post('/api/projects/actions', { ids: [id], action: 'retry' }); expect((await c.project(id)).status).toBe('rendering'); await c.reach(id, 'completed', 120);
}, 200_000);
