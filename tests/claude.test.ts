/** Covers made by Claude through the connector. Uses the official MCP client library, in both protocol generations Claude may speak. */
import { afterAll, beforeAll, expect, test } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { Client as Mcp, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { makeSong, words, writeWav } from './support/synth.ts';
import { phrase, type Sung } from './support/singer.ts';
import { Client, RIGHTS, startStudio, until, type Studio } from './support/studio.ts';
import { tagged } from './support/tags.ts';
import { writeSung } from './support/tiny-models.ts';

const CALLBACK = 'https://claude.ai/api/mcp/auth_callback', HOST = 'https://93.184.216.34'; // a public address, answered by the stand-in
const SUNG = '[Verse 1]\nMorning light is moving\n\n[Interlude]\n\n[Chorus]\nGolden rivers carry home';
let s: Studio, c: Client, wav: Buffer, app: string, tokens: any, mcp: Mcp, id: string;
beforeAll(async () => {
  s = await startStudio({ PAID_APIS: 'off', SIGNUPS: 'first', ANTHROPIC_API_KEY: 'must-be-ignored' }); s.startWorker(); c = s.client(); await c.register();
  const song = makeSong({ bpm: 120, lead: 'voice', short: true }), f = join(s.dir, 'song.wav'); writeWav(f, song.L, song.R); wav = readFileSync(f);
  const cover = makeSong({ bpm: 120, stretch: 1.02, offset: 0.6, lead: 'keys', short: true }); writeWav(join(s.dir, 'c.wav'), cover.L, cover.R); execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', join(s.dir, 'c.wav'), join(s.dir, 'c.mp3')]);
  const WORDS: Sung[] = [...phrase(6, 'morning light is moving'), ...phrase(24, 'golden rivers carry home')]; writeSung(join(s.dir, 'sung.wav'), 40, WORDS); execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', join(s.dir, 'sung.wav'), '-id3v2_version', '0', '-b:a', '192k', join(s.dir, 'sung.mp3')]);
  s.net.files.set('/93.184.216.34/sung.wav', [readFileSync(join(s.dir, 'sung.wav')), 'audio/wav']); s.net.files.set('/93.184.216.34/sung.mp3', [tagged(readFileSync(join(s.dir, 'sung.mp3')), { title: 'x', lyrics: SUNG }), 'audio/mpeg']);
  s.net.files.set('/93.184.216.34/one.wav', [readFileSync(join(s.dir, 'c.wav')), 'audio/wav']); s.net.files.set('/93.184.216.34/two.mp3', [readFileSync(join(s.dir, 'c.mp3')), 'audio/mpeg']); s.net.files.set('/93.184.216.34/page', [Buffer.from('<html>Sign in</html>'), 'text/html']);
}, 60_000);
afterAll(async () => { await mcp?.close().catch(() => {}); await s?.stop(); });
const form = (b: Record<string, string>) => fetch(`${s.url}/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(b) });
const VERIFIER = 'v'.repeat(50), ask = (o = {}) => ({ client_id: app, redirect_uri: CALLBACK, response_type: 'code', code_challenge: createHash('sha256').update(VERIFIER).digest('base64url'), code_challenge_method: 'S256', state: 'st', resource: `${s.url}/mcp`, ...o });
const use = async (name: string, args: object = {}) => { const r: any = await mcp.callTool({ name, arguments: args as any }), t = r.content[0].text; if (r.isError) throw new Error(t); return JSON.parse(t); };
const connect = async (access: string, options = {}) => { const m = new Mcp({ name: 'test', version: '1' }, options); await m.connect(new StreamableHTTPClientTransport(new URL(`${s.url}/mcp`), { requestInit: { headers: { authorization: `Bearer ${access}` } } })); return m; };

test('the studio closes after its owner has registered, and ignores paid keys', async () => {
  await expect(s.client().register()).rejects.toMatchObject({ status: 403 }); const st = await c.get('/api/status'); expect(st).toMatchObject({ paidApis: false, claude: false, claudeConnected: false, ace: { ready: false } }); expect(st.mcpUrl).toBe(`${s.url}/mcp`);
  await expect(c.put('/api/secrets/ace', { key: 'ace_test_key' })).rejects.toMatchObject({ status: 403 });
});

test('Claude connects with OAuth and cannot be impersonated', async () => {
  const no = await fetch(`${s.url}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }); expect(no.status).toBe(401); const meta = no.headers.get('www-authenticate')!.match(/resource_metadata="([^"]+)"/)![1];
  const res = await (await fetch(meta)).json() as any; expect(res.resource).toBe(`${s.url}/mcp`); const as = await (await fetch(`${res.authorization_servers[0]}/.well-known/oauth-authorization-server`)).json() as any; expect(as.code_challenge_methods_supported).toEqual(['S256']);
  const reg = (redirect_uris: string[]) => fetch(as.registration_endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'Claude', redirect_uris, token_endpoint_auth_method: 'none' }) }); expect((await reg(['http://evil.example/cb'])).status).toBe(400); const r = await reg([CALLBACK]); expect(r.status).toBe(201); app = ((await r.json()) as any).client_id;
  await expect(s.client().get(`/api/apps/request?${new URLSearchParams(ask())}`)).rejects.toMatchObject({ status: 401 }); await expect(c.post('/api/apps/answer', { ...ask({ redirect_uri: 'https://evil.example/cb' }), allow: true })).rejects.toThrow(/does not recognise/);
  expect(await c.get(`/api/apps/request?${new URLSearchParams(ask())}`)).toEqual({ name: 'Claude', returnsTo: 'claude.ai' }); expect(new URL((await c.post('/api/apps/answer', { ...ask(), allow: false })).redirect).searchParams.get('error')).toBe('access_denied');
  const code = async () => { const u = new URL((await c.post('/api/apps/answer', { ...ask(), allow: true })).redirect); expect(u.searchParams.get('state')).toBe('st'); return u.searchParams.get('code')!; }, swap = (k: string, v = VERIFIER) => form({ grant_type: 'authorization_code', code: k, client_id: app, redirect_uri: CALLBACK, code_verifier: v });
  const stolen = await code(); expect((await swap(stolen, 'x'.repeat(50))).status).toBe(400); expect((await swap(stolen)).status).toBe(400); // a failed try also burns the code
  const k = await code(), ok = await swap(k); expect(ok.status).toBe(200); tokens = await ok.json(); expect((await swap(k)).status).toBe(400);
  const next = await (await form({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: app })).json() as any; expect(next.refresh_token).not.toBe(tokens.refresh_token); tokens = next; await expect((await form({ grant_type: 'refresh_token', refresh_token: 'nope', client_id: app })).json()).resolves.toMatchObject({ error: 'invalid_grant' });
  expect((await fetch(`${s.url}/api/me`, { headers: { authorization: `Bearer ${tokens.access_token}` } })).status).toBe(401); expect((await fetch(`${s.url}/api/me`, { headers: { 'x-kcs-inside': 'guess.1' } })).status).toBe(401);
  for (const mode of ['legacy', { pin: '2026-07-28' }]) { const m = await connect(tokens.access_token, { versionNegotiation: { mode } }); expect((await m.listTools()).tools.map((t) => t.name).sort()).toEqual(['add_songs', 'deliver_cover', 'get_song', 'list_songs', 'next_task', 'render_video', 'report_problem', 'save_arrangement', 'save_details', 'save_lyrics', 'start_cover']); await m.close(); }
  mcp = await connect(tokens.access_token); expect(mcp.getInstructions()).toMatch(/ACE Music/); expect((await c.get('/api/status')).claudeConnected).toBe(true);
});

