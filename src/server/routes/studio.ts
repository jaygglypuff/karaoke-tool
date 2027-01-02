import type { FastifyInstance } from 'fastify';
import { createWriteStream } from 'node:fs';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { z } from 'zod';
import { env } from '../env.ts';
import { insert, one, q, TextArray, tx, update } from '../db.ts';
import { audit, emit, seal, UserError } from '../util.ts';
import { storageTrouble, withTemp } from '../services/storage.ts';
import { openRecordings, parseVideoTitle, resolveUrl, search, similar, STREAMING } from '../services/discovery.ts';
import { fromFile, fromLines, type BulkRow } from '../services/bulk.ts';
import { aceAccount, checkKey, recentTasks } from '../services/ace.ts';
import { checkS3, openDrive } from '../services/cloud.ts';
import { configured, PROVIDER_NAME } from '../services/connect.ts';
import { draftMetadata, Metadata, metadataProblems } from '../services/publish.ts';
import { STYLES } from '../../shared/arrange.ts';
import { attachSource } from '../jobs/handlers.ts';
import { claudeState, dropTask, goOn, saveTask, setAuto } from '../jobs/auto.ts';
import { advance } from '../jobs/pipeline.ts';
import { enqueue } from '../jobs/queue.ts';
import { DesignSchema, RightsSchema, SettingsSchema } from '../../shared/schema.ts';
import { ACE_PRICES, RIGHTS_BASIS, type RightsBasis } from '../../shared/types.ts';
import { createProject, mine } from './projects.ts';
import { limit } from './auth.ts';
import { MCP_URL } from './apps.ts';

const Id = z.uuid(), STORAGE = ['google-drive', 'dropbox', 'onedrive', 's3'];
const Row = z.object({ title: z.string().max(200), artist: z.string().max(200), sourceUrl: z.string().max(1000), version: z.string().max(100), lyrics: z.string().max(20_000), arrangement: z.string().max(300), folder: z.string().max(300), basis: z.enum(Object.keys(RIGHTS_BASIS) as [RightsBasis, ...RightsBasis[]]).nullable() });

