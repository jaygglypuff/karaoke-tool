import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { env } from '../env.ts';
import { insert, one, q, tx } from '../db.ts';
import { audit, sha256, token, UserError } from '../util.ts';
import { limit } from './auth.ts';

/** OAuth 2.1 for apps that work in the studio on a user's behalf. Public clients, PKCE required, opaque tokens stored as hashes. */
export const MCP_URL = `${env.appUrl}/mcp`, SCOPE = 'studio';
const ACCESS = 3600, REFRESH = 90 * 86400, GRACE = 60;
const loopback = (u: URL) => u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
const goodRedirect = (s: string) => { try { const u = new URL(s); return !u.hash && !u.username && (u.protocol === 'https:' || loopback(u)); } catch { return false; } };
/** Exact match, except that an app on the user's own computer may pick any port. */
const sameRedirect = (a: string, b: string) => { if (a === b) return true; const x = new URL(a), y = new URL(b); return loopback(x) && loopback(y) && x.hostname === y.hostname && x.pathname === y.pathname && x.search === y.search; };
const Ask = z.object({ client_id: z.string().max(100), redirect_uri: z.string().max(1000), response_type: z.literal('code'), code_challenge: z.string().regex(/^[\w-]{43}$/), code_challenge_method: z.literal('S256'), state: z.string().max(2000).optional(), resource: z.string().max(500).optional() });
async function checkAsk(x: unknown) {
  const a = Ask.safeParse(x); if (!a.success) throw new UserError('This connection request is incomplete. Start again from the app you are connecting.');
  const c = await one('SELECT * FROM app_clients WHERE id=$1', [a.data.client_id]);
  if (!c || !goodRedirect(a.data.redirect_uri) || !c.redirect_uris.some((u: string) => sameRedirect(u, a.data.redirect_uri))) throw new UserError('The studio does not recognise this app. Remove the connector there and add it again.');
  if (a.data.resource && a.data.resource.replace(/\/$/, '') !== MCP_URL) throw new UserError(`This request is for another address. The connector address should be ${MCP_URL}`);
  return { ask: a.data, client: c };
}
const answer = (uri: string, p: Record<string, string | undefined>) => { const u = new URL(uri); for (const [k, v] of Object.entries({ ...p, iss: env.appUrl })) if (v) u.searchParams.set(k, v); return u.href; };
const oauthError = (rep: FastifyReply, error: string, error_description: string, code = 400) => rep.code(code).header('cache-control', 'no-store').send({ error, error_description });