test('a waiting song is briefed, made and delivered, and nothing goes to the paid API', async () => {
  ({ id } = await c.post('/api/projects', { song: { title: 'River Song', artist: 'Test Artist' }, confirmed: true })); await expect(use('start_cover', { id })).rejects.toThrow(/recording and confirm your rights/); expect((await use('list_songs')).total).toBe(0);
  await c.upload(`/api/projects/${id}/source`, wav, 'my song.wav'); await c.post(`/api/projects/${id}/rights`, RIGHTS); await c.reach(id, 'awaiting_cover'); const l = await use('list_songs'); expect(l.songs).toMatchObject([{ id, title: 'River Song', status: 'awaiting_cover' }]);
  await use('save_arrangement', { id, name: 'Nylon', style: 'Solo nylon guitar, gentle, opening out in the chorus.' }); expect((await use('get_song', { id })).arrangement.name).toBe('Nylon'); const b = await use('start_cover', { id }); expect(b.measured).toMatchObject({ tempo_bpm: 120, key: 'C major' });
  expect(b.make).toMatch(/COVER of this recording/); expect(b.make).toMatch(/not a new song/i); const steps = b.steps.join('\n'), order = ['upload_audio', 'include_score', 'create_song', 'download_song', 'deliver_cover'].map((x) => steps.indexOf(x)); expect(order.every((x, i) => x > (order[i - 1] ?? -1)), steps).toBe(true); // the real tools of ACE Music, in the order they are needed
  expect(b.style).toMatch(/nylon/); expect(b.style).not.toMatch(/instrumental|no vocals/i); expect(b.style.length).toBeLessThanOrEqual(920); expect(b.recording).toMatchObject({ name: 'Test Artist - River Song.wav', seconds: Math.round((wav.length - 44) / 176_400) }); expect(b.recording.ace_id).toBeUndefined(); expect(b.lyrics_to_sing).toBeUndefined();
  const got = await fetch(b.recording.url); expect(Buffer.from(await got.arrayBuffer()).equals(wav)).toBe(true); expect((await fetch(b.recording.url.replace(/\/link\/recording\/./, '/link/recording/A'))).status).toBe(404); expect((await fetch(b.deliver.upload_url.replace('/cover/', '/recording/'))).status).toBe(404);
  const d = await use('deliver_cover', { id, audio_urls: [`${HOST}/one.wav?sig=1`, `${HOST}/two.mp3`] }); expect(d.versions.map((x: any) => x.version)).toEqual([1, 2]); expect(d.versions.every((x: any) => ['splitting', 'ready'].includes(x.status))).toBe(true); expect((await use('deliver_cover', { id, audio_urls: [`${HOST}/one.wav?sig=2`] })).versions).toMatchObject([{ version: 1 }]); // sent twice, kept once
  await until('both versions', async () => (await use('get_song', { id })).versions_so_far.every((x: any) => x.status === 'ready'));
  await c.reach(id, 'awaiting_review'); const p = await c.project(id); expect(p.covers.map((x: any) => x.status)).toEqual(['ready', 'ready']); const v1 = p.covers[1]; expect(p.cover_id).toBe(v1.id); expect(v1.lossless_asset_id).toBeTruthy(); expect(p.covers[0].lossless_asset_id).toBeNull(); expect(v1.qc.verdict).not.toBe('fail');
  const mp3 = await c.raw('GET', `/api/assets/${v1.mp3_asset_id}/file?download`); expect(mp3.headers.get('content-disposition')).toContain('Test Artist - River Song - Instrumental Cover.mp3'); expect(mp3.headers.get('content-type')).toBe('audio/mpeg');
  expect(s.ace.posts).toHaveLength(0); expect(s.ace.uploads).toHaveLength(0);
});