export function studioRoutes(app: FastifyInstance) {
  // ---- what is set up. Never returns a secret. ----
  app.get('/api/status', async (r) => {
    const acc = await aceAccount(r.user.id), s = await one(`SELECT hint, updated_at FROM user_secrets WHERE user_id=$1 AND name='ace'`, [r.user.id]), w = await one(`SELECT count(*)::int n FROM workers WHERE seen_at>now()-interval '90 seconds'`);
    return { paidApis: env.paidApis, mcpUrl: MCP_URL, claudeConnected: !!(await one(`SELECT 1 FROM app_grants g JOIN app_tokens t ON t.grant_id=g.id WHERE g.user_id=$1 AND t.kind='refresh' AND t.expires_at>now() LIMIT 1`, [r.user.id])), ace: { ready: !!acc, own: !!acc?.own, hint: s?.hint ?? null }, claude: !!env.anthropicKey, spotify: !!env.spotify.id, email: !!env.smtpUrl, worker: !!w!.n, storage: await storageTrouble(), providers: Object.fromEntries(Object.keys(PROVIDER_NAME).map((p) => [p, { name: PROVIDER_NAME[p], ready: configured(p) }])), prices: ACE_PRICES, styles: STYLES.map((x) => x.name), rights: RIGHTS_BASIS, maxUploadBytes: env.maxUploadBytes, mediaStorage: env.s3.bucket ? 's3' : 'disk' };
  });
  app.put('/api/secrets/ace', async (r) => {
    limit(`ace:${r.user.id}`, 10, 600); if (!env.paidApis) throw new UserError('Pay-per-use keys are switched off on this server (PAID_APIS=off).', 403); const { key } = z.object({ key: z.string().trim().min(8, 'That key looks too short.').max(300) }).parse(r.body);
    await checkKey(key).catch((e) => { throw new UserError(e.status === 401 ? 'ACE Music did not accept this key.' : `The key could not be checked: ${e.message}`); });
    await q(`INSERT INTO user_secrets (user_id,name,ciphertext,hint) VALUES ($1,'ace',$2,$3) ON CONFLICT (user_id,name) DO UPDATE SET ciphertext=$2, hint=$3, updated_at=now()`, [r.user.id, seal(key), `…${key.slice(-4)}`]); await audit(r.user.id, 'ace_key.saved'); for (const p of await q(`SELECT id FROM projects WHERE user_id=$1 AND status='awaiting_cover'`, [r.user.id])) await advance(p.id); return { ok: true };
  });
  app.delete('/api/secrets/ace', async (r) => { await q(`DELETE FROM user_secrets WHERE user_id=$1 AND name='ace'`, [r.user.id]); await audit(r.user.id, 'ace_key.removed'); return { ok: true }; });

  // ---- Claude works without being asked. The key of the task goes in and never comes out again. ----
  app.get('/api/claude', async (r) => claudeState(r.user.id));
  app.put('/api/claude', async (r) => {
    limit(`claude:${r.user.id}`, 30, 600); const b = z.object({ address: z.string().max(4000), token: z.string().max(4000), on: z.boolean(), agreed: z.boolean(), perDay: z.number().int().min(1).max(50) }).partial().parse(r.body);
    if (b.address !== undefined || b.token !== undefined) await saveTask(r.user.id, b.address ?? '', b.token ?? ''); if (b.on !== undefined || b.perDay !== undefined) await setAuto(r.user.id, b); return { ok: true };
  });
  app.delete('/api/claude', async (r) => { await dropTask(r.user.id); return { ok: true }; });
  app.post('/api/claude/go', async (r) => { limit(`claude:${r.user.id}`, 30, 600); await goOn(r.user.id); return { ok: true }; });

  // ---- discovery ----
  app.get('/api/discover', async (r) => { limit(`disc:${r.user.id}`, 60, 60); const b = z.object({ title: z.string().trim().min(1, 'Enter a song title.').max(200), artist: z.string().trim().max(200).optional(), album: z.string().trim().max(200).optional(), year: z.coerce.number().int().min(1000).max(2100).optional().or(z.literal('').transform(() => undefined)), version: z.string().trim().max(100).optional() }).parse(r.query); return search(b); });
  app.post('/api/discover/url', async (r) => { limit(`disc:${r.user.id}`, 60, 60); return resolveUrl(z.object({ url: z.string().trim().max(1000) }).parse(r.body).url); });
  app.get('/api/discover/open', async (r) => openRecordings(z.string().trim().min(1, 'Enter something to search for.').max(200).parse((r.query as any).q)));

  app.get('/api/dashboard', async (r) => {
    const u = r.user.id, by = Object.fromEntries((await q('SELECT status, count(*)::int n FROM projects WHERE user_id=$1 AND NOT archived GROUP BY status', [u])).map((x) => [x.status, x.n]));
    const st = (await one(`SELECT (SELECT coalesce(sum(duration_sec),0)::real FROM covers c JOIN projects p ON p.id=c.project_id WHERE p.user_id=$1 AND c.status='ready') audio_sec, (SELECT count(*)::int FROM covers c JOIN projects p ON p.id=c.project_id WHERE p.user_id=$1 AND c.status='ready') covers, (SELECT count(*)::int FROM renders d JOIN projects p ON p.id=d.project_id WHERE p.user_id=$1 AND d.status='done' AND d.kind='full') videos, (SELECT coalesce(sum(bytes),0)::bigint FROM assets WHERE user_id=$1) bytes, (SELECT coalesce(sum(cost_usd),0)::real FROM usage_events WHERE user_id=$1 AND created_at>=date_trunc('month',now())) month_cost`, [u]))!;
    const queue = await q(`SELECT j.id,j.type,j.status,j.progress,j.message,j.project_id,p.name,p.status AS project_status,p.paused FROM jobs j JOIN projects p ON p.id=j.project_id WHERE j.user_id=$1 AND j.type<>'research' AND j.status IN ('queued','running') ORDER BY j.status DESC, p.priority DESC, p.position LIMIT 12`, [u]);
    return { byStatus: by, total: Object.values(by).reduce((a: number, b: any) => a + b, 0), audioSec: st.audio_sec, covers: st.covers, videos: st.videos, storageBytes: Number(st.bytes), monthCost: st.month_cost, queue, queued: (await one(`SELECT count(*)::int n FROM jobs WHERE user_id=$1 AND project_id IS NOT NULL AND status IN ('queued','running')`, [u]))!.n };
  });
  app.get('/api/usage', async (r) => {
    const u = r.user.id; return {
      byKind: await q(`SELECT kind, count(*)::int n, sum(quantity)::real quantity, sum(cost_usd)::real cost, sum(cost_usd) FILTER (WHERE created_at>=date_trunc('month',now()))::real month_cost FROM usage_events WHERE user_id=$1 GROUP BY kind ORDER BY cost DESC`, [u]),
      storage: (await q('SELECT kind, count(*)::int n, sum(bytes)::bigint bytes FROM assets WHERE user_id=$1 GROUP BY kind ORDER BY 3 DESC', [u])).map((x) => ({ ...x, bytes: Number(x.bytes) })), tasks: await recentTasks(u), activity: await q('SELECT action,target,detail,created_at FROM audit_log WHERE user_id=$1 ORDER BY id DESC LIMIT 40', [u]),
    };
  });
  app.get('/api/notifications', async (r) => ({ items: await q('SELECT * FROM notifications WHERE user_id=$1 ORDER BY created_at DESC LIMIT 50', [r.user.id]), unread: (await one('SELECT count(*)::int n FROM notifications WHERE user_id=$1 AND read_at IS NULL', [r.user.id]))!.n }));
  app.post('/api/notifications/read', async (r) => { const { projectId } = z.object({ projectId: z.uuid().optional() }).parse(r.body ?? {}); await q('UPDATE notifications SET read_at=now() WHERE user_id=$1 AND read_at IS NULL AND ($2::uuid IS NULL OR project_id=$2)', [r.user.id, projectId ?? null]); await emit(r.user.id, 'notifications'); return { ok: true }; });

  // ---- bulk production ----
  app.post('/api/batches/parse', async (r) => {
    const basis = (v: unknown) => (typeof v === 'string' && v in RIGHTS_BASIS ? (v as RightsBasis) : null); let rows: BulkRow[];
    if (r.isMultipart()) { const f = await r.file(); if (!f) throw new UserError('Choose a file first.'); rows = await fromFile(await f.toBuffer(), f.filename, basis((r.query as any).basis)); }
    else { const b = z.object({ text: z.string().max(2_000_000), basis: z.string().nullish() }).parse(r.body), first = b.text.split('\n')[0]; rows = /[\t,;]/.test(first) && /title|url|song/i.test(first) ? await fromFile(Buffer.from(b.text), 'pasted.csv', basis(b.basis)) : fromLines(b.text, basis(b.basis)); }
    if (!rows.length) throw new UserError('No songs were found in that.'); if (rows.length > 1000) throw new UserError('Import up to 1000 songs at a time.'); return { rows };
  });
  app.post('/api/batches', { bodyLimit: 30 * 1024 * 1024 }, async (r) => {
    const b = z.object({ name: z.string().trim().min(1, 'Name the batch.').max(120), rows: z.array(Row).max(1000), settings: SettingsSchema.default({}), auto: z.boolean().default(true), rights: RightsSchema.nullish(), design: DesignSchema.nullish(), start: z.boolean().default(true) }).parse(r.body), bad = b.rows.filter((x) => !x.title && !x.sourceUrl);
    if (bad.length) throw new UserError(`${bad.length === 1 ? 'One row has' : `${bad.length} rows have`} neither a title nor a link.`); const confirmed = !!b.rights; if (!confirmed && b.rows.some((x) => x.basis)) throw new UserError('Confirm your rights for the batch first.');
    const batch = await insert('batches', { user_id: r.user.id, name: b.name, settings: { ...b.settings, auto: b.auto, rights: b.rights ?? null, design: b.design ?? null } }); const ids: string[] = [];
    for (const x of b.rows) { // each song is its own project, so one bad row cannot affect the rest
      const streaming = x.sourceUrl && STREAMING.test(new URL(x.sourceUrl).hostname), direct = x.sourceUrl && !streaming, t = x.title || (direct ? parseVideoTitle(decodeURIComponent(new URL(x.sourceUrl).pathname.split('/').pop() || 'Untitled').replace(/\.\w+$/, '').replace(/_/g, ' ')).title : 'Reading link…');
      const id = await tx(async (c) => {
        const s = await insert('songs', { user_id: r.user.id, title: t, artist: x.artist, version: x.version || null, source_url: x.sourceUrl || null, external: streaming && !x.title ? { linkOnly: true } : {} }, c), { outputFolder, ...set } = b.settings;
        const p = await insert('projects', { user_id: r.user.id, song_id: s.id, batch_id: batch.id, name: x.artist ? `${x.artist} - ${t}` : x.title ? t : (x.sourceUrl || t), auto: b.auto, paused: !b.start, settings: { ...set, ...(x.arrangement ? { preference: x.arrangement } : {}), ...(x.folder || outputFolder ? { outputFolder: x.folder || outputFolder } : {}), ...(direct ? { sourceUrl: x.sourceUrl } : {}) }, rights: x.basis && b.rights ? { ...b.rights, basis: x.basis, at: new Date().toISOString(), by: r.user.email } : null }, c);
        if (x.lyrics.trim()) await insert('lyrics', { project_id: p.id, body: x.lyrics.trim(), source: 'file', rights_note: 'Imported with the batch', reviewed: true }, c); if (b.design) await insert('designs', { project_id: p.id, doc: b.design }, c); return p.id as string;
      }); ids.push(id);
    }
    await audit(r.user.id, 'batch.created', batch.id, { songs: ids.length, rights: b.rights ?? null }); for (const id of ids) await advance(id); return { id: batch.id, projects: ids.length };
  });
  app.get('/api/batches', async (r) => q(`SELECT b.id,b.name,b.created_at,b.settings, coalesce(json_object_agg(s.status,s.n) FILTER (WHERE s.status IS NOT NULL),'{}') AS by_status, coalesce(sum(s.n),0)::int total, (SELECT coalesce(sum(e.cost_usd),0)::real FROM usage_events e JOIN projects p ON p.id=e.project_id WHERE p.batch_id=b.id) cost FROM batches b LEFT JOIN (SELECT batch_id,status,count(*)::int n FROM projects WHERE user_id=$1 AND NOT archived GROUP BY 1,2) s ON s.batch_id=b.id WHERE b.user_id=$1 GROUP BY b.id ORDER BY b.created_at DESC LIMIT 100`, [r.user.id]));
  app.delete('/api/batches/:id', async (r) => { await q('DELETE FROM batches WHERE id=$1 AND user_id=$2', [Id.parse((r.params as any).id), r.user.id]); await emit(r.user.id, 'project'); return { ok: true }; });
  /** One recording per request. It goes to the song it names; with create=1, an unmatched file becomes a new song. */
  app.post('/api/batches/:id/audio', async (r) => {
    const b = await one('SELECT * FROM batches WHERE id=$1 AND user_id=$2', [Id.parse((r.params as any).id), r.user.id]), o = r.query as Record<string, string>; if (!b) throw new UserError('Batch not found.', 404); const f = await r.file(); if (!f) throw new UserError('Choose a file first.');
    return withTemp(async (dir) => {
      const file = join(dir, 'upload'); await pipeline(f.file, createWriteStream(file)); if (f.file.truncated) throw new UserError('That file is too large for this server.', 413);
      const guess = parseVideoTitle(f.filename.replace(/\.\w+$/, '').replace(/_/g, ' ').replace(/^\d{1,3}[\s.-]+/, '')), open = await q(`SELECT p.*, s.title, s.artist FROM projects p JOIN songs s ON s.id=p.song_id WHERE p.batch_id=$1 AND p.source_asset_id IS NULL`, [b.id]);
      const best = open.map((p) => ({ p, s: guess.artist && p.artist ? 0.7 * similar(guess.title, p.title) + 0.3 * similar(guess.artist, p.artist) : similar(guess.title, p.title) })).sort((x, y) => y.s - x.s), clear = best[0]?.s > 0.8 && (best[1]?.s ?? 0) < best[0].s;
      let p = clear ? best[0].p : undefined, created = false;
      if (!p) { if (o.create !== '1') return { matched: false, filename: f.filename, reason: best[0]?.s > 0.8 ? 'More than one song fits this name' : 'No song in the batch fits this name' }; const { rights, auto, design, ...set } = b.settings; p = await createProject(r.user.id, { song: { title: guess.title.slice(0, 200), artist: (guess.artist ?? '').slice(0, 200), version: guess.version }, auto, batchId: b.id, settings: set, rights }); if (design) await insert('designs', { project_id: p!.id, doc: design }); created = true; }
      await attachSource(p!, file, f.filename); await advance(p!.id, { clear: true }); return { matched: true, created, projectId: p!.id, name: p!.name, filename: f.filename };
    });
  });
  /** An explicit choice by the user for many songs at once. Nothing is accepted without this call. */
  app.post('/api/projects/confirm-matches', async (r) => {
    const b = z.object({ ids: z.array(Id).min(1).max(1000), as: z.enum(['best', 'typed']) }).parse(r.body); let n = 0;
    for (const p of await q(`SELECT p.id, p.name, s.* , p.id AS pid FROM projects p JOIN songs s ON s.id=p.song_id WHERE p.id=ANY($1) AND p.user_id=$2 AND s.confirmed_at IS NULL`, [b.ids, r.user.id])) { const c = p.candidates[0]; if (b.as === 'best' && !c) continue; await update('songs', p.id, { confirmed_at: new Date(), ...(b.as === 'best' ? { title: c.title, artist: c.artist, album: c.album ?? null, year: c.year ?? null, genre: c.genre ?? null, duration_sec: c.durationSec ?? null, artwork_url: c.artworkUrl ?? p.artwork_url, isrc: c.isrc ?? null, version: c.version } : {}) }); if (b.as === 'best') await update('projects', p.pid, { name: `${c.artist} - ${c.title}` }); await advance(p.pid, { clear: true }); n++; } return { changed: n };
  });
  app.post('/api/projects/confirm-rights', async (r) => { const b = RightsSchema.extend({ ids: z.array(Id).min(1).max(1000) }).parse(r.body), { ids, ...rights } = b; const ps = await q('UPDATE projects SET rights=$3 WHERE id=ANY($1) AND user_id=$2 RETURNING id', [ids, r.user.id, JSON.stringify({ ...rights, at: new Date().toISOString(), by: r.user.email })]); await audit(r.user.id, 'rights.confirmed', null, { ...rights, projects: ps.map((p) => p.id) }); for (const p of ps) await advance(p.id, { clear: true }); return { changed: ps.length }; });

  // ---- storage connections ----
  const pub = `id,provider,label,folder,outputs,is_default,status,error,created_at`;
  app.get('/api/connections', async (r) => q(`SELECT ${pub}, (SELECT count(*)::int FROM cloud_files f WHERE f.connection_id=connections.id AND f.status='confirmed') files FROM connections WHERE user_id=$1 ORDER BY created_at`, [r.user.id]));
  app.post('/api/connections/s3', async (r) => {
    const c = z.object({ bucket: z.string().trim().min(3).max(63), region: z.string().trim().max(40).default('us-east-1'), endpoint: z.url({ protocol: /^https?$/ }).max(300).optional().or(z.literal('').transform(() => undefined)), accessKeyId: z.string().trim().min(8).max(200), secretAccessKey: z.string().trim().min(8).max(200) }).parse(r.body);
    await checkS3(c).catch((e) => { throw new UserError(e.$metadata?.httpStatusCode === 403 ? 'The storage refused these keys for that bucket.' : e.$metadata?.httpStatusCode === 404 ? 'That bucket does not exist.' : `The bucket could not be reached: ${e.message}`); });
    const first = !(await one('SELECT 1 FROM connections WHERE user_id=$1 AND is_default', [r.user.id])), k = await insert('connections', { user_id: r.user.id, provider: 's3', label: `S3 (${c.bucket})`, credentials: seal(JSON.stringify(c)), is_default: first }); await audit(r.user.id, 'connection.added', 's3'); return { id: k.id };
  });
  const conn = async (r: any) => { const c = await one('SELECT * FROM connections WHERE id=$1 AND user_id=$2', [Id.parse(r.params.id), r.user.id]); if (!c) throw new UserError('Connection not found.', 404); return c; };
  app.patch('/api/connections/:id', async (r) => { const c = await conn(r), b = z.object({ folder: z.string().trim().min(1).max(200), is_default: z.boolean(), outputs: z.array(z.enum(['original', 'instrumental', 'video', 'thumbnail', 'lyrics', 'prompt', 'metadata'])).min(1, 'Choose at least one kind of file.') }).partial().parse(r.body), { outputs, ...v } = b; await update('connections', c.id, { ...v, ...(outputs ? { outputs: new TextArray(outputs) } : {}) }); return { ok: true }; });
  app.delete('/api/connections/:id', async (r) => { const c = await conn(r); await q('DELETE FROM connections WHERE id=$1', [c.id]); await audit(r.user.id, 'connection.removed', c.provider); return { ok: true }; });
  app.get('/api/connections/:id/quota', async (r) => { const c = await conn(r); if (!STORAGE.includes(c.provider)) return { quota: null }; return { quota: await (await openDrive(c)).quota() }; });
  app.get('/api/cloud-files', async (r) => q('SELECT f.id,f.path,f.status,f.bytes,f.remote_url,f.error,f.confirmed_at,f.project_id,c.label FROM cloud_files f JOIN connections c ON c.id=f.connection_id WHERE f.user_id=$1 ORDER BY f.updated_at DESC LIMIT 200', [r.user.id]));

  // ---- publishing ----
  app.get('/api/publications', async (r) => q(`SELECT x.*, p.name AS project, c.label, d.thumbnail_asset_id, d.video_asset_id FROM publications x JOIN projects p ON p.id=x.project_id LEFT JOIN connections c ON c.id=x.connection_id LEFT JOIN renders d ON d.id=x.render_id WHERE x.user_id=$1 ORDER BY x.created_at DESC LIMIT 200`, [r.user.id]));
  app.post('/api/projects/:id/publications', async (r) => {
    const p = await mine(r), b = z.object({ platform: z.enum(['youtube', 'facebook']) }).parse(r.body), rn = await one(`SELECT * FROM renders WHERE project_id=$1 AND kind='full' AND status='done' ORDER BY created_at DESC LIMIT 1`, [p.id]); if (!rn) throw new UserError('Render the video first.');
    const s = (await one('SELECT * FROM songs WHERE id=$1', [p.song_id]))!, c = (await one('SELECT * FROM covers WHERE id=$1', [rn.cover_id]))!, pr = await one('SELECT * FROM prompts WHERE id=$1', [c.prompt_id]), k = await one('SELECT id FROM connections WHERE user_id=$1 AND provider=$2 ORDER BY created_at LIMIT 1', [r.user.id, b.platform]);
    return insert('publications', { user_id: r.user.id, project_id: p.id, platform: b.platform, connection_id: k?.id ?? null, render_id: rn.id, metadata: draftMetadata(s, c, pr, p.rights) });
  });
  const pubRow = async (r: any) => { const x = await one('SELECT * FROM publications WHERE id=$1 AND user_id=$2', [Id.parse(r.params.id), r.user.id]); if (!x) throw new UserError('Post not found.', 404); return x; };
  app.put('/api/publications/:id', async (r) => { const x = await pubRow(r), b = z.object({ metadata: Metadata, connectionId: Id.nullable(), publishAt: z.iso.datetime().nullable() }).parse(r.body); if (!['draft', 'failed'].includes(x.status)) throw new UserError('This has already been sent.'); if (b.connectionId && !(await one('SELECT 1 FROM connections WHERE id=$1 AND user_id=$2 AND provider=$3', [b.connectionId, r.user.id, x.platform]))) throw new UserError('Choose an account for this platform.'); await update('publications', x.id, { metadata: b.metadata, connection_id: b.connectionId, publish_at: b.publishAt }); return { problems: metadataProblems(x.platform, b.metadata) }; });
  app.post('/api/publications/:id/submit', async (r) => {
    const x = await pubRow(r), b = z.object({ rightsConfirmed: z.literal(true, { error: 'Confirm that you hold the rights needed to publish this video.' }) }).parse(r.body); void b; if (!['draft', 'failed'].includes(x.status) || x.remote_id) throw new UserError('This has already been sent.'); if (!x.connection_id) throw new UserError('Connect an account for this platform first.', 409, 'not_configured');
    const bad = metadataProblems(x.platform, Metadata.parse(x.metadata)); if (bad.length) throw new UserError(bad.join(' ')); if (x.publish_at && +x.publish_at < Date.now() + 15 * 60_000) throw new UserError('Schedule at least 15 minutes ahead, or clear the date to publish now.');
    await update('publications', x.id, { status: 'queued', rights_confirmed_at: new Date(), error: null }); await audit(r.user.id, 'publish.confirmed', x.id, { platform: x.platform, metadata: x.metadata }); await enqueue({ type: 'publish', userId: r.user.id, projectId: x.project_id, payload: { publicationId: x.id }, dedupe: `publish:${x.id}` }); await emit(r.user.id, 'publications'); return { ok: true };
  });
  app.delete('/api/publications/:id', async (r) => { const x = await pubRow(r); if (['queued', 'uploading'].includes(x.status)) throw new UserError('This is being sent right now.'); await q('DELETE FROM publications WHERE id=$1', [x.id]); return { ok: true }; });
}
