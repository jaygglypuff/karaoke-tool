/** The second way to make a song: its own music goes through ACE Music's Cover, and its own singer goes on top of what comes back. Real processes, very small models. */
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { session, type Way } from './support/band.ts';
import { phrase, type Sung } from './support/singer.ts';
import { Client, RIGHTS, startStudio, until, type Studio } from './support/studio.ts';
import { writeWav } from './support/synth.ts';

const WORDS: Sung[] = [...phrase(6, 'morning light is moving'), ...phrase(10, 'over silver water'), ...phrase(24, 'golden rivers carry home')], TEXT = 'Morning light is moving\nOver silver water\nGolden rivers carry home', A = session(WORDS);
vi.setConfig({ testTimeout: 150_000 }); // several steps each, and every step has a limit of its own
let s: Studio, c: Client, n = 0;
beforeAll(async () => { s = await startStudio({ PAID_APIS: 'off' }); s.startWorker(); c = s.client(); await c.register(); }, 60_000);
afterAll(async () => { await s?.stop(); });

const wav = (x: Float32Array) => { const f = join(s.dir, `w${++n}.wav`); writeWav(f, x, x); return readFileSync(f); };
const mp3 = (x: Float32Array) => { const f = join(s.dir, `m${++n}.mp3`), g = `${f}.wav`; writeWav(g, x, x); execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', g, '-ar', '48000', '-b:a', '192k', f]); return readFileSync(f); }, made = (o: Way = {}) => mp3(A.band({ again: true, ...o })); // as ACE Music hands it out
const pcm = (b: Buffer, rate = 44100) => { const f = join(s.dir, `p${++n}`); writeFileSync(f, b); const o = execFileSync('ffmpeg', ['-v', 'error', '-i', f, '-vn', '-ac', '1', '-ar', String(rate), '-f', 'f32le', '-'], { maxBuffer: 2 ** 28 }); return new Float32Array(o.buffer.slice(o.byteOffset, o.byteOffset + o.length)); };
const file = async (id: string) => Buffer.from(await (await c.raw('GET', `/api/assets/${id}/file`)).arrayBuffer()), named = async (id: string) => (await c.raw('GET', `/api/assets/${id}/file?download`)).headers.get('content-disposition');
/** How loud the letter m of "moving" is, in dB. */
const voiceIn = (x: Float32Array, from = 7.52) => { let a = 0, b = 0; for (let i = Math.round(from * 44100); i < (from + 0.04) * 44100; i++) { a += x[i] * Math.sin((2 * Math.PI * 2200 * i) / 44100); b += x[i] * Math.cos((2 * Math.PI * 2200 * i) / 44100); } return 20 * Math.log10((2 * Math.hypot(a, b)) / (0.04 * 44100) + 1e-9); };
const start = async (title: string, x: Float32Array = A.song, more: any = {}) => { const { id } = await c.post('/api/projects', { song: { title, artist: 'Test Artist' }, confirmed: true, rights: RIGHTS, ...more, settings: { workflow: 'reproduce', ...more.settings } }); await c.upload(`/api/projects/${id}/source`, wav(x), 'mine.wav'); return id as string; };
const song = async (title: string, more = {}) => { const id = await start(title, A.song, more); await c.reach(id, 'awaiting_instrumental'); return id; };
const send = (id: string, files: [string, Buffer][]) => { const f = new FormData(); for (const [name, b] of files) f.append('file', new Blob([new Uint8Array(b)]), name); return c.call('POST', `/api/projects/${id}/instrumentals`, f); };
const version = async (id: string, no: number) => (await c.project(id)).covers.find((x: any) => x.version_no === no), check = (cv: any, id: string) => cv.qc.checks.find((x: any) => x.id === id), count = async (sql: string, ...a: unknown[]) => (await s.db.query(`SELECT count(*)::int n FROM ${sql}`, a)).rows[0].n as number;
const settled = (id: string, no: number, status = 'ready') => until(`version ${no} to be ${status}`, async () => { const v = await version(id, no); return v?.status === status && v; });

describe('a song that is re-produced', () => {
  let id: string;
  test('is split right away, and waits with its own music ready to be taken to ACE Music', async () => {
    id = await song('River Song'); const p = await c.project(id); expect(p).toMatchObject({ status_note: 'Your recording is split. Take its instrumental to ACE Music: the steps are on the Cover tab.', prompts: [], covers: [] }); expect(await named(p.parts.music.id)).toContain('Test Artist - River Song - Original Instrumental.flac'); expect(await named(p.parts.voice.id)).toContain('Test Artist - River Song - Original Vocals.flac');
    const a = pcm(wav(A.song)), m = pcm(await file(p.parts.music.id)), v = pcm(await file(p.parts.voice.id)); expect([m.length, v.length]).toEqual([a.length, a.length]); expect(voiceIn(a)).toBeGreaterThan(-16); expect(voiceIn(m)).toBeLessThan(-40); expect(voiceIn(v)).toBeGreaterThan(-16);
    for (const x of [p.parts.music, p.parts.voice]) expect(p.analyses[x.id].peaks.length).toBeGreaterThan(100); expect((await c.get('/api/notifications')).items.map((x: any) => x.title)).toContain('Instrumental ready for ACE Music · Test Artist - River Song');
  });
  test('gets its own singer on top of the new music, in step and exactly as long as it is', async () => {
    expect(await send(id, [['River Song (Cover).mp3', made({ late: () => 0.3 })]])).toEqual({ versions: [1] }); const p = await c.reach(id, 'awaiting_review'), cv = p.covers[0]; expect(cv).toMatchObject({ id: p.cover_id, status: 'ready', origin: 'reproduced', prompt_id: null, caption: '', error: null }); expect(cv.qc.verdict).toBe('pass'); expect(check(cv, 'timing')).toMatchObject({ status: 'pass', detail: expect.stringContaining('0.3 s late') }); expect(check(cv, 'instrumental').status).toBe('pass');
    const [alone, mixed, both] = await Promise.all([cv.lossless_asset_id, cv.mixed_asset_id, cv.sung_asset_id].map(async (x) => pcm(await file(x)))), len = A.music.length; expect([alone.length, mixed.length]).toEqual([len, len]); expect(voiceIn(alone)).toBeLessThan(-40); const was = voiceIn(pcm(wav(A.song))); for (const x of [mixed, both]) expect(Math.abs(voiceIn(x) - was)).toBeLessThan(0.5);
    expect(await Promise.all([cv.mp3_asset_id, cv.lossless_asset_id, cv.sung_asset_id, cv.mixed_asset_id].map(named))).toEqual(['New Instrumental.mp3', 'New Instrumental.flac', 'New Instrumental with Singer.mp3', 'New Instrumental with Singer.flac'].map((x) => expect.stringContaining(`Test Artist - River Song - ${x}`)));
    for (const a of [cv.mp3_asset_id, cv.sung_asset_id]) expect(p.analyses[a].peaks.length).toBeGreaterThan(100); expect(await count(`assets WHERE project_id=$1 AND kind='import'`, id)).toBe(0); expect(cv.import).toEqual({ name: 'River Song (Cover).mp3', sha: expect.any(String) });
  });
  test('goes on like any other song: the words are timed on its singer, and its video has them', async () => {
    let p = await c.project(id); await c.post(`/api/projects/${id}/covers/${p.cover_id}/approve`); await c.reach(id, 'awaiting_lyrics'); await c.put(`/api/projects/${id}/lyrics`, { body: TEXT, rightsConfirmed: true, version: 0 }); p = await c.reach(id, 'ready_to_render');
    const w = p.sync.lines.flatMap((l: any) => l.words); expect(w).toHaveLength(WORDS.length); w.forEach((x: any, i: number) => expect(Math.abs(x.start - WORDS[i][1]), x.text).toBeLessThan(0.06)); expect(p.sync.unsung).toEqual([]);
    await c.put(`/api/projects/${id}/design`, { doc: { ...p.design.doc, resolution: '720p', fps: 24 }, version: p.design.version }); await c.post(`/api/projects/${id}/render`, { kind: 'full' }); p = await c.reach(id, 'completed', 120); const r = p.renders[0], y = pcm(await file(r.video_asset_id)), intro = y.length / 44100 - A.seconds; expect(Math.max(voiceIn(y, 7.52), voiceIn(y, 7.52 + intro))).toBeGreaterThan(-20);
    expect((await s.db.query('SELECT DISTINCT type FROM jobs WHERE project_id=$1', [id])).rows.map((x) => x.type).filter((x) => ['arrange', 'cover', 'split'].includes(x))).toEqual([]); expect(await count('prompts WHERE project_id=$1', id)).toBe(0);
  });
  test('keeps its files in order when its name is corrected, and hands them all out', async () => {
    const p = await c.project(id), cv = p.covers[0]; await c.patch(`/api/projects/${id}/song`, { title: 'River Songs' }); expect(await Promise.all([cv.mp3_asset_id, cv.mixed_asset_id, p.parts.music.id, p.parts.voice.id].map(named))).toEqual(['New Instrumental.mp3', 'New Instrumental with Singer.flac', 'Original Instrumental.flac', 'Original Vocals.flac'].map((x) => expect.stringContaining(`Test Artist - River Songs - ${x}`)));
    writeFileSync(join(s.dir, 'all.zip'), Buffer.from(await (await c.raw('GET', `/api/projects/${id}/download.zip`)).arrayBuffer())); const list = execFileSync('python3', ['-c', 'import zipfile,sys;z=zipfile.ZipFile(sys.argv[1]);assert z.testzip() is None;print("\\n".join(z.namelist()))', join(s.dir, 'all.zip')]).toString().split('\n').map((x) => x.split('/').slice(3).join('/')), name = 'Test Artist - River Songs';
    for (const x of ['Original Audio/mine.wav', `Generated Instrumental/${name} - New Instrumental.mp3`, `Generated Instrumental/${name} - New Instrumental.flac`, `With the Singer/${name} - New Instrumental with Singer.mp3`, `With the Singer/${name} - New Instrumental with Singer.flac`, `Karaoke Video/${name} - Karaoke 720p.mp4`, 'Lyrics/River Songs.lrc']) expect(list).toContain(x); expect(list.some((x) => x.startsWith('Prompts/'))).toBe(false);
  });
});

describe('what ACE Music gives back', () => {
  test('may be two files of which the first cannot be used: then the song goes on with the second by itself', async () => {
    const id = await song('Two At Once'); expect(await send(id, [['one.mp3', mp3(A.band({ again: true }).map((v, i) => v + A.singer[i]))], ['two.mp3', made()]])).toEqual({ versions: [1, 2] }); const p = await c.reach(id, 'awaiting_review'), [two, one] = p.covers; expect(one).toMatchObject({ status: 'failed', error: expect.stringMatching(/Somebody sings in this file/) }); expect(two).toMatchObject({ id: p.cover_id, status: 'ready' });
    expect(await count(`assets WHERE project_id=$1 AND kind='import'`, id)).toBe(0); expect(one.import.assetId).toBeUndefined();
  });
  let two: string;
  test('may be two files of which the second does better: then that one is heard first', async () => {
    two = await song('Better Second'); await send(two, [['one.mp3', mp3(A.band({ again: true }).slice(0, Math.round((A.seconds - 2.2) * 44100)))], ['two.mp3', made()]]); await settled(two, 2); const p = await c.project(two), [second, first] = p.covers; expect([first.qc.verdict, second.qc.verdict]).toEqual(['warn', 'pass']); expect(check(first, 'timing')).toMatchObject({ status: 'warn', detail: expect.stringMatching(/about 2 s .*no new music/) });
    expect(p).toMatchObject({ status: 'awaiting_review', cover_id: second.id }); await until('the user is told', async () => (await c.get('/api/notifications')).items.some((x: any) => x.title === 'Version 2 is ready · Test Artist - Better Second'), 10);
  });
  test('never takes the place of a version that was approved, however good it is. The same file again is the version it made before', async () => {
    const first = await version(two, 1); await c.post(`/api/projects/${two}/covers/${first.id}/approve`); const again = made({ late: () => 0.1 }); expect(await send(two, [['three.mp3', again]])).toEqual({ versions: [3] }); await settled(two, 3); expect((await c.project(two)).cover_id).toBe(first.id);
    await expect(send(two, [['copy of three.mp3', again]])).rejects.toThrow('This file is version 3 already.'); expect((await c.project(two)).covers).toHaveLength(3); expect(await count(`assets WHERE project_id=$1 AND kind='import'`, two)).toBe(0);
  });
  test('may be of no use: then the song says why, and waits for another file', async () => {
    const id = await song('Wrong File'); await send(id, [['mine.wav', wav(A.music)]]); await settled(id, 1, 'failed'); let p = await c.reach(id, 'awaiting_instrumental'); expect(p.status_note).toMatch(/your own recording again/); expect((await c.get('/api/notifications')).items[0]).toMatchObject({ title: 'The new music could not be used · Test Artist - Wrong File', body: p.status_note }); await send(id, [['new.mp3', made()]]); p = await c.reach(id, 'awaiting_review'); expect(p.covers.find((x: any) => x.id === p.cover_id).version_no).toBe(2);
  });
});

describe('the recording', () => {
  test('may be replaced while it is being split: only the new one counts, and nothing of the old one stays', async () => {
    const id = await start('Replaced Early'), first = (await c.project(id)).source_asset_id, B = session(WORDS, { seed: 5, seconds: 38 }); await until('it is being split', async () => (await c.project(id)).jobs.some((j: any) => j.type === 'separate' && j.status === 'running')); await c.upload(`/api/projects/${id}/source`, wav(B.song), 'better.wav');
    const p = await until('the new one is split', async () => { const x = await c.project(id); return x.status === 'awaiting_instrumental' && x.source_asset_id !== first && x; }); expect(pcm(await file(p.parts.music.id)).length).toBe(B.music.length); expect(await count(`assets WHERE project_id=$1 AND kind IN ('original_music','original_voice')`, id)).toBe(2); expect(await count('parts WHERE project_id=$1', id)).toBe(1);
  });
  test('may be replaced while new music is being laid on it: that version is given up, and nothing of it stays', async () => {
    const id = await song('Replaced Late'), old = (await c.project(id)).parts; await send(id, [['one.mp3', made()]]); await until('it is being laid', async () => (await c.project(id)).jobs.some((j: any) => j.type === 'fit' && j.status === 'running')); await c.upload(`/api/projects/${id}/source`, wav(A.song.slice(0, 39 * 44100)), 'shorter.wav');
    expect((await settled(id, 1, 'failed')).error).toMatch(/recording was replaced/i); const p = await c.reach(id, 'awaiting_instrumental'); expect(p.parts.music.id).not.toBe(old.music.id); expect(p.cover_id).toBeNull(); expect(p.status_note).toBe('Your recording is split. Take its instrumental to ACE Music: the steps are on the Cover tab.'); expect(await count(`assets WHERE project_id=$1 AND kind IN ('instrumental','sung','voice','mixed')`, id)).toBe(0); expect(await count('assets WHERE id=$1', old.music.id)).toBe(0);
  });
  test('needs a singer. Without one the song says so, and can still be made the other way', async () => {
    const id = await start('Nobody Sings', A.music); const p = await c.reach(id, 'failed'); expect(p.status_note).toMatch(/No singer is heard/); await c.patch(`/api/projects/${id}`, { settings: { workflow: 'arrange' } }); expect((await c.reach(id, 'awaiting_cover')).prompts).toHaveLength(1);
  });
});
