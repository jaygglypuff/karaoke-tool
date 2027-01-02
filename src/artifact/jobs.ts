/** Does the work. One tab has this role; if it closes, another takes over and starts the interrupted job again. One video and one other job run side by side. */
import { arrangeByRule } from '../shared/arrange.ts';
import type { Features } from '../shared/dsp.ts';
import { keepCues, shift } from '../shared/lyrics.ts';
import { coverName, creditOf, karaokeName, videoTag } from '../shared/names.ts';
import { Final, Unreachable, type Engine } from './engine.ts';
import { addPrompt, advance, announce, coverOf, musicReady, now, onFailed, uid } from './rules.ts';
import { allSongs, alone, dropFile, edit, expose, getFeatures, getFile, getLists, getSong, has, listen, mark, noRoom, putFeatures, putFile, sweep, tell, TIMER, type Asset, type Job, type Notice, type Song } from './store.ts';

const TRIES = 3, WAITING = 'Waiting for your connection. If this stays here while you are online, reload the page.', VIDEO: Job['type'][] = ['render', 'preview'], OTHER: Job['type'][] = ['analyze', 'arrange', 'cover', 'sync'];
const state = new Map<string, { progress: number; message: string }>(), active = new Map<string, { song: string; stop: AbortController }>(), notBefore = new Map<string, number>(), bells = new Set<() => void>();
/** How far a job is. Kept out of the saved song, because it changes all the time. */
export const progressOf = (j: Job) => state.get(j.id) ?? { progress: 0, message: null };
/** Changes a song, works out what comes next and tells the user. `fn` may have something to tell as well, or return false to leave the song as it was. */
export async function change(id: string, fn: (s: Song) => void | false | Notice[], clear = false): Promise<Song> {
  let news: Notice[] = []; const s = await edit(id, (x) => { const r = fn(x); if (r === false) return false; news = [...(r || []), ...advance(x, clear)]; });
  await announce(news, allSongs().filter((x) => x.status === 'awaiting_cover' && !x.archived).length); return s;
}
listen((m) => {
  if (m.t === 'progress') state.set(m.job, { progress: m.progress, message: m.message });
  if (m.t === 'project') for (const [job, a] of active) if (!getSong(a.song)?.jobs.some((j) => j.id === job)) a.stop.abort(); // cancelled or deleted, perhaps in another tab
  for (const b of bells) b();
});
globalThis.addEventListener?.('online', () => { notBefore.clear(); for (const b of bells) b(); });
const rest = () => new Promise<void>((r) => { const go = () => { clearTimeout(t); bells.delete(go); r(); }, t = setTimeout(go, 4000); bells.add(go); });
const next = (types: Job['type'][]) => allSongs().filter((s) => !s.paused && !s.cancelled && !s.away?.length).flatMap((s) => s.jobs.filter((j) => j.status === 'queued' && types.includes(j.type) && (notBefore.get(j.id) ?? 0) <= Date.now()).map((j) => ({ s, j }))).sort((a, b) => b.s.priority - a.s.priority || a.s.position - b.s.position || a.j.created_at.localeCompare(b.j.created_at))[0];
/** Saves how a step ended. If there is no room even for that, it says so and waits: a step must not look as if it ran for ever. */
async function settle(song: string, job: string, fn: (s: Song, j: Job) => void | Notice[]) {
  for (;;) try { await change(song, (s) => { const j = s.jobs.find((x) => x.id === job); return j ? fn(s, j) : false; }); return; } catch (e) { if (!noRoom(e)) return; tell({ t: 'progress', id: song, job, progress: 0, message: (e as Error).message }); await rest(); }
}

