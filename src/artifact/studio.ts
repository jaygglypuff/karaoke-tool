/** Answers the calls the screens make, inside the browser: same addresses, same rules and same words as src/server/routes. */
import { z, ZodError } from 'zod';
import { ApiError, refresh, toast, type Platform } from '../web/api.ts';
import { arrangeByRule, STYLES, type ArrangeInput } from '../shared/arrange.ts';
import { onlyWith, TEMPLATES } from '../shared/design.ts';
import { readId3, tagSize } from '../shared/id3.ts';
import { parseLyrics, sungWords, timingProblems, toLrc, toSrt } from '../shared/lyrics.ts';
import { safeName, withoutExt } from '../shared/names.ts';
import { COMPARE_RATE, sortFiles, type Part } from '../shared/parts.ts';
import { lengthProblem, peaks } from '../shared/pcm.ts';
import { DesignSchema, LinesSchema, RightsSchema, SettingsSchema, SongEdit } from '../shared/schema.ts';
import { compareTakes, looksLikeVoice, stemRole } from '../shared/take.ts';
import { ACE_PRICES, RIGHTS_BASIS, STATUSES } from '../shared/types.ts';
import { soundFiles } from '../shared/unzip.ts';
import { pack, restore } from './backup.ts';
import { canWrite, hosted, save, write } from './claude.ts';
import { Final, Unreachable, type Engine } from './engine.ts';
import { change, progressOf } from './jobs.ts';
import { addCovers, addPrompt, advance, announce, byHand, coverOf, designOf, dropNext, enqueue, exchange, mayExchange, newSong, now, rename, retry, startVideo, uid, type Handed } from './rules.ts';
import { addSong, allSongs, brief, clear, dropFile, dropSong, edit, editLists, expose, fileUrl, getFile, getLists, getSong, has, lasting, listen, mark, missing, putFile, takeBack, tell, TIMER, type Asset, type Job, type Song } from './store.ts';
import { unzip } from './zip.ts';

interface Ask { p: string[]; q: URLSearchParams; body: any; file?: File; /** All files of one upload. */ files?: File[]; fields?: Record<string, string> }
const routes: { method: string; at: RegExp; run: (a: Ask) => unknown }[] = [], on = (method: string, path: string, run: (a: Ask) => unknown) => { routes.push({ method, at: new RegExp(`^${path.replace(/\./g, '\\.').replace(/:\w+/g, '([^/]+)')}$`), run }); };
const song = (id: string): Song => { const s = getSong(id); if (!s) throw missing(); return s; }, no = (m: string, status = 400, code?: string): never => { throw new ApiError(m, status, code); };
const Input = z.object({ title: z.string().trim().min(1, 'Enter a song title.').max(200), artist: z.string().trim().max(200).default(''), album: z.string().trim().max(200).nullish(), year: z.number().int().min(1000).max(2100).nullish(), version: z.string().trim().max(100).nullish(), genre: z.string().max(80).nullish() });
const details = (b: z.infer<typeof Input>): Song['song'] => ({ title: b.title, artist: b.artist, album: b.album ?? null, year: b.year ?? null, version: b.version ?? null, genre: b.genre ?? null, writers: null, about: null, links: [] });
let engine: Engine;

// ---- what the lists show ----
const job = (j: Job) => ({ ...j, ...progressOf(j), max_attempts: 3 }), thumb = (s: Song) => s.renders.filter((r) => r.kind === 'full' && r.status === 'done').at(-1)?.thumbnail_asset_id ?? null;
/** A song whose files are on another device says so, whatever it still needs there. */
const stateOf = (s: Song) => (s.away?.length ? 'elsewhere' : s.status), finished = (s: Song) => s.covers.filter((c) => c.status === 'ready' && has(c.mp3_asset_id));
const row = (s: Song) => { const c = coverOf(s), j = s.jobs.filter((x) => x.status !== 'failed').at(-1); return { id: s.id, name: s.name, status: stateOf(s), status_note: s.status_note, auto: s.auto, paused: s.paused, favorite: s.favorite, archived: s.archived, tags: s.tags, batch_id: null, priority: s.priority, position: s.position, created_at: s.created_at, updated_at: s.updated_at, settings: s.settings, title: s.song.title, artist: s.song.artist, version: s.song.version, artwork_url: null, mp3_asset_id: c?.mp3_asset_id ?? null, duration_sec: c?.duration_sec ?? null, job: j ? job(j) : null, thumbnail_asset_id: thumb(s) }; };
const files = () => [...allSongs().flatMap((s) => Object.values(s.assets).filter((a) => has(a.id)).map((a) => ({ ...a, project_id: s.id, project: s.name }))), ...getLists().media.map((a) => ({ ...a, project_id: null, project: null }))];
const late = <T extends { created_at: string }>(a: T, b: T) => b.created_at.localeCompare(a.created_at);

