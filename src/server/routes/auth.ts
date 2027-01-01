import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import nodemailer from 'nodemailer';
import { env } from '../env.ts';
import { insert, one, q, tx, update, type Row, type Tx } from '../db.ts';
import { audit, checkPassword, getJson, hashPassword, seal, sha256, token, UserError } from '../util.ts';
import { accountLabel, authorizeUrl, configured, exchange, facebookConnect, FAMILY, PROVIDER_NAME } from '../services/connect.ts';

declare module 'fastify' { interface FastifyRequest { user: Row; session: string } }
const COOKIE = 'kcs_session', DAYS = 30;
const Email = z.string().trim().toLowerCase().email('Enter a valid email address.').max(254);
const Password = z.string().min(10, 'Use at least 10 characters for the password.').max(200);

// Small fixed-window limiter. Per process, which is enough to slow password guessing.
const hits = new Map<string, { n: number; until: number }>();
export function limit(key: string, max: number, seconds: number) {
  const now = Date.now(), h = hits.get(key); if (hits.size > 20_000) for (const [k, v] of hits) if (v.until < now) hits.delete(k);
  if (!h || h.until < now) { hits.set(key, { n: 1, until: now + seconds * 1000 }); return; }
  if (++h.n > max) throw new UserError(`Too many attempts. Try again in ${Math.ceil((h.until - now) / 60_000)} min.`, 429, 'rate_limited');
}
const cookie = (r: FastifyRequest) => r.headers.cookie?.split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
const secure = env.appUrl.startsWith('https:') ? '; Secure' : '';
const setCookie = (r: FastifyReply, v: string, age: number) => r.header('set-cookie', `${COOKIE}=${v}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${secure}`);
async function signIn(req: FastifyRequest, rep: FastifyReply, userId: string) {
  const t = token(); await insert('sessions', { token_hash: sha256(t), user_id: userId, user_agent: (req.headers['user-agent'] ?? '').slice(0, 200), expires_at: new Date(Date.now() + DAYS * 86400_000) });
  setCookie(rep, t, DAYS * 86400);
}
const signupsOpen = async (c?: Tx) => env.signups === 'first' ? !(await one('SELECT 1 FROM users LIMIT 1', [], c)) : env.signups !== 'closed';
/** When only the first person may sign up, two people doing so at the same moment wait for each other, and the second is refused. */
const addUser = (values: Row, also?: (id: string, c: Tx) => Promise<unknown>) => tx(async (c) => {
  if (env.signups === 'first') await c.query(`SELECT pg_advisory_xact_lock(hashtext('first account'))`); if (!(await signupsOpen(c))) throw new UserError('New accounts are closed on this server.', 403);
  const u = await insert('users', values, c); await also?.(u.id, c); return u;
});
// Lets a connected app's request reuse the ordinary routes inside this process. The secret never leaves memory.
const inside = token();
export const asUser = (userId: string) => ({ 'x-kcs-inside': `${inside}.${userId}` });
export async function authenticate(req: FastifyRequest) {
  const h = req.headers['x-kcs-inside']; if (typeof h === 'string' && h.startsWith(`${inside}.`)) { const u = await one('SELECT * FROM users WHERE id=$1', [h.slice(inside.length + 1)]); if (u) { req.user = u; req.session = ''; return; } }
  const t = cookie(req), s = t && (await one(`SELECT u.*, s.token_hash, s.last_seen_at FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at>now()`, [sha256(t)]));
  if (!s) throw new UserError('Please sign in.', 401, 'signed_out');
  req.user = s; req.session = s.token_hash;
  if (Date.now() - +s.last_seen_at > 3600_000) await q(`UPDATE sessions SET last_seen_at=now(), expires_at=now()+interval '${DAYS} days' WHERE token_hash=$1`, [s.token_hash]);
}
export const publicUser = (u: Row) => ({ id: u.id, email: u.email, name: u.name, prefs: u.prefs, hasPassword: !!u.password_hash });

async function mail(to: string, subject: string, text: string) {
  if (!env.smtpUrl) { console.log(`[mail not configured] To: ${to}\n${subject}\n${text}`); return; }
  await nodemailer.createTransport(env.smtpUrl).sendMail({ from: env.mailFrom, to, subject, text });
}

