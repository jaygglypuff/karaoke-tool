/** Words that nobody typed. The studio takes them from the recording, or from the singer of a version, and times them by itself. A person only reads them. Real processes, very small models. */
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { chat, HOST, signIn } from './support/agent.ts';
import { session, type Way } from './support/band.ts';
import { phrase, type Sung } from './support/singer.ts';
import { Client, RIGHTS, startStudio, until, type Studio } from './support/studio.ts';
import { writeWav } from './support/synth.ts';
import { tagged } from './support/tags.ts';

const WORDS: Sung[] = [...phrase(6, 'morning light is moving'), ...phrase(8.9, 'over silver water'), ...phrase(24, 'golden rivers find home')], TEXT = 'Morning light is moving\nOver silver water\n\nGolden rivers find home', A = session(WORDS);
const OTHER: Sung[] = [...phrase(7, 'another day begins'), ...phrase(20, 'under the same sun')], OTHER_TEXT = 'Another day begins\n\nUnder the same sun', B = session(OTHER, { seed: 5, seconds: 38 }), GIVE = 'Paste or upload lyrics you are allowed to use.', READ = 'The studio wrote the words down from the singing. Read them while it plays, correct what it misheard, then confirm that they are right.';
vi.setConfig({ testTimeout: 120_000 }); // several steps each, and every step has a limit of its own
let s: Studio, c: Client, claude: Awaited<ReturnType<typeof chat>>, n = 0;
beforeAll(async () => { s = await startStudio({ PAID_APIS: 'off' }); s.startWorker(); c = s.client(); await c.register(); claude = await chat(s.url, await signIn(c)); }, 60_000);
afterAll(async () => { await s?.stop(); });

