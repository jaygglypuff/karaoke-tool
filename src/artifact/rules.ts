/** What a change means for a song. These are the server's decisions (shared/next-step.ts), applied to one document instead of a database. */
import { defaultDesign, type Design } from '../shared/design.ts';
import { shift, timingProblems } from '../shared/lyrics.ts';
import { coverName, karaokeName, songName, sungName, videoTag } from '../shared/names.ts';
import { nextStep, type Snapshot } from '../shared/next-step.ts';
import { sungStyle } from '../shared/style.ts';
import { NEEDS_YOU, type Status } from '../shared/types.ts';
import { ApiError } from '../web/api.ts';
import { editLists, filesOf, getLists, has, TIMER, type Asset, type Cover, type Job, type Notice, type Prompt, type Render, type Song, type Sync } from './store.ts';

export const uid = () => crypto.randomUUID(), now = () => new Date().toISOString();
const PIPELINE: Job['type'][] = ['analyze', 'arrange', 'cover', 'sync', 'render'];
export const coverOf = (s: Song) => s.covers.find((c) => c.id === s.cover_id);
export const designOf = (s: Song): { doc: Design; version: number } => s.design ?? { doc: getLists().prefs.design ?? defaultDesign, version: 0 };
/** Newest first. */
export const rendersOf = (s: Song, kind: Render['kind']) => s.renders.filter((r) => r.kind === kind && r.cover_id === s.cover_id).reverse();

export function newSong(o: { song: Song['song']; auto: boolean; settings: object; rights: object | null; position?: number }): Song {
  return { id: uid(), name: songName(o.song), status: 'waiting', status_note: null, auto: o.auto, paused: false, cancelled: false, favorite: false, archived: false, tags: [], priority: 0, position: o.position ?? Date.now(), settings: { ...o.settings }, rights: o.rights && { ...o.rights, at: now() },
    song: o.song, source_asset_id: null, prompt_id: null, cover_id: null, assets: {}, analyses: {}, prompts: [], covers: [], lyrics: null, syncs: {}, design: null, renders: [], jobs: [], created_at: now(), updated_at: now(), changed: Date.now() };
}
const ext = (a: Asset) => a.filename.match(/\.[a-z0-9]{1,5}$/i)?.[0] ?? '';
/** Another title or singer: the song and the files that carry its name follow. */
export function rename(s: Song) {
  const to = (id: string | null, base: string) => { const a = id ? s.assets[id] : null; if (a) a.filename = base + ext(a); }; s.name = songName(s.song);
  for (const c of s.covers) { to(c.mp3_asset_id, coverName(s.song, c.version_no)); to(c.lossless_asset_id, coverName(s.song, c.version_no)); to(c.sung_asset_id, sungName(s.song, c.version_no)); }
  for (const r of s.renders) { to(r.video_asset_id, karaokeName(s.song) + videoTag(r.spec, r.kind === 'preview')); to(r.thumbnail_asset_id, karaokeName(s.song)); }
}

