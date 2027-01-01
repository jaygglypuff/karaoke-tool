import { one, q, tx, insert, update, type Row, type Tx } from '../db.ts';
import { emit, notify, UserError } from '../util.ts';
import { NEEDS_YOU, type Status } from '../../shared/types.ts';
import { defaultDesign, type Design } from '../../shared/design.ts';
import { aceCaption } from '../../shared/arrange.ts';
import { timingProblems } from '../../shared/lyrics.ts';
import { aceAccount } from '../services/ace.ts';
import { enqueue, PIPELINE } from './queue.ts';
import { nextStep, type Snapshot } from '../../shared/next-step.ts';

export interface ProjectSettings { preference?: string; instruction?: string; melodyRole?: 'guide' | 'lead' | 'space'; referenceMode?: 'score' | 'audio'; lossless?: 'flac' | 'wav' | null; wantsVideo?: boolean; detailed?: boolean; sourceUrl?: string; sourceNote?: string; outputFolder?: string; skipIdentify?: boolean }

async function snapshot(p: Row, c: Tx): Promise<Snapshot & { design?: Row; coverRow?: Row }> {
  const s = (await one('SELECT * FROM songs WHERE id=$1', [p.song_id], c))!;
  const set = p.settings as ProjectSettings;
  const an = p.source_asset_id ? await one('SELECT detailed IS NOT NULL AS detailed FROM analyses WHERE asset_id=$1', [p.source_asset_id], c) : undefined;
  const cover = p.cover_id ? await one('SELECT * FROM covers WHERE id=$1', [p.cover_id], c) : undefined;
  const ly = await one('SELECT version, reviewed FROM lyrics WHERE project_id=$1', [p.id], c);
  const sync = cover ? await one('SELECT lyrics_version FROM syncs WHERE cover_id=$1', [cover.id], c) : undefined;
  const rn = cover ? await one(`SELECT status FROM renders WHERE cover_id=$1 AND kind='full' ORDER BY created_at DESC LIMIT 1`, [cover.id], c) : undefined;
  const jobs = await q(`SELECT type,status,error FROM jobs WHERE project_id=$1 AND type=ANY($2) AND status IN ('queued','running','failed') ORDER BY created_at DESC LIMIT 5`, [p.id, PIPELINE], c);
  const live = jobs.find((j) => j.status !== 'failed'), failed = jobs.find((j) => j.status === 'failed');
  return {
    paused: p.paused, cancelled: p.cancelled, auto: p.auto, api: !!(await aceAccount(p.user_id, c)), song: { confirmed: !!s.confirmed_at, candidates: s.candidates.length, searched: !!s.external.searched },
    source: !!p.source_asset_id, sourceUrl: !!set.sourceUrl, rights: !!p.rights, analyzed: !!an, detailWanted: !!set.detailed && !an?.detailed, prompt: !!p.prompt_id,
    cover: cover ? { status: cover.status, approved: !!cover.approved_at, qc: cover.qc?.verdict ?? null, error: cover.error } : null, making: !!p.making_until && +p.making_until > Date.now(), problem: p.maker_note ?? (cover?.status === 'failed' ? `The last cover could not be used: ${cover.error}` : null), wantsVideo: set.wantsVideo !== false,
    lyrics: !!ly, lyricsReviewed: !!ly?.reviewed, synced: !!sync, syncCurrent: sync?.lyrics_version === ly?.version, render: !rn ? 'none' : rn.status === 'done' ? 'done' : rn.status === 'failed' ? 'failed' : rn.status === 'superseded' ? 'none' : 'active',
    liveJob: live?.type ?? null, failedJob: failed ? { type: failed.type, error: failed.error } : null, coverRow: cover,
  };
}

/** One change to a project at a time, across all processes. Held until the transaction ends. */
const lock = (projectId: string, c: Tx) => c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`project:${projectId}`]);