const wav = (x: Float32Array) => { const f = join(s.dir, `w${++n}.wav`); writeWav(f, x, x); return readFileSync(f); }, mp3 = (x: Float32Array, lyrics?: string) => { const f = join(s.dir, `m${++n}.mp3`), g = `${f}.wav`; writeWav(g, x, x); execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', g, '-ar', '48000', '-b:a', '192k', '-id3v2_version', '0', f]); return lyrics ? tagged(readFileSync(f), { title: 'x', lyrics }) : readFileSync(f); }, made = (o: Way = {}) => mp3(A.band({ again: true, ...o }));
const AGAIN = { workflow: 'reproduce' }, add = async (title: string, settings: object, source: Buffer = wav(A.song), name = 'mine.wav') => { const { id } = await c.post('/api/projects', { song: { title, artist: 'Test Artist' }, confirmed: true, rights: RIGHTS, settings }); await c.upload(`/api/projects/${id}/source`, source, name); return id as string; };
const jobs = async (id: string, type = 'words') => (await s.db.query('SELECT id, status, error FROM jobs WHERE project_id=$1 AND type=$2 ORDER BY created_at', [id, type])).rows, files = async (id: string) => (await s.db.query(`SELECT kind FROM assets WHERE project_id=$1 AND kind LIKE 'original%'`, [id])).rows, written = (id: string) => until('the words to be there', async () => { const p = await c.project(id); return p.lyrics && p; }), approve = async (id: string) => { const p = await c.reach(id, 'awaiting_review'); await c.post(`/api/projects/${id}/covers/${p.cover_id}/approve`); };
const bring = async (id: string, b: Buffer, name = 'new.wav') => { await c.reach(id, 'awaiting_cover'); await c.upload(`/api/projects/${id}/covers/import`, b, name); }, confirm = (id: string, p: any, body = p.lyrics.body) => c.put(`/api/projects/${id}/lyrics`, { body, source: p.lyrics.source, rightsConfirmed: true, version: p.lyrics.version });
const sung = (lines: any[]) => lines.filter((l) => !l.cue).flatMap((l) => l.words), on = (lines: any[], place: (t: number) => number, words = WORDS) => { const w = sung(lines); expect(w.map((x) => x.text.toLowerCase())).toEqual(words.map(([x]) => x)); w.forEach((x, i) => expect(Math.abs(x.start - place(words[i][1])), x.text).toBeLessThan(0.06)); };

describe('a song that is re-produced', () => {
  let id: string;
  test('has its words before its new music: they are written down from its own singer', async () => {
    id = await add('Written Down', AGAIN); expect(await written(id)).toMatchObject({ status: 'awaiting_instrumental', lyrics: { body: TEXT, source: 'heard', reviewed: false, version: 1 } }); expect([(await jobs(id)).length, (await jobs(id, 'separate')).length]).toEqual([1, 1]);
    const told = await claude('get_song', { id }); expect(told.lyrics).toMatch(/^heard by the studio, still to be checked by the user.*save_lyrics/); expect(JSON.stringify(told)).not.toMatch(/silver water/); // the words themselves stay out of the chat
    const early = (await c.post('/api/projects', { song: { title: 'No Recording Yet', artist: 'Test Artist' }, confirmed: true, settings: AGAIN })).id; expect((await claude('get_song', { id: early })).lyrics).toBe('none yet: the studio writes them down from the recording');
  });
  test('has them on the new music by itself, with its breaks, and a person only reads them', async () => {
    await c.upload(`/api/projects/${id}/instrumentals`, made({ late: () => 0.3 }), 'new.mp3'); await approve(id); let p = await c.reach(id, 'awaiting_lyrics'); expect(p.status_note).toBe(READ); on(p.sync.lines, (t) => t + 0.3); const [pause, ...more] = p.sync.lines.filter((l: any) => l.cue); expect(more).toEqual([]); expect(pause.text).toBe('Instrumental'); expect(pause.start).toBeCloseTo(10.64, 0); expect(pause.end).toBeCloseTo(24.3, 0);
    const was = p.sync.version; await confirm(id, p); p = await c.reach(id, 'ready_to_render'); expect(p.sync.version).toBe(was); expect(p.lyrics).toMatchObject({ reviewed: true, source: 'heard' }); await expect(c.post(`/api/projects/${id}/words`)).rejects.toThrow('This song has words already.');
  });
  test('keeps what somebody typed meanwhile, and the studio does not write over it', async () => {
    const x = await add('Typed Meanwhile', AGAIN), [job] = await until('the studio to begin', async () => { const j = await jobs(x); return j[0]?.status === 'running' && j; }); await c.put(`/api/projects/${x}/lyrics`, { body: 'My own words\nAre better', rightsConfirmed: true, version: 0 }); expect((await jobs(x))[0].status).toBe('dismissed');
    await until('the studio to stop', async () => s.logs().split('\n').some((l) => l.includes(job.id) && l.includes('"outcome"')), 40); expect((await c.project(x)).lyrics).toMatchObject({ body: 'My own words\nAre better', source: 'typed', reviewed: true, version: 1 }); expect(await jobs(x)).toHaveLength(1);
  });
  test('gets other words with another recording, unless somebody has read the ones it has', async () => {
    const x = await add('Replaced', AGAIN), replace = (y: Float32Array) => c.upload(`/api/projects/${x}/source`, wav(y), 'other.wav'); await until('the studio to begin', async () => (await jobs(x))[0]?.status === 'running'); await replace(B.song); expect((await written(x)).lyrics).toMatchObject({ body: OTHER_TEXT, source: 'heard', reviewed: false });
    await replace(A.song); expect((await c.project(x)).lyrics).toBeNull(); const p = await written(x); expect(p.lyrics.body).toBe(TEXT); await confirm(x, p, `${TEXT}\nAnd one more`); await replace(B.song); await until('it is split', async () => (await c.project(x)).parts); expect((await c.project(x)).lyrics).toMatchObject({ body: `${TEXT}\nAnd one more`, reviewed: true });
  });
  test('times an old version anew with the words of the new recording', async () => {
    const x = await add('Old Version', AGAIN), lines = (p: any) => p.sync?.lines.filter((l: any) => !l.cue).map((l: any) => l.text); await written(x); await c.upload(`/api/projects/${x}/instrumentals`, made(), 'new.mp3'); await approve(x); let p = await c.reach(x, 'awaiting_lyrics'); const old = p.cover_id; expect(lines(p)).toEqual(TEXT.split(/\n+/));
    await c.upload(`/api/projects/${x}/source`, wav(B.song), 'other.wav'); await written(x); await c.post(`/api/projects/${x}/covers/${old}/select`); p = await c.reach(x, 'awaiting_lyrics'); expect(p.cover_id).toBe(old); expect(lines(p)).toEqual(OTHER_TEXT.split(/\n+/));
  });
  test('needs no words if it gets no video. They are written down when one is wanted after all: from the recording, not from what its version has of it', async () => {
    const x = await add('Music Only', { ...AGAIN, wantsVideo: false }); await until('it is split', async () => (await c.project(x)).parts); expect((await c.reach(x, 'awaiting_instrumental')).lyrics).toBeNull(); await c.upload(`/api/projects/${x}/instrumentals`, mp3(A.band({ again: true }, [[0, 20]])), 'short.mp3'); await c.reach(x, 'awaiting_review'); expect(await jobs(x)).toEqual([]); await c.patch(`/api/projects/${x}`, { settings: { wantsVideo: true } }); expect((await written(x)).lyrics.body).toBe(TEXT);
  });
});

describe('the words', () => {
  test('are taken as they are if the file of the recording has them, and not if that is only a remark', async () => {
    const WRITTEN = '[Verse]\nMorning light is moving\nOver silver water\n\n[Interlude]\n\n[Chorus]\nGolden rivers find home\nAnd all of us are on our way', [x, y] = await Promise.all([add('Words Inside', AGAIN, mp3(A.song, WRITTEN), 'mine.mp3'), add('A Remark Inside', AGAIN, mp3(A.song, 'Made at home\nAll rights reserved'), 'mine.mp3')]);
    expect((await written(x)).lyrics).toMatchObject({ body: WRITTEN, source: 'file', reviewed: false }); expect((await written(y)).lyrics).toMatchObject({ body: TEXT, source: 'heard' });
  });
  test('are taken from the recording if a version has nobody who sings, and are timed on its singer, moved into step with that version', async () => {
    const id = await add('Music Came Back', {}); await bring(id, mp3(A.band({ again: true }, [[0, A.seconds]], 1.05)), 'faster.mp3'); await approve(id); const p = await c.reach(id, 'awaiting_lyrics'); expect(p).toMatchObject({ status_note: READ, lyrics: { body: TEXT, source: 'heard', reviewed: false } }); expect(p.parts).toBeTruthy(); on(p.sync.lines, (t) => t / 1.05); expect(p.sync).toMatchObject({ unsung: [], method: 'Timed on the singer of your recording, moved into step with this version' });
    await c.upload(`/api/projects/${id}/covers/import`, wav(session([], { seed: 9, bpm: 74, seconds: 50 }).music), 'another song.wav'); const two = await until('the second version', async () => (await c.project(id)).covers.find((x: any) => x.version_no === 2 && x.status === 'ready')); await c.post(`/api/projects/${id}/covers/${two.id}/approve`); await until('its words', async () => { const y = (await c.project(id)).sync; return y?.cover_id === two.id && /by harmony/.test(y.method); }); // it goes its own way, so its words cannot follow the singer
  });
  test('need the recording split only once, even if two workers do that at the same time', async () => {
    s.startWorker(); const id = await add('Split Twice', {}); await bring(id, wav(A.band({ again: true }))); await until('the studio to begin', async () => (await jobs(id))[0]?.status === 'running'); await c.patch(`/api/projects/${id}`, { settings: AGAIN }); await until('both to be done', async () => [...(await jobs(id)), ...(await jobs(id, 'separate'))].filter((j) => j.status === 'done').length === 2);
    const p = await c.project(id); expect(p.lyrics.body).toBe(TEXT); expect((await s.db.query(`SELECT kind, id FROM assets WHERE project_id=$1 AND kind LIKE 'original%' ORDER BY kind`, [id])).rows).toEqual([{ kind: 'original_music', id: p.parts.music.id }, { kind: 'original_voice', id: p.parts.voice.id }]);
  });
  test('that somebody gives early are timed on the singer of the recording all the same: while they are being taken out of it, and before there is a version', async () => {
    const faster = () => mp3(A.band({ again: true }, [[0, A.seconds]], 1.05)), give = (id: string) => c.put(`/api/projects/${id}/lyrics`, { body: TEXT, rightsConfirmed: true, version: 0 }), exact = (p: any) => { on(p.sync.lines, (t) => t / 1.05); expect(p.sync).toMatchObject({ unsung: [], method: 'Timed on the singer of your recording, moved into step with this version' }); expect(p.lyrics).toMatchObject({ body: TEXT, source: 'typed', reviewed: true, version: 1 }); };
    const x = await add('Pasted Meanwhile', {}); await bring(x, faster(), 'new.mp3'); await approve(x); await until('the studio to begin', async () => (await jobs(x))[0]?.status === 'running'); expect((await c.project(x)).parts).toBeNull(); await give(x);
    expect(await c.project(x)).toMatchObject({ status: 'synchronizing', status_note: 'The words are timed on the singer of your recording, who is taken out of it first.' }); exact(await c.reach(x, 'ready_to_render')); expect((await jobs(x)).map((j) => j.status)).toEqual(['done']); expect(await files(x)).toHaveLength(2); // what had been done of it was not thrown away
    const y = await add('Pasted First', {}); await c.reach(y, 'awaiting_cover'); await give(y); expect(await jobs(y, 'separate')).toEqual([]); await bring(y, faster(), 'new.mp3'); await c.reach(y, 'awaiting_review'); await until('the singer to be taken out while somebody listens', async () => (await c.project(y)).parts); expect(await jobs(y)).toEqual([]); await approve(y); exact(await c.reach(y, 'ready_to_render')); expect(await files(y)).toHaveLength(2);
  });
  test('are timed by an estimate at once if there is nobody to time them on, or the version goes its own way', async () => {
    const give = (id: string, version: number, body = TEXT) => c.put(`/api/projects/${id}/lyrics`, { body, rightsConfirmed: true, version }), x = await add('Nobody To Time On', {}, wav(A.music)); await bring(x, wav(A.band({ again: true }))); await approve(x); await c.reach(x, 'awaiting_lyrics'); await give(x, 0);
    let p = await c.reach(x, 'ready_to_render'); expect(p.sync.method).toMatch(/by harmony/); await give(x, 1, `${TEXT}\nAnd one more`); await until('the other words', async () => (await c.project(x)).sync.lyrics_version === 2); expect(await jobs(x, 'separate')).toEqual([]); // that nobody sings there is known by then
    const y = await add('Goes Its Own Way', {}); await c.reach(y, 'awaiting_cover'); await give(y, 0); await bring(y, wav(session([], { seed: 9, bpm: 74, seconds: 50 }).music), 'another song.wav'); await approve(y); p = await c.reach(y, 'ready_to_render'); expect(p.sync.method).toMatch(/by harmony/); expect(p.parts).toBeNull(); expect((await jobs(y, 'separate')).map((j) => j.status)).toEqual(['done']);
    await c.upload(`/api/projects/${y}/covers/import`, wav(A.band({ again: true })), 'the right one.wav'); const two = await until('the second version', async () => (await c.project(y)).covers.find((v: any) => v.version_no === 2 && v.status === 'ready')); await c.post(`/api/projects/${y}/covers/${two.id}/approve`); await until('its words, on the singer', async () => { const q = (await c.project(y)).sync; return q?.cover_id === two.id && /^Timed on the singer of your recording/.test(q.method); });
  });
  test('are timed by an estimate if the singer cannot be taken out, and on the singer when somebody asks for that again', async () => {
    const id = await add('File Is Gone', {}); await c.reach(id, 'awaiting_cover'); await c.put(`/api/projects/${id}/lyrics`, { body: TEXT, rightsConfirmed: true, version: 0 }); const at = join(s.dir, 'data', 'media', (await s.db.query('SELECT a.storage_key FROM assets a JOIN projects p ON p.source_asset_id=a.id WHERE p.id=$1', [id])).rows[0].storage_key); renameSync(at, `${at}.away`);
    await bring(id, wav(A.band({ again: true }))); await approve(id); let p = await c.reach(id, 'ready_to_render'); expect(p.sync.method).toMatch(/by harmony/); expect((await jobs(id, 'separate')).map((j) => j.status)).toEqual(['failed']);
    renameSync(`${at}.away`, at); await c.post(`/api/projects/${id}/sync`); await until('the words on the singer', async () => /^Timed on the singer of your recording/.test((await c.project(id)).sync?.method)); p = await c.reach(id, 'ready_to_render'); on(p.sync.lines, (t) => t); expect(p.parts).toBeTruthy();
  });
  test('are taken from the singer of a version that brings one, and the recording is left alone', async () => {
    const id = await add('Sung By Another', {}); await bring(id, wav(B.song)); await approve(id); const p = await c.reach(id, 'awaiting_lyrics'); expect(p).toMatchObject({ status_note: READ, lyrics: { body: OTHER_TEXT, source: 'heard' } }); on(p.sync.lines, (t) => t, OTHER); expect(p.parts).toBeNull(); expect(await jobs(id, 'separate')).toEqual([]);
  });
  test('have to be given if nobody sings. The song says so, and the studio can be asked to listen again', async () => {
    const WHY = `No singer is heard in your recording, so there are no words to write down. ${GIVE}`, id = await add('Nobody Sings', {}, wav(A.music)); await bring(id, wav(A.band({ again: true }))); await approve(id); let p = await c.reach(id, 'awaiting_lyrics'); expect(p).toMatchObject({ status_note: WHY, lyrics: null, parts: null }); expect((await jobs(id)).map((j) => j.status)).toEqual(['failed']);
    await c.post(`/api/projects/${id}/words`); await until('the studio to have listened again', async () => (await jobs(id)).length === 2 && (await jobs(id))[1].status === 'failed'); p = await c.reach(id, 'awaiting_lyrics'); expect(p.status_note).toBe(WHY); expect((await c.get('/api/notifications')).items.filter((x: any) => x.project_id === id).map((x: any) => x.title)).not.toContainEqual(expect.stringMatching(/failed/i));
    await c.put(`/api/projects/${id}/lyrics`, { body: 'Somebody types them', rightsConfirmed: true, version: 0 }); await c.reach(id, 'ready_to_render');
  });
  test('that nobody has read are not given to ACE Music to sing, and give way to those that come with a cover or from Claude', async () => {
    const id = await add('For Claude', {}); await c.reach(id, 'awaiting_cover'); await s.db.query(`INSERT INTO lyrics (project_id,body,source,reviewed) VALUES ($1,'Misheard words','heard',false)`, [id]); expect((await claude('start_cover', { id })).lyrics_to_sing).toBeUndefined();
    s.net.files.set('/93.184.216.34/sung.wav', [wav(B.song), 'audio/wav']); s.net.files.set('/93.184.216.34/sung.mp3', [mp3(B.song, 'Another day begins\nUnder the same sun'), 'audio/mpeg']); const url = `${HOST}/sung.wav?sig=1`; expect((await claude('deliver_cover', { id, audio_urls: [url] })).words).toMatch(/^The words are missing\./);
    await claude('deliver_cover', { id, audio_urls: [url], lyrics_url: `${HOST}/sung.mp3?sig=1` }); expect((await c.project(id)).lyrics).toMatchObject({ body: 'Another day begins\nUnder the same sun', source: 'sung' });
    await s.db.query(`UPDATE lyrics SET source='heard' WHERE project_id=$1`, [id]); await claude('save_lyrics', { id, lyrics: 'Another day begins\nUnder the same old sun' }); expect((await c.project(id)).lyrics).toMatchObject({ body: 'Another day begins\nUnder the same old sun', source: 'claude', reviewed: false });
  });
});
