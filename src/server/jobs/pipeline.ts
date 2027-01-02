import { one, q, tx, insert, update, type Row, type Tx } from '../db.ts';
import { emit, notify, UserError } from '../util.ts';
import { NEEDS_YOU, type Qc, type Status } from '../../shared/types.ts';
import { defaultDesign, fullDesign, type Design } from '../../shared/design.ts';
import { aceCaption } from '../../shared/style.ts';
import { timingProblems } from '../../shared/lyrics.ts';
import { aceAccount } from '../services/ace.ts';
import { discard, enqueue, enqueueFit, enqueueSplit, NEEDED, PIPELINE } from './queue.ts';
import { nextStep, type Snapshot } from '../../shared/next-step.ts';
import { closest } from '../../shared/quality.ts';

export interface ProjectSettings { workflow?: 'arrange' | 'reproduce'; preference?: string; instruction?: string; melodyRole?: 'guide' | 'lead' | 'space'; referenceMode?: 'score' | 'audio'; lossless?: 'flac' | 'wav' | null; wantsVideo?: boolean; videoSound?: 'singer' | 'music'; detailed?: boolean; sourceUrl?: string; sourceNote?: string; outputFolder?: string; skipIdentify?: boolean }

export const isReproduced = (p: { settings: ProjectSettings } | Row) => p.settings.workflow === 'reproduce';
/** What everything that would order a cover in some style answers for a song that is re-produced. */
export const REPRODUCED = "This song is re-produced from its own recording. That is done on ACE Music's website: the steps are on the song's Cover tab.", notArranged = () => new UserError(REPRODUCED, 409, 'reproduced');

/** Whether a recording has been split into its music and its singer. */
export const isSplit = async (sourceId: string | null, c?: Tx) => !!(await one('SELECT 1 FROM parts WHERE source_asset_id=$1 AND music_asset_id IS NOT NULL AND voice_asset_id IS NOT NULL', [sourceId], c));

/** Whether the singer of a recording has been taken out. If that was only done for their words, the recording is not split. */
export const hasSinger = async (sourceId: string | null, c: Tx) => !!(await one('SELECT 1 FROM parts WHERE source_asset_id=$1 AND voice_asset_id IS NOT NULL', [sourceId], c));

/** Whom the studio listens to when it writes the words down: the singer that the version in use brought along, or the one of the recording. */
const singerOf = (p: Row, cover?: Row): string | null => (cover?.origin !== 'reproduced' && cover?.voice_asset_id) || p.source_asset_id;

/** Whether the words of a version in which nobody sings have to wait for the singer of the recording. They do not if nobody sings there either, if the version goes its own way, or if it could not be done: then an estimate has to do. */
const takeOut = async (p: Row, cover: Row | undefined, c: Tx) => cover?.status === 'ready' && !cover.voice_asset_id && !cover.sung_asset_id && cover.source_asset_id === p.source_asset_id && !(await hasSinger(p.source_asset_id, c))
  && !(await one(`SELECT 1 FROM assets WHERE id::text=$2 AND meta->>'sung'='false' UNION ALL SELECT 1 FROM jobs WHERE project_id=$1 AND (type='separate' AND (status='failed' OR status='done' AND payload->>'for'=$3) OR type='words' AND status='failed' AND payload->>'of'=$2) LIMIT 1`, [p.id, p.source_asset_id, cover.id], c));