/** Looks at where a project is and starts the next piece of work. Safe to call any number of times. */
export async function advance(projectId: string, opts: { clear?: boolean } = {}): Promise<void> {
  await tx(async (c) => {
    await lock(projectId, c);
    const p = await one('SELECT * FROM projects WHERE id=$1', [projectId], c); if (!p) return;
    if (opts.clear) await c.query(`UPDATE jobs SET status='dismissed' WHERE project_id=$1 AND status='failed' AND type=ANY($2)`, [projectId, PIPELINE]);
    for (let i = 0; i < 3; i++) {
      const s = await snapshot(p, c), step = nextStep(s);
      if (step.approve) { await approveCover(p.cover_id, 'automatic checks', c); continue; }
      if (step.enqueue) {
        let payload: object = {};
        if (step.enqueue === 'cover') { const cv = p.cover_id && s.cover?.status === 'queued' ? s.coverRow! : await newCover(p, p.prompt_id, c); p.cover_id = cv.id; payload = { coverId: cv.id }; }
        if (step.enqueue === 'render') payload = { renderId: (await newRender(p, 'full', c)).id };
        await enqueue({ type: step.enqueue, userId: p.user_id, projectId, payload }, c);
      }
      const changed = p.status !== step.status;
      await c.query('UPDATE projects SET status=$2, status_note=$3, updated_at=CASE WHEN $4 THEN now() ELSE updated_at END WHERE id=$1', [projectId, step.status, step.note ?? null, changed]);
      if (changed) await onChange(p, step.status, step.note, s.problem, c);
      await emit(p.user_id, 'project', projectId, c);
      return;
    }
  });
}
const SAY: Partial<Record<Status, string>> = { awaiting_confirmation: 'Choose the right recording', awaiting_source: 'Recording needed', awaiting_arrangement: 'Arrangement ready to review', awaiting_cover: 'Ready for Claude', awaiting_review: 'Instrumental ready: please listen', awaiting_lyrics: 'Lyrics needed', ready_to_render: 'Lyrics synchronized: ready to render', completed: 'Finished', failed: 'Something went wrong' };
async function onChange(p: Row, st: Status, note: string | undefined, problem: string | null, c: Tx) {
  const ready = st === 'awaiting_cover' && !problem ? (await one(`SELECT count(*)::int n FROM projects WHERE user_id=$1 AND status='awaiting_cover' AND NOT archived`, [p.user_id], c))!.n : 0;
  if (ready > 1) { // one line for all of them, not one for each
    await c.query(`DELETE FROM notifications WHERE user_id=$1 AND kind='awaiting_cover' AND read_at IS NULL`, [p.user_id]); await notify(p.user_id, st, `${ready} songs are ready for Claude`, 'Ask Claude to make the covers that are waiting.', null, c);
  } else if (SAY[st] && (st === 'completed' || NEEDS_YOU.includes(st))) await notify(p.user_id, st, `${SAY[st]} · ${p.name}`, note, p.id, c);
  if (st === 'completed') for (const k of await q(`SELECT id FROM connections WHERE user_id=$1 AND is_default AND status='connected' AND provider IN ('google-drive','dropbox','onedrive','s3')`, [p.user_id], c))
    await enqueue({ type: 'cloud', userId: p.user_id, projectId: p.id, payload: { connectionId: k.id }, dedupe: `cloud:${p.id}:${k.id}` }, c);
}