export function publicAuth(app: FastifyInstance) {
  app.get('/api/auth/options', async () => ({ google: configured('login'), signups: await signupsOpen() }));
  app.post('/api/auth/register', async (req, rep) => {
    limit(`reg:${req.ip}`, 10, 3600); if (!(await signupsOpen())) throw new UserError('New accounts are closed on this server.', 403);
    const b = z.object({ email: Email, password: Password, name: z.string().trim().min(1, 'Enter your name.').max(80) }).parse(req.body);
    const u = await addUser({ email: b.email, name: b.name, password_hash: await hashPassword(b.password) }).catch((e) => { if (e.code === '23505') throw new UserError('There is already an account with that email. Sign in instead.', 409); throw e; });
    await signIn(req, rep, u.id); await audit(u.id, 'account.created'); return publicUser(u);
  });
  app.post('/api/auth/login', async (req, rep) => {
    const b = z.object({ email: Email, password: z.string().max(200) }).parse(req.body); limit(`in:${req.ip}`, 30, 900); limit(`in:${b.email}`, 10, 900);
    const u = await one('SELECT * FROM users WHERE lower(email)=$1', [b.email]);
    if (!(await checkPassword(b.password, u?.password_hash))) throw new UserError('That email and password do not match.', 401, 'bad_login');
    await signIn(req, rep, u!.id); await audit(u!.id, 'account.signed_in'); return publicUser(u!);
  });
  app.post('/api/auth/logout', async (req, rep) => { const t = cookie(req); if (t) await q('DELETE FROM sessions WHERE token_hash=$1', [sha256(t)]); setCookie(rep, '', 0); return { ok: true }; });
  app.post('/api/auth/forgot', async (req) => {
    const { email } = z.object({ email: Email }).parse(req.body); limit(`fg:${req.ip}`, 10, 3600); limit(`fg:${email}`, 3, 3600);
    const u = await one('SELECT * FROM users WHERE lower(email)=$1', [email]);
    if (u) { const t = token(); await insert('password_resets', { token_hash: sha256(t), user_id: u.id, expires_at: new Date(Date.now() + 3600_000) }); await mail(u.email, 'Reset your Karaoke Cover Studio password', `Open this link within one hour to choose a new password:\n\n${env.appUrl}/reset?token=${t}\n\nIf you did not ask for this, you can ignore this message.`); }
    return { ok: true }; // the same answer either way
  });
  app.post('/api/auth/reset', async (req, rep) => {
    limit(`rs:${req.ip}`, 20, 3600); const b = z.object({ token: z.string().min(20).max(100), password: Password }).parse(req.body), hash = await hashPassword(b.password);
    const u = await tx(async (c) => {
      const r = await one('UPDATE password_resets SET used_at=now() WHERE token_hash=$1 AND used_at IS NULL AND expires_at>now() RETURNING user_id', [sha256(b.token)], c); if (!r) throw new UserError('This reset link has expired or was already used. Ask for a new one.');
      await c.query('DELETE FROM sessions WHERE user_id=$1', [r.user_id]); return (await update('users', r.user_id, { password_hash: hash }, c))!;
    });
    await signIn(req, rep, u.id); await audit(u.id, 'account.password_reset'); return publicUser(u);
  });

  // ---- OAuth: sign-in and account connections share one callback per provider ----
  app.get('/api/auth/google', async (req, rep) => { if (!configured('login')) throw new UserError('Google sign-in is not set up on this server.', 404); return rep.redirect(await begin(rep, 'login', null)); });
  app.get('/api/connect/:provider', async (req, rep) => {
    await authenticate(req); const { provider } = req.params as { provider: string };
    if (!FAMILY[provider] || provider === 'login') throw new UserError('Unknown service.', 404); if (!configured(provider)) throw new UserError(`${PROVIDER_NAME[provider]} is not set up on this server yet. See "Integrations" in the README.`, 409, 'not_configured');
    return rep.redirect(await begin(rep, provider, req.user.id));
  });
  app.get('/api/oauth/:family/callback', async (req, rep) => {
    const { state = '', code, error } = req.query as Record<string, string>, { family } = req.params as { family: string };
    const s = await one('DELETE FROM oauth_states WHERE state=$1 AND expires_at>now() RETURNING *', [sha256(state)]), bound = req.headers.cookie?.match(/kcs_oauth=([\w-]+)/)?.[1];
    const back = s?.provider === 'login' || !s ? '/login' : ['youtube', 'facebook'].includes(s.provider) ? '/publishing' : '/storage', fail = (m: string) => rep.redirect(`${back}?problem=${encodeURIComponent(m)}`);
    if (!s || bound !== state || FAMILY[s.provider] !== family) return fail('That sign-in link expired. Please try again.');
    if (error || !code) return fail('Access was not granted, so nothing was connected.');
    try {
      const t = await exchange(FAMILY[s.provider], code);
      if (s.provider === 'login') {
        const g = await getJson('https://openidconnect.googleapis.com/v1/userinfo', { headers: { authorization: `Bearer ${t.access_token}` } }); if (!g.email_verified) return fail('Google has not verified that email address.');
        let id = (await one('SELECT user_id FROM login_identities WHERE provider=$1 AND subject=$2', ['google', g.sub]))?.user_id;
        if (!id) {
          const have = await one('SELECT id FROM users WHERE lower(email)=$1', [g.email.toLowerCase()]); if (have) return fail('There is already an account with that email. Sign in with your password.'); // no silent linking: our emails are not verified
          if (!(await signupsOpen())) return fail('New accounts are closed on this server.');
          id = (await addUser({ email: g.email.toLowerCase(), name: g.name ?? g.email }, (user_id, c) => insert('login_identities', { provider: 'google', subject: g.sub, user_id }, c))).id;
        }
        await signIn(req, rep, id); return rep.redirect('/');
      }
      if (s.provider === 'facebook') await facebookConnect(s.user_id, t);
      else {
        const label = `${PROVIDER_NAME[s.provider]} (${await accountLabel(s.provider, t)})`, first = s.provider !== 'youtube' && !(await one(`SELECT 1 FROM connections WHERE user_id=$1 AND is_default`, [s.user_id]));
        const old = await one('SELECT id FROM connections WHERE user_id=$1 AND provider=$2 AND label=$3', [s.user_id, s.provider, label]), v = { credentials: seal(JSON.stringify(t)), status: 'connected', error: null };
        if (old) await update('connections', old.id, v); else await insert('connections', { user_id: s.user_id, provider: s.provider, label, is_default: first, ...v });
      }
      await audit(s.user_id, 'connection.added', s.provider); return rep.redirect(`${back}?connected=${s.provider}`);
    } catch (e) { req.log.error(e, 'oauth callback failed'); return fail('The connection could not be completed. Please try again.'); }
  });
  async function begin(rep: FastifyReply, purpose: string, userId: string | null) {
    const state = token(); await insert('oauth_states', { state: sha256(state), user_id: userId, provider: purpose, expires_at: new Date(Date.now() + 600_000) });
    rep.header('set-cookie', `kcs_oauth=${state}; Path=/api/oauth; HttpOnly; SameSite=Lax; Max-Age=600${secure}`); return authorizeUrl(purpose, state);
  }
}

