/** Several Claude chats and several workers on the same songs: nobody pays twice, nothing is lost, nothing gets stuck. */
import { afterAll, beforeAll, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ChildProcess } from 'node:child_process';
import { makeSong, writeWav } from './support/synth.ts';
import { chat, HOST, signIn } from './support/agent.ts';
import { Client, RIGHTS, sleep, startStudio, until, type Studio } from './support/studio.ts';

let s: Studio, c: Client, wav: Buffer, access: string, workers: ChildProcess[] = [];
beforeAll(async () => {
  s = await startStudio({ PAID_APIS: 'off', WORKER_IO: '3' }); workers = [s.startWorker(), s.startWorker()]; c = s.client(); await c.register(); access = await signIn(c);
  const song = makeSong({ bpm: 120, lead: 'voice', short: true }), f = join(s.dir, 'song.wav'); writeWav(f, song.L, song.R); wav = readFileSync(f);
  const cover = makeSong({ bpm: 120, stretch: 1.02, offset: 0.6, lead: 'keys', short: true }); writeWav(join(s.dir, 'c.wav'), cover.L, cover.R); const good = readFileSync(join(s.dir, 'c.wav'));
  for (let i = 0; i < 40; i++) s.net.files.set(`/93.184.216.34/${i}.wav`, [good, 'audio/wav']); s.net.files.set('/93.184.216.34/page', [Buffer.from('<html>Sign in</html>'), 'text/html']);
}, 60_000);
afterAll(async () => { await s?.stop(); });
// The first ones run at the same time on purpose: that is how the studio is used.
const waiting = async (title: string, extra: object = {}) => { const { id } = await c.post('/api/projects', { song: { title, artist: 'Test Artist' }, confirmed: true, rights: RIGHTS, ...extra }); await c.upload(`/api/projects/${id}/source`, wav, 'a.wav'); await c.reach(id, 'awaiting_cover'); return id as string; };
const status = (r: any) => r.versions.map((v: any) => (['splitting', 'ready'].includes(v.status) ? 'arrived' : v.status));

test.concurrent('two chats never make the same cover', async () => {
  const id = await waiting('Taken once'), a = await chat(s.url, access), b = await chat(s.url, access), both = await Promise.all([a('start_cover', { id }), b('start_cover', { id })]);
  expect(both.filter((x) => x.started)).toHaveLength(1); const won = both.find((x) => x.started), lost = both.find((x) => !x.started);
  expect((await fetch(won.recording.url)).status).toBe(200); expect(won.style).toMatch(/^Cinematic orchestral at 120 BPM/); expect(won.make).toMatch(/COVER/); expect(lost.recording).toBeUndefined(); expect(lost.why).toMatch(/another Claude chat/i);
  expect((await b('list_songs')).songs.map((x: any) => x.id)).not.toContain(id); const p = await c.reach(id, 'generating'); expect(p.status_note).toMatch(/Claude is making/); // the page says what is going on
  expect((await b('get_song', { id })).recording).toBeUndefined(); // reading about a song does not hand out what is needed to make it
  expect((await a('start_cover', { id, again: true })).started).toBe(true); // the chat that took it can carry on after an interruption
  const d = await a('deliver_cover', { id, audio_urls: [`${HOST}/0.wav`] }); expect(status(d)).toEqual(['arrived']); await c.reach(id, 'awaiting_review');
  const more = await b('start_cover', { id }); expect(more.started).toBe(false); expect(more.why).toMatch(/already has/); // no second cover by accident either
});

test.concurrent('a chat that gives up or vanishes frees the song', async () => {
  const id = await waiting('Given up'), a = await chat(s.url, access); await a('start_cover', { id }); await a('report_problem', { id, problem: 'ACE Music has no credits left.' });
  let p = await c.reach(id, 'awaiting_cover'); expect(p.status_note).toMatch(/no credits left/); expect((await a('list_songs')).songs.find((x: any) => x.id === id).note).toMatch(/no credits left/);
  await a('start_cover', { id }); await c.reach(id, 'generating'); await s.db.query(`UPDATE projects SET making_until=now()-interval '1 second' WHERE id=$1`, [id]); p = await c.reach(id, 'awaiting_cover'); expect(p.status_note).toMatch(/did not deliver/); // the hold ran out
  await a('start_cover', { id }); await c.post(`/api/projects/${id}/covers/release`); p = await c.reach(id, 'awaiting_cover'); expect(p.status_note).toMatch(/Ready for Claude/); // freed by the user on the page
  await a('deliver_cover', { id, audio_urls: [`${HOST}/1.wav`] }); await c.reach(id, 'awaiting_review'); // a late delivery is still taken
});

test.concurrent('one bad file does not stop the good one, in either order', async () => {
  const a = await chat(s.url, access);
  await Promise.all([[`${HOST}/page`, `${HOST}/2.wav`], [`${HOST}/3.wav`, `${HOST}/page`]].map(async (urls) => {
    const id = await waiting(`Mixed ${urls[0].slice(-4)}`), d = await a('deliver_cover', { id, audio_urls: urls }); expect(status(d).sort()).toEqual(['arrived', 'failed']); expect(d.versions.find((v: any) => v.status === 'failed').error).toMatch(/web page/);
    const p = await c.reach(id, 'awaiting_review'); expect(p.covers.find((x: any) => x.id === p.cover_id).status).toBe('ready');
  }));
}, 60_000);

