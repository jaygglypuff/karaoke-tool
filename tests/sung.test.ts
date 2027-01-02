/** The way of a sung cover: the singer is taken out, the words are timed on them, and ACE Music's own split can take over. Real processes, very small models. */
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { buffer } from 'node:stream/consumers';
import { join } from 'node:path';
import yazl from 'yazl';
import { readId3 } from '../src/shared/id3.ts';
import { measure } from '../src/shared/measure.ts';
import { phrase, type Sung } from './support/singer.ts';
import { Client, RIGHTS, startStudio, until, type Studio } from './support/studio.ts';
import { makeSong, writeWav } from './support/synth.ts';
import { tagged } from './support/tags.ts';
import { sungSong, withSolo, writeSung } from './support/tiny-models.ts';

const HOST = 'https://93.184.216.34', SECONDS = 40, WORDS: Sung[] = [...phrase(6, 'morning light is moving'), ...phrase(10, 'over silver water'), ...phrase(24, 'golden rivers carry home')];
const TEXT = '[Verse 1]\nMorning light is moving\nOver silver water\n\n[Interlude]\n\n[Chorus]\nGolden rivers carry home', HEARD = `[Verse 1: female]\nMorning light is moving\n[softly]\nOver silver water\n\n[Interlude]\n\n[Chorus]\nGolden rivers carry home`;
let s: Studio, c: Client, source: Buffer, sung: Buffer, mp3: Buffer, band: Buffer, singer: Buffer, other: Buffer, n = 0;
const make = (name: string, write: (f: string) => void) => { const f = join(s.dir, name); write(f); return readFileSync(f); }, ff = (input: Buffer, args: string[], ext = 'wav') => { const a = join(s.dir, `f${++n}.wav`), b = join(s.dir, `f${++n}.${ext}`); writeFileSync(a, input); execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', a, ...args, b]); return readFileSync(b); };
beforeAll(async () => {
  s = await startStudio({ PAID_APIS: 'off' }); s.startWorker(); c = s.client(); await c.register();
  const song = makeSong({ bpm: 120, lead: 'voice', short: true }); source = make('source.wav', (f) => writeWav(f, song.L, song.R));
  sung = make('sung.wav', (f) => writeSung(f, SECONDS, WORDS)); band = make('band.wav', (f) => writeSung(f, SECONDS, [])); singer = make('singer.wav', (f) => writeSung(f, SECONDS, WORDS, { music: 0 })); mp3 = tagged(ff(sung, ['-map_metadata', '-1', '-id3v2_version', '0', '-b:a', '320k'], 'mp3'), { title: 'River Song', comment: 'Made with ACE Music; id=so_0123abcd', lyrics: HEARD });
  const o = sungSong(SECONDS, WORDS.map(([w, a, b]) => [w, a + 0.7, b + 0.7])), late = new Float32Array(o.L.length); for (let i = 0; i < late.length; i++) late[i] = o.L[Math.max(0, i - Math.round(0.7 * 44100 * (1 + 0.1 * Math.sin(i / 200_000))))]; other = make('other.wav', (f) => writeWav(f, late, late)); // the same piece, played again
}, 60_000);
afterAll(async () => { await s?.stop(); });

const host = (path: string, b: Buffer, mime = 'audio/wav', wait = 0) => { s.net.files.set(`/93.184.216.34${path}`, [b, mime, wait]); return `${HOST}${path}?sig=${++n}`; };
const pcm = (b: Buffer, rate = 44100) => { const f = join(s.dir, `p${++n}`); writeFileSync(f, b); const o = execFileSync('ffmpeg', ['-v', 'error', '-i', f, '-ac', '1', '-ar', String(rate), '-f', 'f32le', '-'], { maxBuffer: 2 ** 28 }); return new Float32Array(o.buffer.slice(o.byteOffset, o.byteOffset + o.length)); };
const file = async (id: string) => Buffer.from(await (await c.raw('GET', `/api/assets/${id}/file`)).arrayBuffer());
/** How loud one tone is, in dB. */
const tone = (x: Float32Array, hz: number, from: number, to: number) => { let a = 0, b = 0; for (let i = Math.round(from * 44100); i < to * 44100; i++) { a += x[i] * Math.sin((2 * Math.PI * hz * i) / 44100); b += x[i] * Math.cos((2 * Math.PI * hz * i) / 44100); } return 20 * Math.log10((2 * Math.hypot(a, b)) / ((to - from) * 44100) + 1e-9); };
/** How much louder one of two takes of the same sound is, as a factor. */
const over = (x: Float32Array, y: Float32Array) => { let a = 0, b = 0; for (let i = 0; i < Math.min(x.length, y.length); i++) { a += x[i] * y[i]; b += y[i] ** 2; } return a / b; }, loud = (x: Float32Array) => measure([x], 44100).integrated;
const M = 1000 + 100 * 12, voiceIn = (x: Float32Array) => tone(x, M, 7.52, 7.56); // the letter m of "moving"
const song = async (title: string, more = {}) => { const { id } = await c.post('/api/projects', { song: { title, artist: 'Test Artist' }, confirmed: true, rights: RIGHTS, ...more }); await c.upload(`/api/projects/${id}/source`, source, 'mine.wav'); await c.reach(id, 'awaiting_cover'); return id as string; };
const send = (path: string, files: [string, Buffer][], fields: Record<string, string> = {}) => { const f = new FormData(); for (const [k, v] of Object.entries(fields)) f.append(k, v); for (const [name, b] of files) f.append('file', new Blob([new Uint8Array(b)]), name); return c.call('POST', path, f); };
const check = (cv: any, id: string) => cv.qc.checks.find((x: any) => x.id === id), version = async (id: string, no: number) => (await c.project(id)).covers.find((x: any) => x.version_no === no);
const ready = (id: string, no: number, split_by?: string) => until(`version ${no}`, async () => { const v = await version(id, no); if (v?.status === 'failed') throw new Error(v.error); return v?.status === 'ready' && (!split_by || v.split_by === split_by) && v; });
const words = (lines: any[]) => lines.filter((l) => !l.cue).flatMap((l) => l.words), onTheVoice = (lines: any[], by = 0) => { const w = words(lines); expect(w).toHaveLength(WORDS.length); w.forEach((x: any, i: number) => expect(Math.abs(x.start - WORDS[i][1] - by), x.text).toBeLessThan(0.06)); };

describe('a sung cover', () => {
  let id: string;
  test('becomes an instrumental of exactly the same length, and brings its words along', async () => {
    id = await song('River Song'); const url = host('/one.wav', sung, 'audio/wav', 4000), { versions } = await c.post(`/api/projects/${id}/covers/import`, { urls: [url, host('/two.wav', sung)], lyricsUrl: host('/one.mp3', mp3, 'audio/mpeg'), uploadId: 'so_77aa' }); expect(versions).toEqual([1, 2]);
    await until('the recording to be fetched', async () => ['splitting', 'ready'].includes((await version(id, 1)).status)); s.net.files.delete('/93.184.216.34/one.wav'); // from here on the link is not needed any more
    const p = await c.reach(id, 'awaiting_review'), cv = p.covers.find((x: any) => x.version_no === 1); expect(cv).toMatchObject({ id: p.cover_id, status: 'ready', split_by: 'studio' });
    const a = pcm(sung), m = pcm(await file(cv.lossless_asset_id)); expect(m.length).toBe(a.length); expect(voiceIn(a)).toBeGreaterThan(-16); expect(voiceIn(m)).toBeLessThan(-40); expect(cv.duration_sec).toBeCloseTo(SECONDS, 1);
    const up = tone(m, 131, 0.2, 1.8) - tone(a, 131, 0.2, 1.8); expect(up).toBeGreaterThan(1); expect(Math.abs(loud(m) - loud(a))).toBeLessThan(1); expect(Math.abs(Number(check(cv, 'loudness').detail.match(/Raised by ([\d.]+) dB/)?.[1]) - up)).toBeLessThan(0.3); expect(check(cv, 'peak').status).toBe('pass'); // without the voice it would be softer
    expect(voiceIn(pcm(await file(cv.sung_asset_id)))).toBeGreaterThan(-16); expect(check(cv, 'instrumental').status).toBe('pass'); expect(p.lyrics).toMatchObject({ body: TEXT, source: 'sung', reviewed: false }); expect(cv.words).toBe(TEXT); expect(p.source.meta.aceId).toBe('so_77aa');
    const name = (await c.raw('GET', `/api/assets/${cv.sung_asset_id}/file?download`)).headers.get('content-disposition'); expect(name).toContain('Test Artist - River Song - Sung Cover.mp3'); expect(readId3(await file((await version(id, 1)).sung_asset_id))).toEqual({}); // ACE Music writes the account's name into its files
    for (const a of [cv.sung_asset_id, cv.mp3_asset_id]) expect(Math.max(...p.analyses[a].peaks)).toBeGreaterThan(0.1); expect(p.analyses[p.covers[0].sung_asset_id].peaks.length).toBeGreaterThan(100); // both can be seen, and the second one can be listened to while its singer is being taken out
  });
  test('its words are timed on the voice, and one click says that they are right', async () => {
    const p = await c.project(id); await c.post(`/api/projects/${id}/covers/${p.cover_id}/approve`); const w = await c.reach(id, 'awaiting_lyrics'); onTheVoice(w.sync.lines); expect(w.sync.lines.filter((l: any) => l.cue).map((l: any) => l.text)).toEqual(['Interlude']); expect(w.sync.unsung).toEqual([]);
    await c.put(`/api/projects/${id}/lyrics`, { body: w.lyrics.body, source: 'sung', rightsConfirmed: true, version: w.lyrics.version }); const done = await c.reach(id, 'ready_to_render'); expect(done.sync.version).toBe(w.sync.version); expect(done.lyrics.reviewed).toBe(true);
    await ready(id, 2); expect((await s.db.query(`SELECT count(*)::int n FROM assets WHERE project_id=$1 AND kind='import'`, [id])).rows[0].n).toBe(0);
    const [one, two] = (await s.db.query(`SELECT a.created_at FROM covers c JOIN assets a ON a.id=c.mp3_asset_id WHERE c.project_id=$1 ORDER BY c.version_no`, [id])).rows; expect(+one.created_at).toBeLessThan(+two.created_at); // the version in use comes first, although the other was fetched sooner: it can be listened to while the other is still being worked on
  });
  test("ACE Music's own two files take the place of what the studio made", async () => {
    const before = await version(id, 1), quiet = ff(band, ['-af', 'volume=0.8']); await s.db.query(`INSERT INTO renders (project_id,cover_id,spec,status) VALUES ($1,$2,'{}','done')`, [id, before.id]);
    await send(`/api/projects/${id}/covers/import`, [['River Song (Vocal).wav', singer], ['River Song (Instrumental).wav', quiet]], { cover: before.id }); const cv = await ready(id, 1, 'stems'), a = pcm(quiet), m = pcm(await file(cv.lossless_asset_id));
    expect(m.length).toBe(a.length); const up = over(m, a); expect(20 * Math.log10(up)).toBeGreaterThan(1); for (const i of [44100, 400_000, 900_000]) expect(m[i] / up).toBeCloseTo(a[i], 2); expect(Math.abs(loud(m) - loud(pcm(sung)))).toBeLessThan(1); expect(cv.approved_at).toBeTruthy(); expect(check(cv, 'instrumental').status).toBe('pass'); expect((await c.project(id)).covers).toHaveLength(2);
    const p = await c.reach(id, 'ready_to_render'); onTheVoice(p.sync.lines); expect(p.renders[0].status).toBe('superseded'); expect((await s.db.query(`SELECT count(*)::int n FROM assets WHERE id=ANY($1)`, [[before.mp3_asset_id, before.lossless_asset_id, before.voice_asset_id]])).rows[0].n).toBe(0);
  });
  test('the instrumental alone is enough, is moved into step, and finds its version by itself', async () => {
    const late = ff(band, ['-af', 'adelay=60:all=1']); await send(`/api/projects/${id}/covers/import`, [['Instrumental.wav', late]], { cover: (await version(id, 2)).id }); const cv = await ready(id, 2, 'stems'), a = pcm(band), m = pcm(await file(cv.lossless_asset_id)); expect(m.length).toBe(a.length); let d = 0, e = 0; const up = over(m, a); for (let i = 50_000; i < 900_000; i++) { d += (m[i] / up - a[i]) ** 2; e += a[i] ** 2; } expect(10 * Math.log10(d / e)).toBeLessThan(-25);
    const before = (await c.project(id)).covers.length; expect(await send(`/api/projects/${id}/covers/import`, [['no vocals.wav', band]])).toEqual({ versions: [1] }); expect((await c.project(id)).covers).toHaveLength(before);
  });
  test('files of another version are refused, and nothing changes', async () => {
    const cv = await until('version 1 to settle', async () => { const v = await version(id, 1); return v.status === 'ready' && v; }), x = `/api/projects/${id}/covers/import`; await expect(send(x, [['Instrumental.wav', other]], { cover: cv.id })).rejects.toThrow(/not from version 1/); await expect(send(x, [['River Song - Instrumental.wav', sung]], { cover: cv.id })).rejects.toThrow(/still has the singer/);
    await expect(send(x, [['Vocals.wav', singer]])).rejects.toThrow(/only the singer/); await expect(send(x, [['Instrumental.wav', band], ['Instrumental (1).wav', band]])).rejects.toThrow(/more than one/i); await expect(send(x, [['Instrumental.wav', Buffer.from('not audio at all')]])).rejects.toThrow(/Instrumental\.wav/); expect(await version(id, 1)).toEqual(cv);
  });
});

describe('other ways in', () => {
  test('a finished instrumental is kept exactly as it was handed in', async () => {
    const id = await song('Already Instrumental'); await c.post(`/api/projects/${id}/covers/import`, { urls: [host('/band.wav', band)] }); const p = await c.reach(id, 'awaiting_review'), cv = p.covers[0]; expect(cv).toMatchObject({ status: 'ready', split_by: null, sung_asset_id: null, voice_asset_id: null }); expect((await file(cv.lossless_asset_id)).equals(band)).toBe(true); expect(check(cv, 'instrumental').status).toBe('pass'); expect(p.lyrics).toBeNull();
  });
  test('the song with its two files at once, as a ZIP, needs no work by the studio', async () => {
    const id = await song('All At Once'), z = new yazl.ZipFile(); z.addBuffer(sung, 'All At Once/All At Once.wav'); z.addBuffer(singer, 'All At Once/All At Once - Vocals.wav'); z.addBuffer(band, 'All At Once/All At Once - Instrumental.wav'); z.addBuffer(Buffer.from('hello'), 'All At Once/readme.txt'); z.end(); const zip = await buffer(z.outputStream);
    expect(await send(`/api/projects/${id}/covers/import`, [['stems.zip', zip]])).toEqual({ versions: [1] }); const cv = await ready(id, 1); expect(cv.split_by).toBe('stems'); expect(voiceIn(pcm(await file(cv.sung_asset_id)))).toBeGreaterThan(-16); const m = pcm(await file(cv.mp3_asset_id)), b = pcm(band); expect(voiceIn(m) - 20 * Math.log10(over(m, b))).toBeCloseTo(voiceIn(b), 0); expect(Math.abs(loud(m) - loud(pcm(sung)))).toBeLessThan(1);
  });
  test('the two files alone make a version, whatever they are called, and together they are the sung one', async () => {
    const id = await song('Only Two Files'); await send(`/api/projects/${id}/covers/import`, [['track a.wav', band], ['track b.wav', singer]]); const cv = await ready(id, 1), both = pcm(await file(cv.sung_asset_id)); expect(cv.split_by).toBe('stems'); expect(voiceIn(both)).toBeGreaterThan(-16); expect(tone(both, 131, 0.2, 1.8)).toBeGreaterThan(-25); const m = pcm(await file(cv.mp3_asset_id)), b = pcm(band); expect(voiceIn(m) - 20 * Math.log10(over(m, b))).toBeCloseTo(voiceIn(b), 0); expect(Math.abs(loud(m) - loud(pcm(sung)))).toBeLessThan(1);
  });
  test('the song and its instrumental are enough to time the words on the singer', async () => {
    const id = await song('No Vocal File'), x = withSolo(SECONDS, WORDS), one = make('solo.wav', (f) => writeWav(f, x.song.L, x.song.R)), two = make('solo-music.wav', (f) => writeWav(f, x.music.L, x.music.R)); await c.put(`/api/projects/${id}/lyrics`, { body: TEXT, rightsConfirmed: true, version: 0 });
    await send(`/api/projects/${id}/covers/import`, [['No Vocal File.wav', one], ['No Vocal File - Instrumental.wav', two]]); const cv = await ready(id, 1, 'stems'); expect(cv.voice_asset_id).toBeNull(); await c.post(`/api/projects/${id}/covers/${cv.id}/approve`); const p = await c.reach(id, 'ready_to_render'); expect(p.sync.unsung).toEqual([]); onTheVoice(p.sync.lines);
  });
  test('words that the user has saved stay as they are, and lines that are not sung are named', async () => {
    const id = await song('My Own Words'), body = TEXT.replace('\n\n[Interlude]', '\nNobody ever sang these words\n\n[Interlude]'); await c.put(`/api/projects/${id}/lyrics`, { body, rightsConfirmed: true, version: 0 }); await send(`/api/projects/${id}/covers/import`, [['My Own Words.mp3', mp3]]); const r = await c.reach(id, 'awaiting_review'); expect(r.lyrics).toMatchObject({ body, reviewed: true, version: 1 }); expect(r.covers[0].words).toBe(TEXT);
    await c.post(`/api/projects/${id}/covers/${r.cover_id}/approve`); const p = await c.reach(id, 'ready_to_render'); expect(p.sync.unsung).toEqual(['Nobody ever sang these words']); onTheVoice(p.sync.lines, 0.025);
  });
});
