/** The second way to make a song: ACE Music plays it again as an instrumental, and its own singer goes on top of what comes back. Real processes, very small models. */
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { session, type Way } from './support/band.ts';
import { phrase, type Sung } from './support/singer.ts';
import { Client, RIGHTS, startStudio, until, type Studio } from './support/studio.ts';
import { writeWav } from './support/synth.ts';

const WORDS: Sung[] = [...phrase(6, 'morning light is moving'), ...phrase(10, 'over silver water'), ...phrase(24, 'golden rivers carry home')], TEXT = 'Morning light is moving\nOver silver water\nGolden rivers carry home', NOTE = 'Take your song to ACE Music: the steps are on the Cover tab.', A = session(WORDS);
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
/** The loudest moment of that tone in a whole file: somebody sings in it, or nobody does. */
const singer = (x: Float32Array) => { let m = -200; for (let t = 0; t < x.length / 44100 - 0.05; t += 0.02) m = Math.max(m, voiceIn(x, t)); return m; };
const start = async (title: string, x: Float32Array = A.song, more: any = {}) => { const { id } = await c.post('/api/projects', { song: { title, artist: 'Test Artist' }, confirmed: true, rights: RIGHTS, ...more, settings: { workflow: 'reproduce', ...more.settings } }); await c.upload(`/api/projects/${id}/source`, wav(x), 'mine.wav'); return id as string; };
const song = async (title: string, more = {}) => { const id = await start(title, A.song, more); await c.reach(id, 'awaiting_instrumental'); return id; }, split = (id: string) => until('it is split', async () => { const p = await c.project(id); return p.parts && p; }), splitting = (id: string) => until('it is being split', async () => (await c.project(id)).jobs.some((j: any) => j.type === 'separate' && j.status === 'running'));
const send = (id: string, files: [string, Buffer][]) => { const f = new FormData(); for (const [name, b] of files) f.append('file', new Blob([new Uint8Array(b)]), name); return c.call('POST', `/api/projects/${id}/instrumentals`, f); };
const version = async (id: string, no: number) => (await c.project(id)).covers.find((x: any) => x.version_no === no), check = (cv: any, id: string) => cv.qc.checks.find((x: any) => x.id === id), count = async (sql: string, ...a: unknown[]) => (await s.db.query(`SELECT count(*)::int n FROM ${sql}`, a)).rows[0].n as number;
/** New music whose turn does not come until somebody lets it go on: the one that is waited for, or the others. */
const hold = async (others: boolean, act: () => Promise<unknown>) => { await s.db.query(`CREATE FUNCTION hold() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.type='fit' AND ${others ? '' : 'NOT'} NEW.payload ? 'spare' THEN NEW.run_at='infinity'; END IF; RETURN NEW; END $$; CREATE TRIGGER hold BEFORE INSERT ON jobs FOR EACH ROW EXECUTE FUNCTION hold()`); try { await act(); } finally { await s.db.query('DROP TRIGGER hold ON jobs; DROP FUNCTION hold()'); } }, letGo = (id: string) => s.db.query(`UPDATE jobs SET run_at=now() WHERE project_id=$1 AND type='fit' AND status='queued'`, [id]);
/** What the user has been told about a song since it was ready for ACE Music, the newest first. */
const told = async (title: string) => { const all: string[] = (await c.get('/api/notifications')).items.filter((x: any) => x.title.endsWith(` · Test Artist - ${title}`)).map((x: any) => x.title.split(' · ')[0]); return all.slice(0, all.indexOf('Ready for ACE Music')); };
const settled = (id: string, no: number, status = 'ready') => until(`version ${no} to be ${status}`, async () => { const v = await version(id, no); return v?.status === status && v; });

