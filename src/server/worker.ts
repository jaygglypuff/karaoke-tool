import { hostname } from 'node:os';
import { randomUUID } from 'node:crypto';
import { readdir, stat, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { assertEnv, env } from './env.ts';
import { migrate, one, pool, q, type Row } from './db.ts';
import { FatalError, Later, UserError } from './util.ts';
import { claim, heartbeat, PIPELINE, progress, recover } from './jobs/queue.ts';
import { handlers, renewArrangements } from './jobs/handlers.ts';
import { advance, onJobFailed, releaseForgotten } from './jobs/pipeline.ts';
import { endQuiet, songLost, startDue } from './jobs/auto.ts';

const me = `${hostname()}-${process.pid}-${randomUUID().slice(0, 6)}`;
const pace = env.test ? 0.05 : 1; // tests wait less between polls
let stopping = false;
const active = new Set<AbortController>();
const log = (o: object) => console.log(JSON.stringify({ at: new Date().toISOString(), worker: me, ...o }));

export async function runJob(job: Row) {
  const ac = new AbortController(); active.add(ac);
  const beat = setInterval(() => { void heartbeat(job.id, me).then((ok) => { if (!ok) ac.abort(); }, () => {}); }, 15_000);
  const t0 = Date.now(); let outcome = 'done';
  try {
    if (!job.message) await progress(job, 0);
    await handlers[job.type]({ job, signal: ac.signal, say: (p, m) => progress(job, p, m) });
    await q(`UPDATE jobs SET status='done', progress=1, finished_at=now(), error=NULL WHERE id=$1 AND locked_by=$2 AND status='running'`, [job.id, me]);
  } catch (e: any) {
    if (e instanceof Later) {
      outcome = 'later';
      await q(`UPDATE jobs SET status='queued', locked_by=NULL, attempts=GREATEST(0,attempts-1), run_at=now()+($2||' seconds')::interval, message=$3 WHERE id=$1 AND locked_by=$4 AND status='running'`, [job.id, String(e.seconds * pace), e.message, me]);
    } else if (stopping || ac.signal.aborted) {
      outcome = 'interrupted';
      await q(`UPDATE jobs SET status='queued', locked_by=NULL, attempts=GREATEST(0,attempts-1) WHERE id=$1 AND locked_by=$2 AND status='running'`, [job.id, me]);
    } else {
      const fatal = e instanceof FatalError || (e instanceof UserError && e.status < 500) || job.attempts >= job.max_attempts, msg = String(e.message ?? e).slice(0, 600); outcome = fatal ? 'failed' : 'retry';
      log({ level: fatal ? 'error' : 'warn', job: job.id, type: job.type, project: job.project_id, attempt: job.attempts, error: msg, stack: fatal && !(e instanceof FatalError) ? e.stack : undefined });
      const own = await one(`UPDATE jobs SET status=$2, locked_by=NULL, error=$3, run_at=now()+($4||' seconds')::interval, finished_at=CASE WHEN $2='failed' THEN now() END, message=CASE WHEN $2='failed' THEN NULL ELSE 'Trying again after an error' END WHERE id=$1 AND locked_by=$5 AND status='running' RETURNING id`, [job.id, fatal ? 'failed' : 'queued', msg, String(5 * 3 ** (job.attempts - 1) * pace), me]);
      if (own && fatal) await onJobFailed(job, msg);
    }
  } finally { clearInterval(beat); active.delete(ac); }
  if (outcome !== 'later') log({ job: job.id, type: job.type, project: job.project_id, outcome, ms: Date.now() - t0 });
  if (job.project_id) { if (outcome === 'later') await progress(job, null); else await advance(job.project_id).catch((e) => log({ level: 'error', project: job.project_id, error: `advance: ${e.message}` })); }
}

async function lane(name: string, size: number) {
  const running = new Set<Promise<void>>();
  while (!stopping) {
    let job: Row | null = null;
    if (running.size < size) job = await claim(name, me).catch((e) => { log({ level: 'error', error: `claim: ${e.message}` }); return null; });
    if (job) { const p: Promise<void> = runJob(job).catch((e) => log({ level: 'error', error: e.message })).finally(() => running.delete(p)); running.add(p); continue; }
    await Promise.race([new Promise((r) => setTimeout(r, env.test ? 50 : 500)), ...(running.size >= size ? running : [])]);
  }
  await Promise.allSettled(running);
}
async function housekeeping() {
  while (!stopping) {
    try {
      for (const j of await recover()) { log({ level: 'warn', job: j.id, outcome: 'recovered after lost worker' }); if (j.status === 'failed') await onJobFailed(j, j.error); if (j.project_id) await advance(j.project_id); }
      for (const id of await releaseForgotten()) { log({ level: 'warn', project: id, outcome: 'cover started in a chat but never delivered' }); await songLost(id); }
      // A project that should be moving but has no job (a crash between two commits) is picked up again.
      for (const p of await q(`SELECT p.id FROM projects p WHERE NOT p.paused AND NOT p.cancelled AND p.making_until IS NULL AND p.status IN ('waiting','researching','analyzing','generating','synchronizing','rendering') AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.project_id=p.id AND j.status IN ('queued','running') AND j.type=ANY($1)) LIMIT 50`, [PIPELINE])) await advance(p.id);
      await q(`DELETE FROM sessions WHERE expires_at<now()`); await q(`DELETE FROM oauth_states WHERE expires_at<now()`); await q(`DELETE FROM app_tokens WHERE expires_at<now()`); await q(`DELETE FROM app_grants g WHERE created_at<now()-interval '1 day' AND NOT EXISTS (SELECT 1 FROM app_tokens t WHERE t.grant_id=g.id)`); await q(`DELETE FROM jobs WHERE status IN ('done','dismissed') AND finished_at<now()-interval '30 days'`);
      await q(`INSERT INTO workers (id) VALUES ($1) ON CONFLICT (id) DO UPDATE SET seen_at=now()`, [me]); await q(`DELETE FROM workers WHERE seen_at<now()-interval '1 hour'`);
      const work = join(env.dataDir, 'work'); for (const d of await readdir(work).catch(() => [])) if (Date.now() - (await stat(join(work, d))).mtimeMs > 3 * 86400_000) await rm(join(work, d), { recursive: true, force: true });
    } catch (e: any) { log({ level: 'error', error: `housekeeping: ${e.message}` }); }
    for (let i = 0; i < 20 && !stopping; i++) await new Promise((r) => setTimeout(r, env.test ? 100 : 1000));
  }
}
/** Calls Claude when there is work for it. A loop of its own, so that a song does not wait for the clean-up. */
async function callClaude() {
  while (!stopping) { try { await endQuiet(); await startDue(); } catch (e: any) { log({ level: 'error', error: `starting Claude: ${e.message}` }); } await new Promise((r) => setTimeout(r, env.test ? 250 : 5000)); }
}
function stop() { if (stopping) return; stopping = true; log({ outcome: 'stopping' }); setTimeout(() => active.forEach((a) => a.abort()), 2000).unref(); setTimeout(() => process.exit(0), 20_000).unref(); }

assertEnv();
if (process.env.RUN_MIGRATIONS !== 'false') await migrate();
process.on('SIGTERM', stop); process.on('SIGINT', stop);
const renewed = await renewArrangements().catch((e) => (log({ level: 'error', error: `old arrangements: ${e.message}` }), 0)); if (renewed) log({ outcome: 'arrangements written anew for a sung cover', count: renewed });
log({ outcome: 'started', io: env.workerIo, cpu: env.workerCpu, renderProcesses: env.renderProcesses });
await Promise.all([lane('io', env.workerIo), lane('cpu', env.workerCpu), lane('voice', 1), housekeeping(), callClaude()]);
await pool.end();
process.exit(0);