on('GET', '/api/me', () => ({ id: 'local', name: '', email: '', prefs: getLists().prefs }));
on('PATCH', '/api/me', async ({ body }) => { const b = z.object({ prefs: z.record(z.string(), z.unknown()) }).parse(body); await editLists((l) => { Object.assign(l.prefs, b.prefs); }); return { ok: true }; });
on('GET', '/api/status', () => ({ paidApis: false, claudeConnected: false, ace: { ready: false, own: false, hint: null }, claude: false, writer: canWrite(), timer: { file: engine.timer.file, url: engine.timer.url, bytes: engine.timer.bytes, ready: has(TIMER) }, lasting: lasting(), account: hosted ? getLists().account ?? 'waiting' : 'off', spotify: false, email: false, worker: true, providers: {}, prices: ACE_PRICES, styles: STYLES.map((x) => x.name), rights: RIGHTS_BASIS }));
on('GET', '/api/dashboard', () => {
  const list = allSongs().filter((s) => !s.archived), by: Record<string, number> = {}, ready = allSongs().flatMap(finished); for (const s of list) { const k = stateOf(s); by[k] = (by[k] ?? 0) + 1; }
  const queue = allSongs().flatMap((s) => s.jobs.filter((j) => j.status !== 'failed').map((j) => ({ ...job(j), project_id: s.id, name: s.name, project_status: s.status, paused: s.paused, s }))).sort((a, b) => b.status.localeCompare(a.status) || b.s.priority - a.s.priority || a.s.position - b.s.position);
  return { byStatus: by, total: list.length, audioSec: ready.reduce((n, c) => n + (c.duration_sec ?? 0), 0), covers: ready.length, videos: allSongs().flatMap((s) => s.renders).filter((r) => r.kind === 'full' && r.status === 'done').length, storageBytes: files().reduce((n, a) => n + a.bytes, 0), monthCost: 0, queue: queue.slice(0, 12).map(({ s: _, ...j }) => j), queued: queue.length };
});
on('GET', '/api/notifications', () => { const n = getLists().notices; return { items: n, unread: n.filter((x) => !x.read_at).length }; });
on('POST', '/api/notifications/read', async ({ body }) => { const { projectId } = z.object({ projectId: z.uuid().optional() }).parse(body ?? {}); await editLists((l) => { for (const n of l.notices) if (!projectId || n.project_id === projectId) n.read_at ??= now(); }); return { ok: true }; });
for (const p of ['/api/connections', '/api/publications', '/api/cloud-files', '/api/batches']) on('GET', p, () => []); // these need a server

