/** Claude works without being asked: the studio starts a task in the user's own Claude account, and that chat fetches its work here. */
import { afterAll, beforeAll, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeSong, writeWav } from './support/synth.ts';
import { chat, HOST, signIn } from './support/agent.ts';
import { Client, RIGHTS, sleep, startStudio, until, type Studio } from './support/studio.ts';

const ADDRESS = 'https://api.anthropic.com/v1/claude_code/routines/trig_01Test/fire', TOKEN = `sk-ant-oat01-${'k'.repeat(40)}wxyz`;
let s: Studio, c: Client, claude: Awaited<ReturnType<typeof chat>>, ids: string[] = [];
const NAMES = ['Patience', 'By itself', 'First of two', 'Second of two', 'Damaged', 'No credits', 'Silence', 'Written before', 'Written by hand'];
beforeAll(async () => {
  s = await startStudio({ PAID_APIS: 'off' }); s.startWorker(); s.net.claude.token = TOKEN; c = s.client(); await c.register(); claude = await chat(s.url, await signIn(c));
  const song = makeSong({ bpm: 120, lead: 'voice', short: true }), f = join(s.dir, 'song.wav'); writeWav(f, song.L, song.R); const wav = readFileSync(f);
  const cover = makeSong({ bpm: 120, stretch: 1.02, offset: 0.6, lead: 'keys', short: true }); writeWav(join(s.dir, 'c.wav'), cover.L, cover.R); for (let i = 0; i < 20; i++) s.net.files.set(`/93.184.216.34/${i}.wav`, [readFileSync(join(s.dir, 'c.wav')), 'audio/wav']);
  const made: string[] = []; for (const title of NAMES) made.push((await c.post('/api/projects', { song: { title, artist: 'Test Artist' }, confirmed: true, rights: RIGHTS })).id); // one after the other: the queue goes by the order in which they came
  ids = await Promise.all(made.map(async (id) => { await c.upload(`/api/projects/${id}/source`, wav, 'a.wav'); await c.reach(id, 'awaiting_cover'); await act(id, 'pause'); return id; }));
}, 90_000);
afterAll(async () => { await s?.stop(); });
const act = (id: string, action: string) => c.post('/api/projects/actions', { ids: [id], action }), song = (title: string) => ids[NAMES.indexOf(title)], ready = async (title: string) => { await act(song(title), 'resume'); await c.reach(song(title), 'awaiting_cover'); return song(title); };
const state = () => c.get('/api/claude'), next = (ace_music = true) => claude('next_task', { ace_music }), chats = () => s.net.claude.chats.length, ask = (id: string, what: string) => c.post(`/api/projects/${id}/claude`, { do: what });
const opened = (n: number) => until(`chat no. ${n}`, async () => { expect(chats()).toBeLessThanOrEqual(n); return chats() === n && (await state()).run?.url; }, 8), quiet = async () => { const n = chats(); await sleep(700); expect(chats()).toBe(n); }; // the worker looks every quarter of a second
let file = 0; const deliver = (id: string) => claude('deliver_cover', { id, audio_urls: [`${HOST}/${file++}.wav`] });
const shift = (set: string) => s.db.query(`UPDATE claude_work SET ${set}`);

test('the key of a task is checked, never shown again, and tried out once', async () => {
  const before = await state(); expect(before).toMatchObject({ task: null, on: false, perDay: 3, left: 3, problem: null, run: null, worked: null }); expect(before.prompt).toMatch(/next_task/); expect(before.prompt).toMatch(/credits/);
  await expect(c.put('/api/claude', { on: true, agreed: true })).rejects.toThrow(/connect/i); await expect(ask(song('Patience'), 'cover')).rejects.toMatchObject({ status: 409 });
  await expect(c.put('/api/claude', { address: ADDRESS.replace('api.anthropic.com', 'evil.example'), token: TOKEN })).rejects.toThrow(/address/i); await expect(c.put('/api/claude', { address: `https://evil.example/?u=${ADDRESS}`, token: 'nothing' })).rejects.toThrow(/token/i);
  await expect(c.put('/api/claude', { address: ADDRESS, token: `sk-ant-api03-${'x'.repeat(40)}` })).rejects.toThrow(/paid/i); expect((await state()).task).toBeNull();
  await c.put('/api/claude', { address: ADDRESS, token: `Bearer ${TOKEN}` }); const url = await opened(1), now = await state(); expect(url).toBe(s.net.claude.chats[0]); expect(now).toMatchObject({ task: { hint: '…wxyz' }, on: false, worked: null, run: { seen: false } });
  const t = await next(); expect(t.task).toBeNull(); expect(await state()).toMatchObject({ run: null, problem: null, wait: null }); expect((await state()).worked).toBeTruthy(); await quiet();
  const seen = JSON.stringify([await state(), await c.get('/api/status'), await c.get('/api/usage'), (await s.db.query('SELECT * FROM user_secrets')).rows, (await s.db.query('SELECT * FROM audit_log')).rows]) + s.logs(); expect(seen).not.toContain(TOKEN); expect(seen).not.toContain('k'.repeat(20));
});