export async function newCover(p: Row, promptId: string, c: Tx): Promise<Row> {
  const pr = (await one('SELECT * FROM prompts WHERE id=$1', [promptId], c))!;
  const n = (await one('SELECT coalesce(max(version_no),0)+1 n FROM covers WHERE project_id=$1', [p.id], c))!.n;
  const cv = await insert('covers', { project_id: p.id, version_no: n, source_asset_id: p.source_asset_id, prompt_id: pr.id, caption: aceCaption(pr.caption, pr.exclusions), reference_mode: pr.reference_mode }, c);
  await c.query('UPDATE projects SET cover_id=$2, prompt_id=$3, updated_at=now() WHERE id=$1', [p.id, cv.id, pr.id]);
  return cv;
}
/** How long a chat may take between starting a cover and delivering it. */
const HOLD = '30 minutes';
/** A Claude chat takes a song before it spends credits on it. With `again` it goes on although the song was taken or made before. */
export async function startCover(p: Row, again = false): Promise<{ started: boolean; why?: 'taken' | 'made'; minutes?: number }> {
  const r = await tx(async (c) => {
    await lock(p.id, c); const now = (await one(`SELECT making_until>now() AS taken, round(extract(epoch FROM now()-making_since)/60)::int AS minutes FROM projects WHERE id=$1`, [p.id], c))!;
    if (!again && now.taken) return { started: false, why: 'taken' as const, minutes: now.minutes };
    if (!again && (await one(`SELECT 1 FROM covers WHERE project_id=$1 AND status<>'failed' LIMIT 1`, [p.id], c))) return { started: false, why: 'made' as const };
    await c.query(`UPDATE projects SET making_since=CASE WHEN making_until>now() THEN making_since ELSE now() END, making_until=now()+interval '${HOLD}', maker_note=NULL WHERE id=$1`, [p.id]); return { started: true };
  });
  if (r.started) await advance(p.id); return r;
}
/** The chat gave up, or the user says it has stopped. The song is free for the next one. */
export async function releaseCover(projectId: string, problem?: string) {
  await q('UPDATE projects SET making_since=NULL, making_until=NULL, maker_note=$2 WHERE id=$1', [projectId, problem ?? null]); await advance(projectId);
}
/** Chats can be closed half-way. Their songs become free again when the time is up. */
export async function releaseForgotten(): Promise<string[]> {
  const gone = (await q(`UPDATE projects SET making_since=NULL, making_until=NULL, maker_note='Claude started this cover but did not deliver it.' WHERE making_until<now() RETURNING id`)).map((x) => x.id); for (const id of gone) await advance(id); return gone;
}
/** Takes finished instrumentals made outside the studio. Each becomes a version; an approved one stays in use until the user picks another. */
export async function importCovers(p: Row, items: { url?: string; assetId?: string }[]): Promise<{ versions: number[] }> {
  if (!p.source_asset_id || !p.rights) throw new UserError('Add a recording and confirm your rights first.'); if (!p.prompt_id) throw new UserError('This song is still being analyzed. Try again in a minute.');
  const bare = (u: string) => u.split('?')[0], versions = await tx(async (c) => {
    await lock(p.id, c); const now = (await one('SELECT * FROM projects WHERE id=$1', [p.id], c))!, current = now.cover_id ? await one('SELECT * FROM covers WHERE id=$1', [now.cover_id], c) : undefined;
    const had = await q(`SELECT version_no, import FROM covers WHERE project_id=$1 AND origin='import' AND status<>'failed'`, [p.id], c), out: number[] = []; let first: string | null = null;
    for (const i of items) {
      const same = i.url && had.find((h) => h.import.url && bare(h.import.url) === bare(i.url!)); if (same) { out.push(same.version_no); continue; } // the same delivery sent twice
      const cv = await newCover({ ...now }, now.prompt_id, c); await update('covers', cv.id, { origin: 'import', import: i }, c); await enqueue({ type: 'cover', userId: p.user_id, projectId: p.id, payload: { coverId: cv.id, inflight: true }, dedupe: `cover:${cv.id}` }, c); first ??= cv.id; out.push(cv.version_no); had.push({ version_no: cv.version_no, import: i });
    }
    await c.query('UPDATE projects SET cover_id=$2, making_since=NULL, making_until=NULL, maker_note=NULL WHERE id=$1', [p.id, current && (current.approved_at || !first) ? current.id : first ?? now.cover_id]); return out;
  });
  await advance(p.id, { clear: true }); return { versions };
}
export async function approveCover(coverId: string, by: string, c?: Tx) {
  await q('UPDATE covers SET approved_at=now(), approved_by=$2 WHERE id=$1 AND approved_at IS NULL', [coverId, by], c);
}
export async function designFor(projectId: string, userId: string, c?: Tx): Promise<{ doc: Design; version: number }> {
  const d = await one('SELECT doc, version FROM designs WHERE project_id=$1', [projectId], c);
  if (d) return d as any;
  const prefs = (await one('SELECT prefs FROM users WHERE id=$1', [userId], c))?.prefs;
  return { doc: prefs?.design ?? defaultDesign, version: 0 };
}
export async function newRender(p: Row, kind: 'full' | 'preview', c?: Tx) {
  const { doc } = await designFor(p.id, p.user_id, c);
  return insert('renders', { project_id: p.id, cover_id: p.cover_id, kind, spec: doc }, c);
}
/** Starts a video if the song is ready for one. Otherwise it says what is missing. */
export async function startVideo(p: Row, kind: 'full' | 'preview'): Promise<string> {
  const y = p.cover_id && (await one('SELECT s.lines, c.duration_sec, c.approved_at FROM syncs s JOIN covers c ON c.id=s.cover_id WHERE c.id=$1', [p.cover_id])), type = kind === 'full' ? 'render' : 'preview';
  if (!y?.approved_at) throw new UserError('Approve an instrumental and synchronize the lyrics first.'); const bad = timingProblems(y.lines, y.duration_sec); if (kind === 'full' && bad.length) throw new UserError(`Fix the timing first: ${bad.join('; ')}.`);
  const id = await tx(async (c) => {
    await lock(p.id, c); if (await one(`SELECT 1 FROM jobs WHERE project_id=$1 AND type=$2 AND status IN ('queued','running')`, [p.id, type], c)) throw new UserError('A render is already running.', 409, 'busy');
    const rn = await newRender(p, kind, c); await enqueue({ type, userId: p.user_id, projectId: p.id, payload: { renderId: rn.id } }, c); return rn.id as string;
  }); await advance(p.id, { clear: true }); return id;
}
/** The same for many songs: one that is not ready is left out. */
export const tryVideo = (p: Row) => startVideo(p, 'full').then(() => true, (e) => { if (e instanceof UserError) return false; throw e; });
/** Called when a pipeline job has failed for good. */
export async function onJobFailed(job: Row, error: string) {
  if (job.payload.coverId) {
    const cv = await one(`UPDATE covers SET status='failed', error=$2 WHERE id=$1 AND status<>'ready' RETURNING origin`, [job.payload.coverId, error]);
    if (cv?.origin === 'import') { // the version carries the error; the song itself goes on with another delivered file, if there is one
      await q(`UPDATE jobs SET status='dismissed' WHERE id=$1 AND status='failed'`, [job.id]);
      await q(`UPDATE projects SET cover_id=x.id FROM (SELECT id FROM covers WHERE project_id=$1 AND status<>'failed' ORDER BY status='ready' DESC, version_no LIMIT 1) x WHERE projects.id=$1 AND projects.cover_id=$2`, [job.project_id, job.payload.coverId]);
    }
  }
  if (job.payload.renderId) await q(`UPDATE renders SET status='failed', error=$2 WHERE id=$1`, [job.payload.renderId, error]);
  if (job.payload.publicationId) await q(`UPDATE publications SET status='failed', error=$2 WHERE id=$1 AND remote_id IS NULL`, [job.payload.publicationId, error]);
  if (job.project_id && !PIPELINE.includes(job.type)) await notify(job.user_id, 'task_failed', `${{ cloud: 'Cloud copy', publish: 'Publishing', preview: 'Preview', describe: 'Lyrics transcription', vocal_check: 'Vocal check' }[job.type as string] ?? 'Task'} failed`, error, job.project_id);
}
/** Failed work starts again from the stage that failed. Anything already finished is kept. */
export async function retry(p: Row) {
  const cv = p.cover_id ? await one('SELECT * FROM covers WHERE id=$1', [p.cover_id]) : undefined;
  if (cv?.status === 'failed') {
    const t = await one(`SELECT status FROM ace_tasks WHERE purpose='cover' AND ref_id=$1 ORDER BY created_at DESC LIMIT 1`, [cv.id]);
    if (t?.status === 'failed') await tx((c) => newCover(p, cv.prompt_id, c)); else await update('covers', cv.id, { status: 'queued', error: null });
  }
  await q(`UPDATE renders SET status='superseded' WHERE project_id=$1 AND status='failed'`, [p.id]);
  const last = await one(`SELECT type FROM jobs WHERE project_id=$1 AND status='failed' AND type=ANY($2) ORDER BY created_at DESC LIMIT 1`, [p.id, PIPELINE]);
  if (last?.type === 'render' && (await tryVideo(p))) return; // the video was asked for, so it starts again even in a song that stops for approval
  await advance(p.id, { clear: true });
}
