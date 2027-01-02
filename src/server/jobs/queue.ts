import { one, q, tx, type Row, type Tx, pool } from '../db.ts';
import { emit } from '../util.ts';

/** io = mostly waiting on other services; cpu = analysis and rendering; voice = taking out a singer, which takes minutes and must not hold up the rest. Nobody waits for `research` and `clean`, so the pages do not show them. */
export const LANES: Record<string, 'io' | 'cpu' | 'voice'> = { identify: 'io', research: 'io', fetch_source: 'io', analyze: 'cpu', arrange: 'io', cover: 'io', split: 'voice', separate: 'voice', fit: 'voice', words: 'voice', sync: 'cpu', render: 'cpu', preview: 'cpu', detail: 'io', describe: 'io', vocal_check: 'io', cloud: 'io', publish: 'io', clean: 'io' };
/** Jobs on the main production line. The others run beside it and never hold it up. */
export const PIPELINE = ['identify', 'fetch_source', 'analyze', 'detail', 'arrange', 'separate', 'fit', 'cover', 'split', 'sync', 'render'];
/** Everything that brings a song further: the line, and its words, which are written down beside it. */
export const NEEDED = [...PIPELINE, 'words'];
const ATTEMPTS: Record<string, number> = { identify: 5, research: 5, split: 2, separate: 2, fit: 2, words: 2, render: 3, cloud: 6, publish: 3, clean: 11 };
export const LEASE = 60;

/** Returns null when the same work is already queued or running. */
export async function enqueue(j: { type: string; userId: string; projectId?: string | null; payload?: object; dedupe?: string }, t: Tx = pool): Promise<Row | null> {
  return (await one(
    `INSERT INTO jobs (type,lane,user_id,project_id,payload,dedupe_key,max_attempts) VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (dedupe_key) WHERE status IN ('queued','running') DO NOTHING RETURNING *`,
    [j.type, LANES[j.type], j.userId, j.projectId ?? null, JSON.stringify(j.payload ?? {}), j.dedupe ?? `${j.type}:${j.projectId}`, ATTEMPTS[j.type] ?? 4], t)) ?? null;
}
/** Work on the sound of one version. `spare`: another version is in use, so this one waits until every song has its first, and until the other one has been fetched. */
const onVersion = (type: 'split' | 'fit') => (p: Row, coverId: string, spare: boolean, t?: Tx) => enqueue({ type, userId: p.user_id, projectId: p.id, payload: { coverId, inflight: true, ...(spare ? { spare } : {}) }, dedupe: `${type}:${coverId}` }, t);
/** The singer of a version is taken out. */
export const enqueueSplit = onVersion('split');
/** Music that was made again is laid under the original singer. */
export const enqueueFit = onVersion('fit');
/** What somebody waits for comes first. Then come words, the singer on whom given words are timed, and spare versions, and last of all a singer who is taken out while nothing waits for that. */
export async function claim(lane: string, worker: string): Promise<Row | null> {
  return (await one(
    `UPDATE jobs SET status='running', attempts=attempts+1, locked_by=$2, locked_until=now()+interval '${LEASE} seconds', started_at=coalesce(started_at,now())
     WHERE id=(SELECT j.id FROM jobs j LEFT JOIN projects p ON p.id=j.project_id
       WHERE j.lane=$1 AND j.status='queued' AND j.run_at<=now() AND (p.id IS NULL OR NOT p.paused OR j.payload ? 'inflight' OR NOT j.type = ANY($3))
       AND NOT (j.payload ? 'spare' AND EXISTS (SELECT 1 FROM jobs f WHERE f.project_id=j.project_id AND f.type='cover' AND f.status IN ('queued','running') AND f.run_at<=now()))
       ORDER BY coalesce(p.priority,0) DESC, j.type='separate' AND NOT j.payload ? 'for' AND NOT EXISTS (SELECT 1 FROM covers v WHERE v.project_id=j.project_id AND v.status='fitting'), j.type='words' OR j.payload ?| array['spare','for'], coalesce(p.position,0), j.run_at LIMIT 1 FOR UPDATE OF j SKIP LOCKED) RETURNING *`, [lane, worker, NEEDED])) ?? null;
}
/** False means the lease was lost or the job was cancelled: stop working on it. */
export async function heartbeat(id: string, worker: string) {
  return !!(await one(`UPDATE jobs SET locked_until=now()+interval '${LEASE} seconds' WHERE id=$1 AND locked_by=$2 AND status='running' RETURNING id`, [id, worker]));
}
/** Jobs whose worker died go back in the queue. */
export async function recover() {
  return q(`UPDATE jobs SET status=CASE WHEN attempts>=max_attempts+2 THEN 'failed' ELSE 'queued' END, locked_by=NULL, error=CASE WHEN attempts>=max_attempts+2 THEN 'The worker stopped several times while doing this' END WHERE status='running' AND locked_until<now() RETURNING *`);
}
export async function progress(job: Row, p: number | null, message?: string) {
  await q('UPDATE jobs SET progress=coalesce($2,progress), message=coalesce($3,message) WHERE id=$1', [job.id, p, message ?? null]);
  await emit(job.user_id, 'project', job.project_id);
}
/** Has the worker take files out of the storage. The order is saved together with what made them superfluous, so that none is forgotten. */
export async function discard(assets: Row[], t: Tx) { if (assets.length) await enqueue({ type: 'clean', userId: assets[0].user_id, payload: { keys: assets.map((a) => a.storage_key) }, dedupe: `clean:${assets[0].storage_key}` }, t); }
/** Deletes entries of `assets`, with their files. */
export const dropAssets = (where: string, args: unknown[]) => tx(async (t) => discard(await q(`DELETE FROM assets WHERE ${where} RETURNING storage_key, user_id`, args, t), t));
export const inTx = tx;
