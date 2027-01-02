/** Claude works without being asked. When there is something to do, the studio starts a task in the user's own Claude account; that chat then fetches its work here, one piece at a time. */
import { one, q, tx, type Row, type Tx } from '../db.ts';
import { audit, emit, notify, seal, unseal, usage, UserError } from '../util.ts';
import { isReproduced, notArranged, releaseCover, startCover } from './pipeline.ts';

/** What the task in Claude is told. It stays the same for good: what to do with a song is said by the studio, song by song. */
export const PROMPT = `Work through what is waiting in my Karaoke Cover Studio. Nobody reads along while you work, so do not ask me anything.

1. Load the tools of my connectors Karaoke Cover Studio and ACE Music, and web search, if they are not loaded yet.
2. Call next_task of Karaoke Cover Studio. It gives you one piece of work and says exactly how to do it. Do it. Then call next_task again, and go on like this until it says that nothing is left.
3. In the studio I have agreed to everything that next_task gives you, with the ACE Music credits it needs. Spend credits on nothing else: call create_song once for each song it gives you. Never buy anything, and never change a plan.
4. If something does not work, do not look for a way around it. Call report_problem, then next_task.

Write no lyrics in the chat, and change no files and no repository. At the end, say in one sentence what you did.`;

const SECRET = 'claude_task', ADDRESS = /https:\/\/api\.anthropic\.com\/v1\/claude_code\/routines\/trig_\w+\/fire\b/, TOKEN = /sk-ant-[\w-]{20,300}/;
/** Takes the two as Claude shows them, and also the example call that has both in it. Whatever is pasted, only Claude's own address is ever called. */
function readKey(address: string, token: string): { url: string; token: string } {
  const url = address.match(ADDRESS)?.[0], key = (token.match(TOKEN) ?? address.match(TOKEN))?.[0];
  if (!url) throw new UserError('That is not the address of a task in Claude. It looks like https://api.anthropic.com/v1/claude_code/routines/trig_…/fire'); if (!key) throw new UserError('The token is missing. It begins with sk-ant-oat.');
  if (key.startsWith('sk-ant-api')) throw new UserError('That is a key for the paid Claude API, which would cost extra. The token of your task begins with sk-ant-oat.'); return { url, token: key };
}
const keyOf = (userId: string, c?: Tx) => one(`SELECT ciphertext, hint FROM user_secrets WHERE user_id=$1 AND name='${SECRET}'`, [userId], c);
const tell = (userId: string, c?: Tx) => emit(userId, 'claude', null, c);