test('lyrics are timed to the delivered cover, and a later version does not replace the approved one', async () => {
  const p = await c.project(id); await c.post(`/api/projects/${id}/covers/${p.cover_id}/approve`); await c.reach(id, 'awaiting_lyrics'); await c.put(`/api/projects/${id}/lyrics`, { body: `[Verse]\n${words(8).slice(0, 4).join('\n')}\n\n[Chorus]\n${words(8).slice(4).join('\n')}`, rightsConfirmed: true, version: 0 }); await c.reach(id, 'ready_to_render');
  const b = await use('start_cover', { id, again: true }), up = await fetch(b.deliver.upload_url, { method: 'PUT', headers: { 'content-type': 'audio/wav' }, body: new Uint8Array(readFileSync(join(s.dir, 'c.wav'))) }); expect(up.status).toBe(200); expect(await up.json()).toEqual({ versions: [3] });
  await until('version 3', async () => (await c.project(id)).covers[0].status === 'ready'); const after = await c.reach(id, 'ready_to_render'); expect(after.cover_id).toBe(p.cover_id); expect((await s.db.query(`SELECT count(*)::int n FROM assets WHERE kind='import'`)).rows[0].n).toBe(0);
  await c.upload(`/api/projects/${id}/covers/import`, readFileSync(join(s.dir, 'c.mp3')), 'by hand.mp3'); await until('version 4', async () => (await c.project(id)).covers[0].version_no === 4 && (await c.project(id)).covers[0].status === 'ready');
});

