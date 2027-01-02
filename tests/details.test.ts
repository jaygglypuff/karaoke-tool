/** What is known about a song: it can be changed at any time, it is looked up by itself, and it reaches the title screen and the text of a post. */
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { creditOf } from '../src/shared/names.ts';
import { defaultDesign } from '../src/shared/design.ts';
import { makeSong, words, writeWav } from './support/synth.ts';
import { Client, RIGHTS, startStudio, until, type Studio } from './support/studio.ts';

let s: Studio, c: Client, wav: Buffer, cover: Buffer;
beforeAll(async () => {
  s = await startStudio({ PAID_APIS: 'off' }); c = s.client(); await c.register(); s.startWorker(); s.net.catalogue = () => [];
  const a = makeSong({ bpm: 120, lead: 'voice', short: true }), b = makeSong({ bpm: 120, lead: 'keys', short: true }); writeWav(join(s.dir, 'a.wav'), a.L, a.R); writeWav(join(s.dir, 'b.wav'), b.L, b.R); wav = readFileSync(join(s.dir, 'a.wav')); cover = readFileSync(join(s.dir, 'b.wav'));
}, 60_000);
afterAll(async () => { await s?.stop(); });
const song = async (id: string) => (await c.project(id)).song, add = async (o: object) => (await c.post('/api/projects', { song: o, confirmed: true, rights: RIGHTS })).id as string;
const found = (o: object = {}) => ({ trackId: 1, trackName: 'River Song', artistName: 'Test Artist', collectionName: 'Blue Hours', releaseDate: '1999-05-01', trackTimeMillis: 50_000, primaryGenreName: 'Folk', artworkUrl100: 'https://example.com/a/100x100bb.jpg', trackViewUrl: 'https://music.apple.com/x', ...o });
const quiet = (id: string) => until('the lookup to end', async () => !(await s.db.query(`SELECT 1 FROM jobs WHERE project_id=$1 AND type='research' AND status IN ('queued','running')`, [id])).rowCount);