// ---- what the user sets ----
export async function saveTask(userId: string, address: string, token: string) {
  const key = readKey(address, token); await q(`INSERT INTO user_secrets (user_id,name,ciphertext,hint) VALUES ($1,'${SECRET}',$2,$3) ON CONFLICT (user_id,name) DO UPDATE SET ciphertext=$2, hint=$3, updated_at=now()`, [userId, seal(JSON.stringify(key)), `…${key.token.slice(-4)}`]);
  await q(`INSERT INTO claude_work (user_id,try_out) VALUES ($1,true) ON CONFLICT (user_id) DO UPDATE SET try_out=true, run_at=NULL, worked_at=NULL`, [userId]); await audit(userId, 'claude_task.saved'); await goOn(userId);
}
export async function dropTask(userId: string) { await q(`DELETE FROM user_secrets WHERE user_id=$1 AND name='${SECRET}'`, [userId]); await q('DELETE FROM claude_work WHERE user_id=$1', [userId]); await q('UPDATE projects SET ask_cover_at=NULL, ask_research_at=NULL WHERE user_id=$1', [userId]); await audit(userId, 'claude_task.removed'); await tell(userId); }
const needKey = async (userId: string) => { if (!(await keyOf(userId))) throw new UserError('Connect your task in Claude first, in Settings.', 409, 'not_configured'); };
export async function setAuto(userId: string, b: { on?: boolean; agreed?: boolean; perDay?: number }) {
  if (b.on !== undefined) {
    if (b.on) await needKey(userId); if (b.on && !b.agreed) throw new UserError('Agree to the ACE Music credits first.');
    await q('UPDATE claude_work SET agreed_at=CASE WHEN $2 THEN coalesce(agreed_at,now()) END, next_at=now() WHERE user_id=$1', [userId, b.on]); await audit(userId, b.on ? 'claude_auto.on' : 'claude_auto.off');
  }
  if (b.perDay !== undefined) await q('INSERT INTO claude_work (user_id,per_day) VALUES ($1,$2) ON CONFLICT (user_id) DO UPDATE SET per_day=$2', [userId, b.perDay]); await tell(userId);
}
/** The user has seen why it stopped. If Claude could not be reached, the next start also shows whether that works again. */
export async function goOn(userId: string) { await q(`UPDATE claude_work SET try_out=try_out OR problem_kind IN ('start','silent'), problem=NULL, problem_kind=NULL, silent=0, lost=0, note=NULL, next_at=now() WHERE user_id=$1`, [userId]); await tell(userId); }
export async function askClaude(p: Row, what: 'cover' | 'research' | 'nothing') {
  if (what === 'nothing') await q('UPDATE projects SET ask_cover_at=NULL, ask_research_at=NULL WHERE id=$1', [p.id]);
  else {
    if (what === 'cover' && isReproduced(p)) throw notArranged(); await needKey(p.user_id); if (p.making_until && +p.making_until > Date.now()) throw new UserError('Claude is working on this song already.', 409, 'busy');
    if (what === 'research') await q('UPDATE projects SET ask_research_at=now() WHERE id=$1', [p.id]);
    else { if (!p.source_asset_id || !p.rights) throw new UserError('Add a recording and confirm your rights first.'); if (!p.prompt_id) throw new UserError('This song is still being analyzed. Try again in a minute.'); if (p.paused || p.cancelled) throw new UserError('Resume this song first.'); await releaseCover(p.id); await q('UPDATE projects SET ask_cover_at=now() WHERE id=$1', [p.id]); }
    await q('UPDATE claude_work SET next_at=now(), note=NULL WHERE user_id=$1 AND problem IS NULL', [p.user_id]); await audit(p.user_id, `claude.asked_${what}`, p.id);
  }
  await emit(p.user_id, 'project', p.id); await tell(p.user_id);
}

