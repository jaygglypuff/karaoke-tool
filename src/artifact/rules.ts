/** What a change means for a song. These are the server's decisions (shared/next-step.ts), applied to one document instead of a database. */
import { aceCaption } from '../shared/arrange.ts';
import { defaultDesign, type Design } from '../shared/design.ts';
import { timingProblems } from '../shared/lyrics.ts';
import { nextStep, type Snapshot } from '../shared/next-step.ts';
import { NEEDS_YOU, type Status } from '../shared/types.ts';
import { ApiError } from '../web/api.ts';
import { editLists, getLists, type Asset, type Cover, type Job, type Notice, type Prompt, type Render, type Song } from './store.ts';

export const uid = () => crypto.randomUUID(), now = () => new Date().toISOString();
const PIPELINE: Job['type'][] = ['analyze', 'arrange', 'cover', 'sync', 'render'];
export const coverOf = (s: Song) => s.covers.find((c) => c.id === s.cover_id);
export const designOf = (s: Song): { doc: Design; version: number } => s.design ?? { doc: getLists().prefs.design ?? defaultDesign, version: 0 };
/** Newest first. */
export const rendersOf = (s: Song, kind: Render['kind']) => s.renders.filter((r) => r.kind === kind && r.cover_id === s.cover_id).reverse();

export function newSong(o: { song: Song['song']; auto: boolean; settings: object; rights: object | null; position?: number }): Song {
  return { id: uid(), name: title(o.song), status: 'waiting', status_note: null, auto: o.auto, paused: false, cancelled: false, favorite: false, archived: false, tags: [], priority: 0, position: o.position ?? Date.now(), settings: { ...o.settings }, rights: o.rights && { ...o.rights, at: now() },
    song: o.song, source_asset_id: null, prompt_id: null, cover_id: null, assets: {}, analyses: {}, prompts: [], covers: [], lyrics: null, syncs: {}, design: null, renders: [], jobs: [], created_at: now(), updated_at: now(), changed: Date.now() };
}
export const title = (s: { title: string; artist: string }) => (s.artist ? `${s.artist} - ${s.title}` : s.title);

function snapshot(s: Song): Snapshot {
  const c = coverOf(s), sync = c && s.syncs[c.id], r = c && rendersOf(s, 'full')[0], jobs = s.jobs.filter((j) => PIPELINE.includes(j.type)).reverse(), live = jobs.find((j) => j.status !== 'failed'), failed = jobs.find((j) => j.status === 'failed');
  return {
    paused: s.paused, cancelled: s.cancelled, auto: s.auto, api: false, song: { confirmed: true, candidates: 0, searched: true }, source: !!s.source_asset_id, sourceUrl: false, rights: !!s.rights, analyzed: !!s.source_asset_id && !!s.analyses[s.source_asset_id], detailWanted: false, prompt: !!s.prompt_id,
    cover: c ? { status: c.status, approved: !!c.approved_at, qc: c.qc?.verdict ?? null, error: c.error } : null, making: false, problem: c?.status === 'failed' ? `The last instrumental could not be used: ${c.error}` : null, wantsVideo: s.settings.wantsVideo !== false,
    lyrics: !!s.lyrics, lyricsReviewed: !!s.lyrics?.reviewed, synced: !!sync, syncCurrent: sync?.lyrics_version === s.lyrics?.version, render: !r || r.status === 'superseded' ? 'none' : r.status === 'done' ? 'done' : r.status === 'failed' ? 'failed' : 'active',
    liveJob: live?.type ?? null, failedJob: failed ? { type: failed.type, error: failed.error ?? '' } : null,
  };
}
/** Looks at where a song is and lines up the next piece of work. Safe to call any number of times. Returns what the user should be told. */
export function advance(s: Song, clear = false): Notice[] {
  if (clear) s.jobs = s.jobs.filter((j) => !(j.status === 'failed' && PIPELINE.includes(j.type)));
  if (s.away?.length) return []; // the work goes on where the files are
  for (let i = 0; i < 3; i++) {
    const at = snapshot(s), step = nextStep(at); if (step.approve) { coverOf(s)!.approved_at = now(); continue; }
    if (step.enqueue) enqueue(s, step.enqueue as Job['type'], step.enqueue === 'render' ? { renderId: newRender(s, 'full').id } : step.enqueue === 'cover' ? { coverId: s.cover_id! } : {});
    const note = step.status === 'awaiting_cover' && !at.problem ? 'Make the instrumental with ACE Music, then add the finished file.' : step.note ?? null, changed = s.status !== step.status; s.status = step.status; s.status_note = note;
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
/** A finished instrumental becomes a version. An approved one stays in use until the user picks another. */
export function addCover(s: Song, file: Asset): Cover {
  const p = s.prompts.find((x) => x.id === s.prompt_id)!, old = coverOf(s);
  const c: Cover = { id: uid(), version_no: Math.max(0, ...s.covers.map((x) => x.version_no)) + 1, status: 'queued', approved_at: null, source_asset_id: s.source_asset_id!, prompt_id: p.id, caption: aceCaption(p.caption, p.exclusions), reference_mode: p.reference_mode, mp3_asset_id: null, lossless_asset_id: null, duration_sec: null, qc: null, warnings: [], error: null, origin: 'import', import: { assetId: file.id, sha256: file.sha256 }, created_at: now() };
  s.assets[file.id] = file; s.covers.push(c); if (!old?.approved_at) s.cover_id = c.id; enqueue(s, 'cover', { coverId: c.id }); return c;
}
/** A job has failed for good. */
export function onFailed(s: Song, j: Job, error: string) {
  const c = s.covers.find((x) => x.id === j.payload.coverId), r = s.renders.find((x) => x.id === j.payload.renderId); j.status = 'failed'; j.error = error; if (r) Object.assign(r, { status: 'failed', error });
  if (c && c.status !== 'ready') { // the version carries the error; the song itself goes on with another finished one, if there is one
    Object.assign(c, { status: 'failed', error }); s.jobs = s.jobs.filter((x) => x !== j); const next = s.covers.filter((x) => x.status !== 'failed').sort((a, b) => +(b.status === 'ready') - +(a.status === 'ready') || a.version_no - b.version_no)[0]; if (s.cover_id === c.id && next) s.cover_id = next.id;
  }
}
/** Starts again from the stage that failed. Anything already finished is kept. */
/** Starts a video if the song is ready for one. Otherwise it says what is missing. */
export function startVideo(s: Song, kind: Render['kind']): string {
  const c = coverOf(s), y = c && s.syncs[c.id], type = kind === 'full' ? 'render' : 'preview'; if (!y || !c.approved_at) throw new ApiError('Approve an instrumental and synchronize the lyrics first.', 400);
  const bad = timingProblems(y.lines, c.duration_sec!); if (kind === 'full' && bad.length) throw new ApiError(`Fix the timing first: ${bad.join('; ')}.`, 400); if (s.jobs.some((j) => j.type === type && j.status !== 'failed')) throw new ApiError('A render is already running.', 409, 'busy');
  s.jobs = s.jobs.filter((j) => j.type !== type); const r = newRender(s, kind); enqueue(s, type, { renderId: r.id }); return r.id;
}
export function retry(s: Song) {
  const last = s.jobs.filter((j) => j.status === 'failed' && PIPELINE.includes(j.type)).at(-1); for (const r of s.renders) if (r.status === 'failed') r.status = 'superseded';
  if (last?.type === 'render') try { startVideo(s, 'full'); } catch (e) { if (!(e instanceof ApiError)) throw e; } // the video was asked for, so it starts again even in a song that stops for approval
}