function snapshot(s: Song): Snapshot {
  const c = coverOf(s), sync = c && s.syncs[c.id], r = c && rendersOf(s, 'full')[0], jobs = s.jobs.filter((j) => PIPELINE.includes(j.type)).reverse(), live = jobs.find((j) => j.status !== 'failed'), failed = jobs.find((j) => j.status === 'failed');
  return {
    paused: s.paused, cancelled: s.cancelled, auto: s.auto, api: false, song: { confirmed: true, candidates: 0, searched: true }, source: !!s.source_asset_id, sourceUrl: false, rights: !!s.rights, analyzed: !!s.source_asset_id && !!s.analyses[s.source_asset_id], detailWanted: false, prompt: !!s.prompt_id,
    cover: c ? { status: c.status === 'sung' ? 'failed' : c.status, approved: !!c.approved_at, qc: c.qc?.verdict ?? null, error: c.error } : null, making: false, problem: c?.status === 'failed' ? `The last instrumental could not be used: ${c.error}` : c?.status === 'sung' ? `Version ${c.version_no} still has its singer. Add its split files.` : null, wantsVideo: s.settings.wantsVideo !== false,
    lyrics: !!s.lyrics, lyricsReviewed: !!s.lyrics?.reviewed, synced: !!sync, syncCurrent: sync?.lyrics_version === s.lyrics?.version, render: !r || r.status === 'superseded' ? 'none' : r.status === 'done' ? 'done' : r.status === 'failed' ? 'failed' : 'active',
    liveJob: live?.type ?? null, failedJob: failed ? { type: failed.type, error: failed.error ?? '' } : null,
  };
}
/** Looks at where a song is and lines up the next piece of work. Safe to call any number of times. Returns what the user should be told. */
export function advance(s: Song, clear = false): Notice[] {
  if (clear) s.jobs = s.jobs.filter((j) => !(j.status === 'failed' && PIPELINE.includes(j.type)));
  if (s.away?.length) return []; // the work goes on where the files are
  const words = coverOf(s)?.words; if (words && !s.lyrics?.reviewed && s.lyrics?.body !== words) s.lyrics = { body: words, source: 'sung', rights_note: null, reviewed: false, version: (s.lyrics?.version ?? 0) + 1 }; // what is sung in the version in use, until a person has read it
  for (let i = 0; i < 3; i++) {
    const at = snapshot(s), step = nextStep(at); if (step.approve) { coverOf(s)!.approved_at = now(); continue; }
    if (step.enqueue) enqueue(s, step.enqueue as Job['type'], step.enqueue === 'render' ? { renderId: newRender(s, 'full').id } : step.enqueue === 'cover' ? { coverId: s.cover_id! } : {});
    const note = step.status === 'awaiting_cover' && !at.problem ? 'Make the cover with ACE Music, then add its files.' : step.note ?? null, changed = s.status !== step.status; s.status = step.status; s.status_note = note;
    if (!changed) return []; s.updated_at = now(); return SAY[step.status] && (step.status === 'completed' || NEEDS_YOU.includes(step.status)) ? [notice(step.status, `${SAY[step.status]} · ${s.name}`, note, s.id)] : [];
  }
  return [];
}
const SAY: Partial<Record<Status, string>> = { awaiting_source: 'Recording needed', awaiting_cover: 'Ready for ACE Music', awaiting_review: 'Instrumental ready: please listen', awaiting_lyrics: 'Lyrics needed', ready_to_render: 'Lyrics synchronized: ready to render', completed: 'Finished', failed: 'Something went wrong' };
const notice = (kind: string, title: string, body: string | null, project_id: string | null): Notice => ({ id: uid(), kind, title, body, project_id, read_at: null, created_at: now() });
/** Several songs that are ready share one line. A notice is a courtesy: if it cannot be saved, what it is about still counts. */
export async function announce(list: Notice[], ready = 0) {
  if (!list.length) return;
  await editLists((l) => { for (const n of list) { if (n.kind === 'awaiting_cover' && ready > 1) { l.notices = l.notices.filter((x) => x.kind !== n.kind || x.read_at); l.notices.unshift(notice(n.kind, `${ready} songs are ready for ACE Music`, n.body, null)); } else l.notices.unshift(n); } l.notices = l.notices.slice(0, 50); }, true).catch((e) => console.warn('A notice could not be saved', e));
}