// ---- what there is to do ----
/** When songs were taken without being asked for, in the last 24 hours. The newest comes first. */
const today = async (userId: string, c?: Tx): Promise<number[]> => (await q(`SELECT created_at FROM usage_events WHERE user_id=$1 AND kind='claude_auto' AND created_at>now()-interval '24 hours' ORDER BY created_at DESC`, [userId], c)).map((x) => +x.created_at);
const MAKEABLE = `NOT p.archived AND NOT p.paused AND NOT p.cancelled AND p.source_asset_id IS NOT NULL AND p.rights IS NOT NULL AND p.prompt_id IS NOT NULL AND p.settings->>'workflow' IS DISTINCT FROM 'reproduce' AND (p.making_until IS NULL OR p.making_until<now())`;
/** Songs that wait for their first cover, and that no chat has given up. */
const WAITING = `p.status='awaiting_cover' AND p.maker_note IS NULL AND NOT EXISTS (SELECT 1 FROM covers c WHERE c.project_id=p.id)`;
/** True for a song that Claude makes without the user doing anything more. */
export const BY_ITSELF = `(p.status='awaiting_cover' AND NOT p.archived AND EXISTS (SELECT 1 FROM claude_work w WHERE w.user_id=p.user_id AND w.problem IS NULL AND (p.ask_cover_at IS NOT NULL OR (w.agreed_at IS NOT NULL AND ${WAITING}))))`;
interface Work { id: string; what: 'cover' | 'research'; asked: boolean }
/** What Claude may do now, in this order: what the user asked for, then the songs that wait, as many as the day allows. */
async function work(userId: string, c?: Tx): Promise<Work[]> {
  const a = await one('SELECT agreed_at, per_day FROM claude_work WHERE user_id=$1', [userId], c), left = a?.agreed_at ? a.per_day - (await today(userId, c)).length : 0;
  const covers = await q(`SELECT p.id, 'cover' AS what, p.ask_cover_at IS NOT NULL AS asked FROM projects p WHERE p.user_id=$1 AND ${MAKEABLE} AND (p.ask_cover_at IS NOT NULL OR ($2 AND ${WAITING})) ORDER BY p.ask_cover_at NULLS LAST, p.priority DESC, p.position`, [userId, left > 0], c);
  const research = await q(`SELECT p.id, 'research' AS what, true AS asked FROM projects p WHERE p.user_id=$1 AND NOT p.archived AND p.ask_research_at IS NOT NULL ORDER BY p.ask_research_at`, [userId], c);
  return [...research.filter((r) => !covers.some((x) => x.id === r.id)), ...covers] as unknown as Work[]; // making a cover begins with the research
}
export async function claudeState(userId: string) {
  const a = await one('SELECT *, next_at>now() AS waits FROM claude_work WHERE user_id=$1', [userId]), k = await keyOf(userId), day = await today(userId), perDay: number = a?.per_day ?? 3;
  return {
    task: k ? { hint: k.hint } : null, on: !!a?.agreed_at, perDay, left: Math.max(0, perDay - day.length), next: day.length >= perDay ? new Date(day[perDay - 1] + 86400_000).toISOString() : null, waiting: (await one(`SELECT count(*)::int n FROM projects p WHERE p.user_id=$1 AND ${MAKEABLE} AND ${WAITING}`, [userId]))!.n,
    run: a?.run_at ? { since: a.run_at, url: a.url, seen: !!a.seen_at } : null, chat: a?.url ?? null, worked: a?.worked_at ?? null, wait: a?.waits && a.note ? { until: a.next_at, why: a.note } : null, problem: a?.problem ?? null, prompt: PROMPT,
  };
}

