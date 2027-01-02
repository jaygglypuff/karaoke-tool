/** Two ways to make a song, side by side: with a new arrangement, or re-produced from its own recording. A song can change over at any time. Nothing is ordered twice, and nothing is lost. */
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chat, signIn } from './support/agent.ts';
import { session, type Way } from './support/band.ts';
import { phrase, type Sung } from './support/singer.ts';
import { Client, RIGHTS, startStudio, until, type Studio } from './support/studio.ts';
import { writeWav } from './support/synth.ts';

const WORDS: Sung[] = [...phrase(6, 'morning light is moving'), ...phrase(10, 'over silver water'), ...phrase(24, 'golden rivers carry home')], A = session(WORDS), NO = /re-produced from its own recording.*website: the steps are on the song's Cover tab/;
vi.setConfig({ testTimeout: 120_000 }); // several steps each, and every step has a limit of its own
let s: Studio, c: Client, claude: Awaited<ReturnType<typeof chat>>, n = 0, changed: string, done: string;
beforeAll(async () => { s = await startStudio({ PAID_APIS: 'off' }); s.startWorker(); c = s.client(); await c.register(); claude = await chat(s.url, await signIn(c)); }, 60_000);
afterAll(async () => { await s?.stop(); });

const wav = (x: Float32Array) => { const f = join(s.dir, `w${++n}.wav`); writeWav(f, x, x); return readFileSync(f); }, made = (o: Way = {}) => { const f = join(s.dir, `m${++n}.mp3`), g = `${f}.wav`, x = A.band({ again: true, ...o }); writeWav(g, x, x); execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', g, '-ar', '48000', '-b:a', '192k', f]); return readFileSync(f); };
const add = async (title: string, settings: object = {}, x: Float32Array = A.song) => { const { id } = await c.post('/api/projects', { song: { title, artist: 'Test Artist' }, confirmed: true, rights: RIGHTS, settings }); await c.upload(`/api/projects/${id}/source`, wav(x), 'mine.wav'); return id as string; };
const arranged = async (title: string, settings = {}, x?: Float32Array) => { const id = await add(title, settings, x); await c.reach(id, 'awaiting_cover'); return id; }, split = (id: string) => until('it is split', async () => { const p = await c.project(id); return p.parts && p; });
const change = (id: string, workflow: string) => c.patch(`/api/projects/${id}`, { settings: { workflow } }), post = (path: string) => (id: string, files: [string, Buffer][], more: Record<string, string> = {}) => { const f = new FormData(); for (const [k, v] of Object.entries(more)) f.append(k, v); for (const [name, b] of files) f.append('file', new Blob([new Uint8Array(b)]), name); return c.call('POST', `/api/projects/${id}/${path}`, f); }, send = post('instrumentals'), bring = post('covers/import');
const settled = (id: string, no: number) => until(`version ${no}`, async () => { const v = (await c.project(id)).covers.find((x: any) => x.version_no === no); return v?.status === 'ready' && v; }), count = async (sql: string, ...a: unknown[]) => (await s.db.query(`SELECT count(*)::int n FROM ${sql}`, a)).rows[0].n as number, file = async (id: string) => Buffer.from(await (await c.raw('GET', `/api/assets/${id}/file`)).arrayBuffer());
const finish = async (title: string, x?: Float32Array) => { const id = await arranged(title, { wantsVideo: false }, x); await bring(id, [['finished.wav', wav(A.band({ again: true }))]]); const p = await c.reach(id, 'awaiting_review'); await c.post(`/api/projects/${id}/covers/${p.cover_id}/approve`); await c.reach(id, 'completed'); return id; };


describe('a song that changes over', () => {
  test('a song changes over and back before anything is made: its arrangement stays, and it is split only once', async () => {
    changed = await arranged('Changed Over'); const was = await c.project(changed); await change(changed, 'reproduce'); await c.reach(changed, 'awaiting_instrumental'); const p = await split(changed); expect([p.prompt_id, p.prompts]).toEqual([was.prompt_id, was.prompts]); expect(p.parts.music.filename).toBe('Test Artist - Changed Over - Original Instrumental.flac');
    await change(changed, 'arrange'); expect(await c.project(changed)).toMatchObject({ status: 'awaiting_cover', prompt_id: was.prompt_id }); await change(changed, 'reproduce'); expect((await c.project(changed)).status).toBe('awaiting_instrumental'); for (const type of ['separate', 'arrange']) expect(await count('jobs WHERE project_id=$1 AND type=$2', changed, type), type).toBe(1);
  });
  test('a split that a version waits for goes on, also when the song changes back', async () => {
    const x = made(), id = await add('Back Again', { workflow: 'reproduce' }); await until('it is being split', async () => (await c.project(id)).jobs.some((j: any) => j.type === 'separate' && j.status === 'running')); expect(await send(id, [['new.mp3', x]])).toEqual({ versions: [1] }); await change(id, 'arrange'); await settled(id, 1); expect(await count(`jobs WHERE project_id=$1 AND type='separate'`, id)).toBe(1); await c.reach(id, 'awaiting_review');
  });
  test('a split that is not needed any more is called off', async () => {
    const id = await add('Changed Its Mind', { workflow: 'reproduce' }); await until('it is being split', async () => (await c.project(id)).jobs.some((j: any) => j.type === 'separate')); await change(id, 'arrange'); expect(await count(`jobs WHERE project_id=$1 AND type='separate' AND status IN ('queued','running')`, id)).toBe(0); expect((await c.reach(id, 'awaiting_cover')).prompts).toHaveLength(1);
  });
  test('a singer who is being taken out for nothing but the words makes way for the whole split', async () => {
    const id = await arranged('Words Given'), separating = async () => (await s.db.query(`SELECT status, payload ? 'for' AS words FROM jobs WHERE project_id=$1 AND type='separate' ORDER BY created_at`, [id])).rows; await c.put(`/api/projects/${id}/lyrics`, { body: 'Morning light is moving\nOver silver water\nGolden rivers carry home', rightsConfirmed: true, version: 0 }); await bring(id, [['new.wav', wav(A.band({ again: true }))]]);
    await until('the singer is being taken out', async () => (await separating())[0]?.status === 'running'); await change(id, 'reproduce'); const p = await split(id); expect(p.singer).toEqual(p.parts.voice); expect(await count(`assets WHERE project_id=$1 AND kind LIKE 'original%'`, id)).toBe(2); expect(await separating()).toEqual([{ status: 'dismissed', words: true }, { status: 'done', words: false }]);
  });
  test('no cover is ordered for a re-produced song: not by the studio, not by Claude, and not by Claude on its own', async () => {
    for (const [path, body] of [['generate', {}], ['covers/start', {}], ['claude', { do: 'cover' }]] as const) await expect(c.post(`/api/projects/${changed}/${path}`, body), path).rejects.toMatchObject({ status: 409, message: expect.stringMatching(NO) });
    await expect(claude('start_cover', { id: changed })).rejects.toThrow(NO); expect((await claude('get_song', { id: changed })).way).toMatch(NO); expect((await claude('list_songs')).songs.map((x: any) => x.id)).not.toContain(changed);
    s.net.claude.token = `sk-ant-oat01-${'k'.repeat(40)}`; await c.put('/api/claude', { address: 'https://api.anthropic.com/v1/claude_code/routines/trig_01Test/fire', token: s.net.claude.token }); const asked = await arranged('Asked For'), waiting = async () => { const t = await claude('next_task', { ace_music: true }); expect(t.task).toBeNull(); return Number(/^(\d+) songs? /.exec(t.next)?.[1] ?? 0); }, before = await waiting(); expect(before).toBeGreaterThan(0);
    await c.post(`/api/projects/${asked}/claude`, { do: 'cover' }); await change(asked, 'reproduce'); expect(await count('projects WHERE id=$1 AND ask_cover_at IS NULL', asked)).toBe(1);
    await s.db.query('UPDATE projects SET ask_cover_at=now() WHERE id=$1', [changed]); expect(await waiting()).toBe(before - 1);
  });
  test('what Claude had begun before the change is still taken', async () => {
    const id = await arranged('Begun Before'); expect(await c.post(`/api/projects/${id}/covers/start`)).toMatchObject({ started: true }); await change(id, 'reproduce'); await c.reach(id, 'awaiting_instrumental'); expect(await bring(id, [['from Claude.wav', wav(A.band({ again: true }))]])).toEqual({ versions: [1] }); const p = await c.reach(id, 'awaiting_review'); expect(p.covers).toHaveLength(1); expect(p.covers[0]).toMatchObject({ origin: 'import', status: 'ready', mixed_asset_id: null });
  });
  test('files that cannot be right are turned away at once, each with its own reason', async () => {
    const early = await add('Too Early', { workflow: 'reproduce' }), id = changed, parts = (await c.project(id)).parts, x = made(); await expect(send(early, [['mine.wav', wav(A.song)]])).rejects.toThrow(/mine\.wav is your own recording.*MP3 that ACE Music made/); await expect(send(id, [['Original Instrumental.flac', await file(parts.music.id)]])).rejects.toThrow(/Original Instrumental\.flac is a file that you downloaded here.*MP3 that ACE Music made/); await expect(send(id, [['notes.txt', Buffer.from('not audio at all')]])).rejects.toThrow(/notes\.txt/);
    await expect(bring(early, [['cover.wav', wav(A.song)]])).rejects.toMatchObject({ status: 409, message: expect.stringMatching(NO) }); expect(await count(`assets WHERE project_id=ANY($1) AND kind='import'`, [early, id])).toBe(0); await expect(c.post(`/api/projects/${id}/parts`)).rejects.toThrow(/split already/);
    expect(await send(id, [['new.mp3', x]])).toEqual({ versions: [1] }); await expect(send(id, [['new (1).mp3', x]])).rejects.toThrow('This file is version 1 already.'); expect((await c.project(id)).covers).toHaveLength(1); const v = await settled(id, 1); await expect(bring(id, [['music.wav', wav(A.music)]], { cover: v.id })).rejects.toThrow(/Version 1 was made for your own singer/);
    expect(await bring(id, [['Vocal.flac', await file(parts.voice.id)], ['Instrumental.mp3', made({ late: () => 0.1 })]])).toEqual({ versions: [2] }); // the halves of another song from ACE Music: a version of its own, not other music for version 1
  });
});
describe('a song that is finished', () => {
  test('a finished song stays finished while it is split, and keeps its version until another one is chosen', async () => {
    done = await finish('Finished Before'); const first = (await c.project(done)).cover_id, told = async () => (await c.get('/api/notifications')).items.filter((x: any) => x.title === 'Finished · Test Artist - Finished Before').length; expect(await told()).toBe(1);
    await change(done, 'reproduce'); await until('it is split', async () => { const p = await c.project(done); expect(p.status).toBe('completed'); return p.parts; }); expect(await send(done, [['new.mp3', made()]])).toEqual({ versions: [2] }); const two = await settled(done, 2); expect(await c.project(done)).toMatchObject({ status: 'completed', cover_id: first }); expect(await told()).toBe(1);
    await c.post(`/api/projects/${done}/covers/${two.id}/select`); await c.reach(done, 'awaiting_review'); await c.post(`/api/projects/${done}/covers/${two.id}/approve`); expect(await c.reach(done, 'completed')).toMatchObject({ cover_id: two.id });
  });
  test('if the split fails beside a finished song, the song stays finished, and it can be tried again', async () => {
    const id = await finish('Nobody Sings', A.music), failed = () => until('it has failed', async () => (await c.project(id)).jobs.find((j: any) => j.type === 'separate' && j.status === 'failed')); await change(id, 'reproduce'); const one = await failed(); expect(one.error).toMatch(/No singer is heard/); expect((await c.project(id)).status).toBe('completed');
    await c.post(`/api/projects/${id}/parts`); expect(await count(`jobs WHERE id=$1 AND status='dismissed'`, one.id)).toBe(1); expect((await failed()).id).not.toBe(one.id); const other = await arranged('The Other Way'); await expect(c.post(`/api/projects/${other}/parts`)).rejects.toThrow(/new arrangement/);
    await expect(send(other, [['new.mp3', made()]])).rejects.toThrow(/new arrangement/);
  });
  test('the version that the user opens comes first, and one that stopped for another reason goes on with the file it has', async () => {
    const id = done; await send(id, [['a.mp3', made({ late: () => 0.05 })], ['b.mp3', made({ late: () => 0.1 })]]); const [four, three] = (await c.project(id)).covers, spare = () => count(`jobs WHERE type='fit' AND payload->>'coverId'=$1 AND payload ? 'spare'`, four.id); expect([three.version_no, four.version_no, await spare()]).toEqual([3, 4, 1]); await c.post(`/api/projects/${id}/covers/${four.id}/select`); expect(await spare()).toBe(0);
    await s.db.query(`UPDATE jobs SET status='dismissed' WHERE type='fit' AND payload->>'coverId'=$1`, [four.id]); await s.db.query(`UPDATE covers SET status='failed', error='The server was short of memory.' WHERE id=$1`, [four.id]); await c.post(`/api/projects/${id}/covers/${four.id}/fetch-again`); expect(await settled(id, 4)).toMatchObject({ error: null, import: { name: 'b.mp3' } });
  });
});