describe('a song that is re-produced', () => {
  let id: string;
  test('waits for the new music as soon as it is measured, and hands out the whole song as an MP3. Its singer is taken out beside that', async () => {
    id = await song('River Song'); expect(await c.project(id)).toMatchObject({ status_note: NOTE, prompts: [], covers: [] }); const r = await c.raw('GET', `/api/projects/${id}/song.mp3`), b = Buffer.from(await r.arrayBuffer()), x = pcm(b);
    expect(r.headers.get('content-type')).toBe('audio/mpeg'); expect(r.headers.get('content-disposition')).toContain('"Test Artist - River Song.mp3"'); expect(Math.abs(x.length / 44100 - A.seconds)).toBeLessThan(0.05); expect(voiceIn(x)).toBeGreaterThan(-16); const rate = (b.length * 8) / A.seconds; expect(rate).toBeGreaterThan(250_000); expect(rate).toBeLessThan(330_000);
    const p = await split(id), a = pcm(wav(A.song)), m = pcm(await file(p.parts.music.id)), v = pcm(await file(p.parts.voice.id)); expect(p.status).toBe('awaiting_instrumental'); expect(await named(p.parts.music.id)).toContain('Test Artist - River Song - Original Instrumental.flac'); expect(await named(p.parts.voice.id)).toContain('Test Artist - River Song - Original Vocals.flac');
    expect([m.length, v.length]).toEqual([a.length, a.length]); expect(voiceIn(a)).toBeGreaterThan(-16); expect(voiceIn(m)).toBeLessThan(-40); expect(voiceIn(v)).toBeGreaterThan(-16); for (const x of [p.parts.music, p.parts.voice]) expect(p.analyses[x.id].peaks.length).toBeGreaterThan(100); expect((await c.get('/api/notifications')).items.map((x: any) => x.title)).toContain('Ready for ACE Music · Test Artist - River Song');
  });
  test('gets its own singer on top of the new music, which stays the file that came', async () => {
    const came = made({ late: () => 0.3 }); expect(await send(id, [['River Song (Cover).mp3', came]])).toEqual({ versions: [1] }); const p = await c.reach(id, 'awaiting_review'), cv = p.covers[0]; expect(cv).toMatchObject({ id: p.cover_id, status: 'ready', origin: 'reproduced', prompt_id: null, caption: '', error: null, lossless_asset_id: null }); expect(cv.qc.verdict).toBe('pass'); for (const x of ['parts', 'tempo', 'instrumental']) expect(check(cv, x), x).toMatchObject({ status: 'pass' }); expect(check(cv, 'harmony').status).toBe('unknown'); // this singer has one tone for each letter, and no tune
    expect((await file(cv.mp3_asset_id)).equals(came)).toBe(true); const [alone, mixed, both] = await Promise.all([cv.mp3_asset_id, cv.mixed_asset_id, cv.sung_asset_id].map(async (x) => pcm(await file(x)))); expect(mixed.length).toBe(alone.length); expect(voiceIn(alone, 7.82)).toBeLessThan(-40); const was = voiceIn(pcm(wav(A.song))); for (const x of [mixed, both]) expect(Math.abs(voiceIn(x, 7.82) - was)).toBeLessThan(1.5); // as loud beside this music as beside the old one, which was a little louder or quieter
    expect(await Promise.all([cv.mp3_asset_id, cv.sung_asset_id, cv.mixed_asset_id].map(named))).toEqual(['New Instrumental.mp3', 'New Instrumental with Singer.mp3', 'New Instrumental with Singer.flac'].map((x) => expect.stringContaining(`Test Artist - River Song - ${x}`)));
    for (const a of [cv.mp3_asset_id, cv.sung_asset_id]) expect(p.analyses[a].peaks.length).toBeGreaterThan(100); expect(await count(`assets WHERE project_id=$1 AND kind='import'`, id)).toBe(0); expect(cv.import).toEqual({ name: 'River Song (Cover).mp3', sha: expect.any(String) });
  });
  test('goes on like any other song: the words are timed on its singer, and its video has them', async () => {
    let p = await c.project(id); await c.post(`/api/projects/${id}/covers/${p.cover_id}/approve`); p = await c.reach(id, 'awaiting_lyrics'); await c.put(`/api/projects/${id}/lyrics`, { body: TEXT, rightsConfirmed: true, version: p.lyrics.version }); p = await c.reach(id, 'ready_to_render'); // somebody corrects what the studio wrote down
    const w = p.sync.lines.flatMap((l: any) => l.words); expect(w).toHaveLength(WORDS.length); w.forEach((x: any, i: number) => expect(Math.abs(x.start - WORDS[i][1] - 0.3), x.text).toBeLessThan(0.06)); expect(p.sync.unsung).toEqual([]);
    await c.put(`/api/projects/${id}/design`, { doc: { ...p.design.doc, resolution: '720p', fps: 24 }, version: p.design.version }); await c.post(`/api/projects/${id}/render`, { kind: 'full' }); p = await c.reach(id, 'completed', 120); const r = p.renders[0], y = pcm(await file(r.video_asset_id)), intro = y.length / 44100 - p.covers[0].duration_sec; expect(Math.max(voiceIn(y, 7.82), voiceIn(y, 7.82 + intro))).toBeGreaterThan(-20); expect(r.spec.sound).toBe('singer');
    expect((await s.db.query('SELECT DISTINCT type FROM jobs WHERE project_id=$1', [id])).rows.map((x) => x.type).filter((x) => ['arrange', 'cover', 'split'].includes(x))).toEqual([]); expect(await count('prompts WHERE project_id=$1', id)).toBe(0);
  });
  test('plays in its video what the user chooses: its singer on the new music, or the music alone', async () => {
    const short = async () => { await c.post(`/api/projects/${id}/render`, { kind: 'preview' }); return until('the short test', async () => { const r = (await c.project(id)).renders[0]; return r.kind === 'preview' && r.status === 'done' && r; }); }, heard = async () => { const r = await short(); return [r.spec.sound, singer(pcm(await file(r.video_asset_id))) > -25]; };
    expect(await heard()).toEqual(['singer', true]); await c.patch(`/api/projects/${id}`, { settings: { videoSound: 'music' } }); expect(await heard()).toEqual(['music', false]); await expect(c.patch(`/api/projects/${id}`, { settings: { videoSound: 'both' } })).rejects.toThrow(/400/); expect((await c.project(id)).settings).toMatchObject({ workflow: 'reproduce', videoSound: 'music' });
  });
  test('keeps its files in order when its name is corrected, and hands them all out', async () => {
    const p = await c.project(id), cv = p.covers[0]; await c.patch(`/api/projects/${id}/song`, { title: 'River Songs' }); expect(await Promise.all([cv.mp3_asset_id, cv.mixed_asset_id, p.parts.music.id, p.parts.voice.id].map(named))).toEqual(['New Instrumental.mp3', 'New Instrumental with Singer.flac', 'Original Instrumental.flac', 'Original Vocals.flac'].map((x) => expect.stringContaining(`Test Artist - River Songs - ${x}`)));
    writeFileSync(join(s.dir, 'all.zip'), Buffer.from(await (await c.raw('GET', `/api/projects/${id}/download.zip`)).arrayBuffer())); const list = execFileSync('python3', ['-c', 'import zipfile,sys;z=zipfile.ZipFile(sys.argv[1]);assert z.testzip() is None;print("\\n".join(z.namelist()))', join(s.dir, 'all.zip')]).toString().split('\n').map((x) => x.split('/').slice(3).join('/')), name = 'Test Artist - River Songs';
    for (const x of ['Original Audio/mine.wav', `Generated Instrumental/${name} - New Instrumental.mp3`, `With the Singer/${name} - New Instrumental with Singer.mp3`, `With the Singer/${name} - New Instrumental with Singer.flac`, `Karaoke Video/${name} - Karaoke with Singer 720p.mp4`, 'Lyrics/River Songs.lrc']) expect(list).toContain(x); expect(list.some((x) => x.startsWith('Prompts/'))).toBe(false);
  });
});