// ---- a chat fetches its work ----
const STOP = 'Stop here: the user sees the reason in the studio and decides when to go on. End with one short sentence.';
/** One piece of work for the chat that asks. Whoever asks is at work, so nobody else is started meanwhile. */
export const handOut = (userId: string, ace: boolean): Promise<{ id: string; what: 'cover' | 'research' } | { what: null; next: string }> => tx(async (c) => {
  await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`claude:${userId}`]); // two chats that ask at the same time get different songs, and together no more than the day allows
  const a = await one(`UPDATE claude_work SET url=CASE WHEN run_at IS NULL AND problem_kind IS DISTINCT FROM 'silent' THEN NULL ELSE url END, run_at=coalesce(run_at,now()), seen_at=now(), worked_at=now(), try_out=false, silent=0, note=NULL,
    problem=CASE WHEN problem_kind='silent' THEN NULL ELSE problem END, problem_kind=nullif(problem_kind,'silent') WHERE user_id=$1 RETURNING *`, [userId], c);
  const end = async (next: string) => { await q('UPDATE claude_work SET run_at=NULL WHERE user_id=$1', [userId], c); await tell(userId, c); return { what: null, next }; }; await tell(userId, c);
  if (a?.problem_kind === 'work') return end(`${a.problem} ${STOP}`);
  for (const w of await work(userId, c)) {
    if (w.what === 'research') { await q('UPDATE projects SET ask_research_at=NULL WHERE id=$1', [w.id], c); await emit(userId, 'project', w.id, c); return { id: w.id, what: w.what }; }
    if (!ace) { const why = 'The task in Claude does not have the ACE Music connector. Open the task in Claude, add ACE Music to its connectors, then go on here.'; await halt(userId, why, 'work', c); return { what: null, next: `${why} ${STOP}` }; }
    if (!(await startCover(w.id, { more: true })).started) continue; // it is taken before anything else, in its own step, so that a crash cannot hand it out twice
    await q('UPDATE projects SET ask_cover_at=NULL, ask_research_at=NULL WHERE id=$1', [w.id], c); await usage(userId, w.asked ? 'claude_asked' : 'claude_auto', 1, 0, w.id, c); await emit(userId, 'project', w.id, c); return { id: w.id, what: w.what };
  }
  const n = (await one(`SELECT count(*)::int n FROM projects p WHERE p.user_id=$1 AND ${MAKEABLE} AND ${WAITING}`, [userId], c))!.n, songs = n === 1 ? '1 song is' : `${n} songs are`; await q('UPDATE claude_work SET lost=0 WHERE user_id=$1', [userId], c);
  return end(!n ? 'Nothing is left to do. End with one short sentence about what you did.' : a?.agreed_at ? `That was all for today: the user allows ${a.per_day} ${a.per_day === 1 ? 'song' : 'songs'} a day, and ${songs} still waiting. They follow by themselves. End with one short sentence about what you did.`
    : `${songs} waiting for a cover, but the user has not agreed to have them made without being asked. If the user is here in this chat, call list_songs, say how many songs and credits that would be, and wait for a yes. Otherwise end with one short sentence.`);
});
/** Nothing more is started until the user says go on. */
async function halt(userId: string, problem: string, kind: 'start' | 'silent' | 'work', c?: Tx) { await q('UPDATE claude_work SET problem=$2, problem_kind=$3, run_at=NULL, note=NULL WHERE user_id=$1', [userId, problem, kind], c); await notify(userId, 'claude_stopped', 'Claude has stopped working on your songs', problem, null, c); await tell(userId, c); }
/** The chat cannot go on, and no other song could be made either. This one stays first in line. Returns whether there is anything to stop: without a task in Claude there is not. */
export async function stopWork(p: Row, problem: string): Promise<boolean> { if (!(await keyOf(p.user_id))) return false; await q('UPDATE projects SET ask_cover_at=now() WHERE id=$1', [p.id]); await releaseCover(p.id); await halt(p.user_id, problem, 'work'); return true; }
/** A sign of life from the chat at work. The first one is always next_task: the user may be talking to Claude in another chat meanwhile. */
export const stillThere = (userId: string) => q('UPDATE claude_work SET seen_at=now() WHERE user_id=$1 AND run_at IS NOT NULL AND seen_at IS NOT NULL', [userId]);
/** A song was delivered, or given up for a reason of its own: Claude is working as it should. */
export const workGoesWell = (userId: string) => q('UPDATE claude_work SET lost=0 WHERE user_id=$1', [userId]);
/** The user says that the chat is gone, so another one may start at once. Returns whether songs are made without asking: then the one it was making has to wait for a click. */
export async function chatIsGone(userId: string): Promise<boolean> { const a = await one('UPDATE claude_work SET run_at=CASE WHEN seen_at IS NULL THEN run_at END WHERE user_id=$1 RETURNING agreed_at', [userId]); await tell(userId); return !!a?.agreed_at; }
/** A chat took a song and did not deliver it. That can happen once; twice in a row, it is not because of the song. */
export async function songLost(projectId: string) {
  const a = await one('UPDATE claude_work w SET lost=w.lost+1, run_at=NULL FROM projects p WHERE p.id=$1 AND w.user_id=p.user_id AND w.run_at IS NOT NULL RETURNING w.user_id, w.lost', [projectId]); if (a && a.lost > 1) await halt(a.user_id, 'Claude took two songs in a row and did not deliver them. Its last chat shows how far it came.', 'work'); else if (a) await tell(a.user_id);
}

