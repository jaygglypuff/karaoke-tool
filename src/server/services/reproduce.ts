/** A second way to make a song. ACE Music plays the whole recording again as an instrumental, and its own singer goes on top of what comes back. */
import { basename } from 'node:path';
import { insert, one, q, tx, type Row, type Tx } from '../db.ts';
import { emit, UserError } from '../util.ts';
import { advance, goOnWithAnother, isReproduced, isSplit, lock } from '../jobs/pipeline.ts';
import { discard, dropAssets, enqueue, enqueueFit } from '../jobs/queue.ts';
import type { Upload } from './intake.ts';
import { identifyAudio } from './media.ts';
import { hashFile, saveAsset } from './storage.ts';

/** A recording in two, once it has been split: its music and its singer. */
export async function partsOf(sourceId: string | null): Promise<{ music: Row; voice: Row } | null> {
  const x = sourceId && (await one('SELECT * FROM parts WHERE source_asset_id=$1', [sourceId])); if (!x) return null;
  const [music, voice] = await Promise.all([x.music_asset_id, x.voice_asset_id].map((id) => one('SELECT * FROM assets WHERE id=$1', [id]))); return music && voice ? { music, voice } : null;
}
/** The singer of a recording, as soon as somebody has taken them out. If that was only done for their words, the music was not kept. */
export const singerIn = (sourceId: string | null) => one('SELECT a.* FROM parts x JOIN assets a ON a.id=x.voice_asset_id WHERE x.source_asset_id=$1', [sourceId]);
const OTHER_WAY = 'This song is made with a new arrangement. Change it to "Re-produce the original" first.';
/** The user has changed the way a song is made. Whatever it has stays: its arrangement, its versions, what was split. */
export async function changeWay(p: Row, to: 'arrange' | 'reproduce') {
  await q('UPDATE projects SET ask_cover_at=NULL WHERE id=$1', [p.id]); if (to === 'arrange') return q(`UPDATE jobs SET status='dismissed', finished_at=now() WHERE project_id=$1 AND type='separate' AND status IN ('queued','running') AND NOT EXISTS (SELECT 1 FROM covers WHERE project_id=$1 AND status='fitting')`, [p.id]);
  const now = await one('SELECT status FROM covers WHERE id=$1', [p.cover_id]); if (now && now.status !== 'failed' && p.source_asset_id && !(await partsOf(p.source_asset_id))) { await q(`UPDATE jobs SET status='dismissed', finished_at=now() WHERE project_id=$1 AND type='separate' AND payload ? 'for' AND status IN ('queued','running')`, [p.id]); await enqueue({ type: 'separate', userId: p.user_id, projectId: p.id }); } // not only for its words. Beside the version that is in use. Without one the song waits for it, and `advance` starts it
}
/** Splits the recording again, after that has failed beside a finished version. */
export async function splitAgain(p: Row) {
  if (!isReproduced(p)) throw new UserError(OTHER_WAY); if (!p.source_asset_id || !p.rights) throw new UserError('Add a recording and confirm your rights first.'); if (await partsOf(p.source_asset_id)) throw new UserError('This recording is split already.');
  await advance(p.id, { clear: true }); await enqueue({ type: 'separate', userId: p.user_id, projectId: p.id }); await emit(p.user_id, 'project', p.id);
}
/** Takes what ACE Music made from a song. Each file becomes a version; an approved one stays in use until the user picks another. Whether a file fits shows when it is compared with the recording, which waits until the singer has been taken out of that. */
export async function takeRemade(p: Row, given: Upload[]): Promise<{ versions: number[] }> {
  if (!isReproduced(p)) throw new UserError(OTHER_WAY); if (!p.source_asset_id || !p.rights) throw new UserError('Add a recording and confirm your rights first.');
  const own = await partsOf(p.source_asset_id), mine = await one('SELECT sha256 FROM assets WHERE id=$1', [p.source_asset_id]), heard = await Promise.all(given.map(async (f) => ({ ...f, ...(await identifyAudio(f.file).catch((e) => { throw e instanceof UserError ? new UserError(`${basename(f.name)}: ${e.message}`) : e; })) }))), saved: Row[] = [], twice: string[] = [];
  try {
    for (const f of heard) { const sha = await hashFile(f.file), why = sha === mine?.sha256 ? 'is your own recording' : own && [own.music.sha256, own.voice.sha256].includes(sha) ? 'is a file that you downloaded here' : null; if (why) throw new UserError(`${basename(f.name)} ${why}. Add the MP3 that ACE Music made from it.`); }
    for (const f of heard) saved.push(await saveAsset({ userId: p.user_id, projectId: p.id, kind: 'import', file: f.file, filename: `import${f.ext}`, mime: f.mime, duration: f.duration }));
    const versions = await tx(async (c) => {
      await lock(p.id, c); const now = (await one('SELECT * FROM projects WHERE id=$1', [p.id], c))!, current = now.cover_id ? await one('SELECT * FROM covers WHERE id=$1', [now.cover_id], c) : undefined; if (now.source_asset_id !== p.source_asset_id) throw new UserError('The recording of this song has just been replaced. Take the new one to ACE Music.');
      const ready = await isSplit(p.source_asset_id, c), had = await q(`SELECT version_no, import FROM covers WHERE project_id=$1 AND source_asset_id=$2 AND origin='reproduced' AND status<>'failed'`, [p.id, p.source_asset_id], c), out: number[] = []; let first: string | null = null, no: number = (await one('SELECT coalesce(max(version_no),0) n FROM covers WHERE project_id=$1', [p.id], c))!.n;
      for (const [i, a] of saved.entries()) {
        const same = had.find((h) => h.import.sha === a.sha256); if (same) { twice.push(a.id); out.push(same.version_no); continue; } // the same file added twice
        const cv = await insert('covers', { project_id: p.id, version_no: ++no, source_asset_id: p.source_asset_id, caption: '', reference_mode: 'audio', origin: 'reproduced', status: 'fitting', import: { assetId: a.id, name: basename(heard[i].name), sha: a.sha256 } }, c);
        if (ready) await enqueueFit(p, cv.id, !!first, c); first ??= cv.id; out.push(no); had.push(cv); // without the parts it is started as soon as they are there
      }
      if (!first) throw new UserError(out.length > 1 ? `These files are versions ${out.join(' and ')} already.` : `This file is version ${out[0]} already.`, 409, 'known');
      await c.query('UPDATE projects SET cover_id=$2, updated_at=now() WHERE id=$1', [p.id, current && (current.approved_at || !first) ? current.id : first ?? now.cover_id]); return out;
    });
    if (twice.length) await dropAssets('id=ANY($1)', [twice]); await advance(p.id, { clear: true }); return { versions };
  } catch (e) { if (saved.length) await dropAssets(`kind='import' AND id=ANY($1) AND NOT EXISTS (SELECT 1 FROM covers c WHERE c.import->>'assetId'=assets.id::text)`, [saved.map((a) => a.id)]); throw e; }
}
/** A file that cannot be used is not kept, only the reason. The song goes on with another version, if it has one. */
export const turnAway = (cv: Row, why: string) => tx(async (t) => {
  await lock(cv.project_id, t); if (!(await one(`UPDATE covers SET status='failed', error=$2, import=import-'assetId' WHERE id=$1 AND status='fitting' RETURNING id`, [cv.id, why], t))) return;
  await discard(await q('DELETE FROM assets WHERE id=$1 RETURNING storage_key, user_id', [cv.import.assetId], t), t); await goOnWithAnother(cv.project_id, cv.id, t);
});
/** The song gets another recording: what was split from the old one goes, and the words that were taken from it, unless somebody has read them. What was still being made from it is given up. Finished versions have files of their own and stay. */
export async function forgetParts(projectId: string, t: Tx) {
  await q(`UPDATE jobs SET status='dismissed', finished_at=now() WHERE project_id=$1 AND type IN ('separate','fit','words') AND status IN ('queued','running')`, [projectId], t); if (await one(`DELETE FROM lyrics WHERE project_id=$1 AND NOT reviewed AND source IN ('heard','file') RETURNING 1`, [projectId], t)) await q('UPDATE syncs SET lyrics_version=0 WHERE project_id=$1', [projectId], t);
  const open = await q(`SELECT import->>'assetId' AS file FROM covers WHERE project_id=$1 AND status='fitting' FOR UPDATE`, [projectId], t); await q(`UPDATE covers SET status='failed', error='The recording was replaced while this version was being made.', import=import-'assetId' WHERE project_id=$1 AND status='fitting'`, [projectId], t);
  await q('DELETE FROM parts WHERE project_id=$1', [projectId], t); await discard(await q(`DELETE FROM assets WHERE project_id=$1 AND (kind IN ('original_music','original_voice') OR id=ANY($2)) RETURNING storage_key, user_id`, [projectId, open.map((x) => x.file).filter(Boolean)], t), t);
}