// ---- songs ----
on('GET', '/api/projects', async ({ q }) => {
  const f = z.object({ q: z.string().max(200).default(''), status: z.string().optional(), tag: z.string().optional(), favorite: z.enum(['1']).optional(), archived: z.enum(['1']).optional(), sort: z.enum(['updated', 'created', 'name', 'queue']).default('updated'), limit: z.coerce.number().int().min(1).max(500).default(100), offset: z.coerce.number().int().min(0).default(0) }).parse(Object.fromEntries(q)), st = f.status?.split(',').filter((s) => s === 'elsewhere' || (STATUSES as readonly string[]).includes(s)), t = f.q.toLowerCase();
  const all = allSongs().filter((s) => s.archived === !!f.archived && (s.name.toLowerCase().includes(t) || s.tags.includes(f.q)) && (!st || st.includes(stateOf(s))) && (!f.tag || s.tags.includes(f.tag)) && (!f.favorite || s.favorite)).sort({ updated: (a: Song, b: Song) => b.updated_at.localeCompare(a.updated_at), created: late<Song>, name: (a: Song, b: Song) => a.name.localeCompare(b.name), queue: (a: Song, b: Song) => b.priority - a.priority || a.position - b.position }[f.sort]);
  const items = all.slice(f.offset, f.offset + f.limit); await expose(items.map(thumb)); return { items: items.map(row), total: all.length };
});
on('POST', '/api/projects', async ({ body }) => { const b = z.object({ song: Input, auto: z.boolean().default(false), settings: SettingsSchema.default({}), rights: RightsSchema.nullish() }).parse(body), s = newSong({ song: details(b.song), auto: b.auto, settings: b.settings, rights: b.rights ?? null }); advance(s); await addSong(s); return { id: s.id }; }); // no notice: the user is adding the recording right now
const here = (id: string | null) => (has(id) ? id : null);
on('GET', '/api/projects/:id', async ({ p: [id] }) => {
  const s = song(id), c = coverOf(s), design = designOf(s), renders = [...s.renders].reverse().slice(0, 20); await expose([s.source_asset_id, ...s.covers.flatMap((x) => [x.mp3_asset_id, x.sung_asset_id]), ...renders.flatMap((r) => [r.video_asset_id, r.thumbnail_asset_id]), design.doc.background.assetId, design.doc.brand.logoAssetId]);
  return { ...s, status: stateOf(s), status_note: s.away?.length ? null : s.status_note, making_until: null, song: { ...s.song, confirmed_at: s.created_at, candidates: [], external: {}, artwork_url: null, source_platform: null }, source: s.source_asset_id ? s.assets[s.source_asset_id] ?? null : null, missing: s.away?.flatMap((x) => { const v = s.covers.find((y) => y.mp3_asset_id === x); return v ? `Instrumental, version ${v.version_no}` : s.assets[x]?.meta.video?.name ?? s.assets[x]?.filename ?? []; }), analyses: Object.fromEntries(Object.entries(s.analyses).map(([k, a]) => [k, { asset_id: k, ...a, detailed: false }])), prompts: [...s.prompts].reverse(), covers: s.covers.filter((v) => v.status !== 'ready' || s.away?.length || has(v.mp3_asset_id)).map((v) => ({ ...v, lossless_asset_id: here(v.lossless_asset_id), sung_asset_id: here(v.sung_asset_id), voice_asset_id: here(v.voice_asset_id) })).reverse(), sync: (c && s.syncs[c.id]) ?? null, design, renders: renders.map((r) => { const a = r.video_asset_id ? s.assets[r.video_asset_id] : null, j = s.jobs.find((x) => x.payload.renderId === r.id); return { ...r, progress: j ? progressOf(j).progress : 1, bytes: a?.bytes ?? null, filename: a?.filename ?? null }; }), jobs: [...s.jobs].reverse().slice(0, 12).map(job), cloud: [], publications: [], aceTasks: [], aceReady: false };
});
on('PATCH', '/api/projects/:id', async ({ p: [id], body }) => { const { settings, tags, ...v } = z.object({ name: z.string().trim().min(1).max(200), favorite: z.boolean(), archived: z.boolean(), tags: z.array(z.string().trim().min(1).max(40)).max(20), auto: z.boolean(), settings: SettingsSchema }).partial().parse(body); await change(id, (s) => { Object.assign(s, v); if (tags) s.tags = [...new Set(tags)]; if (settings) Object.assign(s.settings, settings); s.updated_at = now(); }); return { ok: true }; });
on('DELETE', '/api/projects/:id', async ({ p: [id] }) => { song(id); await remove(id); return { ok: true }; });
on('POST', '/api/projects/:id/duplicate', async ({ p: [id] }) => {
  const s = song(id), n = newSong({ song: s.song, auto: false, settings: s.settings, rights: s.rights }), src = s.source_asset_id ? s.assets[s.source_asset_id] : null, f = src && (await getFile(src.id)); n.name = `${s.name} (copy)`; if (s.lyrics) n.lyrics = { ...s.lyrics, version: 1 }; if (s.design) n.design = { doc: s.design.doc, version: 1 };
  if (src && f) { const a = { ...src, id: uid(), created_at: now() }; await putFile(a.id, f, a.mime); n.assets[a.id] = a; n.source_asset_id = a.id; } await announce(advance(n)); await addSong(n).catch(async (e) => { await takeBack(Object.keys(n.assets)); throw e; }); return { id: n.id };
});
/** Deleting is remembered, so that the copy kept with the user's account goes too. */
async function remove(id: string) { const at = Date.now(); await clear((l) => { l.gone[id] = at; l.notices = l.notices.filter((n) => n.project_id !== id); }, () => dropSong(id)); }
on('POST', '/api/projects/actions', async ({ body }) => {
  const b = z.object({ ids: z.array(z.uuid()).min(1).max(1000), action: z.enum(['start', 'pause', 'resume', 'cancel', 'retry', 'prioritize', 'normal', 'archive', 'delete', 'approve', 'render', 'move_up', 'move_down']) }).parse(body); let n = 0;
  for (const s of b.ids.flatMap((id) => getSong(id) ?? []).sort((x, y) => y.priority - x.priority || x.position - y.position)) {
    const id = s.id; switch (b.action) {
      case 'pause': await change(id, (x) => { x.paused = true; }); break;
      case 'start': case 'resume': await change(id, (x) => { x.paused = x.cancelled = false; if (b.action === 'start') x.auto = true; }); break;
      case 'cancel': await change(id, (x) => { x.cancelled = true; x.jobs = []; for (const r of x.renders) if (r.status === 'queued' || r.status === 'rendering') r.status = 'superseded'; for (const c of x.covers) { dropNext(x, c); if (c.status === 'queued') Object.assign(c, { status: 'failed', error: 'Cancelled before it was finished.' }); } }); break;
      case 'retry': if (s.status !== 'failed' && !s.cancelled) continue; await change(id, (x) => { x.cancelled = false; retry(x); }, true); break;
      case 'prioritize': case 'normal': await change(id, (x) => { x.priority = b.action === 'prioritize' ? 10 : 0; }); break;
      case 'move_up': case 'move_down': { const up = b.action === 'move_up', me = song(id), o = allSongs().filter((x) => x.priority === me.priority && !x.archived && (up ? x.position < me.position : x.position > me.position)).sort((x, y) => (up ? y.position - x.position : x.position - y.position))[0]; if (o) { await change(id, (x) => { x.position = o.position; }); await change(o.id, (x) => { x.position = me.position; }); } break; }
      case 'archive': await change(id, (x) => { x.archived = true; if (!x.away?.length) x.paused = x.status !== 'completed'; }); break;
      case 'approve': if (s.status !== 'awaiting_review') continue; await change(id, (x) => { coverOf(x)!.approved_at ??= now(); }); break;
      case 'render': if (s.status !== 'ready_to_render') continue; try { await change(id, (x) => { startVideo(x, 'full'); }, true); } catch (e) { if ((e as ApiError).status !== 400) throw e; continue; } break; // one that is not ready is left out
      case 'delete': await remove(id); break;
    } n++;
  } return { changed: n };
});