// ---- the worker starts chats, and looks after them ----
const WHY: Record<number, string> = { 400: 'The task in Claude is switched off. Switch it on again there, then go on here.', 401: 'Claude did not accept the token. Make a new token for your task in Claude, and save it in Settings.', 403: 'Claude does not allow this account to start tasks.', 404: 'The task no longer exists in Claude. Make a new one, and save its address and token in Settings.' };
/** From a Retry-After header, in seconds. */
const pause = (h: string | null) => { const s = h && /^\d+$/.test(h.trim()) ? Number(h) : h ? (Date.parse(h) - Date.now()) / 1000 : NaN; return Math.round(Math.min(86400, Math.max(60, Number.isFinite(s) ? s : 1800))); };
async function start(userId: string) {
  if (!(await one('UPDATE claude_work SET run_at=now(), url=NULL, seen_at=NULL, note=NULL WHERE user_id=$1 AND run_at IS NULL AND problem IS NULL AND next_at<=now() RETURNING 1', [userId]))) return; // another worker was faster
  const later = async (seconds: number, note: string) => { await q(`UPDATE claude_work SET run_at=NULL, next_at=now()+($2||' seconds')::interval, note=$3 WHERE user_id=$1`, [userId, String(seconds), note]); await tell(userId); };
  const key = JSON.parse(unseal((await keyOf(userId))!.ciphertext)) as { url: string; token: string }; let r: Response;
  try { r = await fetch(key.url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(60_000), headers: { authorization: `Bearer ${key.token}`, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' }, body: JSON.stringify({ text: 'Songs are waiting in the studio.' }) }); }
  catch (e: any) { if (['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED'].includes(e.cause?.code)) await later(120, 'Claude could not be reached.'); return; } // otherwise a chat may have been opened, and another call would open a second one. If there is none, nobody reports in, and that is noticed
  if (r.ok) { const u = ((await r.json().catch(() => null)) as any)?.claude_code_session_url; await q('UPDATE claude_work SET url=$2 WHERE user_id=$1 AND run_at IS NOT NULL', [userId, typeof u === 'string' && u.startsWith('https://claude.ai/') ? u : null]); await audit(userId, 'claude.started'); return tell(userId); }
  if (r.status === 429) return later(pause(r.headers.get('retry-after')), 'Your Claude plan takes no more starts at the moment.'); if (r.status >= 500) return later(300, 'Claude has a problem of its own.'); await halt(userId, WHY[r.status] ?? `Claude refused the start (${r.status}).`, 'start');
}
/** Opens a chat for everyone who has work for Claude and no chat at work. */
export async function startDue() { for (const a of await q(`SELECT w.user_id, w.try_out FROM claude_work w JOIN user_secrets s ON s.user_id=w.user_id AND s.name='${SECRET}' WHERE w.run_at IS NULL AND w.problem IS NULL AND w.next_at<=now()`)) if (a.try_out || (await work(a.user_id)).length) await start(a.user_id); }
/** Chats that never reported in, and those that went quiet after their work. */
export async function endQuiet() {
  for (const a of await q(`UPDATE claude_work SET run_at=NULL, silent=silent+1, next_at=now()+interval '30 minutes', note='Claude was started, but it has not reported to the studio.' WHERE run_at<now()-interval '10 minutes' AND seen_at IS NULL RETURNING user_id, silent`)) {
    if (a.silent > 1) await halt(a.user_id, 'Claude was started twice and did not report to the studio. Open its last chat to see why. Often the task lacks a connector, or Claude waits there for your permission.', 'silent'); else await tell(a.user_id); // every start uses some of the user's plan, so two are enough
  }
  for (const a of await q(`UPDATE claude_work w SET run_at=NULL WHERE w.run_at IS NOT NULL AND w.seen_at<now()-interval '10 minutes' AND NOT EXISTS (SELECT 1 FROM projects p WHERE p.user_id=w.user_id AND p.making_until IS NOT NULL) RETURNING w.user_id`)) await tell(a.user_id);
}