test.concurrent('when no file works, the song waits for Claude again with the reason', async () => {
  const id = await waiting('None work'), a = await chat(s.url, access), d = await a('deliver_cover', { id, audio_urls: [`${HOST}/page`, `${HOST}/missing.wav`] }); expect(status(d)).toEqual(['failed', 'failed']); expect(d.next).toMatch(/fresh download links/);
  const p = await c.reach(id, 'awaiting_cover'); expect(p.status_note).toMatch(/web page|404/); expect((await a('list_songs')).songs.map((x: any) => x.id)).toContain(id);
  s.net.files.set('/93.184.216.34/missing.wav', s.net.files.get('/93.184.216.34/0.wav')!); await c.post(`/api/projects/${id}/covers/${p.covers[0].id}/fetch-again`); await c.reach(id, 'awaiting_review'); // the same link, tried again by the user
});

test.concurrent('a cover delivered to a paused song is fetched before its link expires', async () => {
  const id = await waiting('Paused'), a = await chat(s.url, access); await c.post('/api/projects/actions', { ids: [id], action: 'pause' }); await expect(a('start_cover', { id })).rejects.toThrow(/paused/);
  expect(status(await a('deliver_cover', { id, audio_urls: [`${HOST}/4.wav`] }))).toEqual(['arrived']); await until('paused again', async () => (await c.project(id)).status === 'paused'); await c.post('/api/projects/actions', { ids: [id], action: 'resume' }); await c.reach(id, 'awaiting_review');
});

test.concurrent('adding songs twice keeps one of each, and one bad row does not lose the others', async () => {
  const a = await chat(s.url, access), b = await chat(s.url, access), songs = [{ title: 'Once Only', artist: 'Someone' }, { title: 'once only', artist: 'SOMEONE' }, { title: 'Another' }], [x, y] = await Promise.all([a('add_songs', { songs }), b('add_songs', { songs })]);
  expect([...x.added, ...y.added].map((t: any) => t.title).sort()).toEqual(['Another', 'Once Only']); expect(x.already_there.length + y.already_there.length).toBe(4);
  expect((await s.db.query(`SELECT count(*)::int n FROM songs WHERE title ILIKE 'once only' OR title='Another'`)).rows[0].n).toBe(2);
});

test('six chats and three workers finish twelve songs, with a worker killed half-way', async () => {
  const ids = await Promise.all(Array.from({ length: 12 }, (_, i) => waiting(`Fleet ${i}`))), made = new Map<string, number>(), mine = new Set(ids); workers.push(s.startWorker()); let n = 10;
  const agent = async () => {
    const call = await chat(s.url, access);
    for (;;) { // what a careful chat does: take a waiting song, make it, deliver it
      const open = (await call('list_songs')).songs.filter((x: any) => mine.has(x.id)); if (!open.length) return;
      const t = await call('start_cover', { id: open[Math.floor(Math.random() * open.length)].id }); if (!t.started) continue;
      made.set(t.id, (made.get(t.id) ?? 0) + 1); await sleep(50 + Math.random() * 200); await call('deliver_cover', { id: t.id, audio_urls: [`${HOST}/${n++}.wav`, `${HOST}/${n++}.wav`] });
    }
  };
  const all = Promise.all(Array.from({ length: 6 }, agent)); const held = await until('work on the first worker', async () => (await s.db.query(`SELECT count(*)::int n FROM jobs WHERE status='running' AND type='cover' AND locked_by LIKE $1`, [`%-${workers[0].pid}-%`])).rows[0].n || null, 30);
  workers[0].kill('SIGKILL'); await s.db.query(`UPDATE jobs SET locked_until=now()+interval '2 seconds' WHERE status='running' AND locked_by LIKE $1`, [`%-${workers[0].pid}-%`]); expect(held).toBeGreaterThan(0); // the lease is a minute long; shortened for the test
  await all; for (const id of ids) { await c.reach(id, 'awaiting_review', 90); await until('both versions', async () => (await c.project(id)).covers.every((x: any) => x.status === 'ready'), 90); expect((await c.project(id)).covers).toHaveLength(2); }
  expect([...made.values()]).toEqual(Array(12).fill(1)); // each song was paid for once
  const files = await s.db.query(`SELECT count(*)::int n FROM assets WHERE kind='instrumental' AND project_id=ANY($1)`, [ids]); expect(files.rows[0].n).toBe(48); // 2 versions, each as MP3 and WAV: nothing stored twice
  expect((await s.db.query(`SELECT kind, meta FROM assets WHERE kind IN ('import','sung','voice') AND project_id=ANY($1)`, [ids])).rows).toEqual([]); // and nothing left over
  await until('the last jobs', async () => !(await s.db.query(`SELECT count(*)::int n FROM jobs WHERE status IN ('queued','running')`)).rows[0].n, 30); const bell = (await c.get('/api/notifications')).items.filter((x: any) => x.kind === 'awaiting_cover' && !x.read_at); expect(bell.length).toBeLessThan(4); // one line for many songs, not one each
}, 180_000);

test('a chat is told when nothing is running in the background', async () => {
  const id = await waiting('No worker'), a = await chat(s.url, access); for (const w of workers) w.kill('SIGKILL'); await s.db.query('DELETE FROM workers'); expect((await a('list_songs')).notice).toMatch(/worker is not running/);
  const d = await a('deliver_cover', { id, audio_urls: [`${HOST}/5.wav`] }); expect(status(d)).toEqual(['queued']); expect(d.next).toMatch(/worker is not running/); s.startWorker(); await c.reach(id, 'awaiting_review'); // and nothing was lost
}, 90_000);

test('only one person can take a studio that is open to its first user', async () => {
  const x = await startStudio({ SIGNUPS: 'first' }); try { const r = await Promise.allSettled(Array.from({ length: 8 }, () => x.client().register())); expect(r.filter((y) => y.status === 'fulfilled')).toHaveLength(1); expect((await x.db.query('SELECT count(*)::int n FROM users')).rows[0].n).toBe(1); } finally { await x.stop(); }
});