async function snapshot(p: Row, c: Tx): Promise<Snapshot & { researched: boolean; coverRow?: Row }> {
  const s = (await one('SELECT * FROM songs WHERE id=$1', [p.song_id], c))!;
  const set = p.settings as ProjectSettings, reproduce = isReproduced(p);
  const an = p.source_asset_id ? await one('SELECT detailed IS NOT NULL AS detailed FROM analyses WHERE asset_id=$1', [p.source_asset_id], c) : undefined;
  const cover = p.cover_id ? await one('SELECT * FROM covers WHERE id=$1', [p.cover_id], c) : undefined;
  const ly = await one('SELECT version, reviewed, source FROM lyrics WHERE project_id=$1', [p.id], c), heard = ly ? undefined : await one(`SELECT status, error FROM jobs WHERE project_id=$1 AND type='words' AND payload->>'of'=$2 ORDER BY created_at DESC LIMIT 1`, [p.id, singerOf(p, cover)], c);
  const sync = cover ? await one('SELECT lyrics_version FROM syncs WHERE cover_id=$1', [cover.id], c) : undefined;
  const rn = cover ? await one(`SELECT status FROM renders WHERE cover_id=$1 AND kind='full' ORDER BY created_at DESC LIMIT 1`, [cover.id], c) : undefined;
  const jobs = (await q(`SELECT type,status,error,payload->>'coverId' AS cover FROM jobs WHERE project_id=$1 AND type=ANY($2) AND status IN ('queued','running','failed') ORDER BY created_at DESC LIMIT 20`, [p.id, PIPELINE], c)).filter((j) => !j.cover || !p.cover_id || j.cover === p.cover_id) // work on another version does not hold the song up
    .filter((j) => (j.type === 'separate' ? j.status === 'failed' && (cover ? cover.status === 'fitting' || (reproduce && cover.status === 'failed') : reproduce) : j.type !== 'arrange' || !reproduce)); // nor does work for the other way of making it, or taking the singer out while somebody is at ACE Music
  const live = jobs.find((j) => j.status !== 'failed'), failed = jobs.find((j) => j.status === 'failed');
  return {
    paused: p.paused, cancelled: p.cancelled, auto: p.auto, api: !!(await aceAccount(p.user_id, c)), song: { confirmed: !!s.confirmed_at, candidates: s.candidates.length, searched: !!s.external.searched },
    source: !!p.source_asset_id, sourceUrl: !!set.sourceUrl, rights: !!p.rights, analyzed: !!an, detailWanted: !!set.detailed && !an?.detailed, prompt: !!p.prompt_id,
    cover: cover ? { status: cover.status, approved: !!cover.approved_at, qc: cover.qc?.verdict ?? null, error: cover.error } : null, making: !!p.making_until && +p.making_until > Date.now(), problem: cover?.status === 'failed' && cover.origin === 'reproduced' ? cover.error : (reproduce ? null : p.maker_note) ?? (cover?.status === 'failed' ? `The last cover could not be used: ${cover.error}` : null), wantsVideo: set.wantsVideo !== false,
    lyrics: !!ly, lyricsReviewed: !!ly?.reviewed, words: { why: heard?.status === 'failed' ? heard.error : null }, heard: ly?.source === 'heard', synced: !!sync, syncCurrent: sync?.lyrics_version === ly?.version, render: !rn ? 'none' : rn.status === 'done' ? 'done' : rn.status === 'failed' ? 'failed' : rn.status === 'superseded' ? 'none' : 'active',
    liveJob: live?.type ?? null, failedJob: failed ? { type: failed.type, error: failed.error } : null, coverRow: cover, researched: !!s.external.researched,
    reproduce, parts: await isSplit(p.source_asset_id, c), takeOut: await takeOut(p, cover, c), comparing: !!(await one(`SELECT 1 FROM covers WHERE project_id=$1 AND status='fitting' AND id IS DISTINCT FROM $2 LIMIT 1`, [p.id, p.cover_id], c)),
  };
}

/** One change to a project at a time, across all processes. Held until the transaction ends. */
export const lock = (projectId: string, c: Tx) => c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`project:${projectId}`]);