export function startWorker(engine: Engine) {
  void alone('worker', async () => {
    for (const s of allSongs()) for (const j of s.jobs) if (j.status === 'running') await settle(s.id, j.id, (x, y) => { if (y.attempts >= TRIES) return onFailed(x, y, 'The page closed or ran out of memory while this was running.'); y.status = 'queued'; });
    void sweep().catch(() => {}); const lane = async (types: Job['type'][]) => { for (;;) { const n = next(types); if (n) await work(engine, n.s.id, n.j.id).catch((e) => { console.error('The queue could not go on', e); return rest(); }); else await rest(); } };
    await Promise.all([lane(VIDEO), lane(OTHER)]);
  });
}
async function work(engine: Engine, song: string, job: string) {
  let last = 0; const say = (progress: number, message: string) => { const old = state.get(job); state.set(job, { progress, message }); if (message !== old?.message || Date.now() - last > 500) { last = Date.now(); tell({ t: 'progress', id: song, job, progress, message }); } };
  let j: Job | undefined; const s = await edit(song, (x) => { j = x.jobs.find((y) => y.id === job && y.status === 'queued'); if (!j || x.paused || x.cancelled) { j = undefined; return false; } j.status = 'running'; j.attempts++; const r = x.renders.find((y) => y.id === j!.payload.renderId); if (r) Object.assign(r, { status: 'rendering', error: null }); }).catch((e) => { notBefore.set(job, Date.now() + 10_000); if (noRoom(e)) say(0, e.message); return null; }); if (!s || !j) return;
  const stop = new AbortController(), made: string[] = []; active.set(job, { song, stop }); const undo = async () => { for (const id of made.splice(0)) await dropFile(id).catch(() => {}); };
  try {
    const apply = await handlers[j.type]({ engine, s, j, say, signal: stop.signal, keep: async (file, a) => { const x: Asset = { id: uid(), bytes: file.size, duration_sec: null, meta: {}, sha256: '', created_at: now(), ...a }; await putFile(x.id, file, x.mime); made.push(x.id); await expose([x.id]); return x; } });
    let kept = false; await change(song, (x) => { if (!x.jobs.some((y) => y.id === job)) return false; x.jobs = x.jobs.filter((y) => y.id !== job); apply(x); kept = true; }); if (kept) made.length = 0;
  } catch (e) {
    await undo(); // first, because these files may be what takes up the room
    if (!stop.signal.aborted && e instanceof Unreachable) { say(0, WAITING); notBefore.set(job, Date.now() + 10_000); await settle(song, job, (_, y) => { y.status = 'queued'; y.attempts--; }); }
    else if (!stop.signal.aborted) { const m = (e as Error)?.message || 'This step did not work.', give = e instanceof Final || noRoom(e) || j.attempts >= TRIES; console.warn(`${j.type} failed (${j.attempts} of ${TRIES}): ${m}`); if (!give) notBefore.set(job, Date.now() + 1500 * j.attempts); await settle(song, job, (x, y) => { if (give) return onFailed(x, y, m); y.status = 'queued'; }); }
  } finally { active.delete(job); if (state.get(job)?.message !== WAITING) state.delete(job); await undo(); }
}