export function appPublicRoutes(app: FastifyInstance) {
  const resource = { resource: MCP_URL, authorization_servers: [env.appUrl], scopes_supported: [SCOPE], bearer_methods_supported: ['header'], resource_name: 'Karaoke Cover Studio' };
  const server = { issuer: env.appUrl, authorization_endpoint: `${env.appUrl}/authorize`, token_endpoint: `${env.appUrl}/oauth/token`, registration_endpoint: `${env.appUrl}/oauth/register`, scopes_supported: [SCOPE], response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'], authorization_response_iss_parameter_supported: true };
  for (const p of ['', '/mcp']) { app.get(`/.well-known/oauth-protected-resource${p}`, async () => resource); app.get(`/.well-known/oauth-authorization-server${p}`, async () => server); }

  app.post('/oauth/register', async (r, rep) => {
    limit(`dcr:${r.ip}`, 60, 3600);
    const b = z.object({ client_name: z.string().trim().max(100).optional(), redirect_uris: z.array(z.string().max(1000)).min(1).max(10) }).safeParse(r.body);
    if (!b.success || !b.data.redirect_uris.every(goodRedirect)) return oauthError(rep, 'invalid_redirect_uri', 'Redirect addresses must use https, or http on this computer.');
    const c = await insert('app_clients', { id: `app_${randomUUID()}`, name: b.data.client_name || 'An app', redirect_uris: b.data.redirect_uris });
    return rep.code(201).header('cache-control', 'no-store').send({ client_id: c.id, client_id_issued_at: Math.floor(Date.now() / 1000), client_name: c.name, redirect_uris: c.redirect_uris, grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none', scope: SCOPE });
  });

  app.register(async (s) => {
    s.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_r, body, done) => done(null, Object.fromEntries(new URLSearchParams(body as string))));
    s.post('/oauth/token', async (r, rep) => {
      limit(`tok:${r.ip}`, 300, 300); const b = (r.body ?? {}) as Record<string, string>;
      const issue = async (grant: string, c: any) => {
        const access_token = token(), refresh_token = token();
        for (const [t, kind, life] of [[access_token, 'access', ACCESS], [refresh_token, 'refresh', REFRESH]] as const) await insert('app_tokens', { token_hash: sha256(t), grant_id: grant, kind, expires_at: new Date(Date.now() + life * 1000) }, c);
        return { access_token, token_type: 'Bearer', expires_in: ACCESS, refresh_token, scope: SCOPE };
      };
      const find = (kind: string, t: string, c: any) => one(`SELECT t.*, g.client_id FROM app_tokens t JOIN app_grants g ON g.id=t.grant_id WHERE t.token_hash=$1 AND t.kind=$2 AND t.expires_at>now() FOR UPDATE OF t`, [sha256(t ?? ''), kind], c);
      const out = await tx(async (c) => {
        if (b.grant_type === 'authorization_code') {
          const k = await find('code', b.code, c); if (!k || k.client_id !== b.client_id || k.data.redirect_uri !== b.redirect_uri) return null;
          await c.query('DELETE FROM app_tokens WHERE token_hash=$1', [k.token_hash]); // one use, also when the check below fails
          return createHash('sha256').update(b.code_verifier ?? '').digest('base64url') === k.data.challenge ? issue(k.grant_id, c) : null;
        }
        const k = await find('refresh', b.refresh_token, c); if (!k || k.client_id !== b.client_id) return null;
        // The old token works for one more minute, in case the reply with the new one is lost on the way.
        await c.query(`UPDATE app_tokens SET expires_at=least(expires_at, now()+interval '${GRACE} seconds') WHERE token_hash=$1`, [k.token_hash]); return issue(k.grant_id, c);
      });
      if (!['authorization_code', 'refresh_token'].includes(b.grant_type)) return oauthError(rep, 'unsupported_grant_type', 'Use authorization_code or refresh_token.');
      return out ? rep.header('cache-control', 'no-store').send(out) : oauthError(rep, 'invalid_grant', 'This code or token is no longer valid. Connect again.');
    });
  });
}
/** The user behind a bearer token, or null. */
export async function appUser(r: FastifyRequest): Promise<{ id: string; grant: string } | null> {
  const t = r.headers.authorization?.match(/^Bearer ([\w-]{20,200})$/i)?.[1]; if (!t) return null;
  const g = await one(`SELECT g.id, g.user_id, g.last_used_at FROM app_tokens t JOIN app_grants g ON g.id=t.grant_id WHERE t.token_hash=$1 AND t.kind='access' AND t.expires_at>now()`, [sha256(t)]); if (!g) return null;
  if (!g.last_used_at || Date.now() - +g.last_used_at > 60_000) await q('UPDATE app_grants SET last_used_at=now() WHERE id=$1', [g.id]);
  return { id: g.user_id, grant: g.id };
}
export function appAccountRoutes(app: FastifyInstance) {
  app.get('/api/apps', async (r) => q(`SELECT g.id, c.name, g.created_at, g.last_used_at FROM app_grants g JOIN app_clients c ON c.id=g.client_id WHERE g.user_id=$1 AND EXISTS (SELECT 1 FROM app_tokens t WHERE t.grant_id=g.id AND t.kind='refresh' AND t.expires_at>now()) ORDER BY g.created_at DESC`, [r.user.id]));
  app.delete('/api/apps/:id', async (r) => { await q('DELETE FROM app_grants WHERE id=$1 AND user_id=$2', [z.uuid().parse((r.params as any).id), r.user.id]); await audit(r.user.id, 'app.removed'); return { ok: true }; });
  app.get('/api/apps/request', async (r) => { const { ask, client } = await checkAsk(r.query); return { name: client.name, returnsTo: new URL(ask.redirect_uri).host }; });
  app.post('/api/apps/answer', async (r) => {
    const { allow, ...rest } = z.looseObject({ allow: z.boolean() }).parse(r.body), { ask, client } = await checkAsk(rest);
    if (!allow) return { redirect: answer(ask.redirect_uri, { error: 'access_denied', state: ask.state }) };
    const code = token(); await tx(async (c) => { const g = await insert('app_grants', { user_id: r.user.id, client_id: client.id }, c); await insert('app_tokens', { token_hash: sha256(code), grant_id: g.id, kind: 'code', data: { challenge: ask.code_challenge, redirect_uri: ask.redirect_uri }, expires_at: new Date(Date.now() + 300_000) }, c); });
    await audit(r.user.id, 'app.allowed', client.name); return { redirect: answer(ask.redirect_uri, { code, state: ask.state }) };
  });
}