describe('changing what is known about a song', () => {
  let id: string;
  test('title and singer of a finished song can be changed, and its name and its files follow', async () => {
    id = await add({ title: 'Rivver Song', artist: 'Tset Artist' }); await c.upload(`/api/projects/${id}/source`, wav, 'my recording.wav'); await c.reach(id, 'awaiting_cover');
    for (const n of [1, 2]) { await c.upload(`/api/projects/${id}/covers/import`, cover, `c${n}.wav`); await until(`version ${n}`, async () => (await c.project(id)).covers.find((x: any) => x.version_no === n)?.status === 'ready'); }
    await c.post(`/api/projects/${id}/covers/${(await c.project(id)).cover_id}/approve`); await c.put(`/api/projects/${id}/lyrics`, { body: words(8).join('\n'), rightsConfirmed: true, version: 0 }); const p = await c.reach(id, 'ready_to_render');
    const v = (await s.db.query(`INSERT INTO assets (user_id,project_id,kind,filename,mime,bytes,sha256,storage_key) VALUES ($1,$2,'video','Tset Artist - Rivver Song - Karaoke 1080p.mp4','video/mp4',1,'x','v/1') RETURNING id`, [p.user_id, id])).rows[0].id, t = (await s.db.query(`INSERT INTO assets (user_id,project_id,kind,filename,mime,bytes,sha256,storage_key) VALUES ($1,$2,'thumbnail','Tset Artist - Rivver Song - Karaoke.jpg','image/jpeg',1,'x','t/1') RETURNING id`, [p.user_id, id])).rows[0].id;
    await s.db.query(`INSERT INTO renders (project_id,cover_id,kind,spec,status,video_asset_id,thumbnail_asset_id) VALUES ($1,$2,'full',$3,'done',$4,$5)`, [id, p.cover_id, { ...defaultDesign, aspect: '9:16' }, v, t]); await c.patch(`/api/projects/${id}`, { favorite: true }); await c.reach(id, 'completed');
    await c.patch(`/api/projects/${id}/song`, { title: 'River Song', artist: 'Test Artist' }); const q = await c.project(id); expect(q).toMatchObject({ status: 'completed', name: 'Test Artist - River Song', cover_id: p.cover_id, song: { title: 'River Song', artist: 'Test Artist' } }); expect(q.song.confirmed_at).toBe(p.song.confirmed_at); expect(q.sync.lines).toEqual(p.sync.lines);
    const names = async (ids: string[]) => (await s.db.query('SELECT filename FROM assets WHERE id=ANY($1) ORDER BY filename', [ids])).rows.map((r) => r.filename); expect(await names([v, t])).toEqual(['Test Artist - River Song - Karaoke 1080p 9x16.mp4', 'Test Artist - River Song - Karaoke.jpg']);
    expect(await names(q.covers.flatMap((x: any) => [x.mp3_asset_id, x.lossless_asset_id]))).toEqual(['Test Artist - River Song - Instrumental Cover v2.mp3', 'Test Artist - River Song - Instrumental Cover v2.wav', 'Test Artist - River Song - Instrumental Cover.mp3', 'Test Artist - River Song - Instrumental Cover.wav']); expect(q.source.filename).toBe('my recording.wav'); // the user's own file keeps its name
    expect((await c.raw('GET', `/api/assets/${q.covers[1].mp3_asset_id}/file?download`)).headers.get('content-disposition')).toContain('Test Artist - River Song - Instrumental Cover.mp3');
  });
  test('only what was sent is changed, and nonsense is refused', async () => {
    await c.patch(`/api/projects/${id}/song`, { album: 'Blue Hours', year: 1999, writers: '  Ana Writer ', about: 'Written on a ferry.', links: ['https://example.com/river'] }); expect(await song(id)).toMatchObject({ title: 'River Song', artist: 'Test Artist', album: 'Blue Hours', year: 1999, writers: 'Ana Writer', about: 'Written on a ferry.', links: ['https://example.com/river'] });
    await c.patch(`/api/projects/${id}/song`, { album: '', year: null }); expect(await song(id)).toMatchObject({ album: null, year: null, writers: 'Ana Writer' });
    for (const bad of [{ title: ' ' }, { year: 99999 }, { links: ['javascript:alert(1)'] }, { about: 'x'.repeat(1001) }]) await expect(c.patch(`/api/projects/${id}/song`, bad)).rejects.toMatchObject({ status: 400 });
    const other = s.client(); await other.register(); await expect(other.patch(`/api/projects/${id}/song`, { title: 'Mine now' })).rejects.toMatchObject({ status: 404 }); expect((await song(id)).title).toBe('River Song');
  });
  test('the title screen and the text of a post say who wrote the song', async () => {
    expect(creditOf({ writers: 'Ana Writer, Ben Composer' })).toBe('Written by Ana Writer, Ben Composer'); expect(creditOf({ writers: null })).toBe('');
    Object.assign(process.env, { DATABASE_URL: (s.db as any).options.connectionString, APP_SECRET: 'test-secret-test-secret-test-secret-1234' }); const { loadShow } = await import('../src/server/services/render.ts'), { pool } = await import('../src/server/db.ts'); const p = await c.project(id), cv = p.covers.find((x: any) => x.id === p.cover_id);
    expect(await loadShow(id, cv, defaultDesign)).toMatchObject({ title: 'River Song', artist: 'Test Artist', credit: 'Written by Ana Writer', lines: p.sync.lines }); await pool.end();
    await c.patch(`/api/projects/${id}/song`, { album: 'Blue Hours', year: 1999 }); const d = (await c.post(`/api/projects/${id}/publications`, { platform: 'youtube' })).metadata.description; for (const x of ['originally performed by Test Artist (Blue Hours, 1999)', 'Written by Ana Writer', 'Written on a ferry.']) expect(d).toContain(x);
  });
});

test('words that Claude filled in are used once the user has read them', async () => {
  const id = await add({ title: 'Dictated', artist: 'Test Artist' }); await c.post(`/api/projects/${id}/lyrics/draft`, { body: 'One line\nAnd one more' }); const { lyrics } = await c.project(id); expect(lyrics).toMatchObject({ source: 'claude', reviewed: false });
  await c.put(`/api/projects/${id}/lyrics`, { body: lyrics.body, source: 'claude', rightsConfirmed: true, version: lyrics.version }); expect((await c.project(id)).lyrics).toMatchObject({ source: 'claude', reviewed: true, version: lyrics.version });
});
test('words that Claude brings from ACE Music come without its remarks on the music', async () => {
  const id = await add({ title: 'Read Elsewhere', artist: 'Test Artist' }), draft = (body: string) => c.post(`/api/projects/${id}/lyrics/draft`, { body }); await draft('[Intro]\n[warm organ pad enters]\n[Verse 1: male]\nOne line [bright piano fill]\nAnd one more'); expect((await c.project(id)).lyrics.body).toBe('[Intro]\n[Verse 1]\nOne line\nAnd one more');
  await expect(draft('[Intro]\n[warm organ pad enters]')).rejects.toThrow(/no sung lines/);
});