describe('what ACE Music gives back', () => {
  test('may be two files of which the first cannot be used: then the song goes on with the second by itself', async () => {
    const id = await song('Two At Once'), B = session([...phrase(5, 'somebody else sings another song'), ...phrase(20, 'with other words in it')]); expect(await send(id, [['one.mp3', mp3(A.band({ again: true }).map((v, i) => v + (B.singer[i] ?? 0)))], ['two.mp3', made()]])).toEqual({ versions: [1, 2] }); const p = await c.reach(id, 'awaiting_review'), [two, one] = p.covers; expect(one).toMatchObject({ status: 'failed', error: expect.stringMatching(/Somebody sings in this file/) }); expect(two).toMatchObject({ id: p.cover_id, status: 'ready' });
    expect(await count(`assets WHERE project_id=$1 AND kind='import'`, id)).toBe(0); expect(one.import.assetId).toBeUndefined();
  });
  let two: string;
  test('may be two files of which the second comes closer to the recording: then that one is used', async () => {
    two = await song('Better Second'); await split(two); await hold(true, () => send(two, [['one.mp3', mp3(A.band({ again: true }, [[0, 15], [20, 45]]))], ['two.mp3', made()]])); await settled(two, 1); await until('nobody is called yet', async () => { const p = await c.project(two); return p.status === 'generating' && /^One version is ready/.test(p.status_note); }, 10);
    await letGo(two); const p = await c.reach(two, 'awaiting_review'), [second, first] = p.covers; expect([first.qc.verdict, second.qc.verdict]).toEqual(['warn', 'pass']); expect(check(first, 'parts')).toMatchObject({ status: 'warn', detail: expect.stringMatching(/^Not in it: 0:1[45] to 0:[12]\d of your recording/) });
    expect(p.cover_id).toBe(second.id); expect(await told('Better Second')).toEqual(['Instrumental ready: please listen']);
  });
  test('may be worked on at the same time: the one that comes closer is used, also if it is ready first. In the mode that runs on its own, that is the one that is approved', async () => {
    const id = await song('Together', { auto: true, settings: { wantsVideo: false } }); await split(id); await hold(false, () => send(id, [['far.mp3', mp3(A.band({ again: true }, [[0, 15], [20, 41]]))], ['near.mp3', made({ late: () => 0.2 })]])); await settled(id, 2); expect(await c.project(id)).toMatchObject({ status: 'generating', cover_id: (await version(id, 1)).id });
    await letGo(id); const p = await c.reach(id, 'completed'), [near, far] = p.covers; expect(p.cover_id).toBe(near.id); expect([!!near.approved_at, !!far.approved_at]).toEqual([true, false]); expect(await told('Together')).toEqual(['Finished']);
  });
  test('may be one more file that cannot be used: then the song goes back to the version that comes closest, not to the first one', async () => {
    const before = (await c.project(two)).cover_id; expect(await send(two, [['three.mp3', mp3(A.song)]])).toEqual({ versions: [3] }); expect((await c.project(two)).cover_id).toBe((await version(two, 3)).id); await settled(two, 3, 'failed'); const p = await c.reach(two, 'awaiting_review'); expect(before).toBe((await version(two, 2)).id); expect(p.cover_id).toBe(before);
  });
  test('never takes the place of a version that was approved, however good it is. The same file again is the version it made before', async () => {
    const first = await version(two, 1); await c.post(`/api/projects/${two}/covers/${first.id}/approve`); const again = made({ late: () => 0.1 }); expect(await send(two, [['four.mp3', again]])).toEqual({ versions: [4] }); await settled(two, 4); expect((await c.project(two)).cover_id).toBe(first.id); await until('the user is told', async () => (await told('Better Second')).includes('Version 4 is ready'), 10);
    await expect(send(two, [['copy of four.mp3', again]])).rejects.toThrow('This file is version 4 already.'); expect((await c.project(two)).covers).toHaveLength(4); expect(await count(`assets WHERE project_id=$1 AND kind='import'`, two)).toBe(0);
  });
  test('may be of no use: then the song says why, and waits for another file', async () => {
    const id = await song('Wrong File'); await expect(send(id, [['mine.wav', wav(A.song)]])).rejects.toThrow('mine.wav is your own recording. Add the MP3 that ACE Music made from it.'); expect((await c.project(id)).covers).toEqual([]);
    await send(id, [['Wrong File.mp3', Buffer.from(await (await c.raw('GET', `/api/projects/${id}/song.mp3`)).arrayBuffer())]]); await settled(id, 1, 'failed'); let p = await c.reach(id, 'awaiting_instrumental'); expect(p.status_note).toMatch(/your own recording again/); await until('the user is told', async () => (await c.get('/api/notifications')).items.some((x: any) => x.title === 'The new music could not be used · Test Artist - Wrong File' && x.body === p.status_note), 10);
    await send(id, [['new.mp3', made()]]); p = await c.reach(id, 'awaiting_review'); expect(p.covers.find((x: any) => x.id === p.cover_id).version_no).toBe(2);
  });
});

