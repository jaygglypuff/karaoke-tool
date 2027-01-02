/** The recording may come as a video, such as the file that YouTube Studio gives for the user's own upload. The studio keeps its sound only. */
import { afterAll, beforeAll, expect, test } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { HOST } from './support/agent.ts';
import { hear, match, PHONES, phoneFile, probe } from './support/look.ts';
import { makeSong, writeWav } from './support/synth.ts';
import { Client, RIGHTS, startStudio, type Studio } from './support/studio.ts';

let s: Studio, c: Client, song: string; const at = (n: string) => join(s.dir, n), ff = (...a: string[]) => void execFileSync('ffmpeg', ['-v', 'error', '-y', ...a]), PICTURE = ['-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=12'];
/** The song with a moving picture, in the given wrapping. */
const video = (name: string, ...how: string[]) => { ff(...PICTURE, '-i', song, '-map', '0:v', '-map', '1:a', '-shortest', ...how, at(name)); return readFileSync(at(name)); };
const made = async (title = 'River Song') => (await c.post('/api/projects', { song: { title, artist: 'Test Artist' }, confirmed: true, rights: RIGHTS })).id as string, add = (id: string, b: Buffer, name: string) => c.upload(`/api/projects/${id}/source`, b, name);
const kept = async (id: string) => { const p = await c.project(id), f = at(`kept-${id}${p.source.filename.slice(-4)}`); writeFileSync(f, Buffer.from(await (await c.raw('GET', `/api/assets/${p.source.id}/file`)).arrayBuffer())); return { p, f, info: probe(f) }; };
beforeAll(async () => { s = await startStudio({ PAID_APIS: 'off', MAX_UPLOAD_MB: '30' }); s.startWorker(); c = s.client(); await c.register(); const x = makeSong({ bpm: 120, lead: 'voice', short: true }); song = at('song.wav'); writeWav(song, x.L, x.R); }, 60_000);
afterAll(async () => { await s?.stop(); });

test('the sound of a video becomes the recording: same length, same start, no picture, and no place where it was filmed', async () => {
  const b = video('clip.mp4', '-c:v', 'mpeg4', '-c:a', 'aac', '-b:a', '192k', '-metadata', 'location=+37.3349-122.0090/', '-metadata', 'title=Filmed at home', '-movflags', 'use_metadata_tags'); expect(JSON.stringify(probe(at('clip.mp4')).format.tags)).toContain('37.3349');
  const id = await made(); await add(id, b, 'My clip.MP4'); const { p, f, info } = await kept(id); expect(p.source).toMatchObject({ filename: 'My clip.mp3', mime: 'audio/mpeg' });
  expect(info.streams.map((x: any) => x.codec_type)).toEqual(['audio']); expect(JSON.stringify(info)).not.toMatch(/37\.3349|Filmed at home/); expect(Math.abs(p.source.duration_sec - Number(probe(song).format.duration))).toBeLessThan(0.1);
  const { off, like } = match(hear(song), hear(f), 5); expect(Math.abs(off)).toBeLessThan(0.05); expect(like).toBeGreaterThan(0.97);
  expect((await c.reach(id, 'awaiting_cover')).analyses[p.source.id].report.tempo).toBeCloseTo(120, 0);
});

test('MOV, WebM and MKV work too, and so does a voice memo that is only wrapped like a video', async () => {
  const all: [string, Buffer][] = [['a.mov', video('a.mov', '-c:v', 'mpeg4', '-c:a', 'pcm_s16le')], ['b.webm', video('b.webm', '-c:v', 'libvpx', '-deadline', 'realtime', '-c:a', 'libopus')], ['c.mkv', video('c.mkv', '-c:v', 'mpeg4', '-c:a', 'ac3')]]; ff('-i', song, '-c:a', 'libopus', at('d.webm')); all.push(['d.webm', readFileSync(at('d.webm'))]);
  for (const [name, b] of all) { const id = await made(name); await add(id, b, name); const { p, info } = await kept(id); expect(p.source.filename, name).toBe(name.replace(/\w+$/, 'mp3')); expect(info.streams).toHaveLength(1); expect(Math.abs(p.source.duration_sec - Number(probe(song).format.duration)), name).toBeLessThan(0.15); }
});