test('a finished song does not take the place of a new one with the same name', async () => {
  const old = await c.project(id); await c.patch(`/api/projects/${id}/song`, { title: 'River Song - Karaoke Cover' }); const fresh = (await c.post('/api/projects', { song: { title: 'River Song', artist: 'Test Artist' }, confirmed: true, rights: RIGHTS })).id; await c.upload(`/api/projects/${fresh}/source`, wav, 'my song.wav'); await c.reach(fresh, 'awaiting_cover');
  const found = await use('list_songs', { search: 'river song' }); expect(found.songs.map((x: any) => x.id).sort()).toEqual([id, fresh].sort()); expect(found.next).toMatch(/waits for a cover.*unless the user/s); expect((await use('list_songs')).next).not.toMatch(/Several songs/); // only the waiting one is in that list
  const r = await use('start_cover', { id }); expect(r.started).toBe(false); expect(r.why).toMatch(/another song of the same name waits/i); expect(r.take_instead).toMatchObject({ id: fresh, title: 'River Song' }); expect((await c.project(fresh)).making_until).toBeNull(); // told, not taken
  const again = await use('start_cover', { id, again: true }); expect(again.started).toBe(true); expect(again.notice).toMatch(/same name waits/); expect(again.notice).toContain(fresh); await use('report_problem', { id, problem: 'It was the wrong song.' });
  const right = await use('start_cover', { id: fresh }); expect(right).toMatchObject({ started: true, id: fresh }); expect(right.notice).toBeUndefined(); await use('report_problem', { id: fresh, problem: 'Only a test.' }); await c.call('DELETE', `/api/projects/${fresh}`);
  const alone = await use('start_cover', { id }); expect(alone.why).toMatch(/already has a cover. Leave it/); expect(alone.take_instead).toBeUndefined(); await c.patch(`/api/projects/${id}/song`, { title: old.song.title });
});

test('a sung cover: its words come along, its recording is uploaded only once, and nobody waits for the singer to be taken out', async () => {
  const { id: x } = await c.post('/api/projects', { song: { title: 'Golden Rivers', artist: 'Test Artist' }, confirmed: true, rights: RIGHTS }); await c.upload(`/api/projects/${x}/source`, wav, 'c.wav'); await c.reach(x, 'awaiting_cover'); await use('start_cover', { id: x });
  const d = await use('deliver_cover', { id: x, audio_urls: [`${HOST}/sung.wav`], lyrics_url: `${HOST}/sung.mp3`, upload_id: 'so_0123456789abcdef' }); expect(d.versions).toMatchObject([{ version: 1, status: 'splitting', seconds: 40 }]); expect(d.next).toMatch(/takes the singer out/); expect(d.next).toMatch(/do not have to wait/i);
  const p = await c.reach(x, 'awaiting_review'); expect(p.covers[0]).toMatchObject({ split_by: 'studio', words: SUNG }); const g = await use('get_song', { id: x }); expect(g.versions_so_far).toMatchObject([{ version: 1, status: 'ready' }]); expect(g.lyrics).toMatch(/to be checked/); expect(JSON.stringify(g)).not.toMatch(/Golden rivers carry/); // the words themselves stay out of the chat
  const again = await use('start_cover', { id: x, again: true }); expect(again.recording.ace_id).toBe('so_0123456789abcdef'); expect(again.steps.join(' ')).toMatch(/already has the recording/); expect(again.steps.join(' ')).not.toMatch(/upload_audio/); expect(again.lyrics_to_sing).toBeUndefined(); // words that nobody has checked are heard anew
  await use('report_problem', { id: x, problem: 'Only looking.' }); await c.put(`/api/projects/${x}/lyrics`, { body: SUNG.replace('carry', 'bring us'), rightsConfirmed: true, version: p.lyrics.version }); expect((await use('start_cover', { id: x, again: true })).lyrics_to_sing).toContain('Golden rivers bring us home');
});