export function accountRoutes(app: FastifyInstance) {
  app.get('/api/me', async (r) => publicUser(r.user));
  app.patch('/api/me', async (r) => {
    const b = z.object({ name: z.string().trim().min(1).max(80).optional(), prefs: z.record(z.string(), z.unknown()).optional() }).parse(r.body);
    if (b.prefs && JSON.stringify(b.prefs).length > 20_000) throw new UserError('Too many preferences.');
    return publicUser((await one(`UPDATE users SET name=coalesce($2,name), prefs=prefs||$3 WHERE id=$1 RETURNING *`, [r.user.id, b.name ?? null, JSON.stringify(b.prefs ?? {})]))!);
  });
  app.post('/api/me/password', async (r) => {
    const b = z.object({ current: z.string().max(200).default(''), password: Password }).parse(r.body); limit(`pw:${r.user.id}`, 10, 900);
    if (r.user.password_hash && !(await checkPassword(b.current, r.user.password_hash))) throw new UserError('The current password is not right.');
    await update('users', r.user.id, { password_hash: await hashPassword(b.password) }); await q('DELETE FROM sessions WHERE user_id=$1 AND token_hash<>$2', [r.user.id, r.session]); await audit(r.user.id, 'account.password_changed'); return { ok: true };
  });
  app.get('/api/me/sessions', async (r) => (await q('SELECT id,user_agent,created_at,last_seen_at,token_hash FROM sessions WHERE user_id=$1 ORDER BY last_seen_at DESC', [r.user.id])).map(({ token_hash, ...s }) => ({ ...s, current: token_hash === r.session })));
  app.delete('/api/me/sessions/:id', async (r) => { await q('DELETE FROM sessions WHERE user_id=$1 AND id=$2', [r.user.id, z.uuid().parse((r.params as any).id)]); return { ok: true }; });
}