// ---- stages ----
on('PATCH', '/api/projects/:id/song', async ({ p: [id], body }) => { const b = SongEdit.parse(body); await change(id, (s) => { Object.assign(s.song, b); rename(s); s.updated_at = now(); }); return { ok: true }; });
on('POST', '/api/projects/:id/rights', async ({ p: [id], body }) => { const b = RightsSchema.parse(body); await change(id, (s) => { s.rights = { ...b, at: now() }; }, true); return { ok: true }; });
/** What a file is, and a mark to recognise it by when it is added again on another device. */
async function look(file: File): Promise<Pick<Asset, 'id' | 'mime' | 'bytes' | 'duration_sec' | 'meta' | 'sha256' | 'created_at'> & { ext: string }> {
  if (!file.size) no('That file is empty.'); const i = await engine.identify(file); return { id: uid(), ext: i.ext, mime: i.mime, bytes: file.size, duration_sec: i.duration, meta: { codec: i.codec, sampleRate: i.sampleRate, channels: i.channels }, sha256: await mark(file), created_at: now() };
}
/** Saves the files first. If the song cannot take them after all, they go again. */
async function attach(id: string, files: [Asset, Blob][], fn: (s: Song) => void) { const ids = files.map(([a]) => a.id); try { for (const [a, f] of files) await putFile(a.id, f, a.mime); await change(id, fn, true); await takeBack(ids); await expose(ids.filter(has)); } catch (e) { await takeBack(ids); throw e; } }
/** What was handed in, with the sound files that are inside a ZIP. */
async function unpacked(files: File[]): Promise<File[]> {
  const out: File[] = []; for (const f of files) { const [a, b, c, d] = new Uint8Array(await f.slice(0, 4).arrayBuffer()); if (a !== 0x50 || b !== 0x4b || c !== 3 || d !== 4) { out.push(f); continue; } const all = soundFiles(await unzip(f, 'This ZIP file is damaged or incomplete.')); if (typeof all === 'string') return no(all); for (const x of all) out.push(new File([await x.get()], x.name)); } return out;
}
/** The words that ACE Music writes into an MP3, as it was given them to sing. */
const wordsIn = async (f: Blob) => { const b = new Uint8Array(await f.slice(0, 10).arrayBuffer()), t = sungWords(readId3(new Uint8Array(await f.slice(0, Math.min(tagSize(b), 16 * 2 ** 20)).arrayBuffer())).lyrics ?? ''); return parseLyrics(t).length ? t : ''; };
/** To look at while it plays. */
const picture = async (f: Blob) => { const x = await engine.sound(f); return { report: null, peaks: peaks({ left: x, right: x }) }; };
on('POST', '/api/projects/:id/source', async ({ p: [id], file }) => {
  const sound = await engine.soundOf(file!), f = sound ? new File([sound], file!.name) : file!, { ext, ...a } = await look(f), bad = lengthProblem(a.duration_sec!), x: Asset = { ...a, kind: 'source', filename: withoutExt(safeName(file!.name)) + ext, meta: sound ? { ...a.meta, video: { name: file!.name, mark: await brief(file!) } } : a.meta }; if (bad) no(bad); song(id);
  await attach(id, [[x, f]], (s) => { s.assets[x.id] = x; s.source_asset_id = x.id; s.prompt_id = s.cover_id = null; s.updated_at = now(); }); return { ok: true };
});
/** Covers with their singer, finished instrumentals, and what ACE Music's split made of a version: one or several, as they are or in a ZIP. What they are, and whether they fit, is found out right away. */
on('POST', '/api/projects/:id/covers/import', async ({ p: [id], files, fields }) => {
  const s = song(id), early = 'This song is still being analyzed. Try again in a minute.'; if (!s.source_asset_id || !s.rights) no('Add a recording and confirm your rights first.'); if (!s.prompt_id) no(early); const target = fields?.cover ? version(s, fields.cover) : null; if (target) mayExchange(s, target);
  const given = await unpacked(files!), found = await Promise.all(given.map(async (f) => ({ is: await look(f).catch((e) => { throw e instanceof Unreachable ? e : new ApiError(`${f.name}: ${e.message}`, 400, 'invalid'); }), words: await wordsIn(f), role: stemRole(f.name) })));
  /** Versions to compare with: each with its singer, or else with the music it has now. */
  const known = (target ? [target] : [...s.covers].sort((a, b) => +(b.id === s.cover_id) - +(a.id === s.cover_id) || b.version_no - a.version_no)).flatMap((c) => { const a = s.assets[here(c.sung_asset_id) ?? here(c.mp3_asset_id) ?? '']; return a ? [{ no: c.version_no, waits: c.status === 'sung', bare: !here(c.sung_asset_id) && c.split_by === 'stems', late: a.meta.late ?? 0, sound: async () => engine.sound((await getFile(a.id))!) }] : []; }).slice(0, 6);
  if (target && !known.length) no(`There is nothing of version ${target.version_no} in this browser to compare your files with. Add them as a new version.`);
  const sounds = given.map((f) => ({ name: f.name, sound: () => engine.sound(f) })), sort = async (): Promise<Part[] | string> => {
    if (target || given.length > 1 || found[0].role) return sortFiles(sounds, known, target?.version_no);
    const waiting = known.filter((k) => k.waits), x = waiting.length ? await sounds[0].sound() : new Float32Array(); for (const k of waiting) { const f = compareTakes(await k.sound(), x, COMPARE_RATE); if ((f?.exact && !f.same) || looksLikeVoice(x, COMPARE_RATE)) return sortFiles(sounds, [k], k.no); } return [{ song: 0 }]; // its name tells nothing, but it may be a part of a version that waits for it
  }, parts = await sort(); if (typeof parts === 'string') return no(parts);
  const fresh: Handed[] = [], others: [number, Handed & { music: Asset }][] = [], versions: number[] = [], store: [Asset, Blob][] = [], drawn: Song['analyses'] = {};
  const keep = (i: number, kind: Asset['kind'], late = 0): Asset => { const { ext, ...a } = found[i].is, x: Asset = { ...a, kind, filename: `${kind}${ext}`, meta: late ? { ...a.meta, late } : a.meta }; store.push([x, given[i]]); return x; };
  for (const x of parts) {
    const at = x.song, sings = at !== undefined && (!!x.music || (!!found[at].words && found[at].role !== 'music')), again = sings ? s.covers.find((c) => has(c.sung_asset_id) && s.assets[c.sung_asset_id!].sha256 === found[at].is.sha256) : undefined, to = x.version ?? again?.version_no, from = known.find((k) => k.no === x.version)?.late ?? 0;
    const music = x.music ? keep(x.music.file, 'import', from + x.music.late) : at !== undefined && !sings ? keep(at, 'import') : undefined, voice = x.voice && keep(x.voice.file, 'voice', from + x.voice.late), words = found[at ?? x.music!.file].words;
    if (to) { if (music) others.push([to, { music, voice, words }]); else versions.push(to); } else { const sung = sings ? keep(at, 'sung') : undefined; if (sung) drawn[sung.id] = await picture(given[at!]); fresh.push({ sung, music, voice, words }); }
  }
  await attach(id, store, (x) => { if (!x.prompt_id) no(early); for (const [n, h] of others) exchange(x, n, h); versions.push(...others.map(([n]) => n), ...addCovers(x, fresh)); Object.assign(x.analyses, drawn); }); return { versions };
});
/** The same files again, on a device that only has the song's text. Everything that was made from them stays valid. */
on('POST', '/api/projects/:id/files', async ({ p: [id], files }) => {
  for (const given of files!) {
    const store: [Asset, Blob][] = [], again: { cover: string; import: { assetId: string; sha256: string }; lift?: number; mp3: string }[] = [], drawn: Song['analyses'] = {}, s = song(id);
    for (const file of await unpacked([given])) {
      const clip = await brief(file), film = Object.values(s.assets).find((x) => !has(x.id) && x.meta.video?.mark === clip); if (film) { store.push([film, (await engine.soundOf(file))!]); continue; }
      const known = await look(file).catch((e) => { if (e instanceof Unreachable) throw e; return null; }); if (!known) continue; const { ext, ...a } = known, as = Object.values(s.assets).find((x) => !has(x.id) && x.sha256 === a.sha256), c = s.covers.find((x) => x.status === 'ready' && !has(x.mp3_asset_id) && (x.import?.sha256 === a.sha256 || x.mp3_asset_id === as?.id)); if (!as && !c) continue;
      const f: Asset = as ?? { ...a, id: c!.import!.assetId, kind: 'import', filename: `import${ext}`, meta: { ...a.meta, late: s.assets[c!.mp3_asset_id!]?.meta.late } }; store.push([f, file]); if (f.kind === 'sung') drawn[f.id] = await picture(file); if (c) again.push({ cover: c.id, import: { assetId: f.id, sha256: a.sha256 }, lift: c.import?.sha256 === a.sha256 ? c.lift : 0, mp3: c.mp3_asset_id! }); // what the studio had finished is not made louder twice
    }
    if (!store.length) no(`${given.name} is not one of the files this song was made with.`);
    await attach(id, store, (x) => { for (const [f] of store) x.assets[f.id] = f; Object.assign(x.analyses, drawn); for (const g of again) { const v = x.covers.find((y) => y.id === g.cover); if (v) { Object.assign(v, { status: 'queued', import: g.import, lift: g.lift }); enqueue(x, 'cover', { coverId: v.id }); } } const back = [...store.map(([f]) => f.id), ...again.map((g) => g.mp3)]; x.away = x.away?.filter((y) => !back.includes(y)); if (!x.away?.length) delete x.away; });
  } return { ok: true };
});
on('POST', '/api/projects/:id/prompts', async ({ p: [id], body }) => {
  const b = z.object({ preference: z.string().trim().max(300).optional(), instruction: z.string().trim().max(500).optional(), by: z.enum(['claude', 'studio']).default('studio') }).parse(body ?? {}), s = song(id), a = s.source_asset_id ? s.analyses[s.source_asset_id] : null, prefs = getLists().prefs; if (!a?.report) return no('The recording has to be analyzed first.');
  const i: ArrangeInput = { song: s.song, report: a.report, preference: b.preference ?? s.settings.preference ?? prefs.arrangement, melodyRole: s.settings.melodyRole ?? prefs.melodyRole, avoid: s.prompts.map((x) => x.name), instruction: b.instruction }, r = b.by === 'claude' && canWrite() ? await write(i) : arrangeByRule(i); await change(id, (x) => { addPrompt(x, r); }, true); return { ok: true };
});
const arrangement = (s: Song, id: string) => s.prompts.find((x) => x.id === id) ?? no('Arrangement not found.', 404);
on('PUT', '/api/projects/:id/prompts/:prompt', async ({ p: [id, pid], body }) => {
  const b = z.object({ name: z.string().trim().min(1).max(80), caption: z.string().trim().min(20, 'Describe the arrangement in a little more detail.').max(1900), exclusions: z.string().trim().max(400), referenceMode: z.enum(['score', 'audio']) }).parse(body), v = { name: b.name, caption: b.caption, exclusions: b.exclusions, reference_mode: b.referenceMode }; arrangement(song(id), pid); let out: unknown;
  await change(id, (s) => { const old = arrangement(s, pid), same = old.caption === b.caption && old.exclusions === b.exclusions && old.reference_mode === b.referenceMode; if (!same && s.covers.some((c) => c.prompt_id === old.id)) out = addPrompt(s, { ...v, author: 'you', reasoning: `Edited from "${old.name}"` }); else { Object.assign(old, v, same ? {} : { author: 'you' }); s.prompt_id = old.id; out = old; } }); return out;
});
on('POST', '/api/projects/:id/prompts/use-saved', async ({ p: [id], body }) => { const s = allSongs().flatMap((x) => x.prompts).find((x) => x.id === body?.promptId) ?? no('Saved prompt not found.', 404); let out: unknown; await change(id, (x) => { out = addPrompt(x, { name: s.name, caption: s.caption, exclusions: s.exclusions, reference_mode: s.reference_mode, author: 'you', reasoning: 'Reused from your saved prompts' }); }); return out; });
on('POST', '/api/projects/:id/prompts/:prompt/select', async ({ p: [id, pid] }) => { await change(id, (s) => { s.prompt_id = arrangement(s, pid).id; }); return { ok: true }; });
on('GET', '/api/prompts', () => allSongs().flatMap((s) => s.prompts.filter((x) => x.favorite || s.covers.some((c) => c.prompt_id === x.id && c.approved_at)).map((x) => ({ ...x, project: s.name }))).sort((a, b) => +b.favorite - +a.favorite || late(a, b)).slice(0, 100));
on('PATCH', '/api/prompts/:id', async ({ p: [pid], body }) => { const b = z.object({ favorite: z.boolean() }).parse(body), s = allSongs().find((x) => x.prompts.some((y) => y.id === pid)); if (s) await edit(s.id, (x) => { x.prompts.find((y) => y.id === pid)!.favorite = b.favorite; }); return { ok: true }; });
const version = (s: Song, id: string) => s.covers.find((c) => c.id === id) ?? no('Version not found.', 404);
on('POST', '/api/projects/:id/covers/:cover/approve', async ({ p: [id, c] }) => { await change(id, (s) => { const v = version(s, c); if (v.status !== 'ready') no('That version is not finished.'); v.approved_at ??= now(); s.cover_id = v.id; }, true); return { ok: true }; });
on('POST', '/api/projects/:id/covers/:cover/select', async ({ p: [id, c] }) => { await change(id, (s) => { s.cover_id = version(s, c).id; }, true); return { ok: true }; });
on('POST', '/api/projects/:id/covers/:cover/fetch-again', async ({ p: [id, c] }) => { await change(id, (s) => { const v = version(s, c); if (v.status !== 'failed' || !v.import) no('There is nothing to try again for this version.'); Object.assign(v, { status: 'queued', error: null }); if (coverOf(s)?.status !== 'ready') s.cover_id = v.id; enqueue(s, 'cover', { coverId: v.id }); }, true); return { ok: true }; });
on('PUT', '/api/projects/:id/lyrics', async ({ p: [id], body }) => {
  const b = z.object({ body: z.string().trim().min(1, 'The lyrics are empty.').max(20_000), source: z.enum(['typed', 'file', 'licensed', 'public_domain', 'transcribed', 'sung', 'claude']).default('typed'), rightsConfirmed: z.literal(true, { error: 'Confirm that you may use these lyrics.' }), rightsNote: z.string().max(500).default(''), version: z.number().int().min(0) }).parse(body); if (!parseLyrics(b.body).length) no('There are no sung lines in that text.');
  const s = await change(id, (x) => { if ((x.lyrics?.version ?? 0) !== b.version) no('These lyrics were changed in another tab. Reload to see the newer text.', 409, 'conflict'); x.lyrics = { body: b.body, source: b.source, rights_note: b.rightsNote || null, reviewed: true, version: b.version + (x.lyrics?.body === b.body ? 0 : 1) }; }, true); return { version: s.lyrics!.version };
});
on('POST', '/api/projects/:id/sync', async ({ p: [id] }) => { await change(id, (s) => { if (!s.cover_id || !s.lyrics) no('Approve an instrumental and add lyrics first.'); enqueue(s, 'sync'); }, true); return { ok: true }; });
on('PUT', '/api/projects/:id/sync', async ({ p: [id], body }) => {
  const b = z.object({ coverId: z.uuid(), version: z.number().int(), lines: LinesSchema }).parse(body), s = await edit(id, (x) => { version(x, b.coverId); const y = x.syncs[b.coverId]; if (y?.version !== b.version) return no('The timing was changed in another tab. Reload to see the newer version.', 409, 'conflict'); Object.assign(y, { lines: b.lines, version: y.version + 1, method: byHand(y) ? y.method : `Edited by you. ${y.method}` }); }); return { version: s.syncs[b.coverId].version, problems: timingProblems(b.lines, version(s, b.coverId).duration_sec!) };
});
on('PUT', '/api/projects/:id/design', async ({ p: [id], body }) => { const b = z.object({ doc: DesignSchema, version: z.number().int().min(0) }).parse(body), doc = onlyWith(getLists().media.map((m) => m.id), b.doc), s = await edit(id, (x) => { if ((x.design?.version ?? 0) !== b.version) no('The design was changed in another tab. Reload to see it.', 409, 'conflict'); x.design = { doc, version: b.version + 1 }; }); return { version: s.design!.version }; });
on('POST', '/api/projects/:id/render', async ({ p: [id], body }) => {
  const { kind } = z.object({ kind: z.enum(['full', 'preview']).default('full') }).parse(body ?? {}); let out = ''; await change(id, (s) => { out = startVideo(s, kind); }, true); return { renderId: out };
});

