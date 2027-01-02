/** ZIP files that hold a song completely: the folders a person expects, plus what is needed to open the song again. */
import { z } from 'zod';
import { ApiError } from '../web/api.ts';
import { layout } from '../shared/package.ts';
import { DesignSchema, LinesSchema, RightsSchema, SettingsSchema } from '../shared/schema.ts';
import { STATUSES } from '../shared/types.ts';
import { advance, coverOf, designOf, rendersOf } from './rules.ts';
import { addSong, edit, editLists, expose, filesOf, getFile, getLists, getSong, putFile, takeBack, type Asset, type Song } from './store.ts';
import { unzip, zip, type Entry } from './zip.ts';

const id = z.uuid(), s = z.string(), n = z.number(), b = z.boolean(), num = n.nullable();
const AssetSchema = z.object({ id, kind: z.enum(['source', 'import', 'instrumental', 'sung', 'voice', 'video', 'preview', 'thumbnail', 'background', 'logo']), filename: s.max(300), mime: s.regex(/^(audio|video|image)\/[\w.+-]+$/), bytes: n, duration_sec: num, meta: z.record(s, z.any()), sha256: s, created_at: s });
const ReportSchema = z.object({ durationSec: n, tempo: n, tempoConfidence: n, feel: s, key: s, keyConfidence: n, chords: z.array(z.object({ start: n, end: n, chord: s })), progression: z.array(s), sections: z.array(z.object({ start: n, end: n, label: s, energy: n })), energy: z.array(n), dynamicRange: n, loudness: num, brightness: n, percussiveness: n, mood: z.array(s), arc: s, vocalShare: n });
const QcSchema = z.object({ verdict: z.enum(['pass', 'warn', 'fail']), checks: z.array(z.object({ id: s, label: s, status: z.enum(['pass', 'warn', 'fail', 'unknown']), detail: s })), loudness: n.optional(), truePeak: n.optional(), duration: n.optional() });
/** A song that arrives from a file or from another device is checked like any other input. */
export const SongSchema: z.ZodType<Song> = z.object({
  id, name: s.max(300), status: z.enum(STATUSES), status_note: s.nullable(), auto: b, paused: b, cancelled: b, favorite: b, archived: b, tags: z.array(s).max(20), priority: n, position: n, settings: SettingsSchema, rights: RightsSchema.extend({ at: s.optional() }).nullable(),
  song: z.object({ title: s.min(1).max(200), artist: s.max(200), album: s.nullable(), year: num, version: s.nullable(), genre: s.nullable(), writers: s.nullable().default(null), about: s.nullable().default(null), links: z.array(s).default([]) }), source_asset_id: id.nullable(), prompt_id: id.nullable(), cover_id: id.nullable(), assets: z.record(id, AssetSchema), analyses: z.record(id, z.object({ report: ReportSchema.nullable(), peaks: z.array(n) })),
  prompts: z.array(z.object({ id, name: s, caption: s, exclusions: s, reasoning: s, author: z.enum(['studio', 'claude', 'you']), reference_mode: z.enum(['score', 'audio']), favorite: b, created_at: s })),
  covers: z.array(z.object({ id, version_no: n, status: z.enum(['queued', 'sung', 'ready', 'failed']), approved_at: s.nullable(), source_asset_id: id, prompt_id: id, caption: s, reference_mode: s, mp3_asset_id: id.nullable(), lossless_asset_id: id.nullable(), sung_asset_id: id.nullable().default(null), voice_asset_id: id.nullable().default(null), words: s.max(20_000).default(''), split_by: z.literal('stems').nullable().default(null), duration_sec: num, qc: QcSchema.nullable(), warnings: z.array(s), error: s.nullable(), origin: z.literal('import'), import: z.object({ assetId: id, sha256: s }).nullable(), lift: n.min(0).max(12).optional(), created_at: s })),
  lyrics: z.object({ body: s.max(20_000), source: s, rights_note: s.nullable(), reviewed: b, version: n }).nullable(), syncs: z.record(id, z.object({ lyrics_version: n, lines: LinesSchema, unsung: z.array(s).default([]), method: s, confidence: n, version: n })), design: z.object({ doc: DesignSchema, version: n }).nullable(),
  renders: z.array(z.object({ id, cover_id: id, kind: z.enum(['full', 'preview']), status: z.enum(['queued', 'rendering', 'done', 'failed', 'superseded']), spec: DesignSchema, video_asset_id: id.nullable(), thumbnail_asset_id: id.nullable(), error: s.nullable(), created_at: s })), jobs: z.array(z.any()).transform(() => []), created_at: s, updated_at: s, changed: n.default(0), away: z.array(id).optional(),
}) as unknown as z.ZodType<Song>;
const Restore = z.object({ version: z.literal(1), song: SongSchema, media: z.array(AssetSchema), files: z.record(id, s) });