test('with the switch off nothing starts by itself, and one click starts one song', async () => {
  const id = await ready('Patience'); await quiet(); const no = await next(); expect(no.task).toBeNull(); expect(no.next).toMatch(/1 song.*wait for a yes/is); expect((await c.project(id)).status).toBe('awaiting_cover');
  await ask(id, 'cover'); await opened(2); const t = await next(); expect(t).toMatchObject({ task: 'cover', started: true, id, title: 'Patience' }); expect(t.recording.url).toMatch(/^http/); expect(t.style).toBeTruthy();
  const steps = t.steps.join('\n'), order = ['save_details', 'upload_audio', 'include_score', 'create_song', 'download_song', 'deliver_cover', 'next_task'].map((x) => steps.indexOf(x)); expect(order.every((x, i) => x > (order[i - 1] ?? -1)), steps).toBe(true); // the research comes first, and the next piece of work last
  const p = await c.reach(id, 'generating'); expect(p.making_until).toBeTruthy(); expect((await state()).run).toMatchObject({ seen: true }); await claude('save_details', { id, year: 1971, songwriters: 'A. Writer', about: 'A song about waiting.' }); await deliver(id);
  expect((await next()).task).toBeNull(); expect((await state()).run).toBeNull(); await quiet(); expect(chats()).toBe(2); await c.reach(id, 'awaiting_review');
});

test('switched on, a song that is ready is made without a word from the user', async () => {
  await expect(c.put('/api/claude', { on: true })).rejects.toThrow(/credits/); await c.put('/api/claude', { on: true, agreed: true, perDay: 2 }); expect(await state()).toMatchObject({ on: true, perDay: 2, left: 2, waiting: 0 }); await quiet();
  const id = await ready('By itself'); await opened(3); expect((await c.get('/api/notifications')).items.filter((n: any) => n.project_id === id && n.kind === 'awaiting_cover' && !n.read_at && +new Date(n.created_at) > Date.now() - 5000)).toEqual([]); // nothing for the user to do
  const t = await next(); expect(t).toMatchObject({ task: 'cover', id }); await deliver(id); expect((await next()).task).toBeNull(); expect((await state()).left).toBe(1); await quiet();
});

test('no more songs in a day than the user allowed, except those the user asks for', async () => {
  const a = await ready('First of two'); await opened(4); const b = await ready('Second of two'); expect((await next()).id).toBe(a); await deliver(a); const t = await next(); expect(t.task).toBeNull(); expect(t.next).toMatch(/today/); await quiet();
  const st = await state(); expect(st.left).toBe(0); const h = (+new Date(st.next) - Date.now()) / 3600_000; expect(h).toBeGreaterThan(23.9); expect(h).toBeLessThan(24.1); expect((await c.project(b)).status).toBe('awaiting_cover');
  await ask(b, 'cover'); await opened(5); expect((await next()).id).toBe(b); await deliver(b); expect((await next()).task).toBeNull(); await c.put('/api/claude', { perDay: 10 }); expect((await state()).left).toBe(8); // the one that was asked for does not count
});

test('a cover that cannot be made is not tried again by itself, and its page says why', async () => {
  const id = await ready('Damaged'); await opened(6); expect((await next()).id).toBe(id); await claude('report_problem', { id, problem: 'The recording is damaged.' }); expect((await next()).task).toBeNull(); await quiet();
  const p = await c.project(id); expect(p.status).toBe('awaiting_cover'); expect(p.status_note).toMatch(/recording is damaged/); expect((await state()).problem).toBeNull();
  await ask(id, 'cover'); await opened(7); expect((await next()).id).toBe(id); await deliver(id); expect((await next()).task).toBeNull();
});