describe('looking a song up', () => {
  test('what is missing is filled in once, without holding the song up, and what the user wrote stays', async () => {
    s.net.catalogue = () => [found()]; Object.assign(s.net.brainz, { recordings: [{ id: 'rec-1', title: 'River Song', 'artist-credit': [{ name: 'Test Artist' }], length: 50_000 }], writers: { 'rec-1': [['composer', 'Ben Composer'], ['lyricist', 'Ana Writer'], ['composer', 'Ana Writer'], ['arranger', 'Not A Writer']] }, asked: 0 });
    const id = await add({ title: 'River Song', artist: 'Test Artist', album: 'My own tape' }); expect((await c.project(id)).status).toBe('awaiting_source'); await until('the details', async () => (await song(id)).writers);
    expect(await song(id)).toMatchObject({ title: 'River Song', artist: 'Test Artist', album: 'My own tape', year: 1999, genre: 'Folk', writers: 'Ben Composer, Ana Writer', artwork_url: 'https://example.com/a/600x600bb.jpg' }); await quiet(id); const asked = s.net.brainz.asked;
    await c.patch(`/api/projects/${id}/song`, { genre: '', writers: '' }); await c.upload(`/api/projects/${id}/source`, wav, 'a.wav'); await c.reach(id, 'awaiting_cover'); expect(s.net.brainz.asked).toBe(asked); expect(await song(id)).toMatchObject({ genre: null, writers: null }); // emptied on purpose
  });
  test('nothing is filled in from a song that only looks like it', async () => {
    s.net.catalogue = () => [found({ artistName: 'Somebody Else' }), found({ trackName: 'River Song (Karaoke Version)', artistName: 'Test Artist' })]; Object.assign(s.net.brainz, { recordings: [{ id: 'rec-1', title: 'River Song', 'artist-credit': [{ name: 'Somebody Else' }] }], asked: 0 });
    const id = await add({ title: 'River Song', artist: 'Test Artist' }); await until('the lookup', async () => s.net.brainz.asked > 0); await quiet(id); expect(await song(id)).toMatchObject({ album: null, year: null, genre: null, writers: null, artwork_url: null });
  });
  test('a catalogue that does not answer is asked again, and a song never fails because of it', async () => {
    s.net.catalogue = () => [found()]; Object.assign(s.net.brainz, { recordings: [{ id: 'rec-1', title: 'River Song', 'artist-credit': [{ name: 'Test Artist' }] }], down: 2, asked: 0 }); const id = await add({ title: 'River Song', artist: 'Test Artist' }); await until('the writers, in the end', async () => (await song(id)).writers); expect((await song(id)).year).toBe(1999);
    s.net.brainz.down = 1e9; const lost = await add({ title: 'River Song', artist: 'Test Artist' }); await until('what the other catalogue knows', async () => (await song(lost)).year); await quiet(lost); s.net.brainz.down = 0; const p = await c.project(lost); expect(p.status).toBe('awaiting_source'); expect(p.jobs).toEqual([]); expect(p.song.writers).toBeNull(); expect((await c.get('/api/notifications')).items.filter((n: any) => /fail/i.test(n.title))).toEqual([]);
  });
  test('the user can have it looked up again, and sees the result before it is kept', async () => {
    const id = await add({ title: 'Something Else', artist: 'Test Artist' }); await quiet(id); const f = await c.get(`/api/projects/${id}/song/lookup?title=River%20Song&artist=Test%20Artist`); expect(f).toMatchObject({ album: 'Blue Hours', year: 1999, genre: 'Folk', writers: 'Ben Composer, Ana Writer' }); expect(f.from).toEqual(['Apple Music', 'MusicBrainz']); expect((await song(id)).album).toBeNull();
    s.net.catalogue = () => []; s.net.brainz.recordings = []; expect(await c.get(`/api/projects/${id}/song/lookup?title=Nobody%20Knows&artist=Test%20Artist`)).toEqual({ from: [] });
  });
});