// ---- the word timer ----
on('POST', '/api/timer', async ({ file }) => {
  const t = engine.timer, f = file!; if (f.size !== t.bytes || (await mark(f)) !== t.sha256) no(`This is not the word timer. Choose the file ${t.file} exactly as it was downloaded.`); if (has(TIMER)) return { ok: true }; await putFile(TIMER, f, 'application/octet-stream'); tell({ t: 'lists' });
  for (const { id, covers, away } of allSongs()) if (!away?.length && covers.some((c) => c.mp3_asset_id)) await change(id, (s) => { const old = s.covers.filter((c) => s.syncs[c.id] && !byHand(s.syncs[c.id]) && [c.voice_asset_id, c.sung_asset_id].some(has) && !s.renders.some((r) => r.cover_id === c.id && r.kind === 'full' && r.status !== 'superseded')); if (!old.length) return false; for (const c of old) delete s.syncs[c.id]; }); // estimates become times, except in a song that is finished or was corrected by hand
  return { ok: true };
});
on('DELETE', '/api/timer', async () => { await dropFile(TIMER); tell({ t: 'lists' }); return { ok: true }; });

// ---- files, backgrounds and templates ----
on('GET', '/api/assets', async ({ q }) => { const kinds = (q.get('kind') ?? '').split(','), t = (q.get('q') ?? '').toLowerCase(), list = files().filter((a) => kinds.includes(a.kind) && a.filename.toLowerCase().includes(t)).sort(late).slice(0, Number(q.get('limit')) || 100); await expose(list.map((a) => a.id)); return list; });
on('POST', '/api/assets', async ({ file, fields }) => { const logo = fields?.kind === 'logo', f = file!, i = await engine.picture(f, logo), a: Asset = { id: uid(), kind: logo ? 'logo' : 'background', filename: safeName(f.name), mime: i.mime, bytes: f.size, duration_sec: i.duration, meta: { width: i.width, height: i.height, still: i.still }, sha256: '', created_at: now() }; await putFile(a.id, f, a.mime); await editLists((l) => { l.media.push(a); }).catch(async (e) => { await takeBack([a.id]); throw e; }); await expose([a.id]); return [a]; });
on('DELETE', '/api/assets/:id', async ({ p: [id] }) => { if (!getLists().media.some((a) => a.id === id)) no('Delete the song to remove its audio and video.'); await clear((l) => { l.media = l.media.filter((a) => a.id !== id); }, () => dropFile(id)); return { ok: true }; });
on('GET', '/api/templates', () => ({ builtin: TEMPLATES, mine: [...getLists().templates].sort(late) }));
on('POST', '/api/templates', async ({ body }) => { const b = z.object({ name: z.string().trim().min(1, 'Name the template.').max(60), doc: DesignSchema }).parse(body), t = { id: uid(), ...b, created_at: now() }; await editLists((l) => { l.templates.push(t); }); return t; });
on('DELETE', '/api/templates/:id', async ({ p: [id] }) => { await editLists((l) => { l.templates = l.templates.filter((t) => t.id !== id); }); return { ok: true }; });

