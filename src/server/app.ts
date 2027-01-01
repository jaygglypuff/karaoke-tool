import Fastify, { LogController, type FastifyInstance, type FastifyReply } from 'fastify';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import pg from 'pg';
import { ZodError } from 'zod';
import { env } from './env.ts';
import { one } from './db.ts';
import { UserError } from './util.ts';
import { accountRoutes, authenticate, publicAuth } from './routes/auth.ts';
import { projectRoutes } from './routes/projects.ts';
import { studioRoutes } from './routes/studio.ts';
import { assistantRoutes } from './routes/assistant.ts';
import { appAccountRoutes, appPublicRoutes } from './routes/apps.ts';
import { mcpRoutes } from './routes/mcp.ts';

const CSP = "default-src 'self'; img-src 'self' data: blob: https:; media-src 'self' blob: https:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";

export async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({
    trustProxy: env.trustProxy, bodyLimit: 3 * 1024 * 1024, logController: new LogController({ disableRequestLogging: true }), forceCloseConnections: true, routerOptions: { maxParamLength: 400 },
    logger: { level: env.test ? 'error' : 'info', redact: ['req.headers.cookie', 'req.headers.authorization', 'res.headers["set-cookie"]'] },
  });
  await app.register(multipart, { limits: { fileSize: env.maxUploadBytes, files: 20, fields: 20 } });
  app.addHook('onRequest', async (r, rep) => {
    rep.headers({ 'content-security-policy': CSP, 'x-content-type-options': 'nosniff', 'referrer-policy': 'strict-origin-when-cross-origin', 'permissions-policy': 'camera=(), microphone=(), geolocation=()', ...(env.appUrl.startsWith('https:') ? { 'strict-transport-security': 'max-age=31536000' } : {}) });
    // Connected apps use tokens, never the cookie, so those paths are exempt. Elsewhere:
    // Browsers always send Origin with a cross-site write, so a mismatch is a forged request.
    if (!['GET', 'HEAD', 'OPTIONS'].includes(r.method) && r.headers.origin && !/^\/(mcp|oauth|link)\b/.test(r.url)) { let h = ''; try { h = new URL(r.headers.origin).host; } catch { /* "null" */ } if (h !== r.headers.host && h !== new URL(env.appUrl).host) throw new UserError('This request came from another site.', 403, 'bad_origin'); }
  });
  app.addHook('onResponse', async (r, rep) => { if (/^\/(api|mcp|oauth|link)\b/.test(r.url) && !env.test) r.log.info({ method: r.method, path: r.routeOptions.url, status: rep.statusCode, ms: Math.round(rep.elapsedTime), user: r.user?.id }); });
  app.setErrorHandler((e: any, r, rep) => {
    if (e instanceof UserError) return rep.code(e.status).send({ error: e.message, code: e.code });
    if (e instanceof ZodError) { const i = e.issues[0]; return rep.code(400).send({ error: i.message.startsWith('Invalid') || i.message.startsWith('Too') ? `${i.path.join(' › ') || 'Request'}: ${i.message}` : i.message, code: 'invalid' }); }
    if (e.code === 'FST_REQ_FILE_TOO_LARGE' || e.statusCode === 413) return rep.code(413).send({ error: `That is too large. Files can be up to ${Math.round(env.maxUploadBytes / 1048576)} MB.`, code: 'too_large' });
    if (e.statusCode && e.statusCode < 500) return rep.code(e.statusCode).send({ error: e.message, code: e.code });
    r.log.error({ err: e, path: r.routeOptions.url }, 'request failed'); return rep.code(500).send({ error: 'Something went wrong on the server. It has been logged.', code: 'server' });
  });
  app.get('/healthz', async (_r, rep) => { try { const w = await one(`SELECT count(*)::int n FROM workers WHERE seen_at>now()-interval '90 seconds'`); return { ok: true, database: true, workers: w!.n }; } catch { return rep.code(503).send({ ok: false, database: false }); } });
  publicAuth(app); appPublicRoutes(app); await mcpRoutes(app);
  const live = liveUpdates();
  await app.register(async (s) => {
    s.addHook('onRequest', authenticate);
    accountRoutes(s); projectRoutes(s); studioRoutes(s); assistantRoutes(s); appAccountRoutes(s);
    s.get('/api/events', (r, rep) => { rep.hijack(); rep.raw.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'x-accel-buffering': 'no' }); rep.raw.write('retry: 2000\n\ndata: {"t":"hello"}\n\n'); live.add(r.user.id, rep); });
  });
  app.addHook('onClose', async () => live.stop()); await live.start(app);
  app.all('/api/*', async () => { throw new UserError('Not found.', 404, 'not_found'); });

  const dist = resolve(import.meta.dirname, '../../dist');
  if (existsSync(dist)) {
    await app.register(fastifyStatic, { root: dist, wildcard: false, setHeaders: (res, p) => { res.header('cache-control', /\/assets\//.test(p) ? 'public, max-age=31536000, immutable' : 'no-cache'); } });
    app.setNotFoundHandler((r, rep) => (r.method === 'GET' && !/\.\w{2,5}$/.test(r.url.split('?')[0]) ? rep.sendFile('index.html') : rep.code(404).send({ error: 'Not found.' })));
  }
  return app;
}

/** One database listener per process, fanned out to each user's open tabs and devices. */
function liveUpdates() {
  const open = new Map<string, Set<FastifyReply>>(); let client: pg.Client | null = null, ended = false, ping: NodeJS.Timeout;
  async function connect(app: FastifyInstance): Promise<void> {
    const c = new pg.Client({ connectionString: env.databaseUrl }); client = c;
    const again = () => { if (client === c && !ended) { client = null; setTimeout(() => void connect(app).catch(() => {}), 2000); } };
    c.on('error', (e) => { app.log.warn({ err: e.message }, 'live updates lost the database'); again(); }); c.on('end', again);
    c.on('notification', (n) => { const m = JSON.parse(n.payload!); for (const r of open.get(m.u) ?? []) r.raw.write(`data: ${JSON.stringify({ t: m.t, id: m.id })}\n\n`); });
    try { await c.connect(); await c.query('LISTEN kcs'); for (const s of open.values()) for (const r of s) r.raw.write('data: {"t":"hello"}\n\n'); } catch (e) { app.log.warn({ err: (e as Error).message }, 'live updates could not connect'); again(); }
  }
  return {
    start: async (app: FastifyInstance) => { await connect(app); ping = setInterval(() => { for (const s of open.values()) for (const r of s) r.raw.write(': ping\n\n'); }, 25_000); },
    add(user: string, r: FastifyReply) { const s = open.get(user) ?? new Set(); s.add(r); open.set(user, s); r.raw.on('close', () => { s.delete(r); if (!s.size) open.delete(user); }); },
    async stop() { ended = true; clearInterval(ping); for (const s of open.values()) for (const r of s) r.raw.end(); await client?.end().catch(() => {}); },
  };
}