/** Keeps only what the files allow: a version, video or preview without its file is left out. */
function only(song: Song, has: (id: string) => boolean): Song {
  const kept = (x: string | null) => (x && has(x) ? x : null), covers = song.covers.filter((c) => (c.status === 'ready' ? kept(c.mp3_asset_id) : c.status === 'sung' && kept(c.sung_asset_id))).map(({ next: _, ...c }) => ({ ...c, lossless_asset_id: kept(c.lossless_asset_id), sung_asset_id: kept(c.sung_asset_id), voice_asset_id: kept(c.voice_asset_id) })), ids = new Set(covers.map((c) => c.id)), pick = <T>(r: Record<string, T>, f: (k: string) => boolean) => Object.fromEntries(Object.entries(r).filter(([k]) => f(k)));
  return { ...song, covers, cover_id: song.cover_id && ids.has(song.cover_id) ? song.cover_id : (covers.filter((c) => c.status === 'ready').at(-1) ?? covers.at(-1))?.id ?? null, source_asset_id: kept(song.source_asset_id), assets: pick(song.assets, has), analyses: pick(song.analyses, has), syncs: pick(song.syncs, (k) => ids.has(k)), renders: song.renders.filter((r) => r.kind === 'full' && r.status === 'done' && ids.has(r.cover_id) && r.video_asset_id && has(r.video_asset_id)), jobs: [], away: undefined };
}
/** One song, or all of them. `all` also keeps the versions and videos that are not in use. */
export async function pack(songs: Song[], all: boolean, onProgress: (p: number) => void = () => {}): Promise<Blob> {
  const taken = new Set<string>(); let done = 0;
  async function* entries(): AsyncGenerator<Entry> {
    for (const song of songs) {
      const c = coverOf(song), r = rendersOf(song, 'full').find((x) => x.status === 'done'), d = designOf(song).doc, of = (x?: string | null) => (x ? song.assets[x] : null), lists = getLists(), media = [d.background.assetId, d.brand.logoAssetId].flatMap((x) => lists.media.find((a) => a.id === x) ?? []), files: Record<string, string> = {}, out: { path: string[]; asset?: Asset; text?: string }[] = [];
      const build = (restore?: unknown) => layout<Asset>({ project: { name: song.name, settings: song.settings, rights: song.rights }, song: song.song, source: of(song.source_asset_id), sung: of(c?.sung_asset_id), mp3: of(c?.mp3_asset_id), lossless: of(c?.lossless_asset_id), video: of(r?.video_asset_id), thumbnail: of(r?.thumbnail_asset_id), cover: c, lyrics: song.lyrics, lines: c && song.syncs[c.id]?.lines, prompts: song.prompts, report: song.analyses[song.source_asset_id ?? '']?.report ?? undefined, design: d, restore });
      let top = build()[0].path.slice(0, 2).join('/'), i = 2; while (taken.has(top.toLowerCase())) top = top.replace(/( \(\d+\))?$/, ` (${i++})`); taken.add(top.toLowerCase()); const title = top.split('/')[1], place = (f: { path: string[] }) => ['Karaoke Cover Studio', f.path[0], title, ...f.path.slice(2)].join('/'), extra = (a: Asset, dir: string) => { if (!out.some((o) => o.asset?.id === a.id)) out.push({ path: [...build()[0].path.slice(0, 2), 'Project Files', dir, a.filename], asset: a }); };
      out.push(...build().filter((f) => f.asset)); for (const a of media) extra(a, 'Video Background'); const voice = of(c?.voice_asset_id); if (voice) extra(voice, 'Singer Only'); if (all) { for (const v of song.covers) for (const x of filesOf(v)) { const a = of(x); if (a) extra(a, 'Other Versions'); } for (const v of song.renders) { const a = v.kind === 'full' && v.status === 'done' ? of(v.video_asset_id) : null; if (a) extra(a, `Other Videos/${v.created_at.slice(0, 19).replace(/:/g, '.')}`); } }
      for (const o of out) { const file = await getFile(o.asset!.id); if (!file) continue; const name = place(o); files[o.asset!.id] = name; yield { name, input: file, lastModified: new Date(o.asset!.created_at) }; }
      for (const f of build({ version: 1, song: only(song, (x) => x in files), media: media.filter((a) => a.id in files), files }).filter((x) => x.text !== undefined)) yield { name: place(f), input: f.text! }; onProgress(++done / songs.length);
    }
  }
  return zip(entries());
}
/** Brings back every song in a ZIP. A song that is still here stays as it is, except that missing files are filled in. */
export async function restore(file: Blob): Promise<{ added: string[]; kept: number }> {
  const all = await unzip(file, 'This is not a ZIP file from the studio, or it is incomplete.'), plans = [...all.keys()].filter((k) => k.endsWith('/Project Files/project.json') || k === 'Project Files/project.json'), added: string[] = []; let kept = 0, seen = 0;
  for (const name of plans) {
    const doc = await all.get(name)!().then((x) => x.text()).then(JSON.parse).catch(() => null), r = Restore.safeParse(doc?.restore); if (!r.success) continue; seen++; const { song, media, files } = r.data, root = name.slice(0, -'Project Files/project.json'.length);
    const find = (p: string) => all.get(p.normalize('NFC')) ?? all.get(root + p.normalize('NFC').split('/').slice(3).join('/')), here = new Set(Object.keys(files).filter((x) => find(files[x]))), old = getSong(song.id); // folders may have been moved when the ZIP was unpacked and packed again
    if (old && !old.away?.length) { kept++; continue; }
    const keep = only(song, (x) => here.has(x)), want = [...Object.values(keep.assets), ...media.filter((a) => here.has(a.id) && !getLists().media.some((m) => m.id === a.id))]; try {
      for (const a of want) { const f = await find(files[a.id])!(); await putFile(a.id, f, a.mime); } await expose(want.map((a) => a.id));
      const back = media.filter((a) => here.has(a.id)); if (back.length) await editLists((l) => { for (const a of back) if (!l.media.some((m) => m.id === a.id)) l.media.push(a); });
      if (old) await edit(song.id, (x) => { for (const a of Object.values(keep.assets)) x.assets[a.id] = a; x.away = (x.away ?? []).filter((a) => !here.has(a)); if (!x.away.length) delete x.away; Object.assign(x.analyses, keep.analyses); x.renders = [...keep.renders.filter((r) => !x.renders.some((y) => y.id === r.id)), ...x.renders]; advance(x); }); else { keep.restored = Date.now(); advance(keep); await addSong(keep); } added.push(song.id);
    } catch (e) { await takeBack(want.map((a) => a.id)); throw e; }
  }
  if (!seen) throw new ApiError('There is no song in this file that can be opened again. Choose a ZIP that you saved from this studio.', 400, 'invalid'); return { added, kept };
}