test('without credits everything stops, until the user says go on', async () => {
  const id = await ready('No credits'); await opened(8); expect((await next()).id).toBe(id); const r = await claude('report_problem', { id, problem: 'ACE Music has too few credits.', stop: true }); expect(r.next).toMatch(/stop here/i);
  const st = await state(); expect(st.problem).toMatch(/too few credits/); expect(st.run).toBeNull(); const p = await c.reach(id, 'awaiting_cover'); expect(p.status_note).not.toMatch(/credits/); // it is not this song that failed
  const no = await next(); expect(no.task).toBeNull(); expect(no.next).toMatch(/too few credits/); await quiet(); expect((await c.get('/api/notifications')).items.filter((x: any) => /too few credits/.test(x.body))).toHaveLength(1); // a song made before may still finish after it
  await c.post('/api/claude/go'); await opened(9); expect((await state()).problem).toBeNull(); expect((await next()).id).toBe(id); await deliver(id); expect((await next()).task).toBeNull();
});

test('when Claude refuses a start, the page says what to do, and only a passing trouble is tried again', async () => {
  const id = song('By itself'), k = s.net.claude, stopped = (re: RegExp) => until('the reason', async () => { const p = (await state()).problem; return p && (expect(p).toMatch(re), true); }); k.calls = 0;
  k.refuse.push([401, 'authentication_error']); await ask(id, 'research'); await stopped(/token/i); await quiet(); expect(k.calls).toBe(1);
  k.refuse.push([400, 'invalid_request_error']); await c.post('/api/claude/go'); await stopped(/switched off/i); k.refuse.push([404, 'not_found_error']); await c.post('/api/claude/go'); await stopped(/no longer/i); expect(k.calls).toBe(3);
  k.refuse.push([429, 'rate_limit_error', { 'retry-after': '3600' }]); await c.post('/api/claude/go'); const w = await until('the wait', async () => (await state()).wait); expect((+new Date(w.until) - Date.now()) / 60_000).toBeGreaterThan(58); expect(w.why).toBeTruthy(); expect((await state()).problem).toBeNull(); await quiet();
  k.refuse.push([529, 'overloaded_error']); await shift('next_at=now()'); await until('a later try', async () => k.calls === 5); expect((await state()).problem).toBeNull(); await shift('next_at=now()'); await opened(10); // research that was asked for needs no ACE Music
  const t = await next(false); expect(t).toMatchObject({ task: 'research', id, title: 'By itself' }); expect(t.steps.join(' ')).toMatch(/save_details/); expect(t.recording).toBeUndefined(); await claude('save_details', { id, album: 'Found' }); expect((await next()).task).toBeNull(); expect((await c.project(id)).status).not.toBe('generating');
});

test('a chat that never reports in is noticed, and a late one is welcome', async () => {
  const id = await ready('Silence'); await opened(11); await shift(`run_at=now()-interval '20 minutes'`); await until('the wait', async () => (await state()).wait); expect((await state()).problem).toBeNull(); await quiet(); await shift('next_at=now()'); await opened(12);
  await shift(`run_at=now()-interval '20 minutes'`); const st = await until('the reason', async () => { const x = await state(); return x.problem && x; }); expect(st.problem).toMatch(/did not report/i); expect(st.chat).toBe(s.net.claude.chats[11]); await quiet(); // two are enough: every start uses some of the user's plan
  expect((await next()).id).toBe(id); expect((await state()).problem).toBeNull();
  await s.db.query(`UPDATE projects SET making_until=now()-interval '1 second' WHERE id=$1`, [id]); await c.reach(id, 'awaiting_cover'); expect((await c.project(id)).status_note).toMatch(/did not deliver/); await quiet();
});

test('a chat without ACE Music takes no cover, and the page says what is missing', async () => {
  const id = song('Silence'); await ask(id, 'cover'); await opened(13); const t = await next(false); expect(t.task).toBeNull(); expect((await state()).problem).toMatch(/ACE Music.*connector/is); expect((await c.project(id)).status).toBe('awaiting_cover'); await quiet();
  await c.post('/api/claude/go'); await opened(14); expect((await next()).id).toBe(id); await deliver(id); await shift(`seen_at=now()-interval '15 minutes'`); await until('the end of a quiet chat', async () => !(await state()).run); expect(await state()).toMatchObject({ problem: null, wait: null }); // it did its work and only forgot to say goodbye
});