// ---- files for the user to keep ----
const synced = (id: string) => { const s = song(id), y = s.cover_id ? s.syncs[s.cover_id] : null; if (!y) return no('There is no synchronized text yet.', 404); return { s, y }; }, text = (t: string) => new Blob([t], { type: 'text/plain;charset=utf-8' });
const kept: [RegExp, (id: string) => Promise<{ name: string; file: Blob }>][] = [
  [/^\/api\/assets\/([^/]+)\/file/, async (id) => { const a = files().find((x) => x.id === id), file = a && (await getFile(id)); return a && file ? { name: a.filename, file } : no('This file is not in this browser.', 404); }],
  [/^\/api\/projects\/([^/]+)\/lyrics\.lrc$/, async (id) => { const { s, y } = synced(id); return { name: `${safeName(s.song.title)}.lrc`, file: text(toLrc(y.lines, s.song as any, true)) }; }],
  [/^\/api\/projects\/([^/]+)\/lyrics\.srt$/, async (id) => { const { s, y } = synced(id); return { name: `${safeName(s.song.title)}.srt`, file: text(toSrt(y.lines)) }; }],
  [/^\/api\/projects\/([^/]+)\/download\.zip$/, async (id) => { const s = song(id); return { name: `${safeName(s.name)}.zip`, file: await pack([s], false) }; }],
  [/^\/api\/backup\.zip$/, async () => ({ name: `Karaoke Cover Studio backup ${new Date().toLocaleDateString('sv')}.zip`, file: await pack(allSongs(), true) })],
];
on('POST', '/api/restore', async ({ file }) => restore(file!));