export function enqueue(s: Song, type: Job['type'], payload: Job['payload'] = {}) {
  if (s.jobs.some((j) => j.type === type && j.status !== 'failed' && j.payload.coverId === payload.coverId)) return;
  s.jobs.push({ id: uid(), type, status: 'queued', error: null, attempts: 0, payload, created_at: now() });
}
export function newRender(s: Song, kind: Render['kind']): Render { const r: Render = { id: uid(), cover_id: s.cover_id!, kind, status: 'queued', spec: designOf(s).doc, video_asset_id: null, thumbnail_asset_id: null, error: null, created_at: now() }; s.renders.push(r); return r; }
export function addPrompt(s: Song, p: Pick<Prompt, 'name' | 'caption' | 'exclusions' | 'reasoning' | 'author'> & { reference_mode?: Prompt['reference_mode'] }): Prompt { const x: Prompt = { id: uid(), reference_mode: s.settings.referenceMode ?? 'score', favorite: false, created_at: now(), ...p }; s.prompts.push(x); s.prompt_id = x.id; return x; }
/** What was handed in for one version: the song with its singer, the music, the singer alone, and the words that came along. */
export interface Handed { sung?: Asset; music?: Asset; voice?: Asset; words: string }
const voiceName = (no: number, a: Asset) => `Voice, version ${no}${ext(a)}`;
/** Each becomes a version. An approved one stays in use until the user picks another, otherwise the first of the new ones takes over. Without its music, a sung one waits for it. */
export function addCovers(s: Song, given: Handed[]): number[] {
  const p = s.prompts.find((x) => x.id === s.prompt_id)!, stays = !!coverOf(s)?.approved_at, last = Math.max(0, ...s.covers.map((x) => x.version_no));
  return given.map(({ sung, music, voice, words }, i) => {
    const no = last + 1 + i, c: Cover = { id: uid(), version_no: no, status: music ? 'queued' : 'sung', approved_at: null, source_asset_id: s.source_asset_id!, prompt_id: p.id, caption: sungStyle(p.caption, p.exclusions), reference_mode: p.reference_mode, mp3_asset_id: null, lossless_asset_id: null, sung_asset_id: sung?.id ?? null, voice_asset_id: voice?.id ?? null, duration_sec: sung?.duration_sec ?? null, qc: null, warnings: [], error: null, origin: 'import', words, split_by: music && (sung || voice) ? 'stems' : null, import: music ? { assetId: music.id, sha256: music.sha256 } : null, created_at: now() };
    if (sung) sung.filename = sungName(s.song, no) + ext(sung); if (voice) voice.filename = voiceName(no, voice); for (const a of [sung, music, voice]) if (a) s.assets[a.id] = a; s.covers.push(c); if (!stays && !i) s.cover_id = c.id; if (music) enqueue(s, 'cover', { coverId: c.id }); return no;
  });
}
/** Says so if the music of a version cannot be exchanged right now. */
export function mayExchange(s: Song, c: Cover) {
  if (s.renders.some((r) => r.cover_id === c.id && ['queued', 'rendering'].includes(r.status))) throw new ApiError('A video is being made with the music of this song. Add the files when it is finished.', 409, 'busy');
  if (c.next || c.status === 'queued') throw new ApiError(`Version ${c.version_no} is still being checked. Add the files when that is done.`, 409, 'busy');
}
/** Other music for a version that is there already. */
export function exchange(s: Song, no: number, { music, voice, words }: Handed & { music: Asset }) {
  const c = s.covers.find((x) => x.version_no === no)!; mayExchange(s, c); if (voice) voice.filename = voiceName(no, voice);
  c.next = { assetId: music.id, sha256: music.sha256, voiceId: voice?.id ?? null, words }; for (const a of [music, voice]) if (a) s.assets[a.id] = a; enqueue(s, 'cover', { coverId: c.id });
}
export function dropNext(s: Song, c: Cover) { if (c.next) for (const id of [c.next.assetId, c.next.voiceId]) if (id) delete s.assets[id]; delete c.next; }
export const byHand = (y?: Sync) => !!y?.method.startsWith('Edited');
/** The music of a version has been found good: `music` is what it is now. Whatever was made with other music before is made again, except what a person did by hand. */
export function musicReady(s: Song, c: Cover, music: Pick<Cover, 'mp3_asset_id' | 'lossless_asset_id' | 'duration_sec' | 'qc' | 'lift'>) {
  const had = filesOf(c), old = c.mp3_asset_id ? s.assets[c.mp3_asset_id] : null, y = s.syncs[c.id], late = (id: string | null) => s.assets[id ?? '']?.meta.late ?? 0, from = late(c.mp3_asset_id), given = c.import?.assetId, next = c.next; Object.assign(c, music, { status: 'ready', error: null });
  if (next) {
    if (old && !c.sung_asset_id && !c.split_by) { c.sung_asset_id = old.id; Object.assign(old, { kind: 'sung', filename: sungName(s.song, c.version_no) + ext(old) }); } // handed in as an instrumental, but something could be taken out of it
    const alone = !c.voice_asset_id && !!next.voiceId && has(TIMER), by = late(c.mp3_asset_id) - from; Object.assign(c, { voice_asset_id: next.voiceId ?? c.voice_asset_id, words: c.words || next.words, split_by: 'stems', import: { assetId: next.assetId, sha256: next.sha256 } }); delete c.next;
    if (y && alone && !byHand(y)) delete s.syncs[c.id]; else if (y && old && Math.abs(by) >= 0.001) Object.assign(y, { lines: shift(y.lines, by, c.duration_sec!), version: y.version + 1 });
    for (const r of s.renders) if (r.cover_id === c.id && r.status === 'done') { for (const id of [r.video_asset_id, r.thumbnail_asset_id]) if (id) delete s.assets[id]; Object.assign(r, { status: 'superseded', video_asset_id: null, thumbnail_asset_id: null }); }
  }
  const used = new Set(filesOf(c)); for (const id of [...had, given, next?.assetId]) if (id && !used.has(id)) { delete s.assets[id]; delete s.analyses[id]; }
  if (['sung', 'failed'].includes(coverOf(s)?.status ?? 'failed')) s.cover_id = c.id;
}
/** A job has failed for good. What comes back is what the user should be told besides. */
export function onFailed(s: Song, j: Job, error: string): Notice[] {
  const c = s.covers.find((x) => x.id === j.payload.coverId), r = s.renders.find((x) => x.id === j.payload.renderId); j.status = 'failed'; j.error = error; if (r) Object.assign(r, { status: 'failed', error });
  if (c?.next) { dropNext(s, c); s.jobs = s.jobs.filter((x) => x !== j); return [notice('cover_failed', `The files for version ${c.version_no} could not be used · ${s.name}`, error, s.id)]; }
  if (c && c.status !== 'ready') { // the version carries the error; the song itself goes on with another finished one, if there is one
    Object.assign(c, { status: 'failed', error }); s.jobs = s.jobs.filter((x) => x !== j); const next = s.covers.filter((x) => x.status !== 'failed').sort((a, b) => +(b.status === 'ready') - +(a.status === 'ready') || a.version_no - b.version_no)[0]; if (s.cover_id === c.id && next) s.cover_id = next.id;
  }
  return [];
}
/** Starts a video if the song is ready for one. Otherwise it says what is missing. */
export function startVideo(s: Song, kind: Render['kind']): string {
  const c = coverOf(s), y = c && s.syncs[c.id], type = kind === 'full' ? 'render' : 'preview'; if (!y || !c.approved_at) throw new ApiError('Approve an instrumental and synchronize the lyrics first.', 400); if (c.next) throw new ApiError('The music of this version is being exchanged. Try again when that is done.', 409, 'busy');
  const bad = timingProblems(y.lines, c.duration_sec!); if (kind === 'full' && bad.length) throw new ApiError(`Fix the timing first: ${bad.join('; ')}.`, 400); if (s.jobs.some((j) => j.type === type && j.status !== 'failed')) throw new ApiError('A render is already running.', 409, 'busy');
  s.jobs = s.jobs.filter((j) => j.type !== type); const r = newRender(s, kind); enqueue(s, type, { renderId: r.id }); return r.id;
}
/** Starts again from the stage that failed. Anything already finished is kept. */
export function retry(s: Song) {
  const last = s.jobs.filter((j) => j.status === 'failed' && PIPELINE.includes(j.type)).at(-1); for (const r of s.renders) if (r.status === 'failed') r.status = 'superseded';
  if (last?.type === 'render') try { startVideo(s, 'full'); } catch (e) { if (!(e instanceof ApiError)) throw e; } // the video was asked for, so it starts again even in a song that stops for approval
}