test('a wish can be taken back, other accounts have their own, and without the key nothing starts', async () => {
  const id = song('Patience'), other = s.client(); await other.register(); expect(await other.get('/api/claude')).toMatchObject({ task: null, on: false }); await expect(other.post(`/api/projects/${id}/claude`, { do: 'cover' })).rejects.toMatchObject({ status: 404 });
  await shift(`next_at=now()+interval '1 hour', note='Later.'`); await s.db.query(`UPDATE claude_work SET problem='Held.', problem_kind='work'`); await ask(id, 'cover'); expect((await c.project(id)).ask_cover_at).toBeTruthy(); await ask(id, 'nothing'); expect((await c.project(id)).ask_cover_at).toBeNull(); await c.post('/api/claude/go'); await quiet();
  await c.call('DELETE', '/api/claude'); expect(await state()).toMatchObject({ task: null, on: false }); await expect(ask(id, 'cover')).rejects.toMatchObject({ status: 409 }); await quiet();
});

test('the list of what waits for the user leaves out what Claude does by itself', async () => {
  const yours = async () => (await c.get('/api/projects?status=awaiting_cover&yours=1')).items.map((p: any) => p.id), id = await ready('Written by hand'); expect(await yours()).toContain(id);
  await c.put('/api/claude', { address: ADDRESS, token: TOKEN }); await opened(15); await next(); expect(await yours()).toContain(id); await shift(`next_at=now()+interval '1 hour', note='Later.'`);
  await c.put('/api/claude', { on: true, agreed: true }); await shift(`next_at=now()+interval '1 hour'`); expect(await yours()).not.toContain(id); expect((await c.get(`/api/projects?status=awaiting_cover`)).items.map((p: any) => p.id)).toContain(id); // it is still in every other list
  await s.db.query(`UPDATE projects SET maker_note='It failed.' WHERE id=$1`, [id]); expect(await yours()).toContain(id); await s.db.query(`UPDATE projects SET maker_note=NULL WHERE id=$1`, [id]); await s.db.query(`UPDATE claude_work SET problem='Held.', problem_kind='work'`); expect(await yours()).toContain(id); // now it needs the user
  await c.call('DELETE', '/api/claude');
});

test('when the user says that Claude has stopped, the song waits for a click, and the next chat may start at once', async () => {
  const id = song('Written by hand'), gone = (x: string) => c.post(`/api/projects/${x}/covers/release`); await c.put('/api/claude', { address: ADDRESS, token: TOKEN }); await opened(16); await next(); await c.put('/api/claude', { on: true, agreed: true, perDay: 20 }); await opened(17); expect((await next()).id).toBe(id);
  await gone(id); const p = await c.reach(id, 'awaiting_cover'); expect(p.status_note).toMatch(/stopped/i); expect(p.by_itself).toBe(false); expect((await state()).run).toBeNull(); await quiet(); // another start would use credits again, and the user did not ask for that
  await ask(id, 'cover'); await opened(18); expect((await next()).id).toBe(id); await deliver(id); const q = await c.reach(id, 'awaiting_review');
  await s.db.query(`UPDATE projects SET maker_note='Claude could not make another version.' WHERE id=$1`, [id]); await gone(id); const r = await c.project(id); expect(r.maker_note).toBeNull(); expect(r.status).toBe(q.status); // read and put away
  await c.call('DELETE', '/api/claude');
});

test('an arrangement the studio wrote for an instrumental is written anew, in the same direction; the words of others stay', async () => {
  const old = 'Instrumental. Cinematic orchestra reinterpretation at about 120 BPM in C major; calm. The guide melody is played by horn and violins.', write = (id: string, author: string) => s.db.query(`UPDATE prompts SET name='Cinematic orchestra', caption=$2, exclusions='vocals, choir words, spoken word', author=$3 WHERE project_id=$1`, [id, old, author]);
  const a = song('Written before'), b = song('Written by hand'); await write(a, 'studio'); await write(b, 'user'); s.startWorker(); const pr = async (id: string) => (await c.project(id)).prompts[0];
  const now = await until('the new text', async () => { const x = await pr(a); return x.caption !== old && x; }); expect(now.name).toBe('Cinematic orchestra'); expect(now.caption).toMatch(/orchestra/i); expect(now.caption).toMatch(/played live by session musicians/i); expect(now.caption + now.exclusions).not.toMatch(/instrumental|vocals/i); expect(now.author).toBe('studio');
  expect((await pr(b)).caption).toBe(old);
});