describe('the recording', () => {
  test('may still be losing its singer when the new music comes: the files are taken, and wait for that. An MP3 is handed out as it came', async () => {
    const mine = mp3(A.song), one = mp3(A.band({ again: true }, [[0, 15], [20, 45]])), two = made(), { id } = await c.post('/api/projects', { song: { title: 'Early Files', artist: 'Test Artist' }, confirmed: true, rights: RIGHTS, settings: { workflow: 'reproduce' } }); await c.upload(`/api/projects/${id}/source`, mine, 'mine.mp3'); await splitting(id);
    expect(await send(id, [['one.mp3', one], ['two.mp3', two]])).toEqual({ versions: [1, 2] }); expect(await count(`covers v WHERE v.project_id=$1 AND NOT EXISTS (SELECT 1 FROM parts x WHERE x.project_id=v.project_id AND x.created_at<v.created_at)`, id)).toBe(2); expect((await c.project(id)).status).toBe('generating'); await settled(id, 1); const best = await settled(id, 2); expect(await c.reach(id, 'awaiting_review')).toMatchObject({ cover_id: best.id });
    expect(Buffer.from(await (await c.raw('GET', `/api/projects/${id}/song.mp3`)).arrayBuffer()).equals(mine)).toBe(true); expect(await count(`jobs WHERE project_id=$1 AND type IN ('separate','fit')`, id)).toBe(3);
  });
  test('may be replaced while it is being split: only the new one counts, and nothing of the old one stays', async () => {
    const id = await start('Replaced Early'), first = (await c.project(id)).source_asset_id, B = session(WORDS, { seed: 5, seconds: 38 }); await splitting(id); await c.upload(`/api/projects/${id}/source`, wav(B.song), 'better.wav');
    const p = await split(id); expect(p).toMatchObject({ status: 'awaiting_instrumental' }); expect(p.source_asset_id).not.toBe(first); expect(pcm(await file(p.parts.music.id)).length).toBe(B.music.length); expect(await count(`assets WHERE project_id=$1 AND kind IN ('original_music','original_voice')`, id)).toBe(2); expect(await count('parts WHERE project_id=$1', id)).toBe(1);
  });
  test('may be replaced while new music is being laid on it: that version is given up, and nothing of it stays', async () => {
    const id = await song('Replaced Late'), old = (await split(id)).parts; await send(id, [['one.mp3', made()]]); await until('it is being laid', async () => (await c.project(id)).jobs.some((j: any) => j.type === 'fit' && j.status === 'running')); await c.upload(`/api/projects/${id}/source`, wav(A.song.slice(0, 39 * 44100)), 'shorter.wav');
    expect((await settled(id, 1, 'failed')).error).toMatch(/recording was replaced/i); await c.reach(id, 'awaiting_instrumental'); const p = await split(id); expect(p.parts.music.id).not.toBe(old.music.id); expect(p.cover_id).toBeNull(); expect(p.status_note).toBe(NOTE); expect(await count(`assets WHERE project_id=$1 AND kind IN ('instrumental','sung','voice','mixed')`, id)).toBe(0); expect(await count('assets WHERE id=$1', old.music.id)).toBe(0);
  });
  test('needs a singer. Without one the song says so, it can be tried again, and it can still be made the other way', async () => {
    const id = await start('Nobody Sings', A.music), tried = () => count(`jobs WHERE project_id=$1 AND type='separate'`, id); let p = await c.reach(id, 'failed'); expect(p.status_note).toMatch(/No singer is heard/); expect(await tried()).toBe(1); await c.post('/api/projects/actions', { ids: [id], action: 'retry' }); await until('it has been tried again', async () => (await tried()) === 2 && (await c.project(id)).status === 'failed'); p = await c.project(id); expect(p.status_note).toMatch(/No singer is heard/); await c.patch(`/api/projects/${id}`, { settings: { workflow: 'arrange' } }); expect((await c.reach(id, 'awaiting_cover')).prompts).toHaveLength(1);
  });
});