test('words that were forgotten can be sent afterwards, without a second version', async () => {
  const { id: x } = await c.post('/api/projects', { song: { title: 'Forgotten Words', artist: 'Test Artist' }, confirmed: true, rights: RIGHTS }); await c.upload(`/api/projects/${x}/source`, wav, 'e.wav'); await c.reach(x, 'awaiting_cover');
  const d = await use('deliver_cover', { id: x, audio_urls: [`${HOST}/sung.wav?v=1`] }); expect(d.words).toMatch(/missing.*mp3.*lyrics_url/is); await c.reach(x, 'awaiting_review'); expect((await c.project(x)).lyrics).toBeNull();
  const e = await use('deliver_cover', { id: x, audio_urls: [`${HOST}/sung.wav?v=2`], lyrics_url: `${HOST}/sung.mp3` }); expect(e.versions).toMatchObject([{ version: 1, status: 'ready' }]); expect(e.words).toBeUndefined(); const p = await c.project(x); expect(p.covers).toHaveLength(1); expect(p.covers[0].words).toBe(SUNG); expect(p.lyrics).toMatchObject({ body: SUNG, source: 'sung', reviewed: false });
});

test('Claude looks up the details of a song and writes words that the user asked for; the user confirms them', async () => {
  const { id: x } = await c.post('/api/projects', { song: { title: 'golden rvers', artist: '' }, confirmed: true, rights: RIGHTS }); await c.upload(`/api/projects/${x}/source`, wav, 'd.wav'); await c.reach(x, 'awaiting_cover');
  await use('save_details', { id: x, title: 'Golden Rivers', artist: 'Test Artist', album: 'Waterways', year: 1971, genre: 'Folk', songwriters: 'A. Writer, B. Poet', about: 'A song about going home.', links: ['https://example.org/golden-rivers'] });
  let p = await c.project(x); expect(p).toMatchObject({ name: 'Test Artist - Golden Rivers', song: { title: 'Golden Rivers', artist: 'Test Artist', album: 'Waterways', year: 1971, genre: 'Folk', writers: 'A. Writer, B. Poet', about: 'A song about going home.', links: ['https://example.org/golden-rivers'] } }); expect(p.song.confirmed_at).toBeTruthy();
  await use('save_details', { id: x, year: 1972 }); expect((await c.project(x)).song).toMatchObject({ title: 'Golden Rivers', year: 1972, album: 'Waterways' }); expect((await use('get_song', { id: x })).details).toMatchObject({ year: 1972, songwriters: 'A. Writer, B. Poet' });
  await expect(use('save_details', { id: x, links: ['javascript:alert(1)'] })).rejects.toThrow(); await use('save_lyrics', { id: x, lyrics: '[Verse]\nA brand new line for you\n\n[Instrumental]\n\n[Chorus]\nAnd one more line' }); p = await c.project(x); expect(p.lyrics).toMatchObject({ source: 'claude', reviewed: false }); // never as if the user had checked it
  expect((await use('start_cover', { id: x })).lyrics_to_sing).toContain('A brand new line for you'); await expect(use('save_lyrics', { id: x, lyrics: '[Verse]' })).rejects.toThrow(/no sung lines/);
});

test('a bad link stops with a clear reason, and a new delivery recovers', async () => {
  const { id: x } = await c.post('/api/projects', { song: { title: 'Second', artist: 'Test Artist' }, confirmed: true, auto: true, settings: { wantsVideo: false }, rights: RIGHTS }); await c.upload(`/api/projects/${x}/source`, wav, 'b.wav'); await c.reach(x, 'awaiting_cover');
  await expect(use('deliver_cover', { id: x, audio_urls: ['http://127.0.0.1/x.mp3'] })).rejects.toThrow(); await use('deliver_cover', { id: x, audio_urls: [`${HOST}/page`] }); const f = await c.reach(x, 'awaiting_cover'); expect(f.status_note).toMatch(/web page, not an audio file/);
  await use('deliver_cover', { id: x, audio_urls: [`${HOST}/two.mp3`] }); await c.reach(x, 'completed'); await use('add_songs', { songs: [{ title: 'Third' }] }); expect((await use('list_songs', { status: 'all' })).total).toBe(6);
});

test('disconnecting ends access at once', async () => {
  for (const a of await c.get('/api/apps')) await c.call('DELETE', `/api/apps/${a.id}`, {}); await expect(use('list_songs')).rejects.toThrow(); expect((await form({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: app })).status).toBe(400); expect((await c.get('/api/status')).claudeConnected).toBe(false);
});