export function createStudio(e: Engine): Platform {
  engine = e;
  const run = async (method: string, path: string, a: Partial<Ask>) => {
    const [at, q = ''] = path.split('?'); for (const r of routes) { const m = r.method === method && at.match(r.at); if (!m) continue; try { return await r.run({ p: m.slice(1), q: new URLSearchParams(q), body: undefined, ...a }); } catch (x) { if (x instanceof ZodError) { const i = x.issues[0]; throw new ApiError(/^(Invalid|Too)/.test(i.message) ? `${i.path.join(' › ') || 'Request'}: ${i.message}` : i.message, 400, 'invalid'); } throw x instanceof Final ? new ApiError(x.message, 400, 'invalid') : x; } }
    throw new ApiError('This needs the hosted version of the studio.', 404, 'not_found');
  };
  return {
    local: true, fileUrl, request: (method, path, body) => run(method, path, { body }),
    async upload(path, file, onProgress, fields) { onProgress?.(0.3); const r = await run('POST', path, { file: [file].flat()[0], files: [file].flat(), fields }); onProgress?.(1); return r; },
    live(tell) { void refresh('/api/status'); return listen((m) => { if (m.t === 'lists') { tell({ t: 'notifications' }); void refresh('/api/me', '/api/status', '/api/templates', '/api/assets'); } else tell({ t: 'project', id: m.id }); }); }, // the account may have answered before this screen was listening
    async save(path) { for (const [r, make] of kept) { const m = path.match(r); if (m) { const { name, file } = await make(m[1]); if ((await save(name, file)) === 'zipped') toast('Saved inside a ZIP, because Claude does not hand out this kind of file on its own'); return; } } no('This file is not in this browser.', 404); },
  };
}