test('next to spatial sound that nothing else can read, a phone stores the usual sound, and that becomes the recording', async () => {
  for (const k of PHONES) { const id = await made(k.name); await add(id, phoneFile(k, song, at(k.name)), k.name); const { f, info } = await kept(id); expect(info.streams.map((x: any) => x.codec_name), k.name).toEqual(['mp3']); const { off, like } = match(hear(song), hear(f), 5); expect(Math.abs(off), k.name).toBeLessThan(0.05); expect(like, k.name).toBeGreaterThan(0.97); }
});

test('a video that cannot be used says why', async () => {
  const id = await made(); ff(...PICTURE, '-t', '20', '-c:v', 'mpeg4', at('mute.mp4')); await expect(add(id, readFileSync(at('mute.mp4')), 'mute.mp4')).rejects.toThrow(/no sound/i);
  ff('-f', 'lavfi', '-i', 'color=size=64x64:rate=1', '-f', 'lavfi', '-i', 'anullsrc=r=8000:cl=mono', '-t', '500', '-c:v', 'mpeg4', '-c:a', 'aac', at('long.mp4')); await expect(add(id, readFileSync(at('long.mp4')), 'long.mp4')).rejects.toThrow(/9 minutes long/);
  await expect(add(id, Buffer.from('not a film at all'), 'film.mp4')).rejects.toThrow(/could not be read/); ff('-i', song, '-c:a', 'wmav2', at('x.wma')); await expect(add(id, readFileSync(at('x.wma')), 'x.wma')).rejects.toThrow(/MP3.*MP4/s);
  await expect(add(id, Buffer.alloc(31 * 2 ** 20), 'big.mov')).rejects.toThrow(/up to 30 MB/); expect((await c.project(id)).source).toBeNull();
});

test('a sound file stays exactly as it was, and a cover is still a sound file', async () => {
  const id = await made(); ff('-i', song, '-c:a', 'aac', '-b:a', '128k', at('plain.m4a')); const b = readFileSync(at('plain.m4a')); await add(id, b, 'plain.m4a'); const { p, f } = await kept(id); expect(p.source.filename).toBe('plain.m4a'); expect(readFileSync(f).equals(b)).toBe(true);
  await c.reach(id, 'awaiting_cover'); await expect(c.upload(`/api/projects/${id}/covers/import`, readFileSync(at('clip.mp4')), 'clip.mp4')).rejects.toThrow(/audio file/i);
});

test('videos can be added to a whole list as well', async () => {
  const b = await c.post('/api/batches', { name: 'Videos', rows: [{ title: 'Paper Boats', artist: 'Test Artist', sourceUrl: '', version: '', lyrics: '', arrangement: '', folder: '', basis: 'owner' }], rights: RIGHTS });
  const r = await c.upload(`/api/batches/${b.id}/audio`, readFileSync(at('clip.mp4')), 'Test Artist - Paper Boats.mp4'); expect(r.matched).toBe(true); expect((await c.project(r.projectId)).source.filename).toBe('Test Artist - Paper Boats.mp3');
});

test('a link may lead to a video file as well, and its sound becomes the recording', async () => {
  s.net.files.set('/93.184.216.34/Test%20Artist%20-%20Paper%20Boats.mp4', [readFileSync(at('clip.mp4')), 'video/mp4']); const sourceUrl = `${HOST}/Test%20Artist%20-%20Paper%20Boats.mp4`, r = await c.post('/api/discover/url', { url: sourceUrl }); expect(r).toMatchObject({ directAudio: true, query: { title: 'Paper Boats', artist: 'Test Artist' } }); expect(r.note).toMatch(/video.*sound/);
  const { id } = await c.post('/api/projects', { song: { title: 'Paper Boats', artist: 'Test Artist' }, confirmed: true, rights: RIGHTS, sourceUrl }); expect((await c.reach(id, 'awaiting_cover')).source).toMatchObject({ filename: 'Test Artist - Paper Boats.mp3', mime: 'audio/mpeg' });
  await expect(c.post('/api/discover/url', { url: `${HOST}/page` })).rejects.toThrow(/audio or video file/);
});