/** Looks at where a project is and starts the next piece of work. Safe to call any number of times. */
export async function advance(projectId: string, opts: { clear?: boolean } = {}): Promise<void> {
  await tx(async (c) => {
    await lock(projectId, c);
    const p = await one('SELECT * FROM projects WHERE id=$1', [projectId], c); if (!p) return;
    if (opts.clear) await c.query(`UPDATE jobs SET status='dismissed' WHERE project_id=$1 AND status='failed' AND type=ANY($2)`, [projectId, PIPELINE]);
    for (let i = 0; i < 3; i++) {
      const s = await snapshot(p, c), step = nextStep(s);
      if (s.song.confirmed && !s.researched && !p.cancelled) { await c.query(`UPDATE songs SET external=external||'{"researched":true}' WHERE id=$1`, [p.song_id]); await enqueue({ type: 'research', userId: p.user_id, projectId }, c); } // once for each song
      if (step.approve) { await approveCover(p.cover_id, 'automatic checks', c); continue; }
      if (step.enqueue) {
        let payload: object = {};
        if (step.enqueue === 'cover') { const cv = p.cover_id && s.cover?.status === 'queued' ? s.coverRow! : await newCover(p, p.prompt_id, c); p.cover_id = cv.id; payload = { coverId: cv.id }; }
        if (step.enqueue === 'render') payload = { renderId: (await newRender(p, 'full', c)).id }; if (step.enqueue === 'words') payload = { of: singerOf(p, s.coverRow) }; if (step.enqueue === 'separate' && s.takeOut) payload = { for: p.cover_id };
        if (step.enqueue === 'split') await enqueueSplit(p, p.cover_id, false, c); else if (step.enqueue === 'fit') await enqueueFit(p, p.cover_id, false, c); else await enqueue({ type: step.enqueue, userId: p.user_id, projectId, payload }, c);
      }
      const changed = p.status !== step.status;
      await c.query('UPDATE projects SET status=$2, status_note=$3, updated_at=CASE WHEN $4 THEN now() ELSE updated_at END WHERE id=$1', [projectId, step.status, step.note ?? null, changed]);
      if (changed) await onChange(p, step.status, step.note, s.problem, c);
      await emit(p.user_id, 'project', projectId, c);
      return;
    }
  });
}
const SAY: Partial<Record<Status, string>> = { awaiting_confirmation: 'Choose the right recording', awaiting_source: 'Recording needed', awaiting_arrangement: 'Arrangement ready to review', awaiting_cover: 'Ready for Claude', awaiting_instrumental: 'Ready for ACE Music', awaiting_review: 'Instrumental ready: please listen', awaiting_lyrics: 'Lyrics needed', ready_to_render: 'Lyrics synchronized: ready to render', completed: 'Finished', failed: 'Something went wrong' };
async function onChange(p: Row, st: Status, note: string | undefined, problem: string | null, c: Tx) {
  if (st === 'awaiting_cover' && !problem && (await one('SELECT 1 FROM claude_work WHERE user_id=$1 AND agreed_at IS NOT NULL AND problem IS NULL', [p.user_id], c))) return; // Claude goes on by itself
  const ready = st === 'awaiting_cover' && !problem ? (await one(`SELECT count(*)::int n FROM projects WHERE user_id=$1 AND status='awaiting_cover' AND NOT archived`, [p.user_id], c))!.n : 0;
  if (ready > 1) { // one line for all of them, not one for each
    await c.query(`DELETE FROM notifications WHERE user_id=$1 AND kind='awaiting_cover' AND read_at IS NULL`, [p.user_id]); await notify(p.user_id, st, `${ready} songs are ready for Claude`, 'Ask Claude to make the covers that are waiting.', null, c);
  } else if (SAY[st] && (st === 'completed' || NEEDS_YOU.includes(st))) await notify(p.user_id, st, `${st === 'awaiting_instrumental' && problem ? 'The new music could not be used' : SAY[st]} · ${p.name}`, note, p.id, c);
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
/** A Claude chat takes a song before it spends credits on it. With `again` it goes on although the song was taken or made before; with `more` only although it was made. */
export async function startCover(projectId: string, { again = false, more = false } = {}): Promise<{ started: boolean; why?: 'taken' | 'made'; minutes?: number }> {
  const r = await tx(async (c) => {
    await lock(projectId, c); const now = (await one(`SELECT making_until>now() AS taken, round(extract(epoch FROM now()-making_since)/60)::int AS minutes FROM projects WHERE id=$1`, [projectId], c))!;
    if (!again && now.taken) return { started: false, why: 'taken' as const, minutes: now.minutes };
    if (!again && !more && (await one(`SELECT 1 FROM covers WHERE project_id=$1 AND status<>'failed' LIMIT 1`, [projectId], c))) return { started: false, why: 'made' as const };
    await c.query(`UPDATE projects SET making_since=CASE WHEN making_until>now() THEN making_since ELSE now() END, making_until=now()+interval '${HOLD}', maker_note=NULL WHERE id=$1`, [projectId]); return { started: true };
  });
  if (r.started) await advance(projectId); return r;
}
/** The chat gave up, or the user says it has stopped. The song is free for the next one. */
export async function releaseCover(projectId: string, problem?: string) {
  await q('UPDATE projects SET making_since=NULL, making_until=NULL, maker_note=$2 WHERE id=$1', [projectId, problem ?? null]); await advance(projectId);
}
/** Chats can be closed half-way. Their songs become free again when the time is up. */
export async function releaseForgotten(): Promise<string[]> {
  const gone = (await q(`UPDATE projects SET making_since=NULL, making_until=NULL, maker_note='Claude started this cover but did not deliver it.' WHERE making_until<now() RETURNING id`)).map((x) => x.id); for (const id of gone) await advance(id); return gone;
}
/** What another program made of a version: the music, and the singer if that file came too. `late` is how many seconds a file lies behind the song. */
export interface Stems { music: { asset: string; late: number }; voice?: { asset: string; late: number } }
/** A cover as it is handed in. `lyricsUrl` is an MP3 that carries its words. */
export interface Delivery { url?: string; assetId?: string; lyricsUrl?: string; stems?: Stems }
/** Takes covers made outside the studio. Each becomes a version; an approved one stays in use until the user picks another. */
export async function importCovers(p: Row, items: Delivery[]): Promise<{ versions: number[] }> {
  if (!p.source_asset_id || !p.rights) throw new UserError('Add a recording and confirm your rights first.'); if (!p.prompt_id) throw isReproduced(p) ? notArranged() : new UserError('This song is still being analyzed. Try again in a minute.');
  const bare = (u: string) => u.split('?')[0], versions = await tx(async (c) => {
    await lock(p.id, c); const now = (await one('SELECT * FROM projects WHERE id=$1', [p.id], c))!, current = now.cover_id ? await one('SELECT * FROM covers WHERE id=$1', [now.cover_id], c) : undefined;
    const had = await q(`SELECT version_no, import FROM covers WHERE project_id=$1 AND origin='import' AND status<>'failed'`, [p.id], c), out: number[] = []; let first: string | null = null;
    for (const i of items) {
      const same = i.url && had.find((h) => h.import.url && bare(h.import.url) === bare(i.url!)); if (same) { out.push(same.version_no); continue; } // the same delivery sent twice
      const cv = await newCover({ ...now }, now.prompt_id, c), fetch = !!(i.url || i.assetId); await update('covers', cv.id, { origin: 'import', import: i, ...(fetch ? {} : { status: 'splitting' }) }, c); // the two parts alone are put together at once
      if (fetch) await enqueue({ type: 'cover', userId: p.user_id, projectId: p.id, payload: { coverId: cv.id, inflight: true }, dedupe: `cover:${cv.id}` }, c); else await enqueueSplit(p, cv.id, !!first, c); first ??= cv.id; out.push(cv.version_no); had.push({ version_no: cv.version_no, import: i });
    }
    await c.query('UPDATE projects SET cover_id=$2, making_since=NULL, making_until=NULL, maker_note=NULL WHERE id=$1', [p.id, current && (current.approved_at || !first) ? current.id : first ?? now.cover_id]); return out;
  });
  await advance(p.id, { clear: true }); return { versions };
}
/** Puts the music of another program into a version that is there already. Until it is ready, and if it cannot be used, the version keeps what it has. */
export async function exchangeMusic(p: Row, version: number, stems: Stems): Promise<void> {
  await tx(async (c) => {
    await lock(p.id, c); const cv = (await one('SELECT * FROM covers WHERE project_id=$1 AND version_no=$2', [p.id, version], c))!;
    if (await one(`SELECT 1 FROM jobs WHERE project_id=$1 AND type IN ('render','preview') AND status IN ('queued','running')`, [p.id], c)) throw new UserError('A video is being made with the music of this song. Add the files when it is finished.', 409, 'busy');
    await c.query(`UPDATE jobs SET status='dismissed', finished_at=now() WHERE type='split' AND payload->>'coverId'=$1 AND status IN ('queued','running')`, [cv.id]); await dropStems(cv, c);
    await update('covers', cv.id, { status: 'splitting', error: null, import: { ...cv.import, stems } }, c); await enqueueSplit(p, cv.id, cv.id !== (await one('SELECT cover_id FROM projects WHERE id=$1', [p.id], c))!.cover_id, c);
  });
  await advance(p.id, { clear: true });
}
const dropStems = async (cv: Row, c: Tx) => { const s = cv.import?.stems as Stems | undefined; if (s) await discard(await q(`DELETE FROM assets WHERE kind='import' AND id=ANY($1) RETURNING storage_key, user_id`, [[s.music.asset, s.voice?.asset].filter(Boolean)], c), c); };
/** The words that came with a version, for a song that has none a person has checked. */
export const fillWords = (cv: Row, c?: Tx) => q(`INSERT INTO lyrics (project_id,body,source,reviewed) SELECT $1::uuid,$2::text,'sung',false WHERE $2<>''
  ON CONFLICT (project_id) DO UPDATE SET body=$2, source='sung', rights_note=NULL, version=lyrics.version+1, updated_at=now() WHERE NOT lyrics.reviewed AND lyrics.body<>$2 AND EXISTS (SELECT 1 FROM projects WHERE id=$1 AND cover_id=$3)`, [cv.project_id, cv.words ?? '', cv.id], c);
/** Writes the words down now, or tries that again. */
export async function writeWords(p: Row) {
  if (!p.source_asset_id || !p.rights) throw new UserError('Add a recording and confirm your rights first.');
  await tx(async (c) => {
    await lock(p.id, c); if (await one('SELECT 1 FROM lyrics WHERE project_id=$1', [p.id], c)) throw new UserError('This song has words already.', 409, 'known');
    await enqueue({ type: 'words', userId: p.user_id, projectId: p.id, payload: { of: singerOf(p, await one('SELECT origin, voice_asset_id FROM covers WHERE id=$1', [p.cover_id], c)) } }, c);
  }); await advance(p.id);
}
/** Somebody has given the words, so the studio need not write them down any more. If it is still taking the singer out of the recording, it goes on with that: the words are timed on them. */
export const wordsGiven = (projectId: string) => q(`UPDATE jobs j SET status='dismissed', finished_at=now() FROM projects p WHERE p.id=$1 AND j.project_id=p.id AND j.type='words'
  AND (j.status='queued' OR j.status='running' AND (j.payload->>'of' IS DISTINCT FROM p.source_asset_id::text OR EXISTS (SELECT 1 FROM parts x WHERE x.source_asset_id=p.source_asset_id AND x.music_asset_id IS NOT NULL AND x.voice_asset_id IS NOT NULL)))`, [projectId]);
/** Times the words once more. What failed before is tried again, so that they are timed on a singer if there is one. */
export async function timeAgain(p: Row) {
  await tx(async (c) => {
    await lock(p.id, c); await c.query(`UPDATE jobs SET status='dismissed' WHERE project_id=$1 AND status='failed' AND type=ANY($2)`, [p.id, NEEDED]); const s = await snapshot(p, c);
    if (s.takeOut && s.wantsVideo) await c.query('UPDATE syncs SET lyrics_version=0 WHERE cover_id=$1', [p.cover_id]); else await enqueue({ type: 'sync', userId: p.user_id, projectId: p.id }, c);
  }); await advance(p.id);
}
/** A version that failed goes on from where it stopped: what was fetched is not fetched again. */
export const restartCover = (cv: Row) => update('covers', cv.id, { status: cv.origin === 'reproduced' ? 'fitting' : cv.sung_asset_id || (cv.import?.stems && !cv.import.assetId && !cv.import.url) ? 'splitting' : 'queued', error: null });
export async function approveCover(coverId: string, by: string, c?: Tx) {
  await q('UPDATE covers SET approved_at=now(), approved_by=$2 WHERE id=$1 AND approved_at IS NULL', [coverId, by], c);
}
export async function designFor(projectId: string, userId: string, c?: Tx): Promise<{ doc: Design; version: number }> {
  const d = await one('SELECT doc, version FROM designs WHERE project_id=$1', [projectId], c);
  if (d) return { doc: fullDesign(d.doc), version: d.version };
  const prefs = (await one('SELECT prefs FROM users WHERE id=$1', [userId], c))?.prefs;
  return { doc: prefs?.design ? fullDesign(prefs.design) : defaultDesign, version: 0 };
}
export async function newRender(p: Row, kind: 'full' | 'preview', c?: Tx) {
  const { doc } = await designFor(p.id, p.user_id, c), cv = await one('SELECT mixed_asset_id FROM covers WHERE id=$1', [p.cover_id], c), set: ProjectSettings = p.settings;
  return insert('renders', { project_id: p.id, cover_id: p.cover_id, kind, spec: cv?.mixed_asset_id ? { ...doc, sound: set.videoSound ?? 'singer' } : doc }, c);
}
/** Starts a video if the song is ready for one. Otherwise it says what is missing. */
export async function startVideo(p: Row, kind: 'full' | 'preview'): Promise<string> {
  const y = p.cover_id && (await one('SELECT s.lines, c.duration_sec, c.approved_at, c.status FROM syncs s JOIN covers c ON c.id=s.cover_id WHERE c.id=$1', [p.cover_id])), type = kind === 'full' ? 'render' : 'preview';
  if (!y?.approved_at) throw new UserError('Approve an instrumental and synchronize the lyrics first.'); if (y.status !== 'ready') throw new UserError('The music of this version is just being exchanged. Try again when it is ready.'); const bad = timingProblems(y.lines, y.duration_sec); if (kind === 'full' && bad.length) throw new UserError(`Fix the timing first: ${bad.join('; ')}.`);
  const id = await tx(async (c) => {
    await lock(p.id, c); if (await one(`SELECT 1 FROM jobs WHERE project_id=$1 AND type=$2 AND status IN ('queued','running')`, [p.id, type], c)) throw new UserError('A render is already running.', 409, 'busy');
    const rn = await newRender(p, kind, c); await enqueue({ type, userId: p.user_id, projectId: p.id, payload: { renderId: rn.id } }, c); return rn.id as string;
  }); await advance(p.id, { clear: true }); return id;
}
/** The same for many songs: one that is not ready is left out. */
export const tryVideo = (p: Row) => startVideo(p, 'full').then(() => true, (e) => { if (e instanceof UserError) return false; throw e; });
/** A version cannot be used. The song goes on with another one, if there is one. Of music that was made again from its recording, that is the one that comes closest to it. */
export async function goOnWithAnother(projectId: string, coverId: string, c?: Tx) {
  const p = await one('SELECT settings, source_asset_id FROM projects WHERE id=$1 AND cover_id=$2', [projectId, coverId], c); if (!p) return;
  const left = await q(`SELECT id, status, qc, source_asset_id FROM covers WHERE project_id=$1 AND status<>'failed' ORDER BY status='ready' DESC, version_no`, [projectId], c);
  const next = (isReproduced(p) && closest(left.filter((v) => v.status === 'ready' && v.qc?.fit && v.source_asset_id === p.source_asset_id) as (Row & { qc: Qc })[])) || left[0];
  if (next) await q('UPDATE projects SET cover_id=$3 WHERE id=$1 AND cover_id=$2', [projectId, coverId, next.id], c);
}
/** Called when a pipeline job has failed for good. */
export async function onJobFailed(job: Row, error: string) {
  if (job.payload.coverId) {
    const kept = job.type === 'split' && (await tx(async (c) => { // other music for a finished version: that one goes on with what it had
      await lock(job.project_id, c); const cv = await one(`SELECT * FROM covers WHERE id=$1 AND status='splitting' AND mp3_asset_id IS NOT NULL`, [job.payload.coverId], c); if (!cv) return null;
      const { stems: _s, ...rest } = cv.import ?? {}; await dropStems(cv, c); await update('covers', cv.id, { status: 'ready', import: rest }, c); await notify(job.user_id, 'task_failed', `The files for version ${cv.version_no} could not be used`, error, job.project_id, c); return cv;
    }));
    const cv = !kept && (await one(`UPDATE covers SET status='failed', error=$2 WHERE id=$1 AND status<>'ready' RETURNING origin`, [job.payload.coverId, error]));
    if (kept || (cv && (cv.origin === 'import' || job.type === 'split' || job.type === 'fit'))) { // the version carries the error
      await q(`UPDATE jobs SET status='dismissed' WHERE id=$1 AND status='failed'`, [job.id]);
      await goOnWithAnother(job.project_id, job.payload.coverId);
    }
  }
  if (job.payload.renderId) await q(`UPDATE renders SET status='failed', error=$2 WHERE id=$1`, [job.payload.renderId, error]);
  if (job.payload.publicationId) await q(`UPDATE publications SET status='failed', error=$2 WHERE id=$1 AND remote_id IS NULL`, [job.payload.publicationId, error]);
  if (job.project_id && !NEEDED.includes(job.type) && job.type !== 'research') await notify(job.user_id, 'task_failed', `${{ cloud: 'Cloud copy', publish: 'Publishing', preview: 'Preview', describe: 'Lyrics transcription', vocal_check: 'Vocal check' }[job.type as string] ?? 'Task'} failed`, error, job.project_id);
}
/** Failed work starts again from the stage that failed. Anything already finished is kept. */
export async function retry(p: Row) {
  const cv = p.cover_id ? await one('SELECT * FROM covers WHERE id=$1', [p.cover_id]) : undefined;
  if (cv?.status === 'failed' && (cv.origin !== 'reproduced' || cv.import.assetId)) { // a file that could not be used is not there any more
    const t = await one(`SELECT status FROM ace_tasks WHERE purpose='cover' AND ref_id=$1 ORDER BY created_at DESC LIMIT 1`, [cv.id]);
    if (t?.status === 'failed') await tx((c) => newCover(p, cv.prompt_id, c)); else await restartCover(cv);
  }
  await q(`UPDATE renders SET status='superseded' WHERE project_id=$1 AND status='failed'`, [p.id]);
  const last = await one(`SELECT type FROM jobs WHERE project_id=$1 AND status='failed' AND type=ANY($2) ORDER BY created_at DESC LIMIT 1`, [p.id, PIPELINE]);
  if (last?.type === 'render' && (await tryVideo(p))) return; // the video was asked for, so it starts again even in a song that stops for approval
  await advance(p.id, { clear: true });
}