interface Ctx { engine: Engine; s: Song; j: Job; signal: AbortSignal; say: (p: number, m: string) => void; keep: (f: Blob, a: Pick<Asset, 'kind' | 'filename' | 'mime'> & Partial<Asset>) => Promise<Asset> }
const need = async (id: string | null | undefined, what = 'The file for this step') => { const f = id ? await getFile(id) : null; if (!f) throw new Final(`${what} is no longer in this browser. Add it again.`); return f; };
/** Measurements can be made again from the file, so losing them never stops a song. */
const features = async (c: Ctx, id: string): Promise<Features> => (await getFeatures(id)) ?? (await c.engine.study(await need(id), c.signal).then(async (r) => { await putFeatures(id, r.features); return r.features; }));
const handlers: Record<Job['type'], (c: Ctx) => Promise<(s: Song) => void>> = {
  async analyze(c) {
    const id = c.s.source_asset_id!; c.say(0.1, 'Measuring tempo, key, chords and structure'); const r = await c.engine.study(await need(id, 'The recording'), c.signal); await putFeatures(id, r.features);
    return (s) => { if (s.assets[id]) s.analyses[id] = { report: r.report, peaks: r.peaks }; };
  },
  async arrange({ s, j }) {
    const a = s.analyses[s.source_asset_id ?? '']; if (!a?.report) throw new Final('The recording has to be analyzed first.'); const prefs = getLists().prefs;
    const r = arrangeByRule({ song: s.song, report: a.report, preference: j.payload.preference ?? s.settings.preference ?? prefs.arrangement, melodyRole: s.settings.melodyRole ?? prefs.melodyRole, avoid: s.prompts.map((p) => p.name) }); return (x) => { addPrompt(x, r); };
  },
  async cover(c) {
    const cv = c.s.covers.find((x) => x.id === c.j.payload.coverId)!, given = (cv.next ?? cv.import)!.assetId, raw = c.s.assets[given], file = await need(given, 'This instrumental'), lying = (id: string) => c.s.assets[id].meta.late ?? 0; c.say(0.1, 'Checking the instrumental');
    const i = await c.engine.identify(file), base = coverName(c.s.song, cv.version_no), meta = { coverId: cv.id, version: cv.version_no, late: raw.meta.late }, lossless = ['.wav', '.flac'].includes(i.ext), put = async (f: Blob, ext: string, mime: string) => { const a = await c.keep(f, { kind: 'instrumental', filename: base + ext, mime, duration_sec: i.duration, meta }); a.sha256 = await mark((await getFile(a.id))!); return a; };
    // without its singer the music is softer than the song was
    const song = cv.sung_asset_id ?? (cv.next && !cv.split_by ? cv.mp3_asset_id : null), voice = cv.next?.voiceId ?? cv.voice_asset_id, known = cv.next ? undefined : cv.lift, as = song && has(song) ? { file: await need(song), late: null } : voice && has(voice) ? { file: await need(voice), late: lying(voice) - lying(given) } : null;
    const lift = known ?? (as ? await c.engine.lift(file, as, c.signal) : undefined), text = 'Making the music as loud as the song', up = lift ? await c.engine.raise(file, lift, c.signal, (p) => c.say(0.2 + 0.4 * p, text)) : null, wav = up?.wav ? await put(up.wav, '.wav', 'audio/wav') : null; if (up) c.say(0.6, 'Checking the instrumental');
    const sung = has(TIMER) && [cv.next?.voiceId, cv.voice_asset_id, cv.sung_asset_id].some(has), r = await c.engine.inspect(up?.mp3 ?? file, { expected: c.s.assets[cv.source_asset_id]?.duration_sec ?? i.duration, sung, raised: lift || undefined }, c.signal);
    const mp3 = up ? await put(up.mp3, '.mp3', 'audio/mpeg') : i.ext === '.mp3' ? null : await put(await c.engine.toMp3(file, c.signal, (p) => c.say(0.5 + p / 2, 'Making an MP3 copy')), '.mp3', 'audio/mpeg'), id = mp3?.id ?? raw.id; await putFeatures(id, r.features);
    return (s) => {
      const v = s.covers.find((x) => x.id === cv.id); if (!v) return; for (const a of [mp3, wav]) if (a) s.assets[a.id] = a; if (!up && (!mp3 || lossless)) Object.assign(s.assets[raw.id], { kind: 'instrumental', filename: base + i.ext, meta });
      s.analyses[id] = { report: r.report, peaks: r.peaks }; musicReady(s, v, { mp3_asset_id: id, lossless_asset_id: up ? wav?.id ?? null : lossless ? raw.id : null, duration_sec: i.duration, qc: r.qc, lift });
    };
  },
  async sync(c) {
    const cv = coverOf(c.s), ly = c.s.lyrics; if (!cv?.mp3_asset_id || !ly) throw new Final('Approve an instrumental and add lyrics first.'); const src = cv.source_asset_id, dst = cv.mp3_asset_id, duration = cv.duration_sec!, singer = [cv.voice_asset_id, cv.sung_asset_id].find((x): x is string => has(x)), timer = singer ? await getFile(TIMER) : null, late = (id: string) => c.s.assets[id].meta.late ?? 0;
    const onSinger = async () => { const text = 'Timing the words on the singer', by = late(dst) - late(singer!), music = singer === cv.voice_asset_id ? null : { file: await need(cv.lossless_asset_id ?? dst), late: by }; c.say(0, text); const t = await c.engine.time({ voice: await need(singer), music, timer: timer!, lyrics: ly.body, duration }, c.signal, (p) => c.say(p, text)); return { ...t, lines: shift(t.lines, by, duration) }; };
    const byHarmony = async () => { c.say(0.2, 'Matching the lyrics to this version'); return { ...(await c.engine.synchronize({ lyrics: ly.body, source: { ...(await features(c, src)), duration: c.s.assets[src].duration_sec! }, target: { ...(await features(c, dst)), duration } }, c.signal)), unsung: [] }; };
    const last = c.j.attempts >= TRIES, r = !timer ? await byHarmony() : !last ? await onSinger() : { ...(await byHarmony()), method: 'An estimate, because the word timer could not run on this device' }; if (!r.lines.some((l) => !l.cue)) throw new Final('The lyrics have no sung lines.');
    return (s) => { const old = s.syncs[cv.id]; s.syncs[cv.id] = { lyrics_version: ly.version, lines: keepCues(old?.lines ?? [], r.lines), unsung: r.unsung, method: r.method, confidence: r.confidence, version: (old?.version ?? 0) + 1 }; };
  },
  render: (c) => video(c, false), preview: (c) => video(c, true),
};
async function video(c: Ctx, preview: boolean): Promise<(s: Song) => void> {
  const r = c.s.renders.find((x) => x.id === c.j.payload.renderId)!, cv = c.s.covers.find((x) => x.id === r.cover_id)!, lines = c.s.syncs[cv.id]?.lines ?? [], d = r.spec, song = c.s.song; if (!lines.length) throw new Final('Synchronize the lyrics before rendering.');
  const own = d.background.kind === 'image' || d.background.kind === 'video', lost = 'The background file for this video is missing. Choose another background.', background = own ? (d.background.assetId ? await getFile(d.background.assetId) : null) : null; if (own && !background) throw new Final(lost);
  const say = preview ? 'Rendering a short test' : 'Rendering the video', a = c.s.analyses[cv.mp3_asset_id!]?.report, show = { design: d, lines, duration: cv.duration_sec!, title: song.title, artist: song.artist, credit: creditOf(song), energy: a?.energy ?? [], chords: a?.chords ?? [], beats: (await features(c, cv.mp3_asset_id!)).beats }; c.say(0, say);
  const v = await c.engine.video({ show, audio: await need(cv.lossless_asset_id ?? cv.mp3_asset_id, 'The instrumental'), background, logo: d.brand.logoAssetId ? await getFile(d.brand.logoAssetId) : null, preview, signal: c.signal, onProgress: (p) => c.say(p, say) }), base = karaokeName(song), meta = { renderId: r.id, coverId: cv.id };
  const file = await c.keep(v.file, { kind: preview ? 'preview' : 'video', filename: `${base}${videoTag(d, preview)}${v.mime === 'video/webm' ? '.webm' : '.mp4'}`, mime: v.mime, duration_sec: v.duration, meta }), th = v.thumbnail && (await c.keep(v.thumbnail, { kind: 'thumbnail', filename: `${base}.jpg`, mime: 'image/jpeg', meta }));
  return (s) => { const x = s.renders.find((y) => y.id === r.id); if (!x) return; if (preview) for (const o of s.renders.filter((y) => y.kind === 'preview' && y.id !== r.id)) { if (o.video_asset_id) delete s.assets[o.video_asset_id]; s.renders = s.renders.filter((y) => y !== o); } /* only the latest test is worth its space */ s.assets[file.id] = file; if (th) s.assets[th.id] = th; Object.assign(x, { status: 'done', video_asset_id: file.id, thumbnail_asset_id: th?.id ?? null }); };
}
