import { afterAll, beforeAll, expect, test } from 'vitest';
import { RIGHTS, startStudio, until, type Studio } from './support/studio.ts';
let s: Studio; beforeAll(async () => { s = await startStudio({ ACE_API_KEY: '' }); s.startWorker(); }, 60_000); afterAll(async () => { await s?.stop(); });

test('accounts: register, sign in, reset the password, sign out elsewhere', async () => {
  const a = s.client(), email = await a.register(); expect(a.cookie).toMatch(/kcs_session=/); await expect(s.client().register(email)).rejects.toMatchObject({ status: 409 }); const b = s.client(); await expect(b.post('/api/auth/login', { email, password: 'wrong wrong wrong' })).rejects.toMatchObject({ status: 401 }); await b.post('/api/auth/login', { email, password: 'correct horse battery' }); expect((await b.get('/api/me')).email).toBe(email); expect(await b.get('/api/me/sessions')).toHaveLength(2);
  await a.post('/api/auth/forgot', { email }); expect(await a.post('/api/auth/forgot', { email: 'nobody@example.com' })).toEqual({ ok: true }); const t = (await until('the mail', async () => s.logs().match(/reset\?token=([\w-]+)/)))[1]; await s.client().post('/api/auth/reset', { token: t, password: 'another long password' }); await expect(b.get('/api/me')).rejects.toMatchObject({ status: 401 }); await expect(a.post('/api/auth/reset', { token: t, password: 'a third long password' })).rejects.toThrow(/expired/);
  const db = (await s.db.query('SELECT password_hash FROM users WHERE email=$1', [email])).rows[0].password_hash; expect(db).not.toContain('another');
});
test('nobody reaches another person’s work', async () => {
  const a = s.client(), b = s.client(); await a.register(); await b.register(); const { id } = await a.post('/api/projects', { song: { title: 'Mine', artist: 'A' }, confirmed: true }); for (const [m, p, body] of [['GET', '', undefined], ['PATCH', '', { name: 'x' }], ['DELETE', '', undefined], ['POST', '/rights', RIGHTS], ['PUT', '/lyrics', { body: 'x', rightsConfirmed: true, version: 0 }], ['GET', '/download.zip', undefined]] as const) await expect(b.call(m, `/api/projects/${id}${p}`, body)).rejects.toMatchObject({ status: 404 });
  expect((await b.post('/api/projects/actions', { ids: [id], action: 'delete' })).changed).toBe(0); expect((await a.project(id)).name).toBe('A - Mine'); await expect(s.client().get('/api/projects')).rejects.toMatchObject({ status: 401 });
});
test('cross-site writes, private addresses and bad files are refused', async () => {
  const a = s.client(); await a.register(); expect((await a.raw('POST', '/api/projects', { song: { title: 'x' } }, { origin: 'https://evil.example' })).status).toBe(403); const { id } = await a.post('/api/projects', { song: { title: 'T', artist: 'A' }, confirmed: true, rights: RIGHTS });
  await a.post(`/api/projects/${id}/source-url`, { url: 'http://169.254.169.254/latest/meta-data.mp3' }); const p = await a.reach(id, 'failed'); expect(p.status_note).toMatch(/private|not allowed|public/i); await expect(a.upload(`/api/projects/${id}/source`, Buffer.from('not audio at all'), 'x.mp3')).rejects.toMatchObject({ status: 400 });
  await a.post(`/api/projects/${id}/source-url`, { url: 'https://www.youtube.com/watch?v=abcdefghijk' }); expect((await a.reach(id, 'failed')).status_note).toMatch(/only says which song.*audio or video file/);
});
test('ACE keys are checked, encrypted and never returned', async () => {
  const a = s.client(); await a.register(); expect((await a.get('/api/status')).ace.ready).toBe(false); await expect(a.put('/api/secrets/ace', { key: 'wrong-key-1234' })).rejects.toThrow(/did not accept/); await a.put('/api/secrets/ace', { key: 'ace_test_key' }); const st = await a.raw('GET', '/api/status'), t = await st.text(); expect(t).toContain('…_key'); expect(t).not.toContain('ace_test_key'); expect((await s.db.query('SELECT ciphertext FROM user_secrets')).rows[0].ciphertext).not.toContain('ace_test'); expect(s.logs()).not.toContain('ace_test_key');
});
test('changes reach another device while it watches', async () => {
  const a = s.client(); await a.register(); const r = await fetch(`${s.url}/api/events`, { headers: { cookie: a.cookie } }), rd = r.body!.getReader(), dec = new TextDecoder(); let got = ''; const pump = (async () => { while (!got.includes('"project"')) { const x = await rd.read(); if (x.done) break; got += dec.decode(x.value); } })(); await a.post('/api/projects', { song: { title: 'Live', artist: 'A' }, confirmed: true }); await pump; expect(got).toContain('"t":"project"'); await rd.cancel();
});
