import type { FastifyInstance, FastifyRequest } from 'fastify';
import { createWriteStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { z } from 'zod';
import yazl from 'yazl';
import { insert, one, q, TextArray, tx, update, type Row } from '../db.ts';
import { audit, emit, safeName, UserError } from '../util.ts';
import { getAsset, openRead, saveAsset, toLocal, tooLarge, withTemp } from '../services/storage.ts';
import { probe, toMp3 } from '../services/media.ts';
import { attachSource, projectFiles } from '../jobs/handlers.ts';
import { takeFiles, type Upload } from '../services/intake.ts';
import { changeWay, partsOf, singerIn, splitAgain, takeRemade } from '../services/reproduce.ts';
import { editSong } from '../services/song.ts';
import { wordsAt } from '../services/words.ts';
import { advance, approveCover, designFor, fillWords, importCovers, isReproduced, newCover, notArranged, releaseCover, restartCover, retry, startCover, startVideo, timeAgain, tryVideo, wordsGiven, writeWords } from '../jobs/pipeline.ts';
import { askClaude, BY_ITSELF, chatIsGone, stopWork, workGoesWell } from '../jobs/auto.ts';
import { discard, dropAssets, enqueue, enqueueFit, enqueueSplit } from '../jobs/queue.ts';
import { aceAccount } from '../services/ace.ts';
import { lookUp } from '../services/discovery.ts';
import { DesignSchema, LinesSchema, RightsSchema, SettingsSchema, SongEdit } from '../../shared/schema.ts';
import { parseLyrics, timingProblems, toLrc, toSrt, withoutRemarks } from '../../shared/lyrics.ts';
import { frameSize, fullDesign, onlyWith, TEMPLATES } from '../../shared/design.ts';
import { songName } from '../../shared/names.ts';
import { STATUSES } from '../../shared/types.ts';

const Id = z.uuid();
export const mine = async (r: FastifyRequest, key = 'id'): Promise<Row> => { const id = Id.safeParse((r.params as any)[key]); const p = id.success && (await one('SELECT * FROM projects WHERE id=$1 AND user_id=$2', [id.data, r.user.id])); if (!p) throw new UserError('Project not found.', 404, 'not_found'); return p; };
const LIST = `SELECT p.id,p.name,p.status,p.status_note,${BY_ITSELF} AS by_itself,p.auto,p.paused,p.favorite,p.archived,p.tags,p.batch_id,p.priority,p.position,p.created_at,p.updated_at,p.settings,s.title,s.artist,s.version,s.artwork_url,c.mp3_asset_id,c.duration_sec,
  (SELECT row_to_json(j) FROM (SELECT type,status,progress,message,error,attempts FROM jobs WHERE project_id=p.id AND status IN ('queued','running') AND type<>'research' ORDER BY created_at DESC LIMIT 1) j) AS job,
  (SELECT thumbnail_asset_id FROM renders r WHERE r.project_id=p.id AND r.status='done' AND r.kind='full' ORDER BY created_at DESC LIMIT 1) AS thumbnail_asset_id
  FROM projects p JOIN songs s ON s.id=p.song_id LEFT JOIN covers c ON c.id=p.cover_id`;

export const SongInput = z.object({
  title: z.string().trim().min(1, 'Enter a song title.').max(200), artist: z.string().trim().max(200).default(''), album: z.string().trim().max(200).nullish(), year: z.number().int().min(1000).max(2100).nullish(), version: z.string().trim().max(100).nullish(), genre: z.string().max(80).nullish(),
  durationSec: z.number().min(0).max(36000).nullish(), artworkUrl: z.url({ protocol: /^https$/ }).max(600).nullish(), isrc: z.string().max(20).nullish(), sourceUrl: z.string().max(1000).nullish(), sourcePlatform: z.string().max(40).nullish(),
});
export async function createProject(userId: string, o: { song: z.infer<typeof SongInput>; confirmed?: boolean; auto?: boolean; batchId?: string | null; settings?: object; rights?: object | null; priority?: number }) {
  const s = o.song;
  const p = await tx(async (c) => {
    const song = await insert('songs', { user_id: userId, title: s.title, artist: s.artist, album: s.album ?? null, year: s.year ?? null, version: s.version ?? null, genre: s.genre ?? null, duration_sec: s.durationSec ?? null, artwork_url: s.artworkUrl ?? null, isrc: s.isrc ?? null, source_url: s.sourceUrl ?? null, source_platform: s.sourcePlatform ?? null, confirmed_at: o.confirmed ? new Date() : null }, c);
    return insert('projects', { user_id: userId, song_id: song.id, batch_id: o.batchId ?? null, name: songName(s), auto: !!o.auto, settings: o.settings ?? {}, rights: o.rights ? { ...o.rights, at: new Date().toISOString() } : null }, c);
  });
  if (o.rights) await audit(userId, 'rights.confirmed', p.id, o.rights);
  await advance(p.id); return p;
}
async function files(r: FastifyRequest, fn: (file: string, name: string, fields: Record<string, string>) => Promise<void>, max = 1) {
  let n = 0; const fields: Record<string, string> = {};
  for await (const part of r.parts({ limits: { files: max } })) {
    if (part.type === 'field') { fields[part.fieldname] = String(part.value).slice(0, 2000); continue; }
    await withTemp(async (dir) => { const f = join(dir, 'upload'); await pipeline(part.file, createWriteStream(f)); if (part.file.truncated) throw tooLarge(); if (!(await stat(f)).size) throw new UserError('That file is empty.'); await fn(f, part.filename || 'upload', fields); }); n++;
  }
  if (!n) throw new UserError('Choose a file first.');
}

/** All files of a form at once, with its other fields. */
const form = <T>(r: FastifyRequest, max: number, fn: (given: Upload[], fields: Record<string, string>) => Promise<T>) => withTemp(async (dir) => {
  const given: Upload[] = [], fields: Record<string, string> = {};
  for await (const part of r.parts({ limits: { files: max } })) {
    if (part.type === 'field') { fields[part.fieldname] = String(part.value).slice(0, 2000); continue; } const file = join(dir, `f${given.length}`), name = part.filename || 'upload';
    await pipeline(part.file, createWriteStream(file)); if (part.file.truncated) throw tooLarge(name); if (!(await stat(file)).size) throw new UserError(`${name} is empty.`); given.push({ file, name });
  }
  if (!given.length) throw new UserError('Choose a file first.'); return fn(given, fields);
});

/** Deletes a song for good, with its files. The lock keeps a worker from adding one meanwhile. */
const forget = (p: Row) => tx(async (t) => {
  await q('SELECT 1 FROM projects WHERE id=$1 FOR UPDATE', [p.id], t); await discard(await q('SELECT storage_key, user_id FROM assets WHERE project_id=$1', [p.id], t), t);
  await q('DELETE FROM projects WHERE id=$1', [p.id], t); await q('DELETE FROM songs WHERE id=$1', [p.song_id], t);
});

export function projectRoutes(app: FastifyInstance) {
  app.get('/api/projects', async (r) => {
    const f = z.object({ q: z.string().max(200).default(''), status: z.string().optional(), batch: Id.optional(), tag: z.string().max(40).optional(), favorite: z.enum(['1']).optional(), archived: z.enum(['1']).optional(), yours: z.enum(['1']).optional(), sort: z.enum(['updated', 'created', 'name', 'queue']).default('updated'), limit: z.coerce.number().int().min(1).max(500).default(100), offset: z.coerce.number().int().min(0).default(0) }).parse(r.query);
    const st = f.status?.split(',').filter((s) => (STATUSES as readonly string[]).includes(s)) ?? null, like = `%${f.q.replace(/[\\%_]/g, '\\$&')}%`;
    const where = `WHERE p.user_id=$1 AND (p.name ILIKE $2 OR $3 = ANY(p.tags)) AND ($4::text[] IS NULL OR p.status=ANY($4)) AND ($5::uuid IS NULL OR p.batch_id=$5) AND ($6::text IS NULL OR $6=ANY(p.tags)) AND ($7::bool IS NULL OR p.favorite) AND p.archived=$8${f.yours ? ` AND NOT ${BY_ITSELF}` : ''}`; // `yours` leaves out what Claude does without the user
    const a = [r.user.id, like, f.q, st, f.batch ?? null, f.tag ?? null, f.favorite ? true : null, !!f.archived], order = { updated: 'p.updated_at DESC', created: 'p.created_at DESC', name: 'lower(p.name)', queue: 'p.priority DESC, p.position' }[f.sort];
    return { items: await q(`${LIST} ${where} ORDER BY ${order} LIMIT ${f.limit} OFFSET ${f.offset}`, a), total: (await one(`SELECT count(*)::int n FROM projects p ${where}`, a))!.n };
  });
  app.post('/api/projects', async (r) => {
    const b = z.object({ song: SongInput, confirmed: z.boolean().default(false), auto: z.boolean().default(false), settings: SettingsSchema.default({}), rights: RightsSchema.nullish(), sourceUrl: z.url({ protocol: /^https?$/ }).max(1000).nullish() }).parse(r.body);
    const p = await createProject(r.user.id, { ...b, settings: { ...b.settings, ...(b.sourceUrl ? { sourceUrl: b.sourceUrl } : {}) } }); return { id: p.id };
  });
  app.get('/api/projects/:id', async (r) => {
    const p = await mine(r), cov = await q('SELECT * FROM covers WHERE project_id=$1 ORDER BY version_no DESC', [p.id]), own = await partsOf(p.source_asset_id), singer = await singerIn(p.source_asset_id), ids = [p.source_asset_id, own?.music.id, singer?.id, ...cov.flatMap((c) => [c.mp3_asset_id, c.sung_asset_id])].filter(Boolean), file = ({ id, filename, mime, bytes, duration_sec }: Row) => ({ id, filename, mime, bytes, duration_sec });
    const an = await q(`SELECT asset_id, report, features->'peaks' AS peaks, detailed IS NOT NULL AS detailed FROM analyses WHERE asset_id=ANY($1)`, [ids]), d = await designFor(p.id, r.user.id);
    return {
      ...p, song: await one('SELECT * FROM songs WHERE id=$1', [p.song_id]), source: p.source_asset_id && (await one('SELECT id,filename,mime,bytes,duration_sec,meta,created_at FROM assets WHERE id=$1', [p.source_asset_id])),
      parts: own && { music: file(own.music), voice: file(own.voice) }, singer: singer ? file(singer) : null, analyses: Object.fromEntries(an.map((a) => [a.asset_id, a])), prompts: await q('SELECT * FROM prompts WHERE project_id=$1 ORDER BY created_at DESC', [p.id]), covers: cov, lyrics: (await one('SELECT * FROM lyrics WHERE project_id=$1', [p.id])) ?? null,
      sync: (p.cover_id && (await one('SELECT * FROM syncs WHERE cover_id=$1', [p.cover_id]))) || null, design: d, renders: await q(`SELECT r.*, a.bytes, a.filename FROM renders r LEFT JOIN assets a ON a.id=r.video_asset_id WHERE r.project_id=$1 ORDER BY r.created_at DESC LIMIT 20`, [p.id]),
      jobs: await q(`SELECT id,type,status,progress,message,error,attempts,max_attempts,created_at,payload->>'coverId' AS cover_id FROM jobs WHERE project_id=$1 AND status IN ('queued','running','failed') AND type<>'research' ORDER BY created_at DESC LIMIT 12`, [p.id]),
      cloud: await q('SELECT f.*, c.label FROM cloud_files f JOIN connections c ON c.id=f.connection_id WHERE f.project_id=$1 ORDER BY f.path', [p.id]), publications: await q('SELECT * FROM publications WHERE project_id=$1 ORDER BY created_at DESC', [p.id]),
      aceTasks: await q('SELECT id,purpose,capability,status,task_id,list_price_usd,created_at,finished_at,error FROM ace_tasks WHERE project_id=$1 ORDER BY created_at DESC LIMIT 20', [p.id]), aceReady: !!(await aceAccount(r.user.id)), by_itself: (await one(`SELECT ${BY_ITSELF} AS yes FROM projects p WHERE p.id=$1`, [p.id]))!.yes,
    };
  });
  app.patch('/api/projects/:id', async (r) => {
    const p = await mine(r), b = z.object({ name: z.string().trim().min(1).max(200), favorite: z.boolean(), archived: z.boolean(), tags: z.array(z.string().trim().min(1).max(40)).max(20), auto: z.boolean(), settings: SettingsSchema }).partial().parse(r.body), { tags, settings, ...v } = b;
    await update('projects', p.id, { ...v, ...(tags ? { tags: new TextArray([...new Set(tags)]) } : {}), ...(settings ? { settings: { ...p.settings, ...settings } } : {}), updated_at: new Date() }); if (settings?.workflow && (settings.workflow === 'reproduce') !== isReproduced(p)) await changeWay(p, settings.workflow); await advance(p.id); return { ok: true };
  });
  app.delete('/api/projects/:id', async (r) => {
    const p = await mine(r); await forget(p); await audit(r.user.id, 'project.deleted', p.id, { name: p.name }); await emit(r.user.id, 'project', p.id); return { ok: true };
  });
  app.post('/api/projects/:id/duplicate', async (r) => {
    const p = await mine(r), s = (await one('SELECT * FROM songs WHERE id=$1', [p.song_id]))!;
    const n = await tx(async (c) => {
      const { id: _i, created_at: _c, ...song } = s, ns = await insert('songs', song, c), np = await insert('projects', { user_id: p.user_id, song_id: ns.id, name: `${p.name} (copy)`, settings: p.settings, rights: p.rights }, c);
      const ly = await one('SELECT * FROM lyrics WHERE project_id=$1', [p.id], c); if (ly) await insert('lyrics', { project_id: np.id, body: ly.body, source: ly.source, rights_note: ly.rights_note, reviewed: ly.reviewed }, c);
      const d = await one('SELECT doc FROM designs WHERE project_id=$1', [p.id], c); if (d) await insert('designs', { project_id: np.id, doc: d.doc }, c); return np;
    });
    if (p.source_asset_id) { const a = await getAsset(r.user.id, p.source_asset_id); await withTemp(async (dir) => { const c = await saveAsset({ userId: r.user.id, projectId: n.id, kind: 'source', file: await toLocal(a, dir), filename: a.filename, mime: a.mime, duration: a.duration_sec, meta: a.meta }); await update('projects', n.id, { source_asset_id: c.id }); }); }
    await advance(n.id); return { id: n.id };
  });

  // ---- queue controls, for one or many projects ----
  app.post('/api/projects/actions', async (r) => {
    const b = z.object({ ids: z.array(Id).min(1).max(1000), action: z.enum(['start', 'pause', 'resume', 'cancel', 'retry', 'prioritize', 'normal', 'archive', 'delete', 'approve', 'render', 'move_up', 'move_down']) }).parse(r.body);
    const ps = await q('SELECT * FROM projects WHERE id=ANY($1) AND user_id=$2 ORDER BY priority DESC, position', [b.ids, r.user.id]); let n = 0;
    for (const p of ps) {
      switch (b.action) {
        case 'pause': await update('projects', p.id, { paused: true }); break;
        case 'start': case 'resume': await update('projects', p.id, { paused: false, cancelled: false, ...(b.action === 'start' ? { auto: true } : {}) }); break;
        // ACE tasks already sent cannot be recalled and will be billed, so their results are still collected.
        case 'cancel': await update('projects', p.id, { cancelled: true }); await q(`UPDATE jobs SET status='dismissed', finished_at=now() WHERE project_id=$1 AND status IN ('queued','running') AND NOT payload ? 'inflight'`, [p.id]); break;
        case 'retry': if (p.status !== 'failed' && !p.cancelled) continue; if (p.cancelled) p.cancelled = !!(await update('projects', p.id, { cancelled: false })) && false; await retry(p); break;
        case 'prioritize': case 'normal': await update('projects', p.id, { priority: b.action === 'prioritize' ? 10 : 0 }); break;
        case 'move_up': case 'move_down': { const up = b.action === 'move_up', o = await one(`SELECT id,position FROM projects WHERE user_id=$1 AND priority=$2 AND NOT archived AND batch_id IS NOT DISTINCT FROM $4 AND position ${up ? '<' : '>'} $3 ORDER BY position ${up ? 'DESC' : 'ASC'} LIMIT 1`, [r.user.id, p.priority, p.position, p.batch_id]); if (o) { await update('projects', p.id, { position: o.position }); await update('projects', o.id, { position: p.position }); } break; }
        case 'archive': await update('projects', p.id, { archived: true, paused: p.status !== 'completed' }); break;
        case 'approve': if (p.status !== 'awaiting_review') continue; await approveCover(p.cover_id, r.user.email); break;
        case 'render': if (p.status !== 'ready_to_render' || !(await tryVideo(p))) continue; break;
        case 'delete': await forget(p); break;
      }
      n++; if (b.action !== 'delete') await advance(p.id);
    }
    await audit(r.user.id, `projects.${b.action}`, null, { count: n }); await emit(r.user.id, 'project'); return { changed: n };
  });

  // ---- stages ----
  app.post('/api/projects/:id/song', async (r) => {
    const p = await mine(r), b = SongInput.extend({ confirm: z.boolean().default(true) }).parse(r.body);
    await update('songs', p.song_id, { title: b.title, artist: b.artist, album: b.album ?? null, year: b.year ?? null, version: b.version ?? null, genre: b.genre ?? null, duration_sec: b.durationSec ?? null, isrc: b.isrc ?? null, ...(b.artworkUrl ? { artwork_url: b.artworkUrl } : {}), ...(b.confirm ? { confirmed_at: new Date() } : { confirmed_at: null, candidates: [], external: {} }) });
    await update('projects', p.id, { name: songName(b) }); await advance(p.id, { clear: true }); return { ok: true };
  });
  /** Title, singer and the rest can be changed at any time, also when everything is finished. */
  app.patch('/api/projects/:id/song', async (r) => { const p = await mine(r), b = SongEdit.parse(r.body); if (Object.keys(b).length) { await editSong(p, b); await audit(r.user.id, 'song.edited', p.id, { changed: Object.keys(b) }); await advance(p.id); } return { ok: true }; });
  /** What the catalogues know about it. Nothing is changed: the user sees it first. */
  app.get('/api/projects/:id/song/lookup', async (r) => { const p = await mine(r), b = z.object({ title: z.string().trim().min(1, 'Enter a song title.').max(200), artist: z.string().trim().max(200).default('') }).parse(r.query), s = (await one('SELECT version, duration_sec FROM songs WHERE id=$1', [p.song_id]))!; return lookUp({ title: b.title, artist: b.artist || undefined, version: s.version ?? undefined, durationSec: s.duration_sec ?? undefined }); });
  app.post('/api/projects/:id/source', async (r) => {
    const p = await mine(r); await files(r, async (f, name) => { await attachSource(p, f, name); });
    await audit(r.user.id, 'source.uploaded', p.id); await advance(p.id, { clear: true }); return { ok: true };
  });
  app.post('/api/projects/:id/source-url', async (r) => { const p = await mine(r), b = z.object({ url: z.url({ protocol: /^https?$/ }).max(1000), note: z.string().max(500).default('') }).parse(r.body); await update('projects', p.id, { settings: { ...p.settings, sourceUrl: b.url, sourceNote: b.note }, source_asset_id: null }); await advance(p.id, { clear: true }); return { ok: true }; });
  app.post('/api/projects/:id/rights', async (r) => { const p = await mine(r), b = RightsSchema.parse(r.body); await update('projects', p.id, { rights: { ...b, at: new Date().toISOString(), by: r.user.email } }); await audit(r.user.id, 'rights.confirmed', p.id, b); await advance(p.id, { clear: true }); return { ok: true }; });

  app.post('/api/projects/:id/prompts', async (r) => { // write another direction
    const p = await mine(r), b = z.object({ preference: z.string().trim().max(300).optional(), instruction: z.string().trim().max(500).optional() }).parse(r.body ?? {});
    if (!(await one('SELECT 1 FROM analyses WHERE asset_id=$1', [p.source_asset_id]))) throw new UserError('The recording has to be analyzed first.');
    await enqueue({ type: 'arrange', userId: r.user.id, projectId: p.id, payload: b }); await advance(p.id, { clear: true }); return { ok: true };
  });
  app.put('/api/projects/:id/prompts/:prompt', async (r) => { // saved as a new entry, so the text used by earlier versions stays on record
    const p = await mine(r), old = await one('SELECT * FROM prompts WHERE id=$1 AND project_id=$2', [Id.parse((r.params as any).prompt), p.id]); if (!old) throw new UserError('Arrangement not found.', 404);
    const b = z.object({ name: z.string().trim().min(1).max(80), caption: z.string().trim().min(20, 'Describe the arrangement in a little more detail.').max(1900), exclusions: z.string().trim().max(400), referenceMode: z.enum(['score', 'audio']), author: z.enum(['you', 'claude']).default('you') }).parse(r.body), used = await one('SELECT 1 FROM covers WHERE prompt_id=$1', [old.id]);
    const v = { name: b.name, caption: b.caption, exclusions: b.exclusions, reference_mode: b.referenceMode }, same = old.caption === b.caption && old.exclusions === b.exclusions && old.reference_mode === b.referenceMode;
    const row = used && !same ? await insert('prompts', { ...v, user_id: r.user.id, project_id: p.id, author: b.author, reasoning: `Edited from "${old.name}"` }) : await update('prompts', old.id, { ...v, ...(same ? {} : { author: b.author, ...(b.author === 'claude' ? { reasoning: 'Written in a Claude chat' } : {}) }) }); await update('projects', p.id, { prompt_id: row!.id }); await emit(r.user.id, 'project', p.id); return row;
  });
  app.post('/api/projects/:id/prompts/:prompt/select', async (r) => { const p = await mine(r), x = await one('SELECT id FROM prompts WHERE id=$1 AND user_id=$2', [Id.parse((r.params as any).prompt), r.user.id]); if (!x) throw new UserError('Arrangement not found.', 404); await update('projects', p.id, { prompt_id: x.id }); await emit(r.user.id, 'project', p.id); return { ok: true }; });
  app.post('/api/projects/:id/prompts/use-saved', async (r) => { const p = await mine(r), s = await one('SELECT * FROM prompts WHERE id=$1 AND user_id=$2', [Id.parse((r.body as any)?.promptId), r.user.id]); if (!s) throw new UserError('Saved prompt not found.', 404); const n = await insert('prompts', { user_id: r.user.id, project_id: p.id, name: s.name, caption: s.caption, exclusions: s.exclusions, reference_mode: s.reference_mode, author: 'you', reasoning: 'Reused from your saved prompts' }); await update('projects', p.id, { prompt_id: n.id }); await advance(p.id); return n; });
  app.get('/api/prompts', async (r) => q(`SELECT x.*, p.name AS project FROM prompts x LEFT JOIN projects p ON p.id=x.project_id WHERE x.user_id=$1 AND (x.favorite OR x.project_id IS NULL OR EXISTS (SELECT 1 FROM covers c WHERE c.prompt_id=x.id AND c.approved_at IS NOT NULL)) ORDER BY x.favorite DESC, x.created_at DESC LIMIT 100`, [r.user.id]));
  app.patch('/api/prompts/:id', async (r) => { const b = z.object({ favorite: z.boolean() }).parse(r.body); await q('UPDATE prompts SET favorite=$3 WHERE id=$1 AND user_id=$2', [Id.parse((r.params as any).id), r.user.id, b.favorite]); await emit(r.user.id, 'project'); return { ok: true }; });

  app.post('/api/projects/:id/generate', async (r) => {
    const p = await mine(r), b = z.object({ promptId: Id.optional() }).parse(r.body ?? {}), id = b.promptId ?? p.prompt_id; if (isReproduced(p)) throw notArranged();
    if (!p.source_asset_id || !p.rights) throw new UserError('Add a recording and confirm your rights first.'); if (!(await aceAccount(r.user.id))) throw new UserError('This studio does not order covers itself. Ask Claude to make it, or add a finished cover.', 409, 'not_configured');
    if (!(await one('SELECT 1 FROM prompts WHERE id=$1 AND project_id=$2', [id, p.id]))) throw new UserError('Write an arrangement first.');
    const cv = await tx(async (c) => { await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`project:${p.id}`]); if (await one(`SELECT 1 FROM jobs WHERE project_id=$1 AND type='cover' AND status IN ('queued','running')`, [p.id], c)) throw new UserError('A version is already being generated.', 409, 'busy'); return newCover(p, id, c); });
    await advance(p.id, { clear: true }); return { coverId: cv.id };
  });
  /** Covers made elsewhere, with their singer or without: as links in JSON, or as uploaded files. With `cover` the files are other music for that version. */
  app.post('/api/projects/:id/covers/import', async (r) => {
    const p = await mine(r), Link = z.url({ protocol: /^https?$/ }).max(4000); let out: { versions: number[] };
    if (r.isMultipart()) out = await form(r, 12, (given, f) => takeFiles(p, given, f.cover ? Id.parse(f.cover) : undefined));
    else {
      const b = z.object({ urls: z.array(Link).min(1).max(4), lyricsUrl: Link.optional(), uploadId: z.string().regex(/^[a-z]{1,4}_[0-9a-z]{2,60}$/i).optional() }).parse(r.body); out = await importCovers(p, b.urls.map((url) => ({ url, lyricsUrl: b.lyricsUrl })));
      const mute = b.lyricsUrl ? await q(`SELECT * FROM covers WHERE project_id=$1 AND version_no=ANY($2) AND words IS NULL AND status IN ('splitting','ready')`, [p.id, out.versions]) : [], words = mute.length ? await wordsAt(b.lyricsUrl!) : ''; // versions that came without their words
      if (words) { for (const c of mute) await fillWords((await update('covers', c.id, { words }))!); await advance(p.id, { clear: true }); }
      if (b.uploadId) await q(`UPDATE assets SET meta=meta||$2 WHERE id=$1`, [p.source_asset_id, JSON.stringify({ aceId: b.uploadId })]); // next time the recording need not be sent to ACE Music again
    }
    await audit(r.user.id, 'cover.imported', p.id, out); return out;
  });
  /** The whole song as an MP3, which is what ACE Music gets when a song is re-produced. */
  app.get('/api/projects/:id/song.mp3', async (r, rep) => {
    const p = await mine(r), a = p.source_asset_id && (await one('SELECT * FROM assets WHERE id=$1', [p.source_asset_id])); if (!a) throw new UserError('Add a recording first.', 404); const s = (await one('SELECT title, artist FROM songs WHERE id=$1', [p.song_id])) as any;
    rep.header('content-disposition', disposition(`${safeName(songName(s))}.mp3`)).type('audio/mpeg'); if (a.mime === 'audio/mpeg') return rep.header('content-length', Number(a.bytes)).send(await openRead(a.storage_key));
    return rep.send(await withTemp(async (dir) => readFile(await toMp3(await toLocal(a, dir), join(dir, 'song.mp3')))));
  });
  /** What ACE Music made from the song, for a song that is re-produced. */
  app.post('/api/projects/:id/instrumentals', async (r) => { const p = await mine(r), out = await form(r, 4, (given) => takeRemade(p, given)); await audit(r.user.id, 'instrumental.added', p.id, out); return out; });
  app.post('/api/projects/:id/parts', async (r) => { await splitAgain(await mine(r)); return { ok: true }; });
  /** Claude takes a song before it makes the cover, so that two chats never pay for the same one. */
  app.post('/api/projects/:id/covers/start', async (r) => {
    const p = await mine(r), { again } = z.object({ again: z.boolean().default(false) }).parse(r.body ?? {}); if (isReproduced(p)) throw notArranged();
    if (!p.source_asset_id || !p.rights) throw new UserError('Add a recording and confirm your rights first.'); if (!p.prompt_id) throw new UserError('This song is still being analyzed. Try again in a minute.');
    if (p.paused || p.cancelled) throw new UserError(`This song is ${p.cancelled ? 'cancelled' : 'paused'}. The user can resume it on its page.`); return startCover(p.id, { again });
  });
  /** With `stop` no other song could be made either, such as without credits. Then it is not this song that failed. */
  app.post('/api/projects/:id/covers/release', async (r) => {
    const p = await mine(r), { problem, stop } = z.object({ problem: z.string().trim().min(1).max(300).optional(), stop: z.boolean().default(false) }).parse(r.body ?? {}), stopped = !!problem && stop && (await stopWork(p, problem)), gone = !problem && !!p.making_until && +p.making_until > Date.now() && (await chatIsGone(r.user.id));
    if (!stopped) { await releaseCover(p.id, problem ? `Claude could not make this cover: ${problem}` : gone ? 'Claude stopped before this cover was done.' : undefined); await workGoesWell(r.user.id); } await audit(r.user.id, 'cover.released', p.id, { problem, stopped }); return { ok: true, stopped };
  });
  app.post('/api/projects/:id/claude', async (r) => { const p = await mine(r); await askClaude(p, z.object({ do: z.enum(['cover', 'research', 'nothing']) }).parse(r.body).do); return { ok: true }; });
  const needApi = async (r: FastifyRequest) => { if (!(await aceAccount(r.user.id))) throw new UserError('This needs a paid ACE Music API key, which this studio does not use.', 409, 'not_configured'); };
  const cover = async (r: FastifyRequest, p: Row) => { const c = await one('SELECT * FROM covers WHERE id=$1 AND project_id=$2', [Id.parse((r.params as any).cover), p.id]); if (!c) throw new UserError('Version not found.', 404); return c; };
  app.post('/api/projects/:id/covers/:cover/approve', async (r) => { const p = await mine(r), c = await cover(r, p); if (c.status !== 'ready') throw new UserError('That version is not finished.'); await approveCover(c.id, r.user.email); await update('projects', p.id, { cover_id: c.id }); await audit(r.user.id, 'cover.approved', c.id); await advance(p.id, { clear: true }); return { ok: true }; });
  app.post('/api/projects/:id/covers/:cover/select', async (r) => { const p = await mine(r), c = await cover(r, p); await update('projects', p.id, { cover_id: c.id }); await fillWords(c); await q(`UPDATE jobs SET payload=payload-'spare' WHERE type IN ('split','fit') AND status='queued' AND payload->>'coverId'=$1`, [c.id]); await advance(p.id, { clear: true }); return { ok: true }; });
  app.post('/api/projects/:id/covers/:cover/fetch-again', async (r) => {
    const p = await mine(r), c = await cover(r, p); if (c.status !== 'failed' || (!c.sung_asset_id && !c.import?.url && !c.import?.assetId && !c.import?.stems)) throw new UserError('There is nothing to try again for this version.');
    const now = (await restartCover(c))!; if ((await one('SELECT status FROM covers WHERE id=$1', [p.cover_id]))?.status !== 'ready') await update('projects', p.id, { cover_id: c.id });
    if (now.status === 'splitting') await enqueueSplit(p, c.id, false); else if (now.status === 'fitting') await enqueueFit(p, c.id, false); else await enqueue({ type: 'cover', userId: r.user.id, projectId: p.id, payload: { coverId: c.id, inflight: true }, dedupe: `cover:${c.id}` }); await advance(p.id, { clear: true }); return { ok: true };
  });
  app.post('/api/projects/:id/covers/:cover/vocal-check', async (r) => { await needApi(r); const p = await mine(r), c = await cover(r, p); await enqueue({ type: 'vocal_check', userId: r.user.id, projectId: p.id, payload: { coverId: c.id } }); await emit(r.user.id, 'project', p.id); return { ok: true }; });
  app.post('/api/projects/:id/detailed', async (r) => { await needApi(r); const p = await mine(r); await update('projects', p.id, { settings: { ...p.settings, detailed: true } }); await q('UPDATE syncs SET lyrics_version=0 WHERE project_id=$1 AND method NOT LIKE $2', [p.id, 'Edited%']); await advance(p.id); return { ok: true }; });

  app.put('/api/projects/:id/lyrics', async (r) => {
    const p = await mine(r), b = z.object({ body: z.string().trim().min(1, 'The lyrics are empty.').max(20_000), source: z.enum(['typed', 'file', 'licensed', 'public_domain', 'transcribed', 'sung', 'claude', 'heard']).default('typed'), rightsConfirmed: z.literal(true, { error: 'Confirm that you may use these lyrics.' }), rightsNote: z.string().max(500).default(''), version: z.number().int().min(0) }).parse(r.body);
    if (!parseLyrics(b.body).length) throw new UserError('There are no sung lines in that text.'); const old = await one('SELECT version, body FROM lyrics WHERE project_id=$1', [p.id]);
    if ((old?.version ?? 0) !== b.version) throw new UserError('These lyrics were changed on another device. Reload to see the newer text.', 409, 'conflict');
    const bump = old && old.body === b.body ? 0 : 1, ok = await one(`INSERT INTO lyrics (project_id,body,source,rights_note,reviewed) VALUES ($1,$2,$3,$4,true) ON CONFLICT (project_id) DO UPDATE SET body=$2, source=$3, rights_note=$4, reviewed=true, version=lyrics.version+$6, updated_at=now() WHERE lyrics.version=$5 RETURNING version`, [p.id, b.body, b.source, b.rightsNote || null, b.version, bump]);
    if (!ok) throw new UserError('These lyrics were changed on another device. Reload to see the newer text.', 409, 'conflict'); await wordsGiven(p.id); await audit(r.user.id, 'lyrics.saved', p.id, { source: b.source }); await advance(p.id, { clear: true }); return { version: ok.version };
  });
  /** Words from Claude: what the user dictated, what Claude wrote for them, or what ACE Music read from the user's upload. The user still has to read and confirm them. */
  app.post('/api/projects/:id/lyrics/draft', async (r) => {
    const p = await mine(r), b = z.object({ body: z.string().trim().min(1, 'The lyrics are empty.').max(20_000), replace: z.boolean().default(false) }).parse(r.body), body = withoutRemarks(b.body); if (!parseLyrics(body).length) throw new UserError('There are no sung lines in that text.');
    const ok = await one(`INSERT INTO lyrics (project_id,body,source,reviewed) VALUES ($1,$2,'claude',false) ON CONFLICT (project_id) DO UPDATE SET body=$2, source='claude', rights_note=NULL, reviewed=false, version=lyrics.version+1, updated_at=now() WHERE $3 OR NOT lyrics.reviewed RETURNING version`, [p.id, body, b.replace]);
    if (!ok) throw new UserError('This song has words that the user has checked already. Replace them only if the user asked for that.', 409, 'reviewed'); await wordsGiven(p.id); await audit(r.user.id, 'lyrics.drafted', p.id); await advance(p.id, { clear: true }); return { version: ok.version };
  });
  /** The studio listens for the words once more, after it could not write them down. */
  app.post('/api/projects/:id/words', async (r) => { await writeWords(await mine(r)); return { ok: true }; });
  app.post('/api/projects/:id/lyrics/transcribe', async (r) => { await needApi(r); const p = await mine(r); if (!p.source_asset_id || !p.rights) throw new UserError('Add a recording and confirm your rights first.'); await enqueue({ type: 'describe', userId: r.user.id, projectId: p.id }); await emit(r.user.id, 'project', p.id); return { ok: true }; });
  app.post('/api/projects/:id/sync', async (r) => { const p = await mine(r); if (!p.cover_id || !(await one('SELECT 1 FROM lyrics WHERE project_id=$1', [p.id]))) throw new UserError('Approve an instrumental and add lyrics first.'); await timeAgain(p); return { ok: true }; });
  app.put('/api/projects/:id/sync', async (r) => {
    const p = await mine(r), b = z.object({ coverId: Id, version: z.number().int(), lines: LinesSchema }).parse(r.body), cv = await one('SELECT duration_sec FROM covers WHERE id=$1 AND project_id=$2', [b.coverId, p.id]); if (!cv) throw new UserError('Version not found.', 404);
    const ok = await one(`UPDATE syncs SET lines=$3, version=version+1, updated_at=now(), method=CASE WHEN method LIKE 'Edited%' THEN method ELSE 'Edited by you. '||method END WHERE cover_id=$1 AND version=$2 RETURNING version`, [b.coverId, b.version, JSON.stringify(b.lines)]);
    if (!ok) throw new UserError('The timing was changed on another device. Reload to see the newer version.', 409, 'conflict'); await emit(r.user.id, 'project', p.id); return { version: ok.version, problems: timingProblems(b.lines, cv.duration_sec) };
  });
  app.get('/api/projects/:id/lyrics.:ext', async (r, rep) => { const p = await mine(r), s = (await one('SELECT * FROM songs WHERE id=$1', [p.song_id]))!, y = await one('SELECT lines FROM syncs WHERE cover_id=$1', [p.cover_id]), ext = (r.params as any).ext; if (!y) throw new UserError('There is no synchronized text yet.', 404); rep.header('content-disposition', disposition(`${safeName(s.title)}.${ext === 'srt' ? 'srt' : 'lrc'}`)).type('text/plain; charset=utf-8'); return ext === 'srt' ? toSrt(y.lines) : toLrc(y.lines, s as any, true); });

  app.put('/api/projects/:id/design', async (r) => {
    const p = await mine(r), b = z.object({ doc: DesignSchema, version: z.number().int().min(0) }).parse(r.body), files = await q('SELECT id FROM assets WHERE user_id=$1 AND id=ANY($2::uuid[])', [r.user.id, [b.doc.background.assetId, b.doc.brand.logoAssetId].filter(Boolean)]), doc = onlyWith(files.map((a) => a.id), b.doc);
    const ok = await one(`INSERT INTO designs (project_id,doc) VALUES ($1,$2) ON CONFLICT (project_id) DO UPDATE SET doc=$2, version=designs.version+1, updated_at=now() WHERE designs.version=$3 RETURNING version`, [p.id, JSON.stringify(doc), b.version]); if (!ok) throw new UserError('The design was changed on another device. Reload to see it.', 409, 'conflict'); await emit(r.user.id, 'project', p.id); return { version: ok.version };
  });
  app.post('/api/projects/:id/render', async (r) => {
    const p = await mine(r), b = z.object({ kind: z.enum(['full', 'preview']).default('full') }).parse(r.body ?? {}); return { renderId: await startVideo(p, b.kind) };
  });
  app.post('/api/projects/:id/cloud', async (r) => { const p = await mine(r), b = z.object({ connectionId: Id }).parse(r.body); if (!(await one('SELECT 1 FROM connections WHERE id=$1 AND user_id=$2', [b.connectionId, r.user.id]))) throw new UserError('Storage connection not found.', 404); await enqueue({ type: 'cloud', userId: r.user.id, projectId: p.id, payload: b, dedupe: `cloud:${p.id}:${b.connectionId}` }); await emit(r.user.id, 'project', p.id); return { ok: true }; });
  app.get('/api/projects/:id/download.zip', async (r, rep) => {
    const p = await mine(r), z2 = new yazl.ZipFile(); for (const f of await projectFiles(p, ['original', 'instrumental', 'video', 'thumbnail', 'lyrics', 'prompt', 'metadata'])) { const path = ['Karaoke Cover Studio', ...f.path].join('/'); if (f.asset) z2.addReadStreamLazy(path, { compress: false, size: f.bytes }, (cb) => { openRead(f.asset!.storage_key).then((s) => cb(null, s), (e) => cb(e, null as any)); }); else z2.addBuffer(Buffer.from(f.text!), path); }
    z2.end(); return rep.header('content-disposition', disposition(`${safeName(p.name)}.zip`)).type('application/zip').send(z2.outputStream);
  });

  // ---- files ----
  app.post('/api/assets', async (r) => {
    const out: Row[] = []; await files(r, async (f, name, fields) => {
      const kind = fields.kind === 'logo' ? 'logo' : 'background', i = await probe(f), still = /png|image|jpeg|webp|mjpeg/.test(i.format), ok = still ? /png_pipe|jpeg_pipe|webp_pipe|image2/.test(i.format) : i.hasVideo && /mp4|mov|matroska|webm/.test(i.format); if (!ok || (kind === 'logo' && !still)) throw new UserError(kind === 'logo' ? 'Use a PNG, JPEG or WebP image for the logo.' : 'Use a PNG, JPEG or WebP image, or an MP4, MOV or WebM video.');
      const mime = /png/.test(i.format) ? 'image/png' : /webp/.test(i.format) ? 'image/webp' : still ? 'image/jpeg' : /webm|matroska/.test(i.format) ? 'video/webm' : 'video/mp4'; out.push(await saveAsset({ userId: r.user.id, kind, file: f, filename: safeName(name), mime, duration: still ? null : i.duration, meta: { width: i.width, height: i.height, still } }));
    }, 10); return out;
  });
  app.get('/api/assets', async (r) => { const f = z.object({ kind: z.string().max(100), q: z.string().max(200).default(''), limit: z.coerce.number().int().min(1).max(200).default(100) }).parse(r.query); return q(`SELECT a.id,a.kind,a.filename,a.mime,a.bytes,a.duration_sec,a.meta,a.created_at,a.project_id,p.name AS project FROM assets a LEFT JOIN projects p ON p.id=a.project_id WHERE a.user_id=$1 AND a.kind=ANY($2) AND a.filename ILIKE $3 ORDER BY a.created_at DESC LIMIT ${f.limit}`, [r.user.id, f.kind.split(','), `%${f.q.replace(/[\\%_]/g, '\\$&')}%`]); });
  app.delete('/api/assets/:id', async (r) => { const a = await getAsset(r.user.id, Id.parse((r.params as any).id)); if (!['background', 'logo'].includes(a.kind)) throw new UserError('Delete the project to remove its audio and video.'); await dropAssets('id=$1', [a.id]); return { ok: true }; });
  app.get('/api/assets/:id/file', async (r, rep) => {
    const a = await getAsset(r.user.id, Id.parse((r.params as any).id)), size = Number(a.bytes), m = r.headers.range?.match(/^bytes=(\d*)-(\d*)$/); rep.header('accept-ranges', 'bytes').header('cache-control', 'private, max-age=86400, immutable').header('etag', `"${a.sha256}"`).type(a.mime).header('x-content-type-options', 'nosniff');
    if ((r.query as any).download !== undefined) rep.header('content-disposition', disposition(a.filename));
    if (m && (m[1] || m[2])) { const s = m[1] ? +m[1] : Math.max(0, size - +m[2]), e = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1; if (s > e || s >= size) return rep.code(416).header('content-range', `bytes */${size}`).send(); return rep.code(206).header('content-range', `bytes ${s}-${e}/${size}`).header('content-length', e - s + 1).send(await openRead(a.storage_key, { start: s, end: e })); }
    if (r.headers['if-none-match'] === `"${a.sha256}"`) return rep.code(304).send(); return rep.header('content-length', size).send(await openRead(a.storage_key));
  });

  app.get('/api/templates', async (r) => ({ builtin: TEMPLATES, mine: (await q('SELECT id,name,doc,created_at FROM templates WHERE user_id=$1 ORDER BY created_at DESC', [r.user.id])).map((t) => ({ ...t, doc: fullDesign(t.doc) })) }));
  app.post('/api/templates', async (r) => { const b = z.object({ name: z.string().trim().min(1, 'Name the template.').max(60), doc: DesignSchema }).parse(r.body); frameSize(b.doc.aspect, b.doc.resolution); return insert('templates', { user_id: r.user.id, ...b }); });
  app.delete('/api/templates/:id', async (r) => { await q('DELETE FROM templates WHERE id=$1 AND user_id=$2', [Id.parse((r.params as any).id), r.user.id]); return { ok: true }; });
}
export const disposition = (n: string) => `attachment; filename="${n.replace(/[^\x20-\x7e]|["\\]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(n).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`;
